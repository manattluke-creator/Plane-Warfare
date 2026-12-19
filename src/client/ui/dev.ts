/**
 * The Developer Panel: an access-code window, then the activity dashboard. Loaded only when its button is pressed.
 * The code is checked by the server alone and this file holds no secrets: what it gets back is a token that the
 * server honours for this browser until 30 minutes pass without activity.
 */
import { serverUrl } from '../net.ts';
import { MAP_INFO } from '../../shared/map.ts';
import { MODE_NAME, type GameMode } from '../../shared/protocol.ts';

interface Bar { d: number; sessions: number; players: number; peak: number }
interface Overview {
  now: number; online: number; today: { sessions: number; registered: number; peak: number }; avg: number; days: Bar[]; weeks: Bar[];
  live: { id: string; name: string; guest: boolean; since: number; mode: string; map: number }[];
  matches: { mode: string; map: number; isPublic: boolean; people: number }[];
}
interface Ev { id: number; at: number; kind: string; mode: string | null; map: number | null; how: string | null; session: string; name: string; guest: boolean }
interface Sess { id: string; name: string; guest: boolean; started: number; ended: number | null; how: string | null; reconnects: number; played: string[] }
type Metric = 'sessions' | 'players' | 'peak';

const DAY = 86_400_000, REFRESH_MS = 15_000, IDLE_MS = 30 * 60_000;
/** The browser's id for counting wrong codes: kept across refreshes, sign-ins and sign-outs (accounts never touch it). */
const DEVICE_KEY = 'planeWarfare.devDevice';
const KIND: Record<string, string> = { connect: 'Connected', reconnect: 'Reconnected', disconnect: 'Disconnected', join: 'Joined match', rejoin: 'Rejoined match', leave: 'Left match', round: 'New round' };
const HOW: Record<string, string> = { left: 'Normal', timeout: 'Timed out', lost: 'Lost connection', restart: 'Server restarted', switch: 'Signed in or out' };
const METRIC: Record<Metric, string> = { sessions: 'Sessions', players: 'Unique players', peak: 'Peak online at once' };
const MODES = ['tdm', 'ffa', 'gw', 'xmas'];
/** Why the server cannot open the panel (it never says anything about a code that works). */
const SETUP: Record<string, string> = {
  unset: 'The Developer Panel is not set up on this server.',
  short: 'The access code set on the server is too short: it needs at least 8 characters. Set a longer one and redeploy the server.',
  long: 'The access code set on the server is too long: it can have at most 128 characters. Set a shorter one and redeploy the server.',
};

const CSS = `
#dev { position: fixed; inset: 0; z-index: 60; overflow: auto; background: #0c1620; color: #e8eef4; font: 14px/1.35 system-ui, sans-serif; padding: 1rem 1.25rem 2rem; }
#dev * { box-sizing: border-box; }
#dev h2 { font-size: 1.15rem; letter-spacing: 0.04em; } #dev h3 { font-size: 0.8rem; letter-spacing: 0.08em; text-transform: uppercase; color: #9db0c2; font-weight: 700; }
#dev .dv-head { display: flex; align-items: center; gap: 0.75rem; margin-bottom: 0.9rem; } #dev .dv-head span { color: #9db0c2; font-size: 0.8rem; margin-left: auto; }
#dev button, #dev input, #dev select { font: inherit; color: inherit; background: #14222f; border: 1px solid #2b3d4f; padding: 0.3rem 0.6rem; border-radius: 4px; }
#dev button { cursor: pointer; } #dev button:hover { background: #1b2d3d; } #dev button.on { background: #338ced; border-color: #338ced; color: #fff; }
#dev .dv-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr)); gap: 0.6rem; margin-bottom: 0.9rem; }
#dev .dv-tile { background: #111e2a; border: 1px solid #22303e; border-radius: 6px; padding: 0.6rem 0.75rem; } #dev .dv-tile b { display: block; font-size: 1.6rem; line-height: 1.15; } #dev .dv-tile small { color: #9db0c2; }
#dev .dv-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr)); gap: 0.6rem; margin-bottom: 0.9rem; }
#dev .dv-card { background: #111e2a; border: 1px solid #22303e; border-radius: 6px; padding: 0.7rem 0.8rem; min-width: 0; }
#dev .dv-row { display: flex; flex-wrap: wrap; gap: 0.4rem; align-items: center; margin-bottom: 0.6rem; } #dev .dv-row h3 { margin-right: auto; }
#dev .dv-plot { position: relative; height: 9.5rem; display: flex; align-items: flex-end; gap: 2px; border-bottom: 1px solid #3a4d60; margin: 1.1rem 0 0.25rem 1.9rem; }
#dev .dv-plot::before { content: attr(data-max); position: absolute; left: -1.9rem; top: -0.55rem; width: 1.6rem; text-align: right; font-size: 0.7rem; color: #9db0c2; }
#dev .dv-plot::after { content: ''; position: absolute; inset: 0 0 auto 0; border-top: 1px dashed #22303e; }
#dev .dv-bar { flex: 1; height: 100%; display: flex; align-items: flex-end; position: relative; outline: none; }
#dev .dv-bar i { display: block; width: 100%; max-width: 2.2rem; margin: 0 auto; background: #338ced; border-radius: 4px 4px 0 0; min-height: 0; }
#dev .dv-bar:hover i, #dev .dv-bar:focus-visible i { background: #6cb0f5; }
#dev .dv-bar u { position: absolute; left: 50%; transform: translateX(-50%); text-decoration: none; font-size: 0.7rem; color: #e8eef4; white-space: nowrap; }
#dev .dv-x { display: flex; gap: 2px; margin-left: 1.9rem; } #dev .dv-x span { flex: 1; text-align: center; font-size: 0.68rem; color: #9db0c2; white-space: nowrap; overflow: visible; min-width: 0; }
#dev .dv-tip { position: fixed; z-index: 61; pointer-events: none; background: #1b2d3d; border: 1px solid #3a4d60; border-radius: 4px; padding: 0.35rem 0.55rem; font-size: 0.78rem; white-space: pre; }
#dev table { width: 100%; border-collapse: collapse; font-size: 0.82rem; } #dev th { text-align: left; color: #9db0c2; font-weight: 600; padding: 0.3rem 0.5rem; border-bottom: 1px solid #2b3d4f; white-space: nowrap; }
#dev td { padding: 0.3rem 0.5rem; border-bottom: 1px solid #1a2836; vertical-align: top; } #dev td.n { text-align: right; font-variant-numeric: tabular-nums; }
#dev a { color: #7fb8f5; cursor: pointer; text-decoration: none; } #dev a:hover { text-decoration: underline; }
#dev .dv-tag { font-size: 0.7rem; padding: 0.05rem 0.35rem; border-radius: 3px; border: 1px solid #3a4d60; color: #9db0c2; } #dev .dv-tag.reg { color: #e8eef4; border-color: #338ced; }
#dev .dv-chip { background: #1b2d3d; border: 1px solid #338ced; border-radius: 999px; padding: 0.15rem 0.6rem; font-size: 0.8rem; }
#dev .dv-empty { color: #9db0c2; padding: 0.8rem 0.5rem; } #dev .dv-scroll { overflow-x: auto; }
#dev-gate { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: rgb(6 12 18 / 0.72); font: 14px/1.35 system-ui, sans-serif; color: #e8eef4; }
#dev-gate .dg-card { width: min(22rem, calc(100% - 2rem)); display: flex; flex-direction: column; gap: 0.6rem; padding: 1.1rem 1.2rem; background: #0c1620; border: 1px solid #2b3d4f; border-top: 4px solid #338ced; border-radius: 6px; }
#dev-gate h2 { font-size: 1.1rem; } #dev-gate .dg-lead { color: #9db0c2; font-size: 0.85rem; } #dev-gate .dg-msg { min-height: 1.2em; font-size: 0.85rem; color: #ffd27a; }
#dev-gate input { font: inherit; color: inherit; background: #14222f; border: 1px solid #2b3d4f; padding: 0.45rem 0.6rem; border-radius: 4px; letter-spacing: 0.12em; }
#dev-gate input:disabled { opacity: 0.5; } #dev-gate .dg-row { display: flex; gap: 0.5rem; justify-content: flex-end; }
#dev-gate button { font: inherit; color: inherit; background: #14222f; border: 1px solid #2b3d4f; padding: 0.35rem 0.9rem; border-radius: 4px; cursor: pointer; } #dev-gate .dg-go { background: #338ced; border-color: #338ced; color: #fff; } #dev-gate button:disabled { opacity: 0.5; cursor: default; }
`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const time = (t: number): string => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const span = (ms: number): string => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`; };
const modeName = (m: string | null): string => (m ? MODE_NAME[m as GameMode] ?? m : '');
const mapName = (m: number | null): string => (m === null || m < 0 ? '' : MAP_INFO[m]?.name ?? `Map ${m}`);
const dayLabel = (d: number): string => new Date(d * DAY).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

let root: HTMLElement | null = null;
/** The unlocked panel's token, in memory only: closing the tab or reloading the page locks the panel again. */
let token = '', lastInput = 0, lastSent = 0;

class Locked extends Error {}
const deviceId = (): string => { try { return localStorage.getItem(DEVICE_KEY) ?? ''; } catch { return ''; } };

async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const url = serverUrl();
  if (!url) throw new Error('Online play has not been set up yet.');
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 20_000);
  try {
    const r = await fetch(`${url.replace(/^ws/, 'http')}/api/dev/${path}`, { method: 'POST', cache: 'no-store', signal: ctl.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device: deviceId(), ...body }) });
    const d = (await r.json()) as { ok?: boolean; error?: string; device?: string } & T;
    if (typeof d.device === 'string' && d.device) { try { localStorage.setItem(DEVICE_KEY, d.device); } catch { /* storage unavailable: the server still counts by network */ } }
    if (r.status === 401) throw new Locked(d.error || 'The Developer Panel is locked.');
    if (!r.ok || !d.ok) throw new Error(d.error || 'The server could not do that. Please try again.');
    return d;
  } catch (e) {
    if (e instanceof TypeError || (e as Error).name === 'AbortError') throw new Error('Could not reach the server. Check the connection and try again.');
    throw e;
  } finally { clearTimeout(timer); }
}

/** A dashboard request. `act`: a person asked for it (or did something since the last one), which keeps the panel open. */
function devGet<T>(path: string, params: Record<string, unknown>, act = false): Promise<T> {
  const active = act || lastInput > lastSent;
  if (active) lastSent = Date.now();
  return post<T>(path, { token, act: active, ...params });
}

function addCss(): void { if (!document.getElementById('dev-css')) { const st = el('style'); st.id = 'dev-css'; st.textContent = CSS; document.head.append(st); } }

export function openDevPanel(): void {
  if (root) return;
  if (token && Date.now() - lastInput < IDLE_MS) showPanel();
  else { token = ''; showGate(''); }
}

interface Gate { ready?: boolean; setup?: string; left: number; until: number; why: string; now: number; token?: string; wrong?: boolean }

/** The access-code window: four tries, then a 30-minute lockout counted by the server. */
function showGate(note: string): void {
  addCss();
  const box = root = el('div'); box.id = 'dev-gate';
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'dg-title');
  const form = el('form', 'dg-card'), title = el('h2', '', 'Developer Panel'), input = el('input'), msg = el('p', 'dg-msg', note), row = el('div', 'dg-row');
  const go = el('button', 'dg-go', 'Unlock'), cancel = el('button', '', 'Cancel');
  title.id = 'dg-title';
  input.type = 'password'; input.autocomplete = 'off'; input.maxLength = 128; input.placeholder = 'Access code'; input.setAttribute('aria-label', 'Access code'); input.spellcheck = false;
  msg.setAttribute('aria-live', 'polite');
  go.type = 'submit'; cancel.type = 'button';
  row.append(go, cancel);
  form.append(title, el('p', 'dg-lead', 'Enter the access code to continue.'), input, msg, row);
  box.append(form);
  document.body.append(box);
  let busy = false, tick = 0;
  const close = (): void => { clearInterval(tick); box.remove(); if (root === box) root = null; };
  const plural = (n: number): string => `${n} attempt${n === 1 ? '' : 's'} left`;
  const show = (g: Gate, text: string): void => {
    clearInterval(tick);
    const locked = g.until > g.now;
    input.disabled = go.disabled = locked || g.ready === false;
    if (!locked) { msg.textContent = text; if (!input.disabled) input.focus(); return; }
    // Counted against the server's clock, so a wrong clock on this computer changes nothing.
    const end = Date.now() + (g.until - g.now), why = g.why === 'network' ? 'Too many wrong codes from this network.' : g.why === 'server' ? 'Too many wrong codes have been tried.' : 'Locked after 4 wrong codes.';
    const draw = (): void => {
      const s = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      msg.textContent = `${why} Try again in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.`;
      if (s === 0) { clearInterval(tick); void check(); }
    };
    draw();
    tick = window.setInterval(draw, 1000);
  };
  const check = async (): Promise<void> => {
    try {
      const g = await post<Gate>('status', {});
      if (g.ready === false) { show(g, SETUP[g.setup ?? ''] ?? SETUP.unset); return; }
      show(g, note || (g.left < 4 ? plural(g.left) : ''));
    } catch (e) { msg.textContent = (e as Error).message; }
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = input.value;
    if (busy || !code.trim() || input.disabled) return;
    busy = true; go.disabled = true; msg.textContent = 'Checking…';
    void post<Gate>('unlock', { code }).then((g) => {
      input.value = '';
      if (g.token) { token = g.token; lastInput = lastSent = Date.now(); close(); showPanel(); return; }
      show(g, g.wrong ? `Incorrect code. ${plural(g.left)}.` : '');
    }, (err: unknown) => { msg.textContent = (err as Error).message; }).finally(() => { busy = false; if (root === box && !input.disabled) go.disabled = false; });
  });
  cancel.addEventListener('click', close);
  // Keys typed here are for this window only, never the game's.
  box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.code === 'Escape') close(); });
  input.focus();
  void check();
}

function showPanel(): void {
  addCss();
  const box = root = el('div'); box.id = 'dev';
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Developer Panel');
  const tip = el('div', 'dv-tip'); tip.hidden = true;
  const state = { tab: 'log' as 'log' | 'sessions', metric: 'sessions' as Metric, table: false, q: '', from: '', to: '', mode: '', kind: '', who: '', session: '', sessionName: '', pages: 1 };
  let over: Overview | null = null, logRows: Ev[] = [], sessRows: Sess[] = [], more = false, busy = false, dead = false;

  // ---- frame ----
  const head = el('div', 'dv-head'), stamp = el('span', '', 'Loading…'), lockBtn = el('button', '', 'Lock'), shut = el('button', '', 'Close');
  head.append(el('h2', '', 'Developer Panel · Player activity'), stamp, lockBtn, shut);
  const tiles = el('div', 'dv-tiles'), charts = el('div', 'dv-grid'), liveCard = el('div', 'dv-card'), listCard = el('div', 'dv-card');
  box.append(head, tiles, charts, liveCard, el('div', '', ''), listCard, tip);
  liveCard.style.marginBottom = '0.6rem';
  document.body.append(box);
  const close = (): void => { clearInterval(timer); removeEventListener('keydown', onKey, true); box.remove(); root = null; };
  const onKey = (e: KeyboardEvent): void => { if (e.code === 'Escape') { e.stopPropagation(); close(); } };
  shut.addEventListener('click', close);
  addEventListener('keydown', onKey, true);
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const) box.addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true });
  /** Locks the panel: the token is forgotten here and, when asked, at the server too. */
  const relock = (text: string, tell = false): void => { if (tell) void post('lock', { token }).catch(() => undefined); token = ''; dead = true; close(); showGate(text); };
  lockBtn.addEventListener('click', () => relock('Locked.', true));

  // ---- overview ----
  function tile(value: string, label: string): HTMLElement { const t = el('div', 'dv-tile'); t.append(el('b', '', value), el('small', '', label)); return t; }
  function chart(title: string, bars: Bar[], label: (b: Bar) => string, tick: (b: Bar) => string = label): HTMLElement {
    const card = el('div', 'dv-card'), row = el('div', 'dv-row');
    row.append(el('h3', '', `${title} · ${METRIC[state.metric]}`));
    card.append(row);
    if (state.table) {
      const wrap = el('div', 'dv-scroll'), t = el('table'), hr = el('tr');
      for (const hd of ['', 'Sessions', 'Unique players', 'Peak online']) hr.append(el('th', '', hd));
      t.append(hr);
      for (const b of [...bars].reverse()) { const tr = el('tr'); tr.append(el('td', '', label(b)), el('td', 'n', String(b.sessions)), el('td', 'n', String(b.players)), el('td', 'n', String(b.peak))); t.append(tr); }
      wrap.append(t); card.append(wrap);
      return card;
    }
    const max = Math.max(1, ...bars.map((b) => b[state.metric])), plot = el('div', 'dv-plot'), x = el('div', 'dv-x');
    plot.dataset.max = String(max);
    const top = bars.reduce((a, b) => (b[state.metric] > a[state.metric] ? b : a), bars[0]), step = Math.ceil(bars.length / 7);
    bars.forEach((b, i) => {
      const v = b[state.metric], col = el('div', 'dv-bar'), fill = el('i');
      fill.style.height = `${(v / max) * 100}%`;
      col.tabIndex = 0;
      const text = `${label(b)}\nSessions: ${b.sessions}\nUnique players: ${b.players}\nPeak online: ${b.peak}`;
      col.setAttribute('aria-label', text.replace(/\n/g, ', '));
      col.append(fill);
      // Only the tallest and the newest bar carry their number; the rest are read from the tooltip or the table.
      if (v > 0 && (b === top || i === bars.length - 1)) { const n = el('u', '', String(v)); n.style.bottom = `calc(${(v / max) * 100}% + 2px)`; col.append(n); }
      const show = (): void => { const r = col.getBoundingClientRect(); tip.textContent = text; tip.hidden = false; tip.style.left = `${Math.min(innerWidth - 170, Math.max(4, r.left + r.width / 2 - 70))}px`; tip.style.top = `${Math.max(4, r.top - 86)}px`; };
      col.addEventListener('pointerenter', show); col.addEventListener('focus', show);
      col.addEventListener('pointerleave', () => { tip.hidden = true; }); col.addEventListener('blur', () => { tip.hidden = true; });
      plot.append(col);
      x.append(el('span', '', i % step === (bars.length - 1) % step ? tick(b) : ''));
    });
    card.append(plot, x);
    return card;
  }
  function drawOverview(): void {
    const o = over;
    if (!o) return;
    tiles.replaceChildren(
      tile(String(o.online), 'Online now'), tile(String(o.matches.length), 'Active matches'), tile(String(o.today.registered), 'Registered players today'),
      tile(String(o.today.sessions), 'Sessions today'), tile(String(o.today.peak), 'Peak online today'), tile(o.avg > 0 ? span(o.avg) : '–', 'Average session · 7 days'),
    );
    const pick = el('div', 'dv-row');
    pick.style.gridColumn = '1 / -1'; pick.style.marginBottom = '0';
    pick.append(el('h3', '', 'Player activity'));
    for (const m of Object.keys(METRIC) as Metric[]) { const b = el('button', state.metric === m ? 'on' : '', METRIC[m]); b.addEventListener('click', () => { state.metric = m; drawOverview(); }); pick.append(b); }
    const tb = el('button', state.table ? 'on' : '', 'Table'); tb.setAttribute('aria-pressed', String(state.table));
    tb.addEventListener('click', () => { state.table = !state.table; drawOverview(); });
    pick.append(tb);
    tip.hidden = true;
    charts.replaceChildren(pick, chart('Daily · last 14 days', o.days, (b) => dayLabel(b.d)), chart('Weekly · last 12 weeks · weeks begin Monday', o.weeks, (b) => `Week of ${dayLabel(b.d)}`, (b) => dayLabel(b.d)));

    const row = el('div', 'dv-row'); row.append(el('h3', '', `Online now · ${o.online}`));
    liveCard.replaceChildren(row);
    if (!o.live.length) liveCard.append(el('div', 'dv-empty', 'Nobody is connected.'));
    else {
      const t = el('table'), hr = el('tr');
      for (const hd of ['Pilot', 'Type', 'Flying', 'Connected for']) hr.append(el('th', '', hd));
      t.append(hr);
      for (const p of o.live) { const tr = el('tr'); tr.append(who(p.name), kindOf(p.guest), el('td', '', p.mode ? `${modeName(p.mode)} · ${mapName(p.map)}` : 'In the menu'), el('td', '', span(o.now - p.since))); t.append(tr); }
      const wrap = el('div', 'dv-scroll'); wrap.append(t); liveCard.append(wrap);
    }
  }
  function who(name: string): HTMLElement {
    const td = el('td'), a = el('a', '', name);
    a.title = 'Session history for this pilot';
    a.addEventListener('click', () => { state.who = name; state.session = ''; state.tab = 'sessions'; void loadList(true); });
    td.append(a);
    return td;
  }
  function kindOf(guest: boolean): HTMLElement { const td = el('td'); td.append(el('span', guest ? 'dv-tag' : 'dv-tag reg', guest ? 'Guest' : 'Registered')); return td; }

  // ---- history ----
  function query(before: number): Record<string, unknown> {
    const p: Record<string, unknown> = { q: state.q, mode: state.mode, before };
    if (state.from) p.from = new Date(`${state.from}T00:00`).getTime();
    if (state.to) p.to = new Date(`${state.to}T00:00`).getTime() + DAY;
    if (state.tab === 'log') { p.kind = state.kind; p.s = state.session; } else p.who = state.who;
    return p;
  }
  async function loadList(reset: boolean, auto = false): Promise<void> {
    if (dead) return;
    try {
      if (state.tab === 'log') {
        const last = reset || !logRows.length ? 0 : logRows[logRows.length - 1].id;
        const r = await devGet<{ rows: Ev[]; more: boolean }>('log', query(last), !auto);
        logRows = reset ? r.rows : logRows.concat(r.rows); more = r.more;
      } else {
        const last = reset || !sessRows.length ? 0 : sessRows[sessRows.length - 1].started;
        const r = await devGet<{ rows: Sess[]; more: boolean }>('sessions', query(last), !auto);
        sessRows = reset ? r.rows : sessRows.concat(r.rows); more = r.more;
      }
      state.pages = reset ? 1 : state.pages + 1;
      drawList();
    } catch (e) { fail(e); }
  }
  function field<T extends HTMLInputElement | HTMLSelectElement>(input: T, key: 'q' | 'from' | 'to' | 'mode' | 'kind', label: string): T {
    input.value = state[key]; input.setAttribute('aria-label', label); input.title = label;
    input.addEventListener(input instanceof HTMLSelectElement || input.type === 'date' ? 'change' : 'input', () => { state[key] = input.value.trim(); clearTimeout(typing); typing = window.setTimeout(() => void loadList(true), 300); });
    return input;
  }
  let typing = 0;
  function options(sel: HTMLSelectElement, all: string, list: [string, string][]): HTMLSelectElement { sel.append(new Option(all, '')); for (const [v, t] of list) sel.append(new Option(t, v)); return sel; }
  function drawList(): void {
    const keep = document.activeElement instanceof HTMLInputElement && listCard.contains(document.activeElement) ? document.activeElement.dataset.k : '';
    const row = el('div', 'dv-row'), filters = el('div', 'dv-row');
    row.append(el('h3', '', 'History · newest first'));
    for (const [tab, name] of [['log', 'Activity'], ['sessions', 'Sessions']] as const) { const b = el('button', state.tab === tab ? 'on' : '', name); b.addEventListener('click', () => { state.tab = tab; void loadList(true); }); row.append(b); }
    const search = field(el('input'), 'q', 'Search by username or callsign'); search.type = 'search'; search.placeholder = 'Search pilot…'; search.maxLength = 24; search.dataset.k = 'q';
    const from = field(el('input'), 'from', 'From date'), to = field(el('input'), 'to', 'To date'); from.type = to.type = 'date';
    filters.append(search, from, to, field(options(el('select'), 'All modes', MODES.map((m) => [m, modeName(m)])), 'mode', 'Game mode'));
    if (state.tab === 'log') filters.append(field(options(el('select'), 'All events', Object.entries(KIND)), 'kind', 'Event type'));
    const chip = (text: string, clear: () => void): void => { const c = el('span', 'dv-chip', `${text}  `), x = el('a', '', '✕'); x.setAttribute('aria-label', 'Clear'); x.addEventListener('click', () => { clear(); void loadList(true); }); c.append(x); filters.append(c); };
    if (state.tab === 'sessions' && state.who) chip(`History of ${state.who}`, () => { state.who = ''; });
    if (state.tab === 'log' && state.session) chip(`One session of ${state.sessionName}`, () => { state.session = ''; });
    const wrap = el('div', 'dv-scroll'), t = el('table'), hr = el('tr');
    wrap.append(t); t.append(hr);
    if (state.tab === 'log') {
      for (const hd of ['Time', 'Pilot', 'Type', 'Event', 'Mode', 'Map', 'Detail']) hr.append(el('th', '', hd));
      for (const e of logRows) { const tr = el('tr'); tr.append(el('td', '', time(e.at)), who(e.name), kindOf(e.guest), el('td', '', KIND[e.kind] ?? e.kind), el('td', '', modeName(e.mode)), el('td', '', mapName(e.map)), el('td', '', e.how ? HOW[e.how] ?? e.how : '')); t.append(tr); }
    } else {
      for (const hd of ['Pilot', 'Type', 'Connected', 'Disconnected', 'Duration', 'Played', 'Ended', 'Reconnects', '']) hr.append(el('th', '', hd));
      for (const s of sessRows) {
        const tr = el('tr'), ev = el('td'), a = el('a', '', 'Events');
        a.addEventListener('click', () => { state.session = s.id; state.sessionName = s.name; state.tab = 'log'; void loadList(true); });
        ev.append(a);
        const played = s.played.map((p) => { const [m, at] = p.split(':'); return `${modeName(m)} (${mapName(Number(at))})`; }).join(', ');
        tr.append(who(s.name), kindOf(s.guest), el('td', '', time(s.started)), el('td', '', s.ended === null ? 'Online now' : time(s.ended)), el('td', '', span((s.ended ?? over?.now ?? Date.now()) - s.started)),
          el('td', '', played || '–'), el('td', '', s.ended === null ? '' : HOW[s.how ?? ''] ?? s.how ?? ''), el('td', 'n', String(s.reconnects)), ev);
        t.append(tr);
      }
    }
    listCard.replaceChildren(row, filters, wrap);
    if (!(state.tab === 'log' ? logRows : sessRows).length) listCard.append(el('div', 'dv-empty', 'Nothing matches.'));
    if (more) { const b = el('button', '', 'Load more'); b.style.marginTop = '0.6rem'; b.addEventListener('click', () => void loadList(false)); listCard.append(b); }
    if (keep) { const again = listCard.querySelector<HTMLInputElement>(`input[data-k="${keep}"]`); again?.focus(); again?.setSelectionRange(again.value.length, again.value.length); }
  }

  function fail(e: unknown): void {
    if (e instanceof Locked) { relock('The panel has locked. Enter the code again.'); return; }
    stamp.textContent = `${(e as Error).message || 'Could not load.'} Retrying…`;
  }
  async function refresh(): Promise<void> {
    if (busy || dead) return;
    // 30 minutes without anybody touching the panel locks it, whether or not the page is on screen.
    if (Date.now() - lastInput > IDLE_MS) { relock('Locked after 30 minutes without activity.', true); return; }
    if (document.visibilityState !== 'visible') return;
    busy = true;
    try {
      over = await devGet<Overview>('overview', { tz: -new Date().getTimezoneOffset() });
      drawOverview();
      stamp.textContent = `Live · updated ${new Date().toLocaleTimeString()} · refreshes every 15 s`;
      // The history refreshes too, unless more pages have been loaded or a filter is being typed.
      if (state.pages <= 1 && !(document.activeElement instanceof HTMLInputElement && listCard.contains(document.activeElement))) await loadList(true, true);
    } catch (e) { fail(e); } finally { busy = false; }
  }
  const timer = window.setInterval(() => void refresh(), REFRESH_MS);
  drawList();
  void refresh();
}
