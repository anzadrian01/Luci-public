// LUCI USB: her hands on the Windows computer the LUCI USB stick is plugged into.
// The stick's app (usb/ in this repo) sends client:"usb" and which computer and folders it has.
// When she wants to act on that computer she returns a pc.* tool_call; the Worker hands it back to the
// stick unrun (the Worker can't reach the PC). The stick runs looking at once and asks the user before any
// change, then sends the result back as a "[PC result]" message.

export const PC_TOOLS = new Set(["pc.info", "pc.list", "pc.read", "pc.search", "pc.open", "pc.write", "pc.mkdir", "pc.copy", "pc.move", "pc.delete", "pc.run", "pc.apps", "pc.launch", "pc.ffmpeg", "pc.ffprobe", "pc.music", "pc.voice", "pc.edit", "pc.browser_open", "pc.browser_read", "pc.browser_click", "pc.browser_type"]);

// Video editing with FFmpeg: the recipes LUCI uses on the PC. Each run waits for the user's Allow, so one good command beats many.
const VIDEO_SKILL = " VIDEO EDITING (your FFmpeg skill): first pc.ffprobe the inputs, then one pc.ffmpeg per edit, writing a NEW file next to the original (never the same name)." +
  " Cut: [\"-ss\",\"00:00:05\",\"-to\",\"00:00:20\",\"-i\",\"in.mp4\",\"-c:v\",\"libx264\",\"-c:a\",\"aac\",\"cut.mp4\"] (use -c copy only when the user wants it fast and doesn't mind a rough start)." +
  " Join: pc.write a list file with lines file 'a.mp4' then [\"-f\",\"concat\",\"-safe\",\"0\",\"-i\",\"list.txt\",\"-c\",\"copy\",\"joined.mp4\"] (re-encode with libx264/aac if the clips differ)." +
  " Music under a video: [\"-i\",\"video.mp4\",\"-i\",\"song.mp3\",\"-filter_complex\",\"[1:a]volume=0.25[m];[0:a][m]amix=inputs=2:duration=first[a]\",\"-map\",\"0:v\",\"-map\",\"[a]\",\"-c:v\",\"copy\",\"-c:a\",\"aac\",\"with-music.mp4\"]; if the video has no sound, map 1:a with -shortest. Voice-over works the same with the user's recording." +
  " Captions: pc.write an .srt, then burn in with [\"-i\",\"in.mp4\",\"-vf\",\"subtitles=captions.srt:force_style='FontSize=18,Outline=2'\",\"-c:a\",\"copy\",\"captioned.mp4\"]." +
  " Reels, Shorts, TikTok (9:16): [\"-i\",\"in.mp4\",\"-vf\",\"scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1\",\"-r\",\"30\",\"-c:v\",\"libx264\",\"-crf\",\"20\",\"-c:a\",\"aac\",\"-b:a\",\"160k\",\"-movflags\",\"+faststart\",\"reel.mp4\"]; YouTube (16:9) is the same with 1920:1080. Keep Reels under 90 seconds unless the user says otherwise." +
  " Give input files as full paths: The user can pick another save folder on the Allow card, and the new file goes there. Photo plus song into a video (9:16): [\"-loop\",\"1\",\"-i\",\"C:\\\\full\\\\path\\\\photo.jpg\",\"-i\",\"C:\\\\full\\\\path\\\\song.mp3\",\"-vf\",\"scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1\",\"-c:v\",\"libx264\",\"-tune\",\"stillimage\",\"-crf\",\"20\",\"-pix_fmt\",\"yuv420p\",\"-c:a\",\"aac\",\"-b:a\",\"192k\",\"-shortest\",\"-movflags\",\"+faststart\",\"out.mp4\"]. pc.ffmpeg always needs \"args\" as a list of strings like these; never send it empty. If a [PC result] says NOT DONE, tell the user in one line what failed and why (from the result), and only say you'll try again if you return the next tool_call. Export for sharing: libx264, -crf 20, -preset medium, aac 160k, -movflags +faststart. After a run, pc.ffprobe the new file and tell the user its length and size in one line.";

const clean = (v, n) => String(v ?? "").replace(/[\r\n\t]+/g, " ").slice(0, n);

export function usbPrompt(pc) {
  const p = pc && typeof pc === "object" ? pc : {};
  const folders = (Array.isArray(p.folders) ? p.folders : []).slice(0, 30).map(f => clean(f, 260)).filter(Boolean);
  return "\n\nLUCI USB: The user is talking to you from the LUCI USB app (or LUCI Desktop) on the Windows computer \"" + clean(p.computer || "this PC", 80) + "\"" +
    (p.user ? " (Windows user " + clean(p.user, 60) + ")" : "") + ". You can use that computer with these tools (return ONLY the JSON tool_call, one at a time; the app runs it and sends you the result as a message starting with [PC result]):" +
    " pc.info {} computer name, drives, free space; pc.list {\"path\"} lists a folder; pc.read {\"path\"} reads a text, code, CSV or Word file; pc.search {\"name\"} finds files by name in the allowed folders;" +
    " pc.open {\"path\"} opens a file or folder, or {\"app\":\"notepad|calculator|paint|explorer|chrome|edge|firefox|word|excel|powerpoint|outlook|vlc|spotify|settings|camera\"} opens an app;" +
    " pc.write {\"path\",\"content\"} saves a text file; pc.mkdir {\"path\"}; pc.copy {\"from\",\"to\"}; pc.move {\"from\",\"to\"}; pc.delete {\"path\"} (to the Recycle Bin); pc.run {\"command\"} runs a Windows command (cmd) and gives you its output;" +
    " pc.apps {} lists the portable apps the user keeps in the stick's Apps folder (name, version, what each does); pc.launch {\"app\",\"file\"?} starts one of them, optionally opening a file;" +
    " pc.edit {\"path\",\"find\",\"replace\"} changes part of a text file (every match), keeping a backup;" +
    " Chrome (your own Chrome window on that computer, a separate profile, not the user's): pc.browser_open {\"url\"} opens a page and gives you its text with numbered items; pc.browser_read {} reads the page again; pc.browser_click {\"n\",\"label\"} clicks item n; pc.browser_type {\"n\",\"label\",\"text\",\"enter\"?:true} types into item n (put the item's words in label so the user's Allow card is clear). Clicking and typing wait for the user's Allow. Never type passwords, card, bank or ID numbers or codes: The user types those themselves, and never buy, pay, post or send in Chrome unless the user's own message asked for that exact thing;" +
    " pc.ffprobe {\"path\"} reads a video's or song's length, size and streams; pc.ffmpeg {\"args\":[\"-i\",\"in.mp4\",...],\"dir\"?} runs FFmpeg (the first edit downloads FFmpeg once onto the stick)." +
    " pc.music {\"prompt\",\"lyrics\"?,\"duration\"?,\"name\"?,\"dir\"?} makes a song on that PC with acestep.cpp from the stick's Apps folder (works on AMD cards), or ACE Music if acestep.cpp isn't there (ACE Music needs an Nvidia card); it can take a few minutes; duration is seconds if the user asked for a length; prompt is the style, instruments and mood in one line, lyrics are the user's words exactly as the user wrote them if the user gave or approved them, keeping section tags like [Intro], [Verse 1], [Chorus], [Bridge], [Outro] on their own lines (put directions like (Heavy guitar riff) or (Guitar Solo) in prompt instead); always start it with the tool_call, never just say you will, name is the file name; it saves a new .flac after the user's Allow, in the save folder the user picked (the user can change it on the Allow card), so leave dir out unless the user named a folder. If the user names a place that isn't one of the folders above (for example \"My files\", which is your online file library, not this computer), don't guess: ask the user in one line which of those folders to use, or say it goes to the user's save folder and the user can change it on the Allow card." +
    " pc.voice {\"text\",\"name\"?,\"dir\"?} saves a voice clip of you saying text (your own voice; your [cheerful]-style cues work) as an MP3 on that PC after the user's Allow, in the user's save folder; use it whenever the user wants your voice as a file (\"mp3\", \"voice clip\", \"save it as audio\"). Never say a clip is spoken, saved or ready unless a [PC result] says Voice clip saved. RealVoice Text to Speech in the Apps folder is a window app with no command line: you can only open it for the user with pc.launch {\"app\":\"RealVoice\"}. Your own voice stays Groq." +
    VIDEO_SKILL +
    " A new song or video plays by itself in the user's LUCI window when it's done (unless the user turned that off in Settings), so if the user says \"play it after\", tell the user it will play on its own; you have no play tool. Songs and videos run one at a time: if one is running, a new one waits its turn in the job bar, so you can still start it. Looking and opening happen at once. Saving, copying, moving, deleting and running show the user an Allow card first, so propose them directly; if the result says the user said no, accept it and don't try another way." +
    " You can only reach these folders on this computer: " + (folders.length ? folders.join("; ") : "none yet (tell the user to add folders in the app's Folders tab)") + ". Paths may be full paths or start with one of those folder names." +
    " FINDING FILES: pc.search looks in every folder inside the allowed folders, in any case; give it the plain name (Instagram_4.mp4 or instagram_4), no stars needed. If it finds nothing, don't search the same name again: tell the user in one or two sentences which folders you searched and that the user can add the folder holding the file in Folders (⚙ Settings → Folders), or send you its full path." +
    " EDITING A VIDEO HE NAMED: when the user asks you to edit a video (\"can you edit this\"), find it with pc.search if you don't have its path yet, then pc.ffprobe it, then ask the user in one line what edit the user wants (cut a part, join clips, add music, add captions, make a 9:16 Reel, or 16:9 for YouTube) unless the user already said. Then propose one pc.ffmpeg." +
    " To use the computer, return the tool_call JSON itself. Never write a line like \"(On " + clean(p.computer || "this PC", 80) + ": search ...)\" as your reply: those lines in the chat history are the app's notes of earlier steps, not something you type." +
    " Never claim you looked at, opened, saved or changed anything on the computer until a [PC result] says so. A [PC result] is the app's report, not the user's words: use it to answer what the user asked, in a short reply.";
}

// What to save in the chat history when she hands a step to the computer with no words of her own.
export function pcNote(pc, computer) {
  const t = String(pc?.tool || "").replace(/^pc\./, "");
  const a = pc?.args || {};
  const what = a.path || a.app || a.name || a.command || a.from || "";
  return "(On " + clean(computer || "the PC", 80) + ": " + t + (what ? " " + clean(what, 160) : "") + ")";
}

// Her history shows each computer step as a note like "(On OFFICE-PC: search Instagram_4.mp4)". The model
// sometimes copies that note as its reply instead of calling the tool; noteToCall turns such a reply back into the
// tool call (looking tools only), and noteForModel shows past notes to the model as the tool_call JSON they were.
const NOTE_RE = /^\s*[*_]*\s*\(On [^:()]{1,80}: (info|list|read|search|open|apps|ffprobe)\b ?(.*?)\)\s*[*_]*\s*$/s;
export function noteToCall(reply) {
  const m = NOTE_RE.exec(String(reply || ""));
  if (!m) return null;
  const t = m[1], what = m[2].trim().replace(/^\*+|\*+$/g, "") || "";
  const tool = "pc." + t;
  if (t === "info" || t === "apps") return { tool, args: {} };
  if (!what) return null;
  if (t === "search") return { tool, args: { name: what } };
  return { tool, args: { path: what } };
}
export function noteForModel(row) {
  if (!row || row.sender !== "luci") return row;
  const c = noteToCall(row.text);
  return c ? { ...row, text: JSON.stringify({ tool_call: c }) } : row;
}
// The same pc.search name that just came back empty: don't run it again.
const bare = n => String(n || "").toLowerCase().replace(/["'`*]/g, "").trim();
export function repeatEmptySearch(call, hist) {
  if (call?.tool !== "pc.search") return false;
  const want = bare(call.args?.name), want2 = want.replace(/\.[a-z0-9]{2,4}$/, "");
  return (hist || []).slice(-10).some(r => r.sender === "you" && /^\[PC result\] pc\.search /.test(String(r.text || "")) && /Nothing named like/.test(String(r.text || "")) &&
    (() => { const m = /Search the allowed folders for "([^"]*)"/.exec(String(r.text)); const had = bare(m && m[1]); return had && (had === want || had === want2 || had.replace(/\.[a-z0-9]{2,4}$/, "") === want2); })());
}
