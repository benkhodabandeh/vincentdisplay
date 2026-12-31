package com.benkhodabandeh.vincent

import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Link to the PC app (blueprint section 3).
 *
 * USB through `adb forward tcp:8787 tcp:8787`, run on the PC (the PC connects
 * to its own 127.0.0.1:8787, which adb tunnels to this server). The server
 * therefore listens on 127.0.0.1 only. Messages are newline-delimited JSON:
 *   phone -> PC (at once):  {"type":"hello","ok":true,"device":"...","capabilities":{...}}
 *   PC -> phone: {"type":"measure","patchId":7,"label":"Gray 40%","signal":[0.13,0.13,0.13],"exposureMs":40,"frames":8}
 *                {"type":"end"}
 *   phone -> PC: {"type":"reading", ...} or {"type":"error", ...} or {"type":"end","ok":true}
 * A reading carries the patch ID of the command it answers. The PC discards a
 * reading with the wrong ID.
 */
class LinkServer(private val port: Int) {

    private var server: ServerSocket? = null
    private var thread: Thread? = null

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

    val isConnected: Boolean
        get() = client?.let { it.isConnected && !it.isClosed } ?: false

    fun statusJson(): JSONObject = JSONObject()
        .put("type", "link")
        .put("listening", running.get())
        .put("port", port)
        .put("connected", isConnected)

    fun start() {
        if (!running.compareAndSet(false, true)) return
        val myGen = generation.incrementAndGet()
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
                        bound = ServerSocket(port, 2, InetAddress.getByName("127.0.0.1"))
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
                VincentLog.i("Link", "Listening on 127.0.0.1:$port")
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
                    VincentLog.i("Link", "PC connected")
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
        private const val BIND_ATTEMPTS = 10
        private const val BIND_RETRY_MS = 150L
    }
}
