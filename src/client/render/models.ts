/**
 * Procedural low-poly aircraft. Each airframe is assembled from simple solids that are merged into
 * a single vertex-coloured geometry (one draw call); control surfaces, flames, propeller and pylon
 * missiles stay separate so they can move. To add an aircraft, add a case to `airframe()` whose key
 * matches its entry in shared/aircraft.ts. Aircraft space: +x right, +y up, -z nose.
 */
import {
  AdditiveBlending, BoxGeometry, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, Euler,
  Float32BufferAttribute, Group, LatheGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, Object3D,
  Quaternion, SphereGeometry, Vector2, Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { aircraftDef, type AircraftDef, type Vec3Tuple as V3 } from '../../shared/aircraft.ts';
import { clamp } from '../../shared/math.ts';

import { SKINS, skinColour, type Skin } from '../../shared/skins.ts';
import { SHIP_LIVERY, shipFrame, shipStill } from './shipModels.ts';
export const TEAM_RED = 0xd8432f;
export const TEAM_BLUE = 0x2f6fd8;
export const TEAM_NONE = 0xe2a12c;

const GLASS = 0x18222e, DARK = 0x2b2f36, METAL = 0x6a6f78, WHITE = 0xe6e6e6;
export const LIVERY: Record<string, [number, number]> = {
  ...SHIP_LIVERY,
  skylance: [0x8e9bab, 0x6d7a8a],
  razorwing: [0xb8a17a, 0x8d7a5b],
  ironhide: [0x6c744a, 0x535a39],
  nightshade: [0x3d434d, 0x2c3138],
  stormcrow: [0x4d6b88, 0x3a536c],
  sabretooth: [0x7f8fa6, 0x5c6b80],
  arrowhead: [0xc9ccd1, 0x8d939c],
  galecutter: [0x5f7f8a, 0x44606a],
  anvil: [0x7a7f55, 0x5d6140],
  leviathan: [0x9aa0a6, 0x6f757b],
  mantaray: [0x4a4f57, 0x363a41],
  bulldog: [0x66705c, 0x4c5545],
  marauder: [0xa08a5c, 0x7c6a45],
  cyclone: [0x8d9aa0, 0x687479],
  vanguard: [0x6f7f6a, 0x54614f],
  sleigh: [0xc8202a, 0x9a1720],
  grinch: [0x4f9a2e, 0x35701f],
};

/** Geometry for one aircraft, team colour and paint scheme (built on first use, then shared by every instance). */
export const planeParts = (aircraft: number, accent: number, skin = 0): { body: BufferGeometry; lo: BufferGeometry } => parts(aircraftDef(aircraft), accent, skin);
export const planeMaterial = new MeshLambertMaterial({ vertexColors: true });
const flameMaterial = new MeshBasicMaterial({
  color: 0xffa64a, transparent: true, opacity: 0.8, blending: AdditiveBlending, depthWrite: false, side: DoubleSide,
});

const mat = new Matrix4(), quat = new Quaternion(), euler = new Euler(), vp = new Vector3(), vs = new Vector3();
const ZERO: V3 = [0, 0, 0], ONE: V3 = [1, 1, 1];

/** Normalises a piece to flat-shaded, vertex-coloured, non-indexed form so pieces can be merged. */
export function prep(src: BufferGeometry, color: number, pos: V3 = ZERO, rot: V3 = ZERO, scale: V3 = ONE): BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src;
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  g.clearGroups();
  g.applyMatrix4(mat.compose(vp.set(...pos), quat.setFromEuler(euler.set(...rot)), vs.set(...scale)));
  g.computeVertexNormals();
  const n = g.getAttribute('position').count;
  const c = new Color(color);
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b; }
  g.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return g;
}

const FACES = [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];

/** Six-sided solid from eight corners (bottom ring 0–3, top ring 4–7); faces are wound outwards automatically. */
function hexa(c: V3[], color: number): BufferGeometry {
  const mid = [0, 1, 2].map((k) => c.reduce((s, p) => s + p[k], 0) / 8);
  const pos: number[] = [];
  for (const f of FACES) {
    for (const [i, j, k] of [[f[0], f[1], f[2]], [f[0], f[2], f[3]]]) {
      const a = c[i], b = c[j], d = c[k];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const wx = d[0] - a[0], wy = d[1] - a[1], wz = d[2] - a[2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const out = nx * ((a[0] + b[0] + d[0]) / 3 - mid[0]) + ny * ((a[1] + b[1] + d[1]) / 3 - mid[1]) + nz * ((a[2] + b[2] + d[2]) / 3 - mid[2]);
      if (out >= 0) pos.push(...a, ...b, ...d); else pos.push(...a, ...d, ...b);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  return prep(g, color);
}

/**
 * Tapered wing/fin panel between a root chord and a tip chord (LE = leading edge, TE = trailing edge).
 * It is thick at the leading edge and thin at the trailing edge. `vertical` panels are thick along x.
 */
function slab(rootLE: V3, rootTE: V3, tipLE: V3, tipTE: V3, tRoot: number, tTip: number, color: number, vertical = false): BufferGeometry {
  const off = (p: V3, d: number): V3 => (vertical ? [p[0] + d, p[1], p[2]] : [p[0], p[1] + d, p[2]]);
  return hexa([
    off(rootLE, -tRoot / 2), off(rootTE, -tRoot * 0.15), off(tipTE, -tTip * 0.15), off(tipLE, -tTip / 2),
    off(rootLE, tRoot / 2), off(rootTE, tRoot * 0.15), off(tipTE, tTip * 0.15), off(tipLE, tTip / 2),
  ], color);
}

/** Body of revolution along z. profile = [distance towards the nose, radius] pairs from tail to nose. */
function hull(profile: [number, number][], color: number, segs: number, sx: number, sy: number): BufferGeometry {
  const g = new LatheGeometry(profile.map(([d, r]) => new Vector2(r, d)), segs).toNonIndexed();
  // Make sure every triangle faces away from the axis, whatever winding the lathe produced.
  const p = g.getAttribute('position');
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3();
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
    n.subVectors(b, a).cross(vp.subVectors(c, a));
    if (n.x * (a.x + b.x + c.x) + n.z * (a.z + b.z + c.z) < 0) { p.setXYZ(i + 1, c.x, c.y, c.z); p.setXYZ(i + 2, b.x, b.y, b.z); }
  }
  return prep(g, color, ZERO, [-Math.PI / 2, 0, 0], [sx, 1, sy]);
}

interface SurfaceSpec { geo: BufferGeometry; a: V3; b: V3; mix: V3; max: number }
interface Airframe {
  body: BufferGeometry[];
  surfaces: SurfaceSpec[];
  nozzles: { pos: V3; r: number; len: number }[];
  props: { pos: V3; geo: BufferGeometry }[];
}

/** Propeller: a hub and `n` blades of length `r`, spinning about z. */
function propeller(n: number, r: number): BufferGeometry {
  const blades = [prep(new CylinderGeometry(0.22, 0.22, 0.5, 6), DARK, ZERO, [Math.PI / 2, 0, 0])];
  for (let i = 0; i < n; i++) blades.push(prep(new BoxGeometry(0.26, r, 0.07), DARK, [0, r * 0.56, 0]).applyMatrix4(new Matrix4().makeRotationZ((i * Math.PI * 2) / n)));
  return mergeGeometries(blades)!;
}

function airframe(def: AircraftDef, accent: number): Airframe {
  const [main, second] = LIVERY[def.key] ?? LIVERY.skylance;
  const out: Airframe = { body: [], surfaces: [], nozzles: [], props: [] };
  const add = (g: BufferGeometry): void => { out.body.push(g); };
  const box = (w: number, h: number, d: number, color: number, pos: V3): void => add(prep(new BoxGeometry(w, h, d), color, pos));
  const tube = (rFront: number, rBack: number, len: number, color: number, pos: V3, segs = 8): void =>
    add(prep(new CylinderGeometry(rBack, rFront, len, segs), color, pos, [Math.PI / 2, 0, 0]));
  const cone = (r: number, len: number, color: number, pos: V3): void =>
    add(prep(new ConeGeometry(r, len, 8), color, pos, [-Math.PI / 2, 0, 0]));
  const canopy = (pos: V3, scale: V3, color = GLASS): void =>
    add(prep(new SphereGeometry(1, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), color, pos, ZERO, scale));
  /**
   * Movable surface hinged along a→b. `mix` = how much pitch, roll and yaw input deflect it.
   * Hinges are normalised to point +x (or +y for fins) so a positive angle always means
   * "trailing edge down" (or "trailing edge right").
   */
  const surf = (geo: BufferGeometry, a: V3, b: V3, mix: V3, max = 0.35): void => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const flip = Math.abs(dx) >= Math.abs(dy) ? dx < 0 : dy < 0;
    out.surfaces.push({ geo, a: flip ? b : a, b: flip ? a : b, mix, max });
  };
  const sides = (fn: (m: (p: V3) => V3, side: number) => void): void => {
    fn((p) => p, 1);
    fn((p) => [-p[0], p[1], p[2]], -1);
  };

  switch (def.key) {
    case 'razorwing':
      add(hull([[-6.5, 0.5], [-5, 0.7], [-1, 0.85], [2.5, 0.85], [5.5, 0.6], [7.6, 0.22], [8.6, 0]], main, 8, 0.95, 0.9));
      cone(0.34, 1.2, DARK, [0, 0, -8.1]);
      canopy([0, 0.62, -4.3], [0.52, 0.62, 1.7]);
      tube(0.6, 0.5, 1.1, DARK, [0, 0, 6.95]);
      tube(0.9, 0.9, 0.35, accent, [0, 0, 1.0]);
      sides((m, side) => {
        box(0.5, 0.85, 2.6, second, [side * 0.95, -0.2, -1.5]);
        box(0.42, 0.7, 0.1, DARK, [side * 0.97, -0.2, -2.82]);
        add(slab(m([0.7, -0.1, -1.2]), m([0.7, -0.1, 5.0]), m([5.0, -0.05, 4.0]), m([5.0, -0.05, 5.0]), 0.32, 0.08, main));
        box(0.12, 0.12, 1.2, accent, [side * 5.05, -0.05, 4.5]);
        surf(slab(m([1.2, -0.1, 5.0]), m([1.2, -0.1, 5.6]), m([4.6, -0.06, 5.0]), m([4.6, -0.06, 5.5]), 0.12, 0.08, second),
          m([1.2, -0.1, 5.0]), m([4.6, -0.06, 5.0]), [-1, -side, 0]);
        surf(slab(m([0.75, 0.15, -4.2]), m([0.75, 0.15, -3.1]), m([2.3, 0.2, -3.5]), m([2.3, 0.2, -3.0]), 0.12, 0.06, second),
          m([0.75, 0.15, -3.65]), m([2.3, 0.2, -3.25]), [1, 0, 0], 0.3);
      });
      add(slab([0, 0.7, 2.2], [0, 0.7, 6.0], [0, 3.9, 5.3], [0, 3.9, 6.2], 0.2, 0.1, main, true));
      box(0.16, 0.3, 0.9, accent, [0, 4.0, 5.75]);
      surf(slab([0, 0.9, 6.0], [0, 0.9, 6.6], [0, 3.6, 6.15], [0, 3.6, 6.6], 0.12, 0.08, second, true), [0, 0.9, 6.0], [0, 3.6, 6.15], [0, 0, 1], 0.4);
      out.nozzles.push({ pos: [0, 0, 7.5], r: 0.48, len: 5.5 });
      break;

    case 'ironhide':
      add(hull([[-5.5, 0.7], [-4, 1.1], [0, 1.3], [3.5, 1.25], [6, 1.0], [7.8, 0.45], [8.6, 0]], main, 8, 1.15, 1));
      cone(0.5, 1.2, DARK, [0, 0, -8.2]);
      canopy([0, 1.0, -4.4], [0.72, 0.8, 2.2]);
      box(1.2, 0.5, 6, second, [0, 1.05, 1.5]);
      tube(1.2, 1.2, 0.4, accent, [0, 0, -5.9]);
      box(2.2, 1.4, 0.3, DARK, [0, 0, 5.4]);
      sides((m, side) => {
        tube(0.8, 0.72, 7.6, second, [side * 1.8, -0.15, 2.9], 10);
        tube(0.68, 0.68, 0.3, DARK, [side * 1.8, -0.15, -0.95], 10);
        tube(0.66, 0.56, 0.9, DARK, [side * 1.8, -0.15, 7.0], 10);
        out.nozzles.push({ pos: [side * 1.8, -0.15, 7.45], r: 0.5, len: 4 });
        add(slab(m([1.0, 0.55, -1.4]), m([1.0, 0.55, 3.2]), m([7.6, 0.75, 0.0]), m([7.6, 0.75, 2.0]), 0.4, 0.16, main));
        box(0.16, 0.16, 2.2, accent, [side * 7.66, 0.75, 1.0]);
        surf(slab(m([4.3, 0.66, 2.6]), m([4.3, 0.66, 3.2]), m([7.3, 0.74, 2.05]), m([7.3, 0.74, 2.6]), 0.14, 0.08, second),
          m([4.3, 0.66, 2.6]), m([7.3, 0.74, 2.05]), [0, -side, 0]);
        add(slab(m([1.7, 0.7, 3.8]), m([1.7, 0.7, 6.6]), m([2.4, 3.5, 5.6]), m([2.4, 3.5, 6.9]), 0.22, 0.1, main, true));
        box(0.16, 0.28, 1.2, accent, [side * 2.42, 3.6, 6.25]);
        surf(slab(m([1.75, 0.9, 6.6]), m([1.75, 0.9, 7.2]), m([2.35, 3.3, 6.85]), m([2.35, 3.3, 7.3]), 0.12, 0.08, second, true),
          m([1.75, 0.9, 6.6]), m([2.35, 3.3, 6.85]), [0, 0, 1], 0.4);
        surf(slab(m([1.2, 0.35, 5.0]), m([1.2, 0.35, 7.2]), m([4.0, 0.35, 6.0]), m([4.0, 0.35, 7.3]), 0.18, 0.08, main),
          m([1.2, 0.35, 6.0]), m([4.0, 0.35, 6.6]), [-1, 0, 0], 0.3);
      });
      break;

    case 'nightshade':
      add(hull([[-7, 0.6], [-5, 0.9], [-1, 1.0], [3, 0.95], [6, 0.6], [7.5, 0.2], [8.2, 0]], main, 6, 1.5, 0.6));
      canopy([0, 0.45, -3.7], [0.55, 0.6, 2.0], 0x4a3f1c);
      box(1.7, 0.1, 3.4, second, [0, -0.6, 0.4]);
      box(1.2, 0.08, 0.5, accent, [0, 0.58, 2.6]);
      box(1.7, 0.6, 0.2, DARK, [0, 0, 6.95]);
      sides((m, side) => {
        box(0.7, 0.55, 2.6, second, [side * 1.35, 0.05, -1.4]);
        box(0.6, 0.45, 0.1, DARK, [side * 1.35, 0.05, -2.72]);
        box(0.8, 0.4, 1.1, DARK, [side * 0.55, 0, 7.2]);
        out.nozzles.push({ pos: [side * 0.55, 0, 7.75], r: 0.33, len: 4.5 });
        add(slab(m([1.0, -0.05, -1.0]), m([1.0, -0.05, 4.2]), m([5.4, 0, 3.2]), m([5.4, 0, 4.4]), 0.28, 0.08, main));
        box(0.12, 0.1, 1.0, accent, [side * 5.45, 0, 3.8]);
        surf(slab(m([2.6, -0.03, 4.27]), m([2.6, -0.03, 4.8]), m([5.0, 0, 4.38]), m([5.0, 0, 4.85]), 0.1, 0.06, second),
          m([2.6, -0.03, 4.27]), m([5.0, 0, 4.38]), [0, -side, 0]);
        surf(slab(m([1.2, 0.4, 3.6]), m([1.2, 0.4, 6.2]), m([2.4, 2.7, 5.6]), m([2.4, 2.7, 6.8]), 0.16, 0.08, main, true),
          m([1.2, 0.4, 4.9]), m([2.4, 2.7, 6.2]), [0, 0, 1], 0.25);
        surf(slab(m([1.1, 0.05, 5.4]), m([1.1, 0.05, 7.3]), m([3.2, 0.05, 6.6]), m([3.2, 0.05, 7.5]), 0.14, 0.06, main),
          m([1.1, 0.05, 6.2]), m([3.2, 0.05, 7.0]), [-1, 0, 0], 0.3);
      });
      break;

    case 'stormcrow': {
      add(hull([[-6.6, 0.25], [-5, 0.55], [-1.5, 0.85], [2, 0.95], [4.6, 0.92], [5.7, 0.82], [5.9, 0.4]], main, 8, 0.95, 1.05));
      tube(0.84, 0.84, 0.35, DARK, [0, 0, -5.5]);
      cone(0.4, 1.1, accent, [0, 0, -6.4]);
      add(prep(new ConeGeometry(0.25, 0.5, 6), main, [0, 0, 6.8], [Math.PI / 2, 0, 0]));
      canopy([0, 0.78, -1.5], [0.55, 0.75, 1.6]);
      box(0.8, 0.5, 2.6, second, [0, -0.95, 0.4]);
      box(0.7, 0.4, 0.1, DARK, [0, -0.95, -0.92]);
      tube(0.62, 0.58, 0.4, accent, [0, 0, 4.8]);
      sides((m, side) => {
        box(0.16, 0.14, 1.2, DARK, [side * 0.84, 0.25, -4.2]);
        out.nozzles.push({ pos: [side * 0.92, 0.25, -3.6], r: 0.1, len: 1.2 });
        add(slab(m([0.7, -0.45, -2.0]), m([0.7, -0.45, 1.4]), m([6.3, 0.15, -1.2]), m([6.3, 0.15, 0.4]), 0.38, 0.12, main));
        box(0.14, 0.14, 1.5, accent, [side * 6.36, 0.15, -0.4]);
        surf(slab(m([3.8, -0.12, 0.85]), m([3.8, -0.12, 1.35]), m([6.0, 0.12, 0.45]), m([6.0, 0.12, 0.9]), 0.12, 0.07, second),
          m([3.8, -0.12, 0.85]), m([6.0, 0.12, 0.45]), [0, -side, 0]);
        add(slab(m([0.4, 0.25, 4.8]), m([0.4, 0.25, 6.2]), m([2.6, 0.3, 5.4]), m([2.6, 0.3, 6.2]), 0.16, 0.08, main));
        surf(slab(m([0.4, 0.25, 6.2]), m([0.4, 0.25, 6.7]), m([2.5, 0.3, 6.2]), m([2.5, 0.3, 6.55]), 0.1, 0.06, second),
          m([0.4, 0.25, 6.2]), m([2.5, 0.3, 6.2]), [-1, 0, 0]);
      });
      add(slab([0, 0.5, 4.2], [0, 0.5, 6.2], [0, 2.6, 5.6], [0, 2.6, 6.3], 0.2, 0.1, main, true));
      surf(slab([0, 0.6, 6.2], [0, 0.6, 6.9], [0, 2.5, 6.3], [0, 2.5, 6.75], 0.12, 0.07, second, true), [0, 0.6, 6.2], [0, 2.5, 6.3], [0, 0, 1], 0.4);
      out.props.push({ pos: [0, 0, -6.05], geo: propeller(3, 1.7) });
      break;
    }

    case 'sabretooth':
      add(hull([[-7, 0.55], [-5.5, 0.85], [-2, 1.0], [2, 1.0], [5, 0.8], [7.4, 0.3], [8.4, 0]], main, 8, 1.25, 0.85));
      cone(0.3, 1.1, DARK, [0, 0, -8.6]);
      canopy([0, 0.7, -4.1], [0.6, 0.75, 2.1]);
      box(1.5, 0.3, 5.5, second, [0, 0.78, 1.6]);
      box(2.6, 0.12, 0.5, accent, [0, 0.9, 0.2]);
      sides((m, side) => {
        box(0.75, 0.9, 3.0, second, [side * 1.5, -0.05, -1.6]);
        box(0.65, 0.78, 0.1, DARK, [side * 1.5, -0.05, -3.12]);
        tube(0.6, 0.52, 1.2, DARK, [side * 0.75, 0, 7.3]);
        out.nozzles.push({ pos: [side * 0.75, 0, 7.9], r: 0.44, len: 5 });
        add(slab(m([1.6, 0.35, -1.2]), m([1.6, 0.35, 3.6]), m([6.2, 0.3, 1.8]), m([6.2, 0.3, 3.3]), 0.3, 0.1, main));
        box(0.14, 0.14, 1.5, accent, [side * 6.26, 0.3, 2.55]);
        surf(slab(m([3.2, 0.33, 3.6]), m([3.2, 0.33, 4.2]), m([6.0, 0.3, 3.3]), m([6.0, 0.3, 3.8]), 0.12, 0.08, second),
          m([3.2, 0.33, 3.6]), m([6.0, 0.3, 3.3]), [0, -side, 0]);
        add(slab(m([1.5, 0.6, 3.6]), m([1.5, 0.6, 6.6]), m([2.1, 3.6, 5.6]), m([2.1, 3.6, 6.9]), 0.2, 0.1, main, true));
        box(0.16, 0.28, 1.2, accent, [side * 2.12, 3.7, 6.25]);
        surf(slab(m([1.55, 0.8, 6.6]), m([1.55, 0.8, 7.2]), m([2.05, 3.3, 6.9]), m([2.05, 3.3, 7.3]), 0.12, 0.08, second, true),
          m([1.55, 0.8, 6.6]), m([2.05, 3.3, 6.9]), [0, 0, 1], 0.4);
        surf(slab(m([1.3, 0.1, 5.4]), m([1.3, 0.1, 7.6]), m([4.2, 0.1, 6.6]), m([4.2, 0.1, 7.8]), 0.16, 0.07, main),
          m([1.3, 0.1, 6.4]), m([4.2, 0.1, 7.1]), [-1, 0, 0], 0.3);
      });
      break;

    case 'arrowhead':
      add(hull([[-7.5, 0.6], [-6, 0.75], [-1, 0.8], [3, 0.75], [6.5, 0.5], [9, 0.15], [10, 0]], main, 8, 0.85, 0.85));
      cone(0.16, 1.5, DARK, [0, 0, -10.4]);
      canopy([0, 0.5, -5.0], [0.42, 0.52, 1.8]);
      tube(0.72, 0.72, 0.35, accent, [0, 0, -2.6]);
      tube(0.7, 0.55, 1.3, DARK, [0, 0, 7.7]);
      out.nozzles.push({ pos: [0, 0, 8.3], r: 0.55, len: 6.5 });
      sides((m, side) => {
        box(0.35, 0.7, 2.2, second, [side * 0.82, -0.1, -1.6]);
        box(0.3, 0.6, 0.1, DARK, [side * 0.82, -0.1, -2.72]);
        add(slab(m([0.65, -0.1, 1.0]), m([0.65, -0.1, 4.4]), m([3.9, -0.3, 3.2]), m([3.9, -0.3, 4.4]), 0.22, 0.06, main));
        box(0.1, 0.1, 1.6, accent, [side * 3.95, -0.3, 3.7]);
        surf(slab(m([1.6, -0.16, 4.4]), m([1.6, -0.16, 4.95]), m([3.7, -0.29, 4.4]), m([3.7, -0.29, 4.85]), 0.1, 0.06, second),
          m([1.6, -0.16, 4.4]), m([3.7, -0.29, 4.4]), [0, -side, 0]);
        surf(slab(m([0.1, 3.3, 5.9]), m([0.1, 3.3, 7.3]), m([2.2, 3.3, 6.8]), m([2.2, 3.3, 7.5]), 0.12, 0.06, second),
          m([0.1, 3.3, 6.5]), m([2.2, 3.3, 7.1]), [-1, 0, 0], 0.3);
        add(slab(m([0.3, -0.6, 5.2]), m([0.3, -0.6, 7.0]), m([0.9, -1.5, 6.2]), m([0.9, -1.5, 7.0]), 0.1, 0.06, second, true));
      });
      add(slab([0, 0.6, 3.4], [0, 0.6, 7.2], [0, 3.4, 6.0], [0, 3.4, 7.4], 0.22, 0.1, main, true));
      surf(slab([0, 0.8, 7.2], [0, 0.8, 7.8], [0, 3.0, 7.4], [0, 3.0, 7.85], 0.12, 0.08, second, true), [0, 0.8, 7.2], [0, 3.0, 7.4], [0, 0, 1], 0.4);
      break;

    case 'galecutter':
      add(hull([[-6.8, 0.5], [-5.4, 0.8], [-1.5, 0.95], [2.5, 0.95], [5.5, 0.7], [7.6, 0.25], [8.6, 0]], main, 8, 1.1, 0.85));
      cone(0.28, 1.1, DARK, [0, 0, -8.8]);
      canopy([0, 0.66, -4.4], [0.55, 0.68, 1.9]);
      box(1.0, 0.3, 4.6, second, [0, 0.78, 1.6]);
      tube(1.06, 1.06, 0.35, accent, [0, 0.02, -1.2]);
      sides((m, side) => {
        box(0.6, 0.7, 2.8, second, [side * 1.25, -0.25, -0.6]);
        box(0.5, 0.58, 0.1, DARK, [side * 1.25, -0.25, -2.02]);
        tube(0.55, 0.48, 1.1, DARK, [side * 0.65, 0, 7.2]);
        out.nozzles.push({ pos: [side * 0.65, 0, 7.75], r: 0.42, len: 5.2 });
        // Forward-swept wing: the tips sit ahead of the roots.
        add(slab(m([1.0, 0.05, 1.2]), m([1.0, 0.05, 4.8]), m([5.6, 0.15, -1.2]), m([5.6, 0.15, 0.2]), 0.3, 0.1, main));
        box(0.14, 0.12, 1.4, accent, [side * 5.66, 0.15, -0.5]);
        surf(slab(m([3.2, 0.1, 2.55]), m([3.2, 0.1, 3.1]), m([5.4, 0.14, 0.3]), m([5.4, 0.14, 0.8]), 0.12, 0.07, second),
          m([3.2, 0.1, 2.55]), m([5.4, 0.14, 0.3]), [0, -side, 0]);
        surf(slab(m([0.8, 0.25, -3.6]), m([0.8, 0.25, -2.4]), m([2.6, 0.3, -2.9]), m([2.6, 0.3, -2.3]), 0.12, 0.06, second),
          m([0.8, 0.25, -3.0]), m([2.6, 0.3, -2.6]), [1, 0, 0], 0.3);
        surf(slab(m([0.9, 0, 5.6]), m([0.9, 0, 7.4]), m([3.0, 0, 6.6]), m([3.0, 0, 7.5]), 0.14, 0.07, main),
          m([0.9, 0, 6.4]), m([3.0, 0, 7.0]), [-1, 0, 0], 0.3);
      });
      add(slab([0, 0.7, 3.6], [0, 0.7, 7.0], [0, 4.0, 6.4], [0, 4.0, 7.4], 0.22, 0.1, main, true));
      box(0.16, 0.3, 1.0, accent, [0, 4.1, 6.9]);
      surf(slab([0, 0.9, 7.0], [0, 0.9, 7.6], [0, 3.7, 7.4], [0, 3.7, 7.85], 0.12, 0.08, second, true), [0, 0.9, 7.0], [0, 3.7, 7.4], [0, 0, 1], 0.4);
      break;

    case 'anvil':
      add(hull([[-7.6, 0.45], [-5.5, 1.0], [-1, 1.3], [3.5, 1.3], [5.8, 1.1], [6.8, 0.7]], main, 8, 1.0, 1.05));
      add(prep(new SphereGeometry(0.9, 8, 5), GLASS, [0, 0, -6.9], ZERO, [0.85, 0.85, 1.1]));
      canopy([0, 1.15, -4.7], [0.7, 0.6, 1.6]);
      canopy([0, 1.3, 0.8], [0.5, 0.45, 0.5]);
      box(1.4, 0.3, 4.5, second, [0, -1.3, -0.5]);
      tube(1.36, 1.36, 0.4, accent, [0, 0, 2.6]);
      sides((m, side) => {
        add(slab(m([1.1, 0.5, -2.2]), m([1.1, 0.5, 1.2]), m([9.2, 0.9, -1.2]), m([9.2, 0.9, 0.6]), 0.45, 0.14, main));
        box(0.16, 0.16, 1.6, accent, [side * 9.26, 0.9, -0.3]);
        tube(0.85, 0.6, 4.6, second, [side * 3.6, 0.25, -1.2]);
        tube(0.88, 0.88, 0.4, DARK, [side * 3.6, 0.25, -3.6]);
        cone(0.35, 0.8, accent, [side * 3.6, 0.25, -4.3]);
        out.props.push({ pos: [side * 3.6, 0.25, -3.95], geo: propeller(3, 1.8) });
        surf(slab(m([5.8, 0.74, 0.85]), m([5.8, 0.74, 1.4]), m([9.0, 0.9, 0.6]), m([9.0, 0.9, 1.05]), 0.14, 0.08, second),
          m([5.8, 0.74, 0.85]), m([9.0, 0.9, 0.6]), [0, -side, 0]);
        add(slab(m([0.5, 0.6, 5.6]), m([0.5, 0.6, 7.2]), m([3.6, 0.7, 6.0]), m([3.6, 0.7, 7.2]), 0.2, 0.08, main));
        surf(slab(m([0.5, 0.6, 7.2]), m([0.5, 0.6, 7.8]), m([3.5, 0.7, 7.2]), m([3.5, 0.7, 7.7]), 0.12, 0.07, second),
          m([0.5, 0.6, 7.2]), m([3.5, 0.7, 7.2]), [-1, 0, 0]);
        add(slab(m([3.6, -0.5, 6.0]), m([3.6, -0.5, 7.6]), m([3.6, 2.2, 6.4]), m([3.6, 2.2, 7.6]), 0.16, 0.08, main, true));
        box(0.2, 0.3, 1.0, accent, [side * 3.6, 2.3, 7.05]);
        surf(slab(m([3.6, -0.3, 7.6]), m([3.6, -0.3, 8.1]), m([3.6, 2.0, 7.6]), m([3.6, 2.0, 8.0]), 0.1, 0.07, second, true),
          m([3.6, -0.3, 7.6]), m([3.6, 2.0, 7.6]), [0, 0, 1], 0.4);
      });
      break;

    case 'leviathan':
      add(hull([[-9, 0.6], [-7, 1.1], [-2, 1.35], [4, 1.35], [7.5, 1.1], [9.3, 0.5], [10, 0]], main, 8, 1.0, 1.0));
      cone(0.42, 0.9, DARK, [0, 0, -10.0]);
      canopy([0, 1.1, -6.7], [0.75, 0.6, 1.6]);
      box(1.5, 0.3, 7, second, [0, -1.32, 0]);
      tube(1.4, 1.4, 0.45, accent, [0, 0, 3.4]);
      sides((m, side) => {
        add(slab(m([1.2, 0.9, -2.5]), m([1.2, 0.9, 2.0]), m([11, 1.2, 3.0]), m([11, 1.2, 4.6]), 0.5, 0.14, main));
        box(0.16, 0.16, 1.6, accent, [side * 11.06, 1.2, 3.8]);
        for (const [x, z] of [[3.8, 0.2], [7.0, 1.9]]) {
          tube(0.62, 0.55, 3.2, second, [side * x, -0.1, z]);
          tube(0.64, 0.64, 0.25, DARK, [side * x, -0.1, z - 1.65]);
          box(0.2, 0.75, 1.6, main, [side * x, 0.55, z + 0.3]);
          out.nozzles.push({ pos: [side * x, -0.1, z + 1.65], r: 0.42, len: 3 });
        }
        surf(slab(m([7.5, 1.1, 3.67]), m([7.5, 1.1, 4.3]), m([10.6, 1.2, 4.49]), m([10.6, 1.2, 5.0]), 0.14, 0.08, second),
          m([7.5, 1.1, 3.67]), m([10.6, 1.2, 4.49]), [0, -side, 0]);
        add(slab(m([0.6, 0.9, 7.4]), m([0.6, 0.9, 9.4]), m([4.6, 1.0, 8.8]), m([4.6, 1.0, 9.9]), 0.22, 0.08, main));
        surf(slab(m([0.6, 0.9, 9.4]), m([0.6, 0.9, 10.0]), m([4.4, 1.0, 9.9]), m([4.4, 1.0, 10.35]), 0.12, 0.07, second),
          m([0.6, 0.9, 9.4]), m([4.4, 1.0, 9.9]), [-1, 0, 0]);
      });
      add(slab([0, 1.0, 5.8], [0, 1.0, 9.6], [0, 5.0, 8.6], [0, 5.0, 10.0], 0.26, 0.1, main, true));
      box(0.2, 0.35, 1.3, accent, [0, 5.1, 9.3]);
      surf(slab([0, 1.2, 9.6], [0, 1.2, 10.3], [0, 4.6, 10.0], [0, 4.6, 10.5], 0.12, 0.08, second, true), [0, 1.2, 9.6], [0, 4.6, 10.0], [0, 0, 1], 0.4);
      break;

    case 'mantaray':
      add(hull([[-3.9, 0.3], [-2.4, 0.85], [0.5, 1.0], [2.6, 0.7], [3.8, 0]], main, 6, 1.7, 0.55));
      canopy([0, 0.38, -1.7], [0.6, 0.45, 1.3], 0x4a3f1c);
      box(1.2, 0.08, 0.5, accent, [0, 0.52, 1.4]);
      sides((m, side) => {
        add(slab(m([0.8, 0, -2.8]), m([0.8, 0, 3.2]), m([4.5, 0.05, 0.2]), m([4.5, 0.05, 3.0]), 0.5, 0.14, main));
        add(slab(m([4.5, 0.05, 0.2]), m([4.5, 0.05, 3.0]), m([9.5, 0.1, 3.4]), m([9.5, 0.1, 4.6]), 0.3, 0.08, main));
        box(0.14, 0.1, 1.2, accent, [side * 9.55, 0.1, 4.0]);
        box(0.9, 0.35, 2.6, second, [side * 1.6, 0.42, 0.5]);
        box(0.8, 0.25, 0.1, DARK, [side * 1.6, 0.45, -0.82]);
        box(0.8, 0.12, 0.4, DARK, [side * 1.6, 0.28, 3.1]);
        out.nozzles.push({ pos: [side * 1.6, 0.28, 3.3], r: 0.3, len: 3 });
        surf(slab(m([1.2, 0, 3.2]), m([1.2, 0, 3.9]), m([4.3, 0.04, 3.0]), m([4.3, 0.04, 3.6]), 0.12, 0.06, second),
          m([1.2, 0, 3.2]), m([4.3, 0.04, 3.0]), [-1, 0, 0]);
        surf(slab(m([5.5, 0.06, 3.32]), m([5.5, 0.06, 3.9]), m([9.0, 0.1, 4.44]), m([9.0, 0.1, 4.9]), 0.1, 0.06, second),
          m([5.5, 0.06, 3.32]), m([9.0, 0.1, 4.44]), [-0.4, -side, 0]);
      });
      break;

    case 'bulldog':
      add(hull([[-7, 0.45], [-5.5, 0.8], [-1, 1.05], [3, 1.05], [5.5, 0.85], [7.2, 0.45], [7.9, 0]], main, 8, 0.95, 1.0));
      tube(0.24, 0.24, 1.6, DARK, [0, -0.55, -7.6], 6);
      canopy([0, 0.85, -4.6], [0.62, 0.75, 1.8]);
      tube(1.08, 1.08, 0.4, accent, [0, 0, -2.4]);
      sides((m, side) => {
        add(slab(m([0.8, -0.5, -1.6]), m([0.8, -0.5, 1.6]), m([8.2, -0.1, -0.9]), m([8.2, -0.1, 1.1]), 0.42, 0.16, main));
        box(0.2, 0.5, 2.0, accent, [side * 8.3, -0.3, 0.1]);
        tube(0.36, 0.3, 2.6, second, [side * 3.0, -0.78, -0.2], 6);
        surf(slab(m([5.0, -0.27, 1.33]), m([5.0, -0.27, 1.9]), m([8.0, -0.11, 1.1]), m([8.0, -0.11, 1.6]), 0.14, 0.08, second),
          m([5.0, -0.27, 1.33]), m([8.0, -0.11, 1.1]), [0, -side, 0]);
        tube(0.75, 0.68, 3.4, second, [side * 1.6, 1.25, 3.4], 10);
        tube(0.77, 0.77, 0.3, DARK, [side * 1.6, 1.25, 1.6], 10);
        tube(0.6, 0.5, 0.5, DARK, [side * 1.6, 1.25, 5.3], 10);
        box(0.7, 0.5, 2.0, main, [side * 1.0, 0.85, 3.4]);
        out.nozzles.push({ pos: [side * 1.6, 1.25, 5.6], r: 0.42, len: 3 });
        add(slab(m([0.4, 0.2, 5.6]), m([0.4, 0.2, 7.4]), m([3.3, 0.2, 5.9]), m([3.3, 0.2, 7.4]), 0.2, 0.08, main));
        surf(slab(m([0.4, 0.2, 7.4]), m([0.4, 0.2, 8.0]), m([3.2, 0.2, 7.4]), m([3.2, 0.2, 7.9]), 0.12, 0.07, second),
          m([0.4, 0.2, 7.4]), m([3.2, 0.2, 7.4]), [-1, 0, 0]);
        add(slab(m([3.3, -0.3, 5.7]), m([3.3, -0.3, 7.5]), m([3.3, 2.3, 6.3]), m([3.3, 2.3, 7.5]), 0.16, 0.08, main, true));
        box(0.2, 0.3, 1.0, accent, [side * 3.3, 2.4, 6.95]);
        surf(slab(m([3.3, -0.1, 7.5]), m([3.3, -0.1, 8.0]), m([3.3, 2.1, 7.5]), m([3.3, 2.1, 7.9]), 0.1, 0.07, second, true),
          m([3.3, -0.1, 7.5]), m([3.3, 2.1, 7.5]), [0, 0, 1], 0.4);
      });
      break;

    case 'marauder':
      add(hull([[-6.8, 0.25], [-5, 0.55], [-1.5, 0.9], [2.5, 1.0], [5.0, 0.95], [6.2, 0.8], [6.5, 0.42]], main, 8, 0.9, 1.1));
      tube(0.74, 0.74, 0.35, DARK, [0, 0, -6.1]);
      cone(0.36, 1.0, accent, [0, 0, -6.95]);
      canopy([0, 0.88, -2.0], [0.55, 0.7, 2.6]);
      box(0.3, 0.5, 2.4, second, [0, 0.95, 3.4]);
      tube(0.7, 0.62, 0.4, accent, [0, 0, 4.4]);
      sides((m, side) => {
        box(0.14, 0.14, 1.0, DARK, [side * 0.8, 0.1, -4.9]);
        out.nozzles.push({ pos: [side * 0.86, 0.1, -4.4], r: 0.1, len: 1.2 });
        add(slab(m([0.7, -0.55, -2.2]), m([0.7, -0.55, 0.9]), m([6.8, 0.1, -1.6]), m([6.8, 0.1, 0.2]), 0.36, 0.12, main));
        tube(0.3, 0.2, 2.4, accent, [side * 6.9, 0.1, -0.7], 6);
        tube(0.28, 0.24, 1.8, second, [side * 3.3, -0.62, -0.8], 6);
        surf(slab(m([4.0, -0.2, 0.55]), m([4.0, -0.2, 1.05]), m([6.5, 0.07, 0.22]), m([6.5, 0.07, 0.68]), 0.12, 0.07, second),
          m([4.0, -0.2, 0.55]), m([6.5, 0.07, 0.22]), [0, -side, 0]);
        add(slab(m([0.4, 0.3, 5.0]), m([0.4, 0.3, 6.4]), m([2.9, 0.35, 5.6]), m([2.9, 0.35, 6.4]), 0.16, 0.08, main));
        surf(slab(m([0.4, 0.3, 6.4]), m([0.4, 0.3, 6.9]), m([2.8, 0.35, 6.4]), m([2.8, 0.35, 6.75]), 0.1, 0.06, second),
          m([0.4, 0.3, 6.4]), m([2.8, 0.35, 6.4]), [-1, 0, 0]);
      });
      add(slab([0, 0.5, 4.0], [0, 0.5, 6.4], [0, 3.2, 5.6], [0, 3.2, 6.5], 0.2, 0.1, main, true));
      surf(slab([0, 0.6, 6.4], [0, 0.6, 7.1], [0, 3.0, 6.5], [0, 3.0, 6.95], 0.12, 0.07, second, true), [0, 0.6, 6.4], [0, 3.0, 6.5], [0, 0, 1], 0.4);
      out.props.push({ pos: [0, 0, -6.35], geo: propeller(4, 1.75) });
      break;

    case 'cyclone':
      add(hull([[-6.4, 0.5], [-5, 0.75], [-1.5, 0.9], [2, 0.95], [5, 0.7], [7.2, 0.25], [8.2, 0]], main, 8, 1.0, 0.9));
      cone(0.3, 1.1, DARK, [0, 0, -8.5]);
      canopy([0, 0.66, -4.0], [0.55, 0.68, 1.8]);
      box(1.2, 0.6, 2.6, second, [0, -0.95, -2.6]);
      box(1.05, 0.45, 0.1, DARK, [0, -0.95, -3.92]);
      tube(0.62, 0.5, 1.0, DARK, [0, 0, 6.85]);
      tube(0.98, 0.98, 0.35, accent, [0, 0, 1.6]);
      out.nozzles.push({ pos: [0, 0, 7.35], r: 0.5, len: 5.2 });
      sides((m, side) => {
        add(slab(m([0.8, 0, -3.0]), m([0.8, 0, 1.0]), m([2.4, 0, 0.2]), m([2.4, 0, 1.0]), 0.2, 0.1, second));
        add(slab(m([0.8, -0.05, 0.2]), m([0.8, -0.05, 5.6]), m([5.8, 0, 4.2]), m([5.8, 0, 5.4]), 0.3, 0.08, main));
        box(0.12, 0.12, 1.2, accent, [side * 5.85, 0, 4.8]);
        surf(slab(m([1.4, -0.05, 5.6]), m([1.4, -0.05, 6.2]), m([5.4, 0, 5.4]), m([5.4, 0, 5.9]), 0.12, 0.08, second),
          m([1.4, -0.05, 5.6]), m([5.4, 0, 5.4]), [-1, -side, 0]);
        add(slab(m([0.9, 0.5, 3.6]), m([0.9, 0.5, 6.2]), m([2.1, 3.0, 5.4]), m([2.1, 3.0, 6.5]), 0.18, 0.08, main, true));
        box(0.16, 0.26, 1.0, accent, [side * 2.12, 3.1, 5.95]);
        surf(slab(m([0.95, 0.7, 6.2]), m([0.95, 0.7, 6.7]), m([2.0, 2.8, 6.5]), m([2.0, 2.8, 6.9]), 0.1, 0.07, second, true),
          m([0.95, 0.7, 6.2]), m([2.0, 2.8, 6.5]), [0, 0, 1], 0.35);
      });
      break;

    case 'vanguard':
      add(hull([[-7.4, 0.6], [-6, 0.9], [-2, 1.1], [2.5, 1.15], [5.5, 0.9], [7.6, 0.35], [8.6, 0]], main, 8, 1.2, 0.9));
      cone(0.34, 1.2, DARK, [0, 0, -8.9]);
      canopy([0, 0.8, -4.0], [0.62, 0.75, 2.8]);
      box(1.1, 0.3, 5.0, second, [0, 0.9, 2.2]);
      box(2.9, 0.12, 0.5, accent, [0, 1.0, 0.0]);
      sides((m, side) => {
        box(0.9, 1.1, 3.4, second, [side * 1.6, -0.1, -1.2]);
        box(0.8, 0.95, 0.1, DARK, [side * 1.6, -0.1, -2.92]);
        box(0.5, 0.6, 5.0, second, [side * 1.8, 0.1, 3.0]);
        tube(0.68, 0.58, 1.3, DARK, [side * 0.8, 0, 7.25]);
        out.nozzles.push({ pos: [side * 0.8, 0, 7.9], r: 0.5, len: 5 });
        add(slab(m([1.8, 0.5, -0.8]), m([1.8, 0.5, 3.8]), m([6.6, 0.35, 2.6]), m([6.6, 0.35, 4.0]), 0.32, 0.1, main));
        box(0.14, 0.14, 1.4, accent, [side * 6.66, 0.35, 3.3]);
        surf(slab(m([3.6, 0.44, 3.85]), m([3.6, 0.44, 4.45]), m([6.4, 0.36, 4.0]), m([6.4, 0.36, 4.5]), 0.12, 0.08, second),
          m([3.6, 0.44, 3.85]), m([6.4, 0.36, 4.0]), [0, -side, 0]);
        surf(slab(m([1.4, 0.1, 5.6]), m([1.4, 0.1, 7.8]), m([4.6, 0, 6.8]), m([4.6, 0, 8.0]), 0.16, 0.07, main),
          m([1.4, 0.1, 6.6]), m([4.6, 0, 7.3]), [-1, 0, 0], 0.3);
        add(slab(m([0.9, -0.7, 5.4]), m([0.9, -0.7, 7.2]), m([1.3, -1.5, 6.2]), m([1.3, -1.5, 7.2]), 0.1, 0.06, second, true));
      });
      add(slab([0, 0.9, 3.4], [0, 0.9, 7.0], [0, 4.4, 6.2], [0, 4.4, 7.4], 0.24, 0.1, main, true));
      box(0.18, 0.3, 1.1, accent, [0, 4.5, 6.85]);
      surf(slab([0, 1.1, 7.0], [0, 1.1, 7.65], [0, 4.1, 7.4], [0, 4.1, 7.9], 0.12, 0.08, second, true), [0, 1.1, 7.0], [0, 4.1, 7.4], [0, 0, 1], 0.4);
      break;

    case 'sleigh': {
      // Santa's sleigh: a red tub with gold rails on gold runners, presents stacked behind the driver, and four reindeer in harness ahead.
      const GOLD = 0xe2b23c, FUR = 0x8a5a35, HORN = 0xd9c7a0, SNOW = 0xf4f4f4, SUIT = 0xb81c24, WOOD = 0x5a3d22;
      const tilt = (w: number, h: number, d: number, color: number, pos: V3, rx: number): void => add(prep(new BoxGeometry(w, h, d), color, pos, [rx, 0, 0]));
      const ball = (r: number, color: number, pos: V3, scale: V3 = ONE): void => add(prep(new SphereGeometry(r, 6, 5), color, pos, ZERO, scale));
      box(2.2, 1.0, 4.6, main, [0, 0, 2.2]);
      tilt(2.2, 1.5, 0.28, main, [0, 0.6, -0.42], -0.38);
      tilt(2.2, 0.5, 0.26, second, [0, 1.42, -0.6], 0.6);
      box(2.3, 0.14, 0.24, GOLD, [0, 1.62, -0.48]);
      box(2.2, 1.3, 0.25, main, [0, 0.85, 4.5]);
      box(2.3, 0.14, 0.3, GOLD, [0, 1.55, 4.5]);
      box(2.0, 0.9, 0.2, second, [0, 0.85, 1.85]);
      box(2.42, 0.24, 0.8, accent, [0, 0.05, 3.5]);
      for (const z of [2.2, 4.2]) box(3.3, 0.1, 0.35, DARK, [0, -0.82, z]);
      sides((_m, side) => {
        box(0.15, 0.55, 4.6, second, [side * 1.1, 0.75, 2.2]);
        box(0.2, 0.1, 4.7, GOLD, [side * 1.1, 1.07, 2.2]);
        box(0.16, 0.14, 6.4, GOLD, [side * 0.95, -1.15, 1.8]);
        tilt(0.16, 0.14, 1.25, GOLD, [side * 0.95, -0.78, -1.86], 0.69);
        box(0.16, 0.16, 0.3, accent, [side * 0.95, -0.36, -2.36]);
        for (const z of [0.4, 3.8]) box(0.1, 0.7, 0.1, GOLD, [side * 0.95, -0.8, z]);
        box(0.05, 0.05, 6.4, WOOD, [side * 0.6, 0.24, -3.5]);
      });
      // The driver, in the red suit.
      box(0.7, 0.8, 0.5, SUIT, [0, 0.95, 1.2]);
      box(0.74, 0.12, 0.54, SNOW, [0, 0.6, 1.2]);
      ball(0.26, 0xe8b89a, [0, 1.56, 1.15]);
      box(0.3, 0.24, 0.12, SNOW, [0, 1.42, 0.93]);
      box(0.56, 0.1, 0.56, SNOW, [0, 1.74, 1.17]);
      add(prep(new ConeGeometry(0.26, 0.5, 6), SUIT, [0, 2.02, 1.2]));
      ball(0.09, SNOW, [0, 2.29, 1.2]);
      // Presents and the sack.
      const gift = (w: number, h: number, color: number, ribbon: number, pos: V3): void => {
        box(w, h, w, color, pos);
        box(w + 0.04, h + 0.04, 0.14, ribbon, pos);
        box(0.14, h + 0.04, w + 0.04, ribbon, pos);
      };
      gift(0.8, 0.7, 0x2e9e4f, GOLD, [-0.5, 0.95, 2.7]);
      gift(0.7, 0.55, 0x2f6fd8, SNOW, [0.5, 0.88, 2.6]);
      gift(0.9, 0.6, SNOW, SUIT, [0.38, 0.9, 3.6]);
      gift(0.6, 0.9, 0xd8a020, 0x2e9e4f, [-0.55, 1.05, 3.6]);
      gift(0.55, 0.45, 0x8a3fb0, GOLD, [0, 1.55, 3.1]);
      ball(0.6, 0x7a5230, [0.1, 1.05, 4.0], [1, 1.2, 1]);
      // The team: two pairs on a centre pole, legs flung out in a gallop.
      box(0.08, 0.08, 6.6, WOOD, [0, -0.2, -3.6]);
      for (const z of [-3.6, -6.0]) for (const side of [-1, 1]) {
        const x = side * 0.6;
        box(0.42, 0.48, 1.3, FUR, [x, -0.05, z]);
        box(0.46, 0.52, 0.12, SUIT, [x, -0.05, z - 0.3]);
        ball(0.07, GOLD, [x, -0.36, z - 0.3]);
        tilt(0.22, 0.62, 0.25, FUR, [x, 0.42, z - 0.62], -0.5);
        box(0.24, 0.26, 0.5, FUR, [x, 0.72, z - 0.95]);
        box(0.14, 0.12, 0.1, DARK, [x, 0.68, z - 1.22]);
        box(0.12, 0.14, 0.14, SNOW, [x, 0.1, z + 0.7]);
        for (const e of [-1, 1]) {
          box(0.05, 0.42, 0.05, HORN, [x + e * 0.12, 1.05, z - 0.8]);
          box(0.05, 0.05, 0.26, HORN, [x + e * 0.12, 1.16, z - 0.92]);
          box(0.05, 0.05, 0.2, HORN, [x + e * 0.12, 1.0, z - 0.68]);
          tilt(0.09, 0.62, 0.09, FUR, [x + e * 0.14, -0.52, z - 0.62], 0.6);
          tilt(0.09, 0.62, 0.09, FUR, [x + e * 0.14, -0.52, z + 0.62], -0.6);
        }
      }
      break;
    }
    case 'grinch': {
      // The green sleigh: a lopsided tub on mismatched iron runners, a firework lashed to each side to push it along,
      // a hooded driver, and a sack of stolen presents too big for the back.
      const PURPLE = 0x7a3fb0, LIME = 0x9be24a, SACK = 0x6b4a2e, IRON = 0x3a3f3a, CLOAK = 0x1c3a20, ROPE = 0xc9a13a;
      const rot = (w: number, h: number, d: number, color: number, pos: V3, r: V3): void => add(prep(new BoxGeometry(w, h, d), color, pos, r));
      const ball = (r: number, color: number, pos: V3, scale: V3 = ONE): void => add(prep(new SphereGeometry(r, 6, 5), color, pos, ZERO, scale));
      rot(2.2, 1.0, 4.6, main, [0, 0, 2.2], [0, 0, 0.07]);
      rot(2.2, 1.6, 0.28, main, [0.05, 0.62, -0.42], [-0.5, 0, 0.12]);
      rot(1.4, 0.5, 0.26, second, [0.28, 1.5, -0.78], [0.9, 0, 0.32]);
      rot(2.2, 1.25, 0.25, main, [0, 0.82, 4.5], [0.1, 0, -0.06]);
      box(2.42, 0.24, 0.8, accent, [0, 0.05, 3.5]);
      for (const z of [2.2, 4.2]) box(3.3, 0.1, 0.35, DARK, [0, -0.82, z]);
      sides((_m, side) => {
        rot(0.15, 0.55, 4.6, second, [side * 1.1, 0.75 + side * 0.07, 2.2], [0, 0, 0.07]);
        box(0.16, 0.14, side > 0 ? 6.4 : 5.5, IRON, [side * 0.95, -1.15, side > 0 ? 1.8 : 2.25]);
        rot(0.16, 0.14, 1.4, IRON, [side * 0.95, -0.74, side > 0 ? -1.9 : -1.0], [0.69 + side * 0.2, 0, 0]);
        for (const z of [0.6, 3.8]) box(0.1, 0.7, 0.1, IRON, [side * 0.95, -0.8, z]);
        add(prep(new CylinderGeometry(0.22, 0.22, 2.4, 6), side > 0 ? PURPLE : LIME, [side * 1.42, 0.2, 3.2], [Math.PI / 2, 0, 0]));
        add(prep(new ConeGeometry(0.25, 0.55, 6), accent, [side * 1.42, 0.2, 1.75], [-Math.PI / 2, 0, 0]));
        box(0.5, 0.08, 0.08, ROPE, [side * 1.25, 0.2, 3.0]);
      });
      box(0.7, 0.8, 0.5, CLOAK, [0, 0.95, 1.2]);
      ball(0.3, CLOAK, [0, 1.56, 1.2]);
      add(prep(new ConeGeometry(0.3, 0.6, 6), CLOAK, [0, 1.95, 1.3], [0.35, 0, 0]));
      box(0.56, 0.14, 0.2, PURPLE, [0, 1.32, 0.96]);
      ball(1.0, SACK, [0, 1.55, 3.35], [1.05, 1.25, 1.2]);
      box(0.5, 0.12, 0.5, ROPE, [0, 2.7, 3.35]);
      const gift = (w: number, h: number, color: number, ribbon: number, pos: V3, lean: number): void => {
        rot(w, h, w, color, pos, [0, 0, lean]); rot(w + 0.04, h + 0.04, 0.14, ribbon, pos, [0, 0, lean]); rot(0.14, h + 0.04, w + 0.04, ribbon, pos, [0, 0, lean]);
      };
      gift(0.7, 0.6, 0x3fae3a, PURPLE, [-0.72, 1.0, 2.5], 0.3);
      gift(0.6, 0.5, PURPLE, LIME, [0.75, 0.95, 2.55], -0.25);
      gift(0.65, 0.55, 0xc8202a, 0xf4f4f4, [0.7, 1.9, 3.9], 0.5);
      gift(0.5, 0.5, 0xd8a020, 0xc8202a, [-0.7, 2.05, 3.0], -0.4);
      break;
    }

    default: // skylance
      add(hull([[-6.6, 0.55], [-5.5, 0.75], [-2, 0.95], [1.5, 1.0], [4, 0.85], [6, 0.55], [7.6, 0.2], [8.2, 0]], main, 8, 1, 0.95));
      cone(0.36, 1.2, DARK, [0, 0, -7.75]);
      canopy([0, 0.7, -3.6], [0.6, 0.72, 1.9]);
      box(1.3, 0.75, 2.8, second, [0, -0.85, -1.4]);
      box(1.1, 0.55, 0.1, DARK, [0, -0.85, -2.82]);
      box(0.5, 0.35, 5, second, [0, 0.85, 2]);
      tube(0.62, 0.52, 1.1, DARK, [0, 0, 7.05]);
      tube(1.01, 1.0, 0.4, accent, [0, 0, 2.6]);
      sides((m, side) => {
        add(slab(m([0.8, -0.15, -1.8]), m([0.8, -0.15, 2.4]), m([5.6, -0.05, 1.3]), m([5.6, -0.05, 2.4]), 0.32, 0.12, main));
        box(0.14, 0.14, 1.9, accent, [side * 5.66, -0.05, 1.8]);
        surf(slab(m([3.0, -0.1, 2.4]), m([3.0, -0.1, 2.95]), m([5.4, -0.06, 2.4]), m([5.4, -0.06, 2.85]), 0.12, 0.08, second),
          m([3.0, -0.1, 2.4]), m([5.4, -0.06, 2.4]), [0, -side, 0]);
        surf(slab(m([0.7, 0, 4.3]), m([0.7, 0, 6.4]), m([3.0, 0, 5.6]), m([3.0, 0, 6.5]), 0.16, 0.08, main),
          m([0.7, 0, 5.2]), m([3.0, 0, 5.9]), [-1, 0, 0], 0.3);
      });
      add(slab([0, 0.8, 3.2], [0, 0.8, 6.2], [0, 3.6, 5.4], [0, 3.6, 6.5], 0.22, 0.1, main, true));
      box(0.16, 0.3, 1.1, accent, [0, 3.7, 5.95]);
      surf(slab([0, 1.0, 6.2], [0, 1.0, 6.85], [0, 3.3, 6.45], [0, 3.3, 6.95], 0.12, 0.08, second, true), [0, 1.0, 6.2], [0, 3.3, 6.45], [0, 0, 1], 0.4);
      out.nozzles.push({ pos: [0, 0, 7.6], r: 0.5, len: 5 });
  }

  // Weapon mounts come straight from the shared stats so muzzle flashes and launches line up.
  for (const g of def.gun.mounts) tube(0.07, 0.07, 1.1, DARK, [g[0], g[1], g[2] + 0.3], 5);
  for (const p of def.pylons) box(0.12, 0.3, 1.4, DARK, [p[0], p[1] + 0.12, p[2]]);
  return out;
}

export const missileGeometry = mergeGeometries([
  prep(new CylinderGeometry(0.13, 0.13, 2.4, 6), WHITE, ZERO, [Math.PI / 2, 0, 0]),
  prep(new ConeGeometry(0.13, 0.5, 6), METAL, [0, 0, -1.45], [-Math.PI / 2, 0, 0]),
  prep(new BoxGeometry(0.7, 0.04, 0.5), DARK, [0, 0, 0.95]),
  prep(new BoxGeometry(0.04, 0.7, 0.5), DARK, [0, 0, 0.95]),
])!;

// Unit flame: base at the origin, tip at z = +1.
const flameGeometry = new ConeGeometry(1, 1, 8, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2);

interface Parts {
  body: BufferGeometry;
  lo: BufferGeometry;
  surfaces: { geo: BufferGeometry; pos: Vector3; quat: Quaternion; mix: V3; max: number }[];
  nozzles: Airframe['nozzles'];
  props: Airframe['props'];
  /** Warships: the mounts that train with the aim, and the radar aerials. */
  mounts?: { pos: V3; base: BufferGeometry; gun: BufferGeometry; hinge: V3; maxEl: number; fixedEl?: number }[];
  radars?: { pos: V3; geo: BufferGeometry; rate: number }[];
}
const cache = new Map<string, Parts>();
const X_AXIS = new Vector3(1, 0, 0);

const paints = new Map<number, Color>();
const paint = (hex: number): Color => { let c = paints.get(hex); if (!c) paints.set(hex, (c = new Color(hex))); return c; };
const rv = new Vector3(), rn = new Vector3();

/**
 * A copy of `src` wearing `skin`: it shares the source's vertex positions and normals (so nothing new is
 * uploaded for them) and carries only its own colour buffer. Faces painted in the aircraft's main or trim
 * colour take the skin's colour for that spot; team markings, glass, metalwork and weapons are untouched.
 * `at`/`turn` place a hinged surface back in aircraft space so patterns run across it unbroken.
 */
export function repaint(src: BufferGeometry, def: AircraftDef, skin: Skin, at?: Vector3, turn?: Quaternion): BufferGeometry {
  const [main, second] = (LIVERY[def.key] ?? LIVERY.skylance).map(paint);
  const pos = src.getAttribute('position'), nor = src.getAttribute('normal'), from = src.getAttribute('color').array as Float32Array;
  const col = new Float32Array(from);
  const same = (i: number, c: Color): boolean => Math.abs(from[i] - c.r) < 2e-4 && Math.abs(from[i + 1] - c.g) < 2e-4 && Math.abs(from[i + 2] - c.b) < 2e-4;
  for (let v = 0; v + 2 < pos.count; v += 3) {
    const slot = same(v * 3, main) ? 0 : same(v * 3, second) ? 1 : -1;
    if (slot === -1) continue;
    rv.set((pos.getX(v) + pos.getX(v + 1) + pos.getX(v + 2)) / 3, (pos.getY(v) + pos.getY(v + 1) + pos.getY(v + 2)) / 3, (pos.getZ(v) + pos.getZ(v + 1) + pos.getZ(v + 2)) / 3);
    rn.set(nor.getX(v), nor.getY(v), nor.getZ(v));
    if (at && turn) { rv.applyQuaternion(turn).add(at); rn.applyQuaternion(turn); }
    const hex = skinColour(skin, slot, rv.x, rv.y, rv.z, rn.y);
    if (hex < 0) continue;
    const c = paint(hex);
    for (let k = 0; k < 3; k++) { col[(v + k) * 3] = c.r; col[(v + k) * 3 + 1] = c.g; col[(v + k) * 3 + 2] = c.b; }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', pos);
  g.setAttribute('normal', nor);
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  if (!src.boundingSphere) src.computeBoundingSphere();
  g.boundingSphere = src.boundingSphere;
  return g;
}

function parts(def: AircraftDef, accent: number, skin = 0): Parts {
  const key = `${def.key}:${accent}:${skin}`;
  let p = cache.get(key);
  if (p) return p;
  if (skin > 0 && SKINS[skin]) {
    const base = parts(def, accent), sk = SKINS[skin];
    p = {
      body: repaint(base.body, def, sk), lo: repaint(base.lo, def, sk), nozzles: base.nozzles, props: base.props,
      surfaces: base.surfaces.map((s) => ({ ...s, geo: repaint(s.geo, def, sk, s.pos, s.quat) })),
      mounts: base.mounts?.map((m) => ({ ...m, base: repaint(m.base, def, sk) })), radars: base.radars,
    };
    cache.set(key, p);
    return p;
  }
  if (def.ship) {
    const sf = shipFrame(def, accent);
    p = { body: mergeGeometries(sf.body)!, lo: shipStill(sf), surfaces: [], nozzles: [], props: [], mounts: sf.mounts, radars: sf.radars };
    cache.set(key, p);
    return p;
  }
  const f = airframe(def, accent);
  const body = mergeGeometries(f.body)!;
  // Distant aircraft: everything (surfaces neutral, missiles on) baked into one mesh.
  const loPieces = [body, ...f.surfaces.map((s) => s.geo)];
  for (const py of def.pylons) loPieces.push(missileGeometry.clone().translate(py[0], py[1] - 0.18, py[2]));
  for (const pr of f.props) loPieces.push(pr.geo.clone().translate(...pr.pos));
  const lo = mergeGeometries(loPieces)!;
  const surfaces = f.surfaces.map((s) => {
    const pos = new Vector3((s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2, (s.a[2] + s.b[2]) / 2);
    const q = new Quaternion().setFromUnitVectors(X_AXIS, new Vector3(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]).normalize());
    // Re-express the surface around its hinge so rotating about local x deflects it.
    const geo = s.geo.clone().applyMatrix4(new Matrix4().compose(pos, q, new Vector3(1, 1, 1)).invert());
    return { geo, pos, quat: q, mix: s.mix, max: s.max };
  });
  p = { body, lo, surfaces, nozzles: f.nozzles, props: f.props };
  cache.set(key, p);
  return p;
}

export class PlaneModel {
  readonly root = new Group();
  readonly def: AircraftDef;
  readonly accent: number;
  readonly skin: number;
  private hi = new Group();
  private lo: Mesh;
  private surfaces: { mesh: Mesh; mix: V3; max: number }[] = [];
  private flames: { mesh: Mesh; r: number; len: number }[] = [];
  private props: Mesh[] = [];
  private missiles: Mesh[] = [];
  private spin = 0;
  private mounts: { base: Object3D; gun: Mesh; maxEl: number; fixedEl: number }[] = [];
  private radars: { mesh: Mesh; rate: number }[] = [];
  private az = 0; private el = 0; private sway = Math.random() * 6;

  constructor(aircraft: number, accent: number, skin = 0) {
    this.def = aircraftDef(aircraft);
    this.accent = accent;
    this.skin = skin;
    const p = parts(this.def, accent, skin);
    this.hi.add(new Mesh(p.body, planeMaterial));
    for (const s of p.surfaces) {
      const pivot = new Object3D();
      pivot.position.copy(s.pos);
      pivot.quaternion.copy(s.quat);
      const mesh = new Mesh(s.geo, planeMaterial);
      pivot.add(mesh);
      this.hi.add(pivot);
      this.surfaces.push({ mesh, mix: s.mix, max: s.max });
    }
    for (const n of p.nozzles) {
      const mesh = new Mesh(flameGeometry, flameMaterial);
      mesh.position.set(...n.pos);
      this.hi.add(mesh);
      this.flames.push({ mesh, r: n.r, len: n.len });
    }
    for (const pr of p.props) {
      const mesh = new Mesh(pr.geo, planeMaterial);
      mesh.position.set(...pr.pos);
      this.hi.add(mesh);
      this.props.push(mesh);
    }
    for (const m of p.mounts ?? []) {
      const base = new Mesh(m.base, planeMaterial), gun = new Mesh(m.gun, planeMaterial);
      base.position.set(...m.pos);
      gun.position.set(...m.hinge);
      gun.rotation.x = m.fixedEl ?? 0;
      base.add(gun);
      this.hi.add(base);
      this.mounts.push({ base, gun, maxEl: m.maxEl, fixedEl: m.fixedEl ?? -1 });
    }
    for (const r of p.radars ?? []) {
      const mesh = new Mesh(r.geo, planeMaterial);
      mesh.position.set(...r.pos);
      this.hi.add(mesh);
      this.radars.push({ mesh, rate: r.rate });
    }
    for (const py of this.def.ship ? [] : this.def.pylons) {
      const m = new Mesh(missileGeometry, planeMaterial);
      m.position.set(py[0], py[1] - 0.18, py[2]);
      this.hi.add(m);
      this.missiles.push(m);
    }
    this.lo = new Mesh(p.lo, planeMaterial);
    this.lo.visible = false;
    this.root.add(this.hi, this.lo);
  }

  /**
   * Animates control surfaces, engine and stores. `ready` is a bitmask of pylons still carrying a
   * missile; `detail` = false collapses the aircraft to a single static draw call (distance LOD).
   */
  update(dt: number, pitch: number, yaw: number, roll: number, throttle: number, ready: number, detail: boolean): void {
    this.hi.visible = detail;
    this.lo.visible = !detail;
    if (this.def.ship) {
      // A ship: `pitch` and `roll` carry where its weapons point (elevation over a quarter turn, bearing off the bow over a half turn).
      // The hull rides the swell a little, more for a small one.
      this.sway += dt;
      const lift = 0.5 / Math.sqrt(this.def.ship.len);
      const rock = this.hi.rotation.set(Math.sin(this.sway * 0.9) * lift * 0.18, 0, Math.sin(this.sway * 0.63 + 1) * lift * 0.3 - yaw * Math.min(1, throttle) * lift * 0.5);
      this.lo.rotation.copy(rock);
      if (!detail) return;
      const want = roll * Math.PI, turn = Math.min(1, dt * 7);
      let d = want - this.az;
      d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
      this.az += d * turn;
      this.el += (pitch * (Math.PI / 2) - this.el) * turn;
      for (const m of this.mounts) {
        m.base.rotation.y = this.az;
        if (m.fixedEl < 0) m.gun.rotation.x = clamp(this.el, -0.08, m.maxEl);
      }
      for (const r of this.radars) r.mesh.rotation.y += dt * r.rate;
      return;
    }
    if (!detail) return;
    const k = Math.min(1, dt * 12);
    for (const s of this.surfaces) {
      const target = clamp(pitch * s.mix[0] + roll * s.mix[1] + yaw * s.mix[2], -1, 1) * s.max;
      s.mesh.rotation.x += (target - s.mesh.rotation.x) * k;
    }
    const power = Math.max(0, throttle - 0.15) * (throttle > 0.9 ? 1.5 : 1) * (0.85 + Math.random() * 0.3);
    for (const f of this.flames) {
      f.mesh.visible = power > 0.03;
      f.mesh.scale.set(f.r, f.r, f.len * power);
    }
    if (this.props.length > 0) {
      this.spin += dt * (15 + Math.min(1, throttle) * 45);
      for (const pr of this.props) pr.rotation.z = this.spin;
    }
    for (let i = 0; i < this.missiles.length; i++) this.missiles[i].visible = ((ready >> i) & 1) === 1;
  }
}
