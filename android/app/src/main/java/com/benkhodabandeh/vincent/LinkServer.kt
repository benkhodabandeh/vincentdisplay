package com.benkhodabandeh.vincent

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.Collections
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Link to the PC app over the local Wi-Fi network or the phone's mobile hotspot.
 *
 * No USB cable and no phone settings are needed: the PC and the phone only
 * have to be on the same network. The server listens on all interfaces on TCP
 * 8787, and answers UDP discovery probes on 8788 so the PC app can find the
 * phone automatically without typing an address. Messages are newline-delimited
 * JSON:
 *   phone -> PC (at once):  {"type":"hello","ok":true,"device":"...","capabilities":{...}}
 *   PC -> phone: {"type":"measure","patchId":7,"label":"Gray 40%","signal":[0.13,0.13,0.13],"exposureMs":40,"frames":8}
 *                {"type":"end"}
 *   phone -> PC: {"type":"reading", ...} or {"type":"error", ...} or {"type":"end","ok":true}
 * A reading carries the patch ID of the command it answers. The PC discards a
 * reading with the wrong ID.
 *
 * Discovery: the PC broadcasts {"type":"vincent-discover"} to UDP 8788. The
 * phone replies directly to the sender with {"type":"vincent-phone","port":8787,
 * "device":"...","addresses":["192.168.1.23"]}.
 */
class LinkServer(private val port: Int) {

    private var server: ServerSocket? = null
    private var thread: Thread? = null
    private var discovery: DatagramSocket? = null
    private var discoveryThread: Thread? = null

    @Volatile
    private var client: Socket? = null
    private val running = AtomicBoolean(false)
    /** Increments on every start/stop so a finishing old thread never touches a new server. */
    private val generation = AtomicLong(0)

    /** Called with a send function right after the PC connects. The phone sends its hello line. */
    @Volatile
    var onConnect: ((reply: (String) -> Unit) -> Unit)? = null

    /** Called for each line the PC sends, with a send function for the reply. */
    @Volatile
    var onLine: ((String, (String) -> Unit) -> Unit)? = null

    /** Identity fields (device, bridgeVersion) added to discovery replies. */
    @Volatile
    var onDiscover: (() -> JSONObject)? = null

    val isConnected: Boolean
        get() = client?.let { it.isConnected && !it.isClosed } ?: false

    fun statusJson(): JSONObject {
        val addresses = localAddresses()
        return JSONObject()
            .put("type", "link")
            .put("listening", running.get())
            .put("port", port)
            .put("connected", isConnected)
            .put("addresses", JSONArray(addresses))
            .put("host", addresses.firstOrNull() ?: "")
    }

    fun start() {
        if (!running.compareAndSet(false, true)) return
        val myGen = generation.incrementAndGet()
        startDiscovery(myGen)
        thread = Thread({
            var boundServer: ServerSocket? = null
            try {
                // A server from an old activity instance can still hold the port for a moment.
                // Retry the bind for up to ~1.5 s before giving up.
                var bound: ServerSocket? = null
                var lastError: Exception? = null
                for (attempt in 1..BIND_ATTEMPTS) {
                    if (generation.get() != myGen) return@Thread
                    try {
                        // All interfaces: reachable from the same Wi-Fi or from the phone's hotspot.
                        bound = ServerSocket(port, 4, InetAddress.getByName("0.0.0.0"))
                        break
                    } catch (e: Exception) {
                        lastError = e
                        if (!running.get() || generation.get() != myGen) break
                        VincentLog.w("Link", "bind attempt $attempt/$BIND_ATTEMPTS failed: ${e.message}")
                        try {
                            Thread.sleep(BIND_RETRY_MS)
                        } catch (_: InterruptedException) {
                            break
                        }
                    }
                }
                val s = bound
                if (s == null) {
                    if (running.get() && generation.get() == myGen) {
                        VincentLog.e("Link", "Server failed: ${lastError?.message ?: "bind failed"}")
                        running.set(false)
                    }
                    return@Thread
                }
                boundServer = s
                server = s
                val addresses = localAddresses()
                VincentLog.i("Link", "Listening on 0.0.0.0:$port · phone address ${addresses.joinToString(", ").ifEmpty { "none (not on Wi-Fi or hotspot)" }}")
                while (running.get() && generation.get() == myGen) {
                    val c = s.accept()
                    if (generation.get() != myGen) {
                        try {
                            c.close()
                        } catch (_: Exception) {
                        }
                        break
                    }
                    client = c
                    VincentLog.i("Link", "PC connected from ${c.inetAddress?.hostAddress ?: "unknown"}")
                    val reply: (String) -> Unit = { line -> send(c, line) }
                    try {
                        onConnect?.invoke(reply)
                    } catch (e: Exception) {
                        VincentLog.e("Link", "Hello failed: ${e.message}")
                    }
                    try {
                        BufferedReader(InputStreamReader(c.getInputStream(), Charsets.UTF_8)).use { reader ->
                            while (running.get() && generation.get() == myGen) {
                                val line = reader.readLine() ?: break
                                if (line.isBlank()) continue
                                VincentLog.i("Link", "PC -> phone: ${clip(line)}")
                                try {
                                    onLine?.invoke(line, reply)
                                } catch (e: Exception) {
                                    VincentLog.e("Link", "Command failed: ${e.message}")
                                }
                            }
                        }
                    } catch (e: Exception) {
                        if (generation.get() == myGen) VincentLog.w("Link", "Connection ended: ${e.message}")
                    }
                    try {
                        c.close()
                    } catch (_: Exception) {
                    }
                    if (client === c) client = null
                    VincentLog.i("Link", "PC disconnected")
                }
            } catch (e: Exception) {
                if (running.get() && generation.get() == myGen) {
                    VincentLog.e("Link", "Server failed: ${e.message}")
                    running.set(false)
                }
            } finally {
                try {
                    boundServer?.close()
                } catch (_: Exception) {
                }
                // Only the current server generation may clear shared state. A
                // stopped thread must never close or null a newer server.
                if (generation.get() == myGen) {
                    if (server === boundServer) server = null
                    running.set(false)
                }
            }
        }, "vincent-link").also {
            it.isDaemon = true
            it.start()
        }
    }

    /** UDP responder so the PC can find this phone on the local network automatically. */
    private fun startDiscovery(myGen: Long) {
        discoveryThread = Thread({
            var sock: DatagramSocket? = null
            try {
                sock = DatagramSocket(null).apply {
                    reuseAddress = true
                    broadcast = true
                    soTimeout = 1000
                    bind(InetSocketAddress(discoveryPort))
                }
                discovery = sock
                VincentLog.i("Link", "Discovery responder on UDP $discoveryPort")
                val buf = ByteArray(2048)
                while (running.get() && generation.get() == myGen) {
                    val packet = DatagramPacket(buf, buf.size)
                    try {
                        sock.receive(packet)
                    } catch (_: SocketTimeoutException) {
                        continue
                    }
                    if (generation.get() != myGen) break
                    val text = String(packet.data, packet.offset, packet.length, Charsets.UTF_8).trim()
                    val msg = try {
                        JSONObject(text)
                    } catch (_: Exception) {
                        continue
                    }
                    if (msg.optString("type") != "vincent-discover") continue
                    val reply = (onDiscover?.invoke() ?: JSONObject())
                        .put("type", "vincent-phone")
                        .put("port", port)
                        .put("addresses", JSONArray(localAddresses()))
                    val bytes = reply.toString().toByteArray(Charsets.UTF_8)
                    try {
                        sock.send(DatagramPacket(bytes, bytes.size, packet.address, packet.port))
                        VincentLog.i("Link", "Discovery probe from ${packet.address?.hostAddress ?: "?"} answered")
                    } catch (e: Exception) {
                        VincentLog.w("Link", "Discovery reply failed: ${e.message}")
                    }
                }
            } catch (e: Exception) {
                if (running.get() && generation.get() == myGen) {
                    VincentLog.w("Link", "Discovery responder stopped: ${e.message}")
                }
            } finally {
                try {
                    sock?.close()
                } catch (_: Exception) {
                }
                if (generation.get() == myGen && discovery === sock) discovery = null
            }
        }, "vincent-discovery").also {
            it.isDaemon = true
            it.start()
        }
    }

    fun stop() {
        generation.incrementAndGet()
        running.set(false)
        try {
            client?.close()
        } catch (_: Exception) {
        }
        client = null
        try {
            server?.close()
        } catch (_: Exception) {
        }
        server = null
        try {
            discovery?.close()
        } catch (_: Exception) {
        }
        discovery = null
        VincentLog.i("Link", "Stopped")
    }

    private fun send(c: Socket, line: String) {
        try {
            synchronized(c) {
                val out = c.getOutputStream()
                out.write((line + "\n").toByteArray(Charsets.UTF_8))
                out.flush()
            }
            VincentLog.i("Link", "phone -> PC: ${clip(line)}")
        } catch (e: Exception) {
            VincentLog.w("Link", "Send failed: ${e.message}")
        }
    }

    private fun clip(line: String): String = if (line.length > 600) line.substring(0, 600) + "…" else line

    companion object {
        const val discoveryPort = 8788
        private const val BIND_ATTEMPTS = 10
        private const val BIND_RETRY_MS = 150L

        /**
         * IPv4 addresses this phone can be reached on from the PC: Wi-Fi and
         * hotspot interfaces first, then any other site-local address. Loopback,
         * link-local and cellular-only addresses (which the PC cannot reach) are
         * left out.
         */
        fun localAddresses(): List<String> {
            val found = ArrayList<Pair<Int, String>>()
            try {
                val interfaces = Collections.list(NetworkInterface.getNetworkInterfaces())
                for (nif in interfaces) {
                    try {
                        if (!nif.isUp || nif.isLoopback) continue
                        val name = nif.name.lowercase()
                        val priority = when {
                            name.startsWith("wlan") || name.startsWith("swlan") || name.startsWith("wifi") -> 0
                            name.startsWith("ap") || name.startsWith("softap") || name.startsWith("swlan") -> 1
                            name.startsWith("rndis") || name.startsWith("usb") -> 3
                            name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("tun") || name.startsWith("ppp") -> 9
                            else -> 5
                        }
                        if (priority == 9) continue
                        for (addr in Collections.list(nif.inetAddresses)) {
                            if (addr is Inet4Address && !addr.isLoopbackAddress && !addr.isLinkLocalAddress && addr.isSiteLocalAddress) {
                                val host = addr.hostAddress ?: continue
                                if (found.none { it.second == host }) found.add(priority to host)
                            }
                        }
                    } catch (_: Exception) {
                    }
                }
            } catch (_: Exception) {
            }
            found.sortBy { it.first }
            return found.map { it.second }
        }
    }
}
