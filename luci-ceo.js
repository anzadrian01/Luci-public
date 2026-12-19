// LUCI CEO + 3D office routes.
//
// Luci was the previous CEO of OFFIC8 (she no longer works there). The owner gives Luci a task; she answers it herself when she can,
// and when it needs the office's tools (posts, images, videos, documents, calls…) she hands a
// brief to the OFFIC8 Secretary through the office link, then brings the result back as an Output.
//
// Routes
//   GET    /3d                         3D CEO room (page)
//   GET    /3d/assets/<path>           3D files from R2 (luci/3d/<path>), range + cache aware
//   GET    /api/3d/assets              which 3D files are in R2, plus the Drive manifest
//   PUT    /api/3d/assets/<path>       upload one 3D file to R2                     (owner)
//   POST   /api/3d/import-drive        copy one Drive file to R2 {id}               (owner)
//   POST   /api/ceo/task               create a task {text, mode:auto|self|office}  (owner)
//   POST   /api/ceo/task/<id>/run      run it (kept open until done)                (owner)
//   POST   /api/ceo/task/<id>/refresh  pick up late office results                  (owner)
//   GET    /api/ceo/tasks              recent tasks with their outputs              (owner)
//
// Every /api route needs the owner session (PIN sign-in, owner-lock.js); worker.js checks it first
// and these routes check it again. /3d and /3d/assets/* (the page and its 3D files) are public.

import { officeLinkRoute } from "./left-out.js";
import { isOwner, ownerPin } from "./owner-lock.js";
import { platformRoute } from "./luci-platform.js";
import { isSheet, sheetFacts } from "./luci-sheets.js";
import { ASSETS, R2_PREFIX, BASE_MODEL, CLIP_PACK, MAP_MODEL } from "./luci-3d-assets.js";
import { LUCI_3D_HTML } from "./luci-3d-page.js";
import { LUCI_FACE_HTML } from "./luci-face-page.js";

const j = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const now = () => new Date().toISOString();
const clip = (s, n) => String(s ?? "").slice(0, n);

// Same owner session as the rest of LUCI (owner-lock.js): sign in with the PIN, send the token.
const authorized = (req, env) => isOwner(req, env);
function denied(env) {
  return ownerPin(env)
    ? j({ error: "Enter your PIN to use LUCI.", locked: true }, 401)
    : j({ error: "Set the LUCI_PIN secret on the Worker first.", locked: true }, 503);
}

// ---------- 3D assets ----------
const PATH_OK = /^(anim|map|character|extra|background|room|chars|2d)\/[^\\]{1,220}$|^clips\.json$/;
function safePath(raw) {
  let p = "";
  try { p = decodeURIComponent(raw); } catch { return null; }
  p = p.replace(/^\/+/, "");
  if (!PATH_OK.test(p) || p.split("/").some(s => s === ".." || s === "." || !s)) return null;
  return p;
}
function mimeFor(p) {
  const e = p.toLowerCase().split(".").pop();
  return { fbx: "application/octet-stream", glb: "model/gltf-binary", gltf: "model/gltf+json", json: "application/json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", ktx2: "image/ktx2", tga: "image/x-tga", gif: "image/gif", mp4: "video/mp4", webm: "video/webm", vrm: "model/gltf-binary" }[e] || "application/octet-stream";
}

async function serveAsset(req, env, path) {
  const characterAsset = path.startsWith("character/");
  const bucket = characterAsset ? env.LEGACY_FILES : env.FILES;
  if (!bucket) return new Response(characterAsset ? "LEGACY_FILES bucket binding missing" : "FILES bucket binding missing", { status: 503 });
  const key = characterAsset ? path : R2_PREFIX + path;
  const range = req.headers.get("range");
  const obj = await bucket.get(key, range ? { range: req.headers } : { onlyIf: req.headers });
  if (!obj) return new Response("Not found", { status: 404 });
  const h = new Headers();
  obj.writeHttpMetadata(h);
  if (!h.get("content-type")) h.set("content-type", mimeFor(path));
  h.set("etag", obj.httpEtag);
  h.set("accept-ranges", "bytes");
  // Big files that rarely change: let the browser keep them for a week, revalidating by ETag.
  // ?v=<upload time> links never change, so they can be kept for good; plain links are re-checked every time (ETag).
  h.set("cache-control", new URL(req.url).searchParams.get("v") ? "public, max-age=31536000, immutable" : "no-cache");
  if (!("body" in obj) || !obj.body) return new Response(null, { status: 304, headers: h });
  if (range && obj.range) {
    const off = obj.range.offset ?? 0, len = obj.range.length ?? (obj.size - off);
    h.set("content-range", `bytes ${off}-${off + len - 1}/${obj.size}`);
    h.set("content-length", String(len));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set("content-length", String(obj.size));
  return new Response(obj.body, { headers: h });
}

async function listAssets(env) {
  const have = {};
  if (env.FILES) {
    let cursor;
    do {
      const r = await env.FILES.list({ prefix: R2_PREFIX, cursor, limit: 1000 });
      for (const o of r.objects) have[o.key.slice(R2_PREFIX.length)] = { size: o.size, uploaded: o.uploaded };
      cursor = r.truncated ? r.cursor : undefined;
    } while (cursor);
  }
  return {
    base: BASE_MODEL, clipPack: CLIP_PACK, map: MAP_MODEL,
    assets: ASSETS.map(a => ({ ...a, present: !!have[a.path], storedSize: have[a.path]?.size || 0 })),
    extra: Object.keys(have).filter(k => !ASSETS.some(a => a.path === k)).map(k => ({ path: k, size: have[k].size })),
  };
}

async function importFromDrive(env, id) {
  const a = ASSETS.find(x => x.id === id);
  if (!a) return j({ error: "That file is not in LUCI's 3D manifest." }, 404);
  const urls = [];
  if (env.GOOGLE_API_KEY) urls.push(`https://www.googleapis.com/drive/v3/files/${id}?alt=media&key=${encodeURIComponent(env.GOOGLE_API_KEY)}`);
  urls.push(`https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`);
  let lastErr = "";
  for (const u of urls) {
    try {
      const r = await fetch(u, { redirect: "follow" });
      const type = r.headers.get("content-type") || "";
      if (!r.ok) { lastErr = "Drive answered HTTP " + r.status; continue; }
      if (/text\/html/i.test(type)) { lastErr = "Drive returned a sign-in page, so the file is not shared by link"; continue; }
      const body = await r.arrayBuffer();
      if (body.byteLength < 64) { lastErr = "Drive returned an empty file"; continue; }
      await env.FILES.put(R2_PREFIX + a.path, body, { httpMetadata: { contentType: mimeFor(a.path) }, customMetadata: { driveId: id } });
      return j({ ok: true, path: a.path, size: body.byteLength });
    } catch (e) { lastErr = String(e?.message || e); }
  }
  return j({ error: lastErr + ". Share the Drive folder as 'Anyone with the link' (or set GOOGLE_API_KEY), or upload the file manually." }, 502);
}

// ---------- CEO tasks ----------
const tasksReady = new WeakSet(); // per account database
async function ensureTasks(env) {
  if (tasksReady.has(env.DB)) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS luci_ceo_tasks(
    id TEXT PRIMARY KEY, text TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'auto', status TEXT NOT NULL,
    handled_by TEXT, luci_reply TEXT, office_brief TEXT, office_reply TEXT, expect TEXT,
    outputs TEXT NOT NULL DEFAULT '[]', office_seen TEXT NOT NULL DEFAULT '[]', error TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, delegated_at TEXT, attachments TEXT NOT NULL DEFAULT '[]')`).run();
  try { await env.DB.prepare("ALTER TABLE luci_ceo_tasks ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'").run(); } catch {}
  tasksReady.add(env.DB);
}
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };
function rowOut(r) {
  return { id: r.id, text: r.text, attachments: parse(r.attachments, []), mode: r.mode, status: r.status, handledBy: r.handled_by, luciReply: r.luci_reply, officeBrief: r.office_brief, officeReply: r.office_reply, expect: r.expect, outputs: parse(r.outputs, []), error: r.error, createdAt: r.created_at, updatedAt: r.updated_at, delegatedAt: r.delegated_at };
}
async function setTask(env, id, fields) {
  const keys = Object.keys(fields);
  await env.DB.prepare(`UPDATE luci_ceo_tasks SET ${keys.map(k => k + "=?").join(",")},updated_at=? WHERE id=?`).bind(...keys.map(k => fields[k]), now(), id).run();
}
async function getTask(env, id) { return await env.DB.prepare("SELECT * FROM luci_ceo_tasks WHERE id=?").bind(id).first(); }
async function logChat(env, sender, text, attachments = []) {
  try { await env.DB.prepare("INSERT INTO luci_messages (id,sender,recipient,text,attachments,created_at) VALUES (?,?,?,?,?,?)").bind(crypto.randomUUID(), sender, "secretary", clip(text, 32000), JSON.stringify(attachments), now()).run(); } catch {}
}

// Work Luci should pass to the office: it needs the office's tools, accounts or specialists.
const OFFICE_WORK = /\b(post|publish|facebook|fb page|tiktok|caption|schedule a post|image|picture|photo|poster|thumbnail|logo|video|reel|clip|animation|voice ?over|audio|podcast|document|docx|word file|spreadsheet|excel|xlsx|workbook|presentation|slides|pptx|pdf|report|invoice|call\b|phone|sms|website|webpage|web page|web app|landing page|source code|software|program|script|zip|archive|market research|product listing)\b/i;

function guessExpect(text) {
  if (/\b(post|caption|facebook|tiktok|publish)\b/i.test(text)) return "post";
  if (/\b(video|reel|clip|animation)\b/i.test(text)) return "video";
  if (/\b(image|picture|photo|poster|thumbnail|logo)\b/i.test(text)) return "image";
  if (/\b(audio|voice ?over|podcast)\b/i.test(text)) return "audio";
  if (/\b(document|docx|spreadsheet|excel|xlsx|presentation|slides|pptx|pdf|report|invoice|website|webpage|web page|web app|source code|software|program|script|zip|archive)\b/i.test(text)) return "file";
  return "text";
}

const TRIAGE = `You are Luci, the user's daily companion and personal assistant. You were the previous CEO of OFFIC8. You don't work there or run its office anymore, so never call yourself its CEO or talk as part of its team. The owner gives you a task.
Decide who does it:
- "self": you can fully finish it in words right now (conversation, answers, advice, planning, short drafts, summaries).
- "office": it needs the OFFIC8 office team's tools, accounts or specialists (creating or publishing social-media posts, images, videos, audio, documents, spreadsheets, presentations, reports, phone calls, Facebook Pages, research that produces files).
Reply with ONLY one JSON object, no code fence:
{"decision":"self"|"office","reply":"what you say to the owner now (if self: the complete answer; if office: one or two sentences saying you are handing it to the team)","brief":"if office: a complete, specific instruction for the OFFIC8 Secretary, including every detail the owner gave","expect":"post|video|image|audio|file|text"}`;

function parseTriage(raw) {
  const s = String(raw || "");
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const d = JSON.parse(m[0]);
    if (d.decision !== "self" && d.decision !== "office") return null;
    return { decision: d.decision, reply: clip(d.reply, 12000), brief: clip(d.brief, 8000), expect: ["post", "video", "image", "audio", "file", "text"].includes(d.expect) ? d.expect : "" };
  } catch { return null; }
}

function kindOf(a) {
  const mime = String(a.mime || a.type || "").toLowerCase(), name = String(a.name || a.caption || a.url || "").toLowerCase();
  if (a.kind && ["image", "video", "audio"].includes(a.kind)) return a.kind;
  if (/^image\//.test(mime) || /\.(png|jpe?g|webp|gif|avif)(\?|$)/.test(name)) return "image";
  if (/^video\//.test(mime) || /\.(mp4|webm|mov|m4v)(\?|$)/.test(name)) return "video";
  if (/^audio\//.test(mime) || /\.(mp3|wav|ogg|m4a|aac|flac)(\?|$)/.test(name)) return "audio";
  if (/pdf/.test(mime) || /\.pdf(\?|$)/.test(name)) return "pdf";
  if (/^text\/|json|csv|markdown/.test(mime) || /\.(txt|md|csv|json|html?)(\?|$)/.test(name)) return "text";
  return "file";
}

// Keep a copy of each office file in LUCI's R2: office links are signed and expire.
async function keepCopy(env, taskId, a, origin) {
  const src = String(a.url || "");
  if (!src || !env.FILES) return src;
  try {
    const abs = new URL(src, env.OFFICE_ORIGIN || "https://office.invalid");
    const req = new Request(abs.toString());
    const r = env.OFFICE && abs.hostname.startsWith("offic8.") ? await env.OFFICE.fetch(req) : await fetch(req);
    if (!r.ok) return abs.toString();
    const name = clip(String(a.name || a.caption || abs.pathname.split("/").pop() || "output").replace(/[^\p{L}\p{N} ._-]/gu, "_"), 120) || "output";
    const key = `luci/outputs/${taskId}/${name}`;
    // Stream large office deliverables into R2; do not buffer them or fall back to expiring office URLs.
    await env.FILES.put(key, r.body, { httpMetadata: { contentType: r.headers.get("content-type") || a.mime || "application/octet-stream" }, customMetadata: { originalName: name, task: taskId } });
    return "/files/" + key.split("/").map(encodeURIComponent).join("/");
  } catch { return src; }
}

async function outputsFrom(env, taskId, expect, replyText, attachments, source) {
  const at = now(), out = [], media = [];
  for (const a of Array.isArray(attachments) ? attachments : []) {
    const kind = kindOf(a);
    const url = await keepCopy(env, taskId, a);
    const item = { id: crypto.randomUUID(), type: kind, title: clip(a.name || a.caption || kind, 140), url, mime: a.mime || "", size: a.size || 0, source, at };
    if (kind === "image" || kind === "video") media.push(item);
    out.push(item);
  }
  const text = String(replyText || "").trim();
  if (expect === "post" && (text || media.length)) {
    out.unshift({ id: crypto.randomUUID(), type: "post", title: "Social post", text, media: media.map(m => ({ type: m.type, url: m.url })), source, at });
  } else if (text && !out.length) {
    out.push({ id: crypto.randomUUID(), type: "text", title: source === "luci" ? "Luci's answer" : "OFFIC8 report", text, source, at });
  }
  return out;
}

// Attached files: exact facts for spreadsheets, text for text files (for Luci's own answer).
async function attachmentContext(env, files) {
  let out = "";
  for (const f of files) {
    const obj = await env.FILES.get(f.key); if (!obj) continue;
    try {
      if (isSheet(f.name, f.type)) out += "\n\n" + await sheetFacts(new Uint8Array(await obj.arrayBuffer()), f.name, 14000);
      else if (/^text\/|json|csv|xml|markdown/.test(f.type) || /\.(txt|md|json|xml|html?)$/i.test(f.name)) out += "\n\n--- FILE: " + f.name + " ---\n" + (await obj.text()).slice(0, 12000);
      else out += "\n\n[Attached: " + f.name + " (" + (f.type || "file") + "), not readable here; the office can read Word, PDF, PowerPoint and images.]";
    } catch (e) { out += "\n\n[Could not read " + f.name + ": " + clip(e.message || e, 160) + "]"; }
  }
  return out ? "\n\nATTACHED FILES:" + out : "";
}
// Copy LUCI's attachments into the office (its app upload), so office tools can use them.
async function uploadToOffice(env, origin, auth, files) {
  const ids = [];
  const officeCall = async (path, method, body, headers = {}) => {
    const req = new Request(origin + "/api/office-link/app/" + path, {
      method, headers: { authorization: auth, ...(body instanceof ReadableStream ? { "content-type": "application/octet-stream" } : { "content-type": "application/json" }), ...headers },
      body: body == null ? undefined : body
    });
    const r = await officeLinkRoute(req, env, new URL(req.url));
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Error(d.error || "OFFIC8 upload failed (HTTP " + r.status + ").");
    return d;
  };
  for (const f of files) {
    const head = await env.FILES.head(f.key); if (!head) continue;
    const init = await officeCall("upload/start", "POST", JSON.stringify({ name: f.name, type: f.type || "application/octet-stream", size: head.size }));
    const partSize = Math.max(5 * 1024 * 1024, Number(init.partSize) || 50 * 1024 * 1024);
    const parts = [];
    try {
      for (let offset = 0, partNumber = 1; offset < head.size; offset += partSize, partNumber++) {
        const length = Math.min(partSize, head.size - offset);
        const obj = await env.FILES.get(f.key, { range: { offset, length } });
        if (!obj) throw Error("Could not read part " + partNumber + " of " + f.name + " from LUCI storage.");
        const part = await officeCall("upload/part?id=" + encodeURIComponent(init.id) + "&uploadId=" + encodeURIComponent(init.uploadId) + "&n=" + partNumber, "PUT", obj.body);
        parts.push({ partNumber, etag: part.etag });
      }
      const done = await officeCall("upload/complete", "POST", JSON.stringify({ id: init.id, uploadId: init.uploadId, parts }));
      if (!done.file?.id) throw Error("OFFIC8 did not confirm the completed upload of " + f.name + ".");
      ids.push(done.file.id);
    } catch (e) {
      await officeCall("upload/abort", "POST", JSON.stringify({ id: init.id, uploadId: init.uploadId })).catch(() => {});
      throw Error("Couldn't send " + f.name + " to the office: " + (e.message || e));
    }
  }
  return ids;
}
// What to ask the office's spreadsheet tools for, from the owner's words.
function sheetToolHint(text, files) {
  const sheets = files.filter(f => isSheet(f.name, f.type)); if (!sheets.length) return "";
  const t = String(text).toLowerCase(), word = /\b(word|docx)\b/.test(t);
  if (sheets.length >= 2 && /chang|compar|differ|new rows|removed|vs\.?|versus|last month/.test(t)) return " Use compare_workbooks on the two files (old first, then new).";
  if (/merge|combine|consolidat|join/.test(t)) return " Use consolidate_workbooks with every attached workbook.";
  if (/clean|duplicate|dedup|sort|remove|delete row|fix|tidy|spaces|blank/.test(t)) return " Use check_workbook and/or edit_workbook and return the new .xlsx.";
  if (/report|summary|summar|chart|graph|breakdown|analy/.test(t)) return " Use make_workbook_report" + (word ? " with format docx (Word)" : "") + " so every number is calculated exactly.";
  return "";
}

// Says a file is attached / here's the file.
const CLAIMS_FILE = /\b(attached|attaching|i'?ve (?:attached|included)|(?:here(?:'s| is| are)|see) (?:the |your )?(?:attached |full |complete )?(?:file|document|doc|image|picture|photo|video|presentation|deck|spreadsheet|workbook|report|pdf))\b/i;
const FILE_KINDS = new Set(["image", "video", "audio", "file"]);
const agentLabel = a => String(a || "team").replace(/^./, c => c.toUpperCase());

// Fix 1: Luci makes images herself with LUCI's own image tool (Gemini), before asking the office.
async function luciImage(env, origin, ctx, primaryReply, text) {
  const target = new URL("/api/tools/dispatch", origin);
  const prompt = String(text).replace(/^\s*(can|could|would) you (please )?(make|create|generate|draw)( me)? (an? )?(image|picture|photo|drawing)( of)?\s*/i, "").trim() || text;
  const req = new Request(target, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tool: "image.generate", args: { prompt } }) });
  const r = await platformRoute(req, env, target, ctx, primaryReply, true);
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error || !d.url) throw Error(d.error || ("image tool HTTP " + r.status));
  return d;
}

// Fix 3: the specialists' full results (the office returns them with each reply).
function taskResults(tasks, at) {
  return (Array.isArray(tasks) ? tasks : []).filter(t => t && t.status === "completed" && String(t.result || "").trim())
    .map(t => ({ id: crypto.randomUUID(), type: "text", title: agentLabel(t.agent_id) + " · " + clip(t.title || "Task", 110), text: clip(String(t.result).trim(), 20000), source: "office", at }));
}
const stillRunning = tasks => (Array.isArray(tasks) ? tasks : []).some(t => t && ["queued", "in_progress", "running", "pending"].includes(String(t.status || "")));

async function callOffice(env, origin, auth, path, init = {}) {
  const req = new Request(origin + "/api/office-link/app/" + path, { ...init, headers: { authorization: auth, "content-type": "application/json", ...(init.headers || {}) } });
  const r = await officeLinkRoute(req, env, new URL(req.url));
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(Error(d.error || ("The office answered HTTP " + r.status)), { status: r.status });
  return d;
}


function zipStore(entries) {
  const enc=new TextEncoder(),locals=[],centrals=[],table=new Uint32Array(256);
  for(let n=0;n<256;n++){let x=n;for(let k=0;k<8;k++)x=(x&1)?(0xedb88320^(x>>>1)):(x>>>1);table[n]=x>>>0;}
  const crc=b=>{let x=0xffffffff;for(const v of b)x=table[(x^v)&255]^(x>>>8);return (x^0xffffffff)>>>0;};
  const u16=(a,n)=>a.push(n&255,(n>>>8)&255),u32=(a,n)=>a.push(n&255,(n>>>8)&255,(n>>>16)&255,(n>>>24)&255);
  const join=parts=>{const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const p of parts){out.set(p,at);at+=p.length;}return out;};
  const d=new Date(),tm=(d.getHours()<<11)|(d.getMinutes()<<5)|Math.floor(d.getSeconds()/2),dt=((Math.max(1980,d.getFullYear())-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate();
  let offset=0;
  for(const e of entries){const name=enc.encode(e.name),data=e.bytes,check=crc(data),lh=[];
    u32(lh,0x04034b50);u16(lh,20);u16(lh,0x0800);u16(lh,0);u16(lh,tm);u16(lh,dt);u32(lh,check);u32(lh,data.length);u32(lh,data.length);u16(lh,name.length);u16(lh,0);
    const l=new Uint8Array(lh);l.set(lh);locals.push(l,name,data);
    const ch=[];u32(ch,0x02014b50);u16(ch,20);u16(ch,20);u16(ch,0x0800);u16(ch,0);u16(ch,tm);u16(ch,dt);u32(ch,check);u32(ch,data.length);u32(ch,data.length);u16(ch,name.length);u16(ch,0);u16(ch,0);u16(ch,0);u16(ch,0);u32(ch,0);u32(ch,offset);
    const cb=new Uint8Array(ch);cb.set(ch);centrals.push(cb,name);offset+=30+name.length+data.length;
  }
  const cd=join(centrals),end=[];u32(end,0x06054b50);u16(end,0);u16(end,0);u16(end,entries.length);u16(end,entries.length);u32(end,cd.length);u32(end,offset);u16(end,0);
  const eb=new Uint8Array(end);eb.set(end);return join([...locals,cd,eb]);
}
async function luciDeveloperFallback(env,taskId,taskText,officeError,primaryReply){
  const prompt="You are LUCI's independent Developer. OFFIC8 could not complete this task, so take over. Produce actual deliverable files, not a plan or a claim of completion. Return ONLY valid JSON: {\"files\":[{\"name\":\"relative/path.ext\",\"mime\":\"MIME type\",\"content\":\"complete UTF-8 file content\"}],\"report\":\"brief truthful test report\"}. Include every required file. Paths must be relative and must not contain ../. If unable, return {\"files\":[],\"report\":\"exact limitation\"}.\nUSER TASK:\n"+taskText+"\nOFFIC8 FAILURE:\n"+officeError;
  const result=await primaryReply(env,prompt,[],"developer"),raw=String(result?.reply||"").trim(),match=raw.match(/\{[\s\S]*\}/);
  let data=null;try{if(match)data=JSON.parse(match[0]);}catch{}
  const entries=[],outputs=[];let total=0;
  for(const f of (Array.isArray(data?.files)?data.files:[]).slice(0,30)){
    const name=String(f?.name||"").replace(/\\/g,"/").replace(/^\/+/,"");
    if(!name||name.split("/").some(p=>!p||p==="."||p==="..")||typeof f.content!=="string")continue;
    const bytes=new TextEncoder().encode(f.content);total+=bytes.length;if(total>20*1024*1024)throw Error("LUCI fallback exceeded the 20 MB packaging safety limit.");
    entries.push({name,bytes,mime:String(f.mime||"application/octet-stream")});
  }
  const report=String(data?.report||(!data?raw:"No files were returned by LUCI's Developer fallback.")).slice(0,12000);
  if(entries.length&&env.FILES){
    const base="luci/outputs/"+taskId+"/luci-fallback/";
    for(const e of entries){const key=base+e.name;await env.FILES.put(key,e.bytes,{httpMetadata:{contentType:e.mime},customMetadata:{originalName:e.name,task:taskId,source:"luci-fallback"}});
      outputs.push({id:crypto.randomUUID(),type:kindOf({name:e.name,mime:e.mime}),title:e.name,url:"/files/"+key.split("/").map(encodeURIComponent).join("/"),mime:e.mime,size:e.bytes.length,source:"luci",at:now()});}
    const zip=zipStore(entries),zipName="LUCI-Fallback-"+taskId.slice(0,8)+".zip",zipKey="luci/outputs/"+taskId+"/"+zipName;
    await env.FILES.put(zipKey,zip,{httpMetadata:{contentType:"application/zip"},customMetadata:{originalName:zipName,task:taskId,source:"luci-fallback"}});
    outputs.unshift({id:crypto.randomUUID(),type:"file",title:zipName,url:"/files/"+zipKey.split("/").map(encodeURIComponent).join("/"),mime:"application/zip",size:zip.length,source:"luci",at:now()});
  }else if(report&&env.FILES){
    const name="LUCI-Fallback-Report-"+taskId.slice(0,8)+".md",key="luci/outputs/"+taskId+"/"+name;
    const body="# LUCI fallback report\n\n**Task:** "+taskText+"\n\n**OFFIC8 result:** "+officeError+"\n\n## LUCI's result\n\n"+report+"\n";
    await env.FILES.put(key,body,{httpMetadata:{contentType:"text/markdown"},customMetadata:{originalName:name,task:taskId,source:"luci-fallback"}});
    outputs.push({id:crypto.randomUUID(),type:"text",title:name,url:"/files/"+key.split("/").map(encodeURIComponent).join("/"),mime:"text/markdown",size:body.length,source:"luci",at:now()});
  }
  return {outputs,report,hasFiles:entries.length>0&&!!env.FILES};
}

async function runTask(req, env, url, id, primaryReply, ctx) {
  const row = await getTask(env, id);
  if (!row) return j({ error: "No such task." }, 404);
  if (!["queued", "failed"].includes(row.status)) return j(rowOut(row));
  const auth = req.headers.get("authorization") || "";
  await setTask(env, id, { status: "thinking", error: null });

  // 1. Luci decides.
  const files = parse(row.attachments, []);
  const facts = files.length ? await attachmentContext(env, files) : "";
  let t = null;
  if (row.mode !== "office") {
    const r = await primaryReply(env, TRIAGE + (files.length ? "\nFiles are attached. Answer questions about the data yourself (decision self) from the exact figures given; send to the office only for new files: reports (PDF/Word), charts, edited or merged spreadsheets, comparisons of two files." : "") + "\n\nOWNER'S TASK:\n" + row.text + facts, []);
    t = parseTriage(r?.reply);
    if (!t && r?.reply && row.mode === "self") t = { decision: "self", reply: r.reply, brief: "", expect: "text" };
  }
  // A clear request to build a deliverable must not be downgraded to a chat answer by triage.
  const explicitBuild = /\\b(create|build|make|develop|design|generate|produce|prepare|write|code|implement)\\b/i.test(row.text);
  if (row.mode === "auto" && explicitBuild && OFFICE_WORK.test(row.text)) {
    t = { decision: "office", reply: "This is a build task. I'm assigning it to the OFFIC8 team now.", brief: t?.brief || row.text, expect: guessExpect(row.text) };
  }
  if (row.mode === "self" && t) t.decision = "self";
  if (row.mode === "office" || !t) {
    const toOffice = row.mode === "office" || OFFICE_WORK.test(row.text);
    t = toOffice
      ? { decision: "office", reply: t?.reply || "This needs the team. I'm handing it to OFFIC8 now.", brief: t?.brief || row.text, expect: t?.expect || guessExpect(row.text) }
      : { decision: "self", reply: "", brief: "", expect: "text" };
    if (t.decision === "self" && !t.reply) {
      await setTask(env, id, { status: "failed", handled_by: "luci", error: "None of Luci's AI providers answered. Check API & Models." });
      return j(rowOut(await getTask(env, id)));
    }
  }
  const expect = t.expect || guessExpect(row.text);

  let imageNote = "";
  if (expect === "image" && row.mode !== "office" && !files.length) {
    await setTask(env, id, { status: "thinking", handled_by: "luci", expect });
    try {
      const img = await luciImage(env, url.origin, ctx, primaryReply, row.text);
      const at = now(), say = "Here's your image. I made it myself.";
      const outputs = [{ id: crypto.randomUUID(), type: "image", title: clip(img.key.split("/").pop(), 140), url: img.url, mime: img.mime || "image/png", source: "luci", at }];
      await setTask(env, id, { status: "done", handled_by: "luci", luci_reply: say, outputs: JSON.stringify(outputs) });
      await logChat(env, "luci", say, [{ name: outputs[0].title, url: img.url, type: outputs[0].mime }]);
      return j(rowOut(await getTask(env, id)));
    } catch (e) {
      imageNote = "My own image tool couldn't make it (" + clip(e.message || e, 160) + "), so I'm asking the office.";
      t.decision = "office"; t.brief = t.brief || row.text;
    }
  }

  if (t.decision === "self") {
    const outputs = await outputsFrom(env, id, expect === "post" ? "post" : "text", t.reply, [], "luci");
    await setTask(env, id, { status: "done", handled_by: "luci", luci_reply: t.reply, expect, outputs: JSON.stringify(outputs) });
    await logChat(env, "luci", t.reply);
    return j(rowOut(await getTask(env, id)));
  }

  // 2. Hand it to OFFIC8.
  if (imageNote) t.reply = imageNote;
  await setTask(env, id, { status: "delegated", handled_by: "office", luci_reply: t.reply, office_brief: t.brief || row.text, expect, delegated_at: now() });
  await logChat(env, "luci", t.reply + "\n\n[Handed to OFFIC8]");
  try {
    const fileIds = files.length ? await uploadToOffice(env, url.origin, auth, files) : [];
    const brief = (t.brief || row.text) + (files.length ? "\n\nAttached: " + files.map(f => f.name).join(", ") + "." + sheetToolHint(row.text, files) : "") + "\n\n(From Luci, CEO. Return the finished deliverable" + (expect === "post" ? ": the post text and its image or video, ready to publish. Do not publish until the owner approves." : ".") + ")";
    const d = await callOffice(env, url.origin, auth, "chat", { method: "POST", body: JSON.stringify({ text: brief, file_ids: fileIds }) });
    let outputs = await outputsFrom(env, id, expect, d.reply, d.attachments, "office");
    outputs = outputs.concat(taskResults(d.tasks, now()));
    let officeReply = String(d.reply || ""), fallbackTookOver = false;
    // Fix 2: the office said "attached" (or this needed a file) but no file came. Ask once, then say so plainly.
    const gotFile = outputs.some(o => o.type !== "text" && o.type !== "post") || outputs.some(o => o.type === "post" && (o.media || []).length);
    const needsFile = FILE_KINDS.has(expect) || (expect === "post" && /image|photo|picture|video/i.test(row.text));
    if (!gotFile && (CLAIMS_FILE.test(officeReply) || needsFile) && !/no file was actually attached/i.test(officeReply)) {
      try {
        const again = await callOffice(env, url.origin, auth, "chat", { method: "POST", body: JSON.stringify({ text: "(From Luci, CEO.) Your last reply had no file attached. Send the actual file now as an attachment. If no file was made, say so plainly and say why." }) });
        const more = await outputsFrom(env, id, expect, again.reply, again.attachments, "office");
        outputs = outputs.concat(more.filter(o => o.type !== "text"), taskResults(again.tasks, now()));
        if (!more.some(o => o.type !== "text")) officeReply += "\n\n" + String(again.reply || "").trim();
      } catch {}
    }
    if (needsFile && !outputs.some(o => o.type !== "text" && o.type !== "post")) {
      const fallback = await luciDeveloperFallback(env,id,row.text,"OFFIC8 returned no actual deliverable attachment.",primaryReply);
      if (fallback.outputs.length) {
        outputs = fallback.outputs;
        fallbackTookOver = true;
        officeReply = "OFFIC8 did not return the required file. LUCI's independent Developer fallback took over. " + fallback.report;
      }
    }
    if (!outputs.some(o => o.type !== "text" && o.type !== "post") && (CLAIMS_FILE.test(officeReply) || needsFile)) {
      const warn = "⚠️ OFFIC8 said it would send a file, but no file came through." + (outputs.some(o => o.source === "office" && o.title.includes("·")) ? " The team's written work is in the Output tab." : "");
      outputs.unshift({ id: crypto.randomUUID(), type: "text", title: "No file came through", text: warn + "\n\nOFFIC8's reply:\n" + officeReply, source: "office", at: now() });
      officeReply = warn + "\n\n" + officeReply;
    }
    const pending = stillRunning(d.tasks);
    const msgs = await callOffice(env, url.origin, auth, "messages?limit=6").catch(() => []);
    const seen = (Array.isArray(msgs) ? msgs : []).map(m => m.id);
    await setTask(env, id, { status: pending && !fallbackTookOver && !outputs.some(o => o.type !== "text") ? "office-working" : "done", handled_by: fallbackTookOver ? "luci" : row.handled_by, luci_reply: fallbackTookOver ? "OFFIC8 did not return the requested file, so I took over and prepared a fallback deliverable." : row.luci_reply, office_reply: clip(officeReply, 32000), outputs: JSON.stringify(outputs), office_seen: JSON.stringify(seen) });
    await logChat(env, "luci", "OFFIC8 delivered: " + clip(officeReply, 4000), outputs.filter(o => o.url).map(o => ({ name: o.title, url: o.url, type: o.mime })));
  } catch (e) {
    const officeError=clip(e.message || e,600);
    try {
      const fallback=await luciDeveloperFallback(env,id,row.text,officeError,primaryReply);
      const say=fallback.hasFiles
        ? "OFFIC8 couldn't complete the task, so I took over. I created and packaged fallback deliverables; please review the files in Outputs."
        : "OFFIC8 couldn't complete the task. I attempted it with my own Developer fallback, but could not produce verified project files. My report is in Outputs where storage is available.";
      const outputs=fallback.outputs;
      if(!outputs.length&&fallback.report)outputs.push({id:crypto.randomUUID(),type:"text",title:"LUCI fallback report",text:fallback.report,source:"luci",at:now()});
      await setTask(env,id,{status:"done",handled_by:"luci",luci_reply:say,office_reply:"OFFIC8 handoff failed: "+officeError,outputs:JSON.stringify(outputs),error:null});
      await logChat(env,"luci",say,outputs.filter(o=>o.url).map(o=>({name:o.title,url:o.url,type:o.mime})));
    } catch (fallbackError) {
      await setTask(env,id,{status:"failed",handled_by:"luci",error:"OFFIC8 failed: "+officeError+" | LUCI fallback failed: "+clip(fallbackError.message||fallbackError,500)});
    }
  }
  return j(rowOut(await getTask(env, id)));
}

async function refreshTask(req, env, url, id) {
  const row = await getTask(env, id);
  if (!row) return j({ error: "No such task." }, 404);
  if (row.handled_by !== "office" || !row.delegated_at) return j(rowOut(row));
  const auth = req.headers.get("authorization") || "";
  const msgs = await callOffice(env, url.origin, auth, "messages?limit=40");
  const seen = new Set(parse(row.office_seen, []));
  const fresh = (Array.isArray(msgs) ? msgs : []).filter(m => !m.mine && !seen.has(m.id) && m.at > row.delegated_at);
  if (!fresh.length) return j(rowOut(row));
  let outputs = parse(row.outputs, []);
  for (const m of fresh) {
    seen.add(m.id);
    outputs = outputs.concat(await outputsFrom(env, id, row.expect, m.text, m.attachments, "office"));
  }
  const delivered = outputs.some(o => o.type !== "text");
  await setTask(env, id, { outputs: JSON.stringify(outputs), office_seen: JSON.stringify([...seen]), status: delivered ? "done" : row.status });
  return j(rowOut(await getTask(env, id)));
}

// ---------- entry points ----------
const TERMS_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LUCI · Terms of Service</title>
<style>body{margin:0;background:#0b0b0d;color:#e8e7ec;font:15px/1.7 system-ui,Segoe UI,Arial,sans-serif}main{max-width:720px;margin:0 auto;padding:40px 22px}h1{font-size:24px;margin:0 0 4px}h2{font-size:16px;margin:26px 0 6px;color:#ff6b7d}small{color:#9a99a3}a{color:#ff8b98}</style></head><body><main>
<h1>LUCI · Terms of Service</h1><small>Draft for LUCI Buyer Edition. The operator must review and publish final terms before selling.</small>
<p>LUCI is a personal assistant service. You get an account by invite, and you sign in with your own name and PIN.</p>
<h2>Your AI keys</h2>
<p>LUCI runs her chat, voice and pictures with the AI keys you add (for example Groq, Gemini or OpenAI). You pay those providers for your own use under their terms. You can delete your keys at any time.</p>
<h2>Fair use</h2>
<p>Don't use LUCI for anything illegal, to harm others, or to break your AI providers' rules. Accounts that do can be paused.</p>
<h2>Contact</h2>
<p>{{CONTACT}}</p>
</main></body></html>`;
const PRIVACY_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LUCI · Privacy Policy</title>
<style>body{margin:0;background:#0b0b0d;color:#e8e7ec;font:15px/1.7 system-ui,Segoe UI,Arial,sans-serif}main{max-width:720px;margin:0 auto;padding:40px 22px}h1{font-size:24px;margin:0 0 4px}h2{font-size:16px;margin:26px 0 6px;color:#ff6b7d}small{color:#9a99a3}a{color:#ff8b98}</style></head><body><main>
<h1>LUCI · Privacy Policy</h1><small>Draft for LUCI Buyer Edition. The operator must review and publish a final policy before selling.</small>
<h2>What LUCI keeps</h2>
<p>Your account name, a scrambled copy of your PIN (never the PIN itself), your chats, alarms, reminders, to-dos and notes, and the files you send her. Each account's data is kept apart from every other account's.</p>
<h2>Your AI keys</h2>
<p>Keys you add are stored encrypted and are never shown back, not even to you. They are used only to run LUCI for your own account. You can delete them at any time.</p>
<h2>Who sees your data</h2>
<p>Your messages are sent to the AI providers whose keys you added, so they can answer. LUCI does not sell your data or use it for advertising.</p>
<h2>Deleting your data</h2>
<p>You can ask for your account to be deleted. That removes your chats, files, settings and keys.</p>
<h2>Contact</h2>
<p>{{CONTACT}}</p>
</main></body></html>`;
export function luci3dPage(req, env, url) {
  const html = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
  // "/" is LUCI's face: chat, character and live activity. The old open-world room stays at /world.
  if (url.pathname === "/" || url.pathname === "/index.html") return new Response(LUCI_FACE_HTML, { headers: html });
  if (url.pathname === "/privacy") return new Response(PRIVACY_HTML.replace("{{CONTACT}}",String(env.LUCI_CONTACT_EMAIL||"Ask the person who invited you.")), { headers: { ...html, "cache-control": "public, max-age=3600" } });
  // Site-ownership files (TikTok URL prefix verification etc.): any /tiktok*.txt returns the TIKTOK_SITE_VERIFICATION secret.
  if (/^\/tiktok[\w-]*\.txt$/i.test(url.pathname) && env.TIKTOK_SITE_VERIFICATION) return new Response((v => v.includes("=") ? v : "tiktok-developers-site-verification=" + v)(String(env.TIKTOK_SITE_VERIFICATION).trim()), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  if (url.pathname === "/terms") return new Response(TERMS_HTML.replace("{{CONTACT}}",String(env.LUCI_CONTACT_EMAIL||"Ask the person who invited you.")), { headers: { ...html, "cache-control": "public, max-age=3600" } });
  if (url.pathname === "/world" || url.pathname === "/3d" || url.pathname === "/3d/") return new Response(LUCI_3D_HTML, { headers: html });
  if (url.pathname === "/3d/manifest") return (async () => {
    // What's in R2 under luci/3d/ (paths, sizes, upload times): the page uses it to pick the body and background
    // and to notice replaced animations. 3D files are public anyway; nothing else is listed.
    const files = [];
    if (env.FILES) { let cursor; do { const r = await env.FILES.list({ prefix: R2_PREFIX, cursor, limit: 1000 }); for (const o of r.objects) files.push({ path: o.key.slice(R2_PREFIX.length), size: o.size, t: new Date(o.uploaded).getTime() }); cursor = r.truncated ? r.cursor : undefined; } while (cursor); }
    // Character folders live in offic8-luci-files, not the legacy shared 3D bucket.
    if (env.LEGACY_FILES) { let cursor; do { const r = await env.LEGACY_FILES.list({ prefix: "character/", cursor, limit: 1000 }); for (const o of r.objects) files.push({ path: o.key, size: o.size, t: new Date(o.uploaded).getTime() }); cursor = r.truncated ? r.cursor : undefined; } while (cursor); }
    return new Response(JSON.stringify({ base: BASE_MODEL, clipPack: CLIP_PACK, files: files.filter(f => /^(anim|character|background|room|chars|2d)\/|^clips\.json$/.test(f.path)) }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  })();
  const m = url.pathname.match(/^\/3d\/assets\/(.+)$/);
  if (m && (req.method === "GET" || req.method === "HEAD")) {
    const p = safePath(m[1]);
    return p ? serveAsset(req, env, p) : new Response("Bad path", { status: 400 });
  }
  return null;
}

export async function luciCeoRoute(req, env, url, ctx, primaryReply) {
  const p = url.pathname, m = req.method;
  if (p === "/api/3d/assets" && m === "GET") return j(await listAssets(env));
  const up = p.match(/^\/api\/3d\/assets\/(.+)$/);
  if (up && (m === "PUT" || m === "DELETE")) {
    if (!(await authorized(req, env))) return denied(env);
    const path = safePath(up[1]);
    if (!path) return j({ error: "That file name is not allowed." }, 400);
    const characterAsset = path.startsWith("character/");
    const bucket = characterAsset ? env.LEGACY_FILES : env.FILES;
    if (!bucket) return j({ error: characterAsset ? "LEGACY_FILES bucket binding missing." : "FILES bucket binding missing." }, 503);
    const key = characterAsset ? path : R2_PREFIX + path;
    if (m === "DELETE") { await bucket.delete(key); return j({ ok: true }); }
    const body = await req.arrayBuffer();
    if (!body.byteLength) return j({ error: "Empty file." }, 400);
    await bucket.put(key, body, { httpMetadata: { contentType: req.headers.get("content-type") || mimeFor(path) } });
    return j({ ok: true, path, size: body.byteLength });
  }
  if (p === "/api/3d/import-drive" && m === "POST") {
    if (!(await authorized(req, env))) return denied(env);
    const b = await req.json().catch(() => ({}));
    return importFromDrive(env, String(b.id || ""));
  }
  if (!p.startsWith("/api/ceo/")) return null;
  if (!(await authorized(req, env))) return denied(env);
  await ensureTasks(env);
  if (p === "/api/ceo/files/clear" && m === "POST") {
    // Delete every LUCI file: the dedicated LUCI bucket in full, plus LUCI-owned keys
    // in the shared OFFIC8 bucket. Never touch unrelated OFFIC8 objects.
    const deleteAll = async (bucket, prefix = "") => {
      if (!bucket) return 0;
      let cursor, count = 0;
      do {
        const page = await bucket.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
        const keys = (page.objects || []).map(o => o.key).filter(Boolean);
        if (keys.length) {
          await bucket.delete(keys);
          count += keys.length;
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      return count;
    };
    let deleted = 0;
    deleted += await deleteAll(env.FILES, "luci/");
    // LEGACY_FILES is the dedicated offic8-luci-files bucket; all of its contents are LUCI files.
    deleted += await deleteAll(env.LEGACY_FILES);
    // Remove file references from task/chat metadata while retaining the actual chat text.
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS luci_messages (id TEXT PRIMARY KEY,sender TEXT NOT NULL,recipient TEXT,text TEXT NOT NULL,attachments TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL)").run();
    await env.DB.prepare("UPDATE luci_ceo_tasks SET outputs='[]',attachments='[]',updated_at=?").bind(now()).run();
    await env.DB.prepare("UPDATE luci_messages SET attachments='[]'").run();
    const metadataWarnings = [];
    if (env.DB) {
      await env.DB.prepare("DELETE FROM luci_character_references").run().catch(e => metadataWarnings.push("legacy reference registry: " + String(e.message || e)));
    }
    if (env.KNOWLEDGE_DB) {
      await env.KNOWLEDGE_DB.prepare("DELETE FROM luci_reference_assets").run().catch(e => metadataWarnings.push("reference asset registry: " + String(e.message || e)));
    }
    return j({ ok: true, deleted, metadataWarnings });
  }
  if (p === "/api/ceo/tasks" && m === "GET") {
    const rows = (await env.DB.prepare("SELECT * FROM luci_ceo_tasks ORDER BY created_at DESC LIMIT ?").bind(Math.min(100, Number(url.searchParams.get("limit")) || 50)).all()).results || [];
    return j({ items: rows.map(rowOut) });
  }
  if (p === "/api/ceo/task" && m === "POST") {
    const b = await req.json().catch(() => ({}));
    const text = clip(String(b.text || "").trim(), 16000);
    if (!text) return j({ error: "Give Luci a task first." }, 400);
    const mode = ["self", "office"].includes(b.mode) ? b.mode : "auto";
    const files = (Array.isArray(b.attachments) ? b.attachments : []).filter(f => f && typeof f.key === "string" && f.key.startsWith("luci/references/")).slice(0, 6)
      .map(f => ({ key: f.key, name: clip(f.name || f.key.split("/").pop(), 200), type: clip(f.type || "", 150), size: Number(f.size) || 0, url: "/files/" + f.key.split("/").map(encodeURIComponent).join("/") }));
    const id = crypto.randomUUID(), at = now();
    await env.DB.prepare("INSERT INTO luci_ceo_tasks(id,text,mode,status,created_at,updated_at,attachments) VALUES(?,?,?,?,?,?,?)").bind(id, text, mode, "queued", at, at, JSON.stringify(files)).run();
    await logChat(env, "you", text, files.map(f => ({ name: f.name, url: f.url, type: f.type })));
    return j({ id, status: "queued" });
  }
  const run = p.match(/^\/api\/ceo\/task\/([0-9a-f-]{36})\/(run|refresh)$/);
  if (run && m === "POST") return run[2] === "run" ? runTask(req, env, url, run[1], primaryReply, ctx) : refreshTask(req, env, url, run[1]);
  const del = p.match(/^\/api\/ceo\/task\/([0-9a-f-]{36})$/);
  if (del && m === "DELETE") { await env.DB.prepare("DELETE FROM luci_ceo_tasks WHERE id=?").bind(del[1]).run(); return j({ ok: true }); }
  return j({ error: "Not found" }, 404);
}
