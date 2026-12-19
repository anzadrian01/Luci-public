# LUCI Buyer Edition

LUCI as a hosted service for many people. LUCI runs on one Cloudflare Worker; each person who buys her
gets their own account with their own name and PIN. Buyers only ever see the app, never this code.

This repo started as a copy of the owner's own LUCI (Offic8Luci) with the owner's personal parts left
out. It is **not ready for buyers yet**: see "Build steps" below.

## What's in
Chat, voice (Groq Orpheus), pictures, web search, weather and news, alarms, reminders and timed tasks,
to-dos, notes, the morning brief, alarm sounds, design styles, spreadsheets and documents, the 3D and
face pages, the skill library, and the PC tools used by LUCI USB and LUCI Desktop.

## What's left out
Facebook, Instagram, reels, YouTube and TikTok posting, Shopify and shop delivery, products, leads,
the OFFIC8 office link, the Ollama bridge, Rodin 3D, website publishing, Telegram and phone calls.
Their code isn't here. `left-out.js` holds small stand-ins so the shared chat code keeps running.
The owner's name, family, towns, Pages and accounts were removed from her instructions.

## Accounts (`owner-lock.js`)
- Accounts are made only from invite codes. The first admin is made with the `LUCI_SETUP_CODE` secret,
  and only while no admin exists.
- PINs are stored as salted PBKDF2 hashes. 5 wrong PINs lock that one account for 15 minutes.
- Admins can make invites, list accounts and pause them. The Control Center and changes to the shared
  skill library are admin-only.

## Build steps
1. ✅ Accounts and sign-in
2. Tag every chat, alarm, to-do, note and setting with its account, and test that no account can see another's
3. Key page: each buyer adds their own Groq, Gemini and OpenAI keys, stored encrypted, shown only as the last 4 characters, deletable anytime; no fallback to the owner's keys
4. Profile: each buyer's name and city in her instructions, weather and news
5. Timed jobs (alarms, reminders, morning brief) run for each account separately
6. Hide the remaining owner-only tools (Control Center media, agents, Core skills) from buyers
7. Account sign-in in LUCI Desktop, LUCI USB and the phone app
8. Admin: delete a buyer and all their data and files

Until steps 2 and 3 are done, every account shares one chat history and the Worker's own keys, so
**don't invite buyers yet**.

## Setting up the Worker (later, not done yet)
1. Create the D1 databases `luci-public` and `luci-public-knowledge`, and the R2 bucket `luci-public-files`; put their IDs in `wrangler.toml`.
2. Apply `migrations/knowledge/0001_knowledge_base.sql` to `luci-public-knowledge`.
3. Add secrets: `LUCI_SETUP_CODE` (used once to make the admin), `LUCI_SESSION_SECRET` (64 random hex characters), and `LUCI_CONTACT_EMAIL` for the terms and privacy pages.
4. Copy LUCI's identity reference images into the new bucket.
5. Deploy, open the site, choose "I have an invite code" and enter the setup code to make the admin account.

## Tests
`npm test` (Node 22+, no install needed).
