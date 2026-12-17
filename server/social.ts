/**
 * Squadrons, friends and blocking, kept in the database beside the accounts. Every change is made
 * for the signed-in pilot the request came from and checked here: who may do what is never left to
 * the browser. Changes run one at a time, so limits such as the twelve-member cap cannot be raced.
 */
import { randomBytes } from 'node:crypto';
import { sanitizeName } from '../src/shared/protocol.ts';
import {
  DEFAULT_PREFS, FRIENDS_MAX, ROLE_MEMBER, ROLE_OFFICER, ROLE_OWNER, SQUAD_KEYS, SQUAD_MAX, cleanPrefs,
  type Prefs, type SquadBoardId, type SquadCard, type SquadRow, type SquadTotals,
} from '../src/shared/social.ts';
import { ApiError, Limiter } from './accounts.ts';
import type { Sql } from './db.ts';

const HOUR = 3_600_000;
const CACHE_MS = 60_000;
/** A member's current figure from the stored profile, and what they have added since joining. */
const cur = (k: string): string => `COALESCE((a.profile->'s'->>'${k}')::float8, 0)`;
const gave = (k: string): string => `GREATEST(${cur(k)} - COALESCE((m.base->>'${k}')::float8, 0), 0)`;
const baseNow = `jsonb_build_object(${SQUAD_KEYS.map((k) => `'${k}', ${cur(k)}`).join(', ')})`;

export interface Who { id: string; name: string; /** A friend's or squadron mate's own privacy choices. */ prefs?: Prefs }
/** Everything the server needs to know about how one pilot stands with the others. */
export interface Ties {
  friends: Who[]; inbound: Who[]; outbound: Who[]; blocked: Who[]; blockedBy: Set<string>; prefs: Prefs;
  squad: { id: string; name: string; tag: string; role: number } | null; mates: Who[]; squadInvites: { name: string; tag: string }[];
}

export function cleanSquadName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9 ]{1,18}[A-Za-z0-9]$/.test(s) || !/[A-Za-z]/.test(s)) throw new ApiError(400, 'Squadron names are 3 to 20 letters, numbers or spaces, with at least one letter.');
  if (sanitizeName(s, '', 20) !== s) throw new ApiError(400, 'That squadron name is not available. Please choose another.');
  return s;
}
export function cleanTag(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!/^[A-Z0-9]{2,4}$/.test(s) || !/[A-Z]/.test(s)) throw new ApiError(400, 'Tags are 2 to 4 letters or numbers, with at least one letter.');
  if (sanitizeName(s, '', 4) !== s || s === 'BOT' || s === 'AI') throw new ApiError(400, 'That tag is not available. Please choose another.');
  return s;
}

export class Social {
  private sql: Sql;
  private limits = new Limiter();
  private chain: Promise<unknown> = Promise.resolve();
  private ties = new Map<string, { at: number; v: Ties }>();
  private boards = new Map<string, { at: number; rows: SquadRow[] }>();
  private cards = new Map<string, { at: number; card: SquadCard | null; officers: Set<string>; asks: { name: string; invited: boolean }[] }>();
  /** Told which accounts' squadron tag may have changed, so pilots in the air show the right one. */
  onTags: (ids: string[]) => void = () => { /* set by the server */ };

  constructor(sql: Sql) { this.sql = sql; }

  async init(): Promise<void> { await this.heal(); }

  /** One change at a time. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const job = this.chain.then(fn, fn);
    this.chain = job.catch(() => undefined);
    return job;
  }
  private rows(text: string, params: unknown[] = []): Promise<Record<string, unknown>[]> { return this.sql.query(text, params).then((r) => r.rows); }
  private touch(...ids: string[]): void { for (const id of ids) this.ties.delete(id); this.cards.clear(); this.boards.clear(); }
  sweep(): void { this.limits.sweep(); const now = Date.now(); for (const [k, v] of this.ties) if (now - v.at > CACHE_MS) this.ties.delete(k); }

  private async who(rawName: unknown): Promise<Who> {
    const uname = (typeof rawName === 'string' ? rawName.trim() : '').toLowerCase().slice(0, 32);
    const row = uname ? (await this.rows('SELECT id, username FROM accounts WHERE uname = $1', [uname]))[0] : undefined;
    if (!row) throw new ApiError(404, 'No pilot with that name was found.');
    return { id: String(row.id), name: String(row.username) };
  }

  /**
   * Squadrons left without an owner or without anyone at all (an account was deleted): the longest
   * serving officer, else member, takes over, and empty squadrons are closed.
   */
  async heal(): Promise<string[]> {
    return this.run(async () => {
      await this.rows('DELETE FROM squadrons q WHERE NOT EXISTS (SELECT 1 FROM squad_members m WHERE m.squad = q.id)');
      const up = await this.rows(`UPDATE squad_members SET role = ${ROLE_OWNER} WHERE account IN (
        SELECT DISTINCT ON (m.squad) m.account FROM squad_members m
        WHERE NOT EXISTS (SELECT 1 FROM squad_members o WHERE o.squad = m.squad AND o.role = ${ROLE_OWNER})
        ORDER BY m.squad, m.role DESC, m.joined ASC, m.account ASC) RETURNING account`);
      this.touch(...up.map((r) => String(r.account)));
      return up.map((r) => String(r.account));
    });
  }

  // ---- who stands where ----------------------------------------------------------------------------

  async tiesOf(id: string): Promise<Ties> {
    const hit = this.ties.get(id);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.v;
    const [fr, bl, pr, sq, inv] = await Promise.all([
      this.rows(`SELECT f.a, f.b, f.ok, x.username AS an, y.username AS bn, px.prefs AS ap, py.prefs AS bp FROM friends f JOIN accounts x ON x.id = f.a JOIN accounts y ON y.id = f.b
        LEFT JOIN social_prefs px ON px.account = f.a LEFT JOIN social_prefs py ON py.account = f.b WHERE f.a = $1 OR f.b = $1 ORDER BY f.at`, [id]),
      this.rows(`SELECT k.a, k.b, y.username AS bn FROM blocks k JOIN accounts y ON y.id = k.b WHERE k.a = $1 OR k.b = $1 ORDER BY k.at`, [id]),
      this.rows('SELECT prefs FROM social_prefs WHERE account = $1', [id]),
      this.rows(`SELECT q.id, q.name, q.tag, m.role FROM squad_members m JOIN squadrons q ON q.id = m.squad WHERE m.account = $1`, [id]),
      this.rows(`SELECT q.name, q.tag FROM squad_asks s JOIN squadrons q ON q.id = s.squad WHERE s.account = $1 AND s.invited ORDER BY s.at`, [id]),
    ]);
    const v: Ties = { friends: [], inbound: [], outbound: [], blocked: [], blockedBy: new Set(), prefs: cleanPrefs(pr[0]?.prefs ?? DEFAULT_PREFS), squad: null, mates: [], squadInvites: inv.map((r) => ({ name: String(r.name), tag: String(r.tag) })) };
    for (const r of fr) {
      const mine = r.a === id, other: Who = mine ? { id: String(r.b), name: String(r.bn), prefs: cleanPrefs(r.bp) } : { id: String(r.a), name: String(r.an), prefs: cleanPrefs(r.ap) };
      (r.ok ? v.friends : mine ? v.outbound : v.inbound).push(other);
    }
    for (const r of bl) { if (r.a === id) v.blocked.push({ id: String(r.b), name: String(r.bn) }); else v.blockedBy.add(String(r.a)); }
    if (sq[0]) {
      v.squad = { id: String(sq[0].id), name: String(sq[0].name), tag: String(sq[0].tag), role: Number(sq[0].role) };
      v.mates = (await this.rows('SELECT a.id, a.username, p.prefs FROM squad_members m JOIN accounts a ON a.id = m.account LEFT JOIN social_prefs p ON p.account = a.id WHERE m.squad = $1 AND m.account <> $2 ORDER BY a.uname', [v.squad.id, id]))
        .map((r) => ({ id: String(r.id), name: String(r.username), prefs: cleanPrefs(r.prefs) }));
    }
    if (this.ties.size > 4000) this.ties.clear();
    this.ties.set(id, { at: Date.now(), v });
    return v;
  }

  async tagOf(id: string): Promise<string> { return (await this.tiesOf(id)).squad?.tag ?? ''; }

  /** True when neither pilot has blocked the other. */
  private clear(t: Ties, other: string): boolean { return !t.blockedBy.has(other) && !t.blocked.some((w) => w.id === other); }

  // ---- friends ---------------------------------------------------------------------------------------

  /** Registered pilots whose username starts with the text, for the friend search. */
  async find(id: string, raw: unknown): Promise<string[]> {
    const q = (typeof raw === 'string' ? raw.trim() : '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 16);
    if (q.length < 2) return [];
    const t = await this.tiesOf(id);
    const rows = await this.rows(`SELECT id, username FROM accounts WHERE uname LIKE $1 AND id <> $2 ORDER BY uname LIMIT 12`, [`${q.replace(/_/g, '\\_')}%`, id]);
    return rows.filter((r) => !t.blockedBy.has(String(r.id))).map((r) => String(r.username)).slice(0, 8);
  }

  /** Sends a friend request, or accepts the one that pilot already sent. Returns the other pilot and whether they are now friends. */
  befriend(me: Who, rawName: unknown): Promise<{ other: Who; friends: boolean }> {
    return this.run(async () => {
      const other = await this.who(rawName);
      if (other.id === me.id) throw new ApiError(400, 'That is you.');
      const t = await this.tiesOf(me.id);
      if (t.friends.some((w) => w.id === other.id)) return { other, friends: true };
      if (t.friends.length >= FRIENDS_MAX) throw new ApiError(409, `A pilot can have at most ${FRIENDS_MAX} friends.`);
      if (t.inbound.some((w) => w.id === other.id)) {
        await this.rows('UPDATE friends SET ok = true, at = $3 WHERE a = $1 AND b = $2', [other.id, me.id, Date.now()]);
        this.touch(me.id, other.id);
        return { other, friends: true };
      }
      if (t.outbound.some((w) => w.id === other.id)) return { other, friends: false };
      if (t.blocked.some((w) => w.id === other.id)) throw new ApiError(409, 'You have blocked that pilot. Unblock them first.');
      // Blocked, or not taking requests: the answer does not say which, and nothing is recorded.
      const theirs = await this.tiesOf(other.id);
      if (t.blockedBy.has(other.id) || !theirs.prefs.requests) throw new ApiError(403, 'That pilot is not accepting friend requests.');
      if (t.outbound.length >= 30 || !this.limits.take(`fr:${me.id}`, 40, HOUR)) throw new ApiError(429, 'Too many friend requests are waiting. Please try again later.');
      if (theirs.friends.length >= FRIENDS_MAX) throw new ApiError(409, 'That pilot\'s friend list is full.');
      await this.rows('INSERT INTO friends (a, b, ok, at) VALUES ($1, $2, false, $3) ON CONFLICT DO NOTHING', [me.id, other.id, Date.now()]);
      this.touch(me.id, other.id);
      return { other, friends: false };
    });
  }

  /** Declines a request, withdraws one, or ends a friendship: whichever there is. */
  unfriend(me: Who, rawName: unknown): Promise<Who> {
    return this.run(async () => {
      const other = await this.who(rawName);
      await this.rows('DELETE FROM friends WHERE (a = $1 AND b = $2) OR (a = $2 AND b = $1)', [me.id, other.id]);
      this.touch(me.id, other.id);
      return other;
    });
  }

  /** Blocking ends any friendship and stops that pilot's requests and invitations reaching this one. */
  block(me: Who, rawName: unknown, on: boolean): Promise<Who> {
    return this.run(async () => {
      const other = await this.who(rawName);
      if (other.id === me.id) throw new ApiError(400, 'That is you.');
      if (on) {
        if ((await this.tiesOf(me.id)).blocked.length >= 200) throw new ApiError(409, 'The block list is full.');
        await this.rows('INSERT INTO blocks (a, b, at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [me.id, other.id, Date.now()]);
        await this.rows('DELETE FROM friends WHERE (a = $1 AND b = $2) OR (a = $2 AND b = $1)', [me.id, other.id]);
        await this.rows('DELETE FROM squad_asks s USING squad_members m WHERE s.account = $1 AND s.invited AND m.squad = s.squad AND m.account = $2', [me.id, other.id]);
      } else await this.rows('DELETE FROM blocks WHERE a = $1 AND b = $2', [me.id, other.id]);
      this.touch(me.id, other.id);
      return other;
    });
  }

  setPrefs(me: Who, raw: unknown): Promise<Prefs> {
    return this.run(async () => {
      const prefs = cleanPrefs(raw);
      await this.rows('INSERT INTO social_prefs (account, prefs) VALUES ($1, $2::jsonb) ON CONFLICT (account) DO UPDATE SET prefs = EXCLUDED.prefs', [me.id, JSON.stringify(prefs)]);
      // Friends and squadron mates hold a copy of these choices, so everyone looks again.
      this.ties.clear();
      return prefs;
    });
  }

  /** May `from` send `to` a party invitation? Friends and squadron mates only, and only as that pilot allows. */
  async mayInvite(from: Who, rawName: unknown): Promise<Who> {
    const to = await this.who(rawName);
    if (to.id === from.id) throw new ApiError(400, 'That is you.');
    const mine = await this.tiesOf(from.id), theirs = await this.tiesOf(to.id);
    const friend = mine.friends.some((w) => w.id === to.id), mate = mine.mates.some((w) => w.id === to.id);
    if (!friend && !mate) throw new ApiError(403, 'Only friends and squadron mates can be invited to a party.');
    if (!this.clear(mine, to.id) || theirs.prefs.invites === 2 || (theirs.prefs.invites === 1 && !friend)) throw new ApiError(403, 'That pilot is not accepting party invitations.');
    if (!this.limits.take(`pi:${from.id}`, 120, HOUR)) throw new ApiError(429, 'Too many invitations. Please try again later.');
    return to;
  }

  // ---- squadrons -------------------------------------------------------------------------------------

  private async squadOf(id: string): Promise<{ id: string; name: string; tag: string; role: number }> {
    const s = (await this.tiesOf(id)).squad;
    if (!s) throw new ApiError(409, 'You are not in a squadron.');
    return s;
  }
  private async members(squad: string): Promise<{ id: string; name: string; role: number; joined: number }[]> {
    return (await this.rows('SELECT a.id, a.username, m.role, m.joined FROM squad_members m JOIN accounts a ON a.id = m.account WHERE m.squad = $1 ORDER BY m.role DESC, m.joined, a.uname', [squad]))
      .map((r) => ({ id: String(r.id), name: String(r.username), role: Number(r.role), joined: Number(r.joined) }));
  }
  /** Adds a pilot to a squadron if they are in none and it has room; their figures from now on count for it. */
  private async add(squad: string, account: string, role: number): Promise<boolean> {
    const done = await this.rows(`INSERT INTO squad_members (account, squad, role, base, joined)
      SELECT a.id, $2, $3, ${baseNow}, $4 FROM accounts a
      WHERE a.id = $1 AND (SELECT count(*) FROM squad_members WHERE squad = $2) < ${SQUAD_MAX}
      ON CONFLICT (account) DO NOTHING RETURNING account`, [account, squad, role, Date.now()]);
    if (done.length) await this.rows('DELETE FROM squad_asks WHERE account = $1', [account]);
    return done.length > 0;
  }
  /** Takes a pilot out of their squadron; what they earned for it stays with it. */
  private async take(account: string): Promise<void> {
    await this.rows(`WITH gone AS (DELETE FROM squad_members WHERE account = $1 RETURNING squad, base)
      UPDATE squadrons q SET bank = jsonb_build_object(${SQUAD_KEYS.map((k) => `'${k}', COALESCE((q.bank->>'${k}')::float8, 0) + GREATEST(${cur(k)} - COALESCE((g.base->>'${k}')::float8, 0), 0)`).join(', ')})
      FROM gone g JOIN accounts a ON a.id = $1 WHERE q.id = g.squad`, [account]);
  }
  private changed(ids: string[]): void { this.touch(...ids); this.onTags(ids); }

  create(me: Who, rawName: unknown, rawTag: unknown, open: unknown): Promise<{ name: string; tag: string }> {
    return this.run(async () => {
      const name = cleanSquadName(rawName), tag = cleanTag(rawTag);
      if ((await this.tiesOf(me.id)).squad) throw new ApiError(409, 'Leave your squadron before starting another.');
      if (!this.limits.under(`sq:${me.id}`, 3, 24 * HOUR)) throw new ApiError(429, 'You have started several squadrons today. Please try again tomorrow.');
      const clash = await this.rows('SELECT uname, tag FROM squadrons WHERE uname = $1 OR tag = $2', [name.toLowerCase(), tag]);
      if (clash.some((r) => r.uname === name.toLowerCase())) throw new ApiError(409, 'A squadron with that name already exists.');
      if (clash.length) throw new ApiError(409, 'That tag is already used by another squadron.');
      const id = randomBytes(12).toString('base64url');
      try {
        await this.rows('INSERT INTO squadrons (id, name, uname, tag, open, created) VALUES ($1, $2, $3, $4, $5, $6)', [id, name, name.toLowerCase(), tag, open === true, Date.now()]);
      } catch { throw new ApiError(409, 'That squadron name or tag has just been taken.'); }
      if (!await this.add(id, me.id, ROLE_OWNER)) {
        await this.rows('DELETE FROM squadrons WHERE id = $1', [id]);
        throw new ApiError(409, 'Leave your squadron before starting another.');
      }
      this.limits.add(`sq:${me.id}`);
      this.changed([me.id]);
      return { name, tag };
    });
  }

  private async byName(raw: unknown): Promise<{ id: string; name: string; tag: string; open: boolean }> {
    const uname = (typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '').toLowerCase().slice(0, 24);
    const r = uname ? (await this.rows('SELECT id, name, tag, open FROM squadrons WHERE uname = $1 OR lower(tag) = $1 ORDER BY (uname = $1) DESC LIMIT 1', [uname]))[0] : undefined;
    if (!r) throw new ApiError(404, 'No squadron with that name was found.');
    return { id: String(r.id), name: String(r.name), tag: String(r.tag), open: r.open === true };
  }

  /**
   * Joins a squadron that recruits openly or has invited this pilot; otherwise leaves a request for
   * its officers. Returns true when the pilot is now a member.
   */
  join(me: Who, rawName: unknown): Promise<{ joined: boolean; name: string; notify: string[] }> {
    return this.run(async () => {
      const q = await this.byName(rawName), t = await this.tiesOf(me.id);
      if (t.squad) throw new ApiError(409, t.squad.id === q.id ? 'You are already in that squadron.' : 'Leave your squadron before joining another.');
      const invited = (await this.rows('SELECT 1 FROM squad_asks WHERE squad = $1 AND account = $2 AND invited', [q.id, me.id])).length > 0;
      const team = await this.members(q.id);
      if (q.open || invited) {
        if (!await this.add(q.id, me.id, ROLE_MEMBER)) throw new ApiError(409, `That squadron is full (${SQUAD_MAX} pilots).`);
        this.changed([me.id, ...team.map((m) => m.id)]);
        return { joined: true, name: q.name, notify: team.map((m) => m.id) };
      }
      if (team.length >= SQUAD_MAX) throw new ApiError(409, `That squadron is full (${SQUAD_MAX} pilots).`);
      const leaders = team.filter((m) => m.role >= ROLE_OFFICER);
      if (leaders.every((m) => !this.clear(t, m.id))) throw new ApiError(403, 'That squadron is not taking requests.');
      if (!this.limits.take(`sr:${me.id}`, 20, HOUR)) throw new ApiError(429, 'Too many requests. Please try again later.');
      await this.rows('INSERT INTO squad_asks (squad, account, invited, at) VALUES ($1, $2, false, $3) ON CONFLICT DO NOTHING', [q.id, me.id, Date.now()]);
      this.touch(me.id);
      return { joined: false, name: q.name, notify: leaders.map((m) => m.id) };
    });
  }

  /** Withdraws a request to join, or turns an invitation down. */
  forget(me: Who, rawName: unknown): Promise<void> {
    return this.run(async () => {
      const q = await this.byName(rawName);
      await this.rows('DELETE FROM squad_asks WHERE squad = $1 AND account = $2', [q.id, me.id]);
      this.touch(me.id);
    });
  }

  /** Anyone may leave. An owner who leaves hands over to the longest-serving officer, else member; the last pilot out closes the squadron. */
  leave(me: Who): Promise<string[]> {
    return this.run(async () => {
      const s = await this.squadOf(me.id);
      await this.take(me.id);
      const rest = (await this.members(s.id)).map((m) => m.id);
      this.changed([me.id, ...rest]);
      return rest;
    }).then(async (rest) => { await this.heal(); return rest; });
  }

  /** Officers and the owner invite pilots; an invited pilot may then join even when recruitment is closed. */
  invite(me: Who, rawName: unknown): Promise<Who> {
    return this.run(async () => {
      const s = await this.squadOf(me.id);
      if (s.role < ROLE_OFFICER) throw new ApiError(403, 'Only officers and the owner can invite pilots.');
      const to = await this.who(rawName), mine = await this.tiesOf(me.id);
      if (mine.mates.some((w) => w.id === to.id) || to.id === me.id) throw new ApiError(409, 'That pilot is already in the squadron.');
      if (mine.mates.length + 1 >= SQUAD_MAX) throw new ApiError(409, `The squadron is full (${SQUAD_MAX} pilots).`);
      if (!this.clear(mine, to.id)) throw new ApiError(403, 'That pilot is not accepting invitations.');
      if (!this.limits.take(`si:${me.id}`, 60, HOUR)) throw new ApiError(429, 'Too many invitations. Please try again later.');
      // A pilot who had already asked to join is simply let in.
      const asked = (await this.rows('SELECT 1 FROM squad_asks WHERE squad = $1 AND account = $2 AND NOT invited', [s.id, to.id])).length > 0;
      if (asked && await this.add(s.id, to.id, ROLE_MEMBER)) { this.changed([to.id, me.id, ...mine.mates.map((w) => w.id)]); return to; }
      await this.rows('INSERT INTO squad_asks (squad, account, invited, at) VALUES ($1, $2, true, $3) ON CONFLICT (squad, account) DO UPDATE SET invited = true, at = EXCLUDED.at', [s.id, to.id, Date.now()]);
      this.touch(to.id, me.id);
      return to;
    });
  }

  /** Officers and the owner answer requests to join; they also withdraw invitations this way. */
  answer(me: Who, rawName: unknown, ok: boolean): Promise<Who> {
    return this.run(async () => {
      const s = await this.squadOf(me.id);
      if (s.role < ROLE_OFFICER) throw new ApiError(403, 'Only officers and the owner can answer requests.');
      const to = await this.who(rawName);
      const ask = (await this.rows('SELECT invited FROM squad_asks WHERE squad = $1 AND account = $2', [s.id, to.id]))[0];
      if (!ask) throw new ApiError(404, 'That request is no longer waiting.');
      if (ok && ask.invited !== true) {
        if (!await this.add(s.id, to.id, ROLE_MEMBER)) throw new ApiError(409, (await this.tiesOf(to.id)).squad ? 'That pilot has joined another squadron.' : `The squadron is full (${SQUAD_MAX} pilots).`);
        this.changed([to.id, ...(await this.members(s.id)).map((m) => m.id)]);
        return to;
      }
      await this.rows('DELETE FROM squad_asks WHERE squad = $1 AND account = $2', [s.id, to.id]);
      this.touch(to.id, me.id);
      return to;
    });
  }

  /** The owner may remove anyone else; officers may remove ordinary members. */
  kick(me: Who, rawName: unknown): Promise<Who> {
    return this.run(async () => {
      const s = await this.squadOf(me.id), to = await this.who(rawName);
      const team = await this.members(s.id), them = team.find((m) => m.id === to.id);
      if (!them) throw new ApiError(404, 'That pilot is not in the squadron.');
      if (to.id === me.id) throw new ApiError(400, 'Use Leave to leave the squadron yourself.');
      if (s.role < ROLE_OFFICER || them.role >= s.role) throw new ApiError(403, 'You cannot remove that pilot.');
      await this.take(to.id);
      this.changed(team.map((m) => m.id));
      return to;
    });
  }

  /** Only the owner changes roles: officer, member, or handing the squadron over (the old owner becomes an officer). */
  setRole(me: Who, rawName: unknown, rawRole: unknown): Promise<Who> {
    return this.run(async () => {
      const s = await this.squadOf(me.id), to = await this.who(rawName), role = Number(rawRole);
      if (s.role !== ROLE_OWNER) throw new ApiError(403, 'Only the owner can change roles.');
      if (to.id === me.id || ![ROLE_MEMBER, ROLE_OFFICER, ROLE_OWNER].includes(role)) throw new ApiError(400, 'That role cannot be given.');
      const team = await this.members(s.id);
      if (!team.some((m) => m.id === to.id)) throw new ApiError(404, 'That pilot is not in the squadron.');
      if (role === ROLE_OWNER) {
        // One statement, so the squadron always has exactly one owner.
        await this.rows(`UPDATE squad_members SET role = CASE WHEN account = $2 THEN ${ROLE_OWNER} ELSE ${ROLE_OFFICER} END WHERE squad = $1 AND account IN ($2, $3)`, [s.id, to.id, me.id]);
      } else await this.rows('UPDATE squad_members SET role = $3 WHERE squad = $1 AND account = $2', [s.id, to.id, role]);
      this.touch(...team.map((m) => m.id));
      return to;
    });
  }

  /** The owner decides whether anyone may join or only invited and approved pilots. */
  setOpen(me: Who, open: unknown): Promise<void> {
    return this.run(async () => {
      const s = await this.squadOf(me.id);
      if (s.role !== ROLE_OWNER) throw new ApiError(403, 'Only the owner can change how the squadron recruits.');
      await this.rows('UPDATE squadrons SET open = $2 WHERE id = $1', [s.id, open === true]);
      this.touch(me.id);
    });
  }

  /** A squadron's public page. Its officers also see who is waiting. */
  async card(rawName: unknown, viewer = ''): Promise<SquadCard> {
    const q = await this.byName(rawName);
    let hit = this.cards.get(q.id);
    if (!hit || Date.now() - hit.at > CACHE_MS) {
      const [sq, ms, asks] = await Promise.all([
        this.rows('SELECT name, tag, open, bank, created FROM squadrons WHERE id = $1', [q.id]),
        this.rows(`SELECT a.id, a.username, m.role, m.joined, ${cur('xp')} AS xp, ${SQUAD_KEYS.map((k) => `${gave(k)} AS g_${k}`).join(', ')}
          FROM squad_members m JOIN accounts a ON a.id = m.account WHERE m.squad = $1 ORDER BY m.role DESC, m.joined, a.uname`, [q.id]),
        this.rows('SELECT a.username, s.invited FROM squad_asks s JOIN accounts a ON a.id = s.account WHERE s.squad = $1 ORDER BY s.at', [q.id]),
      ]);
      const bank = (sq[0]?.bank ?? {}) as Record<string, unknown>, totals = {} as SquadTotals;
      for (const k of SQUAD_KEYS) totals[k] = Math.floor((Number(bank[k]) || 0) + ms.reduce((n, r) => n + Number(r[`g_${k}`]), 0));
      hit = {
        at: Date.now(), officers: new Set(ms.filter((r) => Number(r.role) >= ROLE_OFFICER).map((r) => String(r.id))),
        asks: asks.map((r) => ({ name: String(r.username), invited: r.invited === true })),
        card: sq[0] ? {
          name: String(sq[0].name), tag: String(sq[0].tag), open: sq[0].open === true, created: Number(sq[0].created), totals,
          members: ms.map((r) => ({ name: String(r.username), role: Number(r.role), joined: Number(r.joined), xp: Number(r.xp), gave: Math.floor(Number(r.g_xp)) })),
        } : null,
      };
      if (this.cards.size > 300) this.cards.clear();
      this.cards.set(q.id, hit);
    }
    if (!hit.card) throw new ApiError(404, 'No squadron with that name was found.');
    return hit.officers.has(viewer) ? { ...hit.card, requests: hit.asks.filter((a) => !a.invited).map((a) => a.name), invited: hit.asks.filter((a) => a.invited).map((a) => a.name) } : hit.card;
  }

  /** The leading squadrons by what their pilots earned for them, or a search by name or tag. */
  async list(board: SquadBoardId, search = ''): Promise<SquadRow[]> {
    const q = search.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim().slice(0, 20), key = `${board}:${q}`, hit = this.boards.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.rows;
    const rows = await this.rows(`SELECT q.name, q.tag, q.open, count(m.account)::int AS members,
        (COALESCE((q.bank->>'${board}')::float8, 0) + COALESCE(SUM(${gave(board)}), 0))::float8 AS v
      FROM squadrons q JOIN squad_members m ON m.squad = q.id JOIN accounts a ON a.id = m.account
      ${q ? `WHERE q.uname LIKE $1 OR lower(q.tag) LIKE $1` : ''} GROUP BY q.id ORDER BY v DESC, q.uname ASC LIMIT ${q ? 12 : 50}`, q ? [`${q}%`] : []);
    const out = rows.map((r) => ({ name: String(r.name), tag: String(r.tag), open: r.open === true, members: Number(r.members), v: Math.floor(Number(r.v)) }));
    if (this.boards.size > 200) this.boards.clear();
    this.boards.set(key, { at: Date.now(), rows: out });
    return out;
  }

  /** Makes the next reads fresh (tests, and after progress has been written). */
  refresh(): void { this.ties.clear(); this.cards.clear(); this.boards.clear(); }
}
