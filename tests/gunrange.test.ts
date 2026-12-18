/**
 * Gun Lock Range: the per-aircraft upgrade that sets how far away Gun Lock Assist may acquire an enemy, its prices,
 * and the room's own check of every lock a client reports against the range that aircraft has bought.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { GUN_LOCK, newGunLock, stepGunLock, type GunLockInput } from '../src/client/gunLock.ts';
import { AIRCRAFT, GUN_LOCK_RANGES, GUN_LOCK_TRACK, UPGRADE_CATS, cleanLevels, gunLockRange, upgradeCost, upgradeMax, upgradedDef } from '../src/shared/aircraft.ts';
import { terrainHeight, useMap } from '../src/shared/map.ts';
import { BTN_ASSIST } from '../src/shared/protocol.ts';
import { GUN_LOCK_ACQ_MS, GUN_LOCK_HOLD_MS, GUN_LOCK_REST_MS, GUN_LOCK_SLACK, GameRoom, type Player } from '../src/shared/room.ts';
import * as W from '../src/shared/weapons.ts';

const CAT = UPGRADE_CATS.indexOf('gunLock');
const levels = (lock: number, rest = 0): number[] => UPGRADE_CATS.map((_, i) => (i === CAT ? lock : rest));

test('gun lock range: ten levels, 1,000 m to 4,000 m, dearer at every step, kept per aircraft', () => {
  assert.deepEqual(GUN_LOCK_RANGES, [1000, 1500, 2000, 2300, 2600, 2900, 3200, 3500, 3750, 4000]);
  assert.equal(upgradeMax(CAT), 9, 'nine purchases: levels 2 to 10');
  const costs = [...Array(9).keys()].map((l) => upgradeCost(l, CAT));
  for (let i = 1; i < costs.length; i++) assert.ok(costs[i] > costs[i - 1], 'each level costs more than the last');
  assert.ok(costs[0] > 0 && upgradeCost(9, CAT) === 0, 'level 1 is free and level 10 is the last');
  // In step with the rest of the economy: starts where the other upgrades start, ends near the price of a late aircraft.
  assert.equal(costs[0], upgradeCost(0, 0));
  assert.ok(costs[8] <= Math.max(...AIRCRAFT.map((a) => a.price)), 'never dearer than the dearest aircraft');
  // The other categories keep their five levels and their prices.
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((l) => upgradeCost(l)), [150, 250, 400, 600, 900, 0]);
  assert.equal(upgradeMax(0), 5);
  // Untrusted levels are clamped per category, and a save from before the upgrade existed reads as level 1.
  assert.deepEqual(cleanLevels([9, 9, 9, 9, 9, 9, 9, 9, 9, 99]), [5, 5, 5, 5, 5, 5, 5, 5, 5, 9]);
  assert.deepEqual(cleanLevels([1, 2, 3, 4, 5, 0, 0, 0, 0]), [1, 2, 3, 4, 5, 0, 0, 0, 0, 0]);
  for (const a of AIRCRAFT) {
    assert.equal(gunLockRange(a), 1000, 'stock range');
    assert.equal(gunLockRange(upgradedDef(a, [1, 2, 3, 4, 5, 0, 0, 0, 0])), 1000, 'an old save keeps its upgrades and has level 1');
    GUN_LOCK_RANGES.forEach((r, l) => assert.equal(gunLockRange(upgradedDef(a, levels(l))), r));
  }
  assert.equal(GUN_LOCK.range, 1000);
  assert.equal(GUN_LOCK.time, 5, 'still five seconds to acquire');
});

test('gun lock range changes nothing about the guns: damage, belt, reload, reach and guidance are identical at every level', () => {
  for (const a of AIRCRAFT) {
    const top = upgradedDef(a, levels(9)), { gunLockRange: _r, ...rest } = top;
    assert.deepEqual(rest, { ...a }, `${a.name}: only the lock range differs`);
    assert.deepEqual(upgradedDef(a, levels(9, 3)).gun, upgradedDef(a, levels(0, 3)).gun);
  }
  assert.deepEqual([W.BULLET_SPEED, W.BULLET_LIFE, W.ASSIST_RANGE], [950, 1.15, 900], 'rounds fly as far and are guided no farther');
});

/** Two pilots in a real room, A flying aircraft 0 with Gun Lock Range at `level`; `gone` counts the locks the room called off. */
function duel(level: number, mode: 'ffa' | 'tdm' = 'ffa'): { room: GameRoom; a: Player; b: Player; c: Player | null; gone: () => number; at: (d: number, who?: Player, aside?: number) => void; hold: (seconds: number, d: number, who?: Player, aside?: number) => void } {
  let n = 0;
  const room = new GameRoom({ code: 'R', name: 'R', mode, isPublic: true }, (pid, msg) => { if (pid === 0 && typeof msg === 'string' && msg.includes('"gunlock"')) n++; });
  const a = room.addPlayer('A', 0)!;
  room.setUpgrades(a.id, { [AIRCRAFT[0].key]: levels(level) });
  const b = room.addPlayer('B', 0)!, c = mode === 'tdm' ? room.addPlayer('C', 0)! : null;
  for (let i = 0; i < 60; i++) room.tick();
  a.buttons = BTN_ASSIST; // aim assist on, as the client reports it with every input
  const at = (d: number, who: Player = b, aside = 0): void => {
    for (const p of [a, who]) { p.state.pos.set(p === a ? 0 : aside, 2000, p === a ? 3000 : 3000 - d); p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0); p.protectUntil = 0; }
  };
  /** Keeps `who` that far ahead of A for a while, as the room's clock runs. */
  const hold = (seconds: number, d: number, who: Player = b, aside = 0): void => { for (let i = 0; i < Math.round(seconds * 30); i++) { at(d, who, aside); room.tick(); a.hp = who.hp = 100; } at(d, who, aside); };
  return { room, a, b, c, gone: () => n, at, hold };
}

test('the room checks every reported gun lock against the range that aircraft has bought', () => {
  for (const [level, range] of GUN_LOCK_RANGES.entries()) {
    const { room, a, b, gone, at, hold } = duel(level);
    assert.equal(gunLockRange(a.def), range, 'the level in force is the one the room holds, applied at spawn');
    const limit = range * GUN_LOCK_TRACK + GUN_LOCK_SLACK;
    hold(5.2, 800); at(limit - 20); room.setGunLock(a.id, b.id);
    assert.deepEqual([a.gunLockId, gone()], [b.id, 0], `level ${level + 1}: a lock acquired under the aim-assist box holds out to ${range} m (plus the tracking margin)`);
    room.setGunLock(a.id, -1); a.gunLockRest = 0;
    hold(5.2, 800); at(limit + 20); room.setGunLock(a.id, b.id);
    assert.deepEqual([a.gunLockId, gone()], [-1, 1], `level ${level + 1}: one beyond it is refused and the client is told`);
  }
  // A client claiming a level it has not bought gets nowhere: the room never reads the range from the client.
  const { room, a, b, gone, at } = duel(0);
  at(3900); room.setGunLock(a.id, b.id);
  assert.deepEqual([a.gunLockId, gone()], [-1, 1], 'stock range: 3,900 m is refused');
  for (const junk of [NaN, 1.5, 99, a.id]) { a.gunLockRest = 0; room.setGunLock(a.id, junk); assert.equal(a.gunLockId, -1); }
});

test('the room ends a gun lock that outlives its limits: range, time, a protected, dead or friendly target; and enforces the rest', () => {
  // The target flies out of range while the lock stands.
  let d = duel(0);
  d.hold(5.2, 900); d.room.setGunLock(d.a.id, d.b.id);
  for (let i = 0; i < 12; i++) d.room.tick();
  assert.equal(d.a.gunLockId, d.b.id, 'still inside');
  d.at(1400); for (let i = 0; i < 7; i++) d.room.tick();
  assert.deepEqual([d.a.gunLockId, d.gone()], [-1, 1], 'beyond the tracking range: called off within a fifth of a second');
  // The rest: a new lock straight away is refused; after the rest it is allowed.
  d.at(600); d.room.setGunLock(d.a.id, d.b.id);
  assert.deepEqual([d.a.gunLockId, d.gone()], [-1, 2], 'no new lock during the rest');
  d.hold(Math.max(GUN_LOCK_REST_MS, GUN_LOCK_ACQ_MS) / 1000 + 0.4, 600);
  d.room.setGunLock(d.a.id, d.b.id);
  assert.equal(d.a.gunLockId, d.b.id, 'allowed after the rest');
  // Time: a lock cannot be held past eight seconds (plus latency allowance), however well the target is tracked.
  const t0 = d.room.time;
  while (d.a.gunLockId >= 0 && d.room.time - t0 < 15000) { d.room.tick(); d.at(600); d.a.hp = d.b.hp = 100; }
  assert.ok(Math.abs(d.room.time - t0 - GUN_LOCK_HOLD_MS) < 250, `ended by time after ${Math.round(d.room.time - t0)} ms`);
  assert.ok(GUN_LOCK_HOLD_MS >= GUN_LOCK.hold * 1000 && GUN_LOCK_REST_MS <= GUN_LOCK.cooldown * 1000, "an honest client's own limits always come first");
  // Spawn protection.
  d = duel(9);
  d.hold(5.2, 500); d.b.protectUntil = d.room.time + 5000; d.room.setGunLock(d.a.id, d.b.id);
  assert.deepEqual([d.a.gunLockId, d.gone()], [-1, 1], 'never a spawn-protected aircraft');
  // Team-mates.
  d = duel(9, 'tdm');
  const mate = [d.b, d.c!].find((p) => p.team === d.a.team)!, foe = [d.b, d.c!].find((p) => p.team !== d.a.team)!;
  d.hold(5.2, 500, mate); d.room.setGunLock(d.a.id, mate.id);
  assert.deepEqual([d.a.gunLockId, d.gone()], [-1, 1], 'never a team-mate');
  d.a.gunLockRest = 0; d.hold(5.2, 500, foe); d.room.setGunLock(d.a.id, foe.id);
  assert.equal(d.a.gunLockId, foe.id, 'an enemy at the same distance is fine');
});

test('switching Gun Lock Assist off lets go at once, with no rest; a lock the room refuses ends as out of range', () => {
  const IN: GunLockInput = { on: true, best: 3, held: true, chosen: -1, box: true, blocked: false, manual: false, cancel: false, ground: false };
  const s = newGunLock();
  for (let i = 0; i < 160; i++) stepGunLock(s, 1 / 30, IN);
  assert.equal(s.phase, 'locked');
  assert.equal(stepGunLock(s, 1 / 30, { ...IN, on: false }), '');
  assert.deepEqual([s.phase, s.id, s.t], ['idle', -1, 0], 'released in the same step the setting goes off');
  // Acquiring is dropped the same way.
  for (let i = 0; i < 60; i++) stepGunLock(s, 1 / 30, IN);
  assert.equal(s.phase, 'acquiring');
  stepGunLock(s, 1 / 30, { ...IN, on: false });
  assert.equal(s.phase, 'idle');
  // Refused by the room.
  for (let i = 0; i < 160; i++) stepGunLock(s, 1 / 30, IN);
  assert.equal(stepGunLock(s, 1 / 30, { ...IN, denied: true }), 'range');
  assert.equal(s.phase, 'cooldown');
});

test('the five seconds only start, and only run, while the green aim box for that enemy is on the screen', () => {
  const IN: GunLockInput = { on: true, best: 3, held: true, chosen: -1, box: true, blocked: false, manual: false, cancel: false, ground: false };
  const s = newGunLock(), step = (i: Partial<GunLockInput> = {}): string => stepGunLock(s, 1 / 30, { ...IN, ...i });
  // In the cone and in range, but no box: nothing starts, however long.
  for (let i = 0; i < 300; i++) step({ box: false });
  assert.deepEqual([s.phase, s.id, s.t], ['idle', -1, 0], 'no box, no count');
  // The box appears: the count starts from zero and runs.
  for (let i = 0; i < 91; i++) step();
  assert.equal(s.phase, 'acquiring');
  assert.ok(Math.abs(s.t - 3) < 0.05, `three seconds of box, three seconds of progress (${s.t.toFixed(2)})`);
  // The box disappears for one frame: the count is thrown away, not paused.
  step({ box: false });
  assert.deepEqual([s.phase, s.id, s.t], ['idle', -1, 0]);
  for (let i = 0; i < 121; i++) step();
  assert.ok(s.phase === 'acquiring' && Math.abs(s.t - 4) < 0.05, 'four seconds after the box came back: not locked on the strength of the earlier three');
  // The target leaves the cone, or another aircraft is chosen: back to zero each time.
  step({ held: false });
  assert.deepEqual([s.phase, s.t], ['idle', 0]);
  for (let i = 0; i < 61; i++) step();
  step({ chosen: 7 });
  assert.deepEqual([s.phase, s.id, s.t], ['acquiring', 7, 0], 'switching restarts the count on the new aircraft');
  // Five unbroken seconds with the box: locked, and not a frame sooner.
  let locked = -1;
  for (let i = 1; i <= 160 && locked < 0; i++) if (step({ best: 7 }) === 'locked') locked = i;
  assert.ok(Math.abs(locked / 30 - 5) < 0.07, `locked after ${(locked / 30).toFixed(2)} s`);
});

test('the room keeps its own five seconds: an enemy must stay in the cone and range, in the clear, before a lock on it is allowed', () => {
  // Reported at once, and after three seconds in the sights: refused both times. After five: allowed.
  let d = duel(0);
  d.at(700); d.room.setGunLock(d.a.id, d.b.id);
  assert.deepEqual([d.a.gunLockId, d.gone()], [-1, 1], 'a lock claimed the moment the enemy appears is refused');
  d.hold(3, 700); d.room.setGunLock(d.a.id, d.b.id);
  assert.deepEqual([d.a.gunLockId, d.gone()], [-1, 2], 'three seconds is not five');
  d.hold(2, 700); d.room.setGunLock(d.a.id, d.b.id);
  assert.equal(d.a.gunLockId, d.b.id, 'five seconds in the sights: allowed');
  // Leaving the cone starts the room's count again.
  d = duel(0);
  d.hold(3, 700); d.hold(0.5, 700, d.b, 450); d.hold(3, 700);
  d.room.setGunLock(d.a.id, d.b.id);
  assert.deepEqual([d.a.gunLockId, d.gone()], [-1, 1], 'three seconds, out of the cone, three more: refused');
  d.hold(2, 700); d.room.setGunLock(d.a.id, d.b.id);
  assert.equal(d.a.gunLockId, d.b.id);
  // A lock that is on is ended when the enemy gets well outside the tracking cone, though still in range.
  d.at(700, d.b, 700); for (let i = 0; i < 7; i++) d.room.tick();
  assert.deepEqual([d.a.gunLockId, d.gone()], [-1, 2], '45 degrees off the nose: called off');
  // Ground between the two aircraft: never allowed, however long the enemy is "in the cone".
  d = duel(9);
  useMap(0);
  let peak = { h: 0, x: 0, z: 0 };
  for (let x = -4500; x <= 4500; x += 100) for (let z = -4500; z <= 4500; z += 100) { const h = terrainHeight(x, z); if (h > peak.h) peak = { h, x, z }; }
  const put = (): void => { for (const [p, dz] of [[d.a, 500], [d.b, -500]] as const) { p.state.pos.set(peak.x, peak.h - 120, peak.z + dz); p.state.quat.identity(); p.state.vel.set(0, 0, -1); p.state.ang.set(0, 0, 0); p.protectUntil = 0; p.hp = 100; } };
  for (let i = 0; i < 180; i++) { put(); d.room.tick(); if (!d.a.alive || !d.b.alive) break; }
  put();
  assert.ok(d.a.alive && d.b.alive && peak.h > 300, 'both aircraft held either side of the highest ground');
  assert.ok(d.a.gunSeen.has(d.b.id), 'in the cone and in range the whole time');
  d.room.setGunLock(d.a.id, d.b.id);
  assert.deepEqual([d.a.gunLockId, d.gone()], [-1, 1], 'refused: the ridge is in the way');
});

test('the aim-assist box, and so the count, reaches exactly as far as the Gun Lock Range bought: all ten levels', () => {
  for (const [level, range] of GUN_LOCK_RANGES.entries()) {
    // The rule the client draws the box by: with the gun lock in use it is offered out to the range bought and no farther...
    assert.ok(W.aimBoxInRange(range - 5, range - 5, range) && W.aimBoxInRange(range + 400, range, range), `level ${level + 1}: box at ${range} m`);
    assert.ok(!W.aimBoxInRange(range + 5, range + 5, range), `level ${level + 1}: no box beyond ${range} m`);
    // ...and the room counts by the same rule (it allows 120 m for latency).
    const inside = duel(level);
    inside.hold(5.2, range - 20); inside.room.setGunLock(inside.a.id, inside.b.id);
    assert.deepEqual([inside.a.gunSeen.has(inside.b.id), inside.a.gunLockId, inside.gone()], [true, inside.b.id, 0], `level ${level + 1}: acquired at ${range - 20} m`);
    const outside = duel(level);
    outside.hold(6, range + GUN_LOCK_SLACK + 20); outside.room.setGunLock(outside.a.id, outside.b.id);
    assert.deepEqual([outside.a.gunSeen.has(outside.b.id), outside.a.gunLockId, outside.gone()], [false, -1, 1], `level ${level + 1}: nothing at ${range + GUN_LOCK_SLACK + 20} m`);
  }
  // Without the gun lock the box is the aim-assist box it always was: 900 m of aim point, whatever has been bought.
  assert.ok(W.aimBoxInRange(900, 900, 0) && !W.aimBoxInRange(901, 901, 0) && !W.aimBoxInRange(2000, 2000, 0));
  // A lock taken at long range holds as before.
  let d = duel(9);
  d.hold(5.2, 3900); d.room.setGunLock(d.a.id, d.b.id);
  assert.equal(d.a.gunLockId, d.b.id, 'level 10: acquired at 3,900 m');
  d.at(4400); for (let i = 0; i < 7; i++) { d.room.tick(); d.at(4400); }
  assert.equal(d.a.gunLockId, d.b.id, 'level 10: still held at 4,400 m');
  // Aim assist switched off: no box, so no count, at any distance.
  d = duel(0);
  d.a.buttons = 0;
  d.hold(6, 600); d.room.setGunLock(d.a.id, d.b.id);
  assert.deepEqual([d.a.gunSeen.size, d.a.gunLockId, d.gone()], [0, -1, 1], 'aim assist off: refused');
  // Switched on part of the way through: the five seconds start from there.
  d.a.buttons = BTN_ASSIST; d.hold(3, 600); d.room.setGunLock(d.a.id, d.b.id);
  assert.equal(d.a.gunLockId, -1, 'three seconds of box is not five');
  d.hold(2.2, 600); d.room.setGunLock(d.a.id, d.b.id);
  assert.equal(d.a.gunLockId, d.b.id);
});
