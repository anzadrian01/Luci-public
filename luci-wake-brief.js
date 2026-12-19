// Wake-up brief: the first time the user opens LUCI between 5 and 9 AM Manila, she gives a short morning brief
// (weather for the places in PLACES; one local, one national, one world and one tech headline),
// then sets a "Take your meds" reminder one hour later on her clock (in the app, plus Telegram when it's linked; no phone call).
// Once a day at most. If the app isn't opened in the window, nothing happens that day.
// Chat: "wake up brief off/on/status/now", "wake up brief from 6am to 10am", "meds reminder off/on", "meds reminder after 30 minutes".
import { clockTool, formatManila, dayPart } from "./luci-clock.js";
import { notifyStatus } from "./left-out.js";
import { briefLines } from "./luci-todo.js";

const str = (v, n = 500) => String(v ?? "").trim().slice(0, n);
const now = () => new Date().toISOString();
function manila(d = new Date()) { const t = new Date(d.getTime() + 480 * 60000); return { date: t.toISOString().slice(0, 10), minutes: t.getUTCHours() * 60 + t.getUTCMinutes() }; }
const toMin = hhmm => { const [h, m] = String(hhmm || "0:00").split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const hhmm = min => String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0");
const nice = min => ((Math.floor(min / 60) + 11) % 12 + 1) + ":" + String(min % 60).padStart(2, "0") + (min < 720 ? " AM" : " PM");

// Buyer Edition: one default place until each account has its own city in its profile.
export const PLACES = [{ name: "Manila", lat: 14.5995, lon: 120.9842 }];
const GN = "https://news.google.com/rss";
const PH = "hl=en-PH&gl=PH&ceid=PH:en";
export const FEEDS = {
  local: GN + "/search?q=" + encodeURIComponent('"Metro Manila" OR Manila when:1d') + "&" + PH,
  national: GN + "?" + PH,
  world: GN + "/headlines/section/topic/WORLD?" + PH,
  tech: GN + "/headlines/section/topic/TECHNOLOGY?" + PH,
};

const ready = new WeakSet();
async function table(env) {
  if (ready.has(env.DB)) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS luci_wake(id TEXT PRIMARY KEY, enabled INTEGER DEFAULT 1, start_time TEXT DEFAULT '05:00', end_time TEXT DEFAULT '09:00', meds INTEGER DEFAULT 1, meds_after_min INTEGER DEFAULT 60, last_date TEXT, last_brief TEXT, updated_at TEXT)").run();
  await env.DB.prepare("INSERT OR IGNORE INTO luci_wake(id,updated_at) VALUES('wake',?)").bind(now()).run();
  ready.add(env.DB);
}
async function settings(env) { await table(env); return env.DB.prepare("SELECT * FROM luci_wake WHERE id='wake'").first(); }

// ---------- weather (Open-Meteo, no key) ----------
function sky(code) {
  const c = Number(code);
  if (c === 0) return "clear"; if (c <= 2) return "partly cloudy"; if (c === 3) return "cloudy"; if (c === 45 || c === 48) return "foggy";
  if (c >= 51 && c <= 57) return "drizzle"; if (c >= 61 && c <= 67) return "rain"; if (c >= 80 && c <= 82) return "rain showers"; if (c >= 95) return "thunderstorms";
  return "mixed";
}
export async function weatherLine(fetchImpl = fetch) {
  const u = "https://api.open-meteo.com/v1/forecast?latitude=" + PLACES.map(p => p.lat).join(",") + "&longitude=" + PLACES.map(p => p.lon).join(",")
    + "&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&timezone=Asia%2FManila&forecast_days=1";
  const r = await fetchImpl(u); if (!r.ok) throw new Error("weather " + r.status);
  let d = await r.json(); if (!Array.isArray(d)) d = [d];
  return PLACES.map((p, i) => {
    const w = d[i] || {}, day = w.daily || {}, cur = w.current || {};
    const rain = day.precipitation_probability_max?.[0];
    return p.name + " " + Math.round(cur.temperature_2m) + "°C now, " + sky(day.weather_code?.[0] ?? cur.weather_code) + ", "
      + Math.round(day.temperature_2m_min?.[0]) + " to " + Math.round(day.temperature_2m_max?.[0]) + "°C" + (rain != null ? ", " + rain + "% chance of rain" : "");
  }).join("; ");
}

// ---------- news (Google News RSS, no key) ----------
const unxml = s => String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
export function headlines(xml, n = 6) {
  const out = [];
  for (const m of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = unxml((m[1].match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
    const source = unxml((m[1].match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1]);
    if (title) out.push({ title: source && title.endsWith(" - " + source) ? title.slice(0, -(source.length + 3)) : title, source });
    if (out.length >= n) break;
  }
  return out;
}
async function news(fetchImpl = fetch) {
  const got = {};
  await Promise.all(Object.entries(FEEDS).map(async ([k, u]) => {
    try { const r = await fetchImpl(u, { headers: { "user-agent": "Mozilla/5.0 LUCI" } }); got[k] = r.ok ? headlines(await r.text()) : []; } catch { got[k] = []; }
  }));
  return got;
}

// Owner note: no "Local / National / World / Tech" labels; the text keeps a small emoji per story, speech gets none.
const LABEL = { local: "📍", national: "🇵🇭", world: "🌍", tech: "💻" };
const TURNS = ["", "Also, ", "Meanwhile, ", "And finally, "];
// The brief: weather written by code (so the numbers are exact), one headline per kind picked and shortened by LUCI.
export async function buildBrief(env, deps, medsAt) {
  const fetchImpl = deps.fetch || fetch;
  const [weather, items] = await Promise.all([weatherLine(fetchImpl).catch(() => ""), news(fetchImpl)]);
  let picks = {};
  const have = Object.keys(LABEL).filter(k => items[k]?.length);
  if (have.length && deps.primaryReply) {
    try {
      const list = have.map(k => k.toUpperCase() + ":\n" + items[k].map((h, i) => (i + 1) + ". " + h.title + (h.source ? " (" + h.source + ")" : "")).join("\n")).join("\n\n");
      const r = await deps.primaryReply(env, "Morning brief for the user. From each list below, pick the ONE headline most worth the user's attention (for LOCAL, prefer news near Manila; skip crime gossip and ads) and rewrite it as one short plain sentence, at most 20 words, written to be read aloud (no labels, no emoji). Use only what the headline says; add no facts, numbers or names that aren't in it."
        + "\nReturn ONLY JSON like {" + have.map(k => "\"" + k + "\":\"...\"").join(",") + "}.\n\n" + list, []);
      const s = String(r?.reply || "").replace(/```(?:json)?/g, ""); picks = JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1));
    } catch { picks = {}; }
  }
  const greet = dayPart(deps.nowMs ?? Date.now());
  const lines = [(greet.part === "morning" ? "☀️ " : "") + greet.greeting + "! Your quick brief:"];
  lines.push("🌤 Weather: " + (weather || "I couldn't get the weather right now."));
  for (const k of Object.keys(LABEL)) {
    const t = str(picks[k], 200) || (items[k]?.[0] ? items[k][0].title + (items[k][0].source ? " (" + items[k][0].source + ")" : "") : "");
    if (t) lines.push(LABEL[k] + " " + t);
  }
  if (!have.length) lines.push("📰 I couldn't get the news right now.");
  if (medsAt) lines.push("💊 I'll remind you to take your meds at " + formatManila(medsAt, false) + ".");
  // ends with today's to-dos (carried-over ones included) and what's on her clock today
  lines.push(...await briefLines(env, deps.nowMs ?? Date.now(), medsAt).catch(() => []));
  return lines.join("\n");
}

// The app calls this when it opens or comes back to the front. Only the first open in the window does anything.
export async function wakeOpen(env, deps, d = new Date()) {
  const s = await settings(env);
  const { date, minutes } = manila(d);
  if (!s?.enabled || minutes < toMin(s.start_time) || minutes >= toMin(s.end_time)) return { started: false };
  const claim = await env.DB.prepare("UPDATE luci_wake SET last_date=?, updated_at=? WHERE id='wake' AND (last_date IS NULL OR last_date<>?)").bind(date, now(), date).run();
  if (claim.meta?.changes !== 1) return { started: false };
  let medsAt = null, medsNote = "";
  if (s.meds) {
    const st = await notifyStatus(env).catch(() => null);
    const notify = st?.telegram?.ready ? "telegram" : ""; // Owner note: no phone calls for this for now
    const r = await clockTool(env, "clock.create", { in_minutes: Math.max(5, Number(s.meds_after_min) || 60), title: "Take your meds", notify }, d.getTime());
    if (r?.ok) medsAt = r.at; else medsNote = "⚠️ I couldn't set your meds reminder: " + str(r?.error, 200);
  }
  const brief = (await buildBrief(env, { ...deps, nowMs: d.getTime() }, medsAt)) + (medsNote ? "\n" + medsNote : "");
  await env.DB.prepare("UPDATE luci_wake SET last_brief=? WHERE id='wake'").bind(brief).run();
  await deps.note?.(brief);
  // the app reads this aloud: no emoji, no labels' symbols
  return { started: true, brief, say: spokenBrief(brief) };
}

async function statusText(env) {
  const s = await settings(env);
  const st = await notifyStatus(env).catch(() => null);
  const ways = ["in the app"].concat(st?.telegram?.ready ? ["Telegram"] : []);
  return "Wake-up brief: " + (s.enabled ? "on" : "off") + ", on your first open between " + nice(toMin(s.start_time)) + " and " + nice(toMin(s.end_time)) + "."
    + " Meds reminder: " + (s.meds ? "on, " + s.meds_after_min + " minutes after the brief, " + ways.join(" and ") : "off") + "."
    + (s.last_date ? " Last brief: " + s.last_date + "." : "");
}

export async function wakeFromChat(env, text, deps) {
  const t = String(text || "");
  const brief = /\b(wake[- ]?up|morning)\s+(brief|routine)\b/i.test(t), meds = /\bmeds?\s+reminder\b/i.test(t);
  if (!brief && !meds) return null;
  await table(env);
  if (brief && /\b(now|test)\b/i.test(t) && !/\b(off|stop|disable)\b/i.test(t)) return buildBrief(env, deps, null);
  const sets = [], binds = [];
  const col = meds ? "meds" : "enabled";
  if (/\b(stop|pause|off|turn off|disable)\b/i.test(t)) sets.push(col + "=0");
  else if (/\b(start|resume|on|turn on|enable)\b/i.test(t)) sets.push(col + "=1");
  const after = t.match(/\b(\d{1,3})\s*(?:min(?:ute)?s?|hours?|hrs?)\b/i);
  if (meds && after) { const n = +after[1] * (/h/i.test(after[0].replace(/^\d+\s*/, "")) ? 60 : 1); if (n >= 5 && n <= 240) { sets.push("meds_after_min=?"); binds.push(n); } }
  const hrs = t.match(/\bfrom\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|-|until)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (brief && hrs) { const h = (x, m, ap) => (((+x % 12) + (/pm/i.test(ap || "") ? 12 : 0)) * 60) + (+(m || 0)); const a = h(hrs[1], hrs[2], hrs[3] || "am"), b = h(hrs[4], hrs[5], hrs[6] || "am"); if (b > a) { sets.push("start_time=?", "end_time=?"); binds.push(hhmm(a), hhmm(b)); } }
  if (sets.length) { await env.DB.prepare("UPDATE luci_wake SET " + sets.join(", ") + ", updated_at=? WHERE id='wake'").bind(...binds, now()).run(); return "Done. " + await statusText(env); }
  return statusText(env);
}

// POST /api/wake/open (the app, on open), GET /api/wake (status). Owner-only like every /api route.
export async function wakeRoute(req, env, url, deps) {
  if (!url.pathname.startsWith("/api/wake")) return null;
  const j = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  try {
    if (url.pathname === "/api/wake/open" && req.method === "POST") return j(await wakeOpen(env, deps));
    if (url.pathname === "/api/wake" && req.method === "GET") return j({ settings: await settings(env), text: await statusText(env) });
  } catch (e) { return j({ error: str(e?.message || e, 300) }, 500); }
  return j({ error: "Not found." }, 404);
}

// The brief as LUCI says it: flowing sentences, no emoji, no labels, numbers said like a person.
export function spokenBrief(brief) {
  const out = [], news = [];
  for (const raw of String(brief || "").split("\n")) {
    const flag = /^\s*(📍|🇵🇭|🌍|💻)/u.test(raw);
    let l = raw.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/gu, "").replace(/^\s*(Local|National|World|Tech)\s*:\s*/i, "").trim();
    if (!l) continue;
    l = l.replace(/Your quick brief:/, "Here's your quick brief.").replace(/\$(\d+(?:\.\d+)?)\s*([MB])\b/g, (m, n, u) => n + (u === "M" ? " million" : " billion") + " dollars").replace(/(-?\d+(?:\.\d+)?)\s*°C/g, "$1 degrees").replace(/(\d+)%/g, "$1 percent").replace(/\s+/g, " ");
    if (!/[.!?]$/.test(l)) l += ".";
    if (flag) { news.push(l); continue; }
    if (news.length && !/^Weather:/i.test(l)) { out.push(...newsSentences(news)); news.length = 0; }
    out.push(l.replace(/^Weather:\s*/i, "Here's the weather. ").replace(new RegExp("(" + PLACES.map(p => p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ") (-?\\d)", "g"), "$1 is $2"));
  }
  if (news.length) out.push(...newsSentences(news));
  return out.join(" ").replace(/\s+/g, " ").trim();
}
function newsSentences(list) {
  return ["In the news today."].concat(list.map((t, i) => (list.length > 1 && i === list.length - 1 ? TURNS[3] : TURNS[Math.min(i, 2)]) + (i && /^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t)));
}
