/**
 * Accounts, guest-progress migration and leaderboards, run against a real (embedded) PostgreSQL
 * database through the same code the game server uses.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { Accounts, ApiError, checkPassword, cleanPassword, cleanUsername, hashPassword } from '../server/accounts.ts';
import { migrate, openDb, type Sql } from '../server/db.ts';
import { START_COINS, accountFrom, freshProfile, mergeGuest, profileBody, profileFrom, weekOf } from '../server/profile.ts';
import { BOARD_SIZE, KD_MIN_MATCHES } from '../src/shared/boards.ts';
import { RANKS, legacyXp, nextRank, promoCoins, rankIndex, rankOf, xpFor } from '../src/shared/ranks.ts';

let sql: Sql, acc: Accounts;
const DAY = 20_000, PW = 'correct-horse-7';
const fresh = (): Record<string, unknown> => profileBody(freshProfile('', DAY));
let ipN = 0;
const ip = (): string => `10.0.${Math.floor(++ipN / 250)}.${ipN % 250}`;
const refused = (status: number) => (e: unknown): boolean => e instanceof ApiError && e.status === status;

before(async () => {
  // TEST_DATABASE_URL points the same tests at any other PostgreSQL server (through the production driver).
  // These tests EMPTY the accounts table, so that must only ever be a throwaway database or Neon branch.
  if (process.env.TEST_DATABASE_URL && process.env.NEON_BRANCH === 'production') throw new Error('Refusing to run destructive tests against the production branch. Use `neon checkout test --create` first.');
  sql = await openDb(process.env.TEST_DATABASE_URL || 'pglite://memory');
  await migrate(sql);
  await migrate(sql); // applying the schema again changes nothing
  acc = new Accounts(sql);
  await acc.init();
});
after(async () => { await sql.close(); });

test('ranks: XP thresholds rise, every XP total has a rank, and only server rewards earn XP', () => {
  for (let i = 1; i < RANKS.length; i++) assert.ok(RANKS[i].xp > RANKS[i - 1].xp);
  assert.equal(rankOf(0).name, 'Recruit');
  assert.equal(rankIndex(299), 0); assert.equal(rankIndex(300), 1);
  assert.equal(rankOf(1e9), RANKS[RANKS.length - 1]); assert.equal(nextRank(1e9), null);
  assert.equal(nextRank(0)?.name, 'Airman');
  assert.equal(xpFor('kill', 50, true), 120, 'a full kill on a real pilot');
  assert.equal(xpFor('kill', 20, false), 40, 'an AI kill earns less');
  assert.equal(xpFor('death', 0), 0);
  assert.equal(xpFor('win', 60), 180);
  assert.equal(legacyXp(1234), 2468);
});

test('usernames and passwords are validated', () => {
  assert.equal(cleanUsername('  Sky_Fox7 '), 'Sky_Fox7');
  for (const bad of ['ab', 'has space', 'waytoolongusername1', '12345', 'admin', 'Falcon', 'sh1tty', 42, 'drop;table']) assert.throws(() => cleanUsername(bad), refused(400), String(bad));
  assert.equal(cleanPassword('a decent pass', 'Pilot1'), 'a decent pass');
  for (const bad of ['short', 'password', 'aaaaaaaaaa', 'SkyFox77', 'x'.repeat(129), null]) assert.throws(() => cleanPassword(bad, 'skyfox77'), refused(400), String(bad));
});

test('passwords, session tokens and recovery codes are never stored in a readable form', async () => {
  const h = await hashPassword(PW);
  assert.match(h, /^s1\$[\w-]{22}\$[\w-]{43}$/);
  assert.notEqual(h, await hashPassword(PW), 'every hash has its own salt');
  assert.equal(await checkPassword(PW, h), true);
  assert.equal(await checkPassword(`${PW}x`, h), false);
  assert.equal(await checkPassword(PW, undefined), false, 'an unknown account never matches');

  const r = await acc.register(ip(), 'Secretive', PW, null, null, fresh());
  assert.match(r.recovery, /^([A-Z2-9]{4}-){3}[A-Z2-9]{4}$/);
  const dump = JSON.stringify([
    (await sql.query('SELECT * FROM accounts')).rows, (await sql.query('SELECT * FROM sessions')).rows, (await sql.query('SELECT * FROM migrations')).rows,
  ]);
  for (const secret of [PW, r.token, r.recovery, r.recovery.replace(/-/g, '')]) assert.ok(!dump.includes(secret), 'secret found in the database');
});

test('register, log in, log out; duplicate names and wrong passwords are refused', async () => {
  const r = await acc.register(ip(), 'Maverick_1', PW, null, null, fresh());
  assert.equal(r.migrated, false);
  assert.deepEqual(await acc.resolve(r.token), { id: r.id, name: 'Maverick_1' });
  await assert.rejects(acc.register(ip(), 'maverick_1', 'another-pass-9', null, null, fresh()), refused(409), 'names are unique whatever the capitals');

  const l = await acc.login(ip(), ' MAVERICK_1 ', PW);
  assert.equal(l.id, r.id); assert.equal(l.name, 'Maverick_1'); assert.notEqual(l.token, r.token);
  await assert.rejects(acc.login(ip(), 'Maverick_1', 'wrong-password'), refused(401));
  await assert.rejects(acc.login(ip(), 'Nobody_Here', PW), refused(401));
  assert.equal(await acc.resolve('not-a-real-token-not-a-real-token-xx'), null);

  await acc.logout(l.token, false);
  assert.equal(await acc.resolve(l.token), null, 'a logged-out session is dead');
  assert.ok(await acc.resolve(r.token), 'other devices stay signed in');
  await acc.logout(r.token, true);
  assert.equal(await acc.resolve(r.token), null);

  const stored = await acc.load(r.id);
  assert.equal(stored!.profile.c, START_COINS);
  assert.equal(stored!.guest, false);
});

test('two simultaneous registrations of one name: exactly one account', async () => {
  const tries = await Promise.allSettled([1, 2, 3].map((i) => acc.register(ip(), 'RaceName', `${PW}${i}`, null, null, fresh())));
  assert.equal(tries.filter((t) => t.status === 'fulfilled').length, 1);
  assert.equal((await sql.query(`SELECT count(*)::int AS n FROM accounts WHERE uname = 'racename'`)).rows[0].n, 1);
});

test('guessing a password is limited per account, and does not lock out anyone else', async () => {
  await acc.register(ip(), 'Guarded', PW, null, null, fresh());
  await acc.register(ip(), 'Bystander', PW, null, null, fresh());
  for (let i = 0; i < 8; i++) await assert.rejects(acc.login(ip(), 'Guarded', `guess-number-${i}`), refused(401));
  await assert.rejects(acc.login(ip(), 'Guarded', PW), refused(429), 'even the right password must wait once the limit is hit');
  assert.ok((await acc.login(ip(), 'Bystander', PW)).token);
});

test('recovery code: resets the password once, signs every device out, and is replaced', async () => {
  const r = await acc.register(ip(), 'Forgetful', PW, null, null, fresh());
  const other = await acc.login(ip(), 'Forgetful', PW);
  await assert.rejects(acc.recover(ip(), 'Forgetful', 'AAAA-BBBB-CCCC-DDDD', 'new-password-1'), refused(401));
  await assert.rejects(acc.recover(ip(), 'Forgetful', r.recovery, 'short'), refused(400), 'a weak new password is refused without using up the code');
  const rec = await acc.recover(ip(), 'forgetful', r.recovery.toLowerCase().replace(/-/g, ' '), 'new-password-1');
  assert.notEqual(rec.recovery, r.recovery);
  assert.equal(await acc.resolve(r.token), null); assert.equal(await acc.resolve(other.token), null);
  assert.ok(await acc.resolve(rec.token));
  await assert.rejects(acc.login(ip(), 'Forgetful', PW), refused(401), 'the old password no longer works');
  assert.ok(await acc.login(ip(), 'Forgetful', 'new-password-1'));
  await assert.rejects(acc.recover(ip(), 'Forgetful', r.recovery, 'new-password-2'), refused(401), 'a used code is worthless');
  for (let i = 0; i < 4; i++) await assert.rejects(acc.recover(ip(), 'Forgetful', `AAAA-AAAA-AAAA-AAA${i + 2}`, 'new-password-3'), refused(401));
  await assert.rejects(acc.recover(ip(), 'Forgetful', rec.recovery, 'new-password-3'), refused(429), 'guessing codes is limited');
});

test('account management: password change, new recovery code and deletion all need the current password', async () => {
  const r = await acc.register(ip(), 'Manager', PW, null, null, fresh());
  const phone = await acc.login(ip(), 'Manager', PW);
  await assert.rejects(acc.changePassword(r.token, 'not-my-password', 'brand-new-pass'), refused(403));
  await assert.rejects(acc.changePassword('bogus-token-bogus-token-bogus', PW, 'brand-new-pass'), refused(401));
  await acc.changePassword(r.token, PW, 'brand-new-pass');
  assert.ok(await acc.resolve(r.token), 'this device stays signed in');
  assert.equal(await acc.resolve(phone.token), null, 'other devices are signed out');
  await assert.rejects(acc.login(ip(), 'Manager', PW), refused(401));

  await assert.rejects(acc.newRecovery(r.token, PW), refused(403));
  const code = await acc.newRecovery(r.token, 'brand-new-pass');
  await assert.rejects(acc.recover(ip(), 'Manager', r.recovery, 'yet-another-1'), refused(401), 'the old code was replaced');
  assert.ok((await acc.recover(ip(), 'Manager', code, 'yet-another-1')).token);

  const again = await acc.login(ip(), 'Manager', 'yet-another-1');
  await assert.rejects(acc.remove(again.token, 'wrong-wrong-wrong'), refused(403));
  await acc.remove(again.token, 'yet-another-1');
  assert.equal(await acc.resolve(again.token), null);
  assert.equal(await acc.load(r.id), null);
  await assert.rejects(acc.login(ip(), 'Manager', 'yet-another-1'), refused(401));
});

test('registered usernames are known to the server, whatever the capitals, and freed when the account is deleted', async () => {
  assert.equal(acc.taken('Reserved_1'), false);
  const r = await acc.register(ip(), 'Reserved_1', PW, null, null, fresh());
  assert.ok(acc.taken('Reserved_1') && acc.taken('reserved_1') && acc.taken('RESERVED_1'));
  assert.equal(acc.taken('Reserved_1-guest'), false);
  const restarted = new Accounts(sql);
  await restarted.init();
  assert.ok(restarted.taken('reserved_1'), 'read from the database when the server starts');
  await acc.remove(r.token, PW);
  assert.equal(acc.taken('Reserved_1'), false);
});

test('a pilot keeps at most ten signed-in devices', async () => {
  const r = await acc.register(ip(), 'ManyDevices', PW, null, null, fresh());
  const tokens = [r.token];
  for (let i = 0; i < 11; i++) tokens.push((await acc.login(ip(), 'ManyDevices', PW)).token);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM sessions WHERE account = $1', [r.id])).rows[0].n, 10);
  assert.equal(await acc.resolve(tokens[0]), null, 'the oldest was signed out');
  assert.ok(await acc.resolve(tokens[11]));
});

// ---- migration ----------------------------------------------------------------------------------

/** A guest's progress as an old save (before missions, paint, XP or PvP counts existed) would describe it. */
const LEGACY = { v: 1, id: 'guest-legacy-1', n: 41, c: 1850, u: { skylance: [3, 2, 0, 1, 0, 0, 0, 0, 0] }, s: { kills: 37, deaths: 20, assists: 9, targets: 55, wins: 6, matches: 14, earned: 3900 } };

test('migration: a guest save moves into a new account exactly once, with every part of it intact', async () => {
  const g = profileFrom(LEGACY.id, LEGACY, DAY);
  assert.equal(g.stats.xp, 7800, 'an old save is credited XP for what it had earned');
  assert.equal(g.stats.pvp, 37);
  const a = await acc.register(ip(), 'Veteran', PW, { id: g.id, save: 'signed-save-text' }, profileBody(g), fresh());
  assert.equal(a.migrated, true);
  assert.ok(acc.claimed.has(g.id));
  const stored = accountFrom(a.id, (await acc.load(a.id))!, (await acc.load(a.id))!.profile, DAY);
  assert.equal(stored.coins, 1850);
  assert.deepEqual(stored.up.skylance, [3, 2, 0, 1, 0, 0, 0, 0, 0, 0]); // a save from before Gun Lock Range: level 1 added, nothing else touched
  assert.deepEqual(stored.stats, g.stats);
  assert.equal(stored.acct!.moved, true);
  const kept = (await sql.query('SELECT account, save FROM migrations WHERE guest = $1', [g.id])).rows[0];
  assert.deepEqual([kept.account, kept.save], [a.id, 'signed-save-text'], 'the save is kept exactly as it was presented');

  // The same guest identity again: the new account is made, but starts from scratch.
  const b = await acc.register(ip(), 'Copycat', PW, { id: g.id, save: 'signed-save-text' }, profileBody(g), fresh());
  assert.equal(b.migrated, false);
  assert.equal((await acc.load(b.id))!.profile.c, START_COINS);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM migrations WHERE guest = $1', [g.id])).rows[0].n, 1);
});

test('migration: racing registrations with one guest save cannot duplicate it', async () => {
  const g = profileFrom('guest-race-1', { ...LEGACY, id: 'guest-race-1' }, DAY);
  const out = await Promise.all(['RacerA', 'RacerB', 'RacerC', 'RacerD'].map((name) => acc.register(ip(), name, PW, { id: g.id, save: 's' }, profileBody(g), fresh())));
  assert.equal(out.filter((o) => o.migrated).length, 1, 'exactly one account received the progress');
  let coins = 0;
  for (const o of out) coins += Number((await acc.load(o.id))!.profile.c);
  assert.equal(coins, 1850 + 3 * START_COINS);
});

test('migration: a failed registration leaves the guest identity unclaimed', async () => {
  const g = profileFrom('guest-safe-1', { ...LEGACY, id: 'guest-safe-1' }, DAY);
  await assert.rejects(acc.register(ip(), 'Veteran', PW, { id: g.id, save: 's' }, profileBody(g), fresh()), refused(409), 'name taken');
  await assert.rejects(acc.register(ip(), 'x', PW, { id: g.id, save: 's' }, profileBody(g), fresh()), refused(400));
  // The uniqueness check inside the database itself, with the friendly pre-check bypassed.
  const direct = sql.query(
    `WITH mig AS (INSERT INTO migrations (guest, account, save, at) VALUES ($1, 'zz', 's', 1) ON CONFLICT (guest) DO NOTHING RETURNING guest)
     INSERT INTO accounts (id, username, uname, pass, recovery, profile, created, updated) SELECT 'zz', 'Veteran', 'veteran', 'x', 'x', '{}'::jsonb, 1, 1 FROM mig`, [g.id]);
  await assert.rejects(direct, /duplicate|unique/i);
  assert.equal((await sql.query('SELECT count(*)::int AS n FROM migrations WHERE guest = $1', [g.id])).rows[0].n, 0, 'nothing was recorded');
  assert.ok(!acc.claimed.has(g.id));
  assert.equal((await acc.register(ip(), 'SecondTry', PW, { id: g.id, save: 's' }, profileBody(g), fresh())).migrated, true, 'and the guest can still register');
});

test('transfer: guest progress folds into an existing account once per account and once per guest', async () => {
  const a = await acc.register(ip(), 'HomeFirst', PW, null, null, fresh());
  const mine = accountFrom(a.id, (await acc.load(a.id))!, { n: 4, c: 500, u: { skylance: [1, 4, 0, 0, 0, 0, 0, 0, 0] }, s: { kills: 3, deaths: 1, assists: 0, targets: 2, wins: 1, matches: 2, earned: 300, pvp: 1, best: 2, xp: 600 }, k: { skylance: [1 | 4, 2] } }, DAY);
  const g = profileFrom('guest-school-1', { ...LEGACY, id: 'guest-school-1', k: { skylance: [1 | 8, 3] } }, DAY);
  // Both hold ranks from before promotions paid coins; the ranks their joined XP newly reaches are paid, once.
  const settled = Math.max(mine.rp, g.rp), merged = mergeGuest(mine, g), bonus = promoCoins(settled, rankIndex(merged.stats.xp));
  assert.deepEqual([settled, merged.rp, bonus > 0], [rankIndex(g.stats.xp), rankIndex(merged.stats.xp), true]);
  assert.equal(merged.coins, 500 + 1850 - START_COINS + bonus, 'the starting grant is not counted twice');
  assert.deepEqual(merged.up.skylance, [3, 4, 0, 1, 0, 0, 0, 0, 0, 0], 'the better level of each upgrade');
  assert.deepEqual(merged.k.skylance, [1 | 4 | 8, 2], 'all paint owned by either; the account keeps what it wears');
  assert.deepEqual([merged.stats.kills, merged.stats.pvp, merged.stats.xp, merged.stats.best, merged.stats.earned], [40, 38, 8400, 2, 4200]);

  assert.equal(await acc.transfer(a.id, { id: g.id, save: 's' }, profileBody(merged), merged.n), true);
  assert.equal((await acc.load(a.id))!.profile.c, 2150 + bonus);
  assert.equal((await acc.load(a.id))!.guest, true);
  const g2 = profileFrom('guest-school-2', { ...LEGACY, id: 'guest-school-2' }, DAY);
  assert.equal(await acc.transfer(a.id, { id: g2.id, save: 's' }, profileBody(mergeGuest(merged, g2)), merged.n), false, 'an account takes in guest progress only once');
  assert.ok(!acc.claimed.has(g2.id), 'the refused guest keeps its progress');
  assert.equal((await acc.load(a.id))!.profile.c, 2150 + bonus);

  const b = await acc.register(ip(), 'Latecomer', PW, null, null, fresh());
  assert.equal(await acc.transfer(b.id, { id: g.id, save: 's' }, fresh(), 5), false, 'a guest identity moves only once');
  assert.equal((await acc.load(b.id))!.profile.c, START_COINS);
});

test('stored progress: saves round-trip and a late, older write never undoes a newer one', async () => {
  const a = await acc.register(ip(), 'Writer', PW, null, null, fresh());
  const p = accountFrom(a.id, (await acc.load(a.id))!, (await acc.load(a.id))!.profile, DAY);
  p.coins = 900; p.n = 7; p.stats.kills = 5; p.d!.kills = 2; p.w!.xp = 300;
  await acc.save(a.id, profileBody(p), p.n);
  const back = accountFrom(a.id, (await acc.load(a.id))!, (await acc.load(a.id))!.profile, DAY);
  assert.deepEqual(profileBody(back), profileBody(p));
  await acc.save(a.id, { ...profileBody(p), c: 1 }, 6);
  assert.equal((await acc.load(a.id))!.profile.c, 900, 'the older write was ignored');
  const tomorrow = accountFrom(a.id, (await acc.load(a.id))!, (await acc.load(a.id))!.profile, DAY + 1);
  assert.equal(tomorrow.d!.kills, 0, 'a new day starts a new daily tally');
  assert.equal(tomorrow.w!.xp, weekOf(DAY + 1) === weekOf(DAY) ? 300 : 0);
});

// ---- leaderboards -------------------------------------------------------------------------------

test('leaderboards: top 100 in order, exact ranks beyond it, daily and weekly filters, ratio minimum', async () => {
  await sql.query('DELETE FROM accounts');
  acc.refresh();
  const week = weekOf(DAY);
  // 130 pilots: pilot i has i kills. Odd pilots flew today, pilots divisible by 3 flew this week, the rest are stale.
  for (let i = 1; i <= 130; i++) {
    const s = { kills: i, pvp: Math.floor(i / 2), deaths: 10, targets: 131 - i, wins: i % 7, matches: i <= 5 ? 9 : 20, earned: i * 10, best: i % 9, xp: i * 100, assists: 1 };
    const d = { k: i % 2 ? DAY : DAY - 1, kills: i % 2 ? 200 - i : 999, xp: 5, matches: 3, deaths: 1 }, w = { k: i % 3 === 0 ? week : week - 1, kills: i, xp: i * 2, matches: 6, deaths: 2 };
    await sql.query(`INSERT INTO accounts (id, username, uname, pass, recovery, profile, created, updated) VALUES ($1, $2, $3, 'x', 'x', $4::jsonb, $5, $5)`,
      [`id${i}`, `Pilot_${i}`, `pilot_${i}`, JSON.stringify({ n: 1, c: 0, u: {}, s, k: {}, d, w }), 1_700_000_000_000 + i]);
  }
  const kills = await acc.board('kills', 'all', DAY);
  assert.equal(kills.length, BOARD_SIZE);
  assert.deepEqual(kills.slice(0, 3).map((r) => r.name), ['Pilot_130', 'Pilot_129', 'Pilot_128']);
  assert.deepEqual([kills[0].v, kills[0].xp, kills[99].v], [130, 13000, 31]);
  for (let i = 1; i < kills.length; i++) assert.ok(kills[i - 1].v >= kills[i].v, 'best first');
  assert.equal(await acc.ahead('id10', 'kills', 'all', DAY, 10), 120, 'pilot 10 is ranked 121st');
  assert.equal(await acc.ahead('id130', 'kills', 'all', DAY, 130), 0);

  assert.equal((await acc.board('targets', 'all', DAY))[0].name, 'Pilot_1', 'each board ranks by its own figure');
  assert.equal((await acc.board('pvp', 'all', DAY))[0].v, 65, 'PvP eliminations are counted apart from all eliminations');
  assert.equal((await acc.board('earned', 'all', DAY))[0].v, 1300);
  assert.equal((await acc.board('wins', 'all', DAY)).length, BOARD_SIZE);
  assert.ok((await acc.board('wins', 'all', DAY)).every((r) => r.v > 0), 'pilots with nothing to show are not listed');

  const today = await acc.board('kills', 'day', DAY);
  assert.equal(today.length, 65, 'only pilots who flew today');
  assert.deepEqual([today[0].name, today[0].v], ['Pilot_1', 199]);
  assert.ok(today.every((r) => Number(r.name.split('_')[1]) % 2 === 1));
  assert.equal((await acc.board('kills', 'day', DAY + 1)).length, 0, 'a new day starts empty');
  const thisWeek = await acc.board('xp', 'week', DAY);
  assert.equal(thisWeek.length, 43);
  assert.deepEqual([thisWeek[0].name, thisWeek[0].v, thisWeek[0].xp], ['Pilot_129', 258, 12900]);
  assert.equal(await acc.ahead('id3', 'xp', 'week', DAY, 6), 42);

  const kd = await acc.board('kd', 'all', DAY);
  assert.equal(kd[0].name, 'Pilot_130'); assert.equal(kd[0].v, 13);
  assert.ok(kd.every((r) => r.matches >= KD_MIN_MATCHES.all), 'pilots with too few matches are not ranked by ratio');
  assert.ok(!kd.some((r) => r.name === 'Pilot_5'));

  const card = await acc.pilot('PILOT_42');
  assert.deepEqual([card!.name, card!.stats.kills, card!.stats.pvp, card!.stats.xp, card!.joined], ['Pilot_42', 42, 21, 4200, 1_700_000_000_042]);
  assert.deepEqual(Object.keys(card!).sort(), ['cos', 'joined', 'name', 'stats'], 'a public profile carries nothing private');
  assert.deepEqual(card!.cos, [0, 0, 0]);
  assert.equal(await acc.pilot('nobody'), null);

  // Cached: a change is not visible until the cache is refreshed, so repeated views cost no queries.
  await sql.query(`UPDATE accounts SET profile = jsonb_set(profile, '{s,kills}', '5000') WHERE id = 'id1'`);
  assert.equal((await acc.board('kills', 'all', DAY))[0].name, 'Pilot_130');
  acc.refresh();
  assert.equal((await acc.board('kills', 'all', DAY))[0].name, 'Pilot_1');
});

test('leaderboard queries cannot be steered by the request', async () => {
  // Board and span names are checked against a fixed list before any query is built.
  const { isBoard, isSpan } = await import('../src/shared/boards.ts');
  for (const bad of ["xp'; DROP TABLE accounts; --", 'coins', '', null, 'pass']) assert.equal(isBoard(bad), false);
  for (const bad of ['year', "day' OR 1=1", null]) assert.equal(isSpan(bad), false);
  assert.equal(await acc.pilot("x' OR '1'='1"), null);
  assert.ok(Number((await sql.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n) > 100);
});
