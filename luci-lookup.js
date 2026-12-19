// Live look-ups for LUCI's chat: weather for any place (Open-Meteo, no key) and web search
// (Groq gpt-oss with Groq's browser_search first, then Gemini with Google Search, then Google News headlines).
// Tools (dispatched like clock.*): weather.forecast {place, country_code?, region?, days?, start_date?, end_date?, sea?}
//                                  web.search {query}
// Each returns {ok, text} or {error}.

const str = (v, n = 500) => String(v ?? "").trim().slice(0, n);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function sky(code) {
  const c = Number(code);
  if (c === 0) return "clear"; if (c === 1) return "mostly clear"; if (c === 2) return "partly cloudy"; if (c === 3) return "cloudy";
  if (c === 45 || c === 48) return "foggy"; if (c >= 51 && c <= 57) return "drizzle"; if (c >= 61 && c <= 65) return "rain";
  if (c === 66 || c === 67) return "freezing rain"; if (c >= 71 && c <= 77) return "snow"; if (c >= 80 && c <= 82) return "rain showers";
  if (c === 85 || c === 86) return "snow showers"; if (c >= 95) return "thunderstorms";
  return "mixed";
}
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayName = iso => { const d = new Date(iso + "T00:00:00Z"); return DAYS[d.getUTCDay()] + " " + MONTHS[d.getUTCMonth()] + " " + d.getUTCDate(); };
const norm = s => str(s, 120).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

// Find the place. "Puerto Galera, Oriental Mindoro" searches "Puerto Galera" and prefers the result whose
// province or country matches the rest. Philippine places are preferred unless another country is named.
export async function findPlace(args, fetchImpl = fetch) {
  const raw = str(args.place || args.location || args.city, 120);
  if (!raw) return { error: "Tell me which place you want the weather for." };
  const parts = raw.split(/\s*,\s*/).filter(Boolean);
  const name = parts[0];
  const hints = [...parts.slice(1), str(args.region, 60)].map(norm).filter(Boolean);
  const cc = str(args.country_code || args.country, 2).toUpperCase();
  const search = async (q, code) => {
    const u = "https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&format=json&name=" + encodeURIComponent(q) + (code && /^[A-Z]{2}$/.test(code) ? "&countryCode=" + code : "");
    const r = await fetchImpl(u); if (!r.ok) throw new Error("place search " + r.status);
    return (await r.json()).results || [];
  };
  let list = await search(name, cc);
  if (!list.length && cc) list = await search(name, "");
  if (!list.length && parts.length > 1) list = await search(raw.replace(/,/g, " "), "");
  if (!list.length) return { error: "I couldn't find a place called \"" + raw + "\". Try adding the province or country." };
  const label = p => [p.admin2, p.admin1, p.country].map(norm).join(" ");
  let pick = hints.length ? list.find(p => hints.every(h => label(p).includes(h) || h.includes(norm(p.admin1 || "~")))) || list.find(p => hints.some(h => label(p).includes(h))) : null;
  if (!pick && !cc) pick = list.find(p => p.country_code === "PH" && norm(p.name) === norm(name));
  pick = pick || list[0];
  const others = list.filter(p => p !== pick && norm(p.name) === norm(pick.name) && p.country_code === pick.country_code).length;
  return { place: { name: pick.name, admin1: pick.admin1 || "", country: pick.country || "", lat: pick.latitude, lon: pick.longitude, tz: pick.timezone || "auto" }, others };
}

export async function weatherTool(args = {}, fetchImpl = fetch, nowMs = Date.now()) {
  const found = await findPlace(args, fetchImpl);
  if (found.error) return found;
  const p = found.place;
  let start = str(args.start_date, 10), end = str(args.end_date, 10);
  const days = Math.max(1, Math.min(16, Number(args.days) || 3));
  const range = DATE.test(start) ? "&start_date=" + start + "&end_date=" + (DATE.test(end) && end >= start ? end : start) : "&forecast_days=" + days;
  const base = "latitude=" + p.lat + "&longitude=" + p.lon + "&timezone=" + encodeURIComponent(p.tz);
  const u = "https://api.open-meteo.com/v1/forecast?" + base
    + "&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m"
    + "&hourly=temperature_2m,precipitation_probability,weather_code"
    + "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,wind_gusts_10m_max" + range;
  const r = await fetchImpl(u);
  if (!r.ok) { const e = await r.json().catch(() => ({})); return { error: "The weather service said: " + str(e.reason || r.status, 200) + (DATE.test(start) ? " (forecasts reach about 16 days ahead)" : "") }; }
  const d = await r.json(), cur = d.current || {}, day = d.daily || {};
  const where = p.name + (p.admin1 && p.admin1 !== p.name ? ", " + p.admin1 : "") + (p.country ? ", " + p.country : "");
  const lines = ["Weather for " + where + " (Open-Meteo, live forecast):"];
  // The local time there, so she talks about what's still ahead today and not hours that are over.
  const nowLocal = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(cur.time || "")) ? String(cur.time) : "", today = nowLocal.slice(0, 10), hourNow = nowLocal ? +nowLocal.slice(11, 13) : -1;
  if (nowLocal) lines.push("Local time there now: " + clock12(hourNow, +nowLocal.slice(14, 16)) + " (" + (hourNow >= 5 && hourNow < 12 ? "morning" : hourNow >= 12 && hourNow < 18 ? "afternoon" : hourNow >= 18 && hourNow < 22 ? "evening" : "night") + ").");
  if (cur.temperature_2m != null) lines.push("Now: " + Math.round(cur.temperature_2m) + "°C (feels " + Math.round(cur.apparent_temperature) + "°C), " + sky(cur.weather_code) + ", humidity " + cur.relative_humidity_2m + "%, wind " + Math.round(cur.wind_speed_10m) + " km/h.");
  const hr = d.hourly || {}, left = (hr.time || []).map((t, i) => ({ t, i })).filter(x => nowLocal && x.t.slice(0, 10) === today && +x.t.slice(11, 13) > hourNow);
  if (left.length && hourNow >= 6) {
    const temps = left.map(x => hr.temperature_2m?.[x.i]).filter(v => v != null), rain = Math.max(...left.map(x => hr.precipitation_probability?.[x.i] ?? 0));
    const code = Math.max(...left.map(x => hr.weather_code?.[x.i] ?? 0));
    lines.push("Rest of today (" + clock12(+left[0].t.slice(11, 13), 0) + " to midnight): " + sky(code) + (temps.length ? ", " + Math.round(Math.min(...temps)) + " to " + Math.round(Math.max(...temps)) + "°C" : "") + ", up to " + rain + "% chance of rain.");
  }
  let waves = {};
  if (args.sea) {
    try {
      const m = await fetchImpl("https://marine-api.open-meteo.com/v1/marine?" + base + "&daily=wave_height_max" + range);
      if (m.ok) { const md = (await m.json()).daily || {}; (md.time || []).forEach((t, i) => { if (md.wave_height_max?.[i] != null) waves[t] = md.wave_height_max[i]; }); }
    } catch {}
  }
  (day.time || []).forEach((t, i) => {
    const rain = day.precipitation_probability_max?.[i], mm = day.precipitation_sum?.[i];
    lines.push("- " + (t === today ? "Today, " + dayName(t) + " (whole day, including hours already past)" : dayName(t)) + ": " + sky(day.weather_code?.[i]) + ", " + Math.round(day.temperature_2m_min?.[i]) + " to " + Math.round(day.temperature_2m_max?.[i]) + "°C"
      + (rain != null ? ", " + rain + "% chance of rain" : "") + (mm ? " (" + Math.round(mm * 10) / 10 + " mm)" : "")
      + ", wind up to " + Math.round(day.wind_speed_10m_max?.[i]) + " km/h" + (day.wind_gusts_10m_max?.[i] ? " (gusts " + Math.round(day.wind_gusts_10m_max[i]) + ")" : "")
      + (waves[t] != null ? ", waves up to " + waves[t] + " m" : ""));
  });
  if (args.sea && !Object.keys(waves).length) lines.push("(No sea data for this spot.)");
  if (found.others) lines.push("(There are " + (found.others + 1) + " places called " + p.name + " in " + p.country + "; this is the one in " + (p.admin1 || p.country) + ".)");
  return { ok: true, text: lines.join("\n") };
}

// ---------- web search ----------
const gemKeys = env => [...new Set(["GEMINI_API_KEY", ...Array.from({ length: 8 }, (_, i) => "GEMINI_API_KEY_" + (i + 2))].map(n => str(env[n], 300)).filter(Boolean))];
const sourcesText = list => list.length ? "\nSources: " + list.slice(0, 5).map(s => s.title + (s.url ? " (" + s.url + ")" : "")).join("; ") : "";

// Groq retired its compound search models on September 21, 2026, so Groq search now runs on gpt-oss with Groq's own
// browser_search tool. It tries each of her Groq keys (GROQ_API_KEY, GROQ_API_KEY_2 .. _9) before giving up.
const groqKeys = env => [...new Set(["GROQ_API_KEY", ...Array.from({ length: 8 }, (_, i) => "GROQ_API_KEY_" + (i + 2))].map(n => str(env[n], 300)).filter(Boolean))];
const noCites = s => String(s || "").replace(/\u3010[^\u3011]*\u3011/g, "").replace(/[ \t]+\n/g, "\n").replace(/ {2,}/g, " ").trim();
const manilaNow = (ms = Date.now()) => new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
const searchBrief = () => "It is now " + manilaNow() + " in Manila (UTC+8); read \"today\", \"tonight\" and \"latest\" by that. Search the web and answer briefly with the facts found, including dates. If the search finds nothing reliable, say so.";
async function groqSearch(env, q, fetchImpl) {
  const keys = groqKeys(env); if (!keys.length) throw new Error("no Groq key");
  const errs = [];
  for (const [i, key] of keys.entries()) {
    for (const model of ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]) {
      try {
        const r = await fetchImpl("https://api.groq.com/openai/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" },
          body: JSON.stringify({ model, temperature: 0.2, max_completion_tokens: 2048, reasoning_effort: "low", tools: [{ type: "browser_search" }], tool_choice: "required",
            messages: [{ role: "system", content: searchBrief() }, { role: "user", content: q }] }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(str(d.error?.message || "Groq " + r.status, 160));
        const m = d.choices?.[0]?.message || {}, text = str(noCites(m.content), 2500);
        if (!text) throw new Error("empty answer");
        const src = (m.executed_tools || []).flatMap(t => t?.search_results?.results || []).map(x => ({ title: str(x.title, 90), url: str(x.url, 200) })).filter(x => x.title);
        return text + sourcesText(src);
      } catch (e) { errs.push("Groq key " + (i + 1) + " " + model + ": " + str(e.message, 160)); }
    }
  }
  throw new Error(errs.join(" | "));
}

async function geminiSearch(env, q, fetchImpl) {
  const keys = gemKeys(env); if (!keys.length) throw new Error("no Gemini key");
  const errs = [];
  for (const [i, key] of keys.entries()) for (const model of ["gemini-2.5-flash", "gemini-3.5-flash"]) {
    try {
      const r = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(key), { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: searchBrief() + "\n\n" + q }] }], tools: [{ google_search: {} }] }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(str(d.error?.message || "Gemini " + r.status, 160));
      const c = d.candidates?.[0] || {}, text = str((c.content?.parts || []).map(p => p.text || "").join(""), 2500);
      if (!text) throw new Error("empty answer");
      const src = (c.groundingMetadata?.groundingChunks || []).map(g => ({ title: str(g.web?.title, 90), url: "" })).filter(x => x.title);
      return text + sourcesText(src);
    } catch (e) { errs.push("Gemini key " + (i + 1) + " " + model + ": " + str(e.message, 160)); }
  }
  throw new Error(errs.join(" | "));
}

const unxml = s => String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
async function newsSearch(q, fetchImpl) {
  const r = await fetchImpl("https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=en-PH&gl=PH&ceid=PH:en", { headers: { "user-agent": "Mozilla/5.0 LUCI" } });
  if (!r.ok) throw new Error("news " + r.status);
  const items = [];
  for (const m of (await r.text()).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = unxml((m[1].match(/<title>([\s\S]*?)<\/title>/) || [])[1]), when = unxml((m[1].match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1]);
    if (title) items.push("- " + title + (when ? " (" + when.slice(5, 16) + ")" : ""));
    if (items.length >= 6) break;
  }
  if (!items.length) throw new Error("no news results");
  return "Only news headlines were available (no full web search right now):\n" + items.join("\n");
}

export async function searchTool(env, args = {}, fetchImpl = fetch) {
  const q = str(args.query || args.q || args.text, 400);
  if (!q) return { error: "Tell me what to search for." };
  const errs = [];
  for (const [name, run] of [["Groq web search", () => groqSearch(env, q, fetchImpl)], ["Gemini Google Search", () => geminiSearch(env, q, fetchImpl)], ["Google News", () => newsSearch(q, fetchImpl)]]) {
    try { const text = await run(); return { ok: true, text: "Web search for \"" + q + "\" (" + name + "):\n" + text }; }
    catch (e) { errs.push(name + ": " + str(e.message, 200)); }
  }
  console.log("LUCI web search failed: " + errs.join(" · ").slice(0, 1500));
  return { error: "Web search didn't work right now. " + errs.join(" · ") };
}

export async function lookupTool(env, tool, args = {}, fetchImpl = fetch) {
  try {
    if (tool === "weather.forecast") return await weatherTool(args, fetchImpl);
    if (tool === "web.search") return await searchTool(env, args, fetchImpl);
  } catch (e) { return { error: str(e.message || e, 300) }; }
  return { error: "Unknown look-up tool." };
}

export function lookupPrompt() {
  return "\n\nLIVE LOOK-UPS: You can look things up now. For weather anywhere (now, today, or days ahead up to 16 days), return ONLY "
    + "{\"tool_call\":{\"tool\":\"weather.forecast\",\"args\":{\"place\":\"Puerto Galera, Oriental Mindoro\",\"country_code\":\"PH\",\"days\":3,\"start_date\":\"YYYY-MM-DD (optional)\",\"end_date\":\"YYYY-MM-DD (optional)\",\"sea\":false}}} "
    + "(add the province or country to the place; use country_code PH unless the place is abroad; work out start_date and end_date from today's date when the user names days like Monday to Wednesday; set sea true for beaches, boat trips or islands to get wave heights). "
    + "For anything current or that you're unsure of (news, prices, opening hours, events, scores, facts that may have changed), return ONLY {\"tool_call\":{\"tool\":\"web.search\",\"args\":{\"query\":\"short search words\"}}}. "
    + "Then answer from the result in your own words, short, and say where it came from. Never invent weather or search results; if the tool fails, say so plainly. Never say you have no weather or web search tool."
    + "\n\nREADING THE NEWS (your news-delivery skill): when you give the user news, write it the way a friendly radio host says it out loud, because your reply is also spoken. "
    + "Never put category labels like Local, National, World or Tech in front of a story, and use no emoji, bullets or headings. "
    + "Give each story as one or two short, complete spoken sentences, and join them with natural turns like \"Also,\", \"Meanwhile,\", \"Over in tech news,\" only when it helps (never the bare label words). "
    + "Say numbers the way people say them: \"magnitude 5.2\", \"83.6 million dollars\", \"25 degrees\". Expand abbreviations on first use when they'd be unclear spoken (\"the Philippine Air Force, or PAF\"). End with one short line, not a summary.";
}

// ---------- dates and times read like a person ----------
// "2026-12-22 09:00 +08:00" -> "Tuesday, December 22, 9 AM"; "2026-12-22T01:00:00Z" -> the same in Manila time;
// "09:00" after a date or "at" -> "9 AM". The year is left out when it's this year.
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const clock12 = (h, m) => ((h + 11) % 12 + 1) + (m ? ":" + String(m).padStart(2, "0") : "") + (h < 12 ? " AM" : " PM");
export function humanDate(y, mo, d, nowMs = Date.now()) {
  const dt = new Date(Date.UTC(y, mo - 1, d)), thisYear = new Date(nowMs + 480 * 60000).getUTCFullYear();
  return WEEKDAYS[dt.getUTCDay()] + ", " + MONTHS_LONG[mo - 1] + " " + d + (y !== thisYear ? ", " + y : "");
}
export function humanDates(text, nowMs = Date.now()) {
  let s = String(text ?? "");
  s = s.replace(/(?<![\w/.=:-])(\d{4})[-\u2010\u2011](\d{2})[-\u2010\u2011](\d{2})(?![A-SU-Za-z0-9_/-]|\.\w)(?:(?:[ T]|,? at )(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?(?:\s*\((?:Manila|PHT|PHST)\)| (?:Manila|PHT) time)?)?/g, (all, y, mo, d, h, mi, tz) => {
    y = +y; mo = +mo; d = +d;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return all;
    if (h == null) return humanDate(y, mo, d, nowMs);
    h = +h; mi = +mi;
    if (tz) {
      const off = tz === "Z" ? 0 : (tz[0] === "-" ? -1 : 1) * (+tz.slice(1, 3) * 60 + +tz.slice(-2));
      const t = new Date(Date.UTC(y, mo - 1, d, h, mi) - off * 60000 + 480 * 60000);
      y = t.getUTCFullYear(); mo = t.getUTCMonth() + 1; d = t.getUTCDate(); h = t.getUTCHours(); mi = t.getUTCMinutes();
    }
    return humanDate(y, mo, d, nowMs) + ", " + clock12(h, mi);
  });
  // a bare 24-hour time after "at" or "from/to": "at 09:00" -> "at 9 AM", "at 20:00" -> "at 8 PM"
  s = s.replace(/\b(at|from|to|until|by|around)\s+([01]?\d|2[0-3]):([0-5]\d)(?!\s*(?:AM|PM|am|pm|\d))(\s*(?:\+08:00|Manila time))?/g, (a, w, h, mi) => w + " " + clock12(+h, +mi));
  // "Monday 2026-12-21" became "Monday Monday, December 21": keep one weekday
  s = s.replace(/\b(Sun|Mon|Tue|Wed|Thu|Fri|Sat)[a-z]*\.?,?\s+((?:Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day),/g, (a, x, full) => full.startsWith(x) ? full + "," : a);
  return s.replace(/\s*\+08:00\b/g, "");
}
