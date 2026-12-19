/**
 * All transient visuals come from fixed-size pools drawn with instancing: one draw call for
 * tracers, one for glowing particles, one for smoke/debris. Nothing is allocated during play.
 */
import {
  AdditiveBlending, BoxGeometry, CircleGeometry, Color, CylinderGeometry, Group, IcosahedronGeometry, InstancedMesh, Matrix4, MeshBasicMaterial, Quaternion, Vector3,
} from 'three';
import { BOMB_GRAVITY, FLARE_LIFE, stepFlare } from '../../shared/weapons.ts';
import { terrainHeight } from '../../shared/map.ts';
import { TRAILS } from '../../shared/ranks.ts';

const MAX_BOMBS = 48;
/** Crash sites that can burn at once, and scorch marks that can lie on the ground at once; the oldest gives way. */
const MAX_FIRES = 6, MAX_SCORCH = 8;
/** Seconds a scorch mark stays before it has faded away. */
const SCORCH_LIFE = 45;
const UP = new Vector3(0, 1, 0);
/** Burning fragments thrown out when an aircraft is destroyed. */
export const MAX_WRECKS = 12;
/** Flares burning at once; more than this are simply not drawn. */
export const MAX_FLARES = 16;
const flareStep = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
const WRECK_GRAVITY = 26;
const BACK = new Vector3(0, 0, 1);
const STRIDE = 16; // x y z vx vy vz life maxLife size0 size1 r0 g0 b0 r1 g1 b1

class ParticlePool {
  readonly mesh: InstancedMesh;
  private data: Float32Array;
  private n = 0;
  private max: number;
  private gravity: number;
  private drag: number;

  constructor(max: number, additive: boolean, gravity: number, drag: number) {
    this.max = max; this.gravity = gravity; this.drag = drag;
    this.data = new Float32Array(max * STRIDE);
    const mat = additive
      ? new MeshBasicMaterial({ transparent: true, blending: AdditiveBlending, depthWrite: false, fog: false })
      : new MeshBasicMaterial();
    this.mesh = new InstancedMesh(new IcosahedronGeometry(0.6, 0), mat, max);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.setColorAt(0, new Color(1, 1, 1)); // allocates the per-instance colour buffer
  }

  spawn(p: Vector3, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, c0: Color, c1: Color): void {
    // When full, overwrite a random live particle rather than growing.
    const i = (this.n < this.max ? this.n++ : Math.floor(Math.random() * this.max)) * STRIDE;
    const d = this.data;
    d[i] = p.x; d[i + 1] = p.y; d[i + 2] = p.z; d[i + 3] = vx; d[i + 4] = vy; d[i + 5] = vz;
    d[i + 6] = life; d[i + 7] = life; d[i + 8] = s0; d[i + 9] = s1;
    d[i + 10] = c0.r; d[i + 11] = c0.g; d[i + 12] = c0.b; d[i + 13] = c1.r; d[i + 14] = c1.g; d[i + 15] = c1.b;
  }

  update(dt: number): void {
    const d = this.data, m = this.mesh.instanceMatrix.array, col = this.mesh.instanceColor!.array;
    const keep = Math.exp(-this.drag * dt);
    for (let k = 0; k < this.n; k++) {
      let i = k * STRIDE;
      if ((d[i + 6] -= dt) <= 0) {
        // Swap the last live particle into this slot and re-process it.
        this.n--;
        if (k === this.n) break;
        d.copyWithin(i, this.n * STRIDE, (this.n + 1) * STRIDE);
        k--;
        continue;
      }
      d[i + 3] *= keep; d[i + 4] = d[i + 4] * keep - this.gravity * dt; d[i + 5] *= keep;
      d[i] += d[i + 3] * dt; d[i + 1] += d[i + 4] * dt; d[i + 2] += d[i + 5] * dt;
      const t = 1 - d[i + 6] / d[i + 7];
      // Grow from size0 to size1, then shrink to nothing in the last 30% so particles fade without transparency.
      const s = (d[i + 8] + (d[i + 9] - d[i + 8]) * t) * Math.min(1, (1 - t) / 0.3);
      const o = k * 16;
      m[o] = s; m[o + 1] = 0; m[o + 2] = 0; m[o + 3] = 0;
      m[o + 4] = 0; m[o + 5] = s; m[o + 6] = 0; m[o + 7] = 0;
      m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = s; m[o + 11] = 0;
      m[o + 12] = d[i]; m[o + 13] = d[i + 1]; m[o + 14] = d[i + 2]; m[o + 15] = 1;
      i += 10;
      const c = k * 3;
      col[c] = d[i] + (d[i + 3] - d[i]) * t; col[c + 1] = d[i + 1] + (d[i + 4] - d[i + 1]) * t; col[c + 2] = d[i + 2] + (d[i + 5] - d[i + 2]) * t;
    }
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}

const FIRE_A = new Color(1, 0.82, 0.35), FIRE_B = new Color(0.75, 0.16, 0.02);
const FLASH = new Color(1, 0.95, 0.75), SPARK = new Color(1, 0.8, 0.3);
const SMOKE_DARK = new Color(0.1, 0.1, 0.11), SMOKE_MID = new Color(0.32, 0.32, 0.34), SMOKE_LIGHT = new Color(0.78, 0.8, 0.83);
const DEBRIS = new Color(0.12, 0.12, 0.13);
const FOAM_A = new Color(0.93, 0.97, 0.98), FOAM_B = new Color(0.62, 0.8, 0.86);
const FLARE = new Color(1, 0.62, 0.3);
// Festive looks, by an aircraft's `fx`: 1 = Santa's sleigh, 2 = the green one.
const SNOWBALL = [new Color(1, 1, 1), new Color(1, 1, 1), new Color(0.55, 1, 0.66)];
const FEST_SMOKE = [[], [new Color(0.86, 0.12, 0.14), new Color(0.97, 0.97, 0.97)], [new Color(0.2, 0.66, 0.22), new Color(0.04, 0.05, 0.04)]];
const WRAP = [[], [new Color(0.84, 0.16, 0.18), new Color(1, 0.8, 0.25), new Color(0.96, 0.96, 0.96), new Color(0.84, 0.16, 0.18)], [new Color(0.22, 0.66, 0.2), new Color(0.56, 0.24, 0.72), new Color(0.56, 0.24, 0.72), new Color(0.22, 0.66, 0.2)]];
const THIEF = [new Color(0.35, 1, 0.4), new Color(0.72, 0.35, 1), new Color(0.2, 0.75, 0.25)];
const HEAL = [new Color(1, 0.22, 0.2), new Color(1, 1, 1)];
const TUMBLE = new Vector3(0.83, 0.5, 0.25).normalize();
const TINSEL = [new Color(1, 0.84, 0.35), new Color(1, 0.3, 0.25), new Color(0.4, 1, 0.5), new Color(1, 1, 1)];
const rand = (a: number): number => (Math.random() - 0.5) * 2 * a;

const TRACERS = 360;
const TRACER_LEN = 14;

const TRAIL_COLOURS = TRAILS.map((t) => (t.colors ? [new Color(t.colors[0]), new Color(t.colors[1])] : null));

export class Effects {
  readonly group = new Group();
  private glow: ParticlePool;
  private smoke: ParticlePool;
  private tracers: InstancedMesh;
  private tr = new Float32Array(TRACERS * 8); // x y z vx vy vz life kind (0 = tracer, else a snowball of that look)
  private balls: InstancedMesh;
  private gifts: InstancedMesh;
  private alt = 0; private clock = 0;
  private trN = 0;
  private budget: number;
  private v = new Vector3();
  // Falling bombs: a fixed pool flown locally from the server's release event.
  private bombMesh: InstancedMesh;
  private bombs = new Float32Array(MAX_BOMBS * 8); // x y z vx vy vz id kind (0 = bomb, else a present of that look)
  private bombN = 0;
  private wrecks = new Float32Array(MAX_WRECKS * 8); // x y z vx vy vz life emitTimer
  private wreckN = 0;
  private flares = new Float32Array(MAX_FLARES * 8); // x y z vx vy vz life emitTimer
  private flareN = 0;
  private fires = new Float32Array(MAX_FIRES * 6); // x y z life emitTimer size
  private fireN = 0;
  private scorchMesh: InstancedMesh;
  private scorch = new Float32Array(MAX_SCORCH * 8); // x y z radius life nx ny nz
  private scorchN = 0;
  private m4 = new Matrix4(); private q4 = new Quaternion(); private one = new Vector3(1, 1, 1); private s3 = new Vector3();

  /** `budget` scales particle counts with the graphics setting. */
  constructor(budget: number) {
    this.budget = budget;
    this.glow = new ParticlePool(Math.round(260 * budget), true, 0, 1.5);
    this.smoke = new ParticlePool(Math.round(420 * budget), false, 2.5, 0.8);
    this.tracers = new InstancedMesh(
      new BoxGeometry(0.16, 0.16, 1),
      new MeshBasicMaterial({ color: 0xffd27a, transparent: true, blending: AdditiveBlending, depthWrite: false, fog: false }),
      TRACERS,
    );
    this.tracers.frustumCulled = false;
    this.tracers.count = 0;
    const bombGeo = new CylinderGeometry(0.55, 0.3, 3.2, 6);
    bombGeo.rotateX(Math.PI / 2);
    this.bombMesh = new InstancedMesh(bombGeo, new MeshBasicMaterial({ color: 0x2c3136 }), MAX_BOMBS);
    this.bombMesh.frustumCulled = false;
    this.bombMesh.count = 0;
    // Snowballs and presents: the sleighs' rounds and bombs. Looks only; nothing is drawn until one is in the air.
    this.balls = new InstancedMesh(new IcosahedronGeometry(1, 0), new MeshBasicMaterial({ color: 0xffffff, fog: false }), TRACERS);
    this.gifts = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ color: 0xffffff }), MAX_BOMBS * 3);
    for (const m of [this.balls, this.gifts]) { m.frustumCulled = false; m.count = 0; m.visible = false; m.setColorAt(0, SNOWBALL[0]); }
    // Scorch marks: flat dark discs laid on the ground where an aircraft came down.
    const disc = new CircleGeometry(1, 14);
    disc.rotateX(-Math.PI / 2);
    this.scorchMesh = new InstancedMesh(disc, new MeshBasicMaterial({ color: 0x0d0c0b, transparent: true, opacity: 0.62, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), MAX_SCORCH);
    this.scorchMesh.frustumCulled = false;
    this.scorchMesh.count = 0;
    this.group.add(this.smoke.mesh, this.glow.mesh, this.tracers, this.bombMesh, this.balls, this.gifts, this.scorchMesh);
  }

  /** A bullet streak; purely cosmetic (hits are decided by the server). */
  tracer(p: Vector3, vel: Vector3, life: number, kind = 0): void {
    const i = (this.trN < TRACERS ? this.trN++ : Math.floor(Math.random() * TRACERS)) * 8;
    const t = this.tr;
    t[i] = p.x; t[i + 1] = p.y; t[i + 2] = p.z; t[i + 3] = vel.x; t[i + 4] = vel.y; t[i + 5] = vel.z; t[i + 6] = life; t[i + 7] = kind;
  }

  muzzle(p: Vector3, vel: Vector3): void {
    this.glow.spawn(p, vel.x, vel.y, vel.z, 0.06, 0.9, 0.3, FLASH, FIRE_A);
  }

  spark(p: Vector3): void {
    for (let i = 0; i < Math.ceil(3 * this.budget); i++) this.glow.spawn(p, rand(30), rand(30), rand(30), 0.25, 0.7, 0.1, SPARK, FIRE_B);
  }

  explosion(p: Vector3, size: number): void {
    const n = this.budget;
    this.glow.spawn(p, 0, 0, 0, 0.18, 10 * size, 22 * size, FLASH, FIRE_A);
    for (let i = 0; i < Math.ceil(10 * n); i++) this.glow.spawn(p, rand(26 * size), rand(26 * size), rand(26 * size), 0.5 + Math.random() * 0.5, 3 * size, 8 * size, FIRE_A, FIRE_B);
    for (let i = 0; i < Math.ceil(8 * n); i++) this.smoke.spawn(p, rand(12 * size), 4 + rand(8), rand(12 * size), 1.8 + Math.random() * 1.6, 4 * size, 13 * size, SMOKE_DARK, SMOKE_MID);
    for (let i = 0; i < Math.ceil(7 * n * size); i++) this.smoke.spawn(p, rand(45), rand(45) + 10, rand(45), 1.2 + Math.random(), 0.7, 0.5, DEBRIS, DEBRIS);
  }

  /** Seconds between damage puffs for a damage stage (1 light, 2 moderate, 3 critical); sparser on low graphics. */
  damageInterval(stage: number): number {
    return [0, 0.34, 0.12, 0.055][stage] / Math.min(1.3, Math.max(0.55, this.budget));
  }

  /**
   * One puff from a damaged aircraft at `p`: light = a thin pale wisp, moderate = grey smoke,
   * critical = thick dark smoke with flame and the odd shower of sparks.
   */
  damageTrail(p: Vector3, stage: number, kind = 0): void {
    if (stage <= 0) return;
    if (kind) {
      // A sleigh smokes in two colours, turn and turn about.
      const c = FEST_SMOKE[kind][(this.alt ^= 1)], crit = stage >= 3, k = stage === 1 ? 0.6 : crit ? 1.6 : 1.1;
      this.smoke.spawn(p, rand(2), 1 + rand(1), rand(2), (crit ? 1.7 : 1.2) + Math.random() * 0.6, k, k * 4, c, c);
      if (crit) this.glow.spawn(p, rand(2), rand(2), rand(2), 0.3, 1.7, 0.4, FIRE_A, FIRE_B);
      return;
    }
    if (stage === 1) { this.smoke.spawn(p, rand(1), 0.5 + rand(0.5), rand(1), 0.9 + Math.random() * 0.4, 0.6, 2.4, SMOKE_LIGHT, SMOKE_LIGHT); return; }
    const crit = stage >= 3;
    this.smoke.spawn(p, rand(2), 1 + rand(1), rand(2), (crit ? 1.7 : 1.3) + Math.random() * 0.8, crit ? 1.6 : 1.1, crit ? 6.5 : 4.2, crit ? SMOKE_DARK : SMOKE_MID, SMOKE_LIGHT);
    if (!crit) return;
    this.glow.spawn(p, rand(2), rand(2), rand(2), 0.3, 1.7, 0.4, FIRE_A, FIRE_B);
    if (Math.random() < 0.12) for (let i = 0; i < Math.ceil(3 * this.budget); i++) this.glow.spawn(p, rand(22), rand(22), rand(22), 0.3, 0.55, 0.1, SPARK, FIRE_B);
  }

  /** An aircraft breaking up: a larger fireball and a few burning fragments that arc away trailing smoke. */
  wreck(p: Vector3, vel: Vector3): void {
    this.explosion(p, 1.35);
    const n = Math.max(2, Math.round(3 * this.budget));
    for (let k = 0; k < n && this.wreckN < MAX_WRECKS; k++) {
      this.wrecks.set([p.x, p.y, p.z, vel.x * 0.55 + rand(38), vel.y * 0.55 + 6 + rand(30), vel.z * 0.55 + rand(38), 2.2 + Math.random() * 2.2, 0], this.wreckN++ * 8);
    }
  }

  /**
   * An aircraft has come down at `p` (`radius`: the reach of its blast, which grows with the size of the
   * aircraft). On land: sparks and debris thrown up, a fire that sends dark smoke climbing for some seconds,
   * and a scorch mark that fades away. In the water: a tall column of spray and a ring of foam, and no fire.
   */
  crash(p: Vector3, radius: number, water: boolean): void {
    const size = Math.max(0.8, radius / 40), n = this.budget, v = this.v;
    if (water) {
      for (let i = 0; i < Math.ceil(16 * n * size); i++) this.smoke.spawn(p, rand(7 * size), 16 + Math.random() * 30 * size, rand(7 * size), 1 + Math.random() * 0.9, 1.6 * size, 4.5 * size, FOAM_A, FOAM_B);
      for (let i = 0; i < Math.ceil(10 * n * size); i++) { const a = Math.random() * Math.PI * 2, r = 16 + Math.random() * 14; this.smoke.spawn(p, Math.cos(a) * r * size, 2.5, Math.sin(a) * r * size, 1.3 + Math.random() * 0.8, 2 * size, 6 * size, FOAM_A, FOAM_B); }
      return;
    }
    for (let i = 0; i < Math.ceil(9 * n * size); i++) this.glow.spawn(p, rand(34), 14 + Math.random() * 34, rand(34), 0.6 + Math.random() * 0.6, 0.9, 0.15, SPARK, FIRE_B);
    for (let i = 0; i < Math.ceil(7 * n * size); i++) this.smoke.spawn(p, rand(40), 16 + Math.random() * 30, rand(40), 1.3 + Math.random(), 0.9, 0.5, DEBRIS, DEBRIS);
    // A cloud of black smoke rolls up from the impact before the fire takes over.
    for (let i = 0; i < Math.ceil(6 * n * size); i++) this.smoke.spawn(p, rand(9 * size), 14 + Math.random() * 14, rand(9 * size), 2.6 + Math.random() * 1.6, 5 * size, 15 * size, SMOKE_DARK, SMOKE_MID);
    // The oldest fire and the oldest mark make room when every slot is taken.
    if (this.fireN === MAX_FIRES) { this.fires.copyWithin(0, 6, MAX_FIRES * 6); this.fireN--; }
    this.fires.set([p.x, p.y, p.z, 8 + 3 * size, 0, size], this.fireN++ * 6);
    if (this.scorchN === MAX_SCORCH) { this.scorch.copyWithin(0, 8, MAX_SCORCH * 8); this.scorchN--; }
    // The mark lies along the slope it fell on.
    const e = 4, h = (x: number, z: number): number => Math.max(0, terrainHeight(x, z));
    v.set(h(p.x - e, p.z) - h(p.x + e, p.z), 2 * e, h(p.x, p.z - e) - h(p.x, p.z + e)).normalize();
    this.scorch.set([p.x, h(p.x, p.z) + 0.35, p.z, radius * 0.42, SCORCH_LIFE, v.x, v.y, v.z], this.scorchN++ * 8);
  }

  /** Fires burning and marks lying on the ground (for tests and the performance read-out). */
  get fireCount(): number { return this.fireN; }
  get scorchCount(): number { return this.scorchN; }

  /** Takes every fire and mark away at once: the ground they were on is gone (a new map). */
  clearGround(): void { this.fireN = 0; this.scorchN = 0; this.scorchMesh.count = 0; }

  private updateCrashes(dt: number): void {
    const f = this.fires, v = this.v, every = 0.17 / Math.min(1.3, Math.max(0.5, this.budget));
    for (let k = 0; k < this.fireN; k++) {
      const i = k * 6, size = f[i + 5];
      if ((f[i + 3] -= dt) <= 0) { this.fireN--; f.copyWithin(i, this.fireN * 6, (this.fireN + 1) * 6); k--; continue; }
      if ((f[i + 4] -= dt) > 0) continue;
      f[i + 4] = every;
      v.set(f[i] + rand(2.5 * size), f[i + 1] + 1, f[i + 2] + rand(2.5 * size));
      // Big, slow puffs that climb into a column: easy to see from a distance without many particles.
      this.smoke.spawn(v, rand(2.5), 18 + Math.random() * 8, rand(2.5), 3.2 + Math.random() * 1.4, 4 * size, 14 * size, SMOKE_DARK, SMOKE_MID);
      // The flames die down before the smoke does.
      if (f[i + 3] > 3.5) this.glow.spawn(v, rand(2), 3 + Math.random() * 4, rand(2), 0.35 + Math.random() * 0.25, 2.6 * size, 0.5, FIRE_A, FIRE_B);
      if (Math.random() < 0.3) this.glow.spawn(v, rand(9), 8 + Math.random() * 12, rand(9), 0.5 + Math.random() * 0.4, 0.5, 0.1, SPARK, FIRE_B);
    }
    const s = this.scorch, m = this.scorchMesh;
    for (let k = 0; k < this.scorchN; k++) {
      const i = k * 8;
      if ((s[i + 4] -= dt) <= 0) { this.scorchN--; s.copyWithin(i, this.scorchN * 8, (this.scorchN + 1) * 8); k--; continue; }
      // A mark shrinks away over its last few seconds instead of vanishing.
      const r = s[i + 3] * Math.min(1, s[i + 4] / 6);
      this.q4.setFromUnitVectors(UP, v.set(s[i + 5], s[i + 6], s[i + 7]));
      m.setMatrixAt(k, this.m4.compose(v.set(s[i], s[i + 1], s[i + 2]), this.q4, this.s3.set(r, 1, r)));
    }
    if (m.count !== this.scorchN || this.scorchN > 0) { m.count = this.scorchN; m.instanceMatrix.needsUpdate = true; }
  }

  /** Fragments in flight (for tests and the performance read-out). */
  get wreckCount(): number { return this.wreckN; }

  private updateWrecks(dt: number): void {
    const w = this.wrecks, v = this.v, every = 0.045 / Math.min(1.3, Math.max(0.55, this.budget));
    for (let k = 0; k < this.wreckN; k++) {
      const i = k * 8;
      w[i + 4] -= WRECK_GRAVITY * dt;
      w[i] += w[i + 3] * dt; w[i + 1] += w[i + 4] * dt; w[i + 2] += w[i + 5] * dt;
      w[i + 6] -= dt;
      v.set(w[i], w[i + 1], w[i + 2]);
      const ground = Math.max(0, terrainHeight(w[i], w[i + 2]));
      if (w[i + 6] <= 0 || w[i + 1] <= ground) {
        if (w[i + 1] <= ground) for (let j = 0; j < 3; j++) this.smoke.spawn(v, rand(5), 3 + rand(3), rand(5), 1.2 + Math.random(), 2, 6, SMOKE_DARK, SMOKE_MID);
        this.wreckN--;
        w.copyWithin(i, this.wreckN * 8, (this.wreckN + 1) * 8);
        k--;
        continue;
      }
      if ((w[i + 7] -= dt) <= 0) {
        w[i + 7] = every;
        this.smoke.spawn(v, rand(1.5), rand(1.5), rand(1.5), 1 + Math.random() * 0.7, 1, 4, SMOKE_DARK, SMOKE_MID);
        this.glow.spawn(v, 0, 0, 0, 0.22, 1.5, 0.4, FIRE_A, FIRE_B);
      }
    }
  }

  /** A flare released at `p`: flown here with the same step the server uses, drawn with the shared particle pools. */
  flare(p: Vector3, vel: Vector3): void {
    if (this.flareN >= MAX_FLARES) return;
    this.flares.set([p.x, p.y, p.z, vel.x, vel.y, vel.z, FLARE_LIFE, 0], this.flareN++ * 8);
    this.glow.spawn(p, 0, 0, 0, 0.12, 5, 2, FLASH, FLARE);
  }

  /** Flares burning (for tests and the performance read-out). */
  get flareCount(): number { return this.flareN; }

  private updateFlares(dt: number): void {
    const f = this.flares, v = this.v, s = flareStep, every = 0.05 / Math.min(1.3, Math.max(0.55, this.budget));
    for (let k = 0; k < this.flareN; k++) {
      const i = k * 8;
      s.x = f[i]; s.y = f[i + 1]; s.z = f[i + 2]; s.vx = f[i + 3]; s.vy = f[i + 4]; s.vz = f[i + 5];
      stepFlare(s, dt);
      f[i] = s.x; f[i + 1] = s.y; f[i + 2] = s.z; f[i + 3] = s.vx; f[i + 4] = s.vy; f[i + 5] = s.vz;
      if ((f[i + 6] -= dt) <= 0 || s.y <= Math.max(0, terrainHeight(s.x, s.z))) {
        this.flareN--;
        f.copyWithin(i, this.flareN * 8, (this.flareN + 1) * 8);
        k--;
        continue;
      }
      v.set(s.x, s.y, s.z);
      // One bright point every frame (it lives a single frame or two), and a thin pale trail behind it.
      this.glow.spawn(v, 0, 0, 0, 0.05, 3.4, 2.6, FLASH, FLARE);
      if ((f[i + 7] -= dt) <= 0) {
        f[i + 7] = every;
        this.smoke.spawn(v, rand(1.2), 1 + rand(1.2), rand(1.2), 0.9 + Math.random() * 0.5, 0.7, 3, SMOKE_LIGHT, SMOKE_LIGHT);
      }
    }
  }

  /** One glint of the Santa Sleigh's trail: a small festive spark that hangs and fades. */
  sparkle(p: Vector3, kind = 1): void {
    const pal = kind === 2 ? THIEF : TINSEL, c = pal[Math.floor(Math.random() * pal.length)];
    this.glow.spawn(p, rand(2.2), rand(2.2) - 1.2, rand(2.2), 0.7 + Math.random() * 0.6, 0.55, 0.05, c, c);
  }

  /** A present bursting on the ground: a puff of wrapping-paper colours on top of the ordinary blast. */
  private confetti(p: Vector3, kind: number): void {
    const pal = kind === 2 ? THIEF : TINSEL;
    for (let i = 0; i < Math.ceil(12 * this.budget); i++) { const c = pal[i % pal.length]; this.glow.spawn(p, rand(34), 10 + Math.random() * 26, rand(34), 0.7 + Math.random() * 0.7, 1.5, 0.2, c, c); }
  }

  /** Christmas Spirit going off at `p`: a red-and-white burst that travels with the sleigh (`vel`), so its pilot sees it too. */
  spirit(p: Vector3, vel: Vector3): void {
    // Puffs that show against a bright sky as well as a dark one, thrown out in every direction, with a few sparks among them.
    const n = Math.ceil(16 * this.budget);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, up = Math.sin(i * 2.4) * 0.8, k = 55 * Math.sqrt(1 - up * up * 0.6), c = HEAL[i & 1];
      this.smoke.spawn(p, vel.x + Math.cos(a) * k, vel.y + up * 45, vel.z + Math.sin(a) * k, 0.8 + Math.random() * 0.3, 0.9, 2.3, c, c);
      if (i % 3 === 0) this.glow.spawn(p, vel.x + Math.cos(a) * 90, vel.y + up * 60, vel.z + Math.sin(a) * 90, 0.7, 1.8, 0.3, c, c);
    }
  }

  /** An aircraft healed by it: a few red and white motes rising off the airframe. */
  heal(p: Vector3, vel: Vector3): void {
    for (let i = 0; i < Math.ceil(9 * this.budget); i++) { const c = HEAL[i & 1]; this.smoke.spawn(p, vel.x + rand(9), vel.y + 3 + Math.random() * 9, vel.z + rand(9), 0.8 + Math.random() * 0.5, 1.2, 2.6, c, c); }
  }

  /** One puff of a rank flight trail (an index into TRAILS): thin, coloured, and gone in about a second. Looks only. */
  trail(p: Vector3, id: number): void {
    const c = TRAIL_COLOURS[id];
    if (c) this.smoke.spawn(p, rand(0.5), rand(0.5), rand(0.5), 0.75 + Math.random() * 0.2, 0.7, 2.2, c[0], c[1]);
  }
  /** Seconds between puffs of a flight trail: fewer on low-budget machines. */
  trailInterval(): number { return Math.max(0.03, 0.035 / this.budget); }

  missileTrail(p: Vector3): void {
    this.smoke.spawn(p, rand(1.5), rand(1.5), rand(1.5), 1.1 + Math.random() * 0.5, 0.8, 3.6, SMOKE_LIGHT, SMOKE_LIGHT);
    this.glow.spawn(p, 0, 0, 0, 0.09, 1.5, 0.5, FLASH, FIRE_A);
  }

  /** A patch of churned water behind or beside a moving hull: it spreads, settles and fades into the sea. */
  wake(p: Vector3, size: number, speed: number): void {
    if (Math.random() > this.budget + 0.25) return;
    this.smoke.spawn(p, rand(1.2), -2.2, rand(1.2), 1.5 + Math.random() * 0.9 + speed * 0.02, size * 0.7, size * 2.4, FOAM_A, FOAM_B);
  }

  /** Anti-aircraft burst: a dark puff with a brief flash. */
  flak(p: Vector3): void {
    this.glow.spawn(p, 0, 0, 0, 0.1, 3, 7, FLASH, FIRE_A);
    for (let i = 0; i < Math.ceil(3 * this.budget); i++) this.smoke.spawn(p, rand(6), rand(6), rand(6), 1.2 + Math.random(), 3, 9, SMOKE_DARK, SMOKE_MID);
  }

  /** Starts drawing a bomb released at `p` with velocity `vel`; it disappears when it reaches the surface. */
  bomb(id: number, p: Vector3, vel: Vector3, kind = 0): void {
    if (this.bombN >= MAX_BOMBS) return;
    this.bombs.set([p.x, p.y, p.z, vel.x, vel.y, vel.z, id, kind], this.bombN++ * 8);
  }

  private updateBombs(dt: number): void {
    const b = this.bombs;
    let plain = 0, wrapped = 0;
    this.clock += dt;
    for (let k = 0; k < this.bombN; k++) {
      const i = k * 8, kind = b[i + 7];
      b[i + 4] -= BOMB_GRAVITY * dt;
      b[i] += b[i + 3] * dt; b[i + 1] += b[i + 4] * dt; b[i + 2] += b[i + 5] * dt;
      if (b[i + 1] <= Math.max(0, terrainHeight(b[i], b[i + 2]))) {
        if (kind && kind !== 3) this.confetti(this.v.set(b[i], b[i + 1] + 2, b[i + 2]), kind);
        this.bombN--;
        b.copyWithin(i, this.bombN * 8, (this.bombN + 1) * 8);
        k--;
        continue;
      }
      // A shell from a naval cannon: the plain casing, with a glowing base so its fall can be followed.
      if (kind === 3) this.glow.spawn(this.v.set(b[i], b[i + 1], b[i + 2]), 0, 0, 0, 0.1, 1.5, 0.4, FLASH, FIRE_A);
      else if (kind) {
        // A tumbling box and two bands of ribbon: three instances of one cube.
        const pal = WRAP[kind], odd = (b[i + 6] & 1) * 2;
        this.q4.setFromAxisAngle(TUMBLE, this.clock * 4 + b[i + 6]);
        this.v.set(b[i], b[i + 1], b[i + 2]);
        for (const [sx, sy, sz, c] of [[1.7, 1.7, 1.7, 0], [1.82, 1.82, 0.42, 1], [0.42, 1.82, 1.82, 1]]) {
          this.gifts.setMatrixAt(wrapped, this.m4.compose(this.v, this.q4, this.s3.set(sx, sy, sz)));
          this.gifts.setColorAt(wrapped++, pal[odd + c]);
        }
        continue;
      }
      this.v.set(b[i + 3], b[i + 4], b[i + 5]).normalize();
      this.q4.setFromUnitVectors(BACK, this.v);
      this.bombMesh.setMatrixAt(plain++, this.m4.compose(this.v.set(b[i], b[i + 1], b[i + 2]), this.q4, this.one));
    }
    this.bombMesh.count = plain;
    this.bombMesh.instanceMatrix.needsUpdate = true;
    this.gifts.count = wrapped; this.gifts.visible = wrapped > 0;
    if (wrapped) { this.gifts.instanceMatrix.needsUpdate = true; this.gifts.instanceColor!.needsUpdate = true; }
  }

  update(dt: number): void {
    this.updateBombs(dt);
    this.updateWrecks(dt);
    this.updateCrashes(dt);
    this.updateFlares(dt);
    this.glow.update(dt);
    this.smoke.update(dt);
    const t = this.tr, mt = this.tracers.instanceMatrix.array, mb = this.balls.instanceMatrix.array, v = this.v;
    let nt = 0, nb = 0;
    for (let k = 0; k < this.trN; k++) {
      const i = k * 8;
      if ((t[i + 6] -= dt) <= 0) {
        this.trN--;
        if (k === this.trN) break;
        t.copyWithin(i, this.trN * 8, (this.trN + 1) * 8);
        k--;
        continue;
      }
      t[i] += t[i + 3] * dt; t[i + 1] += t[i + 4] * dt; t[i + 2] += t[i + 5] * dt;
      // Orientation basis with z along the velocity.
      v.set(t[i + 3], t[i + 4], t[i + 5]).normalize();
      let rx = v.z, ry = 0, rz = -v.x; // right = up × forward
      const rl = Math.hypot(rx, rz) || 1;
      rx /= rl; rz /= rl;
      const ux = v.y * rz - v.z * ry, uy = v.z * rx - v.x * rz, uz = v.x * ry - v.y * rx;
      // A snowball is a short fat lump in its own colour; everything else is the usual streak.
      const kind = t[i + 7], m = kind ? mb : mt, o = (kind ? nb : nt) * 16, len = kind ? 2.6 : TRACER_LEN;
      if (kind) this.balls.setColorAt(nb++, SNOWBALL[kind]); else nt++;
      m[o] = rx; m[o + 1] = ry; m[o + 2] = rz; m[o + 3] = 0;
      m[o + 4] = ux; m[o + 5] = uy; m[o + 6] = uz; m[o + 7] = 0;
      m[o + 8] = v.x * len; m[o + 9] = v.y * len; m[o + 10] = v.z * len; m[o + 11] = 0;
      m[o + 12] = t[i]; m[o + 13] = t[i + 1]; m[o + 14] = t[i + 2]; m[o + 15] = 1;
    }
    this.tracers.count = nt;
    this.tracers.instanceMatrix.needsUpdate = true;
    this.balls.count = nb; this.balls.visible = nb > 0;
    if (nb) { this.balls.instanceMatrix.needsUpdate = true; this.balls.instanceColor!.needsUpdate = true; }
  }

  dispose(): void {
    for (const mesh of [this.glow.mesh, this.smoke.mesh, this.tracers, this.bombMesh, this.scorchMesh]) {
      mesh.geometry.dispose();
      (mesh.material as MeshBasicMaterial).dispose();
      mesh.dispose();
    }
  }
}
