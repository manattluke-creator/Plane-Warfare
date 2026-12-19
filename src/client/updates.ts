/**
 * The Update Log: every release of Plane Warfare, newest first. This file is the only place an update is
 * described; the menu's Update Log panel, the NEW badge and the one-time "what's new" card all read it.
 *
 * To add an update: put a new entry at the TOP of `UPDATES` with a version number higher than the one below
 * it. Nothing else needs changing: a version the player has not seen yet shows the badge and the card.
 */
export interface UpdateEntry {
  /** Shown as "v2.0"; also what the browser remembers as the last update the player has read. */
  version: string;
  /** Release date, YYYY-MM-DD. */
  date: string;
  title: string;
  /** One line under the title. */
  summary?: string;
  /** Marks a seasonal release, for a festive accent in the log. */
  festive?: boolean;
  features?: string[];
  improvements?: string[];
  fixes?: string[];
}

export const UPDATES: UpdateEntry[] = [
  {
    version: '3.5', date: '2026-12-19', title: 'Chat & Live Now Fixes',
    summary: 'The chat window stays on screen for the whole match, and the Live Now card shows up straight away.',
    improvements: [
      'Live Now appears as soon as the main menu opens and says "Connecting to server…" until the player counts arrive. It asks again every 15 seconds, retries by itself after a failed try, and has a Retry button.',
      'If the server stops answering, Live Now keeps the last counts, dimmed and marked Outdated, instead of disappearing or showing zero players.',
      'Live Now now fits on smaller screens, including most Chromebook windows and half-screen windows.',
      'The chat window has a ✕ button to close the message box without sending.',
    ],
    fixes: [
      'The whole chat window, Chat button included, faded out after a few quiet seconds, which could make chat look like it had disappeared (most noticeable on Chromebooks). Now only old messages fade, each on its own; the tabs and the Chat button always stay visible.',
      'The message box stays open until you send, press Escape or click ✕. Clicking the game while typing no longer closes it, and Enter puts you back in the box if something else took the keyboard.',
      'During the end-of-round vote on a small screen, the chat window moves beside the vote instead of being pushed off the bottom of the screen.',
    ],
  },
  {
    version: '3.4', date: '2026-12-19', title: 'Chat Fixes',
    summary: 'Match chat now works the same on every keyboard, Chromebooks included.',
    improvements: [
      'A Chat button on the chat window opens the message box, and a Send button sends, so chat works with the mouse, trackpad or touchscreen too.',
    ],
    fixes: [
      'Pressing Enter could open the chat and close it again straight away on some keyboards, most often on Chromebooks: holding Enter a moment too long counted as a second press. One press now only opens the box; the next Enter sends what you typed, and Escape closes it without sending.',
      'The message box no longer closes by itself when the computer briefly takes the keyboard away (a system pop-up, or the mouse being released). Clicking or tapping elsewhere still closes it.',
      'Typing with an input method or text suggestions turned on: Enter finishes the word instead of sending half a message.',
      'Flight controls stay off while you type, as before.',
    ],
  },
  {
    version: '3.3', date: '2026-12-18', title: 'Votes, Live Modes & Crash Explosions',
    summary: 'The lobby now votes on what to play next, the main menu shows what everyone is flying, and a crash is an explosion.',
    features: [
      'End-of-round voting: after every online match the lobby has 20 seconds to choose what comes next. First 10 seconds, the game mode; next 10, the map. Vote counts and the countdown are live, and you can change your vote until time runs out.',
      'The winning mode and map start straight away and everyone stays together. A tie is settled at random, and so is a round where nobody votes. Maps show whether they have naval combat. Private matches vote too.',
      'Live Now on the main menu: how many pilots are flying each game mode, how many public matches are running and how many pilots are online, refreshed every 15 seconds. The busiest mode is marked Most Popular, and Join takes you straight into the mode you pick.',
      'Crash explosions: an aircraft that hits the ground, a building, a tank or a ship goes up where it struck, with fire, sparks, debris, rising black smoke and a scorch mark. Into the sea it throws up a column of spray instead.',
      'Crash splash damage: a wreck hurts enemy structures, tanks and ships close by. Bigger and faster aircraft do more (up to 100 for a fighter, 300 for a bomber), fading to nothing at the edge of the blast (40 to 80 metres).',
    ],
    improvements: [
      'Buildings, vehicles and ships are now solid to aircraft: fly into one and you crash.',
      'Crashing is never a way to score. Crash damage pays no coins, XP, score or bombing bonus, never harms your own side, and does nothing while you are still spawn-protected. Whoever shot the aircraft down still gets the kill.',
      'Teams are dealt in again when the lobby changes between team and solo modes, and everything already earned is kept.',
      'Smoke, debris and scorch marks clean themselves up, and Low graphics uses fewer particles.',
    ],
  },
  {
    version: '3.2', date: '2026-12-18', title: 'Rank Rewards',
    summary: 'Rank no longer locks anything away. It now earns you coins, looks and bragging rights.',
    features: [
      'Buy any aircraft or warship at any rank: if you have the coins, it is yours. Prices have not changed. Event aircraft are still earned in their events.',
      'Every promotion now pays a coin bonus, from 100 coins for Airman up to 3,500 for Air Chief Marshal.',
      'Promotions open rewards to wear: five rank-only paint schemes for aircraft and warships (Hangar, Paint), pilot titles, coloured flight trails and profile banners. They are looks only and change nothing about how you fly or fight.',
      'A rank progress bar on the main menu, your profile and the results screen shows your badge, your XP against the next rank, the percentage done, the XP still to go and what the next promotion brings. It counts up as you gain XP, and a promotion is announced the moment it happens.',
      'Ranks & Rewards: click the rank bar on the main menu to see all 15 ranks, what each one takes and gives, and to choose your title, trail and banner.',
      'A small rank bar sits in the corner of the flight HUD. Settings can switch it off.',
    ],
    improvements: [
      'Rank badges and titles show beside pilots\' names on the scoreboard, and banners and titles on leaderboard pilot cards.',
      'Pilots who already hold a rank have its paint, titles, trails and banners straight away. Nobody\'s XP, coins, aircraft or upgrades were changed; coin bonuses are paid from your next promotion on.',
    ],
  },
  {
    version: '3.1', date: '2026-12-18', title: 'Multiplayer Chat',
    summary: 'Talk to the other pilots in your match, or just to your team.',
    features: [
      'Text chat in every online match, for registered pilots and guests alike. Press Enter to open the chat box, Enter again to send, Esc to close. Nothing you type moves or fires your aircraft.',
      'Two channels: All (everyone in the match) and Team (only your side). Tab switches while you type, or click All or Team on the chat window.',
      'The chat window sits under the kill feed in the top-right corner. Messages show the sender\'s rank badge and name in their team colour, fade after 15 seconds, and the arrow on the window opens the recent messages to scroll through.',
      'Click a name in the chat to mute that player for the match, block them in every match, or report them.',
      'Chat settings: switch chat off, set the window opacity, text size and how long messages stay, and an optional swear-word filter (off unless you turn it on).',
    ],
    improvements: [
      'Swearing, jokes and trash talk are fine. Slurs are always hidden, real-world threats and personal details such as phone numbers and addresses are not sent, and messages are limited to 250 characters and a sensible rate.',
    ],
  },
  {
    version: '3.0', date: '2026-12-18', title: 'Naval Warfare',
    summary: 'Take a warship to sea: three ship classes, naval bases and a fleet for each side.',
    features: [
      'Warships are playable. The Hangar has a Naval tab with three ships: the Patrol Boat (500 hull, 15 missiles, fast and handy, free for everyone), the Destroyer (1,200 hull, 30 missiles, the strongest anti-aircraft ship) and the Battleship (2,500 hull, 40 missiles, the heaviest guns and armour, and the slowest).',
      'Every ship has turreted anti-aircraft guns with a deep magazine, homing missiles that lock onto enemy aircraft, and a naval cannon for enemy ships and shore targets. An orange ring shows where a shell will land.',
      'Ships are steered with W/A/S/D or the arrow keys and their weapons are aimed separately: with the other set of keys, the trackpad pointer or the mouse, whichever you already fly with. The engine order stays where you leave it and X stops the engines.',
      'Naval bases on the Archipelago and the Pacific Archipelago. Ships are launched from their own side\'s base, and lying slow inside its ring of buoys repairs the hull and reloads missiles and shells.',
      'Ships sail in Team Deathmatch, Ground War and Practice. Each side has an AI destroyer at sea, and AI pilots now bomb and strafe enemy ships.',
      'Naval Training: a new Flight School lesson that covers the helm, the weapons and the naval base.',
      'Six ship upgrades in the Hangar: armor and health, missile capacity, missile reload, gun damage, movement speed and targeting range.',
    ],
    improvements: [
      'Balance: ships cannot dodge, so bombs do heavy damage to them and an attack aircraft\'s cannon is far better at piercing armour than a fighter\'s. Attack aircraft also take 40% less from a ship\'s anti-aircraft guns.',
      'A side may have two crewed warships at sea at once. If the limit is reached, or the match has no sea, you fly the Skylance for that life instead.',
      'Sinking a warship pays a bounty on top of the kill: 60 coins for a Patrol Boat, 110 for a Destroyer and 180 for a Battleship, with matching XP.',
      'Ships and naval bases are marked on the minimap, and the scoreboard shows an anchor beside anyone at sea.',
      'A ship that is lost rolls over and sinks, and one under way leaves a wake.',
    ],
  },
  {
    version: '2.2', date: '2026-12-18', title: 'Santa\'s New Tricks', festive: true,
    summary: 'The Santa Sleigh gets its own weapons, looks and a team ability.',
    features: [
      'Christmas Spirit, the Santa Sleigh\'s own ability: press the ability key (V) to restore 20% hull to every friendly aircraft within 500 m and 10% to yourself, with a red-and-white burst. It rests for 60 seconds and is switched off in Free-for-All.',
      'The Santa Sleigh now throws snowballs instead of tracer rounds and drops Christmas presents instead of bombs; a present bursts into festive sparks where it lands.',
      'A damaged sleigh trails red and white smoke.',
    ],
    improvements: [
      'To pay for its new ability the Santa Sleigh hits a little softer than a fighter: three missiles instead of four and a slightly slower gun. Snowballs and presents do exactly the damage of the rounds and bombs they replace.',
      'The Hangar lists an aircraft\'s own ability under its class, and the flight panel shows when Christmas Spirit is ready.',
    ],
  },
  {
    version: '2.1', date: '2026-12-18', title: 'Gun Lock Range Fix',
    summary: 'The Gun Lock Range upgrade now does what it says.',
    fixes: [
      'The green aim box and the Gun Lock countdown ring now appear on enemies out to your aircraft\'s Gun Lock Range: 1,000 m at level 1, 2,000 m at level 3, 4,000 m at level 10. Before, both stopped at 900 m whatever you had bought.',
      'The server counts a gun lock by the same range, so a lock earned at long range is no longer refused.',
      'Unchanged: bullets fly as far and hit as hard as before, rounds are guided only inside 900 m, and the five-second count still starts with the aim box and resets when it goes.',
    ],
  },
  {
    version: '2.0', date: '2026-12-17', title: 'The Christmas Update', festive: true,
    summary: 'Operation: Save Santa is open until 5 January 2027.',
    features: [
      'Operation: Save Santa: a co-op game mode for 1 to 6 pilots. Escort Santa\'s sleigh from the North Pole to Yulestad through nine raids; AI wingmen fly wherever a person does not. Open it with the Christmas Event button on the main menu.',
      'Exclusive Santa Sleigh aircraft: bring Santa home once and it is yours for good. It has guns, missiles and bombs, flies like a multirole fighter, and is listed in the Hangar under a new Event aircraft category as a Christmas 2026 exclusive.',
      'New snowy Christmas map, North Pole Run: snowfields, pine forests, frozen lakes and rivers, eight festive villages with fairy lights, Santa\'s workshop, gentle snowfall and a marked escort route.',
      'Festive main menu: snow, Christmas lights, an event banner and a preview of the sleigh before you fly.',
      'A limited-time event: matchmaking for it closes after 5 January 2027. Every Santa Sleigh that was earned is kept and can be flown in the normal game modes afterwards.',
      'This Update Log: the game\'s history, one button away on the main menu.',
    ],
    improvements: [
      'Festive sound effects with their own on/off switch and volume in Settings.',
      'Gun Lock Range: a ten-level Hangar upgrade, from 1,000 m to 4,000 m, checked by the server.',
      'Gun Lock Assist can be switched on and off in Settings, in the main menu and the pause menu.',
      'Ground objective labels can be customised: which sites are marked, how far away, and what each marker shows.',
    ],
    fixes: [
      'Test-flying an aircraft from the Hangar now starts Practice in that aircraft, not the one you last flew.',
      'The five-second Gun Lock count now runs only while the original green aim-assist box is on the target, and resets when it goes.',
      'The server keeps its own gun-lock count and refuses a lock it did not see being earned.',
      'Keyboard flight keeps a dive the pilot is deliberately flying instead of levelling out of it.',
      'One colour rule for sides: your side is always blue and the enemy always red, on every marker, map and scoreboard.',
    ],
  },
  {
    version: '1.7', date: '2026-12-17', title: 'Gun Lock Assist',
    features: [
      'Gun Lock Assist: hold an enemy under the aim-assist box for five seconds and the aircraft helps steer onto the aim point for a while.',
      'Gun Lock Range upgrade in the Hangar, ten levels, saved separately for each aircraft.',
      'Settings for ground objective labels: all, enemy only, major only or off, with a distance limit.',
    ],
    improvements: ['Gun locks are validated by the server: range bought, line of sight and time held.'],
    fixes: ['The lock count is tied to the original aim-assist box and no longer starts without it.'],
  },
  {
    version: '1.6', date: '2026-12-16', title: 'Objectives and Controls',
    features: [
      'Objective markers that point the way to the sites that matter.',
      'Arrow-key flight as a second keyboard layout.',
      'A one-time welcome that explains optional accounts.',
    ],
    improvements: ['Rebuilt terrain and structure rendering: sharper ground for the same frame rate.'],
    fixes: ['Dives the pilot flies on purpose are kept.', 'Side colours agree everywhere on screen.'],
  },
  {
    version: '1.5', date: '2026-12-16', title: 'Ground War',
    features: [
      'Ground War: a new mode in which two sides destroy each other\'s bases and headquarters.',
      'Three new battle maps: Desert Frontier, Frozen Highlands and Pacific Archipelago, with map selection, rotation and voting.',
      'Five aircraft classes, each with its own trait, and ten new aircraft unlocked with coins and rank.',
      'Squadrons, friends, parties and blocking for registered pilots.',
    ],
    improvements: ['Ground War statistics and leaderboards.', 'The game updates itself when a new version is released.'],
  },
  {
    version: '1.4', date: '2026-12-16', title: 'Flight School',
    features: [
      'Flight School: eight optional offline lessons that can be skipped and replayed.',
      'Flares that decoy missiles, with limited stock and a cooldown.',
      'Airfield repairs and resupply on friendly runways.',
      'Spectator mode while waiting to respawn.',
      'Double, Triple and Mass Destruction bonuses for one bombing run.',
    ],
    improvements: ['Team balancing when a match starts.', 'Paint schemes can be previewed from the pause menu.', 'Guest callsigns.'],
    fixes: ['Flight School: the lesson panel no longer covers the pause menu, and controls reset when a lesson moves the aircraft.'],
  },
  {
    version: '1.3', date: '2026-12-16', title: 'Accounts and Leaderboards',
    features: [
      'Optional free accounts that keep coins, aircraft and upgrades on any computer.',
      'XP ranks and global leaderboards.',
      'A one-time move of guest progress into a new account.',
    ],
  },
  {
    version: '1.2', date: '2026-12-15', title: 'Pilot Progress',
    features: [
      'Daily missions: three rotating missions with coin rewards.',
      'Aircraft paint schemes, bought with coins and seen by everyone in the match.',
      'Kill streaks with announcements and bonuses.',
      'A HUD minimap with terrain, sites and aircraft.',
      'AI pilots that fill quiet public rooms and leave as people join.',
    ],
    improvements: ['Staged aircraft damage effects, wreck fragments and a critical-damage warning.'],
  },
  {
    version: '1.1', date: '2026-12-15', title: 'Ground Assault',
    features: [
      'Bombs, ground targets and military sites defended by anti-aircraft guns.',
      'Coins earned in online matches, and Hangar upgrades to spend them on.',
      'Aim assist, keyboard flight and trackpad steering.',
    ],
    improvements: ['Connection status on the main menu.', 'Separate audio settings.', 'Progress is saved between visits.'],
  },
  {
    version: '1.0', date: '2026-12-15', title: 'Launch',
    features: [
      'Plane Warfare takes off: 3D multiplayer dogfights in the browser, built for school Chromebooks.',
      'Team Deathmatch and Free-for-All with guns and guided missiles.',
      'Private rooms with a five-letter code and an invite link, and an offline Practice Mode.',
    ],
    fixes: ['Joining from an invite link no longer races the connection.', 'Team scores no longer show a stale value.'],
  },
];

const KEY = 'planeWarfare.updates.read';

/** The newest release. */
export const latestUpdate = (): UpdateEntry => UPDATES[0];

/** True while the newest release has not been read in this browser. */
export function updateUnread(): boolean {
  try { return localStorage.getItem(KEY) !== latestUpdate().version; } catch { return false; }
}

export function markUpdatesRead(): void {
  try { localStorage.setItem(KEY, latestUpdate().version); } catch { /* storage unavailable: the badge simply stays */ }
}

/** "17 December 2026" from "2026-12-17". */
export function updateDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1] ?? ''} ${y}`;
}
