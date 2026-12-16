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
export const TEAM_RED = 0xd8432f;
export const TEAM_BLUE = 0x2f6fd8;
export const TEAM_NONE = 0xe2a12c;

const GLASS = 0x18222e, DARK = 0x2b2f36, METAL = 0x6a6f78, WHITE = 0xe6e6e6;
export const LIVERY: Record<string, [number, number]> = {
  skylance: [0x8e9bab, 0x6d7a8a],
  razorwing: [0xb8a17a, 0x8d7a5b],
  ironhide: [0x6c744a, 0x535a39],
  nightshade: [0x3d434d, 0x2c3138],
  stormcrow: [0x4d6b88, 0x3a536c],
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
  prop: { pos: V3; geo: BufferGeometry } | null;
}

function airframe(def: AircraftDef, accent: number): Airframe {
  const [main, second] = LIVERY[def.key] ?? LIVERY.skylance;
  const out: Airframe = { body: [], surfaces: [], nozzles: [], prop: null };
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
      const blades = [prep(new CylinderGeometry(0.22, 0.22, 0.5, 6), DARK, ZERO, [Math.PI / 2, 0, 0])];
      for (let i = 0; i < 3; i++) {
        blades.push(prep(new BoxGeometry(0.26, 1.7, 0.07), DARK, [0, 0.95, 0]).applyMatrix4(new Matrix4().makeRotationZ((i * Math.PI * 2) / 3)));
      }
      out.prop = { pos: [0, 0, -6.05], geo: mergeGeometries(blades)! };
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
  prop: Airframe['prop'];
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
      body: repaint(base.body, def, sk), lo: repaint(base.lo, def, sk), nozzles: base.nozzles, prop: base.prop,
      surfaces: base.surfaces.map((s) => ({ ...s, geo: repaint(s.geo, def, sk, s.pos, s.quat) })),
    };
    cache.set(key, p);
    return p;
  }
  const f = airframe(def, accent);
  const body = mergeGeometries(f.body)!;
  // Distant aircraft: everything (surfaces neutral, missiles on) baked into one mesh.
  const loPieces = [body, ...f.surfaces.map((s) => s.geo)];
  for (const py of def.pylons) loPieces.push(missileGeometry.clone().translate(py[0], py[1] - 0.18, py[2]));
  if (f.prop) loPieces.push(f.prop.geo.clone().translate(...f.prop.pos));
  const lo = mergeGeometries(loPieces)!;
  const surfaces = f.surfaces.map((s) => {
    const pos = new Vector3((s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2, (s.a[2] + s.b[2]) / 2);
    const q = new Quaternion().setFromUnitVectors(X_AXIS, new Vector3(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]).normalize());
    // Re-express the surface around its hinge so rotating about local x deflects it.
    const geo = s.geo.clone().applyMatrix4(new Matrix4().compose(pos, q, new Vector3(1, 1, 1)).invert());
    return { geo, pos, quat: q, mix: s.mix, max: s.max };
  });
  p = { body, lo, surfaces, nozzles: f.nozzles, prop: f.prop };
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
  private prop: Mesh | null = null;
  private missiles: Mesh[] = [];
  private spin = 0;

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
    if (p.prop) {
      this.prop = new Mesh(p.prop.geo, planeMaterial);
      this.prop.position.set(...p.prop.pos);
      this.hi.add(this.prop);
    }
    for (const py of this.def.pylons) {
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
    if (this.prop) {
      this.spin += dt * (15 + throttle * 45);
      this.prop.rotation.z = this.spin;
    }
    for (let i = 0; i < this.missiles.length; i++) this.missiles[i].visible = ((ready >> i) & 1) === 1;
  }
}
