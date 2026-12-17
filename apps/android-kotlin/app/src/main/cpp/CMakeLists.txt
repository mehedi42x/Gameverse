cmake_minimum_required(VERSION 3.22.1)
project(gv_runtime CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Native host: JNI bridge + Vulkan renderer + AAudio backend + input,
# plus header-only engine interfaces from the repo-root native/ tree
# (gv/audio.hpp, gv/gvpkg.hpp, gv/cloud_download.hpp). Do not copy
# those headers here. Engine sources (native/engine/src/engine.cpp)
# join this target when package scene loading lands.
#
# Vulkan: GV_ENABLE_VULKAN=ON (default) compiles the real renderer
# and links the NDK libvulkan loader stub. The loader library ships
# with Android API 24+ even on devices without a Vulkan driver;
# instance/device creation then fails and the renderer reports
# Unavailable, so the Kotlin layer draws its honest CPU fallback.
# OFF compiles vulkan_renderer_stub.cpp instead (always Unavailable)
# and the dlopen capability probe in jni_bridge.cpp returns false.
option(GV_ENABLE_VULKAN "Enable Vulkan renderer path" ON)
option(GV_HOST_TESTS "Build desktop host tests (no Android/NDK)" OFF)

if(GV_HOST_TESTS AND NOT ANDROID)
    # Desktop-only: platform-free headers (math/input/audio ring/SPIR-V).
    add_executable(gv_host_test tests/host_test.cpp)
    target_compile_options(gv_host_test PRIVATE -Wall -Wextra -Wpedantic)
    enable_testing()
    add_test(NAME gv_host_test COMMAND gv_host_test)
    return()
endif()

set(GV_HOST_SOURCES
    jni_bridge.cpp
    aaudio_backend.cpp
    # Generic runtime kernel + save (declared game logic execution).
    ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../native/runtime/src/kernel.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../native/runtime/src/save.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../native/runtime/src/core.cpp)
if(GV_ENABLE_VULKAN)
    list(APPEND GV_HOST_SOURCES vulkan_renderer.cpp)
else()
    list(APPEND GV_HOST_SOURCES vulkan_renderer_stub.cpp)
endif()

add_library(gv_runtime SHARED ${GV_HOST_SOURCES})
target_include_directories(gv_runtime PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../native/engine/include
    ${CMAKE_CURRENT_SOURCE_DIR}/../../../../../../native/runtime/include)
target_compile_options(gv_runtime PRIVATE -Wall -Wextra)

find_library(log-lib log)
find_library(android-lib android)
# dl: AAudio + Vulkan probe are dlopen'd (AAudio needs API 26,
# minSdk is 24). android: ANativeWindow. vulkan: renderer (ON only).
target_link_libraries(gv_runtime ${log-lib} ${android-lib} dl)
if(GV_ENABLE_VULKAN)
    find_library(vulkan-lib vulkan)
    target_link_libraries(gv_runtime ${vulkan-lib})
    target_compile_definitions(gv_runtime PRIVATE GV_HAS_VULKAN=1)
else()
    target_compile_definitions(gv_runtime PRIVATE GV_HAS_VULKAN=0)
endif()
