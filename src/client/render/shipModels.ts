/**
 * Procedural low-poly warships. Like the aircraft, each is built from simple solids merged into one
 * vertex-coloured geometry; the turrets, launchers and radar stay separate so they can turn.
 * Ship space is aircraft space: +x starboard, +y up, -z the bow, with the waterline at y = 0.
 */
import { BoxGeometry, BufferGeometry, Color, CylinderGeometry, Float32BufferAttribute } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AircraftDef, Vec3Tuple as V3 } from '../../shared/aircraft.ts';
import { prep } from './models.ts';

/** A mount that trains with the ship's aim: `base` turns, `gun` turns with it and also elevates about `hinge`. */
export interface ShipMount {
  pos: V3; base: BufferGeometry; gun: BufferGeometry; hinge: V3;
  /** Highest the barrels go, radians; a launcher holds one elevation whatever the aim. */
  maxEl: number; fixedEl?: number;
}
export interface ShipFrame { body: BufferGeometry[]; mounts: ShipMount[]; radars: { pos: V3; geo: BufferGeometry; rate: number }[] }

const DECK = 0x7b7f84, STEEL = 0x4d535b, DARK = 0x2a2e34, GLASS = 0x18222e, BOOT = 0x6b2420, WHITE = 0xe6e6e6;
/** Hull paint and trim per ship; the same two colours a paint scheme replaces. */
export const SHIP_LIVERY: Record<string, [number, number]> = {
  patrolboat: [0x8d979f, 0x5f6a73], destroyer: [0x808a93, 0x58626c], battleship: [0x727c86, 0x4e5861],
};

const box = (w: number, h: number, d: number, color: number, pos: V3, rot: V3 = [0, 0, 0]): BufferGeometry => prep(new BoxGeometry(w, h, d), color, pos, rot);
const tube = (r0: number, r1: number, h: number, color: number, pos: V3, rot: V3 = [0, 0, 0], seg = 8): BufferGeometry => prep(new CylinderGeometry(r0, r1, h, seg), color, pos, rot);
/** A barrel of length `len` lying along -z from the origin. */
const barrel = (r: number, len: number, color: number, x = 0, y = 0): BufferGeometry => tube(r, r, len, color, [x, y, -len / 2], [Math.PI / 2, 0, 0], 6);

/**
 * The hull: a pointed bow, full beam amidships and a slightly narrower transom, flared from the keel to the deck.
 * Three bands of colour: anti-fouling below the waterline, the ship's paint above it, and the deck.
 */
function hullGeo(len: number, beam: number, free: number, paintHex: number, deckHex: number): BufferGeometry {
  const st = [0, 0.07, 0.18, 0.34, 0.7, 0.9, 1], wide = [0.02, 0.36, 0.72, 1, 1, 0.9, 0.78];
  const pos: number[] = [], col: number[] = [];
  const paint = new Color(paintHex), boot = new Color(BOOT), deck = new Color(deckHex);
  const tri = (a: V3, b: V3, c: V3, k: Color): void => { for (const p of [a, b, c]) { pos.push(p[0], p[1], p[2]); col.push(k.r, k.g, k.b); } };
  const quad = (a: V3, b: V3, c: V3, d: V3, k: Color): void => { tri(a, b, c, k); tri(a, c, d, k); };
  // The bow rises a little (sheer), as a ship's does.
  const ring = (i: number): { z: number; w: number; top: number } => ({ z: (st[i] - 0.5) * len, w: (wide[i] * beam) / 2, top: free * (1 + 0.28 * Math.max(0, 1 - st[i] / 0.34)) });
  for (let i = 0; i + 1 < st.length; i++) {
    const a = ring(i), b = ring(i + 1);
    for (const s of [-1, 1]) {
      const P = (r: { z: number; w: number; top: number }, y: number, f: number): V3 => [s * r.w * f, y, r.z];
      const lowA = P(a, -2, 0.62), midA = P(a, 0.7, 0.86), topA = P(a, a.top, 1), lowB = P(b, -2, 0.62), midB = P(b, 0.7, 0.86), topB = P(b, b.top, 1);
      if (s < 0) { quad(lowA, lowB, midB, midA, boot); quad(midA, midB, topB, topA, paint); }
      else { quad(lowB, lowA, midA, midB, boot); quad(midB, midA, topA, topB, paint); }
    }
    quad([-a.w, a.top, a.z], [-b.w, b.top, b.z], [b.w, b.top, b.z], [a.w, a.top, a.z], deck);
  }
  const t = ring(st.length - 1);
  quad([-t.w * 0.62, -2, t.z], [-t.w, t.top, t.z], [t.w, t.top, t.z], [t.w * 0.62, -2, t.z], paint);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** A twin anti-aircraft mount: a drum that turns and two thin barrels that elevate. */
function aaMount(pos: V3, k: number): ShipMount {
  return {
    pos, hinge: [0, 0.9 * k, 0], maxEl: 1.4,
    base: mergeGeometries([tube(0.9 * k, 1.05 * k, 0.7 * k, STEEL, [0, 0.35 * k, 0]), box(1.3 * k, 0.9 * k, 1.1 * k, STEEL, [0, 0.95 * k, 0.25 * k])])!,
    gun: mergeGeometries([barrel(0.09 * k, 2.6 * k, DARK, -0.28 * k), barrel(0.09 * k, 2.6 * k, DARK, 0.28 * k), box(0.9 * k, 0.4 * k, 0.8 * k, DARK, [0, 0, -0.2 * k])])!,
  };
}

/** A gun house with `n` barrels: the deck gun of a small ship or a battleship's main battery. */
function turret(pos: V3, w: number, h: number, d: number, n: number, len: number, r: number, paintHex: number): ShipMount {
  const guns: BufferGeometry[] = [];
  for (let i = 0; i < n; i++) guns.push(barrel(r, len, DARK, (i - (n - 1) / 2) * (w / (n + 0.6))));
  guns.push(box(w * 0.8, r * 3, r * 4, DARK, [0, 0, -r]));
  return {
    pos, hinge: [0, h * 0.55, -d * 0.42], maxEl: 0.85,
    base: mergeGeometries([tube(w * 0.42, w * 0.46, h * 0.25, STEEL, [0, h * 0.12, 0], [0, 0, 0], 10), box(w, h * 0.78, d, paintHex, [0, h * 0.6, 0]), box(w * 0.7, h * 0.2, d * 0.6, STEEL, [0, h * 1.02, d * 0.1])])!,
    gun: mergeGeometries(guns)!,
  };
}

/** A box launcher of four canisters, held at a steep angle and trained with the aim. */
function launcher(pos: V3, k: number): ShipMount {
  const cells: BufferGeometry[] = [box(1.5 * k, 1.5 * k, 3.2 * k, STEEL, [0, 0, 0])];
  for (const x of [-0.36, 0.36]) for (const y of [-0.36, 0.36]) cells.push(box(0.5 * k, 0.5 * k, 0.1 * k, WHITE, [x * k, y * k, -1.62 * k]));
  return {
    pos, hinge: [0, 1.3 * k, 0], maxEl: 0.6, fixedEl: 0.55,
    base: tube(0.7 * k, 0.9 * k, 1.1 * k, STEEL, [0, 0.55 * k, 0]),
    gun: mergeGeometries(cells)!,
  };
}

/** A radar aerial: a bar (or a curved dish) on a short post, turning all the time. */
function radar(w: number): BufferGeometry {
  return mergeGeometries([box(w, w * 0.28, w * 0.08, DARK, [0, w * 0.2, 0]), box(w * 0.1, w * 0.3, w * 0.1, STEEL, [0, 0, 0]), box(w * 0.7, w * 0.05, w * 0.3, STEEL, [0, w * 0.36, 0.1 * w])])!;
}

export function shipFrame(def: AircraftDef, accent: number): ShipFrame {
  const sh = def.ship!, [paint, trim] = SHIP_LIVERY[def.key] ?? SHIP_LIVERY.destroyer;
  const L = sh.len, B = sh.beam, body: BufferGeometry[] = [], mounts: ShipMount[] = [], radars: ShipFrame['radars'] = [];
  // The team's colour is carried on the funnel band, the bow flash and the ensign, never on the hull, so paint schemes stay readable.
  const flag = (x: number, y: number, z: number, s: number): void => { body.push(tube(0.06 * s, 0.06 * s, 3 * s, DARK, [x, y + 1.5 * s, z], [0, 0, 0], 5), box(0.06 * s, 1 * s, 1.7 * s, accent, [x, y + 2.4 * s, z + 0.9 * s])); };
  if (def.key === 'patrolboat') {
    const f = 2.6;
    body.push(hullGeo(L, B, f, paint, DECK));
    body.push(box(5, 2.6, 9, trim, [0, f + 1.3, -1]), box(4.4, 1.7, 4.4, paint, [0, f + 3.4, -2.6]), box(4.5, 0.7, 0.2, GLASS, [0, f + 3.6, -4.82]));
    body.push(box(0.25, 0.7, 4, GLASS, [-2.22, f + 3.6, -2.6]), box(0.25, 0.7, 4, GLASS, [2.22, f + 3.6, -2.6]));
    body.push(tube(0.16, 0.22, 3.4, STEEL, [0, f + 5.9, -1.2]), box(2.6, 0.12, 0.12, STEEL, [0, f + 6.6, -1.2]));
    body.push(box(B * 0.5, 0.5, 0.4, accent, [0, f + 0.4, -L * 0.36]), box(3.2, 0.5, 5.2, accent, [0, f + 2.86, 1.2]));
    body.push(box(1.6, 1.1, 2.4, DARK, [0, f + 0.55, 15]), tube(0.5, 0.5, 2.6, DARK, [0, f + 3.2, 3.4]));
    flag(0, f, L * 0.47, 0.9);
    mounts.push(aaMount([0, f + 0.2, -8], 1.15));
    for (const p of def.pylons) mounts.push(launcher([p[0], f, p[2]], 0.8));
    radars.push({ pos: [0, f + 7.6, -1.2], geo: radar(2.2), rate: 2.6 });
  } else if (def.key === 'destroyer') {
    const f = 4.5;
    body.push(hullGeo(L, B, f, paint, DECK));
    body.push(box(9, 3.4, 30, trim, [0, f + 1.7, -1]), box(7.6, 3.6, 10, paint, [0, f + 5.2, -9]), box(7.7, 0.9, 0.25, GLASS, [0, f + 5.9, -14.05]));
    body.push(box(0.25, 0.9, 7, GLASS, [-3.83, f + 5.9, -10]), box(0.25, 0.9, 7, GLASS, [3.83, f + 5.9, -10]));
    body.push(tube(0.3, 0.5, 6.5, STEEL, [0, f + 10.2, -8]), box(5, 0.16, 0.16, STEEL, [0, f + 11.4, -8]), box(0.16, 0.16, 3, STEEL, [0, f + 12.4, -8]));
    body.push(tube(1.5, 1.9, 5, trim, [0, f + 5.9, 2], [0.12, 0, 0], 10), tube(1.55, 1.55, 0.9, accent, [0, f + 7.6, 2.2], [0.12, 0, 0], 10), tube(1.3, 1.5, 0.5, DARK, [0, f + 8.5, 2.3], [0.12, 0, 0], 10));
    body.push(box(B * 0.42, 0.6, 0.5, accent, [0, f + 0.9, -L * 0.4]), box(7, 0.25, 12, DARK, [0, f + 0.14, 33]));
    body.push(box(6, 2.4, 7, trim, [0, f + 4.6, 9]));
    flag(0, f, L * 0.47, 1.4);
    mounts.push(turret([0, f, -22], 4.2, 2.7, 5.2, 2, 6.5, 0.22, paint));
    mounts.push(aaMount([-3.4, f + 3.45, 6], 1.3), aaMount([3.4, f + 3.45, 6], 1.3));
    for (const p of def.pylons) mounts.push(launcher([p[0], f, p[2]], 1.15));
    radars.push({ pos: [0, f + 13.6, -8], geo: radar(4.2), rate: 1.8 }, { pos: [0, f + 6, 11], geo: radar(2.4), rate: 3.2 });
  } else {
    const f = 6;
    body.push(hullGeo(L, B, f, paint, DECK));
    body.push(box(14, 5, 44, trim, [0, f + 2.5, 1]), box(9.5, 6, 11, paint, [0, f + 8, -11]), box(7, 5, 7, trim, [0, f + 13.5, -11]), box(7.1, 1, 0.3, GLASS, [0, f + 14.6, -14.55]));
    body.push(box(0.3, 1, 5, GLASS, [-3.53, f + 14.6, -11.6]), box(0.3, 1, 5, GLASS, [3.53, f + 14.6, -11.6]));
    body.push(tube(0.4, 0.7, 6, STEEL, [0, f + 19, -10]), box(6.5, 0.2, 0.2, STEEL, [0, f + 20.5, -10]));
    for (const z of [0, 9]) body.push(tube(2.1, 2.6, 7, trim, [0, f + 8.5, z], [0.1, 0, 0], 10), tube(2.15, 2.15, 1.1, accent, [0, f + 10.8, z + 0.25], [0.1, 0, 0], 10), tube(1.9, 2.1, 0.6, DARK, [0, f + 12.1, z + 0.35], [0.1, 0, 0], 10));
    body.push(box(B * 0.4, 0.8, 0.6, accent, [0, f + 1.4, -L * 0.42]), box(8, 3, 9, paint, [0, f + 6.5, 19]));
    body.push(tube(3.5, 3.7, 2.2, STEEL, [0, f + 1.1, -40], [0, 0, 0], 10), tube(3.5, 3.7, 4.4, STEEL, [0, f + 2.2, -28], [0, 0, 0], 10), tube(3.5, 3.7, 2.2, STEEL, [0, f + 1.1, 28], [0, 0, 0], 10));
    flag(0, f, L * 0.475, 1.9);
    mounts.push(turret([0, f + 2, -40], 8.4, 3.6, 10, 3, 15, 0.42, paint), turret([0, f + 4.2, -28], 8.4, 3.6, 10, 3, 15, 0.42, paint), turret([0, f + 2, 28], 8.4, 3.6, 10, 3, 15, 0.42, paint));
    for (const m of def.gun.mounts) mounts.push(aaMount([m[0], f + 5, m[2]], 1.5));
    for (const p of def.pylons) mounts.push(launcher([p[0], f, p[2] + 14], 1.3));
    radars.push({ pos: [0, f + 22.2, -10], geo: radar(5.6), rate: 1.5 }, { pos: [0, f + 16.2, -11], geo: radar(3), rate: 2.8 });
  }
  return { body, mounts, radars };
}

/** The whole ship as one mesh with every mount trained fore and aft: what is drawn at a distance, and what sinks. */
export function shipStill(f: ShipFrame): BufferGeometry {
  const pieces = [...f.body];
  for (const m of f.mounts) {
    pieces.push(m.base.clone().translate(...m.pos));
    const g = m.gun.clone();
    if (m.fixedEl) g.rotateX(m.fixedEl);
    pieces.push(g.translate(m.pos[0] + m.hinge[0], m.pos[1] + m.hinge[1], m.pos[2] + m.hinge[2]));
  }
  for (const r of f.radars) pieces.push(r.geo.clone().translate(...r.pos));
  return mergeGeometries(pieces)!;
}
