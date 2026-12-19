// Run: node --test tests/
// Gemini image routing: fake Google / AI Gateway answers, in-memory SQLite in place of D1. Nothing is sent.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { geminiImageRoutes, geminiImageAcrossRoutes, geminiRetrySeconds, imageExhaustedMessage, imageFallbackModels } from "../luci-platform.js";

function fakeD1(rows = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE offic8_settings(key TEXT PRIMARY KEY, value TEXT)");
  for (const [k, v] of Object.entries(rows)) db.prepare("INSERT INTO offic8_settings VALUES(?,?)").run(k, v);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null
  });
  return { prepare: sql => stmt(sql), _db: db };
}
const QUOTA = { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-nano-banana-2.1, description: Generate content requests per day limit exceeded on Free Tier.\nPlease retry in 21h11m9.452264815s." } };
const IMAGE = { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: btoa("png") } }] } }] };
function fakeFetch(answer) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    const [status, body] = answer(String(url), init.headers);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return calls;
}
const payload = { contents: [{ parts: [{ text: "a cat" }] }] };

test("reads Google's retry time", () => {
  assert.equal(geminiRetrySeconds(QUOTA, QUOTA.error.message), 21 * 3600 + 11 * 60 + 10);
  assert.equal(geminiRetrySeconds({ error: { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "37s" }] } }, ""), 37);
  assert.equal(geminiRetrySeconds({}, "Please retry in 4m"), 240);
});

test("lists only LUCI's own Gemini keys, never the AI Gateway", async () => {
  const env = { GEMINI_API_KEY: "a", GEMINI_API_KEY_2: "b", GEMINI_API_KEY_3: "c", GEMINI_API_KEY_4: "a", CF_AI_GATEWAY_TOKEN: "t", BRIDGE_DB: fakeD1({ "byok-aliases": JSON.stringify({ secretary: "secretary" }) }) };
  const r = await geminiImageRoutes(env);
  assert.deepEqual(r.map(x => x.id), ["key:GEMINI_API_KEY", "key:GEMINI_API_KEY_2", "key:GEMINI_API_KEY_3"]);
  assert.deepEqual(imageFallbackModels({}, "gemini-nano-banana-2.1"), ["gemini-2.5-flash-image"]);
});

test("moves to the next key when the first is out of quota, and remembers the cooldown", async () => {
  const env = { DB: fakeD1(), GEMINI_API_KEY: "a", GEMINI_API_KEY_2: "b" };
  const calls = fakeFetch((url, h) => h["x-goog-api-key"] === "a" ? [429, QUOTA] : [200, IMAGE]);
  const out = await geminiImageAcrossRoutes(env, ["gemini-nano-banana-2.1"], payload);
  assert.ok(out.result);
  assert.match(out.route, /GEMINI_API_KEY_2/);
  assert.equal(calls.length, 2);
  // Second request skips key 1 at once (cooldown), so only key 2 is called.
  const calls2 = fakeFetch((url, h) => h["x-goog-api-key"] === "a" ? [429, QUOTA] : [200, IMAGE]);
  const out2 = await geminiImageAcrossRoutes(env, ["gemini-nano-banana-2.1"], payload);
  assert.ok(out2.result);
  assert.equal(calls2.length, 1);
  assert.equal(out2.attempts[0].kind, "cooldown");
  // Cooldown is capped (15 min default), not Google's 21 h.
  const row = env.DB._db.prepare("SELECT until, google_until FROM luci_image_cooldowns").get();
  assert.ok(Date.parse(row.until) - Date.now() <= 15 * 60 * 1000 + 1000);
  assert.ok(Date.parse(row.google_until) - Date.now() > 20 * 3600 * 1000);
});

test("never calls the AI Gateway, even with a gateway token set", async () => {
  const env = { DB: fakeD1(), GEMINI_API_KEY: "a", GEMINI_API_KEY_2: "b", GEMINI_API_KEY_3: "c", CF_AI_GATEWAY_TOKEN: "t", LUCI_GEMINI_BYOK_ALIASES: "secretary" };
  const calls = fakeFetch((url, h) => h["x-goog-api-key"] === "c" ? [200, IMAGE] : [429, QUOTA]);
  const out = await geminiImageAcrossRoutes(env, ["gemini-nano-banana-2.1"], payload);
  assert.ok(out.result);
  assert.match(out.route, /GEMINI_API_KEY_3/);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => /generativelanguage\.googleapis\.com/.test(c.url)));
});

test("tries the fallback model when every key is out for the first model", async () => {
  const env = { DB: fakeD1(), GEMINI_API_KEY: "a" };
  fakeFetch(url => /nano-banana/.test(url) ? [429, QUOTA] : [200, IMAGE]);
  const out = await geminiImageAcrossRoutes(env, ["gemini-nano-banana-2.1", "gemini-2.5-flash-image"], payload);
  assert.equal(out.model, "gemini-2.5-flash-image");
});

test("says clearly when every route is used up", async () => {
  const env = { DB: fakeD1(), GEMINI_API_KEY: "a" };
  fakeFetch(() => [429, QUOTA]);
  const out = await geminiImageAcrossRoutes(env, ["gemini-nano-banana-2.1"], payload);
  assert.equal(out.result, undefined);
  const msg = imageExhaustedMessage(out.attempts, "You have no credits remaining.", true);
  assert.match(msg, /^Every image route I have is used up right now/);
  assert.match(msg, /no free quota for this model \(limit 0\)/);
  assert.match(msg, /21 h 11 min/);
  assert.match(msg, /OpenAI backup: You have no credits remaining/);
  assert.match(msg, /GEMINI_API_KEY_2/);
});
