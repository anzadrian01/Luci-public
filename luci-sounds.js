// LUCI's alarm sounds: spoken clips in her voice that the user picks for an alarm. The page makes each clip once
// (Groq Orpheus first, Gemini as the backup) and uploads it here; LUCI Live keeps a copy on the phone.
// Built in: "wake" (the user's wake-up script, made by the page) and "tone" (the phone's normal alarm tone, no file).
const str = (v, n = 500) => String(v ?? "").trim().slice(0, n);
const now = () => new Date().toISOString();
export const BUILTIN = { tone: "Plain alarm tone", wake: "Wake-up script" };
const ready = new WeakSet();
async function table(env) {
  if (ready.has(env.DB)) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS luci_sounds(id TEXT PRIMARY KEY, name TEXT NOT NULL, script TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '', voice TEXT NOT NULL DEFAULT '', bytes INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)").run();
  ready.add(env.DB);
}
const objectKey = id => "luci/sounds/" + id + ".wav";
const madeWith = s => !s.provider ? "" : s.provider.split(",").map(p => p === "groq" ? "Groq Orpheus" + (s.voice ? " (" + s.voice + ")" : "") : p === "gemini" ? "Gemini (backup voice)" : p === "google-cloud-tts" ? "Google Chirp (backup voice)" : p).join(" + ");

export async function listSounds(env) {
  await table(env);
  const r = await env.DB.prepare("SELECT id,name,script,provider,voice,bytes,created_at,updated_at FROM luci_sounds ORDER BY CASE id WHEN 'wake' THEN 0 ELSE 1 END, created_at").all();
  const rows = (r.results || []).map(s => ({ ...s, made_with: madeWith(s) }));
  if (!rows.some(s => s.id === "wake")) rows.unshift({ id: "wake", name: BUILTIN.wake, script: "", provider: "", voice: "", bytes: 0, made_with: "", pending: true });
  return [{ id: "tone", name: BUILTIN.tone, script: "", provider: "", voice: "", bytes: 0, made_with: "the phone's own alarm tone" }].concat(rows);
}

// A name from chat or the model ("the wake-up script", "Plain tone", "boss mode") -> a sound id, or null.
export async function findSound(env, name) {
  const n = str(name, 80).toLowerCase().replace(/^(the|my)\s+/, "").replace(/\s+(sound|clip|alarm sound|voice|message)$/, "").trim();
  if (!n) return null;
  if (/^(plain|normal|regular|default)?\s*(alarm\s*)?(tone|ring(tone)?|beep)$/.test(n)) return "tone";
  if (/^wake[- ]?up( script| talk| voice)?$|^(my )?script$/.test(n)) return "wake";
  const all = await listSounds(env);
  const hit = all.find(s => s.id === n || s.name.toLowerCase() === n) || all.find(s => s.name.toLowerCase().includes(n)) || all.find(s => n.includes(s.name.toLowerCase()));
  return hit ? hit.id : null;
}
export async function soundName(env, id) {
  if (!id) return "";
  if (id === "tone") return BUILTIN.tone;
  await table(env);
  const r = await env.DB.prepare("SELECT name FROM luci_sounds WHERE id=?").bind(id).first().catch(() => null);
  return r?.name || BUILTIN[id] || "";
}
export async function soundsPrompt(env) {
  const all = await listSounds(env).catch(() => []);
  return "\n\nALARM SOUNDS: saved sounds for alarms: " + all.map(s => s.name).join(", ") + ". When the user asks for an alarm or reminder with one of them (\"remind me at 6 AM with the wake-up script\"), add \"sound\":\"its name\" to clock.create. Without one, the alarm plays its usual sound.";
}

export async function soundsRoute(req, env, url) {
  if (!url.pathname.startsWith("/api/sounds")) return null;
  const j = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  await table(env);
  const parts = url.pathname.split("/").filter(Boolean); // api, sounds, id?, audio?
  const id = parts[2] ? decodeURIComponent(parts[2]) : "";
  try {
    if (!id && req.method === "GET") return j({ items: await listSounds(env) });
    if (!id && req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      const sid = b.id === "wake" ? "wake" : crypto.randomUUID().slice(0, 12).replace(/-/g, "");
      const name = sid === "wake" ? BUILTIN.wake : str(b.name, 60);
      if (!name) return j({ error: "Give the sound a name." }, 400);
      let raw; try { raw = Uint8Array.from(atob(String(b.audio || "")), c => c.charCodeAt(0)); } catch { return j({ error: "The clip isn't valid audio." }, 400); }
      if (raw.length < 2000 || raw.length > 12 * 1024 * 1024 || String.fromCharCode(...raw.slice(0, 4)) !== "RIFF") return j({ error: "The clip must be a WAV under 12 MB." }, 400);
      if (sid !== "wake") { const dup = await env.DB.prepare("SELECT id FROM luci_sounds WHERE lower(name)=lower(?)").bind(name).first(); if (dup) return j({ error: "There's already a sound called " + name + "." }, 409); }
      await env.FILES.put(objectKey(sid), raw, { httpMetadata: { contentType: "audio/wav" } });
      const provider = [...new Set(String(b.provider || "").toLowerCase().split(/[\s,]+/).filter(p => /^[a-z-]{2,20}$/.test(p)))].join(",");
      await env.DB.prepare("INSERT INTO luci_sounds(id,name,script,provider,voice,bytes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET script=excluded.script,provider=excluded.provider,voice=excluded.voice,bytes=excluded.bytes,updated_at=excluded.updated_at")
        .bind(sid, name, str(b.script, 4000), provider, str(b.voice, 40), raw.length, now(), now()).run();
      const s = (await listSounds(env)).find(x => x.id === sid);
      return j({ ok: true, item: s });
    }
    if (id && parts[3] === "audio" && req.method === "GET") {
      const o = await env.FILES.get(objectKey(id));
      if (!o) return j({ error: "That sound has no clip yet." }, 404);
      return new Response(o.body, { headers: { "content-type": "audio/wav", "cache-control": "private, max-age=86400" } });
    }
    if (id && !parts[3] && req.method === "PATCH") {
      if (id === "wake" || id === "tone") return j({ error: "The built-in sounds keep their names." }, 400);
      const b = await req.json().catch(() => ({})), name = str(b.name, 60);
      if (!name) return j({ error: "Give the sound a name." }, 400);
      const r = await env.DB.prepare("UPDATE luci_sounds SET name=?,updated_at=? WHERE id=?").bind(name, now(), id).run();
      return r.meta?.changes ? j({ ok: true }) : j({ error: "No such sound." }, 404);
    }
    if (id && !parts[3] && req.method === "DELETE") {
      if (id === "wake" || id === "tone") return j({ error: "The built-in sounds can't be deleted." }, 400);
      await env.DB.prepare("DELETE FROM luci_sounds WHERE id=?").bind(id).run();
      await env.FILES.delete(objectKey(id)).catch(() => {});
      await env.DB.prepare("UPDATE luci_alarms SET sound='' WHERE sound=?").bind(id).run().catch(() => {}); // those alarms go back to their usual sound
      return j({ ok: true });
    }
  } catch (e) { return j({ error: str(e?.message || e, 300) }, 500); }
  return j({ error: "Not found." }, 404);
}
