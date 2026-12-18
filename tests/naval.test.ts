// Naval Warfare: the three warships, where they may sail, what their weapons do, what sinks them and what that pays.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { AIRCRAFT, CLASSES, PLANES, SHIPS, SHIP_UPGRADES, UPGRADE_CATS, ownsAircraft, upgradeFits, upgradedDef } from '../src/shared/aircraft.ts';
import { createFlightState } from '../src/shared/flight.ts';
import { BATTLE_MAPS, MAP, MAP_HALF, hasSea, terrainHeight, useMap } from '../src/shared/map.ts';
import {
  BTN_BOMB, BTN_BRAKE, BTN_FIRE, BTN_MISSILE, NO_TARGET, PROTOCOL_VERSION, decodeInput, encodeInput,
  type GameEvent, type GameMode, type InputPacket, type RewardReason,
} from '../src/shared/protocol.ts';
import { DT, GameRoom, type Player } from '../src/shared/room.ts';
import * as N from '../src/shared/ship.ts';
import * as W from '../src/shared/weapons.ts';
import { UPDATES } from '../src/client/updates.ts';

const UP = new Vector3(0, 1, 0);
const [BOAT, DESTROYER, BATTLESHIP] = SHIPS;
const FIGHTER = PLANES.find((a) => a.cls === 'fighter')!, ATTACK = PLANES.find((a) => a.cls === 'attack')!;

interface Sea {
  room: GameRoom; events: GameEvent[]; rewards: { pid: number; n: number; why: RewardReason }[]; notes: Map<number, number>;
  join(name: string, aircraft: number, group?: number): Player;
  input(p: Player, o?: Partial<InputPacket>): void;
  run(seconds: number, each?: () => void): void;
}

/** A room on a map with a sea, and the messages it sends. `notes` holds, per player, why a warship was refused. */
function sea(mode: GameMode, o: { bots?: boolean; map?: number; drones?: number; calm?: boolean } = {}): Sea {
  const events: GameEvent[] = [], rewards: Sea['rewards'] = [], notes = new Map<number, number>();
  let first = -1;
  const room = new GameRoom({ code: 'NAVAL', name: 'Sea', mode, isPublic: true, bots: o.bots ?? false, map: o.map ?? 0, drones: o.drones ?? 0, calm: o.calm ?? true, onReward: (pid, n, why) => rewards.push({ pid, n, why }) }, (pid, msg) => {
    if (typeof msg !== 'string') return;
    const m = JSON.parse(msg);
    if (m.t === 'ev' && pid === first) events.push(...m.e);
    if (m.t === 'loadout') notes.set(pid, m.no ?? 0);
  });
  const seq = new Map<number, number>();
  const input = (p: Player, i: Partial<InputPacket> = {}): void => {
    const n = (seq.get(p.id) ?? 0) + 1; seq.set(p.id, n);
    room.receiveInput(p.id, new DataView(encodeInput({ seq: n, viewTime: room.time, pitch: 0, yaw: 0, roll: 0, throttle: 0, buttons: 0, target: NO_TARGET, ...i })));
  };
  const join = (name: string, aircraft: number, group = 0): Player => { const p = room.addPlayer(name, aircraft, false, group)!; assert.ok(p, 'room has space'); if (first < 0) first = p.id; return p; };
  const run = (seconds: number, each?: () => void): void => { for (let i = 0; i < Math.round(seconds / DT); i++) { each?.(); room.tick(); } };
  return { room, events, rewards, notes, join, input, run };
}

/** Two people on opposite sides of a Team Deathmatch, both launched and past their spawn protection. */
function duel(a: number, b: number): Sea & { A: Player; B: Player } {
  const s = sea('tdm');
  const A = s.join('Able', a), B = s.join('Baker', b);
  s.run(6, () => { s.input(A, { yaw: 0.2 }); s.input(B, { yaw: 0.2 }); });
  assert.ok(A.alive && B.alive && A.team !== B.team && s.room.phase === 'playing', 'both are in the match, on opposite sides');
  A.protectUntil = 0; B.protectUntil = 0;
  return { ...s, A, B };
}

/** Puts `p` somewhere, heading `h`, at `speed` (the test's own hand: no client can do this). */
function place(p: Player, x: number, y: number, z: number, h = 0, speed = 0): void {
  p.state.pos.set(x, y, z); p.state.quat.setFromAxisAngle(UP, h);
  p.state.vel.set(-Math.sin(h), 0, -Math.cos(h)).multiplyScalar(speed); p.state.ang.set(0, 0, 0);
  p.histTick.fill(-1);
}

/** Where to lay a ship's mounts to hit `t` with something travelling at `speed` (0 = point straight at it). */
function lay(p: Player, t: Player, speed = 0): { aimYaw: number; aimPitch: number } {
  const rel = t.state.pos.clone().sub(p.state.pos);
  if (speed) rel.addScaledVector(t.state.vel, rel.length() / speed);
  return { aimYaw: Math.atan2(-rel.x, -rel.z), aimPitch: Math.atan2(rel.y - p.def.gun.mounts[0][1], Math.hypot(rel.x, rel.z)) };
}

/** A stretch of open sea west of the middle of the Archipelago. */
const OPEN = { x: -1500, z: 1350 };

test('warships: three classes with far more hull and firepower than any aircraft, the Patrol Boat free', () => {
  assert.deepEqual(SHIPS.map((s) => [s.name, s.hp, s.missiles]), [['Patrol Boat', 500, 15], ['Destroyer', 1200, 30], ['Battleship', 2500, 40]]);
  assert.ok(SHIPS.every((s) => s.cls === 'naval') && PLANES.every((a) => a.cls !== 'naval' && !a.ship));
  assert.equal(PLANES.length + SHIPS.length, AIRCRAFT.length);
  assert.ok(CLASSES.some((c) => c.id === 'naval' && c.plural === 'Naval'), 'the Hangar has a Naval section');
  // Fast, medium, slow; light, heavy, very heavy.
  assert.ok(BOAT.maxSpeed > DESTROYER.maxSpeed && DESTROYER.maxSpeed > BATTLESHIP.maxSpeed);
  assert.ok(BOAT.ship!.armor > DESTROYER.ship!.armor && DESTROYER.ship!.armor > BATTLESHIP.ship!.armor);
  assert.ok(BOAT.ship!.turn > DESTROYER.ship!.turn && DESTROYER.ship!.turn > BATTLESHIP.ship!.turn);
  const hp = Math.max(...PLANES.map((a) => a.hp)), speed = Math.min(...PLANES.map((a) => a.maxSpeed)), dps = (a: (typeof AIRCRAFT)[number]): number => a.gun.damage * a.gun.rpm;
  for (const s of SHIPS) {
    assert.ok(s.hp > hp * 1.5 && s.missiles >= 15 && s.gun.ammo >= 500, `${s.name}: tougher and better stocked than any aircraft`);
    assert.ok(s.maxSpeed < speed / 2, `${s.name} cannot run from an aircraft`);
    assert.ok(s.ship!.salvo >= 1, `${s.name}: a pause between missile launches`);
  }
  // The Destroyer is the anti-aircraft ship, the Battleship has the heaviest guns.
  assert.ok(dps(DESTROYER) > dps(BOAT) * 1.5 && DESTROYER.ship!.shell.damage < BATTLESHIP.ship!.shell.damage);
  // Progression: the first is free for everyone, the others are bought and ranked like aircraft.
  assert.ok(ownsAircraft(BOAT, []) && !ownsAircraft(DESTROYER, []) && !ownsAircraft(BATTLESHIP, []));
  assert.ok(ownsAircraft(DESTROYER, ['destroyer']));
  assert.ok(DESTROYER.price > 0 && BATTLESHIP.price > DESTROYER.price && BATTLESHIP.rank > DESTROYER.rank && DESTROYER.rank > 0);
});

test('ship upgrades: six categories, each one does something, and the rest are refused for a ship', () => {
  assert.deepEqual([...SHIP_UPGRADES], ['armor', 'missiles', 'reload', 'guns', 'speed', 'gunLock']);
  for (const s of SHIPS) {
    UPGRADE_CATS.forEach((cat, i) => assert.equal(upgradeFits(s, i), SHIP_UPGRADES.includes(cat), `${s.name}: ${cat}`));
    for (const cat of SHIP_UPGRADES) {
      const lv = UPGRADE_CATS.map((c) => (c === cat ? 5 : 0)), u = upgradedDef(s, lv);
      const changed = u.hp !== s.hp || u.missiles !== s.missiles || u.missileReload !== s.missileReload || u.gun.damage !== s.gun.damage || u.maxSpeed !== s.maxSpeed || u.ship!.lockRange !== s.ship!.lockRange;
      assert.ok(changed, `${s.name}: ${cat} changes the ship`);
    }
    const full = upgradedDef(s, UPGRADE_CATS.map(() => 5));
    assert.ok(full.hp > s.hp && full.hp <= s.hp * 1.3 && full.maxSpeed <= s.maxSpeed * 1.2 && full.gun.damage <= s.gun.damage * 1.25, `${s.name}: upgrades stay modest`);
    assert.ok(full.missiles > s.missiles && full.missileReload < s.missileReload && full.ship!.shell.damage > s.ship!.shell.damage && full.ship!.lockRange > s.ship!.lockRange);
    assert.equal(s.ship!.armor, upgradedDef(s, UPGRADE_CATS.map(() => 0)).ship!.armor, 'a ship with no upgrades is the standard ship');
  }
  for (const a of PLANES) UPGRADE_CATS.forEach((_c, i) => assert.ok(upgradeFits(a, i), 'every upgrade still fits every aircraft'));
});

test('naval bases: one a side on the two island maps, with deep water at every berth; none on the land maps', () => {
  for (let m = 0; m < BATTLE_MAPS; m++) {
    useMap(m);
    assert.equal(MAP.naval.length > 0, hasSea(m));
    if (!hasSea(m)) { assert.equal(N.navalBase(0), null); continue; }
    assert.deepEqual(MAP.naval.map((b) => b.team), [0, 1]);
    const [w, e] = MAP.naval;
    assert.ok(w.x < 0 && e.x > 0 && Math.abs(w.x + e.x) < 1 && Math.abs(w.z + e.z) < 1, 'the two bases mirror each other, west and east');
    assert.notEqual(w.name, e.name);
    const at = { x: 0, z: 0 };
    for (const b of MAP.naval) for (let i = 0; i < 4; i++) {
      N.berth(b, i, at);
      assert.ok(terrainHeight(at.x, at.z) < -N.SHIP_DRAFT * 3 && !N.aground(at.x, at.z), `map ${m}, ${b.name}, berth ${i}: deep water`);
      assert.equal(N.navalAt(at.x, at.z), b, 'a berth is inside its own base\'s ring of buoys');
    }
    assert.equal(N.navalAt(0, 0), null);
  }
  assert.deepEqual([0, 1, 2, 3].map(hasSea), [true, false, false, true]);
  assert.ok(N.shipMode('tdm') && N.shipMode('gw') && N.shipMode('practice') && !N.shipMode('ffa') && !N.shipMode('xmas'));
  useMap(0);
});

test('a ship is bound to the sea: whatever the helm does, she never goes aground or leaves the map, and she cannot turn like an aircraft', () => {
  useMap(0);
  let seed = 11;
  const rnd = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const at = { x: 0, z: 0 };
  for (const def of SHIPS) {
    const s = createFlightState();
    N.berth(MAP.naval[0], 0, at);
    s.pos.set(at.x, 0, at.z); s.quat.setFromAxisAngle(UP, MAP.naval[0].dir);
    const inp = { pitch: 0, yaw: 0, roll: 0, throttle: 1, brake: false };
    let top = 0, moved = 0, turn = 0, h = N.headingOf(s.quat);
    for (let i = 0; i < 30 * 900; i++) {
      if (i % 240 === 0) { inp.yaw = rnd() * 2 - 1; inp.brake = rnd() < 0.12; }
      const x = s.pos.x, z = s.pos.z;
      N.stepShip(s, inp, def, DT);
      moved += Math.hypot(s.pos.x - x, s.pos.z - z);
      const h1 = N.headingOf(s.quat); let d = h1 - h; d = Math.atan2(Math.sin(d), Math.cos(d)); turn = Math.max(turn, Math.abs(d) / DT); h = h1;
      top = Math.max(top, s.vel.length());
      assert.ok(!N.aground(s.pos.x, s.pos.z), `${def.name} aground at ${s.pos.x.toFixed(0)}, ${s.pos.z.toFixed(0)}`);
      assert.ok(Math.abs(s.pos.x) < MAP_HALF && Math.abs(s.pos.z) < MAP_HALF, `${def.name} left the map`);
      assert.ok(Math.abs(s.pos.y) < 0.01 && Math.abs(s.vel.y) < 0.01, 'a ship stays on the surface');
    }
    assert.ok(top <= def.maxSpeed * 1.001 && top > def.maxSpeed * 0.9, `${def.name} reaches her top speed and no more (${top.toFixed(1)})`);
    assert.ok(moved > 3000, `${def.name} got under way`);
    assert.ok(turn <= def.ship!.turn * 1.01, `${def.name} turns no faster than her rudder allows`);
    assert.ok(def.ship!.turn < Math.min(...PLANES.map((a) => a.pitchRate)) * 0.7, 'no ship turns like an aircraft');
    // Astern is slow, and stopping the engines stops the ship.
    const b = createFlightState(); b.pos.set(OPEN.x, 0, OPEN.z);
    for (let i = 0; i < 30 * 20; i++) N.stepShip(b, { pitch: 0, yaw: 0, roll: 0, throttle: 1, brake: true }, def, DT);
    assert.ok(b.vel.length() <= def.maxSpeed * N.SHIP_ASTERN * 1.01 && b.vel.length() > 1 && b.pos.z > OPEN.z, `${def.name} goes astern slowly`);
    for (let i = 0; i < 30 * 90; i++) N.stepShip(b, { pitch: 0, yaw: 0, roll: 0, throttle: 0, brake: false }, def, DT);
    assert.ok(b.vel.length() < 0.5, `${def.name} stops with her engines`);
  }
});

test('deployment: a ship is launched from her own side\'s naval base; each side may have two at sea, and there are none without a sea', () => {
  const s = sea('tdm');
  // A party of three, joined turn about with two others so that the sides stay level.
  const crew = [s.join('West0', SHIPS[0].id, 7)];
  const other = s.join('East', DESTROYER.id);
  crew.push(s.join('West1', SHIPS[1].id, 7));
  const fifth = s.join('East2', 0);
  crew.push(s.join('West2', SHIPS[2].id, 7));
  s.run(6, () => [...crew, other, fifth].forEach((p) => s.input(p)));
  assert.ok(crew.every((p) => p.team === crew[0].team) && other.team !== crew[0].team, 'a party of three on one side');
  const ships = crew.filter((p) => p.def.ship), flying = crew.filter((p) => !p.def.ship);
  assert.equal(ships.length, N.SHIP_LIMIT);
  assert.equal(flying.length, 1);
  assert.equal(flying[0].aircraft, 0, 'the third is given the standard fighter for that life');
  assert.equal(s.notes.get(flying[0].id), 2, 'and is told the limit was reached');
  assert.ok(flying[0].state.pos.y > 100 && flying[0].state.vel.length() > 50, 'and is flying it');
  for (const p of [...ships, other]) {
    const b = MAP.naval.find((n) => n.team === p.team)!;
    assert.equal(s.notes.get(p.id), 0);
    assert.equal(N.navalAt(p.state.pos.x, p.state.pos.z), b, `${p.name} is at ${b.name}`);
    assert.ok(p.state.pos.y === 0 && p.state.vel.length() < 1 && !N.aground(p.state.pos.x, p.state.pos.z), `${p.name} lies afloat at her berth`);
    assert.ok(p.hp === p.def.hp && p.missiles === p.def.missiles && p.bombs === p.def.bombs && p.flares === 0);
  }
  assert.ok(Math.hypot(ships[0].state.pos.x - ships[1].state.pos.x, ships[0].state.pos.z - ships[1].state.pos.z) > 60, 'two ships never share a berth');
  assert.ok(other.state.pos.x > 0 && ships[0].state.pos.x < 0 === (ships[0].team === 0), 'each side at its own base');

  // Free-for-All, the land maps: the ship is refused, never the pilot.
  for (const [mode, map] of [['ffa', 0], ['tdm', 1], ['gw', 2]] as const) {
    const r = sea(mode, { map });
    const p = r.join('Sailor', BATTLESHIP.id);
    r.run(4, () => r.input(p));
    assert.ok(p.alive && !p.def.ship && p.aircraft === 0, `${mode} on map ${map}: flying instead`);
    assert.equal(r.notes.get(p.id), 1);
  }
  for (const mode of ['gw', 'practice'] as const) {
    const r = sea(mode, { map: 3 });
    const p = r.join('Sailor', BOAT.id);
    r.run(4, () => r.input(p));
    assert.ok(p.alive && p.def === BOAT || p.def.key === 'patrolboat', `${mode}: at sea on the Pacific`);
    assert.equal(r.notes.get(p.id), 0);
  }
});

test('the helm and the weapons are separate: the wire carries the aim, the server clamps it, and guns fire where they point', () => {
  assert.equal(PROTOCOL_VERSION, 11);
  const back = decodeInput(new DataView(encodeInput({ seq: 1, viewTime: 5, pitch: 0, yaw: 0.5, roll: 0, throttle: 1, buttons: BTN_BRAKE, target: NO_TARGET, aimYaw: -2.5, aimPitch: 0.7 })))!;
  assert.ok(Math.abs(back.aimYaw! + 2.5) < 1e-3 && Math.abs(back.aimPitch! - 0.7) < 1e-3);

  const d = duel(DESTROYER.id, FIGHTER.id);
  const { A, B } = d;
  d.run(3, () => d.input(A));
  const h0 = N.headingOf(A.state.quat);
  d.run(1, () => d.input(A, { aimYaw: 1, aimPitch: 9 }));
  assert.ok(Math.abs(A.aimYaw - 1) < 1e-3 && A.aimPitch <= N.AIM_MAX + 1e-6, 'elevation is limited by the server');
  d.run(0.2, () => d.input(A, { aimYaw: 1, aimPitch: -9 }));
  assert.ok(A.aimPitch >= N.AIM_MIN - 1e-6);
  assert.ok(Math.abs(N.headingOf(A.state.quat) - h0) < 1e-3 && A.state.vel.length() < 0.5, 'training the weapons does not move the ship');

  // The aircraft crosses the beam at 500 m; the battery is laid on it, the hull points elsewhere.
  place(A, OPEN.x, 0, OPEN.z, 0);
  let hits = 0, hurt = 0;
  const ammo = A.ammo;
  for (let i = 0; i < 30 * 6; i++) {
    if (i % 45 === 0) { place(B, OPEN.x + 500, 220, OPEN.z + 300, 0, 110); B.hp = B.def.hp; }
    const hp = B.hp;
    d.input(A, { ...lay(A, B, W.BULLET_SPEED), buttons: BTN_FIRE }); d.input(B, { throttle: 0.8 });
    d.room.tick();
    if (B.hp < hp) { hits++; hurt += hp - B.hp; }
  }
  assert.ok(hits > 8, `the anti-aircraft battery hits a crossing aircraft (${hits} hits)`);
  assert.ok(A.ammo < ammo && A.ammo > DESTROYER.gun.ammo * 0.7, 'a deep magazine, and it is used');
  assert.ok(Math.abs(N.headingOf(A.state.quat)) < 1e-6, 'the hull never turned');
  assert.ok(hurt / hits >= DESTROYER.gun.damage * 0.99, 'a fighter takes the full weight of the flak');
});

test('attack aircraft are armoured against a ship\'s flak; fighters are not', () => {
  const per = (target: number): number => {
    const d = duel(DESTROYER.id, target), { A, B } = d;
    place(A, OPEN.x, 0, OPEN.z, 0);
    let hits = 0, hurt = 0;
    for (let i = 0; i < 30 * 8; i++) {
      if (i % 45 === 0) { place(B, OPEN.x + 450, 200, OPEN.z + 300, 0, 100); B.hp = B.def.hp; }
      const hp = B.hp;
      d.input(A, { ...lay(A, B, W.BULLET_SPEED), buttons: BTN_FIRE }); d.input(B, { throttle: 0.8 });
      d.room.tick();
      // One round at a time: two landing in the same tick would look like one heavier hit.
      if (B.hp < hp && hp - B.hp < DESTROYER.gun.damage * 1.5) { hits++; hurt += hp - B.hp; }
    }
    assert.ok(hits > 3);
    return hurt / hits;
  };
  const fighter = per(FIGHTER.id), attack = per(ATTACK.id);
  assert.ok(Math.abs(attack / fighter - (ATTACK.aaTaken ?? 1)) < 0.02, `flak on an attack aircraft is cut to ${ATTACK.aaTaken} (${(attack / fighter).toFixed(2)})`);
});

test('ship missiles: lock onto an aircraft where the mounts point, launch with a pause between, and reload', () => {
  const d = duel(DESTROYER.id, FIGHTER.id), { A, B } = d;
  place(A, OPEN.x, 0, OPEN.z, 0);
  const launches = (): number => d.events.filter((e) => e.k === 'launch' && e.id === A.id).length;
  // The hull points north; the aircraft orbits to the east, so the lock can only come from the aim.
  const orbit = (): void => { if (d.room.tickN % 60 === 0) { place(B, OPEN.x + 900, 400, OPEN.z + 200, 0, 100); B.hp = B.def.hp; } };
  d.run(1.5, () => { orbit(); d.input(A, { aimYaw: Math.PI / 2 + 1.2, aimPitch: 0.3 }); d.input(B, { throttle: 0.8 }); });
  assert.notEqual(A.lockId, B.id, 'no lock while the weapons point away');
  d.run(2.5, () => { orbit(); d.input(A, lay(A, B)); d.input(B, { throttle: 0.8 }); });
  assert.equal(A.lockId, B.id);
  assert.ok(A.lockTime >= W.LOCK_TIME * B.def.lockTimeMul, 'the lock is on');
  const before = A.missiles;
  assert.equal(before, 30);
  // The button is hammered for four seconds: the whole magazine cannot go at once.
  let n = 0;
  d.run(4, () => { orbit(); d.input(A, { ...lay(A, B), buttons: n++ % 2 ? BTN_MISSILE : 0, target: B.id }); d.input(B, { throttle: 0.8 }); });
  const fired = launches();
  assert.ok(fired >= 2 && fired <= Math.ceil(4 / DESTROYER.ship!.salvo) + 1 && fired <= DESTROYER.pylons.length + 1, `${fired} launched in four seconds`);
  assert.equal(A.missiles, before - fired);
  assert.ok(d.events.some((e) => e.k === 'hit' && e.a === A.id && e.v === B.id) || d.events.some((e) => e.k === 'kill' && e.victim === B.id), 'and they home on the aircraft');
  // Out of range of the launchers: no lock at all.
  place(B, OPEN.x + DESTROYER.ship!.lockRange * 1.3, 500, OPEN.z, 0, 0);
  d.run(2, () => { place(B, OPEN.x + DESTROYER.ship!.lockRange * 1.3, 500, OPEN.z, 0, 0); B.hp = B.def.hp; d.input(A, lay(A, B)); d.input(B); });
  assert.notEqual(A.lockId, B.id, 'nothing locks beyond the ship\'s targeting range');
});

test('naval cannon: shells sink ships and wreck shore targets, with a pause between rounds, and armour does not stop them', () => {
  const d = duel(BATTLESHIP.id, DESTROYER.id), { A, B } = d;
  place(A, OPEN.x, 0, OPEN.z, 0); place(B, OPEN.x, 0, OPEN.z - 700, Math.PI / 2);
  const aim = { aimYaw: 0, aimPitch: N.shellElevation(700) };
  let n = 0;
  d.run(5, () => { place(B, OPEN.x, 0, OPEN.z - 700, Math.PI / 2); d.input(A, { ...aim, buttons: n++ % 2 ? BTN_BOMB : 0 }); d.input(B, { yaw: 0.2 }); });
  const shells = d.events.filter((e) => e.k === 'bomb' && e.o === A.id);
  assert.ok(shells.length >= 2 && shells.length <= Math.ceil(5 / BATTLESHIP.ship!.shell.cd) + 1, `${shells.length} shells in five seconds`);
  assert.ok(shells.every((e) => e.k === 'bomb' && e.s === 1), 'marked as shells for the client');
  assert.equal(A.bombs, BATTLESHIP.bombs - shells.length);
  d.run(4, () => { place(B, OPEN.x, 0, OPEN.z - 700, Math.PI / 2); d.input(A, aim); d.input(B, { yaw: 0.2 }); });
  const lost = B.def.hp - B.hp;
  assert.ok(lost >= BATTLESHIP.ship!.shell.damage * 0.95, `shells strike the destroyer (${lost} of hull lost)`);
  assert.ok(lost / shells.length > BATTLESHIP.ship!.shell.damage * 0.5, 'at full weight: armour is for gun rounds');
  // Keep shelling until she goes down: a kill by shell, and the bounty for a Destroyer.
  for (let i = 0; i < 30 * 30 && B.alive; i++) { place(B, OPEN.x, 0, OPEN.z - 700, Math.PI / 2); d.input(A, { ...aim, buttons: n++ % 2 ? BTN_BOMB : 0 }); d.input(B, { yaw: 0.2 }); d.room.tick(); }
  d.run(0.5, () => { d.input(A, aim); d.input(B); });
  const kill = d.events.find((e) => e.k === 'kill' && e.victim === B.id);
  assert.ok(kill && kill.k === 'kill' && kill.killer === A.id && kill.w === 'shell', 'sunk by shellfire');
  const paid = d.rewards.filter((r) => r.pid === A.id);
  assert.deepEqual(paid.filter((r) => r.why === 'ship').map((r) => r.n), [DESTROYER.ship!.bounty], 'the bounty for a Destroyer, once');
  assert.ok(paid.some((r) => r.why === 'kill'), 'on top of the kill');
  assert.ok(SHIPS.every((s, i) => i === 0 || s.ship!.bounty > SHIPS[i - 1].ship!.bounty), 'a bigger ship pays more');
});

test('aircraft against ships: bombs are the counter, an attack aircraft\'s cannon bites, a fighter\'s gun barely scratches', () => {
  const d = duel(FIGHTER.id, BATTLESHIP.id), { A, B } = d;
  const r = d.room as unknown as { bombs: object[]; bullets: object[] };
  place(B, OPEN.x, 0, OPEN.z, 0);
  const park = (): void => { place(A, OPEN.x + 2500, 900, OPEN.z, 0, 120); place(B, OPEN.x, 0, OPEN.z, 0); };
  const strike = (make: () => void): number => { const hp = B.hp; make(); d.run(1.5, () => { park(); d.input(A, { throttle: 0.8 }); d.input(B, { yaw: 0.1 }); }); return hp - B.hp; };
  // A bomb on the deck, one alongside, and one well clear.
  const bomb = (dx: number): number => strike(() => r.bombs.push({ id: 900 + dx, owner: A.id, team: A.team, x: OPEN.x + dx, y: 30, z: OPEN.z, vx: 0, vy: -60, vz: 0, blast: 1 }));
  const deck = bomb(0), near = bomb(BATTLESHIP.ship!.beam / 2 + 14), wide = bomb(BATTLESHIP.ship!.beam / 2 + N.SHIP_BLAST + 25);
  assert.ok(Math.abs(deck - N.SHIP_BOMB_DAMAGE) < 1e-6, 'a bomb on the deck');
  assert.ok(near > 0 && near < deck, `a near miss still hurts (${near.toFixed(0)})`);
  assert.equal(wide, 0, 'a wide miss does nothing');
  assert.ok(deck > N.SHIP_BOMB_DAMAGE * 0.99 && deck > W.MISSILE_DAMAGE * 3, 'far more than a missile');
  assert.ok(BATTLESHIP.hp / deck > 10 && BOAT.hp / deck < 3, 'a Battleship takes a squadron, a Patrol Boat a pair of bombs');
  // Gun rounds into the hull: reduced by the ship's armour, and less so for an attack aircraft's cannon.
  const round = (gnd: number): number => strike(() => r.bullets.push({ owner: A.id, team: A.team, x: OPEN.x + 60, y: 6, z: OPEN.z, vx: -900, vy: 0, vz: 0, ttl: 1, dmg: 10, lag: 0, seek: 0, gnd }));
  const fighter = round(1), attack = round(ATTACK.groundGun ?? 1);
  assert.ok(Math.abs(fighter - 10 * BATTLESHIP.ship!.armor) < 1e-6, `armour stops most of a fighter's rounds (${fighter})`);
  assert.ok(Math.abs(attack / fighter - (ATTACK.groundGun ?? 1)) < 1e-6 && attack > fighter * 1.5, 'an attack aircraft\'s cannon pierces it');
  // A missile from the air: it guides on a ship and hurts, but nothing like a bomb.
  assert.ok(W.MISSILE_DAMAGE < N.SHIP_BOMB_DAMAGE / 2);
  assert.deepEqual(d.rewards.filter((x) => x.why === 'ship'), [], 'nothing is paid until she sinks');
});

test('naval resupply: a ship lying slow at her own base is repaired and re-armed; not at speed, not in action, never at the enemy\'s', () => {
  const d = duel(DESTROYER.id, DESTROYER.id), { A, B } = d;
  const own = MAP.naval.find((b) => b.team === A.team)!, theirs = MAP.naval.find((b) => b.team !== A.team)!;
  const at = { x: 0, z: 0 };
  const drain = (): void => { A.hp = 300; A.missiles = 4; A.bombs = 3; A.hurtAt = -1e9; A.shotAt = -1e9; };
  N.berth(own, 1, at); place(A, at.x, 0, at.z, own.dir); drain();
  d.run(10, () => { d.input(A); d.input(B); });
  assert.ok(A.hp > 300 + DESTROYER.hp * N.NAVAL_HULL * 8 && A.missiles > 12 && A.bombs > 20, `repaired and re-armed (${A.hp.toFixed(0)} hull, ${A.missiles} missiles, ${A.bombs} shells)`);
  d.run(60, () => { d.input(A); d.input(B); });
  assert.ok(A.hp === DESTROYER.hp && A.missiles === DESTROYER.missiles && A.bombs === DESTROYER.bombs, 'up to the ship\'s own limits and no further');
  // At the enemy's base nothing is served.
  N.berth(theirs, 1, at); place(A, at.x, 0, at.z, theirs.dir); drain();
  d.run(8, () => { place(A, at.x, 0, at.z, theirs.dir); d.input(A); d.input(B); });
  assert.ok(A.hp === 300 && A.missiles === 4, 'the enemy\'s base does not serve her');
  // Back home, but under fire: service waits.
  N.berth(own, 1, at); place(A, at.x, 0, at.z, own.dir); drain();
  d.run(3, () => { A.hurtAt = d.room.time; d.input(A); d.input(B); });
  assert.ok(A.hp === 300 && A.missiles === 4, 'no service while she is being hit');
  // And not while racing through.
  drain();
  d.run(3, () => { place(A, at.x, 0, at.z, own.dir, N.NAVAL_SPEED + 6); d.input(A); d.input(B); });
  assert.ok(A.hp === 300 && A.missiles === 4, 'no service at speed');
});

test('AI warships: one destroyer a side in team games with a sea, which stays afloat, fights, and leaves with the people', () => {
  const s = sea('tdm', { bots: true });
  const me = s.join('Me', 0);
  const fleet = (): Player[] => [...s.room.players.values()].filter((p) => p.fleet);
  s.run(8, () => s.input(me, { throttle: 0.8 }));
  assert.deepEqual(fleet().map((p) => p.team).sort(), [0, 1]);
  assert.ok(fleet().every((p) => p.def.key === 'destroyer' && p.drone && !p.bot), 'destroyers, and not counted among the AI pilots');
  const start = new Map(fleet().map((p) => [p.id, p.state.pos.clone()]));
  let fired = 0;
  for (let i = 0; i < 30 * 240; i++) {
    s.input(me, { throttle: 0.8 });
    s.room.tick();
    if (i % 30) continue;
    for (const p of fleet()) {
      if (!p.alive) continue;
      assert.ok(!N.aground(p.state.pos.x, p.state.pos.z) && Math.abs(p.state.pos.x) < MAP_HALF && Math.abs(p.state.pos.z) < MAP_HALF, `${p.name} keeps to the sea`);
      if (p.ammo < p.def.gun.ammo || p.missiles < p.def.missiles || p.bombs < p.def.bombs) fired++;
    }
  }
  assert.ok(fleet().some((p) => p.state.pos.distanceTo(start.get(p.id)!) > 300) || s.events.some((e) => e.k === 'kill' && fleet().some((p) => p.id === e.victim)), 'the ships put to sea');
  assert.ok(fired > 0, 'and use their weapons');
  const names = fleet().map((p) => p.name).sort();
  assert.deepEqual(names, ['BNS Leviathan', 'RNS Kraken']);
  s.room.removePlayer(me.id);
  s.run(2);
  assert.equal(fleet().length, 0, 'the fleet goes when the people do');

  // No AI ships in Free-for-All, on a land map, or in a room without AI.
  for (const [mode, map, bots] of [['ffa', 0, true], ['tdm', 1, true], ['tdm', 0, false]] as const) {
    const r = sea(mode, { map, bots });
    const p = r.join('P', 0);
    r.run(6, () => r.input(p, { throttle: 0.8 }));
    assert.equal([...r.room.players.values()].filter((x) => x.fleet || x.def.ship).length, 0, `${mode} map ${map} bots ${bots}`);
  }
});

test('AI pilots go for enemy ships: in a team game the fleet is attacked from the air', () => {
  const s = sea('tdm', { bots: true });
  const me = s.join('Me', 0);
  let hurt = 0;
  const last = new Map<number, number>();
  for (let i = 0; i < 30 * 480 && hurt < 60; i++) {
    s.input(me, { throttle: 0.8, pitch: 0.02 });
    s.room.tick();
    for (const p of s.room.players.values()) {
      if (!p.fleet || !p.alive) continue;
      const was = last.get(p.id) ?? p.hp;
      // Only aircraft count: the other destroyer's shells and flak are not what is being tested.
      if (p.hp < was && [...s.room.players.values()].some((o) => o.bot && o.id === p.lastHitBy)) hurt += was - p.hp;
      last.set(p.id, p.hp);
    }
  }
  assert.ok(hurt >= 60, `AI aircraft damage an enemy warship (${hurt.toFixed(0)} of hull)`);
});

test('Practice Mode: a target ship to shoot at, any ship to sail, and never a coin', () => {
  const s = sea('practice', { drones: 3, calm: false });
  const me = s.join('Me', BATTLESHIP.id);
  s.run(5, () => s.input(me));
  assert.ok(me.def.ship && me.alive);
  const target = [...s.room.players.values()].find((p) => p.fleet);
  assert.ok(target && target.def.ship && target.name === 'Target Ship');
  (s.room as unknown as { kill(v: Player, by: number, w: string): void }).kill(target, me.id, 'shell');
  s.run(1, () => s.input(me));
  assert.ok(s.events.some((e) => e.k === 'kill' && e.victim === target.id && e.killer === me.id));
  assert.deepEqual(s.rewards, [], 'Practice never pays');
});

test('the Update Log has the Naval Warfare entry', () => {
  const i = UPDATES.findIndex((x) => x.title === 'Naval Warfare'), u = UPDATES[i], text = JSON.stringify(u);
  assert.ok(u, 'listed');
  assert.ok(Number(u.version) > Number(UPDATES[i + 1].version));
  for (const word of ['Patrol Boat', 'Destroyer', 'Battleship', 'Naval Training', 'naval base', 'upgrades']) assert.ok(text.toLowerCase().includes(word.toLowerCase()), word);
});
