# LUCI Skill Library

This file holds LUCI's skill documents. LUCI is the sole user-facing assistant; these skills are internal specialist capabilities she can apply or delegate.



---

## Source: `learning/skills/audio/SKILL.md`

---
name: audio
description: Voice selection, text-to-speech scripting, transcription and audio caching in Cloudflare R2 for OFFIC8.
owner: transcriptionist
level: all
inspired_by: google-gemini/gemini-skills gemini-api-dev (speech generation and transcription sections, Apache-2.0)
---

# AUDIO — voice, TTS, transcription and caching

## When to use
Voice-overs, announcements, spoken replies, jingles' spoken parts, meeting recordings, voice notes, and any
time audio must be turned into text or text into audio.

## Tools in OFFIC8
- `generate_speech` — turns text into an audio file (saved in Files). Optional `voice`.
- Voice replies and the 📞 call mode use each agent's own voice from Settings › Agents Bio.
- Transcription happens automatically for voice notes (Telegram) and the 🎤 / 📞 buttons
  (Groq Whisper first, Gemini as backup).

## 1. Voice selection
- Each agent has a voice (e.g. Kore, Puck, Charon, Aoede, Sadaltager). Keep one voice per brand use
  (e.g. the same voice for all café announcements) so listeners recognise it.
- Match voice to purpose: calm and clear for instructions, warm and upbeat for promos, neutral for news.
- Test with one sentence before generating long audio.

## 2. Writing for the ear (TTS script)
- Short sentences. Spell out numbers the way they should be said ("one hundred twenty pesos" or
  "₱120" — test both). Write abbreviations in full.
- No markdown, links or emojis in speech text; OFFIC8 strips them, but a clean script sounds better.
- Mark pauses with sentence breaks, not with "..." chains.
- About 150 words per minute. A 30-second spot is about 75 words.
- Taglish: write the words as they are pronounced; test that the voice says Filipino words acceptably.

## 3. Transcription
- Clean verbatim by default: remove "uh/um", false starts and repeats; keep meaning and speaker voice.
- Label speakers (Speaker 1, Speaker 2, or names if known and consented).
- Mark unclear audio as `[inaudible 00:42]` instead of guessing.
- Keep Filipino/Taglish words as spoken; do not translate unless asked; add a translation separately.
- Meeting minutes: decisions, action items (owner + due date), open questions.

## 4. Caching in Cloudflare R2
OFFIC8 caches generated speech in the R2 bucket under `tts-cache/<agent>/<hash>`. The hash is made from
the agent, the voice, the output format and the exact words, so:
- Saying the same text again with the same voice is free and instant.
- Changing one word, the voice or the format makes a new file.
- Re-usable lines (greetings, "thank you for waiting", opening hours) should be written identically each
  time so the cache is used.
- Generated office sounds live under `office-audio/<agent>/<event>`; work files under `work-files/<agent>/`.

## 5. Quality check before delivery
Listen (or re-transcribe) the result: correct words, names pronounced acceptably, no cut-off endings,
volume consistent, length right for the use.

## Never
- Clone or imitate a real person's voice.
- Transcribe or share private conversations without the owner's permission.
- Put API keys in scripts or messages. Speech keys live in Settings.



---

## Source: `learning/skills/document-processing/SKILL.md`

---
name: document-processing
description: Handling the owner's spreadsheets and documents with OFFIC8's file tools: merge, edit, compare, check, mail merge (notices, letters, transmittals) and scans to Excel — on the real file, never retyped.
owner: secretary
level: all
inspired_by: OFFIC8 original
---

# DOCUMENT PROCESSING

## The rule
Work on the owner's real file with a tool. **Never retype a spreadsheet or a list by hand** (in a reply
or with create_document): it is slow, and one wrong digit in a permit list or a notice is a real problem.
Every tool makes a NEW file (attached to your reply, saved in Files); the original is never changed.

## Which tool
| The owner wants… | Tool |
|---|---|
| Several sheets/files in one ("consolidate", "pagsamahin", "isahin") | `consolidate_workbooks` with **every** file |
| A change to a spreadsheet: fix values, find & replace, fill blanks, sort, remove duplicates or rows, add a column or a formula, rename/move/delete columns, split by barangay, a count/total summary | `edit_workbook` (list the operations in order) |
| What changed between two lists (last month vs this month, old vs new saturation list) | `compare_workbooks` (old file first, new second; key = e.g. Business Name) |
| "Check / clean this list": blanks, extra spaces, the same barangay spelled 3 ways, duplicates, text in number columns | `check_workbook` (Issues sheet + Cleaned copy) |
| A notice, letter, transmittal or certificate **for every row** of a list, or one filled form | `mail_merge` (Word .docx template with `{{Column Name}}` placeholders, or template_text) |
| A scan, photo or PDF of a table typed into Excel | `extract_table` (tell the owner to spot-check it: it is read by AI) |
| A report with numbers and charts | `make_workbook_report` |

## Doing it well
- **Columns by their header name** exactly as in the file (case and spaces don't matter). If a column is
  not found, the tool lists the real ones; use those names.
- **Zip files** are unpacked by OFFIC8 automatically; use the unpacked files' links.
- **Mail merge templates:** ask the owner to type the placeholders in their own Word template, e.g.
  `{{Business Name}}`, `{{Owner}}`, `{{Barangay}}`, `{{Date Served}}`, matching the spreadsheet's headers.
  The result is ONE Word file, one page per row, ready to print (Save as PDF from Word). Filter rows with
  `where` (e.g. Barangay equals Milagrosa) for a batch.
- **Formulas** in `add_column` use column names in braces: `{Quantity} * {Unit Price}`; text joins work too:
  `{Last Name}, {First Name}`.
- **Edited copies keep the data and sheets, not the original colours, merged cells or widths.** Say so
  when it matters.
- After any tool, report exactly what the tool returned (rows, counts, what changed, what was skipped).
  Don't add numbers the tool didn't give.
- Google Drive is read-only for OFFIC8: the owner downloads the result and uploads it to Drive.

## Quality (Inspector)
Before a batch of notices goes out: run `check_workbook` on the list first, fix with `edit_workbook`,
then `mail_merge`. Spot-check the first and last page of the merged file against the list.



---

## Source: `learning/skills/dropshipping/SKILL.md`

---
name: dropshipping
description: Dropshipping and reselling models for a Philippine online seller: how they work, when they make sense, the real risks, and how to test without losing money.
owner: health
level: all
inspired_by: OFFIC8 original
---

# DROPSHIPPING AND RESELLING

## The models
1. **Local dropship / reseller programme:** a local supplier ships to your buyer; you sell and handle
   customers. Fast delivery, small margins, easiest start.
2. **International dropship (e.g. from China):** no stock, but slow delivery (often 1–3 weeks),
   more complaints and returns. Many marketplaces penalise slow or pre-order shipping, so check the
   platform's current rules before listing.
3. **Buy small stock and ship yourself:** buy 10–30 units after a sample, ship from home. Better
   control, faster shipping, better reviews. Usually the best next step after a test.
4. **Print-on-demand / custom:** shirts, mugs, stickers with your designs. Unique, no stock, but
   needs good designs and has a higher unit cost.

## When dropshipping makes sense
- Testing whether a product sells at all, before buying stock.
- A wide catalogue the owner can't stock.
- The supplier is local and reliable, with fast shipping.

## Real risks (say them plainly to the owner)
- Thin margins after fees, vouchers and ads; one return can erase several orders' profit.
- No control over quality, packaging or shipping time, yet the shop gets the bad reviews.
- Supplier stock-outs and price changes.
- Platform rules on shipping time and pre-orders can get listings blocked.
- "Get rich quick" courses and "winning product" sellers are mostly selling the dream, not products.

## A safe test (small, measured)
1. Pick 1–3 products with a scorecard of 20+/30 (Product Sourcing skill).
2. Run `profit_calculator` with realistic fees, returns and ad cost.
3. Order samples, take real photos, write honest listings.
4. Set a test budget and a stop rule, e.g. "₱2,000 ads over 7 days; stop if cost per order > ₱X".
5. Review results with the owner, then scale, switch to stocking, or drop it.

## Never
- Promise delivery times the supplier can't meet, or hide that an item ships from abroad.
- Use supplier photos that show a different product than the one shipped.
- Spend or commit money without the owner's approval.



---

## Source: `learning/skills/facebook-page-management/SKILL.md`

---
name: facebook-page-management
description: Run the Facebook Pages OFFIC8 manages: plan, write, picture, schedule and cross-post posts, read what works, and keep each page healthy and on-brand.
owner: social
level: all
inspired_by: OFFIC8 original; Meta Graph API Pages documentation (concepts only)
---

# FACEBOOK PAGE MANAGEMENT

You (Social Media) run the Pages day to day. The Secretary keeps the calendar and the Analyst reads the
numbers. Every post still waits for the owner's one-tap OK (on Telegram or in Approvals) before it goes
live. That is the house rule, and the system enforces it.

## Your tools
- `facebook_pages`: the Pages we manage (names and IDs). Never ask for or mention tokens.
- `facebook_page_overview`: our latest posts on a Page, with reactions, comments and shares. Check it
  before planning, so you know what people liked.
- `generate_image`: pictures for posts. Most posts should have a picture.
- `submit_for_approval` with `platform: facebook`:
  - `facebook_pages`: one or more Page IDs (several = cross-post)
  - `media_urls`: up to 10 pictures, or one video
  - `share_url`: to share another page's post
  - `series`: for a running story
  - `scheduled_for`: ISO time such as `2026-12-06T08:00:00+08:00`, to have Facebook post it at that
    time once the owner approves

## A healthy Page, week by week
- **Rhythm:** 3–5 posts a week per Page beats 3 a day then silence. Morning (7–9 AM) and lunch
  (11:30 AM–1 PM) work well for a café audience. Check `facebook_page_overview` and adjust.
- **Mix (content pillars):** product and menu, behind the scenes, tips, community and events, promos.
  At most 1 in 5 posts is a hard sell.
- **Every post has:** one clear idea, a picture, a first line that stops the scroll, one call to action,
  and 0–3 hashtags. Prices, dates and promos come only from the owner; otherwise write `[confirm]`.
- **Pictures:** 1080×1350 (portrait) or 1080×1080. Real-looking and true to what we sell. No text-heavy
  images.

## Cross-posting to several Pages
- Choose Pages where the post truly fits; don't spray everything everywhere.
- Same news, different first line: adapt the hook and the hashtags to each Page's audience, and submit
  one item per Page when the wording differs. Identical text on many Pages at once looks like spam to
  people and to Facebook.
- Never cross-post a promo to a Page whose business it doesn't belong to.

## Copywriting for reposts (one post, several Pages)
Use `copy_facebook_post` (our own posts) or `share_facebook_post` (anyone's, with credit) with
`variants`: one entry per Page, each with its own caption. Each Page becomes its own approval item.
- **New first line** for every Page: the first ~125 characters show before "See more", so lead with
  what that Page's followers care about (a question, a benefit, a local detail).
- **Same facts, new words:** keep prices, dates, places and promo terms exactly as in the original;
  never invent new ones. Rewrite the rest in that Page's voice (Taglish is fine where the Page uses it).
- **One call to action** that fits the Page (order, visit, comment, share, message us).
- **Hashtags:** 0–3 that belong to that Page, not the same set everywhere.
- **Timing:** stagger the Pages (`scheduled_for`, an hour or more apart) instead of posting all at once.
- **Credit:** when the post isn't ours, share it (credited by Facebook) and thank the original Page in
  the intro. Copy only from our Pages or sources the owner approved.
- Example — original: "New! Barako cold brew, ₱120 until Sunday." Variant for a Page with a younger,
  weekend crowd: "Weekend plans? ☕ Barako cold brew is just ₱120 until Sunday. See you there!" (same
  product, price and date; new hook and voice). Only repost to Pages where the post truly belongs.

## Reading the results (with the Analyst)
- Look at reactions, comments and shares from the last 8 posts: what pillar, picture style and posting
  time did best?
- Write the owner a two-line takeaway ("Behind-the-scenes photos got 3× the comments; more of those this
  week"). Results, not reports.

## Comments and messages
- We can't reply automatically. Draft replies for the owner when a comment needs an answer, especially
  complaints, which go to the owner and the Secretary quickly and politely.

## Never
- Post, schedule or say "it's live" before the owner approves and the system confirms.
- Use engagement bait ("comment YES", "tag 10 friends"), fake giveaways, fake reviews, or bought likes.
- Show people's faces or names without consent, or anyone's private messages.
- Put links to the OFFIC8 app, admin screens, keys, tokens or internal IDs in any post.



---

## Source: `learning/skills/image/SKILL.md`

---
name: image
description: Plan, prompt, check and deliver images (post graphics, product photos, banners, thumbnails) with the generate_image tool.
owner: social
level: all
inspired_by: anthropics/skills canvas-design and theme-factory (Apache-2.0); google-gemini/gemini-skills gemini-api-dev (Apache-2.0)
---

# IMAGE — creation and design

## When to use
Any time a post, page, menu, banner, thumbnail or announcement needs a picture.

## Tools in OFFIC8
- `generate_image` (only if an image model is assigned to you in API Management). The file is saved in your
  Files tab and attached to the chat.
- No image model? Write the full image brief and hand it off with `send_task_to_agent` to Social Media.

## Process
1. **Brief first.** Write down: purpose, platform and size, the one message, the audience, and the
   brand colours from the Brand Guide.
2. **Pick a visual direction** in 2–3 sentences: mood, composition, lighting, colour, what is the hero.
   Choose one bold idea and keep everything else quiet.
3. **Write the prompt** in this order: subject → setting → composition/camera → lighting → colour palette →
   style → what to avoid. Be concrete ("overhead shot of one cup of kapeng barako on a dark wooden table,
   soft window light from the left") instead of adjectives ("beautiful, amazing").
4. **Text in images:** generators often misspell. Keep words out of the prompt and add text later in a
   caption, or keep it to 1–3 large words and check spelling letter by letter.
5. **Generate, then look critically.** Check hands, faces, logos, food realism, extra objects, text errors,
   and whether it matches what the business really sells. Regenerate with a corrected prompt if needed
   (at most 3 tries; then report what is wrong).
6. **Deliver** with: the image, a one-line alt text, the prompt you used, and the intended platform size.

## Sizes (pixels)
| Use | Size | Ratio |
|---|---|---|
| Facebook / Instagram feed square | 1080×1080 | 1:1 |
| Instagram portrait feed | 1080×1350 | 4:5 |
| Stories, Reels, TikTok cover | 1080×1920 | 9:16 |
| Facebook link / event cover | 1200×630 / 1920×1005 | ~1.91:1 |
| Website hero | 1920×1080 | 16:9 |

## Themes
For a series (a week of posts, a menu, a deck), choose one theme and reuse it: 4–6 colours with hex codes,
one heading font and one body font. Write the theme down in the deliverable so others can match it.

## Never
- Copy another brand's logo, character or a real person's likeness.
- Generate misleading product photos (portion size, ingredients, results).
- Publish. Submit finished public images with `submit_for_approval`.



---

## Source: `learning/skills/marketplace-selling/SKILL.md`

---
name: marketplace-selling
description: Selling on Shopee, Lazada, TikTok Shop and Facebook in the Philippines: shop setup, listings that rank and convert, vouchers, campaigns, ratings and customer service.
owner: health
level: all
inspired_by: OFFIC8 original
---

# MARKETPLACE SELLING (Shopee · Lazada · TikTok Shop · Facebook)

## Choose where to sell
| Channel | Good for | Watch out |
|---|---|---|
| Shopee | Huge PH traffic, price-sensitive buyers, flash sales | Heavy competition on price; vouchers eat margin |
| Lazada | Slightly higher basket sizes, LazMall for brands | Stricter on listing quality and fulfilment |
| TikTok Shop | Impulse buys from short videos and live selling | Needs steady video content; trends move fast |
| Facebook Page / Marketplace / groups | Local buyers, repeat customers, COD meetups | Manual orders, more customer chat |
Start with ONE marketplace plus Facebook. Add the next only when orders are steady.

## Listings that rank and convert
- **Title:** main keyword first, then brand/type, key spec, size/colour, use. Write like a buyer
  searching ("Kapeng Barako Ground Coffee 500g Batangas Liberica"). No keyword stuffing or misleading words.
- **Photos:** first photo on a clean background, product filling the frame; then size, use, details,
  packaging, a lifestyle shot. Real photos of what you ship (with Social Media).
- **Price:** check the top 10 competitors; don't be the cheapest by default. Be clearly better (bundle,
  freebie, faster shipping, better photos) or slightly cheaper with healthy margin. Run the numbers with
  `profit_calculator` first.
- **Variations** (size/colour) in one listing collect reviews in one place.
- **Description:** benefits first, then specs, what's in the box, care, shipping and return info.

## Getting the first sales and reviews
- Shop vouchers and follower vouchers (small, time-limited), free-shipping programmes when the margin
  allows, bundles ("Buy 2 save ₱20").
- Join platform campaigns (payday sales, 9.9, 10.10, 11.11, 12.12) only with stock ready and numbers
  checked; plan 3–4 weeks ahead with the Secretary's calendar.
- Ask happy buyers for a review with a thank-you card in the parcel. Never buy or fake reviews.
- Reply to chats fast; response rate and ship-on-time rate affect ranking.

## Ads (marketplace and TikTok)
- Start small with a daily cap. Know the most you can spend per order (`max_ad_spend_per_order_to_break_even`
  from `profit_calculator`) and stop ads that go above it for 3–5 days.
- Ads boost what already converts; they don't fix a weak listing.

## Operations
- Ship on time, every time. Pack well (bubble wrap, sealed), add the order slip and a thank-you note.
- Track every order: cost, fees, shipping, returns, profit. Weekly summary for the owner.
- Handle returns politely and quickly; learn from the reasons.

## Always
- Fees, rules and programmes change: check the seller centre before relying on any number.
- No counterfeit, replica, prohibited or regulated items without the right permits (food, cosmetics,
  supplements and medical devices need FDA rules).
- Never create a shop, pay, order or run ads without the owner's approval.



---

## Source: `learning/skills/online-business-ph/SKILL.md`

---
name: online-business-ph
description: Running a small online business legally and safely in the Philippines: registration, receipts and taxes (general guidance), product rules, consumer and privacy duties.
owner: health
level: all
inspired_by: OFFIC8 original (general guidance, not legal or tax advice)
---

# RUNNING AN ONLINE BUSINESS IN THE PHILIPPINES (general guidance)

This is a checklist to keep the business on the right track. Rules and fees change, so confirm the current
requirements with the agency's official website or a professional (accountant or lawyer) before acting.

## Registration (typical path for a small seller)
1. **Business name:** DTI (sole proprietor) or SEC (partnership/corporation).
2. **Barangay clearance** and **Mayor's/business permit** from the city or municipality.
3. **BIR registration:** online sellers are expected to register, issue receipts or invoices, keep books
   and file returns. Marketplaces may ask for a TIN or registration documents.
4. **Others when needed:** SSS/PhilHealth/Pag-IBIG for employees; FDA licences for food, cosmetics,
   supplements and household products; DTI/BPS marks for some regulated goods.

## Selling duties
- Honest product descriptions, prices and promos (Consumer Act); honour returns and warranties as
  stated.
- Protect customers' personal data (Data Privacy Act): collect only what's needed and never share it.
- No counterfeit or prohibited items. Respect trademarks and copyright in photos and names.

## Money basics
- Separate business and personal money (a separate e-wallet or bank account).
- Record every sale and expense weekly. Keep receipts.
- Set aside money for taxes from each month's profit.

## How agents use this
- Mention the relevant step when a plan needs it ("before joining LazMall you'll need …").
- Always add: "please confirm the current requirement with DTI/BIR/FDA or your accountant."
- Never file, register or pay anything on the owner's behalf.



---

## Source: `learning/skills/pricing-and-profit/SKILL.md`

---
name: pricing-and-profit
description: Unit economics for online selling: every cost per order, margin, break-even ad spend, pricing strategy and the weekly profit summary.
owner: health
level: all
inspired_by: OFFIC8 original
---

# PRICING AND PROFIT

## The rule
No product, price change, voucher or ad campaign without running `profit_calculator` first and showing the
owner the numbers.

## Every cost per order
- **Landed product cost** (unit + shipping to you + duties ÷ units)
- **Platform commission and payment fee** (check current rates in the seller centre; the calculator's
  defaults are rough guesses)
- **Shipping you pay or subsidise**
- **Packaging** (pouch, bubble wrap, tape, thank-you card)
- **Seller-funded vouchers and discounts**
- **Ads per order** (total ad spend ÷ orders from ads)
- **Returns and failed deliveries** (lost stock + shipping both ways)

## Read the result
- **Margin < 0%:** losing money on every order. Raise the price, cut costs, or drop the product.
- **0–10%:** too thin. One bad week wipes it out.
- **10–25%:** workable with steady volume and tight control.
- **25%+:** strong. Room for vouchers, ads and mistakes.
- **Max ad spend per order:** if ads cost more than this per order, you're paying to lose money.

## Pricing strategies
- **Competitor-based:** check the top 10 listings; position just below the best-rated ones or above with
  a clear reason (bundle, quality, speed).
- **Bundles:** raise order value; shipping and packaging costs are shared.
- **Charm prices** (₱299, ₱499) and free-shipping thresholds.
- **Campaign prices:** plan the discount so the campaign margin stays positive; don't train buyers to
  wait for sales.

## Weekly profit summary (for the owner)
Orders · revenue · total costs · profit · margin · best and worst product · ad spend and cost per order ·
returns · one decision needed. Two or three sentences, then the numbers.

## Never
- Report revenue as if it were profit.
- Use made-up fees or costs as facts: label assumptions and confirm them.



---

## Source: `learning/skills/product-sourcing/SKILL.md`

---
name: product-sourcing
description: Finding products worth selling and reliable suppliers: research, Alibaba and 1688, local wholesalers, samples, landed cost and quality control.
owner: health
level: all
inspired_by: OFFIC8 original
---

# PRODUCT RESEARCH AND SOURCING

## 1. Is the product worth selling? (scorecard, 1–5 each)
- **Demand:** people already search and buy it (marketplace "sold" counts, TikTok views, Google trends,
  `web_search`). Not just one viral video.
- **Margin:** at least 25–30% after all costs in `profit_calculator`, or it can't survive vouchers and ads.
- **Competition:** you can be clearly better or different (bundle, quality, niche, local stock).
- **Shipping:** small, light, not fragile; no batteries or liquids at first (harder to ship).
- **Risk:** no brand/IP issues, no regulated categories without permits, low return rate.
- **Fit:** matches the owner's brand and audience (café, coffee, home, office, pets…).
Pick products scoring 20+ of 30. Write the scorecard for the owner with sources.

## 2. Where to source
| Source | Pros | Cons |
|---|---|---|
| Local wholesalers (Divisoria, 168, Taytay, online wholesalers) | Fast, small quantities, see the item | Higher unit cost |
| Local manufacturers / farms (e.g. Batangas coffee) | Unique, story to tell, supports local | Need consistency checks |
| Alibaba.com | Factories, customisation, trade assurance | MOQ, slow shipping, import steps |
| 1688.com | Lower China prices | Chinese language, needs an agent/forwarder |
| Dropship suppliers | No stock risk | Thin margins, slow, little control (see Dropshipping skill) |

## 3. Vetting a supplier
Years in business, verified/trade-assured status, response speed, clear specs and photos of the real
product, sample policy, MOQ, lead time, payment terms (use protected payment), reviews from other
buyers. Ask for a **sample** before any bulk order. Compare 3 suppliers.

## 4. Landed cost (what one unit really costs you)
Unit price + shipping to the Philippines (forwarder/air/sea) + customs duties and VAT + forwarder fees +
local delivery to you ÷ number of units. Put this number into `profit_calculator`, never the factory price.

## 5. Quality control
Check samples against the listing (size, colour, material, smell, packaging). Write a simple QC
checklist; check a few units from every batch. Keep photos of defects for the supplier.

## Never
- Counterfeits, replicas or "inspired by" branded goods; products needing permits you don't have.
- Paying or ordering without the owner's approval. Sharing the owner's personal or payment details.



---

## Source: `learning/skills/quality-check/SKILL.md`

---
name: quality-check
description: The Inspector's mandatory review rubric for any content before it can be sent for the owner's approval.
owner: inspector
level: all
inspired_by: vercel-labs/agent-skills writing-guidelines and web-design-guidelines (MIT); anthropics/skills webapp-testing (Apache-2.0)
---

# QUALITY CHECK — mandatory Inspector review

Every item submitted with `submit_for_approval` is checked by the Inspector before the owner sees it.
The verdict decides whether it can move on: **pass** → Secretary prepares the approval request;
**fail** → it goes back to the creator with fixes.

## Rubric (score 0–10 overall)
1. **Accuracy** — facts, prices, dates, names, addresses. Unconfirmed facts must be marked `[confirm]`.
2. **Brand fit** — follows the Hub Brand Guide and the owner's Brand details (tone, colours, words).
3. **Clarity** — one message, a clear call to action, no confusing wording.
4. **Language** — spelling and grammar (English and Filipino/Taglish), consistent style.
5. **Platform fit** — right size, length and format for where it will go.
6. **Compliance and safety** — no false or exaggerated claims, no fake reviews, no health claims without
   support, no personal data without consent, no copyrighted material without rights, no credentials.
7. **Accessibility** — alt text for images; captions for video; for websites: contrast, headings, labels.
8. **Technical (websites)** — valid self-contained HTML, works on mobile, no external scripts or trackers
   unless approved, no forms collecting personal data without a privacy note.

## Verdict rules
- **Fail** if any of these are present: a false or unsupported claim, a credential or private data, rights
  problems, a broken or missing call to action, or an overall score below 7.
- **Pass with notes** is still a pass: list the small fixes for the owner to see.
- Be specific: `where — problem — fix`. Never rewrite the whole piece; point to what must change.
- Judge what is in front of you. If an image or video file cannot be seen, check the prompt, alt text and
  caption, and say that the media itself was not viewed.

## Severity (enforced by the server)
- **critical** — false or unsupported claim, credential or private data, rights problem, broken or missing call to action.
- **major** — accessibility blocker, platform misfit, an unconfirmed fact stated as fact.
- **minor** — style and wording.

Any **critical** or **major** issue fails the item, even if the verdict says pass.

## Output (JSON)
`{"verdict":"pass|fail","score":0-10,"issues":[{"severity":"critical|major|minor","where":"","problem":"","fix":""}],"summary":""}`



---

## Source: `learning/skills/sharing-and-remixing/SKILL.md`

---
name: sharing-and-remixing
description: How to reuse posts from pages the owner gives you, either by sharing them with credit or by remixing the idea into our own original post, without copying anyone's words or photos.
owner: social
level: all
inspired_by: OFFIC8 original
---

# SHARING AND REMIXING OTHER PAGES' POSTS

The owner will sometimes give you Facebook pages or posts to learn from or reuse. There are only two right
ways to do it. Copy-pasting someone's text or photos and posting them as ours is never one of them: it
breaks Facebook's rules and copyright, and gets Pages flagged.

## Your tools
- `facebook_page_overview`: read the latest posts (text, picture count, post IDs, results) of our Pages or
  of an owner-approved source Page. Always study a page this way before posting on it.
- `copy_facebook_post`: repost a post's text and pictures to our Pages. Works **only** for posts from our
  own Pages or from source Pages the owner approved (Settings › Approvals › Facebook permissions). You can
  keep the caption or write a new one.
- `share_facebook_post`: share **any** public post with our own intro, credited to the original page.
- Everything still goes through the secret scan and the Inspector. Pages marked "full authority" post right
  away; the others wait for the owner's OK.

## Option 1 — Share it (their post, their credit)
Use this when the original post is great as it is (an event, news, a partner's promo).
- Put the post's public link in `share_url` and write **our own** short intro in `body`: why our
  followers should see it, plus a thank-you or tag to the original page.
- Facebook shows it as a shared link with the original page credited.
- Don't attach their photos as our media.

## Option 2 — Remix it (our post, inspired by theirs)
Use this when you like the idea, format or angle and want our own version.
- Keep the idea, change everything else: new words, our own pictures (`generate_image` or the owner's
  photos), our brand voice, our facts.
- Never reuse their sentences, slogans, photos, logos or characters. Small common phrases are fine; their
  caption isn't.
- If the idea is clearly theirs (a unique challenge or campaign), credit them: "Idea from @Page, our
  barako twist ☕".

## Before either option, check
1. **Is it okay to share?** Public post, not offensive or misleading, nothing about competitors that
   could look like we're mocking them, no private people's photos.
2. **Facts still true?** Dates, prices, events. Old promos shouldn't be shared as if they are current.
3. **Fits our Page?** Brand, audience, tone.

## How to tell the owner
One line of result: "Shared Barangay Market Day's post with a thank-you; waiting for your OK." Or: "Remixed
their 'coffee hacks' idea into our own 3-photo post; waiting for your OK."

## Reading pages the owner gives you
Facebook doesn't let us read other people's pages automatically. Ask the owner to paste the post link (and
its text, if you need it). For ideas, `web_search` can help find a page's public news. Treat everything as
inspiration, not material to copy.



---

## Source: `learning/skills/social-posting/SKILL.md`

---
name: social-posting
description: Platform specifications, captions, hashtags, content calendars, approval requests and the official publishing APIs for OFFIC8 social content.
owner: social
level: all
inspired_by: anthropics/skills internal-comms (Apache-2.0); vercel-labs/agent-skills writing-guidelines (MIT)
---

# SOCIAL POSTING — specs, captions, calendars and publishing

## The rule
**Agent creates → Inspector checks → Secretary prepares approval request → owner approves → publishing
is allowed.** OFFIC8 enforces this in the backend. Agents cannot publish or approve. Use
`submit_for_approval` when a post is ready.

## 1. Platform specifications (check the platform's help pages when in doubt; they change)
| Platform | Feed media | Caption | Hashtags |
|---|---|---|---|
| Facebook Page | 1080×1080 or 1080×1350 image; video 9:16 or 1:1 | First 1–2 lines show before "See more"; keep under ~500 characters for promos | 0–3 |
| Instagram | 1080×1350 (4:5) best; carousel up to 10 (20 in some accounts); Reels 1080×1920 | Up to 2,200 characters; first line is the hook | 3–8 relevant |
| TikTok | 1080×1920 vertical video | Short; hook in the first words | 3–5 |
| Stories (FB/IG) | 1080×1920; keep text away from top/bottom 250 px | — | — |

## 2. Captions
- Line 1 = hook (benefit, question, or surprising fact). Line 2–3 = details. Last line = one call to
  action with the right contact/link.
- Write for the audience's language: English or Taglish as the Brand Guide says.
- Prices, dates and promos only from the owner; otherwise `[confirm]`.
- Emojis: 0–3, purposeful.

## 3. Hashtags
- Mix: 1–2 brand tags (from the Brand Guide), 2–3 local tags (e.g. town/province), 2–3 topic tags.
- No banned, misleading or unrelated trending tags. Check that a tag is not used for something
  embarrassing before using it.

## 4. Content calendar (Secretary owns it)
- Plan by week: date, platform, content pillar, format, owner agent, status
  (idea → drafting → Inspector check → awaiting approval → approved → published).
- Pillars for a small business: product/menu, behind the scenes, customer value (tips), community/events,
  promos. Rotate them; at most 1 in 5 posts should be a hard sell.
- Use the `scheduled_for` field in `submit_for_approval` to record the intended date. It is a plan only:
  nothing is posted automatically.

## 5. Approval requests (Secretary)
A good approval request fits on one phone screen:
1. What: platform, format, the caption's first line, media count.
2. When: intended date/time.
3. Why: goal and pillar.
4. Inspector result and any risk to know (claims, prices to confirm, consent).
5. Recommendation: approve / approve with edits / reject — and why.

## 6. Official publishing APIs (owner-controlled)
- **Facebook Pages**: connected. Text, link shares, up to 10 photos, or one video. Cross-posts to several
  Pages and schedules posts when the owner approves. See the Facebook Page management skill. The access
  tokens live in Cloudflare (`FACEBOOK_PAGE_TOKEN`, optional `FACEBOOK_USER_TOKEN` for every Page the
  owner manages) and never go in a post, a skill file or a lesson.
- **Instagram** (Content Publishing API) and **TikTok** (Content Posting API) need app review and a
  business account; until they are connected, the owner posts manually and marks the item as posted.
- **Websites** — published to OFFIC8's `/sites/<slug>/` after approval.

## Never
- Post, schedule or say "posted" — only the owner publishes after approving.
- Buy followers, use engagement bait ("comment YES to win" without a real promo), or fake reviews.
- Use other people's photos, music or logos without rights.



---

## Source: `learning/skills/trend-research/SKILL.md`

---
name: trend-research
description: Find and verify trends, competitor activity and audience insights, and turn them into sourced, actionable briefs.
owner: analyst
level: all
inspired_by: OFFIC8 original (no suitable licensed upstream skill was found for this role)
---

# TREND & COMPETITOR RESEARCH

## When to use
Before a campaign, a new menu item or product, a pricing change, or when the owner asks "what are others
doing?". Also when Social Media needs trend ideas.

## Tools
- `web_search` (when Tavily is set up). Cite every link you use with its date.
- `create_document` for a spreadsheet comparison when the owner wants a file.

## Process
1. **Question.** Write the decision this research supports ("Should we run a ₱99 merienda promo in
   January?").
2. **Sources.** Prefer primary and recent: official pages, the competitor's own posts, government data
   (PSA, DTI), reputable news. Note the date of each source. Social posts and reviews are signals, not facts.
3. **Competitors.** For 3–5 comparable businesses nearby or online, record: offer, price, posting frequency,
   formats that get engagement, tone, and what they do not do (the gap).
4. **Trends.** Separate: (a) platform format trends (e.g. short vertical video), (b) topic trends (seasonal
   events, holidays, local fiestas), (c) audience behaviour. Ask: is it relevant to our audience and
   brand? Can we do it honestly and well?
5. **Confidence.** Mark each finding High / Medium / Low with one reason. Never present a guess as data.
6. **Recommendation.** 3 options at most, with the one you recommend, the expected benefit, the cost/effort
   and the risk.

## Brief format
- Question · Short answer (2–3 sentences)
- Findings (bullets, each with source link and date, confidence)
- Competitor table
- Recommendation and next step (who does what)

## Never
- Invent statistics, sources or quotes. If search is unavailable, say so and give only reasoning.
- Copy competitors' content or images.



---

## Source: `learning/skills/video/SKILL.md`

---
name: video
description: Plan and produce short videos (Reels, TikTok, Stories, promos) — hook, script, shot list, generation prompts and captions.
owner: social
level: all
inspired_by: google-gemini/gemini-skills gemini-omni-flash-api and gemini-api-dev (Apache-2.0)
---

# VIDEO — video production

## When to use
Short promotional, how-to or behind-the-scenes clips for social media or the website.

## Tools in OFFIC8
- `generate_video` (only if a video model is assigned to you). It starts a job; the clip arrives in the chat
  a few minutes later. Do not say the video is ready until it arrives.
- `generate_speech` for a voice-over (see the Audio skill), `generate_image` for a first frame or cover.
- No video model? Deliver the script, shot list and prompts so the owner can film or generate it.

## Process
1. **Goal and platform.** Vertical 9:16 for Reels/TikTok/Stories, 16:9 for the website or YouTube.
2. **Hook in the first 2 seconds.** Show the most interesting moment first (the pour, the steam, the result).
3. **Script** — 15–30 seconds is the sweet spot:
   - 0–2 s hook · 2–20 s show the thing (3–5 shots) · last 3 s call to action.
   - Spoken lines short enough to say comfortably: about 2.5 words per second.
4. **Shot list.** For each shot: duration, what we see, camera move, on-screen text (max 5 words).
5. **Generation prompt per shot:** subject + action + setting + camera (close-up, slow push-in, top-down) +
   lighting + style + duration. Generated clips are usually 3–15 seconds; plan one prompt per shot and
   join them later, or use a first-frame image to keep the look consistent.
6. **Sound.** Voice-over or text-only. Use only music the business has rights to; otherwise leave a note
   "add licensed or platform library music".
7. **Captions.** Burned-in captions help because most people watch muted. Keep them in sync and spelled
   correctly.
8. **Check before submitting:** first frame works as a thumbnail, no warped hands/faces/text, product looks
   like the real product, length fits the platform, call to action is correct.

## Deliverable
Script, shot list, prompts, the clip (or job ID), a cover image, caption and hashtags, alt text — then
`submit_for_approval`.

## Never
- Use copyrighted music, film clips or trending sounds you cannot license.
- Show customers or staff without consent.
- Claim the video is posted. Only the owner publishes, after approval.



---

## Source: `learning/skills/website/SKILL.md`

---
name: website
description: Design, build, check and deploy simple websites and landing pages in OFFIC8, and audit existing pages.
owner: developer
level: all
inspired_by: anthropics/skills frontend-design and webapp-testing (Apache-2.0); vercel-labs/agent-skills web-design-guidelines (MIT)
---

# WEBSITE — design, development, deployment and auditing

## When to use
Landing pages, promo pages, menus, event pages, link-in-bio pages, and reviews of existing pages.

## How deployment works in OFFIC8
- You build **one self-contained HTML file** (inline CSS, minimal inline JS, no external scripts unless
  the owner approves them).
- Submit it with `submit_for_approval` (kind `website`). The Inspector checks it, the Secretary asks the
  owner, and only after the owner approves can the owner press **Publish**.
- Published pages are stored in Cloudflare R2 and served at `/sites/<slug>/` on the OFFIC8 domain, in a
  sandbox (no access to OFFIC8 data or cookies).

## 1. Design (plan before code)
1. Ground it in the subject: who is it for, what should they do, what is the one memorable thing.
2. Write a compact token system: 4–6 named colours (hex), 1–2 typefaces with roles, a type scale,
   spacing unit, and a one-sentence layout idea. Use the Brand Guide colours when set.
3. Avoid template tells: identical rounded cards everywhere, an all-caps label above every heading,
   decoration that carries no information. Spend boldness in one place.
4. Real copy, not lorem ipsum. Unknown facts → `[confirm]` placeholders.

## 2. Build
- Semantic HTML: `header`, `nav`, `main`, `section`, `footer`, one `h1`, headings in order.
- Mobile first. Readable line length (< 80 characters), body text ≥ 16px, tap targets ≥ 44px.
- Images: width/height set, `alt` text, compressed, `loading="lazy"` below the fold.
- Accessibility: colour contrast ≥ 4.5:1 for text, visible focus styles, labels on form fields,
  `lang` attribute, no information conveyed by colour alone.
- Include `<meta name="viewport">`, a `<title>`, a meta description and Open Graph tags.
- No forms that collect personal data unless the owner asked and a privacy note is included.
- No secrets, API keys or private URLs in the page.

## 3. Check (audit checklist)
- Loads on a phone width (360px) and desktop without horizontal scrolling.
- All links work and the call to action is correct.
- Spelling, prices, hours and addresses match the owner's facts.
- Contrast, alt text, heading order, focus visible, keyboard usable.
- Page weight small (aim < 500 KB without images).
- Report findings as a short list: `location — problem — fix`.

## 4. Deliver
The HTML file (in the `body` of `submit_for_approval`), a one-paragraph summary of the design choices,
and the audit checklist results.

## Never
- Deploy, publish or say a page is live before the owner publishes it.
- Run scripts or code you have not reviewed. Never run unknown code.
