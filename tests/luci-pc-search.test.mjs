import test from "node:test";
import assert from "node:assert/strict";
import { noteToCall, noteForModel, repeatEmptySearch, pcNote, usbPrompt } from "../luci-usb.js";

test("her copied app notes turn back into the tool call", () => {
  assert.deepEqual(noteToCall("(On OFFICE-PC: search *Instagram_4.mp4*)"), { tool: "pc.search", args: { name: "Instagram_4.mp4" } });
  assert.deepEqual(noteToCall("*(On OFFICE-PC: search *Instagram_4.mp4*)*"), { tool: "pc.search", args: { name: "Instagram_4.mp4" } });
  assert.deepEqual(noteToCall("(On OFFICE-PC: list C:\\Users\\Maria\\Downloads)"), { tool: "pc.list", args: { path: "C:\\Users\\Maria\\Downloads" } });
  assert.equal(noteToCall("(On OFFICE-PC: delete C:\\x)"), null);
  assert.equal(noteToCall("Sure, I can do that (On the PC: search x) later"), null);
  assert.deepEqual(noteToCall(pcNote({ tool: "pc.search", args: { name: "a.mp4" } }, "PC")), { tool: "pc.search", args: { name: "a.mp4" } });
});

test("past notes reach the model as tool_call JSON", () => {
  const r = noteForModel({ sender: "luci", text: "(On OFFICE-PC: search x.mp4)" });
  assert.equal(r.text, JSON.stringify({ tool_call: { tool: "pc.search", args: { name: "x.mp4" } } }));
  assert.equal(noteForModel({ sender: "you", text: "(On OFFICE-PC: search x.mp4)" }).text, "(On OFFICE-PC: search x.mp4)");
});

test("an empty search isn't repeated", () => {
  const hist = [{ sender: "you", text: '[PC result] pc.search (Search the allowed folders for "*Instagram_4*"): Nothing named like "instagram_4" here.' }];
  assert.equal(repeatEmptySearch({ tool: "pc.search", args: { name: "*Instagram_4.mp4*" } }, hist), true);
  assert.equal(repeatEmptySearch({ tool: "pc.search", args: { name: "Instagram_4" } }, hist), true);
  assert.equal(repeatEmptySearch({ tool: "pc.search", args: { name: "Reel_9" } }, hist), false);
  assert.equal(repeatEmptySearch({ tool: "pc.list", args: { path: "x" } }, hist), false);
});

test("prompt tells her how to search, edit and not type notes", () => {
  const p = usbPrompt({ computer: "OFFICE-PC", folders: ["C:\\Users\\Maria\\Downloads"] });
  assert.match(p, /don't search the same name again/);
  assert.match(p, /what edit the user wants/);
  assert.match(p, /Never write a line like "\(On OFFICE-PC: search/);
});

test("ACE Music and RealVoice are in her computer tools", async () => {
  const { PC_TOOLS } = await import("../luci-usb.js");
  assert.ok(PC_TOOLS.has("pc.music"));
  const p = usbPrompt({ computer: "PC", folders: ["C:\\x"] });
  assert.match(p, /pc\.music \{"prompt","lyrics"\?,"duration"/);
  assert.match(p, /RealVoice Text to Speech .* no command line/);
});

test("Desktop Allow card has Save to and passes the picked folder", async () => {
  const fs = await import("node:fs");
  const page = fs.readFileSync(new URL("../luci-face.html", import.meta.url), "utf8");
  assert.match(page, /Save to <select>/);
  assert.match(page, /pcDecide\(r\.id, allow, pick\.dir/);
});

test("a song claim with no tool run is caught, and songs are explained", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  const m = /const CLAIMS_NOW=(\/.*\/i);/.exec(src);
  const re = eval(m[1]);
  assert.ok(re.test("[fast paced] I'm generating your upbeat Opm pop track right now with acoustic guitar"));
  assert.ok(!re.test("I can make one now if you open LUCI Desktop"));
  assert.match(src, /CLAIMS_ACTION\.test\(reply\)\|\|CLAIMS_NOW\.test\(reply\)/);
  assert.match(src, /SONGS: you make songs only on the user's own PC with the pc\.music tool/);
  assert.match(usbPrompt({ computer: "PC", folders: ["C:\\x"] }), /"My files", which is your online file library/);
});

test("Desktop shows the running PC job with a Cancel", async () => {
  const fs = await import("node:fs");
  const page = fs.readFileSync(new URL("../luci-face.html", import.meta.url), "utf8");
  assert.match(page, /function watchPcJob\(\)/);
  assert.match(page, /window\.luciDesk\.pcCancel\(\)/);
});

test("a song ask on his PC is started, not just talked about", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  const re = eval(/const SONG_ASK_RE=(\/.*\/i);/.exec(src)[1]);
  assert.ok(re.test("make me a song luci,\n\n[Intro]"));
  assert.ok(re.test("Make a 60-second song: upbeat OPM pop"));
  assert.ok(!re.test("what song is this?"));
  assert.match(src, /Song check: on the user's PC the user asked for a song/);
  assert.match(src, /pc\.music tool \(it uses acestep\.cpp/);
  assert.match(usbPrompt({ computer: "PC", folders: ["C:\\x"] }), /keeping section tags like \[Intro\]/);
});

test("a new song or video plays when done, with luci-media events, through a one-time address", async () => {
  const fs = await import("node:fs");
  const page = fs.readFileSync(new URL("../luci-face.html", import.meta.url), "utf8");
  assert.match(page, /new CustomEvent\("luci-media"/);
  assert.match(page, /if \(r\.play_url\) pcMedia\.play\(/);
  assert.match(page, /if \(pcMedia && pcMedia\.playing\(\)\)/);
  assert.match(usbPrompt({ computer: "PC", folders: ["C:\\x"] }), /plays by itself/);
});

test("music_1, music_2 on loop, music_3 hook into playback", async () => {
  const fs = await import("node:fs");
  const page = fs.readFileSync(new URL("../luci-face.html", import.meta.url), "utf8");
  assert.match(page, /const musicMoves = \{/);
  assert.match(page, /this\.clip\("music_1"\)/);
  assert.match(page, /luci\.loopName = b \|\| null/);
  assert.match(page, /if \(!name && this\.loopName && this\.clips\[this\.loopName\]\) name = this\.loopName;/);
  assert.match(page, /addEventListener\("luci-media"/);
});

test("a voice clip on file: pc.voice, and no 'spoken and saved' without a file", async () => {
  const fs = await import("node:fs");
  const { PC_TOOLS } = await import("../luci-usb.js");
  assert.ok(PC_TOOLS.has("pc.voice"));
  const src = fs.readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  const saved = eval(/const CLAIMS_SAVED=(\/.*\/i);/.exec(src)[1]);
  assert.ok(saved.test("Here is my extended personal introduction, spoken and saved and ready for action"));
  assert.ok(!saved.test("I can save it as an MP3 if you like"));
  const vf = eval(/const VOICE_FILE_RE=(\/.*\/i);/.exec(src)[1]);
  assert.ok(vf.test("yes. mp3 output on file"));
  assert.ok(vf.test("voice clip output"));
  assert.match(src, /CLAIMS_NOW\.test\(reply\)\|\|CLAIMS_SAVED\.test\(reply\)/);
  assert.match(usbPrompt({ computer: "PC", folders: ["C:\\x"] }), /pc\.voice \{"text"/);
});

test("on the phone, her voice clip is saved in the chat (voice.save), never a script", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(src, /if\(tool==="voice\.save"&&!usbClient\)\{acted=true;/);
  assert.match(src, /luci\/generated\/audio\//);
  assert.match(src, /VOICE CLIPS: voice\.save/);
  assert.match(src, /Never offer a script or a command for this/);
  assert.match(src, /Voice-file check, phone or web/);
});
