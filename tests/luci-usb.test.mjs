// Run: node --test tests/
// LUCI USB: a pc.* step from the chat model goes back to the stick unrun; without the stick it's refused.
// In-memory SQLite in place of D1, fake Groq answers. Nothing is sent.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { usbPrompt, pcNote, PC_TOOLS } from "../luci-usb.js";

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => { try { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; } catch (e) { if (/no such table/.test(e.message)) return { meta: { changes: 0 } }; throw e; } },
    all: async () => { try { return { results: db.prepare(sql).all(...args) }; } catch (e) { if (/no such table|no such column/.test(e.message)) return { results: [] }; throw e; } },
    first: async () => { try { return db.prepare(sql).get(...args) ?? null; } catch (e) { if (/no such table|no such column/.test(e.message)) return null; throw e; } }
  });
  return { prepare: sql => stmt(sql), batch: async l => Promise.all(l.map(x => x.run())), exec: async s => db.exec(s), _db: db };
}

async function setup(modelAnswers) {
  const worker = (await import("../worker.js")).default;
  const env = { DB: fakeD1(), LUCI_SETUP_CODE: "SETUP-TEST", GROQ_API_KEY: "g", LUCI_SESSION_SECRET: "s".repeat(64) };
  const prompts = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (/groq\.com/.test(u) && /chat\/completions/.test(u)) {
      const body = JSON.parse(init.body);
      prompts.push(body.messages.map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n"));
      const text = modelAnswers.shift() ?? "Done.";
      return new Response(JSON.stringify({ choices: [{ message: { content: text } }], model: body.model }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "offline in test" }), { status: 503, headers: { "content-type": "application/json" } });
  };
  const ctx = { waitUntil() {} };
  const call = async (path, body, token) => {
    const r = await worker.fetch(new Request("https://offic8luci.test" + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body) }), env, ctx);
    return { status: r.status, data: await r.json() };
  };
  const login = await call("/api/account/join", { code: "SETUP-TEST", handle: "tester", name: "Tester", pin: "482915" });
  return { call, token: login.data.token, prompts, env };
}

test("prompt names the computer and only the allowed folders", () => {
  const p = usbPrompt({ computer: "OFFICE-PC", user: "Maria", folders: ["C:\\Users\\Maria\\Documents"] });
  assert.match(p, /OFFICE-PC/);
  assert.match(p, /C:\\Users\\Maria\\Documents/);
  assert.match(p, /Allow card/);
  assert.match(usbPrompt({}), /none yet/);
  assert.equal(pcNote({ tool: "pc.list", args: { path: "Documents" } }, "OFFICE-PC"), "(On OFFICE-PC: list Documents)");
  assert.ok(PC_TOOLS.has("pc.delete") && PC_TOOLS.has("pc.ffmpeg") && PC_TOOLS.has("pc.launch") && !PC_TOOLS.has("pc.format"));
  assert.match(p, /VIDEO EDITING/);
  assert.match(p, /scale=1080:1920/);
  assert.match(p, /pc\.apps/);
  assert.ok(PC_TOOLS.has("pc.browser_type") && PC_TOOLS.has("pc.edit"));
  assert.match(p, /Never type passwords/);
});

test("a pc step from the USB app comes back to the stick, unrun", async () => {
  const s = await setup([JSON.stringify({ tool_call: { tool: "pc.list", args: { path: "Documents" } }, reason: "look" })]);
  assert.ok(s.token, "signed in");
  const r = await s.call("/api/chat", { text: "what's in my Documents folder?", client: "usb", pc: { computer: "OFFICE-PC", folders: ["C:\\Users\\Maria\\Documents"] } }, s.token);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.pc, { tool: "pc.list", args: { path: "Documents" } });
  assert.match(s.prompts[0], /LUCI USB: The user is talking to you from the LUCI USB app \(or LUCI Desktop\) on the Windows computer "OFFICE-PC"/);
});

test("without the USB app, a pc step is refused and she answers in words", async () => {
  const s = await setup([JSON.stringify({ tool_call: { tool: "pc.list", args: { path: "Documents" } } }), "I can't reach a computer from here."]);
  const r = await s.call("/api/chat", { text: "what's in my Documents folder?" }, s.token);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.pc, undefined);
  assert.match(s.prompts[1], /pc\.list → NOT AVAILABLE: The user isn't on the LUCI USB app/);
  assert.doesNotMatch(s.prompts[0], /LUCI USB: The user is talking/);
});

test("a [PC result] turn skips the chat shortcuts and gets no honesty warning", async () => {
  const s = await setup(["Your Documents folder has 3 files: budget.xlsx, notes.txt and a Reels folder."]);
  const r = await s.call("/api/chat", { text: "[PC result] pc.list (List C:\\Users\\Maria\\Documents): budget.xlsx\nnotes.txt\n[folder] Reels scheduled", client: "usb", pc: { computer: "OFFICE-PC", folders: [] } }, s.token);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.reply, /3 files/);
  assert.doesNotMatch(r.data.reply, /Heads up/);
});
