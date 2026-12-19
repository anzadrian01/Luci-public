// LUCI's clock: alarms, reminders and timed tasks that the Worker runs at a set Manila time,
// even when her page is closed. Everything lives in the existing luci_alarms table:
//   kind 'alarm' -> at the time, LUCI posts "⏰ Reminder" in her chat (and Telegram / a phone call if asked)
//   kind 'task'  -> at the time, LUCI runs `prompt` exactly as if the user had sent it in chat
// The Worker's 1-minute cron (CLOCK_CRON) calls runClock().
import { findSound, soundName } from "./luci-sounds.js";
export const CLOCK_CRON = "* * * * *";
export const REPEATS = ["", "daily", "weekdays", "weekly"];
const TZ = "Asia/Manila";
const TZ_OFFSET_MS = 8 * 3600000; // Manila is UTC+8 all year, no daylight saving
const DAY_MS = 86400000;
const STALE_MS = 2 * 3600000; // a run missed by more than 2 hours is skipped, not run late
const ALARM_GRACE_MS = 60000; // an open LUCI page gets the first minute to ring an alarm itself
const NOTIFY = ["telegram", "call"];

const str = (v, n = 500) => String(v ?? "").trim().slice(0, n);
const iso = ms => new Date(ms).toISOString();

let columnsReady = new WeakSet(); // per account database
export function _resetClockForTests() { columnsReady = new WeakSet(); }

// Adds the clock columns to luci_alarms once per Worker instance (same pattern as the other CREATE TABLE checks).
export async function ensureClockColumns(env) {
  if (columnsReady.has(env.DB)) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS luci_alarms (id TEXT PRIMARY KEY,title TEXT NOT NULL,at TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,repeat TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL DEFAULT 'alarm',agenda INTEGER NOT NULL DEFAULT 0)").run();
  const info = await env.DB.prepare("PRAGMA table_info(luci_alarms)").all();
  const have = new Set((info.results || []).map(c => c.name));
  const add = [["prompt", "TEXT NOT NULL DEFAULT ''"], ["notify", "TEXT NOT NULL DEFAULT ''"], ["last_run_at", "TEXT"], ["last_result", "TEXT"], ["runs", "INTEGER NOT NULL DEFAULT 0"], ["sound", "TEXT NOT NULL DEFAULT ''"]];
  for (const [col, type] of add) {
    if (have.has(col)) continue;
    await env.DB.prepare("ALTER TABLE luci_alarms ADD COLUMN " + col + " " + type).run().catch(e => { if (!/duplicate column/i.test(String(e?.message || e))) throw e; });
  }
  columnsReady.add(env.DB);
}

// ---------- time helpers ----------
function manilaDate(ms) { const d = new Date(ms + TZ_OFFSET_MS); return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay() }; }
export function manilaToUtcMs(y, mo, d, h, mi) { return Date.UTC(y, mo - 1, d, h, mi) - TZ_OFFSET_MS; }
const isWeekend = ms => [0, 6].includes(manilaDate(ms).wd);
export function formatManila(when, withDate = true) {
  const ms = typeof when === "number" ? when : Date.parse(when);
  return new Intl.DateTimeFormat("en-US", { timeZone: TZ, ...(withDate ? { weekday: "short", month: "short", day: "numeric" } : {}), hour: "numeric", minute: "2-digit" }).format(new Date(ms));
}
export function manilaNowText(ms = Date.now()) {
  return new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
}

// Part of the day in Manila: morning 5 AM to noon, afternoon noon to 6 PM, evening 6 PM to 10 PM, night 10 PM to 5 AM.
export function dayPart(ms = Date.now()) {
  const t = new Date(ms + TZ_OFFSET_MS), h = t.getUTCHours();
  const part = h >= 5 && h < 12 ? "morning" : h >= 12 && h < 18 ? "afternoon" : h >= 18 && h < 22 ? "evening" : "night";
  return { part, hour: h, greeting: part === "morning" ? "Good morning" : part === "afternoon" ? "Good afternoon" : "Good evening" };
}

// The line that keeps her greetings and "this afternoon / tonight / tomorrow" in step with the real time.
export function timeOfDayPrompt(ms = Date.now()) {
  const { part, hour, greeting } = dayPart(ms), now = manilaNowText(ms);
  const rest = part === "morning" ? "Later today is \"this afternoon\" and \"tonight\"."
    : part === "afternoon" ? "This morning is already past. Later today is \"this evening\" or \"tonight\"."
    : part === "evening" ? "This morning and this afternoon are already past, so never talk about them as still to come. The rest of today is \"tonight\"; the next morning is \"tomorrow morning\"."
    : hour < 5 ? "It's the middle of the night. The coming day is \"this morning\" or \"later today\"; yesterday evening is \"last night\"."
    : "Today's morning and afternoon are already past. The rest of today is \"tonight\"; the next morning is \"tomorrow morning\".";
  return "\n\nRIGHT NOW: It is " + now + " in Manila, so it's " + (part === "night" ? "night" : part === "evening" ? "evening" : part) + ". "
    + "If you greet the user, say \"" + greeting + "\" (never another greeting for a different time of day). " + rest
    + " A forecast for the whole day covers hours that may be over: talk only about what is still ahead.";
}

// Safety net on her final answer: a greeting for the wrong time of day is swapped for the right one.
export function fixGreetings(text, ms = Date.now()) {
  const { greeting } = dayPart(ms);
  return String(text ?? "").replace(/\b(good)[ -](morning|afternoon|evening)\b(?!\s+(?:brief|routine|alarm|message|clip|call|post|photo|voice|greeting)s?\b)/gi, (all, g) => {
    const out = greeting.replace(/^Good/, g[0] === "G" ? "Good" : "good");
    return all === all.toUpperCase() ? out.toUpperCase() : out;
  });
}

// "16:40", "4:40 PM", "4:40pm", "4 pm", "noon", "midnight" -> {h, mi}
export function parseClockTime(text) {
  const t = str(text, 40).toLowerCase().replace(/\./g, "");
  if (t === "noon") return { h: 12, mi: 0 };
  if (t === "midnight") return { h: 0, mi: 0 };
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]); const mi = Number(m[2] || 0);
  if (mi > 59) return null;
  if (m[3]) { if (h < 1 || h > 12) return null; if (m[3] === "am") h = h === 12 ? 0 : h; else h = h === 12 ? 12 : h + 12; }
  else if (h > 23 || !m[2]) return null; // a bare "4" is ambiguous; want 4 PM, 16:00 or 4:00 AM
  return { h, mi };
}

// Works out when a new alarm/task should first go off. Returns {ms} or {error}.
export function parseWhen(args = {}, nowMs = Date.now()) {
  const repeat = REPEATS.includes(str(args.repeat, 20).toLowerCase()) ? str(args.repeat, 20).toLowerCase() : "";
  let ms;
  if (args.in_minutes !== undefined && args.in_minutes !== null && args.in_minutes !== "") {
    const m = Number(args.in_minutes);
    if (!Number.isFinite(m) || m <= 0 || m > 527040) return { error: "in_minutes must be a number of minutes from now." };
    ms = nowMs + Math.round(m * 60000);
  } else if (args.at) {
    const at = str(args.at, 60);
    if (!/(z|[+-]\d{2}:?\d{2})$/i.test(at)) return { error: "at must include a time zone, for example 2026-12-17T16:40:00+08:00." };
    ms = Date.parse(at);
    if (!Number.isFinite(ms)) return { error: "I couldn't read that date and time." };
  } else if (args.time) {
    const t = parseClockTime(args.time);
    if (!t) return { error: "I couldn't read the time \"" + str(args.time, 40) + "\". Use something like 16:40 or 4:40 PM." };
    const dateArg = str(args.date, 20).toLowerCase();
    const today = manilaDate(nowMs);
    let y = today.y, mo = today.mo, d = today.d, explicit = false;
    if (dateArg === "tomorrow") { const tm = manilaDate(nowMs + DAY_MS); y = tm.y; mo = tm.mo; d = tm.d; explicit = true; }
    else if (dateArg && dateArg !== "today") {
      const m = dateArg.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return { error: "date must look like 2026-12-17, today or tomorrow." };
      y = Number(m[1]); mo = Number(m[2]); d = Number(m[3]); explicit = true;
    } else if (dateArg === "today") explicit = true;
    ms = manilaToUtcMs(y, mo, d, t.h, t.mi);
    if (ms <= nowMs) {
      if (explicit && !repeat) return { error: "That time (" + formatManila(ms) + ", Manila) has already passed." };
      while (ms <= nowMs) ms += DAY_MS;
    }
  } else return { error: "Give a time (like 16:40), a date and time, or in_minutes." };
  if (ms <= nowMs) return { error: "That time has already passed." };
  if (repeat === "weekdays") while (isWeekend(ms)) ms += DAY_MS;
  return { ms, repeat };
}

// The next time a repeating alarm/task goes off after nowMs.
export function nextOccurrence(atMs, repeat, nowMs = Date.now()) {
  if (!repeat) return null;
  const step = repeat === "weekly" ? 7 * DAY_MS : DAY_MS;
  let next = atMs;
  for (let i = 0; i < 2000; i++) {
    next += step;
    if (next > nowMs && (repeat !== "weekdays" || !isWeekend(next))) return next;
  }
  return null;
}

const notifyList = v => [...new Set(String(Array.isArray(v) ? v.join(",") : v || "").toLowerCase().split(/[\s,;]+/).filter(x => NOTIFY.includes(x)))].join(",");
const repeatText = r => r === "daily" ? ", every day" : r === "weekdays" ? ", every weekday" : r === "weekly" ? ", every week" : "";
const shortId = id => String(id).slice(0, 8);

function rowLine(r, i) {
  return (i + 1) + ". " + formatManila(r.at) + repeatText(r.repeat) + " · " + (r.kind === "task" ? "task" : r.kind === "call" ? "LUCI call" : "reminder") + " · " + r.title + (r.notify ? " (also " + r.notify.replace(",", " + ") + ")" : "") + " [" + shortId(r.id) + "]";
}

// LUCI's chat tools: clock.create, clock.list, clock.cancel. Returns {ok,text,...} or {error}.
export async function clockTool(env, tool, args = {}, nowMs = Date.now()) {
  await ensureClockColumns(env);
  if (tool === "clock.create") {
    const when = parseWhen(args, nowMs);
    if (when.error) return { error: when.error };
    const prompt = str(args.prompt, 4000), notify = notifyList(args.notify);
    const title = str(args.title, 240) || (prompt ? prompt.slice(0, 80) : "") || "Reminder";
    const call = !prompt && (args.call === true || args.call === "true");
    const kind = prompt ? "task" : call ? "call" : "alarm", id = crypto.randomUUID();
    let sound = "";
    if (args.sound && kind === "alarm") {
      sound = await findSound(env, args.sound);
      if (!sound) return { error: "I don't have an alarm sound called \"" + str(args.sound, 60) + "\". Saved sounds are listed in the Clock panel under Alarm sounds." };
    }
    await env.DB.prepare("INSERT INTO luci_alarms (id,title,at,done,created_at,repeat,kind,agenda,prompt,notify,sound) VALUES (?,?,?,0,?,?,?,0,?,?,?)")
      .bind(id, title, iso(when.ms), iso(nowMs), when.repeat, kind, prompt, notify, sound).run();
    const withSound = sound ? " It'll play " + (await soundName(env, sound) || "your chosen sound") + "." : "";
    const whenText = formatManila(when.ms) + " (Manila)" + repeatText(when.repeat);
    const how = notify ? " I'll also " + notify.split(",").map(n => n === "call" ? "call you" : "message you on Telegram").join(" and ") + "." : "";
    const text = kind === "task" ? "⏰ Scheduled for " + whenText + ": " + title + ". I'll do it then, even with the app closed." + how
      : kind === "call" ? "📞 I'll call you in LUCI Live at " + whenText + " and tell you: " + title + "." + how
      : "⏰ Reminder set for " + whenText + ": " + title + "." + withSound + how;
    return { ok: true, id, kind, at: iso(when.ms), repeat: when.repeat, notify, title, sound, text };
  }
  if (tool === "clock.list") {
    const r = await env.DB.prepare("SELECT id,title,at,repeat,kind,notify FROM luci_alarms WHERE done=0 ORDER BY at LIMIT 30").all();
    const rows = r.results || [];
    return { ok: true, items: rows, text: rows.length ? "On my clock (Manila time):\n" + rows.map(rowLine).join("\n") : "Nothing is on my clock right now." };
  }
  if (tool === "clock.cancel") {
    const idArg = str(args.id, 60).replace(/[\[\]]/g, ""), titleArg = str(args.title, 240).toLowerCase();
    if (!idArg && !titleArg) return { error: "Say which one to cancel: give its id from clock.list or part of its title." };
    const r = await env.DB.prepare("SELECT id,title,at,repeat,kind,notify FROM luci_alarms WHERE done=0 ORDER BY at LIMIT 200").all();
    const rows = r.results || [];
    const hits = idArg && idArg.length >= 4 ? rows.filter(x => x.id === idArg || x.id.startsWith(idArg)) : rows.filter(x => titleArg && String(x.title).toLowerCase().includes(titleArg));
    if (!hits.length) return { error: "I couldn't find that on my clock. Use clock.list to see what's set." };
    if (hits.length > 1 && !args.all) return { error: "More than one matches; say which:\n" + hits.slice(0, 8).map(rowLine).join("\n") };
    for (const h of hits) await env.DB.prepare("DELETE FROM luci_alarms WHERE id=?").bind(h.id).run();
    return { ok: true, cancelled: hits.map(h => h.id), text: "Cancelled: " + hits.map(h => h.title + " (" + formatManila(h.at) + ")").join("; ") + "." };
  }
  return { error: "Unknown clock tool." };
}

// Added to LUCI's system prompt so she knows the time and how to use the clock.
export function clockPrompt(nowMs = Date.now()) {
  return "\n\nCLOCK: It is now " + manilaNowText(nowMs) + " in Manila (Asia/Manila, UTC+8). " +
    "You have a clock for alarms, reminders and timed tasks; they run on the server at the set time even when the app is closed. " +
    "When the user asks you to do something LATER (\"at 4:40 PM make a photo and post it\", \"every weekday at 8 AM post a greeting\", \"in 20 minutes check the store\") or to remind them, do NOT do the task now: return ONLY " +
    "{\"tool_call\":{\"tool\":\"clock.create\",\"args\":{\"time\":\"16:40\",\"date\":\"today|tomorrow|YYYY-MM-DD (optional)\",\"in_minutes\":20,\"repeat\":\"|daily|weekdays|weekly\",\"title\":\"short label\",\"prompt\":\"the full instruction to carry out at that time, as a direct request, without the time\",\"notify\":\"|telegram|call\"}}} " +
    "(give either time or in_minutes; leave prompt empty for a plain reminder; set notify only when the user asks to be messaged on Telegram or called). " +
    "When the user says \"call me at/in … and tell me …\", set it with clock.create and \"call\":true, with title = what to tell the user, written to the user (\"Send the report to Mia\"): LUCI Live rings it as an incoming call from you and you say it when the user answers. Use notify \"call\" only when the user asks for a phone call to the user's phone number. " +
    "clock.list {} shows what's set; clock.cancel {\"id\" or \"title\"} removes one. " +
    "notify.telegram {\"text\"} sends the user a Telegram message now; notify.call {\"message\"} phones the user now through Twilio and reads the message aloud. Use notify tools only when the user asks to be messaged or called.";
}

// Runs whatever is due. deps: {note(text), runTask(row) -> {reply}|{error}, telegram(text), call(message), nowMs}
export async function runClock(env, deps) {
  const now = deps.nowMs ?? Date.now();
  await ensureClockColumns(env);
  const done = [];
  const claim = async (row, next, result) => {
    const r = await env.DB.prepare("UPDATE luci_alarms SET done=?,at=?,last_run_at=?,last_result=?,runs=runs+1 WHERE id=? AND at=? AND done=0")
      .bind(next ? 0 : 1, next ? iso(next) : row.at, iso(now), result || null, row.id, row.at).run();
    return Number(r.meta?.changes || 0) === 1;
  };
  const setResult = (id, text) => env.DB.prepare("UPDATE luci_alarms SET last_result=? WHERE id=?").bind(str(text, 1000), id).run().catch(() => {});
  const extras = async (row, telegramText, callText) => {
    const out = [];
    const n = String(row.notify || "").split(",");
    if (n.includes("telegram") && deps.telegram) out.push(await deps.telegram(telegramText).then(() => "Telegram sent", e => "Telegram failed: " + str(e?.message || e, 200)));
    if (n.includes("call") && deps.call) out.push(await deps.call(callText).then(() => "call placed", e => "call failed: " + str(e?.message || e, 200)));
    return out;
  };

  // Timed tasks missed by more than 2 hours (the Worker or cron was down): skip, don't run them late.
  const stale = await env.DB.prepare("SELECT id,title,at,repeat,kind FROM luci_alarms WHERE done=0 AND kind='task' AND at<? ORDER BY at LIMIT 10").bind(iso(now - STALE_MS)).all();
  for (const row of stale.results || []) {
    const next = nextOccurrence(Date.parse(row.at), row.repeat, now);
    if (await claim(row, next, "Missed: not run (more than 2 hours late)")) {
      await deps.note("⏰ I missed the scheduled task \"" + row.title + "\" set for " + formatManila(row.at) + ", so I skipped it." + (next ? " Next run: " + formatManila(next) + "." : ""));
      done.push({ id: row.id, missed: true });
    }
  }

  const due = await env.DB.prepare("SELECT id,title,at,repeat,kind,prompt,notify FROM luci_alarms WHERE done=0 AND ((kind='task' AND at<=? AND at>=?) OR (kind IN ('alarm','call') AND at<=? AND at>=?)) ORDER BY at LIMIT 5")
    .bind(iso(now), iso(now - STALE_MS), iso(now - ALARM_GRACE_MS), iso(now - STALE_MS)).all();
  for (const row of due.results || []) {
    const next = nextOccurrence(Date.parse(row.at), row.repeat, now);
    if (!(await claim(row, next, row.kind === "task" ? "Running" : "Reminder posted"))) continue; // another run took it
    try {
      if (row.kind === "alarm" || row.kind === "call") {
        await deps.note((row.kind === "call" ? "📞 LUCI called you: " : "⏰ Reminder: ") + row.title + (next ? "\n(Next: " + formatManila(next) + ")" : ""));
        const ex = await extras(row, "⏰ LUCI reminder: " + row.title, "Hi, this is LUCI with your reminder. " + row.title);
        if (ex.length) await setResult(row.id, "Reminder posted; " + ex.join("; "));
        done.push({ id: row.id, kind: "alarm" });
        continue;
      }
      await deps.note("⏰ It's " + formatManila(row.at, false) + ". Starting your scheduled task: " + row.title);
      const res = await deps.runTask(row).catch(e => ({ error: str(e?.message || e, 300) }));
      if (res?.error) {
        await deps.note("⚠️ The scheduled task \"" + row.title + "\" didn't finish: " + str(res.error, 500));
        const ex = await extras(row, "⚠️ LUCI's scheduled task \"" + row.title + "\" didn't finish: " + str(res.error, 300), "Hi, this is LUCI. Your scheduled task, " + row.title + ", didn't finish. Please check the app.");
        await setResult(row.id, "Failed: " + str(res.error, 600) + (ex.length ? "; " + ex.join("; ") : ""));
      } else {
        const ex = await extras(row, "✅ LUCI did your scheduled task \"" + row.title + "\":\n" + str(res?.reply, 1500), "Hi, this is LUCI. I've done your scheduled task, " + row.title + ". The details are in the app.");
        await setResult(row.id, "Done: " + str(res?.reply, 600) + (ex.length ? "; " + ex.join("; ") : ""));
      }
      done.push({ id: row.id, kind: "task", ok: !res?.error });
    } catch (e) {
      await setResult(row.id, "Failed: " + str(e?.message || e, 600));
    }
  }
  return done;
}

// The text a scheduled task runs with in LUCI's chat.
export function scheduledTaskText(row) {
  return "[Scheduled task you set for " + formatManila(row.at) + " (Manila). It is due now, so do it now.] " + row.prompt;
}

// "call me at 3 PM and tell me to send the report", "call me in 20 minutes to tell me to drink water",
// "call me tomorrow at 7am and remind me about the meeting" -> a LUCI call on her clock. null when it isn't one.
export async function callFromChat(env, text, nowMs = Date.now()) {
  const t = str(text, 600).replace(/\s+/g, " ").replace(/[.!]+$/, "");
  const m = t.match(/^(?:(?:hey |hi )?luci[, ]+)?(?:please )?(?:call|ring) me (?:back )?(.{2,40}?)(?:,)? (?:and |to )?(?:tell|remind) me (?:to |that |about |of )?(.{2,240})$/i);
  if (!m) return null;
  let when = m[1].trim().toLowerCase(), date = "";
  const day = when.match(/\b(today|tomorrow|tonight)\b/);
  if (day) { date = day[1] === "tonight" ? "today" : day[1]; when = when.replace(day[0], "").replace(/\s+/g, " ").trim(); }
  const args = { call: true, date };
  let x;
  if ((x = when.match(/^in (?:an? |one )?(\d+(?:\.\d+)?)? ?(minutes?|mins?|hours?|hrs?)$/))) args.in_minutes = (Number(x[1] || 1)) * (/^h/.test(x[2]) ? 60 : 1);
  else if ((x = when.match(/^(?:at )?(\d{1,2}(?::\d{2})? ?(?:am|pm|a\.m\.|p\.m\.)?|noon|midnight)$/))) args.time = x[1].replace(/\./g, "");
  else return null;
  if (args.in_minutes) delete args.date;
  let msg = m[2].trim();
  if (/^(to |that )/i.test(m[2])) msg = msg.replace(/^(to|that) /i, "");
  msg = msg.charAt(0).toUpperCase() + msg.slice(1);
  args.title = msg;
  const r = await clockTool(env, "clock.create", args, nowMs);
  return r.error ? "I couldn't set that call: " + r.error : r.text;
}
