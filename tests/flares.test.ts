import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { aircraftDef } from '../src/shared/aircraft.ts';
import { BTN_FLARE, BTN_MISSILE, NO_TARGET, decodeSnapshot, encodeInput, type GameEvent, type GameMode, type InputPacket, type Snapshot } from '../src/shared/protocol.ts';
import { DT, GameRoom, type Player } from '../src/shared/room.ts';
import { Effects, MAX_FLARES } from '../src/client/render/effects.ts';
import * as W from '../src/shared/weapons.ts';

function harness(mode: GameMode, code = 'FLARE', bots = false) {
  const events: GameEvent[] = [];
  const snaps = new Map<number, Snapshot>();
  const room = new GameRoom({ code, name: 'Test', mode, isPublic: true, bots }, (pid, msg) => {
    if (typeof msg === 'string') {
      const m = JSON.parse(msg);
      if (m.t === 'ev' && pid === listener) events.push(...m.e);
    } else snaps.set(pid, decodeSnapshot(msg)!);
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
  return { room, events, snaps, input, run, join };
}

type Internals = { missiles: { id: number; target: number; decoy: number; pos: Vector3 }[]; flares: { id: number; owner: number }[] };

/** `a` behind `b`, both flying north; `a` holds a lock and launches, `b` releases a flare when the missile is `at` metres away (0 = never). */
function duel(code: string, at: number): { hit: boolean; decoyed: boolean; events: GameEvent[]; b: Player } {
  const h = harness('ffa', code);
  const a = h.join('A'), b = h.join('B');
  const priv = h.room as unknown as Internals;
  h.run(2.5, () => { h.input(a); h.input(b); });
  for (const [p, z] of [[a, 3000], [b, 2100]] as const) { p.state.pos.set(0, 2000, z); p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0); p.protectUntil = 0; }
  h.run(1.6, () => { h.input(a, { target: b.id }); h.input(b); });
  assert.equal(a.lockId, b.id);
  h.run(0.1, () => { h.input(a, { buttons: BTN_MISSILE, target: b.id }); h.input(b); });
  assert.equal(priv.missiles.length, 1, 'missile away');
  let released = false;
  h.run(6, () => {
    const m = priv.missiles[0];
    const press = !released && at > 0 && !!m && m.pos.distanceTo(b.state.pos) < at;
    if (press) released = true;
    h.input(a, { target: b.id }); h.input(b, { buttons: press ? BTN_FLARE : 0 });
  });
  return { hit: b.hp < b.def.hp, decoyed: h.events.some((e) => e.k === 'decoy'), events: h.events, b };
}

test('flares: a well-timed flare draws most missiles off, but not all; without one the missile hits', () => {
  let hits = 0, decoys = 0;
  const N = 60;
  for (let i = 0; i < N; i++) {
    const r = duel(`FL${i}`, 500);
    if (r.hit) hits++;
    if (r.decoyed) decoys++;
    assert.ok(r.events.some((e) => e.k === 'flare' && e.o === r.b.id), 'release is broadcast');
    assert.equal(r.b.flares, W.FLARES - 1);
    if (r.decoyed) assert.ok(!r.hit, 'a decoyed missile goes for the flare, not the aircraft');
  }
  assert.ok(decoys >= N * 0.55 && decoys <= N * 0.92, `flares work often but not always (${decoys}/${N})`);
  assert.ok(hits >= N * 0.08 && hits <= N * 0.45, `some missiles still get through (${hits}/${N})`);
  let plain = 0;
  for (let i = 0; i < 10; i++) if (duel(`NF${i}`, 0).hit) plain++;
  assert.equal(plain, 10, 'with no flare a locked missile hits an aircraft that flies straight');
});

test('flares: released too late they rarely help', () => {
  let decoys = 0;
  for (let i = 0; i < 40; i++) if (duel(`LATE${i}`, 80).decoyed) decoys++;
  assert.ok(decoys <= 10, `a flare at the last instant seldom saves the aircraft (${decoys}/40)`);
  assert.ok(W.flareChance(50) < W.flareChance(150) && W.flareChance(150) < W.flareChance(500) && W.flareChance(1500) < W.flareChance(500));
  for (const d of [0, 100, 300, 1000, 5000]) assert.ok(W.flareChance(d) > 0 && W.flareChance(d) < 0.8, 'never certain, never useless');
});

test('flares: limited stock, a cooldown between releases, restocked on respawn, and reported to the pilot', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  assert.equal(a.flares, W.FLARES);
  assert.deepEqual([h.snaps.get(a.id)!.own!.flares, h.snaps.get(a.id)!.own!.flareCd], [W.FLARES, 0]);
  // Holding the key down, or hammering it, never releases more than one flare per cooldown.
  let flip = false;
  h.run(1, () => { flip = !flip; h.input(a, { buttons: flip ? BTN_FLARE : 0 }); h.input(b); });
  assert.equal(a.flares, W.FLARES - 1);
  assert.ok(h.snaps.get(a.id)!.own!.flareCd > 0.4, 'cooldown shown to the pilot');
  h.run(W.FLARE_CD * (W.FLARES + 2), () => { flip = !flip; h.input(a, { buttons: flip ? BTN_FLARE : 0 }); h.input(b); });
  assert.equal(a.flares, 0);
  assert.equal(h.events.filter((e) => e.k === 'flare').length, W.FLARES, 'no flares beyond the stock');
  // Flares burn out and are forgotten.
  h.run(W.FLARE_LIFE + 0.5, () => { h.input(a); h.input(b); });
  assert.equal((h.room as unknown as Internals).flares.length, 0);
  // A new life starts with a full rack.
  a.state.pos.y = -50;
  h.run(W.RESPAWN_MS / 1000 + 1, () => { h.input(a); h.input(b); });
  assert.ok(a.alive);
  assert.equal(a.flares, W.FLARES);
});

test('flares: a flare already burning can spoil a launch; a flare with no missile about changes nothing', () => {
  let spoiled = 0;
  const N = 60;
  for (let i = 0; i < N; i++) {
    const h = harness('ffa', `PRE${i}`);
    const a = h.join('A'), b = h.join('B');
    h.run(2.5, () => { h.input(a); h.input(b); });
    for (const [p, z] of [[a, 3000], [b, 2400]] as const) { p.state.pos.set(0, 2000, z); p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0); p.protectUntil = 0; }
    h.run(1.6, () => { h.input(a, { target: b.id }); h.input(b); });
    h.run(0.1, () => { h.input(a); h.input(b, { buttons: BTN_FLARE }); });
    assert.ok(!h.events.some((e) => e.k === 'decoy'), 'nothing to decoy yet');
    assert.equal(a.lockId, b.id, 'a flare does not break a lock by itself');
    h.run(0.1, () => { h.input(a, { buttons: BTN_MISSILE, target: b.id }); h.input(b); });
    if (h.events.some((e) => e.k === 'decoy')) spoiled++;
  }
  assert.ok(spoiled >= N * 0.15 && spoiled <= N * 0.6, `pre-emptive flares work less often than timed ones (${spoiled}/${N})`);
});

test('flares: AI pilots release them at incoming missiles, veterans far more reliably than novices', () => {
  const count = (skill: number, code: string): number => {
    const h = harness('ffa', code, true);
    const me = h.join('Human');
    h.run(4, () => h.input(me));
    const prey = [...h.room.players.values()].find((p) => p.bot && p.alive)!;
    prey.bot!.skill = skill;
    const priv = h.room as unknown as { missiles: unknown[] };
    let used = 0;
    for (let trial = 0; trial < 120; trial++) {
      prey.state.pos.set(0, 2200, 0); prey.state.quat.identity(); prey.state.vel.set(0, 0, -150); prey.hp = prey.def.hp; prey.flares = W.FLARES; prey.flareCd = 0;
      for (const o of h.room.players.values()) if (o.bot && o !== prey) { o.state.pos.set(-4000, 2500, -4000 + o.id * 300); o.state.vel.set(0, 0, -150); o.state.quat.identity(); }
      me.state.pos.set(4000, 2500, 4000); me.state.quat.identity(); me.state.vel.set(0, 0, -150);
      priv.missiles.length = 0;
      priv.missiles.push({ id: 500 + trial, owner: me.id, team: -1, target: prey.id, pos: new Vector3(0, 2200, 600), dir: new Vector3(0, 0, -1), speed: 400, ttl: 6, age: 1, decoy: -1 });
      h.input(me); h.room.tick();
      if (prey.flares < W.FLARES) used++;
    }
    return used;
  };
  const vet = count(0.85, 'VET01'), novice = count(0.3, 'NOV01');
  assert.ok(vet >= 72, `veterans usually flare (${vet}/120)`);
  assert.ok(novice <= 66 && novice < vet - 15, `novices often forget (${novice}/120 against ${vet}/120)`);
});

test('flares: drawn from a fixed pool on the client and always burn out', () => {
  const fx = new Effects(0.5), p = new Vector3(0, 1500, 0), v = new Vector3(0, -10, -70);
  for (let i = 0; i < MAX_FLARES + 10; i++) fx.flare(p, v);
  assert.equal(fx.flareCount, MAX_FLARES);
  for (let i = 0; i < 60 * (W.FLARE_LIFE + 0.2); i++) fx.update(1 / 60);
  assert.equal(fx.flareCount, 0);
  assert.equal(aircraftDef(0).missiles > 0, true);
});
