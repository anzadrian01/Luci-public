// Skill copy from the owner's library: personal and office items stay back, the rest copies and follows updates,
// and the owner's library is never written to.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { checkItem, planSync, runSkillSync, safeMetadata } from "../skill-sync.js";

function fakeD1(log) {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    run: async () => { log?.push(sql); const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) ?? null
  });
  return { prepare: sql => stmt(sql), batch: async l => Promise.all(l.map(x => x.run())), _db: db };
}
const SCHEMA = "CREATE TABLE knowledge_items(id TEXT PRIMARY KEY,kind TEXT,slug TEXT UNIQUE,title TEXT,description TEXT DEFAULT '',content TEXT DEFAULT '',source_type TEXT DEFAULT 'manual',source_uri TEXT,version TEXT DEFAULT '1',status TEXT DEFAULT 'active',metadata_json TEXT DEFAULT '{}',created_at TEXT,updated_at TEXT);CREATE TABLE knowledge_chunks(id TEXT PRIMARY KEY,item_id TEXT,chunk_index INTEGER,content TEXT,created_at TEXT,UNIQUE(item_id,chunk_index));";
const item = (slug, content, extra = {}) => ({ id: "id-" + slug, kind: "skill", slug, title: slug, description: "", content, status: "active", metadata_json: JSON.stringify({ tags: ["skill"], skill_path: "anzadrian01/Offic8Luci/x" }), updated_at: "2026-12-15T00:00:00Z", ...extra });
function source(items) {
  const log = [], d = fakeD1(log); d._db.exec(SCHEMA);
  for (const i of items) d._db.prepare("INSERT INTO knowledge_items(id,kind,slug,title,description,content,status,metadata_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run(i.id, i.kind, i.slug, i.title, i.description, i.content, i.status, i.metadata_json, i.updated_at, i.updated_at);
  return { d, log };
}

test("the check holds personal, owner-only and office items and passes generic skills", () => {
  assert.equal(checkItem(item("skill-video", "Plan the edit, then diagnose render problems.")), "");
  assert.match(checkItem(item("luci-identity", "You are Luci.")), /owner's own instructions/);
  assert.match(checkItem(item("skill-dispatch-task-routing", "Route work.")), /office dispatch/);
  assert.match(checkItem(item("skill-x", "Waiting on Adrian: yes to post it.")), /names the owner/);
  assert.match(checkItem(item("skill-x", "Post it on the OffiC8 Page.")), /business, Pages or office/);
  assert.match(checkItem(item("skill-x", "Weather for Calamba today.")), /towns/);
  assert.match(checkItem(item("skill-x", "key gsk_abcdefghijklmnopqrstu")), /key or token/);
  assert.match(checkItem(item("skill-x", "mail me at someone@example.com")), /email/);
  assert.match(checkItem(item("skill-x", "Page 123456789012345")), /ID/);
  assert.match(checkItem(item("skill-x", "fine", { metadata_json: '{"buyers":"never"}' })), /not for buyers/);
});

test("copied items carry only safe metadata", () => {
  const m = JSON.parse(safeMetadata(JSON.stringify({ tags: ["a"], domain: "video", skill_path: "anzadrian01/x", repository_path: "y" })));
  assert.deepEqual(m, { tags: ["a"], domain: "video", synced_from: "owner-library" });
});

test("an index that sends her to a held skill is held too", () => {
  const p = planSync([item("skill-netlify-engineering", "Deploy to the OFFIC8 site"), item("netlify-routing", "Load `skill-netlify-engineering` first.", { kind: "index" })], []);
  assert.deepEqual(p.copy, []); assert.equal(p.hold.length, 2); assert.match(p.hold[1].reason, /points to a held skill/);
});

test("first copy, then updates, archives, and never writes to the owner's library", async () => {
  const src = source([item("skill-video", "Video basics."), item("skill-x", "Ask Adrian first."), item("luci-identity", "You are Luci, the owner's assistant.", { kind: "wiki" })]);
  const target = fakeD1(); target._db.exec(SCHEMA);
  target._db.prepare("INSERT INTO knowledge_items(id,kind,slug,title,content,source_type,status) VALUES('mine','skill','skill-own','Own','made here','manual','active')").run();
  const env = { SOURCE_KNOWLEDGE_DB: src.d, KNOWLEDGE_DB: target, DB: target };
  const r1 = await runSkillSync(env);
  assert.deepEqual(r1.copied, ["skill-video"]);
  assert.deepEqual(r1.held.map(h => h.slug).sort(), ["luci-identity", "skill-x"]);
  const row = target._db.prepare("SELECT * FROM knowledge_items WHERE slug='skill-video'").get();
  assert.equal(row.source_type, "sync"); assert.doesNotMatch(row.metadata_json, /anzadrian/);
  assert.equal(target._db.prepare("SELECT COUNT(*) n FROM knowledge_chunks WHERE item_id=?").get(row.id).n, 1);
  assert.equal((await runSkillSync(env)).skipped, true, "no change, no work");
  // the owner updates the skill, then it gets a personal line, then it's deleted
  src.d._db.prepare("UPDATE knowledge_items SET content='Video basics v2.',updated_at='2026-12-20T00:00:00Z' WHERE slug='skill-video'").run();
  assert.deepEqual((await runSkillSync(env)).copied, ["skill-video"]);
  assert.equal(target._db.prepare("SELECT content FROM knowledge_items WHERE slug='skill-video'").get().content, "Video basics v2.");
  src.d._db.prepare("UPDATE knowledge_items SET content='Video basics for Adrian.',updated_at='2026-12-21T00:00:00Z' WHERE slug='skill-video'").run();
  const r3 = await runSkillSync(env);
  assert.deepEqual(r3.archived, ["skill-video"]);
  assert.equal(target._db.prepare("SELECT status FROM knowledge_items WHERE slug='skill-video'").get().status, "archived");
  assert.equal(target._db.prepare("SELECT content FROM knowledge_items WHERE slug='skill-own'").get().content, "made here", "this edition's own skills are untouched");
  assert.deepEqual(src.log, [], "nothing was written to the owner's library");
});

test("the read-only guard refuses writes to the owner's library", async () => {
  const src = source([]);
  const env = { SOURCE_KNOWLEDGE_DB: { prepare: sql => { if (/^\s*(SELECT|WITH)/i.test(sql)) return src.d.prepare(sql); throw new Error("write reached the owner's library: " + sql); } }, KNOWLEDGE_DB: src.d, DB: src.d };
  const r = await runSkillSync(env, { force: true });
  assert.equal(r.ok, true);
});
