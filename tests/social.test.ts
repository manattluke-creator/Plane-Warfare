/** Squadrons, friends, blocking and parties: the rules the server enforces, against a real (embedded) PostgreSQL database. */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { Accounts, ApiError } from '../server/accounts.ts';
import { migrate, openDb, type Sql } from '../server/db.ts';
import { ABSENT_MS, INVITE_MS, Parties } from '../server/party.ts';
import { freshProfile, profileBody } from '../server/profile.ts';
import { Social, cleanSquadName, cleanTag, type Who } from '../server/social.ts';
import { PARTY_MAX, ROLE_MEMBER, ROLE_OFFICER, ROLE_OWNER, SQUAD_MAX, cleanPrefs, tagged } from '../src/shared/social.ts';

let sql: Sql, accounts: Accounts, social: Social;
const pilots = new Map<string, Who>();
let revs = 0;

before(async () => {
  // TEST_DATABASE_URL may name a throwaway PostgreSQL database (never the real one: these tests add accounts and squadrons).
  sql = await openDb(process.env.TEST_DATABASE_URL || 'pglite://memory');
  await migrate(sql);
  await migrate(sql); // safe to run again
  accounts = new Accounts(sql);
  await accounts.init();
  social = new Social(sql);
  await social.init();
});
after(async () => { await sql.close(); });

/** Registers an account (once per name) with the given lifetime figures already on record. */
async function pilot(name: string, stats: Record<string, number> = {}): Promise<Who> {
  let w = pilots.get(name);
  if (!w) {
    const out = await accounts.register(`10.0.${pilots.size}.1`, name, 'correct horse battery', null, null, profileBody(freshProfile('', 0)));
    w = { id: out.id, name: out.name };
    pilots.set(name, w);
  }
  if (Object.keys(stats).length) await record(w, stats);
  return w;
}
/** Writes an account's progress as the game server does after a match. */
async function record(w: Who, stats: Record<string, number>): Promise<void> {
  const p = freshProfile(w.id, 0);
  Object.assign(p.stats, stats);
  await accounts.save(w.id, profileBody(p), ++revs + 10);
  social.refresh();
}
const refused = async (job: Promise<unknown>, status: number, what?: RegExp): Promise<void> => {
  await assert.rejects(job, (e: unknown) => { assert.ok(e instanceof ApiError, String(e)); assert.equal(e.status, status, e.message); if (what) assert.match(e.message, what); return true; });
};
const names = (ws: Who[]): string[] => ws.map((w) => w.name).sort();

test('the database gains the squadron and friend tables without touching what was there', async () => {
  const tables = (await sql.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).rows.map((r) => String(r.table_name));
  for (const t of ['accounts', 'sessions', 'migrations', 'squadrons', 'squad_members', 'squad_asks', 'friends', 'blocks', 'social_prefs']) assert.ok(tables.includes(t), t);
  assert.deepEqual((await sql.query('SELECT v FROM schema_version ORDER BY v')).rows.map((r) => Number(r.v)), [1, 2, 3, 4]);
  const a = await pilot('Keeper', { xp: 4321, kills: 12 });
  assert.equal(((await accounts.load(a.id))!.profile.s as { xp: number }).xp, 4321, 'account progress reads back as it was stored');
});

test('friends: search, requests, accepting, declining, removing, and the limits on each', async () => {
  const a = await pilot('Avery'), b = await pilot('Blake'), c = await pilot('Casey');
  assert.deepEqual(await social.find(a.id, 'bl'), ['Blake']);
  assert.deepEqual(await social.find(a.id, 'BLAKE'), ['Blake']);
  assert.deepEqual(await social.find(a.id, 'av'), [], 'never yourself');
  assert.deepEqual(await social.find(a.id, 'b'), [], 'at least two letters');
  assert.deepEqual(await social.find(a.id, '%'), []);
  await refused(social.befriend(a, 'Nobody_Here'), 404);
  await refused(social.befriend(a, 'avery'), 400);

  assert.deepEqual(await social.befriend(a, 'blake'), { other: b, friends: false });
  assert.equal((await social.befriend(a, 'Blake')).friends, false, 'asking twice changes nothing');
  assert.deepEqual([names((await social.tiesOf(a.id)).outbound), names((await social.tiesOf(b.id)).inbound)], [['Blake'], ['Avery']]);
  assert.deepEqual(names((await social.tiesOf(b.id)).friends), []);
  // Blake asking Avery back is an acceptance.
  assert.equal((await social.befriend(b, 'Avery')).friends, true);
  for (const [w, o] of [[a, 'Blake'], [b, 'Avery']] as const) {
    const t = await social.tiesOf(w.id);
    assert.deepEqual([names(t.friends), t.inbound.length, t.outbound.length], [[o], 0, 0]);
  }
  // Declining and withdrawing are the same act: the request is gone.
  await social.befriend(c, 'Avery');
  await social.unfriend(a, 'Casey');
  assert.deepEqual([(await social.tiesOf(a.id)).inbound.length, (await social.tiesOf(c.id)).outbound.length], [0, 0]);
  await social.unfriend(b, 'Avery');
  assert.deepEqual([names((await social.tiesOf(a.id)).friends), names((await social.tiesOf(b.id)).friends)], [[], []]);
  // A pilot who has switched requests off cannot be asked, and is told no more than that.
  assert.deepEqual(await social.setPrefs(c, { requests: false, invites: 7, status: 'yes' }), { requests: false, invites: 0, status: false, join: true });
  await refused(social.befriend(a, 'Casey'), 403, /not accepting/);
  await social.setPrefs(c, {});
  assert.deepEqual((await social.tiesOf(c.id)).prefs, cleanPrefs(undefined));
  assert.equal((await social.befriend(a, 'Casey')).friends, false);
  await social.unfriend(a, 'Casey');
});

test('blocking ends a friendship and stops requests and invitations, without telling the blocked pilot', async () => {
  const a = await pilot('Avery'), b = await pilot('Blake');
  await social.befriend(a, 'Blake'); await social.befriend(b, 'Avery');
  await social.block(a, 'Blake', true);
  const ta = await social.tiesOf(a.id), tb = await social.tiesOf(b.id);
  assert.deepEqual([names(ta.friends), names(ta.blocked), names(tb.friends), names(tb.blocked)], [[], ['Blake'], [], []]);
  assert.ok(tb.blockedBy.has(a.id));
  await refused(social.befriend(b, 'Avery'), 403, /not accepting friend requests/);
  assert.equal((await social.tiesOf(a.id)).inbound.length, 0, 'nothing reached the pilot who blocked');
  assert.deepEqual(await social.find(b.id, 'av'), [], 'and they no longer turn up in a search');
  await refused(social.befriend(a, 'Blake'), 409, /Unblock/);
  await refused(social.mayInvite(b, 'Avery'), 403);
  await refused(social.block(a, 'Avery', true), 400);
  await social.block(a, 'Blake', false);
  assert.equal((await social.befriend(b, 'Avery')).friends, false, 'unblocked: requests work again, the friendship does not return by itself');
  await social.unfriend(a, 'Blake');
});

test('squadrons: unique names and tags, one squadron per pilot, public or invite-only recruitment', async () => {
  const a = await pilot('Avery'), b = await pilot('Blake'), c = await pilot('Casey'), d = await pilot('Devon');
  for (const bad of ['ab', 'x'.repeat(21), 'Bad!Name', ' 123 ', '']) assert.throws(() => cleanSquadName(bad), ApiError, bad);
  for (const bad of ['A', 'ABCDE', 'A-B', '123', 'BOT']) assert.throws(() => cleanTag(bad), ApiError, bad);
  assert.deepEqual([cleanSquadName('  Red   Kites '), cleanTag(' rk1 ')], ['Red Kites', 'RK1']);
  assert.equal(tagged('Avery', 'RK'), '[RK] Avery'); assert.equal(tagged('Avery', ''), 'Avery');

  assert.deepEqual(await social.create(a, 'Red Kites', 'rk', false), { name: 'Red Kites', tag: 'RK' });
  await refused(social.create(a, 'Second Wing', 'SW', true), 409, /Leave your squadron/);
  await refused(social.create(b, 'red kites', 'XX', true), 409, /name already exists/);
  await refused(social.create(b, 'Blue Kites', 'Rk', true), 409, /tag is already used/);
  assert.deepEqual((await social.tiesOf(a.id)).squad, { id: (await social.tiesOf(a.id)).squad!.id, name: 'Red Kites', tag: 'RK', role: ROLE_OWNER });
  assert.equal(await social.tagOf(a.id), 'RK'); assert.equal(await social.tagOf(b.id), '');

  // Invite-only: a request waits for an officer; an invitation lets the pilot straight in.
  assert.deepEqual(await social.join(b, 'Red Kites'), { joined: false, name: 'Red Kites', notify: [a.id] });
  assert.equal((await social.tiesOf(b.id)).squad, null);
  let card = await social.card('red kites', a.id);
  assert.deepEqual([card.requests, card.invited, card.members.map((m) => [m.name, m.role])], [['Blake'], [], [['Avery', ROLE_OWNER]]]);
  assert.equal((await social.card('RK')).requests, undefined, 'the waiting list is for officers only');
  assert.equal((await social.card('Red Kites', b.id)).requests, undefined);
  await refused(social.answer(b, 'Blake', true), 409, /not in a squadron/);
  await social.answer(a, 'Blake', true);
  assert.equal(await social.tagOf(b.id), 'RK');
  await social.invite(a, 'Casey');
  assert.deepEqual((await social.tiesOf(c.id)).squadInvites, [{ name: 'Red Kites', tag: 'RK' }]);
  assert.deepEqual(await social.join(c, 'RK'), { joined: true, name: 'Red Kites', notify: [a.id, b.id] });
  assert.deepEqual((await social.tiesOf(c.id)).squadInvites, []);
  // A declined request and a turned-down invitation leave nothing behind.
  await social.join(d, 'Red Kites'); await social.answer(a, 'Devon', false);
  await social.invite(a, 'Devon'); await social.forget(d, 'Red Kites');
  card = await social.card('Red Kites', a.id);
  assert.deepEqual([card.requests, card.invited, card.members.length], [[], [], 3]);
  await refused(social.answer(a, 'Devon', true), 404);
  // One squadron at a time, enforced by the database itself.
  await social.create(d, 'Open Skies', 'SKY', true);
  await refused(social.join(b, 'Open Skies'), 409, /Leave your squadron/);
  await assert.rejects(sql.query('INSERT INTO squad_members (account, squad, role, joined) SELECT $1, id, 0, 1 FROM squadrons WHERE tag = $2', [b.id, 'SKY']), 'a second membership row cannot exist');
  // Public recruitment: anyone joins at once.
  const e = await pilot('Emery');
  assert.equal((await social.join(e, 'open skies')).joined, true);
  assert.deepEqual(names((await social.tiesOf(d.id)).mates), ['Emery']);
  await social.leave(e);
  assert.equal(await social.tagOf(e.id), '');
});

test('squadron roles: only the owner promotes, officers manage ordinary members, nobody acts above their rank', async () => {
  const a = await pilot('Avery'), b = await pilot('Blake'), c = await pilot('Casey'), d = await pilot('Devon'), f = await pilot('Finley');
  const role = async (w: Who): Promise<number | undefined> => (await social.tiesOf(w.id)).squad?.role;
  assert.deepEqual([await role(a), await role(b), await role(c)], [ROLE_OWNER, ROLE_MEMBER, ROLE_MEMBER]);
  // Ordinary members can do nothing to others.
  await refused(social.invite(b, 'Finley'), 403);
  await refused(social.kick(b, 'Casey'), 403);
  await refused(social.setRole(b, 'Casey', ROLE_OFFICER), 403);
  await refused(social.setOpen(b, true), 403);
  await social.join(f, 'Red Kites');
  await refused(social.answer(b, 'Finley', true), 403);
  // An officer invites, answers requests and removes members, but not officers or the owner.
  await social.setRole(a, 'Blake', ROLE_OFFICER);
  assert.equal(await role(b), ROLE_OFFICER);
  await social.answer(b, 'Finley', true);
  assert.equal(await social.tagOf(f.id), 'RK');
  await refused(social.kick(b, 'Avery'), 403);
  await refused(social.setRole(b, 'Finley', ROLE_OFFICER), 403);
  await refused(social.setOpen(b, true), 403);
  await social.setRole(a, 'Casey', ROLE_OFFICER);
  await refused(social.kick(b, 'Casey'), 403, /cannot remove/);
  await social.kick(b, 'Finley');
  assert.equal(await social.tagOf(f.id), '');
  await refused(social.kick(b, 'Finley'), 404);
  await refused(social.kick(b, 'Devon'), 404, /not in the squadron/);
  await refused(social.kick(a, 'Avery'), 400);
  await refused(social.setRole(a, 'Avery', ROLE_MEMBER), 400);
  await refused(social.setRole(a, 'Blake', 5), 400);
  await refused(social.setRole(a, 'Devon', ROLE_OFFICER), 404);
  // Handing over: exactly one owner before and after.
  await social.setRole(a, 'Blake', ROLE_OWNER);
  assert.deepEqual([await role(a), await role(b), await role(c)], [ROLE_OFFICER, ROLE_OWNER, ROLE_OFFICER]);
  await refused(social.setRole(a, 'Casey', ROLE_MEMBER), 403);
  await social.setOpen(b, true);
  assert.equal((await social.card('RK')).open, true);
  // The owner leaves: the longest-serving officer takes over. Members leave freely.
  await social.leave(b);
  assert.deepEqual([await role(a), await role(c), await role(b)], [ROLE_OWNER, ROLE_OFFICER, undefined]);
  await social.leave(c);
  // The last pilot out closes the squadron, and its name and tag are free again.
  await social.leave(a);
  await refused(social.card('Red Kites'), 404);
  await refused(social.leave(a), 409);
  assert.deepEqual(await social.create(a, 'Red Kites', 'RK', false), { name: 'Red Kites', tag: 'RK' });
  void d;
});

test('a squadron holds twelve pilots and no more, however the thirteenth tries to get in', async () => {
  const a = await pilot('Avery');
  await social.setOpen(a, true);
  const crew: Who[] = [];
  for (let i = 1; i < SQUAD_MAX; i++) { const w = await pilot(`Wing_${i}`); crew.push(w); assert.equal((await social.join(w, 'Red Kites')).joined, true); }
  assert.equal((await social.card('RK')).members.length, SQUAD_MAX);
  const late = await pilot('Latecomer'), later = await pilot('Later_Still');
  await refused(social.join(late, 'Red Kites'), 409, /full/);
  await refused(social.invite(a, 'Latecomer'), 409, /full/);
  // Two pilots racing for one free seat: exactly one gets it.
  await social.leave(crew[0]);
  const race = await Promise.allSettled([social.join(late, 'Red Kites'), social.join(later, 'Red Kites')]);
  assert.deepEqual(race.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal((await social.card('RK')).members.length, SQUAD_MAX);
  assert.equal(Number((await sql.query('SELECT count(*)::int AS n FROM squad_members m JOIN squadrons q ON q.id = m.squad WHERE q.tag = $1', ['RK'])).rows[0].n), SQUAD_MAX);
  for (const w of [...crew.slice(1), late, later]) if ((await social.tiesOf(w.id)).squad) await social.leave(w);
  await social.setOpen(a, false);
});

test('squadron totals and leaderboards count only what pilots earned while flying for the squadron', async () => {
  const a = await pilot('Avery', { xp: 5000, wins: 10, kills: 50 });
  // Avery re-founded the squadron in an earlier test with nothing on record, so start again from known figures.
  await social.leave(a);
  await social.create(a, 'Red Kites', 'RK', true);
  const vet = await pilot('Veteran', { xp: 90_000, wins: 300, gw: 40, kills: 2000, targets: 900 });
  await social.join(vet, 'RK');
  let card = await social.card('RK');
  assert.deepEqual(card.totals, { xp: 0, wins: 0, gw: 0, kills: 0, targets: 0 }, 'a veteran brings no past glory with them');
  assert.deepEqual(card.members.map((m) => [m.name, m.xp, m.gave]), [['Avery', 5000, 0], ['Veteran', 90_000, 0]]);
  await record(a, { xp: 5600, wins: 12, kills: 61, gw: 1 });
  await record(vet, { xp: 90_400, wins: 301, gw: 41, kills: 2010, targets: 925 });
  card = await social.card('RK');
  assert.deepEqual(card.totals, { xp: 1000, wins: 3, gw: 2, kills: 21, targets: 25 });
  assert.deepEqual(card.members.map((m) => m.gave), [600, 400]);
  // Leaving banks the contribution with the squadron; hopping in and out adds nothing.
  await social.leave(vet);
  assert.deepEqual((await social.card('RK')).totals, { xp: 1000, wins: 3, gw: 2, kills: 21, targets: 25 });
  await social.join(vet, 'RK'); await social.leave(vet); await social.join(vet, 'RK');
  assert.deepEqual((await social.card('RK')).totals, { xp: 1000, wins: 3, gw: 2, kills: 21, targets: 25 });
  await record(vet, { xp: 90_900, wins: 301, gw: 41, kills: 2010, targets: 925 });
  assert.equal((await social.card('RK')).totals.xp, 1500);

  // Devon founded Open Skies with nothing on record, so everything since counts for it.
  const d = await pilot('Devon');
  await record(d, { xp: 2500, wins: 1 });
  const xp = await social.list('xp'), wins = await social.list('wins'), gw = await social.list('gw');
  assert.deepEqual(xp.map((r) => [r.name, r.tag, r.members, r.v]), [['Open Skies', 'SKY', 1, 2500], ['Red Kites', 'RK', 2, 1500]]);
  assert.deepEqual(wins.map((r) => [r.tag, r.v]), [['RK', 3], ['SKY', 1]]);
  assert.deepEqual(gw.map((r) => [r.tag, r.v]), [['RK', 2], ['SKY', 0]]);
  assert.deepEqual((await social.list('xp', 'open')).map((r) => r.tag), ['SKY']);
  assert.deepEqual((await social.list('xp', 'rk')).map((r) => r.name), ['Red Kites']);
  assert.deepEqual(await social.list('xp', 'zzz'), []);
  assert.equal(((await accounts.load(a.id))!.profile.s as { xp: number }).xp, 5600, 'squadrons never write to a pilot\'s own progress');
});

test('deleting an account takes its friendships and membership with it, and its squadron passes on or closes', async () => {
  const a = await pilot('Avery'), vet = await pilot('Veteran'), g = await pilot('Goner');
  await social.befriend(g, 'Avery'); await social.befriend(a, 'Goner');
  await social.create(g, 'Short Lived', 'SL', true);
  await sql.query('DELETE FROM accounts WHERE id = $1', [g.id]);
  social.refresh();
  await social.heal();
  assert.deepEqual(names((await social.tiesOf(a.id)).friends), []);
  await refused(social.card('SL'), 404);
  // The owner of a squadron with other pilots in it disappears: the next pilot becomes its owner.
  await sql.query('DELETE FROM accounts WHERE id = $1', [a.id]);
  social.refresh();
  assert.deepEqual(await social.heal(), [vet.id]);
  assert.deepEqual((await social.card('RK')).members.map((m) => [m.name, m.role]), [['Veteran', ROLE_OWNER]]);
  pilots.delete('Avery'); pilots.delete('Goner');
});

test('parties: up to six, led by one pilot, invitations that lapse, and members who drift away', () => {
  const ps = new Parties();
  const t0 = 1_000_000;
  assert.equal(ps.group('a'), 0);
  const p = ps.invite('a', 'b', t0);
  assert.deepEqual([p.leader, p.members, [...p.invited.keys()]], ['a', ['a'], ['b']]);
  assert.deepEqual(ps.invitesFor('b', t0 + 1000), ['a']);
  assert.deepEqual(ps.invitesFor('c', t0), []);
  assert.equal(ps.group('a'), 0, 'not a party until somebody joins');
  ps.accept('b', 'a', t0 + 2000);
  assert.ok(ps.group('a') > 0 && ps.group('a') === ps.group('b'));
  assert.throws(() => ps.invite('b', 'c', t0), ApiError, 'only the leader invites');
  assert.throws(() => ps.invite('a', 'b', t0), ApiError, 'already in');
  assert.throws(() => ps.accept('c', 'a', t0), ApiError, 'no invitation, no entry');
  assert.throws(() => ps.accept('c', 'b', t0), ApiError);
  // An invitation not taken up in time is void.
  ps.invite('a', 'c', t0);
  assert.throws(() => ps.accept('c', 'a', t0 + INVITE_MS), ApiError);
  assert.deepEqual(ps.invitesFor('c', t0 + INVITE_MS), []);
  // Six at most, counting open invitations.
  for (const id of ['c', 'd', 'e', 'f']) { ps.invite('a', id, t0 + INVITE_MS); ps.accept(id, 'a', t0 + INVITE_MS + 1); }
  assert.equal(ps.get('a')!.members.length, PARTY_MAX);
  assert.throws(() => ps.invite('a', 'g', t0 + INVITE_MS + 2), ApiError);
  // Accepting another party's invitation leaves the first.
  ps.invite('x', 'f', t0 + INVITE_MS + 3);
  ps.accept('f', 'x', t0 + INVITE_MS + 4);
  assert.deepEqual([ps.get('a')!.members.length, ps.get('f')!.leader, ps.group('f') === ps.group('x')], [5, 'x', true]);
  // Kicking is the leader's; leaving is anyone's; the next in line leads when the leader goes.
  assert.throws(() => ps.kick('b', 'c'), ApiError);
  assert.throws(() => ps.kick('a', 'a'), ApiError);
  assert.deepEqual(ps.kick('a', 'e'), ['a', 'b', 'c', 'd']);
  assert.equal(ps.get('e'), null);
  assert.deepEqual(ps.leave('a'), ['b', 'c', 'd']);
  assert.equal(ps.get('b')!.leader, 'b');
  ps.leave('c'); ps.leave('d');
  assert.equal(ps.get('b'), null, 'a party of one is no party');
  assert.equal(ps.decline('zz', 'x'), null);
  // A member who stays disconnected is dropped after a while; one who comes back in time is not.
  const t1 = t0 + 10 * INVITE_MS;
  assert.deepEqual(ps.sweep((id) => id !== 'f', t1), []);
  assert.deepEqual(ps.sweep(() => true, t1 + ABSENT_MS / 2), []);
  assert.deepEqual(ps.sweep((id) => id !== 'f', t1 + ABSENT_MS), []);
  assert.deepEqual(ps.sweep((id) => id !== 'f', t1 + 2 * ABSENT_MS).sort(), ['f', 'x']);
  assert.equal(ps.count(), 0);
});

test('a party is kept on one side of a team match unless that would leave the sides badly uneven', async () => {
  const { GameRoom, DT } = await import('../src/shared/room.ts');
  const { NO_TARGET, encodeInput } = await import('../src/shared/protocol.ts');
  const rosters: (string | number | undefined)[][][] = [];
  const room = new GameRoom({ code: 'PARTY', name: 'Party', mode: 'tdm', isPublic: false }, (_pid, msg) => { if (typeof msg === 'string') { const m = JSON.parse(msg); if (m.t === 'roster') rosters.push(m.p); } });
  const a = room.addPlayer('A', 0, false, 7)!, solo = room.addPlayer('Solo', 0)!, b = room.addPlayer('B', 0, false, 7)!, c = room.addPlayer('C', 0, false, 7)!;
  assert.deepEqual([a.team, solo.team, b.team, c.team], [0, 1, 0, 0], 'the party gathers on one side, two ahead at most');
  const d = room.addPlayer('D', 0, false, 7)!;
  assert.equal(d.team, 1, 'a fourth would make it four against one, so they fill the other side');
  const other = room.addPlayer('E', 0, false, 9)!, mate = room.addPlayer('F', 0, false, 9)!;
  assert.deepEqual([other.team, mate.team], [1, 1], 'a second party gathers too');
  assert.equal(room.addPlayer('G', 0)!.team, 0, 'pilots flying alone still go to the smaller side');
  // When the match starts the sides are evened out by moving pilots who fly alone, not by splitting a party.
  const r2 = new GameRoom({ code: 'PARTY2', name: 'Party', mode: 'gw', isPublic: false }, () => { /* nothing to read */ });
  const p = ['P1', 'P2', 'P3'].map((n) => r2.addPlayer(n, 0, false, 3)!), l1 = r2.addPlayer('L1', 0)!, l2 = r2.addPlayer('L2', 0)!, l3 = r2.addPlayer('L3', 0)!;
  for (const x of [...p, l1, l2]) x.team = 0;
  l3.team = 1;
  let seq = 0;
  for (let i = 0; i < Math.round(1 / DT); i++) {
    for (const x of [...p, l1, l2, l3]) r2.receiveInput(x.id, new DataView(encodeInput({ seq: ++seq, viewTime: r2.time, pitch: 0, yaw: 0, roll: 0, throttle: 0.8, buttons: 0, target: NO_TARGET })));
    r2.tick();
  }
  assert.equal(r2.phase, 'playing');
  assert.deepEqual(p.map((x) => x.team), [0, 0, 0], 'the party was left together');
  assert.deepEqual([l1.team, l2.team, l3.team], [1, 1, 1], 'the pilots flying alone moved across instead: three a side');
  // Tags travel in the roster only for pilots who have one.
  room.setTag(a.id, 'OWL'); room.setTag(solo.id, '');
  room.tick();
  const last = rosters[rosters.length - 1];
  assert.deepEqual([last.find((r) => r[0] === a.id)![12], last.find((r) => r[0] === solo.id)!.length], ['OWL', 12]);
});
