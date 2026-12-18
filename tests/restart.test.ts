/**
 * Account progress across server restarts and devices, and the server without any database: starts
 * the real server process, stops it (cleanly and abruptly) and starts it again on the same database.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { upgradeCost } from '../src/shared/aircraft.ts';
import type { ProfileMessage, ServerMessage } from '../src/shared/protocol.ts';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const dir = mkdtempSync(join(tmpdir(), 'pw-accounts-'));
const running: ChildProcess[] = [];
after(() => { for (const p of running) p.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });

async function start(port: number, database: string): Promise<ChildProcess> {
  const p = spawn(process.execPath, ['server/index.ts'], { env: { ...process.env, PORT: String(port), PROFILE_SECRET: 'test-only-secret', DATABASE_URL: database }, stdio: 'ignore' });
  running.push(p);
  for (let i = 0; i < 200; i++) {
    try {
      const h = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { accounts?: boolean };
      if (h.accounts || !database) return p;
    } catch { /* not listening yet */ }
    await sleep(100);
  }
  throw new Error('server did not start');
}
function stop(p: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): Promise<void> {
  return new Promise((done) => { p.once('exit', () => done()); p.kill(signal); });
}

async function api(port: number, path: string, body: Record<string, unknown>, tok = ''): Promise<{ status: number } & Record<string, unknown>> {
  const r = await fetch(`http://127.0.0.1:${port}/api/${path}`, { method: 'POST', body: JSON.stringify(body), headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
  return { status: r.status, ...(await r.json() as object) };
}

/** Connects, says hello, and returns the profile the server answers with plus any account notice. */
async function hello(port: number, o: { tok?: string; save?: string }, then?: (ws: WebSocket) => void, want = 1): Promise<{ profile: ProfileMessage; notice: string }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise<void>((ok, fail) => { ws.onopen = () => ok(); ws.onerror = () => fail(new Error('connect failed')); });
  let notice = '', seen = 0;
  const profile = await new Promise<ProfileMessage>((ok, fail) => {
    const t = setTimeout(() => fail(new Error('no profile')), 5000);
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as ServerMessage;
      if (m.t === 'acct') notice = m.state;
      if (m.t !== 'profile') return;
      if (++seen === 1) then?.(ws);
      if (seen >= want) { clearTimeout(t); ok(m); }
    };
    ws.send(JSON.stringify({ t: 'hello', name: 'Tester', aircraft: 0, ...o }));
  });
  ws.close();
  return { profile, notice };
}

function issue(body: Record<string, unknown>): string {
  const b = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${b}.${createHmac('sha256', 'test-only-secret').update(b).digest('base64url')}`;
}

test('account progress survives clean and abrupt server restarts and follows the pilot to another device', { timeout: 90_000 }, async () => {
  const port = 20000 + Math.floor(Math.random() * 20000), database = `pglite://${dir}`;
  const save = issue({ v: 1, id: 'restart-guest-1', n: 12, c: 5000, u: { skylance: [1, 0, 0, 0, 0, 0, 0, 0, 0] }, s: { kills: 9, deaths: 4, assists: 2, targets: 11, wins: 2, matches: 5, earned: 5200 }, k: { skylance: [3, 1] } });
  let server = await start(port, database);

  const reg = await api(port, 'register', { username: 'Phoenix_7', password: 'correct-horse-7', save });
  assert.deepEqual([reg.status, reg.migrated], [200, true]);
  const tok = String(reg.token);
  // Spend some coins on the account, then stop the server the way the host does on every deploy.
  let p = (await hello(port, { tok }, (ws) => ws.send(JSON.stringify({ t: 'buy', a: 0, cat: 1 })), 2)).profile;
  const afterFirst = 5000 - upgradeCost(0);
  assert.deepEqual([p.coins, p.up.skylance], [afterFirst, [1, 1, 0, 0, 0, 0, 0, 0, 0, 0]]);
  await stop(server, 'SIGTERM');

  server = await start(port, database);
  p = (await hello(port, { tok })).profile;
  assert.deepEqual([p.acct?.name, p.coins, p.up.skylance, p.stats.kills, p.skins?.skylance, p.save], ['Phoenix_7', afterFirst, [1, 1, 0, 0, 0, 0, 0, 0, 0, 0], 9, [3, 1], ''], 'the same session and progress after a restart');
  // A second device signs in with the password and sees the same pilot.
  const other = await api(port, 'login', { username: 'phoenix_7', password: 'correct-horse-7' });
  assert.equal((await hello(port, { tok: String(other.token) })).profile.coins, afterFirst);
  // The guest save that was moved in stays void after a restart, so the balance cannot be had twice.
  const ghost = await hello(port, { save });
  assert.deepEqual([ghost.profile.coins, ghost.profile.acct], [200, undefined]);
  assert.equal((await api(port, 'register', { username: 'Phoenix_8', password: 'correct-horse-7', save })).migrated, false);

  // An abrupt stop (crash, power cut) right after a purchase: purchases are written at once.
  p = (await hello(port, { tok: String(other.token) }, (ws) => ws.send(JSON.stringify({ t: 'buy', a: 0, cat: 2 })), 2)).profile;
  const afterSecond = afterFirst - upgradeCost(0);
  assert.equal(p.coins, afterSecond);
  await sleep(400);
  await stop(server, 'SIGKILL');
  server = await start(port, database);
  p = (await hello(port, { tok })).profile;
  assert.deepEqual([p.coins, p.up.skylance], [afterSecond, [1, 1, 1, 0, 0, 0, 0, 0, 0, 0]]);
  await stop(server, 'SIGTERM');
});

test('without a database nothing changes for guests, and account requests are declined politely', { timeout: 30_000 }, async () => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = await start(port, '');
  const h = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { ok: boolean; accounts: boolean };
  assert.deepEqual([h.ok, h.accounts], [true, false]);
  const save = issue({ v: 1, id: 'plain-guest-1', n: 3, c: 640, u: {}, s: { kills: 2, deaths: 1, assists: 0, targets: 0, wins: 0, matches: 1, earned: 440 } });
  const g = await hello(port, { save });
  assert.deepEqual([g.profile.coins, g.profile.accounts, g.profile.acct, g.notice], [640, false, undefined, '']);
  assert.ok(g.profile.save.length > 20, 'the guest still receives a signed save');
  assert.equal((await hello(port, { save: g.profile.save })).profile.coins, 640, 'and the re-signed save is accepted');
  for (const path of ['register', 'login', 'transfer', 'me']) assert.equal((await api(port, path, { username: 'Someone', password: 'correct-horse-7', save })).status, 503);
  // A signed-in browser reaching a server whose account service is away: told so, plays as its guest, loses nothing.
  const away = await hello(port, { tok: 'A'.repeat(43), save });
  assert.deepEqual([away.notice, away.profile.coins], ['unavailable', 640]);
  await stop(server, 'SIGTERM');
});
