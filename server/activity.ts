/**
 * The developer's activity log: who connected to the multiplayer server, when, for how long, what they
 * played and how the connection ended. It records only a callsign, whether the pilot is registered, times,
 * modes and maps: never a password, an address, a location, anything about the device, or a chat message.
 * AI pilots have no connection and are never seen here. Writes are batched so a free database can sleep.
 */
import { randomBytes } from 'node:crypto';
import type { Sql } from './db.ts';

export const RECONNECT_MS = 120_000, KEEP_DAYS = 90, DAY_MS = 86_400_000, HOUR_MS = 3_600_000;
const BEAT_MS = 60_000, MAX_BUFFER = 5000, PAGE = 100, DAYS = 14, WEEKS = 12;

/** left: closed normally. timeout: stopped answering. lost: dropped without a goodbye. restart: the server stopped. switch: signed in or out. */
export type EndHow = 'left' | 'timeout' | 'lost' | 'restart' | 'switch';
export const ACT_KINDS = ['connect', 'reconnect', 'disconnect', 'join', 'rejoin', 'leave', 'round'] as const;
export type ActKind = (typeof ACT_KINDS)[number];
const MODES = ['tdm', 'ffa', 'gw', 'xmas'];

interface Sess {
  id: string; key: string; account: string | null; name: string; guest: boolean;
  started: number; ended: number | null; how: EndHow | null; reconnects: number; played: string[];
  /** Where the pilot is flying right now ('' in the menu). */
  mode: string; map: number;
}
interface Ev { id: number; session: string; at: number; kind: ActKind; mode: string | null; map: number | null; how: string | null }

export interface ActEvent { id: number; at: number; kind: ActKind; mode: string | null; map: number | null; how: string | null; session: string; name: string; guest: boolean }
export interface ActSession { id: string; name: string; guest: boolean; started: number; ended: number | null; how: string | null; reconnects: number; played: string[] }
export interface ActBar { d: number; sessions: number; players: number; peak: number }
export interface ActOverview {
  now: number; online: number;
  today: { sessions: number; registered: number; peak: number };
  /** Average length, in ms, of the sessions of the last seven days. */
  avg: number;
  days: ActBar[]; weeks: ActBar[];
  live: { id: string; name: string; guest: boolean; since: number; mode: string; map: number }[];
}
export interface LogFilter { q?: string; from?: number; to?: number; mode?: string; kind?: string; session?: string; before?: number }
export interface SessionFilter { q?: string; who?: string; from?: number; to?: number; mode?: string; before?: number }

const num = (v: unknown): number => Number(v ?? 0) || 0;
const int = (v: unknown, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Math.floor(Number(v) || 0)));
const like = (q: unknown): string => { const s = String(q ?? '').trim().toLowerCase().slice(0, 24); return s ? `%${s.replace(/[\\%_]/g, '\\$&')}%` : ''; };

export class Activity {
  private sql: Sql | null = null;
  private now: () => number;
  private open = new Map<string, Sess>();
  /** Sessions that ended a moment ago, by identity: the same pilot coming straight back carries on with theirs. */
  private recent = new Map<string, Sess>();
  private dirty = new Map<string, Sess>();
  private events: Ev[] = [];
  private peaks = new Map<number, number>();
  private lastId = 0;
  private beat = 0;
  private top = { hour: -1, n: 0 };
  private writing: Promise<void> = Promise.resolve();

  constructor(now: () => number = Date.now) { this.now = now; }

  /** People connected right now. */
  get online(): number { return this.open.size; }

  /** Starts keeping the log in the database. Sessions a crash left open are closed at the last moment the server was known to be up. */
  async use(sql: Sql): Promise<void> {
    const alive = num((await sql.query(`SELECT v FROM server_settings WHERE k = 'act_alive'`)).rows[0]?.v);
    const { rows } = await sql.query('SELECT id, account, name, guest, started, reconnects, played FROM act_sessions WHERE ended IS NULL');
    for (const r of rows) {
      const id = String(r.id);
      if (this.open.has(id)) continue;
      const started = num(r.started);
      const s: Sess = { id, key: '', account: r.account ? String(r.account) : null, name: String(r.name), guest: r.guest === true, started, ended: Math.max(started, alive), how: 'restart', reconnects: num(r.reconnects), played: String(r.played ?? '').split(',').filter(Boolean), mode: '', map: -1 };
      this.dirty.set(id, s);
      this.note(s, 'disconnect', '', -1, 'restart', s.ended!);
    }
    this.sql = sql;
    await this.purge();
    await this.flush();
  }

  /**
   * A pilot has connected and said who they are. `key` tells one identity from another and is never stored;
   * `account` is the registered account's id, or null for a guest.
   */
  begin(key: string, account: string | null, name: string): string {
    const t = this.now(), old = this.recent.get(key);
    let s: Sess;
    if (old && old.ended !== null && t - old.ended <= RECONNECT_MS) {
      this.recent.delete(key);
      s = old; s.ended = null; s.how = null; s.reconnects++; s.name = name;
      this.note(s, 'reconnect');
    } else {
      s = { id: randomBytes(9).toString('base64url'), key, account, name, guest: !account, started: t, ended: null, how: null, reconnects: 0, played: [], mode: '', map: -1 };
      this.note(s, 'connect');
    }
    this.open.set(s.id, s);
    this.dirty.set(s.id, s);
    this.peak();
    return s.id;
  }

  /** The most people connected at once in each hour: noted as they connect, and again as each hour they stay on begins. */
  private peak(): void {
    const hour = Math.floor(this.now() / HOUR_MS);
    if (hour !== this.top.hour) this.top = { hour, n: 0 };
    if (this.open.size > this.top.n) { this.top.n = this.open.size; this.peaks.set(hour, this.open.size); }
  }

  rename(id: string | null, name: string): void {
    const s = id ? this.open.get(id) : undefined;
    if (s && s.name !== name) { s.name = name; this.dirty.set(s.id, s); }
  }

  /** Joined a match, came back to one, left it, or flew on into its next round. */
  event(id: string | null, kind: 'join' | 'rejoin' | 'leave' | 'round', mode: string, map: number): void {
    const s = id ? this.open.get(id) : undefined;
    if (!s) return;
    if (kind === 'leave') { s.mode = ''; s.map = -1; } else {
      s.mode = mode; s.map = map;
      const tag = `${mode}:${map}`;
      if (!s.played.includes(tag) && s.played.length < 40) { s.played.push(tag); this.dirty.set(s.id, s); }
    }
    this.note(s, kind, mode, map);
  }

  end(id: string | null, how: EndHow): void {
    const s = id ? this.open.get(id) : undefined;
    if (!s) return;
    this.open.delete(s.id);
    s.ended = this.now(); s.how = how;
    this.note(s, 'disconnect', s.mode, s.map, how);
    s.mode = ''; s.map = -1;
    this.dirty.set(s.id, s);
    if (how !== 'restart' && how !== 'switch') this.recent.set(s.key, s);
  }

  /** The server is stopping: everybody's session ends here. */
  stop(): Promise<void> {
    for (const id of [...this.open.keys()]) this.end(id, 'restart');
    return this.flush();
  }

  private note(s: Sess, kind: ActKind, mode = '', map = -1, how: string | null = null, at = this.now()): void {
    // Ids rise with the clock, so the newest event is always the highest; an id is never used twice, so writing one again changes nothing.
    this.lastId = Math.max(this.lastId + 1, this.now() * 1000);
    this.events.push({ id: this.lastId, session: s.id, at, kind, mode: mode || null, map: mode && map >= 0 ? map : null, how });
    if (this.events.length > MAX_BUFFER) this.events.splice(0, this.events.length - MAX_BUFFER);
  }

  /** Writes what has happened since the last call. A failed write is kept and tried again next time. */
  flush(): Promise<void> {
    this.writing = this.writing.then(() => this.write()).catch(() => { /* kept for the next attempt */ });
    return this.writing;
  }

  private async write(): Promise<void> {
    const t = this.now(), sql = this.sql;
    for (const [k, s] of this.recent) if (t - (s.ended ?? 0) > RECONNECT_MS) this.recent.delete(k);
    if (!sql) {
      // No database (yet): only what is still open is worth holding on to.
      for (const [id, s] of this.dirty) if (s.ended !== null && this.dirty.size > 500) this.dirty.delete(id);
      return;
    }
    this.peak();
    const sess = [...this.dirty.values()], evs = this.events, peaks = [...this.peaks];
    if (!sess.length && !evs.length && !peaks.length && (this.open.size === 0 || t - this.beat < BEAT_MS)) return;
    this.dirty = new Map(); this.events = []; this.peaks = new Map();
    try {
      if (sess.length) {
        await sql.query(
          `INSERT INTO act_sessions (id, account, name, guest, started, ended, how, reconnects, played)
           SELECT id, account, name, guest, started, ended, how, reconnects, played
           FROM jsonb_to_recordset($1::jsonb) AS x(id text, account text, name text, guest boolean, started bigint, ended bigint, how text, reconnects int, played text)
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, ended = EXCLUDED.ended, how = EXCLUDED.how, reconnects = EXCLUDED.reconnects, played = EXCLUDED.played`,
          [JSON.stringify(sess.map((s) => ({ id: s.id, account: s.account, name: s.name, guest: s.guest, started: s.started, ended: s.ended, how: s.how, reconnects: s.reconnects, played: s.played.join(',') })))]);
      }
      if (evs.length) {
        await sql.query(
          `INSERT INTO act_events (id, session, at, kind, mode, map, how)
           SELECT id, session, at, kind, mode, map, how
           FROM jsonb_to_recordset($1::jsonb) AS x(id bigint, session text, at bigint, kind text, mode text, map smallint, how text)
           ON CONFLICT (id) DO NOTHING`, [JSON.stringify(evs)]);
      }
      if (peaks.length) {
        await sql.query(
          `INSERT INTO act_peaks (hour, peak) SELECT hour, peak FROM jsonb_to_recordset($1::jsonb) AS x(hour int, peak int)
           ON CONFLICT (hour) DO UPDATE SET peak = GREATEST(act_peaks.peak, EXCLUDED.peak)`, [JSON.stringify(peaks.map(([hour, peak]) => ({ hour, peak })))]);
      }
      await sql.query(`INSERT INTO server_settings (k, v) VALUES ('act_alive', $1::text) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`, [String(t)]);
      this.beat = t;
    } catch (e) {
      for (const s of sess) if (!this.dirty.has(s.id)) this.dirty.set(s.id, s);
      this.events = evs.concat(this.events).slice(-MAX_BUFFER);
      for (const [h, p] of peaks) this.peaks.set(h, Math.max(p, this.peaks.get(h) ?? 0));
      throw e;
    }
  }

  /** Detailed activity is kept for 90 days and no longer. */
  async purge(): Promise<void> {
    const sql = this.sql;
    if (!sql) return;
    const cut = this.now() - KEEP_DAYS * DAY_MS;
    await sql.query('DELETE FROM act_events WHERE at < $1::bigint', [cut]);
    await sql.query('DELETE FROM act_sessions WHERE COALESCE(ended, started) < $1::bigint', [cut]);
    await sql.query('DELETE FROM act_peaks WHERE hour < $1::int', [Math.floor(cut / HOUR_MS)]);
  }

  private async db(): Promise<Sql> {
    await this.flush();
    if (!this.sql) throw new Error('The activity log has no database.');
    return this.sql;
  }

  /** Today's figures and the graphs, with days cut at the viewer's own midnight (`tz` = minutes east of UTC). */
  async overview(tz: unknown): Promise<ActOverview> {
    const sql = await this.db();
    const off = int(tz, -840, 840) * 60_000, t = this.now(), day = Math.floor((t + off) / DAY_MS), start = (d: number): number => d * DAY_MS - off;
    // Weeks start on Monday (day 0 of the calendar was a Thursday).
    const week = Math.floor((day + 3) / 7), firstDay = (week - WEEKS + 1) * 7 - 3, from = start(firstDay);
    const [tot, daily, weekly, peaks] = await Promise.all([
      sql.query(
        `SELECT count(*) FILTER (WHERE started >= $1::bigint)::int AS n, count(DISTINCT account) FILTER (WHERE started >= $1::bigint)::int AS reg,
                COALESCE(avg(COALESCE(ended, $3::bigint) - started), 0)::float8 AS avg
         FROM act_sessions WHERE started >= $2::bigint`, [start(day), start(day - 6), t]),
      sql.query(
        `SELECT ((started + $2::bigint) / 86400000)::int AS d, count(*)::int AS sessions,
                (count(DISTINCT account) + count(DISTINCT CASE WHEN guest THEN lower(name) END))::int AS players
         FROM act_sessions WHERE started >= $1::bigint GROUP BY 1`, [start(day - DAYS + 1), off]),
      sql.query(
        `SELECT ((((started + $2::bigint) / 86400000) + 3) / 7)::int AS w, count(*)::int AS sessions,
                (count(DISTINCT account) + count(DISTINCT CASE WHEN guest THEN lower(name) END))::int AS players
         FROM act_sessions WHERE started >= $1::bigint GROUP BY 1`, [from, off]),
      sql.query(`SELECT ((hour::bigint * 3600000 + $2::bigint) / 86400000)::int AS d, max(peak)::int AS peak FROM act_peaks WHERE hour >= $1::int GROUP BY 1`, [Math.floor(from / HOUR_MS), off]),
    ]);
    const peakOf = new Map(peaks.rows.map((r) => [num(r.d), num(r.peak)]));
    const days: ActBar[] = [], weeks: ActBar[] = [];
    for (let d = day - DAYS + 1; d <= day; d++) {
      const r = daily.rows.find((x) => num(x.d) === d);
      days.push({ d, sessions: num(r?.sessions), players: num(r?.players), peak: peakOf.get(d) ?? 0 });
    }
    for (let w = week - WEEKS + 1; w <= week; w++) {
      const r = weekly.rows.find((x) => num(x.w) === w);
      let peak = 0;
      for (let d = w * 7 - 3; d < w * 7 + 4; d++) peak = Math.max(peak, peakOf.get(d) ?? 0);
      weeks.push({ d: w * 7 - 3, sessions: num(r?.sessions), players: num(r?.players), peak });
    }
    return {
      now: t, online: this.open.size,
      today: { sessions: num(tot.rows[0]?.n), registered: num(tot.rows[0]?.reg), peak: Math.max(peakOf.get(day) ?? 0, this.open.size) },
      avg: num(tot.rows[0]?.avg), days, weeks,
      live: [...this.open.values()].sort((a, b) => b.started - a.started).map((s) => ({ id: s.id, name: s.name, guest: s.guest, since: s.started, mode: s.mode, map: s.map })),
    };
  }

  /** Events, newest first. `before` continues an earlier page from its last id. */
  async log(f: LogFilter): Promise<{ rows: ActEvent[]; more: boolean }> {
    const sql = await this.db();
    const mode = MODES.includes(String(f.mode)) ? String(f.mode) : '', kind = (ACT_KINDS as readonly string[]).includes(String(f.kind)) ? String(f.kind) : '';
    const { rows } = await sql.query(
      `SELECT e.id, e.at, e.kind, e.mode, e.map, e.how, e.session, s.name, s.guest
       FROM act_events e JOIN act_sessions s ON s.id = e.session
       WHERE ($1::text = '' OR lower(s.name) LIKE $1::text) AND e.at >= $2::bigint AND e.at < $3::bigint AND ($4::text = '' OR e.mode = $4::text)
         AND ($5::text = '' OR e.kind = $5::text) AND ($6::text = '' OR e.session = $6::text) AND ($7::bigint = 0 OR e.id < $7::bigint)
       ORDER BY e.id DESC LIMIT $8::int`,
      [like(f.q), num(f.from), num(f.to) || Number.MAX_SAFE_INTEGER, mode, kind, String(f.session ?? '').slice(0, 24), Math.max(0, num(f.before)), PAGE + 1]);
    return {
      more: rows.length > PAGE,
      rows: rows.slice(0, PAGE).map((r) => ({ id: num(r.id), at: num(r.at), kind: String(r.kind) as ActKind, mode: r.mode ? String(r.mode) : null, map: r.map === null || r.map === undefined ? null : num(r.map), how: r.how ? String(r.how) : null, session: String(r.session), name: String(r.name), guest: r.guest === true })),
    };
  }

  /** Sessions, newest first; `who` is one pilot's exact name, for their history. */
  async sessions(f: SessionFilter): Promise<{ rows: ActSession[]; more: boolean }> {
    const sql = await this.db();
    const mode = MODES.includes(String(f.mode)) ? String(f.mode) : '';
    const { rows } = await sql.query(
      `SELECT id, name, guest, started, ended, how, reconnects, played FROM act_sessions
       WHERE ($1::text = '' OR lower(name) LIKE $1::text) AND ($2::text = '' OR lower(name) = $2::text) AND started >= $3::bigint AND started < $4::bigint
         AND ($5::text = '' OR (',' || played) LIKE '%,' || $5::text || ':%') AND ($6::bigint = 0 OR started < $6::bigint)
       ORDER BY started DESC, id DESC LIMIT $7::int`,
      [like(f.q), String(f.who ?? '').trim().toLowerCase().slice(0, 24), num(f.from), num(f.to) || Number.MAX_SAFE_INTEGER, mode, Math.max(0, num(f.before)), PAGE + 1]);
    return {
      more: rows.length > PAGE,
      rows: rows.slice(0, PAGE).map((r) => ({ id: String(r.id), name: String(r.name), guest: r.guest === true, started: num(r.started), ended: r.ended === null || r.ended === undefined ? null : num(r.ended), how: r.how ? String(r.how) : null, reconnects: num(r.reconnects), played: String(r.played ?? '').split(',').filter(Boolean) })),
    };
  }
}
