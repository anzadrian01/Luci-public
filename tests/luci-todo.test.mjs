import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { _resetClockForTests, clockTool } from "../luci-clock.js";
import { todoFromChat, todoTool, parseDue, briefLines } from "../luci-todo.js";
import { wakeOpen } from "../luci-wake-brief.js";

function d1() {
  _resetClockForTests();
  const db = new DatabaseSync(":memory:");
  return { db, DB: { prepare(sql) { let args = []; const st = db.prepare(sql); return { bind(...a) { args = a; return this; }, async run() { const r = st.run(...args); return { meta: { changes: r.changes } }; }, async first() { return st.get(...args) ?? null; }, async all() { return { results: st.all(...args) }; } }; } } };
}
const rss = items => "<rss><channel>" + items.map(([t, s]) => "<item><title>" + t + " - " + s + "</title><source url='x'>" + s + "</source></item>").join("") + "</channel></rss>";
const at = (d, h, m = 0) => Date.UTC(2026, 11, d, h - 8, m); // Manila time, Dec 2026 (Dec 18 is a Friday)

test("parseDue", () => {
  const now = at(18, 7);
  assert.equal(parseDue("today", now), "2026-12-18");
  assert.equal(parseDue("tomorrow", now), "2026-12-19");
  assert.equal(parseDue("monday", now), "2026-12-21");
  assert.equal(parseDue("fri", now), "2026-12-25");
  assert.equal(parseDue("Dec 20", now), "2026-12-20");
  assert.equal(parseDue("jan 3", now), "2027-01-03");
  assert.equal(parseDue("someday", now), null);
});

test("add, list, done and carry over by chat", async () => {
  const env = d1(), now = at(17, 21);
  assert.match(await todoFromChat(env, "add to my to-do: buy printer ink", now), /Added to your to-do: buy printer ink\./);
  assert.match(await todoFromChat(env, "Add for tomorrow: call the bank", now), /for tomorrow: call the bank/);
  assert.match(await todoFromChat(env, "add renew domain to my to-do list for Monday", now), /for Mon, Dec 21: renew domain/);
  assert.match(await todoFromChat(env, "todo: reply to Sam; check D1 usage", now), /check D1 usage/);
  assert.match(await todoFromChat(env, "add to my to-do: buy printer ink", now), /already on your to-do/);
  let list = await todoFromChat(env, "what's on my to-do?", now);
  assert.match(list, /1\. buy printer ink\n2\. reply to Sam\n3\. check D1 usage\nLater:\n4\. call the bank \(Fri, Dec 18\)\n5\. renew domain/);
  assert.match(await todoFromChat(env, "done 2", now), /Done: reply to Sam\. 2 left for today/);
  assert.match(await todoFromChat(env, "I'm done with printer ink", now), /Done: buy printer ink/);
  assert.equal(await todoFromChat(env, "I'm done with work for today", now), null, "ordinary chat isn't touched");
  assert.equal(await todoFromChat(env, "make me a photo in the cafe", now), null);
  // next day: tomorrow's item is today's; the next day, unfinished ones carry over
  list = await todoFromChat(env, "show my to-do list", at(20, 8));
  assert.match(list, /1\. check D1 usage\n2\. call the bank \(carried over from Fri, Dec 18\)\nLater:\n3\. renew domain/);
  assert.match(await todoFromChat(env, "remove 1 from my to-do", at(20, 8)), /Removed from your to-do: check D1 usage/);
  assert.match(await todoFromChat(env, "clear done to-dos", at(20, 8)), /Cleared 2 finished to-dos/);
});

test("model tools", async () => {
  const env = d1(), now = at(17, 21);
  assert.match((await todoTool(env, "todo.add", { items: ["water plants", "pay rent"], due: "today" }, now)).text, /pay rent/);
  assert.match((await todoTool(env, "todo.done", { item: "rent" }, now)).text, /Done: pay rent/);
  assert.match((await todoTool(env, "todo.list", {}, now)).text, /1\. water plants/);
  assert.ok((await todoTool(env, "todo.done", { item: "nothing like this" }, now)).error);
});

test("morning brief ends with today's to-dos and reminders", async () => {
  const env = d1();
  await todoFromChat(env, "add to my to-do: buy printer ink", at(17, 21));
  await todoFromChat(env, "add for tomorrow: call the bank", at(17, 21));
  await todoFromChat(env, "add for Monday: renew domain", at(17, 21));
  await clockTool(env, "clock.create", { date: "2026-12-18", time: "14:00", title: "LUCI task: Post to Sam" }, at(17, 21));
  await clockTool(env, "clock.create", { date: "2026-12-19", time: "09:00", title: "Not today" }, at(17, 21));
  const fakeFetch = async u => u.includes("open-meteo") ? { ok: false } : { ok: false };
  const r = await wakeOpen(env, { fetch: fakeFetch, note: () => {} }, new Date(at(18, 6, 30)));
  const tail = r.brief.split("\n").slice(-3).join("\n");
  assert.match(tail, /💊 I'll remind you to take your meds at 7:30 AM\./);
  assert.match(tail, /📝 To-do today: buy printer ink; call the bank\.$/m, "Monday's item stays out");
  assert.match(tail, /⏰ Today's reminders: 2:00 PM Post to Sam\.$/, "meds alarm isn't repeated, tomorrow's isn't shown");
  assert.deepEqual(await briefLines(d1(), at(18, 6)), [], "nothing to add when both are empty");
});
