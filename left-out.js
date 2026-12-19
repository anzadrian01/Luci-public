// LUCI Buyer Edition: features that stay in the owner's own LUCI and are left out of this edition.
// Facebook, Instagram, reels and video platforms, Shopify and shop delivery, products, leads (advisor),
// the OFFIC8 office link, Ollama bridge, Rodin 3D, website publishing, Telegram and phone calls.
// Their code is not in this repo. These stand-ins keep the shared chat code running: routes fall
// through, chat triggers never match and background jobs do nothing.
const notHere = () => new Response(JSON.stringify({ error: "This feature isn't part of LUCI Buyer Edition." }), { status: 404, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const none = async () => null;
const no = () => false;
const idle = async () => {};

// Facebook Pages and Instagram
export const FB_WRITE_TOOLS = new Set();
export const describeFacebookChange = async () => ({ error: "Facebook isn't part of LUCI Buyer Edition." });
export const postLink = () => "";
export const facebookPhotoStory = none;
export const findPage = none;
export const pictureBytes = async () => { throw new Error("Not part of LUCI Buyer Edition."); };
export const graphUpload = pictureBytes;
export const instagramFromChat = async () => ({ error: "Instagram isn't part of LUCI Buyer Edition." });
export const runIgJobs = idle;
export const facebookPageRoute = async () => notHere();
export const fbInboxRoute = none, runFbInbox = idle;
// Reels, daily posts, photo series, daily-life photos, video platforms
export const reelsRoute = none, runDueReels = idle, reelsFromChat = none, wantsSocialStatus = no;
export const socialStatus = async () => "No social posting schedules in this edition.";
export const dailyPostsRoute = none, runDailyPosts = idle;
export const runPhotoSeries = idle, photoSeriesFromChat = none;
export const runLifePhotos = idle, lifePhotosFromChat = none, lifePhotosRoute = none;
export const tiktokCallback = none;
// 3D models (Rodin)
export const wants3d = no, startRodin = none, runRodin = idle;
// Shop, products and leads
export const shopifyRoute = async () => notHere();
export const deliverOrders = idle, deliveryRoute = none;
export const advisorRoute = none, runAdvisorReminders = idle;
export const wantsProduct = no, wantsProductStatus = no, startProduct = none, processProducts = idle;
export const productStatus = async () => "";
export const SHOP_WRITE_TOOLS = new Set(), SHOP_READ_TOOLS = new Set();
export const describeShopChange = () => "Shop tools aren't part of LUCI Buyer Edition.";
export const shopAutonomous = async () => false;
// Page overhaul, reposts and Drive search
export const wantsOverhaul = no, runOverhaul = none, wantsRepost = no, runRepost = none, wantsDriveSearch = no, runDriveSearch = none;
// Office link, Ollama bridge, website publishing
export const officeLinkRoute = async () => notHere();
export const ollamaRoute = async () => notHere();
export const websiteLiveRoute = none;
// Telegram and phone calls
export const notifyRoute = none;
export const sendTelegram = async () => ({ ok: false, error: "Telegram isn't part of LUCI Buyer Edition." });
export const placeCall = async () => ({ ok: false, error: "Phone calls aren't part of LUCI Buyer Edition." });
export const notifyTool = async () => ({ error: "Telegram and calls aren't part of LUCI Buyer Edition." });
export const notifyStatus = async () => ({ telegram: { ready: false }, calls: { ready: false } });
