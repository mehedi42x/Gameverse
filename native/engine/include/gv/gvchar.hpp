#pragma once
// Protected Boy/Girl character asset (.gvchar v1) reader + pose
// sampling, mirroring the shipped WebGL rig path
// (apps/android/www/index.html loadRig/pose sampling and
// scripts/check-*-lowpoly.mjs). Platform assets only: packages may
// never carry .gvchar (session::isProtectedPackagePath).
//
// Container: "GVCH1\0\0\0" + u32 headerLen + header JSON + sections.
// Sections: pos f32x3, nrm i8x3, uv u16x2, joints u8x4, weights u8x4,
// idx u16, ibm f32x16/joint, clip_<name> i16 (per frame per joint:
// tx,ty,tz in mm, qx,qy,qz,qw in 1/32767). Clips: idle/walk/run/
// sit/prone/crawl at header fps; jump is a pose blend (no jump clip
// in the supplied assets), exactly as shipped.
//
// This layer proves the native character input path headlessly
// (parse, sample, blend, CPU-skin bounds). Mesh extraction +
// CPU/GPU skinning live in gv/scene_render.hpp; the Vulkan renderer
// uploads and draws it (device verification still required).
#include "gv/bounds.hpp"
#include "gv/math.hpp"
#include "gv/session.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <map>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace gv::session {

struct GvCharClip {
  int frames = 0;
  float duration = 0;
};

class GvChar {
 public:
  bool ok = false;
  std::string error;
  int verts = 0, tris = 0, joints = 0, fps = 15;
  std::vector<int> parent;
  std::map<std::string, GvCharClip> clips;

  static GvChar parse(std::span<const std::uint8_t> bytes) {
    GvChar out;
    auto fail = [&](const char* why) { out.error = why; return out; };
    if (bytes.size() < 12 || bytes.size() > 16u * 1024u * 1024u)
      return fail("gvchar size out of bounds");
    if (std::memcmp(bytes.data(), "GVCH1\0\0\0", 8) != 0)
      return fail("bad gvchar magic");
    std::uint32_t headerLen = readU32(bytes, 8);
    if (headerLen == 0 || headerLen > 1024u * 1024u ||
        12ull + headerLen > bytes.size())
      return fail("gvchar header out of bounds");
    std::string_view head(
        reinterpret_cast<const char*>(bytes.data() + 12), headerLen);
    double v;
    if (!detail::jsonNum(head, "verts", v)) return fail("gvchar: no verts");
    out.verts = static_cast<int>(v);
    if (!detail::jsonNum(head, "tris", v)) return fail("gvchar: no tris");
    out.tris = static_cast<int>(v);
    if (!detail::jsonNum(head, "joints", v)) return fail("gvchar: no joints");
    out.joints = static_cast<int>(v);
    if (detail::jsonNum(head, "fps", v) && v > 0)
      out.fps = std::clamp(static_cast<int>(v), 1, 240);
    if (out.verts <= 0 || out.verts > 200000 || out.tris <= 0 ||
        out.tris > 400000 || out.joints <= 0 || out.joints > 128)
      return fail("gvchar counts out of bounds");

    // parent: [ints] (first occurrence; header key order is stable).
    std::string_view parentArr = detail::jsonBlock(head, "parent", '[', ']');
    if (parentArr.empty()) return fail("gvchar: no parent table");
    {
      std::string tmp(parentArr);
      const char* p = tmp.c_str();
      while (*p && static_cast<int>(out.parent.size()) < out.joints) {
        while (*p && !(*p == '-' || (*p >= '0' && *p <= '9'))) p++;
        if (!*p) break;
        char* e = nullptr;
        long n = std::strtol(p, &e, 10);
        if (e == p) break;
        out.parent.push_back(static_cast<int>(n));
        p = e;
      }
    }
    if (static_cast<int>(out.parent.size()) != out.joints)
      return fail("gvchar parent count != joints");
    for (int i = 0; i < out.joints; i++)
      if (out.parent[i] < -1 || out.parent[i] >= i)
        return fail("gvchar parent table not topological");

    // sections: {"name":[offset,length],...}
    std::string_view sections =
        detail::jsonBlock(head, "sections", '{', '}');
    if (sections.empty()) return fail("gvchar: no sections");
    for (size_t i = 0; i < sections.size();) {
      size_t q1 = sections.find('"', i);
      if (q1 == std::string_view::npos) break;
      size_t q2 = sections.find('"', q1 + 1);
      if (q2 == std::string_view::npos) break;
      std::string name(sections.substr(q1 + 1, q2 - q1 - 1));
      size_t bracket = sections.find('[', q2);
      size_t close = sections.find(']', q2);
      if (bracket == std::string_view::npos ||
          close == std::string_view::npos || close < bracket)
        return fail("gvchar section entry malformed");
      std::string nums(sections.substr(bracket + 1, close - bracket - 1));
      char* e = nullptr;
      long long off = std::strtoll(nums.c_str(), &e, 10);
      long long len = (e && *e == ',') ? std::strtoll(e + 1, nullptr, 10) : -1;
      if (off < 0 || len < 0 ||
          static_cast<unsigned long long>(off) +
                  static_cast<unsigned long long>(len) >
              bytes.size())
        return fail("gvchar section out of bounds");
      out.sections_[name] = {static_cast<std::size_t>(off),
                             static_cast<std::size_t>(len)};
      i = close + 1;
    }
    auto need = [&](const char* name, std::size_t minBytes) {
      auto it = out.sections_.find(name);
      return it != out.sections_.end() && it->second.second >= minBytes;
    };
    if (!need("pos", out.verts * 12) || !need("nrm", out.verts * 3) ||
        !need("uv", out.verts * 4) || !need("joints", out.verts * 4) ||
        !need("weights", out.verts * 4) || !need("idx", out.tris * 6) ||
        !need("ibm", out.joints * 64))
      return fail("gvchar required section missing/short");

    // clips: {"idle":{"frames":N,"duration":D},...}
    std::string_view clipsBlock = detail::jsonBlock(head, "clips", '{', '}');
    if (clipsBlock.empty()) return fail("gvchar: no clips");
    for (size_t i = 0; i < clipsBlock.size();) {
      size_t q1 = clipsBlock.find('"', i);
      if (q1 == std::string_view::npos) break;
      size_t q2 = clipsBlock.find('"', q1 + 1);
      if (q2 == std::string_view::npos) break;
      std::string name(clipsBlock.substr(q1 + 1, q2 - q1 - 1));
      size_t brace = clipsBlock.find('{', q2);
      if (brace == std::string_view::npos) break;
      std::string_view obj;
      {
        int depth = 0;
        size_t j = brace;
        for (; j < clipsBlock.size(); j++) {
          if (clipsBlock[j] == '{') depth++;
          else if (clipsBlock[j] == '}' && --depth == 0) break;
        }
        if (j >= clipsBlock.size()) break;
        obj = clipsBlock.substr(brace, j - brace + 1);
      }
      GvCharClip clip;
      double frames = 0, duration = 0;
      if (detail::jsonNum(obj, "frames", frames) && frames > 0) {
        clip.frames = std::clamp(static_cast<int>(frames), 1, 100000);
        if (detail::jsonNum(obj, "duration", duration) && duration > 0)
          clip.duration = static_cast<float>(duration);
        std::string section = "clip_" + name;
        auto it = out.sections_.find(section);
        std::size_t want = static_cast<std::size_t>(clip.frames) *
                           static_cast<std::size_t>(out.joints) * 7 * 2;
        if (it == out.sections_.end() || it->second.second < want)
          return fail("gvchar clip section missing/short");
        out.clips[name] = clip;
      }
      i = brace + obj.size();
    }
    for (const char* required :
         {"idle", "walk", "run", "sit", "prone", "crawl"})
      if (!out.clips.count(required))
        return fail("gvchar required clip missing");

    out.bytes_.assign(bytes.begin(), bytes.end());
    out.ok = true;
    return out;
  }

  // Bone matrices (column-major 4x4 per joint) for a pose at time t,
  // crossfading from the previous pose like the shipped rig. Jump
  // blends run+idle (no jump clip). Returns false if not loaded.
  bool samplePose(Pose pose, float timeSec, Pose prevPose, float blend01,
                  std::vector<std::array<float, 16>>& bonesOut) const {
    if (!ok) return false;
    std::vector<std::array<float, 7>> trs(joints);
    sampleTrs(pose, timeSec, trs);
    float b = bounds::clampFinite(blend01, 0.f, 1.f, 1.f);
    if (b < 1.f && prevPose != pose) {
      std::vector<std::array<float, 7>> prev(joints);
      sampleTrs(prevPose, timeSec, prev);
      for (int j = 0; j < joints; j++) {
        for (int k = 0; k < 3; k++)
          trs[j][k] = prev[j][k] + (trs[j][k] - prev[j][k]) * b;
        // Nlerp with hemisphere fix.
        float dot = 0;
        for (int k = 3; k < 7; k++) dot += prev[j][k] * trs[j][k];
        float sign = dot < 0 ? -1.f : 1.f;
        float len = 0;
        for (int k = 3; k < 7; k++) {
          trs[j][k] = prev[j][k] + (sign * trs[j][k] - prev[j][k]) * b;
          len += trs[j][k] * trs[j][k];
        }
        len = std::sqrt(len);
        if (len > 0)
          for (int k = 3; k < 7; k++) trs[j][k] /= len;
      }
    }
    bonesOut.assign(joints, {});
    std::vector<std::array<float, 16>> world(joints);
    for (int j = 0; j < joints; j++) {
      std::array<float, 16> local = trsToMat(trs[j]);
      world[j] = parent[j] < 0 ? local : mul(world[parent[j]], local);
      std::array<float, 16> ibm{};
      readSection("ibm", static_cast<std::size_t>(j) * 64, ibm.data(), 64);
      bonesOut[j] = mul(world[j], ibm);
    }
    return true;
  }

  // CPU-skin every vertex with the given bones; returns bounds.
  // (Headless proof + fallback path; GPU skinning is the renderer
  // increment.) Character space: height ~1.0, feet at y=0.
  bool skinBounds(const std::vector<std::array<float, 16>>& bones,
                  Vec3& minOut, Vec3& maxOut) const {
    if (!ok || static_cast<int>(bones.size()) != joints) return false;
    minOut = {1e9f, 1e9f, 1e9f};
    maxOut = {-1e9f, -1e9f, -1e9f};
    for (int vI = 0; vI < verts; vI++) {
      float p[3];
      readSection("pos", static_cast<std::size_t>(vI) * 12, p, 12);
      std::uint8_t js[4], ws[4];
      readSection("joints", static_cast<std::size_t>(vI) * 4, js, 4);
      readSection("weights", static_cast<std::size_t>(vI) * 4, ws, 4);
      Vec3 acc{};
      for (int k = 0; k < 4; k++) {
        float w = ws[k] / 255.f;
        if (w == 0) continue;
        int j = std::min<int>(js[k], joints - 1);
        const auto& b = bones[j];
        acc.x += w * (b[0] * p[0] + b[4] * p[1] + b[8] * p[2] + b[12]);
        acc.y += w * (b[1] * p[0] + b[5] * p[1] + b[9] * p[2] + b[13]);
        acc.z += w * (b[2] * p[0] + b[6] * p[1] + b[10] * p[2] + b[14]);
      }
      if (!acc.isFinite()) return false;
      minOut.x = std::min(minOut.x, acc.x);
      minOut.y = std::min(minOut.y, acc.y);
      minOut.z = std::min(minOut.z, acc.z);
      maxOut.x = std::max(maxOut.x, acc.x);
      maxOut.y = std::max(maxOut.y, acc.y);
      maxOut.z = std::max(maxOut.z, acc.z);
    }
    return true;
  }

  // Raw section bytes (renderer extraction: pos/nrm/uv/joints/
  // weights/idx). Empty span for an absent section.
  std::span<const std::uint8_t> sectionBytes(const char* name) const {
    auto it = sections_.find(name);
    if (it == sections_.end()) return {};
    return std::span<const std::uint8_t>(bytes_.data() + it->second.first,
                                         it->second.second);
  }

 private:
  static std::uint32_t readU32(std::span<const std::uint8_t> b,
                               std::size_t at) {
    return static_cast<std::uint32_t>(b[at]) |
           (static_cast<std::uint32_t>(b[at + 1]) << 8) |
           (static_cast<std::uint32_t>(b[at + 2]) << 16) |
           (static_cast<std::uint32_t>(b[at + 3]) << 24);
  }
  void readSection(const char* name, std::size_t offset, void* dst,
                   std::size_t n) const {
    auto it = sections_.find(name);
    if (it == sections_.end()) {
      std::memset(dst, 0, n);
      return;
    }
    std::size_t at = it->second.first + offset;
    if (at + n > bytes_.size()) {
      std::memset(dst, 0, n);
      return;
    }
    std::memcpy(dst, bytes_.data() + at, n);
  }
  void sampleClip(const std::string& name, float timeSec,
                  std::vector<std::array<float, 7>>& trs) const {
    auto it = clips.find(name);
    if (it == clips.end()) return;
    const GvCharClip& clip = it->second;
    float t = std::isfinite(timeSec) ? std::fabs(timeSec) : 0.f;
    float frameF = t * static_cast<float>(fps);
    int frame = static_cast<int>(frameF) % clip.frames;
    std::string section = "clip_" + name;
    for (int j = 0; j < joints; j++) {
      std::int16_t raw[7];
      readSection(section.c_str(),
                  (static_cast<std::size_t>(frame) * joints + j) * 14, raw,
                  14);
      trs[j] = {raw[0] / 1000.f, raw[1] / 1000.f, raw[2] / 1000.f,
                raw[3] / 32767.f, raw[4] / 32767.f, raw[5] / 32767.f,
                raw[6] / 32767.f};
      float len = std::sqrt(trs[j][3] * trs[j][3] + trs[j][4] * trs[j][4] +
                            trs[j][5] * trs[j][5] + trs[j][6] * trs[j][6]);
      if (len > 0)
        for (int k = 3; k < 7; k++) trs[j][k] /= len;
      else
        trs[j][6] = 1.f;
    }
  }
  void sampleTrs(Pose pose, float timeSec,
                 std::vector<std::array<float, 7>>& trs) const {
    if (pose == Pose::Jump) {
      // No jump clip in the supplied assets: pose-blend run+idle,
      // matching the shipped character system.
      std::vector<std::array<float, 7>> run(joints), idle(joints);
      sampleClip("run", timeSec, run);
      sampleClip("idle", timeSec, idle);
      for (int j = 0; j < joints; j++) {
        for (int k = 0; k < 3; k++)
          trs[j][k] = run[j][k] * 0.6f + idle[j][k] * 0.4f;
        float dot = 0;
        for (int k = 3; k < 7; k++) dot += run[j][k] * idle[j][k];
        float sign = dot < 0 ? -1.f : 1.f;
        float len = 0;
        for (int k = 3; k < 7; k++) {
          trs[j][k] = run[j][k] * 0.6f + sign * idle[j][k] * 0.4f;
          len += trs[j][k] * trs[j][k];
        }
        len = std::sqrt(len);
        if (len > 0)
          for (int k = 3; k < 7; k++) trs[j][k] /= len;
      }
      return;
    }
    sampleClip(poseName(pose), timeSec, trs);
  }
  static std::array<float, 16> trsToMat(const std::array<float, 7>& t) {
    float x = t[3], y = t[4], z = t[5], w = t[6];
    return {1 - 2 * (y * y + z * z), 2 * (x * y + z * w),
            2 * (x * z - y * w), 0,
            2 * (x * y - z * w), 1 - 2 * (x * x + z * z),
            2 * (y * z + x * w), 0,
            2 * (x * z + y * w), 2 * (y * z - x * w),
            1 - 2 * (x * x + y * y), 0,
            t[0], t[1], t[2], 1};
  }
  static std::array<float, 16> mul(const std::array<float, 16>& a,
                                   const std::array<float, 16>& b) {
    std::array<float, 16> o{};
    for (int c = 0; c < 4; c++)
      for (int r = 0; r < 4; r++)
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] +
                       a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return o;
  }
  std::map<std::string, std::pair<std::size_t, std::size_t>> sections_;
  std::vector<std::uint8_t> bytes_;
};

}  // namespace gv::session
