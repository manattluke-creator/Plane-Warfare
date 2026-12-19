/** The Developer Panel's lock, on a real (embedded) PostgreSQL database with a clock the test controls. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_FAILS, CODE_MAX, DevGate, IDLE_MS, LOCK_MS, NET_FAILS, TRIES } from '../server/devaccess.ts';
import { migrate, openDb } from '../server/db.ts';

const CODE = 'Correct-Horse-42', MIN = 60_000;
async function setup(code: string | null = CODE) {
  const sql = await openDb('pglite://memory');
  await migrate(sql);
  const clock = { t: Date.UTC(2026, 11, 19, 12) };
  return { sql, clock, gate: new DevGate(sql, 'secret-for-tests', code ?? undefined, () => clock.t) };
}

test('dev gate: no code, or too short a one, keeps the panel locked for everybody', async () => {
  for (const [code, problem] of [[null, 'unset'], ['', 'unset'], ['   ', 'unset'], ['short7!', 'short'], [' 1234567 ', 'short'], ['x'.repeat(129), 'long']] as const) {
    const { gate, sql } = await setup(code);
    assert.equal(gate.ready, false);
    assert.equal(gate.problem, problem, JSON.stringify(code));
    const r = await gate.unlock('', '1.1.1.1', code ?? '');
    assert.equal(r.token, '', `${JSON.stringify(code)} opens nothing`);
    await sql.close();
  }
  for (const ok of ['eight-ch', '  eight-ch  ', 'x'.repeat(128)]) { const { gate } = await setup(ok); assert.deepEqual([gate.ready, gate.problem], [true, '']); }
});

test('dev gate: four wrong codes lock this browser for 30 minutes; the right code then still waits; afterwards it opens', async () => {
  const { gate, clock } = await setup();
  const first = await gate.status('', '1.1.1.1');
  assert.deepEqual([first.left, first.until, first.why], [TRIES, 0, '']);
  let device = first.device;
  assert.match(device, /^[\w-]{22}\.[\w-]{22}$/);
  for (const left of [3, 2, 1]) {
    const r = await gate.unlock(device, '1.1.1.1', 'wrong-guess');
    assert.deepEqual([r.token, 'wrong' in r && r.wrong, r.left, r.until], ['', true, left, 0]);
    device = r.device;
  }
  const last = await gate.unlock(device, '1.1.1.1', 'wrong-again');
  assert.deepEqual([last.left, last.until, last.why], [0, clock.t + LOCK_MS, 'device']);
  // Locked: even the right code does nothing, and the attempt is not counted.
  clock.t += 29 * MIN;
  const early = await gate.unlock(device, '1.1.1.1', CODE);
  assert.deepEqual([early.token, 'wrong' in early && early.wrong, early.until - clock.t], ['', false, MIN]);
  assert.equal((await gate.status(device, '1.1.1.1')).left, 0);
  clock.t += MIN;
  assert.deepEqual([(await gate.status(device, '1.1.1.1')).left, (await gate.status(device, '1.1.1.1')).until], [TRIES, 0], 'four more tries once the half hour is up');
  // Surrounding spaces are forgiven; anything else must match exactly.
  assert.equal((await gate.unlock(device, '1.1.1.1', CODE.toLowerCase())).token, '');
  assert.equal((await gate.unlock(device, '1.1.1.1', 'x'.repeat(CODE_MAX + 1))).token, '');
  const ok = await gate.unlock(device, '1.1.1.1', `  ${CODE}\n`);
  assert.match(ok.token, /^[\w-]{43}$/);
  assert.equal(ok.left, TRIES, 'a correct code clears the count');
});

test('dev gate: a made-up or altered browser id is replaced, and the lockout is kept in the database across restarts', async () => {
  const { gate, sql, clock } = await setup();
  const real = (await gate.status('', '2.2.2.2')).device;
  for (const fake of ['', 'nonsense', `${real.slice(0, 22)}.${'A'.repeat(22)}`, `${'B'.repeat(22)}${real.slice(22)}`, 42, null]) {
    const d = (await gate.status(fake, '2.2.2.2')).device;
    assert.ok(d !== real && d !== fake, `${String(fake).slice(0, 12)} is not accepted`);
  }
  assert.equal((await gate.status(real, '2.2.2.2')).device, real, 'a signed id is kept');
  for (let i = 0; i < TRIES; i++) await gate.unlock(real, '2.2.2.2', 'wrong-guess');
  // A restart (a new gate on the same database) and a different network: the browser is still locked.
  const again = new DevGate(sql, 'secret-for-tests', CODE, () => clock.t);
  const s = await again.status(real, '9.9.9.9');
  assert.deepEqual([s.left, s.until, s.why], [0, clock.t + LOCK_MS, 'device']);
  // Ids are signed with the server's secret: another server's ids are worth nothing here.
  const other = new DevGate(sql, 'another-secret', CODE, () => clock.t);
  assert.notEqual((await other.status(real, '2.2.2.2')).device, real);
  // Only a keyed hash of a network is stored, never the address.
  const rows = JSON.stringify((await sql.query('SELECT * FROM dev_guard')).rows);
  assert.ok(!rows.includes('2.2.2.2') && !rows.includes('9.9.9.9'));
});

test('dev gate: clearing the browser for a fresh id runs into the network allowance, and the server-wide one; a browser that has unlocked before is never held back', async () => {
  const { gate, clock } = await setup();
  const trusted = (await gate.unlock('', '3.3.3.3', CODE)).device;
  // Strangers on the same network, each with a fresh id every time.
  let fails = 0, blocked: Awaited<ReturnType<DevGate['unlock']>> | null = null;
  for (let i = 0; i < 20 && !blocked; i++) {
    const r = await gate.unlock('', '3.3.3.3', `guess-${i}`);
    if (r.why === 'network' && r.until) blocked = r; else fails++;
  }
  assert.equal(fails, NET_FAILS - 1, 'the network allowance is spent by fresh ids too');
  assert.equal(blocked!.until, clock.t + LOCK_MS);
  const fresh = await gate.unlock('', '3.3.3.3', CODE);
  assert.deepEqual([fresh.token, fresh.why], ['', 'network'], 'even the right code waits on a locked network from an unknown browser');
  assert.equal((await gate.status('', '4.4.4.4')).left, TRIES, 'other networks are untouched: nobody else is locked out');
  assert.match((await gate.unlock(trusted, '3.3.3.3', CODE)).token, /^[\w-]{43}$/, 'the developer\'s own browser still opens it');
  // Addresses that change every time (or are made up) still share one allowance across the server.
  let n = NET_FAILS, server = false;
  for (let i = 0; i < ALL_FAILS && !server; i++) { const r = await gate.unlock('', `10.0.${i}.1`, 'guess'); n++; server = r.why === 'server' && r.until > 0; }
  assert.ok(server && n <= ALL_FAILS, `the server-wide allowance holds (${n} wrong codes in all)`);
  assert.equal((await gate.status('', '5.5.5.5')).why, 'server');
  assert.match((await gate.unlock(trusted, '6.6.6.6', CODE)).token, /^[\w-]{43}$/);
  // A trusted browser's own wrong codes still lock it, but do not count against anybody else.
  for (let i = 0; i < TRIES; i++) await gate.unlock(trusted, '7.7.7.7', 'oops-typo');
  assert.equal((await gate.status(trusted, '7.7.7.7')).why, 'device');
  assert.equal((await gate.status('', '7.7.7.7')).why, 'server');
  clock.t += LOCK_MS;
  assert.deepEqual([(await gate.status('', '3.3.3.3')).left, (await gate.status('', '5.5.5.5')).why], [TRIES, ''], 'everything opens again after half an hour');
});

test('dev gate: a burst of guesses at once is counted one by one', async () => {
  const { gate } = await setup();
  const device = (await gate.status('', '8.8.8.8')).device;
  const all = await Promise.all(Array.from({ length: 12 }, (_, i) => gate.unlock(device, '8.8.8.8', i === 11 ? CODE : `guess-${i}`)));
  assert.equal(all.filter((r) => 'wrong' in r && r.wrong).length, TRIES);
  assert.ok(all.every((r) => !r.token), 'the right code at the end of the burst arrives locked');
});

test('dev gate: tokens work only for the browser they were given to and end after 30 minutes without activity', async () => {
  const { gate, clock } = await setup();
  const { device, token } = await gate.unlock('', '1.2.3.4', CODE);
  const other = (await gate.status('', '1.2.3.4')).device;
  assert.equal(gate.check(token, device, false), true);
  for (const [t, d] of [[token, other], [token, ''], [token, 'x'], ['', device], ['x'.repeat(43), device], [token.slice(1), device], [null, device], [`${token} `, device]] as const) assert.equal(gate.check(t, d, false), false);
  // Automatic refreshes do not keep it open; a person using it does.
  clock.t += 20 * MIN; assert.equal(gate.check(token, device, true), true);
  clock.t += 20 * MIN; assert.equal(gate.check(token, device, false), true);
  clock.t += IDLE_MS - 20 * MIN + 1; assert.equal(gate.check(token, device, false), false, '30 minutes since anybody used it');
  assert.equal(gate.check(token, device, true), false, 'and once ended it stays ended');
  const second = await gate.unlock(device, '1.2.3.4', CODE);
  gate.lock(second.token);
  assert.equal(gate.check(second.token, device, true), false, 'Lock ends it at once');
  // A new gate (a server restart) knows no tokens.
  const third = await gate.unlock(device, '1.2.3.4', CODE);
  assert.equal(gate.check(third.token, device, false), true);
});
