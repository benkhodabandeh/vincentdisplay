package com.benkhodabandeh.vincent

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.JavascriptInterface
import androidx.core.content.ContextCompat
import org.json.JSONObject
import kotlin.math.max

/**
 * JavaScript bridge exposed to the web UI as `window.VincentNative`.
 *
 * The UI calls down through these methods and listens for events on
 * `window.__vincentNativeEvent(json)`. The same engine serves two flows:
 *  - the PC session: commands arrive on the USB link (measure, end) and the
 *    answers go back to the PC;
 *  - the phone's own checks: the page calls measure() for its preflight.
 *
 * Events: open, closed, error, job, reading, end, link, permission, preview, preview-state, preview-error.
 */
class VincentBridge(
    private val activity: MainActivity,
    private val emit: (JSONObject) -> Unit,
) {
    private val engine = CaptureEngine(activity)

    /** One link server for the whole process, so two activity instances can never fight over the port. */
    private val link: LinkServer = sharedLink()
    private val sessionLock = Any()
    private var sessionReadings = 0
    private var sessionStartedAt = 0L

    init {
        engine.onEvent = { json -> emit(json) }
        link.onLine = { line, reply -> handleLinkLine(line, reply) }
        link.onConnect = { reply ->
            emit(link.statusJson())
            reply(helloJson().toString())
        }
    }

    private fun hasPermission(): Boolean =
        ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    private fun helloJson(): JSONObject = JSONObject()
        .put("type", "hello")
        .put("ok", true)
        .put("device", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
        .put("sdk", Build.VERSION.SDK_INT)
        .put("bridgeVersion", BRIDGE_VERSION)
        .put("capabilities", engine.capabilitiesJson())

    @JavascriptInterface
    fun info(): String = JSONObject()
        .put("isNative", true)
        .put("manufacturer", Build.MANUFACTURER)
        .put("model", Build.MODEL)
        .put("sdk", Build.VERSION.SDK_INT)
        .put("bridgeVersion", BRIDGE_VERSION)
        .put("hasPermission", hasPermission())
        .put("logPath", VincentLog.path)
        .toString()

    @JavascriptInterface
    fun capabilities(): String = engine.capabilitiesJson().toString()

    @JavascriptInterface
    fun open() {
        VincentLog.i("Bridge", "open()")
        engine.open { json -> emit(json) }
    }

    @JavascriptInterface
    fun close() {
        VincentLog.i("Bridge", "close()")
        engine.close()
    }

    @JavascriptInterface
    fun measure(patchId: Int, exposureMs: Double, frames: Int, windowFraction: Double) {
        VincentLog.i("Bridge", "measure(patch=$patchId, exp=$exposureMs ms, frames=$frames)")
        engine.measure(patchId, exposureMs, null, frames, windowFraction) { json -> emit(json) }
    }

    @JavascriptInterface
    fun previewStart() {
        VincentLog.i("Bridge", "previewStart()")
        engine.startPreview()
    }

    @JavascriptInterface
    fun previewStop() {
        VincentLog.i("Bridge", "previewStop()")
        engine.stopPreview()
    }

    @JavascriptInterface
    fun linkStart() {
        link.start()
        emit(link.statusJson())
    }

    @JavascriptInterface
    fun linkStop() {
        link.stop()
        emit(link.statusJson())
    }

    @JavascriptInterface
    fun linkStatus(): String = link.statusJson().toString()

    @JavascriptInterface
    fun requestPermission() {
        activity.requestCameraPermission(REQUEST_CAMERA)
    }

    @JavascriptInterface
    fun log(text: String) {
        VincentLog.i("UI", text)
    }

    @JavascriptInterface
    fun logPath(): String = VincentLog.path

    @JavascriptInterface
    fun logTail(maxLines: Int): String = VincentLog.tail(maxLines)

    /** PC -> phone line. Commands: measure, end, ping. */
    private fun handleLinkLine(line: String, reply: (String) -> Unit) {
        val msg = try {
            JSONObject(line)
        } catch (_: Exception) {
            reply(error(-1, "BAD_JSON", "The line is not valid JSON.").toString())
            return
        }
        when (msg.optString("type")) {
            "measure" -> {
                val patchId = msg.optInt("patchId", -1)
                // Required per-attempt ID: echoed exactly in the reply so the PC can
                // discard late replies from earlier attempts.
                val requestId = msg.optString("requestId", "")
                if (requestId.isEmpty()) {
                    reply(error(patchId, "BAD_REQUEST_ID", "The measure command has no request ID.").toString())
                    return
                }
                if (patchId < 0) {
                    val e = error(-1, "BAD_PATCH_ID", "The measure command has no patch ID.").put("requestId", requestId)
                    reply(e.toString())
                    return
                }
                val label = msg.optString("label", "Patch $patchId")
                val signal = msg.optJSONArray("signal")
                // Default exposure: keep the brightest patch near 55% of RAW full scale.
                val peak = if (signal != null && signal.length() == 3) {
                    max(signal.optDouble(0, 0.0), max(signal.optDouble(1, 0.0), signal.optDouble(2, 0.0)))
                } else {
                    1.0
                }
                val requested = if (msg.has("exposureMs")) msg.optDouble("exposureMs", -1.0) else -1.0
                val exposureMs = if (requested.isFinite() && requested > 0) {
                    requested.coerceIn(0.05, 300.0)
                } else {
                    (55.0 / max(peak, 0.01)).coerceIn(4.0, 100.0)
                }
                val frames = msg.optInt("frames", FRAMES_PER_PATCH).coerceIn(1, 24)
                val index = msg.optInt("index", -1)
                val total = msg.optInt("total", 0)
                VincentLog.i("Link", "measure patch=$patchId \"$label\" exp=${"%.2f".format(exposureMs)} ms frames=$frames")

                // Open the camera if needed, then measure. The reply goes back to the PC.
                engine.open { openResult ->
                    if (!openResult.optBoolean("ok")) {
                        val err = error(
                            patchId,
                            openResult.optString("code", "NOT_OPEN"),
                            openResult.optString("message", "The camera could not open."),
                        ).put("requestId", requestId)
                        VincentLog.e("Link", "measure $patchId refused: ${err.optString("code")} ${err.optString("message")}")
                        emit(err)
                        reply(err.toString())
                        return@open
                    }
                    emit(
                        JSONObject()
                            .put("type", "job")
                            .put("patchId", patchId)
                            .put("label", label)
                            .put("index", index)
                            .put("total", total)
                            .put("exposureMs", exposureMs)
                            .put("frames", frames),
                    )
                    engine.measure(patchId, exposureMs, null, frames, WINDOW_FRACTION) { json ->
                        val t = json.optString("type")
                        if (t == "reading" || t == "error") {
                            json.put("requestId", requestId)
                            if (t == "reading") {
                                synchronized(sessionLock) {
                                    if (sessionReadings == 0) sessionStartedAt = System.currentTimeMillis()
                                    sessionReadings++
                                }
                            }
                            emit(json)
                            reply(json.toString())
                        } else {
                            emit(json)
                        }
                    }
                }
            }
            "end" -> {
                val count: Int
                val elapsed: Long
                synchronized(sessionLock) {
                    count = sessionReadings
                    elapsed = if (sessionStartedAt > 0) System.currentTimeMillis() - sessionStartedAt else 0
                    sessionReadings = 0
                    sessionStartedAt = 0
                }
                VincentLog.i("Link", "session end: $count readings in $elapsed ms")
                val requestId = msg.optString("requestId", "")
                val event = JSONObject().put("type", "end").put("ok", true).put("readings", count).put("durationMs", elapsed)
                val answer = JSONObject().put("type", "end").put("ok", true).put("readings", count)
                if (requestId.isNotEmpty()) {
                    event.put("requestId", requestId)
                    answer.put("requestId", requestId)
                }
                emit(event)
                reply(answer.toString())
            }
            "ping" -> reply(JSONObject().put("type", "pong").toString())
            else -> reply(error(-1, "UNKNOWN_COMMAND", "Unknown command: ${msg.optString("type")}").toString())
        }
    }

    private fun error(patchId: Int, code: String, message: String): JSONObject =
        JSONObject().put("type", "error").put("patchId", patchId).put("code", code).put("message", message)

    fun destroy() {
        // The link server belongs to the process, not to one activity instance. If Android
        // creates a second instance during a launch, the first one must not stop the link.
        engine.shutdown()
    }

    companion object {
        const val LINK_PORT = 8787
        const val FRAMES_PER_PATCH = 8
        const val REQUEST_CAMERA = 41
        /** Diameter of the central reading circle as a fraction of the short side. */
        const val WINDOW_FRACTION = 0.15
        const val BRIDGE_VERSION = "1.2.0"

        @Volatile
        private var shared: LinkServer? = null

        private fun sharedLink(): LinkServer = synchronized(VincentBridge::class.java) {
            shared ?: LinkServer(LINK_PORT).also { shared = it }
        }
    }
}
