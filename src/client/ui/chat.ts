/**
 * The chat window of an online match: a compact box under the kill feed. Its header (channel tabs and the Chat
 * button) stays on screen for the whole match; only messages fade, each one on its own after a quiet spell.
 * Enter or the Chat button opens the text box, Enter or Send sends, Escape or ✕ closes. The box stays open until
 * then, and while it is open nothing typed or moved reaches the aircraft. Every line is built with `textContent`,
 * never as markup, so a message can only ever be text.
 */
import { CHAT_MAX, CHAT_NOTES, CH_ALL, CH_TEAM, maskProfanity, type ChatNote } from '../../shared/chat.ts';
import type { RosterRow } from '../../shared/protocol.ts';
import { RANKS } from '../../shared/ranks.ts';
import type { Input } from '../input.ts';
import type { Settings } from '../settings.ts';
import { relation } from '../sides.ts';

/** What the chat needs from the match it belongs to. */
export interface ChatHost {
  me: number;
  who(id: number): RosterRow | undefined;
  send(o: Record<string, unknown>): void;
}

const BLOCK_KEY = 'planeWarfare.chat.blocked.v1', KEEP = 80, TOP = 132;

export function blockedNames(): string[] {
  try { const v = JSON.parse(localStorage.getItem(BLOCK_KEY) ?? '[]') as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 200) : []; } catch { return []; }
}
export function saveBlocked(names: Iterable<string>): void {
  try { localStorage.setItem(BLOCK_KEY, JSON.stringify([...names].slice(-200))); } catch { /* storage unavailable */ }
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement, text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  parent.appendChild(e);
  return e;
};

export class Chat {
  private root: HTMLElement; private log: HTMLElement; private row: HTMLElement; private menu: HTMLElement;
  private box: HTMLInputElement; private label: HTMLElement; private hint: HTMLElement;
  private tabs: HTMLButtonElement[] = []; private wideBtn: HTMLButtonElement;
  private host: ChatHost | null = null;
  private typing = false; private wide = false; private quiet = false; private relock = false;
  /**
   * The Enter press that opened the box, until its key comes up: neither it nor the repeats of a held key may also
   * send or close (keyboards repeat after different delays, short on some Chromebooks). `openedAt` also covers a key
   * that bounces.
   */
  private enterDown = false; private openedAt = 0;
  private openBtn: HTMLButtonElement;
  private ch = CH_ALL;
  /** Every message still kept, with when it came and how far it has faded (0 shown, 1 fading, 2 gone until the log is opened). */
  private lines: { el: HTMLElement; id: number; at: number; fade: number }[] = [];
  private muted = new Set<number>();
  private blocked = new Set<string>(blockedNames());
  private fadeAt = 0; private placeAt = 0; private top = TOP; private room = -1; private right = -1;
  private input: Input; private s: Settings; private paused: () => boolean;

  constructor(parent: HTMLElement, input: Input, settings: Settings, paused: () => boolean) {
    this.input = input; this.s = settings; this.paused = paused;
    const root = this.root = el('div', 'chat', parent);
    root.hidden = true;
    const head = el('div', 'chat-head', root);
    for (const [i, name] of ['All', 'Team'].entries()) {
      const b = el('button', 'chat-tab', head, name);
      b.title = i === CH_ALL ? 'Everyone in this match' : 'Only your team';
      b.addEventListener('click', () => this.channel(i));
      this.tabs.push(b);
    }
    this.hint = el('span', 'chat-hint', head, 'Enter: chat');
    this.openBtn = el('button', 'chat-open', head, 'Chat');
    this.openBtn.title = 'Write a message (Enter)';
    this.openBtn.addEventListener('click', () => { if (this.typing) this.box.focus(); else this.open(); });
    this.wideBtn = el('button', 'chat-wide', head, '▾');
    this.wideBtn.title = 'Show recent messages';
    this.wideBtn.addEventListener('click', () => this.expand(!this.wide));
    this.log = el('div', 'chat-log', root);
    this.menu = el('div', 'chat-menu', root);
    this.menu.hidden = true;
    this.row = el('div', 'chat-row', root);
    this.row.hidden = true;
    this.label = el('span', '', this.row);
    this.box = el('input', '', this.row);
    this.box.type = 'text'; this.box.maxLength = CHAT_MAX; this.box.autocomplete = 'off'; this.box.spellcheck = false;
    this.box.setAttribute('aria-label', 'Chat message');
    const send = el('button', 'chat-send', this.row, 'Send');
    send.title = 'Send (Enter)';
    send.addEventListener('click', () => this.submit());
    const shut = el('button', 'chat-close', this.row, '✕');
    shut.title = 'Close without sending (Esc)';
    shut.setAttribute('aria-label', 'Close chat');
    shut.addEventListener('click', () => this.close());
    // A click on the window must not take the text box's focus away (that would close it before the click lands).
    root.addEventListener('mousedown', (e) => { if (e.target !== this.box) e.preventDefault(); });
    this.box.addEventListener('keydown', (e) => {
      // Nothing typed here is a flight control or a menu key.
      e.stopPropagation();
      // An input method still composing a word uses Enter and Escape itself: to commit or drop the word, not to send.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Enter') this.enterDown = false;
      if (e.key === 'Enter') {
        e.preventDefault();
        const since = performance.now() - this.openedAt;
        if (e.repeat || (this.enterDown && since < 1500) || (since < 250 && !this.box.value.trim())) return;
        this.submit();
      }
      else if (e.key === 'Escape') { e.preventDefault(); this.close(); }
      else if (e.key === 'Tab') { e.preventDefault(); this.channel(this.ch === CH_ALL ? CH_TEAM : CH_ALL); }
      else if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); this.log.scrollTop += (e.key === 'PageUp' ? -1 : 1) * this.log.clientHeight * 0.8; }
    });
    // Nothing but Send, Enter, Escape or ✕ closes the box (or the pause menu, or the match ending). Focus taken away
    // without a new owner (a click on the game, a system popup, the pointer lock being let go) is given back; a control
    // the pilot picked on purpose, such as a vote button, keeps it, and the box waits, still open, for a click or Enter.
    this.box.addEventListener('blur', () => { if (this.typing) setTimeout(() => this.refocus(), 0); });
    this.root.addEventListener('click', (e) => { if (this.typing && (e.target === this.row || e.target === this.label)) this.box.focus(); });
    addEventListener('pointerup', () => { if (this.typing) setTimeout(() => this.refocus(), 0); }, true);
    addEventListener('focus', () => { if (this.typing) this.refocus(); });
    addEventListener('keyup', (e) => { if (e.key === 'Enter') this.enterDown = false; }, true);
    addEventListener('keydown', (e) => {
      if ((e.key !== 'Enter') || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || !this.usable()) return;
      const a = document.activeElement;
      // The box is already open but something else had the keyboard: Enter goes back to it, unless that something is a text field.
      if (this.typing) {
        if (a !== this.box && !(a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement)) { e.preventDefault(); this.box.focus(); }
        return;
      }
      // Enter belongs to whatever on the page already has the keyboard: a text box, or a button in view.
      if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement || (a instanceof HTMLButtonElement && a.offsetParent !== null)) return;
      e.preventDefault();
      this.open();
      this.enterDown = this.typing;
    });
    this.apply();
  }

  /** True while the pilot is typing a message. */
  get isTyping(): boolean { return this.typing; }
  private usable(): boolean { return !!this.host && this.s.chat && !this.paused() && !this.root.hidden; }
  /** Puts the keyboard back in the open box, unless the pilot gave it to another control or the window is not in front. */
  private refocus(): void {
    if (!this.typing || document.activeElement === this.box || !document.hasFocus()) return;
    const a = document.activeElement;
    if (a && a !== document.body && !this.root.contains(a) && (a as HTMLElement).offsetParent !== null) return;
    this.box.focus({ preventScroll: true });
  }
  private myTeam(): number { return this.host?.who(this.host.me)?.[2] ?? -1; }

  /** A new online match: an empty window. Practice and Flight School never have one. */
  attach(host: ChatHost): void {
    this.detach();
    this.host = host;
    this.muted.clear();
    this.ch = CH_ALL;
    this.apply();
    this.show();
    this.system('Enter: chat · Tab: All or Team · click a name to mute, block or report.');
  }

  detach(): void {
    this.close();
    this.host = null;
    this.expand(false);
    for (const l of this.lines) l.el.remove();
    this.lines = [];
    this.root.hidden = true;
  }

  /** Re-reads the settings: on or off, opacity and text size. */
  apply(): void {
    this.root.hidden = !this.host || !this.s.chat;
    if (this.root.hidden && this.typing) this.close();
    this.root.style.setProperty('--chat-a', String(this.s.chatOpacity));
    this.root.style.fontSize = `${this.s.chatSize}px`;
  }

  open(): void {
    if (this.typing || !this.usable()) return;
    this.typing = true;
    this.openedAt = performance.now(); this.enterDown = false;
    // Whatever was held is let go, and nothing more reaches the aircraft until the box closes.
    this.input.clear();
    this.input.muted = true;
    this.relock = this.input.locked;
    if (this.relock) this.input.release();
    if (this.myTeam() < 0) this.ch = CH_ALL;
    this.row.hidden = false;
    this.box.value = '';
    this.show();
    this.box.focus();
    this.log.scrollTop = this.log.scrollHeight;
  }

  close(): void {
    if (!this.typing) return;
    this.typing = false;
    this.row.hidden = true;
    this.box.blur();
    this.input.muted = false;
    this.input.clear();
    if (this.relock && this.input.wantLock && !this.paused()) this.input.lock();
    this.relock = false;
    this.show();
  }

  private submit(): void {
    const text = this.box.value.replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
    if (text) this.host?.send({ t: 'chat', ch: this.ch, m: text });
    this.close();
  }

  private channel(ch: number): void {
    this.ch = ch === CH_TEAM && this.myTeam() >= 0 ? CH_TEAM : CH_ALL;
    this.show();
  }

  private expand(on: boolean): void {
    this.wide = on;
    if (!on) this.menu.hidden = true;
    this.show();
    if (on) this.log.scrollTop = this.log.scrollHeight;
  }

  /** Brings the window's classes and labels into line with its state. */
  private show(): void {
    const teams = this.myTeam() >= 0, live = this.typing || this.wide;
    this.root.classList.toggle('live', live);
    this.tabs[CH_TEAM].hidden = !teams;
    this.tabs.forEach((b, i) => b.classList.toggle('on', i === this.ch));
    this.label.textContent = this.ch === CH_TEAM ? 'TEAM' : 'ALL';
    this.label.className = this.ch === CH_TEAM ? 'team' : '';
    this.hint.textContent = this.typing ? 'Enter: send · Esc: close · Tab: channel' : 'Enter: chat';
    this.wideBtn.textContent = this.wide ? '▴' : '▾';
    this.wideBtn.classList.toggle('on', this.wide);
    if (!live) this.menu.hidden = true;
    this.placeAt = 0;
  }

  private add(line: HTMLElement, id: number): void {
    const stick = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 70;
    this.lines.push({ el: line, id, at: performance.now(), fade: 0 });
    while (this.lines.length > KEEP) this.lines.shift()!.el.remove();
    if (stick) this.log.scrollTop = this.log.scrollHeight;
    this.fadeAt = 0;
  }

  private system(text: string): void {
    this.add(el('div', 'chat-line chat-sys', this.log, text), -1);
  }

  /** A message from the server. */
  receive(m: { id: number; n: string; ch: number; m: string }): void {
    const host = this.host;
    if (!host || !this.s.chat || typeof m.m !== 'string') return;
    const row = host.who(m.id), name = String(row?.[1] ?? m.n ?? 'Pilot');
    if (this.muted.has(m.id) || this.blocked.has(name.toLowerCase())) return;
    const line = el('div', `chat-line${m.ch === CH_TEAM ? ' team' : ''}`, this.log);
    if (m.ch === CH_TEAM) el('span', 'chat-tag', line, 'TEAM');
    const rank = row ? RANKS[row[11]] : undefined;
    if (rank) { const badge = el('span', 'chat-rank', line, rank.mark); badge.title = rank.name; }
    const rel = relation(this.myTeam(), row?.[2] ?? -1);
    const who = el('button', `chat-who ${m.id === host.me ? 'me' : rel}`, line, name);
    if (m.id !== host.me) { who.title = 'Mute, block or report'; who.addEventListener('click', () => this.actions(m.id, name)); }
    el('span', 'chat-text', line, `: ${this.s.chatClean ? maskProfanity(m.m) : m.m}`);
    this.add(line, m.id);
  }

  /** A note from the server about this pilot's own chat. */
  note(why: string): void {
    const text = CHAT_NOTES[why as ChatNote];
    if (this.host && text) this.system(text);
  }

  private forget(id: number): void {
    this.lines = this.lines.filter((l) => { if (l.id === id) l.el.remove(); return l.id !== id; });
  }

  /** The mute, block and report buttons for one player. */
  private actions(id: number, name: string): void {
    const m = this.menu, low = name.toLowerCase();
    m.replaceChildren();
    m.hidden = false;
    this.placeAt = 0;
    if (!this.wide && !this.typing) this.expand(true);
    el('b', '', m, name);
    const act = (text: string, title: string, go: () => void): void => {
      const b = el('button', '', m, text);
      b.title = title;
      b.addEventListener('click', () => { m.hidden = true; go(); });
    };
    act('Mute', 'Hide this player\'s messages for the rest of this match', () => { this.muted.add(id); this.forget(id); this.system(`${name} is muted for this match.`); });
    act('Block', 'Hide this player\'s messages in every match', () => {
      this.blocked.add(low); saveBlocked(this.blocked);
      this.muted.add(id); this.forget(id);
      this.system(`${name} is blocked. Settings has the list of blocked players.`);
    });
    act('Report', 'Report this player\'s messages and mute them', () => { this.muted.add(id); this.forget(id); this.host?.send({ t: 'report', id }); });
    act('✕', 'Close', () => { /* just closes */ });
  }

  /** Forgets every blocked player (from Settings). */
  unblockAll(): void { this.blocked.clear(); saveBlocked([]); }
  get blockedCount(): number { return this.blocked.size; }

  /**
   * Once a frame: fades each message that has been up for the chosen number of seconds (never the header and its
   * buttons), and keeps the window on screen and clear of the map vote.
   */
  update(now: number): void {
    if (!this.host || this.root.hidden) return;
    if (this.typing && this.paused()) this.close();
    if (now >= this.fadeAt) {
      this.fadeAt = now + 250;
      const keep = this.s.chatSecs * 1000;
      let shown = 0;
      for (const l of this.lines) {
        const age = now - l.at, fade = age > keep + 650 ? 2 : age > keep ? 1 : 0;
        if (fade !== l.fade) { l.el.classList.toggle('fading', fade === 1); l.el.classList.toggle('old', fade === 2); l.fade = fade; }
        if (fade < 2) shown++;
      }
      if ((shown === 0) !== this.quiet) { this.quiet = shown === 0; this.root.classList.toggle('quiet', this.quiet); }
    }
    if (now < this.placeAt) return;
    this.placeAt = now + 400;
    const hud = this.root.parentElement, vote = hud?.querySelector<HTMLElement>('.hud-vote'), panel = hud?.querySelector<HTMLElement>('.hud-right');
    const floor = panel && !panel.hidden && panel.offsetParent ? panel.getBoundingClientRect().top : innerHeight;
    // Where the vote covers the window's usual place: under the vote while there is room for the header and the text
    // box there, else beside it if that fits on screen, else where it was (drawn over the vote, so still usable).
    let top = TOP, right = 12;
    const box = vote && !vote.hidden && vote.childElementCount > 0 ? vote.getBoundingClientRect() : null, w = this.root.offsetWidth;
    if (box && box.left < innerWidth - 12 && box.right > innerWidth - 12 - w && box.top < TOP + Math.max(this.root.offsetHeight, 60) && box.bottom > TOP) {
      if (box.bottom + 8 + 70 <= floor) top = Math.round(box.bottom + 8);
      else if (box.left - 8 - w >= 0) right = Math.round(innerWidth - box.left + 8);
    }
    top = Math.max(0, Math.min(top, Math.floor(floor - 70)));
    if (top !== this.top) { this.top = top; this.root.style.top = `${top}px`; }
    if (right !== this.right) { this.right = right; this.root.style.right = `${right}px`; }
    // The messages take whatever height is left above the weapons panel (little, on a small screen, while the vote is up).
    const room = Math.floor(floor - top - 30 - (this.typing ? 36 : 0) - (this.menu.hidden ? 0 : 34));
    if (room !== this.room) { this.room = room; this.root.style.setProperty('--chat-room', `${room < 16 ? 0 : room}px`); }
  }
}
