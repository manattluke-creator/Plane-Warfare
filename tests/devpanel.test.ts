/**
 * The developer's dashboard and the live mode counts, on the real server process: who is let in (one
 * account, by its id), who is not (everybody else, whatever they are called), and what the menu is told.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { openDb } from '../server/db.ts';
import type { ActOverview } from '../server/activity.ts';
import type { Popularity } from '../src/shared/popularity.ts';
import type { ProfileMessage, ServerMessage } from '../src/shared/protocol.ts';
import { xmasOpen } from '../src/shared/xmas.ts';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const dir = mkdtempSync(join(tmpdir(), 'pw-dev-'));
const running: ChildProcess[] = [];
after(() => { for (const p of running) p.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
const PORT = 20000 + Math.floor(Math.random() * 20000), DB = `pglite://${dir}`, HTTP = `http://127.0.0.1:${PORT}`;

async function start(): Promise<ChildProcess> {
  const p = spawn(process.execPath, ['server/index.ts'], { env: { ...process.env, PORT: String(PORT), PROFILE_SECRET: 'test-only-secret', DATABASE_URL: DB }, stdio: 'ignore' });
  running.push(p);
  for (let i = 0; i < 200; i++) {
    try { if (((await (await fetch(`${HTTP}/health`)).json()) as { accounts?: boolean }).accounts) return p; } catch { /* not listening yet */ }
    await sleep(100);
  }
  throw new Error('server did not start');
}
const stop = (p: ChildProcess): Promise<void> => new Promise((done) => { p.once('exit', () => done()); p.kill('SIGTERM'); });
async function post(path: string, body: Record<string, unknown>, tok = ''): Promise<{ status: number } & Record<string, unknown>> {
  const r = await fetch(`${HTTP}/api/${path}`, { method: 'POST', body: JSON.stringify(body), headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
  return { status: r.status, ...(await r.json() as object) };
}
async function get(path: string, tok = ''): Promise<{ status: number; text: string; body: Record<string, unknown> }> {
  const r = await fetch(`${HTTP}/${path}`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} }), text = await r.text();
  return { status: r.status, text, body: JSON.parse(text) as Record<string, unknown> };
}

interface Pilot { ws: WebSocket; profile: ProfileMessage; got: ServerMessage[]; say: (m: Record<string, unknown>) => void; wait: (t: ServerMessage['t']) => Promise<ServerMessage>; close: () => Promise<void> }
async function pilot(name: string, tok = ''): Promise<Pilot> {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`), got: ServerMessage[] = [];
  await new Promise<void>((ok, fail) => { ws.onopen = () => ok(); ws.onerror = () => fail(new Error('connect failed')); });
  ws.onmessage = (e) => { if (typeof e.data === 'string') got.push(JSON.parse(e.data) as ServerMessage); };
  const wait = async (t: ServerMessage['t']): Promise<ServerMessage> => {
    for (let i = 0; i < 100; i++) { const m = got.find((x) => x.t === t); if (m) return m; await sleep(50); }
    throw new Error(`no ${t} message for ${name}`);
  };
  ws.send(JSON.stringify({ t: 'hello', name, aircraft: 0, tok: tok || undefined }));
  const profile = await wait('profile') as unknown as ProfileMessage;
  return { ws, profile, got, wait, say: (m) => ws.send(JSON.stringify(m)), close: async () => { ws.close(); await sleep(150); } };
}
const modes = async (): Promise<Popularity> => (await get('modes')).body as unknown as Popularity;
const count = (p: Popularity, m: string): [number, number] => { const row = p.modes.find((x) => x.m === m)!; return [row.players, row.matches]; };

test('live mode counts and the developer dashboard: one account by its id, and nobody else by any name', { timeout: 120_000 }, async () => {
  let server = await start();
  // ---- First run: accounts exist, but nobody has been made the developer. ----
  const dev = await post('register', { username: 'DEV', password: 'correct-horse-7' });
  const other = await post('register', { username: 'Maverick', password: 'correct-horse-8' });
  assert.deepEqual([dev.status, other.status], [200, 200]);
  const devTok = String(dev.token), otherTok = String(other.token);
  // Registering the name is worth nothing: access was settled once, by account id, and this database has no developer.
  assert.equal((await get('api/dev/overview', devTok)).status, 404);
  const early = await pilot('x', devTok);
  assert.equal(early.profile.acct?.name, 'DEV');
  assert.equal(early.profile.dev, undefined, 'no hidden button either');
  await early.close();

  // Popularity, as the menu asks for it: nobody yet.
  const empty = await modes();
  assert.equal(empty.online, 0);
  assert.deepEqual(empty.modes.map((x) => x.m), xmasOpen() ? ['tdm', 'ffa', 'gw', 'xmas'] : ['tdm', 'ffa', 'gw']);
  assert.ok(empty.modes.every((x) => x.players === 0 && x.matches === 0), 'zero is reported as zero');
  // Three pilots: two fly Team Deathmatch (a public match, filled with AI pilots), one opens a private Ground War, and one stays in the menu.
  const a = await pilot('Alpha'), b = await pilot('Bravo', otherTok), c = await pilot('Charlie'), d = await pilot('Delta');
  a.say({ t: 'quick', mode: 'tdm' }); await a.wait('welcome');
  b.say({ t: 'quick', mode: 'tdm' }); await b.wait('welcome');
  c.say({ t: 'create', mode: 'gw', name: 'Mine', pub: false, bots: true }); await c.wait('welcome');
  const busy = await modes();
  assert.equal(busy.online, 4, 'everybody connected, in a match or not');
  assert.deepEqual([count(busy, 'tdm'), count(busy, 'gw'), count(busy, 'ffa')], [[2, 1], [1, 0], [0, 0]], 'people only: the AI pilots filling both matches are not counted, and a private match is not a public one');
  const health = (await get('health')).body as { players: number };
  assert.equal(health.players, 3);
  // Joining a chosen mode directly: a pilot who asks for Free-for-All gets a Free-for-All match.
  d.say({ t: 'quick', mode: 'ffa' });
  assert.equal((await d.wait('welcome') as Extract<ServerMessage, { t: 'welcome' }>).mode, 'ffa');
  assert.deepEqual(count(await modes(), 'ffa'), [1, 1]);
  a.say({ t: 'leave' }); await sleep(150);
  assert.deepEqual(count(await modes(), 'tdm'), [1, 1]);
  await a.close(); await b.close(); await c.close(); await d.close();
  const after = await modes();
  assert.equal(after.online, 0);
  assert.ok(after.modes.every((x) => x.players === 0 && x.matches === 0), 'a match nobody is connected to is not an active one');
  assert.ok(!/name|Alpha|Bravo|Maverick|code/i.test((await get('modes')).text), 'counts only: no names and no room codes');
  await stop(server);

  // ---- The developer is whoever the database's one-time setting names, as an account id. Here the test plays that part. ----
  const sql = await openDb(DB);
  assert.deepEqual((await sql.query(`SELECT v FROM server_settings WHERE k = 'dev_account'`)).rows.map((r) => r.v), [''], 'on a database with no such account, the step that settles it leaves nobody');
  await sql.query(`UPDATE server_settings SET v = (SELECT id FROM accounts WHERE uname = 'dev') WHERE k = 'dev_account'`);
  await sql.close();
  server = await start();

  const mine = await pilot('x', devTok), theirs = await pilot('x', otherTok), guest = await pilot('DEV');
  assert.equal(mine.profile.dev, true);
  assert.deepEqual([theirs.profile.dev, guest.profile.dev], [undefined, undefined]);
  assert.notEqual(guest.profile.call ?? 'DEV', 'DEV', 'a guest cannot even fly under the name');
  theirs.say({ t: 'quick', mode: 'gw' }); await theirs.wait('welcome');

  // Everybody but that one account is told there is nothing there, exactly as for an address that does not exist.
  const nothing = await get('api/dev/nothing-here', devTok), missing = await get('api/no-such-thing');
  for (const path of ['api/dev/overview', 'api/dev/log', 'api/dev/sessions', 'api/dev/log?q=Alpha', 'api/dev/']) {
    for (const tok of ['', otherTok, 'x'.repeat(32), `${devTok.slice(0, -1)}${devTok.endsWith('A') ? 'B' : 'A'}`]) {
      const r = await get(path, tok);
      assert.deepEqual([r.status, r.text], [404, missing.text], `${path} as ${tok ? 'somebody else' : 'nobody'}`);
    }
    const r = await fetch(`${HTTP}/${path}`, { method: 'POST', body: '{}', headers: { Authorization: `Bearer ${otherTok}` } });
    assert.equal(r.status, 404);
  }
  assert.deepEqual([nothing.status, nothing.text], [404, missing.text]);
  for (const path of ['dev', 'dev/overview', 'activity', 'api/activity', 'api/sessions']) assert.equal((await fetch(`${HTTP}/${path}`)).status, 404, `${path} is not a public address`);

  // The developer sees who is on, what they are flying, and the history from before the restart.
  const o = (await get('api/dev/overview?tz=0', devTok)).body as unknown as ActOverview & { ok: boolean; matches: { mode: string; people: number; isPublic: boolean }[] };
  assert.equal(o.ok, true);
  assert.equal(o.online, 3);
  assert.deepEqual(o.live.map((p) => [p.name, p.guest, p.mode]).sort(), [['DEV', false, ''], ['Maverick', false, 'gw'], [guest.profile.call, true, '']].sort());
  assert.deepEqual(o.matches.map((m) => [m.mode, m.people, m.isPublic]), [['gw', 1, true]]);
  assert.ok(o.today.sessions >= 8 && o.today.registered === 2 && o.today.peak >= 4, JSON.stringify(o.today));
  assert.deepEqual([o.days.length, o.weeks.length, o.days[13].sessions, o.weeks[11].sessions], [14, 12, o.today.sessions, o.today.sessions]);

  const sessions = (await get('api/dev/sessions', devTok)).body as { rows: { name: string; guest: boolean; how: string | null; ended: number | null; started: number; played: string[] }[] };
  const was = (name: string) => sessions.rows.filter((s) => s.name === name && s.ended !== null);
  assert.deepEqual(was('Alpha').map((s) => [s.guest, s.how, s.played.map((x) => x.split(':')[0])]), [[true, 'left', ['tdm']]]);
  assert.deepEqual(was('Maverick').map((s) => [s.guest, s.how, s.played.map((x) => x.split(':')[0])]), [[false, 'left', ['tdm']]]);
  assert.deepEqual(was('Charlie')[0].played.map((x) => x.split(':')[0]), ['gw']);
  assert.ok(sessions.rows.every((s, i) => i === 0 || s.started <= sessions.rows[i - 1].started), 'newest first');
  assert.ok(sessions.rows.filter((s) => s.ended === null).length === 3);
  const log = (await get('api/dev/log?q=alpha', devTok)).body as { rows: { name: string; kind: string; mode: string | null; how: string | null }[] };
  assert.deepEqual(log.rows.map((e) => `${e.kind}${e.mode ? `:${e.mode}` : ''}${e.how ? `:${e.how}` : ''}`), ['disconnect:left', 'leave:tdm', 'round:tdm', 'join:tdm', 'connect'], 'joined, the match began once there were two, left, closed the page');
  const joins = (await get('api/dev/log?kind=join&mode=gw', devTok)).body as { rows: { name: string }[] };
  assert.deepEqual(joins.rows.map((e) => e.name), ['Maverick', 'Charlie']);
  // Nothing in any answer but callsigns, flags, times, modes and maps.
  for (const path of ['api/dev/overview', 'api/dev/log', 'api/dev/sessions']) {
    const text = (await get(path, devTok)).text;
    assert.ok(!/pass|recovery|token|"ip"|address|agent|correct-horse|127\.0\.0\.1/i.test(text), `${path} carries nothing private`);
  }
  await mine.close(); await theirs.close(); await guest.close();

  // The name changes hands: the old account is deleted and somebody registers it again. They are a different account, so they get nothing.
  assert.equal((await post('delete', { password: 'correct-horse-7' }, devTok)).status, 200);
  const taken = await post('register', { username: 'dev', password: 'correct-horse-9' });
  assert.equal(taken.status, 200);
  assert.equal((await get('api/dev/overview', String(taken.token))).status, 404);
  assert.equal((await get('api/dev/overview', devTok)).status, 404);
  const imposter = await pilot('x', String(taken.token));
  assert.deepEqual([imposter.profile.acct?.name, imposter.profile.dev], ['dev', undefined]);
  await imposter.close();
  await stop(server);
});
