// LUCI Buyer Edition accounts: every person has their own account, name and PIN on this one server.
//
// - Accounts are made only from an invite code. The very first admin account is made with the
//   LUCI_SETUP_CODE secret, and only while no admin exists yet.
// - PINs are stored as salted PBKDF2-SHA256 hashes, never as text. 5 wrong PINs lock that account
//   for 15 minutes. Changing a PIN signs that account out on every device.
// - Sign-in gives a signed token "v2.<user id>.<expiry>.<signature>". isOwner() checks it and returns
//   the signed-in user (or null), so the older "is this the owner" checks keep working as "is someone
//   signed in", and isAdmin() is only true for admin accounts.
// - A paused account can't sign in, and its existing tokens stop working within a minute.
//
// Routes (all JSON):
//   POST /api/admin/login            {handle, pin}                 sign in (handle can be left out when only one account exists)
//   POST /api/account/join           {code, handle, name, pin}     make an account from an invite (or the setup code)
//   GET  /api/account/me                                           who is signed in
//   POST /api/account/pin            {pin, new_pin}                change your PIN
//   POST /api/account/invites        {role, note, days}            admin: make an invite code (shown once)
//   GET  /api/account/users                                        admin: list accounts (no PINs, no keys)
//   POST /api/account/users/<id>     {status: active|paused}       admin: pause or restore an account
//   DELETE /api/account/users/<id>                                 admin: delete an account with all its chats, settings and files

import { deleteAccountData } from "./tenancy.js";

const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha = async t => hex(await crypto.subtle.digest("SHA-256", enc.encode(t)));
const randomHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const nowIso = () => new Date().toISOString();
const j = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const str = (v, n = 200) => String(v ?? "").trim().slice(0, n);

const SESSION_DAYS = 7, MAX_FAILS = 5, LOCK_MS = 15 * 60000, PIN_ITER = 100000, USER_CACHE_MS = 60000;
const HANDLE_RE = /^[a-z0-9][a-z0-9._@-]{2,63}$/;

async function hmac(key, text) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
}
function sameText(a, b) { a = String(a); b = String(b); if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
async function pinHash(pin, saltHex, iter = PIN_ITER) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const salt = new Uint8Array(saltHex.match(/../g).map(h => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, key, 256));
}
export function pinProblem(pin) {
  if (pin.length < 6) return "Use a PIN of at least 6 characters.";
  if (pin.length > 64) return "Use a PIN of 64 characters or fewer.";
  if (/^(\d)\1+$/.test(pin) || "0123456789012".includes(pin) || "9876543210987".includes(pin)) return "That PIN is too easy to guess.";
  return "";
}

// Accounts always live in the shared database, never in one account's own tables.
const adb = env => env.RAW_DB || env.DB;
const readyDbs = new WeakSet();
export async function ensureAccounts(env) {
  if (readyDbs.has(adb(env))) return;
  await adb(env).batch([
    adb(env).prepare("CREATE TABLE IF NOT EXISTS luci_users(id TEXT PRIMARY KEY,handle TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'buyer',status TEXT NOT NULL DEFAULT 'active',pin_salt TEXT NOT NULL,pin_hash TEXT NOT NULL,pin_iter INTEGER NOT NULL,pin_version INTEGER NOT NULL DEFAULT 1,fails INTEGER NOT NULL DEFAULT 0,locked_until INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,last_seen TEXT)"),
    adb(env).prepare("CREATE TABLE IF NOT EXISTS luci_invites(code_hash TEXT PRIMARY KEY,role TEXT NOT NULL DEFAULT 'buyer',note TEXT,created_by TEXT,created_at TEXT NOT NULL,expires_at TEXT NOT NULL,used_by TEXT,used_at TEXT)"),
    adb(env).prepare("CREATE TABLE IF NOT EXISTS luci_settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT NOT NULL)")
  ]);
  readyDbs.add(adb(env));
}

let cachedSecret = null;
async function sessionSecret(env) {
  if (env.LUCI_SESSION_SECRET) return String(env.LUCI_SESSION_SECRET);
  if (cachedSecret) return cachedSecret;
  await adb(env).prepare("INSERT INTO luci_settings(key,value,updated_at) VALUES('session_secret',?,?) ON CONFLICT(key) DO NOTHING").bind(randomHex(32), nowIso()).run();
  return (cachedSecret = (await adb(env).prepare("SELECT value FROM luci_settings WHERE key='session_secret'").first())?.value);
}
const signToken = async (env, user, exp) => hmac(await sessionSecret(env), "luci-user:" + user.id + ":" + exp + ":" + user.pin_version);

const userCache = new Map();
async function loadUser(env, id, fresh = false) {
  const hit = userCache.get(id);
  if (!fresh && hit && Date.now() - hit.at < USER_CACHE_MS) return hit.user;
  const user = await adb(env).prepare("SELECT id,handle,display_name,role,status,pin_version FROM luci_users WHERE id=?").bind(id).first();
  userCache.set(id, { at: Date.now(), user });
  return user;
}
const publicUser = u => u && ({ id: u.id, handle: u.handle, name: u.display_name, role: u.role, status: u.status });

// Accounts live in the database, so there is always a way in (an invite). Kept for the older checks.
export const ownerPin = () => "accounts";

// The signed-in, active user for this request, or null.
export async function isOwner(req, env) {
  const m = (req.headers.get("authorization") || "").match(/^Bearer\s+v2\.([0-9a-f-]{36})\.(\d{10})\.([0-9a-f]{64})$/i);
  if (!m || Number(m[2]) < Date.now() / 1000) return null;
  await ensureAccounts(env);
  const user = await loadUser(env, m[1].toLowerCase());
  if (!user || user.status !== "active") return null;
  if (!sameText(m[3].toLowerCase(), await signToken(env, user, m[2]))) return null;
  return publicUser(user);
}
export async function isAdmin(req, env) { const u = await isOwner(req, env); return u && u.role === "admin" ? u : null; }

async function issue(env, user) {
  const exp = String(Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400);
  return { ok: true, token: "v2." + user.id + "." + exp + "." + await signToken(env, user, exp), expires_at: new Date(Number(exp) * 1000).toISOString(), user: publicUser(user) };
}

export async function pinLogin(req, env) {
  await ensureAccounts(env);
  let b = {}; try { b = await req.json(); } catch {}
  const pin = str(b.pin ?? b.password, 64), handle = str(b.handle ?? b.name ?? b.email, 64).toLowerCase();
  let user = handle ? await adb(env).prepare("SELECT * FROM luci_users WHERE handle=?").bind(handle).first() : null;
  if (!handle) { // one-account installs can keep signing in with the PIN alone
    const rows = (await adb(env).prepare("SELECT * FROM luci_users LIMIT 2").all()).results || [];
    if (rows.length === 1) user = rows[0];
  }
  const wrong = { status: 401, body: { ok: false, error: "Wrong name or PIN." } };
  if (!user) { await pinHash(pin || "x", "00".repeat(16)); await new Promise(r => setTimeout(r, 800)); return wrong; }
  if (user.status !== "active") return { status: 403, body: { ok: false, error: "This account is paused. Contact the person who invited you." } };
  if (user.locked_until > Date.now()) return { status: 429, body: { ok: false, error: "Too many wrong PINs. Try again in " + Math.ceil((user.locked_until - Date.now()) / 60000) + " min." } };
  if (!pin || !sameText(await pinHash(pin, user.pin_salt, user.pin_iter), user.pin_hash)) {
    const fails = user.fails + 1, lock = fails >= MAX_FAILS;
    await adb(env).prepare("UPDATE luci_users SET fails=?,locked_until=? WHERE id=?").bind(lock ? 0 : fails, lock ? Date.now() + LOCK_MS : 0, user.id).run();
    await new Promise(r => setTimeout(r, 800));
    return lock ? { status: 429, body: { ok: false, error: "Too many wrong PINs. Locked for 15 minutes." } } : wrong;
  }
  await adb(env).prepare("UPDATE luci_users SET fails=0,locked_until=0,last_seen=? WHERE id=?").bind(nowIso(), user.id).run();
  return { status: 200, body: await issue(env, user) };
}

async function createUser(env, { handle, name, pin, role }) {
  const salt = randomHex(16), at = nowIso();
  const user = { id: crypto.randomUUID(), handle, display_name: name, role, status: "active", pin_salt: salt, pin_hash: await pinHash(pin, salt), pin_iter: PIN_ITER, pin_version: 1 };
  await adb(env).prepare("INSERT INTO luci_users(id,handle,display_name,role,status,pin_salt,pin_hash,pin_iter,pin_version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,1,?,?)")
    .bind(user.id, handle, name, role, "active", salt, user.pin_hash, PIN_ITER, at, at).run();
  return user;
}

async function join(req, env) {
  let b = {}; try { b = await req.json(); } catch {}
  const code = str(b.code, 100), handle = str(b.handle, 64).toLowerCase(), name = str(b.name, 80) || handle, pin = str(b.pin, 64);
  if (!code) return j({ ok: false, error: "Enter your invite code." }, 400);
  if (!HANDLE_RE.test(handle)) return j({ ok: false, error: "Pick a sign-in name of 3 to 64 letters, numbers, dots, dashes or @." }, 400);
  const bad = pinProblem(pin); if (bad) return j({ ok: false, error: bad }, 400);
  if (await adb(env).prepare("SELECT 1 FROM luci_users WHERE handle=?").bind(handle).first()) return j({ ok: false, error: "That sign-in name is taken." }, 409);
  // First admin: the LUCI_SETUP_CODE secret, only while no admin exists.
  const setup = String(env.LUCI_SETUP_CODE || "").trim();
  const hasAdmin = await adb(env).prepare("SELECT 1 FROM luci_users WHERE role='admin' LIMIT 1").first();
  if (setup && !hasAdmin && sameText(code, setup)) {
    const user = await createUser(env, { handle, name, pin, role: "admin" });
    return j(await issue(env, user));
  }
  const codeHash = await sha("luci-invite:" + code);
  const inv = await adb(env).prepare("SELECT * FROM luci_invites WHERE code_hash=?").bind(codeHash).first();
  if (!inv || inv.used_by || inv.expires_at < nowIso()) { await new Promise(r => setTimeout(r, 800)); return j({ ok: false, error: "That invite code isn't valid or was already used." }, 403); }
  // Claim the invite first so one code can only ever make one account.
  const claim = await adb(env).prepare("UPDATE luci_invites SET used_by='pending',used_at=? WHERE code_hash=? AND used_by IS NULL").bind(nowIso(), codeHash).run();
  if (!claim.meta?.changes) return j({ ok: false, error: "That invite code was already used." }, 403);
  const user = await createUser(env, { handle, name, pin, role: inv.role === "admin" ? "admin" : "buyer" });
  await adb(env).prepare("UPDATE luci_invites SET used_by=? WHERE code_hash=?").bind(user.id, codeHash).run();
  return j(await issue(env, user));
}

async function changePin(req, env, me) {
  let b = {}; try { b = await req.json(); } catch {}
  const pin = str(b.pin, 64), next = str(b.new_pin, 64);
  const row = await adb(env).prepare("SELECT * FROM luci_users WHERE id=?").bind(me.id).first();
  if (!row || !sameText(await pinHash(pin, row.pin_salt, row.pin_iter), row.pin_hash)) { await new Promise(r => setTimeout(r, 800)); return j({ ok: false, error: "Your current PIN is wrong." }, 401); }
  const bad = pinProblem(next); if (bad) return j({ ok: false, error: bad }, 400);
  const salt = randomHex(16), hash = await pinHash(next, salt);
  await adb(env).prepare("UPDATE luci_users SET pin_salt=?,pin_hash=?,pin_iter=?,pin_version=pin_version+1,updated_at=? WHERE id=?").bind(salt, hash, PIN_ITER, nowIso(), me.id).run();
  userCache.delete(me.id);
  return j(await issue(env, await loadUser(env, me.id, true)));
}

export async function accountRoute(req, env, url) {
  const p = url.pathname, m = req.method;
  if (!p.startsWith("/api/account/")) return null;
  await ensureAccounts(env);
  if (p === "/api/account/join" && m === "POST") return join(req, env);
  const me = await isOwner(req, env);
  if (!me) return j({ error: "Sign in to LUCI first.", locked: true }, 401);
  if (p === "/api/account/me" && m === "GET") return j({ ok: true, user: me });
  if (p === "/api/account/pin" && m === "POST") return changePin(req, env, me);
  if (me.role !== "admin") return j({ error: "Only an admin can do that." }, 403);
  if (p === "/api/account/invites" && m === "POST") {
    let b = {}; try { b = await req.json(); } catch {}
    const role = b.role === "admin" ? "admin" : "buyer", days = Math.min(30, Math.max(1, Number(b.days) || 7));
    const code = randomHex(4).toUpperCase() + "-" + randomHex(4).toUpperCase() + "-" + randomHex(4).toUpperCase();
    const expires = new Date(Date.now() + days * 86400000).toISOString();
    await adb(env).prepare("INSERT INTO luci_invites(code_hash,role,note,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?)").bind(await sha("luci-invite:" + code), role, str(b.note, 200), me.id, nowIso(), expires).run();
    return j({ ok: true, code, role, expires_at: expires, note: "This code is shown only once." });
  }
  if (p === "/api/account/users" && m === "GET") {
    const rows = (await adb(env).prepare("SELECT id,handle,display_name,role,status,created_at,last_seen FROM luci_users ORDER BY created_at").all()).results || [];
    return j({ ok: true, users: rows.map(r => ({ ...publicUser(r), created_at: r.created_at, last_seen: r.last_seen })) });
  }
  const um = p.match(/^\/api\/account\/users\/([0-9a-f-]{36})$/);
  if (um && m === "POST") {
    let b = {}; try { b = await req.json(); } catch {}
    const status = b.status === "paused" ? "paused" : b.status === "active" ? "active" : "";
    if (!status) return j({ error: "Send status active or paused." }, 400);
    if (um[1] === me.id && status === "paused") return j({ error: "You can't pause your own account." }, 400);
    const r = await adb(env).prepare("UPDATE luci_users SET status=?,updated_at=? WHERE id=?").bind(status, nowIso(), um[1]).run();
    userCache.delete(um[1]);
    return r.meta?.changes ? j({ ok: true, id: um[1], status }) : j({ error: "No such account." }, 404);
  }
  if (um && m === "DELETE") {
    if (um[1] === me.id) return j({ error: "You can't delete your own account." }, 400);
    const row = await adb(env).prepare("SELECT id FROM luci_users WHERE id=?").bind(um[1]).first();
    if (!row) return j({ error: "No such account." }, 404);
    await adb(env).prepare("UPDATE luci_users SET status='paused',updated_at=? WHERE id=?").bind(nowIso(), um[1]).run();
    userCache.delete(um[1]);
    await deleteAccountData(env, um[1]);
    await adb(env).prepare("DELETE FROM luci_users WHERE id=?").bind(um[1]).run();
    return j({ ok: true, id: um[1], deleted: true });
  }
  return j({ error: "Not found." }, 404);
}
