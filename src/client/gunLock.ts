/**
 * Gun Lock Assist. Hold an enemy near the crosshair for a few seconds and the aircraft eases its own
 * nose toward the point the guns must be aimed at (the green lead box) for a short while. It is a
 * steering aid and nothing more: it only ever produces ordinary stick inputs, capped well below what
 * the aircraft can do, and a target that turns hard simply flies out of it. The rounds themselves are
 * not guided while it steers. How far away a lock may be taken is an upgrade bought per aircraft, so
 * the client reports each lock and the room checks its distance against what was bought.
 */
import { Quaternion, Vector3 } from 'three';
import { GUN_LOCK_CONE, GUN_LOCK_RANGES, GUN_LOCK_TIME, GUN_LOCK_TRACK, GUN_LOCK_TRACK_CONE } from '../shared/aircraft.ts';
import { steerToward, type FlightInput, type FlightState } from '../shared/flight.ts';
import { clamp } from '../shared/math.ts';
import type { KeyCommand } from './flyByWire.ts';

export const GUN_LOCK = {
  /**
   * To acquire: the enemy within this angle of the nose (rad, 10 degrees) and in range, for this long (s) without a break.
   * `range` is the stock range in metres; an aircraft's own comes from its Gun Lock Range upgrade (`gunLockRange`).
   */
  cone: GUN_LOCK_CONE, range: GUN_LOCK_RANGES[0], time: GUN_LOCK_TIME,
  /** Once locked the target may wander this far before the lock is lost. */
  trackCone: GUN_LOCK_TRACK_CONE, trackRange: GUN_LOCK_RANGES[0] * GUN_LOCK_TRACK,
  /** Longest a lock steers, and the rest before another can be started (s). */
  hold: 8, cooldown: 4,
  /** Share of the aircraft's turning authority the assist may use. */
  authority: 0.65,
  /** Proportional gain: stick per radian of aiming error. */
  gain: 5,
  /** A steering key held past this (eased 0..1), or a pointer moved this far (half-screens), takes the aircraft back. */
  overrideKey: 0.6, overridePointer: 0.25,
  /** Metres of clear air ahead below which the assist will not lower the nose, and below which it lets go. */
  floorSoft: 140, floorHard: 60,
} as const;

export type GunLockPhase = 'idle' | 'acquiring' | 'locked' | 'cooldown';
export interface GunLockState {
  phase: GunLockPhase;
  /** The aircraft being acquired or tracked, or -1. */
  id: number;
  /** Acquiring: seconds held so far. Locked: seconds of steering left. Cooldown: seconds until ready. */
  t: number;
}
export const newGunLock = (): GunLockState => ({ phase: 'idle', id: -1, t: 0 });

export interface GunLockInput {
  /** The setting is on and the pilot is flying. */
  on: boolean;
  /** The enemy nearest the crosshair that may be acquired (in the cone, in range, not spawn-protected), or -1. */
  best: number;
  /** The current target is still inside its limits (the acquisition cone while acquiring, the wider tracking cone once locked). */
  held: boolean;
  /** The enemy the pilot picked with the target key, if it may be acquired; else -1. */
  chosen: number;
  /** Terrain stands between the guns and the aim point. */
  blocked: boolean;
  /**
   * The aim-assist box (the original green lead box, under aim assist's own setting, range and choice of target) is on
   * the screen and on this enemy: the current target, or in `idle` the one that would be taken. The five seconds only
   * start, and only run, while it is. The gun lock's own ring does not count.
   */
  box: boolean;
  /** The pilot is steering hard by hand. */
  manual: boolean;
  /** The cancel key was pressed. */
  cancel: boolean;
  /** The ground is too close for the assist to go on steering. */
  ground: boolean;
  /** The room refused the lock: too far for the range this aircraft has bought, or otherwise not allowed. */
  denied?: boolean;
}

/** What happened this step: nothing, a lock gained, or why one ended. */
export type GunLockEvent = '' | 'locked' | 'time' | 'lost' | 'terrain' | 'manual' | 'cancel' | 'ground' | 'switch' | 'range';

export function stepGunLock(s: GunLockState, dt: number, i: GunLockInput): GunLockEvent {
  const rest = (why: GunLockEvent): GunLockEvent => { s.phase = 'cooldown'; s.id = -1; s.t = GUN_LOCK.cooldown; return why; };
  if (!i.on) { s.phase = 'idle'; s.id = -1; s.t = 0; return ''; }
  switch (s.phase) {
    case 'cooldown':
      if ((s.t -= dt) <= 0) { s.phase = 'idle'; s.t = 0; }
      return '';
    case 'idle':
      if (i.best >= 0 && !i.blocked && i.box) { s.phase = 'acquiring'; s.id = i.chosen >= 0 ? i.chosen : i.best; s.t = 0; }
      return '';
    case 'acquiring':
      if (i.cancel) return rest('cancel');
      // The pilot's own choice of target wins; otherwise the one being acquired is kept while it stays in the cone,
      // however close another enemy passes to the crosshair.
      if (i.chosen >= 0 && i.chosen !== s.id) { s.id = i.chosen; s.t = 0; return ''; }
      if (!i.held || i.blocked || !i.box) { s.phase = 'idle'; s.id = -1; s.t = 0; return ''; }
      if ((s.t += dt) >= GUN_LOCK.time) { s.phase = 'locked'; s.t = GUN_LOCK.hold; return 'locked'; }
      return '';
    case 'locked':
      if (i.cancel) return rest('cancel');
      if (i.manual) return rest('manual');
      if (i.denied) return rest('range');
      if (!i.held) return rest('lost');
      if (i.blocked) return rest('terrain');
      if (i.ground) return rest('ground');
      if (i.chosen >= 0 && i.chosen !== s.id) return rest('switch');
      if ((s.t -= dt) <= 0) return rest('time');
      return '';
  }
}

/** Words for the HUD when a lock ends. */
export const GUN_LOCK_END: Record<Exclude<GunLockEvent, '' | 'locked'>, string> = {
  time: 'Gun lock timed out', lost: 'Gun lock lost · target escaped', terrain: 'Gun lock lost · terrain in the way', manual: 'Gun lock released · you have control',
  cancel: 'Gun lock cancelled', ground: 'Gun lock released · too low', switch: 'Gun lock released · new target',
  range: 'Gun lock released · not confirmed by the server',
};

const f = new Vector3(), l = new Vector3(), u = new Vector3(), inv = new Quaternion();
const stick: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 0, brake: false };
const wrap = (a: number): number => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

/** What the pilot allows the assist to do with the nose. */
export interface GunLockLimits {
  /** The pilot is in a dive of their own: the assist leaves the dive angle alone and helps with the turn only. */
  dive: boolean;
  /** Low: the assist may not lower the nose. */
  noDown: boolean;
}

/**
 * Keyboard flight: adds the assist to the pilot's own turn and climb commands, so it flies through the same
 * coordinated turn, automatic bank and stabilisation as the pilot does, and whatever the pilot presses still counts.
 * `lead` is the aim point relative to the aircraft (world axes). Returns true when it has moved the pitch command.
 */
export function gunLockKeys(s: FlightState, lead: Vector3, cmd: KeyCommand, lim: GunLockLimits): boolean {
  const A = GUN_LOCK.authority, len = lead.length();
  if (len < 1) return false;
  f.set(0, 0, -1).applyQuaternion(s.quat);
  const turn = clamp(wrap(Math.atan2(lead.x, -lead.z) - Math.atan2(f.x, -f.z)) * GUN_LOCK.gain, -A, A);
  let pitch = clamp((Math.asin(clamp(lead.y / len, -1, 1)) - Math.asin(clamp(f.y, -1, 1))) * GUN_LOCK.gain, -A, A);
  if (lim.dive) pitch = 0;
  else if (lim.noDown) pitch = Math.max(pitch, 0);
  cmd.turn = clamp(cmd.turn + turn, -1, 1);
  if (pitch === 0) return false;
  cmd.pitch = clamp(cmd.pitch + pitch, -1, 1);
  return true;
}

/**
 * Pointer, mouse-aim and mouse-stick flight: the stick that turns the aircraft toward the aim point, at the
 * assist's share of authority, in place of the pointer's own steering (`out` holds the pilot's on entry).
 */
export function gunLockStick(s: FlightState, lead: Vector3, out: FlightInput, lim: GunLockLimits): void {
  const A = GUN_LOCK.authority;
  if (lead.lengthSq() < 1) return;
  steerToward(s, l.copy(lead).normalize(), stick, GUN_LOCK.gain);
  let pitch = clamp(stick.pitch, -A, A);
  if (lim.dive) pitch = out.pitch; // the dive stays the pilot's
  else if (lim.noDown) {
    // Lowering the nose is a push when upright and a pull when on its back.
    u.set(0, 1, 0).applyQuaternion(s.quat);
    l.copy(lead).applyQuaternion(inv.copy(s.quat).invert());
    if (l.y * u.y < 0) pitch = 0;
  }
  out.pitch = pitch;
  out.yaw = clamp(stick.yaw, -A, A);
  out.roll = clamp(stick.roll, -A, A);
}

/** Clear air under the next few seconds of flight: 0 = plenty, 1 = do not lower the nose, 2 = let go of the aircraft. */
export function groundGuard(clear: number): 0 | 1 | 2 {
  return clear < GUN_LOCK.floorHard ? 2 : clear < GUN_LOCK.floorSoft ? 1 : 0;
}
