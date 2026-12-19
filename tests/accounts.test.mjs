// Buyer accounts: setup code makes the first admin once, invites make one account each,
// PINs are per account, buyers can't reach the admin Control Center, paused accounts are shut out.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => { try { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } catch (e) { if (/no such table/.test(e.message)) return { meta: { changes: 0 } }; throw e; } },
    all: async () => { try { return { results: db.prepare(sql).all(...args) }; } catch (e) { if (/no such table|no such column/.test(e.message)) return { results: [] }; throw e; } },
    first: async () => { try { return db.prepare(sql).get(...args) ?? null; } catch (e) { if (/no such table|no such column/.test(e.message)) return null; throw e; } }
  });
  return { prepare: sql => stmt(sql), batch: async l => Promise.all(l.map(x => x.run())), exec: async s => db.exec(s), _db: db };
}
async function setup() {
  const worker = (await import("../worker.js")).default;
  const env = { DB: fakeD1(), LUCI_SETUP_CODE: "SETUP-TEST", LUCI_SESSION_SECRET: "s".repeat(64) };
  globalThis.fetch = async () => new Response(JSON.stringify({ error: "offline in test" }), { status: 503 });
  const call = async (path, body, token, method) => {
    const r = await worker.fetch(new Request("https://luci.test" + path, { method: method || (body ? "POST" : "GET"), headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {} });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  return { call, env };
}

test("setup code makes the first admin only once", async () => {
  const { call } = await setup();
  const a = await call("/api/account/join", { code: "SETUP-TEST", handle: "owner", name: "Owner", pin: "482915" });
  assert.equal(a.status, 200, JSON.stringify(a.data)); assert.equal(a.data.user.role, "admin");
  const b = await call("/api/account/join", { code: "SETUP-TEST", handle: "sneaky", name: "X", pin: "482915" });
  assert.equal(b.status, 403);
});

test("an invite makes one buyer account; buyers can't open the Control Center or make invites", async () => {
  const { call, env } = await setup();
  const admin = (await call("/api/account/join", { code: "SETUP-TEST", handle: "owner", name: "Owner", pin: "482915" })).data.token;
  const inv = await call("/api/account/invites", { note: "Maria" }, admin);
  assert.equal(inv.status, 200); assert.match(inv.data.code, /^[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}$/);
  assert.equal(env.DB._db.prepare("SELECT COUNT(*) n FROM luci_invites WHERE code_hash=?").get(inv.data.code).n, 0, "codes are stored hashed");
  const join = await call("/api/account/join", { code: inv.data.code, handle: "maria", name: "Maria", pin: "731946" });
  assert.equal(join.status, 200); assert.equal(join.data.user.role, "buyer");
  const again = await call("/api/account/join", { code: inv.data.code, handle: "maria2", name: "M", pin: "731946" });
  assert.equal(again.status, 403);
  const buyer = join.data.token;
  assert.equal((await call("/api/account/me", null, buyer)).data.user.handle, "maria");
  assert.equal((await call("/api/admin/overview", null, buyer)).status, 403);
  assert.equal((await call("/api/account/invites", {}, buyer)).status, 403);
  assert.equal((await call("/api/account/users", null, admin)).data.users.length, 2);
  const row = env.DB._db.prepare("SELECT pin_hash FROM luci_users WHERE handle='maria'").get();
  assert.ok(!row.pin_hash.includes("731946") && row.pin_hash.length === 64);
});

test("sign-in is per account; wrong PINs lock that account; weak PINs are refused", async () => {
  const { call } = await setup();
  const admin = (await call("/api/account/join", { code: "SETUP-TEST", handle: "owner", name: "Owner", pin: "482915" })).data.token;
  const code = (await call("/api/account/invites", {}, admin)).data.code;
  assert.equal((await call("/api/account/join", { code, handle: "maria", name: "Maria", pin: "111111" })).status, 400);
  await call("/api/account/join", { code, handle: "maria", name: "Maria", pin: "731946" });
  assert.equal((await call("/api/admin/login", { handle: "maria", pin: "482915" })).status, 401);
  assert.equal((await call("/api/admin/login", { handle: "maria", pin: "731946" })).status, 200);
  assert.equal((await call("/api/admin/login", { handle: "nobody", pin: "731946" })).status, 401);
  for (let i = 0; i < 4; i++) await call("/api/admin/login", { handle: "maria", pin: "000999" });
  const locked = await call("/api/admin/login", { handle: "maria", pin: "000999" });
  assert.equal(locked.status, 429);
  assert.equal((await call("/api/admin/login", { handle: "maria", pin: "731946" })).status, 429);
  assert.equal((await call("/api/admin/login", { handle: "owner", pin: "482915" })).status, 200, "other accounts aren't locked");
});

test("pausing an account shuts it out; changing a PIN signs out old tokens", async () => {
  const { call } = await setup();
  const admin = (await call("/api/account/join", { code: "SETUP-TEST", handle: "owner", name: "Owner", pin: "482915" })).data.token;
  const code = (await call("/api/account/invites", {}, admin)).data.code;
  const j = (await call("/api/account/join", { code, handle: "maria", name: "Maria", pin: "731946" })).data;
  assert.equal((await call("/api/account/users/" + j.user.id, { status: "paused" }, admin)).status, 200);
  assert.equal((await call("/api/account/me", null, j.token)).status, 401);
  assert.equal((await call("/api/admin/login", { handle: "maria", pin: "731946" })).status, 403);
  await call("/api/account/users/" + j.user.id, { status: "active" }, admin);
  const t1 = (await call("/api/admin/login", { handle: "maria", pin: "731946" })).data.token;
  const ch = await call("/api/account/pin", { pin: "731946", new_pin: "864213" }, t1);
  assert.equal(ch.status, 200);
  assert.equal((await call("/api/account/me", null, t1)).status, 401, "old token stops working");
  assert.equal((await call("/api/account/me", null, ch.data.token)).status, 200);
});

test("an old single-owner token (v1) is not accepted", async () => {
  const { call } = await setup();
  assert.equal((await call("/api/account/me", null, "v1.9999999999." + "a".repeat(64))).status, 401);
});
