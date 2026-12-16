/**
 * Renders the battle map from the shared map data. Everything is static, vertex-coloured and
 * unlit-cheap: no textures, no shadows. Scenery is instanced per island so whole islands are
 * frustum-culled together.
 */
import {
  BackSide, BoxGeometry, BufferGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide,
  Float32BufferAttribute, Group, IcosahedronGeometry, InstancedMesh, Material, Matrix4, Mesh, MeshBasicMaterial,
  MeshLambertMaterial, PlaneGeometry, Quaternion, SphereGeometry, Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { AIRFIELDS, ISLANDS, MAP_CEILING, MAP_HALF, inSite, noise2, terrainHeight, type Airfield, type Island } from '../../shared/map.ts';
import { clamp, mulberry32 } from '../../shared/math.ts';
import { SUPPLY_HALF_WIDTH, SUPPLY_OVERRUN } from '../../shared/supply.ts';
import type { QualityPreset } from '../settings.ts';
import { TEAM_BLUE, TEAM_NONE, TEAM_RED, prep } from './models.ts';

export const SKY_HORIZON = 0xc3dcee;
export const SKY_ZENITH = 0x3f86d6;
export const SUN_DIR = new Vector3(0.45, 0.75, 0.35).normalize();

const SAND = new Color(0xdcc98f), GRASS = new Color(0x639a42), FOREST = new Color(0x3f6f36);
const ROCK = new Color(0x857c70), SNOW = new Color(0xf1f4f7);
const tmpColor = new Color();

function landColor(h: number, ny: number, x: number, z: number): Color {
  const c = h < 3.5 ? SAND : ny < 0.72 && h > 30 ? ROCK : h > 780 ? SNOW : h > 500 ? ROCK : h > 190 ? FOREST : GRASS;
  return tmpColor.copy(c).multiplyScalar(0.9 + 0.12 * noise2(x * 0.011, z * 0.011));
}

function islandGeometry(is: Island, cell: number): BufferGeometry {
  const ext = is.r * 1.3;
  const n = Math.ceil((ext * 2) / cell);
  const step = (ext * 2) / n;
  const x0 = is.x - ext, z0 = is.z - ext;
  const hs = new Float32Array((n + 1) * (n + 1));
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) hs[j * (n + 1) + i] = terrainHeight(x0 + i * step, z0 + j * step);
  const pos: number[] = [], col: number[] = [];
  const tri = (ax: number, az: number, ah: number, bx: number, bz: number, bh: number, cx: number, cz: number, ch: number): void => {
    if (ah < -3 && bh < -3 && ch < -3) return; // fully under water
    // Flat-shading normal, used to paint steep faces as rock.
    const ux = bx - ax, uy = bh - ah, uz = bz - az, vx = cx - ax, vy = ch - ah, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const c = landColor((ah + bh + ch) / 3, ny / Math.hypot(nx, ny, nz), (ax + bx + cx) / 3, (az + bz + cz) / 3);
    pos.push(ax, ah, az, bx, bh, bz, cx, ch, cz);
    for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b);
  };
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const xa = x0 + i * step, xb = xa + step, za = z0 + j * step, zb = za + step;
      const a = hs[j * (n + 1) + i], b = hs[j * (n + 1) + i + 1], c = hs[(j + 1) * (n + 1) + i], d = hs[(j + 1) * (n + 1) + i + 1];
      tri(xa, za, a, xa, zb, c, xb, za, b);
      tri(xb, za, b, xa, zb, c, xb, zb, d);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

function oceanGeometry(segs: number): BufferGeometry {
  const g = new PlaneGeometry(MAP_HALF * 2.8, MAP_HALF * 2.8, segs, segs).rotateX(-Math.PI / 2);
  const p = g.getAttribute('position');
  const deep = new Color(0x1c5a86), shallow = new Color(0x3aa7b3);
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const t = clamp((terrainHeight(p.getX(i), p.getZ(i)) + 60) / 58, 0, 1);
    tmpColor.copy(deep).lerp(shallow, t * t);
    col[i * 3] = tmpColor.r; col[i * 3 + 1] = tmpColor.g; col[i * 3 + 2] = tmpColor.b;
  }
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  return g;
}

function airfieldGeometry(a: Airfield): BufferGeometry {
  const g: BufferGeometry[] = [];
  const accent = a.team === 0 ? TEAM_RED : a.team === 1 ? TEAM_BLUE : TEAM_NONE;
  // Put the buildings on the side with more island behind them.
  let side = 1, best = Infinity;
  for (const is of ISLANDS) { const d = Math.hypot(is.x - a.x, is.z - a.z); if (d < best) { best = d; side = is.x >= a.x ? 1 : -1; } }
  const box = (w: number, h: number, d: number, color: number, x: number, y: number, z: number): void => {
    g.push(prep(new BoxGeometry(w, h, d), color, [a.x + x, a.elev + y, a.z + z]));
  };
  box(a.width, 0.6, a.length, 0x3a3c40, 0, 0.3, 0);
  for (let z = -a.length / 2 + 70; z < a.length / 2 - 60; z += 60) box(1.4, 0.1, 26, 0xe8e8e8, 0, 0.62, z);
  for (const end of [-1, 1]) for (let i = -3; i <= 3; i++) if (i !== 0) box(2.6, 0.1, 30, 0xe8e8e8, (i * a.width) / 9, 0.62, end * (a.length / 2 - 28));
  box(20, 0.4, a.length * 0.8, 0x4a4c50, side * 62, 0.2, 0);
  box(120, 0.4, 230, 0x55585c, side * 132, 0.2, 0);
  for (let i = -1; i <= 1; i++) {
    g.push(prep(new CylinderGeometry(16, 16, 44, 10, 1, false, 0, Math.PI), 0x7c8270, [a.x + side * 170, a.elev, a.z + i * 72], [0, 0, Math.PI / 2]));
    box(0.6, 11, 20, 0x2e3136, side * 147.8, 5.5, i * 72);
    box(44.6, 0.6, 4, accent, side * 170, 15.9, i * 72);
  }
  const tz = a.length * 0.3;
  box(9, 24, 9, 0xb9b4a6, side * 95, 12, tz);
  box(13, 5, 13, 0x1d2a36, side * 95, 26.5, tz);
  box(14, 0.8, 14, accent, side * 95, 29.4, tz);
  for (let i = 0; i < 3; i++) g.push(prep(new CylinderGeometry(7, 7, 9, 10), 0xd9d9d4, [a.x + side * 215, a.elev + 4.5, a.z - tz + i * 18]));
  g.push(prep(new CylinderGeometry(1.2, 1.6, 14, 6), 0x8a8f96, [a.x + side * 100, a.elev + 7, a.z - tz]));
  box(10, 6, 1.2, 0xd0d4d8, side * 100, 17, -tz);
  return mergeGeometries(g)!;
}

function nearAirfield(x: number, z: number): boolean {
  return inSite(x, z, 30) || AIRFIELDS.some((a) => Math.abs(x - a.x) < 330 && Math.abs(z - a.z) < a.length * 0.6 + 80);
}

const houseGeometry = mergeGeometries([
  prep(new BoxGeometry(1, 0.6, 1), 0xddd6c6, [0, 0.3, 0]),
  prep(new ConeGeometry(0.82, 0.45, 4), 0xa34f3c, [0, 0.82, 0], [0, Math.PI / 4, 0]),
])!;
const treeGeometry = mergeGeometries([
  prep(new CylinderGeometry(0.08, 0.1, 0.5, 5), 0x6b4a2e, [0, 0.25, 0]),
  prep(new ConeGeometry(0.42, 1.3, 5), 0x4d8a3c, [0, 1.1, 0]),
])!;
const cloudGeometry = new IcosahedronGeometry(1, 0);

const m4 = new Matrix4(), q4 = new Quaternion(), p4 = new Vector3(), s4 = new Vector3();
const UP = new Vector3(0, 1, 0);

/** Scatters up to `count` instances over one island at spots the `accept` test allows. */
function scatter(
  is: Island, count: number, seed: number, geometry: BufferGeometry, material: Material,
  accept: (x: number, z: number, h: number) => boolean,
  size: (rnd: () => number) => [number, number],
  tint: (rnd: () => number, out: Color) => void,
): InstancedMesh | null {
  if (count <= 0) return null;
  const rnd = mulberry32(seed);
  const mesh = new InstancedMesh(geometry, material, count);
  let n = 0;
  for (let tries = 0; n < count && tries < count * 25; tries++) {
    const ang = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * is.r;
    const x = is.x + Math.cos(ang) * r, z = is.z + Math.sin(ang) * r;
    const h = terrainHeight(x, z);
    if (!accept(x, z, h)) continue;
    const [w, tall] = size(rnd);
    mesh.setMatrixAt(n, m4.compose(p4.set(x, h - 0.4, z), q4.setFromAxisAngle(UP, rnd() * Math.PI), s4.set(w, tall, w)));
    tint(rnd, tmpColor);
    mesh.setColorAt(n, tmpColor);
    n++;
  }
  if (n === 0) { mesh.dispose(); return null; }
  mesh.count = n;
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

/**
 * The resupply zone of one airfield as a single mesh: a painted outline on the ground and a row of
 * tall marker gates to fly between. One draw call, shown only to pilots the field will serve.
 */
function supplyGeometry(a: Airfield): BufferGeometry {
  const g: BufferGeometry[] = [];
  const hw = SUPPLY_HALF_WIDTH, hl = a.length / 2 + SUPPLY_OVERRUN, c = 0xffffff;
  const box = (w: number, h: number, d: number, x: number, y: number, z: number): void => { g.push(prep(new BoxGeometry(w, h, d), c, [a.x + x, a.elev + y, a.z + z])); };
  for (const sx of [-1, 1]) box(4, 0.5, hl * 2, sx * hw, 1, 0);
  for (const sz of [-1, 1]) box(hw * 2, 0.5, 4, 0, 1, sz * hl);
  const gates = Math.max(3, Math.round((hl * 2) / 330));
  for (let i = 0; i <= gates; i++) {
    const z = -hl + (i / gates) * hl * 2;
    for (const sx of [-1, 1]) { box(3, 46, 3, sx * hw, 23, z); box(16, 5, 3, sx * (hw - 8), 46, z); }
  }
  // A cross on each end: the usual sign for repairs.
  for (const sz of [-1, 1]) { box(34, 0.5, 9, 0, 1, sz * (hl - 40)); box(9, 0.5, 34, 0, 1, sz * (hl - 40)); }
  return mergeGeometries(g)!;
}

export class World {
  readonly group = new Group();
  private supply: Mesh[] = [];
  private supplyMat = new MeshBasicMaterial({ color: 0x66ff9a, transparent: true, opacity: 0.55, depthWrite: false, fog: false });
  private sky: Mesh;
  private sun: Mesh;
  private walls: { mesh: Mesh; mat: MeshBasicMaterial; axis: 'x' | 'z'; at: number }[] = [];
  private radius: number;

  constructor(q: QualityPreset) {
    const land = new MeshLambertMaterial({ vertexColors: true });
    const area = ISLANDS.reduce((s, is) => s + is.r * is.r, 0);
    for (const is of ISLANDS) {
      this.group.add(new Mesh(islandGeometry(is, q.cell), land));
      const share = (is.r * is.r) / area;
      const houses = scatter(is, Math.round(q.houses * share), is.seed * 77, houseGeometry, land,
        (x, z, h) => h > 4 && h < 120 && !nearAirfield(x, z) && Math.abs(terrainHeight(x + 12, z) - h) < 3 && Math.abs(terrainHeight(x, z + 12) - h) < 3,
        (rnd) => [9 + rnd() * 8, 11 + rnd() * 6],
        (rnd, c) => c.setHSL(0.08 + rnd() * 0.06, 0.25, 0.75 + rnd() * 0.2));
      const trees = scatter(is, Math.round(q.trees * share), is.seed * 131, treeGeometry, land,
        (x, z, h) => h > 5 && h < 440 && !nearAirfield(x, z) && Math.abs(terrainHeight(x + 8, z) - h) < 7,
        (rnd) => { const s = 9 + rnd() * 9; return [s, s * (0.9 + rnd() * 0.4)]; },
        (rnd, c) => c.setHSL(0.28 + rnd() * 0.08, 0.5, 0.55 + rnd() * 0.3));
      if (houses) this.group.add(houses);
      if (trees) this.group.add(trees);
    }
    for (const a of AIRFIELDS) this.group.add(new Mesh(airfieldGeometry(a), land));
    for (const a of AIRFIELDS) {
      const zone = new Mesh(supplyGeometry(a), this.supplyMat);
      zone.visible = false;
      this.supply.push(zone);
      this.group.add(zone);
    }
    this.group.add(new Mesh(oceanGeometry(q.level === 'low' ? 56 : 96), land));
    // A plain apron of deep water out to the horizon.
    const far = new Mesh(new PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2), new MeshLambertMaterial({ color: 0x1c5a86 }));
    far.position.y = -3;
    this.group.add(far);

    const rnd = mulberry32(4242);
    const blobs = q.clouds * 4;
    const clouds = new InstancedMesh(cloudGeometry, new MeshLambertMaterial({ color: 0xffffff, emissive: 0x9aa6b3, flatShading: true }), blobs);
    for (let i = 0; i < q.clouds; i++) {
      const cx = (rnd() - 0.5) * 15000, cy = 1500 + rnd() * 900, cz = (rnd() - 0.5) * 15000;
      for (let k = 0; k < 4; k++) {
        p4.set(cx + (rnd() - 0.5) * 420, cy + (rnd() - 0.5) * 60, cz + (rnd() - 0.5) * 320);
        clouds.setMatrixAt(i * 4 + k, m4.compose(p4, q4.setFromAxisAngle(UP, rnd() * 6), s4.set(170 + rnd() * 170, 55 + rnd() * 45, 140 + rnd() * 140)));
      }
    }
    this.group.add(clouds);

    // Sky dome with a horizon-to-zenith gradient; it follows the camera.
    this.radius = q.viewDist * 0.95;
    const dome = new SphereGeometry(1, 20, 10);
    const dp = dome.getAttribute('position');
    const horizon = new Color(SKY_HORIZON), zenith = new Color(SKY_ZENITH);
    const dc = new Float32Array(dp.count * 3);
    for (let i = 0; i < dp.count; i++) {
      tmpColor.copy(horizon).lerp(zenith, Math.pow(clamp(dp.getY(i), 0, 1), 0.55));
      dc[i * 3] = tmpColor.r; dc[i * 3 + 1] = tmpColor.g; dc[i * 3 + 2] = tmpColor.b;
    }
    dome.setAttribute('color', new Float32BufferAttribute(dc, 3));
    this.sky = new Mesh(dome, new MeshBasicMaterial({ vertexColors: true, side: BackSide, fog: false, depthWrite: false }));
    this.sky.scale.setScalar(this.radius);
    this.sky.renderOrder = -2;
    this.sky.frustumCulled = false;
    this.sun = new Mesh(new CircleGeometry(1, 20), new MeshBasicMaterial({ color: 0xfff3c8, fog: false, depthWrite: false }));
    this.sun.scale.setScalar(this.radius * 0.045);
    this.sun.renderOrder = -1;
    this.sun.frustumCulled = false;
    this.group.add(this.sky, this.sun);

    // Red curtains mark the edge of the combat area; they fade in as a pilot approaches.
    const wallGeo = new PlaneGeometry(MAP_HALF * 2, MAP_CEILING + 400);
    for (const [axis, at] of [['x', -MAP_HALF], ['x', MAP_HALF], ['z', -MAP_HALF], ['z', MAP_HALF]] as const) {
      const mat = new MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0, side: DoubleSide, depthWrite: false, fog: false });
      const mesh = new Mesh(wallGeo, mat);
      mesh.position.set(axis === 'x' ? at : 0, (MAP_CEILING + 400) / 2, axis === 'z' ? at : 0);
      if (axis === 'x') mesh.rotation.y = Math.PI / 2;
      mesh.visible = false;
      this.group.add(mesh);
      this.walls.push({ mesh, mat, axis, at });
    }
  }

  /** `open` has bit i set when airfield i will resupply the player; `pulse` (0..1) brightens the markers while it is doing so. */
  update(camera: Vector3, player: Vector3 | null, open = 0, pulse = 0): void {
    for (let i = 0; i < this.supply.length; i++) this.supply[i].visible = (open & (1 << i)) !== 0;
    this.supplyMat.opacity = 0.42 + 0.4 * pulse;
    this.sky.position.copy(camera);
    this.sun.position.copy(camera).addScaledVector(SUN_DIR, this.radius * 0.9);
    this.sun.lookAt(camera);
    for (const w of this.walls) {
      const d = player ? Math.abs((w.axis === 'x' ? player.x : player.z) - w.at) : Infinity;
      w.mat.opacity = 0.3 * clamp(1 - d / 1300, 0, 1);
      w.mesh.visible = w.mat.opacity > 0.01;
    }
  }

  dispose(): void {
    const shared = new Set<BufferGeometry>([houseGeometry, treeGeometry, cloudGeometry]);
    this.group.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      if (!shared.has(mesh.geometry)) mesh.geometry.dispose();
      (mesh.material as Material).dispose();
      if (mesh instanceof InstancedMesh) mesh.dispose();
    });
  }
}
