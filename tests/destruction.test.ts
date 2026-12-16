import assert from 'node:assert/strict';
import test from 'node:test';
import { GROUND_TARGETS, SITES, TARGET_KINDS } from '../src/shared/map.ts';
import { POOLS_V2_DAY, addProgress, dailyMissions, freshMissions, missionKind, missionText } from '../src/shared/missions.ts';
import { BTN_BOMB, NO_TARGET, encodeInput, type GameEvent, type GameMode, type InputPacket, type RewardReason } from '../src/shared/protocol.ts';
import { xpFor } from '../src/shared/ranks.ts';
import { DT, GameRoom, type Player } from '../src/shared/room.ts';
import * as W from '../src/shared/weapons.ts';
import { freshProfile, mergeGuest, profileBody, profileFrom } from '../server/profile.ts';

function harness(mode: GameMode) {
  const events: GameEvent[] = [];
  const rewards: { pid: number; n: number; why: RewardReason }[] = [];
  const room = new GameRoom({ code: 'MULTI', name: 'Test', mode, isPublic: true, onReward: (pid, n, why) => rewards.push({ pid, n, why }) }, (pid, msg) => {
    if (typeof msg !== 'string') return;
    const m = JSON.parse(msg);
    if (m.t === 'ev' && pid === listener) events.push(...m.e);
  });
  let listener = -1;
  const seq = new Map<number, number>();
  const input = (p: Player, o: Partial<InputPacket> = {}): void => {
    const n = (seq.get(p.id) ?? 0) + 1;
    seq.set(p.id, n);
    room.receiveInput(p.id, new DataView(encodeInput({ seq: n, viewTime: room.time, pitch: 0, yaw: 0, roll: 0, throttle: 0.8, buttons: 0, target: NO_TARGET, ...o })));
  };
  const run = (seconds: number, each?: () => void): void => { for (let i = 0; i < Math.round(seconds / DT); i++) { each?.(); room.tick(); } };
  const join = (name: string, aircraft = 0): Player => { const p = room.addPlayer(name, aircraft)!; assert.ok(p); if (listener < 0) listener = p.id; return p; };
  return { room, events, rewards, input, run, join };
}

type Internals = { damageTarget(i: number, dmg: number, from: number, w: string): void };
const park = (p: Player, x = 0): void => { p.state.pos.set(x, 2500, 3000); p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0); };
/** Standing targets of neutral sites, so a test can destroy them one at a time. */
const neutral = (n: number, skip = 0): number[] => SITES.filter((s) => s.team < 0 && s.kind !== 'outpost').flatMap((s) => s.targets).slice(skip, skip + n);
const paid = (h: ReturnType<typeof harness>, p: Player, why: RewardReason): number[] => h.rewards.filter((r) => r.pid === p.id && r.why === why).map((r) => r.n);

test('multi-target bonuses: two, three and five targets in one bombing run are announced and paid once each', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  const priv = h.room as unknown as Internals;
  const idle = (): void => { park(a); park(b, 500); h.input(a, { roll: 0.1 }); h.input(b, { roll: 0.1 }); };
  h.run(2.5, idle);
  assert.equal(h.room.phase, 'playing');
  const ids = neutral(6);
  // One target: nothing extra.
  priv.damageTarget(ids[0], 1e6, a.id, 'bomb');
  h.run(0.1, idle);
  assert.deepEqual(paid(h, a, 'multi'), []);
  assert.ok(!h.events.some((e) => e.k === 'multi'));
  // Second, third, fourth, fifth and sixth within the run.
  for (const i of ids.slice(1)) { priv.damageTarget(i, 1e6, a.id, 'bomb'); h.run(0.3, idle); }
  assert.deepEqual(paid(h, a, 'multi'), [15, 30, 60], 'Double, Triple and Mass, once each');
  assert.deepEqual(h.events.filter((e) => e.k === 'multi').map((e) => (e.k === 'multi' ? [e.id, e.n] : [])), [[a.id, 2], [a.id, 3], [a.id, 5]]);
  assert.deepEqual(W.DESTRUCTION.map((t) => t.name), ['Double Destruction', 'Triple Destruction', 'Mass Destruction']);
  assert.equal(paid(h, a, 'target').length, 6, 'the ordinary rewards are unchanged');
  assert.equal(paid(h, a, 'bomb').length, 6);
  // XP follows the coins like every other reward.
  assert.deepEqual([15, 30, 60].map((c) => xpFor('multi', c)), [30, 60, 120]);
});

test('multi-target bonuses: only bombs in one run count; guns, slow trickles, team-mates and other pilots do not combine', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  const priv = h.room as unknown as Internals;
  const idle = (): void => { park(a); park(b, 500); h.input(a, { roll: 0.1 }); h.input(b, { roll: 0.1 }); };
  h.run(2.5, idle);
  const ids = neutral(12);
  // Guns never start or extend a run.
  priv.damageTarget(ids[0], 1e6, a.id, 'gun'); priv.damageTarget(ids[1], 1e6, a.id, 'gun'); priv.damageTarget(ids[2], 1e6, a.id, 'gun');
  // Two pilots, one target each.
  priv.damageTarget(ids[3], 1e6, a.id, 'bomb'); priv.damageTarget(ids[4], 1e6, b.id, 'bomb');
  h.run(0.1, idle);
  assert.deepEqual([paid(h, a, 'multi'), paid(h, b, 'multi')], [[], []]);
  // Targets that fall too far apart in time are separate runs.
  h.run(W.RUN_WINDOW_MS / 1000 + 0.5, idle);
  priv.damageTarget(ids[5], 1e6, a.id, 'bomb');
  h.run(W.RUN_WINDOW_MS / 1000 + 0.5, idle);
  priv.damageTarget(ids[6], 1e6, a.id, 'bomb');
  h.run(0.1, idle);
  assert.deepEqual(paid(h, a, 'multi'), [], 'one at a time is not a multi-target run');
  // A dead target cannot be destroyed again, so hitting the same wrecks repeatedly earns nothing.
  h.run(W.RUN_WINDOW_MS / 1000 + 0.5, idle);
  for (let k = 0; k < 5; k++) { priv.damageTarget(ids[5], 1e6, a.id, 'bomb'); priv.damageTarget(ids[6], 1e6, a.id, 'bomb'); }
  h.run(0.1, idle);
  assert.deepEqual(paid(h, a, 'multi'), []);
  // A fresh run after the gap starts counting from one again.
  priv.damageTarget(ids[7], 1e6, a.id, 'bomb'); priv.damageTarget(ids[8], 1e6, a.id, 'bomb');
  h.run(W.RUN_WINDOW_MS / 1000 + 0.5, idle);
  priv.damageTarget(ids[9], 1e6, a.id, 'bomb'); priv.damageTarget(ids[10], 1e6, a.id, 'bomb');
  h.run(0.1, idle);
  assert.deepEqual(paid(h, a, 'multi'), [15, 15]);
});

test('multi-target bonuses: nothing is paid in Practice Mode, in the warm-up or after the match, or from a pilot\'s own base', () => {
  const p = harness('practice');
  const me = p.join('Me');
  p.run(1, () => { park(me); p.input(me); });
  const ids = neutral(3);
  for (const i of ids) (p.room as unknown as Internals).damageTarget(i, 1e6, me.id, 'bomb');
  p.run(0.1, () => { park(me); p.input(me); });
  assert.equal(p.rewards.length, 0, 'practice pays nothing');
  assert.equal(p.events.filter((e) => e.k === 'multi').length, 2, 'but the pilot still sees the notices');

  const w = harness('ffa');
  const solo = w.join('Solo');
  w.run(1, () => { park(solo); w.input(solo); });
  assert.equal(w.room.phase, 'warmup');
  for (const i of neutral(3)) (w.room as unknown as Internals).damageTarget(i, 1e6, solo.id, 'bomb');
  assert.equal(w.rewards.filter((r) => r.why === 'multi').length, 0, 'warm-up pays nothing');

  const e = harness('ffa');
  const a = e.join('A'), b = e.join('B');
  e.run(2.5, () => { park(a); park(b, 500); e.input(a); e.input(b); });
  e.room.phase = 'ended';
  for (const i of neutral(3)) (e.room as unknown as Internals).damageTarget(i, 1e6, a.id, 'bomb');
  assert.equal(e.rewards.filter((r) => r.why === 'multi').length, 0, 'targets cannot be destroyed once the match is over');

  // A real stick of bombs across a team's own base does nothing at all in Team Deathmatch.
  const t = harness('tdm');
  const red = t.join('Red'), blue = t.join('Blue');
  t.run(2.5, () => { park(red); park(blue, 500); t.input(red); t.input(blue); });
  const own = SITES.find((s) => s.team === red.team && s.kind === 'camp')!, g = GROUND_TARGETS[own.targets[0]];
  const fall = Math.sqrt((2 * 300) / W.BOMB_GRAVITY);
  red.state.pos.set(g.x, g.y + 300, g.z + 150 * fall); red.state.quat.identity(); red.state.vel.set(0, 0, -150); red.protectUntil = 0;
  t.run(1.5, () => { park(blue, 500); t.input(red, { buttons: BTN_BOMB }); t.input(blue); });
  t.run(5, () => { park(red); park(blue, 500); t.input(red); t.input(blue); });
  assert.ok(own.targets.every((i) => t.room.targetState(i).hp === TARGET_KINDS[GROUND_TARGETS[i].type].hp), 'own base untouched');
  assert.equal(t.rewards.filter((r) => r.why === 'multi' || r.why === 'target').length, 0);
});

test('multi-target bonuses: a real stick of bombs across a camp earns one', () => {
  const h = harness('ffa');
  const a = h.join('A', 2), b = h.join('B');
  h.run(2.5, () => { park(a); park(b, 500); h.input(a); h.input(b); });
  const camp = SITES.find((s) => s.kind === 'camp' && s.team < 0)!;
  // Weaken the camp first so each bomb finishes what it lands beside, then fly a stick of bombs down its middle.
  const priv = h.room as unknown as Internals;
  for (const i of camp.targets) priv.damageTarget(i, TARGET_KINDS[GROUND_TARGETS[i].type].hp - 1, b.id, 'gun');
  const fall = Math.sqrt((2 * 300) / W.BOMB_GRAVITY);
  a.state.pos.set(camp.x, camp.y + 300, camp.z + 150 * fall + 150); a.state.quat.identity(); a.state.vel.set(0, 0, -150); a.state.ang.set(0, 0, 0); a.protectUntil = 0;
  h.run(2.2, () => { park(b, 500); h.input(a, { buttons: BTN_BOMB }); h.input(b); });
  h.run(6, () => { park(a); park(b, 500); h.input(a); h.input(b); });
  const dead = h.events.filter((e) => e.k === 'tdead' && e.w === 'bomb').length;
  assert.ok(dead >= 2, `the stick destroyed ${dead} structures`);
  const multi = paid(h, a, 'multi');
  assert.ok(multi.length >= 1 && multi[0] === 15, `bonus paid: ${multi}`);
  assert.equal(multi.length, W.DESTRUCTION.filter((t) => t.n <= dead).length, 'one bonus per level reached');
});

test('multi-target bonuses: counted in missions from the new pools and in lifetime statistics, old saves unaffected', () => {
  assert.equal(missionKind('multi', 15), 'multi');
  // Days before the change keep exactly the missions they had.
  const before = JSON.stringify([20790, 20800, POOLS_V2_DAY - 1].map(dailyMissions));
  assert.ok(!before.includes('multi'));
  let found = -1;
  for (let day = POOLS_V2_DAY; day < POOLS_V2_DAY + 200 && found < 0; day++) if (dailyMissions(day).some((m) => m.kind === 'multi')) found = day;
  assert.ok(found >= 0, 'multi-target missions appear in later days');
  const idx = dailyMissions(found).findIndex((m) => m.kind === 'multi'), m = dailyMissions(found)[idx];
  assert.match(missionText(m), /multi-target bombing bonus/);
  const st = freshMissions(found);
  for (let i = 0; i < m.goal - 1; i++) assert.deepEqual(addProgress(st, 'multi'), []);
  assert.deepEqual(addProgress(st, 'multi'), [idx]);
  for (let day = POOLS_V2_DAY; day < POOLS_V2_DAY + 200; day++) assert.equal(new Set(dailyMissions(day).map((x) => x.kind)).size, 3);

  // Statistics: old saves load with zero, the count survives a save and a merge.
  const old = profileFrom('g1', { n: 3, c: 500, s: { kills: 4, earned: 300, xp: 600, pvp: 2, best: 2 } }, 20800);
  assert.equal(old.stats.multi, 0);
  assert.equal(old.coins, 500);
  old.stats.multi = 4;
  const again = profileFrom('g1', JSON.parse(JSON.stringify(profileBody(old))), 20800);
  assert.equal(again.stats.multi, 4);
  const acct = freshProfile('a1', 20800);
  acct.stats.multi = 2;
  assert.equal(mergeGuest(acct, again).stats.multi, 6);
});
