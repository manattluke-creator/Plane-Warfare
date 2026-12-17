import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { DIVE_KEEP, diveHold, keyboardControls, type DiveHold, type KeyCommand } from '../src/client/flyByWire.ts';
import { AIRCRAFT, aircraftDef } from '../src/shared/aircraft.ts';
import { createFlightState, steerToward, stepFlight, type FlightInput } from '../src/shared/flight.ts';
import { BTN_MISSILE, NO_TARGET, encodeInput, quantizeInput, type InputPacket } from '../src/shared/protocol.ts';
import { DT, GameRoom, type Player } from '../src/shared/room.ts';
import * as W from '../src/shared/weapons.ts';

/** Flies one aircraft with the keyboard assist exactly as the client does (inputs quantised as on the wire). */
function pilot(id: number) {
  const def = aircraftDef(id), s = createFlightState();
  const inp: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 0.8, brake: false };
  const cmd: KeyCommand = { pitch: 0, turn: 0, roll: 0, levelWings: true, holdPitch: 0 };
  const f = new Vector3(), r = new Vector3();
  s.pos.set(0, 1500, 0);
  s.vel.set(0, 0, -def.maxSpeed * 0.75);
  const read = () => {
    f.set(0, 0, -1).applyQuaternion(s.quat);
    r.set(1, 0, 0).applyQuaternion(s.quat);
    return { heading: Math.atan2(f.x, -f.z), pitch: Math.asin(f.y), bank: Math.asin(-r.y), alt: s.pos.y, speed: s.vel.length() };
  };
  const fly = (seconds: number, keys: Partial<KeyCommand> = {}) => {
    Object.assign(cmd, { pitch: 0, turn: 0, roll: 0 }, keys);
    for (let i = 0; i < seconds * 30; i++) {
      keyboardControls(s, def, cmd, inp);
      const q = quantizeInput({ seq: 0, viewTime: 0, pitch: inp.pitch, yaw: inp.yaw, roll: inp.roll, throttle: 0.8, buttons: 0, target: 0 });
      inp.pitch = q.pitch; inp.yaw = q.yaw; inp.roll = q.roll;
      stepFlight(s, inp, def, 1 / 30);
      if (cmd.pitch !== 0 || cmd.roll !== 0) cmd.holdPitch = read().pitch;
    }
    return read();
  };
  return { def, fly, read, up: () => new Vector3(0, 1, 0).applyQuaternion(s.quat).y };
}

test('keyboard flight: a dive is never pulled back up, whether pushed into, rolled into or nearly vertical; the level key recovers', () => {
  const TICK = 1 / 30;
  for (const a of AIRCRAFT) {
    // Pushed into, then hands off.
    let p = pilot(a.id);
    while (p.read().pitch > -0.7) p.fly(TICK, { pitch: -1 });
    let top = -9;
    for (let i = 0; i < 150; i++) top = Math.max(top, p.fly(TICK).pitch);
    assert.ok(top < -0.6, `${a.name}: a dive is kept after the key is released (nose rose to ${top.toFixed(2)})`);
    assert.ok(p.read().alt < 1200, `${a.name}: and the aircraft goes on down`);
    const level = p.fly(5, { holdPitch: 0 });
    assert.ok(Math.abs(level.pitch) < 0.06 && Math.abs(level.bank) < 0.06, `${a.name}: the level key flattens out of the dive`);

    // Rolled onto its back and pulled through: the stabiliser used to turn this into a climb.
    p = pilot(a.id);
    while (p.up() > -0.9) p.fly(TICK, { roll: 1 });
    while (p.read().pitch > -0.75) p.fly(TICK, { pitch: 1 });
    top = -9;
    for (let i = 0; i < 150; i++) top = Math.max(top, p.fly(TICK).pitch);
    assert.ok(top < -0.6, `${a.name}: rolling over and pulling down gives a dive that is kept (nose rose to ${top.toFixed(2)})`);

    // Nearly straight down, and rolled while there.
    p = pilot(a.id);
    while (p.read().pitch > -1.4) p.fly(TICK, { pitch: -1 });
    p.fly(0.5, { roll: 1 });
    top = -9;
    for (let i = 0; i < 150; i++) top = Math.max(top, p.fly(TICK).pitch);
    assert.ok(top < -1.1, `${a.name}: a near-vertical dive is kept through a roll (nose rose to ${top.toFixed(2)})`);
  }
});

test('keyboard flight: ordinary stabilisation is unchanged (level flight holds, a turn levels itself, a roll comes back upright)', () => {
  for (const a of AIRCRAFT) {
    const p = pilot(a.id);
    p.fly(1.2, { roll: 1 });
    const after = p.fly(4);
    assert.ok(Math.abs(after.bank) < 0.06 && Math.abs(after.pitch) < 0.12, `${a.name}: wings come level after a roll`);
    assert.ok(Math.abs(after.alt - 1500) < 60, `${a.name}: and no height is lost to it`);
  }
});

test('pointer flight: a dive flown with the pitch keys is kept until the pointer, a pitch key or the level key takes it back', () => {
  const def = aircraftDef(0), s = createFlightState(), out: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 0.8, brake: false };
  const hold: DiveHold = { on: false, pitch: 0, ref: 0 }, f = new Vector3(), aim = new Vector3();
  s.pos.set(0, 3000, 0); s.vel.set(0, 0, -def.maxSpeed * 0.75);
  const nose = (): number => Math.asin(f.set(0, 0, -1).applyQuaternion(s.quat).y);
  /** One second of pointer flight as the client flies it: the pointer's height is the climb angle, a pitch key overrides it. */
  const fly = (seconds: number, key: number, py: number, level = false): number => {
    for (let i = 0; i < seconds * 30; i++) {
      const pitch = diveHold(hold, key, nose(), py, level && i === 0) ?? -py * 0.8;
      f.set(0, 0, -1).applyQuaternion(s.quat);
      const yaw = Math.atan2(-f.x, -f.z);
      steerToward(s, aim.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)), out);
      if (key !== 0) out.pitch = key;
      stepFlight(s, out, def, 1 / 30);
    }
    return nose();
  };
  assert.ok(Math.abs(fly(2, 0, 0)) < 0.03, 'pointer in the middle flies level');
  const dive = fly(1, -1, 0);
  assert.ok(dive < -0.6, 'the pitch key pushes into a steep dive');
  let top = -9;
  for (let i = 0; i < 120; i++) top = Math.max(top, fly(1 / 30, 0, 0));
  assert.ok(top < dive + 0.15, `the dive is kept with the key released (nose rose to ${top.toFixed(2)} from ${dive.toFixed(2)})`);
  assert.ok(Math.abs(fly(4, 0, 0, true)) < 0.05, 'the level key gives the aircraft back to the pointer');
  fly(1.4, -1, 0);
  assert.ok(fly(4, 0, -0.5) > 0.3, 'moving the pointer takes over again');
  // A small correction near level is ordinary flight: the pointer keeps the aircraft.
  const h2: DiveHold = { on: false, pitch: 0, ref: 0 };
  assert.equal(diveHold(h2, -1, DIVE_KEEP + 0.05, 0, false), null);
  assert.equal(diveHold(h2, 0, DIVE_KEEP + 0.05, 0, false), null);
});

test('keyboard flight: hands off, every aircraft flies straight and level', () => {
  for (const a of AIRCRAFT) {
    const p = pilot(a.id), end = p.fly(20);
    assert.ok(Math.abs(end.alt - 1500) < 40, `${a.name} holds altitude (${end.alt.toFixed(0)})`);
    assert.ok(Math.abs(end.heading) < 0.03 && Math.abs(end.bank) < 0.03, `${a.name} holds heading with wings level`);
  }
});

test('keyboard flight: a turn key banks and turns without losing height, and releasing it levels the wings', () => {
  for (const a of AIRCRAFT) {
    const p = pilot(a.id);
    const turning = p.fly(6, { turn: 1 });
    assert.ok(turning.bank > 0.6, `${a.name} banks into the turn (${turning.bank.toFixed(2)})`);
    assert.ok(Math.abs(turning.alt - 1500) < 60, `${a.name} keeps its height in the turn (${turning.alt.toFixed(0)})`);
    const before = turning.heading, after = p.fly(3);
    assert.ok(Math.abs(after.bank) < 0.06, `${a.name} levels its wings on release (${after.bank.toFixed(2)})`);
    const settled = p.fly(2).heading;
    assert.ok(Math.abs(settled - after.heading) < 0.03, `${a.name} keeps the new heading`);
    assert.notEqual(Math.round(before * 10), 0);
    const left = pilot(a.id).fly(2, { turn: -1 });
    assert.ok(left.heading < -0.5 && left.bank < -0.5, `${a.name} turns left with the left key`);
  }
});

test('keyboard flight: the nose stays where the pilot leaves it, and the level key returns to level flight', () => {
  const p = pilot(0);
  const climb = p.fly(0.6, { pitch: 1 });
  assert.ok(climb.pitch > 0.15, 'pitch-up key raises the nose');
  const held = p.fly(3);
  assert.ok(Math.abs(held.pitch - climb.pitch) < 0.12, `climb angle is held after release (${climb.pitch.toFixed(2)} → ${held.pitch.toFixed(2)})`);
  assert.ok(held.alt > 1520, 'and the aircraft keeps climbing');
  const level = p.fly(4, { holdPitch: 0 });
  assert.ok(Math.abs(level.pitch) < 0.05 && Math.abs(level.bank) < 0.05, 'level key flattens out');
  const dive = p.fly(0.6, { pitch: -1 });
  assert.ok(dive.pitch < -0.15, 'pitch-down key lowers the nose');
  const roll = pilot(0).fly(0.7, { roll: 1 });
  assert.ok(roll.bank > 0.5, 'roll key rolls right');
});

/** One missile shot from `range` metres at a target that reacts with `keys` once the missile is within `react` metres. */
function shot(aspect: 'tail' | 'beam', range: number, craft: number, keys: Partial<KeyCommand> | null, react = Infinity): number {
  const room = new GameRoom({ code: 'T', name: 'T', mode: 'ffa', isPublic: true }, () => { /* no listeners */ });
  const a = room.addPlayer('A', 0)!, b = room.addPlayer('B', craft)!;
  const seq = [0, 0];
  const send = (p: Player, i: number, o: Partial<InputPacket>): void => room.receiveInput(p.id, new DataView(encodeInput(
    { seq: ++seq[i], viewTime: room.time, pitch: 0, yaw: 0, roll: 0, throttle: 1, buttons: 0, target: NO_TARGET, ...o })));
  for (let i = 0; i < 75; i++) { send(a, 0, {}); send(b, 1, {}); room.tick(); }
  a.state.pos.set(0, 2000, 3000); a.state.quat.identity(); a.state.vel.set(0, 0, -170); a.state.ang.set(0, 0, 0);
  b.state.pos.set(aspect === 'beam' ? -200 : 0, 2000, 3000 - range); b.state.ang.set(0, 0, 0);
  if (aspect === 'tail') { b.state.quat.identity(); b.state.vel.set(0, 0, -170); }
  else { b.state.quat.setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2); b.state.vel.set(170, 0, 0); }
  a.protectUntil = b.protectUntil = 0;
  const hp = b.hp, missiles = (room as unknown as { missiles: { pos: Vector3 }[] }).missiles;
  const cmd: KeyCommand = { pitch: 0, turn: 0, roll: 0, levelWings: true, holdPitch: 0 };
  const ctl: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 1, brake: false };
  let fired = false;
  for (let i = 0; i < 12 / DT; i++) {
    const ready = !fired && a.lockId === b.id && a.lockTime > W.LOCK_TIME * aircraftDef(craft).lockTimeMul + 0.1;
    send(a, 0, { buttons: ready ? BTN_MISSILE : 0, target: b.id });
    if (ready) fired = true;
    const near = missiles.length > 0 && missiles[0].pos.distanceTo(b.state.pos) < react;
    Object.assign(cmd, { pitch: 0, turn: 0, roll: 0 }, fired && keys && near ? keys : {});
    keyboardControls(b.state, b.def, cmd, ctl);
    send(b, 1, { pitch: ctl.pitch, yaw: ctl.yaw, roll: ctl.roll });
    room.tick();
    if (fired && !missiles.length && i > 90) break;
  }
  return fired ? hp - b.hp : -1; // -1: the target left the lock cone before the seeker settled
}

test('missiles: straight flight is hit, a hard break in good time evades, and one hit is never a kill', () => {
  let straight = 0, early = 0, late = 0, n = 0;
  for (const craft of [0, 1, 2, 3, 4]) for (const range of [700, 1000, 1300]) for (const aspect of ['tail', 'beam'] as const) {
    const dmg = shot(aspect, range, craft, null);
    if (dmg < 0) continue;
    n++;
    if (dmg > 0) straight++;
    assert.ok(dmg < aircraftDef(craft).hp, 'a single missile never destroys a fresh aircraft');
    if (shot(aspect, range, craft, { turn: 1 }, 650) > 0) early++;
    if (shot(aspect, range, craft, { turn: 1 }, 120) > 0) late++;
  }
  assert.ok(n >= 24, `most set-ups produce a shot (${n})`);
  assert.ok(straight >= n * 0.9, `straight-flying targets are hit (${straight}/${n})`);
  assert.ok(early <= n * 0.5, `a break begun in good time usually evades (${early}/${n} hit)`);
  assert.ok(late >= n * 0.8, `a break begun too late does not (${late}/${n} hit)`);
  assert.ok(early >= 1, `evasion is not automatic (${early}/${n} hit)`);
});
