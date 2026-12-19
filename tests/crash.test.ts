/** Crashes: an aircraft that flies into the ground, the sea, a structure or a ship explodes there and hurts the enemy around it. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { AIRCRAFT, PLANES } from '../src/shared/aircraft.ts';
import { GROUND_TARGETS, TARGET_KINDS, terrainHeight, useMap } from '../src/shared/map.ts';
import { NO_TARGET, encodeInput, type GameEvent, type GameMode, type RewardReason } from '../src/shared/protocol.ts';
import { DT, GameRoom, type Player } from '../src/shared/room.ts';
import * as W from '../src/shared/weapons.ts';
import { Effects } from '../src/client/render/effects.ts';

const id = (key: string): number => AIRCRAFT.find((a) => a.key === key)!.id;
function field(mode: GameMode, code = 'CRASH') {
  const events: GameEvent[] = [], rewards: { pid: number; n: number; why: RewardReason }[] = [];
  let first = -1;
  const r = new GameRoom({ code, name: 'Crash', mode, isPublic: true, map: 0, onReward: (pid, n, why) => rewards.push({ pid, n, why }) }, (pid, msg) => {
    if (typeof msg === 'string' && pid === first) { const m = JSON.parse(msg); if (m.t === 'ev') events.push(...m.e); }
  });
  const seq = new Map<number, number>(), people: Player[] = [];
  const join = (name: string, aircraft: number): Player => { const p = r.addPlayer(name, aircraft)!; if (first < 0) first = p.id; people.push(p); return p; };
  const run = (secs: number): void => {
    for (let i = 0; i < Math.round(secs / DT); i++) {
      for (const p of people) { const n = (seq.get(p.id) ?? 0) + 1; seq.set(p.id, n); r.receiveInput(p.id, new DataView(encodeInput({ seq: n, viewTime: r.time, pitch: 0, yaw: 0, roll: 0, throttle: 0.8, buttons: 0, target: NO_TARGET }))); }
      r.tick();
    }
  };
  const priv = r as unknown as { targets: { hp: number; alive: boolean }[] };
  /** Puts an aircraft just above a point, diving at it, with its spawn protection spent. */
  const dive = (p: Player, x: number, z: number, speed = 190, up = 14): void => {
    p.state.pos.set(x, Math.max(0, terrainHeight(x, z)) + up, z);
    p.state.vel.set(0, -speed, 0);
    p.protectUntil = 0;
  };
  const ev = <K extends GameEvent['k']>(k: K): Extract<GameEvent, { k: K }>[] => events.filter((e) => e.k === k) as Extract<GameEvent, { k: K }>[];
  return { r, events, rewards, people, join, run, priv, dive, ev };
}
/** A standing target of a kind with nothing else of the enemy's too close to matter. */
const find = (type: string, ok: (g: (typeof GROUND_TARGETS)[number]) => boolean = () => true): (typeof GROUND_TARGETS)[number] => GROUND_TARGETS.find((g) => g.type === type && ok(g))!;

test('crash: damage by class, scaled by weight and speed, falling away to nothing at the edge', () => {
  const full = (cls: string): number => W.crashSplash(cls, 1, W.CRASH_FULL_SPEED).dmg;
  assert.deepEqual(['fighter', 'interceptor', 'multirole', 'attack', 'bomber'].map((c) => [full(c), W.crashSplash(c, 1, 300).radius]), [[100, 40], [100, 40], [150, 50], [200, 60], [300, 80]]);
  assert.equal(W.crashSplash('bomber', 1, 999).dmg, 300, 'never more than the class maximum');
  assert.equal(W.crashSplash('naval', 1, 200).dmg, 0, 'ships do not crash');
  assert.ok(Math.abs(W.crashSplash('bomber', 1, 90).dmg - 150) < 1e-9, 'half the speed, half the damage');
  assert.ok(Math.abs(W.crashSplash('bomber', 1, 10).dmg - 300 * W.CRASH_MIN_SCALE) < 1e-9, 'a slow crash still does something');
  assert.ok(Math.abs(W.crashSplash('fighter', 0.5, 180).dmg - 90) < 1e-9 && Math.abs(W.crashSplash('fighter', 0, 180).dmg - 80) < 1e-9, 'a lighter airframe does a little less');
  const near = W.crashDamage(300, 80, 0), mid = W.crashDamage(300, 80, 40), far = W.crashDamage(300, 80, 79), out = W.crashDamage(300, 80, 80);
  assert.deepEqual([near, mid, out], [300, 150, 0]);
  assert.ok(far > 0 && far < 5);
  assert.equal(W.crashDamage(300, 80, -6), 300, 'inside the footprint is the centre');
  // Every flyable aircraft has a blast; the heaviest of a class is the one that reaches its maximum.
  for (const a of PLANES) assert.ok(W.CRASH_SPLASH[a.cls], `${a.name} (${a.cls})`);
  assert.ok(W.CRASH_SPLASH.bomber.dmg > W.CRASH_SPLASH.attack.dmg && W.CRASH_SPLASH.attack.dmg > W.CRASH_SPLASH.multirole.dmg && W.CRASH_SPLASH.multirole.dmg > W.CRASH_SPLASH.fighter.dmg);
});

test('crash: a bomber coming down beside an enemy tank destroys it, for no reward, score or bombing bonus', () => {
  useMap(0);
  const w = field('ffa'), a = w.join('Heavy', id('leviathan')), b = w.join('Other', 0);
  w.run(2);
  assert.ok(a.alive && b.alive && w.r.phase === 'playing');
  const tank = find('tank');
  w.events.length = 0; w.rewards.length = 0;
  w.dive(a, tank.x + 18, tank.z);
  w.run(0.5);
  assert.ok(!a.alive);
  const crash = w.ev('crash');
  assert.equal(crash.length, 1);
  assert.deepEqual([crash[0].r, crash[0].w], [80, 0]);
  assert.ok(Math.hypot(crash[0].x - (tank.x + 18), crash[0].z - tank.z) < 12 && Math.abs(crash[0].y - Math.max(0, terrainHeight(crash[0].x, crash[0].z))) < 12, 'the explosion is where the aircraft actually hit');
  assert.deepEqual(w.ev('kill').map((e) => [e.killer, e.victim, e.w]), [[-1, a.id, 'crash']]);
  const dead = w.ev('tdead').find((e) => e.id === tank.id);
  assert.deepEqual([dead?.by, dead?.w], [-1, 'ram'], 'the tank is gone, and nobody is credited with it');
  assert.ok(!w.priv.targets[tank.id].alive);
  assert.deepEqual(w.rewards.filter((x) => x.why !== 'death'), [], 'no coins, XP, target, bombing or multi-target reward');
  assert.equal(w.ev('multi').length, 0);
  assert.equal(a.score, 0, 'and no score');
  // Further out the damage is less: something near the edge of the blast is hurt, not destroyed.
  const hurt = GROUND_TARGETS.filter((g) => w.priv.targets[g.id].alive && w.priv.targets[g.id].hp < TARGET_KINDS[g.type].hp);
  for (const g of hurt) assert.ok(Math.hypot(g.x - crash[0].x, g.z - crash[0].z) - TARGET_KINDS[g.type].radius * 0.5 < 80);
  for (const g of GROUND_TARGETS) if (Math.hypot(g.x - crash[0].x, g.z - crash[0].z) > 80 + TARGET_KINDS[g.type].radius) assert.equal(w.priv.targets[g.id].hp, TARGET_KINDS[g.type].hp, 'nothing beyond the radius is touched');
});

test('crash: a fighter does less than a bomber, and a slow crash less than a fast one', () => {
  useMap(0);
  const loss = (aircraft: string, speed: number, code: string): number => {
    const w = field('ffa', code), a = w.join('A', id(aircraft)); w.join('B', 0);
    w.run(2);
    const g = find('command');
    w.dive(a, g.x + 26, g.z, speed);
    w.run(0.6);
    assert.ok(!a.alive);
    return TARGET_KINDS.command.hp - w.priv.targets[g.id].hp;
  };
  const bomber = loss('leviathan', 190, 'SIZE1'), fighter = loss('nightshade', 190, 'SIZE2'), slow = loss('leviathan', 70, 'SIZE3');
  assert.ok(bomber > 0 && fighter > 0 && slow > 0);
  assert.ok(bomber > fighter * 2, `bomber ${bomber} against fighter ${fighter}`);
  assert.ok(slow < bomber * 0.6, `slow ${slow} against fast ${bomber}`);
  assert.ok(bomber <= 300 && fighter <= 100);
});

test('crash: friendly structures, spawn protection and the results screen are all proof against it', () => {
  useMap(0);
  const w = field('tdm', 'SAFE1'), a = w.join('A', id('leviathan')), b = w.join('B', 0);
  w.run(2);
  assert.notEqual(a.team, b.team);
  const own = find('hangar', (g) => g.team === a.team), theirs = find('hangar', (g) => g.team === b.team);
  w.dive(a, own.x + 24, own.z);
  w.run(0.5);
  assert.ok(!a.alive && w.ev('crash').length === 1);
  assert.ok(GROUND_TARGETS.filter((g) => g.team === a.team).every((g) => w.priv.targets[g.id].hp === TARGET_KINDS[g.type].hp), 'a side\'s own base is never hurt by its own wrecks');
  w.run(W.RESPAWN_MS / 1000 + 1);
  assert.ok(a.alive);
  // Still under spawn protection: the wreck explodes but hurts nothing.
  w.dive(a, theirs.x + 24, theirs.z);
  a.protectUntil = w.r.time + 2000;
  w.run(0.5);
  assert.ok(!a.alive && w.ev('crash').length === 2);
  assert.ok(GROUND_TARGETS.every((g) => w.priv.targets[g.id].hp === TARGET_KINDS[g.type].hp), 'an aircraft nobody could have stopped does no damage');
  w.run(W.RESPAWN_MS / 1000 + 1);
  // Protection spent: the enemy's hangar takes the blast.
  w.dive(a, theirs.x + 24, theirs.z);
  w.run(0.5);
  assert.ok(w.priv.targets[theirs.id].hp < TARGET_KINDS.hangar.hp);
  assert.deepEqual(w.rewards.filter((x) => x.why !== 'death'), []);
});

test('crash: whoever shot the aircraft down keeps the kill, and the blast is still nobody\'s', () => {
  useMap(0);
  const w = field('ffa', 'CRED1'), a = w.join('Victim', id('anvil')), b = w.join('Shooter', 0);
  w.run(2);
  const tank = find('tank');
  w.events.length = 0; w.rewards.length = 0;
  w.dive(a, tank.x + 14, tank.z);
  a.lastHitBy = b.id; a.lastHitAt = w.r.time; a.dmgBy.set(b.id, { dmg: 60, t: w.r.time });
  w.run(0.5);
  assert.deepEqual(w.ev('kill').map((e) => [e.killer, e.victim, e.w]), [[b.id, a.id, 'crash']], 'the kill goes to the pilot who did the damage');
  assert.deepEqual(w.rewards.filter((x) => x.why === 'kill').map((x) => x.pid), [b.id]);
  assert.equal(b.kills, 1);
  assert.deepEqual(w.ev('tdead').filter((e) => e.id === tank.id).map((e) => e.by), [-1]);
  assert.ok(!w.rewards.some((x) => x.why === 'target' || x.why === 'bomb' || x.why === 'multi'), 'nobody is paid for what the wreck destroyed');
});

test('crash: into the sea is a splash, and flying into a building or a ship is a crash where it was hit', () => {
  useMap(0);
  const w = field('tdm', 'WATER'), a = w.join('A', id('ironhide')), b = w.join('B', id('patrolboat'));
  w.run(3);
  assert.ok(a.alive && b.alive && b.def.ship, 'a patrol boat is at sea');
  // Open water, well away from everything.
  let sx = 0, sz = 0;
  search: for (let x = -3000; x <= 3000; x += 250) for (let z = -3000; z <= 3000; z += 250) {
    if (terrainHeight(x, z) < -8 && GROUND_TARGETS.every((g) => Math.hypot(g.x - x, g.z - z) > 400) && Math.hypot(b.state.pos.x - x, b.state.pos.z - z) > 400) { sx = x; sz = z; break search; }
  }
  w.dive(a, sx, sz);
  w.run(0.5);
  const splash = w.ev('crash')[0];
  assert.deepEqual([splash.w, splash.y], [1, 0], 'a water crash, at the surface');
  assert.ok(GROUND_TARGETS.every((g) => w.priv.targets[g.id].hp === TARGET_KINDS[g.type].hp));
  w.run(W.RESPAWN_MS / 1000 + 1);
  // Level flight through a hangar: well above the ground, but not above the roof.
  const hangar = find('hangar', (g) => g.team === b.team);
  a.state.pos.set(hangar.x, hangar.y + 6, hangar.z); a.state.vel.set(0, 0, -120); a.protectUntil = 0;
  assert.ok(a.state.pos.y > Math.max(0, terrainHeight(hangar.x, hangar.z)) + 2.5);
  w.run(0.1);
  assert.ok(!a.alive, 'the building is solid');
  const hit = w.ev('crash')[1];
  assert.ok(hit.w === 0 && Math.hypot(hit.x - hangar.x, hit.z - hangar.z) < 20 && hit.y >= Math.round(hangar.y));
  assert.ok(w.priv.targets[hangar.id].hp < TARGET_KINDS.hangar.hp);
  w.run(W.RESPAWN_MS / 1000 + 1);
  // Over the roof there is nothing to hit.
  a.state.pos.set(hangar.x, hangar.y + 45, hangar.z); a.state.vel.set(0, 0, -120);
  w.run(0.1);
  assert.ok(a.alive);
  // Into the enemy's hull: the aircraft is lost, the ship is hurt, and nobody is paid or credited.
  const hull = b.hp;
  w.rewards.length = 0;
  a.state.pos.set(b.state.pos.x, 3.5, b.state.pos.z); a.state.vel.set(0, -40, -150); a.protectUntil = 0; b.protectUntil = 0;
  w.run(0.2);
  assert.ok(!a.alive && b.alive);
  const lost = hull - b.hp;
  assert.ok(lost > 60 && lost <= 200, `an attack aircraft into a hull: ${lost}`);
  assert.equal(b.lastHitBy, -1);
  assert.deepEqual(w.rewards.filter((x) => x.why !== 'death'), []);
  assert.equal(w.ev('crash').length, 3);
});

test('crash: fires and scorch marks come from fixed pools and clear themselves away', () => {
  const p = new Vector3(100, 20, 100);
  for (const budget of [0.5, 1.6]) {
    const fx = new Effects(budget);
    for (let i = 0; i < 20; i++) fx.crash(p.set(100 + i * 30, 20, 100), 80, false);
    assert.deepEqual([fx.fireCount, fx.scorchCount], [6, 8], 'never more than the pools hold');
    for (let i = 0; i < 20 * 20; i++) fx.update(0.05);
    assert.equal(fx.fireCount, 0, 'the fires burn out');
    assert.equal(fx.scorchCount, 8);
    for (let i = 0; i < 30 * 20; i++) fx.update(0.05);
    assert.equal(fx.scorchCount, 0, 'and the marks fade');
    fx.crash(p, 40, true);
    assert.deepEqual([fx.fireCount, fx.scorchCount], [0, 0], 'water leaves neither fire nor mark');
    fx.crash(p, 40, false); fx.clearGround();
    assert.deepEqual([fx.fireCount, fx.scorchCount], [0, 0]);
    fx.dispose();
  }
});
