// JNI bridge stub between the Kotlin shell and the native C++20 runtime
// (repo-root native/: gv::Engine, Scene, Physics, renderer).
//
// Honest stub: reports a version, refuses to launch. Nothing here may
// pretend gameplay exists until the engine is linked and device-tested.
#include <jni.h>
#include <android/log.h>

#define GV_LOG(...) __android_log_print(ANDROID_LOG_INFO, "gv_runtime", __VA_ARGS__)

extern "C" {

JNIEXPORT jstring JNICALL
Java_com_gameverse_app_nativebridge_NativeRuntime_nativeVersion(JNIEnv* env, jclass) {
    return env->NewStringUTF("gv-runtime-stub 0.1.0 (engine not linked yet)");
}

JNIEXPORT jboolean JNICALL
Java_com_gameverse_app_nativebridge_NativeRuntime_nativeLaunchGame(
        JNIEnv* env, jclass, jstring packagePath, jstring entryScene, jstring characterType) {
    const char* path = env->GetStringUTFChars(packagePath, nullptr);
    const char* scene = env->GetStringUTFChars(entryScene, nullptr);
    const char* character = env->GetStringUTFChars(characterType, nullptr);
    GV_LOG("launch requested (stub): package=%s scene=%s character=%s",
           path != nullptr ? path : "?",
           scene != nullptr ? scene : "?",
           character != nullptr ? character : "?");
    if (path != nullptr) env->ReleaseStringUTFChars(packagePath, path);
    if (scene != nullptr) env->ReleaseStringUTFChars(entryScene, scene);
    if (character != nullptr) env->ReleaseStringUTFChars(characterType, character);
    // TODO(phase7): construct gv::Engine, load the verified package scene,
    // switch to landscape gameplay surface, join the server-authoritative
    // room. Until then: not launched.
    return JNI_FALSE;
}

JNIEXPORT void JNICALL
Java_com_gameverse_app_nativebridge_NativeRuntime_nativeOnPause(JNIEnv*, jclass) {
    GV_LOG("onPause (stub)");
}

JNIEXPORT void JNICALL
Java_com_gameverse_app_nativebridge_NativeRuntime_nativeOnResume(JNIEnv*, jclass) {
    GV_LOG("onResume (stub)");
}

JNIEXPORT void JNICALL
Java_com_gameverse_app_nativebridge_NativeRuntime_nativeOnDestroy(JNIEnv*, jclass) {
    GV_LOG("onDestroy (stub)");
}

}  // extern "C"
