/**
 * HUD minimap: a heading-up disc with the islands, airfields, military sites, aircraft and missiles.
 * The terrain is painted once into a small bitmap; each frame is one rotated drawImage plus a few dozen
 * short paths, so it costs next to nothing on a Chromebook.
 */
import { AIRFIELDS, MAP, MAP_HALF, terrainHeight, type SiteKind } from '../../shared/map.ts';

/** Zoom levels: metres from the centre of the minimap to its rim. */
export const MAP_ZOOMS = [1500, 3200, 6500] as const;
export const MAP_R = 66, MAP_PAD = 14;
const BG_HALF = MAP_HALF + 700, BG_PX = 176;
const ICE: [number, number, number] = [150, 200, 226];
const ENEMY = '#ff5a4d', FRIEND = '#5ac8ff', NEUTRAL = '#ffb347', GONE = 'rgba(170,180,190,0.75)';

export const nextZoom = (z: number): number => (z + 1) % MAP_ZOOMS.length;
export const validZoom = (z: unknown): number => (Number.isInteger(z) && (z as number) >= 0 && (z as number) < MAP_ZOOMS.length ? (z as number) : 1);

/**
 * World offset from the player (dx east, dz south) to minimap pixels from its centre, with the player's
 * heading pointing up. `k` = pixels per metre.
 */
export function mapPoint(dx: number, dz: number, heading: number, k: number, out: { x: number; y: number }): { x: number; y: number } {
  const c = Math.cos(heading), s = Math.sin(heading);
  out.x = (dx * c - dz * s) * k;
  out.y = (dx * s + dz * c) * k;
  return out;
}

/** Pulls a point that lies outside the disc back onto its rim; returns true if it was outside. */
export function clampToRim(p: { x: number; y: number }, r: number): boolean {
  const d = Math.hypot(p.x, p.y);
  if (d <= r) return false;
  p.x *= r / d; p.y *= r / d;
  return true;
}

const CHART: [number, number, number][] = [[196, 184, 132], [92, 138, 84], [74, 112, 72], [128, 124, 116]];
/**
 * Colour of one terrain sample, or null for open water. `chart` holds a map's four colours (shore,
 * ground, upland, rock) and `base` the height of its lowest land, which is sea level on an island map.
 */
export function terrainColour(h: number, chart: [number, number, number][] = CHART, base = 0): [number, number, number] | null {
  h -= base;
  if (h <= 0.5 && base === 0) return null;
  if (h < 7) return chart[0];
  if (h < 140) return chart[1];
  if (h < 420) return chart[2];
  return chart[3];
}

export class Minimap {
  private g: CanvasRenderingContext2D;
  private bg: HTMLCanvasElement | null = null;
  private heading = 0; private k = 0;
  private p = { x: 0, y: 0 };
  private cx = MAP_PAD + MAP_R; private cy = MAP_PAD + MAP_R;

  constructor(g: CanvasRenderingContext2D) { this.g = g; }

  private background(): HTMLCanvasElement {
    if (this.bg) return this.bg;
    const c = document.createElement('canvas');
    c.width = c.height = BG_PX;
    const g = c.getContext('2d')!, img = g.createImageData(BG_PX, BG_PX), step = (BG_HALF * 2) / BG_PX;
    // On a land map the chart is coloured by height above the plains; a little below them is valley floor.
    const base = MAP.sea ? 0 : terrainHeight(9000, 9000) - 40;
    for (let j = 0; j < BG_PX; j++) {
      for (let i = 0; i < BG_PX; i++) {
        const x = -BG_HALF + (i + 0.5) * step, z = -BG_HALF + (j + 0.5) * step, h = terrainHeight(x, z);
        let col = terrainColour(h, MAP.look.chart, base);
        for (const l of MAP.lakes) if (Math.abs(h - l.level) < 1.5 && Math.hypot(x - l.x, z - l.z) < l.r) col = ICE;
        if (!col) continue;
        const o = (j * BG_PX + i) * 4;
        img.data[o] = col[0]; img.data[o + 1] = col[1]; img.data[o + 2] = col[2]; img.data[o + 3] = 215;
      }
    }
    g.putImageData(img, 0, 0);
    return (this.bg = c);
  }

  /** Forgets the painted terrain: the map has changed. */
  reset(): void { this.bg = null; }

  /**
   * Disc, terrain, map boundary and runways. (x, z) = player position, heading = atan2(-fwd.x, -fwd.z).
   * `sides`: Ground War, where every airfield belongs to the side that holds it.
   */
  begin(x: number, z: number, heading: number, zoom: number, myTeam: number, sides = false, route: Float32Array | null = null): void {
    const g = this.g, cx = this.cx, cy = this.cy, k = MAP_R / MAP_ZOOMS[validZoom(zoom)];
    this.heading = heading; this.k = k;
    g.save();
    g.beginPath();
    g.arc(cx, cy, MAP_R, 0, 7);
    g.fillStyle = 'rgba(10,34,52,0.72)';
    g.fill();
    g.clip();
    g.translate(cx, cy);
    g.rotate(heading);
    g.translate(-x * k, -z * k);
    g.imageSmoothingEnabled = true;
    g.drawImage(this.background(), -BG_HALF * k, -BG_HALF * k, BG_HALF * 2 * k, BG_HALF * 2 * k);
    g.strokeStyle = 'rgba(255,70,60,0.85)';
    g.lineWidth = 1.5;
    g.strokeRect(-MAP_HALF * k, -MAP_HALF * k, MAP_HALF * 2 * k, MAP_HALF * 2 * k);
    g.lineCap = 'butt';
    for (const a of AIRFIELDS) {
      const own = sides ? a.side ?? -1 : a.team;
      g.strokeStyle = own < 0 ? '#e8e8e8' : own === myTeam ? FRIEND : myTeam < 0 ? '#e8e8e8' : ENEMY;
      g.lineWidth = Math.max(2, a.width * k * 1.5);
      g.beginPath();
      g.moveTo(a.x * k, (a.z - a.length / 2) * k);
      g.lineTo(a.x * k, (a.z + a.length / 2) * k);
      g.stroke();
    }
    if (route) {
      // The sleigh's route (x, y, z samples): a dotted gold line from village to village.
      g.strokeStyle = 'rgba(255,208,74,0.95)';
      g.lineWidth = 1.6;
      g.setLineDash([4, 3]);
      g.beginPath();
      for (let i = 0; i < route.length; i += 15) { if (i) g.lineTo(route[i] * k, route[i + 2] * k); else g.moveTo(route[i] * k, route[i + 2] * k); }
      g.lineTo(route[route.length - 3] * k, route[route.length - 1] * k);
      g.stroke();
      g.setLineDash([]);
    }
    g.restore();
    g.lineWidth = 1.5;
  }

  /** The aircraft everyone is protecting: a gold star, kept on the rim when out of range. */
  vip(dx: number, dz: number): void {
    this.at(dx, dz, 6);
    const g = this.g, { x, y } = this.p;
    g.fillStyle = '#ffd04a'; g.strokeStyle = '#3a2a00'; g.lineWidth = 1;
    g.beginPath();
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, q = i % 2 ? 2.8 : 6.5; if (i) g.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q); else g.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q); }
    g.closePath();
    g.fill(); g.stroke();
  }

  private at(dx: number, dz: number, margin: number): boolean {
    mapPoint(dx, dz, this.heading, this.k, this.p);
    const out = clampToRim(this.p, MAP_R - margin);
    this.p.x += this.cx; this.p.y += this.cy;
    return out;
  }

  /**
   * A military site: camp = triangle, town = square, supply or industry = diamond, airbase = circle, radar and
   * outposts = small dot, defensive position = inverted triangle, harbour and ships = hull, headquarters = ringed star.
   */
  site(dx: number, dz: number, kind: SiteKind, tone: 'friend' | 'enemy' | 'neutral', alive: boolean): void {
    if (this.at(dx, dz, 5)) return;
    const g = this.g, { x, y } = this.p, r = kind === 'outpost' || kind === 'radar' ? 2.5 : kind === 'hq' ? 5.5 : 4.5;
    g.strokeStyle = g.fillStyle = !alive ? GONE : tone === 'friend' ? FRIEND : tone === 'enemy' ? ENEMY : NEUTRAL;
    g.lineWidth = 1.5;
    g.beginPath();
    if (kind === 'camp') { g.moveTo(x, y - r); g.lineTo(x + r, y + r * 0.8); g.lineTo(x - r, y + r * 0.8); g.closePath(); }
    else if (kind === 'town' || kind === 'village') g.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7);
    else if (kind === 'industry' || kind === 'supply') { g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath(); }
    else if (kind === 'defense') { g.moveTo(x, y + r); g.lineTo(x + r, y - r * 0.8); g.lineTo(x - r, y - r * 0.8); g.closePath(); }
    else if (kind === 'harbor' || kind === 'fleet') { g.moveTo(x - r, y - r * 0.5); g.lineTo(x + r, y - r * 0.5); g.lineTo(x + r * 0.55, y + r * 0.6); g.lineTo(x - r * 0.55, y + r * 0.6); g.closePath(); }
    else if (kind === 'hq') { for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, q = i % 2 ? r * 0.45 : r; if (i) g.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q); else g.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q); } g.closePath(); }
    else g.arc(x, y, r, 0, 7);
    if (alive && kind !== 'airbase') { g.globalAlpha = 0.35; g.fill(); g.globalAlpha = 1; }
    g.stroke();
    if (!alive) { g.beginPath(); g.moveTo(x - r, y - r); g.lineTo(x + r, y + r); g.moveTo(x + r, y - r); g.lineTo(x - r, y + r); g.stroke(); }
  }

  /** An airfield that will repair and re-arm the player: a green cross. */
  supply(dx: number, dz: number): void {
    this.at(dx, dz, 6);
    const g = this.g, { x, y } = this.p;
    g.strokeStyle = 'rgba(0,0,0,0.7)'; g.lineWidth = 4.5;
    g.beginPath(); g.moveTo(x - 5, y); g.lineTo(x + 5, y); g.moveTo(x, y - 5); g.lineTo(x, y + 5); g.stroke();
    g.strokeStyle = '#7dffa6'; g.lineWidth = 2.5;
    g.beginPath(); g.moveTo(x - 4, y); g.lineTo(x + 4, y); g.moveTo(x, y - 4); g.lineTo(x, y + 4); g.stroke();
    g.lineWidth = 1.5;
  }

  /** One standing structure of a nearby site. */
  ground(dx: number, dz: number, friend: boolean): void {
    if (this.at(dx, dz, 3)) return;
    this.g.fillStyle = friend ? FRIEND : NEUTRAL;
    this.g.fillRect(this.p.x - 1.2, this.p.y - 1.2, 2.4, 2.4);
  }

  /** A warship: a long hull lying along her heading (radians, 0 = north, growing to the west), bigger than any aircraft's arrow. */
  ship(dx: number, dz: number, heading: number, friend: boolean, selected: boolean): void {
    const out = this.at(dx, dz, 5), g = this.g, { x, y } = this.p;
    const d = mapPoint(-Math.sin(heading), -Math.cos(heading), this.heading, 1, DIR), n = Math.hypot(d.x, d.y) || 1, ux = d.x / n, uy = d.y / n, s = out ? 4 : 6.5;
    g.fillStyle = friend ? FRIEND : ENEMY; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.lineWidth = 1;
    g.globalAlpha = out ? 0.7 : 1;
    g.beginPath();
    g.moveTo(x + ux * s, y + uy * s);
    g.lineTo(x + ux * s * 0.35 - uy * s * 0.36, y + uy * s * 0.35 + ux * s * 0.36);
    g.lineTo(x - ux * s - uy * s * 0.36, y - uy * s + ux * s * 0.36);
    g.lineTo(x - ux * s + uy * s * 0.36, y - uy * s - ux * s * 0.36);
    g.lineTo(x + ux * s * 0.35 + uy * s * 0.36, y + uy * s * 0.35 - ux * s * 0.36);
    g.closePath();
    g.fill(); g.stroke();
    g.globalAlpha = 1; g.lineWidth = 1.5;
    if (selected) { g.strokeStyle = '#ffe14d'; g.beginPath(); g.arc(x, y, 9, 0, 7); g.stroke(); }
  }

  /** A naval base: an anchor, in the colour of the side that holds it. */
  naval(dx: number, dz: number, friend: boolean): void {
    if (this.at(dx, dz, 6)) return;
    const g = this.g, { x, y } = this.p;
    for (const [w, c] of [[3.6, 'rgba(0,0,0,0.7)'], [1.6, friend ? FRIEND : ENEMY]] as [number, string][]) {
      g.strokeStyle = c; g.lineWidth = w;
      g.beginPath();
      g.moveTo(x, y - 4.5); g.lineTo(x, y + 4.5);
      g.moveTo(x - 2.5, y - 2.4); g.lineTo(x + 2.5, y - 2.4);
      g.moveTo(x - 4, y + 1.6); g.quadraticCurveTo(x, y + 7.4, x + 4, y + 1.6);
      g.stroke();
    }
    g.lineWidth = 1.5;
  }

  /** An aircraft, drawn as an arrowhead along its direction of flight (fx, fz); kept on the rim when out of range. */
  plane(dx: number, dz: number, fx: number, fz: number, friend: boolean, selected: boolean): void {
    const out = this.at(dx, dz, 4), g = this.g, { x, y } = this.p;
    const d = mapPoint(fx, fz, this.heading, 1, DIR), n = Math.hypot(d.x, d.y) || 1, ux = d.x / n, uy = d.y / n, s = out ? 3.2 : 4.6;
    g.fillStyle = friend ? FRIEND : ENEMY;
    g.globalAlpha = out ? 0.7 : 1;
    g.beginPath();
    g.moveTo(x + ux * s, y + uy * s);
    g.lineTo(x - ux * s * 0.8 - uy * s * 0.75, y - uy * s * 0.8 + ux * s * 0.75);
    g.lineTo(x - ux * s * 0.8 + uy * s * 0.75, y - uy * s * 0.8 - ux * s * 0.75);
    g.closePath();
    g.fill();
    g.globalAlpha = 1;
    if (selected) { g.strokeStyle = '#ffe14d'; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y, 7, 0, 7); g.stroke(); }
  }

  missile(dx: number, dz: number): void {
    if (this.at(dx, dz, 2)) return;
    this.g.fillStyle = '#ffffff';
    this.g.fillRect(this.p.x - 1.2, this.p.y - 1.2, 2.4, 2.4);
  }

  /** Rim, north marker, the player's own arrow and the zoom read-out. */
  end(zoom: number): void {
    const g = this.g, cx = this.cx, cy = this.cy;
    g.strokeStyle = 'rgba(168,255,184,0.65)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(cx, cy, MAP_R, 0, 7);
    g.stroke();
    // North is world -z.
    mapPoint(0, -1, this.heading, MAP_R - 8, this.p);
    g.font = '700 10px ui-monospace, Menlo, Consolas, monospace';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillText('N', cx + this.p.x + 1, cy + this.p.y + 1);
    g.fillStyle = '#ffffff';
    g.fillText('N', cx + this.p.x, cy + this.p.y);
    g.fillStyle = '#ffffff'; g.strokeStyle = 'rgba(0,0,0,0.7)'; g.lineWidth = 1;
    g.beginPath();
    g.moveTo(cx, cy - 7); g.lineTo(cx + 4.5, cy + 5); g.lineTo(cx, cy + 2.5); g.lineTo(cx - 4.5, cy + 5); g.closePath();
    g.fill(); g.stroke();
    const km = MAP_ZOOMS[validZoom(zoom)] / 1000;
    g.textAlign = 'right';
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillText(`${km}km`, cx + MAP_R + 1, cy + MAP_R - 3);
    g.fillStyle = '#cfe9d6';
    g.fillText(`${km}km`, cx + MAP_R, cy + MAP_R - 4);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.lineWidth = 2;
  }
}
const DIR = { x: 0, y: 0 };
