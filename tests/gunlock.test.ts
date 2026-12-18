/**
 * Gun Lock Assist: the lock itself (acquiring, holding, losing, resting), the limits on what it may do with the
 * aircraft, and dogfights flown through the real room, where the rounds it helps aim are ordinary unguided rounds.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { keyboardControls, type KeyCommand } from '../src/client/flyByWire.ts';
import { GUN_LOCK, groundGuard, gunLockKeys, gunLockStick, newGunLock, stepGunLock, type GunLockInput } from '../src/client/gunLock.ts';
import { PLANES, aircraftDef } from '../src/shared/aircraft.ts';
import { createFlightState, steerToward, stepFlight, type FlightInput, type FlightState } from '../src/shared/flight.ts';
import type { AircraftDef } from '../src/shared/aircraft.ts';
const stepFlightFor = (s: FlightState, i: FlightInput, def: AircraftDef): void => stepFlight(s, i, def, 1 / 30);
import { BTN_FIRE, NO_TARGET, encodeInput, decodeInput, type GameEvent } from '../src/shared/protocol.ts';
import { DT, GameRoom, type Player } from '../src/shared/room.ts';
import * as W from '../src/shared/weapons.ts';

const IN: GunLockInput = { on: true, best: 3, held: true, chosen: -1, box: true, blocked: false, manual: false, cancel: false, ground: false };
/** Steps a lock for `seconds`; returns the last event that was not empty. */
function run(s: ReturnType<typeof newGunLock>, seconds: number, i: Partial<GunLockInput> = {}): string {
  let last = '';
  for (let n = 0; n < Math.round(seconds * 30); n++) last = stepGunLock(s, 1 / 30, { ...IN, ...i }) || last;
  return last;
}

test('gun lock: five unbroken seconds in the cone to acquire, eight seconds of steering, four of rest, then it must be acquired again', () => {
  assert.deepEqual([GUN_LOCK.time, GUN_LOCK.hold, GUN_LOCK.cooldown, GUN_LOCK.range, GUN_LOCK.authority], [5, 8, 4, 1000, 0.65]);
  assert.ok(Math.abs(GUN_LOCK.cone - (10 * Math.PI) / 180) < 0.001, 'a 10 degree cone');
  const s = newGunLock();
  run(s, 4.8);
  assert.equal(s.phase, 'acquiring');
  assert.equal(s.id, 3);
  // The target slips out of the cone for a moment: the count starts again.
  run(s, 0.1, { held: false, best: -1 });
  assert.equal(s.phase, 'idle');
  run(s, 4.8);
  assert.equal(s.phase, 'acquiring', 'not locked: the five seconds were not continuous');
  assert.equal(run(s, 0.4), 'locked');
  assert.equal(s.phase, 'locked');
  assert.equal(run(s, 7.8), '', 'still locked just under eight seconds later');
  assert.equal(run(s, 0.4), 'time');
  assert.equal(s.phase, 'cooldown');
  run(s, 3.5);
  assert.equal(s.phase, 'cooldown', 'nothing is acquired while it rests, however well the enemy is held');
  run(s, 0.6);
  assert.notEqual(s.phase, 'locked');
  run(s, 4.6);
  assert.equal(s.phase, 'acquiring', 'after the rest the full five seconds are needed again');
  assert.equal(run(s, 0.4), 'locked');
});

test('gun lock: lost when the target leaves, is hidden by terrain or becomes invalid; given up at once to the pilot; never started on nothing', () => {
  const locked = (): ReturnType<typeof newGunLock> => { const s = newGunLock(); run(s, 5.1); assert.equal(s.phase, 'locked'); return s; };
  for (const [input, why] of [[{ held: false }, 'lost'], [{ blocked: true }, 'terrain'], [{ manual: true }, 'manual'], [{ cancel: true }, 'cancel'], [{ ground: true }, 'ground'], [{ chosen: 9 }, 'switch']] as const) {
    const s = locked();
    assert.equal(stepGunLock(s, 1 / 30, { ...IN, ...input }), why);
    assert.equal(s.phase, 'cooldown', `${why}: the lock ends and rests`);
    assert.equal(s.id, -1);
  }
  // No enemy in the cone (friendly and spawn-protected aircraft are never offered): nothing happens.
  const idle = newGunLock();
  run(idle, 10, { best: -1, held: false });
  assert.equal(idle.phase, 'idle');
  // Terrain in the way: no acquisition either.
  run(idle, 10, { blocked: true });
  assert.notEqual(idle.phase, 'locked');
  // Switched off: nothing, and a lock in progress is dropped.
  const off = locked();
  stepGunLock(off, 1 / 30, { ...IN, on: false });
  assert.equal(off.phase, 'idle');
  // Steering by hand does not interrupt acquiring: the pilot has to fly to keep the enemy in the cone.
  const acq = newGunLock();
  run(acq, 3, { manual: true });
  assert.equal(acq.phase, 'acquiring');
});

test('gun lock: keeps to the enemy it started on while another passes the crosshair, and follows the pilot\'s own choice of target', () => {
  const s = newGunLock();
  run(s, 2);
  run(s, 2, { best: 7 }); // another enemy is now nearest the crosshair; the first is still in the cone
  assert.equal(s.id, 3);
  assert.ok(s.t > 3.9, 'and the count went on');
  stepGunLock(s, 1 / 30, { ...IN, chosen: 7 });
  assert.equal(s.id, 7, 'the target key moves the lock');
  assert.ok(s.t < 0.1, 'and the count starts again for the new target');
  const picked = newGunLock();
  stepGunLock(picked, 1 / 30, { ...IN, chosen: 5 });
  assert.equal(picked.id, 5, 'a selected enemy in the cone is preferred from the start');
});

test('gun lock: never more than 65% of the stick in any control mode; a dive stays the pilot\'s; near the ground it will not lower the nose', () => {
  const s = createFlightState(), cmd: KeyCommand = { pitch: 0, turn: 0, roll: 0, levelWings: true, holdPitch: 0 }, out: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 0.8, brake: false };
  const free = { dive: false, noDown: false };
  let seed = 3;
  const rnd = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5;
  for (let i = 0; i < 400; i++) {
    s.quat.setFromAxisAngle(new Vector3(rnd(), rnd(), rnd()).normalize(), rnd() * 2).multiply(new Quaternion());
    const lead = new Vector3(rnd() * 900, rnd() * 600, rnd() * 900 - 300);
    cmd.pitch = cmd.turn = 0;
    gunLockKeys(s, lead, cmd, free);
    assert.ok(Math.abs(cmd.turn) <= 0.65 + 1e-9 && Math.abs(cmd.pitch) <= 0.65 + 1e-9, 'keyboard flight');
    out.pitch = out.yaw = out.roll = 0;
    gunLockStick(s, lead, out, free);
    assert.ok(Math.abs(out.pitch) <= 0.65 + 1e-9 && Math.abs(out.yaw) <= 0.65 + 1e-9 && Math.abs(out.roll) <= 0.65 + 1e-9, 'pointer and mouse flight');
    // In a dive of the pilot's own the nose angle is left alone.
    cmd.pitch = 0; cmd.turn = 0;
    assert.equal(gunLockKeys(s, lead, cmd, { dive: true, noDown: false }), false);
    assert.equal(cmd.pitch, 0);
    out.pitch = -0.3;
    gunLockStick(s, lead, out, { dive: true, noDown: false });
    assert.equal(out.pitch, -0.3, 'the pilot\'s own pitch command stands');
  }
  // Level flight, target well below: free to follow it down, but not when the ground is close.
  s.quat.identity();
  const below = new Vector3(0, -200, -500);
  cmd.pitch = cmd.turn = 0; gunLockKeys(s, below, cmd, free);
  assert.ok(cmd.pitch < -0.5);
  cmd.pitch = cmd.turn = 0; gunLockKeys(s, below, cmd, { dive: false, noDown: true });
  assert.equal(cmd.pitch, 0);
  out.pitch = 0; gunLockStick(s, below, out, free);
  assert.ok(out.pitch < -0.5);
  out.pitch = 0; gunLockStick(s, below, out, { dive: false, noDown: true });
  assert.equal(out.pitch, 0);
  gunLockStick(s, new Vector3(0, 200, -500), out, { dive: false, noDown: true });
  assert.ok(out.pitch > 0.5, 'climbing toward the aim point is still allowed');
  // The pilot's own keys still count on top of the assist.
  cmd.pitch = 0; cmd.turn = 1; gunLockKeys(s, new Vector3(-300, 0, -500), cmd, free);
  assert.ok(cmd.turn > 0.3, 'a held turn key outweighs the assist');
  assert.deepEqual([groundGuard(500), groundGuard(GUN_LOCK.floorSoft - 1), groundGuard(GUN_LOCK.floorHard - 1)], [0, 1, 2]);
});

interface Fight { why: string; held: number; fired: number; hits: number; hpLeft: number; turnMax: number }
/**
 * One engagement in a real room: the attacker flies hands-off behind the target, acquires a gun lock and then only
 * holds the trigger; the rounds are plain, unguided ones. `evade` flies the target from the moment of the lock.
 * The target starts `aside` metres off the attacker's nose (about 6 degrees), as a pilot who is not a marksman holds it.
 */
function fight(mode: 'keys' | 'pointer', craft: number, evade: (t: number, c: KeyCommand) => void, aside = 45): Fight {
  const events: GameEvent[] = [];
  const room = new GameRoom({ code: 'G', name: 'G', mode: 'ffa', isPublic: true }, (pid, msg) => { if (pid === 0 && typeof msg === 'string') { const m = JSON.parse(msg); if (m.t === 'ev') events.push(...m.e); } });
  const a = room.addPlayer('A', craft)!, b = room.addPlayer('B', 0)!;
  for (let i = 0; i < 60; i++) room.tick();
  for (const [p, z] of [[a, 3000], [b, 2550]] as const) { p.state.pos.set(p === b ? aside : 0, 2000, z); p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0); p.protectUntil = 0; }
  const gl = newGunLock(), lead = new Vector3(), fwd = new Vector3(), rel = new Vector3(), was = new Vector3();
  const blank = (): KeyCommand => ({ pitch: 0, turn: 0, roll: 0, levelWings: true, holdPitch: 0 });
  const cmdA = blank(), cmdB = blank(), outA: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 0.8, brake: false }, outB: FlightInput = { ...outA };
  let seq = 0, lockAt = -1, why = '', held = 0, fired = 0, hits = 0, haveLead = false, turnMax = 0;
  const send = (p: Player, i: FlightInput, buttons: number): void => {
    const pkt = encodeInput({ seq: ++seq, viewTime: room.time, pitch: i.pitch, yaw: i.yaw, roll: i.roll, throttle: 0.8, buttons, target: NO_TARGET });
    // The wire carries stick positions and buttons, nothing else: there is no hit for a client to claim, and reporting a lock can only get it refused.
    assert.deepEqual(Object.keys(decodeInput(new DataView(pkt))!).sort(), ['aimPitch', 'aimYaw', 'buttons', 'pitch', 'roll', 'seq', 'target', 'throttle', 'viewTime', 'yaw']);
    room.receiveInput(p.id, new DataView(pkt));
  };
  for (let n = 0; n < 30 * 30 && why === ''; n++) {
    const t = n * DT, sa = a.state, sb = b.state;
    rel.subVectors(sb.pos, sa.pos);
    const tof = W.leadTime(rel.x, rel.y, rel.z, sb.vel.x - sa.vel.x, sb.vel.y - sa.vel.y, sb.vel.z - sa.vel.z, W.BULLET_SPEED);
    if (tof > 0) { rel.addScaledVector(sb.vel, tof).addScaledVector(sa.vel, -tof); if (haveLead) lead.lerp(rel, 1 - Math.exp(-16 * DT)); else lead.copy(rel); haveLead = true; }
    was.copy(fwd);
    fwd.set(0, 0, -1).applyQuaternion(sa.quat);
    const dist = sb.pos.distanceTo(sa.pos), ang = fwd.angleTo(rel.subVectors(sb.pos, sa.pos)), cone = dist < GUN_LOCK.range && ang < GUN_LOCK.cone;
    const ev = stepGunLock(gl, DT, { on: true, best: cone ? b.id : -1, held: gl.phase === 'locked' ? dist < GUN_LOCK.trackRange && ang < GUN_LOCK.trackCone : cone, chosen: -1, box: true, blocked: false, manual: false, cancel: false, ground: false });
    if (ev === 'locked') lockAt = t; else if (ev) { why = ev; held = t - lockAt; }
    const locked = gl.phase === 'locked';
    if (locked && n > 0) turnMax = Math.max(turnMax, was.angleTo(fwd) / DT);
    cmdA.pitch = cmdA.turn = cmdA.roll = 0;
    if (mode === 'keys') {
      if (locked && gunLockKeys(sa, lead, cmdA, { dive: false, noDown: false })) cmdA.holdPitch = Math.asin(fwd.y);
      keyboardControls(sa, a.def, cmdA, outA);
    } else {
      steerToward(sa, rel.set(fwd.x, 0, fwd.z).normalize(), outA);
      if (locked) gunLockStick(sa, lead, outA, { dive: false, noDown: false });
    }
    const ammo = a.ammo;
    send(a, outA, locked ? BTN_FIRE : 0);
    cmdB.pitch = cmdB.turn = cmdB.roll = 0;
    if (lockAt >= 0) evade(t - lockAt, cmdB);
    if (cmdB.pitch !== 0) cmdB.holdPitch = Math.asin(rel.set(0, 0, -1).applyQuaternion(sb.quat).y);
    keyboardControls(sb, b.def, cmdB, outB);
    send(b, outB, 0);
    events.length = 0;
    room.tick();
    fired += Math.max(0, ammo - a.ammo);
    for (const e of events) if (e.k === 'hit' && e.a === a.id) hits++;
    if (!b.alive) { why = 'kill'; held = t - lockAt; }
  }
  if (process.env.SHOW) console.log(mode, PLANES[craft].name, why, held.toFixed(1), `${hits}/${fired}`, 'hp', (b.alive ? b.hp / b.def.hp : 0).toFixed(2));
  return { why, held, fired, hits, hpLeft: b.alive ? b.hp / b.def.hp : 0, turnMax };
}

test('gun lock dogfights: a steady or gently turning target is hit with plain rounds; one that turns hard is missed and flies out of the lock', { timeout: 120_000 }, () => {
  for (const mode of ['keys', 'pointer'] as const) for (const a of PLANES) {
    const who = `${mode}, ${a.name}`;
    const straight = fight(mode, a.id, () => { /* flies on */ });
    assert.equal(straight.why, 'kill', `${who}: a target flying straight is shot down`);
    assert.ok(straight.held < GUN_LOCK.hold, `${who}: inside one lock (${straight.held.toFixed(1)} s)`);
    assert.ok(straight.hits / straight.fired > 0.15, `${who}: once the nose has come round (${straight.hits}/${straight.fired})`);
    assert.ok(straight.hits / straight.fired < 0.95, `${who}: but not every round: nothing is guaranteed`);
    // A hard break half a second after the lock: hurt by the first burst, then out of the sights and away.
    const brk = fight(mode, a.id, (t, c) => { if (t > 0.5) c.turn = 1; });
    assert.equal(brk.why, 'lost', `${who}: a hard break shakes the lock off (${brk.why})`);
    assert.ok(brk.held < GUN_LOCK.hold - 1, `${who}: well before it would have run out (${brk.held.toFixed(1)} s)`);
    assert.ok(brk.hpLeft > 0.1, `${who}: and the target survives`);
    // Already turning when the lock comes: a sustained turn is not followed closely enough to do much.
    const turn = fight(mode, a.id, (_t, c) => { c.turn = 0.7; });
    assert.ok(turn.hits / Math.max(1, turn.fired) < 0.25, `${who}: a target in a firm turn is mostly missed (${turn.hits}/${turn.fired})`);
    assert.ok(turn.hpLeft > 0, `${who}: and is not shot down`);
  }
});

test('gun lock dogfights: the assisted turn stays well inside what the aircraft can do by hand', () => {
  for (const a of PLANES) {
    // The aircraft's own best sustained turn, flown with the turn key held.
    const s = createFlightState(), def = aircraftDef(a.id), cmd: KeyCommand = { pitch: 0, turn: 1, roll: 0, levelWings: true, holdPitch: 0 }, out: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 0.8, brake: false };
    s.pos.set(0, 2000, 0); s.vel.set(0, 0, -150);
    const f = new Vector3(), was = new Vector3(0, 0, -1);
    let full = 0;
    for (let n = 0; n < 30 * 6; n++) {
      keyboardControls(s, def, cmd, out);
      stepFlightFor(s, out, def);
      f.set(0, 0, -1).applyQuaternion(s.quat);
      if (n > 60) full = Math.max(full, was.angleTo(f) * 30);
      was.copy(f);
    }
    const brk = fight('keys', a.id, (t, c) => { if (t > 0.5) c.turn = 1; });
    assert.ok(brk.turnMax < full * 0.8, `${a.name}: assisted ${brk.turnMax.toFixed(2)} rad/s against ${full.toFixed(2)} by hand`);
  }
});
