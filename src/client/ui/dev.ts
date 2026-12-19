/**
 * The developer's activity dashboard. Loaded only when its button is pressed, and the button is only shown to the
 * developer's account; the data behind it is refused by the server to everybody else, so this file holds no secrets.
 */
import { devGet } from '../account.ts';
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

const DAY = 86_400_000, REFRESH_MS = 15_000;
const KIND: Record<string, string> = { connect: 'Connected', reconnect: 'Reconnected', disconnect: 'Disconnected', join: 'Joined match', rejoin: 'Rejoined match', leave: 'Left match', round: 'New round' };
const HOW: Record<string, string> = { left: 'Normal', timeout: 'Timed out', lost: 'Lost connection', restart: 'Server restarted', switch: 'Signed in or out' };
const METRIC: Record<Metric, string> = { sessions: 'Sessions', players: 'Unique players', peak: 'Peak online at once' };
const MODES = ['tdm', 'ffa', 'gw', 'xmas'];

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
`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const time = (t: number): string => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const span = (ms: number): string => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`; };
const modeName = (m: string | null): string => (m ? MODE_NAME[m as GameMode] ?? m : '');
const mapName = (m: number | null): string => (m === null || m < 0 ? '' : MAP_INFO[m]?.name ?? `Map ${m}`);
const dayLabel = (d: number): string => new Date(d * DAY).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

let root: HTMLElement | null = null;

export function openDevPanel(): void {
  if (root) return;
  if (!document.getElementById('dev-css')) { const st = el('style'); st.id = 'dev-css'; st.textContent = CSS; document.head.append(st); }
  const box = root = el('div'); box.id = 'dev';
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Developer Panel');
  const tip = el('div', 'dv-tip'); tip.hidden = true;
  const state = { tab: 'log' as 'log' | 'sessions', metric: 'sessions' as Metric, table: false, q: '', from: '', to: '', mode: '', kind: '', who: '', session: '', sessionName: '', pages: 1 };
  let over: Overview | null = null, logRows: Ev[] = [], sessRows: Sess[] = [], more = false, busy = false, dead = false;

  // ---- frame ----
  const head = el('div', 'dv-head'), stamp = el('span', '', 'Loading…'), shut = el('button', '', 'Close');
  head.append(el('h2', '', 'Developer Panel · Player activity'), stamp, shut);
  const tiles = el('div', 'dv-tiles'), charts = el('div', 'dv-grid'), liveCard = el('div', 'dv-card'), listCard = el('div', 'dv-card');
  box.append(head, tiles, charts, liveCard, el('div', '', ''), listCard, tip);
  liveCard.style.marginBottom = '0.6rem';
  document.body.append(box);
  const close = (): void => { clearInterval(timer); removeEventListener('keydown', onKey, true); box.remove(); root = null; };
  const onKey = (e: KeyboardEvent): void => { if (e.code === 'Escape') { e.stopPropagation(); close(); } };
  shut.addEventListener('click', close);
  addEventListener('keydown', onKey, true);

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
  function query(before: number): string {
    const p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.from) p.set('from', String(new Date(`${state.from}T00:00`).getTime()));
    if (state.to) p.set('to', String(new Date(`${state.to}T00:00`).getTime() + DAY));
    if (state.mode) p.set('mode', state.mode);
    if (before) p.set('before', String(before));
    if (state.tab === 'log') { if (state.kind) p.set('kind', state.kind); if (state.session) p.set('s', state.session); } else if (state.who) p.set('who', state.who);
    return p.toString();
  }
  async function loadList(reset: boolean): Promise<void> {
    if (dead) return;
    try {
      if (state.tab === 'log') {
        const last = reset || !logRows.length ? 0 : logRows[logRows.length - 1].id;
        const r = await devGet<{ rows: Ev[]; more: boolean }>(`log?${query(last)}`);
        logRows = reset ? r.rows : logRows.concat(r.rows); more = r.more;
      } else {
        const last = reset || !sessRows.length ? 0 : sessRows[sessRows.length - 1].started;
        const r = await devGet<{ rows: Sess[]; more: boolean }>(`sessions?${query(last)}`);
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
    const text = (e as Error).message || 'Could not load.';
    if (/not found/i.test(text)) { dead = true; clearInterval(timer); box.replaceChildren(head, el('div', 'dv-empty', 'This panel is not available for this account.')); stamp.textContent = ''; return; }
    stamp.textContent = `${text} Retrying…`;
  }
  async function refresh(): Promise<void> {
    if (busy || dead || document.visibilityState !== 'visible') return;
    busy = true;
    try {
      over = await devGet<Overview>(`overview?tz=${-new Date().getTimezoneOffset()}`);
      drawOverview();
      stamp.textContent = `Live · updated ${new Date().toLocaleTimeString()} · refreshes every 15 s`;
      // The history refreshes too, unless more pages have been loaded or a filter is being typed.
      if (state.pages <= 1 && !(document.activeElement instanceof HTMLInputElement && listCard.contains(document.activeElement))) await loadList(true);
    } catch (e) { fail(e); } finally { busy = false; }
  }
  const timer = window.setInterval(() => void refresh(), REFRESH_MS);
  drawList();
  void refresh();
}
