// Room client tests: protocol-v1 codec parity with room.ts, welcome/
// join/leave/chat policy, snapshot replication + interpolation, rate
// limits, fail-closed transport. Always-on checks (not assert()).
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <tuple>
#include <vector>

#include "gv/room_client.hpp"

static int failures = 0;
static void check(bool ok, const char* name) {
  if (!ok) { std::printf("FAIL: %s\n", name); failures++; }
}
using namespace gv::room;

struct FakeTransport : RoomClient::Transport {
  bool avail = true;
  std::vector<std::vector<std::uint8_t>> binary;
  std::vector<std::string> text;
  bool closed = false;
  bool available() const override { return avail; }
  bool sendBinary(const std::uint8_t* d, std::size_t n) override {
    binary.emplace_back(d, d + n); return true;
  }
  bool sendText(const std::string& t) override { text.push_back(t); return true; }
  void close() override { closed = true; }
};

static Member member(const char* id, int slot, const char* ch = "boy") {
  Member m; m.userId = id; m.username = id; m.character = ch; m.slot = slot;
  return m;
}
// Build a snapshot frame exactly as room.ts encodeSnapshot does.
static std::vector<std::uint8_t> snapshot(
    std::uint32_t tick,
    std::vector<std::tuple<int, std::uint32_t, float, float>> players) {
  std::vector<std::uint8_t> buf(kSnapHeader + players.size() * kSnapPlayer, 0);
  buf[0] = kMsgSnapshot; buf[1] = kProtocolVersion;
  buf[2] = static_cast<std::uint8_t>(players.size());
  std::memcpy(buf.data() + 4, &tick, 4);
  for (std::size_t i = 0; i < players.size(); i++) {
    auto [slot, ack, x, vx] = players[i];
    std::uint8_t* p = buf.data() + kSnapHeader + i * kSnapPlayer;
    p[0] = static_cast<std::uint8_t>(slot); p[1] = 1;
    std::memcpy(p + 4, &ack, 4);
    std::memcpy(p + 8, &x, 4);          // x
    float zero = 0; std::memcpy(p + 12, &zero, 4);  // y
    std::memcpy(p + 16, &zero, 4);      // z
    std::memcpy(p + 20, &zero, 4);      // rot
    std::memcpy(p + 24, &vx, 4);        // vx
    std::memcpy(p + 28, &zero, 4);      // vz
  }
  return buf;
}

int main() {
  // Fail closed without a transport / with unavailable transport.
  RoomClient c;
  check(!c.connect("g", "l", "me"), "no transport fails closed");
  FakeTransport t; t.avail = false; c.setTransport(&t);
  check(!c.connect("g", "l", "me"), "unavailable transport fails closed");
  t.avail = true;
  check(c.connect("g", "l", "me"), "connect starts");
  check(!c.joined(), "not joined before welcome");
  check(!c.sendChat("hi", 0), "chat before welcome rejected");
  check(!c.onWelcome(0, 51, {member("me", 0)}), "capacity >50 rejected");
  check(!c.onWelcome(0, 2, {member("other", 1)}), "welcome without us rejected");
  check(c.onWelcome(0, 2, {member("me", 0), member("you", 1, "girl")}),
        "welcome joins");
  check(c.joined() && c.localSlot() == 0 && c.capacity() == 2, "welcome state");
  check(!c.onJoin(member("third", 1, "alien")), "bad character rejected");

  // Movement frame bytes match room.ts encodeMove layout.
  check(c.sendMove(1.5f, 0.f, -2.f, 0.5f, 1, 1000), "move sent");
  check(!c.sendMove(1.6f, 0.f, -2.f, 0.5f, 1, 1010), "move rate capped 20Hz");
  check(c.sendMove(1.6f, 0.f, -2.f, 0.5f, 1, 1050), "move after 50ms ok");
  const auto& frame = t.binary.back();
  check(frame.size() == 24 && frame[0] == 1 && frame[1] == 1 && frame[2] == 1,
        "move header");
  std::uint32_t seq; std::memcpy(&seq, frame.data() + 4, 4);
  float fx; std::memcpy(&fx, frame.data() + 8, 4);
  check(seq == 2 && std::fabs(fx - 1.6f) < 1e-6, "move seq/x");

  // Snapshot replication: own entry acks, remote interpolates.
  auto s1 = snapshot(10, {{0, 2, 1.6f, 0.f}, {1, 7, 0.f, 2.f}});
  check(c.onBinary(s1.data(), s1.size(), 1100), "snapshot 1 applied");
  check(c.lastAckSeq() == 2 && c.lastTick() == 10, "own ack tracked");
  auto s2 = snapshot(11, {{1, 8, 1.f, 2.f}});
  check(c.onBinary(s2.data(), s2.size(), 1200), "snapshot 2 applied");
  auto mid = c.sample(1, 1150);
  check(mid && mid->interpolated && std::fabs(mid->x - 0.5f) < 1e-6,
        "remote interpolated midway");
  auto ahead = c.sample(1, 5000);  // extrapolation capped at 100ms*2u/s
  check(ahead && std::fabs(ahead->x - 1.2f) < 1e-6, "extrapolation capped");
  check(!c.sample(0, 1150), "local slot not replicated as remote");
  // Malformed frames dropped whole.
  auto bad = s2; bad[1] = 99;
  check(!c.onBinary(bad.data(), bad.size(), 1250), "bad version dropped");
  check(!c.onBinary(s2.data(), s2.size() - 1, 1250), "truncated dropped");
  check(c.pruneStale(1200 + kStaleMs + 1) == 1, "stale remote pruned");

  // Chat: mirror of server validation + member-only inbound.
  check(c.sendChat("  hello \"room\"  ", 2000), "chat sent");
  check(t.text.back() == "{\"type\":\"chat\",\"text\":\"hello \\\"room\\\"\"}",
        "chat JSON escaped/trimmed");
  check(!c.sendChat("too soon", 2100), "chat rate limited 500ms");
  check(!c.sendChat("   ", 3000), "empty chat rejected");
  check(c.onChat("you", "you", "hi", 3000), "member chat logged");
  check(!c.onChat("stranger", "s", "hi", 3001), "non-member chat rejected");
  check(c.chatLog().size() == 1 && !c.chatLog().back().own, "chat log state");

  // Ping/pong RTT.
  check(c.sendPing(4000), "ping sent");
  std::uint8_t pong[kPingBytes] = {};
  pong[0] = kMsgPong; pong[1] = kProtocolVersion;
  double pt = 4000; std::memcpy(pong + 8, &pt, 8);
  check(c.onBinary(pong, sizeof(pong), 4042) && c.hasRtt() &&
        std::fabs(c.rttMs() - 42) < 1e-9, "pong RTT");

  // Correction + leave + disconnect.
  check(c.onCorrection(2, 1.f, 0.f, 0.f) && c.correction().has_value(),
        "correction stored");
  check(c.onLeave("you", 1) && c.members().size() == 1, "leave removes member");
  check(!c.onLeave("you", 1), "double leave rejected");
  c.disconnect();
  check(t.closed && !c.joined() && c.members().empty(), "disconnect cleans up");

  if (failures) { std::printf("%d failures\n", failures); return 1; }
  std::printf("room_client_test: all checks passed\n");
  return 0;
}
