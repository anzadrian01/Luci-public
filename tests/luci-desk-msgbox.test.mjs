// Desk mode: her reply opens in a message box while she reads it aloud, and closes 5 seconds after she finishes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../luci-face.html", import.meta.url), "utf8");
const block = html.slice(html.indexOf("const deskMsg = {"), html.indexOf("function bubble(text, ms = 7000)"));

function page(desk = true) {
  const els = {}, events = [], timers = [];
  const el = id => els[id] ||= { id, textContent: "", scrollTop: 5, hover: false, classList: { s: new Set(), add(c) { this.s.add(c); }, remove(c) { this.s.delete(c); }, contains(c) { return this.s.has(c); } }, matches() { return this.hover; } };
  const ctx = { $: el, document: { body: { classList: { contains: c => c === "desk" && desk } }, addEventListener() {} }, window: { dispatchEvent: e => events.push(e.detail.open) },
    CustomEvent: class { constructor(n, o) { this.detail = o.detail; } }, String, setTimeout: (f, ms) => (timers.push({ f, ms }), timers.length), clearTimeout: id => { if (timers[id - 1]) timers[id - 1].f = null; } };
  vm.createContext(ctx); vm.runInContext(block + "; this.deskMsg = deskMsg;", ctx);
  return { ...ctx, els, events, timers, run: () => { const t = timers.filter(x => x.f).pop(); const f = t.f; t.f = null; f(); return t.ms; } };
}

test("opens with the whole reply, without her voice tags", () => {
  const p = page();
  p.deskMsg.open("[thoughtful] Ah, I see your E drive. [warm] Want me to open it?");
  assert.equal(p.els.deskmsgText.textContent, "Ah, I see your E drive. Want me to open it?");
  assert.ok(p.els.deskmsg.classList.contains("on"));
  assert.equal(p.els.deskmsg.scrollTop, 0);
  assert.deepEqual(p.events, [true]);
});

test("stays open while she reads, closes 5 seconds after she finishes", () => {
  const p = page();
  p.deskMsg.open("Hello");
  assert.equal(p.timers.filter(t => t.f).length, 0, "no timer while reading");
  p.deskMsg.done();
  assert.equal(p.run(), 5000);
  assert.ok(!p.els.deskmsg.classList.contains("on"));
  assert.deepEqual(p.events, [true, false]);
});

test("a new reply keeps it open; your mouse on the box keeps it open", () => {
  const p = page();
  p.deskMsg.open("one"); p.deskMsg.done(); p.deskMsg.open("two");
  assert.equal(p.timers.filter(t => t.f).length, 0, "the first close was cancelled");
  p.deskMsg.done(); p.els.deskmsg.hover = true; p.run();
  assert.ok(p.els.deskmsg.classList.contains("on"), "hovered: still open");
  p.els.deskmsg.hover = false; p.run();
  assert.ok(!p.els.deskmsg.classList.contains("on"));
});

test("only in desk mode", () => {
  const p = page(false);
  p.deskMsg.open("hi");
  assert.equal(p.els.deskmsg?.classList.contains("on") || false, false);
});

test("the box sits in front of her, over her body and above the chat bar", () => {
  assert.match(html, /body\.desk \.deskmsg\{[^}]*bottom:64px;[^}]*z-index:45;/);
  assert.match(html, /\.luci2d\{[^}]*z-index:1\}/);
});
