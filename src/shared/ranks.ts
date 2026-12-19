/**
 * Experience and military ranks. XP is only ever awarded by the server, from the same rewards
 * that pay coins, so Practice Mode and warm-ups never earn any.
 */
import type { RewardReason } from './protocol.ts';
import { SKINS } from './skins.ts';

export interface Rank { name: string; xp: number; mark: string }

/** Enlisted ranks wear chevrons, officers bars, senior officers diamonds and air officers stars. */
export const RANKS: readonly Rank[] = [
  { name: 'Recruit', xp: 0, mark: '·' },
  { name: 'Airman', xp: 300, mark: '▴' },
  { name: 'Senior Airman', xp: 800, mark: '▴▴' },
  { name: 'Sergeant', xp: 1_600, mark: '▴▴▴' },
  { name: 'Flight Sergeant', xp: 3_000, mark: '▴▴▴▴' },
  { name: 'Pilot Officer', xp: 5_000, mark: '▮' },
  { name: 'Flying Officer', xp: 8_000, mark: '▮▮' },
  { name: 'Flight Lieutenant', xp: 12_000, mark: '▮▮▮' },
  { name: 'Squadron Leader', xp: 18_000, mark: '◆' },
  { name: 'Wing Commander', xp: 26_000, mark: '◆◆' },
  { name: 'Group Captain', xp: 36_000, mark: '◆◆◆' },
  { name: 'Air Commodore', xp: 50_000, mark: '★' },
  { name: 'Air Vice-Marshal', xp: 70_000, mark: '★★' },
  { name: 'Air Marshal', xp: 100_000, mark: '★★★' },
  { name: 'Air Chief Marshal', xp: 150_000, mark: '★★★★' },
];

export function rankIndex(xp: number): number {
  let i = 0;
  while (i + 1 < RANKS.length && xp >= RANKS[i + 1].xp) i++;
  return i;
}

export function rankOf(xp: number): Rank { return RANKS[rankIndex(xp)]; }

/** The rank after the current one, or null at the top. */
export function nextRank(xp: number): Rank | null { return RANKS[rankIndex(xp) + 1] ?? null; }

/** A full kill on a real pilot; farmed, parked and AI kills earn only twice their (reduced) coins. */
export const XP_PVP_KILL = 120;

/** XP for one reward the room paid. `full` marks a kill on an active, real pilot. */
export function xpFor(why: RewardReason, coins: number, full = false): number {
  if (why === 'kill' && full) return XP_PVP_KILL;
  if (why === 'win') return coins * 3;
  // Christmas Thief pays coins only.
  if (why === 'thief') return 0;
  return Math.max(0, coins) * 2;
}

/** Saves from before XP existed are credited for what they had already earned. */
export function legacyXp(earned: number): number { return Math.min(1e9, Math.max(0, Math.floor(earned)) * 2); }

// ---- what a promotion brings ------------------------------------------------------------------
// Rank never limits what may be bought or flown. A promotion pays coins once and opens cosmetics:
// paint schemes, a title, a flight trail and a profile banner. None of them touches the simulation.

/** Coins paid, once, on promotion to each rank. */
export const PROMO_COINS: readonly number[] = [0, 100, 150, 200, 300, 400, 500, 650, 800, 1000, 1250, 1500, 2000, 2500, 3500];
/** Coins for every promotion after rank `from` up to and including rank `to`. */
export function promoCoins(from: number, to: number): number {
  let coins = 0;
  for (let i = Math.max(0, from) + 1; i <= to; i++) coins += PROMO_COINS[i] ?? 0;
  return coins;
}

/** A cosmetic opened by rank; id 0 of each list is "none" and is open to everyone. */
export interface Cosmetic { name: string; rank: number; colors?: [number, number] }
export const TITLES: readonly Cosmetic[] = [
  { name: 'No title', rank: 0 }, { name: 'Rookie Flyer', rank: 1 }, { name: 'Wingman', rank: 3 }, { name: 'Officer', rank: 5 },
  { name: 'Sharpshooter', rank: 7 }, { name: 'Wing Leader', rank: 9 }, { name: 'Ace', rank: 11 }, { name: 'Sky Marshal', rank: 13 }, { name: 'Legend of the Skies', rank: 14 },
];
/** Flight trails: a thin coloured wake behind the aircraft (`colors`: fresh, fading). Looks only. */
export const TRAILS: readonly Cosmetic[] = [
  { name: 'No trail', rank: 0 }, { name: 'Vapour', rank: 3, colors: [0xffffff, 0xb9c6cf] }, { name: 'Sky Blue', rank: 6, colors: [0x7fd0ff, 0x2a6fd0] },
  { name: 'Ember', rank: 9, colors: [0xffb04a, 0xd03a1e] }, { name: 'Aurora', rank: 12, colors: [0x7dffb0, 0x8a5cff] }, { name: 'Marshal Gold', rank: 14, colors: [0xffe9a0, 0xd4af37] },
];
/** Profile banners: the strip of colour behind a pilot's name on their profile (`colors`: left, right). */
export const BANNERS: readonly Cosmetic[] = [
  { name: 'Standard', rank: 0 }, { name: 'Dawn Patrol', rank: 4, colors: [0xe0803a, 0x3a4f8a] }, { name: 'Storm Front', rank: 7, colors: [0x39485a, 0x8fa3b5] },
  { name: 'Night Sortie', rank: 10, colors: [0x0e1630, 0x5a3f9a] }, { name: 'Gold Standard', rank: 13, colors: [0x7a5a10, 0xe9c860] }, { name: 'Chief of the Air', rank: 14, colors: [0x141414, 0xd4af37] },
];

export const COSMETIC_KINDS = ['title', 'trail', 'banner'] as const;
export type CosmeticKind = (typeof COSMETIC_KINDS)[number];
export const COSMETICS: Record<CosmeticKind, readonly Cosmetic[]> = { title: TITLES, trail: TRAILS, banner: BANNERS };
/** What a pilot wears: [title, trail, banner], each an index into its list. */
export type Worn = [number, number, number];

/** True when `rank` may wear item `id` of a kind. */
export function canWear(kind: CosmeticKind, id: unknown, rank: number): id is number {
  const c = Number.isInteger(id) ? COSMETICS[kind][id as number] : undefined;
  return !!c && rank >= c.rank;
}

/** Reads worn cosmetics out of a save or a message: anything unknown or not yet earned becomes "none". */
export function cleanWorn(raw: unknown, rank: number): Worn {
  const a = Array.isArray(raw) ? raw : [];
  return COSMETIC_KINDS.map((k, i) => (canWear(k, a[i], rank) ? a[i] : 0)) as Worn;
}

/** Title and trail in one number for the roster (title in the low five bits). */
export const packWorn = (w: Worn): number => (w[0] & 31) | ((w[1] & 31) << 5);
export const wornTitle = (packed: number | undefined): string => (packed ? TITLES[packed & 31]?.name ?? '' : '');
export const wornTrail = (packed: number | undefined): Cosmetic | null => (packed ? TRAILS[(packed >> 5) & 31] ?? null : null);

export interface RankReward { kind: 'coins' | 'skin' | CosmeticKind; id: number; text: string }
const LABEL: Record<CosmeticKind, string> = { title: 'Title', trail: 'Trail', banner: 'Banner' };
/** Everything promotion to `rank` brings, coins first. */
export function rankRewards(rank: number): RankReward[] {
  const out: RankReward[] = [];
  if (PROMO_COINS[rank] > 0) out.push({ kind: 'coins', id: PROMO_COINS[rank], text: `+${PROMO_COINS[rank].toLocaleString('en-US')} coins` });
  for (const s of SKINS) if (s.rank === rank) out.push({ kind: 'skin', id: s.id, text: `Paint: ${s.name}` });
  for (const k of COSMETIC_KINDS) COSMETICS[k].forEach((c, id) => { if (id > 0 && c.rank === rank) out.push({ kind: k, id, text: `${LABEL[k]}: ${c.name}` }); });
  return out;
}

/** Where a pilot stands inside their rank: everything a progress bar shows. */
export function rankProgress(xp: number): { index: number; rank: Rank; next: Rank | null; into: number; span: number; left: number; pct: number } {
  const index = rankIndex(xp), rank = RANKS[index], next = RANKS[index + 1] ?? null;
  const into = xp - rank.xp, span = next ? next.xp - rank.xp : 0;
  return { index, rank, next, into, span, left: next ? next.xp - xp : 0, pct: next ? Math.min(100, Math.floor((into / span) * 100)) : 100 };
}
