/** Live popularity counts, and the developer's activity log on a real (embedded) PostgreSQL database. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ACT_KINDS, Activity, DAY_MS, KEEP_DAYS, RECONNECT_MS } from '../server/activity.ts';
import { migrate, openDb, type Sql } from '../server/db.ts';
import { countModes, rankModes, readPopularity } from '../src/shared/popularity.ts';

const NOON = Date.UTC(2026, 11, 18, 12, 0), MIN = 60_000;
async function fresh(): Promise<Sql> { const sql = await openDb('pglite://memory'); await migrate(sql); return sql; }
async function log(start = NOON) {
  const sql = await fresh(), clock = { t: start };
  const act = new Activity(() => clock.t);
  await act.use(sql);
  return { sql, clock, act, pass: (ms: number): void => { clock.t += ms; } };
}

test('popularity: people per mode, public matches, everyone online; AI pilots, empty rooms and closed seasons are not counted', () => {
  const rooms = [
    { mode: 'tdm' as const, isPublic: true, people: 3 }, { mode: 'tdm' as const, isPublic: true, people: 1 }, { mode: 'tdm' as const, isPublic: false, people: 2 },
    { mode: 'gw' as const, isPublic: true, people: 4 }, { mode: 'ffa' as const, isPublic: true, people: 0 }, { mode: 'xmas' as const, isPublic: false, people: 5 },
  ];
  const open = countModes(rooms, 19, true);
  assert.deepEqual(open, { online: 19, modes: [{ m: 'tdm', players: 6, matches: 2 }, { m: 'ffa', players: 0, matches: 0 }, { m: 'gw', players: 4, matches: 1 }, { m: 'xmas', players: 5, matches: 0 }] },
    'a private room adds its people but is not a public match; a room of AI pilots alone adds nothing; zero is reported as zero');
  assert.deepEqual(countModes(rooms, 19, false).modes.map((x) => x.m), ['tdm', 'ffa', 'gw'], 'the seasonal mode is listed only while its event runs');
  assert.deepEqual(countModes([], 0, true), { online: 0, modes: [{ m: 'tdm', players: 0, matches: 0 }, { m: 'ffa', players: 0, matches: 0 }, { m: 'gw', players: 0, matches: 0 }, { m: 'xmas', players: 0, matches: 0 }] });
  // Sorted by people; the busiest mode is the one marked, ties keep the usual order, and nothing is marked while nobody flies.
  assert.deepEqual([rankModes(open.modes).list.map((x) => x.m), rankModes(open.modes).top], [['tdm', 'xmas', 'gw', 'ffa'], 'tdm']);
  const tie = rankModes([{ m: 'tdm', players: 2, matches: 1 }, { m: 'ffa', players: 0, matches: 0 }, { m: 'gw', players: 2, matches: 1 }]);
  assert.deepEqual([tie.list.map((x) => x.m), tie.top], [['tdm', 'gw', 'ffa'], 'tdm']);
  assert.equal(rankModes(countModes([], 3, false).modes).top, null);
  // What the page shows is only ever what it could check.
  assert.deepEqual(readPopularity({ ok: true, online: 4.7, modes: [{ m: 'gw', players: '3', matches: -2 }, { m: 'nope', players: 9 }, null, { m: 'tdm', players: 1, matches: 1 }] }), { online: 4, modes: [{ m: 'tdm', players: 1, matches: 1 }, { m: 'gw', players: 3, matches: 0 }] });
  assert.equal(readPopularity({ online: 'many' }), null);
  assert.equal(readPopularity(null), null);
});

test('activity: sessions, matches and endings are recorded, newest first, and can be searched and filtered', async () => {
  const { sql, act, pass } = await log();
  const ace = act.begin('a:acct-1', 'acct-1', 'Ace');
  pass(MIN); act.event(ace, 'join', 'tdm', 2);
  const guest = act.begin('g:save-9', null, 'Rookie');
  pass(MIN); act.event(guest, 'join', 'gw', 0);
  pass(8 * MIN); act.event(ace, 'round', 'ffa', 1);
  pass(MIN); act.event(ace, 'leave', 'ffa', 1);
  pass(MIN); act.end(ace, 'left');
  pass(MIN); act.end(guest, 'timeout');
  const drop = act.begin('g:save-3', null, 'Dropper');
  pass(30_000); act.event(drop, 'join', 'gw', 3); act.end(drop, 'lost');
  act.event(drop, 'round', 'gw', 3); act.end(drop, 'left'); act.event('nobody', 'join', 'tdm', 0);
  assert.equal(act.online, 0);

  const all = await act.log({});
  assert.deepEqual(all.rows.map((e) => `${e.name}:${e.kind}${e.mode ? `:${e.mode}:${e.map}` : ''}${e.how ? `:${e.how}` : ''}`), [
    'Dropper:disconnect:gw:3:lost', 'Dropper:join:gw:3', 'Dropper:connect', 'Rookie:disconnect:gw:0:timeout', 'Ace:disconnect:left', 'Ace:leave:ffa:1',
    'Ace:round:ffa:1', 'Rookie:join:gw:0', 'Rookie:connect', 'Ace:join:tdm:2', 'Ace:connect',
  ], 'newest first; a connection that drops in a match is logged with the match it was in; nothing is logged for a session that has ended');
  assert.ok(all.rows.every((e, i) => i === 0 || e.id < all.rows[i - 1].id) && !all.more);
  assert.deepEqual(all.rows.filter((e) => e.guest).length, 6);

  const rows = async (f: Parameters<Activity['log']>[0]): Promise<string[]> => (await act.log(f)).rows.map((e) => `${e.name}:${e.kind}`);
  assert.deepEqual(await rows({ q: 'ROO' }), ['Rookie:disconnect', 'Rookie:join', 'Rookie:connect'], 'search by name, any case');
  assert.deepEqual(await rows({ q: '%' }), [], 'a search is text, never a pattern');
  assert.deepEqual(await rows({ mode: 'gw' }), ['Dropper:disconnect', 'Dropper:join', 'Rookie:disconnect', 'Rookie:join']);
  assert.deepEqual(await rows({ kind: 'disconnect' }), ['Dropper:disconnect', 'Rookie:disconnect', 'Ace:disconnect']);
  assert.deepEqual(await rows({ kind: 'drop table', mode: 'x' }), await rows({}), 'an unknown filter is no filter');
  assert.deepEqual(await rows({ from: NOON + 9 * MIN, to: NOON + 11 * MIN + 1 }), ['Ace:leave', 'Ace:round']);
  assert.deepEqual(await rows({ session: ace }), ['Ace:disconnect', 'Ace:leave', 'Ace:round', 'Ace:join', 'Ace:connect']);
  assert.deepEqual(await rows({ before: all.rows[8].id }), ['Ace:join', 'Ace:connect']);

  const sessions = await act.sessions({});
  assert.deepEqual(sessions.rows.map((s) => [s.name, s.guest, s.started - NOON, s.ended! - s.started, s.how, s.reconnects, s.played]), [
    ['Dropper', true, 13 * MIN, 30_000, 'lost', 0, ['gw:3']],
    ['Rookie', true, MIN, 12 * MIN, 'timeout', 0, ['gw:0']],
    ['Ace', false, 0, 12 * MIN, 'left', 0, ['tdm:2', 'ffa:1']],
  ]);
  assert.deepEqual((await act.sessions({ who: 'ace' })).rows.map((s) => s.id), [ace], 'one pilot\'s history, by exact name');
  assert.deepEqual((await act.sessions({ who: 'ac' })).rows, []);
  assert.deepEqual((await act.sessions({ mode: 'ffa' })).rows.map((s) => s.name), ['Ace']);
  assert.deepEqual((await act.sessions({ q: 'o', from: NOON + 2 * MIN })).rows.map((s) => s.name), ['Dropper']);
  assert.deepEqual((await act.sessions({ before: NOON + MIN })).rows.map((s) => s.name), ['Ace']);

  // What is kept is a callsign, a flag, times, modes and maps: no password, address, location, device or message has a column to go in.
  const cols = async (t: string): Promise<string[]> => (await sql.query('SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY 1', [t])).rows.map((r) => String(r.column_name));
  assert.deepEqual(await cols('act_sessions'), ['account', 'ended', 'guest', 'how', 'id', 'name', 'played', 'reconnects', 'started']);
  assert.deepEqual(await cols('act_events'), ['at', 'how', 'id', 'kind', 'map', 'mode', 'session']);
  assert.deepEqual(await cols('act_peaks'), ['hour', 'peak']);
  const dump = JSON.stringify([(await sql.query('SELECT * FROM act_sessions')).rows, (await sql.query('SELECT * FROM act_events')).rows].map((r) => r.map((x) => Object.values(x).map(String))));
  assert.ok(!dump.includes('save-9') && !dump.includes('save-3'), 'a guest\'s identity is used to recognise a reconnection and is never written down');
  assert.deepEqual((await sql.query('SELECT account FROM act_sessions ORDER BY started')).rows.map((r) => r.account), ['acct-1', null, null]);
  assert.deepEqual([...ACT_KINDS], ['connect', 'reconnect', 'disconnect', 'join', 'rejoin', 'leave', 'round']);
  await sql.close();
});

test('activity: a pilot who comes straight back carries on the same session; later, or as somebody else, it is a new one', async () => {
  const { act, pass } = await log();
  const first = act.begin('g:one', null, 'Flicker');
  act.event(first, 'join', 'tdm', 0);
  pass(5 * MIN); act.end(first, 'lost');
  pass(RECONNECT_MS);
  const again = act.begin('g:one', null, 'Flicker');
  assert.equal(again, first, 'back within two minutes: the same session');
  act.event(again, 'rejoin', 'tdm', 0);
  // A second tab while the first is open is a session of its own, and so is another pilot.
  const tab = act.begin('g:one', null, 'Flicker'), other = act.begin('g:two', null, 'Flicker');
  assert.ok(tab !== first && other !== first && other !== tab);
  assert.equal(act.online, 3);
  act.end(tab, 'left'); act.end(other, 'left');
  pass(MIN); act.end(again, 'left');
  pass(RECONNECT_MS + 1);
  const later = act.begin('g:one', null, 'Flicker');
  assert.notEqual(later, first, 'after that it is a new visit');
  // Signing in or out is never mistaken for a reconnection.
  act.end(later, 'switch');
  assert.notEqual(act.begin('g:one', null, 'Flicker'), later);

  const mine = (await act.sessions({ who: 'flicker' })).rows.find((s) => s.id === first)!;
  assert.deepEqual([mine.reconnects, mine.ended! - mine.started, mine.how], [1, 8 * MIN, 'left'], 'one session, from the first connection to the last goodbye');
  assert.deepEqual((await act.log({ session: first })).rows.map((e) => `${e.kind}${e.how ? `:${e.how}` : ''}`), ['disconnect:left', 'rejoin', 'reconnect', 'disconnect:lost', 'join', 'connect']);
});

test('activity: history outlives clean and abrupt restarts, a failed write loses and repeats nothing, and 90 days is the limit', async () => {
  const sql = await fresh(), clock = { t: NOON };
  let fail = 0, writes = 0;
  const flaky: Sql = { query: (text, params) => { if (/^\s*INSERT INTO act_events/.test(text)) { writes++; if (fail-- > 0) return Promise.reject(new Error('connection lost')); } return sql.query(text, params); }, close: () => sql.close() };
  let act = new Activity(() => clock.t);
  // Before the database is there, nothing is lost: it is written once it is.
  const early = act.begin('a:acct-1', 'acct-1', 'Early');
  await act.flush();
  await act.use(flaky);
  assert.deepEqual((await act.sessions({})).rows.map((s) => [s.name, s.ended]), [['Early', null]]);
  clock.t += MIN; act.event(early, 'join', 'tdm', 1);
  fail = 1;
  await act.flush();
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM act_events')).rows[0].n, 1, 'the write that failed has not happened');
  await act.flush(); await act.flush();
  assert.deepEqual((await act.log({})).rows.map((e) => e.kind), ['join', 'connect'], 'and then it has, exactly once');
  // Nothing to say and nobody online: the database is left alone.
  act.end(early, 'left'); await act.flush();
  const quiet = writes; let asked = 0;
  const count: Sql = { query: (text, params) => { asked++; return sql.query(text, params); }, close: () => sql.close() };
  act = new Activity(() => clock.t); await act.use(count);
  asked = 0; clock.t += 10 * MIN; await act.flush(); await act.flush();
  assert.deepEqual([asked, writes], [0, quiet]);

  // A clean stop ends every session there and then; the next server finds the whole history.
  const a = act.begin('a:acct-1', 'acct-1', 'Early');
  clock.t += 1000;
  const b = act.begin('g:x', null, 'Guest');
  clock.t += 3 * MIN - 1000; act.event(b, 'join', 'gw', 0);
  await act.stop();
  act = new Activity(() => clock.t); await act.use(sql);
  assert.deepEqual((await act.sessions({})).rows.map((s) => [s.name, s.how, s.ended! - s.started]), [['Guest', 'restart', 3 * MIN - 1000], ['Early', 'restart', 3 * MIN], ['Early', 'left', MIN]]);
  assert.equal(act.begin('g:x', null, 'Guest') === b || act.begin('a:acct-1', 'acct-1', 'Early') === a, false, 'after a restart everybody starts a new session');

  // An abrupt stop: the sessions left open are closed at the last moment the server was known to be running.
  await act.flush();
  clock.t += 2 * MIN; await act.flush();
  const known = clock.t;
  clock.t += 40 * MIN;
  act = new Activity(() => clock.t); await act.use(sql);
  const crashed = (await act.sessions({})).rows.slice(0, 2);
  assert.deepEqual(crashed.map((s) => [s.how, s.ended]), [['restart', known], ['restart', known]]);
  assert.equal((await act.log({ kind: 'disconnect' })).rows.filter((e) => e.how === 'restart').length, 4);
  assert.equal(act.online, 0);

  // Retention: detailed activity older than 90 days is removed, and nothing newer is.
  const old = act.begin('g:old', null, 'Ancient'); act.event(old, 'join', 'tdm', 0); act.end(old, 'left');
  await act.flush();
  const before = (await act.sessions({})).rows.length;
  clock.t += KEEP_DAYS * DAY_MS - MIN;
  await act.purge();
  assert.deepEqual((await act.sessions({})).rows.map((s) => s.name), ['Ancient'], 'the day before the limit, the newest is still there');
  assert.ok(before > 1);
  clock.t += 61 * MIN;
  await act.purge();
  assert.deepEqual([(await act.sessions({})).rows.length, (await act.log({})).rows.length, (await sql.query('SELECT count(*)::int AS n FROM act_peaks')).rows[0].n], [0, 0, 0]);
  await sql.close();
});

test('activity: today\'s figures, the peak, the average and the daily and weekly graphs, by the viewer\'s own calendar', async () => {
  // Friday 18 December 2026, 12:00 UTC.
  const { sql, act, clock, pass } = await log();
  const DAY = Math.floor(NOON / DAY_MS);
  // Yesterday: three sessions by two pilots, at most two at once.
  clock.t = NOON - DAY_MS;
  let a = act.begin('a:1', 'acct-1', 'Ace'), g = act.begin('g:1', null, 'Guest');
  pass(10 * MIN); act.end(a, 'left'); act.end(g, 'left');
  pass(10 * MIN); a = act.begin('a:1', 'acct-1', 'Ace'); pass(20 * MIN); act.end(a, 'left');
  // Ten days ago (the week before last): one session.
  clock.t = NOON - 10 * DAY_MS; g = act.begin('g:2', null, 'Old'); pass(30 * MIN); act.end(g, 'left');
  // Today: Ace twice, another registered pilot, two guests; four at once at the busiest moment, two still on.
  clock.t = NOON - 3 * 60 * MIN;
  a = act.begin('a:1', 'acct-1', 'Ace'); pass(20 * MIN); act.end(a, 'left');
  pass(60 * MIN);
  a = act.begin('a:1', 'acct-1', 'Ace'); act.begin('a:2', 'acct-2', 'Bee'); g = act.begin('g:3', null, 'Guest'); const h = act.begin('g:4', null, 'Other');
  act.event(g, 'join', 'ffa', 2);
  pass(40 * MIN); act.end(a, 'left'); act.end(h, 'left');
  clock.t = NOON;
  const o = await act.overview(0);
  assert.deepEqual([o.now, o.online, o.today], [NOON, 2, { sessions: 5, registered: 2, peak: 4 }]);
  assert.deepEqual(o.live.map((p) => [p.name, p.guest, p.mode, p.map, NOON - p.since]), [['Bee', false, '', -1, 100 * MIN], ['Guest', true, 'ffa', 2, 100 * MIN]]);
  // Seven days: 10+10+20 yesterday, 20+40+40 and two still open for 100 minutes today.
  assert.ok(Math.abs(o.avg - ((10 + 10 + 20 + 20 + 40 + 40 + 100 + 100) / 8) * MIN) < 1);
  assert.equal(o.days.length, 14);
  assert.deepEqual(o.days.map((x) => x.d), Array.from({ length: 14 }, (_, i) => DAY - 13 + i));
  assert.deepEqual(o.days.slice(-2), [{ d: DAY - 1, sessions: 3, players: 2, peak: 2 }, { d: DAY, sessions: 5, players: 4, peak: 4 }]);
  assert.deepEqual(o.days[3], { d: DAY - 10, sessions: 1, players: 1, peak: 1 });
  assert.ok(o.days.every((x, i) => [3, 12, 13].includes(i) || (x.sessions === 0 && x.players === 0 && x.peak === 0)), 'a day nobody played is a zero, not a gap');
  // Weeks run Monday to Sunday: this one began on the 14th, and ten days ago was the week of the 7th.
  assert.equal(o.weeks.length, 12);
  assert.deepEqual(o.weeks.slice(-2), [{ d: DAY - 11, sessions: 1, players: 1, peak: 1 }, { d: DAY - 4, sessions: 8, players: 4, peak: 4 }]);
  assert.equal(new Date((DAY - 4) * DAY_MS).getUTCDay(), 1);
  assert.ok(o.weeks.slice(0, 10).every((x) => x.sessions === 0));
  // Thirteen hours east it is already Saturday, which began at 11:00 UTC: everything so far, yesterday afternoon's flying included, was on Friday there.
  const east = await act.overview(13 * 60);
  assert.deepEqual(east.today, { sessions: 0, registered: 0, peak: 2 });
  assert.deepEqual(east.days.slice(-2).map((x) => [x.d, x.sessions, x.peak]), [[DAY, 8, 4], [DAY + 1, 0, 2]]);
  // Twelve hours west Friday has only just begun: all of it was Thursday there.
  assert.deepEqual((await act.overview(-12 * 60)).days.slice(-2).map((x) => [x.d, x.sessions]), [[DAY - 1, 8], [DAY, 0]]);
  assert.deepEqual((await act.overview('nonsense')).today, o.today);
  await sql.close();
});
