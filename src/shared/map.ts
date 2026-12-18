/**
 * Battle maps. Everything here is pure data + maths so the server (collision) and the client
 * (terrain meshes) agree exactly. One map is "current" at a time: `useMap` selects it and the
 * exports below (ISLANDS, AIRFIELDS, SITES, GROUND_TARGETS, terrainHeight…) then describe that map.
 * The server keeps every map it has built and switches between them as it steps each room; a
 * browser plays one match at a time and keeps only that match's map.
 */
import { clamp, lerp, smoothstep } from './math.ts';

/** Half-width of the square combat area, metres. The same on every map, as are the ceiling and the limits. */
export const MAP_HALF = 5000;
export const MAP_CEILING = 3000;
/** Seconds a pilot may stay outside the combat area before being destroyed. */
export const OOB_LIMIT = 10;
/** Leaving this far is instantly fatal. */
export const HARD_LIMIT = MAP_HALF + 1500;

export interface Island { x: number; z: number; r: number; h: number; px: number; pz: number; seed: number }
/**
 * Runways run north–south (along z). team: 0 = west base, 1 = east base, -1 = neutral (Team Deathmatch).
 * side: which team holds the field in Ground War (-1 = open to both). apron: the side the hangars stand on.
 */
export interface Airfield { x: number; z: number; elev: number; length: number; width: number; team: number; side?: number; apron?: number }
export interface SpawnPoint { x: number; y: number; z: number; dx: number; dz: number }
/**
 * A naval base: a dock in deep water just off a side's home island, where that side's warships are launched,
 * repaired and re-armed. dir: the heading (radians, 0 = north, growing to the west) from the shore out to sea.
 */
export interface NavalBase { x: number; z: number; team: number; dir: number; name: string }
/** A frozen lake or other level sheet: flat ground at `level` within `r`. */
export interface Lake { x: number; z: number; r: number; level: number }

/** How a map is painted. Plain numbers, so the shared module stays free of rendering code. */
export interface MapLook {
  skyHorizon: number; skyZenith: number;
  /** Ground colours from the lowest land up: shore, the main ground colour, upland, bare rock and summits, with the heights where each begins. */
  shore: number; ground: number; upland: number; rock: number; peak: number;
  shoreAt: number; uplandAt: number; rockAt: number; peakAt: number;
  /** Deep and shallow water, or null on a map with no sea. */
  sea: [number, number] | null;
  /** Colour of the land (or sea) that runs to the horizon beyond the modelled terrain. */
  far: number;
  ice: number;
  /** Trees and civilian buildings scattered over the land. */
  scenery: 'temperate' | 'desert' | 'snow' | 'tropical';
  /** Share of the quality preset's clouds this sky has. */
  clouds: number;
  /** Minimap colours, lowest land first, as [r, g, b]: shore, ground, upland, rock. */
  chart: [number, number, number][];
}

export const MAP_INFO = [
  { id: 0, key: 'archipelago', name: 'Archipelago', blurb: 'The original islands: two home bases, a central mountain and a ring of outposts.' },
  { id: 1, key: 'desert', name: 'Desert Frontier', blurb: 'Open dunes split by a rocky plateau and its canyons, with forts, desert towns and airstrips.' },
  { id: 2, key: 'highlands', name: 'Frozen Highlands', blurb: 'A snowbound mountain range with two passes, frozen lakes and fortified valley bases.' },
  { id: 3, key: 'pacific', name: 'Pacific Archipelago', blurb: 'Tropical islands around a volcano, with harbours, island airstrips and warships at sea.' },
  { id: 4, key: 'northpole', name: 'North Pole Run', blurb: 'Snowfields, pine forests and festive villages between two mountain walls, from the North Pole to Yulestad.' },
] as const;
export const MAP_COUNT = MAP_INFO.length;
export const validMap = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < MAP_COUNT ? (v as number) : 0);
/** The first maps are the battle maps every mode may use; any after them are flown only by the event they were made for. */
export const BATTLE_MAPS = 4;
export const battleMap = (v: unknown): number => { const m = validMap(v); return m < BATTLE_MAPS ? m : 0; };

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

/** Natural ground height of a sea map: the tallest island under the point, or the sea bed. */
function islandHeight(islands: Island[]): (x: number, z: number) => number {
  return (x, z) => {
    let h = -60;
    for (const is of islands) {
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
    return h;
  };
}

/** Mountains of a land map: [x, z, radius, height]. Each also stands mirrored through the map centre, so both teams fly the same country. */
type Peak = [number, number, number, number];
function peaks(list: Peak[], x: number, z: number): number {
  let h = 0;
  for (const [px, pz, r, ph] of list) {
    for (const sgn of [1, -1]) {
      const dx = x - px * sgn, dz = z - pz * sgn;
      if (dx > r || dx < -r || dz > r || dz < -r) continue;
      const t = Math.sqrt(dx * dx + dz * dz) / r;
      if (t < 1) h = Math.max(h, ph * Math.pow(1 - t, 1.5) * (0.85 + 0.3 * noise2(x * 0.005 + px, z * 0.005)));
    }
  }
  return h;
}
/** Land maps settle to their base level beyond the combat area, where a plain runs on to the horizon. */
const rim = (x: number, z: number): number => 1 - smoothstep(5250, 5900, Math.max(Math.abs(x), Math.abs(z)));

const DESERT_BASE = 46, DESERT_PEAKS: Peak[] = [[-3900, -3900, 1150, 620], [-1500, -4350, 900, 470], [1250, -4500, 800, 380], [-4450, 2300, 700, 330]];
/** Desert Frontier: dunes, a rocky plateau down the middle cut by one long canyon and two cross gaps, and ranges along the edges. */
function desertHeight(x: number, z: number): number {
  let h = 14 * Math.sin(x * 0.0041 + 1.3 * Math.sin(z * 0.0023)) + 8 * Math.sin(z * 0.0067 + x * 0.0019) + 7 * noise2(x * 0.012, z * 0.012);
  const band = Math.abs(x + 260 * Math.sin(z * 0.0011));
  if (band < 1700) {
    const canyon = Math.abs(x - 420 * Math.sin(z / 1150));
    const gapN = Math.abs(z - 1900 - 250 * Math.sin(x / 700)), gapS = Math.abs(z + 1900 - 250 * Math.sin(x / 700));
    const cut = Math.min(smoothstep(150, 340, canyon), smoothstep(170, 400, gapN), smoothstep(170, 400, gapS));
    h += 250 * (1 - smoothstep(1150, 1650, band)) * cut * (0.92 + 0.08 * noise2(x * 0.004, z * 0.004));
  }
  // Two lone buttes on the plains.
  for (const sgn of [1, -1]) {
    const t = Math.hypot(x + 1950 * sgn, z - 1750 * sgn) / 340;
    if (t < 1) h = Math.max(h, 190 * (1 - smoothstep(0.5, 1, t)));
  }
  h = Math.max(h, peaks(DESERT_PEAKS, x, z));
  return DESERT_BASE + h * rim(x, z);
}

const HIGH_BASE = 112, HIGH_PEAKS: Peak[] = [[-4400, 3900, 1300, 950], [-2200, 4550, 1000, 700], [-4750, -1900, 800, 520], [-1700, -4650, 900, 600]];
const HIGH_LAKES: Lake[] = [
  { x: -2500, z: 2300, r: 620, level: 82 }, { x: 2500, z: -2300, r: 620, level: 82 },
  { x: -1750, z: -1250, r: 380, level: 86 }, { x: 1750, z: 1250, r: 380, level: 86 },
];
/** Frozen Highlands: rolling snowfields, a great range down the middle with a pass at each end, and frozen lakes. */
function highlandHeight(x: number, z: number): number {
  let h = 40 * noise2(x * 0.0013, z * 0.0013) + 14 * noise2(x * 0.007, z * 0.007);
  const d = Math.abs(x - 500 * Math.sin(z * 0.0009));
  if (d < 1500) {
    const pass = Math.min(smoothstep(250, 900, Math.abs(z - 1700)), smoothstep(250, 900, Math.abs(z + 1700)));
    h += 1150 * (0.78 + 0.22 * noise2(x * 0.003 + 7, z * 0.003)) * (0.12 + 0.88 * pass) * Math.pow(1 - smoothstep(0, 1500, d), 1.5);
  }
  h = Math.max(h, peaks(HIGH_PEAKS, x, z));
  h = HIGH_BASE + h * rim(x, z);
  for (const l of HIGH_LAKES) {
    const dx = x - l.x, dz = z - l.z, lim = l.r * 1.2;
    if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
    h = lerp(h, l.level, 1 - smoothstep(l.r * 0.8, l.r * 1.15, Math.sqrt(dx * dx + dz * dz)));
  }
  return h;
}

const NP_PEAKS: Peak[] = [[-4500, 4400, 1150, 820], [4500, 1400, 900, 560]];
/** A frozen river: a chain of small lakes close enough to run together. */
const river = (x0: number, x1: number, z: (x: number) => number, level: number): Lake[] => {
  const out: Lake[] = [];
  for (let x = x0; x <= x1; x += 150) out.push({ x, z: Math.round(z(x)), r: 120, level });
  return out;
};
const NP_LAKES: Lake[] = [
  { x: 700, z: -3500, r: 520, level: 84 }, { x: -1300, z: 150, r: 430, level: 86 }, { x: 800, z: 3900, r: 480, level: 84 }, { x: 4100, z: -2300, r: 380, level: 86 },
  ...river(1150, 3000, (x) => -3900 - 200 * Math.sin((x - 1150) * 0.0035), 84),
  ...river(-1900, 400, (x) => 4150 + 180 * Math.sin(x * 0.004), 84),
];
/**
 * North Pole Run: snowfields in three broad valleys, parted by two mountain walls that each stop
 * short of one edge of the map, so a low road winds from the north-west corner to the south-east.
 */
function northPoleHeight(x: number, z: number): number {
  let h = 34 * noise2(x * 0.0012 + 11, z * 0.0012) + 12 * noise2(x * 0.006, z * 0.006 + 5);
  for (const [z0, there] of [[-1300, 1 - smoothstep(1500, 2300, x)], [1900, smoothstep(-2300, -1500, x)]]) {
    const d = Math.abs(z - z0 - 200 * Math.sin(x * 0.0011));
    if (d < 700 && there > 0) h += 640 * (0.72 + 0.28 * noise2(x * 0.003 + 3, z * 0.003)) * there * Math.pow(1 - smoothstep(0, 700, d), 1.5);
  }
  h = Math.max(h, peaks(NP_PEAKS, x, z));
  h = HIGH_BASE + h * rim(x, z);
  for (const l of NP_LAKES) {
    const dx = x - l.x, dz = z - l.z, lim = l.r * 1.2;
    if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
    h = lerp(h, l.level, 1 - smoothstep(l.r * 0.8, l.r * 1.15, Math.sqrt(dx * dx + dz * dz)));
  }
  return h;
}

// ---- military sites ---------------------------------------------------------------------------

export type SiteKind = 'airbase' | 'camp' | 'town' | 'industry' | 'outpost' | 'hq' | 'supply' | 'radar' | 'defense' | 'harbor' | 'fleet' | 'village';
/**
 * hx/hz: half-extents of a strip site laid out beside a runway (0 for round sites of radius r).
 * team: who owns it in Team Deathmatch (-1 = neutral). side: who holds it in Ground War.
 */
interface SiteDef { kind: SiteKind; name: string; x: number; z: number; r: number; team: number; side: number; hx: number; hz: number }

/** What each kind of site is called on the HUD, and what it is worth to its team's strength in Ground War. */
export const SITE_LABEL: Record<SiteKind, string> = {
  hq: 'Headquarters', airbase: 'Airfield', camp: 'Military camp', supply: 'Supply complex', industry: 'Supply complex', radar: 'Radar station',
  outpost: 'Radar outpost', defense: 'Defensive position', town: 'Garrison town', harbor: 'Harbour', fleet: 'Naval group', village: 'Village',
};
export const SITE_VALUE: Record<SiteKind, number> = { hq: 30, airbase: 20, harbor: 14, fleet: 14, camp: 12, supply: 12, industry: 12, town: 8, radar: 8, defense: 8, outpost: 5, village: 6 };

/** +1 / -1: the side of the runway (along x) that the hangars stand on. */
export function airfieldSide(a: Airfield): number {
  if (a.apron) return a.apron;
  let best = Infinity, side = 1;
  for (const is of ISLANDS) { const d = Math.hypot(is.x - a.x, is.z - a.z); if (d < best) { best = d; side = is.x >= a.x ? 1 : -1; } }
  return side;
}

// ---- ground targets ---------------------------------------------------------------------------

export type TargetType = 'command' | 'bunker' | 'hangar' | 'depot' | 'barracks' | 'house' | 'radar' | 'fuel' | 'aa' | 'tank' | 'truck' | 'tower' | 'tent' | 'ship' | 'boat';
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
  ship: { name: 'Warship', hp: 380, coins: 90, radius: 24, gun: 0.1 },
  boat: { name: 'Patrol boat', hp: 110, coins: 30, radius: 11, gun: 0.5 },
};
/** Afloat: stands on the water, never on land. A warship's guns defend its group like an anti-aircraft battery. */
const afloat = (t: TargetType): boolean => t === 'ship' || t === 'boat';
/** team: 0 = west, 1 = east, -1 = neutral. side: the team that holds it in Ground War. site: index into SITES. */
export interface GroundTarget { id: number; type: TargetType; x: number; y: number; z: number; team: number; side: number; rot: number; site: number }
export interface Site {
  id: number; kind: SiteKind; name: string; x: number; y: number; z: number; r: number; hx: number; hz: number; team: number; side: number; rot: number;
  /** Ids of the targets that make up the site, and which of them are anti-aircraft guns. */
  targets: number[]; aa: number[];
  /** Coins shared among the pilots who destroy every target of the site. */
  bonus: number;
  /** Decorative, indestructible buildings: [x, z, rotation]. */
  decor: [number, number, number][];
}

/** The villages of the event map, in the order Santa's route visits them: [x, z, name]. The first is the North Pole, the last his destination. */
export const EVENT_VILLAGES: [number, number, string][] = [
  [-3200, -3600, 'North Pole'], [-1200, -2500, 'Snowdrift'], [2700, -2900, 'Tinsel Hollow'], [3200, -300, 'Candlewick'],
  [300, 400, 'Frostbell'], [-2900, 900, 'Gingerbread Gap'], [-2600, 3300, 'Starlight'], [2900, 3500, 'Yulestad'],
];

const LAYOUTS: Record<SiteKind, [TargetType, number][]> = {
  airbase: [['command', 1], ['hangar', 3], ['fuel', 3], ['barracks', 2], ['radar', 1], ['truck', 2], ['tank', 1], ['aa', 3], ['tower', 2]],
  camp: [['command', 1], ['barracks', 3], ['tent', 5], ['depot', 1], ['radar', 1], ['tank', 2], ['truck', 1], ['aa', 3], ['tower', 1]],
  town: [['command', 1], ['house', 6], ['depot', 1], ['truck', 2], ['tank', 1], ['aa', 2], ['tower', 1]],
  industry: [['bunker', 1], ['depot', 4], ['fuel', 5], ['radar', 1], ['truck', 2], ['aa', 2], ['tower', 1]],
  outpost: [['bunker', 1], ['radar', 1], ['tent', 1], ['truck', 1], ['aa', 1]],
  hq: [['command', 2], ['bunker', 2], ['barracks', 2], ['radar', 1], ['depot', 1], ['tank', 2], ['truck', 1], ['aa', 4], ['tower', 2]],
  supply: [['depot', 4], ['fuel', 4], ['truck', 3], ['tent', 2], ['aa', 2], ['tower', 1]],
  radar: [['radar', 3], ['bunker', 1], ['tent', 1], ['truck', 1], ['aa', 2]],
  defense: [['bunker', 2], ['tank', 2], ['aa', 4], ['tower', 2]],
  harbor: [['depot', 3], ['fuel', 2], ['command', 1], ['truck', 1], ['ship', 1], ['boat', 3], ['aa', 2], ['tower', 1]],
  fleet: [['ship', 2], ['boat', 4]],
  village: [['house', 7], ['depot', 1], ['truck', 1], ['aa', 1], ['tower', 1]],
};
const DECOR: Record<SiteKind, number> = { airbase: 4, camp: 4, town: 10, industry: 5, outpost: 0, hq: 3, supply: 3, radar: 0, defense: 0, harbor: 4, fleet: 0, village: 10 };
/** Seconds-free bonus: bigger and better defended sites pay more. */
export const siteBonus = (targets: number, guns: number): number => 40 + 4 * targets + 20 * guns;

// ---- one map, built ---------------------------------------------------------------------------

export interface MapData {
  id: number; key: string; name: string;
  /** True when the land is islands in a sea; false for a map that is land from edge to edge. */
  sea: boolean;
  islands: Island[]; airfields: Airfield[]; lakes: Lake[]; sites: Site[]; targets: GroundTarget[];
  /** For each site, the index of the airfield it stands at or near enough to cover with its guns, or -1. */
  siteField: number[];
  height: (x: number, z: number) => number;
  teamSpawns: SpawnPoint[][]; ringSpawns: SpawnPoint[];
  /** Naval bases, one a side; empty on a map with no sea. */
  naval: NavalBase[];
  look: MapLook;
}

interface MapSpec {
  sea: boolean; islands: Island[]; airfields: Airfield[]; lakes: Lake[]; look: MapLook;
  /** Natural ground before runways and sites are levelled. */
  natural: (x: number, z: number) => number;
  sites: (add: SiteAdder, airfields: Airfield[], islands: Island[]) => void;
  /** The west side's naval base: where it is, which way is out to sea, and both sides' names. The east side's is its mirror image. */
  naval?: { x: number; z: number; dir: number; names: [string, string] };
}
interface SiteAdder {
  strip: (a: Airfield, kind: SiteKind, name: string, hz: number) => void;
  round: (kind: SiteKind, name: string, x: number, z: number, r: number, team: number, side?: number) => void;
}

function buildMap(id: number, spec: MapSpec): MapData {
  const { islands, airfields } = spec, natural = spec.natural;
  // `airfieldSide` reads the current islands; a map under construction is not current yet.
  const apron = (a: Airfield): number => {
    if (a.apron) return a.apron;
    let best = Infinity, side = 1;
    for (const is of islands) { const d = Math.hypot(is.x - a.x, is.z - a.z); if (d < best) { best = d; side = is.x >= a.x ? 1 : -1; } }
    return side;
  };
  const baseHeight = (x: number, z: number): number => {
    let h = natural(x, z);
    for (const a of airfields) {
      const d = Math.max(Math.abs(x - a.x) - 250, Math.abs(z - a.z) - a.length * 0.6);
      if (d < 120) h = lerp(h, a.elev, 1 - smoothstep(0, 120, d));
    }
    return h;
  };

  const defs: SiteDef[] = [];
  spec.sites({
    strip: (a, kind, name, hz) => { defs.push({ kind, name, x: a.x - apron(a) * 160, z: a.z, r: hz, team: a.team, side: a.side !== undefined && a.side >= 0 ? a.side : a.x < 0 ? 0 : 1, hx: 85, hz }); },
    round: (kind, name, x, z, r, team, side) => { defs.push({ kind, name, x, z, r, team, side: side ?? (team >= 0 ? team : x < 0 ? 0 : 1), hx: 0, hz: 0 }); },
  }, airfields, islands);

  /** Level ground under each round site on land (strip sites stand on the already flat airfield apron). */
  const pads = defs.filter((d) => d.hx === 0 && d.kind !== 'fleet').map((d) => {
    let sum = baseHeight(d.x, d.z);
    for (let k = 0; k < 8; k++) sum += baseHeight(d.x + Math.cos(k * 0.785) * d.r * 0.6, d.z + Math.sin(k * 0.785) * d.r * 0.6);
    return { x: d.x, z: d.z, r: d.r, elev: spec.sea ? clamp(sum / 9, 9, 38) : sum / 9 };
  });
  const height = (x: number, z: number): number => {
    let h = baseHeight(x, z);
    for (const p of pads) {
      const dx = x - p.x, dz = z - p.z, lim = p.r + 90;
      if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
      const d = Math.sqrt(dx * dx + dz * dz) - p.r;
      if (d < 90) h = lerp(h, p.elev, 1 - smoothstep(0, 90, d));
    }
    return h;
  };

  const sites: Site[] = [], targets: GroundTarget[] = [];
  defs.forEach((d, sid) => {
    const rot = d.hx ? 0 : hash(d.x, d.z) * Math.PI, c = Math.cos(rot), sn = Math.sin(rot);
    const list: TargetType[] = [];
    for (const [type, count] of LAYOUTS[d.kind]) for (let k = 0; k < count; k++) list.push(type);
    const naval = list.filter(afloat), land = list.filter((t) => !afloat(t));
    // A harbour's vessels lie in the water off its quay, so its plots reach out past the site itself.
    const reach = naval.length && land.length ? 300 : 0;
    const sp = d.kind === 'outpost' ? 36 : 46, n = Math.ceil((d.r + reach) / sp) + 1;
    // Candidate plots on a grid whose centre lines are left free for the roads.
    const cells: { x: number; z: number; d: number; k: number }[] = [], water: typeof cells = [];
    for (let i = -n; i < n; i++) for (let j = -n; j < n; j++) {
      const lx = (i + 0.5) * sp, lz = (j + 0.5) * sp, dist = Math.hypot(lx, lz);
      const inside = d.hx ? Math.abs(lx) <= d.hx && Math.abs(lz) <= d.hz : dist <= d.r - 22;
      if (!inside && !(naval.length && dist <= d.r + reach)) continue;
      const x = Math.round(d.x + lx * c - lz * sn), z = Math.round(d.z + lx * sn + lz * c);
      const h = height(x, z);
      if (h < 3) { if (naval.length && h < -9) water.push({ x, z, d: dist, k: hash(x * 0.37 + sid, z * 0.53) }); continue; }
      if (inside) cells.push({ x, z, d: dist, k: hash(x * 0.37 + sid, z * 0.53) });
    }
    const edge = land.filter((t) => t === 'aa' || t === 'tower'), inner = land.filter((t) => t !== 'aa' && t !== 'tower');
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
      id: sid, kind: d.kind, name: d.name, x: d.x, y: Math.max(0, height(d.x, d.z)), z: d.z, r: d.r, hx: d.hx, hz: d.hz, team: d.team, side: d.side, rot,
      targets: [], aa: [], bonus: 0, decor: [],
    };
    const place = (type: TargetType, cell: { x: number; z: number; k: number }): void => {
      const tid = targets.length, mobile = type === 'truck' || type === 'tank' || afloat(type);
      targets.push({ id: tid, type, x: cell.x, y: afloat(type) ? 0 : height(cell.x, cell.z), z: cell.z, team: d.team, side: d.side, rot: rot + (mobile ? cell.k * 6.28 : Math.floor(cell.k * 4) * 1.5708), site: sid });
      site.targets.push(tid);
      if (type === 'aa' || type === 'ship') site.aa.push(tid);
    };
    // The command post (first in every layout) takes the most central plot; the rest are mixed.
    const rest = core.slice(1).sort((a, b) => a.k - b.k);
    inner.forEach((type, i) => { const cell = i === 0 ? core[0] : rest[i - 1]; if (cell) place(type, cell); });
    edge.forEach((type, i) => { if (ring[i]) place(type, ring[i]); });
    // Vessels: the nearest open water first, each well clear of the others.
    const moored: typeof cells = [];
    water.sort((a, b) => a.d - b.d);
    for (const type of naval) {
      const gap = type === 'ship' ? 120 : 75;
      const at = water.findIndex((w) => moored.every((m) => Math.hypot(m.x - w.x, m.z - w.z) >= gap));
      if (at < 0) break;
      const cell = water.splice(at, 1)[0];
      moored.push(cell);
      place(type, cell);
    }
    site.decor = cells.sort((a, b) => a.d - b.d).slice(0, DECOR[d.kind]).map((cell) => [cell.x, cell.z, rot + Math.floor(cell.k * 4) * 1.5708]);
    site.bonus = siteBonus(site.targets.length, site.aa.length);
    sites.push(site);
  });

  // Air starts. Over land they are lifted clear of whatever stands beneath and just ahead of them.
  const clear = (p: SpawnPoint): SpawnPoint => {
    if (spec.sea) return p;
    let top = 0;
    for (let f = 0; f <= 1500; f += 250) top = Math.max(top, height(p.x + p.dx * f, p.z + p.dz * f));
    return { ...p, y: Math.max(p.y, top + 420) };
  };
  const teamSpawns = [0, 1].map((team) => {
    const side = team === 0 ? -1 : 1;
    return Array.from({ length: 6 }, (_, i) => clear({ x: side * 3000, y: 700 + (i % 2) * 80, z: (i - 2.5) * 260, dx: -side, dz: 0 }));
  });
  const ringSpawns = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    return clear({ x: Math.cos(a) * 3700, y: 1250, z: Math.sin(a) * 3700, dx: -Math.cos(a), dz: -Math.sin(a) });
  });
  const info = MAP_INFO[id];
  return {
    id, key: info.key, name: info.name, sea: spec.sea, islands, airfields, lakes: spec.lakes, sites, targets,
    siteField: sites.map((s) => airfields.findIndex((a) => Math.hypot(a.x - s.x, a.z - s.z) < 1500)),
    height, teamSpawns, ringSpawns, look: spec.look,
    naval: spec.naval ? [
      { x: spec.naval.x, z: spec.naval.z, team: 0, dir: spec.naval.dir, name: spec.naval.names[0] },
      { x: -spec.naval.x, z: -spec.naval.z, team: 1, dir: spec.naval.dir + Math.PI, name: spec.naval.names[1] },
    ] : [],
  };
}

// ---- the maps ---------------------------------------------------------------------------------

/** r = coastline radius, h = peak height, (px,pz) = peak offset from the island centre. */
const ARCHIPELAGO_ISLANDS: Island[] = [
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

const mirror = (list: Island[]): Island[] => list.flatMap((is, i) => [is, { x: -is.x, z: -is.z, r: is.r, h: is.h, px: -is.px, pz: -is.pz, seed: is.seed + 0.5 + i }]);
const PACIFIC_ISLANDS: Island[] = [
  { x: 0, z: 0, r: 1000, h: 780, px: 0, pz: 0, seed: 23 },
  ...mirror([
    { x: -3500, z: 300, r: 1100, h: 240, px: -520, pz: -360, seed: 21 },
    { x: -1700, z: 2900, r: 760, h: 110, px: 300, pz: 250, seed: 24 },
    { x: -1900, z: -1700, r: 660, h: 300, px: 260, pz: -210, seed: 26 },
    { x: -1350, z: 850, r: 470, h: 40, px: 150, pz: 100, seed: 34 },
    { x: -3900, z: -2900, r: 480, h: 160, px: 170, pz: -130, seed: 28 },
    { x: -300, z: -3700, r: 520, h: 200, px: 140, pz: 160, seed: 30 },
    { x: -4200, z: 3300, r: 420, h: 50, px: 120, pz: 120, seed: 32 },
    { x: -2500, z: 4300, r: 400, h: 90, px: -110, pz: 100, seed: 36 },
  ]),
];

const SPECS: MapSpec[] = [
  {
    sea: true, islands: ARCHIPELAGO_ISLANDS, lakes: [], natural: islandHeight(ARCHIPELAGO_ISLANDS),
    naval: { x: -2050, z: 650, dir: -2.03, names: ['Redstone Naval Base', 'Bluewater Naval Base'] },
    airfields: [
      { x: -3250, z: -50, elev: 14, length: 1000, width: 45, team: 0, side: 0 },
      { x: 3250, z: 50, elev: 14, length: 1000, width: 45, team: 1, side: 1 },
      { x: -1820, z: -2680, elev: 16, length: 620, width: 35, team: -1, side: -1 },
    ],
    look: {
      skyHorizon: 0xc3dcee, skyZenith: 0x3f86d6, shore: 0xdcc98f, ground: 0x639a42, upland: 0x3f6f36, rock: 0x857c70, peak: 0xf1f4f7,
      shoreAt: 3.5, uplandAt: 190, rockAt: 500, peakAt: 780, sea: [0x1c5a86, 0x3aa7b3], far: 0x1c5a86, ice: 0, scenery: 'temperate', clouds: 1,
      chart: [[196, 184, 132], [92, 138, 84], [74, 112, 72], [128, 124, 116]],
    },
    sites: ({ strip, round }, fields, islands) => {
      strip(fields[0], 'airbase', 'Redstone Airbase', 430);
      strip(fields[1], 'airbase', 'Bluewater Airbase', 430);
      round('camp', 'Camp Ember', -3480, -890, 200, 0);
      round('camp', 'Camp Frost', 3480, 890, 200, 1);
      round('camp', 'Camp Viper', 2000, -1960, 200, -1);
      round('camp', 'Camp Jackal', -2000, 1975, 200, -1);
      round('town', 'Redwater', -2950, 720, 190, 0);
      round('town', 'Bluehaven', 2950, -720, 190, 1);
      round('town', 'Port Halden', 250, -990, 190, -1);
      round('industry', 'Kestrel Refinery', -200, 980, 200, -1);
      round('industry', 'Ironworks Yard', 2060, 2480, 180, -1);
      strip(fields[2], 'industry', 'Northfield Fuel Depot', 260);
      const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
      islands.slice(7).forEach((is, i) => {
        const l = Math.hypot(is.x, is.z);
        round('outpost', `Outpost ${names[i]}`, Math.round(is.x - (is.x / l) * is.r * 0.72), Math.round(is.z - (is.z / l) * is.r * 0.72), 85, -1);
      });
    },
  },
  {
    sea: false, islands: [], lakes: [], natural: desertHeight,
    airfields: [
      { x: -3400, z: -200, elev: 48, length: 1000, width: 45, team: 0, side: 0, apron: -1 },
      { x: 3400, z: 200, elev: 48, length: 1000, width: 45, team: 1, side: 1, apron: 1 },
      { x: -2300, z: 3100, elev: 48, length: 620, width: 35, team: -1, side: 0, apron: -1 },
      { x: 2300, z: -3100, elev: 48, length: 620, width: 35, team: -1, side: 1, apron: 1 },
    ],
    look: {
      skyHorizon: 0xecdcc0, skyZenith: 0x4c8ed2, shore: 0xd9bd82, ground: 0xd9bd82, upland: 0xbc8b5c, rock: 0x9c6a4a, peak: 0x86604a,
      shoreAt: -1e9, uplandAt: 170, rockAt: 380, peakAt: 1e9, sea: null, far: 0xd3b77c, ice: 0, scenery: 'desert', clouds: 0.35,
      chart: [[214, 188, 130], [214, 188, 130], [184, 140, 96], [150, 104, 76]],
    },
    sites: ({ strip, round }, fields) => {
      strip(fields[0], 'airbase', 'Dustbowl Airbase', 430);
      strip(fields[1], 'airbase', 'Sunspear Airbase', 430);
      const pair = (kind: SiteKind, west: string, east: string, x: number, z: number, r: number, own = false): void => {
        round(kind, west, x, z, r, own ? 0 : -1, 0);
        round(kind, east, -x, -z, r, own ? 1 : -1, 1);
      };
      pair('hq', 'Fort Sirocco', 'Fort Mirage', -4250, 900, 210, true);
      pair('camp', 'Camp Scorpion', 'Camp Cobra', -2700, -1700, 200);
      pair('town', 'Qasr al-Rimal', 'Wadi Safra', -2400, 1400, 230);
      pair('supply', 'Caravan Depot', 'Oasis Depot', -3700, -2700, 200);
      strip(fields[2], 'supply', 'Sandline Airstrip', 260);
      strip(fields[3], 'supply', 'Redrock Airstrip', 260);
      pair('radar', 'Highrock Radar', 'Skywatch Radar', -700, -3000, 120);
      pair('defense', 'Canyon Gate West', 'Canyon Gate East', -2050, 250, 150);
      pair('defense', 'Dune Battery', 'Salt Flat Battery', -3500, 1950, 150);
      pair('outpost', 'Outpost Jackal', 'Outpost Vulture', -620, 620, 85);
    },
  },
  {
    sea: false, islands: [], lakes: HIGH_LAKES, natural: highlandHeight,
    airfields: [
      { x: -3500, z: -300, elev: 112, length: 1000, width: 45, team: 0, side: 0, apron: -1 },
      { x: 3500, z: 300, elev: 112, length: 1000, width: 45, team: 1, side: 1, apron: 1 },
      { x: -2600, z: -3100, elev: 112, length: 620, width: 35, team: -1, side: 0, apron: -1 },
      { x: 2600, z: 3100, elev: 112, length: 620, width: 35, team: -1, side: 1, apron: 1 },
    ],
    look: {
      skyHorizon: 0xdde7f0, skyZenith: 0x5d92c8, shore: 0xc4d2d4, ground: 0xe6ecf0, upland: 0xf2f5f8, rock: 0x6c727b, peak: 0xffffff,
      shoreAt: 96, uplandAt: 330, rockAt: 1e9, peakAt: 700, sea: null, far: 0xdfe6ea, ice: 0x9fcfe6, scenery: 'snow', clouds: 1.2,
      chart: [[176, 196, 204], [226, 232, 238], [240, 244, 248], [128, 134, 144]],
    },
    sites: ({ strip, round }, fields) => {
      strip(fields[0], 'airbase', 'Frostgard Airbase', 430);
      strip(fields[1], 'airbase', 'Winterhold Airbase', 430);
      const pair = (kind: SiteKind, west: string, east: string, x: number, z: number, r: number, own = false): void => {
        round(kind, west, x, z, r, own ? 0 : -1, 0);
        round(kind, east, -x, -z, r, own ? 1 : -1, 1);
      };
      pair('hq', 'Fort Borealis', 'Fort Aurora', -4300, 700, 210, true);
      pair('camp', 'Camp Lynx', 'Camp Wolverine', -2950, 1100, 200);
      pair('town', 'Kaldvik', 'Isholm', -3300, -1700, 200);
      pair('supply', 'Glacier Depot', 'Icefall Depot', -1900, 3200, 200);
      strip(fields[2], 'supply', 'Northpass Airstrip', 260);
      strip(fields[3], 'supply', 'Southpass Airstrip', 260);
      pair('radar', 'Ravenwatch Radar', 'Snowcap Radar', -1150, 1700, 120);
      pair('radar', 'Eagle Nest Radar', 'Summit Radar', -760, 300, 110);
      pair('defense', 'North Gate Battery', 'South Gate Battery', -300, -1700, 150);
      pair('defense', 'Lakeside Battery', 'Tarn Battery', -3600, 2950, 150);
    },
  },
  {
    sea: true, islands: PACIFIC_ISLANDS, lakes: [], natural: islandHeight(PACIFIC_ISLANDS),
    naval: { x: -2450, z: -680, dir: -Math.PI / 2, names: ['Port Mako Naval Base', 'Port Orca Naval Base'] },
    airfields: [
      { x: -3250, z: 500, elev: 14, length: 1000, width: 45, team: 0, side: 0 },
      { x: 3250, z: -500, elev: 14, length: 1000, width: 45, team: 1, side: 1 },
      { x: -1750, z: 2850, elev: 14, length: 620, width: 35, team: -1, side: 0 },
      { x: 1750, z: -2850, elev: 14, length: 620, width: 35, team: -1, side: 1 },
    ],
    look: {
      skyHorizon: 0xbfe6f2, skyZenith: 0x2f7fd8, shore: 0xf0dfa6, ground: 0x58b04c, upland: 0x2f8a3c, rock: 0x6f6a5c, peak: 0x55504a,
      shoreAt: 4, uplandAt: 90, rockAt: 420, peakAt: 640, sea: [0x15609a, 0x35c4c9], far: 0x15609a, ice: 0, scenery: 'tropical', clouds: 0.8,
      chart: [[232, 214, 160], [96, 170, 92], [60, 132, 76], [118, 112, 100]],
    },
    sites: ({ strip, round }, fields) => {
      strip(fields[0], 'airbase', 'Coral Point Airbase', 430);
      strip(fields[1], 'airbase', 'Kahuna Airbase', 430);
      const pair = (kind: SiteKind, west: string, east: string, x: number, z: number, r: number, own = false): void => {
        round(kind, west, x, z, r, own ? 0 : -1, 0);
        round(kind, east, -x, -z, r, own ? 1 : -1, 1);
      };
      pair('hq', 'Fort Tradewind', 'Fort Leeward', -3920, 920, 190, true);
      pair('harbor', 'Port Mako', 'Port Orca', -2680, -360, 160);
      pair('fleet', 'Western Task Group', 'Eastern Task Group', -1950, -350, 260);
      pair('camp', 'Camp Barracuda', 'Camp Marlin', -2120, -1540, 180);
      strip(fields[2], 'supply', 'Palm Strip Depot', 260);
      strip(fields[3], 'supply', 'Reef Strip Depot', 260);
      pair('town', 'Lahana', 'Kokomo', -1350, 850, 170);
      pair('radar', 'Radar Reef', 'Radar Cay', -4040, -2810, 110);
      pair('defense', 'Battery Point', 'Shoal Battery', -4200, 3300, 140);
      pair('outpost', 'Outpost Gull', 'Outpost Tern', -400, -3560, 85);
      pair('outpost', 'Outpost Heron', 'Outpost Petrel', -2440, 4240, 85);
    },
  },
  {
    // Operation: Save Santa. Everything here belongs to the one side the pilots fly for.
    sea: false, islands: [], lakes: NP_LAKES, natural: northPoleHeight,
    airfields: [
      { x: -4100, z: -3000, elev: 112, length: 800, width: 45, team: 0, side: 0, apron: -1 },
      { x: 1300, z: 300, elev: 112, length: 620, width: 35, team: 0, side: 0, apron: -1 },
      { x: 3900, z: 3300, elev: 112, length: 800, width: 45, team: 0, side: 0, apron: 1 },
    ],
    look: {
      skyHorizon: 0xf1dccf, skyZenith: 0x44669f, shore: 0xc4d2d4, ground: 0xe8eef2, upland: 0xf3f6f9, rock: 0x6c727b, peak: 0xffffff,
      shoreAt: 96, uplandAt: 300, rockAt: 1e9, peakAt: 640, sea: null, far: 0xe3e8ec, ice: 0x9fcfe6, scenery: 'snow', clouds: 1.1,
      chart: [[176, 196, 204], [228, 234, 240], [242, 246, 250], [128, 134, 144]],
    },
    sites: ({ strip, round }, fields) => {
      strip(fields[0], 'airbase', 'North Pole Airfield', 330);
      strip(fields[1], 'supply', 'Frostbell Airstrip', 260);
      strip(fields[2], 'airbase', 'Yulestad Airfield', 330);
      EVENT_VILLAGES.forEach(([x, z, name], i) => round('village', i === 0 ? 'North Pole Village' : name, x, z, i === 0 || i === EVENT_VILLAGES.length - 1 ? 230 : 190, 0, 0));
    },
  },
];

// ---- the current map --------------------------------------------------------------------------

const built = new Map<number, MapData>();
let keepAll = true;
/** A browser shows one map at a time: with this off, selecting a map lets go of every other one. */
export function keepEveryMap(on: boolean): void {
  keepAll = on;
  if (!on) for (const id of [...built.keys()]) if (id !== MAP.id) built.delete(id);
}

export let MAP: MapData = buildMap(0, SPECS[0]);
built.set(0, MAP);
export let ISLANDS: Island[] = MAP.islands;
export let AIRFIELDS: Airfield[] = MAP.airfields;
export let SITES: Site[] = MAP.sites;
export let GROUND_TARGETS: GroundTarget[] = MAP.targets;

/** Makes map `id` the current one, building it the first time it is asked for. */
export function useMap(id: number): MapData {
  if (MAP.id === id) return MAP;
  let m = built.get(id);
  if (!m) m = buildMap(id, SPECS[id] ?? SPECS[0]);
  if (!keepAll) built.clear();
  built.set(id, m);
  MAP = m; ISLANDS = m.islands; AIRFIELDS = m.airfields; SITES = m.sites; GROUND_TARGETS = m.targets;
  return m;
}
/** True for a map with a sea and naval bases: the only ones warships can be sailed on. */
export const hasSea = (id: number): boolean => !!SPECS[id]?.naval;
/** How many maps are held in memory (for tests). */
export const mapsLoaded = (): number => built.size;

/** Ground height in metres; sea level is 0 and anything below it is under water. */
export function terrainHeight(x: number, z: number): number { return MAP.height(x, z); }

/** Air-start positions: team bases for the team modes, a ring facing the centre otherwise. */
export function spawnPoints(mode: string, team: number): SpawnPoint[] {
  return (mode === 'tdm' || mode === 'gw') && team >= 0 ? MAP.teamSpawns[clamp(team, 0, 1)] : MAP.ringSpawns;
}

/** True within `margin` metres of a military site (scenery keeps clear of them). */
export function inSite(x: number, z: number, margin = 0): boolean {
  for (const s of SITES) {
    if (s.hx ? Math.abs(x - s.x) < s.hx + margin && Math.abs(z - s.z) < s.hz + margin : Math.hypot(x - s.x, z - s.z) < s.r + margin) return true;
  }
  return false;
}
