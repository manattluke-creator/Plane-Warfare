/**
 * AI pilots that fill quiet online rooms. They run inside the authoritative room on the server and fly
 * the same flight model through the same control inputs as people do: no aim assist, no guided bullets,
 * no extra speed, and their gunfire is weakened. Each has a skill level that sets how quickly it reacts,
 * how steadily it aims and how often it dodges.
 *
 * Cost: target selection runs a few times a second per bot; the per-tick work is one steering solve and
 * a handful of vector operations.
 */
import { Vector3 } from 'three';
import { steerToward } from './flight.ts';
import { AIRFIELDS, GROUND_TARGETS, MAP_HALF, SITES, terrainHeight, type Airfield } from './map.ts';
import { BTN_BOMB, BTN_BOOST, BTN_BRAKE, BTN_FIRE, BTN_FLARE, BTN_MISSILE, NO_TARGET, SUPPLY_FULL } from './protocol.ts';
import type { Player } from './room.ts';
import * as W from './weapons.ts';

/** Public rooms are topped up to this many participants; AI leave as people join. */
export const BOT_FILL = 6;
/** Ground War is a bigger battle: four a side before anyone else joins. */
export const BOT_FILL_GW = 8;
export const BOT_NAMES = ['Falcon', 'Viper', 'Kestrel', 'Raven', 'Cobra', 'Osprey', 'Hornet', 'Lynx', 'Merlin', 'Jackal', 'Heron', 'Badger'];

/**
 * Aircraft the AI fly in dogfight modes: mostly fighters, interceptors and multirole types, with the odd
 * attack aircraft. `r` is one random number in [0, 1).
 */
const DOGFIGHT_MIX = [0, 1, 2, 3, 4, 5, 6, 7, 13, 14, 0, 1, 3, 4, 12];
/** Ground War needs strike aircraft as much as escorts: every other AI pilot on a side flies a bomber or an attack aircraft. */
const STRIKE_MIX = [8, 9, 10, 2, 11, 12, 8, 2], ESCORT_MIX = [0, 1, 3, 5, 6, 13, 14, 4];
export function botAircraft(r: number, mode = 'tdm', strike = false): number {
  const mix = mode !== 'gw' ? DOGFIGHT_MIX : strike ? STRIKE_MIX : ESCORT_MIX;
  return mix[Math.floor(r * mix.length)] ?? 0;
}
/** What an AI pilot is for in a Ground War: 0 = no orders (other modes), 1 = strike enemy sites, 2 = defend its own, 3 = hunt enemy aircraft. */
export const ROLE_NONE = 0, ROLE_STRIKE = 1, ROLE_DEFEND = 2, ROLE_HUNT = 3;
/** Escort missions: 4 = go for the protected aircraft whatever else is about, 5 = stay with it and take on whatever threatens it. */
export const ROLE_RAID = 4, ROLE_ESCORT = 5;

const PATROL = 0, ATTACK = 1, BOMB = 2, EVADE = 3, EGRESS = 4, RESUPPLY = 5;

export interface BotState {
  /** 0.3 (novice) to 0.85 (veteran). */
  skill: number;
  /** Prefers ground attack when no enemy is close. */
  bomber: boolean;
  mode: number; modeUntil: number; thinkAt: number;
  targetId: number; groundId: number;
  /** The enemy warship being bombed (a player id), or -1. */
  shipId: number;
  /** Aim error, re-drawn now and then (radians, in the aircraft's right/up directions). */
  errX: number; errY: number; errAt: number;
  burstUntil: number; restUntil: number; missileAt: number; lockSince: number;
  /** Missile already reacted to (or ignored), and the dodge direction in use. */
  seenMissile: number; flareSeen: number; ex: number; ey: number; ez: number;
  wx: number; wy: number; wz: number; waypointUntil: number;
  clear: number; clearAt: number;
  /** Resupply run: airfield index, which end to come in from (+1 = from the south end, flying north), 0 = heading for the gate / 1 = on the run, and when to consider another. */
  field: number; approach: number; stage: number; supplyAt: number;
  /** Ground War orders (ROLE_*). */
  role: number;
  /** Escort missions: when a raider stops fighting the escort and turns on the protected aircraft (room clock, ms). */
  raidAt: number;
}

export function newBot(rng: () => number): BotState {
  return {
    skill: 0.3 + rng() * 0.55, bomber: rng() < 0.4,
    mode: PATROL, modeUntil: 0, thinkAt: 0, targetId: NO_TARGET, groundId: -1, shipId: -1,
    errX: 0, errY: 0, errAt: 0, burstUntil: 0, restUntil: 0, missileAt: 4000 + rng() * 6000, lockSince: 0,
    seenMissile: -1, flareSeen: -1, ex: 0, ey: 0, ez: -1, wx: 0, wy: 900, wz: 0, waypointUntil: 0, clear: 1000, clearAt: 0,
    field: -1, approach: 1, stage: 0, supplyAt: 15_000 + rng() * 20_000, role: ROLE_NONE, raidAt: 0,
  };
}

/** What a bot may know about the room. Everything here is also visible to a human player's client. */
export interface BotWorld {
  time: number;
  players: Map<number, Player>;
  missiles: readonly { id: number; target: number; pos: Vector3; dir: Vector3 }[];
  rng: () => number;
  isEnemy(a: Player, b: Player): boolean;
  /** True when ground target `i` is standing and `p` is allowed to attack it. */
  canBomb(p: Player, i: number): boolean;
  /** True when `p` may repair and re-arm at airfield `a`. */
  canSupply(p: Player, a: Airfield): boolean;
  /** Ground War: the enemy site `p`'s side most wants destroyed (index into SITES), or -1. */
  objective?(p: Player): number;
  /** Ground War: the site of `p`'s own side that most needs cover (index into SITES), or -1. */
  guard?(p: Player): number;
  /** Escort missions: the aircraft one side is protecting and the other is after. */
  vip?: Player | null;
}

const FWD = new Vector3(0, 0, -1), RIGHT = new Vector3(1, 0, 0), UPV = new Vector3(0, 1, 0);
const aim = new Vector3(), fwd = new Vector3(), rel = new Vector3(), tmp = new Vector3(), tmp2 = new Vector3();

/** Where a bomb released now would land (flat ground at height `ground`), written to `out`. */
export function bombImpact(pos: Vector3, vel: Vector3, ground: number, out: Vector3): Vector3 {
  const h = Math.max(0, pos.y - 1.6 - ground), g = W.BOMB_GRAVITY;
  const t = (vel.y + Math.sqrt(vel.y * vel.y + 2 * g * h)) / g;
  return out.set(pos.x + vel.x * t, ground, pos.z + vel.z * t);
}

function pickEnemy(w: BotWorld, p: Player, range: number, noShips = false): Player | null {
  let best: Player | null = null, bestScore = range;
  for (const o of w.players.values()) {
    if (!o.alive || !w.isEnemy(p, o) || w.time < o.protectUntil || (noShips && o.def.ship)) continue;
    let score = o.state.pos.distanceTo(p.state.pos);
    if (score > range) continue;
    // Raiders with no orders to go for the protected aircraft take on its escorts first.
    if (o === w.vip) score += 1200;
    // Spread out: an enemy other AI are already chasing is less attractive, so one pilot is not mobbed.
    for (const m of w.players.values()) if (m !== p && m.bot && m.alive && m.bot.mode === ATTACK && m.bot.targetId === o.id) score += 900;
    if (score < bestScore) { bestScore = score; best = o; }
  }
  return best;
}

/** For an escort: the enemy nearest the protected aircraft, sharing the work out among the escorts. */
function pickThreat(w: BotWorld, p: Player, vip: Player): Player | null {
  let best: Player | null = null, bestScore = 3600;
  for (const o of w.players.values()) {
    if (!o.alive || !w.isEnemy(p, o) || w.time < o.protectUntil) continue;
    let score = o.state.pos.distanceTo(vip.state.pos) + 0.25 * o.state.pos.distanceTo(p.state.pos);
    for (const m of w.players.values()) if (m !== p && m.bot && m.alive && m.bot.mode === ATTACK && m.bot.targetId === o.id) score += 700;
    if (score < bestScore) { bestScore = score; best = o; }
  }
  return best;
}

/** The nearest enemy warship within `range`, for a pilot with bombs to put on it. */
function pickShip(w: BotWorld, p: Player, range: number): Player | null {
  let best: Player | null = null, bd = range;
  for (const o of w.players.values()) {
    if (!o.alive || !o.def.ship || !w.isEnemy(p, o) || w.time < o.protectUntil) continue;
    const d = Math.hypot(o.state.pos.x - p.state.pos.x, o.state.pos.z - p.state.pos.z);
    if (d < bd) { bd = d; best = o; }
  }
  return best;
}

function pickGround(w: BotWorld, p: Player, only = -1): number {
  let best = -1, bestD = 1e9;
  for (const site of SITES) {
    if (only >= 0 && site.id !== only) continue;
    const d = Math.hypot(site.x - p.state.pos.x, site.z - p.state.pos.z);
    if (d > bestD + site.r) continue;
    for (const i of site.targets) {
      if (!w.canBomb(p, i)) continue;
      const g = GROUND_TARGETS[i], dd = Math.hypot(g.x - p.state.pos.x, g.z - p.state.pos.z) + (g.type === 'aa' ? 400 : 0);
      if (dd < bestD) { bestD = dd; best = i; }
    }
  }
  return best;
}

function decide(w: BotWorld, p: Player, b: BotState): void {
  const now = w.time, pos = p.state.pos, rng = w.rng;
  // A missile homing on this aircraft: most pilots break across its path; novices often notice too late.
  for (const m of w.missiles) {
    if (m.target !== p.id || m.id === b.seenMissile || m.pos.distanceTo(pos) > 1000) continue;
    b.seenMissile = m.id;
    if (rng() > 0.3 + 0.65 * b.skill) continue;
    const side = m.dir.x * (pos.z - m.pos.z) - m.dir.z * (pos.x - m.pos.x) > 0 ? 1 : -1;
    b.ex = -m.dir.z * side; b.ey = -0.22; b.ez = m.dir.x * side;
    b.mode = EVADE; b.modeUntil = now + 2000 + rng() * 800;
    return;
  }
  // Taking gunfire: jink.
  if (b.mode !== EVADE && now - p.lastHitAt < 500 && now > b.modeUntil + 2500 && rng() < 0.1 + 0.3 * b.skill) {
    fwd.copy(FWD).applyQuaternion(p.state.quat);
    const side = rng() < 0.5 ? 1 : -1;
    b.ex = fwd.x * 0.3 - fwd.z * side; b.ey = rng() < 0.5 ? 0.35 : -0.25; b.ez = fwd.z * 0.3 + fwd.x * side;
    b.mode = EVADE; b.modeUntil = now + 1100 + rng() * 700;
    return;
  }
  if ((b.mode === EVADE || b.mode === EGRESS) && now < b.modeUntil) return;
  // Badly damaged, or out of missiles and flares: go home for repairs, unless a fight is right here.
  if (b.mode === RESUPPLY) {
    if (p.supply === SUPPLY_FULL || now > b.modeUntil) { b.mode = EGRESS; b.modeUntil = now + 4000; b.supplyAt = now + 45_000; return; }
    if (!pickEnemy(w, p, 450)) return;
    b.supplyAt = now + 20_000;
  } else if (now >= b.supplyAt && (p.hp < p.def.hp * 0.45 || (p.missiles === 0 && p.flares === 0) || (b.role === ROLE_STRIKE && p.bombs === 0 && p.def.bombs > 0)) && !pickEnemy(w, p, 1100)) {
    let best = -1, bd = 1e9;
    for (let i = 0; i < AIRFIELDS.length; i++) {
      const a = AIRFIELDS[i], d = Math.hypot(a.x - pos.x, a.z - pos.z);
      if (d < bd && w.canSupply(p, a)) { bd = d; best = i; }
    }
    if (best >= 0) {
      b.mode = RESUPPLY; b.field = best; b.stage = 0; b.modeUntil = now + 90_000; b.targetId = NO_TARGET;
      b.approach = pos.z > AIRFIELDS[best].z ? 1 : -1;
      return;
    }
    b.supplyAt = now + 30_000;
  }
  const vip = w.vip && w.vip.alive ? w.vip : null;
  if (vip && ((b.role === ROLE_RAID && now >= b.raidAt) || b.role === ROLE_ESCORT)) {
    const t = b.role === ROLE_RAID ? vip : pickThreat(w, p, vip);
    if (t) {
      if (b.mode !== ATTACK || b.targetId !== t.id) b.lockSince = 0;
      b.mode = ATTACK; b.targetId = t.id;
      return;
    }
    // Nothing to shoot at: weave ahead of the sleigh, which is far slower than any escort.
    b.targetId = NO_TARGET; b.mode = PATROL;
    if (now > b.waypointUntil || Math.hypot(b.wx - pos.x, b.wz - pos.z) < 250) {
      const v = vip.state.vel, sp = Math.hypot(v.x, v.z) || 1, ahead = 250 + rng() * 650, side = (rng() - 0.5) * 900;
      b.wx = vip.state.pos.x + (v.x / sp) * ahead - (v.z / sp) * side; b.wz = vip.state.pos.z + (v.z / sp) * ahead + (v.x / sp) * side;
      b.wy = vip.state.pos.y + 40 + rng() * 220;
      b.waypointUntil = now + 7000;
    }
    return;
  }
  // Strike pilots keep their eyes on the target, hunters range across the whole front, and defenders stay near what they guard.
  // A pilot carrying bombs for the purpose leaves warships to the bombs: guns barely scratch one.
  const enemy = pickEnemy(w, p, b.role === ROLE_STRIKE && p.bombs > 0 ? 420 : b.bomber && p.bombs > 0 ? 900 : b.role === ROLE_HUNT || b.role === ROLE_RAID ? 5200 : 2300 + 700 * b.skill,
    p.bombs > 0 && (b.bomber || b.role === ROLE_STRIKE));
  if (enemy) {
    if (b.mode !== ATTACK || b.targetId !== enemy.id) b.lockSince = 0;
    b.mode = ATTACK; b.targetId = enemy.id;
    return;
  }
  b.targetId = NO_TARGET;
  if (p.bombs > 0) {
    const sunk = b.shipId >= 0 ? w.players.get(b.shipId) : undefined;
    if (b.mode === BOMB && sunk?.alive && sunk.def.ship) return;
    b.shipId = -1;
    if (b.mode === BOMB && b.groundId >= 0 && w.canBomb(p, b.groundId)) return;
    // Dedicated bombers head for a target whenever the sky is clear; fighters only now and then.
    if (b.bomber || rng() < 0.04) {
      // An enemy warship in reach is worth a run: it cannot get out of the way. Pilots with orders go for it about half the time.
      const ship = b.role !== ROLE_STRIKE || rng() < 0.5 ? pickShip(w, p, 3800) : null;
      if (ship) { b.mode = BOMB; b.shipId = ship.id; b.groundId = -1; return; }
      // With orders, the whole side works on the same objective; otherwise whatever is nearest.
      const want = b.role === ROLE_STRIKE ? w.objective?.(p) ?? -1 : -1;
      b.groundId = want >= 0 ? pickGround(w, p, want) : -1;
      if (b.groundId < 0) b.groundId = pickGround(w, p);
      if (b.groundId >= 0) { b.mode = BOMB; return; }
    }
  }
  b.mode = PATROL;
  if (now > b.waypointUntil || Math.hypot(b.wx - pos.x, b.wz - pos.z) < 400) {
    const post = b.role === ROLE_DEFEND ? w.guard?.(p) ?? -1 : -1;
    if (post >= 0) {
      // Circle the site being guarded rather than wandering the map.
      const s = SITES[post], a = rng() * Math.PI * 2, r = 500 + rng() * 700;
      b.wx = s.x + Math.cos(a) * r; b.wy = 500 + rng() * 500; b.wz = s.z + Math.sin(a) * r;
      b.waypointUntil = now + 12_000;
    } else {
      b.wx = (rng() - 0.5) * 7000; b.wy = 600 + rng() * 900; b.wz = (rng() - 0.5) * 7000;
      b.waypointUntil = now + 25_000;
    }
  }
}

/**
 * One simulation tick for one AI pilot: sets its control inputs and held buttons, and returns the
 * buttons pressed this tick (a missile launch).
 */
export function botThink(w: BotWorld, p: Player, b: BotState): number {
  const s = p.state, pos = s.pos, now = w.time, rng = w.rng;
  if (now >= b.thinkAt) {
    b.thinkAt = now + 520 - 300 * b.skill + rng() * 120;
    decide(w, p, b);
  }
  fwd.copy(FWD).applyQuaternion(s.quat);
  let fire = false, bomb = false, brake = false, pressed = 0, throttle = 0.85, floor = 320;
  p.wantTarget = NO_TARGET;

  // Countermeasures: one decision per incoming missile, taken when it is close enough for a flare to work.
  // Better pilots remember more often; a novice frequently forgets altogether.
  if (p.flares > 0 && p.flareCd <= 0) {
    for (const m of w.missiles) {
      if (m.target !== p.id || m.id === b.flareSeen || m.pos.distanceToSquared(pos) > 700 * 700) continue;
      b.flareSeen = m.id;
      if (rng() < 0.2 + 0.65 * b.skill) pressed |= BTN_FLARE;
      break;
    }
  }

  if (b.mode === ATTACK) {
    const t = w.players.get(b.targetId);
    if (!t || !t.alive) { b.mode = PATROL; b.thinkAt = now; }
    else {
      rel.copy(t.state.pos).sub(pos);
      const dist = rel.length();
      tmp.copy(t.state.vel).sub(s.vel);
      const tof = W.leadTime(rel.x, rel.y, rel.z, tmp.x, tmp.y, tmp.z, W.BULLET_SPEED);
      aim.copy(rel).addScaledVector(tmp, Math.max(0, tof)).normalize();
      // Human-like aim: an error that drifts, larger for less skilled pilots.
      if (now >= b.errAt) {
        const e = 0.012 + (1 - b.skill) * 0.055;
        b.errX = (rng() - 0.5) * 2 * e; b.errY = (rng() - 0.5) * 2 * e; b.errAt = now + 500 + rng() * 700;
      }
      aim.addScaledVector(tmp.copy(RIGHT).applyQuaternion(s.quat), b.errX).addScaledVector(tmp.copy(UPV).applyQuaternion(s.quat), b.errY).normalize();
      const off = fwd.angleTo(aim);
      // Guns in bursts, only with the nose roughly on the (imperfect) aim point.
      // The cone widens as the target fills more of the windscreen, as it does for anyone.
      if (dist < 850 && off < Math.max(0.04, 16 / dist) + (1 - b.skill) * 0.03 && now >= b.restUntil) {
        if (now > b.burstUntil + 50) b.burstUntil = now + 600 + rng() * 900;
        if (now < b.burstUntil) fire = true; else b.restUntil = now + 250 + (1 - b.skill) * 900 + rng() * 400;
      }
      // Missiles: same server-side lock as anyone, then a moment's hesitation, and never back to back.
      p.wantTarget = t.id;
      const need = W.LOCK_TIME * t.def.lockTimeMul;
      if (p.lockId === t.id && p.lockTime >= need) { if (b.lockSince === 0) b.lockSince = now; } else b.lockSince = 0;
      if (b.lockSince > 0 && now - b.lockSince > 300 + (1 - b.skill) * 900 && now >= b.missileAt && p.missiles > 0 && dist > 320 && p.pylons.some((c) => c <= 0)) {
        pressed |= BTN_MISSILE;
        b.missileAt = now + 9000 - 3000 * b.skill + rng() * 6000;
        b.lockSince = 0;
      }
      // A warship lies on the water: come down lower than usual to bring the guns on, and break off well short of it.
      const hull = !!t.def.ship;
      if (hull) floor = 150;
      // Too close: pull away rather than ram, then come round again.
      if (dist < (hull ? 380 : 110)) {
        b.ex = fwd.x + (rng() - 0.5); b.ey = 0.5; b.ez = fwd.z + (rng() - 0.5);
        b.mode = EVADE; b.modeUntil = now + 1000;
      }
      // Slow down to turn tighter when the target is well off the nose; full power to close or keep up.
      throttle = off > 0.6 ? 0.55 : dist > 450 ? 1 : 0.75;
      // Interceptors light the afterburner to run a distant target down.
      if (p.def.boost && dist > 900 && off < 0.4 && p.boost <= 0 && p.boostCd <= 0) pressed |= BTN_BOOST;
    }
  }
  if (b.mode === BOMB) {
    // A warship is bombed where it will be when the bombs arrive; a structure where it stands.
    const ship = b.shipId >= 0 ? w.players.get(b.shipId) : undefined, fall = Math.sqrt((2 * Math.max(0, pos.y)) / W.BOMB_GRAVITY);
    const afloat = !!ship && ship.alive && !!ship.def.ship && w.isEnemy(p, ship);
    const g: { x: number; y: number; z: number } | undefined = b.shipId >= 0
      ? (afloat && ship ? { x: ship.state.pos.x + ship.state.vel.x * fall, y: 0, z: ship.state.pos.z + ship.state.vel.z * fall } : undefined)
      : GROUND_TARGETS[b.groundId];
    if (!g || (b.shipId < 0 && !w.canBomb(p, b.groundId)) || p.bombs <= 0) { b.mode = EGRESS; b.modeUntil = now + 3000; b.shipId = -1; }
    else {
      const dx = g.x - pos.x, dz = g.z - pos.z, d = Math.hypot(dx, dz) || 1, alt = g.y + 430;
      aim.set(dx / d, Math.max(-0.4, Math.min(0.4, (alt - pos.y) / 500)), dz / d).normalize();
      bombImpact(pos, s.vel, g.y, tmp2);
      const miss = Math.hypot(tmp2.x - g.x, tmp2.z - g.z);
      if (miss < 30 + (1 - b.skill) * 45 && pos.y - g.y > 150) bomb = true;
      // Past the target (or right over it): fly on, then choose again.
      if (d < 140 || (d < 900 && s.vel.x * dx + s.vel.z * dz < 0)) { b.mode = EGRESS; b.modeUntil = now + 5000 + rng() * 3000; b.groundId = -1; b.shipId = -1; }
      throttle = 0.8;
    }
  }
  if (b.mode === RESUPPLY) {
    const a = AIRFIELDS[b.field];
    // Come in over the near end of the runway, then fly its length low and slowly.
    const gateZ = a.z + b.approach * (a.length / 2 + 480), endZ = a.z - b.approach * (a.length / 2 + 220);
    const dGate = Math.hypot(a.x - pos.x, gateZ - pos.z);
    if (b.stage === 0 && dGate < 380) b.stage = 1;
    if (b.stage === 0) {
      aim.set(a.x - pos.x, a.elev + 170 - pos.y, gateZ - pos.z).normalize();
      throttle = dGate > 1600 ? 0.9 : 0.4;
      if (dGate < 900) floor = 60;
    } else {
      const sp = s.vel.length();
      aim.set((a.x - pos.x) * 1.4, Math.max(-110, Math.min(110, a.elev + 95 - pos.y)), -b.approach * 420).normalize();
      throttle = sp > 104 ? 0.05 : sp < 84 ? 0.75 : 0.4;
      brake = sp > 112;
      floor = 45;
      if ((pos.z - endZ) * b.approach < 0) { b.mode = EGRESS; b.modeUntil = now + 4000; b.supplyAt = now + (p.supply === SUPPLY_FULL ? 45_000 : 12_000); }
    }
  }
  if (b.mode === EVADE) {
    aim.set(b.ex, b.ey, b.ez).normalize();
    throttle = 1;
    if (p.def.boost && p.boost <= 0 && p.boostCd <= 0 && b.skill > 0.5) pressed |= BTN_BOOST;
    if (now >= b.modeUntil) { b.mode = PATROL; b.thinkAt = now; }
  } else if (b.mode === EGRESS) {
    aim.set(fwd.x, 0.12, fwd.z).normalize();
    if (now >= b.modeUntil) { b.mode = PATROL; b.thinkAt = now; }
  } else if (b.mode === PATROL) {
    aim.set(b.wx - pos.x, b.wy - pos.y, b.wz - pos.z).normalize();
  }

  // Navigation that overrides everything: do not fly into hills, out of the sky or off the map.
  if (now >= b.clearAt) {
    b.clearAt = now + 100;
    let ground = Math.max(0, terrainHeight(pos.x, pos.z));
    for (const t of [1.5, 3, 5]) ground = Math.max(ground, terrainHeight(pos.x + s.vel.x * t, pos.z + s.vel.z * t));
    b.clear = pos.y - ground;
  }
  if (b.clear < floor) { aim.y = Math.max(aim.y, b.clear < floor * 0.47 ? 0.95 : 0.6); aim.normalize(); fire = false; }
  if (pos.y > 2400) { aim.y = Math.min(aim.y, -0.3); aim.normalize(); }
  if (Math.abs(pos.x) > MAP_HALF - 700 || Math.abs(pos.z) > MAP_HALF - 700) aim.lerp(tmp.set(-pos.x, 0, -pos.z).normalize(), 0.7).normalize();

  steerToward(s, aim, p.input, 3);
  // Less skilled pilots are gentler on the controls, so they turn wider.
  const hands = 0.78 + 0.22 * b.skill;
  p.input.pitch *= hands; p.input.roll *= hands; p.input.throttle = throttle;
  p.buttons = (fire ? BTN_FIRE : 0) | (bomb ? BTN_BOMB : 0) | (brake ? BTN_BRAKE : 0);
  return pressed;
}
