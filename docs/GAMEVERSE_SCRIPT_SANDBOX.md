# GAMEVERSE_SCRIPT_SANDBOX

Status: IN PROGRESS (Phase 5 increment, 2026-12-15).

- Native host gate `native/sandbox/include/gv/sandbox.hpp`: module descriptor
  validation (wasm-only, ABI/SDK version, size/memory/stack quotas, import
  allowlist `gv.*` mapped to declared capabilities, WASI/filesystem/network
  imports denied, native DLL/SO rejected), `Fuel` step budget and
  `MemoryBudget` accounting. Unit-tested (`gv_phase456_tests`).
- Transition runtime: sandboxed bytecode VM (app + backend `runC`) with
  200k step + depth-32 limits; C, C++ subset and Visual graphs all compile
  to it. Malware scan blocks banned APIs/pointers/infinite loops; blocked
  code cannot deploy/publish; scans recorded (migration 0014).
- Pending (not claimed): WAMR/wasm3/Wasmtime selection + benchmark, real
  C++->WASM toolchain, sandbox escape fuzzing on device.
