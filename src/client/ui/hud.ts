/**
 * In-game HUD. Fast-changing elements (reticle, target markers, radar) are drawn on one 2D canvas;
 * readouts are plain DOM nodes refreshed ten times a second. All player-supplied text goes through
 * textContent, never innerHTML.
 */
import { Vector3, type PerspectiveCamera } from 'three';
import { AIRCRAFT } from '../../shared/aircraft.ts';
import { MAP_INFO } from '../../shared/map.ts';
import { Minimap } from './minimap.ts';
import { streakRank } from '../../shared/weapons.ts';
import { RF_DRONE, RF_OFFLINE, type MatchInfo, type RosterRow, MODE_NAME, isTeamMode } from '../../shared/protocol.ts';
import { tagged } from '../../shared/social.ts';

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
  /** Hull damage stage (0 to 3), for the critical-damage warning. */
  damage: number;
  scoreLine: string; timer: string; note: string;
  /** Ground War: each side's remaining strength in percent, whether its headquarters can be attacked, and the pilot's own side. */
  gw: { s: [number, number]; open: [boolean, boolean]; mine: number } | null;
  /** Missiles left this life; bombs ready, capacity, and progress (0..1 remaining) of the bomb being re-armed. */
  missiles: number; bombs: number; bombMax: number; bombRegen: number;
  /** Flares left, release cooldown remaining (0..1) and the key that releases one. */
  flares: number; flareCd: number; flareKey: string;
  /** Afterburner: burn left 0..1 (-1 = this aircraft has none), cool-down left 0..1 and its key. */
  boost: number; boostCd: number; boostKey: string;
  /** Airfield resupply: message ('' hides the panel), overall progress 0..1 (-1 = no bar) and whether it is under way. */
  supplyLine: string; supplyFrac: number; supplyOn: boolean;
  /** While waiting to respawn: who is being watched ('' = nobody) and the key reminder under it. */
  spec: string; specKeys: string;
  /** One-line description of the selected target, or ''. */
  target: string;
  /** Key reminder shown along the bottom, or ''. */
  help: string;
  /** Coins earned this match; -1 hides the readout (Practice Mode). */
  coins: number;
  /** Kills in a row this life; shown from 2 upward. */
  streak: number;
}

const ENEMY = '#ff5a4d', FRIEND = '#5ac8ff', HUDC = '#a8ffb8';
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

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
  private gwEl: HTMLElement; private gwFill: HTMLElement[] = []; private gwText: HTMLElement[] = []; private gwKey = '';
  private voteEl: HTMLElement; private voteKey = '';
  /** Called with a map index when the pilot votes on the results screen. */
  onVote: ((map: number) => void) | null = null;
  private feedEl: HTMLElement; private centerEl: HTMLElement; private centerSub: HTMLElement; private warn: HTMLElement;
  private spd: HTMLElement; private alt: HTMLElement; private thr: HTMLElement; private thrBar: HTMLElement;
  private hp: HTMLElement; private hpBar: HTMLElement; private ammo: HTMLElement; private msl: HTMLElement;
  private board: HTMLElement; private hint: HTMLElement;
  private burn: HTMLElement; private burnRow: HTMLElement;
  private bmb: HTMLElement; private flr: HTMLElement; private coinEl: HTMLElement; private coinRow: HTMLElement; private streakEl: HTMLElement; private streakRow: HTMLElement; private targetEl: HTMLElement; private help: HTMLElement; private specEl: HTMLElement; private specText: HTMLElement; private specKeys: HTMLElement; private supplyEl: HTMLElement; private supplyText: HTMLElement; private supplyBar: HTMLElement; private toasts: HTMLElement;
  readonly map: Minimap;

  constructor(root: HTMLElement, camera: PerspectiveCamera) {
    this.root = root;
    this.camera = camera;
    this.canvas = el('canvas', 'hud-canvas', root);
    this.g = this.canvas.getContext('2d')!;
    this.map = new Minimap(this.g);
    const top = el('div', 'hud-top', root);
    this.score = el('div', 'hud-score', top);
    this.gwEl = el('div', 'hud-gw', top);
    this.gwEl.hidden = true;
    for (const t of [0, 1]) { const bar = el('div', `hud-gw-bar t${t}`, this.gwEl); this.gwFill.push(el('i', '', bar)); this.gwText.push(el('b', '', bar)); }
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
    this.burn = this.row(left, 'BURN', '');
    this.burnRow = this.burn.parentElement!;
    const right = el('div', 'hud-panel hud-right', root);
    this.hp = this.row(right, 'HULL', '');
    this.hpBar = el('div', 'hud-fill', el('div', 'hud-bar', right));
    this.ammo = this.row(right, 'GUN', '');
    this.msl = this.row(right, 'MSL', '');
    this.bmb = this.row(right, 'BOMB', '');
    this.flr = this.row(right, 'FLARE', '');
    this.coinEl = this.row(right, 'COINS', '');
    this.coinRow = this.coinEl.parentElement!;
    this.streakEl = this.row(right, 'STREAK', '');
    this.streakRow = this.streakEl.parentElement!;
    this.streakRow.classList.add('hud-streak');
    this.targetEl = el('div', 'hud-target', root);
    this.toasts = el('div', 'hud-toasts', root);
    this.specEl = el('div', 'hud-spec', root);
    el('div', 'hud-spec-tag', this.specEl, 'SPECTATING');
    this.specText = el('div', 'hud-spec-main', this.specEl);
    this.specKeys = el('div', 'hud-spec-keys', this.specEl);
    this.specEl.hidden = true;
    this.supplyEl = el('div', 'hud-supply', root);
    this.supplyText = el('div', '', this.supplyEl);
    this.supplyBar = el('div', 'hud-fill', el('div', 'hud-bar', this.supplyEl));
    this.supplyEl.hidden = true;
    this.help = el('div', 'hud-help', root);
    this.board = el('div', 'hud-board', root);
    this.voteEl = el('div', 'hud-vote', root);
    this.voteEl.hidden = true;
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
  siteMarker(p: Vector3, name: string, frac: number, dist: number, friend: boolean, note = ''): void {
    if (!this.project(p) || this.sx < 60 || this.sx > this.w - 60 || this.sy < 40 || this.sy > this.h - 40) return;
    const g = this.g, x = this.sx, y = this.sy, color = friend ? FRIEND : frac > 0 ? '#ffb347' : '#9aa4ad';
    g.strokeStyle = color;
    g.beginPath();
    g.moveTo(x - 7, y + 6); g.lineTo(x - 7, y - 8); g.lineTo(x + 6, y - 4); g.lineTo(x - 7, y);
    g.stroke();
    this.label(`${name}  ${(dist / 1000).toFixed(1)}km`, x, y - 14, color);
    if (!friend) { this.bar(x, y + 11, 54, 5, frac, color); this.label(frac > 0 ? `${Math.round(frac * 100)}%${note ? ` · ${note}` : ''}` : 'DESTROYED', x, y + 30, color); }
    else if (note) this.label(note, x, y + 14, color);
  }

  /**
   * The vote for the next map, on the results screen: one button per map with its votes so far. The
   * number keys vote too, so no pointer is needed. Pass null to take it away.
   */
  votePanel(maps: { id: number; name: string; votes: number }[] | null, mine: number, secs = 0): void {
    const key = maps ? `${maps.map((m) => `${m.id}:${m.votes}`)}|${mine}|${secs}` : '';
    if (key === this.voteKey) return;
    this.voteKey = key;
    this.voteEl.hidden = !maps;
    this.voteEl.replaceChildren();
    if (!maps) return;
    el('div', 'hud-vote-title', this.voteEl, `VOTE FOR THE NEXT MAP · ${secs}s`);
    maps.forEach((m, i) => {
      const b = el('button', `hud-vote-map m${m.id}${m.id === mine ? ' on' : ''}`, this.voteEl) as HTMLButtonElement;
      el('i', '', b);
      el('span', '', b, `[${i + 1}] ${m.name}`);
      el('b', '', b, m.votes === 1 ? '1 vote' : `${m.votes} votes`);
      b.addEventListener('click', () => this.onVote?.(m.id));
    });
  }

  /** The nearest airfield that will repair and re-arm the pilot. */
  supplyMarker(p: Vector3, dist: number, urgent: boolean): void {
    if (!this.project(p) || this.sx < 60 || this.sx > this.w - 60 || this.sy < 40 || this.sy > this.h - 40) return;
    const g = this.g, x = this.sx, y = this.sy, color = '#7dffa6';
    g.strokeStyle = color;
    g.lineWidth = urgent ? 3 : 2;
    g.beginPath();
    g.moveTo(x - 7, y); g.lineTo(x + 7, y); g.moveTo(x, y - 7); g.lineTo(x, y + 7);
    g.stroke();
    g.lineWidth = 2;
    this.label(`RESUPPLY  ${dist < 1000 ? `${Math.round(dist / 10) * 10}m` : `${(dist / 1000).toFixed(1)}km`}`, x, y - 14, color, urgent);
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

  /** Brief headline notice in the same place as the coin notices. */
  notice(title: string, detail: string): void {
    const line = el('div', 'hud-toast', this.toasts, title);
    el('span', '', line, `  ${detail}`);
    while (this.toasts.childElementCount > 4) this.toasts.firstElementChild!.remove();
    setTimeout(() => line.remove(), 3200);
  }

  status(s: HudStatus, dt: number): void {
    if ((this.statusT -= dt) > 0) return;
    this.statusT = 0.1;
    this.score.textContent = s.scoreLine;
    const gwKey = s.gw ? `${s.gw.s}|${s.gw.open}|${s.gw.mine}` : '';
    if (gwKey !== this.gwKey) {
      this.gwKey = gwKey;
      this.gwEl.hidden = !s.gw;
      if (s.gw) for (const t of [0, 1]) {
        this.gwFill[t].style.width = `${s.gw.s[t]}%`;
        this.gwText[t].textContent = `${t === 0 ? 'RED' : 'BLUE'}${t === s.gw.mine ? ' (YOU)' : ''} ${s.gw.s[t]}%${s.gw.open[t] ? ' · HQ EXPOSED' : ''}`;
      }
    }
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
    this.hpBar.classList.toggle('warn', s.alive && s.damage >= 2);
    this.hpBar.parentElement!.classList.toggle('crit', s.alive && s.damage >= 3);
    this.ammo.textContent = s.reload > 0 ? `RELOAD ${Math.round((1 - s.reload) * 100)}%` : String(s.ammo);
    this.msl.textContent = s.missiles > 0 ? `${s.pylons.map((c) => (c <= 0 ? '▲' : '△')).join('')} ×${s.missiles}` : 'EMPTY';
    this.burnRow.hidden = s.boost < 0;
    if (s.boost >= 0) {
      this.burn.textContent = s.boost > 0 ? `LIT ${Math.ceil(s.boost * 100)}%` : s.boostCd > 0 ? `COOL ${Math.round((1 - s.boostCd) * 100)}%` : `READY [${s.boostKey}]`;
      this.burnRow.classList.toggle('hud-ready', s.boost > 0);
    }
    this.bmb.textContent = s.bombMax > 8 ? `${s.bombs}/${s.bombMax}${s.bombRegen > 0 ? ` · ${Math.round((1 - s.bombRegen) * 100)}%` : ''}` : s.bombMax > 0 ? `${'●'.repeat(s.bombs)}${'○'.repeat(Math.max(0, s.bombMax - s.bombs))}${s.bombRegen > 0 ? ` ${Math.round((1 - s.bombRegen) * 100)}%` : ''}` : '–';
    this.flr.textContent = s.flares > 0 ? `${'✦'.repeat(Math.min(s.flares, 8))}${s.flareCd > 0 ? ` ${Math.round((1 - s.flareCd) * 100)}%` : ` [${s.flareKey}]`}` : 'EMPTY';
    this.flr.parentElement!.classList.toggle('hud-ready', s.missileWarn && s.flares > 0 && s.flareCd <= 0);
    this.coinRow.hidden = s.coins < 0;
    this.coinEl.textContent = `+${s.coins}`;
    this.streakRow.hidden = s.streak < 2;
    if (s.streak >= 2) this.streakEl.textContent = `×${s.streak}${streakRank(s.streak) ? ` ${streakRank(s.streak)!.name.toUpperCase()}` : ''}`;
    this.specEl.hidden = !s.spec;
    if (s.spec) { this.specText.textContent = s.spec; this.specKeys.textContent = s.specKeys; }
    this.supplyEl.hidden = !s.supplyLine;
    if (s.supplyLine) {
      this.supplyText.textContent = s.supplyLine;
      this.supplyEl.classList.toggle('on', s.supplyOn);
      this.supplyBar.parentElement!.hidden = s.supplyFrac < 0;
      this.supplyBar.style.width = `${Math.round(clamp01(s.supplyFrac) * 100)}%`;
    }
    this.targetEl.textContent = s.target;
    this.targetEl.hidden = !s.target;
    this.help.textContent = s.help;
    this.help.hidden = !s.help;
    let warn = '';
    if (!s.alive) warn = s.respawnIn > 0 ? `RESPAWN IN ${Math.ceil(s.respawnIn)}` : '';
    else if (s.oobLeft >= 0) warn = `RETURN TO COMBAT AREA  ${Math.ceil(s.oobLeft)}`;
    else if (s.missileWarn) warn = s.flares > 0 && s.flareCd <= 0 ? `MISSILE INCOMING · ${s.flareKey} FLARE` : 'MISSILE INCOMING';
    else if (s.pullUp) warn = 'PULL UP';
    else if (s.stall) warn = 'STALL';
    else if (s.damage >= 3) warn = 'CRITICAL DAMAGE';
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
      const mode = `${MODE_NAME[match.mode]} · ${MAP_INFO[match.map ?? 0]?.name ?? ''}`;
      el('div', 'hud-board-sub', this.board, `${match.name} · ${mode}${match.code && match.mode !== 'practice' ? ` · Code ${match.code}` : ''}`);
    }
    const teams = isTeamMode(match?.mode) ? [0, 1] : [-2];
    for (const team of teams) {
      const list = rows.filter((r) => team === -2 || r[2] === team).sort((a, b) => b[7] - a[7] || b[4] - a[4]);
      if (team >= 0) el('div', `hud-board-team t${team}`, this.board, `${team === 0 ? 'RED TEAM' : 'BLUE TEAM'}  ${match?.teamScores[team] ?? 0}${match?.gw ? ` points · strength ${match.gw.s[team]}%` : ''}`);
      const table = el('table', 'hud-table', this.board);
      const head = el('tr', '', table);
      for (const h of ['Pilot', 'Aircraft', 'Score', 'K', 'D', 'A', 'Ping']) el('th', '', head, h);
      for (const r of list) {
        const tr = el('tr', r[0] === myId ? 'me' : '', table);
        el('td', '', tr, tagged(r[1], r[12]) + (r[9] & RF_OFFLINE ? ' (reconnecting)' : ''));
        el('td', '', tr, AIRCRAFT[r[3]]?.name ?? '');
        for (const n of [r[7], r[4], r[5], r[6]]) el('td', '', tr, String(n));
        el('td', '', tr, r[9] & RF_DRONE ? 'AI' : String(r[8]));
      }
    }
    if (footer) el('div', 'hud-board-foot', this.board, footer);
  }
}
