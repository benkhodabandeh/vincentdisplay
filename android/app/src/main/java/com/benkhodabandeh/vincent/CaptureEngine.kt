package com.benkhodabandeh.vincent

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.CaptureResult
import android.hardware.camera2.TotalCaptureResult
import android.hardware.camera2.params.ColorSpaceTransform
import android.hardware.camera2.params.OutputConfiguration
import android.hardware.camera2.params.SessionConfiguration
import android.hardware.camera2.params.TonemapCurve
import android.media.ImageReader
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Base64
import android.util.Size
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteOrder
import java.util.concurrent.Executor
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native Camera2 RAW meter (blueprint sections 3 and 4).
 *
 *  - requires RAW_SENSOR and MANUAL_SENSOR on a back-facing camera,
 *  - locks exposure, sensitivity, focus, white balance, OIS and processing off,
 *  - reads every setting back from the capture result and fails on a mismatch,
 *  - averages RAW_SENSOR frames into a patch reading with a patch ID,
 *  - returns camera signal only, in R/G/B order for the sensor filter pattern.
 *    The PC solver does all color math.
 *
 * Every step writes to the app log (VincentLog) so a session can be checked
 * after the fact.
 */
class CaptureEngine(private val context: Context) {

    private val manager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    private var thread: HandlerThread? = null
    private var handler: Handler? = null
    @Volatile
    private var cameraId: String? = null
    @Volatile
    private var device: CameraDevice? = null
    @Volatile
    private var session: CameraCaptureSession? = null
    private var reader: ImageReader? = null
    /** Small JPEG preview stream shown in the phone UI. Framing aid only, never used for readings. */
    private var previewReader: ImageReader? = null
    private var previewSize: Size? = null
    @Volatile
    private var previewActive = false
    private var sessionWithPreview = false
    private var lastPreviewEmitMs = 0L
    private var cfa = "RGGB"

    private var job: Job? = null
    /** True while openCamera() has not answered yet. Camera thread only. */
    private var opening = false
    /** Callers waiting for the camera to open (bridge, link measure). Camera thread only. */
    private val pendingOpens = ArrayList<(JSONObject) -> Unit>()
    private val series = FrameSeries()
    private var resultsSeen = 0
    private var imagesSeen = 0
    private var lastResult: TotalCaptureResult? = null
    private var whiteLevel = 1023
    private var worstClipPct = 0.0

    private class Job(
        val patchId: Int,
        val exposureNs: Long,
        val iso: Int,
        val frames: Int,
        val windowFraction: Double,
        val reply: (JSONObject) -> Unit,
        var buffer: ShortArray? = null,
        /** True after a capture result matches the requested exposure, ISO and AE mode. */
        var readbackOk: Boolean = false,
        /** Exposure time the camera reported in the capture result (nanoseconds). 0 = not read yet. */
        var appliedExposureNs: Long = 0L,
        /** Results seen before the read-back matched (late frames from the previous request). */
        var staleResults: Int = 0,
    )

    val isOpen: Boolean
        get() = device != null && session != null

    private fun ensureThread(): Handler {
        var h = handler
        if (h == null) {
            val t = HandlerThread("vincent-camera").also { it.start() }
            thread = t
            h = Handler(t.looper)
            handler = h
        }
        return h
    }

    private fun post(block: () -> Unit) {
        ensureThread().post(block)
    }

    /* ------------------------------------------------------------------ */
    /* Capabilities                                                        */
    /* ------------------------------------------------------------------ */

    fun findRawCamera(): String? {
        val candidates = manager.cameraIdList.filter { id ->
            val c = manager.getCameraCharacteristics(id)
            val caps = c.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES) ?: IntArray(0)
            caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_RAW) &&
                caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR) &&
                c.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
        }
        // Prefer a physical camera over the logical multi-camera wrapper: its
        // RAW stream is not switched under us.
        return candidates.firstOrNull { id ->
            val caps = manager.getCameraCharacteristics(id).get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES) ?: IntArray(0)
            !caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_LOGICAL_MULTI_CAMERA)
        } ?: candidates.firstOrNull()
    }

    private fun hardwareLevelName(level: Int?): String = when (level) {
        CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_LIMITED -> "LIMITED"
        CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_FULL -> "FULL"
        CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_LEGACY -> "LEGACY"
        CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_3 -> "LEVEL_3"
        else -> "UNKNOWN"
    }

    private fun cfaName(v: Int?): String = when (v) {
        CameraMetadata.SENSOR_INFO_COLOR_FILTER_ARRANGEMENT_RGGB -> "RGGB"
        CameraMetadata.SENSOR_INFO_COLOR_FILTER_ARRANGEMENT_GRBG -> "GRBG"
        CameraMetadata.SENSOR_INFO_COLOR_FILTER_ARRANGEMENT_GBRG -> "GBRG"
        CameraMetadata.SENSOR_INFO_COLOR_FILTER_ARRANGEMENT_BGGR -> "BGGR"
        CameraMetadata.SENSOR_INFO_COLOR_FILTER_ARRANGEMENT_RGB -> "RGB"
        else -> "UNKNOWN"
    }

    fun capabilitiesJson(): JSONObject {
        val json = JSONObject()
        json.put("phoneName", "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}".trim())
        json.put("manufacturer", android.os.Build.MANUFACTURER)
        json.put("model", android.os.Build.MODEL)
        json.put("osBuild", android.os.Build.DISPLAY)
        json.put("sdk", android.os.Build.VERSION.SDK_INT)
        json.put("cameraList", manager.cameraIdList.size)

        val id = cameraId ?: try {
            findRawCamera()
        } catch (_: Exception) {
            null
        }
        val c: CameraCharacteristics? = try {
            if (id != null) manager.getCameraCharacteristics(id) else null
        } catch (_: Exception) {
            null
        }
        if (id == null || c == null) {
            json.put("cameraId", JSONObject.NULL)
            json.put("rawSupported", false)
            json.put("manualSensor", false)
            json.put("hardwareLevel", "NONE")
            json.put("rawSizes", JSONArray())
            return json
        }

        val caps = c.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES) ?: IntArray(0)
        val raw = caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_RAW)
        val manual = caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR)

        val map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
        val sizes = JSONArray()
        try {
            map?.getOutputSizes(ImageFormat.RAW_SENSOR)?.sortedByDescending { it.width.toLong() * it.height }?.forEach { s: Size ->
                sizes.put("${s.width} × ${s.height}")
            }
        } catch (_: Exception) {
        }

        val exposure = c.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE)
        val sens = c.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE)
        val focal = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)?.firstOrNull()
        val aperture = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_APERTURES)?.firstOrNull()
        val ois = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION)?.contains(
            CameraCharacteristics.LENS_OPTICAL_STABILIZATION_MODE_ON,
        ) ?: false
        val flash = c.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) ?: false
        val active = c.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE)
        val wl = c.get(CameraCharacteristics.SENSOR_INFO_WHITE_LEVEL) ?: 1023
        var bits = 0
        var v = wl
        while (v > 0) {
            bits++
            v = v shr 1
        }

        json.put("cameraId", id)
        json.put("rawSupported", raw)
        json.put("manualSensor", manual)
        json.put("hardwareLevel", hardwareLevelName(c.get(CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL)))
        json.put("rawBitDepth", bits)
        json.put("cfa", cfaName(c.get(CameraCharacteristics.SENSOR_INFO_COLOR_FILTER_ARRANGEMENT)))
        json.put("rawSizes", sizes)
        json.put("whiteLevel", wl)
        json.put("isoRange", JSONArray().put(sens?.lower ?: 0).put(sens?.upper ?: 0))
        json.put(
            "exposureRangeMs",
            JSONArray()
                .put(if (exposure != null) exposure.lower / 1_000_000.0 else 0.0)
                .put(if (exposure != null) exposure.upper / 1_000_000.0 else 0.0),
        )
        json.put("lens", if (focal != null && aperture != null) "%.1f mm · f/%.1f".format(focal, aperture) else "unknown")
        json.put("ois", ois)
        json.put("flashOff", true)
        json.put("flashPresent", flash)
        json.put("lensShadingApplied", false)
        json.put("activeArray", if (active != null) "${active.width()} × ${active.height()}" else "unknown")
        // Factory colour calibration (DNG-style). Present only when the camera
        // publishes it; the PC must refuse colour claims when this is null.
        json.put("colourMatrices", colourMatricesJson(c))
        return json
    }

    /**
     * The camera's factory colour calibration, straight from CameraCharacteristics:
     *
     *   colorTransform        XYZ (under the reference illuminant) → reference sensor colours
     *   calibrationTransform  reference sensor colours → this device's native camera colours
     *   forwardMatrix         white-balanced reference sensor colours → CIE XYZ (D50 adapted)
     *
     * The PC combines colorTransform⁻¹·calibrationTransform⁻¹ with the raw channel
     * rates to estimate XYZ. Each set was made under a different standard
     * illuminant (`illuminant`, the EXIF LightSource value); the PC derives the
     * actual white point from the matrix itself rather than trusting the label.
     *
     * @return null when the camera publishes no usable matrices, so colour
     *         measurement can be refused instead of guessed.
     */
    private fun colourMatricesJson(c: CameraCharacteristics): JSONObject? {
        fun matrix(key: CameraCharacteristics.Key<ColorSpaceTransform>): JSONArray? {
            val t = try {
                c.get(key)
            } catch (_: Exception) {
                null
            } ?: return null
            val out = JSONArray()
            try {
                // getElement takes (column, row): emit true row-major order.
                for (row in 0 until 3) {
                    for (col in 0 until 3) out.put(t.getElement(col, row).toDouble())
                }
            } catch (_: Exception) {
                return null
            }
            return if (out.length() == 9) out else null
        }

        val pairs = JSONArray()
        fun addPair(index: Int, illuminant: Int?, f: JSONArray?, ct: JSONArray?, cal: JSONArray?) {
            if (f == null || ct == null || cal == null) return
            pairs.put(
                JSONObject()
                    .put("index", index)
                    .put("illuminant", illuminant ?: -1)
                    .put("forwardMatrix", f)
                    .put("colorTransform", ct)
                    .put("calibrationTransform", cal),
            )
        }

        val i1 = try {
            c.get(CameraCharacteristics.SENSOR_REFERENCE_ILLUMINANT1)
        } catch (_: Exception) {
            null
        }
        addPair(
            1,
            i1,
            matrix(CameraCharacteristics.SENSOR_FORWARD_MATRIX1),
            matrix(CameraCharacteristics.SENSOR_COLOR_TRANSFORM1),
            matrix(CameraCharacteristics.SENSOR_CALIBRATION_TRANSFORM1),
        )

        val i2 = try {
            c.get(CameraCharacteristics.SENSOR_REFERENCE_ILLUMINANT2)?.toInt()
        } catch (_: Exception) {
            null
        }
        addPair(
            2,
            i2,
            matrix(CameraCharacteristics.SENSOR_FORWARD_MATRIX2),
            matrix(CameraCharacteristics.SENSOR_COLOR_TRANSFORM2),
            matrix(CameraCharacteristics.SENSOR_CALIBRATION_TRANSFORM2),
        )

        return if (pairs.length() == 0) null else JSONObject().put("pairs", pairs)
    }

    /* ------------------------------------------------------------------ */
    /* Open / close                                                        */
    /* ------------------------------------------------------------------ */

    fun open(reply: (JSONObject) -> Unit) {
        post {
            val result = JSONObject()
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                reply(result.put("type", "error").put("code", "PERMISSION").put("message", "Camera permission is not granted. Open the app and allow the camera."))
                return@post
            }
            if (device != null && session != null) {
                reply(result.put("type", "open").put("ok", true).put("cameraId", cameraId))
                return@post
            }
            val id = try {
                findRawCamera()
            } catch (e: Exception) {
                VincentLog.e("Camera", "Camera list failed: ${e.message}")
                null
            }
            if (id == null) {
                VincentLog.e("Camera", "No back camera with RAW_SENSOR and MANUAL_SENSOR")
                reply(
                    result
                        .put("type", "error")
                        .put("code", "NO_RAW_CAMERA")
                        .put("message", "This phone has no back camera with RAW_SENSOR and MANUAL_SENSOR."),
                )
                return@post
            }
            val c = manager.getCameraCharacteristics(id)
            val map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            var best: Size? = null
            try {
                best = map?.getOutputSizes(ImageFormat.RAW_SENSOR)?.maxByOrNull { it.width.toLong() * it.height }
            } catch (_: Exception) {
            }
            if (best == null) {
                reply(result.put("type", "error").put("code", "NO_RAW_SIZE").put("message", "The camera offers no RAW_SENSOR output size."))
                return@post
            }
            cameraId = id
            cfa = cfaName(c.get(CameraCharacteristics.SENSOR_INFO_COLOR_FILTER_ARRANGEMENT))
            whiteLevel = c.get(CameraCharacteristics.SENSOR_INFO_WHITE_LEVEL) ?: 1023
            val expRange = c.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE)
            val isoRange = c.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE)
            VincentLog.i(
                "Camera",
                "Opening camera $id · RAW ${best.width}×${best.height} · $cfa · white $whiteLevel · ISO ${isoRange?.lower}..${isoRange?.upper} · exposure " +
                    "${expRange?.lower?.div(1_000_000.0)}..${expRange?.upper?.div(1_000_000.0)} ms",
            )
            // Another call is already opening the camera: wait for the same result.
            pendingOpens.add(reply)
            if (opening) return@post
            opening = true

            val ir = ImageReader.newInstance(best.width, best.height, ImageFormat.RAW_SENSOR, 3)
            reader = ir
            ir.setOnImageAvailableListener({ onImageAvailable(it) }, ensureThread())

            // Preview reader: a small JPEG stream next to the RAW reader. Framing aid only.
            try {
                val jpegSizes = map?.getOutputSizes(ImageFormat.JPEG)?.toList() ?: emptyList()
                val pSize = jpegSizes.filter { it.width >= 480 && it.width <= 960 }.minByOrNull { it.width.toLong() * it.height }
                    ?: jpegSizes.minByOrNull { it.width.toLong() * it.height }
                if (pSize != null) {
                    val pr = ImageReader.newInstance(pSize.width, pSize.height, ImageFormat.JPEG, 2)
                    pr.setOnImageAvailableListener({ onPreviewAvailable(it) }, ensureThread())
                    previewReader = pr
                    previewSize = pSize
                }
            } catch (e: Exception) {
                VincentLog.w("Camera", "Preview reader not available: ${e.message}")
                previewReader = null
                previewSize = null
            }

            try {
                @Suppress("MissingPermission")
                manager.openCamera(
                    id,
                    object : CameraDevice.StateCallback() {
                        override fun onOpened(cam: CameraDevice) {
                            device = cam
                            createSession()
                        }

                        override fun onDisconnected(cam: CameraDevice) {
                            VincentLog.w("Camera", "Camera disconnected")
                            cam.close()
                            device = null
                            session = null
                            opening = false
                            finishOpen(errorJson(-1, "DISCONNECTED", "The camera was disconnected. Close other camera apps and open it again."))
                        }

                        override fun onError(cam: CameraDevice, error: Int) {
                            VincentLog.e("Camera", "Camera device error $error")
                            cam.close()
                            device = null
                            session = null
                            opening = false
                            finishOpen(errorJson(-1, "CAMERA_ERROR", "Camera error $error. Close other camera apps and open it again."))
                        }
                    },
                    ensureThread(),
                )
            } catch (e: Exception) {
                opening = false
                VincentLog.e("Camera", "openCamera failed: ${e.message}")
                finishOpen(errorJson(-1, "OPEN_FAILED", e.message ?: "Could not open the camera."))
            }
        }
    }

    /** Answer every caller that waits in open(), then emit the event for the web UI. Must run on the camera thread. */
    private fun finishOpen(json: JSONObject) {
        val waiters = ArrayList(pendingOpens)
        pendingOpens.clear()
        for (cb in waiters) {
            try {
                cb.invoke(json)
            } catch (e: Exception) {
                VincentLog.e("Camera", "open callback failed: ${e.message}")
            }
        }
        emit(json)
    }

    private fun createSession(withPreview: Boolean = true) {
        val cam = device ?: return
        val ir = reader ?: return
        val h = ensureThread()
        val executor = Executor { r -> h.post(r) }
        val pr = if (withPreview) previewReader else null
        val outputs = ArrayList<OutputConfiguration>()
        outputs.add(OutputConfiguration(ir.surface))
        if (pr != null) outputs.add(OutputConfiguration(pr.surface))
        sessionWithPreview = pr != null
        val config = SessionConfiguration(
            SessionConfiguration.SESSION_REGULAR,
            outputs,
            executor,
            object : CameraCaptureSession.StateCallback() {
                override fun onConfigured(s: CameraCaptureSession) {
                    session = s
                    opening = false
                    VincentLog.i(
                        "Camera",
                        "RAW capture session ready" + if (sessionWithPreview) " · preview ${previewSize?.width}×${previewSize?.height}" else " · no preview",
                    )
                    finishOpen(JSONObject().put("type", "open").put("ok", true).put("cameraId", cameraId))
                }

                override fun onConfigureFailed(s: CameraCaptureSession) {
                    if (sessionWithPreview) {
                        // Some devices reject RAW + JPEG in one session. Retry with the RAW stream only.
                        sessionWithPreview = false
                        try {
                            previewReader?.close()
                        } catch (_: Exception) {
                        }
                        previewReader = null
                        previewSize = null
                        previewActive = false
                        VincentLog.w("Camera", "Session with preview failed; retrying with RAW only")
                        createSession(false)
                        return
                    }
                    opening = false
                    VincentLog.e("Camera", "Capture session configuration failed")
                    finishOpen(errorJson(-1, "SESSION_FAILED", "Could not configure the RAW capture session. Close other camera apps and try again."))
                }
            },
        )
        try {
            cam.createCaptureSession(config)
        } catch (e: Exception) {
            opening = false
            VincentLog.e("Camera", "createCaptureSession failed: ${e.message}")
            finishOpen(errorJson(-1, "SESSION_FAILED", e.message ?: "Could not create the capture session."))
        }
    }

    fun close() {
        post {
            // Never drop a running measurement silently: the PC would wait for its
            // reply until the 25 s timeout. Answer it with a clear error instead.
            val cancelled = job
            job = null
            if (cancelled != null) {
                try {
                    cancelled.reply(errorJson(cancelled.patchId, "CLOSED", "The camera was closed before the measurement finished."))
                } catch (e: Exception) {
                    VincentLog.w("Camera", "close reply failed: ${e.message}")
                }
            }
            opening = false
            if (pendingOpens.isNotEmpty()) {
                val waiters = ArrayList(pendingOpens)
                pendingOpens.clear()
                for (cb in waiters) {
                    try {
                        cb.invoke(errorJson(-1, "CLOSED", "The camera was closed before it finished opening."))
                    } catch (_: Exception) {
                    }
                }
            }
            try {
                session?.close()
            } catch (_: Exception) {
            }
            session = null
            try {
                device?.close()
            } catch (_: Exception) {
            }
            device = null
            try {
                reader?.close()
            } catch (_: Exception) {
            }
            reader = null
            previewActive = false
            try {
                previewReader?.close()
            } catch (_: Exception) {
            }
            previewReader = null
            previewSize = null
            VincentLog.i("Camera", "closed")
            emit(JSONObject().put("type", "closed"))
        }
    }

    fun shutdown() {
        close()
        try {
            handler?.postDelayed({
                try {
                    thread?.quitSafely()
                } catch (_: Exception) {
                }
            }, 200)
        } catch (_: Exception) {
        }
    }

    /* ------------------------------------------------------------------ */
    /* Measure one patch                                                   */
    /* ------------------------------------------------------------------ */

    private fun buildRequest(exposureNs: Long, iso: Int): CaptureRequest {
        val cam = device ?: throw IllegalStateException("Camera is not open")
        val ir = reader ?: throw IllegalStateException("RAW reader is not open")
        val c = manager.getCameraCharacteristics(cameraId ?: throw IllegalStateException("No camera ID"))
        val req = cam.createCaptureRequest(CameraDevice.TEMPLATE_MANUAL)
        req.addTarget(ir.surface)
        req.set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO)
        req.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF)
        req.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, 0)
        req.set(CaptureRequest.CONTROL_AWB_MODE, CameraMetadata.CONTROL_AWB_MODE_OFF)
        req.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF)
        req.set(CaptureRequest.CONTROL_AE_ANTIBANDING_MODE, CameraMetadata.CONTROL_AE_ANTIBANDING_MODE_OFF)
        req.set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE, CameraMetadata.CONTROL_VIDEO_STABILIZATION_MODE_OFF)
        req.set(CaptureRequest.SENSOR_EXPOSURE_TIME, exposureNs)
        req.set(CaptureRequest.SENSOR_SENSITIVITY, iso)
        req.set(CaptureRequest.SENSOR_FRAME_DURATION, max(exposureNs + 2_000_000L, 33_333_333L))

        val minFocus = c.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 0f
        val focusDistance = if (minFocus > 0f) min(4.0f, minFocus) else 0f
        req.set(CaptureRequest.LENS_FOCUS_DISTANCE, focusDistance)

        val ois = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION)
        if (ois?.contains(CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_OFF) == true) {
            req.set(CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE, CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_OFF)
        }
        req.set(CaptureRequest.NOISE_REDUCTION_MODE, CameraMetadata.NOISE_REDUCTION_MODE_OFF)
        req.set(CaptureRequest.EDGE_MODE, CameraMetadata.EDGE_MODE_OFF)
        req.set(CaptureRequest.HOT_PIXEL_MODE, CameraMetadata.HOT_PIXEL_MODE_OFF)
        req.set(CaptureRequest.BLACK_LEVEL_LOCK, true)
        // Manual capture locks (locked exposure/white balance/lens/tone):
        // no post-RAW digital boost, no colour-aberration correction, AWB locked,
        // and a linear tone map when the camera offers curve points. Each key is
        // optional, so a camera that rejects one still measures.
        try {
            req.set(CaptureRequest.CONTROL_POST_RAW_SENSITIVITY_BOOST, 100)
        } catch (_: Exception) {
        }
        try {
            req.set(CaptureRequest.COLOR_CORRECTION_ABERRATION_MODE, CameraMetadata.COLOR_CORRECTION_ABERRATION_MODE_OFF)
        } catch (_: Exception) {
        }
        try {
            req.set(CaptureRequest.CONTROL_AWB_LOCK, true)
        } catch (_: Exception) {
        }
        try {
            val modes = c.get(CameraCharacteristics.TONEMAP_AVAILABLE_TONE_MAP_MODES)
            val points = c.get(CameraCharacteristics.TONEMAP_MAX_CURVE_POINTS) ?: 0
            if (points >= 2 && modes?.contains(CameraMetadata.TONEMAP_MODE_CONTRAST_CURVE) == true) {
                val linear = floatArrayOf(0f, 0f, 1f, 1f)
                req.set(CaptureRequest.TONEMAP_MODE, CameraMetadata.TONEMAP_MODE_CONTRAST_CURVE)
                req.set(CaptureRequest.TONEMAP_CURVE, TonemapCurve(linear, linear, linear))
            }
        } catch (_: Exception) {
        }
        return req.build()
    }

    fun measure(
        patchId: Int,
        exposureMs: Double,
        iso: Int?,
        frames: Int,
        windowFraction: Double,
        reply: (JSONObject) -> Unit,
    ) {
        post {
            // There is one camera pipeline and one job slot. Reject a second
            // request while a job is active, and answer the rejected request, so
            // the first job's reply is never overwritten and lost.
            if (job != null) {
                reply(errorJson(patchId, "BUSY", "A measurement is already running on the phone. Wait for it to finish and retry."))
                return@post
            }
            if (!exposureMs.isFinite() || exposureMs <= 0.0) {
                reply(errorJson(patchId, "BAD_EXPOSURE", "exposureMs must be a finite positive number."))
                return@post
            }
            if (!windowFraction.isFinite()) {
                reply(errorJson(patchId, "BAD_WINDOW", "windowFraction must be a finite number."))
                return@post
            }
            val cam = device
            val s = session
            if (cam == null || s == null) {
                reply(errorJson(patchId, "NOT_OPEN", "The RAW camera is not open. Open it and try again."))
                return@post
            }
            val c = manager.getCameraCharacteristics(cameraId ?: "")
            val expRange = c.get(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE)
            val isoRange = c.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE)
            val requestedIso = (iso ?: isoRange?.lower ?: 100).coerceIn(isoRange?.lower ?: 1, isoRange?.upper ?: 100000)
            var exposureNs = (exposureMs.coerceAtLeast(0.0) * 1_000_000.0).toLong()
            if (expRange != null) exposureNs = exposureNs.coerceIn(expRange.lower, expRange.upper)

            series.clear()
            resultsSeen = 0
            imagesSeen = 0
            lastResult = null
            worstClipPct = 0.0
            job = Job(
                patchId = patchId,
                exposureNs = exposureNs,
                iso = requestedIso,
                frames = frames.coerceIn(1, 32),
                windowFraction = windowFraction.coerceIn(0.05, 1.0),
                reply = reply,
            )
            VincentLog.i("Camera", "measure patch=$patchId request exp=${"%.2f".format(exposureNs / 1_000_000.0)} ms ISO=$requestedIso frames=${frames.coerceIn(1, 32)} window=$windowFraction")

            val request = try {
                buildRequest(exposureNs, requestedIso)
            } catch (e: Exception) {
                job = null
                VincentLog.e("Camera", "buildRequest failed: ${e.message}")
                reply(errorJson(patchId, "REQUEST_FAILED", e.message ?: "Could not build the capture request."))
                return@post
            }
            try {
                // Drop frames still in flight from the previous exposure, then start clean.
                s.stopRepeating()
                try {
                    s.abortCaptures()
                } catch (_: Exception) {
                }
                val r = reader
                if (r != null) {
                    try {
                        while (true) {
                            val old = r.acquireLatestImage() ?: break
                            old.close()
                        }
                    } catch (_: Exception) {
                    }
                }
                s.setRepeatingRequest(request, captureCallback, ensureThread())
            } catch (e: Exception) {
                job = null
                VincentLog.e("Camera", "setRepeatingRequest failed: ${e.message}")
                reply(errorJson(patchId, "REQUEST_FAILED", e.message ?: "The camera rejected the capture request."))
            }
        }
    }

    private fun errorJson(patchId: Int, code: String, message: String): JSONObject =
        JSONObject().put("type", "error").put("patchId", patchId).put("code", code).put("message", message)

    private fun stopRepeatingQuietly() {
        try {
            session?.stopRepeating()
        } catch (_: Exception) {
        }
        // When a measurement ends and the preview is on, go back to the preview stream.
        if (previewActive && job == null) startPreviewRequest()
    }

    /* ------------------------------------------------------------------ */
    /* Camera preview (framing aid only)                                   */
    /* ------------------------------------------------------------------ */

    /** Start the small JPEG preview stream shown in the phone UI. */
    fun startPreview() {
        post {
            previewActive = true
            if (device != null && session != null) {
                if (previewReader == null) {
                    previewActive = false
                    emit(previewError("PREVIEW_UNSUPPORTED", "This camera offers no preview stream next to the RAW stream."))
                    return@post
                }
                if (job == null) startPreviewRequest()
                emit(JSONObject().put("type", "preview-state").put("on", true).put("width", previewSize?.width ?: 0).put("height", previewSize?.height ?: 0))
                return@post
            }
            // The preview reader is created when the camera opens, so open first.
            open { res ->
                if (!res.optBoolean("ok") || !previewActive) {
                    previewActive = false
                    if (!res.optBoolean("ok")) {
                        emit(previewError(res.optString("code", "NOT_OPEN"), res.optString("message", "The camera could not open.")))
                    }
                    return@open
                }
                if (previewReader == null) {
                    previewActive = false
                    emit(previewError("PREVIEW_UNSUPPORTED", "This camera offers no preview stream next to the RAW stream."))
                    return@open
                }
                startPreviewRequest()
                emit(JSONObject().put("type", "preview-state").put("on", true).put("width", previewSize?.width ?: 0).put("height", previewSize?.height ?: 0))
            }
        }
    }

    private fun previewError(code: String, message: String): JSONObject =
        JSONObject().put("type", "preview-error").put("code", code).put("message", message)

    fun stopPreview() {
        post {
            previewActive = false
            if (job == null) {
                try {
                    session?.stopRepeating()
                } catch (_: Exception) {
                }
            }
            drainPreview()
            emit(JSONObject().put("type", "preview-state").put("on", false))
            VincentLog.i("Camera", "preview stopped")
        }
    }

    private fun drainPreview() {
        val pr = previewReader ?: return
        try {
            while (true) {
                val old = pr.acquireLatestImage() ?: break
                old.close()
            }
        } catch (_: Exception) {
        }
    }

    /** Repeating preview request: auto exposure and white balance, focus at the closest distance (the screen is near). */
    private fun startPreviewRequest() {
        val cam = device ?: return
        val s = session ?: return
        val pr = previewReader ?: return
        try {
            val c = manager.getCameraCharacteristics(cameraId ?: return)
            val req = cam.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW)
            req.addTarget(pr.surface)
            req.set(CaptureRequest.CONTROL_MODE, CameraMetadata.CONTROL_MODE_AUTO)
            req.set(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_ON)
            req.set(CaptureRequest.CONTROL_AWB_MODE, CameraMetadata.CONTROL_AWB_MODE_AUTO)
            req.set(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF)
            req.set(CaptureRequest.CONTROL_AE_ANTIBANDING_MODE, CameraMetadata.CONTROL_AE_ANTIBANDING_MODE_AUTO)
            req.set(CaptureRequest.FLASH_MODE, CameraMetadata.FLASH_MODE_OFF)
            val minFocus = c.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 0f
            if (minFocus > 0f) req.set(CaptureRequest.LENS_FOCUS_DISTANCE, minFocus)
            val ois = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION)
            if (ois?.contains(CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_OFF) == true) {
                req.set(CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE, CameraMetadata.LENS_OPTICAL_STABILIZATION_MODE_OFF)
            }
            drainPreview()
            s.setRepeatingRequest(req.build(), null, ensureThread())
        } catch (e: Exception) {
            VincentLog.w("Camera", "preview request failed: ${e.message}")
        }
    }

    private fun onPreviewAvailable(pr: ImageReader) {
        val image = try {
            pr.acquireLatestImage()
        } catch (_: Exception) {
            null
        } ?: return
        try {
            // Preview frames are dropped during a measurement and when the preview is off.
            if (!previewActive || job != null) return
            val now = SystemClock.elapsedRealtime()
            if (now - lastPreviewEmitMs < PREVIEW_MIN_INTERVAL_MS) return
            lastPreviewEmitMs = now
            val buf = image.planes[0].buffer
            buf.rewind()
            val bytes = ByteArray(buf.remaining())
            buf.get(bytes)
            // The camera picks its smallest JPEG stream, often 1920x1080. Shrink it for the UI so
            // each frame stays small on the WebView bridge.
            var small = bytes
            var outW = image.width
            var outH = image.height
            try {
                val full = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                if (full != null) {
                    val w = PREVIEW_SEND_WIDTH
                    val h = max(1, (full.height * w) / full.width)
                    val scaled = Bitmap.createScaledBitmap(full, w, h, true)
                    val out = ByteArrayOutputStream()
                    scaled.compress(Bitmap.CompressFormat.JPEG, PREVIEW_JPEG_QUALITY, out)
                    if (scaled != full) scaled.recycle()
                    full.recycle()
                    small = out.toByteArray()
                    outW = w
                    outH = h
                }
            } catch (e: Exception) {
                VincentLog.w("Camera", "preview downscale failed: ${e.message}")
            }
            val b64 = Base64.encodeToString(small, Base64.NO_WRAP)
            emit(JSONObject().put("type", "preview").put("image", "data:image/jpeg;base64,$b64").put("width", outW).put("height", outH))
        } catch (e: Exception) {
            VincentLog.w("Camera", "preview frame failed: ${e.message}")
        } finally {
            try {
                image.close()
            } catch (_: Exception) {
            }
        }
    }

    private val captureCallback = object : CameraCaptureSession.CaptureCallback() {
        override fun onCaptureCompleted(s: CameraCaptureSession, request: CaptureRequest, result: TotalCaptureResult) {
            val j = job ?: return
            lastResult = result
            val appliedExp = result.get(CaptureResult.SENSOR_EXPOSURE_TIME)
            val appliedIso = result.get(CaptureResult.SENSOR_SENSITIVITY)
            val appliedAe = result.get(CaptureResult.CONTROL_AE_MODE)

            // Read back what the camera applied. A mismatch fails the reading.
            if (!j.readbackOk) {
                // Tight exposure tolerance (max(0.1 ms, 1 %)): a 5 % window was 25 % at 4 ms.
                val expTolerance = max(100_000L, (j.exposureNs * 0.01).toLong())
                val expOk = appliedExp != null && abs(appliedExp - j.exposureNs) <= expTolerance
                val isoOk = appliedIso == null || abs(appliedIso - j.iso) <= max(1, (j.iso * 0.05).toInt())
                val aeOk = appliedAe == null || appliedAe == CameraMetadata.CONTROL_AE_MODE_OFF
                if (expOk && isoOk && aeOk) {
                    j.readbackOk = true
                    j.appliedExposureNs = appliedExp ?: j.exposureNs
                    resultsSeen = 0
                    VincentLog.i(
                        "Camera",
                        "read-back ok patch=${j.patchId}: exp=${"%.2f".format((appliedExp ?: -1L) / 1_000_000.0)} ms ISO=${appliedIso ?: -1} AE=${appliedAe ?: -1}",
                    )
                    return
                }
                // Frames from the previous request can arrive late. Wait for fresh frames before failing.
                j.staleResults++
                if (j.staleResults <= MAX_STALE_RESULTS) {
                    VincentLog.i(
                        "Camera",
                        "late frame ignored patch=${j.patchId} (${j.staleResults}/$MAX_STALE_RESULTS): exp=${appliedExp?.div(1_000_000.0) ?: -1} ms",
                    )
                    return
                }
                job = null
                stopRepeatingQuietly()
                val msg = when {
                    !expOk -> "exposure time: requested %.2f ms, camera applied %s".format(
                        j.exposureNs / 1_000_000.0,
                        if (appliedExp == null) "nothing" else "%.2f ms".format(appliedExp / 1_000_000.0),
                    )
                    !isoOk -> "ISO: requested ${j.iso}, camera applied ${appliedIso ?: -1}"
                    else -> "AE mode: requested OFF, camera applied ${appliedAe ?: -1}"
                }
                VincentLog.e("Camera", "read-back mismatch patch=${j.patchId}: $msg")
                j.reply(errorJson(j.patchId, "READBACK_MISMATCH", msg))
                return
            }
            resultsSeen++
        }
    }

    /**
     * The colour-correction gains and transform the pipeline reported for the
     * last frame, or null when the camera did not report them.
     *
     * With AWB off and no gains set by the app these come back as identity, which
     * is what makes the RAW channel values usable as native camera colours.
     */
    private fun colourCorrectionJson(result: TotalCaptureResult?): JSONObject? {
        val gains = try {
            result?.get(CaptureResult.COLOR_CORRECTION_GAINS)
        } catch (_: Exception) {
            null
        }
        val transform = try {
            result?.get(CaptureResult.COLOR_CORRECTION_TRANSFORM)
        } catch (_: Exception) {
            null
        }
        if (gains == null && transform == null) return null
        val out = JSONObject()
        if (gains != null) {
            out.put(
                "gains",
                JSONArray()
                    .put(gains.red.toDouble())
                    .put(gains.greenEven.toDouble())
                    .put(gains.greenOdd.toDouble())
                    .put(gains.blue.toDouble()),
            )
        }
        if (transform != null) {
            val a = JSONArray()
            try {
                for (row in 0 until 3) {
                    for (col in 0 until 3) a.put(transform.getElement(col, row).toDouble())
                }
                out.put("transform", a)
            } catch (_: Exception) {
            }
        }
        return out
    }

    private fun blackLevels(result: TotalCaptureResult?): DoubleArray {
        val dynamic = try {
            result?.get(CaptureResult.SENSOR_DYNAMIC_BLACK_LEVEL)
        } catch (_: Exception) {
            null
        }
        // SENSOR_DYNAMIC_BLACK_LEVEL is a float array in Bayer pattern order.
        // Keep the fractional value: rounding half a code is about 0.05 % of full
        // scale, which matters on shadow patches.
        if (dynamic != null && dynamic.size >= 4) {
            return doubleArrayOf(dynamic[0].toDouble(), dynamic[1].toDouble(), dynamic[2].toDouble(), dynamic[3].toDouble())
        }
        val c = try {
            cameraId?.let { manager.getCameraCharacteristics(it) }
        } catch (_: Exception) {
            null
        }
        val p = c?.get(CameraCharacteristics.SENSOR_BLACK_LEVEL_PATTERN)
        return if (p != null) {
            // Pattern order: (0,0), (1,0), (0,1), (1,1) = top-left, top-right, bottom-left, bottom-right.
            doubleArrayOf(
                p.getOffsetForIndex(0, 0).toDouble(),
                p.getOffsetForIndex(1, 0).toDouble(),
                p.getOffsetForIndex(0, 1).toDouble(),
                p.getOffsetForIndex(1, 1).toDouble(),
            )
        } else {
            doubleArrayOf(0.0, 0.0, 0.0, 0.0)
        }
    }

    private fun onImageAvailable(ir: ImageReader) {
        val image = try {
            ir.acquireLatestImage()
        } catch (_: Exception) {
            null
        } ?: return
        try {
            val j = job ?: return
            // Drop frames until the read-back matched and the stream has settled.
            if (!j.readbackOk || resultsSeen <= SETTLE_FRAMES) return
            val plane = image.planes[0]
            if (plane.pixelStride != 2) {
                job = null
                stopRepeatingQuietly()
                j.reply(errorJson(j.patchId, "RAW_FORMAT", "RAW_SENSOR pixel stride is ${plane.pixelStride} bytes, expected 2."))
                return
            }
            val rowStridePx = plane.rowStride / 2
            val needed = rowStridePx * image.height
            val buffer = plane.buffer.order(ByteOrder.LITTLE_ENDIAN)
            buffer.rewind()
            val sb = buffer.asShortBuffer()
            if (sb.limit() < needed) {
                job = null
                stopRepeatingQuietly()
                j.reply(errorJson(j.patchId, "RAW_BUFFER", "RAW buffer is smaller than the frame: ${sb.limit()} < $needed."))
                return
            }
            // Reuse one frame buffer across frames to keep memory stable.
            var shorts = j.buffer
            if (shorts == null || shorts.size < needed) {
                shorts = ShortArray(needed)
                j.buffer = shorts
            }
            sb.get(shorts, 0, needed)

            val dynamicWhite = try {
                lastResult?.get(CaptureResult.SENSOR_DYNAMIC_WHITE_LEVEL)
            } catch (_: Exception) {
                null
            }
            val wl = dynamicWhite ?: whiteLevel
            val analysis = FrameStats.analyse(
                pixels = shorts,
                width = image.width,
                height = image.height,
                rowStride = rowStridePx,
                windowFraction = j.windowFraction,
                blackLevel = blackLevels(lastResult),
                whiteLevel = wl,
                cfa = cfa,
            )
            series.add(analysis.mean)
            imagesSeen++
            if (analysis.whiteClipPct > 0.05) worstClipPct = max(worstClipPct, analysis.whiteClipPct)
            if (imagesSeen < j.frames) return

            // Done: stop the repeating request and report.
            job = null
            stopRepeatingQuietly()
            val r = series.result()
            val flags = JSONArray()
            if (r.mean.any { it < 0.005 }) flags.put("near-floor")
            if (worstClipPct > 0.05) flags.put("clipped")
            if (r.stdErrorPct > 1.0) flags.put("noisy")
            VincentLog.i(
                "Camera",
                "patch=${j.patchId} done: ${r.frames} frames exp=${"%.2f".format(j.exposureNs / 1_000_000.0)} ms ISO=${j.iso} " +
                    "mean=${r.mean.joinToString("/") { "%.4f".format(it) }} se=${"%.2f".format(r.stdErrorPct)}% noise=${"%.3f".format(r.noisePct)}% " +
                    "clip=${"%.2f".format(worstClipPct)}% flags=$flags",
            )
            j.reply(
                JSONObject()
                    .put("type", "reading")
                    .put("patchId", j.patchId)
                    .put("frames", r.frames)
                    // The exposure the camera reports in the capture result: the PC computes rates from it.
                    .put("exposureMs", (if (j.appliedExposureNs > 0L) j.appliedExposureNs else j.exposureNs) / 1_000_000.0)
                    .put("mean", JSONArray().put(r.mean[0]).put(r.mean[1]).put(r.mean[2]))
                    .put("stdErrorPct", r.stdErrorPct)
                    .put("noisePct", r.noisePct)
                    .put("whiteClipPct", worstClipPct)
                    .put("flags", flags)
                    // ISO the camera applied: channel rates are only comparable
                    // across readings while this stays constant.
                    .put("iso", j.iso)
                    // Colour-correction metadata the pipeline reported. The PC
                    // verifies these are identity before treating the RAW values
                    // as native camera colours for any colour claim.
                    .put("colorCorrection", colourCorrectionJson(lastResult))
                    // Sensor temperature is not exposed by Camera2. Negative means "not available".
                    .put("temperatureC", -1.0),
            )
        } catch (e: Exception) {
            val j = job
            job = null
            stopRepeatingQuietly()
            VincentLog.e("Camera", "frame analysis failed: ${e.message}")
            j?.reply(errorJson(j.patchId, "FRAME_FAILED", e.message ?: "Could not analyse the RAW frame."))
        } finally {
            try {
                image.close()
            } catch (_: Exception) {
            }
        }
    }

    /** Set by the bridge so engine events also reach the web UI. */
    var onEvent: ((JSONObject) -> Unit)? = null

    private fun emit(json: JSONObject) {
        onEvent?.invoke(json)
    }

    companion object {
        /** Frames let through after a verified read-back, before RAW frames are averaged. */
        const val SETTLE_FRAMES = 2
        /** Late results tolerated after an exposure change before the read-back fails. */
        const val MAX_STALE_RESULTS = 12
        /** Minimum time between two preview frames sent to the UI. */
        const val PREVIEW_MIN_INTERVAL_MS = 250L
        /** Width of the preview frames sent to the UI. */
        const val PREVIEW_SEND_WIDTH = 640
        const val PREVIEW_JPEG_QUALITY = 70
    }
}
