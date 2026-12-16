import { Quaternion, Vector3 } from 'three';

interface Sample { t: number; pos: Vector3; quat: Quaternion; vel: Vector3 }

const SIZE = 12;
/** How long to keep coasting on the last known velocity when snapshots stop arriving, ms. */
const MAX_EXTRAPOLATE = 250;

/**
 * Snapshot interpolation buffer for one remote object. Remote aircraft are drawn slightly in the
 * past, blended between the two server snapshots that bracket the render time, which hides the
 * 15 Hz update rate and network jitter.
 */
export class Track {
  private buf: Sample[] = Array.from({ length: SIZE }, () => ({ t: 0, pos: new Vector3(), quat: new Quaternion(), vel: new Vector3() }));
  private n = 0;
  private head = 0; // index of the newest sample

  clear(): void {
    this.n = 0;
  }

  push(t: number, x: number, y: number, z: number, qx: number, qy: number, qz: number, qw: number, vx: number, vy: number, vz: number): void {
    this.head = (this.head + 1) % SIZE;
    const s = this.buf[this.head];
    s.t = t;
    s.pos.set(x, y, z);
    s.quat.set(qx, qy, qz, qw).normalize();
    s.vel.set(vx, vy, vz);
    if (this.n < SIZE) this.n++;
  }

  /** Writes the state at server time `t`; returns false if nothing is known yet. */
  sample(t: number, pos: Vector3, quat: Quaternion, vel: Vector3): boolean {
    if (this.n === 0) return false;
    let newer = this.buf[this.head];
    if (t >= newer.t || this.n === 1) {
      const ahead = Math.min(Math.max(t - newer.t, 0), MAX_EXTRAPOLATE) / 1000;
      pos.copy(newer.pos).addScaledVector(newer.vel, ahead);
      quat.copy(newer.quat);
      vel.copy(newer.vel);
      return true;
    }
    for (let i = 1; i < this.n; i++) {
      const older = this.buf[(this.head - i + SIZE) % SIZE];
      if (t >= older.t) {
        const k = (t - older.t) / Math.max(newer.t - older.t, 1);
        pos.lerpVectors(older.pos, newer.pos, k);
        quat.slerpQuaternions(older.quat, newer.quat, k);
        vel.lerpVectors(older.vel, newer.vel, k);
        return true;
      }
      newer = older;
    }
    pos.copy(newer.pos);
    quat.copy(newer.quat);
    vel.copy(newer.vel);
    return true;
  }
}
