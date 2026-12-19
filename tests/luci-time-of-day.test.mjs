import test from "node:test";
import assert from "node:assert/strict";
import { dayPart, timeOfDayPrompt, fixGreetings } from "../luci-clock.js";
import { weatherTool, searchTool } from "../luci-lookup.js";

// Manila is UTC+8: 13:35Z is 9:35 PM, 23:10Z the day before is 7:10 AM, 05:00Z is 1 PM, 16:30Z is 12:30 AM.
const NIGHT = Date.parse("2026-12-18T13:35:00Z"), MORNING = Date.parse("2026-12-17T23:10:00Z"), AFTERNOON = Date.parse("2026-12-18T05:00:00Z"), LATE = Date.parse("2026-12-18T16:30:00Z");

test("part of the day follows Manila time", () => {
  assert.deepEqual([dayPart(NIGHT).part, dayPart(NIGHT).greeting], ["evening", "Good evening"]);
  assert.deepEqual([dayPart(MORNING).part, dayPart(MORNING).greeting], ["morning", "Good morning"]);
  assert.deepEqual([dayPart(AFTERNOON).part, dayPart(AFTERNOON).greeting], ["afternoon", "Good afternoon"]);
  assert.deepEqual([dayPart(LATE).part, dayPart(LATE).greeting], ["night", "Good evening"]);
});

test("her prompt says the time, the right greeting and what's still ahead", () => {
  const n = timeOfDayPrompt(NIGHT);
  assert.match(n, /9:35 PM/); assert.match(n, /"Good evening"/); assert.match(n, /afternoon are already past/); assert.match(n, /"tonight"/); assert.match(n, /"tomorrow morning"/);
  const m = timeOfDayPrompt(MORNING);
  assert.match(m, /7:10 AM/); assert.match(m, /"Good morning"/); assert.match(m, /"this afternoon"/);
  assert.match(timeOfDayPrompt(LATE), /"last night"/);
});

test("a greeting for the wrong time of day is corrected in chat and voice text", () => {
  assert.equal(fixGreetings("[cheerful singsong] Good morning, Maria! Here's today's weather.", NIGHT), "[cheerful singsong] Good evening, Maria! Here's today's weather.");
  assert.equal(fixGreetings("good afternoon!", NIGHT), "good evening!");
  assert.equal(fixGreetings("GOOD MORNING", NIGHT), "GOOD EVENING");
  assert.equal(fixGreetings("Good evening, Maria!", MORNING), "Good morning, Maria!");
  assert.equal(fixGreetings("Good morning, Maria!", MORNING), "Good morning, Maria!");
  assert.equal(fixGreetings("Your good morning brief is on.", NIGHT), "Your good morning brief is on.");
  assert.equal(fixGreetings("Good morning alarms ring at 7.", AFTERNOON), "Good morning alarms ring at 7.");
});

const res = body => ({ ok: true, status: 200, json: async () => body });
const forecast = (now, hours) => ({
  current: { time: now, temperature_2m: 28, apparent_temperature: 31, relative_humidity_2m: 66, weather_code: 0, wind_speed_10m: 7 },
  hourly: { time: hours.map(h => "2026-12-18T" + String(h).padStart(2, "0") + ":00"), temperature_2m: hours.map(h => 30 - h / 4), precipitation_probability: hours.map(h => h === 22 ? 20 : 5), weather_code: hours.map(h => h === 22 ? 51 : 1) },
  daily: { time: ["2026-12-18", "2026-12-19"], weather_code: [51, 61], temperature_2m_min: [26, 25], temperature_2m_max: [33, 31], precipitation_probability_max: [82, 70], precipitation_sum: [3, 8], wind_speed_10m_max: [14, 12], wind_gusts_10m_max: [44, 30] }
});
const geo = { results: [{ name: "Calamba", admin1: "Calabarzon", country: "Philippines", country_code: "PH", latitude: 14.2, longitude: 121.1, timezone: "Asia/Manila" }] };

test("weather at night: says the local time, the rest of tonight, and marks today as the whole day", async () => {
  const r = await weatherTool({ place: "Calamba, Laguna", country_code: "PH", days: 2 }, async u => res(u.includes("geocoding") ? geo : forecast("2026-12-18T21:30", Array.from({ length: 24 }, (_, h) => h))), NIGHT);
  assert.ok(r.ok, r.error);
  assert.match(r.text, /Local time there now: 9:30 PM \(evening\)/);
  assert.match(r.text, /Rest of today \(10 PM to midnight\): drizzle, 24 to 25°C, up to 20% chance of rain/);
  assert.match(r.text, /Today, Fri Dec 18 \(whole day, including hours already past\): drizzle/);
  assert.match(r.text, /- Sat Dec 19: rain/);
});

test("weather in the morning: morning label and the rest of the day ahead", async () => {
  const r = await weatherTool({ place: "Calamba" }, async u => res(u.includes("geocoding") ? geo : forecast("2026-12-18T07:10", Array.from({ length: 24 }, (_, h) => h))), MORNING);
  assert.match(r.text, /Local time there now: 7:10 AM \(morning\)/);
  assert.match(r.text, /Rest of today \(8 AM to midnight\)/);
});

test("web search tells the search model the current Manila time", async () => {
  let sys = "";
  await searchTool({ GROQ_API_KEY: "g" }, { query: "today's news" }, async (u, init) => { sys = JSON.parse(init.body).messages[0].content; return res({ choices: [{ message: { content: "News." } }] }); });
  assert.match(sys, /^It is now \w+day, \w+ \d+, \d{4} at \d+:\d{2} (AM|PM) in Manila/);
  let gem = "";
  await searchTool({ GEMINI_API_KEY: "k" }, { query: "today's news" }, async (u, init) => { gem = JSON.parse(init.body).contents[0].parts[0].text; return res({ candidates: [{ content: { parts: [{ text: "News." }] } }] }); });
  assert.match(gem, /It is now .* in Manila/);
});
