/**
 * The lock on the Developer Panel. The access code lives only in the server's environment (DEV_ACCESS_CODE)
 * and is checked only here. Wrong codes are counted per browser (a device id the server signs, so it cannot be
 * made up), per network and across the whole server, in the database, so that refreshing, switching account,
 * signing out or a server restart changes nothing. A correct code gives a short-lived token that ends after
 * 30 minutes without activity. Nothing here depends on who is signed in.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Sql } from './db.ts';

/** Wrong codes a browser may enter before it is locked out, and for how long. */
export const TRIES = 4, LOCK_MS = 30 * 60_000;
/** A token ends after this long without activity. */
export const IDLE_MS = 30 * 60_000;
/**
 * Browsers that have never unlocked the panel share an allowance per network and one across the server, so
 * clearing the browser's storage to get a fresh device id does not give a fresh set of guesses. A browser that
 * has unlocked the panel before is never held back by what others do.
 */
export const NET_FAILS = 8, ALL_FAILS = 40;
export const CODE_MIN = 8, CODE_MAX = 128;
const DAY = 86_400_000, MAX_TOKENS = 16;

export type LockReason = '' | 'device' | 'network' | 'server';
export interface GateState { device: string; left: number; until: number; why: LockReason; now: number }
export type UnlockResult = ({ token: string } | { token: ''; wrong: boolean }) & GateState;

interface Row { fails: number; since: number; until: number; trusted: boolean }
const fresh = (now: number): Row => ({ fails: 0, since: now, until: 0, trusted: false });
const sha = (s: string): Buffer => createHash('sha256').update(s).digest();

export class DevGate {
  private sql: Sql;
  private code: Buffer | null;
  /** Why the panel cannot be opened, when it cannot: no code set, or one too short or too long to use. Never the code. */
  readonly problem: '' | 'unset' | 'short' | 'long';
  private key: Buffer;
  private now: () => number;
  /** Tokens by their hash: the browser they were given to and when they were last used by a person. */
  private tokens = new Map<string, { device: string; last: number }>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(sql: Sql, secret: string, code: string | undefined, now: () => number = Date.now) {
    this.sql = sql; this.now = now;
    const c = (code ?? '').trim();
    this.problem = !c ? 'unset' : c.length < CODE_MIN ? 'short' : c.length > CODE_MAX ? 'long' : '';
    this.code = this.problem ? null : sha(c);
    this.key = createHmac('sha256', secret).update('plane-warfare developer panel').digest();
  }

  /** False while no code (or too short a one) is set: the panel then stays locked for everybody. */
  get ready(): boolean { return this.code !== null; }

  /** The browser's signed id, or a new one when it has none or presents one this server did not sign. */
  device(raw: unknown): { device: string; id: string; known: boolean } {
    const m = typeof raw === 'string' ? /^([\w-]{22})\.([\w-]{22})$/.exec(raw) : null;
    if (m && timingSafeEqual(Buffer.from(m[2]), Buffer.from(this.sign(m[1])))) return { device: raw as string, id: m[1], known: true };
    const id = randomBytes(16).toString('base64url');
    return { device: `${id}.${this.sign(id)}`, id, known: false };
  }

  private sign(id: string): string { return createHmac('sha256', this.key).update(id).digest('base64url').slice(0, 22); }
  /** Networks are told apart by a keyed hash of the address; the address itself is never stored. */
  private net(ip: string): string { return `n:${createHmac('sha256', this.key).update(`ip ${ip}`).digest('base64url').slice(0, 22)}`; }

  private async load(keys: string[]): Promise<Map<string, Row>> {
    const { rows } = await this.sql.query('SELECT k, fails, since, until, trusted FROM dev_guard WHERE k = ANY($1::text[])', [keys]);
    const out = new Map<string, Row>(), now = this.now();
    for (const k of keys) {
      const r = rows.find((x) => x.k === k);
      const row: Row = r ? { fails: Number(r.fails), since: Number(r.since), until: Number(r.until), trusted: r.trusted === true } : fresh(now);
      // A lockout that has run its course starts the count again; so does a quiet day (or, for networks and the server, half an hour).
      const window = k.startsWith('d:') ? DAY : LOCK_MS;
      if ((row.until > 0 && row.until <= now) || (row.until <= now && now - row.since > window)) { row.fails = 0; row.until = 0; row.since = now; }
      out.set(k, row);
    }
    return out;
  }

  private async save(rows: Map<string, Row>): Promise<void> {
    const list = [...rows].map(([k, r]) => ({ k, ...r }));
    await this.sql.query(
      `INSERT INTO dev_guard (k, fails, since, until, trusted) SELECT k, fails, since, until, trusted FROM jsonb_to_recordset($1::jsonb) AS x(k text, fails int, since bigint, until bigint, trusted boolean)
       ON CONFLICT (k) DO UPDATE SET fails = EXCLUDED.fails, since = EXCLUDED.since, until = EXCLUDED.until, trusted = EXCLUDED.trusted`, [JSON.stringify(list)]);
  }

  private state(d: { device: string; id: string }, rows: Map<string, Row>, netKey: string): GateState {
    const now = this.now(), dev = rows.get(`d:${d.id}`)!, net = rows.get(netKey)!, all = rows.get('all')!;
    let until = 0, why: LockReason = '';
    const hold = (u: number, w: LockReason): void => { if (u > now && u > until) { until = u; why = w; } };
    hold(dev.until, 'device');
    if (!dev.trusted) { hold(net.until, 'network'); hold(all.until, 'server'); }
    return { device: d.device, left: until ? 0 : Math.max(0, TRIES - dev.fails), until, why, now };
  }

  /** How many tries this browser has left, or until when it is locked out. */
  status(rawDevice: unknown, ip: string): Promise<GateState> {
    const d = this.device(rawDevice), netKey = this.net(ip);
    return this.serial(async () => this.state(d, await this.load([`d:${d.id}`, netKey, 'all']), netKey));
  }

  /** Checks a code. Attempts are taken one at a time, so a burst of guesses cannot slip past the count. */
  unlock(rawDevice: unknown, ip: string, code: unknown): Promise<UnlockResult> {
    const d = this.device(rawDevice), netKey = this.net(ip);
    return this.serial(async () => {
      const now = this.now(), keys = [`d:${d.id}`, netKey, 'all'], rows = await this.load(keys);
      const before = this.state(d, rows, netKey);
      if (!this.code || before.until) return { ...before, token: '', wrong: false };
      const text = typeof code === 'string' && code.length <= CODE_MAX ? code.trim() : '';
      const dev = rows.get(keys[0])!;
      if (text && timingSafeEqual(sha(text), this.code)) {
        rows.set(keys[0], { fails: 0, since: now, until: 0, trusted: true });
        await this.save(new Map([[keys[0], rows.get(keys[0])!]]));
        const token = randomBytes(32).toString('base64url');
        this.tokens.set(sha(token).toString('hex'), { device: d.id, last: now });
        if (this.tokens.size > MAX_TOKENS) this.tokens.delete(this.tokens.keys().next().value!);
        return { ...this.state(d, rows, netKey), token };
      }
      const miss = (r: Row, max: number): void => { if (r.fails === 0) r.since = now; if (++r.fails >= max) r.until = now + LOCK_MS; };
      miss(dev, TRIES);
      if (!dev.trusted) { miss(rows.get(netKey)!, NET_FAILS); miss(rows.get('all')!, ALL_FAILS); }
      await this.save(dev.trusted ? new Map([[keys[0], dev]]) : rows);
      await this.sql.query('DELETE FROM dev_guard WHERE until < $1::bigint AND since < $2::bigint', [now, now - DAY]);
      return { ...this.state(d, rows, netKey), token: '', wrong: true };
    });
  }

  /** Whether a token still opens the panel for this browser. `active`: a person did something, which keeps it open. */
  check(token: unknown, rawDevice: unknown, active: boolean): boolean {
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return false;
    const h = sha(token).toString('hex'), t = this.tokens.get(h), d = this.device(rawDevice), now = this.now();
    if (!t || !d.known || d.id !== t.device) return false;
    if (now - t.last > IDLE_MS) { this.tokens.delete(h); return false; }
    if (active) t.last = now;
    return true;
  }

  /** Locks the panel again at once. */
  lock(token: unknown): void { if (typeof token === 'string') this.tokens.delete(sha(token).toString('hex')); }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
