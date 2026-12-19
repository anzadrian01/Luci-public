// LUCI spreadsheet facts: read an .xlsx / .csv and work out the numbers exactly, so the AI answers
// questions (totals, averages, top 10, totals by group) from computed figures instead of adding up
// rows itself. Everything here runs in the Worker; no AI tokens are spent on the arithmetic.
import { readWorkbook, profileTable, workbookText, toNumber, fmtNum, formatCell } from "./sheet-engine.js";

export const SHEET_RE = /\.(xlsx|xlsm|csv|tsv)$/i;
export const isSheet = (name, type) => SHEET_RE.test(String(name || "")) || /spreadsheetml|text\/csv|excel/i.test(String(type || ""));

const n2 = x => (x === null || x === undefined || !isFinite(x)) ? "" : fmtNum(Math.round(x * 100) / 100);

function groupSums(rows, gi, mi) {
  const m = new Map();
  for (const r of rows) {
    const v = r[gi];
    const label = v === null || v === undefined || String(v).trim() === "" ? "(blank)" : String(v instanceof Date ? v.toISOString().slice(0, 10) : v).trim().replace(/\s+/g, " ");
    const key = label.toLowerCase();
    let e = m.get(key); if (!e) m.set(key, e = { label, count: 0, sum: 0 });
    e.count++;
    if (mi >= 0) { const x = toNumber(r[mi]); if (x !== null) e.sum += x; }
  }
  return [...m.values()];
}

/** Exact facts for one workbook, as compact text for an AI prompt. */
export async function sheetFacts(bytes, fileName, maxChars = 14000) {
  const wb = await readWorkbook(bytes, fileName);
  let out = "SPREADSHEET: " + fileName + " — " + wb.sheets.length + " sheet(s). Figures below were computed exactly by LUCI; quote them, do not recompute from sample rows.\n";
  for (const s of wb.sheets) {
    const p = profileTable(s);
    out += "\n## Sheet \"" + s.name + "\" — " + p.rows + " data rows\nColumns:\n";
    for (const c of p.columns) {
      if (c.type === "empty") { out += "- " + c.name + ": empty\n"; continue; }
      let line = "- " + c.name + " (" + c.type + (c.role !== c.type ? ", " + c.role : "") + "; filled " + c.filled + "/" + p.rows + "; " + c.unique + " distinct)";
      if (c.type === "number") line += ": total " + n2(c.sum) + ", average " + n2(c.avg) + ", min " + n2(c.min) + ", max " + n2(c.max);
      if (c.type === "date") line += ": from " + c.min.toISOString().slice(0, 10) + " to " + c.max.toISOString().slice(0, 10);
      if ((c.role === "category" || c.type === "text") && c.top?.length) line += "; most common: " + c.top.slice(0, 6).map(([l, k]) => l + " (" + k + ")").join(", ");
      out += line + "\n";
    }
    // totals by group: up to 3 category columns × up to 3 number columns, top 10 each
    const cats = p.columns.filter(c => c.role === "category").slice(0, 3);
    const measures = p.columns.filter(c => c.role === "measure").slice(0, 3);
    for (const g of cats) {
      const counts = groupSums(s.rows, g.index, -1).sort((a, b) => b.count - a.count);
      out += "Rows by " + g.name + " (" + counts.length + " groups): " + counts.slice(0, 10).map(e => e.label + " " + e.count).join("; ") + (counts.length > 10 ? "; …" : "") + "\n";
      for (const m of measures) {
        const sums = groupSums(s.rows, g.index, m.index).sort((a, b) => b.sum - a.sum);
        out += "Total " + m.name + " by " + g.name + ": " + sums.slice(0, 10).map(e => e.label + " " + n2(e.sum)).join("; ") + (sums.length > 10 ? "; … (" + sums.length + " groups)" : "") + "\n";
      }
    }
    // top 10 rows by the main number column (money-like name first, else the largest total)
    const allM = p.columns.filter(c => c.role === "measure");
    const main = allM.find(c => /amount|total|sales|revenue|price|cost|value|income|halaga|bayad|gross|net/i.test(c.name)) || [...allM].sort((a, b) => Math.abs(b.sum) - Math.abs(a.sum))[0];
    if (main) {
      const m = main, idx = s.rows.map((r, i) => [toNumber(r[m.index]), i]).filter(([x]) => x !== null).sort((a, b) => b[0] - a[0]).slice(0, 10);
      out += "Top " + idx.length + " rows by " + m.name + ":\n";
      for (const [, i] of idx) out += "  " + s.header.map((h, j) => h + "=" + formatCell(s.rows[i][j], p.columns[j])).filter(x => !/=$/.test(x)).join(" | ").slice(0, 400) + "\n";
    }
    if (out.length > maxChars * 0.7) break;
  }
  const room = maxChars - out.length;
  if (room > 1500) out += "\nFIRST ROWS (sample only):\n" + workbookText(wb, room - 200);
  return out.slice(0, maxChars);
}
