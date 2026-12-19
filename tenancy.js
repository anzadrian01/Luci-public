// LUCI Buyer Edition: keeps every account's data apart.
//
// After sign-in, each request runs with scopeEnv(env, userId). In that env:
// - DB: every table in PER_USER_TABLES is renamed to that account's own copy (u_<id>_luci_alarms and so on),
//   so a query can only ever see the signed-in account's rows, even if it forgets a WHERE.
//   Shared product tables (models, agents, LUCI's identity, accounts, invites) are left as they are.
// - FILES: every file key gets the account's own folder (u/<id>/...), except LUCI's shared 3D and identity files.
//   Each new file is also listed in luci_file_owners, so a /files/ link still opens in an <img> without sign-in
//   (the keys hold random IDs, like before), but only for the account that made it.
// - RAW_DB / RAW_FILES: the unscoped bindings, used only for accounts and the file list.
// Deleting an account drops its tables and files (deleteAccountData).

export const PER_USER_TABLES = [
  "luci_alarms", "luci_messages", "luci_notes", "luci_todo", "luci_wake", "luci_sounds", "luci_settings",
  "luci_ceo_tasks", "luci_tasks", "luci_skill_runs", "luci_call_sessions", "luci_drive_items", "luci_pages", "luci_image_cooldowns"
];
// Tables every account shares (read by everyone, changed only by admins or the server).
export const SHARED_TABLES = [
  "luci_users", "luci_invites", "luci_file_owners", "luci_skill_sync", "luci_models", "luci_agents", "luci_agent_assignments",
  "luci_character_references", "luci_reference_assets"
];
// File folders every account shares: LUCI's 3D files, her characters and her identity pictures.
export const SHARED_FILE_PREFIXES = ["luci/3d/", "character/", "luci/identity/"];

const TABLE_RE = new RegExp("\\b(" + PER_USER_TABLES.join("|") + ")\\b", "g");
const idPart = uid => {
  const h = String(uid || "").toLowerCase().replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/.test(h)) throw new Error("Bad account id.");
  return h;
};
export const userTable = (uid, table) => "u_" + idPart(uid) + "_" + table;
export const scopeSql = (uid, sql) => String(sql).replace(TABLE_RE, t => userTable(uid, t));

const shared = key => SHARED_FILE_PREFIXES.some(p => String(key).startsWith(p));
const userPrefix = uid => "u/" + idPart(uid) + "/";

const ownersReady = new WeakSet();
async function ensureOwners(db) {
  if (ownersReady.has(db)) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS luci_file_owners(key TEXT PRIMARY KEY,user_id TEXT NOT NULL,created_at TEXT NOT NULL)").run();
  ownersReady.add(db);
}

function scopedDb(raw, uid) {
  return {
    prepare: sql => raw.prepare(scopeSql(uid, sql)),
    batch: stmts => raw.batch(stmts),
    exec: sql => raw.exec(scopeSql(uid, sql)),
    dump: () => { throw new Error("Not available for one account."); }
  };
}

function scopedFiles(raw, rawDb, uid) {
  const pre = userPrefix(uid);
  const k = key => (shared(key) ? String(key) : pre + String(key));
  const strip = obj => {
    if (obj && typeof obj.key === "string" && obj.key.startsWith(pre)) {
      try { Object.defineProperty(obj, "key", { value: obj.key.slice(pre.length), configurable: true }); } catch {}
    }
    return obj;
  };
  const note = async key => {
    if (shared(key) || !rawDb) return;
    await ensureOwners(rawDb);
    await rawDb.prepare("INSERT INTO luci_file_owners(key,user_id,created_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET user_id=excluded.user_id").bind(String(key), uid, new Date().toISOString()).run();
  };
  return {
    get: async (key, o) => strip(await raw.get(k(key), o)),
    head: async key => strip(await raw.head(k(key))),
    put: async (key, value, o) => { const r = await raw.put(k(key), value, o); await note(key); return strip(r); },
    delete: async keys => {
      const list = Array.isArray(keys) ? keys : [keys];
      await raw.delete(list.map(k));
      if (rawDb) for (const key of list) if (!shared(key)) await rawDb.prepare("DELETE FROM luci_file_owners WHERE key=? AND user_id=?").bind(String(key), uid).run().catch(() => {});
    },
    list: async (o = {}) => {
      const p = String(o.prefix || "");
      const r = await raw.list({ ...o, prefix: shared(p) && p ? p : pre + p });
      return { ...r, objects: (r.objects || []).map(strip), delimitedPrefixes: (r.delimitedPrefixes || []).map(x => (x.startsWith(pre) ? x.slice(pre.length) : x)) };
    },
    createMultipartUpload: async (key, o) => { const u = await raw.createMultipartUpload(k(key), o); await note(key); return strip(u); },
    resumeMultipartUpload: (key, id) => strip(raw.resumeMultipartUpload(k(key), id))
  };
}

const cache = new WeakMap();
export function scopeEnv(env, uid) {
  if (env.RAW_DB) return env; // already one account's env
  idPart(uid);
  let byUser = cache.get(env.DB);
  if (!byUser) { byUser = new Map(); cache.set(env.DB, byUser); }
  let scoped = byUser.get(uid);
  if (!scoped) {
    scoped = Object.create(env);
    Object.defineProperties(scoped, {
      USER_ID: { value: uid },
      RAW_DB: { value: env.DB },
      RAW_FILES: { value: env.FILES || null },
      DB: { value: scopedDb(env.DB, uid) },
      FILES: { value: env.FILES ? scopedFiles(env.FILES, env.DB, uid) : env.FILES },
      LEGACY_FILES: { value: undefined }
    });
    byUser.set(uid, scoped);
  }
  return scoped;
}

// A /files/ link opened without sign-in (for example an <img> in the chat): only files an account made.
export async function publicFile(env, key) {
  key = String(key || "");
  if (shared(key)) return env.FILES ? env.FILES.get(key) : null;
  if (!env.FILES) return null;
  await ensureOwners(env.DB);
  const row = await env.DB.prepare("SELECT user_id FROM luci_file_owners WHERE key=?").bind(key).first().catch(() => null);
  if (!row) return null;
  return env.FILES.get(userPrefix(row.user_id) + key);
}

// Active accounts, for the server's timed jobs.
export async function activeUsers(env) {
  const r = await env.DB.prepare("SELECT id FROM luci_users WHERE status='active' ORDER BY created_at").all().catch(() => ({ results: [] }));
  return (r.results || []).map(x => x.id);
}

// Wipes one account's tables and files. The caller removes the account row itself.
export async function deleteAccountData(env, uid) {
  const db = env.RAW_DB || env.DB, files = env.RAW_FILES || env.FILES;
  for (const t of PER_USER_TABLES) await db.prepare("DROP TABLE IF EXISTS " + userTable(uid, t)).run();
  if (files) {
    let cursor;
    do {
      const r = await files.list({ prefix: userPrefix(uid), cursor });
      const keys = (r.objects || []).map(o => o.key);
      if (keys.length) await files.delete(keys);
      cursor = r.truncated ? r.cursor : undefined;
    } while (cursor);
  }
  await ensureOwners(db);
  await db.prepare("DELETE FROM luci_file_owners WHERE user_id=?").bind(uid).run();
}
