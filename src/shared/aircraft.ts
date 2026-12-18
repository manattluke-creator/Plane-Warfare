/**
 * Aircraft roster. Stats here drive the flight model and combat on both client and server;
 * the matching 3D model lives in src/client/render/models.ts under the same `key`.
 * Aircraft space: +x right, +y up, -z forward (nose).
 */
export type Vec3Tuple = [number, number, number];

export interface GunDef {
  /** Damage per round. */
  damage: number;
  /** Rounds per minute across all barrels. */
  rpm: number;
  ammo: number;
  /** Seconds to reload a belt. */
  reload: number;
  mounts: Vec3Tuple[];
}

export type AircraftClass = 'fighter' | 'interceptor' | 'bomber' | 'attack' | 'multirole' | 'event' | 'naval';
/** The classes, in the order the Hangar lists them, each with the trait every aircraft of the class shares. */
export const CLASSES: { id: AircraftClass; name: string; plural: string; blurb: string; trait: string }[] = [
  { id: 'fighter', name: 'Fighter', plural: 'Fighters', blurb: 'Balanced speed and agility for winning dogfights.', trait: 'Dogfight radar: locks missiles 25% faster.' },
  { id: 'interceptor', name: 'Interceptor', plural: 'Interceptors', blurb: 'The fastest aircraft, built to run enemies down.', trait: 'Afterburner: a four-second burst of speed, then a 16-second cool-down.' },
  { id: 'bomber', name: 'Bomber', plural: 'Bombers', blurb: 'Slow and tough, with a deep bomb bay.', trait: 'Heavy bombs with a 35% wider blast, and six flares instead of four.' },
  { id: 'attack', name: 'Attack', plural: 'Attack aircraft', blurb: 'Armoured ground-attack aircraft.', trait: 'Armoured hull: 40% less damage from anti-aircraft guns, and cannon rounds hit ground targets 60% harder.' },
  { id: 'multirole', name: 'Multirole', plural: 'Multirole fighters', blurb: 'Capable in the air and against the ground.', trait: 'Quick turnaround: airfields repair and re-arm it 40% faster.' },
  { id: 'naval', name: 'Warship', plural: 'Naval', blurb: 'Warships: far tougher and better armed than any aircraft, but slow, and bound to the sea.', trait: 'Armoured hull, turreted anti-aircraft guns, homing missiles and naval cannon. Repairs and re-arms at a friendly naval base.' },
  { id: 'event', name: 'Event', plural: 'Event aircraft', blurb: 'Earned in limited-time events. Never sold, and kept for good.', trait: 'Quick turnaround: airfields repair and re-arm it 40% faster.' },
];

/**
 * What makes a warship a warship. A ship is an entry in the roster like any aircraft, so owning, upgrading, saving and
 * scoring it all work the same way; these are the numbers an aircraft has no use for. Its `gun` is the anti-aircraft
 * battery, its `pylons` are missile launchers and its `bombs` are the shells in the cannon's ready rack.
 */
export interface ShipDef {
  /** Hull length, beam and height above the water in metres: the box that rounds, missiles and bombs hit. */
  len: number; beam: number; top: number;
  /** Share of gun damage that gets through the armour (1 = none stopped). */
  armor: number;
  /** Turn rate at speed, rad/s. */
  turn: number;
  /** How long a round from the anti-aircraft guns flies, seconds, and how widely the battery scatters them (times an aircraft's). */
  gunLife: number; spread: number;
  /** Naval cannon: damage and blast radius (m) of one shell, and seconds between shots. */
  shell: { damage: number; blast: number; cd: number };
  /** Least time between two missile launches, seconds, however many launchers are ready. */
  salvo: number;
  /** Farthest a missile lock reaches, metres. */
  lockRange: number;
  /** Extra coins for sinking one crewed by a person. */
  bounty: number;
}

export interface AircraftDef {
  /** Present on warships only. */
  ship?: ShipDef;
  /** Farthest an enemy may be acquired by Gun Lock Assist, in metres, when the owner has bought more than the stock range. */
  gunLockRange?: number;
  id: number;
  key: string;
  name: string;
  cls: AircraftClass;
  role: string;
  blurb: string;
  /** Coins to unlock (0 = every pilot has it) and the lowest rank (index into RANKS) that may buy it. */
  price: number;
  rank: number;
  /** An event reward: never free and never sold; owned only once the server has granted it. The text is shown in the Hangar. */
  event?: string;
  /** Not listed in the Hangar until it is owned, and nothing says how it is earned. */
  secret?: boolean;
  /** The aircraft's own ability, as the Hangar words it. */
  perk?: string;
  /** Festive looks for its rounds, bombs, smoke and trail (cosmetic only): 1 = Santa's, 2 = the green sleigh's. */
  fx?: 1 | 2;
  /** Christmas Spirit: on the ability key, heals friendly aircraft within `radius` m by `heal` of their hull and itself by `self`, then rests `cd` s. */
  spirit?: { heal: number; self: number; radius: number; cd: number };
  /** Christmas Thief: coins for ground targets destroyed with bombs are multiplied by this (the extra is paid without XP). */
  bombCoins?: number;
  // Class traits. Every aircraft of a class has the same one; they are plain numbers so the server and the client agree.
  /** Fighters: how fast this aircraft's own missile lock builds (1 = stock). */
  lockRate?: number;
  /** Interceptors: afterburner. Top speed and thrust multipliers while lit, how long it burns and how long it then cools, seconds. */
  boost?: { speed: number; accel: number; secs: number; cd: number };
  /** Bombers: bomb blast radius multiplier, and flares carried. */
  blast?: number;
  flares?: number;
  /** Attack aircraft: share of anti-aircraft damage taken, and gun damage multiplier against ground targets. */
  aaTaken?: number;
  groundGun?: number;
  /** Multirole: how fast an airfield services this aircraft (1 = stock). */
  supplyRate?: number;
  /** Level top speed at full throttle, m/s. */
  maxSpeed: number;
  /** Stall speed, m/s. */
  minSpeed: number;
  /** Engine acceleration at full throttle, m/s². */
  accel: number;
  /** Maximum rotation rates, rad/s. */
  pitchRate: number;
  rollRate: number;
  yawRate: number;
  /** How quickly the airframe reaches the commanded rate (1/s); lower feels heavier. */
  response: number;
  /** Caps pitch rate at high speed (rate <= gLimit * g / speed). */
  gLimit: number;
  hp: number;
  hitRadius: number;
  /** Multiplier on how long enemy missiles need to lock onto this aircraft. */
  lockTimeMul: number;
  gun: GunDef;
  /** One missile per pylon. */
  pylons: Vec3Tuple[];
  /** Seconds for a pylon to re-arm after firing. */
  missileReload: number;
  /** Missiles carried per life. */
  missiles: number;
  /** Bomb capacity; one bomb is re-armed every `bombReload` seconds. */
  bombs: number;
  bombReload: number;
  /** Multiplier on the speed lost in hard turns (1 = stock). */
  turnDrag: number;
  cockpit: Vec3Tuple;
  /** 0–10 ratings shown in the hangar. */
  rating: { speed: number; agility: number; armor: number; firepower: number };
}

const BOOST = { speed: 1.2, accel: 2.2, secs: 4, cd: 16 };

/**
 * The first five aircraft are free for everyone and always will be. The rest are bought with coins
 * once the pilot holds the rank shown; they are specialised rather than stronger, and each gives
 * something up for what it does best. The last is an event reward: granted by the server, never sold.
 */
export const AIRCRAFT: AircraftDef[] = [
  {
    id: 0, key: 'skylance', name: 'Skylance', cls: 'multirole', role: 'Multirole fighter', price: 0, rank: 0, supplyRate: 1.4,
    blurb: 'Balanced all-rounder with good speed, a solid turn rate and two missiles.',
    maxSpeed: 235, minSpeed: 55, accel: 30, pitchRate: 1.45, rollRate: 3.3, yawRate: 0.45, response: 3.4, gLimit: 30,
    hp: 120, hitRadius: 6, lockTimeMul: 1,
    gun: { damage: 6, rpm: 1100, ammo: 400, reload: 3, mounts: [[-0.75, 0.1, -4.2], [0.75, 0.1, -4.2]] },
    pylons: [[-3.3, -0.45, 0.9], [3.3, -0.45, 0.9]], missileReload: 9, missiles: 4, bombs: 3, bombReload: 11, turnDrag: 1,
    cockpit: [0, 1.35, -3.4],
    rating: { speed: 7, agility: 7, armor: 6, firepower: 6 },
  },
  {
    id: 1, key: 'razorwing', name: 'Razorwing', cls: 'interceptor', role: 'Interceptor', price: 0, rank: 0, boost: BOOST,
    blurb: 'Delta-wing interceptor with canards. Fastest acceleration and roll, but fragile.',
    maxSpeed: 250, minSpeed: 60, accel: 36, pitchRate: 1.5, rollRate: 4.3, yawRate: 0.5, response: 4.2, gLimit: 32,
    hp: 90, hitRadius: 5.5, lockTimeMul: 1,
    gun: { damage: 5, rpm: 1300, ammo: 450, reload: 2.5, mounts: [[-0.6, -0.25, -5.0], [0.6, -0.25, -5.0]] },
    pylons: [[-2.6, -0.45, 2.6], [2.6, -0.45, 2.6]], missileReload: 8, missiles: 4, bombs: 2, bombReload: 11, turnDrag: 1,
    cockpit: [0, 1.25, -4.0],
    rating: { speed: 9, agility: 9, armor: 3, firepower: 5 },
  },
  {
    id: 2, key: 'ironhide', name: 'Ironhide', cls: 'attack', role: 'Heavy gunship', price: 0, rank: 0, aaTaken: 0.6, groundGun: 1.6,
    blurb: 'Twin-engine brawler. Thick armour, four cannons and four missiles, but slow to turn.',
    maxSpeed: 205, minSpeed: 52, accel: 24, pitchRate: 1.1, rollRate: 2.3, yawRate: 0.4, response: 2.6, gLimit: 26,
    hp: 190, hitRadius: 7.5, lockTimeMul: 1,
    gun: {
      damage: 7, rpm: 1150, ammo: 520, reload: 4,
      mounts: [[-0.55, 0.15, -6.4], [0.55, 0.15, -6.4], [-0.6, -0.45, -6.1], [0.6, -0.45, -6.1]],
    },
    pylons: [[-3.4, 0.2, 1.0], [3.4, 0.2, 1.0], [-5.4, 0.3, 1.2], [5.4, 0.3, 1.2]], missileReload: 11, missiles: 6, bombs: 6, bombReload: 11, turnDrag: 1,
    cockpit: [0, 1.7, -4.2],
    rating: { speed: 5, agility: 4, armor: 10, firepower: 9 },
  },
  {
    id: 3, key: 'nightshade', name: 'Nightshade', cls: 'fighter', role: 'Stealth fighter', price: 0, rank: 0, lockRate: 1.25,
    blurb: 'The fastest airframe. Its faceted hull makes enemy missiles take far longer to lock on.',
    maxSpeed: 262, minSpeed: 58, accel: 31, pitchRate: 1.3, rollRate: 3.1, yawRate: 0.45, response: 3.2, gLimit: 29,
    hp: 105, hitRadius: 6, lockTimeMul: 1.7,
    gun: { damage: 6, rpm: 1000, ammo: 360, reload: 3, mounts: [[-0.9, 0.35, -3.4], [0.9, 0.35, -3.4]] },
    pylons: [[-1.2, -0.75, 0.4], [1.2, -0.75, 0.4]], missileReload: 10, missiles: 4, bombs: 2, bombReload: 11, turnDrag: 1,
    cockpit: [0, 1.15, -3.6],
    rating: { speed: 10, agility: 6, armor: 5, firepower: 5 },
  },
  {
    id: 4, key: 'stormcrow', name: 'Stormcrow', cls: 'fighter', role: 'Turboprop dogfighter', price: 0, rank: 0, lockRate: 1.25,
    blurb: 'Propeller fighter with four wing cannons. The slowest plane, but it out-turns everything.',
    maxSpeed: 190, minSpeed: 40, accel: 26, pitchRate: 1.8, rollRate: 3.7, yawRate: 0.65, response: 4.0, gLimit: 36,
    hp: 130, hitRadius: 6.2, lockTimeMul: 1.1,
    gun: {
      damage: 6, rpm: 1250, ammo: 480, reload: 3.5,
      mounts: [[-2.0, -0.3, -2.3], [2.0, -0.3, -2.3], [-2.7, -0.22, -2.2], [2.7, -0.22, -2.2]],
    },
    pylons: [[-3.9, -0.35, -0.4], [3.9, -0.35, -0.4]], missileReload: 10, missiles: 2, bombs: 4, bombReload: 11, turnDrag: 1,
    cockpit: [0, 1.3, -1.6],
    rating: { speed: 4, agility: 10, armor: 7, firepower: 7 },
  },
  {
    id: 5, key: 'sabretooth', name: 'Sabretooth', cls: 'fighter', role: 'Air-superiority fighter', price: 1400, rank: 3, lockRate: 1.25,
    blurb: 'Twin-tailed dogfighter that points its nose anywhere, but bleeds speed in long turns and carries one bomb.',
    maxSpeed: 245, minSpeed: 56, accel: 33, pitchRate: 1.58, rollRate: 3.6, yawRate: 0.5, response: 3.7, gLimit: 32,
    hp: 112, hitRadius: 6.2, lockTimeMul: 1,
    gun: { damage: 6, rpm: 1200, ammo: 360, reload: 3, mounts: [[-0.85, 0.2, -4.6], [0.85, 0.2, -4.6]] },
    pylons: [[-2.7, -0.4, 1.2], [2.7, -0.4, 1.2], [-4.4, -0.3, 1.9], [4.4, -0.3, 1.9]], missileReload: 9, missiles: 4, bombs: 1, bombReload: 12, turnDrag: 1.18,
    cockpit: [0, 1.35, -3.9],
    rating: { speed: 8, agility: 8, armor: 5, firepower: 6 },
  },
  {
    id: 6, key: 'arrowhead', name: 'Arrowhead', cls: 'interceptor', role: 'High-speed interceptor', price: 1800, rank: 4, boost: BOOST,
    blurb: 'Nothing catches it in a straight line. It turns like a train and breaks if anything touches it.',
    maxSpeed: 285, minSpeed: 72, accel: 40, pitchRate: 1.12, rollRate: 3.4, yawRate: 0.36, response: 3.0, gLimit: 25,
    hp: 82, hitRadius: 5.6, lockTimeMul: 1,
    gun: { damage: 6, rpm: 900, ammo: 300, reload: 2.8, mounts: [[-0.5, -0.2, -5.6], [0.5, -0.2, -5.6]] },
    pylons: [[-2.2, -0.35, 2.4], [2.2, -0.35, 2.4]], missileReload: 7, missiles: 4, bombs: 1, bombReload: 12, turnDrag: 1.1,
    cockpit: [0, 1.15, -4.6],
    rating: { speed: 10, agility: 4, armor: 2, firepower: 5 },
  },
  {
    id: 7, key: 'galecutter', name: 'Galecutter', cls: 'interceptor', role: 'Missile interceptor', price: 2600, rank: 7, boost: BOOST,
    blurb: 'Fast, with six missiles on four rails and a quick-firing gun. Thin skinned, and almost useless against the ground.',
    maxSpeed: 268, minSpeed: 62, accel: 38, pitchRate: 1.36, rollRate: 3.8, yawRate: 0.45, response: 3.6, gLimit: 30,
    hp: 98, hitRadius: 5.8, lockTimeMul: 1,
    gun: { damage: 5, rpm: 1400, ammo: 500, reload: 2.8, mounts: [[-0.7, -0.1, -4.9], [0.7, -0.1, -4.9]] },
    pylons: [[-2.4, -0.4, 1.6], [2.4, -0.4, 1.6], [-4.0, -0.35, 2.3], [4.0, -0.35, 2.3]], missileReload: 9, missiles: 6, bombs: 1, bombReload: 12, turnDrag: 1,
    cockpit: [0, 1.25, -4.2],
    rating: { speed: 9, agility: 7, armor: 4, firepower: 6 },
  },
  {
    id: 8, key: 'anvil', name: 'Anvil', cls: 'bomber', role: 'Medium bomber', price: 900, rank: 2, blast: 1.35, flares: 6,
    blurb: 'Twin-propeller bomber with ten bombs and a hull that shrugs off punishment. Slow, and an easy missile lock.',
    maxSpeed: 185, minSpeed: 46, accel: 20, pitchRate: 1.05, rollRate: 2.0, yawRate: 0.42, response: 2.4, gLimit: 24,
    hp: 230, hitRadius: 8.5, lockTimeMul: 0.9,
    gun: { damage: 6, rpm: 900, ammo: 500, reload: 4, mounts: [[-0.45, -0.35, -6.6], [0.45, -0.35, -6.6]] },
    pylons: [[-5.6, -0.2, 0.2], [5.6, -0.2, 0.2]], missileReload: 12, missiles: 2, bombs: 10, bombReload: 7, turnDrag: 1,
    cockpit: [0, 1.6, -4.6],
    rating: { speed: 3, agility: 3, armor: 10, firepower: 8 },
  },
  {
    id: 9, key: 'leviathan', name: 'Leviathan', cls: 'bomber', role: 'Heavy bomber', price: 3000, rank: 8, blast: 1.35, flares: 6,
    blurb: 'Four engines and fourteen bombs: one pass can level a base. Needs an escort; it cannot dodge anything.',
    maxSpeed: 215, minSpeed: 60, accel: 22, pitchRate: 0.9, rollRate: 1.7, yawRate: 0.35, response: 2.1, gLimit: 22,
    hp: 280, hitRadius: 9.5, lockTimeMul: 0.85,
    gun: { damage: 7, rpm: 800, ammo: 400, reload: 4.5, mounts: [[-0.5, -0.5, -8.2], [0.5, -0.5, -8.2]] },
    pylons: [[-3.2, -0.5, 0.6], [3.2, -0.5, 0.6]], missileReload: 13, missiles: 2, bombs: 14, bombReload: 6, turnDrag: 1,
    cockpit: [0, 1.7, -6.4],
    rating: { speed: 5, agility: 2, armor: 10, firepower: 9 },
  },
  {
    id: 10, key: 'mantaray', name: 'Mantaray', cls: 'bomber', role: 'Stealth bomber', price: 2200, rank: 6, blast: 1.35, flares: 6,
    blurb: 'A flying wing that is hard to lock and quicker than the other bombers, with eight bombs and a weak gun.',
    maxSpeed: 228, minSpeed: 58, accel: 25, pitchRate: 1.1, rollRate: 2.2, yawRate: 0.3, response: 2.6, gLimit: 25,
    hp: 170, hitRadius: 8, lockTimeMul: 1.6,
    gun: { damage: 5, rpm: 900, ammo: 300, reload: 3.5, mounts: [[-0.8, 0.05, -3.4], [0.8, 0.05, -3.4]] },
    pylons: [[-2.6, -0.55, 0.8], [2.6, -0.55, 0.8]], missileReload: 12, missiles: 2, bombs: 8, bombReload: 8, turnDrag: 1,
    cockpit: [0, 1.0, -2.6],
    rating: { speed: 6, agility: 4, armor: 7, firepower: 7 },
  },
  {
    id: 11, key: 'bulldog', name: 'Bulldog', cls: 'attack', role: 'Close air support', price: 1200, rank: 3, aaTaken: 0.6, groundGun: 1.6,
    blurb: 'Straight wings, a huge nose cannon and armour everywhere. Made for strafing bases, not for chasing fighters.',
    maxSpeed: 198, minSpeed: 45, accel: 23, pitchRate: 1.25, rollRate: 2.6, yawRate: 0.5, response: 2.9, gLimit: 28,
    hp: 200, hitRadius: 7.2, lockTimeMul: 1,
    gun: { damage: 9, rpm: 1000, ammo: 600, reload: 4.5, mounts: [[-0.2, -0.55, -6.9], [0.2, -0.55, -6.9]] },
    pylons: [[-3.0, -0.3, -0.2], [3.0, -0.3, -0.2], [-5.2, -0.3, 0], [5.2, -0.3, 0]], missileReload: 11, missiles: 4, bombs: 6, bombReload: 9, turnDrag: 1,
    cockpit: [0, 1.45, -4.6],
    rating: { speed: 4, agility: 5, armor: 9, firepower: 9 },
  },
  {
    id: 12, key: 'marauder', name: 'Marauder', cls: 'attack', role: 'Light attack turboprop', price: 700, rank: 1, aaTaken: 0.6, groundGun: 1.6,
    blurb: 'Nimble propeller attacker with four guns and seven bombs. The slowest aircraft in the sky.',
    maxSpeed: 178, minSpeed: 38, accel: 24, pitchRate: 1.6, rollRate: 3.2, yawRate: 0.6, response: 3.6, gLimit: 33,
    hp: 150, hitRadius: 6.4, lockTimeMul: 1.05,
    gun: { damage: 6, rpm: 1300, ammo: 560, reload: 3.5, mounts: [[-1.9, -0.35, -2.2], [1.9, -0.35, -2.2], [-2.6, -0.3, -2.1], [2.6, -0.3, -2.1]] },
    pylons: [[-4.1, -0.45, -0.3], [4.1, -0.45, -0.3]], missileReload: 11, missiles: 2, bombs: 7, bombReload: 8, turnDrag: 1,
    cockpit: [0, 1.45, -2.0],
    rating: { speed: 3, agility: 8, armor: 7, firepower: 8 },
  },
  {
    id: 13, key: 'cyclone', name: 'Cyclone', cls: 'multirole', role: 'Delta multirole', price: 1600, rank: 4, supplyRate: 1.4,
    blurb: 'Cranked delta with twin fins and a chin intake: quick in every direction, four missiles and four bombs, but lightly built.',
    maxSpeed: 242, minSpeed: 57, accel: 32, pitchRate: 1.5, rollRate: 3.5, yawRate: 0.45, response: 3.5, gLimit: 31,
    hp: 108, hitRadius: 6, lockTimeMul: 1,
    gun: { damage: 6, rpm: 1100, ammo: 380, reload: 3, mounts: [[-0.7, -0.15, -4.8], [0.7, -0.15, -4.8]] },
    pylons: [[-2.3, -0.35, 2.2], [2.3, -0.35, 2.2], [-3.8, -0.3, 3.0], [3.8, -0.3, 3.0]], missileReload: 9.5, missiles: 4, bombs: 4, bombReload: 10, turnDrag: 1.05,
    cockpit: [0, 1.25, -3.9],
    rating: { speed: 8, agility: 8, armor: 5, firepower: 7 },
  },
  {
    id: 14, key: 'vanguard', name: 'Vanguard', cls: 'multirole', role: 'Strike fighter', price: 2400, rank: 6, supplyRate: 1.4,
    blurb: 'Twin-engine strike fighter with six missiles and six bombs. Carries everything, but it is heavy on the controls.',
    maxSpeed: 225, minSpeed: 55, accel: 28, pitchRate: 1.3, rollRate: 2.9, yawRate: 0.42, response: 3.0, gLimit: 28,
    hp: 150, hitRadius: 6.8, lockTimeMul: 1,
    gun: { damage: 7, rpm: 1050, ammo: 440, reload: 3.5, mounts: [[-0.9, 0.1, -5.0], [0.9, 0.1, -5.0]] },
    pylons: [[-2.8, -0.45, 1.0], [2.8, -0.45, 1.0], [-4.6, -0.4, 1.6], [4.6, -0.4, 1.6]], missileReload: 10, missiles: 6, bombs: 6, bombReload: 9, turnDrag: 1,
    cockpit: [0, 1.4, -4.2],
    rating: { speed: 6, agility: 6, armor: 8, firepower: 8 },
  },
  {
    // The reward for winning Operation: Save Santa. A multirole in all but looks: its numbers sit between the Skylance and the Cyclone.
    id: 15, key: 'sleigh', name: 'Santa Sleigh', cls: 'event', role: 'Christmas 2026 exclusive', price: 0, rank: 0, event: 'Christmas 2026', supplyRate: 1.4,
    fx: 1, spirit: { heal: 0.2, self: 0.1, radius: 500, cd: 60 },
    perk: 'Christmas Spirit: restores 20% hull to friendly aircraft within 500 m and 10% to itself. 60 s cooldown; not in Free-for-All.',
    blurb: 'A red-and-gold sleigh drawn by flying reindeer. It throws snowballs, drops presents and keeps its side flying, but hits a little softer than a fighter. Earned by bringing Santa home in Operation: Save Santa.',
    maxSpeed: 232, minSpeed: 55, accel: 30, pitchRate: 1.42, rollRate: 3.2, yawRate: 0.44, response: 3.3, gLimit: 30,
    hp: 124, hitRadius: 6.4, lockTimeMul: 1,
    gun: { damage: 6, rpm: 1000, ammo: 360, reload: 3, mounts: [[-1.15, -0.1, -1.2], [1.15, -0.1, -1.2]] },
    pylons: [[-1.5, -1.0, 2.2], [1.5, -1.0, 2.2], [-1.5, -1.0, 4.2], [1.5, -1.0, 4.2]], missileReload: 10.5, missiles: 3, bombs: 4, bombReload: 10.5, turnDrag: 1.02,
    cockpit: [0, 1.7, 0.75],
    rating: { speed: 7, agility: 7, armor: 6, firepower: 6 },
  },
  {
    // A secret: see GameRoom.kill. Built for ground attack: more bombs and hull than Santa's, less of a dogfighter.
    id: 16, key: 'grinch', name: 'Grinch Sleigh', cls: 'event', role: 'Secret aircraft', price: 0, rank: 0, event: 'Secret', secret: true, supplyRate: 1.4,
    fx: 2, bombCoins: 1.5,
    perk: 'Christmas Thief (passive): 50% more coins for ground targets destroyed with bombs.',
    blurb: 'A crooked green sleigh piled high with stolen presents. It throws icy snowballs and drops what it stole. Slow in a turn, so keep it over the target and out of dogfights.',
    maxSpeed: 224, minSpeed: 55, accel: 28, pitchRate: 1.27, rollRate: 2.8, yawRate: 0.42, response: 3.0, gLimit: 28,
    hp: 136, hitRadius: 6.4, lockTimeMul: 1,
    gun: { damage: 6, rpm: 950, ammo: 360, reload: 3.2, mounts: [[-1.15, -0.1, -1.2], [1.15, -0.1, -1.2]] },
    pylons: [[-1.5, -1.0, 2.2], [1.5, -1.0, 2.2]], missileReload: 11, missiles: 2, bombs: 7, bombReload: 9, turnDrag: 1.03,
    cockpit: [0, 1.7, 0.75],
    rating: { speed: 6, agility: 5, armor: 7, firepower: 7 },
  },
  // Warships. Speeds are in the same metres a second as the aircraft, so even the fastest is a fifth as quick as a fighter.
  {
    id: 17, key: 'patrolboat', name: 'Patrol Boat', cls: 'naval', role: 'Fast attack craft', price: 0, rank: 0,
    perk: 'Quick and handy: the easiest ship to keep out of trouble, with the thinnest armour.',
    blurb: 'A small, fast gunboat. One twin anti-aircraft mount, two missile launchers and a light deck gun. Free for every captain.',
    ship: { len: 36, beam: 9, top: 9, armor: 0.85, turn: 0.55, gunLife: 1.35, spread: 2.2, shell: { damage: 45, blast: 20, cd: 1.4 }, salvo: 1.2, lockRange: 1700, bounty: 60 },
    maxSpeed: 48, minSpeed: 0, accel: 9, pitchRate: 0, rollRate: 0, yawRate: 0.55, response: 1.6, gLimit: 0,
    hp: 500, hitRadius: 16, lockTimeMul: 0.7,
    gun: { damage: 5.5, rpm: 600, ammo: 500, reload: 4, mounts: [[0, 4.6, -8]] },
    pylons: [[-2.6, 4.2, 9], [2.6, 4.2, 9]], missileReload: 7, missiles: 15, bombs: 16, bombReload: 6, turnDrag: 1,
    cockpit: [0, 7.5, -1],
    rating: { speed: 3, agility: 4, armor: 8, firepower: 7 },
  },
  {
    id: 18, key: 'destroyer', name: 'Destroyer', cls: 'naval', role: 'Air-defence destroyer', price: 2800, rank: 5,
    perk: 'Air defence: three anti-aircraft mounts and three launchers. The ship aircraft least want to meet.',
    blurb: 'A fleet escort built to sweep the sky. Strong armour, a deep missile magazine and twin deck guns, at a steady pace.',
    ship: { len: 82, beam: 13, top: 16, armor: 0.45, turn: 0.34, gunLife: 1.35, spread: 2.2, shell: { damage: 110, blast: 32, cd: 1.8 }, salvo: 1.1, lockRange: 1900, bounty: 110 },
    maxSpeed: 34, minSpeed: 0, accel: 5, pitchRate: 0, rollRate: 0, yawRate: 0.34, response: 1.1, gLimit: 0,
    hp: 1200, hitRadius: 30, lockTimeMul: 0.6,
    gun: { damage: 6, rpm: 950, ammo: 1200, reload: 4.5, mounts: [[0, 7.5, -22], [-3.4, 8.5, 6], [3.4, 8.5, 6]] },
    pylons: [[-2.4, 7, 22], [2.4, 7, 22], [0, 7, 27]], missileReload: 6, missiles: 30, bombs: 30, bombReload: 5, turnDrag: 1,
    cockpit: [0, 14, -8],
    rating: { speed: 2, agility: 3, armor: 9, firepower: 9 },
  },
  {
    id: 19, key: 'battleship', name: 'Battleship', cls: 'naval', role: 'Capital ship', price: 5000, rank: 9,
    perk: 'Capital ship: the heaviest armour and the biggest guns afloat. Slow to move and slower to turn.',
    blurb: 'A floating fortress. Main batteries that wreck ships and shore targets, four launchers and a wall of anti-aircraft fire. It cannot run and cannot hide.',
    ship: { len: 134, beam: 20, top: 22, armor: 0.3, turn: 0.2, gunLife: 1.35, spread: 2.2, shell: { damage: 240, blast: 45, cd: 2.4 }, salvo: 1, lockRange: 2100, bounty: 180 },
    maxSpeed: 24, minSpeed: 0, accel: 3, pitchRate: 0, rollRate: 0, yawRate: 0.2, response: 0.8, gLimit: 0,
    hp: 2500, hitRadius: 46, lockTimeMul: 0.5,
    gun: { damage: 6.5, rpm: 1150, ammo: 2000, reload: 5, mounts: [[-6, 11, -14], [6, 11, -14], [-6, 11, 16], [6, 11, 16]] },
    pylons: [[-4, 10, 36], [4, 10, 36], [-4, 10, 42], [4, 10, 42]], missileReload: 7, missiles: 40, bombs: 40, bombReload: 5, turnDrag: 1,
    cockpit: [0, 20, -6],
    rating: { speed: 1, agility: 1, armor: 10, firepower: 10 },
  },
];
/** The aircraft alone, without the warships. */
export const PLANES: AircraftDef[] = AIRCRAFT.filter((a) => !a.ship);
/** The warships alone. */
export const SHIPS: AircraftDef[] = AIRCRAFT.filter((a) => !!a.ship);

export function aircraftDef(id: number): AircraftDef {
  return AIRCRAFT[id] ?? AIRCRAFT[0];
}

export const classInfo = (cls: AircraftClass): (typeof CLASSES)[number] => CLASSES.find((c) => c.id === cls) ?? CLASSES[0];

/** Flares an aircraft carries. */
export const FLARES_STOCK = 4;
export const flaresOf = (def: AircraftDef): number => (def.ship ? 0 : def.flares ?? FLARES_STOCK);

/**
 * True when a pilot may fly `def`: the free aircraft always, the others once bought. `owned` is the list of
 * aircraft keys in the pilot's server-held profile.
 */
export function ownsAircraft(def: AircraftDef, owned: readonly string[] | null | undefined): boolean {
  return (def.price === 0 && !def.event) || (owned?.includes(def.key) ?? false);
}

/**
 * Adds an event aircraft to a pilot's owned list. False, and nothing changed, for anything that is not an
 * event reward or is already there: a reward is given once, and nothing else can be given this way.
 */
export function grantEvent(owned: string[], key: string): boolean {
  const def = AIRCRAFT.find((a) => a.key === key);
  if (!def?.event || owned.includes(def.key)) return false;
  owned.push(def.key);
  return true;
}

/** Reads the owned-aircraft list out of a save: only real aircraft that have to be bought or earned, each once. */
export function cleanOwned(raw: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(raw)) return out;
  for (const a of AIRCRAFT) if ((a.price > 0 || a.event) && raw.includes(a.key)) out.push(a.key);
  return out;
}

const boosted = new Map<AircraftDef, AircraftDef>();
/** The same aircraft with its afterburner lit. */
export function boostedDef(def: AircraftDef): AircraftDef {
  if (!def.boost) return def;
  let d = boosted.get(def);
  if (!d) {
    if (boosted.size > 4000) boosted.clear();
    boosted.set(def, (d = { ...def, maxSpeed: def.maxSpeed * def.boost.speed, accel: def.accel * def.boost.accel }));
  }
  return d;
}

// ---- upgrades ---------------------------------------------------------------------------------

export const UPGRADE_CATS = ['engine', 'speed', 'accel', 'agility', 'armor', 'guns', 'missiles', 'bombs', 'reload', 'gunLock'] as const;
export type UpgradeCat = (typeof UPGRADE_CATS)[number];
export const UPGRADE_MAX = 5;
/**
 * Gun Lock Range, per level; the first is what every aircraft has. A lock is acquired under the aim-assist box, which with the
 * gun lock in use is offered out to this range (`aimBoxInRange`); a lock that is on holds a little farther (times GUN_LOCK_TRACK).
 * Rounds fly exactly as far, as hard and as straight as before.
 */
export const GUN_LOCK_RANGES = [1000, 1500, 2000, 2300, 2600, 2900, 3200, 3500, 3750, 4000];
/** To acquire: the enemy within this angle of the nose (rad, 10 degrees) for this long (s); once locked it may wander to the wider angle. */
export const GUN_LOCK_CONE = 0.1745, GUN_LOCK_TRACK_CONE = 0.35, GUN_LOCK_TIME = 5;
/** A lock that is on holds out to this many times the acquisition range. */
export const GUN_LOCK_TRACK = 1.125;
const GUN_LOCK_CAT = 9;
/** Purchasable levels of category `i`: five everywhere, nine steps of Gun Lock Range (shown as levels 1 to 10). */
export function upgradeMax(i: number): number { return i === GUN_LOCK_CAT ? GUN_LOCK_RANGES.length - 1 : UPGRADE_MAX; }
export function gunLockRange(def: AircraftDef): number { return def.gunLockRange ?? GUN_LOCK_RANGES[0]; }
export const UPGRADE_INFO: Record<UpgradeCat, { name: string; desc: string }> = {
  engine: { name: 'Engine power', desc: 'Keeps more speed through hard turns and climbs.' },
  speed: { name: 'Maximum speed', desc: 'Raises the top speed.' },
  accel: { name: 'Acceleration', desc: 'Reaches top speed sooner.' },
  agility: { name: 'Maneuverability', desc: 'Faster pitch, roll and turn response.' },
  armor: { name: 'Durability', desc: 'More hull points.' },
  guns: { name: 'Machine guns', desc: 'More damage per round and a longer belt.' },
  missiles: { name: 'Missile capacity', desc: 'Carries more homing missiles and re-arms the rails a little faster.' },
  bombs: { name: 'Bomb capacity', desc: 'Carries more bombs and re-arms them a little faster.' },
  reload: { name: 'Reload speed', desc: 'Guns, missile rails and bombs re-arm faster.' },
  gunLock: { name: 'Gun Lock Range', desc: 'How far away the aim box appears and a gun lock can be acquired. The guns themselves do not change.' },
};
/**
 * A warship is upgraded in six of the same slots, under its own names: armour and health, missile capacity, missile
 * reload, gun damage, speed and targeting range. The other slots do nothing for a ship and cannot be bought for one.
 */
export const SHIP_UPGRADES: readonly UpgradeCat[] = ['armor', 'missiles', 'reload', 'guns', 'speed', 'gunLock'];
export const SHIP_UPGRADE_INFO: Partial<Record<UpgradeCat, { name: string; desc: string }>> = {
  armor: { name: 'Armor and health', desc: 'More hull points and thicker plate against gunfire.' },
  missiles: { name: 'Missile capacity', desc: 'A deeper magazine: 10% more missiles a level.' },
  reload: { name: 'Missile reload', desc: 'Launchers are ready again sooner.' },
  guns: { name: 'Gun damage', desc: 'Harder-hitting anti-aircraft rounds and cannon shells.' },
  speed: { name: 'Movement speed', desc: 'A higher top speed and quicker away from a stop.' },
  gunLock: { name: 'Targeting range', desc: 'Missiles lock on from farther away.' },
};
/** True when category `cat` (an index into UPGRADE_CATS) may be bought for `def`: any for an aircraft, the six above for a ship. */
export const upgradeFits = (def: AircraftDef, cat: number): boolean => !def.ship || SHIP_UPGRADES.includes(UPGRADE_CATS[cat]);
/** Metres of missile lock range a ship gains per level of Targeting range. */
export const SHIP_LOCK_STEP = 120;
const COSTS = [150, 250, 400, 600, 900];
/** Gun Lock Range has nine steps: the same first five prices, then dearer; the last costs about what a late aircraft does. */
const GUN_LOCK_COSTS = [150, 250, 400, 600, 900, 1250, 1650, 2100, 2600];
/** Price of the next level of category `cat` when it is currently at `level`; 0 when already maxed. */
export function upgradeCost(level: number, cat = 0): number { return (cat === GUN_LOCK_CAT ? GUN_LOCK_COSTS : COSTS)[level] ?? 0; }

/** Normalises untrusted input into one level per upgrade category, 0 up to that category's maximum. */
export function cleanLevels(raw: unknown): number[] {
  const a = Array.isArray(raw) ? raw : [];
  return UPGRADE_CATS.map((_, i) => Math.min(upgradeMax(i), Math.max(0, Math.floor(Number(a[i]) || 0))));
}

const EXTRA = [0, 1, 1, 2, 2, 3];
const upgraded = new Map<string, AircraftDef>();

/**
 * Stats of an aircraft with upgrades applied. Gains are deliberately small (a fully upgraded
 * aircraft is roughly 6% faster, 10% more agile and 20% tougher) so skill still decides fights.
 */
export function upgradedDef(base: AircraftDef, levels?: readonly number[] | null): AircraftDef {
  if (!levels || !levels.some((l) => l > 0)) return base;
  const lv = cleanLevels(levels), key = `${base.id}:${lv.join('')}`;
  let d = upgraded.get(key);
  if (d) return d;
  const [engine, speed, accel, agility, armor, guns, missiles, bombs, reload, gunLock] = lv;
  if (base.ship) {
    // A ship's gains are larger than an aircraft's: it has few ways to out-fly trouble, so it buys its way through instead.
    const sh = base.ship, dmg = 1 + 0.04 * guns;
    d = {
      ...base,
      maxSpeed: base.maxSpeed * (1 + 0.03 * speed), accel: base.accel * (1 + 0.05 * speed),
      hp: Math.round(base.hp * (1 + 0.05 * armor)),
      gun: { ...base.gun, damage: base.gun.damage * dmg },
      missiles: Math.round(base.missiles * (1 + 0.1 * missiles)),
      missileReload: base.missileReload * (1 - 0.07 * reload),
      ship: { ...sh, armor: sh.armor * (1 - 0.03 * armor), lockRange: sh.lockRange + SHIP_LOCK_STEP * gunLock, shell: { ...sh.shell, damage: sh.shell.damage * dmg } },
    };
    if (upgraded.size > 4000) upgraded.clear();
    upgraded.set(key, d);
    return d;
  }
  const ag = 1 + 0.02 * agility, rl = 1 - 0.05 * reload;
  d = {
    ...base,
    maxSpeed: base.maxSpeed * (1 + 0.012 * speed),
    accel: base.accel * (1 + 0.02 * engine) * (1 + 0.04 * accel),
    turnDrag: base.turnDrag * (1 - 0.04 * engine),
    pitchRate: base.pitchRate * ag, rollRate: base.rollRate * ag, yawRate: base.yawRate * ag,
    response: base.response * (1 + 0.03 * agility),
    hp: Math.round(base.hp * (1 + 0.04 * armor)),
    gun: { ...base.gun, damage: base.gun.damage * (1 + 0.025 * guns), ammo: Math.round(base.gun.ammo * (1 + 0.05 * guns)), reload: base.gun.reload * rl },
    missiles: base.missiles + EXTRA[missiles], bombs: base.bombs + EXTRA[bombs],
    // Capacity grows in whole rounds, so each level of those two categories also shortens that weapon's re-arm a little.
    missileReload: base.missileReload * rl * (1 - 0.03 * missiles), bombReload: base.bombReload * rl * (1 - 0.03 * bombs),
    gunLockRange: GUN_LOCK_RANGES[gunLock],
  };
  if (upgraded.size > 4000) upgraded.clear();
  upgraded.set(key, d);
  return d;
}
