package com.gameverse.app.core

import android.content.Context
import com.gameverse.app.nativebridge.NativeRuntime
import java.io.File

/**
 * In-app crash/error capture so a launch failure shows its reason
 * instead of the app silently closing.
 *
 * Two channels, one file (filesDir/last_crash.txt):
 *  - Java/Kotlin uncaught exceptions: the handler below writes the
 *    exception + stack, then delegates to the previous handler (the
 *    process still dies, but the next launch shows why).
 *  - Native crashes: native breadcrumbs record the last launch
 *    stage into the same file and a signal handler appends
 *    "CRASH: native signal N at stage: ..." (crash_capture.hpp).
 * MainActivity reads the file on launch: a CRASH/Java entry is shown
 * in a dialog and cleared; a lone stage line (clean exit) is dropped.
 */
object CrashCapture {

    private var installed = false

    fun file(context: Context): File = File(context.filesDir, "last_crash.txt")

    fun install(context: Context) {
        // Native side first: arm breadcrumbs + signal handler even if
        // the Java handler was already installed by another activity.
        NativeRuntime.setCrashLogPath(file(context).absolutePath)
        if (installed) return
        installed = true
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        val appContext = context.applicationContext
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                file(appContext).writeText(
                    buildString {
                        appendLine("CRASH: Java exception on thread ${thread.name}")
                        appendLine(error.toString())
                        appendLine(error.stackTraceToString())
                        runCatching {
                            appendLine("native: ${NativeRuntime.rendererStatus()}")
                            appendLine("session: ${NativeRuntime.sessionStatus()}")
                        }
                    },
                )
            } catch (e: Exception) {
                // Recording must never mask the original crash.
            }
            previous?.uncaughtException(thread, error)
        }
    }

    /**
     * Returns the recorded crash reason to show the user, or null
     * when the file only holds a clean-exit stage line. Clears the
     * file either way so it is shown once.
     */
    fun consumeLastCrash(context: Context): String? {
        val f = file(context)
        if (!f.exists()) return null
        val text = runCatching { f.readText() }.getOrDefault("")
        runCatching { f.delete() }
        if (!text.contains("CRASH")) return null
        // Keep the dialog readable: headline + first stack lines.
        return text.lines().take(14).joinToString("\n").trim()
    }
}
