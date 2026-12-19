// Each account sees only its own chats, notes, alarms and files; a delete wipes them; buyers can't change models.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { scopeSql, PER_USER_TABLES, SHARED_TABLES } from "../tenancy.js";
import { readFileSync, readdirSync } from "node:fs";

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
function fakeR2() {
  const m = new Map();
  const obj = (key, v) => ({ key, size: v.bytes.length, httpMetadata: v.meta || {}, writeHttpMetadata(h) { if (v.meta?.contentType) h.set("content-type", v.meta.contentType); }, body: new Blob([v.bytes]).stream(), arrayBuffer: async () => v.bytes.buffer, text: async () => new TextDecoder().decode(v.bytes), uploaded: new Date() });
  return {
    _m: m,
    get: async k => (m.has(k) ? obj(k, m.get(k)) : null), head: async k => (m.has(k) ? obj(k, m.get(k)) : null),
    put: async (k, v, o) => { const bytes = typeof v === "string" ? new TextEncoder().encode(v) : v instanceof ArrayBuffer ? new Uint8Array(v) : v instanceof Uint8Array ? v : new Uint8Array(await new Response(v).arrayBuffer()); m.set(k, { bytes, meta: o?.httpMetadata }); return obj(k, m.get(k)); },
    delete: async ks => { for (const k of [].concat(ks)) m.delete(k); },
    list: async o => ({ objects: [...m.keys()].filter(k => k.startsWith(o?.prefix || "")).map(k => obj(k, m.get(k))), truncated: false })
  };
}
async function setup() {
  const worker = (await import("../worker.js")).default;
  const env = { DB: fakeD1(), FILES: fakeR2(), LUCI_SETUP_CODE: "SETUP-TEST", LUCI_SESSION_SECRET: "s".repeat(64), GROQ_API_KEY: "g" };
  globalThis.fetch = async (url, init) => {
    if (/groq\.com/.test(String(url))) return new Response(JSON.stringify({ choices: [{ message: { content: "Okay." } }] }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ error: "offline in test" }), { status: 503 });
  };
  const raw = async (path, init = {}) => worker.fetch(new Request("https://luci.test" + path, init), env, { waitUntil() {} });
  const call = async (path, body, token, method) => {
    const r = await raw(path, { method: method || (body ? "POST" : "GET"), headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  const admin = (await call("/api/account/join", { code: "SETUP-TEST", handle: "owner", name: "Owner", pin: "482915" })).data;
  const buyer = async (handle, pin) => { const code = (await call("/api/account/invites", {}, admin.token)).data.code; return (await call("/api/account/join", { code, handle, name: handle, pin }, null)).data; };
  return { worker, env, raw, call, admin, buyer, scheduled: (cron) => worker.scheduled({ cron }, env, { waitUntil: p => p }) };
}

test("every table the code uses is either per-account or shared", () => {
  const known = new Set([...PER_USER_TABLES, ...SHARED_TABLES]);
  const files = readdirSync(new URL("..", import.meta.url)).filter(f => f.endsWith(".js") && !/^(left-out|luci-face-page|luci-3d-page|tenancy|owner-lock)\.js$/.test(f));
  const missing = new Set();
  for (const f of files) for (const m of readFileSync(new URL("../" + f, import.meta.url), "utf8").matchAll(/\b(luci_[a-z0-9_]+)\b/g)) if (!known.has(m[1]) && !/^luci_(settings_kv|stick_ollama|reply)$/.test(m[1])) missing.add(m[1] + " (" + f + ")");
  assert.deepEqual([...missing].filter(x => !/^luci_(id|core|face|pc|desk|usb)/.test(x)), []);
});

test("sql for one account only touches that account's tables", () => {
  const uid = "3f2b8c1e-0000-4000-8000-000000000001";
  assert.equal(scopeSql(uid, "SELECT * FROM luci_notes JOIN luci_models ON 1"), "SELECT * FROM u_3f2b8c1e000040008000000000000001_luci_notes JOIN luci_models ON 1");
  assert.equal(scopeSql(uid, "SELECT 1 FROM luci_settings_kv"), "SELECT 1 FROM luci_settings_kv");
});

test("notes, alarms, chat history and files stay with their own account", async () => {
  const s = await setup();
  const ana = await s.buyer("ana", "731946"), ben = await s.buyer("ben", "864213");
  assert.equal((await s.call("/api/notes", { text: "Ana's secret plan" }, ana.token)).status, 200);
  const at = new Date(Date.now() + 3600e3).toISOString();
  assert.equal((await s.call("/api/alarms", { title: "Ana's dentist", at }, ana.token)).status, 200);
  await s.call("/api/chat", { text: "remember my locker code is 4412" }, ana.token);
  const benNotes = await s.call("/api/notes", null, ben.token), anaNotes = await s.call("/api/notes", null, ana.token);
  assert.doesNotMatch(JSON.stringify(benNotes.data), /secret plan/); assert.match(JSON.stringify(anaNotes.data), /secret plan/);
  assert.doesNotMatch(JSON.stringify((await s.call("/api/alarms", null, ben.token)).data), /dentist/);
  assert.match(JSON.stringify((await s.call("/api/alarms", null, ana.token)).data), /dentist/);
  assert.doesNotMatch(JSON.stringify((await s.call("/api/history", null, ben.token)).data), /4412/);
  assert.match(JSON.stringify((await s.call("/api/history", null, ana.token)).data), /4412/);
  // files
  const fd = new FormData(); fd.append("file", new File(["hello ana"], "ana.txt", { type: "text/plain" }));
  const up = await s.raw("/api/upload", { method: "POST", headers: { authorization: "Bearer " + ana.token }, body: fd });
  const upd = await up.json(); assert.equal(up.status, 200, JSON.stringify(upd));
  const key = upd.key || upd.file?.key || upd.item?.key; assert.ok(key, JSON.stringify(upd));
  assert.ok([...s.env.FILES._m.keys()].every(k => k.startsWith("u/")), "stored in the account's folder");
  assert.equal((await s.call("/api/files", null, ben.token)).data.items.length, 0);
  assert.equal((await s.call("/api/files", null, ana.token)).data.items.length, 1);
  const pub = await s.raw("/files/" + key); assert.equal(pub.status, 200); assert.equal(await pub.text(), "hello ana");
  assert.equal((await s.raw("/files/luci/references/nothing.txt")).status, 404);
});

test("buyers can't change the shared model list", async () => {
  const s = await setup();
  const ana = await s.buyer("ana", "731946");
  assert.equal((await s.call("/api/manager/models", { alias: "x", name: "x", provider: "groq", model: "m", kind: "chat" }, ana.token)).status, 403);
});

test("deleting an account wipes its data and files, and leaves others alone", async () => {
  const s = await setup();
  const ana = await s.buyer("ana", "731946"), ben = await s.buyer("ben", "864213");
  await s.call("/api/notes", { text: "ana note" }, ana.token); await s.call("/api/notes", { text: "ben note" }, ben.token);
  const fd = new FormData(); fd.append("file", new File(["x"], "a.txt"));
  await s.raw("/api/upload", { method: "POST", headers: { authorization: "Bearer " + ana.token }, body: fd });
  const del = await s.call("/api/account/users/" + ana.user.id, null, s.admin.token, "DELETE");
  assert.equal(del.status, 200, JSON.stringify(del.data));
  const tables = s.env.DB._db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE ?").all("u_" + ana.user.id.replace(/-/g, "") + "%");
  assert.equal(tables.length, 0);
  assert.equal([...s.env.FILES._m.keys()].filter(k => k.includes(ana.user.id.replace(/-/g, ""))).length, 0);
  assert.equal((await s.call("/api/account/me", null, ana.token)).status, 401);
  assert.match(JSON.stringify((await s.call("/api/notes", null, ben.token)).data), /ben note/);
});

test("the server clock runs each account's own reminders", async () => {
  const s = await setup();
  const ana = await s.buyer("ana", "731946"), ben = await s.buyer("ben", "864213");
  const { CLOCK_CRON } = await import("../luci-clock.js");
  await s.call("/api/chat", { text: "hi" }, ana.token); await s.call("/api/chat", { text: "hi" }, ben.token);
  const past = new Date(Date.now() - 90e3).toISOString();
  const t = "u_" + ana.user.id.replace(/-/g, "") + "_luci_alarms";
  const cols = s.env.DB._db.prepare("SELECT name FROM pragma_table_info(?)").all(t).map(r => r.name);
  assert.ok(cols.includes("kind"), "ana has her own alarm table");
  s.env.DB._db.prepare("INSERT INTO " + t + "(id,title,at,done,created_at,kind) VALUES('a1','Stretch',?,0,?,'alarm')").run(past, past);
  await s.scheduled(CLOCK_CRON); await new Promise(r => setTimeout(r, 50));
  assert.match(JSON.stringify((await s.call("/api/history", null, ana.token)).data), /Stretch/);
  assert.doesNotMatch(JSON.stringify((await s.call("/api/history", null, ben.token)).data), /Stretch/);
});
