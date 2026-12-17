/**
 * The daylight, in one place. The scene's two lights never move, so anything that never moves either
 * (the ground, the sea, runways, compounds) has its lighting worked out once, when it is built, and
 * stored in its vertex colours. Such a surface is then drawn with an unlit material: the picture is the
 * same as the lit one, but each pixel costs a colour and the haze instead of a lighting calculation,
 * which is most of the screen on a slow graphics chip.
 */
import { Color, Vector3, type BufferGeometry } from 'three';

export const SUN_DIR = new Vector3(0.45, 0.75, 0.35).normalize();
export const SKY_LIGHT = 0xe6f1ff, GROUND_LIGHT = 0x5b6a4c, SKY_POWER = 1.9;
export const SUN_LIGHT = 0xfff1d6, SUN_POWER = 2.4;

const sky = new Color(SKY_LIGHT), ground = new Color(GROUND_LIGHT), sun = new Color(SUN_LIGHT);

/** Light falling on a surface facing (nx, ny, nz), exactly as the lit material works it out: the factor its colour is multiplied by. */
export function daylight(nx: number, ny: number, nz: number, out: { r: number; g: number; b: number }): void {
  const w = 0.5 * ny + 0.5, d = Math.max(0, nx * SUN_DIR.x + ny * SUN_DIR.y + nz * SUN_DIR.z) * SUN_POWER;
  out.r = ((ground.r + (sky.r - ground.r) * w) * SKY_POWER + sun.r * d) / Math.PI;
  out.g = ((ground.g + (sky.g - ground.g) * w) * SKY_POWER + sun.g * d) / Math.PI;
  out.b = ((ground.b + (sky.b - ground.b) * w) * SKY_POWER + sun.b * d) / Math.PI;
}

const lit = { r: 0, g: 0, b: 0 };
/** Daylight on level ground: what a colour painted on the ground is multiplied by. */
export const FLAT_LIGHT = { r: 0, g: 0, b: 0 };
daylight(0, 1, 0, FLAT_LIGHT);

/**
 * Multiplies the vertex colours of a flat-shaded geometry (three separate vertices per triangle) by the
 * daylight on each face. The geometry needs no normals afterwards.
 */
export function bakeDaylight<T extends BufferGeometry>(g: T): T {
  const p = g.getAttribute('position').array as Float32Array, c = g.getAttribute('color').array as Float32Array;
  for (let i = 0; i + 8 < p.length; i += 9) {
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2], vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, len = Math.hypot(nx, ny, nz) || 1;
    daylight(nx / len, ny / len, nz / len, lit);
    for (let k = 0; k < 9; k += 3) { c[i + k] *= lit.r; c[i + k + 1] *= lit.g; c[i + k + 2] *= lit.b; }
  }
  g.deleteAttribute('normal');
  return g;
}
