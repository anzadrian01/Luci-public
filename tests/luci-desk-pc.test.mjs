// LUCI Desktop's chat page: when the desktop app (luciDesk v3) is there, a pc step from LUCI runs through the app,
// changes wait on the Allow card, and the result goes back to her as a [PC result] message.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../luci-face.html", import.meta.url), "utf8");
const block = html.slice(html.indexOf("/* ---------- This computer (LUCI Desktop 3+)"), html.indexOf("async function sendChat(text, files) {"));

function page({ version = 3, approve = true, replies = [] } = {}) {
  const sent = [], ran = [], decided = [];
  const body = { append: el => { body.card = el; } };
  const el = () => ({ className: "", innerHTML: "", querySelector: sel => ({ set textContent(v) { body.what = v; }, set onclick(f) { if (sel === (approve ? ".pcYes" : ".pcNo")) setTimeout(f, 0); } }), remove() {} });
  const ctx = {
    window: { addEventListener() {}, dispatchEvent() {}, luciDesk: { version, pcContext: async () => ({ computer: "OFFICE-PC", folders: ["C:\\Docs"] }),
      pcRun: async a => { ran.push(a.tool); return a.tool === "pc.delete" ? { needs_approval: true, id: "x1", what: "Delete C:\\Docs\\old.txt" } : { done: true, what: "List C:\\Docs", result: { ok: true, text: "old.txt" } }; },
      pcDecide: async (id, allow) => { decided.push([id, allow]); return { done: true, what: "Delete C:\\Docs\\old.txt", result: allow ? { ok: true, text: "Deleted." } : { ok: false, text: "The user said no." } }; } } },
    document: { createElement: el, body }, String, JSON, Promise, setTimeout, clearTimeout, AbortController,
    api: async (_p, o) => { const b = JSON.parse(o.body); sent.push(b); return replies.shift() || { reply: "Done." }; },
    setBusy() {}, loadHistory: async () => {}, speak() {}, term() {}, logAct() {}, bubble() {}, attention() {}
  };
  vm.createContext(ctx);
  vm.runInContext(block + "\nthis.deskPc = deskPc; this.deskPcContext = deskPcContext; this.HAS_PC = HAS_PC;", ctx);
  return { ctx, sent, ran, decided, body };
}

test("a look runs at once and its result goes back to LUCI", async () => {
  const p = page();
  assert.equal(p.ctx.HAS_PC, true);
  await p.ctx.deskPc({ tool: "pc.list", args: { path: "Docs" } }, 0);
  assert.deepEqual(p.ran, ["pc.list"]);
  assert.equal(p.sent[0].client, "usb");
  assert.match(p.sent[0].text, /^\[PC result\] pc\.list \(List C:\\Docs\): old\.txt/);
});

test("a delete waits for Allow; Don't allow sends NOT DONE back", async () => {
  const yes = page({ approve: true });
  await yes.ctx.deskPc({ tool: "pc.delete", args: { path: "old.txt" } }, 0);
  assert.deepEqual(yes.decided, [["x1", true]]);
  assert.equal(yes.body.what, "Delete C:\\Docs\\old.txt");
  const no = page({ approve: false });
  await no.ctx.deskPc({ tool: "pc.delete", args: { path: "old.txt" } }, 0);
  assert.deepEqual(no.decided, [["x1", false]]);
  assert.match(no.sent[0].text, /NOT DONE\. The user said no\./);
});

test("in a plain browser (no desktop app) she never sends PC context", async () => {
  const p = page({ version: 2 });
  assert.equal(p.ctx.HAS_PC, false);
  assert.equal(await p.ctx.deskPcContext(), null);
});

test("stops after 6 computer steps for one message", async () => {
  const loop = Array.from({ length: 10 }, () => ({ reply: "", pc: { tool: "pc.list", args: {} } }));
  const p = page({ replies: loop });
  await p.ctx.deskPc({ tool: "pc.list", args: {} }, 0);
  assert.equal(p.ran.length, 6);
});

test("desk bar has a settings gear that opens the folders, alarms, to-dos and log window", () => {
  assert.match(html, /id="deskTools"[^>]*>⚙<\/button>/);
  assert.match(html, /window\.luciDesk\?\.openTools\) \{ \$\("deskTools"\)\.style\.display = ""; \$\("deskTools"\)\.onclick = \(\) => window\.luciDesk\.openTools\(\); \}/);
});
