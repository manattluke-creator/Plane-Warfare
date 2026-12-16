/**
 * "Archipelago" battle map. Everything here is pure data + maths so the server (collision)
 * and the client (terrain meshes) agree exactly. Add a new map by exporting the same shape.
 */
import { clamp, lerp, smoothstep } from './math.ts';

/** Half-width of the square combat area, metres. */
export const MAP_HALF = 5000;
export const MAP_CEILING = 3000;
/** Seconds a pilot may stay outside the combat area before being destroyed. */
export const OOB_LIMIT = 10;
/** Leaving this far is instantly fatal. */
export const HARD_LIMIT = MAP_HALF + 1500;

export interface Island { x: number; z: number; r: number; h: number; px: number; pz: number; seed: number }
export interface Airfield { x: number; z: number; elev: number; length: number; width: number; team: number }
export interface SpawnPoint { x: number; y: number; z: number; dx: number; dz: number }

/** r = coastline radius, h = peak height, (px,pz) = peak offset from the island centre. */
export const ISLANDS: Island[] = [
  { x: -3400, z: 0, r: 1150, h: 340, px: -650, pz: 380, seed: 1 },
  { x: 3400, z: 0, r: 1150, h: 340, px: 650, pz: -380, seed: 2 },
  { x: 0, z: 0, r: 1250, h: 980, px: 60, pz: -40, seed: 3 },
  { x: -1750, z: -2750, r: 800, h: 380, px: 280, pz: -260, seed: 4 },
  { x: 2000, z: -2650, r: 900, h: 720, px: 0, pz: 0, seed: 5 },
  { x: -2000, z: 2650, r: 880, h: 820, px: 0, pz: 0, seed: 6 },
  { x: 1750, z: 2800, r: 720, h: 360, px: -150, pz: 200, seed: 7 },
  { x: 100, z: -4000, r: 520, h: 190, px: 0, pz: 0, seed: 8 },
  { x: -150, z: 3950, r: 480, h: 170, px: 0, pz: 0, seed: 9 },
  { x: -4100, z: -3700, r: 430, h: 210, px: 0, pz: 0, seed: 10 },
  { x: 4100, z: 3700, r: 450, h: 240, px: 0, pz: 0, seed: 11 },
  { x: 4000, z: -3900, r: 360, h: 130, px: 0, pz: 0, seed: 12 },
  { x: -3950, z: 3850, r: 390, h: 150, px: 0, pz: 0, seed: 13 },
];

/** Runways run north–south (along z). team: 0 = Red base, 1 = Blue base, -1 = neutral. */
export const AIRFIELDS: Airfield[] = [
  { x: -3250, z: -50, elev: 14, length: 1000, width: 45, team: 0 },
  { x: 3250, z: 50, elev: 14, length: 1000, width: 45, team: 1 },
  { x: -1820, z: -2680, elev: 16, length: 620, width: 35, team: -1 },
];

function hash(i: number, j: number): number {
  const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Smooth value noise in [-1, 1]. */
export function noise2(x: number, z: number): number {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = lerp(hash(xi, zi), hash(xi + 1, zi), u);
  const b = lerp(hash(xi, zi + 1), hash(xi + 1, zi + 1), u);
  return lerp(a, b, v) * 2 - 1;
}

/** Ground height in metres; sea level is 0 and anything below it is under water. */
export function terrainHeight(x: number, z: number): number {
  let h = -60;
  for (const is of ISLANDS) {
    const dx = x - is.x, dz = z - is.z;
    const lim = is.r * 1.35;
    if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
    const ang = Math.atan2(dz, dx);
    const wobble = 1 + 0.16 * Math.sin(ang * 3 + is.seed) + 0.09 * Math.sin(ang * 7 + is.seed * 1.7);
    const t = Math.sqrt(dx * dx + dz * dz) / (is.r * wobble);
    if (t > 1.3) continue;
    // Low coastal plain that slopes into the sea around t = 1.
    let v = 18 * (1 - smoothstep(0.75, 1.05, t)) - 60 * smoothstep(1.0, 1.3, t);
    const pdx = x - (is.x + is.px), pdz = z - (is.z + is.pz);
    const pt = Math.sqrt(pdx * pdx + pdz * pdz) / (is.r * 0.7);
    if (pt < 1) v += is.h * Math.pow(1 - pt, 1.6) * (0.85 + 0.3 * noise2(x * 0.006 + is.seed * 10, z * 0.006));
    v += 10 * noise2(x * 0.02, z * 0.02) * (1 - smoothstep(0.7, 1.0, t));
    if (v > h) h = v;
  }
  for (const a of AIRFIELDS) {
    const d = Math.max(Math.abs(x - a.x) - a.width * 2.5, Math.abs(z - a.z) - a.length * 0.6);
    if (d < 120) h = lerp(h, a.elev, 1 - smoothstep(0, 120, d));
  }
  return h;
}

const TDM_SPAWNS: SpawnPoint[][] = [0, 1].map((team) => {
  const side = team === 0 ? -1 : 1;
  return Array.from({ length: 6 }, (_, i) => ({
    x: side * 3000, y: 700 + (i % 2) * 80, z: (i - 2.5) * 260, dx: -side, dz: 0,
  }));
});

const RING_SPAWNS: SpawnPoint[] = Array.from({ length: 12 }, (_, i) => {
  const a = (i / 12) * Math.PI * 2;
  return { x: Math.cos(a) * 3700, y: 1250, z: Math.sin(a) * 3700, dx: -Math.cos(a), dz: -Math.sin(a) };
});

/** Air-start positions: team bases for Team Deathmatch, a ring facing the centre otherwise. */
export function spawnPoints(mode: string, team: number): SpawnPoint[] {
  return mode === 'tdm' && team >= 0 ? TDM_SPAWNS[clamp(team, 0, 1)] : RING_SPAWNS;
}
