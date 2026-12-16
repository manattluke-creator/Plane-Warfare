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

### Earlier
- Combat & Progression Update: keyboard flight, homing missiles, bombs, coins, nine upgrade categories, signed anonymous saves, optional Upstash backup.
- Core game: 3 aircraft, Team Deathmatch and Free-for-All, Quick Play, server browser, private rooms, invite links, Practice Mode (offline).

## Test results (Ground Assault update)
- `npm test`: 41 tests pass (simulation, controls, real WebSocket server).
- Headless Chrome at 1366×650, one browser: connection states with the server stopped and restarted; Practice Mode starts with the server down; aim box outside/inside/disabled; pointer steering; one bombing pass damaged 10 structures and destroyed 3; engine switch silences the engine at once.
- Two separate browsers on a local server: invite link join, Quick Play, server browser join, site destruction synchronised to both clients with the bonus paid once to the attacker, aim-assisted gun kill, coins saved after the match.
- Performance (software-rendered headless Chrome): 60 FPS, 48 to 68 draw calls, 44k to 56k triangles on Low, 145k on High. Build: 185 KB gzipped JavaScript, 0.7 MB total.

## Remaining (Batch 1, in order)
1. ~~Minimap~~ done
2. ~~Kill streaks~~ done
3. ~~Aircraft damage effects~~ done
4. ~~Daily missions~~ done
5. ~~Aircraft skins~~ done
6. ~~AI aircraft in public matches~~ done

## Notes for whoever continues
- Render does not auto-deploy on push. Deploy with `render deploys create <service id> --commit <sha> --confirm`, then check `/health` reports the expected protocol version.
- `PROFILE_SECRET` on Render must never be changed: it signs every player's save.
- Browser test scripts live in the untracked `.scratch/` folder. Run at most two headless browsers and stop them afterwards.
