# Plane Warfare

A lightweight 3D multiplayer dogfighting game that runs in the browser, built for low-end hardware such as school Chromebooks. Nothing to install.

**Play:** https://manattluke-creator.github.io/Plane-Warfare/

- Five low-poly fighters with different speed, agility, armour and weapons
- Online Team Deathmatch and Free-for-All for up to 12 players per room: Quick Play, a server browser, and private rooms with a 5-letter code or invite link
- Practice Mode against clearly labelled training drones, which works without the multiplayer server
- Keyboard-only flying by default (no mouse or trackpad needed), with rebindable keys; mouse flight is optional
- Machine guns, homing missiles you can out-turn, bombs, and destructible ground targets defended by anti-aircraft guns
- Coins for kills, assists, ground targets and finished matches; five-level upgrades for each aircraft in the Hangar
- Progress is saved without any account or sign-up
- Assists, scoreboards, respawns with spawn protection
- Low / Medium / High / Auto graphics; Auto picks a light preset on weak or unknown hardware

## Controls

Keyboard flight is the default and needs no mouse. Every key can be changed in **Controls**.

| Action | Key |
| --- | --- |
| Climb / dive | `W` / `S` |
| Turn left / right (banks by itself, levels out when released) | `A` / `D` |
| Roll left / right | `Q` / `E` |
| Throttle up / down | `↑` / `↓` |
| Machine guns | `Space` |
| Homing missile (hold the target near the nose until LOCK) | `F` |
| Drop bomb | `B` |
| Select next enemy | `T` |
| Level the aircraft | `X` |
| Camera: chase, cockpit, bomb sight | `C` |
| Minimap zoom | `M` |
| Air brake | left `Shift` |
| Reload guns | `R` |
| Scoreboard | hold `Tab` |
| Pause menu | `Esc` |

The aircraft holds the nose angle you leave it at and levels its wings when no turn key is held (this can be switched off).

**Steering with the trackpad or mouse.** The main menu has a *Steer with* switch: **WASD keys** or **Trackpad / mouse**. In trackpad mode the aircraft flies toward the pointer: left and right of centre turns (tighter the farther out), above and below centre climbs and dives, and the centre flies straight and level. The pointer is never captured. Click fires, right click launches a missile, and every other key still works. **Settings** also keeps the two captured-mouse modes (mouse aim and virtual stick).

**Aim assist.** A green box marks where to aim so gunfire meets the enemy. While the crosshair is inside the box, the server guides the rounds onto that enemy; outside it, rounds fly straight as before. It never steers the aircraft, does not work through terrain, on team-mates or on spawn-protected aircraft, and can be switched off in Settings.

**Sound.** Settings has a master volume, a sound-effects volume, an engine sound switch and an engine volume. Switching the engine off silences the hum immediately and leaves every other sound alone.

## Ground assault

The map has 18 military sites with 228 separate targets: 2 airbases, 4 camps, 3 towns, 3 industrial complexes and 6 outposts. Each structure has its own health and coin reward and shows damaged and destroyed states. One bomb damages everything inside its blast. Destroying every target of an enemy site pays a bonus (larger for bigger and better defended sites) shared between the pilots who did the damage. Sites are rebuilt after a few minutes. Your own team's sites pay nothing.

## Coins, upgrades and saved progress

- Coins are earned only in live online matches: enemy aircraft 50, assist 20, ground targets 10 to 70 (plus 15 for bombing them), a whole enemy site 80 to 172 shared between those who destroyed it, kill streaks 10 to 60 (Double Kill, Triple Kill, Rampage, Ace), finishing a match 40, winning 60. Practice Mode, warm-up and the results screen pay nothing.
- **Daily missions:** three new missions every day at 00:00 UTC (easy, medium and hard, 50 to 240 coins). Progress counts only in online matches. Claim finished missions from the card on the main menu or pause menu; anything finished but unclaimed is paid automatically at the reset.
- **AI pilots:** quiet public rooms are filled to six with AI aircraft (named "Bot ...", marked AI on the scoreboard) that leave as people join. They are worth fewer coins: 20 for a kill, 10 for an assist. Room creators can switch them off.
- The server decides every reward. Shooting team-mates, hitting your own base, farming an idle or repeatedly killed player, and sitting idle through a match pay little or nothing.
- Each aircraft has nine upgrade categories with five levels (150, 250, 400, 600, 900 coins). A fully upgraded aircraft is roughly 6% faster, 10% more agile and 20% tougher, so skill still decides fights.
- **Paint schemes:** the Hangar's Paint schemes tab sells ten looks per aircraft (camouflage, arctic, black, polished metal and bright display colours, 300 to 750 coins). They change appearance only. Owned schemes can be swapped freely and other players see them.
- No account is needed. The server gives each browser a signed save and checks the signature on every visit, so progress cannot be edited. Clearing the browser's site data starts a new pilot unless the optional database below is set up.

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
- Later pushes to `main` redeploy the server automatically.
- `BOTS=0` switches AI pilots off for the whole server (they are on by default and cost almost no CPU).
- `PROFILE_SECRET` signs saved progress. The blueprint lets Render generate it. If it is ever changed or removed, existing saves stop being accepted and players start over; without it the health page shows `"persist":false`.

### Optional: a free database as a second copy of every profile

Saved progress already survives server restarts, because the signed save lives in the player's browser and nothing is written to Render's temporary disk. A database adds one thing: the server keeps the newest save for every pilot, so an out-of-date browser save is brought back up to date. The server supports a free [Upstash Redis](https://upstash.com) database (no payment details required):

1. Create an account at https://console.upstash.com and create one **Redis** database on the Free plan.
2. On the database page, copy the **REST URL** and the **REST token**.
3. In the Render dashboard open `plane-warfare-server` → **Environment** and add `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` with those two values. Save; Render redeploys.
4. `https://plane-warfare-server.onrender.com/health` then shows `"store":true`.

Render's own free databases are not suitable for this: free Postgres is deleted 30 days after creation and free Key Value is in-memory only.
