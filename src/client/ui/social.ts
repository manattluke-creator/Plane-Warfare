/** The Squadron & Friends panel: friends, parties, squadrons, squadron leaderboards and privacy. For registered pilots; guests are pointed at the Account panel. */
import { rankOf } from '../../shared/ranks.ts';
import {
  PARTY_MAX, ROLE_NAMES, ROLE_OFFICER, ROLE_OWNER, SQUAD_BOARDS, SQUAD_MAX,
  type FriendRow, type Presence, type SocialState, type SquadBoardId, type SquadCard, type SquadRow,
} from '../../shared/social.ts';
import * as acct from '../account.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const el = (tag: string, text = '', cls = '', into?: HTMLElement): HTMLElement => {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  into?.appendChild(e);
  return e;
};
const num = (v: number): string => Math.round(v).toLocaleString('en-US');
const message = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');
const STATUS: Record<Presence, string> = { off: 'Offline', on: 'In the menu', game: 'In a match' };
type Tab = 'friends' | 'party' | 'squad' | 'top' | 'privacy';

export interface SocialHost {
  alert(text: string): void;
  ask(text: string, yes: string): Promise<boolean>;
  /** Joins the match a friend is flying in. */
  joinFriend(name: string): void;
  openAccount(): void;
  /** True while this pilot is in a match (so invitations wait rather than interrupt). */
  flying(): boolean;
}

export class SocialPanel {
  private host: SocialHost;
  private tab: Tab = 'friends';
  private state: SocialState | null = null;
  private found: string[] | null = null;
  private squads: SquadRow[] | null = null;
  private board: SquadBoardId = 'xp';
  private card: SquadCard | null = null;
  private timer = 0;
  private req = 0;
  private asking = false;

  constructor(host: SocialHost) {
    this.host = host;
    for (const b of $('so-tab').querySelectorAll('button')) b.addEventListener('click', () => { this.tab = b.dataset.v as Tab; this.card = null; this.error(''); this.render(); if (this.tab === 'top') void this.loadTop(); if (this.tab === 'squad') void this.loadMine(); });
    $('so-signin').addEventListener('click', () => this.host.openAccount());
    acct.onSession(() => { this.state = null; this.card = null; this.badge(); if (!$('panel-social').hidden) this.open('social'); });
  }

  /** Called whenever a menu panel opens: this one keeps itself fresh while it is on screen. */
  open(name: string): void {
    clearInterval(this.timer);
    if (name !== 'social') return;
    const signed = !!acct.session();
    $('so-guest').hidden = signed;
    $('so-body').hidden = !signed;
    if (!signed) return;
    this.render();
    void this.refresh();
    this.timer = window.setInterval(() => { if ($('panel-social').hidden) clearInterval(this.timer); else if (document.visibilityState === 'visible') void this.refresh(); }, 12_000);
  }

  /** Opens straight on the squadron leaderboards. */
  showTop(): void {
    if (!acct.session()) return;
    this.tab = 'top'; this.card = null;
    this.render();
    void this.loadTop();
  }

  /** The server says something changed (a request, an invitation, a party move): look again, and offer a party invitation at once. */
  nudge(kind: string | undefined, from: string | undefined): void {
    if (!acct.session()) return;
    void this.refresh().then(async () => {
      if (kind !== 'party' || !from || this.asking || this.host.flying() || !this.state?.partyInvites.includes(from)) return;
      this.asking = true;
      const yes = await this.host.ask(`${from} has invited you to their party. Party members go into matches together.`, 'Join party');
      this.asking = false;
      await this.send(yes ? 'party/accept' : 'party/decline', { name: from });
    });
  }

  private async refresh(): Promise<void> {
    const req = ++this.req;
    try {
      const s = await acct.api<SocialState>('social');
      if (req !== this.req) return;
      this.state = s;
      this.badge();
      if (!$('panel-social').hidden) this.render();
    } catch (e) { if (req === this.req && !this.state && !$('panel-social').hidden) this.error(message(e)); }
  }

  /** How many things are waiting for an answer, shown on the menu button. */
  private badge(): void {
    const s = this.state, n = s ? s.inbound.length + s.partyInvites.length + s.squadInvites.length : 0;
    $('nav-social').textContent = n > 0 ? String(n) : '';
  }

  private error(text: string): void { $('so-error').textContent = text; $('so-error').hidden = !text; }

  /** One change on the server, then a fresh look at everything. */
  private async send(path: string, body: Record<string, unknown> = {}, sure = ''): Promise<boolean> {
    if (sure && !await this.host.ask(sure, 'Yes')) return false;
    this.error('');
    try {
      await acct.api(path, body);
      if (path.startsWith('sq/')) { this.card = null; this.squads = null; void this.loadMine(); }
      await this.refresh();
      return true;
    } catch (e) { this.error(message(e)); return false; }
  }

  private button(text: string, into: HTMLElement, fn: () => void, cls = 'small'): HTMLButtonElement {
    const b = el('button', text, cls, into) as HTMLButtonElement;
    b.addEventListener('click', fn);
    return b;
  }
  /** One line of a list: a label on the left, buttons on the right. */
  private line(into: HTMLElement, label: string, note = '', cls = ''): HTMLElement {
    const row = el('div', '', `so-line ${cls}`, into), text = el('div', '', 'so-who', row);
    el('b', label, '', text);
    if (note) el('span', note, 'muted', text);
    return el('div', '', 'so-acts', row);
  }
  /** A text box with a button; Enter presses the button. */
  private entry(into: HTMLElement, placeholder: string, go: string, max: number, fn: (v: string) => void): HTMLInputElement {
    const row = el('div', '', 'row so-entry', into), input = el('input', '', '', row) as HTMLInputElement;
    input.placeholder = placeholder; input.maxLength = max; input.autocomplete = 'off'; input.spellcheck = false;
    const act = (): void => { const v = input.value.trim(); if (v) fn(v); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') act(); e.stopPropagation(); });
    this.button(go, row, act);
    return input;
  }

  private render(): void {
    for (const b of $('so-tab').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === this.tab);
    const s = this.state, view = $('so-view');
    $('so-state').textContent = s?.squad ? `[${s.squad.tag}] ${s.squad.name}` : '';
    // A box being typed in is left alone by the regular refresh.
    if (view.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement && document.activeElement.value) return;
    view.replaceChildren();
    if (!s) { el('p', 'Loading…', 'muted', view); return; }
    if (this.tab === 'friends') this.friends(view, s);
    else if (this.tab === 'party') this.party(view, s);
    else if (this.tab === 'squad') this.squad(view, s);
    else if (this.tab === 'top') this.top(view, s);
    else this.privacy(view, s);
  }

  // ---- friends ---------------------------------------------------------------------------------

  private person(into: HTMLElement, f: FriendRow, s: SocialState): void {
    const acts = this.line(into, f.name, f.status === 'game' && f.where ? f.where : STATUS[f.status], `st-${f.status}`);
    if (f.joinable) this.button('Join match', acts, () => this.host.joinFriend(f.name));
    const inParty = s.party?.members.some((m) => m.name === f.name), asked = s.party?.invited.includes(f.name);
    if (f.status !== 'off' && !inParty && (!s.party || s.party.leader === acct.session()?.name)) this.button(asked ? 'Invited' : 'Invite to party', acts, () => void this.send('party/invite', { name: f.name })).disabled = !!asked;
    if (f.friend) this.button('Remove', acts, () => void this.send('unfriend', { name: f.name }, `Remove ${f.name} from your friends?`));
    else this.button('Add friend', acts, () => void this.send('friend', { name: f.name }));
    this.button('Block', acts, () => void this.send('block', { name: f.name }, `Block ${f.name}? They will not be able to send you requests or invitations.`));
  }

  private friends(view: HTMLElement, s: SocialState): void {
    this.entry(view, 'Find a pilot by username', 'Search', 16, (v) => {
      void acct.api<{ names: string[] }>(`find?u=${encodeURIComponent(v)}`).then((r) => { this.found = r.names; this.error(''); this.render(); }, (e) => this.error(message(e)));
    });
    if (this.found) {
      if (!this.found.length) el('p', 'No registered pilot has a username starting with that.', 'muted', view);
      for (const name of this.found) {
        const isFriend = s.friends.some((f) => f.name === name), asked = s.outbound.includes(name);
        const acts = this.line(view, name, isFriend ? 'Already a friend' : asked ? 'Request sent' : '');
        if (!isFriend && !asked) this.button('Add friend', acts, () => void this.send('friend', { name }));
      }
    }
    if (s.inbound.length || s.outbound.length) el('h3', 'Requests', '', view);
    for (const name of s.inbound) {
      const acts = this.line(view, name, 'wants to be friends');
      this.button('Accept', acts, () => void this.send('friend', { name }));
      this.button('Decline', acts, () => void this.send('unfriend', { name }));
      this.button('Block', acts, () => void this.send('block', { name }, `Block ${name}?`));
    }
    for (const name of s.outbound) this.button('Cancel', this.line(view, name, 'request sent'), () => void this.send('unfriend', { name }));
    el('h3', `Friends (${s.friends.length})`, '', view);
    if (!s.friends.length) el('p', 'No friends yet. Search for a pilot by username to send a request.', 'muted', view);
    const order: Presence[] = ['game', 'on', 'off'];
    for (const f of [...s.friends].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.name.localeCompare(b.name))) this.person(view, f, s);
    if (s.mates.length) el('h3', 'Squadron mates', '', view);
    for (const f of s.mates) this.person(view, f, s);
  }

  // ---- party -----------------------------------------------------------------------------------

  private party(view: HTMLElement, s: SocialState): void {
    for (const from of s.partyInvites) {
      const acts = this.line(view, from, 'invited you to their party');
      this.button('Join party', acts, () => void this.send('party/accept', { name: from }));
      this.button('Decline', acts, () => void this.send('party/decline', { name: from }));
    }
    const p = s.party, me = acct.session()?.name;
    if (!p) {
      el('p', `You are not in a party. Invite friends or squadron mates who are online from the Friends tab: up to ${PARTY_MAX} pilots go into matches together.`, 'muted', view);
      return;
    }
    el('h3', `Party (${p.members.length} / ${PARTY_MAX})`, '', view);
    for (const m of p.members) {
      const acts = this.line(view, m.name, `${m.name === p.leader ? 'Leader · ' : ''}${STATUS[m.status]}`, `st-${m.status}`);
      if (p.leader === me && m.name !== me) this.button('Remove', acts, () => void this.send('party/kick', { name: m.name }));
    }
    for (const name of p.invited) {
      const acts = this.line(view, name, 'invited, yet to answer');
      if (p.leader === me) this.button('Cancel', acts, () => void this.send('party/kick', { name }));
    }
    this.button('Leave party', el('div', '', 'row', view), () => void this.send('party/leave'));
    el('p', p.leader === me ? 'You lead: when you press Quick Play, create a room or join one, the party follows you in. The party is kept on one team where the sides allow.'
      : `${p.leader} leads: when they enter a match you follow automatically from the menu. Quick Play also takes you to the party's match.`, 'muted', view);
  }

  // ---- squadrons -------------------------------------------------------------------------------

  private async loadMine(): Promise<void> {
    const name = this.state?.squad?.name;
    if (!name || this.card) return;
    try { this.card = await acct.api<SquadCard>(`squad?n=${encodeURIComponent(name)}`); if (this.tab === 'squad') this.render(); } catch (e) { this.error(message(e)); }
  }
  private async view(name: string): Promise<void> {
    try { this.card = await acct.api<SquadCard>(`squad?n=${encodeURIComponent(name)}`); this.tab = 'squad'; this.error(''); this.render(); } catch (e) { this.error(message(e)); }
  }

  private showCard(view: HTMLElement, c: SquadCard, s: SocialState): void {
    const mine = s.squad?.name === c.name, role = mine ? s.squad!.role : -1, me = acct.session()?.name;
    const head = el('div', '', 'so-card', view);
    el('h3', `[${c.tag}] ${c.name}`, '', head);
    el('p', `${c.members.length} / ${SQUAD_MAX} pilots · ${c.open ? 'Anyone may join' : 'Invitation or approval only'} · founded ${new Date(c.created).toLocaleDateString()}`, 'muted', head);
    const stats = el('div', '', 'lb-stats', head);
    for (const [label, v] of [['Squadron XP', c.totals.xp], ['Victories', c.totals.wins], ['Ground War victories', c.totals.gw], ['Eliminations', c.totals.kills], ['Ground targets', c.totals.targets]] as const) {
      const d = el('div', '', '', stats); el('span', label, '', d); el('b', num(v), '', d);
    }
    el('p', 'Totals count what pilots earned in online matches while flying for the squadron.', 'muted', head);
    for (const m of c.members) {
      const acts = this.line(view, `${rankOf(m.xp).mark} ${m.name}`, `${ROLE_NAMES[m.role] ?? 'Member'} · ${num(m.gave)} XP for the squadron`);
      if (!mine || m.name === me) continue;
      if (role === ROLE_OWNER) {
        this.button(m.role === ROLE_OFFICER ? 'Make member' : 'Make officer', acts, () => void this.send('sq/role', { name: m.name, role: m.role === ROLE_OFFICER ? 0 : ROLE_OFFICER }));
        this.button('Make owner', acts, () => void this.send('sq/role', { name: m.name, role: ROLE_OWNER }, `Hand the squadron over to ${m.name}? You become an officer.`));
      }
      if (role > m.role && role >= ROLE_OFFICER) this.button('Remove', acts, () => void this.send('sq/kick', { name: m.name }, `Remove ${m.name} from the squadron?`));
    }
    if (mine && role >= ROLE_OFFICER) {
      for (const name of c.requests ?? []) {
        const acts = this.line(view, name, 'asks to join');
        this.button('Approve', acts, () => void this.send('sq/answer', { name, ok: true }));
        this.button('Decline', acts, () => void this.send('sq/answer', { name, ok: false }));
      }
      for (const name of c.invited ?? []) this.button('Cancel', this.line(view, name, 'invited, yet to answer'), () => void this.send('sq/answer', { name, ok: false }));
      if (c.members.length < SQUAD_MAX) this.entry(view, 'Invite a pilot by username', 'Invite', 16, (v) => void this.send('sq/invite', { name: v }));
    }
    const foot = el('div', '', 'row', view);
    if (mine) {
      if (role === ROLE_OWNER) this.button(c.open ? 'Make invitation-only' : 'Let anyone join', foot, () => void this.send('sq/open', { open: !c.open }));
      this.button('Leave squadron', foot, () => void this.send('sq/leave', {}, c.members.length === 1 ? 'You are the last pilot: leaving closes the squadron. Leave?' : role === ROLE_OWNER ? 'Leave the squadron? Its longest-serving officer or member becomes the owner.' : 'Leave the squadron?'));
    } else {
      if (!s.squad && c.members.length < SQUAD_MAX) this.button(c.open || s.squadInvites.some((i) => i.name === c.name) ? 'Join' : 'Ask to join', foot, () => void this.send('sq/join', { name: c.name }).then((ok) => { if (ok && !this.state?.squad) this.host.alert('Your request has been sent to the squadron\'s officers.'); }));
      this.button('Back', foot, () => { this.card = null; this.render(); void this.loadMine(); });
    }
  }

  private squad(view: HTMLElement, s: SocialState): void {
    // The pilot's own squadron, or another one opened from a search or the leaderboard.
    if (this.card) { this.showCard(view, this.card, s); return; }
    if (s.squad) { el('p', 'Loading…', 'muted', view); void this.loadMine(); return; }
    for (const i of s.squadInvites) {
      const acts = this.line(view, `[${i.tag}] ${i.name}`, 'has invited you');
      this.button('Join', acts, () => void this.send('sq/join', { name: i.name }));
      this.button('View', acts, () => void this.view(i.name));
      this.button('Decline', acts, () => void this.send('sq/forget', { name: i.name }));
    }
    el('h3', 'Join a squadron', '', view);
    this.entry(view, 'Squadron name or tag', 'Find', 20, (v) => {
      void acct.api<{ rows: SquadRow[] }>(`squads?b=xp&q=${encodeURIComponent(v)}`).then((r) => { this.squads = r.rows; this.error(r.rows.length ? '' : 'No squadron has a name or tag starting with that.'); this.render(); }, (e) => this.error(message(e)));
    });
    for (const r of this.squads ?? []) this.button('View', this.line(view, `[${r.tag}] ${r.name}`, `${r.members} / ${SQUAD_MAX} pilots · ${r.open ? 'open' : 'invitation only'}`), () => void this.view(r.name));
    el('h3', 'Start a squadron', '', view);
    const form = el('div', '', 'so-form', view);
    const name = el('input', '', '', form) as HTMLInputElement, tag = el('input', '', 'so-tag', form) as HTMLInputElement, open = el('select', '', '', form) as HTMLSelectElement;
    name.placeholder = 'Squadron name'; name.maxLength = 20; tag.placeholder = 'TAG'; tag.maxLength = 4;
    for (const i of [name, tag]) { i.autocomplete = 'off'; i.spellcheck = false; i.addEventListener('keydown', (e) => e.stopPropagation()); }
    for (const [v, label] of [['0', 'Invitation only'], ['1', 'Anyone may join']]) { const o = el('option', label, '', open) as HTMLOptionElement; o.value = v; }
    this.button('Create', form, () => void this.send('sq/create', { name: name.value, tag: tag.value, open: open.value === '1' }));
    el('p', `Up to ${SQUAD_MAX} pilots. The tag (2 to 4 letters or numbers) is shown beside your name in matches.`, 'muted', view);
  }

  private async loadTop(): Promise<void> {
    try { this.squads = (await acct.api<{ rows: SquadRow[] }>(`squads?b=${this.board}`)).rows; if (this.tab === 'top') this.render(); } catch (e) { this.error(message(e)); }
  }

  private top(view: HTMLElement, s: SocialState): void {
    const seg = el('div', '', 'seg wrap', view), def = SQUAD_BOARDS.find((b) => b.id === this.board)!;
    for (const b of SQUAD_BOARDS) this.button(b.name, seg, () => { this.board = b.id; this.squads = null; this.render(); void this.loadTop(); }, b.id === this.board ? 'on' : '');
    el('p', def.note, 'muted', view);
    if (!this.squads) { el('p', 'Loading…', 'muted', view); return; }
    if (!this.squads.length) { el('p', 'No squadrons yet. Start the first one from the Squadron tab.', 'muted', view); return; }
    const table = el('table', '', 'rooms lb', view), head = el('tr', '', '', el('thead', '', '', table)), body = el('tbody', '', '', table);
    for (const h of ['#', 'Squadron', 'Pilots', def.unit]) el('th', h, '', head);
    this.squads.forEach((r, i) => {
      const tr = el('tr', '', r.name === s.squad?.name ? 'me' : '', body);
      el('td', String(i + 1), '', tr);
      const link = el('button', `[${r.tag}] ${r.name}`, 'link', el('td', '', '', tr));
      link.addEventListener('click', () => void this.view(r.name));
      el('td', `${r.members} / ${SQUAD_MAX}`, '', tr);
      el('td', num(r.v), '', tr);
    });
  }

  // ---- privacy ---------------------------------------------------------------------------------

  private privacy(view: HTMLElement, s: SocialState): void {
    const p = { ...s.prefs }, save = (): void => void this.send('prefs', p);
    const tick = (label: string, key: 'requests' | 'status' | 'join'): void => {
      const l = el('label', '', 'check', view), box = el('input', '', '', l) as HTMLInputElement;
      box.type = 'checkbox'; box.checked = p[key];
      box.addEventListener('change', () => { p[key] = box.checked; save(); });
      l.append(` ${label}`);
    };
    tick('Other pilots may send me friend requests', 'requests');
    tick('Friends can see when I am online and what I am flying in', 'status');
    tick('Friends can join the match I am in', 'join');
    const l = el('label', 'Party invitations from ', 'check', view), sel = el('select', '', '', l) as HTMLSelectElement;
    for (const [v, label] of [['0', 'friends and squadron mates'], ['1', 'friends only'], ['2', 'nobody']]) { const o = el('option', label, '', sel) as HTMLOptionElement; o.value = v; }
    sel.value = String(p.invites);
    sel.addEventListener('change', () => { p.invites = Number(sel.value); save(); });
    el('h3', `Blocked pilots (${s.blocked.length})`, '', view);
    this.entry(view, 'Block a pilot by username', 'Block', 16, (v) => void this.send('block', { name: v }));
    if (!s.blocked.length) el('p', 'Nobody is blocked. A blocked pilot cannot send you friend requests or invitations, and is not told.', 'muted', view);
    for (const name of s.blocked) this.button('Unblock', this.line(view, name), () => void this.send('block', { name, on: false }));
    el('p', 'There is no text or voice chat in Plane Warfare.', 'muted', view);
  }
}
