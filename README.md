# Plane Warfare

A lightweight 3D multiplayer dogfighting game that runs in the browser, built for low-end hardware such as school Chromebooks. Nothing to install.

**Play:** https://manattluke-creator.github.io/Plane-Warfare/

- Fifteen low-poly aircraft in five classes (fighters, interceptors, bombers, attack aircraft and multirole fighters), each class with its own ability; five are free, the rest unlock with coins (at any rank)
- Online Team Deathmatch, Free-for-All and **Ground War** for up to 12 pilots per room: Quick Play, a server browser, and private rooms with a 5-letter code or invite link
- Four battle maps: the original Archipelago, Desert Frontier, Frozen Highlands and Pacific Archipelago. Private rooms start on the host's choice, then every room votes on the next mode and map
- **Live Now** on the main menu: how many people are flying each mode and how many public matches are running, refreshed every 15 seconds, with the busiest mode marked Most Popular and a Join button for each. The card is up as soon as the menu opens ("Connecting to server…" until the first counts arrive, which can take a minute while the free server wakes), retries by itself after a failure and has a Retry button; counts the server can no longer confirm stay up marked Outdated, and no count is ever shown before the server gave one
- Optional squadrons, friends and parties of up to six for registered pilots (no text or voice chat)
- Practice Mode against clearly labelled training drones, which works without the multiplayer server
- Keyboard-only flying by default (no mouse or trackpad needed), with rebindable keys; mouse flight is optional
- Machine guns, homing missiles you can out-turn or decoy with flares, bombs, and destructible ground targets defended by anti-aircraft guns
- Repairs and resupply at friendly airfields, bonuses for destroying several ground targets in one bombing run
- Crashes explode where the aircraft hit, with fire, smoke and splash damage to nearby enemy structures, tanks and ships (never a source of score or coins)
- Flight School: nine short optional lessons that work offline
- Spectate other pilots while waiting to respawn
- Coins for kills, assists, ground targets and finished matches; five-level upgrades for each aircraft in the Hangar
- Progress is saved without any account or sign-up
- Assists, scoreboards, respawns with spawn protection
- Low / Medium / High / Auto graphics; Auto picks a light preset on weak or unknown hardware

## Controls

Keyboard flight is the default and needs no mouse. Every key can be changed in **Controls**. There are three ways to steer, chosen with *Steer with* on the main menu or in Settings (also from the pause menu): **WASD** (the table below), **Arrow keys** and **Trackpad / mouse**.

| Action | Key |
| --- | --- |
| Climb / dive | `W` / `S` |
| Turn left / right (banks by itself, levels out when released) | `A` / `D` |
| Roll left / right | `Q` / `E` |
| Throttle up / down | `↑` / `↓` |
| Machine guns | `Space` |
| Homing missile (hold the target near the nose until LOCK) | `F` |
| Drop bomb | `B` |
| Release flare (decoys a homing missile) | `G` |
| Select next enemy | `T` |
| Track the next enemy site | `O` |
| Level the aircraft | `X` |
| Camera: chase, cockpit, bomb sight | `C` |
| Minimap zoom | `M` |
| Air brake | left `Shift` |
| Reload guns | `R` |
| Scoreboard | hold `Tab` |
| Pause menu | `Esc` |
| While waiting to respawn: watch the next / previous pilot | `D` / `A` |

The aircraft holds the nose angle you leave it at and levels its wings when no turn key is held (this can be switched off).

**Steering with the arrow keys.** `↑` climbs, `↓` descends, `←` and `→` turn, and `W` / `S` become the throttle; every other key stays where it is, and the aircraft banks and levels itself exactly as in WASD mode. Arrow-key flight has its own set of keys in **Controls**, so changing one set never disturbs the other.

**Dives.** The flight assist holds the nose wherever you leave it, however steep, so a dive is never pulled back up; the level key (X) recovers. Rolling onto your back and pulling takes you down into a dive.

**Sides.** Your own side is always blue and listed first as YOUR TEAM; the enemy is always red, on aircraft, markers, the minimap, bases and the scoreboard alike.

**Finding targets.** Every site has a pointer in the sky above it: red for a target, blue for friendly, with its name, distance and how much is still standing. Headquarters, airfields, harbours and fleets have a larger pointer. The site being tracked has white corner marks, and an arrow at the edge of the screen points to it when it is out of view; `O` tracks the next site out. On the ground, sites stand on a contrasting compound with a red or blue band round it. *Settings > Ground objective labels* (main menu or pause menu) chooses what is labelled: All objectives, Enemy objectives only, Major objectives only or Off; how far away a label is shown (0.25, 0.5, 1, 2, 3 or 5 km, or Unlimited; 2 km and All by default, measured in a straight line from the aircraft, fading out near the limit); and separate switches for names, distances, health percentages, structure health bars, edge-of-screen arrows and markers on destroyed sites. Changes apply at once and are remembered. The labels are only labels: buildings, collisions, combat and the minimap are unaffected. The site you are tracking keeps a bare pointer beyond the limit, and the edge arrows have their own switch.

**Steering with the trackpad or mouse.** The main menu has a *Steer with* switch: **WASD keys** or **Trackpad / mouse**. In trackpad mode the aircraft flies toward the pointer: left and right of centre turns (tighter the farther out), above and below centre climbs and dives, and the centre flies straight and level. The pointer is never captured. Click fires, right click launches a missile, and every other key still works. **Settings** also keeps the two captured-mouse modes (mouse aim and virtual stick).

**Aim assist.** A green box marks where to aim so gunfire meets the enemy. While the crosshair is inside the box, the server guides the rounds onto that enemy; outside it, rounds fly straight as before. It never steers the aircraft, does not work through terrain, on team-mates or on spawn-protected aircraft, and can be switched off in Settings.

**Gun Lock Assist.** Keep an enemy within about 10° of the crosshair for five seconds. The count starts only when the green aim-assist box (AIM HERE, the same box aim assist has always drawn) appears on that enemy, and runs only while that box is on your screen and the enemy is in the cone: a yellow ring round the enemy fills up, with a quiet tick, and the ring turns green with a tone when the lock is on. If the box disappears (aim point off the screen, ground in the way), the enemy leaves the cone or you switch target, the count starts again from zero. The box needs Aim assist switched on and sits on the enemy aim assist would choose. With Gun Lock Assist on it is offered on enemies out to the aircraft's Gun Lock Range (1,000 m at level 1, 2,000 m at level 3, 4,000 m at level 10); beyond 900 m of aim point it reads AIM HERE and guides no rounds. With Gun Lock Assist off it is the 900 m box it always was. So with Aim assist off there is no box and no gun lock. The yellow ring is the gun lock's own indicator and never starts the count by itself. For up to eight seconds the aircraft then eases its own nose toward the green aim box (where the rounds will meet the enemy, not where the enemy is now), using at most 65 % of its turning power. You still fire, and you keep the throttle, roll and stick. While a lock is steering, the rounds are **not** guided, so the two aids never add up. The lock ends when the time is up, when the enemy gets more than about 20° off the nose or more than an eighth beyond your gun lock range, goes behind terrain or is shot down, when you steer firmly yourself, or when you press `Z` (rebindable); then it rests for four seconds and must be acquired again. It never takes a team-mate or a spawn-protected aircraft, never steers you down toward the ground, and leaves a dive of your own alone. An enemy escapes by turning hard. It is on by default and has its own switch in Settings (main menu and pause menu), separate from aim assist and from missile locking; switching it off lets go of a lock at once. It only moves your own stick: the server simulates and validates everything exactly as before.

**Gun Lock Range.** A tenth upgrade in the Hangar, bought per aircraft, sets how far a gun lock reaches: 1,000 m (level 1, free), then 1,500, 2,000, 2,300, 2,600, 2,900, 3,200, 3,500, 3,750 and 4,000 m (level 10), for 150, 250, 400, 600, 900, 1,250, 1,650, 2,100 and 2,600 coins (9,900 in all). The Hangar shows the range you have, the next one and its price. It changes nothing about the guns: rounds fly as far, hit as hard and are guided no farther than before (about 1,100 m of reach, 900 m of aim assist), and a lock is still acquired under the aim-assist box, which reaches as far as the range bought; a lock that is on holds an eighth farther as the enemy pulls away. The five seconds to acquire, the eight-second lock, the four-second rest and the 65 % steering limit are the same at every level. Purchases are made and kept by the server, which gives each aircraft its range when it spawns and checks every lock a client reports against it (distance, enemy, not spawn-protected, time limits); a lock it does not allow is called off. The server also keeps its own count: it watches which enemies are in each pilot's cone and under the aim-assist box (aim assist on, enemy within the range bought plus a latency allowance), and allows a lock only on one that has stayed there, with no ground in between, for the five seconds.

**Sound.** Settings has a master volume, a sound-effects volume, an engine sound switch and an engine volume. Switching the engine off silences the hum immediately and leaves every other sound alone.

**Flares.** Each aircraft carries four. A flare released while a missile is chasing you will usually pull it away, less reliably the closer the missile already is, and not at all at point-blank range, so turning still matters. There is a three-second pause between flares.

**Repairs and resupply.** The green box around a friendly runway is a service zone. Fly through it low and slowly (below 220 m and 430 km/h), or land, and the hull, ammunition, missiles, bombs and flares come back over a few seconds. Service pauses if you are being shot at or have just fired. In team games the enemy base will not serve you.

**Flight School.** *Flight School* on the main menu teaches all of this in ten short lessons, including one on Gun Lock Assist. Skip or repeat any of them; nothing in it earns coins or XP.

## Text chat

Online matches have a chat window under the kill feed in the top-right corner. It works the same for registered pilots and guests; Practice and Flight School have none.

- **Keys and buttons.** Enter or the Chat button opens the chat box, Enter or Send sends, Esc or ✕ closes; nothing else closes it (a click on the game leaves it open). While the box is open nothing typed, clicked or moved reaches the aircraft. Tab switches channel while typing, Page Up and Page Down scroll.
- **Channels.** All goes to everyone in the match; Team goes only to your side (not offered in Free-for-All). The channel stays where you left it and is shown beside the text box.
- **The window.** Each line shows the sender's rank badge and name in their team colour (your side blue, the enemy red). Each message fades on its own 15 seconds after it arrived; the tabs and the Chat button always stay on screen; the arrow on the window opens the last 80 lines to scroll through.
- **Mute, block, report.** Click a name in the opened window. Mute hides that player for the match, Block hides them in every match (the list is kept in this browser and can be cleared in Settings), Report sends their recent lines to the server log and mutes them for you. Three different players reporting the same pilot pause that pilot's chat for ten minutes.
- **What is filtered.** Swearing, jokes and trash talk are allowed. The server always masks racial and other hate slurs, including spellings with digits, symbols, spaces or look-alike letters, and leaves ordinary words alone (Niger, raccoon, cockpit, snigger). It refuses threats that reach outside the game, telling someone to harm themselves, and personal details: phone numbers, email, street and internet addresses, somebody's real name. "I will kill you" is the game and is fine.
- **Limits.** 250 characters a message; a burst of five, then one every two and a half seconds; no immediate repeats; hammering the key earns a fifteen-second pause.
- **Settings.** Chat on or off, window opacity, text size, how long messages stay, and an optional swear-word filter that is off unless you switch it on.
- Messages are relayed over the game's own WebSocket and are never stored; they are plain text from end to end.

## Ground assault

The original map has 18 military sites with 228 separate targets (the newer maps have 20 to 22 sites and about 265 targets each): 2 airbases, 4 camps, 3 towns, 3 industrial complexes and 6 outposts. Each structure has its own health and coin reward and shows damaged and destroyed states. One bomb damages everything inside its blast. Destroying every target of an enemy site pays a bonus (larger for bigger and better defended sites) shared between the pilots who did the damage. Sites are rebuilt after a few minutes. Your own team's sites pay nothing. Destroying several targets in one bombing run pays extra: Double Destruction (2 targets, +15 coins), Triple Destruction (3, +30) and Mass Destruction (5, +60).

## Aircraft classes

| Class | Ability | Free aircraft |
| --- | --- | --- |
| Fighter | Missiles lock on faster | Nightshade, Stormcrow |
| Interceptor | Afterburner (V): a burst of speed on a cooldown | Razorwing |
| Bomber | Bigger bomb blast, more bombs and flares, tougher against flak | none (cheapest: Anvil) |
| Attack | Guns do extra damage to ground targets, tougher against flak | Ironhide |
| Multirole | Repairs and re-arms faster at airfields | Skylance |

The ten newer aircraft cost 700 to 3,000 coins and can be bought at any rank, but dearer does not mean better: every aircraft trades speed, agility, armour and weapons, and the automated tests check that none beats another on every count. The Hangar filters by class, compares any aircraft with the one you fly, shows your record in each, and lets you test-fly a locked aircraft on the practice range. Everything a pilot already owned stays owned.

## Warships

The Hangar has a **Naval** tab. A warship is chosen like an aircraft and launched from your side's naval base instead of the runway.

| Ship | Hull | Missiles | Speed | Armour | Unlock |
| --- | --- | --- | --- | --- | --- |
| Patrol Boat | 500 | 15 | Fast | Light | Free |
| Destroyer | 1,200 | 30 | Medium | Heavy | 2,800 coins |
| Battleship | 2,500 | 40 | Slow | Very heavy | 5,000 coins |

- **Weapons.** Turreted anti-aircraft guns with a deep magazine that reloads itself (Space), homing missiles that lock onto enemy aircraft where the weapons point (F, with a pause of about a second between launches, and each launcher reloads on its own), and a naval cannon for ships and shore targets (B). An orange ring shows where a shell will land; raising the guns throws it farther.
- **Controls.** W/S set the engine order, which stays where you leave it (S past stop is astern, X is all stop), and A/D are the rudder. The weapons are aimed separately: with the arrow keys in WASD mode, with W/A/S/D in arrow-key mode, and with the pointer or mouse in the trackpad and mouse modes (both key sets then steer). C changes the camera (Chase, Bridge, High).
- **The sea.** Ships cannot sail onto land or out of the map: they stop short of the shallows and are backed off astern. Ships sail in Team Deathmatch, Ground War and Practice on the Archipelago and the Pacific Archipelago. Each side may have two crewed warships at sea; if the limit is reached, or the match has no sea, you fly the Skylance for that life.
- **Naval bases.** One a side on the two island maps. Lying inside your own base's ring of buoys at under 27 knots repairs the hull and reloads missiles and shells, unless you were hit or fired a moment ago.
- **Balance.** Ships out-gun any aircraft in a sustained fight but cannot dodge. A bomb on the deck does 190 damage (a missile 62); gun rounds are mostly stopped by armour (15%, 55% and 70% for the three ships) except from attack aircraft, whose cannon also do their anti-ground bonus, and attack aircraft take 40% less from a ship's flak. Sinking a ship pays a bounty on top of the kill: 60, 110 or 180 coins, with matching XP.
- **AI.** With AI switched on, each side has an AI destroyer at sea in team games on the island maps, and AI pilots bomb and strafe enemy ships.
- **Upgrades.** Six per ship: armor and health, missile capacity, missile reload, gun damage, movement speed and targeting range. Ownership, upgrades, paint and records are saved like an aircraft's.
- **Naval Training** in Flight School teaches the helm, the weapons and the base in a Patrol Boat.

## Ground War

Two teams of up to six (AI pilots fill empty seats) fight a 15-minute war over each other's bases. Each side holds a headquarters, airfields, camps, supply complexes, radar stations and defensive positions.

- Nothing that is destroyed is rebuilt until the match is over. The bars at the top show how much of each side's forces still stand.
- Points come from targets (more for the valuable ones), from finishing off a whole site (5 to 30 by its importance) and from shooting down aircraft (3 each).
- A headquarters cannot be damaged until its side is down to 65% strength. Destroying it wins the match at once; if time runs out, the side with more of its forces left wins, then the side with more points.
- Only your own side's airfields repair and re-arm you. AI strike aircraft bomb the most valuable site still standing, fighters cover their bases or hunt, and all of them go home to re-arm.
- A finished Ground War pays 70 coins and a win 100 more (other modes: 40 and 60 for matches about half as long).

## Christmas event: Operation: Save Santa (until 5 January 2027)

Open it with the **Christmas Event** button on the main menu.

- One to six pilots escort Santa's sleigh from the North Pole to Yulestad on a snowy map of its own, North Pole Run. AI wingmen fly in every seat a person does not, so it can be played alone. *Join an Escort* puts you with other players; *Private Escort* opens a room for you and anyone you give the code to.
- Raiders arrive in nine raids that grow through the journey and with the size of the party. They fight the escort first, then turn on the sleigh. The sleigh follows a marked route (gold markers in the sky, a dotted line on the minimap) and takes about nine minutes.
- The top of the screen shows the sleigh's health, raiders left, distance to go and the raid number. You respawn beside the sleigh a few seconds after being shot down.
- **Win** if the sleigh arrives, **lose** if it is shot down. Either way the next journey starts shortly after.
- **Reward: the Santa Sleigh**, a Christmas 2026 exclusive aircraft with guns, missiles and bombs, flying like a multirole fighter. Every pilot who is there when the sleigh arrives and has flown the escort for at least 90 seconds gets it, once, for good. It appears in the Hangar under *Event aircraft* and can be flown in every mode, also after the event. It cannot be bought, and only the server gives it. Anyone can test-fly it in Practice from the event panel.
- **The sleigh's own kit.** It throws snowballs and drops Christmas presents (the same damage as the rounds and bombs they replace), trails red and white smoke when damaged, and has an ability of its own, **Christmas Spirit** (ability key, V): 20% hull back to every friendly aircraft within 500 m and 10% to itself, then a 60-second rest. It is switched off in Free-for-All. To pay for it the sleigh carries three missiles and a slightly slower gun than a multirole.
- When the event ends the button disappears and the server stops opening escorts; sleighs already earned are kept. The dates are in `src/shared/xmas.ts`.
- Festive sounds have their own switch and volume in Settings.

## Update Log

The **Updates** button on the main menu lists every release, newest first. A NEW badge shows when there is one you have not read, and the newest is shown once when you next open the game. Entries are in `src/client/updates.ts`; every update adds one.

## Maps

All four battle maps are the same size and use the same physics. Each has 18 to 22 destructible sites split evenly between the two sides (mirrored on the three newer maps), its own terrain, colours and scenery, and an accurate minimap. A browser only ever holds the map being played.

- **Archipelago**: the original islands, unchanged.
- **Desert Frontier**: dunes, a central plateau cut by a canyon, buttes and no water.
- **Frozen Highlands**: a snowbound mountain range with two passes and frozen lakes.
- **Pacific Archipelago**: tropical islands, harbours and warships at sea.

A private room starts on the map its host picks. After every online match (public or private) the lobby has 20 seconds to vote: for 10 seconds on the next game mode, then for 10 seconds on a map for that mode (click a card, or press its number). Only people vote, and votes can be changed until time runs out; the most votes wins, a tie or a round with no votes is settled at random, and the seasonal mode is offered only while its event runs. Everyone moves to the winner together, with sides dealt again where needed. Practice Mode has its own map choice on the main menu.

## Squadrons, friends and parties (optional, registered pilots)

Open **Friends** on the main menu after logging in. Guests keep playing every mode, map and aircraft exactly as before.

- **Friends**: search by username, send, accept or decline requests, and see who is online or in a match. *Join match* takes you into a friend's match when they allow it.
- **Parties**: invite friends or squadron mates who are online, up to six. When the leader presses Quick Play, creates a room or joins one, the others follow from the menu, and the party is kept on one team unless that would leave the teams more than two apart.
- **Squadrons**: up to 12 pilots under a unique name and a 2 to 4 character tag, shown as `[TAG] Name` in matches. The owner promotes officers and can hand the squadron over; officers invite pilots, approve requests and remove members; anyone may leave. Recruitment is open or by invitation. The squadron page lists its pilots and what they earned while flying for it (XP, victories, Ground War victories, eliminations, ground targets), and the squadron leaderboards rank on the same figures, so recruiting a veteran does not import their past.
- **Privacy**: switch off friend requests, party invitations, your online status or friends joining your matches, and block any pilot. There is no text or voice chat.

## Coins, upgrades and saved progress

- Coins are earned only in live online matches: enemy aircraft 50, assist 20, ground targets 10 to 70 (plus 15 for bombing them), a whole enemy site 80 to 172 shared between those who destroyed it, kill streaks 10 to 60 (Double Kill, Triple Kill, Rampage, Ace), finishing a match 40, winning 60. Practice Mode, warm-up and the results screen pay nothing.
- **Daily missions:** three new missions every day at 00:00 UTC (easy, medium and hard, 50 to 240 coins). Progress counts only in online matches. Claim finished missions from the card on the main menu or pause menu; anything finished but unclaimed is paid automatically at the reset.
- **AI pilots:** quiet public rooms are filled to six with AI aircraft (named "Bot ...", marked AI on the scoreboard) that leave as people join. They are worth fewer coins: 20 for a kill, 10 for an assist. Room creators can switch them off.
- The server decides every reward. Shooting team-mates, hitting your own base, farming an idle or repeatedly killed player, and sitting idle through a match pay little or nothing.
- Each aircraft has nine upgrade categories with five levels (150, 250, 400, 600, 900 coins), and Gun Lock Range with ten (see Controls). A fully upgraded aircraft is roughly 6% faster, 10% more agile and 20% tougher, so skill still decides fights.
- **Paint schemes:** the Hangar's Paint schemes tab sells ten looks per aircraft (camouflage, arctic, black, polished metal and bright display colours, 300 to 750 coins). They change appearance only. Owned schemes can be swapped freely and other players see them.
- No account is needed. The server gives each browser a signed save and checks the signature on every visit, so progress cannot be edited. Clearing the browser's site data starts a new guest pilot.
- **XP and ranks:** every reward in an online match also earns XP, which sets a military rank from Recruit to Air Chief Marshal. Pilots who played before ranks existed were credited XP for the coins they had already earned.
- **Rank rewards:** rank never limits what can be bought. Each promotion pays a coin bonus once (100 coins for Airman rising to 3,500 for Air Chief Marshal) and opens cosmetics: five rank-only paint schemes for aircraft and warships, pilot titles, flight trails and profile banners. None of them changes how anything flies or fights. A rank progress bar (badge, XP against the next rank, percentage, XP to go and the next rewards) is on the main menu, the profile, the results screen and, optionally, the flight HUD; clicking it on the menu opens Ranks & Rewards, which lists all 15 ranks and lets you choose what to wear.

## Accounts and leaderboards (optional)

Accounts are on whenever the server has a database (see hosting, below); the live server has one. Without it the two menu buttons stay hidden and everything works as before.

- **Welcome prompt:** a pilot who is not signed in is asked once, on first opening the game, whether to create an account, log in or continue as a guest. Continuing as a guest is remembered in that browser, and the prompt never appears while signed in.
- **Account:** a username and a password, nothing else. No e-mail address or real name is asked for or stored. Guests can keep playing as guests forever.
- **Moving guest progress in:** creating an account on a browser that has guest progress moves all of it (coins, upgrades, paint, missions, records, XP) into the new account. A guest's progress can be moved exactly once, and an account can take in guest progress exactly once; an account made on a new computer can take in the guest progress of one other browser later, from the Account panel. If anything fails, the guest save is left exactly as it was.
- **Other computers:** log in and the same pilot is there. Changing the password signs every other computer out.
- **Forgotten password:** each account gets a recovery code when it is created (shown once). The code sets a new password, signs every computer out and is replaced by a new code. Without the code a password cannot be reset, because the game knows nothing else about the player.
- **Leaderboards:** XP and rank, eliminations, PvP eliminations (real pilots only), ground targets, wins, kill/death ratio (after 10 matches), best kill streak, coins earned, Ground War victories and Ground War objectives; each for all time, this week (Monday to Sunday, UTC) and today. The top 100 are listed 25 to a page with the top three highlighted; a signed-in pilot always sees their own place. Clicking a pilot shows their public profile. Only registered pilots are listed, and only online matches count.
- **Safety:** passwords are stored only as salted scrypt hashes; session tokens and recovery codes only as SHA-256 digests. Wrong passwords are limited per account (8 in 15 minutes), recovery codes per account (5 an hour), and requests per network address. The database is reached only by the server, over verified TLS.

## How it works

| Part | Where | Notes |
| --- | --- | --- |
| Game client | `src/client`, hosted on GitHub Pages | Three.js, client-side prediction, snapshot interpolation |
| Shared simulation | `src/shared` | Flight model, weapons, map and room logic used by both sides |
| Multiplayer server | `server/index.ts`, hosted on Render | Authoritative WebSocket server: validates movement and combat, lag compensation, reconnects |

The repository contains no secrets. The server address in `src/client/net.ts` is public by design, and the key that signs saved progress lives only in the server's environment (`PROFILE_SECRET`).

## Development

Requires Node.js 22.18 or newer.

```sh
npm install
npm run dev      # game at http://localhost:5173/Plane-Warfare/
npm run server   # multiplayer server at ws://localhost:8080 (used automatically on localhost)
npm test         # simulation tests plus end-to-end tests against a real server process
npm run build    # type-check and production build into dist/
```

Add `?server=wss://your-server.example` to the game URL to point the client at a different server.

Every push to `main` builds and publishes the client to GitHub Pages (`.github/workflows/deploy.yml`).

## Hosting the multiplayer server (Render, free plan)

The client expects the server at `wss://plane-warfare-server.onrender.com`. To create it:

1. Open https://render.com/deploy?repo=https://github.com/manattluke-creator/Plane-Warfare
2. Sign in to Render with the GitHub account that owns this repository, and allow Render to read the `Plane-Warfare` repository when asked.
3. Render reads `render.yaml` and shows one web service named `plane-warfare-server` on the Free plan. Click **Deploy Blueprint** (no payment details are needed for the Free plan).
4. Wait for the deploy to show **Live**, then open `https://plane-warfare-server.onrender.com/health`. It should show `{"ok":true,"game":"plane-warfare",...}`.
5. Reload the game. The menu shows "Multiplayer online".

If Render gives the service a different address (it adds a suffix when the name is already taken), put that address in `DEFAULT_SERVER_URL` in `src/client/net.ts` and push.

Things to know about the Free plan:

- The server sleeps after 15 minutes without players and takes about a minute to wake. The game shows a "waking the server" message and keeps trying.
- It includes 750 instance hours per month, enough for one always-on service.
- `ALLOWED_ORIGINS` in `render.yaml` limits game connections to pages served from `https://manattluke-creator.github.io`. Change it there if the site moves.
- Pushes to `main` redeploy the server only once Render is told about them; see *Automatic server deploys* below.
- `BOTS=0` switches AI pilots off for the whole server (they are on by default and cost almost no CPU).
- `PROFILE_SECRET` signs saved progress. The blueprint lets Render generate it. If it is ever changed or removed, existing saves stop being accepted and players start over; without it the health page shows `"persist":false`.

### Automatic server deploys

GitHub Pages updates on every push, but this Render service has never redeployed by itself, because the repository is not connected to it through Render's GitHub App. Either of these fixes it, free of charge (both need the owner's own Render and GitHub logins):

- **Deploy hook (recommended).** In the Render dashboard open the `plane-warfare-server` service, **Settings → Deploy Hook**, and copy the address. In GitHub open the repository's **Settings → Secrets and variables → Actions → New repository secret**, name it `RENDER_DEPLOY_HOOK` and paste the address. Treat the address like a password. From then on every push deploys the server first, waits until it answers with the new protocol version, and only then publishes the pages; if the server fails to come up the pages are left as they were, so players keep a working game.
- **Or reconnect the repository.** In the same service open **Settings → Build & Deploy → Repository** and connect it through **Connect GitHub** (this installs Render's GitHub App on the repository). Render then deploys every push by itself.

Without either, deploy by hand after pushing: **Manual Deploy → Deploy latest commit** in the dashboard, or `render deploys create <service id> --commit <full 40-character sha> --confirm` with the Render CLI.

**When the two are briefly out of step** nobody has to do anything. A page that is newer than the server says "The game server is being updated" and keeps retrying every ten seconds. A page that is older than the server fetches the new version by itself (never in the middle of a match or a practice flight). Practice Mode and Flight School work throughout.

### Switching on accounts and leaderboards: a free Neon database

Accounts need a permanent PostgreSQL database. [Neon](https://neon.com)'s Free plan fits: it is permanent rather than a trial, asks for no payment card, never bills overages, and gives 1 GB of storage per project (room for hundreds of thousands of pilots) and 100 compute-hours a month, with the database sleeping whenever nobody is playing. (Supabase's free plan was the alternative; it pauses a project after a week without activity and needs a manual restore, which would break the game over school holidays. Render's free Postgres is deleted after 30 days.)

1. The Neon project exists and this repository is linked to it (`neon init`; the link is in `.neon`, the connection details in `.env.local`, both ignored by Git). To start over elsewhere: sign up at https://console.neon.tech on the Free plan and create a project.
2. On the project dashboard (https://console.neon.tech/app/projects/ancient-wildflower-71958731) press **Connect** and copy the **connection string**. It starts with `postgresql://` and contains the database password, so treat it like one. The same value is `DATABASE_URL` in `.env.local`.
3. In the Render dashboard open `plane-warfare-server` → **Environment**, add a variable named `DATABASE_URL` with that string as its value, and save. Render restarts the server.
4. `https://plane-warfare-server.onrender.com/health` then shows `"accounts":true`, and the game's main menu shows **Leaders**, **Friends** and **Account**. The server creates its own tables the first time it starts, and adds new ones on later updates without touching existing rows.

The server creates its own tables the first time it connects. Do not put the connection string in this repository or anywhere in the game's web page; it belongs only in Render's environment. Leave `PROFILE_SECRET` alone: guests' saves, and moving them into accounts, depend on it.

If the database is ever unreachable, guests are unaffected, signed-in pilots are told and play as guests until it answers, and nothing already stored is lost. Removing `DATABASE_URL` switches accounts off again without touching guest saves.

**Local development.** `npm run server` does not read `.env.local`, so a local server has no accounts unless you export `DATABASE_URL` yourself (`DATABASE_URL=pglite://memory` gives a throwaway embedded database). `.env.local` points at the live players' database: for experiments run `neon checkout dev --create` first, which switches `.env.local` to a separate branch that expires after 7 days, and `neon checkout production` to switch back. The account tests can run against Neon with `TEST_DATABASE_URL`, but they empty the accounts table, so only ever on such a branch. `neon.ts` is Neon's branch policy file; the game does not import it.

**Backups.** Neon keeps a short history for point-in-time restore. For your own copy, run `DATABASE_URL='<connection string>' npm run db:export` on your computer: it writes every account to a private file in `backups/` (ignored by Git). `npm run db:import -- <file>` restores a backup into a database and only adds what is missing, so it cannot overwrite newer progress.

**Schema changes** live in `server/db.ts` as numbered steps that are recorded in the database and run once each; they only ever add.

### Optional: a free database as a second copy of every guest profile

Saved progress already survives server restarts, because the signed save lives in the player's browser and nothing is written to Render's temporary disk. A database adds one thing: the server keeps the newest save for every pilot, so an out-of-date browser save is brought back up to date. The server supports a free [Upstash Redis](https://upstash.com) database (no payment details required):

1. Create an account at https://console.upstash.com and create one **Redis** database on the Free plan.
2. On the database page, copy the **REST URL** and the **REST token**.
3. In the Render dashboard open `plane-warfare-server` → **Environment** and add `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` with those two values. Save; Render redeploys.
4. `https://plane-warfare-server.onrender.com/health` then shows `"store":true`.

Render's own free databases are not suitable for this: free Postgres is deleted 30 days after creation and free Key Value is in-memory only.
