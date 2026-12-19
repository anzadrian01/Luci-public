// LUCI's design skill: awesome-design-md (github.com/VoltAgent/awesome-design-md, MIT licence).
// 134 DESIGN.md files, each a plain-text design system (colours, type, spacing, components) taken from a
// well-known site's look. Owner note (Dec 19): "Awesome design, go for them".
// She reads one on demand with design.style {"site":"stripe"}. The files are fetched from the repo at a pinned
// commit, so they never change under her, and nothing large is stored on the Worker.

export const DESIGN_COMMIT = "f263c872e7ca1d41581cfee762df0017ce9018cc";
export const DESIGN_SITES = ["1win", "airbnb", "airtable", "algolia", "aljazeera", "anthropic", "apple", "arc", "basecamp", "binance", "bitbucket", "bmw", "bmw-m", "bugatti", "cal", "character", "chase", "circleci", "claude", "clay", "clickhouse", "cohere", "coinbase", "composio", "cursor", "databricks", "deepseek", "dell-1996", "deloitte", "dji", "docker", "dribbble", "elevenlabs", "expo", "ferrari", "figma", "framer", "gamma", "gemini", "ghost", "gitbook", "github", "gitlab", "hashicorp", "hp", "huggingface", "ibm", "intercom", "jenkins", "jobright", "kraken", "lamborghini", "langchain", "linear.app", "loom", "lovable", "mastercard", "mckinsey", "mercury", "meta", "midjourney", "minimax", "mintlify", "miro", "mistral.ai", "mixpanel", "monday", "mongodb", "mydealz", "nerdwallet", "netlify", "nike", "nintendo-2001", "notion", "nuxt", "nvidia", "ollama", "openai", "opencode.ai", "oracle", "oura", "palantir", "paypal", "perplexity", "pinterest", "planetscale", "playstation", "posthog", "prisma", "ramp", "raycast", "renault", "replicate", "replit", "resend", "retool", "revolut", "runwayml", "sanity", "sap", "sentry", "shopify", "sketch", "slack", "snowflake", "spacex", "spotify", "squareup", "starbucks", "storybook", "stripe", "suno", "supabase", "superhuman", "svelte", "tailwindcss", "tesla", "theverge", "threads", "todoist", "together.ai", "uber", "v0", "vercel", "vite", "vodafone", "voltagent", "warp", "webflow", "wired", "wise", "x.ai", "ysl", "zapier"];
const MAX = 14000;

const DESIGN_RE = /\b(website|web site|web ?page|landing page|site|ui|ux|design|redesign|layout|style guide|styling|theme|look and feel|colou?r scheme|font|typography|brand look|homepage|dashboard)\b/i;

export function designPrompt(text) {
  if (!DESIGN_RE.test(String(text || ""))) return "";
  return "\n\nDESIGN STYLES (your design skill, from awesome-design-md): you can read a ready design system for the look of a well-known site before you build or restyle a page. "
    + "Return ONLY {\"tool_call\":{\"tool\":\"design.style\",\"args\":{\"site\":\"stripe\"}}} with one of: " + DESIGN_SITES.join(", ") + ". "
    + "Use its colours, type scale, spacing, radius and component rules as a style guide for the user's own pages. "
    + "Never copy a brand's name, logo, wordmark, product photos or text, and never make a page that could pass as that company's own site. "
    + "If the user asks for a look without naming a site, pick the closest one and say which you used.";
}

export async function designTool(args = {}, fetchImpl = fetch) {
  const want = String(args.site || args.name || "").toLowerCase().trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\.(com|io|dev|app|co|ai|so)$/, "").replace(/\s+/g, "");
  const site = DESIGN_SITES.find(s => s === want) || DESIGN_SITES.find(s => s.replace(/[.-]/g, "") === want.replace(/[.-]/g, "")) || DESIGN_SITES.find(s => s.startsWith(want) && want.length >= 3);
  if (!site) return { error: "No design style called \"" + String(args.site || "") + "\". Styles: " + DESIGN_SITES.join(", ") };
  const url = "https://raw.githubusercontent.com/VoltAgent/awesome-design-md/" + DESIGN_COMMIT + "/design-md/" + encodeURIComponent(site) + "/DESIGN.md";
  let r;
  try { r = await fetchImpl(url, { headers: { "user-agent": "LUCI" }, signal: AbortSignal.timeout(15000) }); } catch (e) { return { error: "I couldn't load the " + site + " style just now: " + String(e.message || e).slice(0, 120) }; }
  if (!r.ok) return { error: "I couldn't load the " + site + " style just now (" + r.status + ")." };
  const md = await r.text();
  return { site, text: "DESIGN.md for the " + site + " look (style guide only: no brand names, logos or text):\n" + (md.length > MAX ? md.slice(0, MAX) + "\n…(cut: first " + MAX + " characters)" : md) };
}
