// LUCI's to-do list for the user. The user keeps it by chat; the morning brief ends with what's on it today.
// Anything not done carries over to the next day by itself (an item stays open until the user says it's done).
// Chat: "add to my to-do: buy printer ink", "add for tomorrow: call the bank", "add for Friday: …",
//       "done with buy printer ink" / "done 2", "remove 3 from my to-do", "what's on my to-do", "clear done to-dos".
// LUCI's model can also use todo.add / todo.list / todo.done / todo.remove for looser wording.
const str = (v, n = 500) => String(v ?? "").trim().slice(0, n);
const OFFSET = 8 * 3600000; // Manila, UTC+8 all year
const DAY = 86400000;
export const manilaDay = (ms = Date.now()) => new Date(ms + OFFSET).toISOString().slice(0, 10);
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const niceDay = day => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(day + "T00:00:00Z"));

const ready = new WeakSet();
async function table(env) {
  if (ready.has(env.DB)) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS luci_todo(id TEXT PRIMARY KEY, text TEXT NOT NULL, due TEXT, done INTEGER NOT NULL DEFAULT 0, done_at TEXT, created_at TEXT NOT NULL)").run();
  ready.add(env.DB);
}

// "today", "tomorrow", "friday", "dec 20", "2026-12-20" -> YYYY-MM-DD (Manila), or null
export function parseDue(word, nowMs = Date.now()) {
  const w = str(word, 40).toLowerCase().replace(/^(on|for|by|this|next)\s+/, "").replace(/[.,]$/, "");
  if (!w) return null;
  const today = manilaDay(nowMs);
  if (w === "today" || w === "tonight") return today;
  if (w === "tomorrow" || w === "tmrw" || w === "tom") return manilaDay(nowMs + DAY);
  const wd = w.length >= 3 ? WEEKDAYS.findIndex(d => d.startsWith(w)) : -1;
  if (wd >= 0) { const cur = new Date(today + "T00:00:00Z").getUTCDay(); let add = (wd - cur + 7) % 7; if (add === 0) add = 7; return manilaDay(nowMs + add * DAY); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(w)) return w;
  const m = w.match(/^([a-z]{3})[a-z]*\s+(\d{1,2})$/) || w.match(/^(\d{1,2})\s+([a-z]{3})[a-z]*$/);
  if (m) {
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const mon = months.indexOf(isNaN(m[1]) ? m[1] : m[2]), d = Number(isNaN(m[1]) ? m[2] : m[1]);
    if (mon < 0 || d < 1 || d > 31) return null;
    let y = Number(today.slice(0, 4));
    let s = y + "-" + String(mon + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
    if (s < today) s = (y + 1) + s.slice(4);
    return s;
  }
  return null;
}

async function openItems(env) {
  await table(env);
  const r = await env.DB.prepare("SELECT id,text,due,created_at FROM luci_todo WHERE done=0 ORDER BY CASE WHEN due IS NULL THEN 0 ELSE 1 END, due, created_at").all();
  return r.results || [];
}
// Today's list: no date, due today, or past due (carried over). Later: due after today.
export async function todoToday(env, nowMs = Date.now()) {
  const today = manilaDay(nowMs), all = await openItems(env);
  return { today: all.filter(x => !x.due || x.due <= today), later: all.filter(x => x.due && x.due > today), all };
}
const line = (x, i, today) => (i + 1) + ". " + x.text + (x.due && x.due < today ? " (carried over from " + niceDay(x.due) + ")" : "");

export async function listText(env, nowMs = Date.now()) {
  const today = manilaDay(nowMs), { today: now, later, all } = await todoToday(env, nowMs);
  if (!all.length) return "📝 Your to-do list is empty. Say \"add to my to-do: …\" to add something.";
  const out = ["📝 To-do for today (" + niceDay(today) + "):"];
  if (now.length) now.forEach((x, i) => out.push(line(x, i, today))); else out.push("Nothing for today.");
  if (later.length) { out.push("Later:"); later.forEach((x, i) => out.push((now.length + i + 1) + ". " + x.text + " (" + niceDay(x.due) + ")")); }
  out.push("Say \"done 1\" or \"done with …\" when you finish one.");
  return out.join("\n");
}
// The numbers the user sees in the list: today's first, then later ones.
async function numbered(env, nowMs) { const { today, later } = await todoToday(env, nowMs); return today.concat(later); }

export async function addTodo(env, text, due = null, nowMs = Date.now()) {
  await table(env);
  const t = str(text, 300).replace(/^[-•*]\s*/, "");
  if (!t) return { error: "Tell me what to add." };
  const dup = await env.DB.prepare("SELECT id FROM luci_todo WHERE done=0 AND lower(text)=lower(?)").bind(t).first();
  if (dup) return { ok: true, id: dup.id, text: "That's already on your to-do: " + t + "." };
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO luci_todo(id,text,due,done,created_at) VALUES(?,?,?,0,?)").bind(id, t, due, new Date(nowMs).toISOString()).run();
  const today = manilaDay(nowMs);
  return { ok: true, id, text: "📝 Added to your to-do" + (due && due !== today ? " for " + (due === manilaDay(nowMs + DAY) ? "tomorrow" : niceDay(due)) : "") + ": " + t + "." };
}

// Finds an open item by its list number or by words in it. null when nothing fits.
async function find(env, ref, nowMs) {
  const items = await numbered(env, nowMs), r = str(ref, 300).toLowerCase().replace(/^(the|my)\s+/, "").replace(/[.!]+$/, "");
  if (/^#?\d{1,2}$/.test(r)) return items[Number(r.replace("#", "")) - 1] || null;
  if (r.length < 3) return null;
  return items.find(x => x.text.toLowerCase() === r) || items.find(x => x.text.toLowerCase().includes(r)) || items.find(x => r.includes(x.text.toLowerCase())) || null;
}
export async function doneTodo(env, ref, nowMs = Date.now(), found = null) {
  const hit = found || await find(env, ref, nowMs);
  if (!hit) return { error: "I couldn't find that on your to-do list." };
  await env.DB.prepare("UPDATE luci_todo SET done=1, done_at=? WHERE id=?").bind(new Date(nowMs).toISOString(), hit.id).run();
  const left = (await todoToday(env, nowMs)).today.length;
  return { ok: true, id: hit.id, text: "✅ Done: " + hit.text + ". " + (left ? left + " left for today." : "That's everything for today. 🎉") };
}
export async function removeTodo(env, ref, nowMs = Date.now()) {
  const hit = await find(env, ref, nowMs);
  if (!hit) return { error: "I couldn't find that on your to-do list." };
  await env.DB.prepare("DELETE FROM luci_todo WHERE id=?").bind(hit.id).run();
  return { ok: true, id: hit.id, text: "🗑 Removed from your to-do: " + hit.text + "." };
}

// Tools for LUCI's model (dispatched like clock.*). Returns {ok,text} or {error}.
export async function todoTool(env, tool, args = {}, nowMs = Date.now()) {
  if (tool === "todo.add") {
    const items = Array.isArray(args.items) ? args.items : [args.text];
    const due = args.due ? parseDue(args.due, nowMs) : null;
    if (args.due && !due) return { error: "I couldn't read the date \"" + str(args.due, 40) + "\". Use today, tomorrow, a weekday or YYYY-MM-DD." };
    const out = []; for (const t of items.slice(0, 10)) { const r = await addTodo(env, t, due, nowMs); out.push(r.error || r.text); }
    return { ok: true, text: out.join("\n") };
  }
  if (tool === "todo.list") return { ok: true, text: await listText(env, nowMs) };
  if (tool === "todo.done") return doneTodo(env, args.item ?? args.text ?? args.number, nowMs);
  if (tool === "todo.remove") return removeTodo(env, args.item ?? args.text ?? args.number, nowMs);
  return { error: "Unknown to-do tool." };
}
export function todoPrompt() {
  return "\n\nTO-DO: You keep the user's to-do list. When the user asks to add, check off, remove or see the user's to-dos, return ONLY "
    + "{\"tool_call\":{\"tool\":\"todo.add\",\"args\":{\"items\":[\"short task\"],\"due\":\"today|tomorrow|friday|YYYY-MM-DD (optional)\"}}}, "
    + "todo.list {}, todo.done {\"item\":\"number or words from the item\"} or todo.remove {\"item\":\"…\"}. "
    + "A to-do has no set time; when the user wants to be alerted at a time, use clock.create instead.";
}

// Fast path for the plain phrases. Returns a reply, or null when the message isn't about the to-do list.
export async function todoFromChat(env, text, nowMs = Date.now()) {
  const t = str(text, 2000).replace(/\s+/g, " ");
  const LIST = "(?:to-?do|todo|to do)(?:\\s+list)?";
  let m;
  // add
  if ((m = t.match(new RegExp("^(?:please\\s+)?(?:add|put)\\s+(?:to|on)\\s+(?:my\\s+|the\\s+)?" + LIST + "(?:\\s+(?:for|on)\\s+([a-z0-9 -]{3,14}?))?\\s*[:,-]\\s*(.+)$", "i")))
    || (m = t.match(new RegExp("^(?:my\\s+)?" + LIST + "(?:\\s+(?:for|on)\\s+([a-z0-9 -]{3,14}?))?\\s*:\\s*(.+)$", "i")))
    || (m = t.match(/^(?:please\s+)?add\s+(?:for|on)\s+([a-z0-9 -]{3,14}?)\s*:\s*(.+)$/i))) {
    const due = m[1] ? parseDue(m[1], nowMs) : null;
    if (m[1] && !due) return "I couldn't read \"" + m[1] + "\" as a day. Try today, tomorrow, a weekday or a date like Dec 20.";
    const items = m[2].split(/\s*(?:;|\n)\s*/).filter(Boolean);
    const out = []; for (const x of items.slice(0, 10)) { const r = await addTodo(env, x, due, nowMs); out.push(r.error || r.text); }
    return out.join("\n");
  }
  if ((m = t.match(new RegExp("^(?:please\\s+)?add\\s+(.+?)\\s+(?:to|on)\\s+(?:my\\s+|the\\s+)?" + LIST + "(?:\\s+(?:for|on)\\s+([a-z0-9 -]{3,14}))?[.!]?$", "i")))) {
    const due = m[2] ? parseDue(m[2], nowMs) : null;
    if (m[2] && !due) return null;
    const r = await addTodo(env, m[1], due, nowMs); return r.error || r.text;
  }
  // show
  if (new RegExp("^(?:what(?:'s| is)\\s+on\\s+|show(?:\\s+me)?\\s+|read(?:\\s+me)?\\s+|check\\s+|list\\s+)?(?:my|the|today'?s?)\\s+" + LIST + "(?:\\s+(?:today|for today))?\\s*\\??$", "i").test(t)
    || new RegExp("^what(?:'s| is| do i have)\\s+(?:on\\s+)?(?:my\\s+)?" + LIST + "\\??$", "i").test(t)) return listText(env, nowMs);
  // done
  if ((m = t.match(/^(?:i'?m\s+|i\s+am\s+)?(?:done|finished)\s+(?:with\s+)?(#?\d{1,2}|.{3,200}?)[.!]?$/i)) || (m = t.match(/^(?:mark|tick|check off|cross off)\s+(.{1,200}?)\s*(?:as\s+)?(?:done|off)?[.!]?$/i)) || (m = t.match(/^done\s*:\s*(.+)$/i))) {
    const ref = m[1].replace(new RegExp("\\s+(?:from|on|in)\\s+(?:my\\s+)?" + LIST + "$", "i"), "");
    const hit = await find(env, ref, nowMs);
    if (!hit) return /^#?\d{1,2}$/.test(ref.trim()) || new RegExp(LIST, "i").test(t) ? "I couldn't find that on your to-do list.\n\n" + await listText(env, nowMs) : null; // "I'm done with work" isn't about the list
    const r = await doneTodo(env, ref, nowMs, hit); return r.error || r.text;
  }
  // remove
  if ((m = t.match(new RegExp("^(?:remove|delete|drop|take)\\s+(.{1,200}?)\\s+(?:off|from)\\s+(?:my\\s+|the\\s+)?" + LIST + "[.!]?$", "i")))) {
    const r = await removeTodo(env, m[1], nowMs); return r.error ? r.error + "\n\n" + await listText(env, nowMs) : r.text;
  }
  if (new RegExp("^(?:clear|delete|remove)\\s+(?:the\\s+|my\\s+)?(?:done|finished|completed)\\s+" + LIST.replace("(?:\\s+list)?", "s?") + "\\s*$", "i").test(t)) {
    await table(env); const r = await env.DB.prepare("DELETE FROM luci_todo WHERE done=1").run();
    return "🧹 Cleared " + (r.meta?.changes || 0) + " finished to-do" + ((r.meta?.changes || 0) === 1 ? "" : "s") + ".";
  }
  return null;
}

// Two short lines for the morning brief: today's open to-dos and today's reminders on LUCI's clock.
export async function briefLines(env, nowMs = Date.now(), skipAt = null) {
  const out = [];
  const { today } = await todoToday(env, nowMs).catch(() => ({ today: [] }));
  if (today.length) out.push("📝 To-do today: " + today.slice(0, 5).map(x => x.text).join("; ") + (today.length > 5 ? " (+" + (today.length - 5) + " more)" : "") + ".");
  const start = Date.parse(manilaDay(nowMs) + "T00:00:00Z") - OFFSET, end = start + DAY;
  let r = { results: [] };
  try { r = await env.DB.prepare("SELECT title,at FROM luci_alarms WHERE done=0 AND at>=? AND at<? ORDER BY at LIMIT 6").bind(new Date(Math.max(start, nowMs)).toISOString(), new Date(end).toISOString()).all(); } catch { /* no clock table yet */ }
  const rows = (r.results || []).filter(x => x.at !== skipAt);
  if (rows.length) out.push("⏰ Today's reminders: " + rows.slice(0, 4).map(x => new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" }).format(new Date(x.at)) + " " + str(x.title, 80).replace(/^LUCI task:\s*/i, "")).join("; ") + (rows.length > 4 ? " (+" + (rows.length - 4) + " more)" : "") + ".");
  return out;
}
