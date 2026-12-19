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

## Skills copied from the owner's LUCI (`skill-sync.js`)
Every 15 minutes the Worker reads the owner's skill library (luci-id, bound as `SOURCE_KNOWLEDGE_DB`, read-only)
and copies new and changed skills here, so the owner's updates reach buyers. It holds back the owner's own identity
and standing rules, office dispatch skills, anything naming the owner, family, towns, business, Pages or accounts,
anything that looks like a key, token, phone number or email, items whose metadata says `"buyers": "never"`,
and indexes that point at a held skill. Admins can see the list and run it now at `/api/skill-sync`.
It never writes to the owner's library, and never touches skills made inside this edition.

## Accounts (`owner-lock.js`)
- Accounts are made only from invite codes. The first admin is made with the `LUCI_SETUP_CODE` secret,
  and only while no admin exists.
- PINs are stored as salted PBKDF2 hashes. 5 wrong PINs lock that one account for 15 minutes.
- Admins can make invites, list accounts and pause them. The Control Center and changes to the shared
  skill library are admin-only.

## Build steps
1. ✅ Accounts and sign-in
2. ✅ Each account's data kept apart (`tenancy.js`): its own tables (`u_<id>_luci_alarms` and so on) and its own file folder (`u/<id>/`), timed jobs run per account, and an admin can delete an account with all its data
3. Key page: each buyer adds their own Groq, Gemini and OpenAI keys, stored encrypted, shown only as the last 4 characters, deletable anytime; no fallback to the owner's keys
4. Profile: each buyer's name and city in her instructions, weather and news
5. Hide the remaining owner-only tools (Control Center media, agents, Core skills) from buyers
6. Account sign-in in LUCI Desktop, LUCI USB and the phone app

Until step 3 is done, every account uses the Worker's own AI keys, so **don't invite buyers yet**.

## Setting up the Worker (later, not done yet)
1. ✅ The D1 database `luci-public` exists (empty, Dec 20) with `migrations/luci-public/0001_shared_tables.sql` applied. Create the R2 bucket `luci-public-files`.
2. Skills copy over by themselves on the first 15-minute run (see above). LUCI's identity and standing rules for buyers are this edition's own.
3. Add secrets: `LUCI_SETUP_CODE` (used once to make the admin), `LUCI_SESSION_SECRET` (64 random hex characters), and `LUCI_CONTACT_EMAIL` for the terms and privacy pages.
4. Copy LUCI's identity reference images into the new bucket.
5. Deploy, open the site, choose "I have an invite code" and enter the setup code to make the admin account.

## Tests
`npm test` (Node 22+, no install needed).
