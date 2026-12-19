/** Live popularity: how many people are flying each game mode right now. Counted by the server, shown on the main menu. */
import type { GameMode } from './protocol.ts';

export interface ModeCount { m: GameMode; players: number; matches: number }
export interface Popularity { online: number; modes: ModeCount[] }

/** The modes the menu lists, in their usual order; the seasonal one only while its event runs. */
export const LIVE_MODES: readonly GameMode[] = ['tdm', 'ffa', 'gw', 'xmas'];
export const POPULARITY_MS = 15_000;

/**
 * `people` is the number of connected people in a room: AI pilots and parked seats are never counted.
 * Every room's people count toward its mode; only public rooms with somebody in them count as matches.
 */
export function countModes(rooms: Iterable<{ mode: GameMode; isPublic: boolean; people: number }>, online: number, seasonal: boolean): Popularity {
  const modes: ModeCount[] = LIVE_MODES.filter((m) => m !== 'xmas' || seasonal).map((m) => ({ m, players: 0, matches: 0 }));
  for (const r of rooms) {
    const row = modes.find((x) => x.m === r.mode);
    if (!row || r.people <= 0) continue;
    row.players += r.people;
    if (r.isPublic) row.matches++;
  }
  return { online: Math.max(0, Math.floor(online)), modes };
}

/** Most players first (the usual order breaks ties), and the one mode to mark as most popular: none while nobody is flying. */
export function rankModes(modes: readonly ModeCount[]): { list: ModeCount[]; top: GameMode | null } {
  const list = modes.map((x, i) => ({ x, i })).sort((a, b) => b.x.players - a.x.players || a.i - b.i).map((e) => e.x);
  return { list, top: list.length && list[0].players > 0 ? list[0].m : null };
}

/** Anything the server sends is checked before it is shown. */
export function readPopularity(raw: unknown): Popularity | null {
  const d = raw as { online?: unknown; modes?: unknown } | null;
  if (!d || typeof d.online !== 'number' || !Array.isArray(d.modes)) return null;
  const n = (v: unknown): number => Math.max(0, Math.floor(Number(v) || 0));
  const modes: ModeCount[] = [];
  for (const m of LIVE_MODES) {
    const row = (d.modes as { m?: unknown; players?: unknown; matches?: unknown }[]).find((x) => x && x.m === m);
    if (row) modes.push({ m, players: n(row.players), matches: n(row.matches) });
  }
  return { online: n(d.online), modes };
}
