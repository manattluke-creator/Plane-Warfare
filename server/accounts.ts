/**
 * Optional player accounts: a username and a password, nothing else. No e-mail address or other
 * personal detail is ever asked for or stored. Passwords are kept only as salted scrypt hashes,
 * session tokens and recovery codes only as SHA-256 digests, so a copy of the database signs nobody in.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { BOARD_SIZE, KD_MIN_MATCHES, type BoardId, type BoardRow, type PilotCard, type Span } from '../src/shared/boards.ts';
import { BOT_NAMES } from '../src/shared/bots.ts';
import { sanitizeName } from '../src/shared/protocol.ts';
import { cleanWorn, rankIndex } from '../src/shared/ranks.ts';
import type { Sql } from './db.ts';
import { weekOf } from './profile.ts';

export interface Session { id: string; name: string }
export interface SignedIn extends Session { token: string }
export interface GuestSave { id: string; save: string }

/** A refusal that is safe to show to the player. */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const SESSION_MS = 90 * 86_400_000, SESSION_CACHE_MS = 5 * 60_000, MAX_SESSIONS = 10;
const BOARD_CACHE_MS = 60_000;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RESERVED = new Set(['admin', 'administrator', 'moderator', 'mod', 'system', 'server', 'guest', 'pilot', 'bot', 'owner', 'staff', 'support', 'planewarfare', 'plane_warfare', 'null', 'undefined', ...BOT_NAMES.map((n) => n.toLowerCase())]);
const COMMON = new Set(['password', 'password1', 'password12', 'password123', '12345678', '123456789', '1234567890', '87654321', 'qwertyui', 'qwertyuiop', 'qwerty123', 'iloveyou', 'abcdefgh', 'abcd1234', 'abc12345', '1q2w3e4r', 'letmein1', 'football', 'baseball', 'basketball', 'minecraft', 'planewarfare', 'welcome1', 'sunshine', 'princess', 'trustno1', 'superman', 'changeme']);

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const newId = (): string => randomBytes(12).toString('base64url');

// ---- passwords ------------------------------------------------------------------------------------
// scrypt at N=2^15, r=8, p=1 (32 MB per hash). Hashes run one at a time so a burst of sign-ins can
// neither exhaust the small server's memory nor starve the game loop; beyond a short queue they are refused.
const KDF = { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };
let waiting = 0, chain: Promise<unknown> = Promise.resolve();

function kdf(password: string, salt: Buffer): Promise<Buffer> {
  if (waiting >= 16) return Promise.reject(new ApiError(503, 'The server is busy. Please try again in a moment.'));
  waiting++;
  const run = (): Promise<Buffer> => new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, 32, KDF, (err, key) => (err ? reject(err) : resolve(key)));
  });
  const out = chain.then(run, run);
  chain = out.catch(() => { /* the caller sees the failure */ });
  return out.finally(() => { waiting--; });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `s1$${salt.toString('base64url')}$${(await kdf(password, salt)).toString('base64url')}`;
}

const DUMMY = `s1$${randomBytes(16).toString('base64url')}$${randomBytes(32).toString('base64url')}`;

/** Takes the same time whether or not the stored record is real, so timing says nothing about which usernames exist. */
export async function checkPassword(password: string, stored: string | undefined): Promise<boolean> {
  const [tag, salt, hash] = (stored ?? DUMMY).split('$');
  if (tag !== 's1' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url'), got = await kdf(password, Buffer.from(salt, 'base64url'));
  return stored !== undefined && want.length === got.length && timingSafeEqual(want, got);
}

export function cleanUsername(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!/^[A-Za-z0-9_]{3,16}$/.test(s) || !/[A-Za-z]/.test(s)) throw new ApiError(400, 'Usernames are 3 to 16 letters, numbers or underscores, with at least one letter.');
  if (RESERVED.has(s.toLowerCase()) || sanitizeName(s) !== s) throw new ApiError(400, 'That username is not available. Please choose another.');
  return s;
}

export function cleanPassword(raw: unknown, username: string): string {
  if (typeof raw !== 'string' || raw.length < 8) throw new ApiError(400, 'Passwords need at least 8 characters.');
  if (raw.length > 128) throw new ApiError(400, 'Passwords can be at most 128 characters.');
  const low = raw.toLowerCase();
  if (low === username.toLowerCase() || COMMON.has(low) || /^(.)\1+$/.test(raw)) throw new ApiError(400, 'That password is too easy to guess. Please choose another.');
  return raw;
}

function newRecoveryCode(): string {
  const bytes = randomBytes(16);
  let code = '';
  for (let i = 0; i < 16; i++) code += (i > 0 && i % 4 === 0 ? '-' : '') + CODE_CHARS[bytes[i] % CODE_CHARS.length];
  return code;
}
const recoveryHash = (code: string): string => sha(`pw-recovery:${code.toUpperCase().replace(/[^A-Z0-9]/g, '')}`);

// ---- rate limiting --------------------------------------------------------------------------------

export class Limiter {
  private hits = new Map<string, number[]>();

  private recent(key: string, ms: number): number[] {
    const now = Date.now(), list = (this.hits.get(key) ?? []).filter((t) => now - t < ms);
    if (list.length) this.hits.set(key, list); else this.hits.delete(key);
    return list;
  }
  /** True while fewer than `max` events were recorded under this key in the window. */
  under(key: string, max: number, ms: number): boolean { return this.recent(key, ms).length < max; }
  add(key: string): void {
    if (this.hits.size > 50_000) this.hits.clear();
    const list = this.hits.get(key);
    if (list) list.push(Date.now()); else this.hits.set(key, [Date.now()]);
  }
  /** Counts the event and reports whether it is still within the limit. */
  take(key: string, max: number, ms: number): boolean {
    if (!this.under(key, max, ms)) return false;
    this.add(key);
    return true;
  }
  clear(key: string): void { this.hits.delete(key); }
  sweep(): void { for (const key of [...this.hits.keys()]) this.recent(key, 3_600_000); }
}

const MIN = 60_000;
const SLOW_DOWN = 'Too many attempts. Please wait a few minutes and try again.';

export class Accounts {
  /** Guest identities already moved into an account; their old saves are no longer honoured. */
  readonly claimed = new Set<string>();
  /** Every registered username, lower case: a guest may not fly under one of them. */
  private names = new Set<string>();
  private sql: Sql;
  private limits = new Limiter();
  private sessions = new Map<string, { s: Session; until: number }>();
  private boards = new Map<string, { at: number; rows: BoardRow[] }>();
  private places = new Map<string, { at: number; n: number }>();
  private pilots = new Map<string, { at: number; card: PilotCard | null }>();
  private busy = new Set<string>();

  constructor(sql: Sql) { this.sql = sql; }

  async init(): Promise<void> {
    for (const r of (await this.sql.query('SELECT guest FROM migrations')).rows) this.claimed.add(String(r.guest));
    for (const r of (await this.sql.query('SELECT uname FROM accounts')).rows) this.names.add(String(r.uname));
    await this.tidy();
  }

  /** Housekeeping, run occasionally: forgets expired sessions and old rate-limit records. */
  async tidy(): Promise<void> {
    this.limits.sweep();
    const now = Date.now();
    for (const [k, v] of this.sessions) if (v.until < now) this.sessions.delete(k);
    for (const cache of [this.boards, this.places, this.pilots]) for (const [k, v] of cache) if (now - v.at > BOARD_CACHE_MS) cache.delete(k);
    await this.sql.query('DELETE FROM sessions WHERE expires < $1', [now]);
  }

  /** General cap on account and leaderboard requests from one address (a whole school may share one). */
  allow(ip: string): boolean { return this.limits.take(`api:${ip}`, 600, MIN); }

  // ---- registration and signing in ---------------------------------------------------------------

  /**
   * Creates an account. When `guest` is given and that guest identity has never been moved before,
   * the account starts with `guestBody` and the move is recorded, all in one statement: either the
   * account exists with the progress in it, or nothing changed at all.
   */
  async register(ip: string, rawName: unknown, rawPassword: unknown, guest: GuestSave | null, guestBody: Record<string, unknown> | null, freshBody: Record<string, unknown>): Promise<SignedIn & { recovery: string; migrated: boolean }> {
    // A whole class may register from one school address, so the cap is on accounts actually created.
    if (!this.limits.take(`try:${ip}`, 300, 60 * MIN) || !this.limits.under(`reg:${ip}`, 60, 60 * MIN) || !this.limits.under('reg:*', 500, 60 * MIN)) throw new ApiError(429, 'Too many new accounts from this network just now. Please try again later.');
    const name = cleanUsername(rawName), password = cleanPassword(rawPassword, name), uname = name.toLowerCase();
    if ((await this.sql.query('SELECT 1 FROM accounts WHERE uname = $1', [uname])).rows.length) throw new ApiError(409, 'That username is already taken.');
    const pass = await hashPassword(password), id = newId(), token = randomBytes(32).toString('base64url'), recovery = newRecoveryCode(), now = Date.now();
    let rows: Record<string, unknown>[];
    try {
      ({ rows } = await this.sql.query(
        `WITH mig AS (
           INSERT INTO migrations (guest, account, save, at)
           SELECT $7::text, $1::text, $8::text, $6::bigint WHERE $7::text IS NOT NULL
           ON CONFLICT (guest) DO NOTHING RETURNING guest
         ), acc AS (
           INSERT INTO accounts (id, username, uname, pass, recovery, profile, rev, guest, created, updated)
           SELECT $1::text, $2::text, $3::text, $4::text, $5::text,
                  CASE WHEN EXISTS (SELECT 1 FROM mig) THEN $9::jsonb ELSE $10::jsonb END,
                  0, (SELECT guest FROM mig), $6::bigint, $6::bigint
           RETURNING guest
         ), ses AS (
           INSERT INTO sessions (token, account, created, expires) SELECT $11::text, $1::text, $6::bigint, $12::bigint FROM acc
         )
         SELECT guest FROM acc`,
        [id, name, uname, pass, recoveryHash(recovery), now, guest?.id ?? null, guest?.save ?? '', JSON.stringify(guestBody ?? freshBody), JSON.stringify(freshBody), sha(token), now + SESSION_MS],
      ));
    } catch (e) {
      if ((e as { code?: string }).code === '23505' || /duplicate key|unique constraint/i.test(String((e as Error).message))) throw new ApiError(409, 'That username is already taken.');
      throw e;
    }
    this.limits.add(`reg:${ip}`); this.limits.add('reg:*');
    const migrated = !!guest && rows[0]?.guest === guest.id;
    if (migrated) this.claimed.add(guest.id);
    this.names.add(uname);
    return { id, name, token, recovery, migrated };
  }

  async login(ip: string, rawName: unknown, rawPassword: unknown): Promise<SignedIn> {
    const uname = (typeof rawName === 'string' ? rawName.trim() : '').toLowerCase().slice(0, 32), password = typeof rawPassword === 'string' ? rawPassword.slice(0, 128) : '';
    if (!this.limits.take(`login:${ip}`, 150, 10 * MIN) || !this.limits.under(`fail:${uname}`, 8, 15 * MIN)) throw new ApiError(429, `${SLOW_DOWN} If you forgot your password, use your recovery code.`);
    const row = (await this.sql.query('SELECT id, username, pass FROM accounts WHERE uname = $1', [uname])).rows[0];
    if (!(await checkPassword(password, row ? String(row.pass) : undefined)) || !row) {
      this.limits.add(`fail:${uname}`);
      throw new ApiError(401, 'Wrong username or password.');
    }
    this.limits.clear(`fail:${uname}`);
    const s = { id: String(row.id), name: String(row.username) };
    return { ...s, token: await this.open(s) };
  }

  private async open(s: Session): Promise<string> {
    const token = randomBytes(32).toString('base64url'), now = Date.now();
    await this.sql.query('INSERT INTO sessions (token, account, created, expires) VALUES ($1, $2, $3, $4)', [sha(token), s.id, now, now + SESSION_MS]);
    // A pilot keeps at most a handful of signed-in devices; the oldest are signed out.
    await this.sql.query('DELETE FROM sessions WHERE account = $1 AND token NOT IN (SELECT token FROM sessions WHERE account = $1 ORDER BY created DESC LIMIT $2)', [s.id, MAX_SESSIONS]);
    this.forget(s.id);
    return token;
  }

  /** The account a session token belongs to, or null when it is unknown or has ended. Throws if the database cannot be reached. */
  async resolve(token: unknown): Promise<Session | null> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 64) return null;
    const key = sha(token), now = Date.now(), hit = this.sessions.get(key);
    if (hit && hit.until > now) return hit.s;
    const row = (await this.sql.query('SELECT s.account, s.expires, a.username FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.token = $1 AND s.expires > $2', [key, now])).rows[0];
    if (!row) { this.sessions.delete(key); return null; }
    const s = { id: String(row.account), name: String(row.username) };
    if (this.sessions.size > 5000) this.sessions.clear();
    this.sessions.set(key, { s, until: now + SESSION_CACHE_MS });
    // Sessions in regular use keep renewing themselves.
    if (Number(row.expires) - now < SESSION_MS / 2) await this.sql.query('UPDATE sessions SET expires = $2 WHERE token = $1', [key, now + SESSION_MS]);
    return s;
  }

  async need(token: unknown): Promise<Session> {
    const s = await this.resolve(token);
    if (!s) throw new ApiError(401, 'You are signed out. Please log in again.');
    return s;
  }

  private forget(id: string): void { for (const [k, v] of this.sessions) if (v.s.id === id) this.sessions.delete(k); }

  async logout(token: string, everywhere: boolean): Promise<Session | null> {
    const s = await this.resolve(token);
    if (!s) return null;
    if (everywhere) await this.sql.query('DELETE FROM sessions WHERE account = $1', [s.id]);
    else await this.sql.query('DELETE FROM sessions WHERE token = $1', [sha(token)]);
    this.forget(s.id);
    return s;
  }

  /** Confirms the account's password before a sensitive change; wrong guesses are limited per account. */
  private async confirm(s: Session, rawPassword: unknown): Promise<void> {
    if (!this.limits.under(`pw:${s.id}`, 8, 15 * MIN)) throw new ApiError(429, SLOW_DOWN);
    const row = (await this.sql.query('SELECT pass FROM accounts WHERE id = $1', [s.id])).rows[0];
    if (!(await checkPassword(typeof rawPassword === 'string' ? rawPassword.slice(0, 128) : '', row ? String(row.pass) : undefined))) {
      this.limits.add(`pw:${s.id}`);
      throw new ApiError(403, 'That is not your current password.');
    }
  }

  /** Changes the password and signs every other device out. */
  async changePassword(token: string, current: unknown, next: unknown): Promise<Session> {
    const s = await this.need(token);
    await this.confirm(s, current);
    const pass = await hashPassword(cleanPassword(next, s.name));
    await this.sql.query('UPDATE accounts SET pass = $2, updated = $3 WHERE id = $1', [s.id, pass, Date.now()]);
    await this.sql.query('DELETE FROM sessions WHERE account = $1 AND token <> $2', [s.id, sha(token)]);
    this.forget(s.id);
    return s;
  }

  async newRecovery(token: string, password: unknown): Promise<string> {
    const s = await this.need(token);
    await this.confirm(s, password);
    const code = newRecoveryCode();
    await this.sql.query('UPDATE accounts SET recovery = $2, updated = $3 WHERE id = $1', [s.id, recoveryHash(code), Date.now()]);
    return code;
  }

  /**
   * A forgotten password: the one-time recovery code shown at registration sets a new one. The code is
   * replaced by a fresh one and every device is signed out, so a used or leaked code is worthless.
   */
  async recover(ip: string, rawName: unknown, rawCode: unknown, rawPassword: unknown): Promise<SignedIn & { recovery: string }> {
    const uname = (typeof rawName === 'string' ? rawName.trim() : '').toLowerCase().slice(0, 32), code = typeof rawCode === 'string' ? rawCode.slice(0, 40) : '';
    if (!this.limits.take(`rec:${ip}`, 20, 15 * MIN) || !this.limits.under(`recfail:${uname}`, 5, 60 * MIN)) throw new ApiError(429, SLOW_DOWN);
    const row = (await this.sql.query('SELECT id, username, recovery FROM accounts WHERE uname = $1', [uname])).rows[0];
    const want = Buffer.from(row ? String(row.recovery) : sha('none'), 'hex'), got = Buffer.from(recoveryHash(code), 'hex');
    if (!row || want.length !== got.length || !timingSafeEqual(want, got)) {
      this.limits.add(`recfail:${uname}`);
      throw new ApiError(401, 'That username and recovery code do not match.');
    }
    const s = { id: String(row.id), name: String(row.username) };
    const pass = await hashPassword(cleanPassword(rawPassword, s.name)), recovery = newRecoveryCode();
    // Only succeeds while the code is still the one that was checked, so one code can never be used twice.
    const done = await this.sql.query('UPDATE accounts SET pass = $2, recovery = $3, updated = $4 WHERE id = $1 AND recovery = $5 RETURNING id', [s.id, pass, recoveryHash(recovery), Date.now(), String(row.recovery)]);
    if (!done.rows.length) throw new ApiError(401, 'That username and recovery code do not match.');
    await this.sql.query('DELETE FROM sessions WHERE account = $1', [s.id]);
    this.limits.clear(`fail:${uname}`); this.limits.clear(`recfail:${uname}`);
    return { ...s, token: await this.open(s), recovery };
  }

  /** Deletes the account and its progress for good. The guest identity it absorbed stays used up. */
  async remove(token: string, password: unknown): Promise<Session> {
    const s = await this.need(token);
    await this.confirm(s, password);
    await this.sql.query('DELETE FROM accounts WHERE id = $1', [s.id]);
    this.names.delete(s.name.toLowerCase());
    this.forget(s.id);
    this.boards.clear(); this.pilots.clear();
    return s;
  }

  /** True when `name` is somebody's account username (whatever its capitals). */
  taken(name: string): boolean { return this.names.has(name.toLowerCase()); }

  // ---- stored progress ---------------------------------------------------------------------------

  async load(id: string): Promise<{ name: string; profile: Record<string, unknown>; created: number; guest: boolean } | null> {
    const row = (await this.sql.query('SELECT username, profile, created, guest FROM accounts WHERE id = $1', [id])).rows[0];
    return row ? { name: String(row.username), profile: row.profile as Record<string, unknown>, created: Number(row.created), guest: row.guest != null } : null;
  }

  /** Writes an account's progress. `rev` only ever grows, so a late, older write can never undo a newer one. */
  async save(id: string, body: Record<string, unknown>, rev: number): Promise<void> {
    await this.sql.query('UPDATE accounts SET profile = $2::jsonb, rev = $3, updated = $4 WHERE id = $1 AND rev <= $3', [id, JSON.stringify(body), rev, Date.now()]);
  }

  /**
   * Moves a guest's progress into an existing account: once per guest identity and once per account.
   * `merged` is the account's progress with the guest's folded in; it is stored in the same statement
   * that records the move. Returns false, changing nothing, when either side has been used before.
   */
  async transfer(id: string, guest: GuestSave, merged: Record<string, unknown>, rev: number): Promise<boolean> {
    if (this.busy.has(id)) throw new ApiError(409, 'A transfer is already in progress.');
    this.busy.add(id);
    try {
      const now = Date.now();
      const { rows } = await this.sql.query(
        `WITH mig AS (
           INSERT INTO migrations (guest, account, save, at)
           SELECT $2::text, $1::text, $3::text, $4::bigint WHERE EXISTS (SELECT 1 FROM accounts WHERE id = $1::text AND guest IS NULL)
           ON CONFLICT (guest) DO NOTHING RETURNING guest
         )
         UPDATE accounts SET guest = $2::text, profile = $5::jsonb, rev = $6::bigint, updated = $4::bigint
         WHERE id = $1::text AND guest IS NULL AND EXISTS (SELECT 1 FROM mig) RETURNING id`,
        [id, guest.id, guest.save, now, JSON.stringify(merged), rev],
      );
      if (!rows.length) return false;
      this.claimed.add(guest.id);
      return true;
    } finally {
      this.busy.delete(id);
    }
  }

  // ---- leaderboards ------------------------------------------------------------------------------
  // Computed by the database from the progress the server itself recorded, then kept for a minute, so
  // a busy menu costs one query per board per minute however many pilots are looking.

  private boardSql(board: BoardId, span: Span, day: number): { val: string; where: string; num: (k: string) => string; params: unknown[] } {
    const src = span === 'all' ? `profile->'s'` : span === 'day' ? `profile->'d'` : `profile->'w'`;
    const num = (k: string): string => `COALESCE((${src}->>'${k}')::float8, 0)`;
    const val = board === 'kd' ? `(${num('kills')} / GREATEST(${num('deaths')}, 1))` : num(board);
    const cond = [board === 'kd' ? `${num('matches')} >= ${KD_MIN_MATCHES[span]} AND ${num('kills')} > 0` : `${val} > 0`], params: unknown[] = [];
    if (span !== 'all') { params.push(span === 'day' ? day : weekOf(day)); cond.push(`(${src}->>'k')::float8 = $1::float8`); }
    return { val, where: cond.join(' AND '), num, params };
  }

  /** The top pilots of one board, best first. */
  async board(board: BoardId, span: Span, day: number): Promise<BoardRow[]> {
    const key = `${board}:${span}:${span === 'all' ? 0 : span === 'day' ? day : weekOf(day)}`, hit = this.boards.get(key);
    if (hit && Date.now() - hit.at < BOARD_CACHE_MS) return hit.rows;
    const q = this.boardSql(board, span, day);
    const { rows } = await this.sql.query(
      `SELECT username AS name, COALESCE((profile->'s'->>'xp')::float8, 0) AS xp, ${q.val}::float8 AS v,
              ${q.num('kills')} AS kills, ${q.num('deaths')} AS deaths, ${q.num('matches')} AS matches
       FROM accounts WHERE ${q.where} ORDER BY v DESC, kills DESC, uname ASC LIMIT ${BOARD_SIZE}`, q.params);
    const out = rows.map((r) => ({ name: String(r.name), xp: Number(r.xp), v: Number(r.v), kills: Number(r.kills), deaths: Number(r.deaths), matches: Number(r.matches) }));
    this.boards.set(key, { at: Date.now(), rows: out });
    return out;
  }

  /** How many ranked pilots are ahead of a value on a board (so rank = this + 1). */
  async ahead(id: string, board: BoardId, span: Span, day: number, value: number): Promise<number> {
    const key = `${id}:${board}:${span}:${day}:${value}`, hit = this.places.get(key);
    if (hit && Date.now() - hit.at < BOARD_CACHE_MS) return hit.n;
    const q = this.boardSql(board, span, day);
    const { rows } = await this.sql.query(`SELECT count(*)::int AS n FROM accounts WHERE ${q.where} AND ${q.val} > $${q.params.length + 1}::float8`, [...q.params, value]);
    const n = Number(rows[0]?.n ?? 0);
    if (this.places.size > 5000) this.places.clear();
    this.places.set(key, { at: Date.now(), n });
    return n;
  }

  /** A pilot's public record: what the leaderboards already show, and nothing private. */
  async pilot(rawName: unknown): Promise<PilotCard | null> {
    const uname = (typeof rawName === 'string' ? rawName.trim() : '').toLowerCase().slice(0, 32), hit = this.pilots.get(uname);
    if (hit && Date.now() - hit.at < BOARD_CACHE_MS) return hit.card;
    const row = (await this.sql.query(`SELECT username, created, profile->'s' AS s, profile->'cos' AS cos FROM accounts WHERE uname = $1`, [uname])).rows[0];
    const s = (row?.s ?? {}) as Record<string, unknown>, n = (k: string): number => Math.max(0, Math.floor(Number(s[k]) || 0));
    const card: PilotCard | null = row ? {
      name: String(row.username), joined: Number(row.created),
      stats: { xp: n('xp'), kills: n('kills'), pvp: n('pvp'), deaths: n('deaths'), assists: n('assists'), targets: n('targets'), wins: n('wins'), matches: n('matches'), best: n('best'), earned: n('earned'), multi: n('multi'), gw: n('gw'), obj: n('obj') },
      cos: cleanWorn(row.cos, rankIndex(n('xp'))),
    } : null;
    if (this.pilots.size > 500) this.pilots.clear();
    this.pilots.set(uname, { at: Date.now(), card });
    return card;
  }

  /** Makes the next leaderboard request read fresh figures (used by tests and after a transfer). */
  refresh(): void { this.boards.clear(); this.places.clear(); this.pilots.clear(); }
}
