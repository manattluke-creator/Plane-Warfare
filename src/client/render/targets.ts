/**
 * Ground targets: one instanced mesh per target type (five draw calls for the whole map).
 * A destroyed target is flattened and scorched until the server brings it back.
 */
import { BoxGeometry, Color, ConeGeometry, CylinderGeometry, Group, InstancedMesh, Matrix4, Quaternion, SphereGeometry, Vector3, type BufferGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GROUND_TARGETS, type TargetType } from '../../shared/map.ts';
import { planeMaterial, prep } from './models.ts';

const CONCRETE = 0x8f9189, OLIVE = 0x5f6b45, DARK = 0x3c4238, STEEL = 0x9aa1a8, WHITE = 0xdedcd2, CRATE = 0x8a6b43;

const GEOMETRY: Record<TargetType, BufferGeometry> = {
  bunker: mergeGeometries([
    prep(new BoxGeometry(26, 8, 20), CONCRETE, [0, 4, 0]),
    prep(new BoxGeometry(30, 1.6, 24), 0x767a72, [0, 8.8, 0]),
    prep(new BoxGeometry(8, 4, 8), CONCRETE, [-5, 11.6, 2]),
    prep(new CylinderGeometry(0.4, 0.4, 9, 5), STEEL, [6, 14, -4]),
    prep(new BoxGeometry(10, 3, 1), DARK, [0, 4.5, -10.2]),
  ])!,
  depot: mergeGeometries([
    prep(new CylinderGeometry(6, 6, 22, 8, 1, false, 0, Math.PI), OLIVE, [-6, 0, 0], [Math.PI / 2, 0, Math.PI / 2]),
    prep(new BoxGeometry(7, 5, 7), CRATE, [8, 2.5, -5]),
    prep(new BoxGeometry(5, 3.5, 5), CRATE, [9, 1.75, 4]),
    prep(new BoxGeometry(4, 3, 4), 0x75603f, [8.5, 6.4, -5]),
    prep(new CylinderGeometry(2.4, 2.4, 5, 8), 0xb9412f, [2, 2.5, 9]),
  ])!,
  radar: mergeGeometries([
    prep(new BoxGeometry(9, 4, 9), CONCRETE, [0, 2, 0]),
    prep(new CylinderGeometry(1, 1.4, 12, 6), STEEL, [0, 10, 0]),
    prep(new SphereGeometry(7, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2.4), WHITE, [0, 15, 3], [-1.9, 0, 0]),
    prep(new CylinderGeometry(0.3, 0.3, 6, 4), DARK, [0, 17, 0], [1.2, 0, 0]),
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
    prep(new CylinderGeometry(0.4, 0.4, 7.5, 5), DARK, [0, 3.8, -4.6], [Math.PI / 2, 0, 0]),
    prep(new ConeGeometry(0.01, 0.01, 3), DARK, [0, 0, 0]),
  ])!,
};

const TINT = [new Color(1.25, 0.82, 0.78), new Color(0.8, 0.9, 1.3), new Color(1, 1, 1)];
const WRECK = new Color(0.16, 0.15, 0.14);
const UP = new Vector3(0, 1, 0);

export class TargetsView {
  readonly group = new Group();
  private meshes = new Map<TargetType, InstancedMesh>();
  /** Target id -> [mesh, instance index]. */
  private slot: [InstancedMesh, number][] = [];
  private alive: boolean[] = GROUND_TARGETS.map(() => true);
  private m = new Matrix4(); private q = new Quaternion(); private p = new Vector3(); private s = new Vector3();

  constructor() {
    for (const type of Object.keys(GEOMETRY) as TargetType[]) {
      const list = GROUND_TARGETS.filter((g) => g.type === type);
      const mesh = new InstancedMesh(GEOMETRY[type], planeMaterial, list.length);
      mesh.frustumCulled = false; // instances are spread over the whole map
      list.forEach((g, i) => { this.slot[g.id] = [mesh, i]; });
      this.meshes.set(type, mesh);
      this.group.add(mesh);
    }
    for (const g of GROUND_TARGETS) this.apply(g.id);
  }

  private apply(id: number): void {
    const g = GROUND_TARGETS[id], [mesh, i] = this.slot[id], up = this.alive[id];
    this.m.compose(this.p.set(g.x, g.y - 0.3, g.z), this.q.setFromAxisAngle(UP, g.rot), this.s.set(1, up ? 1 : 0.28, 1));
    mesh.setMatrixAt(i, this.m);
    mesh.setColorAt(i, up ? TINT[g.team === 0 ? 0 : g.team === 1 ? 1 : 2] : WRECK);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  isAlive(id: number): boolean { return this.alive[id]; }

  set(id: number, alive: boolean): void {
    if (this.alive[id] === alive || !GROUND_TARGETS[id]) return;
    this.alive[id] = alive;
    this.apply(id);
  }

  reset(): void { for (const g of GROUND_TARGETS) this.set(g.id, true); }
}
