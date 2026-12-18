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
import { AIRFIELDS, ISLANDS, MAP, MAP_CEILING, MAP_HALF, SITES, airfieldSide, inSite, noise2, terrainHeight, type Airfield, type NavalBase } from '../../shared/map.ts';
import { FLAT_LIGHT, SUN_DIR, bakeDaylight } from './light.ts';
import { LAND_HALF, planFor, terrainGeometries } from './terrain.ts';
import { clamp, mulberry32 } from '../../shared/math.ts';
import { SUPPLY_HALF_WIDTH, SUPPLY_OVERRUN } from '../../shared/supply.ts';
import { NAVAL_RADIUS } from '../../shared/ship.ts';
import type { QualityPreset } from '../settings.ts';
import { TEAM_NONE, prep } from './models.ts';
import { Festive } from './festive.ts';

const tmpColor = new Color();

function oceanGeometry(segs: number): BufferGeometry {
  const g = new PlaneGeometry(MAP_HALF * 2.8, MAP_HALF * 2.8, segs, segs).rotateX(-Math.PI / 2);
  const p = g.getAttribute('position');
  const sea = MAP.look.sea ?? [0x1c5a86, 0x3aa7b3], deep = new Color(sea[0]), shallow = new Color(sea[1]);
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const t = clamp((terrainHeight(p.getX(i), p.getZ(i)) + 60) / 58, 0, 1);
    tmpColor.copy(deep).lerp(shallow, t * t);
    col[i * 3] = tmpColor.r * FLAT_LIGHT.r; col[i * 3 + 1] = tmpColor.g * FLAT_LIGHT.g; col[i * 3 + 2] = tmpColor.b * FLAT_LIGHT.b;
  }
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  return g;
}

/**
 * One airfield in three layers: the paved slabs, the paint on them, and everything that stands up.
 * Slabs and paint lie almost in the plane of the ground, so each is drawn with its own depth offset
 * (see `paving`) and the three never flicker against each other or the terrain, however far away.
 */
function airfieldGeometry(a: Airfield, slabs: BufferGeometry[], paint: BufferGeometry[], solid: BufferGeometry[]): void {
  // The trim is the same on every field: whose field it is depends on who is looking, and the bands round the
  // sites, the markers and the minimap say that (blue for the pilot's own side, red for the other).
  const accent = TEAM_NONE;
  // The buildings stand on the side with more land behind them.
  const side = airfieldSide(a);
  const flat = (into: BufferGeometry[], w: number, d: number, color: number, x: number, y: number, z: number): void => {
    into.push(prep(new PlaneGeometry(w, d), color, [a.x + x, a.elev + y, a.z + z], [-Math.PI / 2, 0, 0]));
  };
  const box = (w: number, h: number, d: number, color: number, x: number, y: number, z: number): void => {
    solid.push(prep(new BoxGeometry(w, h, d), color, [a.x + x, a.elev + y, a.z + z]));
  };
  // The runway keeps its 0.6 m kerb (aircraft roll on its top); taxiway and apron are paint-thin.
  box(a.width, 0.6, a.length, 0x3a3c40, 0, 0.3, 0);
  for (let z = -a.length / 2 + 70; z < a.length / 2 - 60; z += 60) flat(paint, 1.4, 26, 0xe8e8e8, 0, 0.62, z);
  for (const end of [-1, 1]) for (let i = -3; i <= 3; i++) if (i !== 0) flat(paint, 2.6, 30, 0xe8e8e8, (i * a.width) / 9, 0.62, end * (a.length / 2 - 28));
  flat(slabs, 20, a.length * 0.8, 0x4a4c50, side * 62, 0.2, 0);
  flat(slabs, 120, 230, 0x55585c, side * 132, 0.2, 0);
  for (let i = -1; i <= 1; i++) {
    solid.push(prep(new CylinderGeometry(16, 16, 44, 10, 1, false, 0, Math.PI), 0x7c8270, [a.x + side * 170, a.elev, a.z + i * 72], [0, 0, Math.PI / 2]));
    box(0.6, 11, 20, 0x2e3136, side * 147.8, 5.5, i * 72);
    box(44.6, 0.6, 4, accent, side * 170, 15.9, i * 72);
  }
  const tz = a.length * 0.3;
  box(9, 24, 9, 0xb9b4a6, side * 95, 12, tz);
  box(13, 5, 13, 0x1d2a36, side * 95, 26.5, tz);
  box(14, 0.8, 14, accent, side * 95, 29.4, tz);
  for (let i = 0; i < 3; i++) solid.push(prep(new CylinderGeometry(7, 7, 9, 10), 0xd9d9d4, [a.x + side * 215, a.elev + 4.5, a.z - tz + i * 18]));
  solid.push(prep(new CylinderGeometry(1.2, 1.6, 14, 6), 0x8a8f96, [a.x + side * 100, a.elev + 7, a.z - tz]));
  box(10, 6, 1.2, 0xd0d4d8, side * 100, 17, -tz);
}

/**
 * Material for things painted on the ground. `layer` 1 lies on the terrain, 2 on top of layer 1, and so on:
 * the depth offset grows with the layer and scales with distance, which a fixed height above the ground cannot.
 * Unlit: what is drawn with it carries the daylight in its colours (`bakeDaylight`).
 */
export const paving = (layer: number): MeshBasicMaterial =>
  new MeshBasicMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2 * layer, polygonOffsetUnits: -6 * layer });

/** A flat frame from the inner half-width out to `outer`: the plain (or open sea) beyond the modelled ground, with nothing lying underneath the map itself. */
function apronGeometry(inner: number, outer: number): BufferGeometry {
  const w = outer - inner, strip = (cx: number, cz: number, sx: number, sz: number): BufferGeometry => new PlaneGeometry(sx, sz).rotateX(-Math.PI / 2).translate(cx, 0, cz);
  return mergeGeometries([
    strip(0, -(inner + w / 2), outer * 2, w), strip(0, inner + w / 2, outer * 2, w),
    strip(-(inner + w / 2), 0, w, inner * 2), strip(inner + w / 2, 0, w, inner * 2),
  ])!;
}

/** True on the level ice of a frozen lake. */
function onIce(x: number, z: number, h: number): boolean {
  for (const l of MAP.lakes) if (Math.abs(h - l.level) < 2 && Math.hypot(x - l.x, z - l.z) < l.r * 1.1) return true;
  return false;
}

/**
 * A naval base: a quay with a crane, a store shed and fuel tanks, a jetty running back toward the shore, a pennant on a mast, and a ring of buoys marking how close a ship must lie to be repaired and re-armed. It stands behind the
 * berths, so a ship leaving has open water ahead. Everything goes into the same mesh as the airfields' buildings.
 */
function navalGeometry(b: NavalBase, solid: BufferGeometry[]): void {
  const c = Math.cos(b.dir), sn = Math.sin(b.dir);
  // Base space: x to the right looking out to sea, z back toward the shore.
  const put = (g: BufferGeometry, color: number, x: number, y: number, z: number): void => { solid.push(prep(g, color, [b.x + x * c + z * sn, y, b.z - x * sn + z * c], [0, b.dir, 0])); };
  put(new BoxGeometry(190, 5, 24), 0x9c9b93, 0, 0.4, 34);
  put(new BoxGeometry(186, 0.5, 20), 0x7f7e77, 0, 3.1, 34);
  put(new BoxGeometry(14, 4, 120), 0x8b8a83, 0, 0.6, 104);
  for (const x of [-80, -40, 0, 40, 80]) put(new CylinderGeometry(1.1, 1.1, 2.2, 6), 0x2b2f36, x, 4.2, 24.5);
  put(new BoxGeometry(34, 9, 14), 0x6d7880, 46, 7.6, 36);
  put(new BoxGeometry(35, 1.2, 15), 0x4a535a, 46, 12.6, 36);
  for (const x of [-78, -64]) { put(new CylinderGeometry(6, 6, 9, 10), 0xc8ccd0, x, 7.6, 36); put(new CylinderGeometry(6.1, 6.1, 1, 10), 0x8e969c, x, 12.4, 36); }
  put(new BoxGeometry(4, 30, 4), 0xc9a227, -24, 18, 38);
  put(new BoxGeometry(3, 3, 40), 0xc9a227, -24, 31, 24);
  put(new BoxGeometry(6, 5, 6), 0x3a3f45, -24, 34, 40);
  put(new CylinderGeometry(0.25, 0.25, 22, 5), 0x2b2f36, 88, 14, 40);
  put(new BoxGeometry(0.3, 4, 7), TEAM_NONE, 88, 22.6, 36.4);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2, x = Math.cos(a) * NAVAL_RADIUS, z = Math.sin(a) * NAVAL_RADIUS;
    if (terrainHeight(b.x + x * c + z * sn, b.z - x * sn + z * c) > -2) continue;
    put(new CylinderGeometry(1.6, 2.2, 3.4, 6), 0xe8862a, x, 1.2, z);
    put(new CylinderGeometry(0.3, 0.3, 4, 4), 0xf4f4f4, x, 4.6, z);
  }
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
  /** Height of the drawn ground, which is what the scenery has to stand on. */
  surface: (x: number, z: number) => number,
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
    mesh.setMatrixAt(n, m4.compose(p4.set(x, Math.min(h, surface(x, z)) - 0.4, z), q4.setFromAxisAngle(UP, rnd() * Math.PI), s4.set(w, tall, w)));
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
  /** Christmas decorations, on the event map only. */
  private festive: Festive | null = null;

  constructor(q: QualityPreset) {
    // `ground` is for what never moves and carries its daylight in its colours; `land` is lit, for the scattered scenery.
    const land = new MeshLambertMaterial({ vertexColors: true }), ground = new MeshBasicMaterial({ vertexColors: true }), look = MAP.look, sc = SCENERY[look.scenery];
    const flat = (x: number, z: number, h: number, d: number, by: number): boolean => Math.abs(terrainHeight(x + d, z) - h) < by && Math.abs(terrainHeight(x, z + d) - h) < by;
    const houseOk = (x: number, z: number, h: number): boolean => h > 4 && h < 400 && !nearAirfield(x, z) && flat(x, z, h, 12, 3) && !onIce(x, z, h);
    const treeOk = (x: number, z: number, h: number): boolean => h > 5 && h < sc.maxTree && !nearAirfield(x, z) && Math.abs(terrainHeight(x + 8, z) - h) < 7 && !onIce(x, z, h);
    const add = (m: InstancedMesh | null): void => { if (m) this.group.add(m); };
    // The ground: one plan for the whole map, drawn as a few meshes that are culled region by region.
    const plan = planFor(q), on = plan.surface;
    for (const g of terrainGeometries(plan)) this.group.add(new Mesh(g, ground));
    if (MAP.sea) {
      const area = ISLANDS.reduce((s, is) => s + is.r * is.r, 0);
      for (const is of ISLANDS) {
        const share = (is.r * is.r) / area;
        const pick = (rnd: () => number): [number, number] => { const ang = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * is.r; return [is.x + Math.cos(ang) * r, is.z + Math.sin(ang) * r]; };
        add(scatter(pick, Math.round(q.houses * share), is.seed * 77, sc.house, land, (x, z, h) => houseOk(x, z, h) && h < 120, (rnd) => [9 + rnd() * 8, 11 + rnd() * 6], sc.houseTint, on));
        add(scatter(pick, Math.round(q.trees * share * sc.trees), is.seed * 131, sc.tree, land, treeOk, sc.treeSize, sc.treeTint, on));
      }
      const ocean = new Mesh(oceanGeometry(q.level === 'low' ? 56 : 96), ground);
      ocean.renderOrder = 1; // after the land, which hides most of it
      this.group.add(ocean);
    } else {
      // Homes gather round the towns and bases; trees and rocks are spread over four quarters of the map.
      const towns = SITES.filter((s) => s.kind === 'town' || s.kind === 'village' || s.kind === 'airbase' || s.kind === 'camp' || s.kind === 'supply');
      towns.forEach((t, i) => {
        const pick = (rnd: () => number): [number, number] => { const ang = rnd() * Math.PI * 2, r = t.r + 40 + Math.sqrt(rnd()) * (t.kind === 'town' || t.kind === 'village' ? 620 : 380); return [t.x + Math.cos(ang) * r, t.z + Math.sin(ang) * r]; };
        add(scatter(pick, Math.round((q.houses * (t.kind === 'town' || t.kind === 'village' ? 2.2 : 0.6)) / towns.length), 900 + i * 77, sc.house, land, houseOk, (rnd) => [10 + rnd() * 9, 11 + rnd() * 6], sc.houseTint, on));
      });
      for (let k = 0; k < 4; k++) {
        const qx = k % 2 ? 0 : -MAP_HALF, qz = k < 2 ? -MAP_HALF : 0;
        const pick = (rnd: () => number): [number, number] => [qx + rnd() * MAP_HALF, qz + rnd() * MAP_HALF];
        // Woods and scrub grow in drifts, not evenly.
        add(scatter(pick, Math.round((q.trees * sc.trees) / 4), 3000 + k * 131, sc.tree, land, (x, z, h) => treeOk(x, z, h) && noise2(x * 0.0017 + 40, z * 0.0017) > -0.15, sc.treeSize, sc.treeTint, on));
      }
    }
    if (MAP.key === 'northpole') { this.festive = new Festive(q); this.group.add(this.festive.group); }
    // Every airfield together: three draw calls for the lot.
    const slabs: BufferGeometry[] = [], marks: BufferGeometry[] = [], solid: BufferGeometry[] = [];
    for (const a of AIRFIELDS) airfieldGeometry(a, slabs, marks, solid);
    for (const b of MAP.naval) navalGeometry(b, solid);
    this.group.add(new Mesh(bakeDaylight(mergeGeometries(slabs)!), paving(1)), new Mesh(bakeDaylight(mergeGeometries(marks)!), paving(2)), new Mesh(bakeDaylight(mergeGeometries(solid)!), ground));
    for (const a of AIRFIELDS) {
      const zone = new Mesh(supplyGeometry(a), this.supplyMat);
      zone.visible = false;
      this.supply.push(zone);
      this.group.add(zone);
    }
    // Deep water, sand or snow out to the horizon. It is a frame round the map, not a sheet under it: nothing lies just below the ground to flicker through.
    const far = new Mesh(apronGeometry(MAP.sea ? MAP_HALF * 1.38 : LAND_HALF - 12, 30000), new MeshBasicMaterial({ color: tmpColor.set(look.far).multiply(FLAT_LIGHT as Color) }));
    far.position.y = MAP.sea ? -3 : terrainHeight(9000, 9000) - 1.5;
    far.renderOrder = 2;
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
    // Drawn after everything solid, so only the pixels left uncovered are filled.
    this.radius = q.viewDist * 1.03;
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
    this.sky.renderOrder = 8;
    this.sky.frustumCulled = false;
    this.sun = new Mesh(new CircleGeometry(1, 20), new MeshBasicMaterial({ color: 0xfff3c8, fog: false, depthWrite: false }));
    this.sun.scale.setScalar(this.radius * 0.045);
    this.sun.renderOrder = 9;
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
    this.festive?.update(camera);
    this.sun.position.copy(camera).addScaledVector(SUN_DIR, this.radius * 0.9);
    this.sun.lookAt(camera);
    for (const w of this.walls) {
      const d = player ? Math.abs((w.axis === 'x' ? player.x : player.z) - w.at) : Infinity;
      w.mat.opacity = 0.3 * clamp(1 - d / 1300, 0, 1);
      w.mesh.visible = w.mat.opacity > 0.01;
    }
  }

  dispose(): void {
    this.festive?.dispose();
    this.group.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      if (!SHARED.has(mesh.geometry)) mesh.geometry.dispose();
      (mesh.material as Material).dispose();
      if (mesh instanceof InstancedMesh) mesh.dispose();
    });
  }
}
