/**
 * Warships. One step function shared by the server (which decides) and the client (which predicts),
 * so like the flight model it must stay deterministic. A ship lives in the same state as an aircraft:
 * its position stays on the surface, its attitude is a heading and nothing else, and `throttle` is the
 * engine's actual output, which is negative when the ship is going astern.
 */
import { Quaternion, Vector3 } from 'three';
import type { AircraftDef, ShipDef } from './aircraft.ts';
import type { FlightInput, FlightState } from './flight.ts';
import { MAP, MAP_HALF, terrainHeight, type NavalBase } from './map.ts';
import { clamp } from './math.ts';
import { BOMB_GRAVITY } from './weapons.ts';

/** A ship floats only where the sea bed is at least this far down, metres. */
export const SHIP_DRAFT = 4;
/** Ships stop this far inside the edge of the map: they cannot leave the combat area. */
export const SHIP_EDGE = 80;
/** Speed astern as a share of the speed ahead. */
export const SHIP_ASTERN = 0.4;
/** How fast the engine's output follows the order, per second. */
export const SHIP_SPOOL = 0.45;
/** Most warships with a person at the helm on one side at a time. */
export const SHIP_LIMIT = 2;
/** The game modes with a sea to sail on. */
export const shipMode = (mode: string): boolean => mode === 'tdm' || mode === 'gw' || mode === 'practice';
/** Where the weapons may point: just below the horizon to nearly straight up, radians. */
export const AIM_MIN = -0.2, AIM_MAX = 1.35;
/** Muzzle speed of a shell from the naval cannon, m/s. It falls like a bomb. */
export const SHELL_SPEED = 300;
/** Damage of an aircraft's bomb to a ship it lands on (falling off to 30% at the edge of the blast). */
export const SHIP_BOMB_DAMAGE = 190;
/** How far from the hull a bomb still hurts a ship, metres (times the bomb's own blast multiplier). */
export const SHIP_BLAST = 30;
/** A naval base repairs and re-arms ships within this distance, metres, that are making no more than this speed, m/s. */
export const NAVAL_RADIUS = 260, NAVAL_SPEED = 14;
/** Hull restored per second as a share of the full hull, and seconds for one missile and two shells to be loaded. */
export const NAVAL_HULL = 0.05, NAVAL_ITEM = 0.7;
/** What an AI-crewed warship pays compared with one crewed by a person. */
export const SHIP_BOT_BOUNTY = 0.4;

const UP = new Vector3(0, 1, 0);

/** Compass heading of a state, radians: 0 = north (-z), growing to the west, as in `spawn`. */
export function headingOf(q: Quaternion): number {
  // For a pure rotation about the vertical the quaternion is (0, sin(h/2), 0, cos(h/2)).
  return 2 * Math.atan2(q.y, q.w);
}

/** True when a hull cannot float at this point: too shallow, or beyond the edge of the map. */
export function aground(x: number, z: number): boolean {
  return Math.abs(x) > MAP_HALF - SHIP_EDGE || Math.abs(z) > MAP_HALF - SHIP_EDGE || terrainHeight(x, z) > -SHIP_DRAFT;
}

/**
 * One step of a ship. `inp.throttle` (0..1) is the engine order, astern while `inp.brake` is held;
 * `inp.yaw` is the rudder (+1 = bow to starboard). Pitch and roll are not read: the hull stays level.
 * A move that would put the ship's middle or its leading end aground does not happen, and the ship stops.
 */
export function stepShip(s: FlightState, inp: FlightInput, def: AircraftDef, dt: number): void {
  const sh = def.ship as ShipDef;
  const order = clamp(inp.throttle, 0, 1) * (inp.brake ? -SHIP_ASTERN : 1);
  s.throttle += clamp(order - s.throttle, -SHIP_SPOOL * dt, SHIP_SPOOL * dt);
  let h = headingOf(s.quat);
  let fx = -Math.sin(h), fz = -Math.cos(h);
  let sp = s.vel.x * fx + s.vel.z * fz;
  // Water drag does most of the stopping; the engine does the rest.
  const want = s.throttle * def.maxSpeed, gain = (sp * want < 0 || Math.abs(want) < Math.abs(sp) ? 1.6 : 1) * def.accel * dt;
  sp += clamp(want - sp, -gain, gain);
  // The rudder bites with way on, a little even when stopped, and the other way when going astern.
  const bite = clamp(Math.abs(sp) / (def.maxSpeed * 0.45), 0.22, 1) * (sp < -0.5 ? -1 : 1);
  s.ang.y += (clamp(inp.yaw, -1, 1) * sh.turn * bite - s.ang.y) * Math.min(1, def.response * dt);
  h -= s.ang.y * dt;
  fx = -Math.sin(h); fz = -Math.cos(h);
  // A hard turn costs speed.
  sp *= 1 - 0.25 * Math.min(1, Math.abs(s.ang.y) / sh.turn) * dt;
  const nx = s.pos.x + fx * sp * dt, nz = s.pos.z + fz * sp * dt, lead = (sp >= 0 ? 0.5 : -0.5) * sh.len;
  if (sp !== 0 && (aground(nx, nz) || aground(nx + fx * lead, nz + fz * lead))) { sp = 0; s.throttle *= 0.5; }
  else { s.pos.x = nx; s.pos.z = nz; }
  s.pos.y = 0;
  s.vel.set(fx * sp, 0, fz * sp);
  s.ang.x = s.ang.z = 0;
  s.quat.setFromAxisAngle(UP, h);
}

/** The direction the weapons point for an aim of `yaw` (a heading) and `pitch` (elevation), both radians. */
export function aimDir(yaw: number, pitch: number, out: Vector3): Vector3 {
  const c = Math.cos(pitch);
  return out.set(-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c);
}

/** A point in a ship's own frame (x to starboard, y up, z astern), given the ship's position and heading. */
function local(x: number, y: number, z: number, sx: number, sz: number, h: number, out: Vector3): Vector3 {
  const dx = x - sx, dz = z - sz, c = Math.cos(h), s = Math.sin(h);
  return out.set(dx * c - dz * s, y, dx * s + dz * c);
}

const la = new Vector3(), lb = new Vector3();

/**
 * How far along the segment p0→p1 (0..1) it first enters a ship's hull box, grown by `pad` metres, or -1.
 * The box runs from the keel (2 m under the surface) to the top of the superstructure.
 */
export function segShip(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, sx: number, sz: number, h: number, sh: ShipDef, pad = 0): number {
  local(x0, y0, z0, sx, sz, h, la); local(x1, y1, z1, sx, sz, h, lb);
  const lo = [-sh.beam / 2 - pad, -2 - pad, -sh.len / 2 - pad], hi = [sh.beam / 2 + pad, sh.top + pad, sh.len / 2 + pad];
  const a = [la.x, la.y, la.z], d = [lb.x - la.x, lb.y - la.y, lb.z - la.z];
  let t0 = 0, t1 = 1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) { if (a[i] < lo[i] || a[i] > hi[i]) return -1; continue; }
    let u = (lo[i] - a[i]) / d[i], v = (hi[i] - a[i]) / d[i];
    if (u > v) { const w = u; u = v; v = w; }
    if (u > t0) t0 = u;
    if (v < t1) t1 = v;
    if (t0 > t1) return -1;
  }
  return t0;
}

/** Distance from a point to a ship's hull box, metres; 0 inside it. */
export function shipDist(x: number, y: number, z: number, sx: number, sz: number, h: number, sh: ShipDef): number {
  local(x, y, z, sx, sz, h, la);
  const ex = Math.max(0, Math.abs(la.x) - sh.beam / 2), ey = Math.max(0, -2 - la.y, la.y - sh.top), ez = Math.max(0, Math.abs(la.z) - sh.len / 2);
  return Math.hypot(ex, ey, ez);
}

/**
 * Where a shell fired from `pos` along `dir` (a unit vector) comes down, ignoring everything but the
 * sea and the land. Used by the client's fall-of-shot marker and by the AI; the server flies the real shell.
 */
export function shellImpact(pos: Vector3, dir: Vector3, out: Vector3): Vector3 {
  let x = pos.x, y = pos.y, z = pos.z, vy = dir.y * SHELL_SPEED;
  const vx = dir.x * SHELL_SPEED, vz = dir.z * SHELL_SPEED, dt = 0.1;
  for (let i = 0; i < 400; i++) {
    vy -= BOMB_GRAVITY * dt;
    x += vx * dt; y += vy * dt; z += vz * dt;
    const g = Math.max(0, terrainHeight(x, z));
    if (y <= g) { y = g; break; }
  }
  return out.set(x, y, z);
}

/** The elevation, radians, that lands a shell `range` metres away on level ground; the flat one of the two. NaN-free: clamps at the longest throw. */
export function shellElevation(range: number): number {
  return 0.5 * Math.asin(clamp((BOMB_GRAVITY * range) / (SHELL_SPEED * SHELL_SPEED), 0, 1));
}

/** The naval base that serves `team` on the current map (any base when there are no sides), or null where there is no sea. */
export function navalBase(team: number): NavalBase | null {
  const list = MAP.naval;
  return list.find((b) => b.team === team) ?? list[0] ?? null;
}

/** Berth `i` of a base: where a ship is put, clear of the pier and of the berth beside it. */
export function berth(b: NavalBase, i: number, out: { x: number; z: number }): { x: number; z: number } {
  const fx = -Math.sin(b.dir), fz = -Math.cos(b.dir), k = i % 4, side = (k % 2 === 0 ? -1 : 1) * (60 + 95 * Math.floor(k / 2)), ahead = 140;
  out.x = b.x + fx * ahead - fz * side; out.z = b.z + fz * ahead + fx * side;
  return out;
}

/** The base whose zone covers this point, or null. */
export function navalAt(x: number, z: number): NavalBase | null {
  for (const b of MAP.naval) if (Math.hypot(x - b.x, z - b.z) < NAVAL_RADIUS) return b;
  return null;
}

/** A base serves its own side; where there are no sides (Practice) every base is open. */
export const navalOpen = (mode: string, team: number, b: NavalBase): boolean => (mode !== 'tdm' && mode !== 'gw') || b.team === team;
