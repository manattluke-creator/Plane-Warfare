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

/** Natural ground height before military sites are levelled. */
function baseHeight(x: number, z: number): number {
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
    const d = Math.max(Math.abs(x - a.x) - 250, Math.abs(z - a.z) - a.length * 0.6);
    if (d < 120) h = lerp(h, a.elev, 1 - smoothstep(0, 120, d));
  }
  return h;
}

// ---- military sites ---------------------------------------------------------------------------

export type SiteKind = 'airbase' | 'camp' | 'town' | 'industry' | 'outpost';
/** hx/hz: half-extents of a strip site laid out beside a runway (0 for round sites of radius r). */
interface SiteDef { kind: SiteKind; name: string; x: number; z: number; r: number; team: number; hx: number; hz: number }

/** +1 / -1: the side of the runway (along x) that the hangars stand on. */
export function airfieldSide(a: Airfield): number {
  let best = Infinity, side = 1;
  for (const is of ISLANDS) { const d = Math.hypot(is.x - a.x, is.z - a.z); if (d < best) { best = d; side = is.x >= a.x ? 1 : -1; } }
  return side;
}

const SITE_DEFS: SiteDef[] = ((): SiteDef[] => {
  const d: SiteDef[] = [];
  const strip = (a: Airfield, kind: SiteKind, name: string, hz: number): void => {
    d.push({ kind, name, x: a.x - airfieldSide(a) * 160, z: a.z, r: hz, team: a.team, hx: 85, hz });
  };
  const round = (kind: SiteKind, name: string, x: number, z: number, r: number, team: number): void => {
    d.push({ kind, name, x, z, r, team, hx: 0, hz: 0 });
  };
  strip(AIRFIELDS[0], 'airbase', 'Redstone Airbase', 430);
  strip(AIRFIELDS[1], 'airbase', 'Bluewater Airbase', 430);
  round('camp', 'Camp Ember', -3480, -890, 200, 0);
  round('camp', 'Camp Frost', 3480, 890, 200, 1);
  round('camp', 'Camp Viper', 2000, -1960, 200, -1);
  round('camp', 'Camp Jackal', -2000, 1975, 200, -1);
  round('town', 'Redwater', -2950, 720, 190, 0);
  round('town', 'Bluehaven', 2950, -720, 190, 1);
  round('town', 'Port Halden', 250, -990, 190, -1);
  round('industry', 'Kestrel Refinery', -200, 980, 200, -1);
  round('industry', 'Ironworks Yard', 2060, 2480, 180, -1);
  strip(AIRFIELDS[2], 'industry', 'Northfield Fuel Depot', 260);
  const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
  ISLANDS.slice(7).forEach((is, i) => {
    const l = Math.hypot(is.x, is.z);
    round('outpost', `Outpost ${names[i]}`, Math.round(is.x - (is.x / l) * is.r * 0.72), Math.round(is.z - (is.z / l) * is.r * 0.72), 85, -1);
  });
  return d;
})();

/** Level ground under each round site (strip sites stand on the already flat airfield apron). */
const PADS = SITE_DEFS.filter((d) => d.hx === 0).map((d) => {
  let sum = baseHeight(d.x, d.z);
  for (let k = 0; k < 8; k++) sum += baseHeight(d.x + Math.cos(k * 0.785) * d.r * 0.6, d.z + Math.sin(k * 0.785) * d.r * 0.6);
  return { x: d.x, z: d.z, r: d.r, elev: clamp(sum / 9, 9, 38) };
});

/** Ground height in metres; sea level is 0 and anything below it is under water. */
export function terrainHeight(x: number, z: number): number {
  let h = baseHeight(x, z);
  for (const p of PADS) {
    const dx = x - p.x, dz = z - p.z, lim = p.r + 90;
    if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
    const d = Math.sqrt(dx * dx + dz * dz) - p.r;
    if (d < 90) h = lerp(h, p.elev, 1 - smoothstep(0, 90, d));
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

// ---- ground targets ---------------------------------------------------------------------------

export type TargetType = 'command' | 'bunker' | 'hangar' | 'depot' | 'barracks' | 'house' | 'radar' | 'fuel' | 'aa' | 'tank' | 'truck' | 'tower' | 'tent';
/** gun = share of machine-gun damage that gets through (hardened buildings need bombs). */
export interface TargetKind { name: string; hp: number; coins: number; radius: number; gun: number }
export const TARGET_KINDS: Record<TargetType, TargetKind> = {
  command: { name: 'Command centre', hp: 300, coins: 70, radius: 16, gun: 0.1 },
  bunker: { name: 'Bunker', hp: 240, coins: 50, radius: 14, gun: 0.1 },
  hangar: { name: 'Hangar', hp: 220, coins: 40, radius: 17, gun: 0.2 },
  depot: { name: 'Warehouse', hp: 170, coins: 35, radius: 15, gun: 0.25 },
  barracks: { name: 'Barracks', hp: 140, coins: 25, radius: 14, gun: 0.3 },
  house: { name: 'Garrison house', hp: 100, coins: 20, radius: 11, gun: 0.5 },
  radar: { name: 'Radar station', hp: 120, coins: 40, radius: 12, gun: 0.5 },
  fuel: { name: 'Fuel tank', hp: 90, coins: 30, radius: 10, gun: 0.7 },
  aa: { name: 'Anti-aircraft gun', hp: 110, coins: 45, radius: 9, gun: 0.6 },
  tank: { name: 'Tank', hp: 90, coins: 30, radius: 8, gun: 0.4 },
  truck: { name: 'Military truck', hp: 50, coins: 15, radius: 7, gun: 1 },
  tower: { name: 'Watchtower', hp: 60, coins: 15, radius: 6, gun: 0.8 },
  tent: { name: 'Tent', hp: 40, coins: 10, radius: 8, gun: 1 },
};
/** team: 0 = Red, 1 = Blue, -1 = neutral. site: index into SITES. */
export interface GroundTarget { id: number; type: TargetType; x: number; y: number; z: number; team: number; rot: number; site: number }
export interface Site {
  id: number; kind: SiteKind; name: string; x: number; y: number; z: number; r: number; hx: number; hz: number; team: number; rot: number;
  /** Ids of the targets that make up the site, and which of them are anti-aircraft guns. */
  targets: number[]; aa: number[];
  /** Coins shared among the pilots who destroy every target of the site. */
  bonus: number;
  /** Decorative, indestructible buildings: [x, z, rotation]. */
  decor: [number, number, number][];
}

const LAYOUTS: Record<SiteKind, [TargetType, number][]> = {
  airbase: [['command', 1], ['hangar', 3], ['fuel', 3], ['barracks', 2], ['radar', 1], ['truck', 2], ['tank', 1], ['aa', 3], ['tower', 2]],
  camp: [['command', 1], ['barracks', 3], ['tent', 5], ['depot', 1], ['radar', 1], ['tank', 2], ['truck', 1], ['aa', 3], ['tower', 1]],
  town: [['command', 1], ['house', 6], ['depot', 1], ['truck', 2], ['tank', 1], ['aa', 2], ['tower', 1]],
  industry: [['bunker', 1], ['depot', 4], ['fuel', 5], ['radar', 1], ['truck', 2], ['aa', 2], ['tower', 1]],
  outpost: [['bunker', 1], ['radar', 1], ['tent', 1], ['truck', 1], ['aa', 1]],
};
const DECOR: Record<SiteKind, number> = { airbase: 4, camp: 4, town: 10, industry: 5, outpost: 0 };
/** Seconds-free bonus: bigger and better defended sites pay more. */
export const siteBonus = (targets: number, guns: number): number => 40 + 4 * targets + 20 * guns;

function buildSites(): { sites: Site[]; targets: GroundTarget[] } {
  const sites: Site[] = [], targets: GroundTarget[] = [];
  SITE_DEFS.forEach((d, id) => {
    const rot = d.hx ? 0 : hash(d.x, d.z) * Math.PI, c = Math.cos(rot), sn = Math.sin(rot);
    const sp = d.kind === 'outpost' ? 36 : 46, n = Math.ceil(d.r / sp) + 1;
    // Candidate plots on a grid whose centre lines are left free for the roads.
    const cells: { x: number; z: number; d: number; k: number }[] = [];
    for (let i = -n; i < n; i++) for (let j = -n; j < n; j++) {
      const lx = (i + 0.5) * sp, lz = (j + 0.5) * sp, dist = Math.hypot(lx, lz);
      if (d.hx ? Math.abs(lx) > d.hx || Math.abs(lz) > d.hz : dist > d.r - 22) continue;
      const x = Math.round(d.x + lx * c - lz * sn), z = Math.round(d.z + lx * sn + lz * c);
      if (terrainHeight(x, z) < 3) continue;
      cells.push({ x, z, d: dist, k: hash(x * 0.37 + id, z * 0.53) });
    }
    const list: TargetType[] = [];
    for (const [type, count] of LAYOUTS[d.kind]) for (let k = 0; k < count; k++) list.push(type);
    const edge = list.filter((t) => t === 'aa' || t === 'tower'), inner = list.filter((t) => t !== 'aa' && t !== 'tower');
    // Buildings fill the plots nearest the centre; guns and towers ring the perimeter, spread apart.
    const span = d.hx ? d.hz : d.r;
    cells.sort((a, b) => a.d + a.k * sp * (d.hx ? 6 : 1.2) - (b.d + b.k * sp * (d.hx ? 6 : 1.2)));
    const core = cells.splice(0, inner.length), ring: typeof cells = [];
    for (const _t of edge) {
      let best = -1, bestScore = -1;
      cells.forEach((cell, i) => {
        let near = cell.d > span * 0.45 ? 1e9 : 0;
        for (const r of ring) near = Math.min(near, Math.hypot(r.x - cell.x, r.z - cell.z));
        for (const r of core) near = Math.min(near, Math.hypot(r.x - cell.x, r.z - cell.z) * 3);
        if (near > bestScore) { bestScore = near; best = i; }
      });
      if (best < 0) break;
      ring.push(cells.splice(best, 1)[0]);
    }
    const site: Site = {
      id, kind: d.kind, name: d.name, x: d.x, y: terrainHeight(d.x, d.z), z: d.z, r: d.r, hx: d.hx, hz: d.hz, team: d.team, rot,
      targets: [], aa: [], bonus: 0, decor: [],
    };
    const place = (type: TargetType, cell: { x: number; z: number; k: number }): void => {
      const tid = targets.length, mobile = type === 'truck' || type === 'tank';
      targets.push({ id: tid, type, x: cell.x, y: terrainHeight(cell.x, cell.z), z: cell.z, team: d.team, rot: rot + (mobile ? cell.k * 6.28 : Math.floor(cell.k * 4) * 1.5708), site: id });
      site.targets.push(tid);
      if (type === 'aa') site.aa.push(tid);
    };
    // The command post (first in every layout) takes the most central plot; the rest are mixed.
    const rest = core.slice(1).sort((a, b) => a.k - b.k);
    inner.forEach((type, i) => { const cell = i === 0 ? core[0] : rest[i - 1]; if (cell) place(type, cell); });
    edge.forEach((type, i) => { if (ring[i]) place(type, ring[i]); });
    site.decor = cells.sort((a, b) => a.d - b.d).slice(0, DECOR[d.kind]).map((cell) => [cell.x, cell.z, rot + Math.floor(cell.k * 4) * 1.5708]);
    site.bonus = siteBonus(site.targets.length, site.aa.length);
    sites.push(site);
  });
  return { sites, targets };
}

const BUILT = buildSites();
export const SITES: Site[] = BUILT.sites;
export const GROUND_TARGETS: GroundTarget[] = BUILT.targets;

/** True within `margin` metres of a military site (scenery keeps clear of them). */
export function inSite(x: number, z: number, margin = 0): boolean {
  for (const s of SITES) {
    if (s.hx ? Math.abs(x - s.x) < s.hx + margin && Math.abs(z - s.z) < s.hz + margin : Math.hypot(x - s.x, z - s.z) < s.r + margin) return true;
  }
  return false;
}
