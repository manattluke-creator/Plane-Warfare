import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { PLANES, UPGRADE_CATS, aircraftDef, cleanLevels, upgradeCost, upgradedDef } from '../src/shared/aircraft.ts';
import { createFlightState, stepFlight, type FlightInput } from '../src/shared/flight.ts';
import { AIRFIELDS, GROUND_TARGETS, MAP_HALF, SITES, TARGET_KINDS, inSite, spawnPoints, terrainHeight, type GroundTarget, type Site } from '../src/shared/map.ts';
import {
  BTN_ASSIST, BTN_BOMB, BTN_FIRE, BTN_MISSILE, NO_TARGET, decodeInput, decodeSnapshot, encodeInput, quantizeInput, sanitizeName,
  type GameEvent, type GameMode, type InputPacket, type RewardReason, type Snapshot,
} from '../src/shared/protocol.ts';
import { DT, GameRoom, MAX_PLAYERS, RECONNECT_MS, RESULTS_MS, SCORE_LIMIT, type Player } from '../src/shared/room.ts';
import * as W from '../src/shared/weapons.ts';

function harness(mode: GameMode, drones?: number) {
  const events: GameEvent[] = [];
  const snaps = new Map<number, Snapshot>();
  const rewards: { pid: number; n: number; why: RewardReason }[] = [];
  const room = new GameRoom({ code: 'TEST1', name: 'Test', mode, isPublic: true, drones, onReward: (pid, n, why) => rewards.push({ pid, n, why }) }, (pid, msg) => {
    if (typeof msg === 'string') {
      const m = JSON.parse(msg);
      if (m.t === 'ev' && pid === listener) events.push(...m.e);
      if (m.t === 'match') lastMatch = m;
    } else {
      const s = decodeSnapshot(msg);
      assert.ok(s, 'snapshot decodes');
      snaps.set(pid, s);
    }
  });
  let listener = -1;
  let lastMatch: { teamScores: [number, number] } | null = null;
  const seq = new Map<number, number>();
  const input = (p: Player, o: Partial<InputPacket> = {}): void => {
    const n = (seq.get(p.id) ?? 0) + 1;
    seq.set(p.id, n);
    const pkt = { seq: n, viewTime: room.time, pitch: 0, yaw: 0, roll: 0, throttle: 0.8, buttons: 0, target: NO_TARGET, ...o };
    room.receiveInput(p.id, new DataView(encodeInput(pkt)));
  };
  const run = (seconds: number, each?: () => void): void => {
    for (let i = 0; i < Math.round(seconds / DT); i++) { each?.(); room.tick(); }
  };
  const join = (name: string, aircraft = 0): Player => {
    const p = room.addPlayer(name, aircraft);
    assert.ok(p);
    if (listener < 0) listener = p.id;
    return p;
  };
  return { room, events, snaps, input, run, join, rewards, match: () => lastMatch };
}

/** Puts `b` dead ahead of `a` (or behind, for negative distances), both flying north at the same speed. */
function lineUp(a: Player, b: Player, dist: number, x = 0): void {
  for (const [p, z] of [[a, 3000], [b, 3000 - dist]] as const) {
    p.state.pos.set(p === a ? x : 0, 2000, z);
    p.state.quat.identity();
    p.state.vel.set(0, 0, -150);
    p.state.ang.set(0, 0, 0);
    p.protectUntil = 0;
  }
}

test('protocol: input and snapshot survive a round trip', () => {
  const pkt: InputPacket = { seq: 77, viewTime: 123456, pitch: 0.5, yaw: -1, roll: 0.25, throttle: 0.6, buttons: 5, target: 3 };
  const back = decodeInput(new DataView(encodeInput(pkt)));
  assert.deepEqual(back, { ...quantizeInput({ ...pkt }), aimYaw: 0, aimPitch: 0 });
  assert.equal(decodeInput(new DataView(new ArrayBuffer(3))), null);

  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B', 2);
  h.run(3, () => { h.input(a); h.input(b); });
  const s = h.snaps.get(a.id)!;
  assert.equal(s.planes.length, 2);
  assert.ok(s.own, 'own block present while alive');
  assert.ok(Math.abs(s.own.f[1] - a.state.pos.y) < 0.01, 'own position is full precision');
  const pb = s.planes.find((p) => p.id === b.id)!;
  assert.equal(pb.aircraft, 2);
  assert.ok(Math.hypot(pb.x - b.state.pos.x, pb.y - b.state.pos.y, pb.z - b.state.pos.z) < 0.01);
  assert.ok(s.ack > 0 && s.ack <= 100);
});

test('names are sanitised', () => {
  assert.equal(sanitizeName('  Ace <b>Pilot</b>  '), 'Ace bPilotb');
  assert.match(sanitizeName(''), /^Pilot \d{3}$/);
  assert.match(sanitizeName('sh1t'), /^Pilot \d{3}$/);
  assert.equal(sanitizeName('x'.repeat(40)).length, 16);
});

test('flight: every aircraft reaches its top speed and holds altitude', () => {
  for (const def of PLANES) {
    const s = createFlightState();
    s.pos.set(0, 2000, 0); s.vel.set(0, 0, -100); s.throttle = 1;
    const inp: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 1, brake: false };
    for (let i = 0; i < 60 / DT; i++) stepFlight(s, inp, def, DT);
    assert.ok(Math.abs(s.vel.length() - def.maxSpeed) < def.maxSpeed * 0.03, `${def.name} top speed ${s.vel.length()}`);
    assert.ok(Math.abs(s.pos.y - 2000) < 5, `${def.name} holds altitude`);
    inp.brake = true; inp.throttle = 0;
    for (let i = 0; i < 4 / DT; i++) stepFlight(s, inp, def, DT);
    assert.ok(s.vel.length() < def.maxSpeed * 0.6, `${def.name} air brake slows it down`);
  }
});

test('flight: controls respond smoothly, in the right direction, without instant turns', () => {
  for (const def of PLANES) {
    const fresh = () => { const s = createFlightState(); s.pos.set(0, 2000, 0); s.vel.set(0, 0, -def.maxSpeed * 0.7); return s; };
    const fwd = new Vector3(), right = new Vector3();
    let s = fresh();
    const pull: FlightInput = { pitch: 1, yaw: 0, roll: 0, throttle: 1, brake: false };
    for (let i = 0; i < 3; i++) stepFlight(s, pull, def, DT);
    fwd.set(0, 0, -1).applyQuaternion(s.quat);
    assert.ok(fwd.y > 0 && Math.asin(fwd.y) < 0.12, `${def.name} has rotational inertia`);
    for (let i = 0; i < 1 / DT; i++) stepFlight(s, pull, def, DT);
    fwd.set(0, 0, -1).applyQuaternion(s.quat);
    assert.ok(Math.asin(fwd.y) > 0.5 && Math.asin(fwd.y) <= def.pitchRate * 1.1 + 0.01, `${def.name} pitch rate is bounded`);
    assert.ok(s.vel.length() < def.maxSpeed * 0.7, `${def.name} bleeds speed in a hard pull`);

    s = fresh();
    for (let i = 0; i < 0.4 / DT; i++) stepFlight(s, { ...pull, pitch: 0, roll: 1 }, def, DT);
    right.set(1, 0, 0).applyQuaternion(s.quat);
    assert.ok(right.y < -0.2, `${def.name} rolls right`);

    s = fresh();
    for (let i = 0; i < 1 / DT; i++) stepFlight(s, { ...pull, pitch: 0, yaw: 1 }, def, DT);
    fwd.set(0, 0, -1).applyQuaternion(s.quat);
    assert.ok(fwd.x > 0.1, `${def.name} yaws right`);
  }
});

test('flight: a stalled aircraft drops its nose and recovers', () => {
  const def = PLANES[0];
  const s = createFlightState();
  s.pos.set(0, 2500, 0);
  s.quat.setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);
  s.vel.set(0, 10, 0);
  const inp: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 0, brake: false };
  for (let i = 0; i < 12 / DT; i++) stepFlight(s, inp, def, DT);
  assert.ok(new Vector3(0, 0, -1).applyQuaternion(s.quat).y < -0.3, 'nose fell below the horizon');
  assert.ok(s.vel.length() > def.minSpeed, 'regained flying speed in the dive');
});

test('map: mountains, sea, flat runways and safe spawn points', () => {
  assert.ok(terrainHeight(60, -40) > 700);
  assert.ok(terrainHeight(4900, 4900) < 0 && terrainHeight(1500, 1000) < 0);
  for (const a of AIRFIELDS) {
    for (let t = -0.5; t <= 0.5; t += 0.1) {
      assert.ok(Math.abs(terrainHeight(a.x, a.z + t * a.length) - a.elev) < 0.5, 'runway is flat');
    }
  }
  for (const mode of ['tdm', 'ffa']) {
    for (const team of [0, 1]) {
      for (const sp of spawnPoints(mode, team)) {
        assert.ok(sp.y - terrainHeight(sp.x, sp.z) > 150 && Math.abs(sp.x) < MAP_HALF && Math.abs(sp.z) < MAP_HALF);
      }
    }
  }
});

test('combat: guns damage, kill, score, respawn and spawn-protect', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  assert.equal(h.room.phase, 'playing');
  assert.ok(a.alive && b.alive);
  lineUp(a, b, 250);
  const ammo = a.ammo;
  h.run(3, () => { h.input(a, { buttons: BTN_FIRE }); h.input(b); });
  assert.ok(!b.alive, 'target destroyed');
  assert.ok(a.ammo < ammo, 'ammunition was used');
  assert.deepEqual([a.kills, a.score, b.deaths], [1, 100, 1]);
  const kill = h.events.find((e) => e.k === 'kill');
  assert.deepEqual(kill, { k: 'kill', killer: a.id, victim: b.id, assists: [], w: 'gun' });
  assert.ok(h.events.some((e) => e.k === 'hit' && e.a === a.id && e.v === b.id));
  assert.ok(h.events.some((e) => e.k === 'boom'));

  h.run(2.5, () => { h.input(a); h.input(b); });
  assert.ok(b.alive && b.hp === aircraftDef(b.aircraft).hp, 'respawned with full health');
  // Still protected: line up without clearing the shield and shoot.
  lineUp(a, b, 250);
  b.protectUntil = h.room.time + 2000;
  h.run(1.5, () => { h.input(a, { buttons: BTN_FIRE }); h.input(b); });
  assert.equal(b.hp, aircraftDef(b.aircraft).hp, 'spawn protection blocks damage');
});

test('combat: empty guns reload, and firing is impossible while reloading', () => {
  const h = harness('ffa');
  const a = h.join('A', 1), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  const def = aircraftDef(1);
  a.state.pos.set(0, 2500, 0); a.state.quat.identity(); a.state.vel.set(0, 0, -150);
  h.run(def.gun.ammo / (def.gun.rpm / 60) + 0.5, () => { h.input(a, { buttons: BTN_FIRE }); h.input(b); a.state.pos.set(0, 2500, 0); });
  assert.equal(a.ammo, 0);
  assert.ok(a.reloadLeft > 0);
  h.run(def.gun.reload + 0.2, () => { h.input(a); h.input(b); a.state.pos.set(0, 2500, 0); });
  assert.equal(a.ammo, def.gun.ammo);
});

test('combat: assists are credited', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B'), c = h.join('C');
  const all = (o: Partial<InputPacket> = {}, who?: Player) => () => { for (const p of [a, b, c]) h.input(p, p === who ? o : {}); };
  h.run(2.5, all());
  lineUp(c, b, 250);
  a.state.pos.set(3000, 2000, 3000);
  h.run(0.5, all({ buttons: BTN_FIRE }, c));
  assert.ok(b.alive && b.hp < aircraftDef(0).hp - 15, 'C damaged B without killing');
  lineUp(a, b, 250);
  c.state.pos.set(3000, 2000, 3000);
  h.run(3, all({ buttons: BTN_FIRE }, a));
  assert.ok(!b.alive);
  assert.deepEqual([a.kills, c.kills, c.assists, c.score], [1, 0, 1, 50]);
});

test('combat: no friendly fire in Team Deathmatch', () => {
  const h = harness('tdm');
  const a = h.join('A'), b = h.join('B'), c = h.join('C');
  h.run(2.5, () => { for (const p of [a, b, c]) h.input(p); });
  assert.deepEqual([a.team, b.team, c.team], [0, 1, 0]);
  lineUp(a, c, 250);
  h.run(2, () => { h.input(a, { buttons: BTN_FIRE }); h.input(b); h.input(c); });
  assert.equal(c.hp, aircraftDef(0).hp, 'team-mate unharmed');
  lineUp(a, b, 250);
  h.run(3, () => { h.input(a, { buttons: BTN_FIRE }); h.input(b); h.input(c); });
  assert.ok(!b.alive);
  assert.deepEqual(h.room.teamScores, [1, 0]);
  assert.deepEqual(h.match()?.teamScores, [1, 0], 'clients are told the new team score');
});

test('missiles: need a server-verified lock to guide, and can be fired blind', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  const both = (o: Partial<InputPacket> = {}) => () => { h.input(a, o); h.input(b); };
  h.run(2.5, both());
  // Target behind the shooter: no lock, so the missile flies straight and misses.
  lineUp(a, b, -600);
  h.run(0.1, both({ buttons: BTN_MISSILE, target: b.id }));
  assert.equal(a.pylons.filter((c) => c > 0).length, 1, 'one pylon is now re-arming');
  h.run(7.5, both());
  assert.equal(b.hp, aircraftDef(0).hp);
  // Target ahead inside the cone long enough: the missile guides and hits.
  lineUp(a, b, 600);
  h.run(1.5, both());
  assert.equal(a.lockId, b.id);
  h.run(0.1, both({ buttons: BTN_MISSILE, target: b.id }));
  h.run(4, both());
  assert.ok(b.hp < aircraftDef(0).hp - 30, `missile damaged the target (hp ${b.hp})`);
  assert.ok(h.events.filter((e) => e.k === 'launch').length === 2);
  // Fire the other pylon, then confirm a further shot is refused while both are re-arming.
  h.run(0.1, both({ buttons: BTN_MISSILE, target: b.id }));
  h.run(0.1, both());
  h.run(0.1, both({ buttons: BTN_MISSILE, target: b.id }));
  assert.equal(h.events.filter((e) => e.k === 'launch').length, 3);
  assert.ok(a.pylons.every((c) => c > 0));
});

test('anti-cheat: flooding inputs does not make an aircraft faster', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  lineUp(a, b, 0, 500);
  const z0 = a.state.pos.z;
  h.run(4, () => { h.input(a); h.input(a); h.input(a); h.input(b); });
  const da = z0 - a.state.pos.z, db = z0 - b.state.pos.z;
  assert.ok(da < db * 1.05, `cheater ${da.toFixed(0)} m vs honest ${db.toFixed(0)} m`);
});

test('rooms: capacity, reconnect grace period and removal', () => {
  const h = harness('tdm');
  const ps = Array.from({ length: MAX_PLAYERS }, (_, i) => h.join(`P${i}`));
  assert.equal(h.room.addPlayer('Extra', 0), null, 'room is capped');
  assert.equal(ps.filter((p) => p.team === 0).length, MAX_PLAYERS / 2, 'teams are balanced');
  const a = ps[0];
  h.run(2.5, () => { for (const p of ps) h.input(p); });
  a.kills = 3;
  h.room.disconnect(a.id);
  h.run(5, () => { for (const p of ps.slice(1)) h.input(p); });
  assert.ok(h.room.players.has(a.id) && !a.alive);
  assert.equal(h.room.reconnect(a.id), a);
  h.run(2, () => { for (const p of ps) h.input(p); });
  assert.ok(a.alive && a.kills === 3, 'resumed with score intact');
  h.room.disconnect(a.id);
  h.run(RECONNECT_MS / 1000 + 1, () => { for (const p of ps.slice(1)) h.input(p); });
  assert.ok(!h.room.players.has(a.id), 'slot released after the grace period');
});

test('match: ends at the score limit, shows results, then restarts', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  const both = (o: Partial<InputPacket> = {}) => () => { h.input(a, o); h.input(b); };
  h.run(2.5, both());
  a.kills = SCORE_LIMIT.ffa - 1; a.score = a.kills * 100;
  lineUp(a, b, 250);
  h.run(3, both({ buttons: BTN_FIRE }));
  assert.equal(h.room.phase, 'ended');
  assert.equal(h.room.winner, a.id);
  // The results screen is a vote: both ask for the same mode again, then the same map.
  h.run(1, both());
  for (const p of [a, b]) h.room.vote(p.id, 'mode', 'ffa');
  h.run(RESULTS_MS / 2000, both());
  for (const p of [a, b]) h.room.vote(p.id, 'map', h.room.map);
  h.run(RESULTS_MS / 2000 + 1, both());
  assert.deepEqual([h.room.mode, h.room.phase], ['ffa', 'playing']);
  assert.deepEqual([a.kills, a.score, b.deaths], [0, 0, 0]);
  assert.ok(a.alive && b.alive);
});

test('practice: drones fly for two minutes without crashing and are labelled as drones', () => {
  const h = harness('practice', 5);
  const me = h.join('Me');
  h.run(120, () => h.input(me, { throttle: 0.2 }));
  const drones = [...h.room.players.values()].filter((p) => p.drone && !p.fleet);
  assert.equal(drones.length, 5);
  assert.ok(drones.every((d) => d.name.startsWith('Drone')));
  const crashes = h.events.filter((e) => e.k === 'kill' && e.w !== 'gun' && e.victim !== me.id);
  assert.equal(crashes.length, 0, `drones crashed: ${JSON.stringify(crashes)}`);
  assert.equal(h.room.phase, 'playing');
});

// ---- Combat & Progression update ------------------------------------------------------------

/** Puts `p` where a bomb released now, flying north at 150 m/s, lands on `g`. */
function bombRun(p: Player, g: GroundTarget, height = 300): void {
  const t = Math.sqrt((2 * height) / W.BOMB_GRAVITY);
  p.state.pos.set(g.x, g.y + height, g.z + 150 * t);
  p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0);
  p.protectUntil = 0;
}
const park = (...ps: Player[]): void => { ps.forEach((p, i) => { p.state.pos.set(i * 400, 2200, 3000); p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0); }); };
const coins = (h: ReturnType<typeof harness>, p: Player, why?: RewardReason): number =>
  h.rewards.filter((r) => r.pid === p.id && (!why || r.why === why)).reduce((t, r) => t + r.n, 0);
const targetOf = (type: string, team: number): GroundTarget => GROUND_TARGETS.find((g) => g.type === type && g.team === team)!;

test('upgrades: five levels, rising prices, modest and bounded stat gains', () => {
  const costs = [0, 1, 2, 3, 4].map(upgradeCost);
  assert.ok(costs.every((c, i) => c > 0 && (i === 0 || c > costs[i - 1])), 'prices rise');
  assert.equal(upgradeCost(5), 0);
  assert.deepEqual(cleanLevels([9, -3, 'x', 2.7]), [5, 0, 0, 2, 0, 0, 0, 0, 0, 0]);
  for (const base of PLANES) {
    assert.equal(upgradedDef(base, cleanLevels(null)), base, 'no upgrades = stock aircraft');
    const max = upgradedDef(base, UPGRADE_CATS.map(() => 5));
    assert.ok(max.maxSpeed / base.maxSpeed > 1.03 && max.maxSpeed / base.maxSpeed < 1.08);
    assert.ok(max.pitchRate / base.pitchRate <= 1.11 && max.hp / base.hp <= 1.21 && max.gun.damage / base.gun.damage <= 1.13);
    assert.ok(max.missiles > base.missiles && max.bombs > base.bombs && max.gun.reload < base.gun.reload);
  }
  // The server applies a player's levels at spawn.
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  h.room.setUpgrades(a.id, { skylance: [0, 0, 0, 0, 5, 0, 5, 5, 0] });
  h.run(2.5, () => { h.input(a); h.input(b); });
  assert.deepEqual([a.hp, a.missiles, a.bombs], [144, 7, 6]);
  assert.deepEqual([b.hp, b.missiles, b.bombs], [120, 4, 3]);
});

test('missiles: limited stock per life, and the selected target is the one locked', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B'), c = h.join('C');
  const all = (o: Partial<InputPacket> = {}) => () => { h.input(a, o); h.input(b); h.input(c); };
  h.run(2.5, all());
  // B dead ahead, C a little to the right: auto picks B, selecting C locks C.
  const place = (): void => { lineUp(a, b, 600); c.state.pos.set(90, 2000, 2400); c.state.quat.identity(); c.state.vel.set(0, 0, -150); c.protectUntil = 0; };
  place();
  h.run(1, all());
  assert.equal(a.lockId, b.id);
  place();
  h.run(1, all({ target: c.id }));
  assert.equal(a.lockId, c.id, 'the pilot\'s chosen target wins');
  let launched = 0;
  for (let i = 0; i < 6; i++) {
    a.pylons.fill(0); park(a); b.state.pos.set(0, 2000, -3000); c.state.pos.set(0, 2000, -3400);
    h.events.length = 0;
    h.run(0.1, all({ buttons: BTN_MISSILE }));
    h.run(0.2, all());
    if (h.events.some((e) => e.k === 'launch')) launched++;
  }
  assert.equal(launched, aircraftDef(0).missiles, 'no more launches once the stock is gone');
  assert.equal(a.missiles, 0);
});

test('bombs: fall, destroy a ground target, pay the bomber, and the target respawns', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  const both = (o: Partial<InputPacket> = {}) => () => { h.input(a, o); h.input(b); };
  h.run(2.5, both());
  const tank = targetOf('tank', -1);
  bombRun(a, tank); park(b);
  h.run(0.04, both({ buttons: BTN_BOMB }));
  assert.equal(a.bombs, aircraftDef(0).bombs - 1);
  const drop = h.events.find((e) => e.k === 'bomb');
  assert.ok(drop && drop.o === a.id);
  h.run(1, both()); park(a, b);
  h.run(5, both());
  assert.equal(h.room.targetState(tank.id).alive, false, 'tank destroyed');
  assert.ok(h.events.some((e) => e.k === 'tdead' && e.id === tank.id && e.by === a.id && e.w === 'bomb'));
  assert.equal(a.score, W.TARGET_SCORE);
  assert.equal(coins(h, a, 'target'), TARGET_KINDS.tank.coins);
  assert.equal(coins(h, a, 'bomb'), W.COIN_BOMB_BONUS);
  assert.ok(h.events.some((e) => e.k === 'coin' && e.id === a.id));
  // Bombs re-arm over time.
  for (let i = 0; i < 14; i++) { park(a, b); h.run(1, both()); }
  assert.equal(a.bombs, aircraftDef(0).bombs);
  // A bunker survives one bomb and reports its damage.
  const bunker = targetOf('bunker', -1);
  bombRun(a, bunker); h.run(0.04, both({ buttons: BTN_BOMB })); h.run(1, both()); park(a, b); h.run(5, both());
  const st = h.room.targetState(bunker.id);
  assert.ok(st.alive && st.hp < TARGET_KINDS.bunker.hp, 'bunker damaged, not destroyed');
  assert.ok(h.events.some((e) => e.k === 'tgt' && e.id === bunker.id && e.hp > 0 && e.hp < 100));
  // Destroyed targets come back.
  for (let i = 0; i < W.TARGET_RESPAWN_MS / 1000; i++) { park(a, b); h.run(1, both()); }
  assert.equal(h.room.targetState(tank.id).alive, true);
  assert.ok(h.events.some((e) => e.k === 'tup' && e.id === tank.id));
});

test('ground targets: no bombing your own base in Team Deathmatch; guns hurt soft targets', () => {
  const h = harness('tdm');
  const a = h.join('A'), b = h.join('B');
  const both = (o: Partial<InputPacket> = {}) => () => { h.input(a, o); h.input(b); };
  h.run(2.5, both());
  assert.equal(a.team, 0);
  for (const [team, hurt] of [[0, false], [1, true]] as const) {
    const depot = targetOf('depot', team);
    bombRun(a, depot); park(b);
    h.run(0.04, both({ buttons: BTN_BOMB })); h.run(1, both()); park(a, b); h.run(5, both());
    assert.equal(h.room.targetState(depot.id).hp < TARGET_KINDS.depot.hp, hurt, team === 0 ? 'own depot untouched' : 'enemy depot damaged');
  }
  // Strafe an enemy tank: dive straight at it from 500 m.
  const tank = targetOf('tank', 1);
  for (let i = 0; i < 40 && h.room.targetState(tank.id).alive; i++) {
    a.state.pos.set(tank.x, tank.y + 300, tank.z + 400); a.state.vel.set(0, -90, -120); a.protectUntil = h.room.time + 5000;
    a.state.quat.setFromUnitVectors(new Vector3(0, 0, -1), new Vector3(0, -0.6, -0.8)); a.state.ang.set(0, 0, 0);
    park(b); a.reloadLeft = 0; a.ammo = 400;
    h.run(0.5, both({ buttons: BTN_FIRE }));
  }
  assert.equal(h.room.targetState(tank.id).alive, false, 'tank destroyed by gunfire');
  assert.ok(h.events.some((e) => e.k === 'tdead' && e.id === tank.id && e.w === 'gun'), 'credited to the guns, so no bombing bonus');
});

test('anti-aircraft guns: hurt enemies in range, spare their own team, and miss more when the target manoeuvres', () => {
  const dmg = (mode: GameMode, team: number, weave: boolean): number => {
    const h = harness(mode);
    const a = h.join('A'), b = h.join('B');
    h.run(2.5, () => { h.input(a); h.input(b); });
    const gun = targetOf('aa', team), hp = a.hp;
    for (let i = 0; i < 20 * 30 && a.alive; i++) {
      a.state.pos.set(gun.x, gun.y + 350, gun.z); a.state.vel.set(0, 0, -150); a.protectUntil = 0;
      if (weave) a.state.ang.set(1.2, 0, 0); else { a.state.quat.identity(); a.state.ang.set(0, 0, 0); }
      park(b); b.state.pos.x = 4000;
      h.input(a); h.input(b); h.room.tick();
    }
    if (hp > a.hp) assert.ok(h.events.some((e) => e.k === 'flak'));
    return hp - a.hp;
  };
  const straight = dmg('ffa', -1, false);
  assert.ok(straight > 20, `steady flight over a gun costs health (${straight})`);
  assert.ok(dmg('ffa', -1, true) < straight * 0.7, 'weaving takes clearly less flak');
  assert.equal(dmg('tdm', 0, false), 0, 'a base does not shoot its own team');
});

test('coins: paid only in live online matches, with anti-farming rules', () => {
  // Practice pays nothing.
  const pr = harness('practice', 1);
  const me = pr.join('Me');
  pr.run(3, () => pr.input(me));
  const drone = [...pr.room.players.values()].find((p) => p.drone)!;
  lineUp(me, drone, 250);
  pr.run(3, () => { pr.input(me, { buttons: BTN_FIRE }); drone.state.quat.identity(); });
  assert.ok(drone.deaths >= 1, 'drone shot down');
  assert.equal(pr.rewards.length, 0, 'no rewards in practice');

  // Alone in a warm-up room: bombing targets pays nothing.
  const solo = harness('ffa');
  const s = solo.join('Solo');
  solo.run(1, () => solo.input(s));
  assert.equal(solo.room.phase, 'warmup');
  const tank = targetOf('tank', -1);
  bombRun(s, tank); solo.run(0.04, () => solo.input(s, { buttons: BTN_BOMB })); solo.run(1, () => solo.input(s)); park(s); solo.run(5, () => solo.input(s));
  assert.equal(solo.room.targetState(tank.id).alive, false);
  assert.equal(solo.rewards.length, 0, 'no rewards before a match starts');

  // Live match: full pay for an active victim, token pay for an idle or farmed one.
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  const shootDown = (victimFlies: boolean): number => {
    const before = coins(h, a, 'kill');
    for (let i = 0; i < 90; i++) { park(a, b); a.state.pos.x = 3000; h.input(a); h.input(b, victimFlies ? { roll: 0.1 } : {}); h.room.tick(); }
    lineUp(a, b, 250);
    h.run(3, () => { h.input(a, { buttons: BTN_FIRE }); h.input(b); });
    assert.ok(!b.alive);
    for (let i = 0; i < 150; i++) { park(a, b); a.state.pos.x = 3000; h.input(a); h.input(b); h.room.tick(); }
    return coins(h, a, 'kill') - before;
  };
  assert.equal(shootDown(false), W.COIN_KILL_IDLE, 'an idle victim is worth little');
  const paid = [1, 2, 3, 4, 5].map(() => shootDown(true));
  assert.deepEqual(paid, [W.COIN_KILL, W.COIN_KILL, W.COIN_KILL, W.COIN_KILL_REPEAT, W.COIN_KILL_REPEAT], 'farming one victim stops paying');
  assert.equal(h.rewards.filter((r) => r.pid === b.id && r.why === 'death').length, 6);
  assert.equal(coins(h, b), 0);
});

test('coins: match completion and win bonuses go to pilots who actually flew', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B'), c = h.join('C');
  h.run(2.5, () => { h.input(a); h.input(b); h.input(c); });
  // A and C fly for over a minute; B never touches the controls.
  for (let i = 0; i < 70 * 30; i++) { park(a, b, c); h.input(a, { roll: 0.1 }); h.input(b); h.input(c, { roll: -0.1 }); h.room.tick(); }
  a.kills = SCORE_LIMIT.ffa - 1; a.score = a.kills * 100;
  lineUp(a, b, 250); c.state.pos.set(3000, 2200, 0);
  h.run(3, () => { h.input(a, { buttons: BTN_FIRE }); h.input(b); h.input(c); });
  assert.equal(h.room.phase, 'ended');
  assert.deepEqual([coins(h, a, 'match'), coins(h, a, 'win')], [W.COIN_MATCH, W.COIN_WIN]);
  assert.deepEqual([coins(h, c, 'match'), coins(h, c, 'win')], [W.COIN_MATCH, 0]);
  assert.equal(coins(h, b), 0, 'an idle player earns nothing');
  const total = h.rewards.length;
  h.run(5, () => { h.input(a, { buttons: BTN_FIRE }); h.input(b); h.input(c); });
  assert.equal(h.rewards.length, total, 'nothing is paid on the results screen');
});

/** Bombs every target of `site` until none stands; `pick` chooses who flies each sortie. */
function raze(h: ReturnType<typeof harness>, site: Site, pilots: Player[], pick: (targetIndex: number) => Player): void {
  const all = (o: Partial<InputPacket>, who?: Player) => () => { for (const p of pilots) h.input(p, p === who ? o : {}); };
  site.targets.forEach((id, n) => {
    const g = GROUND_TARGETS[id], p = pick(n);
    for (let tries = 0; tries < 6 && h.room.targetState(id).alive; tries++) {
      park(...pilots);
      bombRun(p, g); p.bombs = 3; p.bombCd = 0; p.hp = p.def.hp;
      h.run(0.04, all({ buttons: BTN_BOMB }, p));
      h.run(1, all({})); park(...pilots); h.run(4, all({}));
    }
    assert.equal(h.room.targetState(id).alive, false, `${TARGET_KINDS[g.type].name} destroyed`);
  });
}

test('map: military sites are large, level, on land and clear of the runways', () => {
  const count = (kind: string): number => SITES.filter((s) => s.kind === kind).length;
  assert.deepEqual([count('camp'), count('town'), count('airbase'), count('industry')], [4, 3, 2, 3]);
  assert.ok(count('outpost') >= 4, 'smaller outposts as well');
  for (const s of SITES) {
    const ts = s.targets.map((i) => GROUND_TARGETS[i]);
    if (s.kind !== 'outpost') assert.ok(ts.length >= 12 && ts.length <= 25, `${s.name} has ${ts.length} targets`);
    assert.ok(s.aa.length >= 1 && s.bonus > 0);
    for (const t of ts) {
      assert.equal(t.site, s.id);
      assert.equal(t.team, s.team);
      assert.ok(t.y > 5, `${s.name}: ${t.type} stands on dry land`);
      assert.ok(Math.abs(terrainHeight(t.x + 12, t.z) - t.y) < 1.5 && Math.abs(terrainHeight(t.x, t.z + 12) - t.y) < 1.5, `${s.name}: level ground`);
      assert.ok(inSite(t.x, t.z, 5));
      for (const o of ts) if (o !== t) assert.ok(Math.hypot(o.x - t.x, o.z - t.z) > 30, 'targets do not overlap');
    }
    const span = Math.max(...ts.map((t) => Math.hypot(t.x - s.x, t.z - s.z)));
    if (s.kind !== 'outpost') assert.ok(span > 120, `${s.name} is spread out (${span.toFixed(0)} m)`);
  }
  assert.ok(GROUND_TARGETS.length > 200 && GROUND_TARGETS.every((g, i) => g.id === i));
  // Both teams own the same amount of ground.
  const owned = (team: number): number => GROUND_TARGETS.filter((g) => g.team === team).length;
  assert.equal(owned(0), owned(1));
});

test('ground assault: one bomb damages several structures, each pays separately', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  const camp = SITES.find((s) => s.kind === 'camp' && s.team < 0)!;
  // Aim between the two closest structures of the camp.
  let pair: [GroundTarget, GroundTarget] | null = null, best = 1e9;
  for (const i of camp.targets) for (const j of camp.targets) {
    const p = GROUND_TARGETS[i], q = GROUND_TARGETS[j], d = Math.hypot(p.x - q.x, p.z - q.z);
    if (i < j && d < best) { best = d; pair = [p, q]; }
  }
  const [p, q] = pair!;
  bombRun(a, { ...p, x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 }); park(b);
  h.run(0.04, () => { h.input(a, { buttons: BTN_BOMB }); h.input(b); });
  h.run(1, () => { h.input(a); h.input(b); }); park(a, b); h.run(4, () => { h.input(a); h.input(b); });
  const hurt = camp.targets.filter((i) => h.room.targetState(i).hp < TARGET_KINDS[GROUND_TARGETS[i].type].hp);
  assert.ok(hurt.length >= 2, `one bomb damaged ${hurt.length} structures`);
  const dead = h.events.filter((e) => e.k === 'tdead');
  assert.equal(coins(h, a, 'target'), dead.reduce((t, e) => t + (e.k === 'tdead' ? TARGET_KINDS[GROUND_TARGETS[e.id].type].coins : 0), 0), 'every structure pays its own reward');
});

test('ground assault: destroying a whole site pays a shared bonus once, then the site is rebuilt', { timeout: 60_000 }, () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  const both = () => { h.input(a); h.input(b); };
  h.run(2.5, both);
  const post = SITES.find((s) => s.kind === 'outpost')!;
  raze(h, post, [a, b], (n) => (n === post.targets.length - 1 ? b : a));
  const site = h.events.filter((e) => e.k === 'site');
  assert.equal(site.length, 1, 'announced once');
  assert.ok(site[0].k === 'site' && site[0].id === post.id);
  const kills = (p: Player): number => h.events.filter((e) => e.k === 'tdead' && e.by === p.id).length;
  assert.equal(kills(a) + kills(b), post.targets.length);
  const ca = coins(h, a, 'complex'), cb = coins(h, b, 'complex');
  assert.ok(Math.abs(ca + cb - post.bonus) <= 1, `bonus ${post.bonus} is shared out (${ca} + ${cb})`);
  assert.equal(ca, Math.round((post.bonus * kills(a)) / post.targets.length), 'in proportion to what each pilot destroyed');
  assert.ok(h.rewards.filter((r) => r.why === 'complex').length <= 2, 'no duplicate bonus');
  // Rebuilt together after the cooldown, and not before.
  for (let i = 0; i < W.SITE_RESPAWN_MS / 1000 - 20; i++) { park(a, b); h.run(1, both); }
  assert.ok(post.targets.every((i) => !h.room.targetState(i).alive), 'still in ruins before the cooldown ends');
  for (let i = 0; i < 25; i++) { park(a, b); h.run(1, both); }
  assert.ok(post.targets.every((i) => h.room.targetState(i).alive), 'whole site rebuilt');
  // A bigger, better defended site is worth more.
  const campSite = SITES.find((s) => s.kind === 'camp')!;
  assert.ok(campSite.bonus > post.bonus * 1.5);
});

test('ground assault: no rewards from your own team\'s sites, in practice, or after the match', () => {
  const h = harness('tdm');
  const a = h.join('A'), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  const own = SITES.find((s) => s.team === a.team)!;
  for (const id of own.targets.slice(0, 4)) {
    bombRun(a, GROUND_TARGETS[id]); a.bombs = 3; a.bombCd = 0; park(b);
    h.run(0.04, () => { h.input(a, { buttons: BTN_BOMB }); h.input(b); });
    h.run(1, () => { h.input(a); h.input(b); }); park(a, b); h.run(4, () => { h.input(a); h.input(b); });
  }
  assert.ok(own.targets.every((i) => h.room.targetState(i).hp === TARGET_KINDS[GROUND_TARGETS[i].type].hp), 'own site untouched');
  assert.equal(coins(h, a), 0);
  const pr = harness('practice', 1);
  const solo = pr.join('Solo');
  pr.run(2.5, () => pr.input(solo));
  const post = SITES.find((s) => s.kind === 'outpost')!;
  raze(pr, post, [solo], () => solo);
  assert.ok(pr.events.some((e) => e.k === 'site'), 'the site still falls in practice');
  assert.equal(pr.rewards.length, 0, 'but practice pays nothing');
});

test('anti-aircraft guns: a site fires one stream however many guns it has', () => {
  const flak = (site: Site): number => {
    const h = harness('ffa');
    const a = h.join('A'), b = h.join('B');
    h.run(2.5, () => { h.input(a); h.input(b); });
    h.events.length = 0;
    for (let i = 0; i < 12 * 30; i++) {
      a.state.pos.set(site.x, site.y + 400, site.z); a.state.vel.set(0, 0, -150); a.state.quat.identity(); a.state.ang.set(0, 0, 0);
      a.protectUntil = 0; a.hp = a.def.hp; park(b); b.state.pos.x = 4500; b.state.pos.z = 4500;
      h.input(a); h.input(b); h.room.tick();
    }
    return h.events.filter((e) => e.k === 'flak').length;
  };
  const camp = SITES.find((s) => s.kind === 'camp' && s.team < 0)!, post = SITES.find((s) => s.kind === 'outpost')!;
  assert.equal(camp.aa.length, 3);
  const shots = flak(camp);
  assert.ok(shots >= 15 && shots <= 12 / W.AA_INTERVAL + 2, `three guns, one stream (${shots} bursts in 12 s)`);
  assert.ok(Math.abs(shots - flak(post)) <= 3, 'the same rate as a single-gun outpost');
});

/** A fires for `secs` with its nose `off` radians to the right of `dir`; returns the damage B took and the rounds A used. */
function burst(setup: (a: Player, b: Player) => Vector3, off: number, buttons: number, secs = 0.25): { dmg: number; used: number } {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  const dir = setup(a, b).clone().normalize().applyAxisAngle(new Vector3(0, 1, 0), -off);
  a.state.quat.setFromUnitVectors(new Vector3(0, 0, -1), dir);
  a.state.vel.copy(dir).multiplyScalar(150); a.state.ang.set(0, 0, 0);
  a.protectUntil = b.protectUntil = 0;
  const hp = b.hp, ammo = a.ammo;
  h.run(secs, () => { h.input(a, { buttons }); h.input(b); });
  h.run(1.3, () => { h.input(a); h.input(b); });
  return { dmg: hp - b.hp, used: ammo - a.ammo };
}

test('aim assist: rounds fired inside the lead box hit; outside it, normal ballistics apply', () => {
  const FIRE = BTN_FIRE, ASSIST = BTN_FIRE | BTN_ASSIST;
  // Target 400 m dead ahead, flying the same way: the lead point is the target itself.
  const ahead = (dist: number) => (a: Player, b: Player): Vector3 => {
    a.state.pos.set(0, 2000, 3000); b.state.pos.set(0, 2000, 3000 - dist);
    b.state.quat.identity(); b.state.vel.set(0, 0, -150); b.state.ang.set(0, 0, 0);
    return new Vector3(0, 0, -1);
  };
  const half = W.assistHalf(400);
  assert.ok(half >= 0.05 && half <= 0.15, 'the box is forgiving but bounded');
  const plain = burst(ahead(400), half * 0.6, FIRE), helped = burst(ahead(400), half * 0.6, ASSIST);
  assert.equal(plain.dmg, 0, 'a near miss without assist stays a miss');
  assert.ok(helped.dmg > 0, `the same aim with assist hits (${helped.dmg})`);
  assert.equal(helped.used, plain.used, 'assist costs the same ammunition at the same rate of fire');
  assert.ok(helped.dmg <= helped.used * aircraftDef(0).gun.damage + 1e-6, 'and never more damage than the rounds fired');
  assert.equal(burst(ahead(400), half * 1.6, ASSIST).dmg, 0, 'outside the box nothing is corrected');
  assert.ok(burst(ahead(400), 0, FIRE).dmg > 0, 'accurate fire needs no assist');
  assert.equal(burst(ahead(W.ASSIST_RANGE + 120), 0.03, ASSIST).dmg, 0, 'no assist beyond its range');

  // Crossing target: the box sits at the lead point, not on the aircraft.
  const crossing = (a: Player, b: Player): Vector3 => {
    a.state.pos.set(0, 2000, 3000); b.state.pos.set(0, 2000, 2600);
    b.state.quat.setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2); b.state.vel.set(150, 0, 0); b.state.ang.set(0, 0, 0);
    const rel = new Vector3(150, 0, 150), r = new Vector3(0, 0, -400);
    const t = W.leadTime(r.x, r.y, r.z, rel.x, rel.y, rel.z, W.BULLET_SPEED);
    assert.ok(t > 0.3 && t < 0.6);
    return r.addScaledVector(rel, t);
  };
  assert.ok(burst(crossing, 0.02, ASSIST).dmg > 0, 'aiming at the predicted point hits a crossing target');
  const atAircraft = (a: Player, b: Player): Vector3 => { crossing(a, b); return new Vector3(0, 0, -1); };
  assert.equal(burst(atAircraft, 0, ASSIST).dmg, 0, 'aiming at the aircraft itself, outside the box, does not');
});

test('aim assist: blocked by terrain, never helps against team-mates or protected aircraft', () => {
  const ASSIST = BTN_FIRE | BTN_ASSIST;
  // Either side of the central mountain, 660 m apart, level with each other.
  const hill = (a: Player, b: Player): Vector3 => {
    a.state.pos.set(0, 600, 330); b.state.pos.set(0, 600, -330);
    b.state.quat.identity(); b.state.vel.set(0, 0, -150); b.state.ang.set(0, 0, 0);
    assert.ok(terrainHeight(0, 0) > 700);
    return new Vector3(0, 0, -1);
  };
  assert.equal(burst(hill, 0.02, ASSIST, 0.1).dmg, 0, 'no assisted fire through a mountain');
  const h = harness('tdm');
  const a = h.join('A'), b = h.join('B'), c = h.join('C');
  h.run(2.5, () => { h.input(a); h.input(b); h.input(c); });
  const mate = a.team === c.team ? c : b;
  assert.equal(mate.team, a.team);
  lineUp(a, mate, 400);
  a.state.quat.setFromAxisAngle(new Vector3(0, 1, 0), -0.03);
  const hp = mate.hp;
  h.run(0.3, () => { h.input(a, { buttons: ASSIST }); h.input(b); h.input(c); });
  h.run(1, () => { h.input(a); h.input(b); h.input(c); });
  assert.equal(mate.hp, hp, 'team-mates are never assisted targets');
});

/** `a` shoots `v` down from behind while everyone else is parked far away; then everyone flies on until `v` is back. */
function down(h: ReturnType<typeof harness>, a: Player, v: Player, all: Player[], victimFlies = true): void {
  const rest = all.filter((p) => p !== a && p !== v);
  const far = (): void => { rest.forEach((p, i) => { p.state.pos.set(-3000 - i * 400, 2400, -3000); p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0); }); };
  const each = (o: Partial<InputPacket> = {}) => (): void => { far(); for (const p of all) h.input(p, p === a ? o : p === v && !victimFlies ? {} : { roll: 0.1 }); };
  for (let i = 0; i < 90; i++) { park(a, v); a.state.pos.x = 3000; each()(); h.room.tick(); }
  lineUp(a, v, 250);
  h.run(3, () => { each({ buttons: BTN_FIRE })(); v.state.quat.identity(); v.state.ang.set(0, 0, 0); });
  assert.ok(!v.alive, 'victim shot down');
  for (let i = 0; i < 150; i++) { park(a, v); a.state.pos.x = 3000; each()(); h.room.tick(); }
}
const streaks = (h: ReturnType<typeof harness>, p: Player): number[] => h.events.filter((e) => e.k === 'streak' && e.id === p.id).map((e) => (e as { n: number }).n);

test('kill streaks: counted per life, announced, each tier paid once, reset by death', () => {
  assert.deepEqual(W.STREAKS.map((t) => t.name), ['Double Kill', 'Triple Kill', 'Rampage', 'Ace']);
  assert.ok(W.STREAKS.every((t, i) => i === 0 || (t.n > W.STREAKS[i - 1].n && t.coins > W.STREAKS[i - 1].coins)));
  assert.equal(W.streakTier(4), null); assert.equal(W.streakRank(4)?.name, 'Triple Kill'); assert.equal(W.streakRank(1), null);
  const h = harness('ffa');
  const all = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((n) => h.join(n)), [a, b, c, d, e, f, g, x] = all;
  h.run(2.5, () => all.forEach((p) => h.input(p)));
  for (const v of [b, c, d, e, f, g, x]) down(h, a, v, all);
  assert.deepEqual(streaks(h, a), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(a.streak, 7);
  assert.deepEqual(h.rewards.filter((r) => r.pid === a.id && r.why === 'streak' && r.n > 0).map((r) => r.n), W.STREAKS.map((t) => t.coins), 'one bonus per tier');
  // A dies: the streak is gone, and a new life can earn the first tier again.
  down(h, b, a, all);
  assert.equal(a.streak, 0); assert.equal(b.streak, 1);
  down(h, a, c, all); down(h, a, d, all);
  assert.equal(a.streak, 2);
  assert.deepEqual(streaks(h, a).slice(-2), [1, 2]);
  assert.equal(h.rewards.filter((r) => r.pid === a.id && r.why === 'streak' && r.n === W.STREAKS[0].coins).length, 2);
});

test('kill streaks: idle or farmed victims never build one; practice pays nothing; a match ending clears it', () => {
  const h = harness('ffa');
  const all = ['A', 'B'].map((n) => h.join(n)), [a, b] = all;
  h.run(2.5, () => all.forEach((p) => h.input(p)));
  down(h, a, b, all, false);
  assert.equal(a.streak, 0, 'a victim who never touched the controls does not count');
  for (let i = 0; i < 6; i++) down(h, a, b, all);
  assert.equal(a.streak, W.COIN_REPEAT_AFTER - 1, 'the same victim stops counting once it is being farmed');
  assert.equal(coins(h, a, 'streak'), W.STREAKS[0].coins + W.STREAKS[1].coins, 'bounded bonus from one victim');
  a.kills = SCORE_LIMIT.ffa - 1; a.ammo = 300; a.reloadLeft = 0;
  lineUp(a, b, 250);
  h.run(3, () => { h.input(a, { buttons: BTN_FIRE }); h.input(b, { roll: 0.1 }); b.state.quat.identity(); b.state.ang.set(0, 0, 0); });
  assert.equal(h.room.phase, 'ended');
  assert.equal(a.streak, 0, 'cleared when the match ends');

  const pr = harness('practice', 3);
  const me = pr.join('Me');
  pr.run(3, () => pr.input(me));
  const drones = [...pr.room.players.values()].filter((p) => p.drone);
  for (const dr of drones.slice(0, 2)) {
    lineUp(me, dr, 250);
    pr.run(3, () => { pr.input(me, { buttons: BTN_FIRE }); dr.state.quat.identity(); dr.state.ang.set(0, 0, 0); me.hp = me.def.hp; });
    assert.ok(dr.deaths >= 1);
  }
  assert.ok(me.streak >= 2, 'streaks are shown in practice');
  assert.equal(pr.rewards.length, 0, 'but pay nothing');
});
