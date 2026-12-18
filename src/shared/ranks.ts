/**
 * Experience and military ranks. XP is only ever awarded by the server, from the same rewards
 * that pay coins, so Practice Mode and warm-ups never earn any.
 */
import type { RewardReason } from './protocol.ts';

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
