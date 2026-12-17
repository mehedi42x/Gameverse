# Generic native runtime modules (gv::runtime). No game/application concepts;
# see README.md in this directory for module map and binary format specs.
add_library(gv_runtime
  src/core.cpp
  src/package.cpp
  src/physics.cpp
  src/audio.cpp
  src/animation.cpp
  src/input.cpp
  src/asset_manager.cpp
  src/multiplayer.cpp
  src/kernel.cpp
  src/save.cpp
  src/runtime.cpp
)
add_library(gv::runtime ALIAS gv_runtime)
target_include_directories(gv_runtime PUBLIC include)
target_compile_features(gv_runtime PUBLIC cxx_std_20)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(gv_runtime PRIVATE -Wall -Wextra -Wpedantic)
elseif(MSVC)
  target_compile_options(gv_runtime PRIVATE /W4)
endif()

option(GV_RUNTIME_TESTS "Build gv_runtime tests" ON)
if(GV_RUNTIME_TESTS)
  enable_testing()
  add_executable(gv_runtime_tests tests/runtime_test.cpp)
  target_link_libraries(gv_runtime_tests PRIVATE gv_runtime)
  if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(gv_runtime_tests PRIVATE -Wall -Wextra -Wpedantic)
  endif()
  add_test(NAME gv_runtime_tests COMMAND gv_runtime_tests)
  add_executable(gv_kernel_save_tests tests/kernel_save_test.cpp)
  target_link_libraries(gv_kernel_save_tests PRIVATE gv_runtime)
  add_test(NAME gv_kernel_save_tests COMMAND gv_kernel_save_tests)
endif()
