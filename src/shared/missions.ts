/**
 * Daily missions. Everyone gets the same three each UTC day (one easy, one medium, one hard), chosen
 * from the day number alone, so the server never has to store or schedule anything. Progress lives in
 * the player's signed profile; the server is the only clock that counts.
 */
import type { RewardReason } from './protocol.ts';

export type MissionKind = 'kills' | 'assists' | 'bombs' | 'targets' | 'sites' | 'matches' | 'wins' | 'multi'
  | 'strike' | 'fighter' | 'multirole' | 'gwmatches' | 'gwwins' | 'objectives';
export interface Mission { kind: MissionKind; goal: number; coins: number; tier: 0 | 1 | 2 }
/** d = UTC day number the progress belongs to, p = progress per mission, c = 1 once its reward is paid. */
export interface MissionState { d: number; p: number[]; c: number[] }
/** What the server tells the client: the missions with this player's progress, and ms until they change. */
export interface MissionsView { left: number; list: (Mission & { p: number; c: number })[] }

export const DAY_MS = 86_400_000;
export const MISSION_COUNT = 3;
export const TIER_NAMES = ['Easy', 'Medium', 'Hard'] as const;

const POOLS: readonly (readonly [MissionKind, number, number])[][] = [
  [['kills', 3, 60], ['targets', 5, 60], ['bombs', 3, 60], ['assists', 2, 50], ['matches', 1, 50]],
  [['kills', 8, 120], ['targets', 15, 120], ['bombs', 8, 120], ['assists', 5, 110], ['matches', 3, 110], ['wins', 1, 110]],
  [['kills', 15, 220], ['targets', 30, 220], ['bombs', 16, 220], ['sites', 2, 230], ['wins', 3, 240], ['matches', 5, 200]],
];

/**
 * From this UTC day (18 December 2026) the pools also offer multi-target bombing missions. Earlier days
 * keep the original pools, so nobody's missions changed under them on the day the update went out.
 */
export const POOLS_V2_DAY = 20805;
const POOLS_V2: readonly (readonly [MissionKind, number, number])[][] = [
  [...POOLS[0], ['multi', 1, 60]],
  [...POOLS[1], ['multi', 3, 120]],
  [...POOLS[2], ['multi', 6, 230]],
];

/**
 * From this UTC day (20 December 2026) the pools also offer Ground War missions and missions for one
 * kind of aircraft. Every one of them can be done in an aircraft that is free from the start.
 */
export const POOLS_V3_DAY = 20807;
const POOLS_V3: readonly (readonly [MissionKind, number, number])[][] = [
  [...POOLS_V2[0], ['strike', 4, 60], ['fighter', 2, 60], ['gwmatches', 1, 60]],
  [...POOLS_V2[1], ['strike', 10, 120], ['fighter', 6, 120], ['multirole', 6, 120], ['objectives', 2, 120]],
  [...POOLS_V2[2], ['strike', 22, 220], ['fighter', 12, 220], ['objectives', 5, 230], ['gwwins', 2, 240]],
];

export const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);
export const msToReset = (ms: number): number => DAY_MS - (((ms % DAY_MS) + DAY_MS) % DAY_MS);

function mix(a: number, b: number): number {
  let h = (Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35)) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12;
  return h >>> 0;
}

/** The three missions of a UTC day: always one per tier, never two of the same kind. */
export function dailyMissions(day: number): Mission[] {
  const out: Mission[] = [];
  for (let tier = 0; tier < MISSION_COUNT; tier++) {
    const pool = (day >= POOLS_V3_DAY ? POOLS_V3 : day >= POOLS_V2_DAY ? POOLS_V2 : POOLS)[tier];
    let i = mix(day, tier) % pool.length;
    while (out.some((m) => m.kind === pool[i][0])) i = (i + 1) % pool.length;
    out.push({ kind: pool[i][0], goal: pool[i][1], coins: pool[i][2], tier: tier as 0 | 1 | 2 });
  }
  return out;
}

export function missionText(m: Mission): string {
  const n = m.goal, s = n === 1 ? '' : 's';
  switch (m.kind) {
    case 'kills': return `Shoot down ${n} enemy aircraft`;
    case 'assists': return `Earn ${n} assist${s}`;
    case 'bombs': return `Destroy ${n} ground target${s} with bombs`;
    case 'targets': return `Destroy ${n} ground target${s}`;
    case 'sites': return `Destroy ${n} whole enemy site${s}`;
    case 'matches': return `Finish ${n} online match${n === 1 ? '' : 'es'}`;
    case 'wins': return `Win ${n} online match${n === 1 ? '' : 'es'}`;
    case 'multi': return `Earn ${n} multi-target bombing bonus${n === 1 ? '' : 'es'}`;
    case 'strike': return `Destroy ${n} ground target${s} flying a bomber or attack aircraft`;
    case 'fighter': return `Shoot down ${n} aircraft flying a fighter or interceptor`;
    case 'multirole': return `Score ${n} kill${s} or ground target${s} flying a multirole fighter`;
    case 'gwmatches': return `Finish ${n} Ground War match${n === 1 ? '' : 'es'}`;
    case 'gwwins': return `Win ${n} Ground War match${n === 1 ? '' : 'es'}`;
    case 'objectives': return `Help destroy ${n} enemy site${s} in Ground War`;
  }
}

export const freshMissions = (day: number): MissionState => ({ d: day, p: [0, 0, 0], c: [0, 0, 0] });

/** Reads mission progress out of a save; anything malformed is dropped rather than trusted. */
export function cleanMissions(raw: unknown): MissionState | null {
  const r = raw as Partial<MissionState> | null;
  if (!r || typeof r !== 'object' || !Number.isInteger(r.d) || (r.d as number) < 0 || !Array.isArray(r.p) || !Array.isArray(r.c)) return null;
  const num = (v: unknown): number => Math.min(1e6, Math.max(0, Math.floor(Number(v) || 0)));
  return { d: r.d as number, p: [0, 1, 2].map((i) => num(r.p![i])), c: [0, 1, 2].map((i) => (r.c![i] ? 1 : 0)) };
}

/**
 * Moves progress on to `day` if it belongs to an earlier one. Returns the coins still owed for
 * missions that were finished but never claimed, so a completed mission is never lost at the reset.
 * A state from a later day than the server's (a clock that moved back) is left as it is.
 */
export function rollMissions(st: MissionState, day: number): number {
  if (st.d >= day) return 0;
  let owed = 0;
  dailyMissions(st.d).forEach((m, i) => { if (!st.c[i] && st.p[i] >= m.goal) owed += m.coins; });
  st.d = day; st.p = [0, 0, 0]; st.c = [0, 0, 0];
  return owed;
}

/** Which mission kind a paid reward counts toward. Token rewards (idle or farmed victims) count for nothing. */
export function missionKind(why: RewardReason, coins: number): MissionKind | null {
  switch (why) {
    case 'kill': return coins >= 20 ? 'kills' : null;
    case 'assist': return 'assists';
    case 'bomb': return 'bombs';
    case 'target': return 'targets';
    case 'complex': return 'sites';
    case 'match': return 'matches';
    case 'win': return 'wins';
    case 'multi': return 'multi';
    default: return null;
  }
}

/**
 * Every mission kind a paid reward counts toward, given the mode it was earned in and the class of
 * aircraft that earned it: the general kind, plus any Ground War or aircraft-class kind.
 */
export function missionKinds(why: RewardReason, coins: number, ctx: { gw: boolean; cls: string }): MissionKind[] {
  const base = missionKind(why, coins), out: MissionKind[] = base ? [base] : [];
  if (base === 'kills') { if (ctx.cls === 'fighter' || ctx.cls === 'interceptor') out.push('fighter'); else if (ctx.cls === 'multirole') out.push('multirole'); }
  if (base === 'targets') { if (ctx.cls === 'bomber' || ctx.cls === 'attack') out.push('strike'); else if (ctx.cls === 'multirole') out.push('multirole'); }
  if (ctx.gw) { if (base === 'sites') out.push('objectives'); else if (base === 'matches') out.push('gwmatches'); else if (base === 'wins') out.push('gwwins'); }
  return out;
}

/** Adds progress for `kind` on the state's day; returns the indices of missions this completed. */
export function addProgress(st: MissionState, kind: MissionKind, n = 1): number[] {
  const done: number[] = [];
  dailyMissions(st.d).forEach((m, i) => {
    if (m.kind !== kind || st.p[i] >= m.goal) return;
    st.p[i] = Math.min(m.goal, st.p[i] + n);
    if (st.p[i] >= m.goal) done.push(i);
  });
  return done;
}

/** Pays mission `i` once: returns its coins and marks it claimed, or 0 if it is unfinished, unknown or already paid. */
export function claimMission(st: MissionState, i: unknown): number {
  if (!Number.isInteger(i) || (i as number) < 0 || (i as number) >= MISSION_COUNT) return 0;
  const k = i as number, m = dailyMissions(st.d)[k];
  if (st.c[k] || st.p[k] < m.goal) return 0;
  st.c[k] = 1;
  return m.coins;
}

export function missionsView(st: MissionState, now: number): MissionsView {
  return { left: msToReset(now), list: dailyMissions(st.d).map((m, i) => ({ ...m, p: Math.min(m.goal, st.p[i]), c: st.c[i] })) };
}
