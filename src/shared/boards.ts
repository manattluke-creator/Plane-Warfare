/** Leaderboard categories, shared by the server (which computes them) and the menu (which shows them). */

export type BoardId = 'xp' | 'kills' | 'pvp' | 'targets' | 'wins' | 'kd' | 'best' | 'earned' | 'gw' | 'obj';
export type Span = 'all' | 'week' | 'day';

export interface BoardDef { id: BoardId; name: string; unit: string; note: string }

export const BOARDS: readonly BoardDef[] = [
  { id: 'xp', name: 'XP & rank', unit: 'XP', note: 'Experience from online matches. The weekly and daily views show who performed best in that time.' },
  { id: 'kills', name: 'Eliminations', unit: 'kills', note: 'Every aircraft shot down in online matches, AI included.' },
  { id: 'pvp', name: 'PvP eliminations', unit: 'kills', note: 'Real pilots only. AI aircraft, parked aircraft and repeat kills on the same pilot do not count.' },
  { id: 'targets', name: 'Ground targets', unit: 'destroyed', note: 'Ground targets destroyed in online matches.' },
  { id: 'wins', name: 'Matches won', unit: 'wins', note: 'Online matches won.' },
  { id: 'kd', name: 'Kill/death ratio', unit: 'K/D', note: 'Eliminations for every time shot down.' },
  { id: 'best', name: 'Best kill streak', unit: 'in a row', note: 'Most eliminations in one life.' },
  { id: 'earned', name: 'Coins earned', unit: 'coins', note: 'All coins ever earned, whether spent or not.' },
  { id: 'gw', name: 'Ground War victories', unit: 'wins', note: 'Ground War matches won.' },
  { id: 'obj', name: 'Ground War objectives', unit: 'sites', note: 'Enemy sites the pilot helped to destroy in Ground War.' },
];

export const SPANS: readonly { id: Span; name: string }[] = [{ id: 'all', name: 'All time' }, { id: 'week', name: 'This week' }, { id: 'day', name: 'Today' }];

/** Matches a pilot must have finished to be ranked by ratio. */
export const KD_MIN_MATCHES: Record<Span, number> = { all: 10, week: 5, day: 2 };
export const BOARD_SIZE = 100;
export const BOARD_PAGE = 25;

export const isBoard = (v: unknown): v is BoardId => BOARDS.some((b) => b.id === v);
export const isSpan = (v: unknown): v is Span => v === 'all' || v === 'week' || v === 'day';

export interface BoardRow { name: string; xp: number; v: number; kills: number; deaths: number; matches: number }
export interface BoardPage {
  board: BoardId; span: Span; page: number; pages: number; total: number; rows: BoardRow[];
  /** The asking pilot's own standing: rank 0 means not ranked yet. */
  me: (BoardRow & { rank: number }) | null;
  /** Milliseconds until a daily or weekly board starts again (0 for all time). */
  resets: number;
}
export interface PilotCard {
  name: string; joined: number;
  /** Rank cosmetics worn: [title, trail, banner]. */
  cos?: number[];
  stats: { xp: number; kills: number; pvp: number; deaths: number; assists: number; targets: number; wins: number; matches: number; best: number; earned: number; multi: number; gw: number; obj: number };
}
