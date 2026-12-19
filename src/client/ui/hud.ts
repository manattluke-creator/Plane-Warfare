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
import { RANKS, wornTitle } from '../../shared/ranks.ts';
import { RankBar } from './rank.ts';
import { SIDE_NAME, relation, sideOrder } from '../sides.ts';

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
  /** Christmas event: the sleigh's health and the journey done (both 0..1), metres still to fly, the raid now on (of `waves`) and raiders left in it. */
  xmas: { hp: number; prog: number; toGo: number; wave: number; waves: number; left: number } | null;
  /** Missiles left this life; bombs ready, capacity, and progress (0..1 remaining) of the bomb being re-armed. */
  missiles: number; bombs: number; bombMax: number; bombRegen: number;
  /** Flares left, release cooldown remaining (0..1) and the key that releases one. */
  flares: number; flareCd: number; flareKey: string;
  /** Afterburner: burn left 0..1 (-1 = this aircraft has none), cool-down left 0..1 and its key. */
  boost: number; boostCd: number; boostKey: string;
  /** An aircraft's own ability, shown on the same row: its name, what to show and whether it can be used now. */
  ability?: { label: string; text: string; ready: boolean } | null;
  /** A warship: the engine order (-1 full astern to 1 full ahead) and whether the cannon has a shell ready. The panel is relabelled to suit. */
  naval?: { order: number; ready: boolean } | null;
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

const ENEMY = '#ff5a4d', FRIEND = '#5ac8ff', HUDC = '#a8ffb8', GONE = '#9aa4ad';
const FONT = '12px ui-monospace, Menlo, monospace', BOLD = 'bold 13px ui-monospace, Menlo, monospace', BIG = 'bold 15px ui-monospace, Menlo, monospace';
/** Pixel sizes of the three label fonts above. */
const SIZE = [12, 13, 15];
const km = (d: number): string => (d < 1000 ? `${Math.round(d / 10) * 10}m` : `${(d / 1000).toFixed(1)}km`);

/** One military site as the pilot is shown it. */
export interface ObjectiveMark {
  name: string; dist: number;
  /** Share of its structures still standing, 0..1. */
  frac: number;
  friend: boolean;
  /** A headquarters, airfield or other site that decides a battle: drawn larger. */
  major: boolean;
  /** The site the pilot is tracking: highlighted, and pointed to when out of view. */
  tracked: boolean;
  /** Extra words under the name ('Headquarters', 'HQ EXPOSED'), or ''. */
  note: string;
  /** Pointer and name only (a distant or low-priority site). */
  brief: boolean;
  /** Point to it from the edge of the screen when it is out of view. */
  edge: boolean;
  /** 0..1: how strongly the pointer is drawn, and its words on top of that (they fade out towards the pilot's distance limit). */
  alpha: number; words: number;
  /** Which words the pilot wants: the name, the distance, the share still standing. */
  showName: boolean; showDist: boolean; showHealth: boolean;
}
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
  private seaPanel = false;
  private centerUntil = 0;
  /** Where objective labels have been drawn this frame, so two never sit on top of each other. */
  private taken: number[] = [];
  private sprites = new Map<string, HTMLCanvasElement>();
  /** Last text written to each read-out: the page is only touched when a value actually changes. */
  private shownText = new Map<HTMLElement, string>();
  private score: HTMLElement; private timer: HTMLElement; private note: HTMLElement;
  private gwEl: HTMLElement; private gwFill: HTMLElement[] = []; private gwText: HTMLElement[] = []; private gwKey = '';
  private xmEl: HTMLElement; private xmFill: HTMLElement[] = []; private xmText: HTMLElement[] = []; private xmKey = '';
  private voteEl: HTMLElement; private voteKey = ''; private voteShape = '';
  /** Called with a map index when the pilot votes on the results screen. */
  onVote: ((choice: string | number) => void) | null = null;
  private feedEl: HTMLElement; private centerEl: HTMLElement; private centerSub: HTMLElement; private warn: HTMLElement;
  private spd: HTMLElement; private alt: HTMLElement; private thr: HTMLElement; private thrBar: HTMLElement;
  private hp: HTMLElement; private hpBar: HTMLElement; private ammo: HTMLElement; private msl: HTMLElement;
  private board: HTMLElement; private hint: HTMLElement;
  private burn: HTMLElement; private burnRow: HTMLElement;
  private bmb: HTMLElement; private flr: HTMLElement; private coinEl: HTMLElement; private coinRow: HTMLElement; private streakEl: HTMLElement; private streakRow: HTMLElement; private targetEl: HTMLElement; private help: HTMLElement; private specEl: HTMLElement; private specText: HTMLElement; private specKeys: HTMLElement; private supplyEl: HTMLElement; private supplyText: HTMLElement; private supplyBar: HTMLElement; private toasts: HTMLElement;
  readonly map: Minimap;
  private rankEl: HTMLElement; private rankBar: RankBar; private boardXp: HTMLElement; private boardBar: RankBar; private xpShown = false;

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
    for (const side of ['friend', 'enemy']) { const bar = el('div', `hud-gw-bar ${side}`, this.gwEl); this.gwFill.push(el('i', '', bar)); this.gwText.push(el('b', '', bar)); }
    this.xmEl = el('div', 'hud-gw hud-xmas', top);
    this.xmEl.hidden = true;
    for (const kind of ['santa', 'route']) { const bar = el('div', `hud-gw-bar ${kind}`, this.xmEl); this.xmFill.push(el('i', '', bar)); this.xmText.push(el('b', '', bar)); }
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
    // The small rank bar rides on top of the flight panel, whatever that panel's height, clear of everything else.
    this.rankEl = el('div', 'hud-rank', left);
    this.rankBar = new RankBar(this.rankEl, 'mini');
    this.rankEl.hidden = true;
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
    this.boardXp = document.createElement('div');
    this.boardXp.className = 'hud-board-xp rank-box';
    this.boardBar = new RankBar(this.boardXp);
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
    g.font = FONT;
    g.textAlign = 'center';
    this.taken.length = 0;
  }

  /** Where the guns are pointing. */
  crosshair(p: Vector3, assist = false, rest = 0): void {
    if (!this.project(p)) return;
    const g = this.g, x = this.sx, y = this.sy;
    if (rest > 0) {
      // Gun lock resting: a grey arc round the crosshair that runs down until another lock can be started.
      g.strokeStyle = 'rgba(200,208,216,0.7)';
      g.beginPath(); g.arc(x, y, 27, -Math.PI / 2, -Math.PI / 2 + rest * Math.PI * 2); g.stroke();
    }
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

  /**
   * Text over the picture, with a dark edge so it reads against sky and ground alike. Drawing text is by far
   * the dearest thing on this canvas (three passes a label cost a slow machine a fifth of its frame rate), and
   * most labels say the same thing for many frames, so each is drawn once into a small bitmap and copied from
   * then on. `tail` is the part that changes (a distance): kept as a bitmap of its own, it is shared by every
   * label that shows the same distance, so the set of bitmaps stays small however the names and distances combine.
   */
  private label(text: string, x: number, y: number, color: string, bold = false, big = false, tail = ''): void {
    const style = big ? 2 : bold ? 1 : 0, a = this.sprite(text, color, style), top = Math.round(y) - SIZE[style] - 2;
    if (!tail) { this.g.drawImage(a, Math.round(x - a.width / 2), top); return; }
    const b = this.sprite(tail, color, style), w = a.width + b.width + 8, left = Math.round(x - w / 2);
    this.g.drawImage(a, left, top);
    this.g.drawImage(b, left + a.width + 8, top);
  }

  private sprite(text: string, color: string, style: number): HTMLCanvasElement {
    const key = `${style}${color}${text}`;
    let c = this.sprites.get(key);
    if (c) return c;
    // Enough for every label on screen many times over; the oldest goes first.
    if (this.sprites.size >= 320) this.sprites.delete(this.sprites.keys().next().value!);
    c = document.createElement('canvas');
    const font = style === 2 ? BIG : style === 1 ? BOLD : FONT, base = SIZE[style] + 2;
    let g = c.getContext('2d')!;
    g.font = font;
    c.width = Math.ceil(g.measureText(text).width) + 4;
    c.height = SIZE[style] + 8;
    g = c.getContext('2d')!; // sizing a canvas resets its state
    g.font = font;
    g.textAlign = 'center';
    g.fillStyle = 'rgba(0,0,0,0.8)';
    g.fillText(text, c.width / 2 + 1, base + 1);
    g.fillText(text, c.width / 2 - 1, base + 1);
    g.fillStyle = color;
    g.fillText(text, c.width / 2, base);
    this.sprites.set(key, c);
    return c;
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
      this.label(`${selected ? '▶ ' : ''}${name}`, x, y - s - (selected ? 15 : 8), selected ? '#ffffff' : color, selected || dist < 1200, false, km(dist));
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

  /** The aircraft being escorted: a gold ring with its name, health and range, and an arrow at the edge of the view when it is out of sight. */
  vip(p: Vector3, name: string, dist: number, hp: number): void {
    const g = this.g, front = this.project(p), gold = '#ffd04a', m = 40;
    if (!front || this.sx < m || this.sx > this.w - m || this.sy < m || this.sy > this.h - m) {
      const ang = Math.atan2(this.sy - this.h / 2, this.sx - this.w / 2), r = Math.min(this.w, this.h) * 0.36;
      const x = this.w / 2 + Math.cos(ang) * r, y = this.h / 2 + Math.sin(ang) * r;
      g.fillStyle = gold;
      g.beginPath();
      g.moveTo(x + Math.cos(ang) * 16, y + Math.sin(ang) * 16);
      g.lineTo(x + Math.cos(ang + 2.5) * 13, y + Math.sin(ang + 2.5) * 13);
      g.lineTo(x + Math.cos(ang - 2.5) * 13, y + Math.sin(ang - 2.5) * 13);
      g.fill();
      this.label(name, x - Math.cos(ang) * 26, y - Math.sin(ang) * 26, gold, true, false, km(dist));
      return;
    }
    const x = this.sx, y = this.sy, s = Math.max(12, Math.min(44, 9000 / Math.max(dist, 60)));
    g.strokeStyle = gold;
    g.lineWidth = 2.5;
    g.beginPath();
    g.arc(x, y, s, 0, 7);
    g.stroke();
    g.lineWidth = 2;
    this.label(name, x, y - s - 9, gold, true, false, km(dist));
    this.bar(x, y + s + 6, Math.max(48, s * 2.4), 6, hp, hp > 0.5 ? '#3fbf6b' : hp > 0.25 ? '#e0b030' : '#ff4a3d');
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

  /**
   * Gun lock on an enemy aircraft: a ring that fills in yellow while the lock is being acquired (`frac` 0..1), and
   * a green ring that runs down while the lock steers (`frac` = share of its time left).
   */
  gunRing(p: Vector3, dist: number, frac: number, locked: boolean): void {
    if (!this.project(p) || this.sx < 20 || this.sx > this.w - 20 || this.sy < 20 || this.sy > this.h - 20) return;
    const g = this.g, x = this.sx, y = this.sy, r = Math.max(9, Math.min(34, 5500 / Math.max(dist, 60))) * 1.45 + 9;
    const color = locked ? '#4dff7a' : '#ffd84d', from = -Math.PI / 2;
    g.strokeStyle = 'rgba(0,0,0,0.5)';
    g.lineWidth = 6;
    g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke();
    g.strokeStyle = color;
    g.lineWidth = locked ? 4 : 3;
    g.beginPath(); g.arc(x, y, r, from, from + Math.max(0.02, Math.min(1, frac)) * Math.PI * 2); g.stroke();
    g.lineWidth = 2;
    this.label(locked ? 'GUN LOCK' : 'GUN LOCKING', x + r + 52, y + 6, color, locked);
  }

  /** Ground target diamond; `frac` is its remaining health (drawn as a bar when `bar`), `label` is drawn when given. */
  groundMarker(p: Vector3, label: string, dist: number, frac: number, friend: boolean, bar = true, far = true, alpha = 1): void {
    if (alpha <= 0.02 || !this.project(p) || this.sx < 20 || this.sx > this.w - 20 || this.sy < 20 || this.sy > this.h - 20) return;
    const g = this.g, x = this.sx, y = this.sy, r = label ? 9 : 6, color = friend ? FRIEND : ENEMY;
    g.globalAlpha = alpha;
    g.strokeStyle = color;
    g.beginPath();
    g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath();
    g.stroke();
    if (label) this.label(label, x, y - r - 6, color, false, false, far ? km(dist) : '');
    if (bar && !friend && (label || frac < 1)) this.bar(x, y + r + 4, label ? 44 : 30, 5, frac, color);
    g.globalAlpha = 1;
  }

  /**
   * A military site, pointed out from the air: a pointer above it (red for an enemy site, blue for a friendly
   * one, larger for a headquarters or airfield) with its name, distance and the share of its structures still
   * standing. A site out of view that matters is pointed to from the edge of the screen instead.
   * Call in order of importance: a label that would land on an earlier one is left out, pointer only.
   */
  objective(p: Vector3, o: ObjectiveMark): void {
    this.g.globalAlpha = 1;
    this.mark(p, o);
    this.g.globalAlpha = 1;
  }

  private mark(p: Vector3, o: ObjectiveMark): void {
    const g = this.g, front = this.project(p), gone = o.frac <= 0;
    const color = gone ? GONE : o.friend ? FRIEND : ENEMY, line = o.tracked ? '#ffffff' : 'rgba(0,0,0,0.75)';
    if (!front || this.sx < 64 || this.sx > this.w - 64 || this.sy < 52 || this.sy > this.h - 46) {
      if (!o.edge || gone) return;
      // Out of view: an arrow on the edge of the screen, in the direction to turn.
      // The arrows ride an ellipse inside the screen, which keeps them clear of the panels in its corners.
      const dx = this.sx - this.w / 2, dy = this.sy - this.h / 2, rx = this.w / 2 - 64, ry = this.h / 2 - 112;
      const k = 1 / Math.max(1e-6, Math.hypot(dx / rx, dy / ry));
      const x = this.w / 2 + dx * k, y = this.h / 2 + dy * k, ang = Math.atan2(dy, dx), r = o.major || o.tracked ? 17 : 13;
      g.beginPath();
      g.moveTo(x + Math.cos(ang) * r, y + Math.sin(ang) * r);
      g.lineTo(x + Math.cos(ang + 2.45) * r, y + Math.sin(ang + 2.45) * r);
      g.lineTo(x - Math.cos(ang) * r * 0.3, y - Math.sin(ang) * r * 0.3);
      g.lineTo(x + Math.cos(ang - 2.45) * r, y + Math.sin(ang - 2.45) * r);
      g.closePath();
      g.fillStyle = color; g.fill();
      g.strokeStyle = line; g.stroke();
      const tx = Math.max(110, Math.min(this.w - 110, x - Math.cos(ang) * 30)), ty = y + (Math.sin(ang) > 0.5 ? -24 : 30);
      for (let i = 0; i < this.taken.length; i += 2) if (Math.abs(this.taken[i] - tx) < 170 && Math.abs(this.taken[i + 1] - ty) < 34) return;
      if (!o.showName && !o.showDist) return;
      this.taken.push(tx, ty);
      this.label(o.showName ? o.name : km(o.dist), tx, ty, color, true, false, o.showName && o.showDist ? km(o.dist) : '');
      return;
    }
    if (o.alpha <= 0.02) return;
    g.globalAlpha = o.alpha;
    const x = this.sx, y = this.sy, r = o.major ? 12 : o.brief ? 6 : 8, top = y - r * 1.7;
    // The pointer: a filled wedge with its tip on the site. A major site has a bar across the top, like a banner.
    g.beginPath();
    g.moveTo(x, y); g.lineTo(x - r, top); g.lineTo(x + r, top); g.closePath();
    g.fillStyle = color; g.fill();
    g.strokeStyle = line; g.stroke();
    if (o.major) { g.fillStyle = color; g.fillRect(x - r - 4, top - 6, r * 2 + 8, 4); g.strokeRect(x - r - 4, top - 6, r * 2 + 8, 4); }
    if (o.tracked) {
      const s = r + 9, c = 6;
      g.beginPath();
      for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) { g.moveTo(x + sx * s, y - r + sy * (s - c)); g.lineTo(x + sx * s, y - r + sy * s); g.lineTo(x + sx * (s - c), y - r + sy * s); }
      g.stroke();
    }
    // Leave the words out where they would cover an earlier (more important) label.
    const ly = top - (o.major ? 12 : 8);
    if (o.words <= 0.02 || (!o.showName && !o.showDist && !o.showHealth)) return;
    g.globalAlpha = o.alpha * o.words;
    for (let i = 0; i < this.taken.length; i += 2) if (Math.abs(this.taken[i] - x) < 150 && Math.abs(this.taken[i + 1] - ly) < 40) return;
    this.taken.push(x, ly);
    // The name and the distance make the head line; either may be switched off, and the distance stands alone without a name.
    const far = o.showDist ? km(o.dist) : '', name = o.showName ? `${o.tracked ? '▶ ' : ''}${o.name}` : '';
    const head = name || far, tail = name ? far : '';
    if (o.brief || !o.showHealth) { if (head) this.label(gone && !o.brief ? `${head} · DESTROYED` : head, x, ly, color, !o.brief, false, tail); return; }
    this.label(gone ? 'DESTROYED' : `${Math.round(o.frac * 100)}% standing${o.note ? ` · ${o.note}` : ''}`, x, ly, color);
    if (!gone) this.bar(x, ly - 23, o.major ? 76 : 56, 5, o.frac, color);
    if (head) this.label(head, x, ly - 28, color, true, o.major || o.tracked, tail);
  }

  /**
   * The vote on the results screen: a card per option with its picture, a line about it and its votes so
   * far. The number keys vote too, so no pointer is needed. Pass null to take it away.
   */
  votePanel(v: { title: string; opts: { id: string | number; cls: string; name: string; desc: string; votes: number }[]; mine: string | number; secs: number } | null): void {
    const key = v ? `${v.title}|${v.opts.map((o) => `${o.id}:${o.votes}`)}|${v.mine}|${v.secs}` : '';
    if (key === this.voteKey) return;
    this.voteKey = key;
    this.voteEl.hidden = !v;
    if (!v) { this.voteEl.replaceChildren(); this.voteShape = ''; return; }
    // The cards are rebuilt only when what is on offer changes; a tick of the clock or a new vote just rewrites text.
    const shape = `${v.title}|${v.opts.map((o) => o.id)}`;
    if (shape !== this.voteShape) {
      this.voteShape = shape;
      this.voteEl.replaceChildren();
      el('div', 'hud-vote-title', this.voteEl);
      v.opts.forEach((o, i) => {
        const b = el('button', `hud-vote-map ${o.cls}`, this.voteEl) as HTMLButtonElement;
        el('i', '', b);
        el('span', '', b, `[${i + 1}] ${o.name}`);
        el('small', '', b, o.desc);
        el('b', '', b);
        b.addEventListener('click', () => this.onVote?.(o.id));
      });
    }
    const kids = this.voteEl.children;
    this.text(kids[0] as HTMLElement, `${v.title} · ${v.secs}s`);
    v.opts.forEach((o, i) => {
      const b = kids[i + 1] as HTMLElement;
      b.classList.toggle('on', o.id === v.mine);
      this.text(b.lastElementChild as HTMLElement, o.votes === 1 ? '1 vote' : `${o.votes} votes`);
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
    this.label('RESUPPLY', x, y - 14, color, urgent, false, km(dist));
  }

  /** Pixels per radian at the centre of the view, for drawing things of a given angular size. */
  focal(): number { return this.h / 2 / Math.tan((this.camera.fov * Math.PI) / 360); }

  /**
   * The predicted-aim box: fire with the crosshair inside it and the rounds are guided onto the target.
   * state 0 = out of range (plain lead pip), 1 = ready, 2 = crosshair inside, 3 = blocked by terrain.
   * With a gun lock the same box is where the aircraft is steering to: 4 = steering, 5 = on the aim point (the rounds are not guided).
   */
  /** Draws the aim point for the guns; true when the green box itself (not the bare pip, not BLOCKED) is on the screen. */
  aimBox(p: Vector3, half: number, state: number): boolean {
    if (!this.project(p)) return false;
    const g = this.g, x = this.sx, y = this.sy;
    if (state === 0) {
      g.strokeStyle = '#ffd84d';
      g.beginPath(); g.arc(x, y, 7, 0, 7); g.moveTo(x - 2, y); g.lineTo(x + 2, y); g.stroke();
      return false;
    }
    const s = Math.max(14, Math.tan(half) * this.focal()), on = state === 2 || state === 5, color = state === 3 ? '#9aa4ad' : on ? '#4dff7a' : '#2fd35f';
    if (on) { g.fillStyle = 'rgba(77,255,122,0.16)'; g.fillRect(x - s, y - s, s * 2, s * 2); }
    g.strokeStyle = 'rgba(0,0,0,0.55)';
    g.lineWidth = on ? 6 : 4;
    g.strokeRect(x - s, y - s, s * 2, s * 2);
    g.strokeStyle = color;
    g.lineWidth = on ? 3.5 : 2;
    g.strokeRect(x - s, y - s, s * 2, s * 2);
    g.beginPath(); g.moveTo(x - 5, y); g.lineTo(x + 5, y); g.moveTo(x, y - 5); g.lineTo(x, y + 5); g.stroke();
    g.lineWidth = 2;
    this.label(state === 3 ? 'BLOCKED' : state === 5 ? 'GUN LOCK · FIRE' : state === 4 ? 'GUN LOCK · STEERING' : on ? 'AIM ASSIST · FIRE' : 'AIM HERE', x, y + s + 15, color, on);
    return state !== 3;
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

  /** Writes a read-out only when its text has changed, so an unchanged HUD costs the page no layout work. */
  private text(e: HTMLElement, v: string): void {
    if (this.shownText.get(e) === v) return;
    this.shownText.set(e, v);
    e.textContent = v;
  }

  status(s: HudStatus, dt: number): void {
    if ((this.statusT -= dt) > 0) return;
    this.statusT = 0.1;
    this.text(this.score, s.scoreLine);
    const gwKey = s.gw ? `${s.gw.s}|${s.gw.open}|${s.gw.mine}` : '';
    if (gwKey !== this.gwKey) {
      this.gwKey = gwKey;
      this.gwEl.hidden = !s.gw;
      // The pilot's own side is always the left, blue bar; the enemy's the right, red one.
      if (s.gw) sideOrder(s.gw.mine).forEach((t, i) => {
        this.gwFill[i].style.width = `${s.gw!.s[t]}%`;
        this.gwText[i].textContent = `${i === 0 ? 'YOUR SIDE' : 'ENEMY'} ${s.gw!.s[t]}%${s.gw!.open[t] ? ' · HQ EXPOSED' : ''}`;
      });
    }
    const x = s.xmas, xmKey = x ? `${Math.round(x.hp * 100)}|${Math.round(x.prog * 200)}|${x.wave}|${x.left}` : '';
    if (xmKey !== this.xmKey) {
      this.xmKey = xmKey;
      this.xmEl.hidden = !x;
      if (x) {
        const hp = Math.round(x.hp * 100);
        this.xmFill[0].style.width = `${hp}%`;
        this.xmFill[0].style.background = hp > 50 ? '#2f9e55' : hp > 25 ? '#c99a1e' : '#c8372d';
        this.xmText[0].textContent = `SANTA ${hp}%${x.left > 0 ? `  ·  ${x.left} RAIDER${x.left === 1 ? '' : 'S'}` : ''}`;
        this.xmFill[1].style.width = `${Math.round(x.prog * 100)}%`;
        this.xmText[1].textContent = `${(x.toGo / 1000).toFixed(1)} km TO GO  ·  RAID ${x.wave}/${x.waves}`;
      }
    }
    this.text(this.timer, s.timer);
    this.text(this.note, s.note);
    // A ship reads in knots, shows her engine order where an aircraft shows its height, and carries shells, not bombs or flares.
    const nv = s.naval ?? null, sea = !!nv;
    if (sea !== this.seaPanel) {
      this.seaPanel = sea;
      const lab = (v: HTMLElement, label: string, unit?: string): void => { const r = v.parentElement!; r.firstElementChild!.textContent = label; if (unit !== undefined && r.lastElementChild !== v) r.lastElementChild!.textContent = unit; };
      lab(this.spd, 'SPD', sea ? 'kn' : 'km/h'); lab(this.alt, sea ? 'HELM' : 'ALT', sea ? '' : 'm'); lab(this.thr, sea ? 'ENG' : 'THR', '%');
      lab(this.ammo, sea ? 'AA' : 'GUN'); lab(this.bmb, sea ? 'SHELL' : 'BOMB');
      this.flr.parentElement!.hidden = sea;
    }
    this.text(this.spd, String(Math.round(s.speed * (nv ? 1.944 : 3.6))));
    this.text(this.alt, nv ? (Math.abs(nv.order) < 0.02 ? 'STOP' : `${nv.order > 0 ? 'AHEAD' : 'ASTERN'} ${Math.round(Math.abs(nv.order) * 100)}`) : String(Math.max(0, Math.round(s.alt))));
    this.text(this.thr, s.brake ? 'BRK' : String(Math.round(s.throttle * 100)));
    this.thrBar.style.width = `${Math.round(s.throttle * 100)}%`;
    this.thrBar.classList.toggle('warn', s.brake);
    const frac = s.maxHp > 0 ? s.hp / s.maxHp : 0;
    this.text(this.hp, s.alive ? String(Math.ceil(s.hp)) : '0');
    this.hpBar.style.width = `${Math.round(frac * 100)}%`;
    this.hpBar.classList.toggle('warn', s.alive && s.damage >= 2);
    this.hpBar.parentElement!.classList.toggle('crit', s.alive && s.damage >= 3);
    this.text(this.ammo, s.reload > 0 ? `RELOAD ${Math.round((1 - s.reload) * 100)}%` : String(s.ammo));
    this.text(this.msl, s.missiles > 0 ? `${s.pylons.map((c) => (c <= 0 ? '▲' : '△')).join('')} ×${s.missiles}` : 'EMPTY');
    this.burnRow.hidden = s.boost < 0 && !s.ability;
    const lab = this.burnRow.firstElementChild!, want = s.ability?.label ?? 'BURN';
    if (lab.textContent !== want) lab.textContent = want;
    if (s.ability) { this.text(this.burn, s.ability.text); this.burnRow.classList.toggle('hud-ready', s.ability.ready); }
    else if (s.boost >= 0) {
      this.text(this.burn, s.boost > 0 ? `LIT ${Math.ceil(s.boost * 100)}%` : s.boostCd > 0 ? `COOL ${Math.round((1 - s.boostCd) * 100)}%` : `READY [${s.boostKey}]`);
      this.burnRow.classList.toggle('hud-ready', s.boost > 0);
    }
    this.text(this.bmb, s.bombMax > 8 ? `${s.bombs}/${s.bombMax}${s.bombRegen > 0 ? ` · ${Math.round((1 - s.bombRegen) * 100)}%` : ''}` : s.bombMax > 0 ? `${'●'.repeat(s.bombs)}${'○'.repeat(Math.max(0, s.bombMax - s.bombs))}${s.bombRegen > 0 ? ` ${Math.round((1 - s.bombRegen) * 100)}%` : ''}` : '–');
    this.text(this.flr, s.flares > 0 ? `${'✦'.repeat(Math.min(s.flares, 8))}${s.flareCd > 0 ? ` ${Math.round((1 - s.flareCd) * 100)}%` : ` [${s.flareKey}]`}` : 'EMPTY');
    this.flr.parentElement!.classList.toggle('hud-ready', s.missileWarn && s.flares > 0 && s.flareCd <= 0);
    this.coinRow.hidden = s.coins < 0;
    this.text(this.coinEl, `+${s.coins}`);
    this.streakRow.hidden = s.streak < 2;
    if (s.streak >= 2) this.text(this.streakEl, `×${s.streak}${streakRank(s.streak) ? ` ${streakRank(s.streak)!.name.toUpperCase()}` : ''}`);
    this.specEl.hidden = !s.spec;
    if (s.spec) { this.text(this.specText, s.spec); this.text(this.specKeys, s.specKeys); }
    this.supplyEl.hidden = !s.supplyLine;
    if (s.supplyLine) {
      this.text(this.supplyText, s.supplyLine);
      this.supplyEl.classList.toggle('on', s.supplyOn);
      this.supplyBar.parentElement!.hidden = s.supplyFrac < 0;
      this.supplyBar.style.width = `${Math.round(clamp01(s.supplyFrac) * 100)}%`;
    }
    this.text(this.targetEl, s.target);
    this.targetEl.hidden = !s.target;
    this.text(this.help, s.help);
    this.help.hidden = !s.help;
    let warn = '';
    if (!s.alive) warn = s.respawnIn > 0 ? `RESPAWN IN ${Math.ceil(s.respawnIn)}` : '';
    else if (s.oobLeft >= 0) warn = `RETURN TO COMBAT AREA  ${Math.ceil(s.oobLeft)}`;
    else if (s.missileWarn) warn = s.flares > 0 && s.flareCd <= 0 ? `MISSILE INCOMING · ${s.flareKey} FLARE` : 'MISSILE INCOMING';
    else if (s.pullUp) warn = 'PULL UP';
    else if (s.stall) warn = 'STALL';
    else if (s.damage >= 3) warn = 'CRITICAL DAMAGE';
    else if (s.shield) warn = 'SPAWN SHIELD';
    this.text(this.warn, warn);
    this.warn.classList.toggle('soft', warn === 'SPAWN SHIELD' || warn.startsWith('RESPAWN'));
  }

  /** The small rank bar in the flight HUD: `xp` below zero hides it. */
  setRank(xp: number): void {
    if (this.rankEl.hidden !== xp < 0) this.rankEl.hidden = xp < 0;
    if (xp >= 0) this.rankBar.set(xp);
  }

  /**
   * Scoreboard / results table. `title` is shown above it (for example the match result). `xp` adds the
   * pilot's rank progress beneath it, counting up from where they stood when the match began.
   */
  scoreboard(visible: boolean, rows: RosterRow[], match: MatchInfo | null, myId: number, title = '', footer = '', xp: { from: number; to: number } | null = null): void {
    this.board.hidden = !visible;
    if (!visible) { this.xpShown = false; return; }
    this.board.replaceChildren();
    if (title) el('div', 'hud-board-title', this.board, title);
    if (match) {
      const mode = `${MODE_NAME[match.mode]} · ${MAP_INFO[match.map ?? 0]?.name ?? ''}`;
      el('div', 'hud-board-sub', this.board, `${match.name} · ${mode}${match.code && match.mode !== 'practice' ? ` · Code ${match.code}` : ''}`);
    }
    const mine = rows.find((r) => r[0] === myId)?.[2] ?? -1;
    const teams = isTeamMode(match?.mode) ? sideOrder(mine) : [-2];
    for (const team of teams) {
      const list = rows.filter((r) => team === -2 || r[2] === team).sort((a, b) => b[7] - a[7] || b[4] - a[4]);
      const rel = relation(mine, team);
      if (team >= 0) el('div', `hud-board-team ${rel}`, this.board, `${SIDE_NAME[rel]}  ${match?.teamScores[team] ?? 0}${match?.gw ? ` points · strength ${match.gw.s[team]}%` : ''}`);
      const table = el('table', 'hud-table', this.board);
      const head = el('tr', '', table);
      for (const h of ['Pilot', 'Aircraft', 'Score', 'K', 'D', 'A', 'Ping']) el('th', '', head, h);
      for (const r of list) {
        const tr = el('tr', r[0] === myId ? 'me' : '', table);
        // Rank badge, name, then the title the pilot wears (AI pilots have neither badge nor title).
        const who = el('td', '', tr), rank = r[9] & RF_DRONE ? undefined : RANKS[r[11]], worn = wornTitle(r[13]);
        if (rank) el('span', 'hud-badge', who, rank.mark).title = rank.name;
        who.append(tagged(r[1], r[12]) + (r[9] & RF_OFFLINE ? ' (reconnecting)' : ''));
        if (worn) el('small', 'hud-title', who, worn);
        el('td', '', tr, `${AIRCRAFT[r[3]]?.ship ? '⚓ ' : ''}${AIRCRAFT[r[3]]?.name ?? ''}`);
        for (const n of [r[7], r[4], r[5], r[6]]) el('td', '', tr, String(n));
        el('td', '', tr, r[9] & RF_DRONE ? 'AI' : String(r[8]));
      }
    }
    if (footer) el('div', 'hud-board-foot', this.board, footer);
    if (xp) {
      // The same element every time the table is rebuilt, so the count-up is never cut short.
      this.board.append(this.boardXp);
      if (this.xpShown) this.boardBar.set(xp.to); else { this.xpShown = true; this.boardBar.play(xp.from, xp.to); }
    } else this.xpShown = false;
  }
}
