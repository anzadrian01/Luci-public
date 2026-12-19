// Copied from offic8/report-engine.js (OFFIC8 report engine). Keep in sync when that file changes.
// OFFIC8 report engine — shared by the browser (Settings › Reports) and the Worker (agents' report tool).
// Workbook (.xlsx / .csv) -> table -> column profile -> report spec -> PDF with KPI cards, charts and tables.
// No dependencies: unzipping uses DecompressionStream; the PDF uses the built-in Helvetica fonts (WinAnsi).
// All numbers in a report are calculated here, exactly; AI (optional) only writes insight sentences
// from these totals, never from the raw rows.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY = 86400000;

/* =========================== reading workbooks =========================== */

async function inflateRaw(u8) {
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function unzipText(bytes, want) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), dec = new TextDecoder(), out = {};
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("This file is not a valid .xlsx workbook.");
  let p = dv.getUint32(eocd + 16, true);
  const count = dv.getUint16(eocd + 10, true);
  for (let n = 0; n < count && p + 46 <= bytes.length && dv.getUint32(p, true) === 0x02014b50; n++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen)).replace(/^\/+/, "");
    p += 46 + nlen + xlen + clen;
    if (!want(name)) continue;
    const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true), data = bytes.subarray(start, start + csize);
    if (method !== 0 && method !== 8) throw new Error("This workbook uses an unsupported compression method.");
    out[name] = dec.decode(method === 8 ? await inflateRaw(data) : data);
  }
  return out;
}
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function xmlDecode(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()])
    .replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}
function attrs(s) { const o = {}; for (const m of String(s).matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) o[m[1]] = xmlDecode(m[2] ?? m[3] ?? ""); return o; }
function parseShared(xml) {
  const out = [];
  if (!xml) return out;
  for (const m of xml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) {
    const body = (m[1] || "").replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
    let t = "";
    for (const x of body.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) t += x[1] || "";
    out.push(xmlDecode(t));
  }
  return out;
}
function numFmtKind(id, code) {
  if ((id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)) return "date";
  if ((id >= 18 && id <= 21) || (id >= 45 && id <= 47)) return "time";
  if (id === 9 || id === 10) return "percent";
  if (!code) return "number";
  const c = String(code).split(";")[0].replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[[^\]]*\]/g, "");
  if (/general/i.test(c)) return "number";
  if (/[dy]/i.test(c)) return "date";
  if (/[hs]/i.test(c) || /m{1,2}:|:m{1,2}/i.test(c)) return "time";
  if (/%/.test(c)) return "percent";
  return "number";
}
function parseStyles(xml) {
  const custom = {};
  for (const m of String(xml || "").matchAll(/<numFmt\b([^>]*?)\/?>/g)) { const a = attrs(m[1]); custom[a.numFmtId] = a.formatCode || ""; }
  const kinds = [];
  const cell = String(xml || "").match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
  if (cell) for (const m of cell[1].matchAll(/<xf\b([^>]*?)\/?>/g)) { const id = Number(attrs(m[1]).numFmtId || 0); kinds.push(numFmtKind(id, custom[id])); }
  return kinds;
}
function colIndex(letters) { let n = 0; for (let i = 0; i < letters.length; i++) { const c = letters.charCodeAt(i) & ~32; if (c < 65 || c > 90) break; n = n * 26 + c - 64; } return n - 1; }
function colLetter(i) { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
function serialToDate(n, d1904) { return new Date(Math.round((n + (d1904 ? 1462 : 0) - 25569) * DAY)); }
function serialToTime(n) { const mins = Math.round(n * 1440); return Math.floor(mins / 60) + ":" + String(mins % 60).padStart(2, "0"); }
function parseSheetXml(xml, shared, kinds, d1904, maxRows, maxCols) {
  const rows = [], pct = new Map();
  let truncated = false, nextRow = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const ra = rm[1].match(/\br="(\d+)"/), r = ra ? Number(ra[1]) - 1 : nextRow;
    nextRow = r + 1;
    if (!rm[2]) continue;
    if (rows.length >= maxRows) { truncated = true; break; }
    const row = [];
    let nextCol = 0, any = false;
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = cm[1], refm = a.match(/\br="([A-Za-z]+)\d*"/), c = refm ? colIndex(refm[1]) : nextCol;
      nextCol = c + 1;
      if (c >= maxCols || !cm[2]) continue;
      const tm = a.match(/\bt="(\w+)"/), sm = a.match(/\bs="(\d+)"/), t = tm ? tm[1] : "n", body = cm[2];
      let v = null;
      if (t === "inlineStr") { let s = ""; for (const x of body.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) s += x[1] || ""; v = xmlDecode(s); }
      else {
        const vm = body.match(/<v>([\s\S]*?)<\/v>/);
        if (!vm) continue;
        const raw = vm[1];
        if (t === "s") v = shared[Number(raw)] ?? "";
        else if (t === "str" || t === "e") v = xmlDecode(raw);
        else if (t === "b") v = raw === "1" ? "TRUE" : "FALSE";
        else if (t === "d") { const d = new Date(raw); v = isNaN(d) ? raw : d; }
        else {
          const num = Number(raw), kind = sm ? kinds[Number(sm[1])] || "number" : "number";
          if (!isFinite(num)) v = raw;
          else if (kind === "date") v = serialToDate(num, d1904);
          else if (kind === "time") v = serialToTime(num);
          else if (kind === "percent") { v = Math.round(num * 100 * 1e9) / 1e9; pct.set(c, (pct.get(c) || 0) + 1); }
          else v = num;
        }
      }
      if (v === null || v === "") continue;
      row[c] = v; any = true;
    }
    if (any) rows.push(row);
  }
  return { rows, truncated, pct };
}
function resolvePath(base, target) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = (base + target).split("/"), out = [];
  for (const p of parts) { if (p === "..") out.pop(); else if (p && p !== ".") out.push(p); }
  return out.join("/");
}
async function readXlsx(bytes, maxRows, maxCols) {
  const files = await unzipText(bytes, n => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/i.test(n));
  const wb = files["xl/workbook.xml"];
  if (!wb) throw new Error("This file is not an Excel workbook (.xlsx).");
  const d1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/i.test(wb);
  const rels = {};
  for (const m of String(files["xl/_rels/workbook.xml.rels"] || "").matchAll(/<Relationship\b([^>]*?)\/?>/g)) { const a = attrs(m[1]); rels[a.Id] = a.Target; }
  const shared = parseShared(files["xl/sharedStrings.xml"]), kinds = parseStyles(files["xl/styles.xml"]);
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const a = attrs(m[1]);
    const rid = a["r:id"] || Object.entries(a).find(([k]) => /:id$/.test(k))?.[1];
    const xml = rels[rid] ? files[resolvePath("xl/", rels[rid])] : null;
    if (!xml) continue;
    const parsed = parseSheetXml(xml, shared, kinds, d1904, maxRows, maxCols);
    sheets.push(tidyTable(a.name || "Sheet" + (sheets.length + 1), parsed.rows, { hidden: /hidden/i.test(a.state || ""), truncated: parsed.truncated, pctRaw: parsed.pct }));
  }
  if (!sheets.length) throw new Error("No worksheets were found in this workbook.");
  return sheets;
}
function decodeText(bytes) {
  let dec = null;
  try { dec = new TextDecoder("utf-8", { fatal: true }); } catch { return new TextDecoder().decode(bytes); }
  try { return dec.decode(bytes); } catch { let s = ""; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return s; }
}
function parseCsv(text, maxRows, maxCols) {
  text = text.replace(/^\uFEFF/, "");
  let firstLine = "", q = false;
  for (let i = 0; i < text.length && i < 20000; i++) { const ch = text[i]; if (ch === '"') q = !q; if (!q && (ch === "\n" || ch === "\r")) break; firstLine += ch; }
  const delim = [",", ";", "\t", "|"].map(d => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], field = "", quoted = false, inQ = false, truncated = false;
  const push = () => { row.push(quoted ? field : field.trim()); field = ""; quoted = false; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) { if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; } else field += ch; continue; }
    if (ch === '"' && field.trim() === "") { inQ = true; quoted = true; field = ""; continue; }
    if (ch === delim) { push(); continue; }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      push();
      if (row.some(v => v !== "")) rows.push(row.slice(0, maxCols));
      row = [];
      if (rows.length >= maxRows) { truncated = i < text.length - 1; break; }
      continue;
    }
    field += ch;
  }
  if (field !== "" || row.length) { push(); if (row.some(v => v !== "")) rows.push(row.slice(0, maxCols)); }
  return { rows: rows.map(r => r.map(v => v === "" ? null : v)), truncated };
}
function cellEmpty(v) { return v === undefined || v === null || (typeof v === "string" && v.trim() === ""); }
function tidyTable(name, raw, extra = {}) {
  const notes = [];
  const rows = raw.filter(r => r && r.some(v => !cellEmpty(v)));
  const base = { name, header: [], rows: [], notes, hidden: Boolean(extra.hidden), truncated: Boolean(extra.truncated), percent: [], title: "" };
  if (!rows.length) return base;
  const fill = r => { let n = 0; for (const v of r) if (!cellEmpty(v)) n++; return n; };
  let maxFill = 0;
  for (const r of rows.slice(0, 40)) maxFill = Math.max(maxFill, fill(r));
  let start = 0;
  while (start < Math.min(15, rows.length - 1) && fill(rows[start]) < Math.max(1, Math.ceil(maxFill * 0.6))) start++;
  const cand = rows[start], f = fill(cand);
  const texty = cand.filter(v => typeof v === "string" && !cellEmpty(v) && toNumber(v) === null && !toDate(v)).length >= Math.ceil(f * 0.7);
  const header = texty && rows.length > start + 1 ? cand : null;
  if (start > 0) {
    const t = rows[0].find(v => typeof v === "string" && v.trim());
    if (t) base.title = t.trim().slice(0, 120);
    notes.push("Skipped " + start + " title row" + (start > 1 ? "s" : "") + " above the table.");
  }
  let data = rows.slice(header ? start + 1 : start);
  let first = Infinity, width = 0;
  for (const r of header ? [header, ...data] : data) {
    for (let i = 0; i < r.length; i++) if (!cellEmpty(r[i])) { if (i < first) first = i; break; }
    for (let i = r.length - 1; i >= 0; i--) if (!cellEmpty(r[i])) { width = Math.max(width, i + 1); break; }
  }
  if (!isFinite(first)) first = 0;
  const used = new Map(), names = [];
  for (let i = first; i < width; i++) {
    let n = header && !cellEmpty(header[i]) ? cellText(header[i]).replace(/\s+/g, " ").trim().slice(0, 60) : "Column " + colLetter(i);
    const k = n.toLowerCase(), c = (used.get(k) || 0) + 1;
    used.set(k, c);
    if (c > 1) n += " (" + c + ")";
    names.push(n);
  }
  data = data.map(r => names.map((_, j) => { const v = r[first + j]; return cellEmpty(v) ? null : (typeof v === "string" ? v.trim() : v); }));
  // Footer lines ("Prepared by …") and a final totals row would distort the numbers.
  while (data.length > 1 && names.length >= 3 && data[data.length - 1].filter(v => v !== null).length === 1) { data.pop(); if (!notes.some(x => /footer/.test(x))) notes.push("Ignored footer notes below the table."); }
  const last = data[data.length - 1];
  const lastText = last && last.find(v => typeof v === "string");
  if (data.length > 2 && lastText && /^(grand\s+)?(sub-?)?totals?\b|^kabuuan\b|^sum\b/i.test(lastText)) { data.pop(); notes.push("Left out the \"" + lastText.slice(0, 30) + "\" row at the bottom, so totals are not counted twice."); }
  if (extra.truncated) notes.push("Only the first " + data.length.toLocaleString("en-US") + " rows were read (size limit).");
  const pctRaw = extra.pctRaw || new Map();
  base.percent = names.map((_, j) => (pctRaw.get(first + j) || 0) > 0);
  base.header = names;
  base.rows = data;
  return base;
}

/**
 * Reads an .xlsx or .csv file. Returns { fileName, sheets: [{ name, header, rows, notes, hidden, truncated, title }] }.
 * Values are numbers, strings, or Date objects (UTC) for date cells.
 */
export async function readWorkbook(input, fileName = "", { maxRows = 50000, maxCols = 80 } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!bytes.length) throw new Error("The file is empty.");
  if (bytes[0] === 0xD0 && bytes[1] === 0xCF) throw new Error("This is an old Excel .xls file. Open it in Excel or Google Sheets, save it as .xlsx, then try again.");
  if (bytes[0] === 0x50 && bytes[1] === 0x4B) {
    if (/\.(ods|numbers)$/i.test(fileName)) throw new Error("Please save the file as .xlsx or .csv first.");
    return { fileName, sheets: await readXlsx(bytes, maxRows, maxCols) };
  }
  if (bytes[0] === 0x25 && bytes[1] === 0x50) throw new Error("This is a PDF, not a workbook. Use an .xlsx or .csv file.");
  const parsed = parseCsv(decodeText(bytes), maxRows, maxCols);
  return { fileName, sheets: [tidyTable(String(fileName || "Data").replace(/\.[^.]+$/, "").slice(0, 31) || "Data", parsed.rows, { truncated: parsed.truncated })] };
}

/* =========================== values and formatting =========================== */

export function toNumber(v) {
  if (typeof v === "number") return isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  let s = v.trim();
  if (!s || s.length > 30) return null;
  s = s.replace(/^(₱|PHP|Php|USD|US\$|\$|€|£)\s*/i, "").replace(/\s*(₱|PHP)$/i, "");
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
  s = s.replace(/\s*%$/, "").replace(/,(?=\d{3}(?:\D|$))/g, "");
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null;
  if (/^[-+]?0\d/.test(s) && !s.includes(".")) return null;  // leading zeros: an ID or phone number, not a quantity
  const n = Number(s);
  return isFinite(n) ? (neg ? -n : n) : null;
}
const MONTH_RE = "(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*";
const RE_ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/;
const RE_DMY = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/;
const RE_MDY_TEXT = new RegExp("^" + MONTH_RE + "\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})$", "i");
const RE_DMY_TEXT = new RegExp("^(\\d{1,2})\\s+" + MONTH_RE + "\\.?,?\\s+(\\d{4})$", "i");
export function toDate(v) {
  if (v instanceof Date) return isNaN(v) ? null : v;
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s.length < 8 || s.length > 25) return null;
  let m = s.match(RE_ISO);
  if (m) return mkDate(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  m = s.match(RE_DMY);
  if (m) { let a = +m[1], b = +m[2]; if (a > 12 && b <= 12) [a, b] = [b, a]; return mkDate(+m[3], a, b, +(m[4] || 0), +(m[5] || 0)); }
  m = s.match(RE_MDY_TEXT);
  if (m) return mkDate(+m[3], monthNo(m[1]), +m[2]);
  m = s.match(RE_DMY_TEXT);
  if (m) return mkDate(+m[3], monthNo(m[2]), +m[1]);
  return null;
}
function monthNo(s) { return MONTHS.findIndex(x => s.toLowerCase().startsWith(x.toLowerCase())) + 1; }
function mkDate(y, mo, d, h = 0, mi = 0, se = 0) {
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, se));
  return dt.getUTCDate() === d ? dt : null;
}
export function fmtNum(x, dec) {
  if (x === null || x === undefined || !isFinite(x)) return "";
  const neg = x < 0;
  x = Math.abs(x);
  let s;
  if (x >= 1e15) s = x.toExponential(2);
  else {
    const d = dec ?? (Number.isInteger(x) ? 0 : 2);
    const [a, b] = x.toFixed(d).split(".");
    s = a.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (b ? "." + b : "");
  }
  return (neg ? "-" : "") + s;
}
export function fmtDate(d, withTime = false) {
  if (!(d instanceof Date) || isNaN(d)) return "";
  const s = MONTHS[d.getUTCMonth()] + " " + d.getUTCDate() + ", " + d.getUTCFullYear();
  return withTime && d.getTime() % DAY ? s + " " + String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0") : s;
}
function cellText(v) { return v instanceof Date ? fmtDate(v, true) : typeof v === "number" ? fmtNum(v) : String(v ?? ""); }
function keyOf(v) { return v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "number" ? String(v) : String(v).trim().replace(/\s+/g, " ").toLowerCase(); }
function pct(x) { return !isFinite(x) ? "" : (x * 100 >= 10 || x === 0 ? Math.round(x * 100) : Math.round(x * 1000) / 10) + "%"; }
export function formatCell(v, col) {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return fmtDate(v, col?.hasTime);
  if (col?.type === "number" && col.role !== "id") { const n = toNumber(v); if (n !== null) return fmtNum(n, col.decimals) + (col.percent ? "%" : ""); }
  if (typeof v === "number") return col?.role === "id" ? String(v) : fmtNum(v);
  return String(v);
}

/* =========================== profiling =========================== */

const ID_NAME = /(^|[^a-z])(id|no|nos|number|num|code|zip|postal|phone|tel|telephone|mobile|contact|tin|account|acct|ref|reference|serial|year|yr)([^a-z]|$)|#/i;
/** Describes every column: type (number/date/text/empty), role (measure/id/category/text/date), fill, unique values, totals. */
export function profileTable(t) {
  const n = t.rows.length;
  const columns = t.header.map((name, i) => {
    let filled = 0, nums = 0, dates = 0, ints = 0, sum = 0, min = Infinity, max = -Infinity, dmin = Infinity, dmax = -Infinity, hasTime = false, pctStr = 0, len = 0, maxDec = 0;
    const counts = new Map();
    for (const r of t.rows) {
      const v = r[i];
      if (v === null || v === undefined) continue;
      filled++;
      const d = toDate(v);
      if (d) { dates++; const ms = d.getTime(); if (ms < dmin) dmin = ms; if (ms > dmax) dmax = ms; if (ms % DAY) hasTime = true; }
      else {
        const x = toNumber(v);
        if (x !== null) {
          nums++; sum += x; if (x < min) min = x; if (x > max) max = x;
          if (Number.isInteger(x)) ints++; else maxDec = 2;
          if (typeof v === "string" && /%\s*$/.test(v)) pctStr++;
        }
      }
      if (typeof v === "string") len += v.length;
      const k = keyOf(v), e = counts.get(k);
      if (e) e[1]++; else counts.set(k, [d ? fmtDate(d) : typeof v === "number" ? fmtNum(v) : String(v).trim().replace(/\s+/g, " "), 1, k]);
    }
    const c = { index: i, name, filled, filledPct: n ? filled / n : 0, unique: counts.size, type: "text", role: "text" };
    if (!filled) { c.type = "empty"; c.role = "empty"; return c; }
    if (dates >= filled * 0.8) Object.assign(c, { type: "date", role: "date", min: new Date(dmin), max: new Date(dmax), hasTime });
    else if (nums >= filled * 0.8) {
      Object.assign(c, { type: "number", role: "measure", count: nums, sum, avg: sum / nums, min, max, decimals: maxDec, percent: Boolean(t.percent?.[i]) || pctStr >= nums * 0.8 });
      if (ID_NAME.test(name) || (ints === nums && c.unique === filled && filled > 20 && min >= 1000)) c.role = c.unique <= 30 && filled >= c.unique * 2 ? "category" : "id";
    } else c.role = c.unique <= Math.max(12, filled * 0.5) && c.unique <= 60 && len / Math.max(1, filled - nums) <= 40 ? "category" : "text";
    c.top = [...counts.values()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([label, k, key]) => [c.role === "id" ? key : label, k]);
    return c;
  });
  return { rows: n, columns };
}
/** Sensible defaults for the report options. */
export function suggestOptions(t, profile = profileTable(t)) {
  const cols = profile.columns;
  const catScore = c => c.filledPct * 2 + (c.unique <= 15 ? 1 : 0.4) + (/status|type|category|kind|class|barangay|brgy|area|region|province|city|town|branch|store|department|dept|product|item|result|violation|stage|channel|source|payment|method|gender|level|grade|section|team|agent|sector|line/i.test(c.name) ? 1.5 : 0);
  const groupBy = cols.filter(c => c.role === "category" && c.unique >= 2).sort((a, b) => catScore(b) - catScore(a))[0];
  const measures = cols.filter(c => c.type === "number" && c.role === "measure");
  const prefer = [/revenue|sales|amount|total|income|gross|net|paid|payment|collection/i, /profit|cost|expense|fees?|fines?|balance|value|php|\u20B1|budget/i, /qty|quantity|units|pcs|count|volume|score/i, /price|rate/i];
  let measure = null;
  for (const re of prefer) { measure = measures.find(c => re.test(c.name)); if (measure) break; }
  measure = measure || measures[0];
  const dates = cols.filter(c => c.type === "date" && c.filledPct >= 0.5);
  const date = dates.find(c => /date|created|inspect|visit|month|day|time|issued|paid/i.test(c.name)) || dates[0];
  return {
    groupBy: groupBy?.name || "", measure: measure?.name || "", measureAgg: measure?.percent ? "average" : "sum", dateColumn: date?.name || "",
    columns: cols.filter(c => c.type !== "empty").slice(0, 8).map(c => c.name), maxRows: 100,
    title: t.title || ""
  };
}

/* =========================== building the report =========================== */

function colByName(profile, name) { if (!name) return null; const k = String(name).trim().toLowerCase(); return profile.columns.find(c => c.name.toLowerCase() === k) || profile.columns.find(c => c.name.toLowerCase().includes(k)) || null; }
function groupRows(rows, gi, mi) {
  const m = new Map();
  for (const r of rows) {
    const v = r[gi], key = v === null || v === undefined ? "\u0000" : keyOf(v);
    let e = m.get(key);
    if (!e) m.set(key, e = { label: v === null || v === undefined ? "(blank)" : (v instanceof Date ? fmtDate(v) : typeof v === "number" ? String(v) : String(v).trim().replace(/\s+/g, " ")), count: 0, sum: 0, n: 0 });
    e.count++;
    if (mi >= 0) { const x = toNumber(r[mi]); if (x !== null) { e.sum += x; e.n++; } }
  }
  return [...m.values()];
}
function trendOf(rows, di, mi) {
  const pts = [];
  let lo = Infinity, hi = -Infinity;
  for (const r of rows) { const d = toDate(r[di]); if (!d) continue; const t = d.getTime(); if (t < lo) lo = t; if (t > hi) hi = t; pts.push([t, mi >= 0 ? toNumber(r[mi]) : null]); }
  if (pts.length < 2) return null;
  const span = (hi - lo) / DAY;
  const unit = span <= 45 ? "day" : span <= 1100 ? "month" : "year";
  const key = t => { const d = new Date(t); return unit === "day" ? d.toISOString().slice(0, 10) : unit === "month" ? d.toISOString().slice(0, 7) : String(d.getUTCFullYear()); };
  const buckets = new Map();
  const d0 = new Date(lo);
  let cur = unit === "day" ? Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate()) : unit === "month" ? Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), 1) : Date.UTC(d0.getUTCFullYear(), 0, 1);
  for (let i = 0; cur <= hi && i < 400; i++) {
    const d = new Date(cur);
    buckets.set(key(cur), { key: key(cur), label: unit === "day" ? MONTHS[d.getUTCMonth()] + " " + d.getUTCDate() : unit === "month" ? MONTHS[d.getUTCMonth()] + " " + d.getUTCFullYear() : String(d.getUTCFullYear()), short: unit === "day" ? MONTHS[d.getUTCMonth()] + " " + d.getUTCDate() : unit === "month" ? MONTHS[d.getUTCMonth()] + " '" + String(d.getUTCFullYear()).slice(2) : String(d.getUTCFullYear()), count: 0, sum: 0, n: 0 });
    cur = unit === "day" ? cur + DAY : unit === "month" ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) : Date.UTC(d.getUTCFullYear() + 1, 0, 1);
  }
  for (const [t, x] of pts) { const b = buckets.get(key(t)); if (!b) continue; b.count++; if (x !== null) { b.sum += x; b.n++; } }
  let items = [...buckets.values()];
  if (items.length > 60) items = items.slice(-60);
  return { unit, items, from: new Date(lo), to: new Date(hi) };
}
function applyFilters(t, profile, opts) {
  let rows = t.rows;
  const applied = [];
  const f = opts.filter;
  if (f && f.column && Array.isArray(f.values) && f.values.length) {
    const c = colByName(profile, f.column);
    if (c) { const want = new Set(f.values.map(v => String(v).trim().replace(/\s+/g, " ").toLowerCase())); rows = rows.filter(r => r[c.index] !== null && want.has(c.type === "date" && toDate(r[c.index]) ? fmtDate(toDate(r[c.index])).toLowerCase() : keyOf(r[c.index]))); applied.push(c.name + " = " + f.values.slice(0, 4).join(", ") + (f.values.length > 4 ? " (+" + (f.values.length - 4) + ")" : "")); }
  }
  const dc = colByName(profile, opts.dateColumn);
  if (dc && (opts.dateFrom || opts.dateTo)) {
    const from = opts.dateFrom ? toDate(String(opts.dateFrom))?.getTime() ?? -Infinity : -Infinity;
    const to = opts.dateTo ? (toDate(String(opts.dateTo))?.getTime() ?? Infinity) + DAY - 1 : Infinity;
    rows = rows.filter(r => { const d = toDate(r[dc.index]); return d && d.getTime() >= from && d.getTime() <= to; });
    applied.push(dc.name + " " + (opts.dateFrom ? "from " + fmtDate(toDate(String(opts.dateFrom))) : "") + (opts.dateFrom && opts.dateTo ? " " : "") + (opts.dateTo ? "to " + fmtDate(toDate(String(opts.dateTo))) : ""));
  }
  return { rows, applied };
}

/**
 * Builds the report. opts: { title, subtitle, groupBy, measure, measureAgg ("sum"|"average"), dateColumn, dateFrom, dateTo,
 * filter: { column, values: [] }, columns: [], maxRows, sortBy, sortDir, insights: [], recommendations: [], source }.
 * Returns { spec, facts } — spec goes to renderReportPdf, facts (totals only) can be given to an AI for insights.
 */
export function buildReport(t, opts = {}) {
  const full = profileTable(t);
  const { rows, applied } = applyFilters(t, full, opts);
  const view = { ...t, rows };
  const prof = profileTable(view);
  const g = colByName(prof, opts.groupBy), m = colByName(prof, opts.measure), d = colByName(prof, opts.dateColumn);
  const mNum = m && m.type === "number" ? m : null;
  const agg = opts.measureAgg === "average" ? "average" : "sum";
  const n = rows.length;
  let title = String(opts.title || t.title || (opts.source ? String(opts.source).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() + " report" : t.name + " report")).slice(0, 120);
  title = title.charAt(0).toUpperCase() + title.slice(1);
  const facts = { title, sheet: t.name, rows: n, rowsInSheet: t.rows.length, filters: applied, notes: [...t.notes] };
  const blocks = [];
  const today = new Date();
  blocks.push({ type: "title", title, subtitle: opts.subtitle || ("Sheet: " + t.name + (applied.length ? " · Filter: " + applied.join("; ") : "")), meta: (opts.source ? "Source: " + opts.source + " · " : "") + fmtInt(n) + " record" + (n === 1 ? "" : "s") + " · Generated " + fmtDate(new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()))) });

  // KPI cards
  const kpis = [{ label: "Records", value: fmtInt(n), note: applied.length ? "of " + fmtInt(t.rows.length) + " in the sheet" : "rows in the sheet" }];
  let measureFacts = null;
  if (mNum && mNum.count) {
    const mm = prof.columns[mNum.index];
    measureFacts = { column: mm.name, sum: mm.sum, average: mm.avg, min: mm.min, max: mm.max, count: mm.count, percent: mm.percent };
    const f = x => fmtNum(x, mm.decimals) + (mm.percent ? "%" : "");
    if (!mm.percent) kpis.push({ label: "Total " + mm.name, value: fmtNum(mm.sum, mm.decimals), note: fmtInt(mm.count) + " values" });
    kpis.push({ label: "Average " + mm.name, value: fmtNum(mm.avg, 2) + (mm.percent ? "%" : ""), note: "min " + f(mm.min) + " · max " + f(mm.max) });
    facts.measure = measureFacts;
  }
  let groups = null;
  if (g) {
    groups = groupRows(rows, g.index, mNum ? mNum.index : -1).map(e => ({ ...e, avg: e.n ? e.sum / e.n : null }));
    const byValue = e => mNum ? (agg === "sum" ? e.sum : (e.avg ?? -Infinity)) : e.count;
    groups.sort((a, b) => byValue(b) - byValue(a) || b.count - a.count);
    const top = groups[0];
    if (top) kpis.push({ label: g.name + " values", value: fmtInt(groups.length), note: "top: " + top.label + " (" + pct(top.count / Math.max(1, n)) + ")" });
    facts.groupBy = { column: g.name, distinct: groups.length, ranked_by: mNum ? agg + " of " + mNum.name : "count", items: groups.slice(0, 15).map(e => ({ value: e.label, count: e.count, share: Math.round(e.count / Math.max(1, n) * 1000) / 10, ...(mNum ? { sum: round2(e.sum), average: e.avg === null ? null : round2(e.avg) } : {}) })) };
  }
  let tr = null;
  if (d && d.type === "date") {
    tr = trendOf(rows, d.index, mNum ? mNum.index : -1);
    const dc = prof.columns[d.index];
    if (dc.min) kpis.push({ label: "Date range", value: dc.min.getUTCFullYear() === dc.max.getUTCFullYear() ? MONTHS[dc.min.getUTCMonth()] + " " + dc.min.getUTCDate() + " – " + MONTHS[dc.max.getUTCMonth()] + " " + dc.max.getUTCDate() : MONTHS[dc.min.getUTCMonth()] + " " + dc.min.getUTCFullYear() + " – " + MONTHS[dc.max.getUTCMonth()] + " " + dc.max.getUTCFullYear(), note: dc.name + (dc.min.getUTCFullYear() === dc.max.getUTCFullYear() ? " · " + dc.min.getUTCFullYear() : "") });
    if (tr) facts.trend = { column: dc.name, by: tr.unit, from: fmtDate(tr.from), to: fmtDate(tr.to), items: tr.items.slice(-36).map(b => ({ period: b.label, count: b.count, ...(mNum ? { sum: round2(b.sum) } : {}) })) };
  }
  blocks.push({ type: "kpis", items: kpis.slice(0, 6) });

  // Facts written by code (always correct), then AI insights if given.
  const bullets = [];
  bullets.push(fmtInt(n) + " record" + (n === 1 ? "" : "s") + (applied.length ? " match the filter (" + applied.join("; ") + ") out of " + fmtInt(t.rows.length) : "") + (d && prof.columns[d.index].min ? ", dated " + fmtDate(prof.columns[d.index].min) + " to " + fmtDate(prof.columns[d.index].max) : "") + ".");
  if (groups && groups.length) {
    const top = groups[0];
    bullets.push((mNum && agg === "sum" ? "Largest " + g.name + " by total " + mNum.name + ": " + top.label + " with " + fmtNum(top.sum, mNum.decimals) + " (" + pct(top.sum / (prof.columns[mNum.index].sum || 1)) + " of the total, " + fmtInt(top.count) + " records)" : mNum ? "Highest average " + mNum.name + " by " + g.name + ": " + top.label + " (" + fmtNum(top.avg, 2) + ", " + fmtInt(top.count) + " records)" : "Most common " + g.name + ": " + top.label + " with " + fmtInt(top.count) + " records (" + pct(top.count / Math.max(1, n)) + ")") + "; " + fmtInt(groups.length) + " different value" + (groups.length === 1 ? "" : "s") + " in total.");
    const byCount = [...groups].sort((a, b) => b.count - a.count);
    if (mNum && byCount[0] !== top) bullets.push("Most records: " + byCount[0].label + " (" + fmtInt(byCount[0].count) + ", " + pct(byCount[0].count / Math.max(1, n)) + ").");
    const blank = groups.find(e => e.label === "(blank)");
    if (blank && blank.count / Math.max(1, n) >= 0.05) bullets.push(fmtInt(blank.count) + " record" + (blank.count === 1 ? " has" : "s have") + " no " + g.name + ".");
  }
  if (measureFacts) {
    const f = x => fmtNum(x, prof.columns[mNum.index].decimals) + (measureFacts.percent ? "%" : "");
    bullets.push((measureFacts.percent ? "" : "Total " + measureFacts.column + ": " + f(measureFacts.sum) + "; ") + "average " + fmtNum(measureFacts.average, 2) + (measureFacts.percent ? "%" : "") + " " + (measureFacts.percent ? measureFacts.column + " " : "") + "per record (lowest " + f(measureFacts.min) + ", highest " + f(measureFacts.max) + ").");
  }
  if (tr && tr.items.length >= 2) {
    const nonEmpty = tr.items.filter(b => b.count);
    const busiest = [...tr.items].sort((a, b) => b.count - a.count)[0];
    bullets.push("Busiest " + tr.unit + ": " + busiest.label + " with " + fmtInt(busiest.count) + " record" + (busiest.count === 1 ? "" : "s") + (nonEmpty.length < tr.items.length ? "; " + (tr.items.length - nonEmpty.length) + " " + tr.unit + (tr.items.length - nonEmpty.length === 1 ? "" : "s") + " had none" : "") + ".");
    const last = tr.items[tr.items.length - 1], prev = tr.items[tr.items.length - 2];
    if (prev.count) bullets.push("Latest " + tr.unit + " (" + last.label + "): " + fmtInt(last.count) + " records vs " + fmtInt(prev.count) + " in " + prev.label + " (" + (last.count >= prev.count ? "+" : "") + pct((last.count - prev.count) / prev.count) + ")" + (tr.unit !== "year" ? "; the latest " + tr.unit + " may not be complete yet" : "") + ".");
  }
  const gaps = prof.columns.filter(c => c.type !== "empty" && c.filledPct < 0.8).sort((a, b) => a.filledPct - b.filledPct).slice(0, 2);
  for (const c of gaps) bullets.push("Incomplete data: " + c.name + " is filled in for only " + pct(c.filledPct) + " of the records.");
  facts.summary = bullets;
  facts.columns = prof.columns.filter(c => c.type !== "empty").slice(0, 25).map(c => ({ name: c.name, type: c.type, role: c.role, filled_pct: Math.round(c.filledPct * 100), unique: c.unique, ...(c.type === "number" && c.role === "measure" ? { sum: round2(c.sum), average: round2(c.avg), min: c.min, max: c.max } : {}), ...(c.type === "date" ? { from: fmtDate(c.min), to: fmtDate(c.max) } : {}), ...(c.role === "category" || c.role === "text" ? { top: c.top.slice(0, 5).map(([v, k]) => v + " (" + k + ")") } : {}) }));

  blocks.push({ type: "heading", text: "Summary" }, { type: "bullets", items: bullets });

  if (groups && groups.length) {
    const val = e => mNum ? (agg === "sum" ? e.sum : e.avg ?? 0) : e.count;
    const fmtV = x => mNum ? fmtNum(x, agg === "sum" ? mNum.decimals : 2) + (mNum.percent ? "%" : "") : fmtInt(x);
    const shown = groups.slice(0, 12);
    const rest = groups.slice(12);
    const items = shown.map(e => ({ label: e.label, value: val(e), display: fmtV(val(e)) }));
    if (rest.length && (!mNum || agg === "sum")) { const v = rest.reduce((s, e) => s + val(e), 0); items.push({ label: "Other (" + rest.length + ")", value: v, display: fmtV(v), muted: true }); }
    blocks.push({ type: "heading", text: "By " + g.name }, { type: "barh", title: mNum ? (agg === "sum" ? "Total " : "Average ") + mNum.name + " by " + g.name : "Records by " + g.name, items });
    const header = [g.name, "Records", "Share"], align = ["l", "r", "r"];
    if (mNum) { header.push("Total " + mNum.name, "Average"); align.push("r", "r"); }
    const trows = groups.slice(0, 30).map(e => { const r = [e.label, fmtInt(e.count), pct(e.count / Math.max(1, n))]; if (mNum) r.push(mNum.percent ? "" : fmtNum(e.sum, mNum.decimals), e.avg === null ? "" : fmtNum(e.avg, 2) + (mNum.percent ? "%" : "")); return r; });
    if (groups.length > 30) { const rest2 = groups.slice(30), c = rest2.reduce((s, e) => s + e.count, 0), sm = rest2.reduce((s, e) => s + e.sum, 0); const r = ["Other (" + rest2.length + ")", fmtInt(c), pct(c / Math.max(1, n))]; if (mNum) r.push(mNum.percent ? "" : fmtNum(sm, mNum.decimals), ""); trows.push(r); }
    const tot = ["Total", fmtInt(n), n ? "100%" : ""];
    if (mNum) tot.push(mNum.percent ? "" : fmtNum(prof.columns[mNum.index].sum, mNum.decimals), prof.columns[mNum.index].count ? fmtNum(prof.columns[mNum.index].avg, 2) + (mNum.percent ? "%" : "") : "");
    blocks.push({ type: "table", header, rows: trows, align, total: tot });
  }
  if (tr && tr.items.length >= 2) {
    const useSum = mNum && agg === "sum" && !mNum.percent;
    blocks.push({ type: "heading", text: (useSum ? mNum.name : "Records") + " by " + tr.unit }, { type: "columns", title: (useSum ? "Total " + mNum.name : "Number of records") + " per " + tr.unit + " (" + d.name + ")", items: tr.items.map(b => ({ label: b.short, value: useSum ? b.sum : b.count, display: useSum ? fmtNum(b.sum, mNum.decimals) : fmtInt(b.count) })) });
  }
  // Columns at a glance
  const ov = prof.columns.filter(c => c.type !== "empty").map(c => [c.name, c.type === "number" ? (c.role === "id" ? "ID / code" : c.role === "category" ? "number (group)" : "number") : c.type === "date" ? "date" : c.role === "category" ? "category" : "text", pct(c.filledPct), fmtInt(c.unique),
    c.role === "id" ? (c.unique === c.filled ? "all different, " : fmtInt(c.unique) + " different, ") + "e.g. " + c.top.slice(0, 2).map(([v]) => v).join(", ") : c.type === "number" && c.role === "measure" ? fmtNum(c.min, c.decimals) + " – " + fmtNum(c.max, c.decimals) + (c.percent ? "%" : "") + " · avg " + fmtNum(c.avg, 2) + (c.percent ? "%" : "") : c.type === "date" ? fmtDate(c.min) + " – " + fmtDate(c.max) : c.top.slice(0, 3).map(([v, k]) => v.slice(0, 28) + " (" + k + ")").join(", ")]);
  if (ov.length) blocks.push({ type: "heading", text: "Columns at a glance" }, { type: "table", header: ["Column", "Type", "Filled", "Unique", "Details"], rows: ov, align: ["l", "l", "r", "r", "l"], weights: [22, 12, 8, 8, 50] });
  // Data table
  const maxRows = Math.max(0, Math.min(5000, Number(opts.maxRows ?? 100) || 0));
  if (maxRows > 0 && n) {
    let cols = (Array.isArray(opts.columns) && opts.columns.length ? opts.columns.map(x => colByName(prof, x)).filter(Boolean) : prof.columns.filter(c => c.type !== "empty").slice(0, 8));
    cols = cols.filter((c, i, a) => a.indexOf(c) === i).slice(0, 14);
    let data = rows;
    const s = colByName(prof, opts.sortBy);
    if (s) {
      const dir = opts.sortDir === "asc" ? 1 : opts.sortDir === "desc" ? -1 : (s.type === "text" || s.role === "category" ? 1 : -1);
      const kf = v => { if (v === null || v === undefined) return null; const dt = toDate(v); if (dt) return dt.getTime(); const x = toNumber(v); return x !== null && s.type === "number" ? x : String(v).toLowerCase(); };
      data = [...rows].sort((a, b) => { const x = kf(a[s.index]), y = kf(b[s.index]); if (x === null) return 1; if (y === null) return -1; return (x < y ? -1 : x > y ? 1 : 0) * dir; });
    }
    data = data.slice(0, maxRows);
    blocks.push({ type: "pagebreak", landscape: cols.length > 6 }, { type: "heading", text: "Data" },
      { type: "note", text: "Showing " + (data.length < n ? "the first " + fmtInt(data.length) + " of " + fmtInt(n) : "all " + fmtInt(n)) + " records" + (s ? ", sorted by " + s.name + (opts.sortDir === "asc" ? " (lowest first)" : opts.sortDir === "desc" ? " (highest first)" : "") : "") + "." },
      { type: "table", header: cols.map(c => c.name), rows: data.map(r => cols.map(c => formatCell(r[c.index], c))), align: cols.map(c => c.type === "number" && c.role !== "id" ? "r" : "l"), fontSize: cols.length > 9 ? 7 : 7.5, maxLines: 3 });
  }
  const notes = [...t.notes];
  if (notes.length) blocks.push({ type: "note", text: "Data notes: " + notes.join(" ") });
  const spec = { title, source: opts.source || "", blocks };
  return { spec: opts.insights || opts.recommendations ? withInsights(spec, opts.insights, opts.recommendations, opts.insightsBy) : spec, facts };
}
/** Adds AI-written insights (from the facts) and recommendations to a built report. */
export function withInsights(spec, insights, recommendations = [], by = "Analyst") {
  const clean = a => (Array.isArray(a) ? a : []).map(x => String(x || "").replace(/\*\*/g, "").replace(/^[-•*\s]+/, "").trim()).filter(Boolean).slice(0, 8);
  const ins = clean(insights), recs = clean(recommendations);
  if (!ins.length && !recs.length) return spec;
  const blocks = [...spec.blocks];
  const k = blocks.findIndex(b => b.type === "kpis");
  if (ins.length) blocks.splice(k + 1, 0, { type: "heading", text: "Key insights" }, { type: "bullets", items: ins }, { type: "note", text: "Written by the " + by + " from the totals in this report; every number above and below is calculated by OFFIC8." });
  const sum = blocks.findIndex(b => b.type === "heading" && b.text === "Summary");
  if (sum >= 0 && ins.length) blocks[sum] = { ...blocks[sum], text: "Facts" };
  if (recs.length) blocks.splice(sum >= 0 ? sum + 2 : k + 1, 0, { type: "heading", text: "Recommendations" }, { type: "bullets", items: recs });
  return { ...spec, blocks };
}
function fmtInt(x) { return fmtNum(Math.round(x || 0)); }
function round2(x) { return x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 100) / 100; }

/** Plain-text view of a workbook (for agents reading an attached file). */
export function workbookText(wb, maxChars = 40000) {
  let out = "";
  for (const s of wb.sheets) {
    const prof = profileTable(s);
    out += "Sheet: " + s.name + (s.hidden ? " (hidden)" : "") + " — " + s.rows.length + " rows" + (s.notes.length ? " (" + s.notes.join(" ") + ")" : "") + "\n";
    out += s.header.join("\t") + "\n";
    for (const r of s.rows) {
      const line = r.map((v, i) => formatCell(v, prof.columns[i])).join("\t") + "\n";
      if (out.length + line.length > maxChars) { out += "… (more rows not shown)\n"; return out; }
      out += line;
    }
    out += "\n";
  }
  return out;
}

/* =========================== PDF rendering =========================== */

const HELV_W = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const HELVB_W = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const WIN = { 0x20AC: 0x80, 0x201A: 0x82, 0x2026: 0x85, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x2122: 0x99 };
const SPECIAL_W = { 0x80: [556, 556], 0x82: [222, 278], 0x85: [1000, 1000], 0x91: [222, 278], 0x92: [222, 278], 0x93: [333, 500], 0x94: [333, 500], 0x95: [350, 350], 0x96: [556, 556], 0x97: [1000, 1000], 0x99: [1000, 1000] };
function winBytes(s) {
  const out = [];
  for (const ch of String(s ?? "").replace(/\u20B1\s?/g, "PHP ").replace(/[\u00A0\u2007\u202F]/g, " ").replace(/[\u2010\u2011\u2012\u2212]/g, "-").replace(/\u2032/g, "'").replace(/\u2033/g, '"').replace(/[\u00AD\u200B-\u200D\uFEFF]/g, "").replace(/[\r\n\t]+/g, " ")) {
    const c = ch.codePointAt(0);
    out.push(WIN[c] ?? ((c >= 32 && c < 127) || (c >= 160 && c <= 255) ? c : 63));
  }
  return out;
}
function textW(s, size, bold) { const w = bold ? HELVB_W : HELV_W; let t = 0; for (const c of winBytes(s)) t += c >= 32 && c <= 126 ? w[c - 32] : SPECIAL_W[c] ? SPECIAL_W[c][bold ? 1 : 0] : (bold ? 611 : 556); return t * size / 1000; }
function hex(s) { let h = "<"; for (const c of winBytes(s)) h += (c < 16 ? "0" : "") + c.toString(16); return h + ">"; }
function fit(s, size, bold, maxW) {
  s = String(s ?? "");
  if (textW(s, size, bold) <= maxW) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (textW(s.slice(0, mid) + "…", size, bold) <= maxW) lo = mid; else hi = mid - 1; }
  return s.slice(0, lo).trimEnd() + "…";
}
function wrap(s, size, bold, maxW, maxLines = 1000) {
  const words = String(s ?? "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean), lines = [];
  let cur = "";
  for (let w of words) {
    while (textW(w, size, bold) > maxW && w.length > 1) {
      let k = w.length; while (k > 1 && textW(w.slice(0, k), size, bold) > maxW) k--;
      if (cur) { lines.push(cur); cur = ""; }
      lines.push(w.slice(0, k)); w = w.slice(k);
    }
    const t = cur ? cur + " " + w : w;
    if (textW(t, size, bold) <= maxW) cur = t; else { lines.push(cur); cur = w; }
  }
  if (cur || !lines.length) lines.push(cur);
  if (lines.length > maxLines) { const keep = lines.slice(0, maxLines); keep[maxLines - 1] = fit(keep[maxLines - 1] + " " + lines.slice(maxLines).join(" "), size, bold, maxW); return keep; }
  return lines;
}
const COL = { navy: [31, 58, 95], teal: [31, 143, 138], text: [34, 46, 58], grey: [110, 122, 135], light: [231, 238, 245], zebra: [246, 248, 251], line: [213, 220, 229], white: [255, 255, 255], card: [242, 246, 250], muted: [160, 174, 188], sub: [207, 227, 240] };
const f2 = n => String(Math.round(n * 100) / 100);
const rgb = (c, op) => (c[0] / 255).toFixed(3) + " " + (c[1] / 255).toFixed(3) + " " + (c[2] / 255).toFixed(3) + " " + op;
const MARGIN = 40;

class Doc {
  constructor(title) { this.title = title; this.pages = []; }
  addPage(landscape = false, first = false) {
    const W = landscape ? 841.89 : 595.28, H = landscape ? 595.28 : 841.89;
    this.p = { W, H, ops: [] }; this.pages.push(this.p);
    Object.assign(this, { W, H, CW: W - 2 * MARGIN, landscape, y: H - MARGIN });
    if (!first) { this.text(MARGIN, H - 26, fit(this.title, 8, false, this.CW), 8, false, COL.grey); this.line(MARGIN, H - 31, W - MARGIN, H - 31, COL.line, 0.5); this.y = H - 46; }
  }
  op(s) { this.p.ops.push(s); }
  rect(x, y, w, h, c) { this.op(rgb(c, "rg") + " " + f2(x) + " " + f2(y) + " " + f2(w) + " " + f2(h) + " re f"); }
  line(x1, y1, x2, y2, c, w = 0.5) { this.op(rgb(c, "RG") + " " + w + " w " + f2(x1) + " " + f2(y1) + " m " + f2(x2) + " " + f2(y2) + " l S"); }
  text(x, y, s, size, bold, c) { if (s === "" || s === null || s === undefined) return; this.op("BT /" + (bold ? "F2" : "F1") + " " + size + " Tf " + rgb(c, "rg") + " " + f2(x) + " " + f2(y) + " Td " + hex(s) + " Tj ET"); }
  textR(xr, y, s, size, bold, c) { this.text(xr - textW(s, size, bold), y, s, size, bold, c); }
  textC(xc, y, s, size, bold, c) { this.text(xc - textW(s, size, bold) / 2, y, s, size, bold, c); }
  bottom() { return MARGIN + 16; }
  ensure(h) { if (this.y - h < this.bottom()) this.addPage(this.landscape); }

  titleBlock(b) {
    const h = 96;
    this.rect(0, this.H - h, this.W, h, COL.navy);
    this.rect(0, this.H - h, this.W, 3, COL.teal);
    const tl = wrap(b.title, 21, true, this.CW, 2);
    let y = this.H - 40;
    for (const l of tl) { this.text(MARGIN, y, l, 21, true, COL.white); y -= 24; }
    if (b.subtitle) { this.text(MARGIN, y + 4, fit(b.subtitle, 9.5, false, this.CW), 9.5, false, COL.sub); y -= 13; }
    if (b.meta) this.text(MARGIN, y + 4, fit(b.meta, 8, false, this.CW), 8, false, COL.sub);
    this.y = this.H - h - 20;
  }
  kpis(b) {
    const items = b.items || [];
    if (!items.length) return;
    const per = items.length <= 4 ? items.length : Math.ceil(items.length / 2), gap = 10, w = (this.CW - gap * (per - 1)) / per, h = 58;
    for (let i = 0; i < items.length; i += per) {
      this.ensure(h + 10);
      items.slice(i, i + per).forEach((k, j) => {
        const x = MARGIN + j * (w + gap), y = this.y - h;
        this.rect(x, y, w, h, COL.card); this.rect(x, y, 3, h, COL.teal);
        this.text(x + 11, y + h - 16, fit(String(k.label).toUpperCase(), 7, true, w - 16), 7, true, COL.grey);
        let size = 16; while (size > 9 && textW(k.value, size, true) > w - 16) size -= 1;
        this.text(x + 11, y + h - 36, fit(k.value, size, true, w - 16), size, true, COL.navy);
        if (k.note) this.text(x + 11, y + 9, fit(k.note, 7.5, false, w - 16), 7.5, false, COL.grey);
      });
      this.y -= h + 10;
    }
    this.y -= 4;
  }
  heading(b) {
    this.ensure(46);
    this.y -= 12;
    this.text(MARGIN, this.y - 13, fit(b.text, 13, true, this.CW), 13, true, COL.navy);
    this.rect(MARGIN, this.y - 20, 34, 2, COL.teal);
    this.y -= 30;
  }
  paragraph(b, size = 9.5, color = COL.text, indent = 0) {
    const lh = size * 1.4;
    for (const l of wrap(b.text, size, false, this.CW - indent)) { this.ensure(lh); this.y -= lh; this.text(MARGIN + indent, this.y + size * 0.3, l, size, false, color); }
    this.y -= 5;
  }
  note(b) { this.paragraph(b, 8, COL.grey); }
  bullets(b) {
    const size = 9.5, lh = size * 1.4;
    for (const it of b.items || []) {
      const lines = wrap(it, size, false, this.CW - 14);
      this.ensure(lh * Math.min(2, lines.length));
      lines.forEach((l, i) => { this.ensure(lh); this.y -= lh; if (i === 0) this.rect(MARGIN + 2, this.y + size * 0.3 + 2.2, 3.4, 3.4, COL.teal); this.text(MARGIN + 14, this.y + size * 0.3, l, size, false, COL.text); });
      this.y -= 3;
    }
    this.y -= 4;
  }
  barh(b) {
    const items = (b.items || []).filter(x => isFinite(x.value));
    if (!items.length) return;
    const size = 8, rowH = 16, barH = 10;
    if (b.title) { this.ensure(20 + rowH * Math.min(3, items.length)); this.text(MARGIN, this.y - 10, fit(b.title, 8.5, true, this.CW), 8.5, true, COL.grey); this.y -= 18; }
    const labelW = Math.min(this.CW * 0.34, Math.max(...items.map(x => textW(x.label, size, false))) + 8);
    const valW = Math.max(...items.map(x => textW(x.display, size, true))) + 8;
    const maxV = Math.max(...items.map(x => Math.abs(x.value)), 0) || 1, barW = this.CW - labelW - valW;
    for (const x of items) {
      this.ensure(rowH);
      const yb = this.y - rowH + (rowH - barH) / 2;
      this.text(MARGIN, yb + 2.5, fit(x.label, size, false, labelW - 6), size, false, COL.text);
      const w = Math.max(x.value ? 1.5 : 0, Math.abs(x.value) / maxV * barW);
      this.rect(MARGIN + labelW, yb, barW, barH, COL.zebra);
      if (w) this.rect(MARGIN + labelW, yb, w, barH, x.muted ? COL.muted : COL.teal);
      this.text(MARGIN + labelW + w + 4, yb + 2.5, x.display, size, true, COL.navy);
      this.y -= rowH;
    }
    this.y -= 8;
  }
  columns(b) {
    const items = b.items || [];
    if (!items.length) return;
    const chartH = 150, labelH = 16, axisW = 34, size = 7;
    this.ensure(chartH + labelH + 30);
    if (b.title) { this.text(MARGIN, this.y - 10, fit(b.title, 8.5, true, this.CW), 8.5, true, COL.grey); this.y -= 20; }
    const maxV = Math.max(...items.map(x => x.value), 0);
    const nice = v => { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p; return 10 * p; };
    const top = nice(maxV), x0 = MARGIN + axisW, w = this.CW - axisW, y0 = this.y - chartH;
    for (let i = 0; i <= 4; i++) {
      const yy = y0 + chartH * i / 4, v = top * i / 4;
      this.line(x0, yy, x0 + w, yy, i ? COL.light : COL.line, i ? 0.5 : 0.8);
      this.textR(x0 - 4, yy - 2.5, fmtNum(v, v % 1 ? 1 : 0), size, false, COL.grey);
    }
    const slot = w / items.length, bw = Math.max(1, Math.min(34, slot * 0.68));
    const every = Math.max(1, Math.ceil(items.length / Math.max(1, Math.floor(w / 36))));
    items.forEach((x, i) => {
      const cx = x0 + slot * i + slot / 2, h = top ? Math.max(0, x.value) / top * chartH : 0;
      if (h) this.rect(cx - bw / 2, y0, bw, h, COL.teal);
      if (items.length <= 18 && x.value) this.textC(cx, y0 + h + 3, fit(x.display, size, false, slot + 6), size, false, COL.navy);
      if (i % every === 0) this.textC(cx, y0 - 10, fit(x.label, size, false, slot * every - 2), size, false, COL.grey);
    });
    this.y = y0 - labelH - 10;
  }
  table(b) {
    const header = b.header || [], cols = header.length;
    if (!cols) return;
    const fs = b.fontSize || 8, pad = 3.5, lh = fs * 1.28, maxLines = b.maxLines || 4;
    const rows = b.rows || [], align = b.align || [];
    let w;
    if (b.weights) { const tw = b.weights.reduce((a, x) => a + x, 0); w = b.weights.map(x => x / tw * this.CW); }
    else {
      const sample = rows.slice(0, 80);
      w = header.map((h, i) => Math.min(this.CW * 0.42, Math.max(textW(h, fs, true), ...sample.map(r => textW(String(r[i] ?? ""), fs, false))) + 2 * pad + 1));
      w = w.map(x => Math.max(x, Math.min(40, this.CW / cols)));
      const tot = w.reduce((a, x) => a + x, 0);
      if (tot > this.CW) { const fixed = w.map((x, i) => align[i] === "r" ? x : 0), fsum = fixed.reduce((a, x) => a + x, 0); const scale = Math.max(0.2, (this.CW - fsum) / Math.max(1, tot - fsum)); w = w.map((x, i) => align[i] === "r" ? x : x * scale); const t2 = w.reduce((a, x) => a + x, 0); if (t2 > this.CW) w = w.map(x => x * this.CW / t2); }
      else w = w.map(x => x * this.CW / tot);
    }
    const drawHeader = () => {
      const hl = header.map((h, i) => wrap(h, fs, true, w[i] - 2 * pad, 2));
      const hh = Math.max(...hl.map(l => l.length)) * lh + 2 * pad;
      this.ensure(hh + lh + 2 * pad);
      this.rect(MARGIN, this.y - hh, this.CW, hh, COL.light);
      let x = MARGIN;
      hl.forEach((lines, i) => { lines.forEach((l, k) => { const yy = this.y - pad - (k + 1) * lh + fs * 0.3; if (align[i] === "r") this.textR(x + w[i] - pad, yy, l, fs, true, COL.navy); else this.text(x + pad, yy, l, fs, true, COL.navy); }); x += w[i]; });
      this.y -= hh;
    };
    const drawRow = (r, ri, bold = false) => {
      const cl = r.map((v, i) => i < cols ? wrap(String(v ?? ""), fs, bold, w[i] - 2 * pad, maxLines) : []);
      const rh = Math.max(1, ...cl.map(l => l.length)) * lh + 2 * pad;
      if (this.y - rh < this.bottom()) { this.addPage(this.landscape); drawHeader(); }
      if (bold) this.rect(MARGIN, this.y - rh, this.CW, rh, COL.card); else if (ri % 2) this.rect(MARGIN, this.y - rh, this.CW, rh, COL.zebra);
      let x = MARGIN;
      cl.forEach((lines, i) => { lines.forEach((l, k) => { const yy = this.y - pad - (k + 1) * lh + fs * 0.3; if (align[i] === "r") this.textR(x + w[i] - pad, yy, l, fs, bold, COL.text); else this.text(x + pad, yy, l, fs, bold, COL.text); }); x += w[i]; });
      this.line(MARGIN, this.y - rh, MARGIN + this.CW, this.y - rh, COL.line, 0.4);
      this.y -= rh;
    };
    drawHeader();
    const rowH = r => Math.max(1, ...r.map((v, i) => i < cols ? wrap(String(v ?? ""), fs, false, w[i] - 2 * pad, maxLines).length : 1)) * lh + 2 * pad;
    rows.forEach((r, i) => {
      if (b.total && i === rows.length - 1 && i > 0 && this.y - rowH(r) - rowH(b.total) < this.bottom()) { this.addPage(this.landscape); drawHeader(); }
      drawRow(r, i);
    });
    if (b.total) drawRow(b.total, 0, true);
    this.y -= 10;
  }
}
async function deflate(bytes) {
  if (typeof CompressionStream === "undefined") return null;
  try { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer()); } catch { return null; }
}
function utf16Hex(s) { let h = "FEFF"; for (const ch of String(s)) { const c = ch.codePointAt(0); if (c <= 0xFFFF) h += c.toString(16).padStart(4, "0"); } return "<" + h + ">"; }

const BLOCKS = new Set(["kpis", "heading", "paragraph", "note", "bullets", "barh", "columns", "table"]);
/** Renders a report spec (from buildReport) to PDF bytes. */
export async function renderReportPdf(spec) {
  const doc = new Doc(spec.title || "Report");
  doc.addPage(false, true);
  let first = true;
  const blocks = spec.blocks || [];
  const minH = b => !b ? 0 : b.type === "columns" ? 215 : b.type === "barh" ? 26 + 16 * Math.min(4, (b.items || []).length) : b.type === "table" ? 60 : b.type === "kpis" ? 70 : b.type === "bullets" || b.type === "paragraph" || b.type === "note" ? 30 : 0;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === "heading") doc.ensure(46 + minH(blocks[i + 1]));
    if (b.type === "title") { if (first) doc.titleBlock(b); }
    else if (b.type === "pagebreak") doc.addPage(Boolean(b.landscape));
    else if (BLOCKS.has(b.type)) doc[b.type](b);
    first = false;
  }
  const now = new Date(), stamp = MONTHS[now.getMonth()] + " " + now.getDate() + ", " + now.getFullYear();
  doc.pages.forEach((p, i) => {
    doc.p = p;
    doc.line(MARGIN, 30, p.W - MARGIN, 30, COL.line, 0.5);
    doc.text(MARGIN, 19, fit("Generated by OFFIC8 · " + stamp + (spec.source ? " · " + spec.source : ""), 7, false, p.W - 2 * MARGIN - 70), 7, false, COL.grey);
    doc.textR(p.W - MARGIN, 19, "Page " + (i + 1) + " of " + doc.pages.length, 7, false, COL.grey);
  });
  const enc = new TextEncoder(), parts = [], offsets = [];
  let size = 0;
  const add = x => { const b = typeof x === "string" ? enc.encode(x) : x; parts.push(b); size += b.length; };
  add("%PDF-1.4\n"); add(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]));
  const obj = (n, body) => { offsets[n] = size; add(n + " 0 obj\n"); if (typeof body === "string") add(body); else body.forEach(add); add("\nendobj\n"); };
  const kids = doc.pages.map((_, i) => (6 + i * 2) + " 0 R").join(" ");
  const d = now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, "<< /Type /Pages /Kids [" + kids + "] /Count " + doc.pages.length + " >>");
  obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  obj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  obj(5, "<< /Title " + utf16Hex(spec.title || "Report") + " /Producer (OFFIC8 report maker) /CreationDate (D:" + d + "Z) >>");
  for (let i = 0; i < doc.pages.length; i++) {
    const p = doc.pages[i], pid = 6 + i * 2;
    const raw = enc.encode(p.ops.join("\n")), z = await deflate(raw);
    obj(pid, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + p.W + " " + p.H + "] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents " + (pid + 1) + " 0 R >>");
    obj(pid + 1, ["<< /Length " + (z || raw).length + (z ? " /Filter /FlateDecode" : "") + " >>\nstream\n", z || raw, "\nendstream"]);
  }
  const count = 6 + doc.pages.length * 2, xref = size;
  let x = "xref\n0 " + count + "\n0000000000 65535 f \n";
  for (let i = 1; i < count; i++) x += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  add(x + "trailer\n<< /Size " + count + " /Root 1 0 R /Info 5 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
  const out = new Uint8Array(size);
  let o = 0; for (const b of parts) { out.set(b, o); o += b.length; }
  return out;
}
