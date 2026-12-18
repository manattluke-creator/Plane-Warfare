/**
 * Operation: Save Santa, the Christmas event. Everything that defines it is here: when it runs, the route the
 * sleigh flies, how the raids grow, and how all of that scales with the number of people escorting. The room
 * (server or Practice-free: the event is only ever flown on the server) and the client both read this file, so
 * the route drawn on the screen is the route the sleigh is flown along.
 *
 * To run the event again another year: change `key`, `label`, `start` and `end`. Nothing else is dated.
 */
import { Vector3 } from 'three';
import { EVENT_VILLAGES } from './map.ts';
import { clamp } from './math.ts';

export const XMAS = {
  /** Names the edition; the reward records which one it was earned in. */
  key: 'xmas2026', label: 'Christmas 2026', name: 'Operation: Save Santa',
  /** Open from `start` until `end` (UTC, ms). The end is noon UTC on 6 January: the 5th has then ended everywhere on Earth. */
  start: Date.UTC(2026, 11, 1), end: Date.UTC(2027, 0, 6, 12),
  /** The map it is flown on (index into MAP_INFO) and the aircraft a win unlocks (key in AIRCRAFT). */
  map: 4, reward: 'sleigh',
  /** People in one escort, and the size the escort always is: AI wingmen fly in every place a person does not. */
  maxPlayers: 6, escorts: 6,
  /** The sleigh: metres per second along the route, and metres above the ground it never goes below. */
  speed: 42, clearance: 320, cruise: 760,
  /** Seconds of actual flying (a control held or moved) a pilot needs in the match for the win to count as theirs. */
  minActive: 90,
  /** Coins for a raider shot down and for an assist: less than an AI pilot pays elsewhere, because a raid sends so many. */
  killCoins: 8, assistCoins: 4,
  /** The sleigh cannot dodge or drop flares, so a missile does this share of its usual damage to it. */
  missileTaken: 0.2,
} as const;

/** True while the event may be entered. The server's clock decides; the client only uses this to show or hide the way in. */
export const xmasOpen = (now: number = Date.now()): boolean => now >= XMAS.start && now < XMAS.end;

/** The route, village to village: [x, z] on the event map, from the North Pole to the last chimney. */
export const SANTA_STOPS: readonly (readonly [number, number, string])[] = EVENT_VILLAGES;

export interface SantaPath {
  /** Samples every `step` metres along the route: x, y, z. */
  pts: Float32Array; step: number; length: number;
}

const STEP = 40;
let cached: SantaPath | null = null;

/**
 * The route as a smooth curve through the stops (Catmull-Rom), sampled evenly, at cruise height or `clearance`
 * above the highest ground near it, whichever is higher. `ground` is the event map's height function.
 */
export function santaPath(ground: (x: number, z: number) => number): SantaPath {
  if (cached) return cached;
  const s = SANTA_STOPS, raw: number[] = [];
  const at = (i: number): readonly [number, number, string] => s[clamp(i, 0, s.length - 1)];
  for (let i = 0; i < s.length - 1; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = 0; k < 64; k++) {
      const t = k / 64, t2 = t * t, t3 = t2 * t;
      for (const c of [0, 1] as const) {
        raw.push(0.5 * (2 * p1[c] + (p2[c] - p0[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (3 * p1[c] - p0[c] - 3 * p2[c] + p3[c]) * t3));
      }
    }
  }
  raw.push(s[s.length - 1][0], s[s.length - 1][1]);
  // Walk the fine curve and drop a sample every STEP metres.
  const xz: number[] = [raw[0], raw[1]];
  let carry = 0;
  for (let i = 2; i < raw.length; i += 2) {
    let ax = raw[i - 2], az = raw[i - 1];
    const bx = raw[i], bz = raw[i + 1];
    let seg = Math.hypot(bx - ax, bz - az);
    while (carry + seg >= STEP) {
      const f = (STEP - carry) / seg;
      ax += (bx - ax) * f; az += (bz - az) * f;
      xz.push(ax, az);
      seg = Math.hypot(bx - ax, bz - az); carry = 0;
    }
    carry += seg;
  }
  const n = xz.length / 2, h = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // The highest ground within a few hundred metres, so the sleigh starts its climb before the ridge, not at it.
    let top = 0;
    for (let k = -8; k <= 8; k += 2) { const j = clamp(i + k, 0, n - 1); top = Math.max(top, ground(xz[j * 2], xz[j * 2 + 1])); }
    h[i] = Math.max(XMAS.cruise, top + XMAS.clearance);
  }
  // Smooth the heights so the sleigh rises and sinks gently.
  for (let pass = 0; pass < 6; pass++) for (let i = 1; i < n - 1; i++) h[i] = Math.max(h[i], (h[i - 1] + h[i] * 2 + h[i + 1]) / 4);
  const pts = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { pts[i * 3] = xz[i * 2]; pts[i * 3 + 1] = h[i]; pts[i * 3 + 2] = xz[i * 2 + 1]; }
  return (cached = { pts, step: STEP, length: (n - 1) * STEP });
}

/** Position `dist` metres along the route, and (if asked) the direction of travel there. */
export function pathAt(p: SantaPath, dist: number, pos: Vector3, dir?: Vector3): Vector3 {
  const n = p.pts.length / 3, f = clamp(dist / p.step, 0, n - 1.001), i = Math.floor(f), t = f - i, a = i * 3, b = a + 3;
  pos.set(p.pts[a] + (p.pts[b] - p.pts[a]) * t, p.pts[a + 1] + (p.pts[b + 1] - p.pts[a + 1]) * t, p.pts[a + 2] + (p.pts[b + 2] - p.pts[a + 2]) * t);
  if (dir) dir.set(p.pts[b] - p.pts[a], p.pts[b + 1] - p.pts[a + 1], p.pts[b + 2] - p.pts[a + 2]).normalize();
  return pos;
}

/** Seconds the journey takes, start to finish. */
export const santaSeconds = (p: SantaPath): number => p.length / XMAS.speed;

// ---- the raids --------------------------------------------------------------------------------

/** How far along the route (0..1) each raid arrives. Nine raids: about one a minute, the last on the approach to Yulestad. */
export const WAVE_AT = [0.05, 0.15, 0.26, 0.37, 0.48, 0.59, 0.70, 0.80, 0.90] as const;
/** Aircraft the raiders fly, by raid: light and slow first, the fast and the heavy later (indices into AIRCRAFT). */
const RAIDERS = [[12, 4], [4, 12, 0], [4, 0, 3], [0, 3, 5], [3, 5, 13], [5, 13, 6], [13, 6, 1, 5], [6, 5, 14, 3], [5, 6, 14, 13, 7]];

export interface Wave {
  /** Raiders in this raid, the skill they fly with (0.3 novice .. 0.85 veteran) and what each flies. */
  count: number; skill: number; aircraft: number[];
  /** How many of them go straight for the sleigh; the rest take on the escorts. */
  raiders: number;
}

/**
 * Raid `k` (0-based) for an escort of `people` (1..6). Raids grow through the journey and with the number of
 * people; skill rises the same way. A lone pilot with five AI wingmen meets two raiders first and five last.
 */
export function waveFor(k: number, people: number): Wave {
  const h = clamp(people, 1, XMAS.maxPlayers), i = clamp(k, 0, WAVE_AT.length - 1);
  const count = Math.max(2, Math.round((2 + i * 0.38) * (0.82 + 0.18 * h)));
  const mix = RAIDERS[i];
  return {
    count, skill: clamp(0.32 + 0.045 * i + 0.03 * (h - 1), 0.3, 0.85),
    aircraft: Array.from({ length: count }, (_, j) => mix[j % mix.length]),
    raiders: Math.ceil(count * 0.6),
  };
}

/**
 * A raider fights the escort for this long (ms, plus up to half as much again) before it turns on the sleigh: shoot
 * it down first and it never gets a shot in. People shoot better than AI wingmen, so a bigger party gets less time.
 */
export const raidDelay = (people: number): number => 22_000 - 3000 * (clamp(people, 1, XMAS.maxPlayers) - 1);

/**
 * The sleigh's hull, by party size. Set from simulated journeys so that an escort flying no better than the AI
 * wingmen brings it home about four times in five, usually with a third of it or less left.
 */
const SANTA_HP = [850, 1030, 1210, 1250, 1290, 1330];
export const santaHp = (people: number): number => SANTA_HP[clamp(Math.round(people), 1, XMAS.maxPlayers) - 1];

/** Raiders in the air at once: what is left of the room's twelve aircraft after the sleigh and its escort of six. */
export const raiderSlots = (): number => 11 - XMAS.escorts;
