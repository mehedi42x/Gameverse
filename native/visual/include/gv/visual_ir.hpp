#pragma once
// GameVerse Visual Scripting IR (Phase 6): validated node graph -> controlled
// intermediate representation executed by the approved runtime with fuel
// limits. Never compiles to arbitrary JavaScript.
#include <cstdint>
#include <functional>
#include <map>
#include <set>
#include <string>
#include <vector>
#include "gv/sandbox.hpp"

namespace gv::visual {

enum class NodeType {
  OnStart, OnUpdate, OnCollect, AddScore, Message, Heal, Damage,
  Win, Lose, Teleport, BranchScoreAtLeast, PlaySound,
};
struct Node {
  std::string id;
  NodeType type;
  int value = 0;              // amount / threshold
  std::string text;           // message / sound name
  float x = 0, y = 0, z = 0;  // teleport target
};
struct Edge { std::string from, to, port = "next"; };  // next|true|false
struct Graph { std::vector<Node> nodes; std::vector<Edge> edges; };

struct Instr { std::string op; int value = 0; std::string text; float x = 0, y = 0, z = 0; int jump = -1; };
struct Program { std::map<std::string, std::vector<Instr>> events; };  // gv_on_*
struct CompileResult { bool ok = false; std::vector<std::string> errors; Program program; };

inline bool isEvent(NodeType t) {
  return t == NodeType::OnStart || t == NodeType::OnUpdate || t == NodeType::OnCollect;
}
inline std::string eventName(NodeType t) {
  return t == NodeType::OnStart ? "gv_on_start"
       : t == NodeType::OnUpdate ? "gv_on_update" : "gv_on_collect";
}

inline CompileResult compile(const Graph& g) {
  CompileResult r;
  if (g.nodes.empty() || g.nodes.size() > 200) { r.errors.push_back("graph must have 1..200 nodes"); return r; }
  std::map<std::string, const Node*> by_id;
  for (const auto& n : g.nodes) {
    if (n.id.empty() || by_id.count(n.id)) { r.errors.push_back("duplicate/empty node id: " + n.id); return r; }
    if (n.text.size() > 200) { r.errors.push_back("node text too long: " + n.id); return r; }
    if ((n.type == NodeType::AddScore || n.type == NodeType::Heal || n.type == NodeType::Damage) &&
        (n.value < -100000 || n.value > 100000)) { r.errors.push_back("value out of range: " + n.id); return r; }
    by_id[n.id] = &n;
  }
  std::map<std::string, std::map<std::string, std::string>> out;
  for (const auto& e : g.edges) {
    if (!by_id.count(e.from) || !by_id.count(e.to)) { r.errors.push_back("dangling edge " + e.from + "->" + e.to); return r; }
    if (e.port != "next" && e.port != "true" && e.port != "false") { r.errors.push_back("bad port " + e.port); return r; }
    if (isEvent(by_id[e.to]->type)) { r.errors.push_back("edge into event node " + e.to); return r; }
    if (out[e.from].count(e.port)) { r.errors.push_back("duplicate " + e.port + " edge from " + e.from); return r; }
    out[e.from][e.port] = e.to;
  }
  // Emit one event chain; branch emits conditional jump over the true chain.
  std::function<bool(const std::string&, std::vector<Instr>&, std::set<std::string>&, int)> emit =
    [&](const std::string& id, std::vector<Instr>& code, std::set<std::string>& path, int depth) -> bool {
      if (depth > 64) { r.errors.push_back("graph chain too deep"); return false; }
      if (path.count(id)) { r.errors.push_back("cycle at node " + id); return false; }
      path.insert(id);
      const Node& n = *by_id[id];
      auto next = [&](const char* port) -> std::string {
        auto it = out.find(id); if (it == out.end()) return "";
        auto jt = it->second.find(port); return jt == it->second.end() ? "" : jt->second;
      };
      bool ok = true;
      switch (n.type) {
        case NodeType::AddScore: code.push_back({"add_score", n.value}); break;
        case NodeType::Message: code.push_back({"message", 0, n.text}); break;
        case NodeType::Heal: code.push_back({"heal", n.value}); break;
        case NodeType::Damage: code.push_back({"damage", n.value}); break;
        case NodeType::Win: code.push_back({"win"}); break;
        case NodeType::Lose: code.push_back({"lose"}); break;
        case NodeType::PlaySound: code.push_back({"play_sound", 0, n.text}); break;
        case NodeType::Teleport: { Instr i{"teleport"}; i.x = n.x; i.y = n.y; i.z = n.z; code.push_back(i); } break;
        case NodeType::BranchScoreAtLeast: {
          Instr br{"branch_score_ge", n.value}; code.push_back(br);
          std::size_t br_at = code.size() - 1;
          std::string t = next("true"), f = next("false");
          if (t.empty() && f.empty()) { r.errors.push_back("branch " + id + " has no true/false edge"); return false; }
          if (!t.empty()) ok = emit(t, code, path, depth + 1);
          Instr jmp{"jmp"}; code.push_back(jmp); std::size_t jmp_at = code.size() - 1;
          code[br_at].jump = static_cast<int>(code.size());  // false lands here
          if (ok && !f.empty()) ok = emit(f, code, path, depth + 1);
          code[jmp_at].jump = static_cast<int>(code.size());
          path.erase(id);
          return ok;
        }
        default: break;  // event nodes emit nothing
      }
      std::string nx = next("next");
      if (ok && !nx.empty()) ok = emit(nx, code, path, depth + 1);
      path.erase(id);
      return ok;
    };
  bool any_event = false;
  for (const auto& n : g.nodes) if (isEvent(n.type)) {
    any_event = true;
    std::vector<Instr> code; std::set<std::string> path;
    auto it = out.find(n.id);
    if (it != out.end() && it->second.count("next"))
      if (!emit(it->second.at("next"), code, path, 0)) return r;
    r.program.events[eventName(n.type)] = std::move(code);
  }
  if (!any_event) { r.errors.push_back("graph has no event node"); return r; }
  r.ok = r.errors.empty();
  return r;
}

// Execute IR through approved host API with fuel (Task 085).
struct Host {
  std::function<int()> score;
  std::function<void(const Instr&)> apply;  // add_score/message/heal/.../win/lose/teleport
};
inline bool run(const Program& p, const std::string& event, const Host& host,
                std::uint64_t fuel_budget = 10000) {
  auto it = p.events.find(event);
  if (it == p.events.end()) return true;
  sandbox::Fuel fuel(fuel_budget);
  const auto& code = it->second;
  for (std::size_t pc = 0; pc < code.size();) {
    if (!fuel.consume()) return false;  // safe failure
    const Instr& i = code[pc];
    if (i.op == "jmp") { pc = static_cast<std::size_t>(i.jump); continue; }
    if (i.op == "branch_score_ge") {
      bool cond = host.score && host.score() >= i.value;
      pc = cond ? pc + 1 : static_cast<std::size_t>(i.jump);
      continue;
    }
    if (host.apply) host.apply(i);
    ++pc;
  }
  return true;
}

}  // namespace gv::visual
