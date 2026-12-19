// Bundles the HTML pages into JS modules so the Worker can serve them without static assets.
// Run after editing luci-face.html or luci-3d.html:  node scripts/build-3d-page.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
for (const [src, out, name] of [["luci-3d.html", "luci-3d-page.js", "LUCI_3D_HTML"], ["luci-face.html", "luci-face-page.js", "LUCI_FACE_HTML"]]) {
  const html = readFileSync(join(root, src), "utf8");
  writeFileSync(join(root, out), "// Generated from " + src + " by scripts/build-3d-page.mjs. Edit the .html, not this file.\nexport const " + name + " = " + JSON.stringify(html) + ";\n");
  console.log(out + " written (" + html.length + " chars)");
}
