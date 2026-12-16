export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Small deterministic PRNG so the server and every client can generate identical data from a seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Returns how far along the segment p0→p1 (0..1) it first comes within `r` of the centre,
 * or -1 if it never does. Used for bullet and missile hit tests.
 */
export function segSphere(
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  cx: number, cy: number, cz: number,
  r: number,
): number {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const len2 = dx * dx + dy * dy + dz * dz;
  let t = len2 > 0 ? ((cx - x0) * dx + (cy - y0) * dy + (cz - z0) * dz) / len2 : 0;
  t = clamp(t, 0, 1);
  const ex = x0 + dx * t - cx, ey = y0 + dy * t - cy, ez = z0 + dz * t - cz;
  return ex * ex + ey * ey + ez * ez <= r * r ? t : -1;
}
