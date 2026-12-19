import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { _resetClockForTests } from "../luci-clock.js";
import { wakeOpen, wakeFromChat, headlines, buildBrief } from "../luci-wake-brief.js";

function d1() {
  _resetClockForTests();
  const db = new DatabaseSync(":memory:");
  return { db, DB: { prepare(sql) { let args = []; const st = db.prepare(sql); return { bind(...a) { args = a; return this; }, async run() { const r = st.run(...args); return { meta: { changes: r.changes } }; }, async first() { return st.get(...args) ?? null; }, async all() { return { results: st.all(...args) }; } }; } } };
}
const rss = items => "<rss><channel>" + items.map(([t, s]) => "<item><title>" + t + " - " + s + "</title><source url='x'>" + s + "</source></item>").join("") + "</channel></rss>";
const fakeFetch = async u => {
  if (u.includes("open-meteo")) return { ok: true, json: async () => [0, 1].map(() => ({ current: { temperature_2m: 25.4, weather_code: 2 }, daily: { temperature_2m_min: [23.6], temperature_2m_max: [31.2], precipitation_probability_max: [40], weather_code: [61] } })) };
  return { ok: true, text: async () => rss([["Calamba opens new road", "PNA"], ["Second item", "GMA"]]) };
};
const deps = notes => ({ fetch: fakeFetch, primaryReply: async () => ({ reply: '{"local":"Calamba opened a new road.","national":"N.","world":"W.","tech":"T."}' }), note: t => notes.push(t) });
const at = (h, m) => new Date(Date.UTC(2026, 11, 18, h - 8, m)); // Manila time

test("headlines strip the source suffix", () => {
  assert.deepEqual(headlines(rss([["A &amp; B", "PNA"]])), [{ title: "A & B", source: "PNA" }]);
});

test("first open in the window gives one brief and a meds alarm an hour later", async () => {
  const env = d1(), notes = [];
  const r = await wakeOpen(env, deps(notes), at(6, 30));
  assert.equal(r.started, true);
  assert.match(r.brief, /Manila 25°C now, rain, 24 to 31°C, 40% chance of rain/);
  assert.match(r.brief, /📍 Calamba opened a new road\./);
  assert.doesNotMatch(r.brief, /\b(Local|National|World|Tech):/);
  assert.doesNotMatch(r.say, /\b(Local|National|World|Tech)\b|[📍🌍💻]/u);
  assert.match(r.say, /In the news today\. Calamba opened a new road\./);
  assert.match(r.brief, /meds at 7:30/);
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(r.say));
  const alarms = env.db.prepare("SELECT title,kind,notify,at FROM luci_alarms").all();
  assert.equal(alarms.length, 1);
  assert.equal(alarms[0].title, "Take your meds"); assert.equal(alarms[0].kind, "alarm"); assert.equal(alarms[0].notify, "");
  assert.equal(alarms[0].at, at(7, 30).toISOString());
  assert.equal((await wakeOpen(env, deps(notes), at(7, 0))).started, false, "only once a day");
  assert.equal(notes.length, 1);
  assert.equal(env.db.prepare("SELECT COUNT(*) c FROM luci_alarms").get().c, 1);
});

test("nothing outside 5 to 9 AM, and the next day works again", async () => {
  const env = d1(), notes = [];
  assert.equal((await wakeOpen(env, deps(notes), at(4, 59))).started, false);
  assert.equal((await wakeOpen(env, deps(notes), at(9, 0))).started, false);
  assert.equal((await wakeOpen(env, deps(notes), at(8, 59))).started, true);
  const next = new Date(at(5, 10).getTime() + 86400000);
  assert.equal((await wakeOpen(env, deps(notes), next)).started, true);
});

test("chat controls: off, window, meds off, after 30 minutes", async () => {
  const env = d1(), notes = [];
  assert.match(await wakeFromChat(env, "wake up brief off", {}), /Wake-up brief: off/);
  assert.equal((await wakeOpen(env, deps(notes), at(6, 0))).started, false);
  assert.match(await wakeFromChat(env, "wake up brief on from 6am to 10am", {}), /on, on your first open between 6:00 AM and 10:00 AM/);
  assert.match(await wakeFromChat(env, "meds reminder after 30 minutes", {}), /30 minutes after/);
  assert.match(await wakeFromChat(env, "meds reminder off", {}), /Meds reminder: off/);
  const r = await wakeOpen(env, deps(notes), at(9, 30));
  assert.equal(r.started, true); assert.ok(!/meds/.test(r.brief));
  assert.equal(env.db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE name='luci_alarms'").get().c, 0, "no alarm was made");
  assert.equal(await wakeFromChat(env, "set an alarm for 6am", {}), null);
});

test("the brief still comes when the news and the AI fail", async () => {
  const b = await buildBrief(d1(), { fetch: async () => { throw new Error("down"); }, primaryReply: async () => { throw new Error("x"); } }, null);
  assert.match(b, /couldn't get the weather/); assert.match(b, /couldn't get the news/);
});

test("the brief is spoken like a person: no labels, no emoji, numbers said aloud", async () => {
  const { spokenBrief } = await import("../luci-wake-brief.js");
  const { lookupPrompt } = await import("../luci-lookup.js");
  const say = spokenBrief("Good morning! Your quick brief:\n🌤 Weather: Manila 25°C now, rain, 24 to 31°C, 40% chance of rain\n📍 Magnitude 5.2 quake jolts Batangas town.\n🇵🇭 New PAF chief vows to defend Philippine sovereignty.\n🌍 UN climate fund approves $83.6M for five countries.\n💻 MOSS AI introduces MOSS-Live 1.1.\n💊 I'll remind you to take your meds at 7:30 AM.");
  assert.equal(say, "Good morning! Here's your quick brief. Here's the weather. Manila is 25 degrees now, rain, 24 to 31 degrees, 40 percent chance of rain. In the news today. Magnitude 5.2 quake jolts Batangas town. Also, new PAF chief vows to defend Philippine sovereignty. Meanwhile, UN climate fund approves 83.6 million dollars for five countries. And finally, MOSS AI introduces MOSS-Live 1.1. I'll remind you to take your meds at 7:30 AM.");
  assert.match(lookupPrompt(), /READING THE NEWS/);
});
