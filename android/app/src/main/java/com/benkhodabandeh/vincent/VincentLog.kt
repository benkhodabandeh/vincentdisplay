package com.benkhodabandeh.vincent

import android.content.Context
import android.os.Build
import android.util.Log
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * File log for the Android capture app.
 *
 * Lines go to logcat and to a text file the user can read or send back:
 *   /sdcard/Android/data/com.benkhodabandeh.vincent/files/logs/vincent.log
 * The file rotates to vincent.prev.log when it passes 1 MB on app start.
 */
object VincentLog {
    private val lock = Any()
    private val fmt = SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US)
    private var file: File? = null

    val path: String
        get() = file?.absolutePath ?: "(not ready)"

    fun init(context: Context) {
        synchronized(lock) {
            if (file == null) {
                val base = try {
                    context.getExternalFilesDir(null)
                } catch (_: Exception) {
                    null
                } ?: context.filesDir
                val dir = File(base, "logs").apply { mkdirs() }
                val f = File(dir, "vincent.log")
                try {
                    if (f.exists() && f.length() > 1_000_000L) {
                        val old = File(dir, "vincent.prev.log")
                        if (old.exists()) old.delete()
                        f.renameTo(old)
                    }
                } catch (_: Exception) {
                }
                file = f
            }
        }
        i("App", "---- app start ---- ${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT}) · log ${path}")
    }

    fun i(tag: String, msg: String) = write("I", tag, msg)
    fun w(tag: String, msg: String) = write("W", tag, msg)
    fun e(tag: String, msg: String) = write("E", tag, msg)

    private fun write(level: String, tag: String, msg: String) {
        val line = "${fmt.format(Date())} $level/$tag: $msg"
        try {
            val prio = when (level) {
                "E" -> Log.ERROR
                "W" -> Log.WARN
                else -> Log.INFO
            }
            Log.println(prio, "Vincent/$tag", msg)
        } catch (_: Exception) {
        }
        synchronized(lock) {
            val f = file ?: return
            try {
                f.appendText(line + "\n")
            } catch (_: Exception) {
            }
        }
    }

    /** Last [maxLines] lines of the log, for the in-app log viewer. */
    fun tail(maxLines: Int): String {
        val f = file ?: return ""
        return try {
            val lines = f.readLines()
            lines.takeLast(maxLines.coerceIn(1, 400)).joinToString("\n")
        } catch (_: Exception) {
            ""
        }
    }
}
