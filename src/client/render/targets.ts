/**
 * Military sites: every destructible structure is an instance of one mesh per target type, so the
 * whole map costs one draw call per type plus two for roads and scenery. Structures darken when
 * badly damaged, collapse into a scorched wreck when destroyed, and sites beyond the view distance
 * are skipped entirely.
 */
import {
  BoxGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, PlaneGeometry,
  Quaternion, SphereGeometry, Vector3, type BufferGeometry,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GROUND_TARGETS, SITES, type GroundTarget, type TargetType } from '../../shared/map.ts';
import { planeMaterial, prep } from './models.ts';

const NAVY = 0x7f8a94, CONCRETE = 0x8f9189, OLIVE = 0x5f6b45, DARK = 0x3c4238, STEEL = 0x9aa1a8, WHITE = 0xdedcd2, CRATE = 0x8a6b43, CANVAS = 0x76804f, ROOF = 0x6b4a3a;
const H = Math.PI / 2;
/** Triangular prism lying along z with its ridge up: roofs and tents. */
const prism = (w: number, h: number, len: number, color: number, y: number, x = 0, z = 0): BufferGeometry =>
  prep(new CylinderGeometry(1, 1, len, 3, 1), color, [x, y + h / 3, z], [-H, 0, 0], [w / 1.732, 1, h / 1.5]);

const GEOMETRY: Record<TargetType, BufferGeometry> = {
  command: mergeGeometries([
    prep(new BoxGeometry(26, 9, 18), CONCRETE, [0, 4.5, 0]),
    prep(new BoxGeometry(28, 1.4, 20), 0x6f736c, [0, 9.7, 0]),
    prep(new BoxGeometry(10, 5, 9), 0x9a9c93, [-6, 12.9, 0]),
    prep(new CylinderGeometry(0.35, 0.35, 12, 5), STEEL, [8, 16, -5]),
    prep(new CylinderGeometry(2.2, 2.2, 0.5, 8), WHITE, [8, 19, -5], [0.6, 0, 0]),
    prep(new BoxGeometry(6, 4, 1), DARK, [0, 2, -9.3]),
  ])!,
  bunker: mergeGeometries([
    prep(new BoxGeometry(22, 7, 18), CONCRETE, [0, 3.5, 0]),
    prep(new BoxGeometry(26, 1.6, 22), 0x767a72, [0, 7.8, 0]),
    prep(new BoxGeometry(7, 3.5, 7), CONCRETE, [-4, 10.3, 2]),
    prep(new BoxGeometry(10, 2.5, 1), DARK, [0, 4.2, -9.2]),
  ])!,
  hangar: mergeGeometries([
    prep(new CylinderGeometry(11, 11, 30, 8, 1, false, 0, Math.PI), 0x7d8478, [0, 0, 0], [H, 0, H]),
    prep(new BoxGeometry(16, 8, 0.8), DARK, [0, 4, -15.2]),
    prep(new BoxGeometry(22, 1.2, 0.8), STEEL, [0, 0.6, 15.2]),
  ])!,
  depot: mergeGeometries([
    prep(new BoxGeometry(22, 7, 14), 0x7b7566, [0, 3.5, 0]),
    prism(24, 4, 15, 0x5d5a52, 7),
    prep(new BoxGeometry(5, 4, 5), CRATE, [14, 2, -3]),
    prep(new BoxGeometry(4, 3, 4), 0x75603f, [14, 1.5, 3]),
  ])!,
  barracks: mergeGeometries([
    prep(new BoxGeometry(11, 4.5, 26), 0x6f7858, [0, 2.25, 0]),
    prism(12.5, 3, 27, 0x4f5740, 4.5),
    prep(new BoxGeometry(2.4, 3, 0.6), DARK, [0, 1.5, -13.2]),
  ])!,
  house: mergeGeometries([
    prep(new BoxGeometry(12, 6.5, 10), 0xc9bfa6, [0, 3.25, 0]),
    prism(13.5, 4, 11, ROOF, 6.5),
    prep(new BoxGeometry(7, 1.6, 2), 0x8d866f, [0, 0.8, -6.5]),
    prep(new BoxGeometry(2, 2.6, 0.5), DARK, [0, 1.3, -5.1]),
  ])!,
  radar: mergeGeometries([
    prep(new BoxGeometry(9, 4, 9), CONCRETE, [0, 2, 0]),
    prep(new CylinderGeometry(1, 1.4, 12, 6), STEEL, [0, 10, 0]),
    prep(new SphereGeometry(7, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2.4), WHITE, [0, 15, 3], [-1.9, 0, 0]),
  ])!,
  fuel: mergeGeometries([
    prep(new CylinderGeometry(7, 7, 9, 10), 0xcfd3d0, [0, 4.5, 0]),
    prep(new ConeGeometry(7, 2, 10), 0xa8adaa, [0, 10, 0]),
    prep(new BoxGeometry(15, 1, 1), 0xb9412f, [0, 6, 0]),
    prep(new CylinderGeometry(0.5, 0.5, 8, 5), STEEL, [9, 1, 0], [0, 0, H]),
  ])!,
  aa: mergeGeometries([
    prep(new CylinderGeometry(6.5, 7.5, 2, 8), 0x8d866f, [0, 1, 0]),
    prep(new BoxGeometry(4.5, 3, 5), OLIVE, [0, 3.5, 0]),
    prep(new CylinderGeometry(0.35, 0.35, 9, 5), DARK, [-0.9, 7.2, -3], [-0.75, 0, 0]),
    prep(new CylinderGeometry(0.35, 0.35, 9, 5), DARK, [0.9, 7.2, -3], [-0.75, 0, 0]),
  ])!,
  tank: mergeGeometries([
    prep(new BoxGeometry(7, 2.2, 11), OLIVE, [0, 1.6, 0]),
    prep(new BoxGeometry(8, 1.2, 11.6), DARK, [0, 0.6, 0]),
    prep(new BoxGeometry(4.2, 1.8, 5), 0x6a774d, [0, 3.6, 0.8]),
    prep(new CylinderGeometry(0.4, 0.4, 7.5, 5), DARK, [0, 3.8, -4.6], [H, 0, 0]),
  ])!,
  truck: mergeGeometries([
    prep(new BoxGeometry(5, 3, 3.6), OLIVE, [0, 2.6, -3.6]),
    prep(new BoxGeometry(5.2, 3.6, 7), CANVAS, [0, 3, 2]),
    prep(new BoxGeometry(5.4, 1.1, 10.6), DARK, [0, 0.7, 0]),
  ])!,
  tower: mergeGeometries([
    prep(new BoxGeometry(0.7, 12, 0.7), 0x6b5a44, [-2.4, 6, -2.4]),
    prep(new BoxGeometry(0.7, 12, 0.7), 0x6b5a44, [2.4, 6, -2.4]),
    prep(new BoxGeometry(0.7, 12, 0.7), 0x6b5a44, [-2.4, 6, 2.4]),
    prep(new BoxGeometry(0.7, 12, 0.7), 0x6b5a44, [2.4, 6, 2.4]),
    prep(new BoxGeometry(6.4, 2.6, 6.4), 0x7a6a50, [0, 13.3, 0]),
    prep(new ConeGeometry(5.4, 2.6, 4), 0x4f5740, [0, 17.6, 0], [0, Math.PI / 4, 0]),
  ])!,
  tent: mergeGeometries([
    prism(11, 5, 13, CANVAS, 0),
    prep(new BoxGeometry(2, 2.4, 0.4), DARK, [0, 1.2, -6.6]),
  ])!,
  // Vessels lie along z with the bow at -z; the waterline is at y = 0.
  ship: mergeGeometries([
    prep(new BoxGeometry(11, 5, 50), NAVY, [0, 1.6, 0]),
    prep(new ConeGeometry(5.5, 12, 4), NAVY, [0, 1.6, -31], [-H, Math.PI / 4, 0], [1, 1, 0.64]),
    prep(new BoxGeometry(11.6, 0.5, 50.6), 0x6c2f2a, [0, -0.6, 0]),
    prep(new BoxGeometry(8, 5, 14), 0xa9b0b6, [0, 6.6, 3]),
    prep(new BoxGeometry(5.5, 3.5, 7), 0xb9c0c6, [0, 10.8, 1]),
    prep(new CylinderGeometry(1.5, 1.9, 6, 8), 0x4a4f55, [0, 11.5, 9]),
    prep(new CylinderGeometry(0.3, 0.3, 11, 5), STEEL, [0, 17.5, 0]),
    prep(new BoxGeometry(5, 0.4, 0.4), STEEL, [0, 20, 0]),
    prep(new CylinderGeometry(2.6, 3, 2.2, 8), 0x8d949a, [0, 5.2, -13]),
    prep(new CylinderGeometry(0.4, 0.4, 9, 5), DARK, [0, 6, -18], [H, 0, 0]),
    prep(new CylinderGeometry(2.6, 3, 2.2, 8), 0x8d949a, [0, 5.2, 18]),
    prep(new CylinderGeometry(0.4, 0.4, 9, 5), DARK, [0, 6, 23], [H, 0, 0]),
  ])!,
  boat: mergeGeometries([
    prep(new BoxGeometry(5.5, 2.6, 19), NAVY, [0, 0.9, 0]),
    prep(new ConeGeometry(2.75, 6, 4), NAVY, [0, 0.9, -12.4], [-H, Math.PI / 4, 0], [1, 1, 0.66]),
    prep(new BoxGeometry(4, 2.6, 6), 0xb4bbc1, [0, 3.5, 1]),
    prep(new CylinderGeometry(0.2, 0.2, 5, 5), STEEL, [0, 7, 1]),
    prep(new BoxGeometry(1.6, 1.4, 1.6), DARK, [0, 2.9, -5.5]),
    prep(new CylinderGeometry(0.2, 0.2, 4, 5), DARK, [0, 3.4, -8], [H, 0, 0]),
  ])!,
};

const SHED = mergeGeometries([prep(new BoxGeometry(10, 5, 9), 0xffffff, [0, 2.5, 0]), prism(11.5, 3.2, 10, 0x9a6a55, 5)])!;
const KEEP = new Set<BufferGeometry>([...Object.values(GEOMETRY), SHED]);
const TINT = [new Color(1.25, 0.82, 0.78), new Color(0.8, 0.9, 1.3), new Color(1, 1, 1)];
const WRECK = new Color(0.16, 0.15, 0.14);
const UP = new Vector3(0, 1, 0);

/** Roads and the worn ground of every site, merged into one mesh. */
function groundGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  for (const s of SITES) {
    if (s.kind === 'fleet') continue; // ships need no roads
    const strip = (len: number, turn: number, off = 0): void => {
      parts.push(prep(new PlaneGeometry(9, len), 0x55534c, [s.x + off * Math.cos(s.rot), s.y + 0.3, s.z + off * Math.sin(s.rot)], [-H, 0, -(s.rot + turn)]));
    };
    if (s.hx) {
      strip(s.hz * 2 + 30, 0);
      for (const f of [-0.5, 0, 0.5]) parts.push(prep(new PlaneGeometry(s.hx * 2 + 10, 8), 0x55534c, [s.x, s.y + 0.3, s.z + f * s.hz * 1.6], [-H, 0, 0]));
    } else {
      parts.push(prep(new CircleGeometry(s.r - 6, 18), 0x8f8662, [s.x, s.y + 0.15, s.z], [-H, 0, 0]));
      strip(s.r * 2 - 30, 0);
      strip(s.r * 2 - 30, H);
    }
  }
  return mergeGeometries(parts)!;
}

export class TargetsView {
  readonly group = new Group();
  /** Target id -> [mesh, instance index]. */
  private slot: [InstancedMesh, number][] = [];
  /** 2 = intact, 1 = badly damaged, 0 = destroyed. */
  private state: number[] = GROUND_TARGETS.map(() => 2);
  private shown: boolean[] = SITES.map(() => true);
  private dirty = new Set<InstancedMesh>();
  /** Ground War: every site belongs to one side or the other, and is tinted for it. */
  private sides = false;
  private m = new Matrix4(); private q = new Quaternion(); private p = new Vector3(); private s = new Vector3(); private c = new Color();

  constructor() {
    for (const type of Object.keys(GEOMETRY) as TargetType[]) {
      const list = GROUND_TARGETS.filter((g) => g.type === type);
      if (!list.length) continue;
      const mesh = new InstancedMesh(GEOMETRY[type], planeMaterial, list.length);
      mesh.frustumCulled = false; // instances are spread over the whole map
      list.forEach((g, i) => { this.slot[g.id] = [mesh, i]; });
      this.group.add(mesh);
    }
    for (const g of GROUND_TARGETS) this.apply(g.id);
    this.flush();

    const ground = new Mesh(groundGeometry(), new MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    ground.frustumCulled = false;
    this.group.add(ground);
    const decor = SITES.flatMap((s) => s.decor.map((d) => ({ s, d })));
    const sheds = new InstancedMesh(SHED, planeMaterial, decor.length);
    sheds.frustumCulled = false;
    decor.forEach(({ s, d }, i) => {
      sheds.setMatrixAt(i, this.m.compose(this.p.set(d[0], s.y - 0.2, d[1]), this.q.setFromAxisAngle(UP, d[2]), this.s.set(1, 1, 1)));
      sheds.setColorAt(i, s.kind === 'town' ? this.c.setRGB(0.86, 0.8, 0.68) : this.c.setRGB(0.5, 0.52, 0.46));
    });
    this.group.add(sheds);
  }

  private apply(id: number): void {
    const g = GROUND_TARGETS[id], [mesh, i] = this.slot[id], st = this.state[id];
    const scale = this.shown[g.site] ? 1 : 0;
    this.m.compose(this.p.set(g.x, g.y - 0.3, g.z), this.q.setFromAxisAngle(UP, g.rot), this.s.set(scale, st === 0 ? 0.25 * scale : scale, scale));
    mesh.setMatrixAt(i, this.m);
    if (st === 0) this.c.copy(WRECK);
    else { const own = this.owner(g); this.c.copy(TINT[own === 0 ? 0 : own === 1 ? 1 : 2]); if (st === 1) this.c.multiplyScalar(0.5); }
    mesh.setColorAt(i, this.c);
    this.dirty.add(mesh);
  }

  private flush(): void {
    for (const mesh of this.dirty) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    this.dirty.clear();
  }

  private owner(g: GroundTarget): number { return this.sides ? g.side : g.team; }

  /** Switches between Team Deathmatch ownership (home bases only) and Ground War ownership (everything has a side). */
  setSides(on: boolean): void {
    if (this.sides === on) return;
    this.sides = on;
    for (const g of GROUND_TARGETS) this.apply(g.id);
    this.flush();
  }

  /** Frees everything; the view belongs to one map and is rebuilt for the next. */
  dispose(): void {
    this.group.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      if (!KEEP.has(mesh.geometry)) mesh.geometry.dispose();
      if (mesh.material !== planeMaterial) (mesh.material as MeshLambertMaterial).dispose();
      if (mesh instanceof InstancedMesh) mesh.dispose();
    });
  }

  isAlive(id: number): boolean { return this.state[id] > 0; }

  /** `hp` is the remaining health in percent; 0 shows the wreck. */
  setHp(id: number, hp: number): void {
    const st = hp <= 0 ? 0 : hp < 50 ? 1 : 2;
    if (this.state[id] === st || !GROUND_TARGETS[id]) return;
    this.state[id] = st;
    this.apply(id);
    this.flush();
  }

  set(id: number, alive: boolean): void { this.setHp(id, alive ? 100 : 0); }

  reset(): void {
    for (const g of GROUND_TARGETS) if (this.state[g.id] !== 2) { this.state[g.id] = 2; this.apply(g.id); }
    this.flush();
  }

  /** Hides the structures of sites farther than `viewDist` from the camera (call a few times a second). */
  cull(cam: Vector3, viewDist: number): void {
    for (const s of SITES) {
      const show = Math.hypot(s.x - cam.x, s.z - cam.z) < viewDist + s.r;
      if (show === this.shown[s.id]) continue;
      this.shown[s.id] = show;
      for (const id of s.targets) this.apply(id);
    }
    if (this.dirty.size) this.flush();
  }
}
