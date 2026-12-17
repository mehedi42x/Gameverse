package com.gameverse.app.nativebridge

import android.view.Surface

/**
 * JNI bridge to the native host (app/src/main/cpp/jni_bridge.cpp):
 * Vulkan renderer (vulkan_renderer.cpp), AAudio backend
 * (aaudio_backend.cpp, implementing gv::audio::IAudioBackend), input
 * state (input_state.hpp), .gvpkg structural verifier (gv/gvpkg.hpp).
 *
 * Scope: [launchGame] loads the downloaded package (v1 scene JSON
 * or .gvpkg v2) into the native session + runtime kernel (declared
 * variables/formulas/zones/events/input actions/quests/save) and
 * the frame loop ticks both from the engine HUD controls and
 * presents the textured Vulkan scene with the GPU/CPU-skinned
 * protected Boy/Girl character. Device verification is still
 * required before any gameplay claim; status strings from native
 * say exactly which path presented. Voice media transport
 * (WebRTC) is not bundled; join fails closed.
 *
 * Platform rules that must hold as this grows:
 * - exactly two protected default characters (Boy/Girl), movement/
 *   animation platform-controlled — games supply scenes, never
 *   character code;
 * - gameplay landscape, app shell portrait;
 * - server-authoritative multiplayer, proximity-only voice.
 */
object NativeRuntime {

    /** drawFrame result codes, mirrored from VulkanRenderer (C++). */
    const val DRAW_OK = 0
    const val DRAW_NOT_READY = 1
    const val DRAW_UNAVAILABLE = 2
    const val DRAW_ERROR = 3

    /** Logical gamepad axis indices, mirrored from PadAxis (C++). */
    const val AXIS_LEFT_X = 0
    const val AXIS_LEFT_Y = 1
    const val AXIS_RIGHT_X = 2
    const val AXIS_RIGHT_Y = 3
    const val AXIS_HAT_X = 4
    const val AXIS_HAT_Y = 5
    const val AXIS_TRIGGER_L = 6
    const val AXIS_TRIGGER_R = 7

    /** True only if libgv_runtime.so loaded. False in plain JVM/unit runs. */
    val isLibraryLoaded: Boolean = try {
        System.loadLibrary("gv_runtime")
        true
    } catch (e: UnsatisfiedLinkError) {
        false
    }

    /**
     * Arm native crash breadcrumbs + signal handler writing to
     * [path] (app-private file; see crash_capture.hpp). The next
     * launch shows the recorded stage/signal instead of a silent
     * close.
     */
    fun setCrashLogPath(path: String) {
        if (isLibraryLoaded) nativeSetCrashLogPath(path)
    }

    fun version(): String =
        if (isLibraryLoaded) nativeVersion() else "native runtime not bundled"

    /**
     * Loads a downloaded package into the native session + kernel
     * (character must be boy/girl). Returns false when the package
     * cannot be loaded — the caller must not open the host or claim
     * the game started. Empty [packagePath] is the Settings
     * native-host test entry (no session, MVP scene).
     */
    fun launchGame(packagePath: String, entryScene: String, characterType: String): Boolean =
        isLibraryLoaded && nativeLaunchGame(packagePath, entryScene, characterType)

    /**
     * Structural verification of a native .gvpkg v2 container in C++
     * (gv/gvpkg.hpp): magic, bounds, section table, asset index. Hash
     * verification against the server manifest happens in the download
     * client before this is ever called.
     */
    fun verifyNativePackage(packagePath: String): Boolean =
        isLibraryLoaded && nativeVerifyPackage(packagePath)

    /**
     * True when libvulkan is present and reports an instance version.
     * Probed via dlopen so the answer reflects the device; the
     * renderer additionally fails honestly at attach time when no
     * usable device/queue exists. Never assume Vulkan from API level.
     */
    fun vulkanAvailable(): Boolean = isLibraryLoaded && nativeVulkanAvailable()

    // ---- surface / rendering (GameActivity + GameSurfaceView) ----

    /** Attach the renderer to a Surface. True only if Vulkan is ready. */
    fun attachSurface(surface: Surface): Boolean =
        isLibraryLoaded && nativeAttachSurface(surface)

    fun detachSurface() {
        if (isLibraryLoaded) nativeDetachSurface()
    }

    fun surfaceChanged(width: Int, height: Int) {
        if (isLibraryLoaded) nativeSurfaceChanged(width, height)
    }

    /** Render+present one frame. Returns a DRAW_* code. */
    fun renderFrame(dtSeconds: Float): Int =
        if (isLibraryLoaded) nativeRenderFrame(dtSeconds) else DRAW_UNAVAILABLE

    fun rendererStatus(): String =
        if (isLibraryLoaded) nativeRendererStatus() else "native runtime not bundled"

    // ---- input (forwarded by GameSurfaceView / GameActivity) ----

    /** x/y normalised 0..1. Action = MotionEvent masked action. */
    fun onTouch(action: Int, pointerId: Int, x: Float, y: Float, pressure: Float, eventTimeMs: Long) {
        if (isLibraryLoaded) nativeOnTouch(action, pointerId, x, y, pressure, eventTimeMs)
    }

    /** True when the keycode mapped to a logical gamepad button. */
    fun onKey(keyCode: Int, action: Int, repeatCount: Int): Boolean =
        isLibraryLoaded && nativeOnKey(keyCode, action, repeatCount)

    /** axisIndex is one of the AXIS_* constants. */
    fun onAxis(axisIndex: Int, value: Float) {
        if (isLibraryLoaded) nativeOnAxis(axisIndex, value)
    }

    fun inputStatus(): String =
        if (isLibraryLoaded) nativeInputStatus() else "input: native runtime not bundled"

    // ---- audio (AAudio; unavailable before API 26) ----

    fun audioStart(): Boolean = isLibraryLoaded && nativeAudioStart()

    fun audioStop() {
        if (isLibraryLoaded) nativeAudioStop()
    }

    fun audioStatus(): String =
        if (isLibraryLoaded) nativeAudioStatus() else "audio: native runtime not bundled"

    /** Sine test tone mixed over game audio; false if stream closed. */
    fun playTone(frequencyHz: Float, durationMs: Int, gain: Float): Boolean =
        isLibraryLoaded && nativePlayTone(frequencyHz, durationMs, gain)

    // ---- game session / HUD / voice ----

    /** Engine control button bits for [setControls], mirrored in C++. */
    const val BTN_JUMP = 1
    const val BTN_RUN = 2
    const val BTN_SIT = 4
    const val BTN_LIE = 8
    const val BTN_CONTEXT = 16

    /** Quality tiers for [setSettings]: 0 Low, 1 Medium, 2 High, 3 Ultra. */
    const val QUALITY_LOW = 0
    const val QUALITY_MEDIUM = 1
    const val QUALITY_HIGH = 2
    const val QUALITY_ULTRA = 3

    /**
     * Engine HUD controls -> native session. Joystick -1..1 (Y up =
     * forward); camera deltas are normalised drag accumulated until
     * the next frame tick; [buttons] is a BTN_* bitmask (level state,
     * native derives press edges + Run/Sit/Lie rules).
     */
    fun setControls(
        joystickX: Float,
        joystickY: Float,
        cameraDX: Float,
        cameraDY: Float,
        buttons: Int,
    ) {
        if (isLibraryLoaded) {
            nativeSetControls(joystickX, joystickY, cameraDX, cameraDY, buttons)
        }
    }

    /** Platform settings (never game-declared) -> native session. */
    fun setSettings(
        qualityTier: Int,
        cameraPercent: Float,
        sensitivity: Float,
        follow: Boolean,
        voiceEnabled: Boolean,
    ) {
        if (isLibraryLoaded) {
            nativeSetSettings(qualityTier, cameraPercent, sensitivity, follow, voiceEnabled)
        }
    }

    fun sessionStatus(): String =
        if (isLibraryLoaded) nativeSessionStatus() else "session: native runtime not bundled"

    /**
     * Declared HUD elements with host-resolved values as a JSON array
     * string: [{id,kind,label,anchor,value,max}]. Empty array when no
     * session or the game declares no HUD.
     */
    fun hudJson(): String = if (isLibraryLoaded) nativeHudJson() else "[]"

    /** Game-declared context-action label, or "" when none declared. */
    fun contextLabel(): String = if (isLibraryLoaded) nativeContextLabel() else ""

    /**
     * Bundled protected Boy/Girl asset bytes (APK assets, never from
     * a game package). True when parsed + pose-sampled natively.
     */
    fun loadCharacter(bytes: ByteArray): Boolean =
        isLibraryLoaded && nativeLoadCharacter(bytes)

    /**
     * Decoded Boy/Girl atlas texture (RGBA8, row-major) from the
     * bundled boy/girl-rigged.webp. Without it the character renders
     * with a neutral fallback atlas and native status says so.
     */
    fun loadCharacterTexture(rgba: ByteArray, width: Int, height: Int): Boolean =
        isLibraryLoaded && nativeLoadCharacterTexture(rgba, width, height)

    /**
     * Join proximity voice for exactly this game+lobby. Fails closed
     * without mic permission or a bundled media transport (none yet):
     * false means voice is NOT live, whatever the HUD shows.
     */
    fun voiceJoin(gameId: String, lobbyId: String, micPermission: Boolean): Boolean =
        isLibraryLoaded && nativeVoiceJoin(gameId, lobbyId, micPermission)

    fun voiceLeave() {
        if (isLibraryLoaded) nativeVoiceLeave()
    }

    /** True only when joined and the mute state was applied. */
    fun voiceSetMuted(muted: Boolean): Boolean =
        isLibraryLoaded && nativeVoiceSetMuted(muted)

    fun voiceSetSpeakerMuted(muted: Boolean) {
        if (isLibraryLoaded) nativeVoiceSetSpeakerMuted(muted)
    }

    fun voiceStatus(): String =
        if (isLibraryLoaded) nativeVoiceStatus() else "voice: native runtime not bundled"

    // ---- lifecycle ----

    fun onPause() {
        if (isLibraryLoaded) nativeOnPause()
    }

    fun onResume() {
        if (isLibraryLoaded) nativeOnResume()
    }

    /** Full native teardown. GameActivity calls this when finishing. */
    fun onDestroy() {
        if (isLibraryLoaded) nativeOnDestroy()
    }

    @JvmStatic
    private external fun nativeSetCrashLogPath(path: String)

    @JvmStatic
    private external fun nativeVersion(): String

    @JvmStatic
    private external fun nativeLaunchGame(
        packagePath: String,
        entryScene: String,
        characterType: String,
    ): Boolean

    @JvmStatic
    private external fun nativeVerifyPackage(packagePath: String): Boolean

    @JvmStatic
    private external fun nativeVulkanAvailable(): Boolean

    @JvmStatic
    private external fun nativeAttachSurface(surface: Surface): Boolean

    @JvmStatic
    private external fun nativeDetachSurface()

    @JvmStatic
    private external fun nativeSurfaceChanged(width: Int, height: Int)

    @JvmStatic
    private external fun nativeRenderFrame(dtSeconds: Float): Int

    @JvmStatic
    private external fun nativeRendererStatus(): String

    @JvmStatic
    private external fun nativeOnTouch(
        action: Int,
        pointerId: Int,
        x: Float,
        y: Float,
        pressure: Float,
        eventTimeMs: Long,
    )

    @JvmStatic
    private external fun nativeOnKey(keyCode: Int, action: Int, repeatCount: Int): Boolean

    @JvmStatic
    private external fun nativeOnAxis(axisIndex: Int, value: Float)

    @JvmStatic
    private external fun nativeInputStatus(): String

    @JvmStatic
    private external fun nativeAudioStart(): Boolean

    @JvmStatic
    private external fun nativeAudioStop()

    @JvmStatic
    private external fun nativeAudioStatus(): String

    @JvmStatic
    private external fun nativePlayTone(frequencyHz: Float, durationMs: Int, gain: Float): Boolean

    @JvmStatic
    private external fun nativeSetControls(
        joystickX: Float,
        joystickY: Float,
        cameraDX: Float,
        cameraDY: Float,
        buttons: Int,
    )

    @JvmStatic
    private external fun nativeSetSettings(
        qualityTier: Int,
        cameraPercent: Float,
        sensitivity: Float,
        follow: Boolean,
        voiceEnabled: Boolean,
    )

    @JvmStatic
    private external fun nativeSessionStatus(): String

    @JvmStatic
    private external fun nativeHudJson(): String

    @JvmStatic
    private external fun nativeContextLabel(): String

    @JvmStatic
    private external fun nativeLoadCharacter(bytes: ByteArray): Boolean

    @JvmStatic
    private external fun nativeLoadCharacterTexture(
        rgba: ByteArray,
        width: Int,
        height: Int,
    ): Boolean

    @JvmStatic
    private external fun nativeVoiceJoin(
        gameId: String,
        lobbyId: String,
        micPermission: Boolean,
    ): Boolean

    @JvmStatic
    private external fun nativeVoiceLeave()

    @JvmStatic
    private external fun nativeVoiceSetMuted(muted: Boolean): Boolean

    @JvmStatic
    private external fun nativeVoiceSetSpeakerMuted(muted: Boolean)

    @JvmStatic
    private external fun nativeVoiceStatus(): String

    @JvmStatic
    private external fun nativeOnPause()

    @JvmStatic
    private external fun nativeOnResume()

    @JvmStatic
    private external fun nativeOnDestroy()
}
