/**
 * A player's progression as the server holds it. Guests carry it as a signed save in their browser;
 * accounts keep the very same data in the database, plus this day's and this week's tallies for the
 * leaderboards. Everything read from either place is cleaned here before it is trusted.
 */
import { AIRCRAFT, cleanLevels, cleanOwned } from '../src/shared/aircraft.ts';
import { cleanMissions, freshMissions, type MissionState } from '../src/shared/missions.ts';
import type { PlayerStats } from '../src/shared/protocol.ts';
import { legacyXp } from '../src/shared/ranks.ts';
import { cleanSkins, type SkinState } from '../src/shared/skins.ts';

export const START_COINS = 200;
export const MAX_COINS = 1e7;

/** One day's or one week's tallies; `k` is the day or week number they belong to. */
export interface Period { k: number; xp: number; kills: number; pvp: number; targets: number; wins: number; matches: number; deaths: number; earned: number; best: number }
export const PERIOD_KEYS = ['xp', 'kills', 'pvp', 'targets', 'wins', 'matches', 'deaths', 'earned', 'best'] as const;

export interface Profile {
  id: string; n: number; coins: number; up: Record<string, number[]>; stats: PlayerStats; m: MissionState; k: SkinState;
  /** Keys of the aircraft bought with coins; the free aircraft are never listed. */
  o: string[];
  /** Per-aircraft records by aircraft key: [kills, deaths, ground targets, XP]. */
  pa: Record<string, number[]>;
  /** Set for a signed-in account; such a profile is stored in the database rather than the browser. */
  acct?: { id: string; name: string; created: number; /** True once a guest's progress has been moved in (allowed once). */ moved: boolean };
  d?: Period; w?: Period;
}

/** The figures kept per aircraft, in the order they are stored. */
export const PA_KEYS = ['kills', 'deaths', 'targets', 'xp'] as const;

export const whole = (v: unknown, max: number): number => Math.min(max, Math.max(0, Math.floor(Number(v) || 0)));
/** Weeks run Monday to Sunday (UTC). */
export const weekOf = (day: number): number => Math.floor((day + 3) / 7);

export function freshPeriod(k: number): Period {
  return { k, xp: 0, kills: 0, pvp: 0, targets: 0, wins: 0, matches: 0, deaths: 0, earned: 0, best: 0 };
}

function cleanPeriod(v: unknown, k: number): Period {
  const d = (v ?? {}) as Record<string, unknown>, out = freshPeriod(k);
  if (Number(d.k) !== k) return out;
  for (const key of PERIOD_KEYS) out[key] = whole(d[key], 1e9);
  return out;
}

export function freshStats(): PlayerStats {
  return { kills: 0, deaths: 0, assists: 0, targets: 0, wins: 0, matches: 0, earned: 0, pvp: 0, best: 0, xp: 0, multi: 0 };
}

export function freshProfile(id: string, day: number): Profile {
  return { id, n: 0, coins: START_COINS, up: {}, stats: freshStats(), m: freshMissions(day), k: {}, o: [], pa: {} };
}

/** Builds a profile from the body of a signed save or of a database row. */
export function profileFrom(id: string, d: Record<string, unknown>, day: number): Profile {
  const u = (d.u ?? {}) as Record<string, unknown>, st = (d.s ?? {}) as Record<string, unknown>;
  const up: Record<string, number[]> = {};
  for (const a of AIRCRAFT) if (u[a.key]) up[a.key] = cleanLevels(u[a.key]);
  const rec = (d.pa ?? {}) as Record<string, unknown>, pa: Record<string, number[]> = {};
  for (const a of AIRCRAFT) if (Array.isArray(rec[a.key])) pa[a.key] = PA_KEYS.map((_, i) => whole((rec[a.key] as unknown[])[i], 1e9));
  const kills = whole(st.kills, 1e7), earned = whole(st.earned, 1e9);
  // Saves written before XP and the PvP count existed: every kill then was on a real pilot, and XP is
  // credited from what had been earned, so nobody starts over.
  const old = st.xp === undefined;
  return {
    id, n: whole(d.n, 1e9), coins: whole(d.c, MAX_COINS), up,
    stats: {
      kills, deaths: whole(st.deaths, 1e7), assists: whole(st.assists, 1e7), targets: whole(st.targets, 1e7),
      wins: whole(st.wins, 1e7), matches: whole(st.matches, 1e7), earned,
      pvp: old ? kills : Math.min(kills, whole(st.pvp, 1e7)), best: whole(st.best, 1e4), xp: old ? legacyXp(earned) : whole(st.xp, 1e9),
      multi: whole(st.multi, 1e7),
    },
    m: cleanMissions(d.m) ?? freshMissions(day),
    k: cleanSkins(d.k, AIRCRAFT.map((a) => a.key)),
    o: cleanOwned(d.o), pa,
  };
}

/** An account's profile as stored in the database. */
export function accountFrom(id: string, row: { name: string; created: number; guest: boolean }, d: Record<string, unknown>, day: number): Profile {
  const p = profileFrom(id, d, day);
  p.acct = { id, name: row.name, created: row.created, moved: row.guest };
  p.d = cleanPeriod(d.d, day);
  p.w = cleanPeriod(d.w, weekOf(day));
  return p;
}

/** What is signed into a guest's save and stored for an account (which adds the period tallies). */
export function profileBody(p: Profile): Record<string, unknown> {
  const body: Record<string, unknown> = { n: p.n, c: p.coins, u: p.up, s: p.stats, m: p.m, k: p.k };
  // Written only once there is something to write, so saves from before these existed stay byte-identical.
  if (p.o.length > 0) body.o = p.o;
  if (Object.keys(p.pa).length > 0) body.pa = p.pa;
  if (p.acct) { body.d = p.d; body.w = p.w; }
  return body;
}

/** Starts new tallies when the day or week has changed. */
export function rollPeriods(p: Profile, day: number): void {
  if (!p.acct) return;
  if (!p.d || p.d.k !== day) p.d = freshPeriod(day);
  if (!p.w || p.w.k !== weekOf(day)) p.w = freshPeriod(weekOf(day));
}

/**
 * Folds a guest's progress into an account that already has some. Coins add up (less the starting
 * grant, which the account received too), upgrades and paint keep the better of the two, records add.
 * The account's missions are kept. Mutates and returns `a`.
 */
export function mergeGuest(a: Profile, g: Profile): Profile {
  a.coins = Math.min(MAX_COINS, a.coins + Math.max(0, g.coins - START_COINS));
  for (const [key, levels] of Object.entries(g.up)) {
    const mine = (a.up[key] ??= cleanLevels(null));
    for (let i = 0; i < mine.length; i++) mine[i] = Math.max(mine[i], levels[i] ?? 0);
  }
  for (const [key, [owned, worn]] of Object.entries(g.k)) {
    const mine = (a.k[key] ??= [1, 0]);
    mine[0] |= owned;
    if (mine[1] === 0) mine[1] = worn;
  }
  a.o = cleanOwned([...a.o, ...g.o]);
  for (const [key, rec] of Object.entries(g.pa)) {
    const mine = (a.pa[key] ??= PA_KEYS.map(() => 0));
    for (let i = 0; i < mine.length; i++) mine[i] = Math.min(1e9, mine[i] + (rec[i] ?? 0));
  }
  const s = a.stats, t = g.stats;
  for (const key of ['kills', 'deaths', 'assists', 'targets', 'wins', 'matches', 'pvp'] as const) s[key] = Math.min(1e7, s[key] + t[key]);
  s.earned = Math.min(1e9, s.earned + t.earned);
  s.xp = Math.min(1e9, s.xp + t.xp);
  s.best = Math.max(s.best, t.best);
  s.multi = Math.min(1e7, (s.multi ?? 0) + (t.multi ?? 0));
  a.n++;
  return a;
}
