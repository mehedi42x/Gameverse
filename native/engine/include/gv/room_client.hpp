#pragma once
// Native room client: replication + room chat state/policy for the
// platform-controlled multiplayer room (server: backend/api-worker
// RoomServer Durable Object + room.ts RoomCore, protocol v1).
//
// This layer owns NO socket and NO game concepts. The platform
// (Kotlin shell) implements Transport over a real WebSocket and feeds
// decoded JSON control events in; binary movement/snapshot/ping frames
// are encoded/decoded here byte-for-byte as room.ts defines them:
//   Move     (client->server, 24 B): u8 type=1, u8 ver, u8 state,
//     u8 pad, u32 seq, f32 x, f32 y, f32 z, f32 rot   (little-endian)
//   Snapshot (server->client): u8 type=2, u8 ver, u8 count, u8 pad,
//     u32 tick, then per player 32 B: u8 slot, u8 state, u16 pad,
//     u32 ackSeq, f32 x, f32 y, f32 z, f32 rot, f32 vx, f32 vz
//   Ping/Pong (16 B): u8 type=3/4, u8 ver, u16 pad, u32 seq, f64 t
// JSON control (server->client): welcome{slot,capacity,members[]},
// join{member}, leave{userId,slot}, chat{userId,username,text,at},
// correction{seq,x,y,z}. Client->server chat is {"type":"chat",...}
// and is still validated/rate-limited by the server; the client-side
// checks here only mirror room.ts validateChat so the UI fails fast.
//
// Replication policy: remote players are keyed by server slot, each
// with a small snapshot buffer; sample() interpolates between the two
// bracketing snapshots and never extrapolates more than 100 ms.
// Stale remotes (no snapshot for kStaleMs) are pruned. The local
// player's own snapshot entry only updates lastAckSeq (reconciliation
// input for the protected character controller, which stays in
// session.hpp); it never moves the local character from here.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <deque>
#include <map>
#include <optional>
#include <string>
#include <vector>

namespace gv::room {

inline constexpr std::uint8_t kProtocolVersion = 1;
inline constexpr std::uint8_t kMsgMove = 1, kMsgSnapshot = 2;
inline constexpr std::uint8_t kMsgPing = 3, kMsgPong = 4;
inline constexpr std::size_t kMoveBytes = 24, kSnapHeader = 8;
inline constexpr std::size_t kSnapPlayer = 32, kPingBytes = 16;
inline constexpr int kMaxCapacity = 50;          // platform cap
inline constexpr std::size_t kMaxChatChars = 300;  // room.ts slice(0,300)
inline constexpr std::int64_t kChatMinIntervalMs = 500;
inline constexpr std::int64_t kMoveMinIntervalMs = 50;  // 20 Hz move rate
inline constexpr std::int64_t kStaleMs = 5000;
inline constexpr std::size_t kMaxChatLog = 100;
inline constexpr std::size_t kMaxSnapshotsPerRemote = 8;

struct Member {
  std::string userId, username, character;  // character: "boy"|"girl"
  int slot = -1;
  float x = 0, y = 0, z = 0, rot = 0;
};
struct ChatMessage {
  std::string userId, username, text;
  std::int64_t atMs = 0;
  bool own = false;
};
struct RemoteSample {
  int slot = -1;
  std::uint8_t state = 0;
  float x = 0, y = 0, z = 0, rot = 0, vx = 0, vz = 0;
  bool interpolated = false;
};

namespace detail {
inline void putU32(std::uint8_t* p, std::uint32_t v) {
  std::memcpy(p, &v, 4);  // host is little-endian on all targets
}
inline void putF32(std::uint8_t* p, float v) { std::memcpy(p, &v, 4); }
inline std::uint32_t getU32(const std::uint8_t* p) {
  std::uint32_t v; std::memcpy(&v, p, 4); return v;
}
inline float getF32(const std::uint8_t* p) {
  float v; std::memcpy(&v, p, 4); return v;
}
inline bool finite3(float a, float b, float c) {
  return std::isfinite(a) && std::isfinite(b) && std::isfinite(c);
}
inline std::string jsonEscape(const std::string& s) {
  std::string out;
  for (char c : s) {
    if (c == '"' || c == '\\') { out += '\\'; out += c; }
    else if (static_cast<unsigned char>(c) < 0x20) { /* stripped */ }
    else out += c;
  }
  return out;
}
}  // namespace detail

class RoomClient {
 public:
  enum class State { Idle, Connecting, Joined, Closed };
  // Platform transport hooks. Honest contract: if no WebSocket stack
  // is bundled, available() is false and connect() fails closed.
  struct Transport {
    virtual ~Transport() = default;
    virtual bool available() const = 0;
    virtual bool sendBinary(const std::uint8_t* data, std::size_t n) = 0;
    virtual bool sendText(const std::string& text) = 0;
    virtual void close() = 0;
  };

  void setTransport(Transport* t) { transport_ = t; }
  State state() const { return state_; }
  bool joined() const { return state_ == State::Joined; }
  int localSlot() const { return localSlot_; }
  int capacity() const { return capacity_; }
  std::uint32_t lastAckSeq() const { return lastAckSeq_; }
  std::uint32_t lastTick() const { return lastTick_; }
  const std::map<int, Member>& members() const { return members_; }
  const std::deque<ChatMessage>& chatLog() const { return chat_; }
  std::optional<Member> correction() const { return correction_; }
  double rttMs() const { return rttMs_; }
  bool hasRtt() const { return hasRtt_; }

  // Begin connecting to exactly this game+lobby. The platform opens
  // the socket (auth/lobby membership are server-verified); this
  // layer only becomes Joined on the server welcome event.
  bool connect(const std::string& gameId, const std::string& lobbyId,
               const std::string& localUserId) {
    if (gameId.empty() || lobbyId.empty() || localUserId.empty())
      return false;
    if (!transport_ || !transport_->available()) return false;
    disconnect();
    gameId_ = gameId; lobbyId_ = lobbyId; localUserId_ = localUserId;
    state_ = State::Connecting;
    return true;
  }
  void disconnect() {
    if (state_ == State::Idle) return;
    if (transport_) transport_->close();
    members_.clear(); remotes_.clear(); chat_.clear();
    localSlot_ = -1; capacity_ = 0; correction_.reset();
    state_ = State::Idle;
  }
  void onTransportClosed() {  // socket dropped without our leave
    if (state_ != State::Idle) state_ = State::Closed;
  }

  // --- server JSON control events (decoded by the platform) ---
  bool onWelcome(int slot, int capacity,
                 const std::vector<Member>& members) {
    if (state_ != State::Connecting) return false;
    if (capacity < 1 || capacity > kMaxCapacity) return false;
    if (slot < 0 || slot >= capacity) return false;
    if (members.size() > static_cast<std::size_t>(capacity)) return false;
    members_.clear();
    for (const auto& m : members) {
      if (!validMember(m, capacity)) return false;
      members_[m.slot] = m;
    }
    if (!members_.count(slot)) return false;  // welcome must include us
    localSlot_ = slot; capacity_ = capacity;
    state_ = State::Joined;
    return true;
  }
  bool onJoin(const Member& m) {
    if (!joined() || !validMember(m, capacity_)) return false;
    if (static_cast<int>(members_.size()) >= capacity_ &&
        !members_.count(m.slot)) return false;
    members_[m.slot] = m;
    return true;
  }
  bool onLeave(const std::string& userId, int slot) {
    if (!joined()) return false;
    auto it = members_.find(slot);
    if (it == members_.end() || it->second.userId != userId) return false;
    members_.erase(it);
    remotes_.erase(slot);
    return true;
  }
  bool onChat(const std::string& userId, const std::string& username,
              const std::string& text, std::int64_t atMs) {
    if (!joined() || userId.empty() || text.empty() ||
        text.size() > kMaxChatChars) return false;
    // Only room members can chat (server enforces; re-check locally).
    bool member = false;
    for (const auto& [slot, m] : members_)
      if (m.userId == userId) { member = true; break; }
    if (!member) return false;
    chat_.push_back({userId, username, text, atMs,
                     userId == localUserId_});
    while (chat_.size() > kMaxChatLog) chat_.pop_front();
    return true;
  }
  bool onCorrection(std::uint32_t /*seq*/, float x, float y, float z) {
    if (!joined() || !detail::finite3(x, y, z)) return false;
    Member c; c.slot = localSlot_; c.x = x; c.y = y; c.z = z;
    correction_ = c;
    return true;
  }

  // --- binary frames ---
  // Send one movement frame at most every 50 ms (20 Hz platform rate;
  // the server additionally caps at 40 packets/s and validates speed).
  bool sendMove(float x, float y, float z, float rot, std::uint8_t st,
                std::int64_t nowMs) {
    if (!joined() || !transport_) return false;
    if (!detail::finite3(x, y, z) || !std::isfinite(rot)) return false;
    if (lastMoveMs_ >= 0 && nowMs - lastMoveMs_ < kMoveMinIntervalMs)
      return false;
    std::uint8_t buf[kMoveBytes] = {};
    buf[0] = kMsgMove; buf[1] = kProtocolVersion; buf[2] = st;
    detail::putU32(buf + 4, ++moveSeq_);
    detail::putF32(buf + 8, x); detail::putF32(buf + 12, y);
    detail::putF32(buf + 16, z); detail::putF32(buf + 20, rot);
    if (!transport_->sendBinary(buf, sizeof(buf))) return false;
    lastMoveMs_ = nowMs;
    return true;
  }
  bool sendPing(std::int64_t nowMs) {
    if (!joined() || !transport_) return false;
    std::uint8_t buf[kPingBytes] = {};
    buf[0] = kMsgPing; buf[1] = kProtocolVersion;
    detail::putU32(buf + 4, ++pingSeq_);
    double t = static_cast<double>(nowMs);
    std::memcpy(buf + 8, &t, 8);
    if (!transport_->sendBinary(buf, sizeof(buf))) return false;
    pingSentMs_ = nowMs;
    return true;
  }
  // Feed one received binary frame (snapshot or pong). Malformed
  // frames are dropped, never partially applied.
  bool onBinary(const std::uint8_t* data, std::size_t n,
                std::int64_t nowMs) {
    if (!joined() || !data || n < 2 || data[1] != kProtocolVersion)
      return false;
    if (data[0] == kMsgPong) {
      if (n != kPingBytes) return false;
      double t; std::memcpy(&t, data + 8, 8);
      if (!std::isfinite(t) || pingSentMs_ < 0) return false;
      rttMs_ = static_cast<double>(nowMs - pingSentMs_);
      hasRtt_ = rttMs_ >= 0;
      return hasRtt_;
    }
    if (data[0] != kMsgSnapshot || n < kSnapHeader) return false;
    const std::size_t count = data[2];
    if (n != kSnapHeader + count * kSnapPlayer) return false;
    if (count > static_cast<std::size_t>(capacity_)) return false;
    struct Entry { int slot; RemoteSample s; std::uint32_t ack; };
    std::vector<Entry> entries;
    for (std::size_t i = 0; i < count; i++) {
      const std::uint8_t* p = data + kSnapHeader + i * kSnapPlayer;
      Entry e; e.slot = p[0]; e.ack = detail::getU32(p + 4);
      e.s.slot = e.slot; e.s.state = p[1];
      e.s.x = detail::getF32(p + 8); e.s.y = detail::getF32(p + 12);
      e.s.z = detail::getF32(p + 16); e.s.rot = detail::getF32(p + 20);
      e.s.vx = detail::getF32(p + 24); e.s.vz = detail::getF32(p + 28);
      if (e.slot >= capacity_ ||
          !detail::finite3(e.s.x, e.s.y, e.s.z) ||
          !std::isfinite(e.s.rot)) return false;  // drop whole frame
      entries.push_back(e);
    }
    lastTick_ = detail::getU32(data + 4);
    for (const auto& e : entries) {
      if (e.slot == localSlot_) { lastAckSeq_ = e.ack; continue; }
      auto& buf = remotes_[e.slot];
      buf.push_back({nowMs, e.s});
      while (buf.size() > kMaxSnapshotsPerRemote) buf.pop_front();
    }
    return true;
  }

  // Interpolated remote state at render time. Extrapolation past the
  // newest snapshot is capped at 100 ms using server velocity.
  std::optional<RemoteSample> sample(int slot,
                                     std::int64_t renderMs) const {
    auto it = remotes_.find(slot);
    if (it == remotes_.end() || it->second.empty()) return std::nullopt;
    const auto& buf = it->second;
    if (renderMs <= buf.front().atMs) return buf.front().s;
    for (std::size_t i = 1; i < buf.size(); i++) {
      if (renderMs <= buf[i].atMs) {
        const auto& a = buf[i - 1]; const auto& b = buf[i];
        double span = static_cast<double>(b.atMs - a.atMs);
        double f = span > 0 ? (renderMs - a.atMs) / span : 1.0;
        RemoteSample out = b.s;
        out.x = a.s.x + (b.s.x - a.s.x) * static_cast<float>(f);
        out.y = a.s.y + (b.s.y - a.s.y) * static_cast<float>(f);
        out.z = a.s.z + (b.s.z - a.s.z) * static_cast<float>(f);
        out.rot = a.s.rot + (b.s.rot - a.s.rot) * static_cast<float>(f);
        out.interpolated = true;
        return out;
      }
    }
    RemoteSample out = buf.back().s;
    double ahead = std::min<double>(renderMs - buf.back().atMs, 100.0);
    if (ahead > 0) {
      out.x += out.vx * static_cast<float>(ahead / 1000.0);
      out.z += out.vz * static_cast<float>(ahead / 1000.0);
      out.interpolated = true;
    }
    return out;
  }
  // Prune remotes with no snapshot for kStaleMs; returns count pruned.
  std::size_t pruneStale(std::int64_t nowMs) {
    std::size_t pruned = 0;
    for (auto it = remotes_.begin(); it != remotes_.end();) {
      if (it->second.empty() || nowMs - it->second.back().atMs > kStaleMs) {
        it = remotes_.erase(it); pruned++;
      } else ++it;
    }
    return pruned;
  }

  // --- chat out (mirrors room.ts validateChat; server re-validates) ---
  bool sendChat(const std::string& rawText, std::int64_t nowMs) {
    if (!joined() || !transport_) return false;
    std::string clean;
    for (char c : rawText)
      if (static_cast<unsigned char>(c) >= 0x20 && c != 0x7f) clean += c;
    std::size_t b = clean.find_first_not_of(' ');
    if (b == std::string::npos) return false;
    std::size_t e = clean.find_last_not_of(' ');
    clean = clean.substr(b, e - b + 1).substr(0, kMaxChatChars);
    if (clean.empty()) return false;
    if (lastChatMs_ >= 0 && nowMs - lastChatMs_ < kChatMinIntervalMs)
      return false;
    std::string json = "{\"type\":\"chat\",\"text\":\"" +
                       detail::jsonEscape(clean) + "\"}";
    if (!transport_->sendText(json)) return false;
    lastChatMs_ = nowMs;
    return true;
  }

 private:
  struct TimedSample { std::int64_t atMs; RemoteSample s; };
  static bool validMember(const Member& m, int capacity) {
    return !m.userId.empty() && m.userId.size() <= 128 &&
           m.slot >= 0 && m.slot < capacity &&
           (m.character == "boy" || m.character == "girl") &&
           detail::finite3(m.x, m.y, m.z);
  }
  Transport* transport_ = nullptr;
  State state_ = State::Idle;
  std::string gameId_, lobbyId_, localUserId_;
  int localSlot_ = -1, capacity_ = 0;
  std::map<int, Member> members_;
  std::map<int, std::deque<TimedSample>> remotes_;
  std::deque<ChatMessage> chat_;
  std::optional<Member> correction_;
  std::uint32_t moveSeq_ = 0, pingSeq_ = 0;
  std::uint32_t lastAckSeq_ = 0, lastTick_ = 0;
  std::int64_t lastMoveMs_ = -1, lastChatMs_ = -1, pingSentMs_ = -1;
  double rttMs_ = 0;
  bool hasRtt_ = false;
};

}  // namespace gv::room
