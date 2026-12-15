import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { hashToken } from "../src/auth.ts";

// Gift drops (0013): drop in front of a lobby member, only the named
// recipient claims, exactly once (atomic status flip).

function fakeDb() {
  const users = new Map<string, any>();
  const sessions = new Map<string, string>();
  const members = new Map<string, any>();
  const gifts: any[] = [];
  const scene = JSON.stringify({ format: "3d", farming: {
    enabled: true, crops: [{ id: "carrot" }, { id: "tomato" }] } });
  const stmt = (sql: string) => ({
    args: [] as any[],
    bind(...a: any[]) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (sql.includes("FROM sessions")) {
        const uid = sessions.get(a[0] as string);
        return uid ? { ...users.get(uid), avatar_url: null } : null;
      }
      if (sql.includes("v.scene_json")) {
        return a[0] === "g1"
          ? { id: "g1", status: "published", scene_json: scene } : null;
      }
      if (sql.includes("FROM lobby_members")) {
        return members.get(`${a[0]}|${a[1]}`) ?? null;
      }
      if (sql.includes("COUNT(*) AS n FROM game_gifts")) {
        return { n: gifts.filter((g) => g.from_user === a[0]
          && g.status === "dropped" && g.expires_at > a[1]).length };
      }
      if (sql.includes("FROM game_gifts g")) {
        const g = gifts.find((x) => x.id === a[0] && x.game_id === a[1]);
        return g ? { ...g, from_username: users.get(g.from_user).username }
          : null;
      }
      throw new Error("unhandled first: " + sql);
    },
    async all() {
      const a = this.args;
      if (sql.includes("FROM game_gifts g")) {
        return { results: gifts
          .filter((g) => g.game_id === a[0] && g.lobby_id === a[1]
            && g.status === "dropped" && g.expires_at > a[2])
          .map((g) => ({ ...g,
            from_username: users.get(g.from_user).username })) };
      }
      throw new Error("unhandled all: " + sql);
    },
    async run() {
      const a = this.args;
      let changes = 0;
      if (sql.includes("SET status = 'expired'")) {
        for (const g of gifts) {
          if (g.game_id === a[0] && g.lobby_id === a[1]
              && g.status === "dropped" && g.expires_at <= a[2]) {
            g.status = "expired"; changes++;
          }
        }
      } else if (sql.startsWith("INSERT INTO game_gifts")) {
        gifts.push({ id: a[0], game_id: a[1], lobby_id: a[2],
          from_user: a[3], to_user: a[4], item_kind: a[5], crop_id: a[6],
          mutation: a[7], x: a[8], y: a[9], z: a[10], status: "dropped",
          created_at: a[11], expires_at: a[12] });
        changes = 1;
      } else if (sql.includes("SET status = 'claimed'")) {
        const g = gifts.find((x) => x.id === a[1] && x.to_user === a[2]
          && x.status === "dropped" && x.expires_at > a[3]);
        if (g) { g.status = "claimed"; g.claimed_at = a[0]; changes = 1; }
      } else throw new Error("unhandled run: " + sql);
      return { success: true, meta: { changes } };
    },
  });
  return { users, sessions, members, gifts,
    prepare: (sql: string) => stmt(sql),
    batch: async (ss: any[]) => { for (const s of ss) await s.run(); } };
}

async function setup() {
  const db = fakeDb();
  for (const [id, name] of [["u1", "Mehedi"], ["u2", "Rina"],
      ["u3", "Karim"]] as const) {
    db.users.set(id, { id, email: `${id}@x.com`, username: name,
      password_hash: "x", character_type: "boy", developer_enabled: 0,
      is_admin: 0, suspended_at: null, created_at: "now" });
    db.sessions.set(await hashToken(`token-${id}`), id);
  }
  const now = Date.now();
  // u1 at origin, u2 2u away facing +z (rot 0), u3 same lobby far away.
  db.members.set("g1|u1", { lobby_id: "L1", username: "Mehedi",
    x: 0, y: 0, z: 0, rot: 0, last_seen: now });
  db.members.set("g1|u2", { lobby_id: "L1", username: "Rina",
    x: 2, y: 0, z: 0, rot: 0, last_seen: now });
  db.members.set("g1|u3", { lobby_id: "L1", username: "Karim",
    x: 40, y: 0, z: 0, rot: 0, last_seen: now });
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
  return { db, call };
}

test("gift drop lands in front of recipient; only recipient claims once", async () => {
  const { db, call } = await setup();
  assert.equal((await call(null, "GET", "/api/games/g1/gifts")).status, 401);
  const drop = await call("u1", "POST", "/api/games/g1/gifts",
    { toUserId: "u2", item: { kind: "crop", cropId: "carrot" } });
  assert.equal(drop.status, 200);
  // In front of u2 (facing +z): x same, z +1.2.
  assert.equal(drop.data.gift.x, 2);
  assert.ok(Math.abs(drop.data.gift.z - 1.2) < 1e-9);
  const id = drop.data.gift.id;
  const list = await call("u2", "GET", "/api/games/g1/gifts");
  assert.equal(list.data.gifts.length, 1);
  assert.equal(list.data.gifts[0].from, "Mehedi");
  // Sender and bystander cannot claim someone else's gift.
  assert.equal((await call("u1", "POST",
    `/api/games/g1/gifts/${id}/claim`, {})).status, 403);
  assert.equal((await call("u3", "POST",
    `/api/games/g1/gifts/${id}/claim`, {})).status, 403);
  // Recipient walks to it (server position near drop) and claims.
  db.members.get("g1|u2").z = 1;
  const claim = await call("u2", "POST",
    `/api/games/g1/gifts/${id}/claim`, {});
  assert.equal(claim.status, 200);
  assert.deepEqual(claim.data.gift.item,
    { kind: "crop", cropId: "carrot", mutation: null });
  // Duplicate claim can never succeed again.
  assert.equal((await call("u2", "POST",
    `/api/games/g1/gifts/${id}/claim`, {})).status, 409);
  assert.equal((await call("u2", "GET", "/api/games/g1/gifts"))
    .data.gifts.length, 0);
});

test("gift validation: item, proximity, self, lobby", async () => {
  const { db, call } = await setup();
  // Unknown crop / bad kind / mutation mismatch.
  assert.equal((await call("u1", "POST", "/api/games/g1/gifts",
    { toUserId: "u2", item: { kind: "crop", cropId: "nope" } })).status, 400);
  assert.equal((await call("u1", "POST", "/api/games/g1/gifts",
    { toUserId: "u2", item: { kind: "tool", cropId: "carrot" } })).status, 400);
  assert.equal((await call("u1", "POST", "/api/games/g1/gifts",
    { toUserId: "u2", item: { kind: "mutation", cropId: "carrot" } }))
    .status, 400);
  // Self gift.
  assert.equal((await call("u1", "POST", "/api/games/g1/gifts",
    { toUserId: "u1", item: { kind: "seed", cropId: "carrot" } })).status, 400);
  // Too far away.
  assert.equal((await call("u1", "POST", "/api/games/g1/gifts",
    { toUserId: "u3", item: { kind: "seed", cropId: "carrot" } })).status, 409);
  // Golden mutation gift works.
  const ok = await call("u1", "POST", "/api/games/g1/gifts",
    { toUserId: "u2",
      item: { kind: "mutation", cropId: "tomato", mutation: "golden" } });
  assert.equal(ok.status, 200);
  // Claim from too far is refused until recipient walks over.
  db.members.get("g1|u2").x = 30;
  assert.equal((await call("u2", "POST",
    `/api/games/g1/gifts/${ok.data.gift.id}/claim`, {})).status, 409);
  db.members.get("g1|u2").x = 2;
  assert.equal((await call("u2", "POST",
    `/api/games/g1/gifts/${ok.data.gift.id}/claim`, {})).status, 200);
});
