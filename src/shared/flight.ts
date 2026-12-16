/**
 * Arcade flight model. The exact same step runs on the server (authoritative) and on the
 * client (prediction), so it must stay deterministic: no randomness, no wall-clock time.
 */
import { Quaternion, Vector3 } from 'three';
import type { AircraftDef } from './aircraft.ts';
import { AIRFIELDS, MAP_CEILING, type Airfield } from './map.ts';
import { clamp } from './math.ts';

export const GRAVITY = 9.81;

export interface FlightState {
  pos: Vector3;
  quat: Quaternion;
  vel: Vector3;
  /** Angular velocity in aircraft space: x = pitch, y = yaw, z = roll (rad/s). */
  ang: Vector3;
  /** Actual engine output 0..1; spools towards the commanded throttle. */
  throttle: number;
}

export interface FlightInput {
  /** +1 = nose up. */
  pitch: number;
  /** +1 = nose right. */
  yaw: number;
  /** +1 = right wing down. */
  roll: number;
  throttle: number;
  brake: boolean;
}

export function createFlightState(): FlightState {
  return { pos: new Vector3(), quat: new Quaternion(), vel: new Vector3(), ang: new Vector3(), throttle: 0.8 };
}

export function copyFlightState(dst: FlightState, src: FlightState): FlightState {
  dst.pos.copy(src.pos);
  dst.quat.copy(src.quat);
  dst.vel.copy(src.vel);
  dst.ang.copy(src.ang);
  dst.throttle = src.throttle;
  return dst;
}

const fwd = new Vector3();
const dir = new Vector3();
const rate = new Vector3();
const axis = new Vector3();
const dq = new Quaternion();
const ident = new Quaternion();
const DOWN = new Vector3(0, -1, 0);

export function stepFlight(s: FlightState, inp: FlightInput, def: AircraftDef, dt: number): void {
  s.throttle += clamp(clamp(inp.throttle, 0, 1) - s.throttle, -0.9 * dt, 0.9 * dt);

  const speed = s.vel.length();
  // Controls go soft near the stall and pitch is G-limited at high speed.
  const authority = clamp((speed - def.minSpeed * 0.5) / def.minSpeed, 0.2, 1);
  const pitchMax = Math.min(def.pitchRate, (def.gLimit * GRAVITY) / Math.max(speed, 1));
  rate.set(
    clamp(inp.pitch, -1, 1) * pitchMax * authority,
    -clamp(inp.yaw, -1, 1) * def.yawRate * authority,
    -clamp(inp.roll, -1, 1) * def.rollRate * authority,
  );
  // Rotational inertia: rates ease towards the command instead of snapping.
  s.ang.lerp(rate, 1 - Math.exp(-def.response * dt));

  const angle = s.ang.length() * dt;
  if (angle > 1e-7) {
    axis.copy(s.ang).normalize();
    s.quat.multiply(dq.setFromAxisAngle(axis, angle));
  }

  fwd.set(0, 0, -1).applyQuaternion(s.quat);

  // Stall: below minimum speed the nose falls towards the flight path and the ground.
  const stall = clamp(1 - speed / def.minSpeed, 0, 1);
  if (stall > 0) {
    dir.copy(s.vel).addScaledVector(DOWN, def.minSpeed).normalize();
    dq.setFromUnitVectors(fwd, dir);
    s.quat.premultiply(ident.identity().slerp(dq, clamp(stall * 2 * dt, 0, 1)));
    fwd.set(0, 0, -1).applyQuaternion(s.quat);
  }
  s.quat.normalize();

  const thin = s.pos.y > MAP_CEILING ? clamp(1 - (s.pos.y - MAP_CEILING) / 500, 0, 1) : 1;
  const thrust = def.accel * s.throttle * thin;
  const drag = ((def.accel * speed * speed) / (def.maxSpeed * def.maxSpeed)) * (inp.brake ? 2.6 : 1);
  // Hard turns bleed energy.
  const turnDrag = (Math.abs(s.ang.x) / def.pitchRate) * speed * 0.13 * def.turnDrag;
  const newSpeed = clamp(speed + (thrust - drag - turnDrag - GRAVITY * fwd.y) * dt, 0, def.maxSpeed * 1.5);

  // Lift pulls the velocity vector onto the nose; the wing "grips" less when slow.
  if (speed > 0.5) dir.copy(s.vel).divideScalar(speed);
  else dir.copy(fwd);
  dir.lerp(fwd, 1 - Math.exp(-5 * authority * dt)).normalize();
  s.vel.copy(dir).multiplyScalar(newSpeed);
  s.vel.y -= GRAVITY * clamp(1 - speed / (def.minSpeed * 1.2), 0, 1) * dt;

  s.pos.addScaledVector(s.vel, dt);
}

/** Height of the aircraft's centre above the runway when it stands on its wheels. */
export const GEAR_HEIGHT = 3;
/** Sink rate (m/s) above which a touchdown is a crash. */
export const TOUCHDOWN_SINK = 14;

/** The runway (with a strip of grass either side) under this point, or null. */
export function runwayAt(x: number, z: number): Airfield | null {
  for (const a of AIRFIELDS) if (Math.abs(x - a.x) < a.width / 2 + 25 && Math.abs(z - a.z) < a.length / 2 + 30) return a;
  return null;
}

const level = new Quaternion();
const upv = new Vector3();
const Y = new Vector3(0, 1, 0);

/**
 * Landing gear. Call after stepFlight: an aircraft that meets a runway gently, the right way up,
 * rolls along it instead of crashing, settles level, and slows to a stop with the throttle closed.
 * Returns true while the aircraft is on its wheels. Deterministic, like the flight step.
 */
export function runwayRoll(s: FlightState, dt: number): boolean {
  const a = runwayAt(s.pos.x, s.pos.z);
  if (!a) return false;
  const floor = a.elev + GEAR_HEIGHT;
  if (s.pos.y > floor || s.vel.y < -TOUCHDOWN_SINK) return false;
  if (upv.copy(Y).applyQuaternion(s.quat).y < 0.8) return false;
  s.pos.y = floor;
  if (s.vel.y < 0) s.vel.y = 0;
  // Settle onto the wheels: wings level, nose on the horizon (firmly if it points into the ground).
  fwd.set(0, 0, -1).applyQuaternion(s.quat);
  const nose = fwd.y;
  fwd.y = 0;
  if (fwd.lengthSq() > 1e-6) {
    level.setFromAxisAngle(Y, Math.atan2(-fwd.x, -fwd.z));
    s.quat.slerp(level, clamp((nose < 0 ? 15 : 1.2) * dt, 0, 1));
  }
  // Wheel brakes once the throttle is closed.
  if (s.throttle < 0.2) {
    const v = Math.hypot(s.vel.x, s.vel.z);
    if (v > 0) { const k = Math.max(0, v - 14 * dt) / v; s.vel.x *= k; s.vel.z *= k; }
  }
  return true;
}

const inv = new Quaternion();
const local = new Vector3();
const right = new Vector3();

/**
 * Fly-by-wire helper: fills `out` with the stick inputs that turn the aircraft towards a world
 * direction (bank into the turn, pull, then level the wings). Used by mouse-aim and practice drones.
 */
export function steerToward(s: FlightState, aim: Vector3, out: FlightInput, sensitivity = 4): void {
  local.copy(aim).applyQuaternion(inv.copy(s.quat).invert());
  let lx = local.x, ly = local.y;
  if (local.z > -0.2) {
    // Target beside or behind us: command a full-deflection turn towards it.
    const lat = Math.hypot(lx, ly);
    if (lat < 1e-3) { lx = 0; ly = 1; } else { lx /= lat; ly /= lat; }
  }
  const off = Math.acos(clamp(-local.z, -1, 1));
  out.yaw = clamp(lx * sensitivity, -1, 1);
  out.pitch = clamp(ly * sensitivity, -1, 1);
  const bank = clamp(lx * sensitivity, -1, 1);
  right.set(1, 0, 0).applyQuaternion(s.quat);
  const level = clamp(right.y * 2, -1, 1);
  const w = clamp(off / 0.2, 0, 1);
  out.roll = level + (bank - level) * w;
}
