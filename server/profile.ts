/**
 * A player's progression as the server holds it. Guests carry it as a signed save in their browser;
 * accounts keep the very same data in the database, plus this day's and this week's tallies for the
 * leaderboards. Everything read from either place is cleaned here before it is trusted.
 */
import { AIRCRAFT, cleanLevels, cleanOwned } from '../src/shared/aircraft.ts';
import { addProgress, cleanMissions, freshMissions, missionKinds, type MissionState } from '../src/shared/missions.ts';
import type { PlayerStats, RewardReason } from '../src/shared/protocol.ts';
import { RANKS, cleanWorn, legacyXp, promoCoins, rankIndex, xpFor, type Worn } from '../src/shared/ranks.ts';
import { cleanSkins, type SkinState } from '../src/shared/skins.ts';

export const START_COINS = 200;
export const MAX_COINS = 1e7;

/** One day's or one week's tallies; `k` is the day or week number they belong to. */
export interface Period { k: number; xp: number; kills: number; pvp: number; targets: number; wins: number; matches: number; deaths: number; earned: number; best: number; gw: number; obj: number }
export const PERIOD_KEYS = ['xp', 'kills', 'pvp', 'targets', 'wins', 'matches', 'deaths', 'earned', 'best', 'gw', 'obj'] as const;

export interface Profile {
  id: string; n: number; coins: number; up: Record<string, number[]>; stats: PlayerStats; m: MissionState; k: SkinState;
  /** Keys of the aircraft bought with coins; the free aircraft are never listed. */
  o: string[];
  /** Per-aircraft records by aircraft key: [kills, deaths, ground targets, XP]. */
  pa: Record<string, number[]>;
  /** The highest rank whose promotion bonus is settled: each rank's coins are paid once, as this passes it. */
  rp: number;
  /** Cosmetics worn: [title, trail, banner]. Only ones the pilot's rank has opened. */
  cos: Worn;
  /** Set for a signed-in account; such a profile is stored in the database rather than the browser. */
  acct?: { id: string; name: string; created: number; /** True once a guest's progress has been moved in (allowed once). */ moved: boolean; /** Squadron tag, looked up when the account is loaded (never stored with the profile). */ tag?: string };
  d?: Period; w?: Period;
}

/** The figures kept per aircraft, in the order they are stored. */
export const PA_KEYS = ['kills', 'deaths', 'targets', 'xp'] as const;

export const whole = (v: unknown, max: number): number => Math.min(max, Math.max(0, Math.floor(Number(v) || 0)));
/** Weeks run Monday to Sunday (UTC). */
export const weekOf = (day: number): number => Math.floor((day + 3) / 7);

export function freshPeriod(k: number): Period {
  return { k, xp: 0, kills: 0, pvp: 0, targets: 0, wins: 0, matches: 0, deaths: 0, earned: 0, best: 0, gw: 0, obj: 0 };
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
  return { id, n: 0, coins: START_COINS, up: {}, stats: freshStats(), m: freshMissions(day), k: {}, o: [], pa: {}, rp: 0, cos: [0, 0, 0] };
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
  const old = st.xp === undefined, gw = whole(st.gw, 1e7), obj = whole(st.obj, 1e7);
  const xp = old ? legacyXp(earned) : whole(st.xp, 1e9), rank = rankIndex(xp);
  return {
    id, n: whole(d.n, 1e9), coins: whole(d.c, MAX_COINS), up,
    stats: {
      kills, deaths: whole(st.deaths, 1e7), assists: whole(st.assists, 1e7), targets: whole(st.targets, 1e7),
      wins: whole(st.wins, 1e7), matches: whole(st.matches, 1e7), earned,
      pvp: old ? kills : Math.min(kills, whole(st.pvp, 1e7)), best: whole(st.best, 1e4), xp,
      multi: whole(st.multi, 1e7),
      // Ground War figures appear only once earned, so older saves read back exactly as they were written.
      ...(gw > 0 ? { gw } : {}), ...(obj > 0 ? { obj } : {}),
    },
    m: cleanMissions(d.m) ?? freshMissions(day),
    k: cleanSkins(d.k, AIRCRAFT.map((a) => a.key)),
    o: cleanOwned(d.o), pa,
    // A save from before promotions paid coins counts every rank it already holds as settled: its pilot
    // keeps the cosmetics of those ranks (they follow from XP) and is paid from the next promotion on.
    rp: d.rp === undefined ? rank : Math.min(rank, whole(d.rp, RANKS.length - 1)),
    cos: cleanWorn(d.cos, rank),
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
  if (p.rp > 0) body.rp = p.rp;
  if (p.cos.some((v) => v > 0)) body.cos = p.cos;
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
  for (const key of ['gw', 'obj'] as const) { const v = Math.min(1e7, (s[key] ?? 0) + (t[key] ?? 0)); if (v > 0) s[key] = v; }
  // Promotions either profile was already paid for stay paid; any rank the joined XP now reaches is paid once.
  a.rp = Math.max(a.rp, g.rp);
  for (let i = 0; i < a.cos.length; i++) if (a.cos[i] === 0) a.cos[i] = g.cos[i];
  promote(a);
  a.n++;
  return a;
}

const STAT: Partial<Record<RewardReason, Exclude<keyof PlayerStats, 'multi' | 'gw' | 'obj'>>> = { kill: 'kills', assist: 'assists', target: 'targets', win: 'wins', match: 'matches', death: 'deaths' };

/** Adds coins a profile earned (never coins it was merely handed back) to its lifetime and period totals. */
export function earnCoins(p: Profile, coins: number, day: number): void {
  rollPeriods(p, day);
  p.coins = Math.min(MAX_COINS, p.coins + coins);
  p.stats.earned = Math.min(1e9, p.stats.earned + coins);
  if (p.d) p.d.earned += coins;
  if (p.w) p.w.earned += coins;
}

/**
 * Pays the promotion bonus of every rank the profile's XP has reached and not yet been paid for, and
 * returns the coins added. A bonus is a gift, not earnings: it adds no XP and stays off the leaderboards.
 */
export function promote(p: Profile): number {
  const rank = rankIndex(p.stats.xp);
  if (rank <= p.rp) return 0;
  const coins = promoCoins(p.rp, rank);
  p.rp = rank;
  p.coins = Math.min(MAX_COINS, p.coins + coins);
  return coins;
}

/**
 * Writes one reward a room paid into a profile: coins, XP, lifetime and period statistics, the record
 * of the aircraft flown, Ground War figures and daily missions. `n` is 1 for a full kill on a real
 * pilot, or the length of a streak. Returns the XP earned.
 */
export function credit(p: Profile, coins: number, why: RewardReason, n: number, day: number, ctx: { gw: boolean; key?: string; cls?: string }): number {
  p.n++;
  earnCoins(p, coins, day);
  const xp = xpFor(why, coins, why === 'kill' && n === 1), stat = STAT[why];
  p.stats.xp = Math.min(1e9, p.stats.xp + xp);
  promote(p);
  if (stat) p.stats[stat]++;
  if (why === 'kill' && n === 1) p.stats.pvp++;
  if (why === 'streak' && n > p.stats.best) p.stats.best = Math.min(1e4, n);
  if (why === 'multi') p.stats.multi = Math.min(1e7, (p.stats.multi ?? 0) + 1);
  // Ground War: victories, and every enemy site the pilot had a hand in destroying.
  const war = !ctx.gw ? null : why === 'win' ? 'gw' : why === 'complex' ? 'obj' : null;
  if (war) p.stats[war] = Math.min(1e7, (p.stats[war] ?? 0) + 1);
  if (ctx.key) {
    const rec = (p.pa[ctx.key] ??= PA_KEYS.map(() => 0));
    if (why === 'kill') rec[0]++; else if (why === 'death') rec[1]++; else if (why === 'target') rec[2]++;
    rec[3] = Math.min(1e9, rec[3] + xp);
  }
  for (const t of [p.d, p.w]) {
    if (!t) continue;
    t.xp += xp;
    if (stat && stat !== 'assists') t[stat]++;
    if (why === 'kill' && n === 1) t.pvp++;
    if (why === 'streak' && n > t.best) t.best = n;
    if (war) t[war]++;
  }
  // Daily missions advance only from rewards a room actually paid, so Practice Mode and warm-up never count.
  for (const kind of missionKinds(why, coins, { gw: ctx.gw, cls: ctx.cls ?? '' })) addProgress(p.m, kind);
  return xp;
}
