package com.gameverse.app.nativebridge

/**
 * JNI bridge stub to the native C++20 runtime (repo `native/` engine:
 * gv::Engine / Scene / Physics). The matching C++ side lives in
 * app/src/main/cpp/jni_bridge.cpp and is currently a stub: it reports its
 * version and refuses to launch, so no screen can claim gameplay works
 * before the engine is actually linked and device-tested.
 *
 * Platform rules that must hold when this is wired for real:
 * - exactly two protected default characters (Boy/Girl), movement/animation
 *   platform-controlled — games supply scenes, never character code;
 * - gameplay landscape, app shell portrait;
 * - server-authoritative multiplayer, proximity-only voice.
 */
object NativeRuntime {

    /** True only if libgv_runtime.so loaded. False in plain JVM/unit runs. */
    val isLibraryLoaded: Boolean = try {
        System.loadLibrary("gv_runtime")
        true
    } catch (e: UnsatisfiedLinkError) {
        false
    }

    fun version(): String =
        if (isLibraryLoaded) nativeVersion() else "native runtime not bundled"

    /**
     * Attempts to start a downloaded package. Returns false while the
     * bridge is a stub; callers must surface that honestly in the UI.
     */
    fun launchGame(packagePath: String, entryScene: String, characterType: String): Boolean =
        isLibraryLoaded && nativeLaunchGame(packagePath, entryScene, characterType)

    fun onPause() {
        if (isLibraryLoaded) nativeOnPause()
    }

    fun onResume() {
        if (isLibraryLoaded) nativeOnResume()
    }

    fun onDestroy() {
        if (isLibraryLoaded) nativeOnDestroy()
    }

    @JvmStatic
    private external fun nativeVersion(): String

    @JvmStatic
    private external fun nativeLaunchGame(
        packagePath: String,
        entryScene: String,
        characterType: String,
    ): Boolean

    @JvmStatic
    private external fun nativeOnPause()

    @JvmStatic
    private external fun nativeOnResume()

    @JvmStatic
    private external fun nativeOnDestroy()
}
