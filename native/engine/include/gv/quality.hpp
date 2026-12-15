#pragma once
#include "math.hpp"
#include <algorithm>
#include <cstdint>
#include <unordered_map>
#include <vector>
namespace gv {
// LOD with hysteresis (never auto-Low quality: only mesh detail tiers).
struct LodSelector {
  float nearDist = 40.f, farDist = 90.f, hysteresis = 6.f;
  int current = 0; // 0 high, 1 medium, 2 far
  int update(float dist) {
    if (current == 0 && dist > nearDist + hysteresis) current = 1;
    else if (current == 1 && dist < nearDist - hysteresis) current = 0;
    else if (current == 1 && dist > farDist + hysteresis) current = 2;
    else if (current == 2 && dist < farDist - hysteresis) current = 1;
    return current;
  }
};
// Frustum-ish culling: distance + view-cone test (cheap, conservative).
inline bool visible(const Vec3& cam, const Vec3& forward, const Vec3& pos,
                    float radius, float maxDist) {
  Vec3 d{pos.x-cam.x,pos.y-cam.y,pos.z-cam.z}; float dist = d.length();
  if (dist > maxDist + radius) return false;
  if (dist <= radius) return true;
  float cosang = (d.x*forward.x+d.y*forward.y+d.z*forward.z) / (dist * std::max(0.0001f, forward.length()));
  return cosang > -0.35f; // wide cone, avoids pop-in at screen edges
}
// Static batching key: group draw items by material/texture id.
struct Batcher {
  std::unordered_map<uint32_t, std::vector<uint32_t>> groups;
  void add(uint32_t materialId, uint32_t itemId) { groups[materialId].push_back(itemId); }
  size_t drawCalls() const { return groups.size(); }
  size_t items() const { size_t n=0; for (auto& [k,v]:groups) n+=v.size(); return n; }
};
// Fixed-capacity particle pool (no per-frame allocation).
struct Particle { Vec3 pos, vel; float life = 0; };
struct ParticlePool {
  std::vector<Particle> pool; size_t cursor = 0;
  explicit ParticlePool(size_t cap = 1024) : pool(cap) {}
  void spawn(Vec3 p, Vec3 v, float life) { pool[cursor] = {p, v, life}; cursor = (cursor + 1) % pool.size(); }
  void update(float dt) { for (auto& p : pool) if (p.life > 0) { p.life -= dt; p.pos = p.pos + p.vel * dt; } }
  size_t alive() const { size_t n=0; for (auto& p:pool) if (p.life>0) ++n; return n; }
};
} // namespace gv
