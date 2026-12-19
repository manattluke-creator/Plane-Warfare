/** The Account and Leaderboards panels of the main menu, and the rank shown beside the coin balance. */
import { BOARDS, BOARD_PAGE, KD_MIN_MATCHES, SPANS, type BoardDef, type BoardPage, type BoardRow, type PilotCard, type Span } from '../../shared/boards.ts';
import { rankOf } from '../../shared/ranks.ts';
import { RankBar, nameplate } from './rank.ts';
import * as acct from '../account.ts';
import { onProfile, profile } from '../profile.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const el = (tag: string, text = '', cls = ''): HTMLElement => {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const num = (v: number): string => Math.round(v).toLocaleString('en-US');
const message = (e: unknown): string => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');

export interface AccountHost {
  /** Says hello to the server again, so it switches to the account (or back to the guest). */
  relink(): void;
  alert(text: string): void;
  ask(text: string, yes: string): Promise<boolean>;
  /** The guest callsign from settings, shown again after logging out. */
  callsign(): string;
  /** Opens the Ranks & Rewards panel. */
  openRanks(): void;
}

type Tab = 'login' | 'register' | 'recover';
const TAB_TEXT: Record<Tab, { go: string; pass: string; note: string }> = {
  login: { go: 'Log in', pass: 'Password', note: 'Logging in loads your account on this computer. Guest progress on this browser stays here and can be moved into the account once.' },
  register: { go: 'Create account', pass: 'Password (8 characters or more)', note: 'Progress you have made as a guest on this browser moves into the new account. If anything fails, your guest progress stays exactly as it is.' },
  recover: { go: 'Set new password', pass: 'New password (8 characters or more)', note: 'Enter the recovery code you were shown when you created the account. It works once and you get a new one.' },
};

export class AccountPanels {
  private host: AccountHost;
  private tab: Tab = 'login';
  private working = false;
  private board: BoardDef = BOARDS[0];
  private span: Span = 'all';
  private page = 1;
  private req = 0;
  private warned = false;
  private bar: RankBar; private cardBar: RankBar;

  constructor(host: AccountHost) {
    this.host = host;
    for (const b of $('acct-tab').querySelectorAll('button')) b.addEventListener('click', () => this.setTab(b.dataset.v as Tab));
    $<HTMLFormElement>('acct-form').addEventListener('submit', (e) => { e.preventDefault(); void this.submit(); });
    $('acct-code-done').addEventListener('click', () => { $('acct-code-box').hidden = true; this.show(); });
    $('acct-code-copy').addEventListener('click', () => { void navigator.clipboard?.writeText($('acct-code-text').textContent ?? '').then(() => { $('acct-code-copy').textContent = 'Copied'; }, () => { /* select and copy by hand */ }); });
    $('acct-logout').addEventListener('click', () => void this.leave(false));
    $('acct-logout-all').addEventListener('click', () => void this.leave(true));
    $('acct-pass-go').addEventListener('click', () => void this.manage('password'));
    $('acct-newcode').addEventListener('click', () => void this.manage('code'));
    $('acct-delete').addEventListener('click', () => void this.manage('delete'));
    $('acct-move-go').addEventListener('click', () => void this.move());

    const boards = $('lb-board'), spans = $('lb-span');
    for (const b of BOARDS) {
      const btn = el('button', b.name) as HTMLButtonElement;
      btn.addEventListener('click', () => { this.board = b; this.page = 1; void this.showBoard(); });
      boards.append(btn);
    }
    for (const s of SPANS) {
      const btn = el('button', s.name) as HTMLButtonElement;
      btn.addEventListener('click', () => { this.span = s.id; this.page = 1; void this.showBoard(); });
      spans.append(btn);
    }
    $('lb-prev').addEventListener('click', () => { this.page--; void this.showBoard(); });
    $('lb-next').addEventListener('click', () => { this.page++; void this.showBoard(); });
    $('lb-card-close').addEventListener('click', () => { $('lb-card').hidden = true; });
    this.bar = new RankBar($('acct-bar'));
    this.cardBar = new RankBar($('lb-card-bar'));
    $('acct-ranks').addEventListener('click', () => this.host.openRanks());

    onProfile(() => this.chrome());
    acct.onSession((why) => {
      if (why === 'expired') this.host.alert('You have been signed out on this computer (the password was changed, or the session ended). Your account is safe: log in again to use it. Until then you are playing as a guest.');
      if (why === 'unavailable') {
        if (!this.warned) this.host.alert('The account service is not answering right now. You are playing as a guest for the moment; your account progress is safe and will be back when it answers.');
        this.warned = true;
        return;
      }
      this.chrome();
      this.show();
      if (why !== 'in') this.host.relink();
    });
    this.setTab('login');
    this.chrome();
  }

  /** Called when one of the two panels is opened. */
  open(name: string): void {
    if (name === 'account') this.show();
    if (name === 'leaders') { $('lb-card').hidden = true; void this.showBoard(); }
  }

  /** Shows the signed-out form on the given tab (the welcome invitation leads here). */
  start(tab: 'login' | 'register'): void {
    this.setTab(tab);
    $<HTMLInputElement>('acct-user').focus();
  }

  /** Menu items that depend on accounts: shown only when the server offers them, or when signed in. */
  private chrome(): void {
    const p = profile(), s = acct.session(), on = !!p?.accounts || !!s;
    $('nav-accounts').hidden = !on;
    $('nav-account-who').textContent = s ? '✓' : '';
    const name = $<HTMLInputElement>('name');
    name.disabled = !!s;
    name.value = s ? s.name : this.host.callsign();
    name.title = s ? 'Signed in: you fly under your account name' : '';
    // A guest may not borrow a registered pilot's name; say what they will be called instead.
    const call = !s && p?.call && name.value.trim().toLowerCase() === p.call.replace(/-(guest|G)$/, '').toLowerCase() ? p.call : '';
    $('name-note').hidden = !call;
    $('name-note').textContent = call ? `That name belongs to a registered pilot. Online you fly as ${call}. Log in if it is yours.` : '';
    // The pilot's own profile: banner, title and rank progress, for guests and accounts alike.
    $('acct-profile').hidden = !p;
    if (p) {
      nameplate($('acct-plate'), s ? s.name : this.host.callsign(), p.cos, rankOf(p.stats?.xp ?? 0).mark);
      this.bar.set(p.stats?.xp ?? 0);
    }
  }

  // ---- account ------------------------------------------------------------------------------

  private setTab(tab: Tab): void {
    this.tab = tab;
    for (const b of $('acct-tab').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === tab);
    const t = TAB_TEXT[tab];
    $('acct-go').textContent = t.go;
    $('acct-pass-label').textContent = t.pass;
    $('acct-note').textContent = t.note;
    $('acct-code-field').hidden = tab !== 'recover';
    $('acct-pass2-field').hidden = tab === 'login';
    $<HTMLInputElement>('acct-pass').autocomplete = tab === 'login' ? 'current-password' : 'new-password';
    this.error('');
  }

  private error(text: string, id = 'acct-error'): void {
    $(id).textContent = text;
    $(id).hidden = !text;
  }

  private show(): void {
    const s = acct.session(), code = !$('acct-code-box').hidden;
    $('acct-out').hidden = !!s || code;
    $('acct-in').hidden = !s || code;
    $('acct-state').textContent = s ? `Signed in as ${s.name}` : 'Playing as a guest';
    if (!s || code || $('panel-account').hidden) return;
    $('acct-summary').textContent = `${s.name}: your coins, upgrades, paint, missions and records are kept on the server. Log in on any computer to use them.`;
    $('acct-move').hidden = true;
    this.error('', 'acct-in-error');
    void acct.me().then((me) => {
      if (acct.session()?.name !== me.name || !me.guest) return;
      $('acct-move-text').textContent = `This browser also holds guest progress: ${num(me.guest.coins)} coins, ${num(me.guest.kills)} eliminations, ${num(me.guest.xp)} XP. You can move it into your account once. Upgrades and paint are combined; coins and records are added.`;
      $('acct-move').hidden = false;
    }, () => { /* offered again next time the panel opens */ });
  }

  private async run(button: string, errorId: string, job: () => Promise<void>): Promise<void> {
    if (this.working) return;
    this.working = true;
    const b = $<HTMLButtonElement>(button), label = b.textContent;
    b.disabled = true; b.textContent = 'Please wait…';
    this.error('', errorId);
    try { await job(); } catch (e) { this.error(message(e), errorId); } finally {
      b.disabled = false; b.textContent = label;
      this.working = false;
    }
  }

  private submit(): Promise<void> {
    return this.run('acct-go', 'acct-error', async () => {
      const user = $<HTMLInputElement>('acct-user').value.trim(), pass = $<HTMLInputElement>('acct-pass'), pass2 = $<HTMLInputElement>('acct-pass2');
      if (!user || !pass.value) throw new Error('Enter your username and password.');
      if (this.tab !== 'login' && pass.value !== pass2.value) throw new Error('The two passwords are not the same.');
      let code = '', moved = false;
      if (this.tab === 'login') await acct.login(user, pass.value);
      else if (this.tab === 'recover') code = await acct.recover(user, $<HTMLInputElement>('acct-code').value, pass.value);
      else ({ recovery: code, migrated: moved } = await acct.register(user, pass.value));
      pass.value = pass2.value = $<HTMLInputElement>('acct-code').value = '';
      if (code) this.showCode(code, this.tab === 'register'
        ? `Account created. ${moved ? 'Your guest progress is now in your account.' : 'You are signed in.'}`
        : 'Your password has been changed and every other device was signed out.');
      this.host.relink();
      this.show();
    });
  }

  private showCode(code: string, lead: string): void {
    $('acct-code-lead').textContent = lead;
    $('acct-code-text').textContent = code;
    $('acct-code-copy').textContent = 'Copy';
    $('acct-code-box').hidden = false;
    $('acct-out').hidden = $('acct-in').hidden = true;
  }

  private async leave(everywhere: boolean): Promise<void> {
    if (everywhere && !(await this.host.ask('Log out of your account on every computer?', 'Log out everywhere'))) return;
    await this.run(everywhere ? 'acct-logout-all' : 'acct-logout', 'acct-in-error', () => acct.logout(everywhere));
  }

  private async manage(what: 'password' | 'code' | 'delete'): Promise<void> {
    const current = $<HTMLInputElement>('acct-current'), next = $<HTMLInputElement>('acct-new');
    if (!current.value) { this.error('Enter your current password first.', 'acct-in-error'); current.focus(); return; }
    if (what === 'delete' && !(await this.host.ask('Delete your account for good? Your coins, upgrades, paint and records will be erased and cannot be brought back.', 'Delete my account'))) return;
    await this.run(what === 'password' ? 'acct-pass-go' : what === 'code' ? 'acct-newcode' : 'acct-delete', 'acct-in-error', async () => {
      if (what === 'password') {
        await acct.changePassword(current.value, next.value);
        this.host.alert('Password changed. Other computers were signed out.');
      } else if (what === 'code') {
        this.showCode(await acct.newRecoveryCode(current.value), 'This is your new recovery code. The old one no longer works.');
      } else {
        await acct.deleteAccount(current.value);
        this.host.alert('Your account has been deleted. You are playing as a guest.');
      }
      current.value = next.value = '';
    });
  }

  private async move(): Promise<void> {
    if (!(await this.host.ask('Move this browser\'s guest progress into your account? This can be done once and cannot be undone.', 'Move it'))) return;
    await this.run('acct-move-go', 'acct-in-error', async () => {
      await acct.transfer();
      $('acct-move').hidden = true;
      this.host.alert('Done. The guest progress from this browser is now part of your account.');
    });
  }

  // ---- leaderboards -------------------------------------------------------------------------

  private value(r: BoardRow): string {
    return this.board.id === 'kd' ? `${r.v.toFixed(2)}  (${num(r.kills)} / ${num(r.deaths)})` : `${num(r.v)} ${this.board.unit}`;
  }

  private async showBoard(): Promise<void> {
    const req = ++this.req, body = $('lb-rows'), empty = $('lb-empty');
    [...$('lb-board').children].forEach((b, i) => b.classList.toggle('on', BOARDS[i] === this.board));
    [...$('lb-span').children].forEach((b, i) => b.classList.toggle('on', SPANS[i].id === this.span));
    $('lb-note').textContent = this.board.id === 'kd' ? `${this.board.note} Pilots are ranked after ${KD_MIN_MATCHES[this.span]} finished matches${this.span === 'all' ? '' : this.span === 'day' ? ' today' : ' this week'}.` : this.board.note;
    $('lb-unit').textContent = this.board.id === 'kd' ? 'K/D (kills / deaths)' : this.board.name;
    let d: BoardPage;
    try { d = await acct.board(this.board.id, this.span, this.page); } catch (e) {
      if (req !== this.req) return;
      body.replaceChildren();
      empty.textContent = message(e); empty.hidden = false;
      $('lb-pager').hidden = true; $('lb-me').textContent = '';
      return;
    }
    if (req !== this.req) return;
    this.page = d.page;
    const mine = acct.session()?.name;
    body.replaceChildren(...d.rows.map((r, i) => {
      const place = (d.page - 1) * BOARD_PAGE + i + 1, rank = rankOf(r.xp), tr = el('tr', '', `${place <= 3 ? `top top${place}` : ''}${r.name === mine ? ' me' : ''}`);
      const badge = el('td', rank.mark, 'lb-mark');
      badge.title = rank.name;
      tr.append(el('td', String(place)), el('td', r.name), badge, el('td', this.value(r)));
      tr.title = 'Show this pilot\'s profile';
      tr.addEventListener('click', () => void this.showPilot(r.name));
      return tr;
    }));
    empty.hidden = d.rows.length > 0;
    empty.textContent = this.span === 'all' ? 'Nobody is on this board yet. Be the first.' : `Nobody has scored on this board ${this.span === 'day' ? 'today' : 'this week'} yet.`;
    $('lb-pager').hidden = d.pages <= 1;
    $('lb-page').textContent = `Page ${d.page} of ${d.pages} · top ${d.total}`;
    $<HTMLButtonElement>('lb-prev').disabled = d.page <= 1;
    $<HTMLButtonElement>('lb-next').disabled = d.page >= d.pages;
    const h = Math.floor(d.resets / 3_600_000), m = Math.ceil((d.resets % 3_600_000) / 60_000);
    $('lb-resets').textContent = d.resets > 0 ? `Starts again in ${h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${m}m`} (00:00 UTC)` : '';
    const me = $('lb-me');
    if (!mine || !d.me) me.textContent = 'Log in or create an account (it is free and optional) to appear on the leaderboards.';
    else if (d.me.rank > 0) me.textContent = `Your place: #${d.me.rank} · ${this.value(d.me)}`;
    else me.textContent = this.board.id === 'kd' ? `You are not ranked here yet: finish ${KD_MIN_MATCHES[this.span]} online matches (you have ${d.me.matches}).` : 'You are not on this board yet: nothing recorded for it in this period.';
    me.classList.toggle('ranked', !!d.me && d.me.rank > 0);
  }

  private async showPilot(name: string): Promise<void> {
    let c: PilotCard;
    try { c = await acct.pilot(name); } catch (e) { this.host.alert(message(e)); return; }
    const s = c.stats;
    nameplate($('lb-card-name'), c.name, c.cos, rankOf(s.xp).mark);
    this.cardBar.set(s.xp, false);
    const rows: [string, string][] = [
      ['Eliminations', num(s.kills)], ['Against real pilots', num(s.pvp)], ['Against AI and others', num(s.kills - s.pvp)],
      ['Shot down', num(s.deaths)], ['Kill/death ratio', (s.kills / Math.max(s.deaths, 1)).toFixed(2)], ['Assists', num(s.assists)],
      ['Ground targets', num(s.targets)], ['Matches won', `${num(s.wins)} of ${num(s.matches)}`], ['Best kill streak', num(s.best)], ['Multi-target bonuses', num(s.multi ?? 0)],
      ['Ground War victories', num(s.gw ?? 0)], ['Ground War objectives', num(s.obj ?? 0)],
      ['Coins earned', num(s.earned)], ['Joined', new Date(c.joined).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })],
    ];
    $('lb-card-stats').replaceChildren(...rows.map(([k, v]) => { const d = el('div'); d.append(el('span', k), el('b', v)); return d; }));
    $('lb-card').hidden = false;
    $('lb-card').scrollIntoView({ block: 'nearest' });
  }
}
