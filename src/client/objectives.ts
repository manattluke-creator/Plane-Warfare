/**
 * Which military sites get a marker on the HUD, by the pilot's Ground Objective Labels settings. Kept apart
 * from the drawing so the rule can be tested: it decides nothing about buildings, collisions, combat or the
 * minimap, only which pointers and words are drawn over the picture.
 */
import type { ObjectiveLabels } from './settings.ts';

export interface SitePoint { id: number; x: number; y: number; z: number; kind: string }
export interface ObjectivePick<S> { s: S; major: boolean; tracked: boolean; edge: boolean }
export interface ObjectiveRules<S> {
  labels: ObjectiveLabels;
  /** Farthest a label is shown, km in a straight line from the aircraft; 0 = any distance. */
  rangeKm: number;
  /** Arrows at the edge of the screen for objectives out of view, and markers on destroyed sites. */
  arrows: boolean; wrecks: boolean;
  /** The site being tracked (the pilot's choice, or the nearest enemy site), or -1. */
  tracked: number;
  friendly: (s: S) => boolean;
  /** Something of the site is still standing. */
  standing: (s: S) => boolean;
}

/** A site that decides a battle: drawn larger, and pointed to from the edge of the screen. */
export const isMajor = (kind: string): boolean => kind === 'hq' || kind === 'airbase' || kind === 'harbor' || kind === 'fleet';

/**
 * Most important first: the tracked site, the enemy's major sites, the pilot's own major sites, then the nearest
 * of the rest, a few of each so the sky is not papered with labels. Nothing beyond the distance limit is kept,
 * except the tracked site (drawn as a bare pointer there) and the sites that have an arrow at the edge of the
 * screen: the tracked one and the enemy's major sites, three at most.
 */
export function pickObjectives<S extends SitePoint>(sites: readonly S[], px: number, py: number, pz: number, r: ObjectiveRules<S>): ObjectivePick<S>[] {
  const out: ObjectivePick<S>[] = [];
  if (r.labels === 'off') return out;
  const limit = r.rangeKm > 0 ? r.rangeKm * 1000 : Infinity;
  const d3 = (s: S): number => Math.hypot(s.x - px, s.y - py, s.z - pz), near = (a: S, b: S): number => d3(a) - d3(b);
  const picked = new Set<number>();
  let arrows = 0;
  const add = (s: S, edge: boolean): void => {
    if (picked.has(s.id)) return;
    const want = edge && r.arrows && r.standing(s) && arrows < 3;
    if (!want && s.id !== r.tracked && d3(s) >= limit) return;
    picked.add(s.id);
    if (want) arrows++;
    out.push({ s, major: isMajor(s.kind), tracked: s.id === r.tracked, edge: want });
  };
  const open = sites.filter((s) => r.standing(s) && !r.friendly(s)).sort(near);
  const tracked = sites.find((s) => s.id === r.tracked);
  if (tracked) add(tracked, true);
  for (const s of open) if (isMajor(s.kind)) add(s, true);
  if (r.labels !== 'enemy') for (const s of sites) if (isMajor(s.kind) && r.friendly(s) && r.standing(s)) add(s, false);
  if (r.labels !== 'major') open.filter((s) => d3(s) < limit).slice(0, 8).forEach((s) => add(s, false));
  if (r.labels === 'all') sites.filter((s) => r.friendly(s) && r.standing(s) && d3(s) < limit).sort(near).slice(0, 3).forEach((s) => add(s, false));
  // Destroyed sites keep a grey marker (if the pilot wants them), so nobody circles a wreck looking for targets.
  if (r.wrecks) {
    sites.filter((s) => !r.standing(s) && d3(s) < limit && (r.labels === 'all' || (r.labels === 'enemy' ? !r.friendly(s) : isMajor(s.kind))))
      .sort(near).slice(0, 3).forEach((s) => add(s, false));
  }
  return out;
}
