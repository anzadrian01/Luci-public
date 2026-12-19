// LUCI's Groq keys and her ears.
// groqKeys: every Groq key that is set, TTS keys first, so voice and transcription rotate to the next key
// when one is out of quota. songFacts: what LUCI hears in an audio file the user sends (lyrics from Groq Whisper,
// tempo, mood and structure from Gemini listening to it).

const str = (v, n) => String(v ?? "").trim().slice(0, n);
const numbered = base => [base, ...Array.from({ length: 8 }, (_, i) => base + "_" + (i + 2))];

// Order: GROQ_API_KEY_TTS, GROQ_API_KEY_TTS_2..9, then GROQ_API_KEY, GROQ_API_KEY_2..9 (or the reverse when ttsFirst is false). Same key set twice counts once.
export function groqKeys(env, ttsFirst = true) {
  const names = ttsFirst ? [...numbered("GROQ_API_KEY_TTS"), ...numbered("GROQ_API_KEY")] : [...numbered("GROQ_API_KEY"), ...numbered("GROQ_API_KEY_TTS")];
  const seen = new Set(), out = [];
  for (const name of names) { const key = str(env[name], 300); if (key && !seen.has(key)) { seen.add(key); out.push({ name, key }); } }
  return out;
}

// Keys that answered "out of quota" stay skipped until Groq's retry time (or 10 minutes), per Worker instance.
const resting = new Map();
const restKey = (name, res) => {
  const ra = Number(res?.headers?.get?.("retry-after"));
  resting.set(name, Date.now() + (Number.isFinite(ra) && ra > 0 ? Math.min(ra, 6 * 3600) * 1000 : 600000));
};
// A key is passed over on 429 (limit), 401/403 (bad or blocked key) and 5xx; any other error is about the request itself.
const rotates = status => status === 429 || status === 401 || status === 403 || status >= 500;

// Runs job(key) on each Groq key in turn. job returns a Response-like {ok,status} or throws.
// Returns the first good result; if every key is out, throws with each key's error.
export async function withGroqKey(env, job, { ttsFirst = true, label = "Groq" } = {}) {
  const keys = groqKeys(env, ttsFirst);
  if (!keys.length) throw Error(label + ": no Groq key is set (GROQ_API_KEY_TTS or GROQ_API_KEY).");
  const now = Date.now();
  const ready = keys.filter(k => !(resting.get(k.name) > now));
  const order = ready.length ? ready : keys; // all resting: try them all anyway, one may be back
  const errors = [];
  for (const k of order) {
    try {
      const out = await job(k.key, k.name);
      if (out && out.rotate) { restKey(k.name, out.res); errors.push(k.name + ": " + out.error); continue; }
      resting.delete(k.name);
      return out;
    } catch (e) {
      if (e && e.groqStatus && rotates(e.groqStatus)) { restKey(k.name, e.res); errors.push(k.name + ": " + String(e.message || e).slice(0, 160)); continue; }
      throw e;
    }
  }
  throw Object.assign(Error(label + ": every Groq key is out for now (" + errors.join(" | ") + ")"), { allOut: true });
}

export async function groqError(r, label) {
  const t = await r.text().catch(() => ""); let m = t; try { m = JSON.parse(t).error?.message || t; } catch {}
  return Object.assign(Error(label + " " + r.status + ": " + String(m).slice(0, 160)), { groqStatus: r.status, res: r });
}

// ---------- listening to audio ----------
export const isAudio = (name, type) => /^audio\//i.test(String(type || "")) || /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm|weba)$/i.test(String(name || ""));
const mmss = s => { s = Math.max(0, Math.round(Number(s) || 0)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
const mimeFor = (name, type) => /^audio\//i.test(type || "") ? type : ({ mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", webm: "audio/webm", weba: "audio/webm" })[String(name).split(".").pop().toLowerCase()] || "audio/mpeg";

async function whisper(env, bytes, name, type) {
  if (bytes.length > 25 * 1024 * 1024) throw Error("the file is over Groq's 25 MB limit for lyrics");
  return withGroqKey(env, async key => {
    const fd = new FormData();
    fd.append("file", new Blob([bytes], { type: mimeFor(name, type) }), name || "song.mp3");
    fd.append("model", str(env.LUCI_SONG_STT_MODEL, 80) || "whisper-large-v3");
    fd.append("response_format", "verbose_json");
    const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { authorization: "Bearer " + key }, body: fd, signal: AbortSignal.timeout(90000) });
    if (!r.ok) throw await groqError(r, "Groq Whisper");
    return r.json();
  }, { ttsFirst: false, label: "Lyrics" });
}

function b64(bytes) {
  let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const gemKeys = env => [...new Set(["GEMINI_API_KEY", ...Array.from({ length: 8 }, (_, i) => "GEMINI_API_KEY_" + (i + 2))].map(n => str(env[n], 300)).filter(Boolean))];
const LISTEN = "Listen to this whole song and describe only what you actually hear. Answer in short labelled lines:\n"
  + "Tempo: about how many BPM, and whether it feels slow, mid or fast.\nKey: if you can tell, else say not sure.\nMood:\nGenre:\nInstruments:\nVocals: who sings and how.\n"
  + "Structure: each section (intro, verse, pre-chorus, chorus, bridge, outro) with its start time as m:ss.\nEnergy: how it builds and drops over the song.\n"
  + "Don't write out the lyrics. Say not sure for anything you can't hear clearly.";
async function geminiListen(env, bytes, name, type) {
  if (bytes.length > 14 * 1024 * 1024) throw Error("the file is over 14 MB, too big to send for listening");
  const keys = gemKeys(env); if (!keys.length) throw Error("no Gemini key is set");
  const model = str(env.LUCI_AUDIO_MODEL, 80) || "gemini-2.5-flash";
  const body = JSON.stringify({ contents: [{ role: "user", parts: [{ inline_data: { mime_type: mimeFor(name, type), data: b64(bytes) } }, { text: LISTEN }] }], generationConfig: { temperature: 0.2 } });
  const errors = [];
  for (const key of keys) {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(key), { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(90000) });
    const d = await r.json().catch(() => ({}));
    if (r.ok) { const t = (d.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("").trim(); if (t) return t; errors.push("no answer"); continue; }
    errors.push(r.status + " " + String(d.error?.message || "").slice(0, 120));
    if (!(r.status === 429 || r.status === 403 || r.status >= 500)) break;
  }
  throw Error("Gemini listening failed (" + errors.join(" | ") + ")");
}

// Text for LUCI's prompt about one audio file. Cached in R2 (luci/listened/) once both parts worked, so a song is only analysed once.
export async function songFacts(env, obj, item) {
  const name = String(item.name || item.key || "audio"), type = String(item.type || obj.httpMetadata?.contentType || "");
  const cacheKey = "luci/listened/" + String(item.key).replace(/^\/+/, "") + ".txt";
  try { const c = await env.FILES?.get(cacheKey); if (c) return await c.text(); } catch {}
  const bytes = new Uint8Array(await obj.arrayBuffer());
  const [lyr, ear] = await Promise.allSettled([whisper(env, bytes, name, type), geminiListen(env, bytes, name, type)]);
  const lines = ["AUDIO FILE: " + name + " (you listened to it; the parts below are what you heard)"];
  if (lyr.status === "fulfilled") {
    const d = lyr.value || {};
    if (d.duration) lines.push("Length: " + mmss(d.duration) + (d.language ? " · language heard: " + d.language : ""));
    const segs = Array.isArray(d.segments) ? d.segments : [];
    const words = segs.length ? segs.map(s => "[" + mmss(s.start) + "] " + String(s.text || "").trim()).filter(x => x.length > 8).join("\n") : String(d.text || "").trim();
    lines.push("Lyrics as heard (speech-to-text, may have mistakes):\n" + (words.slice(0, 9000) || "(no words heard: it may be instrumental)"));
  } else lines.push("Lyrics: couldn't transcribe (" + String(lyr.reason?.message || lyr.reason).slice(0, 200) + ")");
  if (ear.status === "fulfilled") lines.push("How it sounds:\n" + ear.value.slice(0, 4000));
  else lines.push("Tempo, mood and structure: couldn't listen (" + String(ear.reason?.message || ear.reason).slice(0, 200) + ")");
  lines.push("Use only what's above about this song. If a part says couldn't, tell the user that part is missing instead of guessing it.");
  const text = lines.join("\n");
  if (lyr.status === "fulfilled" && ear.status === "fulfilled") { try { await env.FILES?.put(cacheKey, text, { httpMetadata: { contentType: "text/plain; charset=utf-8" } }); } catch {} }
  return text;
}
