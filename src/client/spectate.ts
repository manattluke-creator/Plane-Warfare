/**
 * Who a pilot may watch while waiting to respawn. Kept free of rendering so the rules can be tested:
 * in team games only the pilot's own side (people and AI alike), so nobody learns where the other
 * team is by spectating; with no teams, anyone still flying.
 */
export interface SpecCandidate { id: number; team: number }

/** Ids that may be watched, in a stable order for the previous/next keys. */
export function spectateList(mode: string, myId: number, myTeam: number, flying: readonly SpecCandidate[]): number[] {
  const teams = mode === 'tdm' || mode === 'gw';
  const out: number[] = [];
  for (const p of flying) {
    if (p.id === myId) continue;
    if (teams && (myTeam < 0 || p.team !== myTeam)) continue;
    out.push(p.id);
  }
  return out.sort((a, b) => a - b);
}

/** Keeps the current subject while it can still be watched; otherwise the killer if allowed, else the nearest, else nobody (-1). */
export function spectatePick(list: readonly number[], current: number, killer: number, nearest: number): number {
  if (list.includes(current)) return current;
  if (list.includes(killer)) return killer;
  if (list.includes(nearest)) return nearest;
  return list.length ? list[0] : -1;
}

/** The next (dir = 1) or previous (dir = -1) subject, wrapping round. */
export function spectateStep(list: readonly number[], current: number, dir: number): number {
  if (!list.length) return -1;
  const i = list.indexOf(current);
  return list[(((i < 0 ? 0 : i + dir) % list.length) + list.length) % list.length];
}
