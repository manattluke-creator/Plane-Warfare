/**
 * Keyboard flight assist. The pilot asks for a turn, a climb or a roll; this works out the stick
 * inputs that deliver it. A turn is flown as a level, coordinated turn: the aircraft banks by
 * itself, holds the nose where the pilot left it, and rolls level again on release.
 * A dive is the pilot's business: the nose is held wherever it was left, however steep, until the
 * pilot moves it or presses the level key. It only produces ordinary pitch/yaw/roll inputs, so the
 * server needs no special support.
 */
import { Quaternion, Vector3 } from 'three';
import type { AircraftDef } from '../shared/aircraft.ts';
import { GRAVITY, type FlightInput, type FlightState } from '../shared/flight.ts';
import { clamp } from '../shared/math.ts';

export interface KeyCommand {
  /** +1 climb, -1 dive. */
  pitch: number;
  /** +1 turn right. */
  turn: number;
  /** +1 roll right (manual). */
  roll: number;
  /** Roll the wings level whenever no turn or roll is commanded. */
  levelWings: boolean;
  /** Nose angle above the horizon (radians) to hold while no pitch key is down. */
  holdPitch: number;
}

const MAX_BANK = 1.2; // ~69 degrees
const f = new Vector3(), r = new Vector3(), u = new Vector3(), h = new Vector3(), w = new Vector3(), inv = new Quaternion();

export function keyboardControls(s: FlightState, def: AircraftDef, cmd: KeyCommand, out: FlightInput): void {
  f.set(0, 0, -1).applyQuaternion(s.quat);
  r.set(1, 0, 0).applyQuaternion(s.quat);
  u.set(0, 1, 0).applyQuaternion(s.quat);
  const speed = s.vel.length();
  const pitchMax = Math.min(def.pitchRate, (def.gLimit * GRAVITY) / Math.max(speed, 1));
  const steep = Math.abs(f.y) > 0.92;
  // Positive = right wing down.
  const bank = Math.atan2(-r.y, u.y);

  // Hands off the pitch keys, the assist holds the nose where the pilot left it (through turns as well).
  const hold = clamp((cmd.holdPitch - Math.asin(clamp(f.y, -1, 1))) * 2.4, -1, 1);
  const pitch = cmd.pitch !== 0 ? cmd.pitch : hold;

  // On its back with a pitch key down, the pilot is pulling through (or pushing out): the same plain stick, and the
  // wings are not rolled level until the key is let go.
  const over = u.y < 0 && cmd.pitch !== 0;
  if (steep || cmd.roll !== 0 || over) {
    // Pointing nearly straight up or down there is no horizon to hold, and a pilot rolling the aircraft by hand is
    // flying a manoeuvre of their own (rolling over and pulling down into a dive): plain stick control, so the pitch
    // keys pull and push as the aircraft sits and nothing drags the nose back towards the horizon.
    out.pitch = cmd.pitch; out.yaw = cmd.turn; out.roll = cmd.roll;
    if (steep && cmd.roll === 0 && cmd.pitch === 0) {
      // Holding a steep dive or climb: whichever of elevator and rudder moves the nose up and down as the aircraft
      // is rolled does the holding, so an aircraft on its side or its back is not pushed through the vertical.
      const n = Math.hypot(u.y, r.y) || 1;
      out.pitch = clamp((hold * u.y) / n, -1, 1);
      out.yaw = clamp(cmd.turn + (hold * r.y) / n, -1, 1);
    }
    return;
  }
  // Wanted rotation in world space: heading change about the vertical, pitch about the level wing axis.
  h.set(-f.z, 0, f.x).normalize(); // horizontal axis pointing right of the nose
  // The turn must fit inside both the pitch and the (much weaker) rudder authority, or the nose would wander off the horizon.
  const sb = Math.abs(Math.sin(bank)), cb = Math.abs(Math.cos(bank));
  const turnRate = Math.min((pitchMax * 0.95) / Math.max(sb, 0.2), (def.yawRate * 0.95) / Math.max(cb, 0.05));
  w.set(0, -cmd.turn * turnRate, 0).addScaledVector(h, pitch * pitchMax * (cmd.turn !== 0 ? 0.5 : 1));
  w.applyQuaternion(inv.copy(s.quat).invert());
  out.pitch = clamp(w.x / pitchMax, -1, 1);
  out.yaw = clamp(-w.y / def.yawRate, -1, 1);

  // s.ang.z is the current roll rate (negative = rolling right); it damps the bank controller.
  const settle = s.ang.z * 0.45;
  if (cmd.roll !== 0) out.roll = cmd.roll;
  else if (cmd.turn !== 0) out.roll = clamp((cmd.turn * MAX_BANK - bank) * 2.6 + settle, -1, 1);
  else if (cmd.levelWings) out.roll = clamp(-bank * 2.6 + settle, -1, 1);
  else out.roll = 0;
}

/** Nose angle (radians, negative = down) below which a dive flown with the pitch keys is kept in the pointer and mouse modes. */
export const DIVE_KEEP = -0.17;

/** Pointer and mouse-aim flight: a dive the pilot pushed into with the pitch keys, kept until they take it back. */
export interface DiveHold { on: boolean; pitch: number; ref: number }

/**
 * Pointer flight steers to where the pointer is, so on its own it would pull the nose back up the moment a
 * pitch key is released. While a pitch key is down the nose is the pilot's; if it is left pointing down, the
 * dive is kept until the pointer is moved up or down (`pointer`, -1..1), a pitch key is used again or the
 * level key is pressed. Returns the nose angle to hold, or null when the pointer has the aircraft.
 */
export function diveHold(h: DiveHold, keyPitch: number, nose: number, pointer: number, level: boolean): number | null {
  if (level) h.on = false;
  else if (keyPitch !== 0) { h.on = nose < DIVE_KEEP; h.pitch = nose; h.ref = pointer; }
  else if (h.on && Math.abs(pointer - h.ref) > 0.1) h.on = false;
  return h.on ? h.pitch : null;
}
