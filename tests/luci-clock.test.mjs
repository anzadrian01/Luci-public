// Run: node --test tests/
// Uses an in-memory SQLite database that behaves like D1, and fake Telegram/Twilio responses (nothing is sent).
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { parseWhen, parseClockTime, nextOccurrence, clockTool, runClock, ensureClockColumns, _resetClockForTests, manilaToUtcMs, scheduledTaskText, callFromChat } from "../luci-clock.js";

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null
  });
  return { prepare: sql => stmt(sql), _db: db };
}
const freshEnv = (extra = {}) => { _resetClockForTests(); return { DB: fakeD1(), ...extra }; };
// 3:45 PM Wednesday Dec 17 2026, Manila
const NOW = manilaToUtcMs(2026, 12, 17, 15, 45);

test("reads clock times", () => {
  assert.deepEqual(parseClockTime("16:40"), { h: 16, mi: 40 });
  assert.deepEqual(parseClockTime("4:40 PM"), { h: 16, mi: 40 });
  assert.deepEqual(parseClockTime("4pm"), { h: 16, mi: 0 });
  assert.deepEqual(parseClockTime("12:05 a.m."), { h: 0, mi: 5 });
  assert.deepEqual(parseClockTime("noon"), { h: 12, mi: 0 });
  assert.equal(parseClockTime("25:00"), null);
  assert.equal(parseClockTime("4"), null);
});

test("works out when a timed task first runs, in Manila time", () => {
  assert.equal(parseWhen({ time: "16:40" }, NOW).ms, Date.parse("2026-12-17T08:40:00Z"));
  // a time already past today rolls to tomorrow when no date was given
  assert.equal(parseWhen({ time: "9:00 AM" }, NOW).ms, Date.parse("2026-12-18T01:00:00Z"));
  assert.match(parseWhen({ time: "9:00 AM", date: "today" }, NOW).error, /already passed/);
  assert.equal(parseWhen({ time: "07:30", date: "tomorrow" }, NOW).ms, Date.parse("2026-12-17T23:30:00Z"));
  assert.equal(parseWhen({ in_minutes: 20 }, NOW).ms, NOW + 20 * 60000);
  assert.equal(parseWhen({ at: "2026-12-17T16:40:00+08:00" }, NOW).ms, Date.parse("2026-12-17T08:40:00Z"));
  assert.match(parseWhen({ at: "2026-12-17T16:40:00" }, NOW).error, /time zone/);
  // weekdays skip Saturday Dec 19 and Sunday Dec 20
  const sat = manilaToUtcMs(2026, 12, 19, 10, 0);
  assert.equal(parseWhen({ time: "08:00", repeat: "weekdays" }, sat).ms, manilaToUtcMs(2026, 12, 21, 8, 0));
});

test("repeats move to the next occurrence", () => {
  const at = manilaToUtcMs(2026, 12, 18, 8, 0); // Friday
  assert.equal(nextOccurrence(at, "daily", at), manilaToUtcMs(2026, 12, 19, 8, 0));
  assert.equal(nextOccurrence(at, "weekdays", at), manilaToUtcMs(2026, 12, 21, 8, 0));
  assert.equal(nextOccurrence(at, "weekly", at), manilaToUtcMs(2026, 12, 25, 8, 0));
  assert.equal(nextOccurrence(at, "", at), null);
  // after a long gap it skips straight to the next future time
  assert.equal(nextOccurrence(at, "daily", at + 5 * 86400000 + 1000), manilaToUtcMs(2026, 12, 24, 8, 0));
});

test("adds clock columns to an existing luci_alarms table once", async () => {
  const env = freshEnv();
  env.DB._db.exec("CREATE TABLE luci_alarms (id TEXT PRIMARY KEY,title TEXT NOT NULL,at TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL, repeat TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'alarm', agenda INTEGER NOT NULL DEFAULT 0)");
  env.DB._db.exec("INSERT INTO luci_alarms (id,title,at,created_at) VALUES ('old','Old alarm','2026-12-20T00:00:00.000Z','x')");
  await ensureClockColumns(env);
  _resetClockForTests();
  await ensureClockColumns(env); // second time is a no-op
  const cols = env.DB._db.prepare("PRAGMA table_info(luci_alarms)").all().map(c => c.name);
  for (const c of ["prompt", "notify", "last_run_at", "last_result", "runs"]) assert.ok(cols.includes(c), c);
  assert.equal(env.DB._db.prepare("SELECT prompt FROM luci_alarms WHERE id='old'").get().prompt, "");
});

test("LUCI creates, lists and cancels clock items from chat", async () => {
  const env = freshEnv();
  const made = await clockTool(env, "clock.create", { time: "16:40", title: "Cinema photo", prompt: "Make a candid photo of yourself at SM City Calamba cinema and post it to your Facebook Page.", notify: "telegram, call, sms" }, NOW);
  assert.equal(made.ok, true);
  assert.equal(made.kind, "task");
  assert.equal(made.notify, "telegram,call");
  assert.match(made.text, /4:40 PM/);
  const rem = await clockTool(env, "clock.create", { in_minutes: 30, title: "Stretch" }, NOW);
  assert.equal(rem.kind, "alarm");
  const list = await clockTool(env, "clock.list", {}, NOW);
  assert.equal(list.items.length, 2);
  assert.match(list.text, /Cinema photo/);
  assert.match((await clockTool(env, "clock.cancel", { title: "cinema" }, NOW)).text, /Cancelled: Cinema photo/);
  assert.match((await clockTool(env, "clock.cancel", { id: rem.id.slice(0, 8) }, NOW)).text, /Stretch/);
  assert.equal((await clockTool(env, "clock.list", {}, NOW)).items.length, 0);
  assert.ok((await clockTool(env, "clock.create", { time: "9:00", date: "today" }, NOW)).error);
});

test("the clock runs a due task once, as a chat prompt, and records the result", async () => {
  const env = freshEnv();
  const made = await clockTool(env, "clock.create", { time: "16:40", title: "Cinema photo", prompt: "Make a photo and post it.", notify: "telegram" }, NOW);
  const notes = [], ran = [], tg = [];
  const deps = { note: async t => notes.push(t), runTask: async row => { ran.push(scheduledTaskText(row)); return { reply: "Posted it to the blog." }; }, telegram: async t => tg.push(t), call: async () => { throw new Error("should not call"); } };
  // not yet due
  assert.equal((await runClock(env, { ...deps, nowMs: NOW })).length, 0);
  const at = Date.parse(made.at);
  // two overlapping cron runs: only one of them runs it
  const [a, b] = await Promise.all([runClock(env, { ...deps, nowMs: at + 5000 }), runClock(env, { ...deps, nowMs: at + 6000 })]);
  assert.equal(a.length + b.length, 1);
  assert.equal(ran.length, 1);
  assert.match(ran[0], /^\[Scheduled task you set for .*4:40 PM.*\] Make a photo and post it\.$/);
  assert.match(notes[0], /Starting your scheduled task: Cinema photo/);
  assert.match(tg[0], /Posted it to the blog/);
  const row = env.DB._db.prepare("SELECT done,runs,last_result FROM luci_alarms WHERE id=?").get(made.id);
  assert.equal(row.done, 1);
  assert.equal(row.runs, 1);
  assert.match(row.last_result, /^Done: Posted it/);
  assert.equal((await runClock(env, { ...deps, nowMs: at + 70000 })).length, 0);
});

test("a failed task is reported in chat, and a repeating task moves on", async () => {
  const env = freshEnv();
  const made = await clockTool(env, "clock.create", { time: "16:40", repeat: "daily", title: "Daily post", prompt: "Post a greeting." }, NOW);
  const notes = [];
  const at = Date.parse(made.at);
  await runClock(env, { note: async t => notes.push(t), runTask: async () => ({ error: "Gemini: quota" }), nowMs: at + 1000 });
  assert.match(notes.at(-1), /didn't finish: Gemini: quota/);
  const row = env.DB._db.prepare("SELECT done,at,last_result FROM luci_alarms WHERE id=?").get(made.id);
  assert.equal(row.done, 0);
  assert.equal(row.at, new Date(at + 86400000).toISOString());
  assert.match(row.last_result, /^Failed: Gemini/);
});

test("reminders post in chat after a minute's grace; old misses are skipped, not run late", async () => {
  const env = freshEnv();
  const rem = await clockTool(env, "clock.create", { in_minutes: 10, title: "Call the bank", notify: "call" }, NOW);
  const task = await clockTool(env, "clock.create", { in_minutes: 10, title: "Old task", prompt: "Do it." }, NOW);
  const notes = [], calls = [], ran = [];
  const deps = { note: async t => notes.push(t), runTask: async () => { ran.push(1); return { reply: "ok" }; }, call: async m => calls.push(m) };
  const at = Date.parse(rem.at);
  await runClock(env, { ...deps, nowMs: at + 10000 }); // inside the grace minute: the task runs, the reminder waits
  assert.equal(ran.length, 1);
  assert.equal(notes.filter(n => n.includes("Reminder")).length, 0);
  await runClock(env, { ...deps, nowMs: at + 61000 });
  assert.ok(notes.some(n => n === "⏰ Reminder: Call the bank"));
  assert.match(calls[0], /Call the bank/);
  // a task missed by 3 hours is skipped and noted
  const late = await clockTool(env, "clock.create", { in_minutes: 15, title: "Missed one", prompt: "Do it." }, NOW);
  await runClock(env, { ...deps, nowMs: Date.parse(late.at) + 3 * 3600000 });
  assert.equal(ran.length, 1);
  assert.ok(notes.some(n => /I missed the scheduled task "Missed one"/.test(n)));
  void task;
});

test("call me … and tell me … sets a LUCI call; the server posts it in chat when it's due", async () => {
  const env = freshEnv(), now = manilaToUtcMs(2026, 12, 17, 15, 45);
  assert.match(await callFromChat(env, "Call me at 5 PM and tell me to send the report", now), /📞 I'll call you in LUCI Live at Thu, Dec 17, 5:00 PM \(Manila\) and tell you: Send the report\./);
  assert.match(await callFromChat(env, "call me in 20 minutes to remind me to drink water", now), /3:05|4:05 PM.*Drink water/);
  assert.match(await callFromChat(env, "luci, call me tomorrow at 7am and remind me about the meeting with Mia", now), /Fri, Dec 18, 7:00 AM.*The meeting with Mia/);
  assert.equal(await callFromChat(env, "call me when you're free", now), null);
  assert.equal(await callFromChat(env, "remind me at 5 PM to send the report", now), null, "plain reminders stay alarms");
  const rows = env.DB._db.prepare("SELECT kind,title FROM luci_alarms ORDER BY at").all();
  assert.deepEqual(rows.map(r => r.kind), ["call", "call", "call"]);
  const notes = [];
  const done = await runClock(env, { note: async t => notes.push(t), runTask: async () => ({}), nowMs: manilaToUtcMs(2026, 12, 17, 16, 6, 30) });
  assert.equal(done.length, 1);
  assert.equal(notes[0], "📞 LUCI called you: Drink water");
  const list = await clockTool(env, "clock.list", {}, now);
  assert.match(list.text, /LUCI call · Send the report/);
});
