// Run: node --test tests/
// LUCI's design skill (awesome-design-md): the style list shows only for design work, and design.style reads
// one DESIGN.md at the pinned commit. Fake fetch, in-memory SQLite. Nothing is sent.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { designPrompt, designTool, DESIGN_SITES, DESIGN_COMMIT } from "../luci-design.js";

test("style list only for design work, with the never-copy-a-brand rule", () => {
  assert.equal(DESIGN_SITES.length, 134);
  assert.match(designPrompt("make me a landing page for Sunny Cafe"), /design\.style/);
  assert.match(designPrompt("restyle the website"), /Never copy a brand's name, logo/);
  assert.equal(designPrompt("what's the weather tomorrow"), "");
});

test("design.style finds the site by loose name and reads the pinned file", async () => {
  const seen = [];
  const f = async url => { seen.push(url); return new Response("---\nname: x\ncolors:\n  primary: \"#533afd\"\n", { status: 200 }); };
  const d = await designTool({ site: "Linear" }, f);
  assert.equal(d.site, "linear.app");
  assert.equal(seen[0], "https://raw.githubusercontent.com/VoltAgent/awesome-design-md/" + DESIGN_COMMIT + "/design-md/linear.app/DESIGN.md");
  assert.match(d.text, /#533afd/);
  assert.equal((await designTool({ site: "stripe.com" }, f)).site, "stripe");
  assert.match((await designTool({ site: "nope-site" }, f)).error, /No design style/);
  assert.match((await designTool({ site: "stripe" }, async () => new Response("", { status: 404 }))).error, /couldn't load/);
});

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const safe = (fn, empty) => { try { return fn(); } catch (e) { if (/no such (table|column)/.test(e.message)) return empty; throw e; } };
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => safe(() => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }), { meta: { changes: 0 } }),
    all: async () => safe(() => ({ results: db.prepare(sql).all(...args) }), { results: [] }),
    first: async () => safe(() => db.prepare(sql).get(...args) ?? null, null)
  });
  return { prepare: sql => stmt(sql), batch: async l => Promise.all(l.map(x => x.run())) };
}

test("in chat she reads a style, then answers with it", async () => {
  const worker = (await import("../worker.js")).default;
  const env = { DB: fakeD1(), LUCI_SETUP_CODE: "SETUP-TEST", GROQ_API_KEY: "g", LUCI_SESSION_SECRET: "s".repeat(64) };
  const answers = [JSON.stringify({ tool_call: { tool: "design.style", args: { site: "airbnb" } } }), "Here's the plan in the Airbnb style: coral primary, rounded cards."];
  const prompts = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (/raw\.githubusercontent\.com/.test(u)) return new Response("---\nname: airbnb\ncolors:\n  primary: \"#ff385c\"\n", { status: 200 });
    if (/groq\.com/.test(u)) { const b = JSON.parse(init.body); prompts.push(b.messages.map(m => typeof m.content === "string" ? m.content : "").join("\n")); return new Response(JSON.stringify({ choices: [{ message: { content: answers.shift() ?? "Done." } }] }), { status: 200, headers: { "content-type": "application/json" } }); }
    return new Response("{}", { status: 503 });
  };
  const call = async (path, body, token) => { const r = await worker.fetch(new Request("https://offic8luci.test" + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body) }), env, { waitUntil() {} }); return { status: r.status, data: await r.json() }; };
  const { data: { token } } = await call("/api/account/join", { code: "SETUP-TEST", handle: "tester", name: "Tester", pin: "482915" });
  const r = await call("/api/chat", { text: "plan a landing page for Sunny Cafe in the Airbnb style" }, token);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.reply, /Airbnb style/);
  assert.match(prompts[0], /DESIGN STYLES/);
  assert.match(prompts[1], /design\.style .* → DESIGN\.md for the airbnb look[\s\S]*#ff385c/);
});
