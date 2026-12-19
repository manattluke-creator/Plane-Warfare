/**
 * Rank on screen: the progress bar (main menu, profile, results screen and the small one in the HUD),
 * the Ranks & Rewards panel, and the promotion notice. Rank opens cosmetics and pays a coin bonus;
 * it never limits what may be bought or flown. Everything here is display: the server owns XP.
 */
import { BANNERS, COSMETICS, COSMETIC_KINDS, RANKS, TITLES, canWear, rankIndex, rankProgress, rankRewards, type CosmeticKind } from '../../shared/ranks.ts';
import type { ServerMessage } from '../../shared/protocol.ts';
import { profile } from '../profile.ts';
import { showAchievement } from './eventUi.ts';

const num = (n: number): string => n.toLocaleString('en-US');
const hex = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
function el(tag: string, cls: string, parent?: HTMLElement, text = ''): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  parent?.appendChild(e);
  return e;
}
const put = (e: HTMLElement, t: string): void => { if (e.textContent !== t) e.textContent = t; };

/** The CSS background of a profile banner ('' for the standard one). */
export function bannerCss(id: number | undefined): string {
  const c = BANNERS[id ?? 0]?.colors;
  return c ? `linear-gradient(100deg, ${hex(c[0])}, ${hex(c[1])})` : '';
}

/** A pilot's name on their banner, with their title beneath it. */
export function nameplate(host: HTMLElement, name: string, cos: number[] | undefined, mark = ''): void {
  host.classList.add('plate');
  host.style.background = bannerCss(cos?.[2]);
  host.replaceChildren();
  if (mark) el('span', 'plate-mark', host, mark);
  el('b', '', host, name);
  const title = cos?.[0] ? TITLES[cos[0]]?.name ?? '' : '';
  if (title) el('small', '', host, title);
}

const still = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Rank progress bar. 'full' shows badge, rank, percentage, XP against the next rank, XP still to go and
 * what the next promotion brings; 'mini' is the one-line version for the HUD. When the XP it is given
 * has grown it counts up to the new figure, and flashes as it passes a promotion.
 */
export class RankBar {
  readonly root: HTMLElement;
  private badge: HTMLElement; private name: HTMLElement; private pct: HTMLElement; private fill: HTMLElement;
  private line: HTMLElement | null = null; private next: HTMLElement | null = null; private gain: HTMLElement | null = null;
  private shown = -1; private target = -1; private from = 0; private t0 = 0; private raf = 0; private base = -1;
  private readonly mode: 'full' | 'mini';

  constructor(host: HTMLElement, mode: 'full' | 'mini' = 'full') {
    this.mode = mode;
    this.root = el('span', `rk ${mode}`, host);
    const head = el('span', 'rk-head', this.root);
    this.badge = el('span', 'rk-badge', head);
    this.name = el('b', 'rk-name', head);
    if (mode === 'full') this.gain = el('span', 'rk-gain', head);
    this.pct = el('span', 'rk-pct', head);
    this.fill = el('i', '', el('span', 'xp-bar', this.root));
    if (mode === 'full') { this.line = el('span', 'rk-line', this.root); this.next = el('span', 'rk-next', this.root); }
  }

  /** Shows `xp`. When it is more than was showing, the bar counts up to it. */
  set(xp: number, animate = true): void {
    if (xp === this.target) return;
    const from = this.shown;
    this.target = xp;
    if (!animate || from < 0 || xp <= from || !this.root.isConnected || still()) { cancelAnimationFrame(this.raf); this.raf = 0; this.draw(xp); return; }
    this.from = from;
    this.t0 = performance.now();
    this.root.classList.add('gaining');
    if (!this.raf) this.raf = requestAnimationFrame(this.step);
  }

  /** Counts up from `from` to `to` and keeps "+N XP" beside the rank (the results screen). */
  play(from: number, to: number): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.base = from;
    this.target = -1;
    this.draw(from);
    this.set(to);
  }

  /** Forgets the "+N XP" figure. */
  clearGain(): void { this.base = -1; if (this.gain) put(this.gain, ''); }

  private step = (now: number): void => {
    const k = Math.min(1, (now - this.t0) / 1500), e = 1 - (1 - k) ** 3;
    this.draw(Math.round(this.from + (this.target - this.from) * e));
    this.raf = k < 1 && this.root.isConnected ? requestAnimationFrame(this.step) : 0;
    if (!this.raf) { this.root.classList.remove('gaining'); if (this.shown !== this.target) this.draw(this.target); }
  };

  private draw(xp: number): void {
    const before = this.shown >= 0 ? rankIndex(this.shown) : -1, p = rankProgress(xp);
    this.shown = xp;
    put(this.badge, p.rank.mark);
    put(this.name, p.rank.name);
    put(this.pct, p.next ? `${p.pct}%` : 'MAX');
    this.fill.style.width = `${p.next ? (p.into / p.span) * 100 : 100}%`;
    const left = p.next ? `${num(p.left)} XP to ${p.next.name}` : 'Highest rank reached';
    if (this.line) put(this.line, p.next ? `${num(xp)} / ${num(p.next.xp)} XP · ${left}` : `${num(xp)} XP · highest rank reached`);
    if (this.next) put(this.next, p.next ? `Next promotion: ${rankRewards(p.index + 1).map((r) => r.text).join(' · ')}` : 'Every rank reward is yours.');
    if (this.gain && this.base >= 0) put(this.gain, xp > this.base ? `+${num(xp - this.base)} XP` : '');
    if (this.mode === 'mini') this.root.title = `${num(xp)} XP · ${left}`;
    if (before >= 0 && p.index > before) { this.root.classList.remove('up'); void this.root.offsetWidth; this.root.classList.add('up'); }
  }
}

/** Says a promotion out loud: the same banner as an achievement, over the menu or the match. */
export function announcePromotion(m: Extract<ServerMessage, { t: 'promoted' }>, sound: () => void): void {
  const r = RANKS[m.rank];
  if (!r) return;
  const rewards = rankRewards(m.rank).filter((x) => x.kind !== 'coins').map((x) => x.text);
  showAchievement(`Promoted: ${r.mark} ${r.name}`, [m.coins > 0 ? `+${num(m.coins)} coins` : '', ...rewards].filter(Boolean).join(' · '), 'RANK UP');
  sound();
}

export interface RankHost {
  /** Sends a request to the server and resolves with its reply (null when it failed and the pilot was told). */
  online(label: string, msg: Record<string, unknown>, reply: string): Promise<ServerMessage | null>;
  callsign(): string;
}

const KIND_LABEL: Record<CosmeticKind, string> = { title: 'Title', trail: 'Flight trail', banner: 'Profile banner' };

/** The Ranks & Rewards panel: every rank, what it takes and brings, and the pickers for what to wear. */
export class RankPanel {
  private bar: RankBar;
  private picks = new Map<CosmeticKind, HTMLSelectElement>();
  private readonly host: RankHost;

  constructor(host: RankHost) {
    this.host = host;
    this.bar = new RankBar(document.getElementById('ranks-bar')!);
    const wear = document.getElementById('ranks-wear')!;
    for (const kind of COSMETIC_KINDS) {
      const label = el('label', 'field', wear, KIND_LABEL[kind]), sel = label.appendChild(document.createElement('select'));
      sel.addEventListener('change', () => void this.host.online('Saving…', { t: 'wear', k: kind, id: Number(sel.value) }, 'profile').then(() => this.show()));
      this.picks.set(kind, sel);
    }
  }

  show(): void {
    const p = profile(), xp = p?.stats?.xp ?? 0, mine = rankIndex(xp), cos = p?.cos ?? [0, 0, 0];
    nameplate(document.getElementById('ranks-plate')!, p?.acct?.name ?? this.host.callsign(), cos, RANKS[mine].mark);
    this.bar.set(xp);
    const list = document.getElementById('ranks-list')!;
    list.replaceChildren();
    RANKS.forEach((r, i) => {
      const row = el('div', `rank-row ${i < mine ? 'done' : i === mine ? 'now' : 'todo'}`, list);
      el('span', 'rank-mark', row, r.mark);
      const mid = el('div', '', row);
      el('b', '', mid, r.name);
      el('span', 'muted', mid, i === 0 ? 'Where every pilot starts' : `${num(r.xp)} XP`);
      el('span', 'rank-gets', mid, i === 0 ? 'Every aircraft and warship can be bought at any rank.' : rankRewards(i).map((x) => x.text).join(' · '));
      const state = el('span', 'rank-state', row, i < mine ? 'Reached' : i === mine ? 'Your rank' : `${num(r.xp - xp)} XP to go`);
      if (i > mine) {
        const from = RANKS[mine].xp, k = i === mine + 1 ? Math.max(0, Math.min(1, (xp - from) / (r.xp - from))) : 0;
        if (k > 0) state.textContent += ` · ${Math.floor(k * 100)}%`;
      }
    });
    for (const kind of COSMETIC_KINDS) {
      const sel = this.picks.get(kind)!, worn = cos[COSMETIC_KINDS.indexOf(kind)] ?? 0;
      sel.replaceChildren();
      COSMETICS[kind].forEach((c, id) => {
        const o = sel.appendChild(document.createElement('option')), open = canWear(kind, id, mine);
        o.value = String(id);
        o.textContent = open ? c.name : `${c.name} (${RANKS[c.rank].name})`;
        o.disabled = !open;
      });
      sel.value = String(worn);
      sel.disabled = !p;
    }
    document.getElementById('ranks-note')!.textContent = p ? 'Rewards are looks only: no title, trail, banner or paint changes how anything flies or fights. Rank paint schemes are in Hangar › Paint.'
      : 'Go online once to open your pilot profile.';
  }
}
