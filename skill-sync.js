// LUCI Buyer Edition: copies skills from the owner's own LUCI (the luci-id skill library) into this edition,
// so new and updated skills reach buyers without copying anything personal.
//
// - Reads the owner's library through SOURCE_KNOWLEDGE_DB, wrapped so only SELECT can run: this never writes there.
// - Copies active skills, wiki pages, FAQs and indexes that pass the personal check. Holds back (and logs why):
//     the owner's own identity and standing rules, anything naming the owner, family, towns, Pages, office or
//     accounts, anything that looks like a key, token, phone number or email, office dispatch skills, items
//     marked "buyers": "never" in their metadata, and indexes that point at a held skill.
// - Updates a copied skill when the owner changes it, and archives the copy when the owner archives or deletes it,
//   or when it stops passing the check. Skills made inside this edition (not copied) are never touched.
// - Runs on the 15-minute timer (only does work when the owner's library changed) and on demand for admins:
//     GET  /api/skill-sync   what was copied and what was held back, and why     (admin)
//     POST /api/skill-sync   run it now                                         (admin)

const j = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const nowIso = () => new Date().toISOString();

// Each check: [reason shown in the log, test]. The text tested is title + description + content (not metadata).
export const PERSONAL_CHECKS = [
  ["names the owner", /\b(adrian|mosqueda)\b|anzadrian/i],
  ["names the owner's family", /\b(juaimah)\b|\b(my|his|her) (wife|husband|son|daughter|kids?|mom|dad|mother|father)\b/i],
  ["names the owner's towns or home", /\b(calamba|sto\.? ?tomas|santo tomas)\b|L:\\LUCI/i],
  ["names the owner's business, Pages or office", /\boffic8\b|\bjhaims\b|\bfur real\b|\bmindset mode\b/i],
  ["looks like a key or token", /\b(gsk_|ghp_|github_pat_|xox[bap]-)[A-Za-z0-9_]{10,}|\bAIza[0-9A-Za-z_-]{20,}|\bsk-[A-Za-z0-9_-]{20,}|\bEAA[A-Za-z0-9]{20,}|\bshp(at|ss)_[a-f0-9]{16,}/],
  ["has an email address or phone number", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}|(?:\+63|\b09)\d{9}\b/i],
  ["has a long account or Page ID", /\b\d{15,19}\b/],
  ["mentions health or medicine", /\b(meds|medications?|prescriptions?)\b/i]
];
// The owner's own identity and standing rules: this edition keeps its own.
export const OWNER_ONLY_SLUGS = new Set(["luci-identity", "permanent-instructions"]);
// Skills for features this edition doesn't have.
export const LEFT_OUT_SLUG = /^(skill-dispatch-|recent-instructions-)/;

export function checkItem(item) {
  const meta = (() => { try { return JSON.parse(item.metadata_json || "{}"); } catch { return {}; } })();
  if (OWNER_ONLY_SLUGS.has(item.slug)) return "the owner's own instructions (this edition keeps its own)";
  if (meta.buyers === "never" || meta.private === true) return "marked not for buyers";
  if (LEFT_OUT_SLUG.test(item.slug)) return "for a feature buyers don't have (office dispatch)";
  if (item.status !== "active") return "not active";
  const text = [item.title, item.description, item.content].join("\n");
  const hits = PERSONAL_CHECKS.filter(([, re]) => re.test(text)).map(([why]) => why);
  return hits.length ? hits.join(", ") : "";
}

// Only safe metadata goes over (no file paths, repos or owner fields).
export function safeMetadata(json) {
  let m = {}; try { m = JSON.parse(json || "{}"); } catch {}
  const out = {};
  for (const k of ["categories", "tags", "domain", "owner_agent", "level"]) {
    const v = m[k];
    if (typeof v === "string" && v.length < 80) out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter(x => typeof x === "string" && x.length < 60).slice(0, 20);
  }
  out.synced_from = "owner-library";
  return JSON.stringify(out);
}

// Works out what to copy, hold and archive. Pure, so it can be tested and dry-run.
export function planSync(source, target) {
  const decisions = source.map(it => ({ item: it, reason: checkItem(it) }));
  const held = new Set(decisions.filter(d => d.reason).map(d => d.item.slug));
  for (const d of decisions) { // an index or page that sends her to a held skill is held too
    if (d.reason) continue;
    const ref = [...held].find(s => s !== d.item.slug && d.item.content && d.item.content.includes(s));
    if (ref && (d.item.kind === "index" || d.item.kind === "faq" || d.item.kind === "wiki")) { d.reason = "points to a held skill (" + ref + ")"; held.add(d.item.slug); }
  }
  const bySlug = new Map(target.map(t => [t.slug, t]));
  const copy = [], hold = [], archive = [];
  for (const d of decisions) {
    const t = bySlug.get(d.item.slug);
    if (d.reason) { hold.push({ slug: d.item.slug, title: d.item.title, reason: d.reason, updated_at: d.item.updated_at }); if (t && t.source_type === "sync" && t.status === "active") archive.push(t.slug); continue; }
    if (t && t.source_type !== "sync") { hold.push({ slug: d.item.slug, title: d.item.title, reason: "this edition has its own item with that name", updated_at: d.item.updated_at }); continue; }
    if (!t || t.source_uri !== "owner-library:" + d.item.updated_at || t.status !== "active") copy.push(d.item);
  }
  const live = new Set(source.map(s => s.slug));
  for (const t of target) if (t.source_type === "sync" && t.status === "active" && !live.has(t.slug)) archive.push(t.slug);
  return { copy, hold, archive, unchanged: decisions.filter(d => !d.reason).length - copy.length };
}

// The owner's library, read-only.
function readOnly(db) {
  return {
    prepare(sql) {
      if (!/^\s*(SELECT|WITH)\b/i.test(sql) || /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|PRAGMA)\b/i.test(sql)) throw new Error("The owner's library is read-only here.");
      return db.prepare(sql);
    }
  };
}

const chunksOf = v => { const s = String(v || ""), out = []; for (let i = 0; i < s.length; i += 1800) out.push(s.slice(i, i + 1800)); return out.length ? out : [""]; };

async function ensureLog(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS luci_skill_sync(slug TEXT PRIMARY KEY,title TEXT,decision TEXT NOT NULL,reason TEXT,source_updated_at TEXT,checked_at TEXT NOT NULL)").run();
}

export async function runSkillSync(env, { force = false } = {}) {
  if (!env.SOURCE_KNOWLEDGE_DB) return { ok: false, error: "SOURCE_KNOWLEDGE_DB isn't bound, so there's nothing to copy from." };
  const target = env.KNOWLEDGE_DB, settingsDb = env.RAW_DB || env.DB;
  if (!target) return { ok: false, error: "KNOWLEDGE_DB isn't bound." };
  const src = readOnly(env.SOURCE_KNOWLEDGE_DB);
  const mark = await src.prepare("SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM knowledge_items").first();
  const markText = (mark?.n || 0) + "|" + (mark?.last || "");
  await settingsDb.prepare("CREATE TABLE IF NOT EXISTS luci_settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT NOT NULL)").run();
  const prev = (await settingsDb.prepare("SELECT value FROM luci_settings WHERE key='skill_sync_mark'").first())?.value;
  if (!force && prev === markText) return { ok: true, skipped: true, reason: "No changes in the owner's library." };

  const source = (await src.prepare("SELECT id,kind,slug,title,description,content,status,metadata_json,updated_at FROM knowledge_items").all()).results || [];
  const current = (await target.prepare("SELECT id,slug,status,source_type,source_uri FROM knowledge_items").all()).results || [];
  const plan = planSync(source, current);
  const at = nowIso();
  for (const it of plan.copy) {
    const existing = current.find(t => t.slug === it.slug);
    const id = existing?.id || crypto.randomUUID();
    await target.prepare("INSERT INTO knowledge_items(id,kind,slug,title,description,content,source_type,source_uri,version,status,metadata_json,created_at,updated_at) VALUES(?,?,?,?,?,?,'sync',?,'1','active',?,?,?) ON CONFLICT(slug) DO UPDATE SET kind=excluded.kind,title=excluded.title,description=excluded.description,content=excluded.content,source_type='sync',source_uri=excluded.source_uri,status='active',metadata_json=excluded.metadata_json,updated_at=excluded.updated_at")
      .bind(id, it.kind, it.slug, String(it.title || "").slice(0, 180), String(it.description || ""), String(it.content || ""), "owner-library:" + it.updated_at, safeMetadata(it.metadata_json), at, at).run();
    await target.prepare("DELETE FROM knowledge_chunks WHERE item_id=?").bind(id).run();
    const ch = chunksOf(it.content);
    for (let i = 0; i < ch.length; i++) await target.prepare("INSERT INTO knowledge_chunks(id,item_id,chunk_index,content,created_at) VALUES(?,?,?,?,?)").bind(crypto.randomUUID(), id, i, ch[i], at).run();
  }
  for (const slug of plan.archive) await target.prepare("UPDATE knowledge_items SET status='archived',updated_at=? WHERE slug=? AND source_type='sync'").bind(at, slug).run();

  await ensureLog(settingsDb);
  await settingsDb.prepare("DELETE FROM luci_skill_sync").run();
  const held = new Set(plan.hold.map(h => h.slug));
  for (const it of source) if (!held.has(it.slug)) await settingsDb.prepare("INSERT INTO luci_skill_sync(slug,title,decision,reason,source_updated_at,checked_at) VALUES(?,?,?,?,?,?)").bind(it.slug, it.title, "copied", "", it.updated_at, at).run();
  for (const h of plan.hold) await settingsDb.prepare("INSERT INTO luci_skill_sync(slug,title,decision,reason,source_updated_at,checked_at) VALUES(?,?,?,?,?,?)").bind(h.slug, h.title, "held", h.reason, h.updated_at, at).run();
  await settingsDb.prepare("INSERT INTO luci_settings(key,value,updated_at) VALUES('skill_sync_mark',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(markText, at).run();
  return { ok: true, copied: plan.copy.map(x => x.slug), unchanged: plan.unchanged, held: plan.hold, archived: plan.archive };
}

export async function skillSyncRoute(req, env, url, admin) {
  if (url.pathname !== "/api/skill-sync") return null;
  if (!admin) return j({ error: "Only an admin can see or run the skill copy." }, 403);
  if (req.method === "POST") return j(await runSkillSync(env, { force: true }));
  if (req.method !== "GET") return j({ error: "Use GET or POST." }, 405);
  const db = env.RAW_DB || env.DB;
  await ensureLog(db);
  const rows = (await db.prepare("SELECT slug,title,decision,reason,source_updated_at,checked_at FROM luci_skill_sync ORDER BY decision,slug").all()).results || [];
  return j({ ok: true, items: rows });
}
