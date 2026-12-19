import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { _resetClockForTests, clockTool } from "../luci-clock.js";
import { soundsRoute, findSound, listSounds } from "../luci-sounds.js";

function d1() {
  _resetClockForTests();
  const db = new DatabaseSync(":memory:");
  return { db, DB: { prepare(sql) { let args = []; const st = db.prepare(sql); return { bind(...a) { args = a; return this; }, async run() { const r = st.run(...args); return { meta: { changes: r.changes } }; }, async first() { return st.get(...args) ?? null; }, async all() { return { results: st.all(...args) }; } }; } } };
}
const rss = items => "<rss><channel>" + items.map(([t, s]) => "<item><title>" + t + " - " + s + "</title><source url='x'>" + s + "</source></item>").join("") + "</channel></rss>";
const files = () => { const m = new Map(); return { put: async (k, v) => m.set(k, v), get: async k => m.has(k) ? { body: m.get(k) } : null, delete: async k => m.delete(k), m }; };
const wav = n => { const b = new Uint8Array(n); b.set([82, 73, 70, 70]); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const call = async (env, method, path, body) => { const r = await soundsRoute(new Request("https://x" + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, new URL("https://x" + path)); return { status: r.status, body: r.headers.get("content-type").includes("json") ? await r.json() : await r.arrayBuffer() }; };

test("make, list, play, rename and delete alarm sounds; pick one for an alarm", async () => {
  const env = { ...d1(), FILES: files() };
  let l = await listSounds(env);
  assert.deepEqual(l.map(s => s.id), ["tone", "wake"]);
  assert.equal(l[1].pending, true);
  const made = await call(env, "POST", "/api/sounds", { name: "Boss mode", script: "[excited] Get up!", audio: wav(5000), provider: "gemini", voice: "autumn" });
  assert.equal(made.status, 200); assert.equal(made.body.item.made_with, "Gemini (backup voice)");
  assert.equal((await call(env, "POST", "/api/sounds", { name: "boss mode", audio: wav(5000) })).status, 409);
  await call(env, "POST", "/api/sounds", { id: "wake", audio: wav(9000), provider: "groq", voice: "autumn" });
  l = await listSounds(env);
  assert.deepEqual(l.map(s => s.name), ["Plain alarm tone", "Wake-up script", "Boss mode"]);
  assert.equal(l[1].made_with, "Groq Orpheus (autumn)");
  const id = l[2].id;
  assert.equal((await call(env, "GET", "/api/sounds/" + id + "/audio")).body.byteLength, 5000);
  assert.equal(await findSound(env, "the wake-up script"), "wake");
  assert.equal(await findSound(env, "plain tone"), "tone");
  assert.equal(await findSound(env, "boss"), id);
  assert.equal(await findSound(env, "lullaby"), null);
  const now = Date.UTC(2026, 11, 17, 10);
  const r = await clockTool(env, "clock.create", { time: "6:00 AM", date: "tomorrow", title: "Wake up", sound: "the wake-up script" }, now);
  assert.match(r.text, /It'll play Wake-up script\./); assert.equal(r.sound, "wake");
  assert.match((await clockTool(env, "clock.create", { time: "6:00 AM", title: "x", sound: "lullaby" }, now)).error, /don't have an alarm sound called "lullaby"/);
  await clockTool(env, "clock.create", { time: "7:00 AM", date: "tomorrow", title: "Gym", sound: "Boss mode" }, now);
  assert.equal((await call(env, "PATCH", "/api/sounds/" + id, { name: "Drill sergeant" })).status, 200);
  assert.equal((await call(env, "DELETE", "/api/sounds/wake")).status, 400);
  assert.equal((await call(env, "DELETE", "/api/sounds/" + id)).status, 200);
  assert.equal(env.db.prepare("SELECT sound FROM luci_alarms WHERE title='Gym'").get().sound, "", "its alarms go back to the usual sound");
  assert.equal(env.FILES.m.size, 1);
});
