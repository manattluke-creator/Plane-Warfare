/**
 * The live mode counts and the Developer Panel's access code, on the real server process: the code alone opens
 * the panel, whoever is signed in; wrong codes lock the browser out through refreshes, account switches and restarts.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import type { Popularity } from '../src/shared/popularity.ts';
import type { ProfileMessage, ServerMessage } from '../src/shared/protocol.ts';
import { xmasOpen } from '../src/shared/xmas.ts';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const dir = mkdtempSync(join(tmpdir(), 'pw-dev-'));
const running: ChildProcess[] = [];
after(() => { for (const p of running) p.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
const PORT = 20000 + Math.floor(Math.random() * 20000), DB = `pglite://${dir}`, HTTP = `http://127.0.0.1:${PORT}`;

const CODE = 'Test-Only-Code-7731';
async function start(code: string | null = CODE): Promise<ChildProcess> {
  const env: Record<string, string | undefined> = { ...process.env, PORT: String(PORT), PROFILE_SECRET: 'test-only-secret', DATABASE_URL: DB, DEV_ACCESS_CODE: code ?? undefined };
  if (code === null) delete env.DEV_ACCESS_CODE;
  const p = spawn(process.execPath, ['server/index.ts'], { env, stdio: 'ignore' });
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

/** One Developer Panel request, optionally as a signed-in pilot (which must make no difference). */
async function dev(path: string, body: Record<string, unknown>, acct = ''): Promise<{ status: number; text: string; body: Record<string, unknown> }> {
  const r = await fetch(`${HTTP}/api/dev/${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(acct ? { Authorization: `Bearer ${acct}` } : {}) } });
  const text = await r.text();
  return { status: r.status, text, body: JSON.parse(text) as Record<string, unknown> };
}

test('live mode counts, and a Developer Panel opened by the access code alone, never by an account', { timeout: 180_000 }, async () => {
  let server = await start();
  const dv = await post('register', { username: 'DEV', password: 'correct-horse-7' });
  const other = await post('register', { username: 'Maverick', password: 'correct-horse-8' });
  assert.deepEqual([dv.status, other.status], [200, 200]);
  const devTok = String(dv.token), otherTok = String(other.token);
  const early = await pilot('x', devTok);
  assert.equal(early.profile.acct?.name, 'DEV');
  assert.ok(!('dev' in early.profile), 'being called DEV is worth nothing');
  await early.close();

  // ---- Live popularity, as the main menu asks for it. ----
  const empty = await modes();
  assert.equal(empty.online, 0);
  assert.deepEqual(empty.modes.map((x) => x.m), xmasOpen() ? ['tdm', 'ffa', 'gw', 'xmas'] : ['tdm', 'ffa', 'gw']);
  assert.ok(empty.modes.every((x) => x.players === 0 && x.matches === 0), 'zero is reported as zero');
  const a = await pilot('Alpha'), b = await pilot('Bravo', otherTok), c = await pilot('Charlie'), d = await pilot('Delta');
  a.say({ t: 'quick', mode: 'tdm' }); await a.wait('welcome');
  b.say({ t: 'quick', mode: 'tdm' }); await b.wait('welcome');
  c.say({ t: 'create', mode: 'gw', name: 'Mine', pub: false, bots: true }); await c.wait('welcome');
  const busy = await modes();
  assert.equal(busy.online, 4, 'everybody connected, in a match or not');
  assert.deepEqual([count(busy, 'tdm'), count(busy, 'gw'), count(busy, 'ffa')], [[2, 1], [1, 0], [0, 0]], 'people only, and a private match is not a public one');
  d.say({ t: 'quick', mode: 'ffa' });
  assert.equal((await d.wait('welcome') as Extract<ServerMessage, { t: 'welcome' }>).mode, 'ffa', 'Join goes straight to the chosen mode');
  a.say({ t: 'leave' }); await sleep(150);
  assert.deepEqual(count(await modes(), 'tdm'), [1, 1]);
  await a.close(); await c.close(); await d.close();
  assert.ok(!/name|Alpha|Bravo|Maverick|code/i.test((await get('modes')).text), 'counts only');

  // ---- Nothing comes out without a token: not for nobody, not for any account, not by GET. ----
  for (const path of ['overview', 'log', 'sessions', 'nothing']) {
    for (const acct of ['', devTok, otherTok]) {
      const r = await dev(path, { token: 'x'.repeat(43) }, acct);
      assert.equal(r.status, 401, `${path} with ${acct ? 'an account' : 'nothing'}`);
      assert.ok(!/rows|online|today/.test(r.text));
    }
    assert.equal((await get(`api/dev/${path}`, devTok)).status, 404);
  }
  for (const path of ['dev', 'dev/overview', 'api/activity']) assert.equal((await fetch(`${HTTP}/${path}`)).status, 404);

  // ---- Wrong codes: counted for this browser whichever account is signed in, four and then 30 minutes. ----
  const s0 = (await dev('status', {})).body as { ready: boolean; left: number; until: number; device: string };
  assert.deepEqual([s0.ready, s0.left, s0.until, (s0 as { setup?: string }).setup], [true, 4, 0, '']);
  const browser = s0.device;
  for (const [left, acct] of [[3, ''], [2, devTok], [1, otherTok]] as const) {
    const r = (await dev('unlock', { device: browser, code: 'not-the-code' }, acct)).body;
    assert.deepEqual([r.ok, r.token, r.wrong, r.left], [true, '', true, left], 'switching account changes nothing');
  }
  const locked = (await dev('unlock', { device: browser, code: 'still-wrong' })).body as { left: number; until: number; now: number; why: string };
  assert.deepEqual([locked.left, locked.why], [0, 'device']);
  assert.ok(Math.abs(locked.until - locked.now - 30 * 60_000) < 2000, 'locked for 30 minutes');
  assert.equal((await dev('unlock', { device: browser, code: CODE }, devTok)).body.token, '', 'the right code waits out the lockout too');
  // A refresh (the same stored id) or a sign-out (no account) finds it still locked.
  assert.deepEqual([(await dev('status', { device: browser })).body.left, (await dev('status', { device: browser }, otherTok)).body.why], [0, 'device']);

  // ---- The right code, from another browser, as a guest: a token for that browser only. ----
  const mine = (await dev('unlock', { code: `${CODE} ` })).body as { token: string; device: string; idle: number };
  assert.match(mine.token, /^[\w-]{43}$/);
  assert.equal(mine.idle, 30 * 60_000);
  const o = (await dev('overview', { token: mine.token, device: mine.device, tz: 0, act: true })).body as { ok: boolean; online: number; live: { name: string }[]; days: unknown[]; matches: unknown[] };
  assert.deepEqual([o.ok, o.online, o.live.map((p) => p.name), o.days.length, o.matches.length], [true, 1, ['Maverick'], 14, 1]);
  const log = (await dev('log', { token: mine.token, device: mine.device, q: 'alpha' })).body as { rows: { kind: string }[] };
  assert.deepEqual(log.rows.map((e) => e.kind), ['disconnect', 'leave', 'round', 'join', 'connect'], 'the history, search included, is all there');
  const sessions = (await dev('sessions', { token: mine.token, device: mine.device, who: 'Charlie' })).body as { rows: { played: string[] }[] };
  assert.deepEqual(sessions.rows.map((x) => x.played.map((y) => y.split(':')[0])), [['gw']]);
  assert.equal((await dev('overview', { token: mine.token, device: browser })).status, 401, 'another browser cannot use it');
  assert.equal((await dev('overview', { token: mine.token })).status, 401);
  for (const path of ['status', 'unlock', 'overview', 'log', 'sessions']) {
    const text = (await dev(path, { token: mine.token, device: mine.device, code: 'wrong-code-x' })).text;
    assert.ok(!text.includes(CODE) && !/password|recovery|correct-horse|127\.0\.0\.1/i.test(text), `${path} gives nothing away`);
  }
  assert.deepEqual((await dev('lock', { token: mine.token })).status, 200);
  assert.equal((await dev('overview', { token: mine.token, device: mine.device })).status, 401, 'Lock ends it');
  const again = (await dev('unlock', { device: mine.device, code: CODE })).body as { token: string };
  assert.match(again.token, /^[\w-]{43}$/);
  await b.close();
  await stop(server);

  // ---- A restart keeps the lockout and forgets every token. ----
  server = await start();
  const after = (await dev('status', { device: browser })).body as { left: number; why: string };
  assert.deepEqual([after.left, after.why], [0, 'device']);
  assert.equal((await dev('overview', { token: again.token, device: mine.device })).status, 401);
  await stop(server);

  // ---- No code configured: the panel cannot be opened at all. ----
  server = await start(null);
  assert.deepEqual([(await dev('status', {})).body.ready, (await dev('status', {})).body.setup], [false, 'unset']);
  const off = await dev('unlock', { code: CODE });
  assert.deepEqual([off.status, off.body.token], [503, undefined]);
  assert.equal((await dev('overview', { token: again.token, device: mine.device })).status, 401);
  await stop(server);

  // ---- A code too short to use: the panel says why, and the code still opens nothing. ----
  server = await start('abc1234');
  const short = (await dev('status', {})).body;
  assert.deepEqual([short.ready, short.setup], [false, 'short']);
  assert.equal((await dev('unlock', { code: 'abc1234' })).status, 503);
  await stop(server);
});
