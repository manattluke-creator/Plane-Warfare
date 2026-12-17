/**
 * Whose side something is on, as this pilot sees it. The server names the two sides 0 and 1; on screen
 * a pilot's own side is always blue and the other side always red, whichever of the two they were put
 * on. Every colour and team name in a match (aircraft trim, markers, minimap, site bands, scoreboard,
 * results) goes through `relation`, so no two of them can disagree.
 */
export type Relation = 'friend' | 'enemy' | 'none';

/** `mine` and `team` are server team numbers; -1 means no side (Free-for-All, neutral ground). */
export function relation(mine: number, team: number): Relation {
  return mine < 0 || team < 0 ? 'none' : team === mine ? 'friend' : 'enemy';
}

/** The two sides in the order they are listed for this pilot: their own first. Without a side of their own, 0 then 1. */
export function sideOrder(mine: number): [number, number] { return mine === 1 ? [1, 0] : [0, 1]; }

export const SIDE_NAME: Record<Relation, string> = { friend: 'YOUR TEAM', enemy: 'ENEMY TEAM', none: 'TEAM' };
