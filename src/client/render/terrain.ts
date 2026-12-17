/**
 * The ground mesh. `terrainPlan.ts` decides how finely each part is drawn; this turns the plan into a
 * handful of flat-shaded, vertex-coloured meshes (one per quarter-of-a-quarter of the map, so whole
 * regions are frustum-culled together) with the daylight already in their colours.
 */
import { BufferGeometry, Color, Float32BufferAttribute } from 'three';
import { AIRFIELDS, GROUND_TARGETS, MAP, MAP_HALF, SITES, airfieldSide, inSite, noise2, terrainHeight } from '../../shared/map.ts';
import type { QualityPreset } from '../settings.ts';
import { bakeDaylight } from './light.ts';
import { BLOCK, DROWNED, planTerrain, type Exact, type TerrainPlan } from './terrainPlan.ts';

/** How far the modelled ground reaches; beyond it a plain (or the open sea) runs to the horizon. */
export const LAND_HALF = 5900;
/** The ground is cut into REGIONS x REGIONS meshes. */
const REGIONS = 4;

const tmpColor = new Color();
const hues = new Map<number, Color>();
const hue = (hex: number): Color => { let c = hues.get(hex); if (!c) hues.set(hex, (c = new Color(hex))); return c; };

/** Ground colour by height and steepness, from the current map's palette. */
export function landColor(h: number, ny: number, x: number, z: number): Color {
  const L = MAP.look;
  let c = h < L.shoreAt ? L.shore : ny < 0.72 && h > 30 ? L.rock : h > L.peakAt ? L.peak : h > L.rockAt ? L.rock : h > L.uplandAt ? L.upland : L.ground;
  // A frozen lake is a level sheet of ice.
  for (const l of MAP.lakes) if (Math.abs(h - l.level) < 1.5 && Math.hypot(x - l.x, z - l.z) < l.r) { c = L.ice; break; }
  return tmpColor.copy(hue(c)).multiplyScalar(0.9 + 0.12 * noise2(x * 0.011, z * 0.011));
}

/** Where structures stand and paving ends: the spots at which the drawn ground has to match the true ground. */
export function exactSpots(): Exact[] {
  const out: Exact[] = [];
  for (const t of GROUND_TARGETS) if (t.y > 0.5) out.push({ x: t.x, z: t.z });
  for (const s of SITES) {
    if (s.kind === 'fleet') continue;
    for (const d of s.decor) out.push({ x: d[0], z: d[1] });
    if (s.hx) for (const fx of [-1, 1]) for (const fz of [-1, -0.5, 0, 0.5, 1]) out.push({ x: s.x + fx * (s.hx + 5), z: s.z + fz * (s.hz + 15) });
    else for (let k = 0; k < 16; k++) out.push({ x: s.x + Math.cos(k * 0.3927) * (s.r - 2), z: s.z + Math.sin(k * 0.3927) * (s.r - 2) });
  }
  for (const a of AIRFIELDS) {
    const side = airfieldSide(a), tz = a.length * 0.3;
    for (const f of [-0.5, -0.4, -0.2, 0, 0.2, 0.4, 0.5]) out.push({ x: a.x - a.width / 2, z: a.z + f * a.length }, { x: a.x + a.width / 2, z: a.z + f * a.length }, { x: a.x + side * 72, z: a.z + f * a.length * 0.8 });
    for (const dz of [-115, -72, 0, 72, 115]) out.push({ x: a.x + side * 192, z: a.z + dz }, { x: a.x + side * 222, z: a.z + dz });
    out.push({ x: a.x + side * 95, z: a.z + tz }, { x: a.x + side * 100, z: a.z - tz }, { x: a.x + side * 222, z: a.z - tz + 36 });
  }
  return out;
}

/** True on ground the map has levelled: a site's pad or an airfield's plateau, plus `margin`. */
export const levelled = (x: number, z: number, margin: number): boolean =>
  inSite(x, z, margin + 10) || AIRFIELDS.some((a) => Math.abs(x - a.x) < 250 + margin && Math.abs(z - a.z) < a.length * 0.6 + margin);

/**
 * The height of the level ground at a point within `margin` of it: the pad of a round site or the plateau of
 * an airfield (the same shapes shared/map.ts levels). NaN anywhere else.
 */
export function flatAt(x: number, z: number, margin: number): number {
  let blending = false;
  for (const s of SITES) {
    if (s.hx || s.kind === 'fleet') continue;
    const dx = x - s.x, dz = z - s.z, lim = s.r + 90;
    if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
    const d = Math.sqrt(dx * dx + dz * dz) - s.r;
    if (d < margin) return terrainHeight(s.x, s.z);
    if (d < 90) blending = true; // on a plateau but in the slope down to a pad: neither is level here
  }
  if (!blending) for (const a of AIRFIELDS) if (Math.abs(x - a.x) < 250 + margin && Math.abs(z - a.z) < a.length * 0.6 + margin) return a.elev;
  return NaN;
}

export function planFor(q: Pick<QualityPreset, 'terrain' | 'lift' | 'level'>): TerrainPlan {
  return planTerrain(terrainHeight, {
    half: LAND_HALF, focus: MAP_HALF + 150, budget: q.terrain, minDepth: 3, maxDepth: q.level === 'low' ? 7 : 8, tol: 0.5,
    exact: exactSpots(), exactTol: 0.4, exactDepth: 9, sea: MAP.sea, lift: q.lift, level: levelled, flat: flatAt,
  });
}

/** One geometry per region of the map that has any land in it. */
export function terrainGeometries(plan: TerrainPlan): BufferGeometry[] {
  const N = BLOCK + 1, span = (plan.half * 2) / REGIONS;
  const pos: number[][] = [], col: number[][] = [];
  for (let i = 0; i < REGIONS * REGIONS; i++) { pos.push([]); col.push([]); }
  for (const l of plan.leaves) {
    if (!l.tris) continue;
    const ri = Math.min(REGIONS - 1, Math.floor((l.x + l.size / 2 + plan.half) / span)), rj = Math.min(REGIONS - 1, Math.floor((l.z + l.size / 2 + plan.half) / span));
    const P = pos[rj * REGIONS + ri], C = col[rj * REGIONS + ri], s = l.size / BLOCK, hs = l.hs;
    const tri = (ax: number, az: number, ah: number, bx: number, bz: number, bh: number, cx: number, cz: number, ch: number): void => {
      if (ah < DROWNED && bh < DROWNED && ch < DROWNED) return;
      // Flat-shading normal, used to paint steep faces as rock.
      const ux = bx - ax, uy = bh - ah, uz = bz - az, vx = cx - ax, vy = ch - ah, vz = cz - az;
      const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
      const c = landColor((ah + bh + ch) / 3, fy / Math.hypot(fx, fy, fz), (ax + bx + cx) / 3, (az + bz + cz) / 3);
      P.push(ax, ah, az, bx, bh, bz, cx, ch, cz);
      for (let k = 0; k < 3; k++) C.push(c.r, c.g, c.b);
    };
    for (let j = 0; j < BLOCK; j++) for (let i = 0; i < BLOCK; i++) {
      const xa = l.x + i * s, xb = xa + s, za = l.z + j * s, zb = za + s;
      const a = hs[j * N + i], b = hs[j * N + i + 1], c = hs[(j + 1) * N + i], e = hs[(j + 1) * N + i + 1];
      tri(xa, za, a, xa, zb, c, xb, za, b);
      tri(xb, za, b, xa, zb, c, xb, zb, e);
    }
    if (!l.skirt) continue;
    // A wall hanging from each edge that meets a block of another size, so no gap shows where their triangles differ.
    const drop = Math.max(14, s * 0.6) + 10;
    const wall = (ax: number, az: number, ah: number, bx: number, bz: number, bh: number): void => {
      if (ah < DROWNED && bh < DROWNED) return;
      const c = landColor((ah + bh) / 2, 1, (ax + bx) / 2, (az + bz) / 2);
      P.push(ax, ah, az, bx, bh, bz, ax, ah - drop, az, bx, bh, bz, bx, bh - drop, bz, ax, ah - drop, az);
      for (let k = 0; k < 6; k++) C.push(c.r, c.g, c.b);
    };
    const x1 = l.x + l.size, z1 = l.z + l.size;
    for (let i = 0; i < BLOCK; i++) {
      if (l.skirt & 1) wall(l.x + (i + 1) * s, l.z, hs[i + 1], l.x + i * s, l.z, hs[i]);
      if (l.skirt & 2) wall(l.x + i * s, z1, hs[BLOCK * N + i], l.x + (i + 1) * s, z1, hs[BLOCK * N + i + 1]);
      if (l.skirt & 4) wall(l.x, l.z + i * s, hs[i * N], l.x, l.z + (i + 1) * s, hs[(i + 1) * N]);
      if (l.skirt & 8) wall(x1, l.z + (i + 1) * s, hs[(i + 1) * N + BLOCK], x1, l.z + i * s, hs[i * N + BLOCK]);
    }
  }
  const out: BufferGeometry[] = [];
  for (let i = 0; i < pos.length; i++) {
    if (!pos[i].length) continue;
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos[i], 3));
    g.setAttribute('color', new Float32BufferAttribute(col[i], 3));
    out.push(bakeDaylight(g));
  }
  return out;
}
