// The 24-hour PIN on LUCI's page: the PIN is good for 24 hours after it's entered; after that she asks again
// when opened or brought back, but keeps the sign-in underneath so alarms, calls and the wake-up brief keep working.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../luci-face.html", import.meta.url), "utf8");
const block = html.slice(html.indexOf("// Away lock:"), html.indexOf("function lock(msg)"));

function page(store = {}) {
  const classes = new Set(), listeners = {};
  const el = { classList: { add: (...c) => c.forEach(x => classes.add(x)), remove: (...c) => c.forEach(x => classes.delete(x)), contains: c => classes.has(c) }, textContent: "", focus() {} };
  const doc = { visibilityState: "visible", addEventListener: (t, f) => (listeners[t] = f) };
  const ctx = { token: "tok", Date, Number, String, setTimeout: () => {}, $: () => el, document: doc,
    addEventListener: (t, f) => (listeners["win:" + t] = f),
    LS: { get: (k, d) => (k in store ? store[k] : d), set: (k, v) => (store[k] = v), del: k => delete store[k] } };
  vm.createContext(ctx);
  vm.runInContext(block + "\nthis.awayCheck = awayCheck;", ctx);
  const go = s => { doc.visibilityState = s; listeners.visibilitychange(); };
  return { ctx, store, classes, go, listeners };
}
const ago = h => String(Date.now() - h * 3600e3);

test("an hour, or 23 hours, after the PIN she stays open", () => {
  for (const h of [0.5, 1, 23]) {
    const p = page({ "luci-pin-at": ago(h) });
    p.go("hidden"); p.go("visible");
    assert.ok(!p.classes.has("on"), h + " h");
  }
});

test("24 hours after the PIN she asks again and keeps the sign-in", () => {
  const p = page({ "luci-pin-at": ago(24.1) });
  p.go("hidden"); p.go("visible");
  assert.ok(p.classes.has("on") && p.classes.has("away"));
  assert.equal(p.ctx.token, "tok"); // still signed in underneath for alarms and calls
  assert.equal(p.store["luci-pin-due"], "1");
});

test("opening the app fresh a day later locks, and stays locked until the PIN", () => {
  const p = page({ "luci-pin-at": ago(30) });
  p.ctx.awayCheck();
  assert.ok(p.classes.has("away"));
  const q = page({ "luci-pin-at": ago(0.1), "luci-pin-due": "1" }); // closed again on the lock screen, reopened
  q.ctx.awayCheck();
  assert.ok(q.classes.has("away"));
});

test("a phone already signed in before this change starts its 24 hours now", () => {
  const p = page({ "luci-away-at": ago(2) });
  p.ctx.awayCheck();
  assert.ok(!p.classes.has("on"));
  assert.ok(Number(p.store["luci-pin-at"]) > Date.now() - 5000);
});

test("signed out (no token) is left to the normal sign-in screen", () => {
  const p = page({ "luci-pin-at": ago(48) });
  p.ctx.token = "";
  p.ctx.awayCheck();
  assert.ok(!p.classes.has("away"));
});
