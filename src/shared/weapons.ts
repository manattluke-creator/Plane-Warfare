/** Combat tuning shared by the server (authoritative) and the client (HUD, prediction, effects). */
export const BULLET_SPEED = 950;
export const BULLET_LIFE = 1.15;
export const GUN_SPREAD = 0.012;

export const MISSILE_SPEED = 470;
export const MISSILE_ACCEL = 170;
/**
 * Max turn rate, rad/s, and how much of the target's motion the seeker anticipates (0 = chases the
 * target's tail, 1 = perfect intercept). Tuned by experiment (tests/controls.test.ts): an aircraft
 * flying straight is hit from any side, while a hard turn begun in good time, several hundred
 * metres out, makes the missile overshoot about half the time. Breaking too late does not help.
 */
export const MISSILE_TURN = 0.95;
export const MISSILE_LEAD = 0.25;
/** The seeker loses its target beyond this off-boresight angle, rad. */
export const MISSILE_GIMBAL = 1.4;
export const MISSILE_LIFE = 7;
export const MISSILE_ARM = 0.35;
export const MISSILE_PROX = 12;
export const MISSILE_BLAST = 22;
export const MISSILE_DAMAGE = 62;

export const LOCK_RANGE = 1600;
/** Half-angle of the lock cone, rad. */
export const LOCK_CONE = 0.26;
export const LOCK_TIME = 1.3;

export const RESPAWN_MS = 4000;
export const SPAWN_PROTECT_MS = 3000;
export const ASSIST_MS = 15000;
export const ASSIST_MIN_DMG = 15;
/** A crash within this long of being hit is credited to the attacker. */
export const CRASH_CREDIT_MS = 10000;

/**
 * A crashing aircraft is a bomb of sorts: the heaviest of its class at full speed does `dmg` to an enemy
 * structure, tank or ship at the point of impact, falling away to nothing at `radius` metres.
 */
export const CRASH_SPLASH: Record<string, { dmg: number; radius: number }> = {
  fighter: { dmg: 100, radius: 40 }, interceptor: { dmg: 100, radius: 40 }, multirole: { dmg: 150, radius: 50 },
  attack: { dmg: 200, radius: 60 }, bomber: { dmg: 300, radius: 80 }, event: { dmg: 150, radius: 50 },
};
/** Impact speed (m/s) at and above which a crash does its full damage; a slow one does at least CRASH_MIN_SCALE of it. */
export const CRASH_FULL_SPEED = 180;
export const CRASH_MIN_SCALE = 0.4;
/** How far a structure's footprint counts as solid to an aircraft, as a share of its radius. */
export const CRASH_FOOTPRINT = 0.6;
/**
 * The blast of one crash. `weight` is the airframe's hull against the heaviest of its class (0 to 1): a light
 * aircraft does up to a fifth less. Speed scales it between CRASH_MIN_SCALE and 1. Classes with no entry do none.
 */
export function crashSplash(cls: string, weight: number, speed: number): { dmg: number; radius: number } {
  const c = CRASH_SPLASH[cls];
  if (!c) return { dmg: 0, radius: 0 };
  const fast = Math.min(1, Math.max(CRASH_MIN_SCALE, speed / CRASH_FULL_SPEED)), heavy = 0.8 + 0.2 * Math.min(1, Math.max(0, weight));
  return { dmg: c.dmg * fast * heavy, radius: c.radius };
}
/** Damage `d` metres from the centre of a blast of `dmg` and `radius`: it falls steadily to nothing at the edge. */
export const crashDamage = (dmg: number, radius: number, d: number): number => (d >= radius ? 0 : dmg * (1 - Math.max(0, d) / radius));
/** Practice drones deal reduced damage. */
export const DRONE_DAMAGE = 0.35;

// Bombs.
export const BOMB_GRAVITY = 30;
/** Seconds between drops while the bomb key is held. */
export const BOMB_CD = 0.45;
export const BOMB_BLAST = 55;
export const BOMB_DAMAGE = 150;
export const BOMB_PLANE_BLAST = 35;
export const BOMB_PLANE_DAMAGE = 90;

// Ground targets and their anti-aircraft guns.
export const TARGET_RESPAWN_MS = 240_000;
/** Each new loss at a site keeps its other wrecks from being rebuilt for at least this long. */
export const SITE_HOLD_MS = 120_000;
/** A completely destroyed site is rebuilt in one go after this long. */
export const SITE_RESPAWN_MS = 150_000;
export const SITE_SCORE = 100;
/** Ground War: team points for shooting down an aircraft, a longer match, its payouts, and the strength (percent) at which a headquarters loses its protection. */
export const GW_KILL_POINTS = 3;
export const GW_MATCH_MS = 15 * 60_000;
export const COIN_MATCH_GW = 70;
export const COIN_WIN_GW = 100;
export const GW_HQ_OPEN_AT = 65;
export const TARGET_SCORE = 25;
export const AA_RANGE = 900;
export const AA_INTERVAL = 0.6;
export const AA_DAMAGE = 8;
export const AA_HIT = 0.5;

// Coins. Only awarded by the server, only in a live online match.
export const COIN_KILL = 50;
/** Paid instead of COIN_KILL when the victim never touched the controls, or was farmed repeatedly. */
export const COIN_KILL_IDLE = 10;
/** A victim with fewer ticks of control input than this in the match counts as idle. */
export const COIN_IDLE_TICKS = 60;
export const COIN_KILL_REPEAT = 15;
export const COIN_REPEAT_AFTER = 4;
export const COIN_ASSIST = 20;
/** AI aircraft are worth less than people: for the kill, and for helping with one. */
export const COIN_KILL_BOT = 20;
export const COIN_ASSIST_BOT = 10;
/** Win bonus when fewer than two people were in the match (the rest were AI). */
export const COIN_WIN_BOTS = 30;
/** Gunfire damage scale for online AI pilots. */
export const BOT_DAMAGE = 0.6;
/** Visible damage from the hull fraction left: 0 none, 1 light (under 75%), 2 moderate (under 50%), 3 critical (under 25%). */
export const damageStage = (frac: number): 0 | 1 | 2 | 3 => (frac <= 0 || frac >= 0.75 ? 0 : frac < 0.25 ? 3 : frac < 0.5 ? 2 : 1);
/** Kill streaks: kills in a row without dying. Each tier is announced and pays its bonus once per life. */
export const STREAKS = [
  { n: 2, name: 'Double Kill', coins: 10 },
  { n: 3, name: 'Triple Kill', coins: 20 },
  { n: 5, name: 'Rampage', coins: 35 },
  { n: 7, name: 'Ace', coins: 60 },
] as const;
/** The tier reached exactly at n kills, if any. */
export const streakTier = (n: number): (typeof STREAKS)[number] | null => STREAKS.find((t) => t.n === n) ?? null;
/** The highest tier held at n kills, if any. */
export const streakRank = (n: number): (typeof STREAKS)[number] | null => { let r = null; for (const t of STREAKS) if (n >= t.n) r = t; return r; };
export const COIN_BOMB_BONUS = 15;
export const COIN_WIN = 60;
export const COIN_MATCH = 40;
/** A match must last this long, and a player must have flown this many ticks, for the end-of-match payout. */
export const COIN_MIN_MATCH_MS = 60_000;
export const COIN_MIN_ACTIVE_TICKS = 450;

// Aim assist. The green box on the HUD is drawn with these same numbers, and the server alone
// decides whether a round qualifies, so the client cannot widen it.
export const ASSIST_RANGE = 900;
/**
 * Whether the aim-assist box is offered on an enemy `away` metres off whose aim point is `lead` metres off. Rounds are
 * guided no farther than ASSIST_RANGE, as ever; the box itself also reaches as far as the aircraft's Gun Lock Range
 * (`lockRange`, 0 when the gun lock is not in use), because the gun lock's count starts under it.
 */
export function aimBoxInRange(lead: number, away: number, lockRange: number): boolean { return lead <= ASSIST_RANGE || away <= lockRange; }
/** How hard an assisted round may correct in flight, rad/s. */
export const ASSIST_TURN = 1.2;
/** Half-size of the aim box as an angle seen from the shooter: about 26 m across the target, never tiny. */
export function assistHalf(dist: number): number {
  return Math.min(0.15, Math.max(0.05, 26 / Math.max(dist, 1)));
}
/**
 * Time for a round of speed `s` to reach a target at relative position r moving at relative
 * velocity v; -1 when it cannot be caught.
 */
export function leadTime(rx: number, ry: number, rz: number, vx: number, vy: number, vz: number, s: number): number {
  const a = vx * vx + vy * vy + vz * vz - s * s, b = 2 * (rx * vx + ry * vy + rz * vz), c = rx * rx + ry * ry + rz * rz;
  const disc = b * b - 4 * a * c;
  if (disc < 0 || a === 0) return -1;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t > 0 ? t : -1;
}

// ---- flares -------------------------------------------------------------------------------------
/** Flares carried per sortie (restocked at a friendly airfield), and seconds between releases. */
export const FLARES = 4;
export const FLARE_CD = 3;
/** Seconds a flare burns; it can only hold a missile while it does. */
export const FLARE_LIFE = 2.8;
export const FLARE_GRAVITY = 26;
/** Fraction of its speed a flare keeps each second (it is light and slows quickly). */
export const FLARE_DRAG = 0.35;
/** A missile that reaches its flare within this distance goes off there. */
export const FLARE_PROX = 16;
/**
 * Chance that a homing missile `dist` metres away is drawn off by a flare released now.
 * Too late (the missile is about to hit) rarely works; too early gives the seeker time to tell the
 * two apart. In between a flare works three times in four, so a missile is neither certain nor wasted.
 */
export function flareChance(dist: number): number {
  return dist < 90 ? 0.1 : dist < 250 ? 0.45 : dist < 900 ? 0.75 : 0.5;
}
/** A missile launched at an aircraft with a flare already burning gets this fraction of the usual chance. */
export const FLARE_PRE = 0.5;
/** One flare step, shared by the server and the client's drawing of it. */
export function stepFlare(f: { x: number; y: number; z: number; vx: number; vy: number; vz: number }, dt: number): void {
  const k = Math.pow(FLARE_DRAG, dt);
  f.vx *= k; f.vz *= k; f.vy = f.vy * k - FLARE_GRAVITY * dt;
  f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
}

// ---- multi-target destruction ---------------------------------------------------------------------
/** Ground targets destroyed by one pilot's bombs count as one bombing run while they fall within this of each other. */
export const RUN_WINDOW_MS = 4000;
export interface DestructionTier { n: number; name: string; coins: number }
/** Bonuses for several ground targets in one bombing run. Each is announced and paid once per run. */
export const DESTRUCTION: readonly DestructionTier[] = [
  { n: 2, name: 'Double Destruction', coins: 15 },
  { n: 3, name: 'Triple Destruction', coins: 30 },
  { n: 5, name: 'Mass Destruction', coins: 60 },
];
/** The bonus reached exactly at `n` targets in a run, or null. */
export function destructionTier(n: number): DestructionTier | null {
  return DESTRUCTION.find((t) => t.n === n) ?? null;
}
