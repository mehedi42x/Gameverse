plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.gameverse.app"
    compileSdk = 35
    // Pinned so local Studio, CI (.github/workflows/android-native-apk.yml)
    // and the CMake/Vulkan build all use the same NDK.
    ndkVersion = "26.1.10909125"

    defaultConfig {
        // Distinct applicationId suffix while this is a scaffold, so it can
        // be installed side-by-side with the shipping Capacitor APK and can
        // never silently overwrite it. Drop the suffix at cut-over.
        applicationId = "com.gameverse.app.kotlin"
        minSdk = 24
        targetSdk = 35
        versionCode = 2
        versionName = "0.3.0-native-session"

        ndk {
            abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }
        externalNativeBuild {
            cmake {
                cppFlags += listOf("-std=c++20", "-Wall", "-Wextra")
                // Static libc++: C++20 std::span/string/vector without
                // shipping a separate libc++_shared.so per ABI.
                arguments += "-DANDROID_STL=c++_static"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    buildFeatures {
        compose = true
    }

    // Protected Boy/Girl assets + engine control icons: single source
    // in the Capacitor app's asset tree, bundled read-only here so
    // the native host never carries a second copy that can drift.
    sourceSets {
        getByName("main") {
            assets.srcDirs("src/main/assets", "../../android/www/assets")
        }
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
}
