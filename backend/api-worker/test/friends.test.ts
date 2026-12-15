import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// Friends + private rooms (0012): request/accept, search, block,
// private room owner/invite/code authorization, public matchmaking
// never fills private, merge never moves private members.

function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
  const games = new Map<string, any>();
  const lobbies: any[] = [];
  const members = new Map<string, any>();
  const friends: any[] = [];
  const invites: any[] = [];
  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0] as string);
        return uid ? { ...users.get(uid), avatar_url: null } : null;
      }
      if (sql.includes("g.max_players")) {
        const g = games.get(a[0]);
        return g ? { id: g.id, status: g.status, max_players: 6,
          scene_json: null, manifest_json: null } : null;
      }
      if (sql.includes("FROM friend_links")) {
        return friends.find((f) =>
          (f.requester_id === a[0] && f.addressee_id === a[1]) ||
          (f.requester_id === a[2] && f.addressee_id === a[3])) ?? null;
      }
      if (sql.includes("FROM room_invites WHERE lobby_id")) {
        return invites.find((i) => i.lobby_id === a[0]
          && i.to_user === a[1] && i.status === "accepted") ?? null;
      }
      if (sql.includes("FROM room_invites WHERE id")) {
        return invites.find((i) => i.id === a[0] && i.to_user === a[1]
          && i.status === "pending" && i.expires_at > a[2]) ?? null;
      }
      if (sql.includes("FROM game_lobbies WHERE invite_code")) {
        return lobbies.find((l) => l.invite_code === a[0]) ?? null;
      }
      if (sql.includes("FROM lobby_members m JOIN games")) {
        const m = [...members.values()].filter((x) => x.user_id === a[0])
          .sort((x, y) => y.last_seen - x.last_seen)[0];
        return m ? { game_id: m.game_id, title: "FarmVerse",
          lobby_id: m.lobby_id, last_seen: m.last_seen } : null;
      }
      if (sql.includes("FROM users WHERE id = ? OR username")) {
        return [...users.values()].find((u) => u.id === a[0]
          || u.username.toLowerCase() === String(a[1]).toLowerCase()) ?? null;
      }
      throw new Error("unhandled first: " + sql);
    },
    async all() {
      const a = this.args;
      if (sql.includes("FROM lobby_members")) {
        return { results: [...members.values()]
          .filter((m) => m.game_id === a[0])
          .sort((x, y) => x.lobby_id.localeCompare(y.lobby_id) || x.slot - y.slot)
          .map((m) => ({ ...m })) };
      }
      if (sql.includes("FROM game_lobbies")) {
        return { results: lobbies.filter((l) => l.game_id === a[0])
          .map((l) => ({ ...l })) };
      }
      if (sql.includes("FROM friend_links f")) {
        return { results: friends
          .filter((f) => f.requester_id === a[1] || f.addressee_id === a[2])
          .map((f) => {
            const other = f.requester_id === a[0] ? f.addressee_id : f.requester_id;
            const u = users.get(other);
            return { ...f, other_id: other, username: u.username,
              character_type: u.character_type };
          }) };
      }
      if (sql.includes("i.to_user, i.status")) {
        return { results: invites
          .filter((i) => i.game_id === a[0] && i.lobby_id === a[1])
          .map((i) => ({ to_user: i.to_user, status: i.status,
            expires_at: i.expires_at,
            username: users.get(i.to_user).username })) };
      }
      if (sql.includes("SELECT lobby_id, to_user FROM room_invites")) {
        return { results: invites
          .filter((i) => i.game_id === a[0] && i.status === "pending"
            && i.expires_at > a[1])
          .map((i) => ({ lobby_id: i.lobby_id, to_user: i.to_user })) };
      }
      if (sql.includes("FROM room_invites i")) {
        return { results: invites
          .filter((i) => i.to_user === a[0] && i.status === "pending"
            && i.expires_at > a[1])
          .map((i) => ({ ...i, from_username: users.get(i.from_user).username,
            game_title: "FarmVerse",
            invite_code: lobbies.find((l) => l.id === i.lobby_id)?.invite_code,
            is_private: lobbies.find((l) => l.id === i.lobby_id)?.is_private ?? 0 })) };
      }
      if (sql.includes("FROM users")) {
        const q = String(a[0]).replace(/%/g, "").toLowerCase();
        return { results: [...users.values()]
          .filter((u) => u.username.toLowerCase().includes(q) && u.id !== a[1])
          .map((u) => ({ id: u.id, username: u.username,
            character_type: u.character_type })) };
      }
      throw new Error("unhandled all: " + sql);
    },
    async run() {
      const a = this.args;
      let changes = 1;
      if (sql.startsWith("DELETE FROM lobby_members WHERE game_id = ? AND last_seen")) {
        for (const [k, m] of members)
          if (m.game_id === a[0] && m.last_seen < a[1]) members.delete(k);
      } else if (sql.startsWith("DELETE FROM lobby_members")) {
        members.delete(`${a[0]}|${a[1]}`);
      } else if (sql.startsWith("INSERT INTO game_lobbies") && sql.includes("is_private")) {
        lobbies.push({ id: a[0], game_id: a[1], is_private: a[2],
          owner_id: a[3], invite_code: a[4] });
      } else if (sql.startsWith("INSERT INTO game_lobbies")) {
        lobbies.push({ id: a[0], game_id: a[1], is_private: 0,
          owner_id: null, invite_code: null });
      } else if (sql.startsWith("INSERT INTO lobby_members")) {
        members.set(`${a[0]}|${a[2]}`, { game_id: a[0], lobby_id: a[1],
          user_id: a[2], slot: a[3], username: a[4], character: a[5],
          x: a[6], y: a[7], z: a[8], rot: a[9], last_seen: a[10] });
      } else if (sql.includes("UPDATE lobby_members SET lobby_id")) {
        const m = members.get(`${a[2]}|${a[3]}`);
        if (m) { m.lobby_id = a[0]; m.slot = a[1]; }
      } else if (sql.includes("UPDATE lobby_members SET x")) {
        const m = members.get(`${a[a.length - 2]}|${a[a.length - 1]}`);
        if (m) { m.x = a[0]; m.y = a[1]; m.z = a[2]; m.rot = a[3];
          m.character = a[4];
          m.last_seen = sql.includes("username") ? a[6] : a[5];
          if (sql.includes("username")) m.username = a[5]; }
      } else if (sql.startsWith("INSERT INTO friend_links")) {
        friends.push({ requester_id: a[0], addressee_id: a[1],
          status: sql.includes("'blocked'") ? "blocked" : "pending" });
      } else if (sql.includes("UPDATE friend_links SET status = 'accepted'")) {
        const f = friends.find((x) => x.requester_id === a[0]
          && x.addressee_id === a[1] && x.status === "pending");
        if (f) f.status = "accepted"; else changes = 0;
      } else if (sql.startsWith("DELETE FROM friend_links WHERE requester_id")) {
        const i = friends.findIndex((x) => x.requester_id === a[0]
          && x.addressee_id === a[1] && x.status === "pending");
        if (i >= 0) friends.splice(i, 1);
      } else if (sql.startsWith("DELETE FROM friend_links")) {
        for (let i = friends.length - 1; i >= 0; i--) {
          const f = friends[i];
          if ((f.requester_id === a[0] && f.addressee_id === a[1])
            || (f.requester_id === a[2] && f.addressee_id === a[3]))
            friends.splice(i, 1);
        }
      } else if (sql.startsWith("INSERT INTO room_invites")) {
        invites.push({ id: a[0], game_id: a[1], lobby_id: a[2],
          from_user: a[3], to_user: a[4], status: "pending",
          expires_at: a[5] });
      } else if (sql.startsWith("UPDATE room_invites")) {
        const i = invites.find((x) => x.id === a[1]);
        if (i) i.status = a[0];
      } else throw new Error("unhandled run: " + sql);
      return { success: true, meta: { changes } };
    },
  });
  return { users, sessions, games, lobbies, members, friends, invites,
    prepare: (sql: string) => stmt(sql),
    batch: async (ss: any[]) => { for (const s of ss) await s.run(); } };
}

async function setup() {
  const db = fakeDb();
  for (const [id, name] of [["u1", "Mehedi"], ["u2", "Rina"], ["u3", "Karim"],
      ["u4", "Sakib"], ["u5", "Nusrat"], ["u6", "Arif"], ["u7", "Tania"],
      ["u8", "Hasan"]] as const) {
    db.users.set(id, { id, email: `${id}@x.com`, username: name,
      password_hash: "x", character_type: "boy", developer_enabled: 0,
      is_admin: 0, suspended_at: null, created_at: "now" });
    db.sessions.set(await hashToken(`token-${id}`), id);
  }
  db.games.set("g1", { id: "g1", status: "published", max_players: 6 });
  const env = { DB: db as any, ALLOWED_ORIGIN: "https://example.com" };
  const call = async (who: string | null, method: string, path: string,
      body?: unknown) => {
    const res = await worker.fetch(new Request(`https://api.test${path}`, {
      method, headers: { "content-type": "application/json",
        ...(who ? { authorization: `Bearer token-${who}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env);
    return { status: res.status, data: await res.json() as any };
  };
  const befriend = async (a: string, bName: string, b: string) => {
    assert.equal((await call(a, "POST", "/api/friends/request",
      { username: bName })).status, 200);
    assert.equal((await call(b, "POST", "/api/friends/respond",
      { userId: a, action: "accept" })).status, 200);
  };
  return { db, call, befriend };
}

test("friend request, accept, search relation, list, remove, block", async () => {
  const { call, befriend } = await setup();
  assert.equal((await call(null, "GET", "/api/friends")).status, 401);
  await befriend("u1", "Rina", "u2");
  const list = await call("u1", "GET", "/api/friends");
  assert.equal(list.data.friends[0].username, "Rina");
  assert.equal(list.data.friends[0].online, false);
  const search = await call("u1", "GET", "/api/users/search?q=rin");
  assert.equal(search.data.users[0].relation, "friends");
  assert.equal((await call("u1", "POST", "/api/friends/request",
    { username: "Rina" })).status, 409);
  await call("u1", "POST", "/api/friends/remove", { userId: "u2" });
  assert.equal((await call("u1", "GET", "/api/friends")).data.friends.length, 0);
  await call("u1", "POST", "/api/friends/block", { userId: "u2" });
  assert.equal((await call("u2", "POST", "/api/friends/request",
    { username: "Mehedi" })).status, 403);
});

test("private room: invite friend, accept joins same lobby, stranger 403, code joins", async () => {
  const { call, befriend } = await setup();
  await befriend("u1", "Rina", "u2");
  const priv = await call("u1", "POST", "/api/games/g1/lobby/private", {});
  assert.equal(priv.status, 200);
  assert.equal(priv.data.isPrivate, true);
  assert.ok(priv.data.inviteCode);
  // Non-friend cannot be invited; stranger cannot join by lobbyId.
  assert.equal((await call("u1", "POST", "/api/games/g1/lobby/invite",
    { username: "Karim" })).status, 403);
  assert.equal((await call("u3", "POST", "/api/games/g1/lobby/join",
    { lobbyId: priv.data.lobbyId })).status, 403);
  // Invite friend -> popup list -> accept -> join same lobby.
  assert.equal((await call("u1", "POST", "/api/games/g1/lobby/invite",
    { username: "Rina" })).status, 200);
  const invites = await call("u2", "GET", "/api/room-invites");
  assert.equal(invites.data.invites[0].from, "Mehedi");
  const acc = await call("u2", "POST",
    `/api/room-invites/${invites.data.invites[0].id}/accept`, {});
  const joined = await call("u2", "POST", "/api/games/g1/lobby/join",
    { lobbyId: acc.data.lobbyId });
  assert.equal(joined.data.lobbyId, priv.data.lobbyId);
  assert.equal(joined.data.members.length, 2);
  // Code join works for anyone with the code.
  const byCode = await call("u3", "POST", "/api/games/g1/lobby/join",
    { code: priv.data.inviteCode });
  assert.equal(byCode.data.lobbyId, priv.data.lobbyId);
  assert.equal(byCode.data.members.length, 3);
});

test("public matchmaking never fills private; merge never moves private", async () => {
  const { db, call, befriend } = await setup();
  await befriend("u1", "Rina", "u2");
  const priv = await call("u1", "POST", "/api/games/g1/lobby/private", {});
  await call("u1", "POST", "/api/games/g1/lobby/invite", { username: "Rina" });
  const inv = (await call("u2", "GET", "/api/room-invites")).data.invites[0];
  await call("u2", "POST", `/api/room-invites/${inv.id}/accept`, {});
  await call("u2", "POST", "/api/games/g1/lobby/join", { lobbyId: priv.data.lobbyId });
  // 6 public players: none lands in the private room.
  for (const u of ["u3", "u4", "u5", "u6", "u7", "u8"]) {
    const r = await call(u, "POST", "/api/games/g1/lobby/join", {});
    assert.notEqual(r.data.lobbyId, priv.data.lobbyId);
  }
  // Public lobby loses 2 -> rebalance must not pull private members.
  await call("u3", "POST", "/api/games/g1/lobby/leave", {});
  await call("u4", "POST", "/api/games/g1/lobby/leave", {});
  assert.equal(db.members.get("g1|u1").lobby_id, priv.data.lobbyId);
  assert.equal(db.members.get("g1|u2").lobby_id, priv.data.lobbyId);
  const st = await call("u1", "GET", "/api/games/g1/lobby/members");
  assert.equal(st.data.members.length, 2);
  assert.equal(st.data.isPrivate, true);
});

test("Play with Friend party: public fill, reserved seat, merge keeps party", async () => {
  const { db, call, befriend } = await setup();
  await befriend("u1", "Rina", "u2");
  const party = await call("u1", "POST", "/api/games/g1/lobby/party", {});
  assert.equal(party.status, 200);
  assert.equal(party.data.isPrivate, false);
  assert.equal(party.data.isParty, true);
  assert.equal(party.data.mode, "party");
  assert.ok(party.data.inviteCode);
  // Stranger cannot targeted-join by lobbyId; owner invites friend.
  assert.equal((await call("u3", "POST", "/api/games/g1/lobby/join",
    { lobbyId: party.data.lobbyId })).status, 403);
  assert.equal((await call("u1", "POST", "/api/games/g1/lobby/invite",
    { username: "Rina" })).status, 200);
  // Invite status polling: pending for owner, 403 for others.
  let st = await call("u1", "GET", "/api/games/g1/lobby/invite-status");
  assert.equal(st.data.invites[0].username, "Rina");
  assert.equal(st.data.invites[0].status, "pending");
  assert.equal((await call("u3", "GET",
    "/api/games/g1/lobby/invite-status")).status, 409);
  // Random players fill the party via plain matchmaking, but the
  // pending invite reserves one seat: 4 randoms in (1+4+reserved=6),
  // the 5th random goes to another lobby.
  for (const u of ["u3", "u4", "u5", "u6"]) {
    const r = await call(u, "POST", "/api/games/g1/lobby/join", {});
    assert.equal(r.data.lobbyId, party.data.lobbyId, u);
  }
  const fifth = await call("u7", "POST", "/api/games/g1/lobby/join", {});
  assert.notEqual(fifth.data.lobbyId, party.data.lobbyId);
  // Friend accepts -> status accepted (tick) -> joins reserved seat.
  const inv = (await call("u2", "GET", "/api/room-invites")).data.invites[0];
  assert.equal(inv.mode, "party");
  assert.equal(inv.isPrivate, false);
  await call("u2", "POST", `/api/room-invites/${inv.id}/accept`, {});
  st = await call("u1", "GET", "/api/games/g1/lobby/invite-status");
  assert.equal(st.data.invites[0].status, "accepted");
  const joined = await call("u2", "POST", "/api/games/g1/lobby/join",
    { lobbyId: party.data.lobbyId });
  assert.equal(joined.data.lobbyId, party.data.lobbyId);
  assert.equal(joined.data.members.length, 6);
  st = await call("u1", "GET", "/api/games/g1/lobby/invite-status");
  assert.equal(st.data.invites[0].status, "joined");
  // Merge never breaks the party: two randoms leave the party (6->4),
  // a smaller public lobby exists (u7 + u8); rebalance may pull the
  // public players IN, but owner+friend must stay in the party.
  await call("u8", "POST", "/api/games/g1/lobby/join", {});
  await call("u3", "POST", "/api/games/g1/lobby/leave", {});
  await call("u4", "POST", "/api/games/g1/lobby/leave", {});
  assert.equal(db.members.get("g1|u1").lobby_id, party.data.lobbyId);
  assert.equal(db.members.get("g1|u2").lobby_id, party.data.lobbyId);
});

test("party smaller than public lobby: merge does not pull party out", async () => {
  const { db, call, befriend } = await setup();
  await befriend("u1", "Rina", "u2");
  // Public lobby of 4 first.
  for (const u of ["u3", "u4", "u5", "u6"])
    await call(u, "POST", "/api/games/g1/lobby/join", {});
  const party = await call("u1", "POST", "/api/games/g1/lobby/party", {});
  await call("u1", "POST", "/api/games/g1/lobby/invite", { username: "Rina" });
  const inv = (await call("u2", "GET", "/api/room-invites")).data.invites[0];
  await call("u2", "POST", `/api/room-invites/${inv.id}/accept`, {});
  await call("u2", "POST", "/api/games/g1/lobby/join",
    { lobbyId: party.data.lobbyId });
  // Heartbeats trigger rebalance: party of 2 must not be merged into
  // the public 4 (that would break Play with Friend grouping).
  await call("u3", "POST", "/api/games/g1/lobby/heartbeat", {});
  await call("u1", "POST", "/api/games/g1/lobby/heartbeat", {});
  assert.equal(db.members.get("g1|u1").lobby_id, party.data.lobbyId);
  assert.equal(db.members.get("g1|u2").lobby_id, party.data.lobbyId);
  // Code join into party works too.
  const byCode = await call("u7", "POST", "/api/games/g1/lobby/join",
    { code: party.data.inviteCode });
  assert.equal(byCode.data.lobbyId, party.data.lobbyId);
});
