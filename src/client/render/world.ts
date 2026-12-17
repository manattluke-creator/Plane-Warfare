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
import { AIRFIELDS, ISLANDS, MAP, MAP_CEILING, MAP_HALF, SITES, airfieldSide, inSite, noise2, terrainHeight, type Airfield } from '../../shared/map.ts';
import { clamp, mulberry32 } from '../../shared/math.ts';
import { SUPPLY_HALF_WIDTH, SUPPLY_OVERRUN } from '../../shared/supply.ts';
import type { QualityPreset } from '../settings.ts';
import { TEAM_BLUE, TEAM_NONE, TEAM_RED, prep } from './models.ts';

export const SUN_DIR = new Vector3(0.45, 0.75, 0.35).normalize();
/** How far the modelled ground of a land map reaches; beyond it a plain runs to the horizon. */
const LAND_HALF = 5900;

const tmpColor = new Color();
const hues = new Map<number, Color>();
const hue = (hex: number): Color => { let c = hues.get(hex); if (!c) hues.set(hex, (c = new Color(hex))); return c; };

/** Ground colour by height and steepness, from the current map's palette. */
function landColor(h: number, ny: number, x: number, z: number): Color {
  const L = MAP.look;
  let c = h < L.shoreAt ? L.shore : ny < 0.72 && h > 30 ? L.rock : h > L.peakAt ? L.peak : h > L.rockAt ? L.rock : h > L.uplandAt ? L.upland : L.ground;
  // A frozen lake is a level sheet of ice.
  for (const l of MAP.lakes) if (Math.abs(h - l.level) < 1.5 && Math.hypot(x - l.x, z - l.z) < l.r) { c = L.ice; break; }
  return tmpColor.copy(hue(c)).multiplyScalar(0.9 + 0.12 * noise2(x * 0.011, z * 0.011));
}

/**
 * One rectangle of terrain as flat-shaded triangles. `skirt` adds a wall hanging from the edges, so
 * neighbouring patches of different resolution never show a gap between them.
 */
function patchGeometry(x0: number, z0: number, w: number, d: number, cell: number, skirt = 0): BufferGeometry {
  const nx = Math.max(1, Math.ceil(w / cell)), nz = Math.max(1, Math.ceil(d / cell));
  const sx = w / nx, sz = d / nz;
  const hs = new Float32Array((nx + 1) * (nz + 1));
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) hs[j * (nx + 1) + i] = terrainHeight(x0 + i * sx, z0 + j * sz);
  const pos: number[] = [], col: number[] = [];
  const tri = (ax: number, az: number, ah: number, bx: number, bz: number, bh: number, cx: number, cz: number, ch: number): void => {
    if (ah < -3 && bh < -3 && ch < -3) return; // fully under water
    // Flat-shading normal, used to paint steep faces as rock.
    const ux = bx - ax, uy = bh - ah, uz = bz - az, vx = cx - ax, vy = ch - ah, vz = cz - az;
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const c = landColor((ah + bh + ch) / 3, fy / Math.hypot(fx, fy, fz), (ax + bx + cx) / 3, (az + bz + cz) / 3);
    pos.push(ax, ah, az, bx, bh, bz, cx, ch, cz);
    for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b);
  };
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const xa = x0 + i * sx, xb = xa + sx, za = z0 + j * sz, zb = za + sz;
      const a = hs[j * (nx + 1) + i], b = hs[j * (nx + 1) + i + 1], c = hs[(j + 1) * (nx + 1) + i], e = hs[(j + 1) * (nx + 1) + i + 1];
      tri(xa, za, a, xa, zb, c, xb, za, b);
      tri(xb, za, b, xa, zb, c, xb, zb, e);
    }
  }
  if (skirt > 0) {
    const wall = (ax: number, az: number, ah: number, bx: number, bz: number, bh: number): void => {
      const c = landColor((ah + bh) / 2, 1, (ax + bx) / 2, (az + bz) / 2);
      pos.push(ax, ah, az, bx, bh, bz, ax, ah - skirt, az, bx, bh, bz, bx, bh - skirt, bz, ax, ah - skirt, az);
      for (let k = 0; k < 6; k++) col.push(c.r, c.g, c.b);
    };
    for (let i = 0; i < nx; i++) {
      wall(x0 + (i + 1) * sx, z0, hs[i + 1], x0 + i * sx, z0, hs[i]);
      wall(x0 + i * sx, z0 + d, hs[nz * (nx + 1) + i], x0 + (i + 1) * sx, z0 + d, hs[nz * (nx + 1) + i + 1]);
    }
    for (let j = 0; j < nz; j++) {
      wall(x0, z0 + j * sz, hs[j * (nx + 1)], x0, z0 + (j + 1) * sz, hs[(j + 1) * (nx + 1)]);
      wall(x0 + w, z0 + (j + 1) * sz, hs[(j + 1) * (nx + 1) + nx], x0 + w, z0 + j * sz, hs[j * (nx + 1) + nx]);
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
  const sea = MAP.look.sea ?? [0x1c5a86, 0x3aa7b3], deep = new Color(sea[0]), shallow = new Color(sea[1]);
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
  // The buildings stand on the side with more land behind them.
  const side = airfieldSide(a);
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

/** True on the level ice of a frozen lake. */
function onIce(x: number, z: number, h: number): boolean {
  for (const l of MAP.lakes) if (Math.abs(h - l.level) < 2 && Math.hypot(x - l.x, z - l.z) < l.r * 1.1) return true;
  return false;
}

function nearAirfield(x: number, z: number): boolean {
  return inSite(x, z, 30) || AIRFIELDS.some((a) => Math.abs(x - a.x) < 330 && Math.abs(z - a.z) < a.length * 0.6 + 80);
}

const houseGeometry = mergeGeometries([
  prep(new BoxGeometry(1, 0.6, 1), 0xddd6c6, [0, 0.3, 0]),
  prep(new ConeGeometry(0.82, 0.45, 4), 0xa34f3c, [0, 0.82, 0], [0, Math.PI / 4, 0]),
])!;
/** Flat-roofed desert house with a low parapet. */
const adobeGeometry = mergeGeometries([
  prep(new BoxGeometry(1, 0.55, 1), 0xd8c19a, [0, 0.275, 0]),
  prep(new BoxGeometry(1.08, 0.1, 1.08), 0xb99b72, [0, 0.6, 0]),
  prep(new BoxGeometry(0.4, 0.3, 0.4), 0xcdb48c, [0.25, 0.75, -0.2]),
])!;
/** Log cabin under a steep snow-covered roof. */
const cabinGeometry = mergeGeometries([
  prep(new BoxGeometry(1, 0.5, 0.9), 0x7a5a40, [0, 0.25, 0]),
  prep(new ConeGeometry(0.85, 0.6, 4), 0xf4f6f8, [0, 0.8, 0], [0, Math.PI / 4, 0]),
])!;
const treeGeometry = mergeGeometries([
  prep(new CylinderGeometry(0.08, 0.1, 0.5, 5), 0x6b4a2e, [0, 0.25, 0]),
  prep(new ConeGeometry(0.42, 1.3, 5), 0x4d8a3c, [0, 1.1, 0]),
])!;
/** Snow-laden pine: dark boughs under a white cap. */
const pineGeometry = mergeGeometries([
  prep(new CylinderGeometry(0.07, 0.09, 0.4, 5), 0x4f3a28, [0, 0.2, 0]),
  prep(new ConeGeometry(0.44, 0.9, 5), 0x2f5a45, [0, 0.8, 0]),
  prep(new ConeGeometry(0.28, 0.75, 5), 0xeef2f5, [0, 1.35, 0]),
])!;
const palmGeometry = mergeGeometries([
  prep(new CylinderGeometry(0.05, 0.08, 1.1, 5), 0x8a6f4a, [0, 0.55, 0], [0, 0, 0.12]),
  prep(new ConeGeometry(0.55, 0.22, 6), 0x3f9a45, [-0.07, 1.16, 0]),
  prep(new ConeGeometry(0.3, 0.3, 5), 0x58b04c, [-0.07, 1.26, 0]),
])!;
/** Desert scrub: a weathered boulder with a clump of brush. */
const rockGeometry = mergeGeometries([
  prep(new IcosahedronGeometry(0.5, 0), 0x9a7050, [0, 0.22, 0], [0.4, 0.3, 0], [1, 0.6, 0.8]),
  prep(new ConeGeometry(0.22, 0.4, 4), 0x7f8a4a, [0.45, 0.2, 0.2]),
])!;
const cloudGeometry = new IcosahedronGeometry(1, 0);
const SHARED = new Set<BufferGeometry>([houseGeometry, adobeGeometry, cabinGeometry, treeGeometry, pineGeometry, palmGeometry, rockGeometry, cloudGeometry]);

const m4 = new Matrix4(), q4 = new Quaternion(), p4 = new Vector3(), s4 = new Vector3();
const UP = new Vector3(0, 1, 0);

/** Scatters up to `count` instances at spots `pick` proposes and the `accept` test allows. */
function scatter(
  pick: (rnd: () => number) => [number, number], count: number, seed: number, geometry: BufferGeometry, material: Material,
  accept: (x: number, z: number, h: number) => boolean,
  size: (rnd: () => number) => [number, number],
  tint: (rnd: () => number, out: Color) => void,
): InstancedMesh | null {
  if (count <= 0) return null;
  const rnd = mulberry32(seed);
  const mesh = new InstancedMesh(geometry, material, count);
  let n = 0;
  for (let tries = 0; n < count && tries < count * 25; tries++) {
    const [x, z] = pick(rnd);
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

/** What grows and what people build on each kind of map: [homes, trees] with their sizes and colours. */
const SCENERY = {
  temperate: {
    house: houseGeometry, tree: treeGeometry, trees: 1, maxTree: 440,
    houseTint: (rnd: () => number, c: Color): void => { c.setHSL(0.08 + rnd() * 0.06, 0.25, 0.75 + rnd() * 0.2); },
    treeSize: (rnd: () => number): [number, number] => { const s = 9 + rnd() * 9; return [s, s * (0.9 + rnd() * 0.4)]; },
    treeTint: (rnd: () => number, c: Color): void => { c.setHSL(0.28 + rnd() * 0.08, 0.5, 0.55 + rnd() * 0.3); },
  },
  tropical: {
    house: houseGeometry, tree: palmGeometry, trees: 1, maxTree: 130,
    houseTint: (rnd: () => number, c: Color): void => { c.setHSL(0.1 + rnd() * 0.05, 0.35, 0.7 + rnd() * 0.2); },
    treeSize: (rnd: () => number): [number, number] => { const s = 13 + rnd() * 8; return [s, s * (0.9 + rnd() * 0.5)]; },
    treeTint: (rnd: () => number, c: Color): void => { c.setHSL(0.3 + rnd() * 0.05, 0.3, 0.8 + rnd() * 0.2); },
  },
  desert: {
    house: adobeGeometry, tree: rockGeometry, trees: 0.55, maxTree: 300,
    houseTint: (rnd: () => number, c: Color): void => { c.setHSL(0.09 + rnd() * 0.03, 0.3, 0.72 + rnd() * 0.22); },
    treeSize: (rnd: () => number): [number, number] => { const s = 8 + rnd() * 16; return [s, s * (0.7 + rnd() * 0.6)]; },
    treeTint: (rnd: () => number, c: Color): void => { c.setHSL(0.07 + rnd() * 0.03, 0.2, 0.7 + rnd() * 0.3); },
  },
  snow: {
    house: cabinGeometry, tree: pineGeometry, trees: 1, maxTree: 300,
    houseTint: (rnd: () => number, c: Color): void => { c.setHSL(0.07, 0.15, 0.8 + rnd() * 0.2); },
    treeSize: (rnd: () => number): [number, number] => { const s = 10 + rnd() * 9; return [s, s * (1 + rnd() * 0.5)]; },
    treeTint: (rnd: () => number, c: Color): void => { c.setHSL(0.4, 0.1, 0.8 + rnd() * 0.2); },
  },
};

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
    const land = new MeshLambertMaterial({ vertexColors: true }), look = MAP.look, sc = SCENERY[look.scenery];
    const flat = (x: number, z: number, h: number, d: number, by: number): boolean => Math.abs(terrainHeight(x + d, z) - h) < by && Math.abs(terrainHeight(x, z + d) - h) < by;
    const houseOk = (x: number, z: number, h: number): boolean => h > 4 && h < 400 && !nearAirfield(x, z) && flat(x, z, h, 12, 3) && !onIce(x, z, h);
    const treeOk = (x: number, z: number, h: number): boolean => h > 5 && h < sc.maxTree && !nearAirfield(x, z) && Math.abs(terrainHeight(x + 8, z) - h) < 7 && !onIce(x, z, h);
    const add = (m: InstancedMesh | null): void => { if (m) this.group.add(m); };
    if (MAP.sea) {
      const area = ISLANDS.reduce((s, is) => s + is.r * is.r, 0);
      for (const is of ISLANDS) {
        const ext = is.r * 1.3;
        this.group.add(new Mesh(patchGeometry(is.x - ext, is.z - ext, ext * 2, ext * 2, q.cell), land));
        const share = (is.r * is.r) / area;
        const pick = (rnd: () => number): [number, number] => { const ang = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * is.r; return [is.x + Math.cos(ang) * r, is.z + Math.sin(ang) * r]; };
        add(scatter(pick, Math.round(q.houses * share), is.seed * 77, sc.house, land, (x, z, h) => houseOk(x, z, h) && h < 120, (rnd) => [9 + rnd() * 8, 11 + rnd() * 6], sc.houseTint));
        add(scatter(pick, Math.round(q.trees * share * sc.trees), is.seed * 131, sc.tree, land, treeOk, sc.treeSize, sc.treeTint));
      }
      this.group.add(new Mesh(oceanGeometry(q.level === 'low' ? 56 : 96), land));
    } else {
      // Land from edge to edge: a grid of patches, coarser where the ground is nearly level. Each is culled on its own.
      const N = 4, size = (LAND_HALF * 2) / N;
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const x0 = -LAND_HALF + i * size, z0 = -LAND_HALF + j * size;
        let lo = Infinity, hi = -Infinity;
        for (let a = 0; a <= 8; a++) for (let b = 0; b <= 8; b++) { const h = terrainHeight(x0 + (a / 8) * size, z0 + (b / 8) * size); lo = Math.min(lo, h); hi = Math.max(hi, h); }
        this.group.add(new Mesh(patchGeometry(x0, z0, size, size, q.cell * (hi - lo < 70 ? 2.6 : 1.5), 45), land));
      }
      // Homes gather round the towns and bases; trees and rocks are spread over four quarters of the map.
      const towns = SITES.filter((s) => s.kind === 'town' || s.kind === 'airbase' || s.kind === 'camp' || s.kind === 'supply');
      towns.forEach((t, i) => {
        const pick = (rnd: () => number): [number, number] => { const ang = rnd() * Math.PI * 2, r = t.r + 40 + Math.sqrt(rnd()) * (t.kind === 'town' ? 620 : 380); return [t.x + Math.cos(ang) * r, t.z + Math.sin(ang) * r]; };
        add(scatter(pick, Math.round((q.houses * (t.kind === 'town' ? 2.2 : 0.6)) / towns.length), 900 + i * 77, sc.house, land, houseOk, (rnd) => [10 + rnd() * 9, 11 + rnd() * 6], sc.houseTint));
      });
      for (let k = 0; k < 4; k++) {
        const qx = k % 2 ? 0 : -MAP_HALF, qz = k < 2 ? -MAP_HALF : 0;
        const pick = (rnd: () => number): [number, number] => [qx + rnd() * MAP_HALF, qz + rnd() * MAP_HALF];
        // Woods and scrub grow in drifts, not evenly.
        add(scatter(pick, Math.round((q.trees * sc.trees) / 4), 3000 + k * 131, sc.tree, land, (x, z, h) => treeOk(x, z, h) && noise2(x * 0.0017 + 40, z * 0.0017) > -0.15, sc.treeSize, sc.treeTint));
      }
    }
    for (const a of AIRFIELDS) this.group.add(new Mesh(airfieldGeometry(a), land));
    for (const a of AIRFIELDS) {
      const zone = new Mesh(supplyGeometry(a), this.supplyMat);
      zone.visible = false;
      this.supply.push(zone);
      this.group.add(zone);
    }
    // A plain apron of deep water, sand or snow out to the horizon.
    const far = new Mesh(new PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2), new MeshLambertMaterial({ color: look.far }));
    far.position.y = MAP.sea ? -3 : terrainHeight(9000, 9000) - 1.5;
    this.group.add(far);

    const rnd = mulberry32(4242);
    const puffs = Math.max(2, Math.round(q.clouds * look.clouds)), blobs = puffs * 4;
    const clouds = new InstancedMesh(cloudGeometry, new MeshLambertMaterial({ color: 0xffffff, emissive: 0x9aa6b3, flatShading: true }), blobs);
    for (let i = 0; i < puffs; i++) {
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
    const horizon = new Color(look.skyHorizon), zenith = new Color(look.skyZenith);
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
    this.group.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      if (!SHARED.has(mesh.geometry)) mesh.geometry.dispose();
      (mesh.material as Material).dispose();
      if (mesh instanceof InstancedMesh) mesh.dispose();
    });
  }
}
