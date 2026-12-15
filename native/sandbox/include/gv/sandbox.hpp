#pragma once
// GameVerse script sandbox: ABI/package validation + fuel/memory limits.
// This is the native host-side gate for developer modules (Phase 5).
// Honest scope: validates a module *descriptor* (manifest of a WASM module:
// imports/exports/memory) and enforces execution budgets. The WASM runtime
// itself (WAMR/wasm3/Wasmtime) is not yet integrated — see
// docs/GAMEVERSE_SCRIPT_SANDBOX.md. Untrusted native code is never loaded.
#include <cstdint>
#include <string>
#include <vector>
#include "gv/sdk.hpp"

namespace gv::sandbox {

struct Limits {
  std::uint64_t fuel = 200000;          // instruction/step budget per call
  std::uint32_t memory_bytes = 4u << 20;  // 4 MiB linear memory cap
  std::uint32_t stack_bytes = 64u << 10;  // 64 KiB stack cap
  std::uint32_t max_imports = 64;
  std::uint32_t max_module_bytes = 2u << 20;
  std::uint32_t call_depth = 32;
};

struct Import { std::string module; std::string name; };
struct ModuleDescriptor {
  std::string format;                 // must be "wasm"
  std::uint32_t abi_version = 0;
  std::uint32_t sdk_version = 0;
  std::uint32_t declared_capabilities = 0;
  std::uint32_t memory_bytes = 0;
  std::uint32_t stack_bytes = 0;
  std::uint32_t module_bytes = 0;
  std::vector<Import> imports;
  std::vector<std::string> exports;
};

struct Validation { bool ok = false; std::vector<std::string> errors; };

// Host import allowlist: "gv" module only, mapped to required capability.
inline std::uint32_t requiredCapability(const std::string& name) {
  using C = sdk::Capability;
  if (name == "message" || name == "ui_show_message" || name == "ui_set_hud_text") return sdk::bits(C::Message);
  if (name == "score" || name == "add_score" || name == "collected_count") return sdk::bits(C::Score);
  if (name == "lives" || name == "heal" || name == "damage" || name == "win" || name == "lose") return sdk::bits(C::Health);
  if (name == "teleport") return sdk::bits(C::Teleport);
  if (name == "player_position" || name == "time_seconds" || name == "random_int") return sdk::bits(C::QueryPlayer);
  if (name == "play_sound") return sdk::bits(C::Sound);
  if (name.rfind("spawn_object", 0) == 0 || name.rfind("destroy_object", 0) == 0 ||
      name.rfind("set_object", 0) == 0) return sdk::bits(C::Objects);
  if (name.rfind("npc_", 0) == 0) return sdk::bits(C::Npc);
  if (name.rfind("quest_", 0) == 0) return sdk::bits(C::Quest);
  if (name.rfind("inventory_", 0) == 0) return sdk::bits(C::Inventory);
  if (name.rfind("shop_", 0) == 0) return sdk::bits(C::Shop);
  if (name.rfind("farm_", 0) == 0) return sdk::bits(C::Farming);
  if (name.rfind("room_", 0) == 0) return sdk::bits(C::Multiplayer);
  if (name.rfind("save_", 0) == 0) return sdk::bits(C::Save);
  if (name.rfind("economy_", 0) == 0) return sdk::bits(C::Economy);
  return 0;  // unknown -> denied
}

inline Validation validateModule(const ModuleDescriptor& m, const Limits& lim = {}) {
  Validation v;
  auto err = [&](std::string e) { v.errors.push_back(std::move(e)); };
  if (m.format != "wasm") err("module format must be wasm (native DLL/SO/executable rejected)");
  if (m.abi_version != sdk::kAbiVersion) err("ABI version mismatch");
  if (m.sdk_version == 0 || m.sdk_version > sdk::kSdkVersion) err("SDK version unsupported");
  if (m.module_bytes == 0 || m.module_bytes > lim.max_module_bytes) err("module size over quota");
  if (m.memory_bytes > lim.memory_bytes) err("linear memory over limit");
  if (m.stack_bytes > lim.stack_bytes) err("stack over limit");
  if (m.imports.size() > lim.max_imports) err("too many imports");
  for (const auto& im : m.imports) {
    if (im.module != "gv") {  // wasi_snapshot_preview1, env, etc. all denied
      err("import module '" + im.module + "' denied (no WASI/filesystem/network)");
      continue;
    }
    std::uint32_t need = requiredCapability(im.name);
    if (need == 0) err("unknown host import gv." + im.name);
    else if ((m.declared_capabilities & need) != need)
      err("import gv." + im.name + " without declared capability");
  }
  bool has_event = false;
  for (const auto& e : m.exports)
    if (e == "gv_on_start" || e == "gv_on_update" || e == "gv_on_collect" || e == "gv_on_touch")
      has_event = true;
  if (!has_event) err("module exports no gv_on_* event");
  v.ok = v.errors.empty();
  return v;
}

// Fuel meter: host decrements per executed step / API call; exhaustion is a
// safe script failure, never an engine crash (Task 073/078).
class Fuel {
 public:
  explicit Fuel(std::uint64_t budget) : remaining_(budget) {}
  bool consume(std::uint64_t n = 1) {
    if (n > remaining_) { remaining_ = 0; return false; }
    remaining_ -= n; return true;
  }
  std::uint64_t remaining() const { return remaining_; }
  bool exhausted() const { return remaining_ == 0; }
 private:
  std::uint64_t remaining_;
};

// Bounded allocator accounting for script-visible memory (Task 072).
class MemoryBudget {
 public:
  explicit MemoryBudget(std::uint32_t cap) : cap_(cap) {}
  bool allocate(std::uint32_t n) {
    if (n > cap_ - used_) return false;
    used_ += n; return true;
  }
  void release(std::uint32_t n) { used_ = n > used_ ? 0 : used_ - n; }
  std::uint32_t used() const { return used_; }
 private:
  std::uint32_t cap_, used_ = 0;
};

}  // namespace gv::sandbox
