// LUCI 3D assets: where each file lives in Google Drive and where LUCI keeps it in R2.
// Source folder: https://drive.google.com/drive/folders/1ODAaQbqhf_znu8j2EuXbrShxLdIo9UAW
// R2 keys are stored under luci/3d/<path> in the FILES bucket.
//
// Left out on purpose: Character/ludovisions_FC1.glb (195 MB), .fbx (156 MB), .blend and .obj.
// They are larger than a Worker can accept in one request and far too heavy for a phone.
// Every Mixamo clip below was downloaded "with skin", so "Standing Idle.fbx" already carries the
// rigged, textured character and is used as Luci's body.

export const R2_PREFIX = "luci/3d/";

export const BASE_MODEL = "anim/Standing Idle.fbx";
export const CLIP_PACK = "clips.json";
export const MAP_MODEL = "map/japanese-winter/winter.fbx";
export const MAP_TEXTURE_DIR = "map/japanese-winter/textures/";

// role: how the 3D page uses the clip.
export const ASSETS = [
  { id: "10BzJMalvHtF32xGfLqHZ4nobfVpU1elR", path: "anim/Standing Idle.fbx", role: "idle", size: 19165552 },
  { id: "1J0NJ9OHte7mBsgyIO3rRClL2VSoDfrYt", path: "anim/Walking.fbx", role: "walk", size: 18796048 },
  { id: "1msdm7M9eTUyToLLptAofCHqPhwWT1ZW5", path: "anim/Running.fbx", role: "run", size: 18751520 },
  { id: "1HyuQIovEnKO7RleSA-a4fpPAP40DpWgB", path: "anim/Talking (1).fbx", role: "talk", size: 19154384 },
  { id: "1gVdu8IIEx6S97-ob18b8yvAHtFB7ZRGQ", path: "anim/Thinking (1).fbx", role: "think", size: 19064064 },
  { id: "1iZY8920NbJ2ozUqm65rN0BsIzieKca1E", path: "anim/Typing (1).fbx", role: "type", size: 20060000 },
  { id: "1W8NXdQ1-eSywix_jmlQWRUWIn3pSAH_T", path: "anim/Sitting (1).fbx", role: "sit", size: 19473216 },
  { id: "1hiPTufvnz_DpzKlhoIrdam0oJzGwtMvt", path: "anim/Sitting Drinking.fbx", role: "drink", size: 19954048 },
  { id: "1apQH09sfVzOzcErfQUpivNvv5fSziHlq", path: "anim/Angry.fbx", role: "angry", size: 20148592 },
  { id: "100wFLVdBVfjAQ7NjurbCq6J9grmq0h1u", path: "anim/Rumba Dancing.fbx", role: "celebrate", size: 18917040 },
  // Martial arts moves: played at random while Luci is idle.
  { id: "1d0y9saSp1zu4ZrF61a3NciQqsqkITZZs", path: "anim/Martelo 2.fbx", role: "martial", size: 18824960 },
  { id: "1fINYOHlq1dZOQKMsjpoDbd0fcd6KH6Fs", path: "anim/Chapa-Giratoria.fbx", role: "martial", size: 19029600 },
  { id: "1uorEDARj1HEnf9IQRMacc9b3ahkmsk8k", path: "anim/Ginga Sideways To Au.fbx", role: "martial", size: 19121152 },
  { id: "1zmY54NDNwZUWYDWYJnSkFeDMha15CV-w", path: "anim/Flying Kick.fbx", role: "martial", size: 18852288 },
  { id: "1PgpXjUWTa9E82RjIJ6R-0VfgKoKqHeIG", path: "anim/Backflip.fbx", role: "martial", size: 18905456 },
  // Japanese Winter environment is uploaded to R2 as an FBX and its textures.
];
