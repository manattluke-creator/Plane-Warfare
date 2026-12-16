/**
 * In-game HUD. Fast-changing elements (reticle, target markers, radar) are drawn on one 2D canvas;
 * readouts are plain DOM nodes refreshed ten times a second. All player-supplied text goes through
 * textContent, never innerHTML.
 */
import { Vector3, type PerspectiveCamera } from 'three';
import { AIRCRAFT } from '../../shared/aircraft.ts';
import { ISLANDS, MAP_HALF } from '../../shared/map.ts';
import { RF_DRONE, RF_OFFLINE, type MatchInfo, type RosterRow } from '../../shared/protocol.ts';

export interface HudStatus {
  alive: boolean;
  speed: number; alt: number; throttle: number; brake: boolean;
  hp: number; maxHp: number;
  ammo: number; reload: number;
  /** Per-pylon cooldown fraction (0 = ready). */
  pylons: number[];
  shield: boolean;
  /** Seconds left to return to the combat area, or -1. */
  oobLeft: number;
  respawnIn: number;
  missileWarn: boolean; stall: boolean; pullUp: boolean;
  scoreLine: string; timer: string; note: string;
  /** Missiles left this life; bombs ready, capacity, and progress (0..1 remaining) of the bomb being re-armed. */
  missiles: number; bombs: number; bombMax: number; bombRegen: number;
  /** One-line description of the selected target, or ''. */
  target: string;
  /** Key reminder shown along the bottom, or ''. */
  help: string;
  /** Coins earned this match; -1 hides the readout (Practice Mode). */
  coins: number;
}

const ENEMY = '#ff5a4d', FRIEND = '#5ac8ff', HUDC = '#a8ffb8';
const RADAR_R = 62, RADAR_RANGE = 3200;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement, text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  parent.appendChild(e);
  return e;
};

export class Hud {
  private root: HTMLElement;
  private camera: PerspectiveCamera;
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private w = 0; private h = 0;
  private v = new Vector3();
  private sx = 0; private sy = 0;
  private hitT = 0; private hurtT = 0; private statusT = 0;
  private centerUntil = 0;
  private score: HTMLElement; private timer: HTMLElement; private note: HTMLElement;
  private feedEl: HTMLElement; private centerEl: HTMLElement; private centerSub: HTMLElement; private warn: HTMLElement;
  private spd: HTMLElement; private alt: HTMLElement; private thr: HTMLElement; private thrBar: HTMLElement;
  private hp: HTMLElement; private hpBar: HTMLElement; private ammo: HTMLElement; private msl: HTMLElement;
  private board: HTMLElement; private hint: HTMLElement;
  private bmb: HTMLElement; private coinEl: HTMLElement; private coinRow: HTMLElement; private targetEl: HTMLElement; private help: HTMLElement; private toasts: HTMLElement;
  private radarHeading = 0;

  constructor(root: HTMLElement, camera: PerspectiveCamera) {
    this.root = root;
    this.camera = camera;
    this.canvas = el('canvas', 'hud-canvas', root);
    this.g = this.canvas.getContext('2d')!;
    const top = el('div', 'hud-top', root);
    this.score = el('div', 'hud-score', top);
    this.timer = el('div', 'hud-timer', top);
    this.note = el('div', 'hud-note', top);
    this.feedEl = el('div', 'hud-feed', root);
    const center = el('div', 'hud-center', root);
    this.centerEl = el('div', 'hud-center-main', center);
    this.centerSub = el('div', 'hud-center-sub', center);
    this.warn = el('div', 'hud-warn', root);
    const left = el('div', 'hud-panel hud-left', root);
    this.spd = this.row(left, 'SPD', 'km/h');
    this.alt = this.row(left, 'ALT', 'm');
    this.thr = this.row(left, 'THR', '%');
    this.thrBar = el('div', 'hud-fill', el('div', 'hud-bar', left));
    const right = el('div', 'hud-panel hud-right', root);
    this.hp = this.row(right, 'HULL', '');
    this.hpBar = el('div', 'hud-fill', el('div', 'hud-bar', right));
    this.ammo = this.row(right, 'GUN', '');
    this.msl = this.row(right, 'MSL', '');
    this.bmb = this.row(right, 'BOMB', '');
    this.coinEl = this.row(right, 'COINS', '');
    this.coinRow = this.coinEl.parentElement!;
    this.targetEl = el('div', 'hud-target', root);
    this.toasts = el('div', 'hud-toasts', root);
    this.help = el('div', 'hud-help', root);
    this.board = el('div', 'hud-board', root);
    this.board.hidden = true;
    this.hint = el('div', 'hud-hint', root, 'Click to take control');
    this.resize();
  }

  private row(parent: HTMLElement, label: string, unit: string): HTMLElement {
    const r = el('div', 'hud-row', parent);
    el('span', 'hud-label', r, label);
    const value = el('span', 'hud-value', r, '–');
    if (unit) el('span', 'hud-unit', r, unit);
    return value;
  }

  show(v: boolean): void {
    this.root.hidden = !v;
    if (!v) { this.feedEl.replaceChildren(); this.toasts.replaceChildren(); this.board.hidden = true; this.centerUntil = 0; this.centerEl.textContent = ''; this.centerSub.textContent = ''; }
  }

  resize(): void {
    this.w = this.canvas.width = window.innerWidth;
    this.h = this.canvas.height = window.innerHeight;
  }

  setHint(text: string): void {
    this.hint.textContent = text;
    this.hint.hidden = !text;
  }

  // ---- canvas layer -----------------------------------------------------------------------

  /** Projects a world point to screen pixels; false when it is behind the camera. */
  private project(p: Vector3): boolean {
    const v = this.v.copy(p).applyMatrix4(this.camera.matrixWorldInverse);
    const behind = v.z > 0;
    if (!behind) {
      v.applyMatrix4(this.camera.projectionMatrix);
      this.sx = (v.x * 0.5 + 0.5) * this.w;
      this.sy = (-v.y * 0.5 + 0.5) * this.h;
    } else {
      // Keep a usable direction for edge arrows.
      this.sx = this.w / 2 + v.x * 1e4;
      this.sy = this.h / 2 - v.y * 1e4;
    }
    return !behind;
  }

  begin(): void {
    const g = this.g;
    g.clearRect(0, 0, this.w, this.h);
    g.lineWidth = 2;
    g.font = '12px ui-monospace, Menlo, monospace';
    g.textAlign = 'center';
  }

  /** Where the guns are pointing. */
  crosshair(p: Vector3, assist = false): void {
    if (!this.project(p)) return;
    const g = this.g, x = this.sx, y = this.sy;
    g.strokeStyle = assist ? '#4dff7a' : HUDC;
    g.beginPath();
    g.arc(x, y, 3, 0, 7);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { g.moveTo(x + dx * 9, y + dy * 9); g.lineTo(x + dx * 20, y + dy * 20); }
    g.stroke();
  }

  /** Where mouse-aim is steering towards. */
  aimRing(p: Vector3): void {
    if (!this.project(p)) return;
    const g = this.g;
    g.strokeStyle = 'rgba(255,255,255,0.85)';
    g.beginPath();
    g.arc(this.sx, this.sy, 13, 0, 7);
    g.stroke();
  }

  /** Text with a dark outline so it stays readable over sky, sea and terrain. */
  private label(text: string, x: number, y: number, color: string, bold = false): void {
    const g = this.g;
    g.font = `${bold ? 'bold 13px' : '12px'} ui-monospace, Menlo, monospace`;
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(0,0,0,0.65)';
    g.strokeText(text, x, y);
    g.fillStyle = color;
    g.fillText(text, x, y);
    g.lineWidth = 2;
    g.font = '12px ui-monospace, Menlo, monospace';
  }

  /** Health bar centred on x: dark backing, coloured fill, thin outline. */
  private bar(x: number, y: number, w: number, h: number, frac: number, color: string): void {
    const g = this.g;
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillRect(x - w / 2 - 1, y - 1, w + 2, h + 2);
    g.fillStyle = frac > 0.5 ? color : frac > 0.25 ? '#ffb347' : '#ff4d3d';
    g.fillRect(x - w / 2, y, w * Math.max(0, Math.min(1, frac)), h);
  }

  /** Target bracket with name and range; `lock` 0..1 draws the missile lock closing in (-1 = none). */
  marker(p: Vector3, name: string, dist: number, friend: boolean, lock: number, hp: number, selected = false): void {
    const g = this.g;
    const front = this.project(p);
    const color = friend ? FRIEND : ENEMY;
    const m = 36;
    if (!front || this.sx < m || this.sx > this.w - m || this.sy < m || this.sy > this.h - m) {
      if (friend || dist > 2600) return;
      // Off-screen enemy: arrow on a ring around the centre of the view (larger for the selected one).
      const ang = Math.atan2(this.sy - this.h / 2, this.sx - this.w / 2);
      const r = Math.min(this.w, this.h) * 0.42, k = selected ? 1.5 : 1;
      const x = this.w / 2 + Math.cos(ang) * r, y = this.h / 2 + Math.sin(ang) * r;
      g.fillStyle = selected ? '#ffffff' : color;
      g.beginPath();
      g.moveTo(x + Math.cos(ang) * 12 * k, y + Math.sin(ang) * 12 * k);
      g.lineTo(x + Math.cos(ang + 2.5) * 10 * k, y + Math.sin(ang + 2.5) * 10 * k);
      g.lineTo(x + Math.cos(ang - 2.5) * 10 * k, y + Math.sin(ang - 2.5) * 10 * k);
      g.fill();
      return;
    }
    const x = this.sx, y = this.sy;
    const s = Math.max(9, Math.min(34, 5500 / Math.max(dist, 60)));
    g.strokeStyle = color;
    g.lineWidth = selected ? 3 : 2;
    g.beginPath();
    if (friend) g.arc(x, y, s * 0.7, 0, 7);
    else g.rect(x - s, y - s, s * 2, s * 2);
    g.stroke();
    g.lineWidth = 2;
    if (dist < 3500) {
      const range = dist < 1000 ? `${Math.round(dist)}m` : `${(dist / 1000).toFixed(1)}km`;
      this.label(`${selected ? '▶ ' : ''}${name}  ${range}`, x, y - s - (selected ? 15 : 8), selected ? '#ffffff' : color, selected || dist < 1200);
      // Half as wide and tall again as the original bar, and never narrower than 36 px.
      if (!friend) this.bar(x, y + s + 5, Math.max(36, s * 3), 5, hp, color);
    }
    if (lock >= 0) {
      const r = s + 6 + (1 - lock) * 26;
      g.strokeStyle = lock >= 1 ? '#ff2d2d' : '#ffd84d';
      g.beginPath();
      g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath();
      g.stroke();
      if (lock >= 1) this.label('LOCK', x, y + r + 16, '#ff2d2d', true);
    }
  }

  /** Extra corner brackets on the target the pilot has selected. */
  selected(p: Vector3, dist: number): void {
    if (!this.project(p)) return;
    const g = this.g, x = this.sx, y = this.sy, s = Math.max(9, Math.min(34, 5500 / Math.max(dist, 60))) + 9, c = 7;
    g.strokeStyle = '#ffffff';
    g.beginPath();
    for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      g.moveTo(x + dx * s, y + dy * (s - c)); g.lineTo(x + dx * s, y + dy * s); g.lineTo(x + dx * (s - c), y + dy * s);
    }
    g.stroke();
  }

  /** Ground target diamond; `frac` is its remaining health, `label` is drawn when given. */
  groundMarker(p: Vector3, label: string, frac: number, friend: boolean): void {
    if (!this.project(p) || this.sx < 20 || this.sx > this.w - 20 || this.sy < 20 || this.sy > this.h - 20) return;
    const g = this.g, x = this.sx, y = this.sy, r = label ? 9 : 6, color = friend ? FRIEND : '#ffb347';
    g.strokeStyle = color;
    g.beginPath();
    g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath();
    g.stroke();
    if (label) this.label(label, x, y - r - 6, color);
    if (!friend && (label || frac < 1)) this.bar(x, y + r + 4, label ? 44 : 30, 5, frac, color);
  }

  /** A whole military site seen from a distance: name, what is left of it, and how far away. */
  siteMarker(p: Vector3, name: string, frac: number, dist: number, friend: boolean): void {
    if (!this.project(p) || this.sx < 60 || this.sx > this.w - 60 || this.sy < 40 || this.sy > this.h - 40) return;
    const g = this.g, x = this.sx, y = this.sy, color = friend ? FRIEND : frac > 0 ? '#ffb347' : '#9aa4ad';
    g.strokeStyle = color;
    g.beginPath();
    g.moveTo(x - 7, y + 6); g.lineTo(x - 7, y - 8); g.lineTo(x + 6, y - 4); g.lineTo(x - 7, y);
    g.stroke();
    this.label(`${name}  ${(dist / 1000).toFixed(1)}km`, x, y - 14, color);
    if (!friend) { this.bar(x, y + 11, 54, 5, frac, color); this.label(frac > 0 ? `${Math.round(frac * 100)}%` : 'DESTROYED', x, y + 30, color); }
  }

  /** Pixels per radian at the centre of the view, for drawing things of a given angular size. */
  focal(): number { return this.h / 2 / Math.tan((this.camera.fov * Math.PI) / 360); }

  /**
   * The predicted-aim box: fire with the crosshair inside it and the rounds are guided onto the target.
   * state 0 = out of range (plain lead pip), 1 = ready, 2 = crosshair inside, 3 = blocked by terrain.
   */
  aimBox(p: Vector3, half: number, state: number): void {
    if (!this.project(p)) return;
    const g = this.g, x = this.sx, y = this.sy;
    if (state === 0) {
      g.strokeStyle = '#ffd84d';
      g.beginPath(); g.arc(x, y, 7, 0, 7); g.moveTo(x - 2, y); g.lineTo(x + 2, y); g.stroke();
      return;
    }
    const s = Math.max(14, Math.tan(half) * this.focal()), on = state === 2, color = state === 3 ? '#9aa4ad' : on ? '#4dff7a' : '#2fd35f';
    if (on) { g.fillStyle = 'rgba(77,255,122,0.16)'; g.fillRect(x - s, y - s, s * 2, s * 2); }
    g.strokeStyle = 'rgba(0,0,0,0.55)';
    g.lineWidth = on ? 6 : 4;
    g.strokeRect(x - s, y - s, s * 2, s * 2);
    g.strokeStyle = color;
    g.lineWidth = on ? 3.5 : 2;
    g.strokeRect(x - s, y - s, s * 2, s * 2);
    g.beginPath(); g.moveTo(x - 5, y); g.lineTo(x + 5, y); g.moveTo(x, y - 5); g.lineTo(x, y + 5); g.stroke();
    g.lineWidth = 2;
    this.label(state === 3 ? 'BLOCKED' : on ? 'AIM ASSIST · FIRE' : 'AIM HERE', x, y + s + 15, color, on);
  }

  /** Where a bomb released now would land. */
  impact(p: Vector3): void {
    if (!this.project(p)) return;
    const g = this.g, x = this.sx, y = this.sy;
    g.strokeStyle = '#ff8a3d';
    g.beginPath();
    g.arc(x, y, 11, 0, 7);
    g.moveTo(x - 17, y); g.lineTo(x - 5, y); g.moveTo(x + 5, y); g.lineTo(x + 17, y);
    g.moveTo(x, y - 17); g.lineTo(x, y - 5); g.moveTo(x, y + 5); g.lineTo(x, y + 17);
    g.stroke();
  }

  /** Aim here to hit a moving target with guns. */
  leadPip(p: Vector3): void {
    if (!this.project(p)) return;
    const g = this.g;
    g.strokeStyle = '#ffd84d';
    g.beginPath();
    g.arc(this.sx, this.sy, 7, 0, 7);
    g.moveTo(this.sx - 2, this.sy); g.lineTo(this.sx + 2, this.sy);
    g.stroke();
  }

  radarBegin(x: number, z: number, heading: number): void {
    const g = this.g;
    const cx = 16 + RADAR_R, cy = 16 + RADAR_R;
    this.radarHeading = heading;
    g.save();
    g.beginPath();
    g.arc(cx, cy, RADAR_R, 0, 7);
    g.fillStyle = 'rgba(6,20,30,0.55)';
    g.fill();
    g.clip();
    const k = RADAR_R / RADAR_RANGE;
    g.translate(cx, cy);
    g.rotate(heading);
    g.translate(-x * k, -z * k);
    g.fillStyle = 'rgba(120,170,110,0.45)';
    for (const is of ISLANDS) { g.beginPath(); g.arc(is.x * k, is.z * k, is.r * k, 0, 7); g.fill(); }
    g.strokeStyle = 'rgba(255,70,60,0.8)';
    g.lineWidth = 1.5;
    g.strokeRect(-MAP_HALF * k, -MAP_HALF * k, MAP_HALF * 2 * k, MAP_HALF * 2 * k);
    g.restore();
    g.strokeStyle = 'rgba(168,255,184,0.6)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(cx, cy, RADAR_R, 0, 7);
    g.moveTo(cx, cy - 6); g.lineTo(cx + 4, cy + 5); g.lineTo(cx - 4, cy + 5); g.closePath();
    g.stroke();
    g.lineWidth = 2;
  }

  /** dx, dz = world offset from the player. */
  radarBlip(dx: number, dz: number, friend: boolean, missile = false): void {
    const k = RADAR_R / RADAR_RANGE;
    const c = Math.cos(this.radarHeading), s = Math.sin(this.radarHeading);
    let x = (dx * c - dz * s) * k, y = (dx * s + dz * c) * k;
    const d = Math.hypot(x, y);
    if (d > RADAR_R - 3) { if (missile) return; x *= (RADAR_R - 3) / d; y *= (RADAR_R - 3) / d; }
    const g = this.g;
    g.fillStyle = missile ? '#ffffff' : friend ? FRIEND : ENEMY;
    g.fillRect(16 + RADAR_R + x - (missile ? 1 : 2.5), 16 + RADAR_R + y - (missile ? 1 : 2.5), missile ? 2 : 5, missile ? 2 : 5);
  }

  /** A military site on the radar: a larger hollow square, struck through once destroyed. */
  radarSite(dx: number, dz: number, friend: boolean, alive: boolean): void {
    const k = RADAR_R / RADAR_RANGE;
    const c = Math.cos(this.radarHeading), s = Math.sin(this.radarHeading);
    const x = 16 + RADAR_R + (dx * c - dz * s) * k, y = 16 + RADAR_R + (dx * s + dz * c) * k;
    if (Math.hypot(x - 16 - RADAR_R, y - 16 - RADAR_R) > RADAR_R - 6) return;
    const g = this.g;
    g.strokeStyle = !alive ? 'rgba(160,170,180,0.7)' : friend ? FRIEND : '#ffb347';
    g.lineWidth = 1.5;
    g.strokeRect(x - 4, y - 4, 8, 8);
    if (!alive) { g.beginPath(); g.moveTo(x - 4, y - 4); g.lineTo(x + 4, y + 4); g.stroke(); }
    g.lineWidth = 2;
  }

  /** Ground target on the radar (hollow square). */
  radarGround(dx: number, dz: number, friend: boolean): void {
    const k = RADAR_R / RADAR_RANGE;
    const c = Math.cos(this.radarHeading), s = Math.sin(this.radarHeading);
    const x = (dx * c - dz * s) * k, y = (dx * s + dz * c) * k;
    if (Math.hypot(x, y) > RADAR_R - 4) return;
    const g = this.g;
    g.strokeStyle = friend ? FRIEND : '#ffb347';
    g.lineWidth = 1;
    g.strokeRect(16 + RADAR_R + x - 2, 16 + RADAR_R + y - 2, 4, 4);
    g.lineWidth = 2;
  }

  end(dt: number): void {
    const g = this.g;
    if (this.hitT > 0) {
      this.hitT -= dt;
      const x = this.w / 2, y = this.h / 2;
      g.strokeStyle = '#ffffff';
      g.beginPath();
      for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) { g.moveTo(x + dx * 8, y + dy * 8); g.lineTo(x + dx * 16, y + dy * 16); }
      g.stroke();
    }
    if (this.hurtT > 0) {
      this.hurtT -= dt;
      g.fillStyle = `rgba(255,30,20,${Math.min(0.35, this.hurtT * 0.7)})`;
      const t = 26;
      g.fillRect(0, 0, this.w, t); g.fillRect(0, this.h - t, this.w, t); g.fillRect(0, t, t, this.h - t * 2); g.fillRect(this.w - t, t, t, this.h - t * 2);
    }
    if (this.centerUntil && performance.now() > this.centerUntil) { this.centerUntil = 0; this.centerEl.textContent = ''; this.centerSub.textContent = ''; }
  }

  // ---- events and readouts ----------------------------------------------------------------

  hitMarker(): void { this.hitT = 0.18; }
  hurt(): void { this.hurtT = 0.5; }

  center(text: string, sub = '', ms = 2500): void {
    this.centerEl.textContent = text;
    this.centerSub.textContent = sub;
    this.centerUntil = ms > 0 ? performance.now() + ms : 0;
  }

  /** Kill feed line: coloured killer, weapon word, coloured victim. */
  feed(killer: string, killerFriend: boolean, verb: string, victim: string, victimFriend: boolean, extra = ''): void {
    const line = el('div', 'hud-feed-line', this.feedEl);
    if (killer) el('span', killerFriend ? 'friend' : 'enemy', line, killer);
    el('span', 'verb', line, ` ${verb} `);
    el('span', victimFriend ? 'friend' : 'enemy', line, victim);
    if (extra) el('span', 'verb', line, ` ${extra}`);
    while (this.feedEl.childElementCount > 5) this.feedEl.firstElementChild!.remove();
    setTimeout(() => line.remove(), 6500);
  }

  /** Brief "+50 coins" notice. */
  coin(n: number, why: string): void {
    const line = el('div', 'hud-toast', this.toasts, `+${n} coins`);
    el('span', '', line, `  ${why}`);
    while (this.toasts.childElementCount > 4) this.toasts.firstElementChild!.remove();
    setTimeout(() => line.remove(), 3200);
  }

  status(s: HudStatus, dt: number): void {
    if ((this.statusT -= dt) > 0) return;
    this.statusT = 0.1;
    this.score.textContent = s.scoreLine;
    this.timer.textContent = s.timer;
    this.note.textContent = s.note;
    this.spd.textContent = String(Math.round(s.speed * 3.6));
    this.alt.textContent = String(Math.max(0, Math.round(s.alt)));
    this.thr.textContent = s.brake ? 'BRK' : String(Math.round(s.throttle * 100));
    this.thrBar.style.width = `${Math.round(s.throttle * 100)}%`;
    this.thrBar.classList.toggle('warn', s.brake);
    const frac = s.maxHp > 0 ? s.hp / s.maxHp : 0;
    this.hp.textContent = s.alive ? String(Math.ceil(s.hp)) : '0';
    this.hpBar.style.width = `${Math.round(frac * 100)}%`;
    this.hpBar.classList.toggle('warn', frac < 0.35);
    this.ammo.textContent = s.reload > 0 ? `RELOAD ${Math.round((1 - s.reload) * 100)}%` : String(s.ammo);
    this.msl.textContent = s.missiles > 0 ? `${s.pylons.map((c) => (c <= 0 ? '▲' : '△')).join('')} ×${s.missiles}` : 'EMPTY';
    this.bmb.textContent = s.bombMax > 0 ? `${'●'.repeat(s.bombs)}${'○'.repeat(Math.max(0, s.bombMax - s.bombs))}${s.bombRegen > 0 ? ` ${Math.round((1 - s.bombRegen) * 100)}%` : ''}` : '–';
    this.coinRow.hidden = s.coins < 0;
    this.coinEl.textContent = `+${s.coins}`;
    this.targetEl.textContent = s.target;
    this.targetEl.hidden = !s.target;
    this.help.textContent = s.help;
    this.help.hidden = !s.help;
    let warn = '';
    if (!s.alive) warn = s.respawnIn > 0 ? `RESPAWN IN ${Math.ceil(s.respawnIn)}` : '';
    else if (s.oobLeft >= 0) warn = `RETURN TO COMBAT AREA  ${Math.ceil(s.oobLeft)}`;
    else if (s.missileWarn) warn = 'MISSILE INCOMING';
    else if (s.pullUp) warn = 'PULL UP';
    else if (s.stall) warn = 'STALL';
    else if (s.shield) warn = 'SPAWN SHIELD';
    this.warn.textContent = warn;
    this.warn.classList.toggle('soft', warn === 'SPAWN SHIELD' || warn.startsWith('RESPAWN'));
  }

  /** Scoreboard / results table. `title` is shown above it (for example the match result). */
  scoreboard(visible: boolean, rows: RosterRow[], match: MatchInfo | null, myId: number, title = '', footer = ''): void {
    this.board.hidden = !visible;
    if (!visible) return;
    this.board.replaceChildren();
    if (title) el('div', 'hud-board-title', this.board, title);
    if (match) {
      const mode = match.mode === 'tdm' ? 'Team Deathmatch' : match.mode === 'ffa' ? 'Free-for-All' : 'Practice';
      el('div', 'hud-board-sub', this.board, `${match.name} · ${mode}${match.code && match.mode !== 'practice' ? ` · Code ${match.code}` : ''}`);
    }
    const teams = match?.mode === 'tdm' ? [0, 1] : [-2];
    for (const team of teams) {
      const list = rows.filter((r) => team === -2 || r[2] === team).sort((a, b) => b[7] - a[7] || b[4] - a[4]);
      if (team >= 0) el('div', `hud-board-team t${team}`, this.board, `${team === 0 ? 'RED TEAM' : 'BLUE TEAM'}  ${match?.teamScores[team] ?? 0}`);
      const table = el('table', 'hud-table', this.board);
      const head = el('tr', '', table);
      for (const h of ['Pilot', 'Aircraft', 'Score', 'K', 'D', 'A', 'Ping']) el('th', '', head, h);
      for (const r of list) {
        const tr = el('tr', r[0] === myId ? 'me' : '', table);
        el('td', '', tr, r[1] + (r[9] & RF_OFFLINE ? ' (reconnecting)' : ''));
        el('td', '', tr, AIRCRAFT[r[3]]?.name ?? '');
        for (const n of [r[7], r[4], r[5], r[6]]) el('td', '', tr, String(n));
        el('td', '', tr, r[9] & RF_DRONE ? 'AI' : String(r[8]));
      }
    }
    if (footer) el('div', 'hud-board-foot', this.board, footer);
  }
}
