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

export interface AircraftDef {
  id: number;
  key: string;
  name: string;
  role: string;
  blurb: string;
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

export const AIRCRAFT: AircraftDef[] = [
  {
    id: 0, key: 'skylance', name: 'Skylance', role: 'Multirole fighter',
    blurb: 'Balanced all-rounder with good speed, a solid turn rate and two missiles.',
    maxSpeed: 235, minSpeed: 55, accel: 30, pitchRate: 1.45, rollRate: 3.3, yawRate: 0.45, response: 3.4, gLimit: 30,
    hp: 120, hitRadius: 6, lockTimeMul: 1,
    gun: { damage: 6, rpm: 1100, ammo: 400, reload: 3, mounts: [[-0.75, 0.1, -4.2], [0.75, 0.1, -4.2]] },
    pylons: [[-3.3, -0.45, 0.9], [3.3, -0.45, 0.9]], missileReload: 9, missiles: 4, bombs: 3, bombReload: 11, turnDrag: 1,
    cockpit: [0, 1.35, -3.4],
    rating: { speed: 7, agility: 7, armor: 6, firepower: 6 },
  },
  {
    id: 1, key: 'razorwing', name: 'Razorwing', role: 'Interceptor',
    blurb: 'Delta-wing interceptor with canards. Fastest acceleration and roll, but fragile.',
    maxSpeed: 250, minSpeed: 60, accel: 36, pitchRate: 1.5, rollRate: 4.3, yawRate: 0.5, response: 4.2, gLimit: 32,
    hp: 90, hitRadius: 5.5, lockTimeMul: 1,
    gun: { damage: 5, rpm: 1300, ammo: 450, reload: 2.5, mounts: [[-0.6, -0.25, -5.0], [0.6, -0.25, -5.0]] },
    pylons: [[-2.6, -0.45, 2.6], [2.6, -0.45, 2.6]], missileReload: 8, missiles: 4, bombs: 2, bombReload: 11, turnDrag: 1,
    cockpit: [0, 1.25, -4.0],
    rating: { speed: 9, agility: 9, armor: 3, firepower: 5 },
  },
  {
    id: 2, key: 'ironhide', name: 'Ironhide', role: 'Heavy gunship',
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
    id: 3, key: 'nightshade', name: 'Nightshade', role: 'Stealth fighter',
    blurb: 'The fastest airframe. Its faceted hull makes enemy missiles take far longer to lock on.',
    maxSpeed: 262, minSpeed: 58, accel: 31, pitchRate: 1.3, rollRate: 3.1, yawRate: 0.45, response: 3.2, gLimit: 29,
    hp: 105, hitRadius: 6, lockTimeMul: 1.7,
    gun: { damage: 6, rpm: 1000, ammo: 360, reload: 3, mounts: [[-0.9, 0.35, -3.4], [0.9, 0.35, -3.4]] },
    pylons: [[-1.2, -0.75, 0.4], [1.2, -0.75, 0.4]], missileReload: 10, missiles: 4, bombs: 2, bombReload: 11, turnDrag: 1,
    cockpit: [0, 1.15, -3.6],
    rating: { speed: 10, agility: 6, armor: 5, firepower: 5 },
  },
  {
    id: 4, key: 'stormcrow', name: 'Stormcrow', role: 'Turboprop dogfighter',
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
];

export function aircraftDef(id: number): AircraftDef {
  return AIRCRAFT[id] ?? AIRCRAFT[0];
}

// ---- upgrades ---------------------------------------------------------------------------------

export const UPGRADE_CATS = ['engine', 'speed', 'accel', 'agility', 'armor', 'guns', 'missiles', 'bombs', 'reload'] as const;
export type UpgradeCat = (typeof UPGRADE_CATS)[number];
export const UPGRADE_MAX = 5;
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
};
const COSTS = [150, 250, 400, 600, 900];
/** Price of the next level when the category is currently at `level`; 0 when already maxed. */
export function upgradeCost(level: number): number { return COSTS[level] ?? 0; }

/** Normalises untrusted input into one 0–5 level per upgrade category. */
export function cleanLevels(raw: unknown): number[] {
  const a = Array.isArray(raw) ? raw : [];
  return UPGRADE_CATS.map((_, i) => Math.min(UPGRADE_MAX, Math.max(0, Math.floor(Number(a[i]) || 0))));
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
  const [engine, speed, accel, agility, armor, guns, missiles, bombs, reload] = lv;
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
  };
  if (upgraded.size > 4000) upgraded.clear();
  upgraded.set(key, d);
  return d;
}
