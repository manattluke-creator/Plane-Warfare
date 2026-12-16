# Plane Warfare

A lightweight 3D multiplayer dogfighting game that runs in the browser, built for low-end hardware such as school Chromebooks. Nothing to install.

**Play:** https://manattluke-creator.github.io/Plane-Warfare/

- Five low-poly fighters with different speed, agility, armour and weapons
- Online Team Deathmatch and Free-for-All for up to 12 players per room: Quick Play, a server browser, and private rooms with a 5-letter code or invite link
- Practice Mode against clearly labelled training drones, which works without the multiplayer server
- Machine guns, lock-on missiles, assists, scoreboards, respawns with spawn protection
- Low / Medium / High / Auto graphics; Auto picks a light preset on weak or unknown hardware

## Controls

| Action | Keys |
| --- | --- |
| Steer | Mouse (the aircraft flies toward the aim circle) |
| Throttle | `W` / `S` or mouse wheel |
| Air brake | `X` |
| Fine control | Arrow keys (pitch, roll), `A` / `D` (rudder), `Q` / `E` (roll) |
| Guns | Left mouse button or `Space` |
| Missile (needs a lock for guidance) | Right mouse button or `F` |
| Reload | `R` |
| Chase / cockpit camera | `C` |
| Scoreboard | hold `Tab` |
| Pause menu | `Esc` |

Mouse sensitivity, invert-Y, a direct "virtual joystick" control mode, field of view and volume are in Settings.

## How it works

| Part | Where | Notes |
| --- | --- | --- |
| Game client | `src/client`, hosted on GitHub Pages | Three.js, client-side prediction, snapshot interpolation |
| Shared simulation | `src/shared` | Flight model, weapons, map and room logic used by both sides |
| Multiplayer server | `server/index.ts`, hosted on Render | Authoritative WebSocket server: validates movement and combat, lag compensation, reconnects |

The repository contains no secrets. The server address in `src/client/net.ts` is public by design.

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
