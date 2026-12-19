/**
 * Aircraft and warship paint schemes. Purely cosmetic: a skin only changes the colour of the two painted areas of
 * an airframe (never its shape, team markings, stats or hit box). The same list is offered for every
 * aircraft; ownership and the equipped choice are kept per aircraft in the server-owned profile.
 */
import { noise2 } from './map.ts';

export type SkinKind = 'standard' | 'solid' | 'camo' | 'stripes' | 'split' | 'metal';
/** `rank`: a rank reward, never sold: free to wear from that rank (an index into RANKS) upwards. */
export interface Skin { id: number; key: string; name: string; price: number; kind: SkinKind; colors: number[]; note: string; rank?: number }

export const SKINS: Skin[] = [
  { id: 0, key: 'standard', name: 'Standard', price: 0, kind: 'standard', colors: [], note: 'Factory finish' },
  { id: 1, key: 'woodland', name: 'Woodland Camo', price: 300, kind: 'camo', colors: [0x55683a, 0x6e5b3c, 0x2f3d27], note: 'Military camouflage' },
  { id: 2, key: 'desert', name: 'Desert Camo', price: 300, kind: 'camo', colors: [0xcbac7c, 0xa58355, 0x7d5f3d], note: 'Sand and stone' },
  { id: 3, key: 'arctic', name: 'Arctic', price: 300, kind: 'camo', colors: [0xeaf0f3, 0xbcc8d1, 0x8a9cab], note: 'Snow and ice' },
  { id: 4, key: 'urban', name: 'Urban Camo', price: 350, kind: 'camo', colors: [0x8d9298, 0x5e6369, 0x3b3f45], note: 'Concrete greys' },
  { id: 5, key: 'ocean', name: 'Ocean Patrol', price: 350, kind: 'split', colors: [0x4f6d86, 0xb9c6cf, 0x3d566b], note: 'Blue above, pale below' },
  { id: 6, key: 'night', name: 'Night Black', price: 450, kind: 'solid', colors: [0x1c1e22, 0x2b2e34], note: 'Matt black' },
  { id: 7, key: 'metal', name: 'Polished Metal', price: 550, kind: 'metal', colors: [0xc4cad1, 0xa3aab3, 0xe4e8ec], note: 'Bare aluminium' },
  { id: 8, key: 'tiger', name: 'Tiger Stripes', price: 650, kind: 'stripes', colors: [0xe28b1c, 0x191919], note: 'Orange and black' },
  { id: 9, key: 'airshow', name: 'Airshow Red', price: 650, kind: 'stripes', colors: [0xd62a2a, 0xf3f3f3], note: 'Display-team red and white' },
  { id: 10, key: 'sunburst', name: 'Sunburst', price: 750, kind: 'split', colors: [0xf4c41c, 0x2458c8, 0xe0961a], note: 'Yellow over blue' },
  { id: 11, key: 'cadet', name: 'Cadet Stripes', price: 0, kind: 'stripes', colors: [0x2f6fb5, 0xf1f1f1], note: 'Blue and white training stripes', rank: 2 },
  { id: 12, key: 'officer', name: 'Officer Blue', price: 0, kind: 'split', colors: [0x1f3f7a, 0xc9d3de, 0xd9b441], note: 'Service blue with gold trim', rank: 5 },
  { id: 13, key: 'crimson', name: 'Squadron Crimson', price: 0, kind: 'solid', colors: [0x8e1a22, 0x1a1a1c], note: 'Deep red and black', rank: 8 },
  { id: 14, key: 'commodore', name: 'Commodore Gold', price: 0, kind: 'metal', colors: [0xd4af37, 0xb08d24, 0xf1d778], note: 'Gilded panels', rank: 11 },
  { id: 15, key: 'marshal', name: 'Marshal Black & Gold', price: 0, kind: 'stripes', colors: [0x141414, 0xd4af37], note: 'Black with gold bands', rank: 14 },
];

/** How many of the schemes are sold for coins (ids 1 to this many); the rest are rank rewards. */
export const SHOP_SKINS = SKINS.filter((s) => s.rank === undefined).length - 1;
/** True when a scheme is a rank reward this rank has not reached. */
export const skinLocked = (skin: Skin, rank: number): boolean => skin.rank !== undefined && rank < skin.rank;

/** Per aircraft key: [bitmask of owned skins, equipped skin]. Skin 0 is always owned. */
export type SkinState = Record<string, [number, number]>;

export const validSkin = (s: unknown): s is number => Number.isInteger(s) && (s as number) >= 0 && (s as number) < SKINS.length;
export const ownsSkin = (st: SkinState | null | undefined, key: string, skin: number): boolean => skin === 0 || (((st?.[key]?.[0] ?? 1) >> skin) & 1) === 1;
export const equippedSkin = (st: SkinState | null | undefined, key: string): number => {
  const s = st?.[key]?.[1] ?? 0;
  return validSkin(s) && ownsSkin(st, key, s) ? s : 0;
};

/** Reads skin ownership out of a save: unknown aircraft and impossible values are dropped, never trusted. */
export function cleanSkins(raw: unknown, keys: readonly string[]): SkinState {
  const out: SkinState = {}, all = (1 << SKINS.length) - 1;
  if (!raw || typeof raw !== 'object') return out;
  for (const key of keys) {
    const e = (raw as Record<string, unknown>)[key];
    if (!Array.isArray(e)) continue;
    const mask = ((Math.floor(Number(e[0]) || 0) & all) | 1) >>> 0;
    const eq = validSkin(e[1]) && ((mask >> e[1]) & 1) === 1 ? e[1] : 0;
    if (mask !== 1 || eq !== 0) out[key] = [mask, eq];
  }
  return out;
}

/**
 * Colour (0xRRGGBB) a skin gives a painted face. `slot` 0 is the airframe's main colour, 1 its trim;
 * (x, y, z) is the face centre in aircraft space (x right, y up, z back) and `ny` how far it faces up.
 * Returns -1 for the standard finish (keep the aircraft's own colours).
 */
export function skinColour(skin: Skin, slot: 0 | 1, x: number, y: number, z: number, ny: number): number {
  const c = skin.colors;
  switch (skin.kind) {
    case 'standard': return -1;
    case 'solid': return c[slot] ?? c[0];
    case 'camo': {
      const n = noise2(x * 0.42 + y * 0.9 + skin.id * 17.3, z * 0.42 - y * 0.5 + skin.id * 5.1);
      return n < -0.2 ? c[2] : n > 0.24 ? c[1] : c[0];
    }
    case 'stripes': {
      const t = (((z * 0.5 + Math.abs(x) * 0.42 + y * 0.3) % 2) + 2) % 2;
      return t < (skin.key === 'tiger' || skin.key === 'marshal' ? 0.62 : 0.9) ? c[1] : c[0];
    }
    case 'split': return ny < -0.25 || y < -0.55 ? c[1] : slot === 1 ? c[2] ?? c[0] : c[0];
    case 'metal': return ny > 0.55 ? c[2] : ((Math.floor(z * 0.75) + Math.floor(Math.abs(x) * 0.75)) & 1) === 1 ? c[1] : c[0];
  }
}
