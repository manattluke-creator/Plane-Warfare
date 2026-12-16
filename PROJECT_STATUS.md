# Plane Warfare: project status

Live game: https://manattluke-creator.github.io/Plane-Warfare/ (GitHub Pages). Multiplayer server: Render free plan, `plane-warfare-server`.

## Completed

### Ground Assault & Combat Accessibility Update (protocol v3)
- **Connection indicator.** The menu status line now follows the real lobby WebSocket: connecting, waking server (with a seconds counter and HTTP wake pings for up to 110 s), online (with pilot count), connection lost / reconnecting, unreachable (auto-retry every 15 s, click to retry), device offline, game outdated (click to reload) and server updating. Cause of the old false "unreachable": a single HTTP probe that failed while Render was waking and was never corrected by the working WebSocket; the heartbeat also dropped healthy links in background tabs.
- **Aim assist.** Green lead box on the enemy nearest the crosshair (or the selected one). Rounds fired with the crosshair inside it are guided by the server; ammunition, rate of fire, range, line of sight and damage stay server-side. Toggle in Settings, on by default.
- **Trackpad / mouse pointer steering** as a third way to fly, chosen on the main menu (no pointer capture).
- **HUD.** Health bars about 50% larger, outlined labels, clearer selected-target marker, site markers with name, distance and percentage standing, per-structure bars near a site.
- **Ground assault.** 18 sites and 228 destructible targets (2 airbases, 4 camps, 3 towns, 3 industrial complexes, 6 outposts), 13 structure types, damaged and wrecked states, shared site-completion bonus, rebuild timers, no rewards from friendly sites or Practice Mode.
- **Audio.** Master, sound-effects and engine volumes plus an engine on/off switch; a single engine voice for the whole session.

### Batch 1
- **Minimap** (done). Heading-up disc with terrain, runways, sites by type (camp triangle, town square, industry diamond, airbase circle, outpost dot; blue friendly, red enemy, amber neutral, grey when destroyed), aircraft arrowheads, missiles and a north marker. `M` cycles three zoom levels (1.5, 3.2, 6.5 km); Settings can hide it. Terrain is painted once into a 176 px bitmap. Tests: 4 unit tests; browser check at 1366×650 shows no measurable frame cost.
- **Kill streaks** (done, protocol v4). The server counts kills in a row per life. Double Kill (2, +10 coins), Triple Kill (3, +20), Rampage (5, +35), Ace (7, +60); each tier is announced and paid once per life. Idle victims and a victim killed more than three times in a match do not count; death and the end of a match reset it; Practice Mode shows streaks but pays nothing. HUD shows the current streak from 2 upward. Tests: 2 simulation tests.
- **Aircraft damage effects** (done, client only). Under 75% hull a thin pale wisp, under 50% grey smoke, under 25% thick dark smoke with flame and sparks, plus a CRITICAL DAMAGE warning, flashing hull bar and a quiet alarm for the pilot. Destroyed aircraft throw burning fragments from a fixed pool of 12. Puff rates scale with the graphics setting; sounds follow the sound-effects volume. Tests: 3 unit tests.
- **Daily missions** (done). Three missions per UTC day (easy, medium, hard) chosen from the day number, the same for everyone: eliminations, assists, bombing, ground targets, whole sites, matches finished, wins. Rewards 50 to 240 coins. Progress is stored in the signed profile and advances only from rewards the server paid in live online matches (never Practice Mode, warm-up, idle or farmed victims). Rewards are claimed in the menu; the server pays each once, ignores repeat or forged claims, and pays finished-but-unclaimed missions automatically at the reset. The reset uses only the server's clock (00:00 UTC). The card is on the main menu and the pause menu; finishing a mission in flight shows a notice. Saves from before missions existed still load. Tests: 5 unit tests, 1 real-WebSocket test, two-browser check.
- **Aircraft skins** (done, protocol v5). Hangar has a Paint schemes tab: Standard plus ten purchasable schemes per aircraft (Woodland, Desert, Arctic and Urban camouflage, Ocean Patrol, Night Black, Polished Metal, Tiger Stripes, Airshow Red, Sunburst; 300 to 750 coins). Clicking a scheme shows it on the aircraft circling beside the panel (main menu); owned schemes are equipped free. Ownership and the equipped scheme are kept per aircraft in the signed profile, applied by the server at the next spawn and sent to every client in the roster. Cosmetic only: stats, hit boxes and team markings are unchanged. A skin reuses the aircraft's vertex positions and normals and the one shared material; only a colour buffer differs. Tests: 5 unit tests, 1 real-WebSocket test, two-browser check.
- **AI aircraft in public matches** (done, protocol v6). Public rooms are topped up to six participants with AI pilots that run on the authoritative server. They leave one by one as people join (twelve people still fit), come back when people leave, and are placed so team games stay even. They are named "Bot ..." and marked AI on the scoreboard. They fly the same flight model through the same controls as players: dogfighting with lead aim that carries a skill-dependent error, burst fire, missiles through the normal server lock (with hesitation and a cooldown), breaking away from incoming missiles, bombing runs on enemy sites, terrain, ceiling and boundary avoidance. No aim assist, no upgrades, gunfire at 60% damage, skill from 0.30 to 0.85 per pilot. Rewards against AI are reduced: kill 20 (50 against a person), assist 10, win bonus 30 when fewer than two people played; AI never earn coins. A match starts with one person plus AI. Room creators choose "Fill empty seats with AI" or "People only" (default on for public, selectable for private). Operator switch: `BOTS=0`. Tests: 6 simulation tests, two-browser check.

### Batch 2, sections 11 to 15: accounts, protected migration, leaderboards, database (protocol still v6)
Sections 1 to 10 of Batch 2 were never received; only 11 to 15 were given.
- **Optional accounts** (`server/accounts.ts`): username and password only. Register, log in, log out (here or everywhere), change password, new recovery code, delete account. Passwords are scrypt hashes; sessions (90 days, renewed in use, 10 devices at most) and recovery codes are stored as digests. Limits on password and code guessing per account and on requests per address.
- **Recovery:** a one-time code shown at registration resets the password, signs every device out and is replaced. No e-mail is collected, so there is no other way back in.
- **Existing players protected:** guests are untouched. Old signed saves load as before (and are credited XP from coins already earned). Registering moves a guest's verified progress into the account in the same database statement that records the move, so it happens fully or not at all; each guest identity moves once, each account takes guest progress once; the moved save is then void (no duplicate balance) but is kept in the database record and as a browser backup. `PROFILE_SECRET` was not touched.
- **XP and military ranks** (`src/shared/ranks.ts`): 15 ranks, XP from the same server rewards that pay coins.
- **Leaderboards** (`src/shared/boards.ts`): eight boards × all time / this week / today, top 100, 25 per page, own place always shown, top three highlighted, public pilot profiles, ratio board needs a minimum number of matches, PvP kills counted apart from AI kills, Practice Mode and warm-ups excluded because only room rewards are recorded. One cached query per board per minute.
- **Database** (`server/db.ts`): any PostgreSQL through `DATABASE_URL`; Neon's free plan is documented in the README. Verified TLS, additive recorded schema steps, account progress written within 10 s (at once for purchases) and before shutdown, `npm run db:export` / `db:import` for backups. Without `DATABASE_URL` the server behaves exactly as before and the menu hides both buttons.
- **Menu:** Leaderboards and Account buttons (shown only when the server offers accounts), rank beside the coin balance.

### Earlier
- Combat & Progression Update: keyboard flight, homing missiles, bombs, coins, nine upgrade categories, signed anonymous saves, optional Upstash backup.
- Core game: 3 aircraft, Team Deathmatch and Free-for-All, Quick Play, server browser, private rooms, invite links, Practice Mode (offline).

## Test results (after Batch 2 sections 11 to 15)
- `npm test`: **90 tests, 90 pass.** New: 16 account/migration/leaderboard tests against a real embedded PostgreSQL (also run once through the production `pg` driver over the PostgreSQL wire protocol: 16 of 16), 4 over the real server's web API and WebSockets, 2 that stop and restart the real server.
  - Registration, login, logout, recovery, password change, deletion; nothing secret readable in any table; password and recovery-code guessing cut off.
  - Migration with representative old and current guest saves: every field arrives; a second attempt, four simultaneous attempts, a forged save and a failed registration all leave balances and the guest save correct; the moved save is void afterwards, also after a restart.
  - Progress across devices and across a clean stop and a kill of the server process.
  - Leaderboards: order, top 100 of 130, exact rank beyond the list, daily and weekly filters, ratio minimum, paging, public profile contents, a real kill from the network combat test appearing on the all-time, weekly and daily boards.
  - Guests: the whole earlier suite runs with accounts switched on, and a separate test runs the server with no database.
- Headless Chrome at 1366×650, local server, two browsers: register with guest progress (1,500 coins kept), recovery code shown once, leaderboards and pilot profile, flying under the account name, log out and in, second browser logging in, moving another browser's guest progress in once, password change signing the other browser out, recovery by code, account deletion. No console errors; the menu still fits the screen.
- **Live server and live Neon database (2026-12-16), throwaway test pilots only, removed afterwards:**
  - A new guest bought an upgrade, registered, and the account held the same 50 coins and upgrade; a failed registration first left the guest untouched; the old guest save then gave a new pilot, and a second account made with it started from scratch.
  - Login from a second connection saw the same pilot; a wrong password was refused; a request from another website was refused (403).
  - The row was read back from Neon (coins, upgrade, scrypt hash, digests only); the link to Neon is TLS 1.3 with the certificate verified, and Neon refuses unencrypted connections.
  - After restarting the Render service, the same session and a fresh login both returned the same progress, and the moved guest save was still void.
  - In a real browser on the live site: register, reload still signed in, leaderboards, log out, log in, delete account, with no console errors. An existing guest pilot from earlier testing still had its 345 coins and saw both new buttons.
- Earlier results (Batch 1, live): Quick Play alone gets 5 AI pilots; bot kill pays 20; missions, streaks and saved coins verified on the live site; 60 FPS at 1366×650 with six aircraft; 16 AI-filled rooms use 0.2% of a core.
- Build: 198 KB gzipped JavaScript, 0.7 MB in total (limit 10 MB).

## Unresolved / worth knowing
- Paint preview is on the main-menu hangar only; in the pause menu the schemes show as colour swatches.
- In team games, if the people are split very unevenly, AI pilots all join the smaller side but cannot fully even it out until the next match reshuffles teams.
- Frame rates above were measured in headless Chrome on a Mac, not on a physical Chromebook.
- The optional Upstash backup is still not configured (free, but needs the owner to create the database); progress relies on the signed browser save.
- **Accounts and leaderboards are live** (2026-12-16): `DATABASE_URL` is set on Render and `/health` reports `"accounts":true`. The database is the Neon project `ancient-wildflower-71958731`, production branch.
- Batch 2 sections 1 to 10 were not in the message received and are not started.
- A guest may still fly under a callsign that matches a registered username; leaderboards list accounts only, so this affects name display in matches, not rankings.
- Kills recorded before this update are all counted as PvP, because AI pilots had existed for under a day and old saves did not record the difference.
- If the database is unreachable from the moment the server starts, it cannot know which guest saves were already moved, so such a save (if the player restored it by hand) would play as a guest until the database answers. It still cannot be moved into an account twice.
- Address-based limits assume Render passes the caller's address in `X-Forwarded-For`; per-account limits do not depend on it.

## Remaining
- Batch 2 sections 1 to 10, once provided.

## Notes for whoever continues
- Render does not auto-deploy on push. Deploy with `render deploys create <service id> --commit <sha> --confirm`, then check `/health` reports the expected protocol version.
- `PROFILE_SECRET` on Render must never be changed: it signs every player's save.
- Browser test scripts live in the untracked `.scratch/` folder. Run at most two headless browsers and stop them afterwards.
