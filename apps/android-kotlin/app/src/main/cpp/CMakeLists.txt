cmake_minimum_required(VERSION 3.22.1)
project(gv_runtime CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Phase 7 stub bridge only. When the real runtime lands, add the engine
# sources from the repo-root native/ tree here, e.g.:
#   ../../../../../native/engine/src/engine.cpp
# and include ../../../../../native/engine/include — do not copy them.
add_library(gv_runtime SHARED jni_bridge.cpp)

find_library(log-lib log)
target_link_libraries(gv_runtime ${log-lib})
