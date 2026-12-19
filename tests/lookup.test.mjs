import test from "node:test";
import assert from "node:assert/strict";
import { weatherTool, searchTool, humanDates, lookupPrompt } from "../luci-lookup.js";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const res = (body, ok = true) => ({ ok, status: ok ? 200 : 429, json: async () => body, text: async () => body });

test("weather: finds Puerto Galera in Oriental Mindoro and reads Monday to Wednesday", async () => {
  const urls = [];
  const fetchImpl = async u => {
    urls.push(u);
    if (u.includes("geocoding")) return res({ results: [
      { name: "Puerto Galera", admin1: "Mimaropa", admin2: "Province of Oriental Mindoro", country: "Philippines", country_code: "PH", latitude: 13.5, longitude: 120.95, timezone: "Asia/Manila" }] });
    if (u.includes("marine")) return res({ daily: { time: ["2026-12-21", "2026-12-22", "2026-12-23"], wave_height_max: [1.2, 0.8, 0.6] } });
    return res({ current: { temperature_2m: 27.4, apparent_temperature: 30.1, relative_humidity_2m: 80, weather_code: 2, wind_speed_10m: 12 },
      daily: { time: ["2026-12-21", "2026-12-22", "2026-12-23"], weather_code: [61, 3, 1], temperature_2m_min: [24, 24.4, 25], temperature_2m_max: [29, 30, 31],
        precipitation_probability_max: [70, 30, 10], precipitation_sum: [6.2, 0.4, 0], wind_speed_10m_max: [20, 15, 10], wind_gusts_10m_max: [35, 25, 18] } });
  };
  const r = await weatherTool({ place: "Puerto Galera, Oriental Mindoro", country_code: "PH", start_date: "2026-12-21", end_date: "2026-12-23", sea: true }, fetchImpl, NOW);
  assert.ok(r.ok, r.error);
  assert.match(urls[0], /name=Puerto%20Galera&|name=Puerto%20Galera$|countryCode=PH/);
  assert.match(urls[1], /start_date=2026-12-21&end_date=2026-12-23/);
  assert.match(r.text, /Puerto Galera, Mimaropa, Philippines/);
  assert.match(r.text, /Mon Dec 21: rain, 24 to 29°C, 70% chance of rain \(6.2 mm\), wind up to 20 km\/h \(gusts 35\), waves up to 1.2 m/);
  assert.match(r.text, /Wed Dec 23: mostly clear/);
});

test("weather: unknown place gives a plain error", async () => {
  const r = await weatherTool({ place: "Nowhereville" }, async () => res({}), NOW);
  assert.match(r.error, /couldn't find a place/);
});

test("search: Groq web search first, with sources", async () => {
  const calls = [];
  const env = { GROQ_API_KEY: "g", GEMINI_API_KEY: "k" };
  const r = await searchTool(env, { query: "Puerto Galera ferry schedule" }, async (u, init) => {
    calls.push(u); const b = JSON.parse(init.body);
    assert.equal(b.model, "openai/gpt-oss-120b"); assert.deepEqual(b.tools, [{ type: "browser_search" }]); assert.notEqual(b.model, "groq/compound-mini");
    return res({ choices: [{ message: { content: "Ferries leave Batangas port hourly.【2†L6-L10】", executed_tools: [{ search_results: { results: [{ title: "PortCalls", url: "https://example.com/a" }] } }] } }] });
  });
  assert.ok(r.ok);
  assert.equal(calls.length, 1);
  assert.match(r.text, /Groq web search/); assert.match(r.text, /Sources: PortCalls/);
  assert.doesNotMatch(r.text, /【/);
});

test("search: moves to the next Groq key when one is out, never uses the retired compound models", async () => {
  const seen = [];
  const env = { GROQ_API_KEY: "g1", GROQ_API_KEY_2: "g2", GEMINI_API_KEY: "k" };
  const r = await searchTool(env, { query: "weather news Calamba" }, async (u, init) => {
    const b = JSON.parse(init.body); seen.push(init.headers.authorization + " " + b.model);
    assert.doesNotMatch(b.model, /compound/);
    return init.headers.authorization === "Bearer g1" ? res({ error: { message: "rate limit" } }, false) : res({ choices: [{ message: { content: "Sunny in Calamba." } }] });
  });
  assert.ok(r.ok); assert.match(r.text, /Sunny in Calamba/);
  assert.deepEqual(seen, ["Bearer g1 openai/gpt-oss-120b", "Bearer g1 openai/gpt-oss-20b", "Bearer g2 openai/gpt-oss-120b"]);
});

test("search: Gemini tries the newer model when 2.5 Flash fails", async () => {
  const env = { GEMINI_API_KEY: "k" }, urls = [];
  const r = await searchTool(env, { query: "today's tech news" }, async u => { urls.push(u);
    return u.includes("gemini-2.5-flash") ? res({ error: { message: "not found" } }, false) : res({ candidates: [{ content: { parts: [{ text: "Tech news today." }] } }] }); });
  assert.ok(r.ok); assert.match(r.text, /Gemini Google Search/); assert.ok(urls.some(u => u.includes("gemini-3.5-flash")));
});

test("search: falls back to Gemini, then to news headlines", async () => {
  const env = { GROQ_API_KEY: "g", GEMINI_API_KEY: "k" };
  let r = await searchTool(env, { query: "x" }, async u => u.includes("groq") ? res({ error: { message: "rate limit" } }, false)
    : res({ candidates: [{ content: { parts: [{ text: "Answer from Google." }] }, groundingMetadata: { groundingChunks: [{ web: { title: "gmanetwork.com" } }] } }] }));
  assert.match(r.text, /Gemini Google Search/); assert.match(r.text, /gmanetwork.com/);
  r = await searchTool(env, { query: "x" }, async u => u.includes("news.google") ? res("<item><title>Big news - Inquirer</title><pubDate>Fri, 18 Dec 2026 10:00:00 GMT</pubDate></item>") : res({ error: { message: "quota" } }, false));
  assert.match(r.text, /Google News/); assert.match(r.text, /Big news/);
  r = await searchTool({}, { query: "x" }, async () => res("", false));
  assert.match(r.error, /didn't work/);
});

test("dates read like a person", () => {
  assert.equal(humanDates("**Part 1** – scheduled for **2026‑12‑22 09:00 +08:00**.", NOW), "**Part 1** – scheduled for **Tuesday, December 22, 9 AM**.");
  assert.equal(humanDates("Part 4 – 2027-01-01 09:00 +08:00.", NOW), "Part 4 – Friday, January 1, 2027, 9 AM.");
  assert.equal(humanDates("due 2026-12-22T01:30:00Z", NOW), "due Tuesday, December 22, 9:30 AM");
  assert.equal(humanDates("posts at 20:00 daily, from 08:00 to 20:00", NOW), "posts at 8 PM daily, from 8 AM to 8 PM");
  const link = "[Open](https://x.dev/files/luci/generated/images/2026-12-18/a.png) and file 2026-12-19.png";
  assert.equal(humanDates(link, NOW), link);
  assert.equal(humanDates("Monday 2026-12-21 09:00 +08:00 looks rainy", NOW), "Monday, December 21, 9 AM looks rainy");
  assert.match(lookupPrompt(), /weather.forecast/);
});

