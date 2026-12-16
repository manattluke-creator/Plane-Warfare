import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { AIRCRAFT, aircraftDef } from '../src/shared/aircraft.ts';
import { createFlightState, stepFlight, type FlightInput } from '../src/shared/flight.ts';
import { AIRFIELDS, MAP_HALF, spawnPoints, terrainHeight } from '../src/shared/map.ts';
import {
  BTN_FIRE, BTN_MISSILE, NO_TARGET, decodeInput, decodeSnapshot, encodeInput, quantizeInput, sanitizeName,
  type GameEvent, type GameMode, type InputPacket, type Snapshot,
} from '../src/shared/protocol.ts';
import { DT, GameRoom, MAX_PLAYERS, RECONNECT_MS, RESULTS_MS, SCORE_LIMIT, type Player } from '../src/shared/room.ts';

function harness(mode: GameMode, drones?: number) {
  const events: GameEvent[] = [];
  const snaps = new Map<number, Snapshot>();
  const room = new GameRoom({ code: 'TEST1', name: 'Test', mode, isPublic: true, drones }, (pid, msg) => {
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
  return { room, events, snaps, input, run, join, match: () => lastMatch };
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
  assert.deepEqual(back, quantizeInput({ ...pkt }));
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
  for (const def of AIRCRAFT) {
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
  for (const def of AIRCRAFT) {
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
  const def = AIRCRAFT[0];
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
  h.run(RESULTS_MS / 1000 + 2, both());
  assert.equal(h.room.phase, 'playing');
  assert.deepEqual([a.kills, a.score, b.deaths], [0, 0, 0]);
  assert.ok(a.alive && b.alive);
});

test('practice: drones fly for two minutes without crashing and are labelled as drones', () => {
  const h = harness('practice', 5);
  const me = h.join('Me');
  h.run(120, () => h.input(me, { throttle: 0.2 }));
  const drones = [...h.room.players.values()].filter((p) => p.drone);
  assert.equal(drones.length, 5);
  assert.ok(drones.every((d) => d.name.startsWith('Drone')));
  const crashes = h.events.filter((e) => e.k === 'kill' && e.w !== 'gun' && e.victim !== me.id);
  assert.equal(crashes.length, 0, `drones crashed: ${JSON.stringify(crashes)}`);
  assert.equal(h.room.phase, 'playing');
});
