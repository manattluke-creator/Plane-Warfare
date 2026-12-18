/**
 * What makes the event map Christmas: fairy lights on every village, a great tree in each square, Santa's
 * workshop at the North Pole, golden markers along the sleigh's route and falling snow. All of it is a
 * handful of draw calls: the lights and markers are instanced, the buildings are one mesh, the snow is one
 * set of points that follows the camera.
 */
import {
  BoxGeometry, BufferGeometry, Color, ConeGeometry, CylinderGeometry, Float32BufferAttribute, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial,
  OctahedronGeometry, Points, PointsMaterial, Quaternion, SphereGeometry, TorusGeometry, Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GROUND_TARGETS, SITES, terrainHeight } from '../../shared/map.ts';
import { SANTA_STOPS, pathAt, santaPath } from '../../shared/xmas.ts';
import type { QualityPreset } from '../settings.ts';
import { bakeDaylight } from './light.ts';
import { prep } from './models.ts';

type V3 = [number, number, number];
const LIGHTS = [0xff3b30, 0x34d058, 0xffd23f, 0x3aa0ff, 0xffffff, 0xff7bd0];
const RED = 0xb3262d, SNOW = 0xf4f6f8, GREEN = 0x1f6b3a, GOLD = 0xffd04a, BRICK = 0x7a3b2e, WOOD = 0x6b4a2e;
const SNOW_BOX = 260;
const m4 = new Matrix4(), q4 = new Quaternion(), p4 = new Vector3(), s4 = new Vector3(), dir = new Vector3(), FWD = new Vector3(0, 0, 1), tint = new Color();
const wrap = (v: number): number => ((v % SNOW_BOX) + SNOW_BOX) % SNOW_BOX - SNOW_BOX / 2;

/** A Christmas tree `k` times the usual size standing at (x, y, z), with a star on top. */
function tree(out: BufferGeometry[], x: number, y: number, z: number, k: number): void {
  out.push(prep(new CylinderGeometry(2.2 * k, 2.6 * k, 8 * k, 6), WOOD, [x, y + 4 * k, z]));
  for (const [r, h, at] of [[16, 22, 17], [12, 18, 30], [8, 15, 41]]) {
    out.push(prep(new ConeGeometry(r * k, h * k, 7), GREEN, [x, y + at * k, z]));
    out.push(prep(new ConeGeometry(r * k * 0.55, h * k * 0.5, 7), SNOW, [x, y + (at + h * 0.27) * k, z]));
  }
  out.push(prep(new OctahedronGeometry(3.6 * k, 0), GOLD, [x, y + 52 * k, z]));
}

/** A candy cane pole: red and white bands, `h` tall. */
function cane(out: BufferGeometry[], x: number, y: number, z: number, r: number, h: number): void {
  for (let i = 0; i < 8; i++) out.push(prep(new CylinderGeometry(r, r, h / 8, 6), i % 2 ? SNOW : 0xd62f36, [x, y + (i + 0.5) * (h / 8), z]));
}

/** Santa's workshop, its tower and the Pole itself, centred on (x, z). Sunk a little so it sits on sloping ground. */
function workshop(out: BufferGeometry[], x: number, z: number): void {
  const y = terrainHeight(x, z) - 6;
  const box = (w: number, h: number, d: number, c: number, at: V3): void => { out.push(prep(new BoxGeometry(w, h, d), c, [x + at[0], y + at[1], z + at[2]])); };
  const roof = (w: number, h: number, d: number, c: number, at: V3): void => { out.push(prep(new ConeGeometry(1, 1, 4), c, [x + at[0], y + at[1], z + at[2]], [0, Math.PI / 4, 0], [w * 0.74, h, d * 0.74])); };
  box(70, 32, 44, RED, [0, 16, 0]); roof(70, 20, 44, SNOW, [0, 42, 0]);
  box(72, 3, 46, SNOW, [0, 8, 0]); box(14, 18, 2, WOOD, [0, 15, 22.5]); box(18, 3, 3, GOLD, [0, 26, 22.5]);
  for (const sx of [-22, 22]) { box(9, 9, 1.5, 0xffe9a8, [sx, 20, 22.3]); box(6, 16, 6, BRICK, [sx, 46, -6]); box(7.5, 2.5, 7.5, SNOW, [sx, 55, -6]); }
  box(18, 54, 18, RED, [-46, 27, 2]); roof(20, 22, 20, SNOW, [-46, 65, 2]); box(8, 8, 1.5, 0xffe9a8, [-46, 40, 11.3]);
  out.push(prep(new OctahedronGeometry(3.2, 0), GOLD, [x - 46, y + 79, z + 2]));
  box(38, 20, 30, 0x2f7d4f, [52, 10, 4]); roof(38, 14, 30, SNOW, [52, 27, 4]);
  for (const sx of [-11, 11]) cane(out, x + sx, y + 6, z + 27, 1.3, 20);
  // The Pole.
  cane(out, x + 6, y + 6, z + 62, 1.7, 36);
  out.push(prep(new SphereGeometry(4, 8, 6), GOLD, [x + 6, y + 45, z + 62]));
  // Presents waiting to be loaded.
  [[-20, 40, 0x2f6fd8], [-8, 46, 0x2e9e4f], [22, 42, 0xd8a020], [32, 50, 0x8a3fb0]].forEach(([dx, dz, c], i) => {
    const s = 6 + (i % 2) * 2;
    box(s, s, s, c, [dx, 6 + s / 2, dz]); box(s + 0.3, s + 0.3, 1.2, i % 2 ? SNOW : GOLD, [dx, 6 + s / 2, dz]); box(1.2, s + 0.3, s + 0.3, i % 2 ? SNOW : GOLD, [dx, 6 + s / 2, dz]);
  });
}

export class Festive {
  readonly group = new Group();
  private strings: MeshBasicMaterial[] = [];
  private snow: Points | null = null;
  private flakes = new Float32Array(0);

  constructor(q: QualityPreset) {
    const villages = SITES.filter((s) => s.kind === 'village'), solid: BufferGeometry[] = [];
    // Fairy lights: round each village, on the corners of its houses and spiralling up its tree.
    const lamps: V3[] = [], thin = q.level === 'low' ? 2 : 1;
    villages.forEach((s, vi) => {
      const big = vi === 0 ? 1.35 : 1;
      tree(solid, s.x, s.y, s.z, big);
      for (let k = 0; k < 16; k++) { const a = k * 1.9, up = (6 + k * 2.6) * big, r = (17 - k * 0.95) * big; lamps.push([s.x + Math.cos(a) * r, s.y + up, s.z + Math.sin(a) * r]); }
      for (let k = 0; k < 30; k++) { const a = (k / 30) * Math.PI * 2, x = s.x + Math.cos(a) * (s.r - 10), z = s.z + Math.sin(a) * (s.r - 10); lamps.push([x, terrainHeight(x, z) + 6, z]); }
      const homes: [number, number][] = s.decor.map((d) => [d[0], d[1]]);
      for (const id of s.targets) { const g = GROUND_TARGETS[id]; if (g.type === 'house' || g.type === 'depot') homes.push([g.x, g.z]); }
      for (const [hx, hz] of homes) for (const [ex, ez] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) lamps.push([hx + ex * 8, terrainHeight(hx, hz) + 8, hz + ez * 8]);
    });
    const np = villages[0];
    if (np) workshop(solid, np.x + np.r + 95, np.z - 30);
    if (solid.length) this.group.add(new Mesh(bakeDaylight(mergeGeometries(solid)!), new MeshBasicMaterial({ vertexColors: true })));

    // Two strings that brighten in turn, so the lights twinkle without touching a single instance.
    const bulb = new OctahedronGeometry(1, 0);
    for (const half of [0, 1]) {
      const mine = lamps.filter((_l, i) => i % thin === 0 && (Math.floor(i / thin) & 1) === half);
      if (!mine.length) continue;
      const mat = new MeshBasicMaterial({ color: 0xffffff }), mesh = new InstancedMesh(half ? bulb.clone() : bulb, mat, mine.length);
      mine.forEach((l, i) => {
        mesh.setMatrixAt(i, m4.compose(p4.set(l[0], l[1], l[2]), q4.identity(), s4.setScalar(2.6)));
        mesh.setColorAt(i, tint.set(LIGHTS[(i * 7 + half * 3) % LIGHTS.length]));
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      this.strings.push(mat);
      this.group.add(mesh);
    }

    // The route: a gold marker every 400 m at the height the sleigh flies, and a ring to fly through over each village.
    const path = santaPath(terrainHeight), n = Math.floor(path.length / 400);
    const marks = new InstancedMesh(new OctahedronGeometry(1, 0), new MeshBasicMaterial({ color: GOLD, transparent: true, opacity: 0.9, depthWrite: false }), n);
    for (let i = 0; i < n; i++) marks.setMatrixAt(i, m4.compose(pathAt(path, (i + 0.5) * 400, p4), q4.identity(), s4.set(6, 9, 6)));
    marks.instanceMatrix.needsUpdate = true;
    marks.frustumCulled = false;
    this.group.add(marks);
    const rings: BufferGeometry[] = [];
    SANTA_STOPS.forEach((_s, i) => {
      const d = (i / (SANTA_STOPS.length - 1)) * path.length;
      // The stops are not evenly spaced along the curve: find the sample nearest this village.
      let best = d, bd = Infinity;
      for (let k = 0; k <= path.length; k += path.step) { pathAt(path, k, p4); const dd = Math.hypot(p4.x - SANTA_STOPS[i][0], p4.z - SANTA_STOPS[i][1]); if (dd < bd) { bd = dd; best = k; } }
      pathAt(path, best, p4, dir);
      const ring = new TorusGeometry(60, 2.4, 6, 24);
      ring.applyMatrix4(m4.compose(p4, q4.setFromUnitVectors(FWD, dir.setY(0).normalize()), s4.setScalar(1)));
      rings.push(prep(ring, i % 2 ? 0xff4a4a : GOLD));
    });
    this.group.add(new Mesh(mergeGeometries(rings)!, new MeshBasicMaterial({ vertexColors: true })));

    // Snowfall: points in a box that travels with the camera, each wrapping round as it leaves.
    const count = Math.round(650 * q.particles);
    if (count > 0) {
      this.flakes = new Float32Array(count * 3);
      for (let i = 0; i < this.flakes.length; i++) this.flakes[i] = Math.random() * SNOW_BOX;
      const geo = new BufferGeometry();
      geo.setAttribute('position', new Float32BufferAttribute(new Float32Array(count * 3), 3));
      this.snow = new Points(geo, new PointsMaterial({ color: 0xffffff, size: 0.9, sizeAttenuation: true, transparent: true, opacity: 0.85, depthWrite: false, fog: false }));
      this.snow.frustumCulled = false;
      this.snow.renderOrder = 7;
      this.group.add(this.snow);
    }
  }

  update(camera: Vector3): void {
    const t = performance.now() / 1000;
    this.strings.forEach((m, i) => m.color.setScalar(0.72 + 0.28 * Math.sin(t * 3.2 + i * Math.PI)));
    if (!this.snow) return;
    const attr = this.snow.geometry.getAttribute('position'), a = attr.array as Float32Array, f = this.flakes;
    for (let i = 0; i < f.length; i += 3) {
      a[i] = camera.x + wrap(f[i] + t * 3 - camera.x);
      a[i + 1] = camera.y + wrap(f[i + 1] - t * 11 - camera.y);
      a[i + 2] = camera.z + wrap(f[i + 2] + Math.sin(t * 0.4 + f[i]) * 2 - camera.z);
    }
    attr.needsUpdate = true;
  }

  /** Meshes are disposed with the rest of the world; the snow is not a mesh, so it is done here. */
  dispose(): void {
    if (!this.snow) return;
    this.snow.geometry.dispose();
    (this.snow.material as PointsMaterial).dispose();
  }
}
