# GameVerse Native
C++20 engine + developer SDK. Build: cmake -S native -B native/build && cmake --build native/build && ctest --test-dir native/build
Developer code compiles to restricted WASM sandbox (see docs/GAMEVERSE_SCRIPT_SANDBOX.md); current transition validator is backend clogic.ts.
Modules: math, ecs, engine, renderer (abstraction + software/headless), physics (AABB + character controller), scene_loader (scene v4 minimal), systems (animation/camera/input/audio interface/assets/profiler). OpenGL ES renderer pending.
