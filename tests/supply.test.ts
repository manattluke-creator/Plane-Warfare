import assert from 'node:assert/strict';
import test from 'node:test';
import { aircraftDef } from '../src/shared/aircraft.ts';
import { GEAR_HEIGHT, createFlightState, runwayAt, runwayRoll, stepFlight } from '../src/shared/flight.ts';
import { AIRFIELDS, terrainHeight, type Airfield } from '../src/shared/map.ts';
import {
  BTN_BRAKE, BTN_FIRE, NO_TARGET, SUPPLY_ACTIVE, SUPPLY_COMBAT, SUPPLY_FAST, SUPPLY_FULL, SUPPLY_HIGH, SUPPLY_NONE, decodeSnapshot, encodeInput,
  type GameEvent, type GameMode, type InputPacket, type Snapshot,
} from '../src/shared/protocol.ts';
import { DT, GameRoom, type Player } from '../src/shared/room.ts';
import * as S from '../src/shared/supply.ts';
import * as W from '../src/shared/weapons.ts';

function harness(mode: GameMode, code = 'SUPPLY', bots = false) {
  const events: GameEvent[] = [];
  const snaps = new Map<number, Snapshot>();
  const room = new GameRoom({ code, name: 'Test', mode, isPublic: true, bots }, (pid, msg) => {
    if (typeof msg === 'string') { const m = JSON.parse(msg); if (m.t === 'ev' && pid === listener) events.push(...m.e); }
    else snaps.set(pid, decodeSnapshot(msg)!);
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

/** Puts `p` over airfield `a`, flying north along the centre line at `speed`, `alt` metres above the runway, `along` metres from its middle. */
function overField(p: Player, a: Airfield, alt: number, speed: number, along = 400): void {
  p.state.pos.set(a.x, a.elev + alt, a.z + along);
  p.state.quat.identity();
  p.state.vel.set(0, 0, -speed);
  p.state.ang.set(0, 0, 0);
  p.protectUntil = 0;
}

function strip(p: Player): void { p.hp = p.def.hp * 0.3; p.ammo = 10; p.missiles = 0; p.bombs = 0; p.flares = 0; p.bombRegen = 1e9; }
const stock = (p: Player): number[] => [Math.round(p.hp), p.ammo, p.missiles, p.bombs, p.flares];

test('resupply: zones sit on the runways, team bases serve only their own team', () => {
  for (const a of AIRFIELDS) {
    assert.equal(S.supplyField(a.x, a.z), a);
    assert.equal(S.supplyField(a.x, a.z + a.length / 2 + S.SUPPLY_OVERRUN - 5), a);
    assert.equal(S.supplyField(a.x + S.SUPPLY_HALF_WIDTH + 5, a.z), null);
    assert.equal(S.supplyField(a.x, a.z + a.length / 2 + S.SUPPLY_OVERRUN + 5), null);
    assert.equal(runwayAt(a.x, a.z), a);
    assert.ok(Math.abs(terrainHeight(a.x, a.z + a.length / 2) - a.elev) < 0.5, 'the zone is over flat ground');
  }
  const [red, blue, neutral] = AIRFIELDS;
  assert.deepEqual([red.team, blue.team, neutral.team], [0, 1, -1]);
  assert.ok(S.fieldOpen('tdm', 0, red) && !S.fieldOpen('tdm', 1, red) && S.fieldOpen('tdm', 1, blue) && !S.fieldOpen('tdm', 0, blue));
  assert.ok(S.fieldOpen('tdm', 0, neutral) && S.fieldOpen('tdm', 1, neutral));
  for (const a of AIRFIELDS) assert.ok(S.fieldOpen('ffa', -1, a) && S.fieldOpen('practice', 0, a));
});

test('resupply: a low, slow pass over a friendly runway gradually restores hull, guns, missiles, bombs and flares', () => {
  const h = harness('tdm');
  const a = h.join('Red'), b = h.join('Blue');
  assert.deepEqual([a.team, b.team], [0, 1]);
  h.run(2.5, () => { h.input(a); h.input(b); });
  const def = a.def;
  strip(a);
  overField(a, AIRFIELDS[0], 90, 95);
  const before = stock(a);
  // Throttle held where it keeps the aircraft near 95 m/s.
  const slow = (): void => { h.input(a, { throttle: a.state.vel.length() > 100 ? 0.1 : 0.6, pitch: a.state.pos.y < AIRFIELDS[0].elev + 80 ? 0.2 : 0 }); h.input(b); };
  h.run(1, slow);
  assert.equal(a.supply, SUPPLY_ACTIVE);
  assert.equal(h.snaps.get(a.id)!.own!.supply, SUPPLY_ACTIVE, 'the pilot is told');
  const early = stock(a);
  assert.ok(early[0] > before[0] && early[0] < def.hp * 0.5, `gradual, not instant (${before[0]} → ${early[0]} of ${def.hp})`);
  assert.ok(early[1] > before[1] && early[1] < def.gun.ammo);
  h.run(6, slow);
  const later = stock(a);
  assert.ok(later[0] > early[0] && later[2] >= 2 && later[3] >= 2 && later[4] >= 2, `still rising after seven seconds: ${later}`);
  // Never more than the aircraft carries.
  overField(a, AIRFIELDS[0], 90, 95);
  h.run(9, slow);
  overField(a, AIRFIELDS[0], 90, 95);
  h.run(9, slow);
  assert.deepEqual(stock(a), [def.hp, def.gun.ammo, def.missiles, def.bombs, W.FLARES]);
  assert.equal(a.supply, SUPPLY_FULL);
  assert.ok(a.alive, 'survived three low passes');
});

test('resupply: refused to the enemy, to the fast, to the high, and to anyone fighting', () => {
  const h = harness('tdm');
  const a = h.join('Red'), b = h.join('Blue');
  h.run(2.5, () => { h.input(a); h.input(b); });
  const idle = (): void => { h.input(a, { throttle: 0.3 }); h.input(b, { throttle: 0.3 }); };
  // Blue over the Red base gets nothing; over its own base and over the neutral field it is served.
  strip(b); overField(b, AIRFIELDS[0], 90, 95);
  const was = stock(b);
  h.run(2, idle);
  assert.equal(b.supply, SUPPLY_NONE);
  assert.ok(b.hp <= was[0] + 1e-9, 'no repairs at the enemy base');
  assert.deepEqual(stock(b).slice(1), was.slice(1), 'and no ammunition');
  b.hp = b.def.hp * 0.3;
  overField(b, AIRFIELDS[2], 90, 95, 100);
  h.run(1, idle);
  assert.equal(b.supply, SUPPLY_ACTIVE, 'the neutral field serves both teams');
  overField(b, AIRFIELDS[1], 90, 95);
  h.run(1, idle);
  assert.equal(b.supply, SUPPLY_ACTIVE);

  // Too fast, too high.
  strip(a); overField(a, AIRFIELDS[0], 90, 200);
  const hp = a.hp;
  h.run(0.5, () => { h.input(a, { throttle: 1 }); h.input(b); });
  assert.equal(a.supply, SUPPLY_FAST);
  overField(a, AIRFIELDS[0], S.SUPPLY_ALT + 60, 95);
  h.run(0.5, idle);
  assert.equal(a.supply, SUPPLY_HIGH);
  overField(a, AIRFIELDS[0], 1500, 95);
  h.run(0.2, idle);
  assert.equal(a.supply, SUPPLY_NONE, 'passing far overhead is not an attempt');
  assert.equal(a.hp, hp);

  // Firing, or being hit, stops the service for a few seconds.
  overField(a, AIRFIELDS[0], 90, 95);
  h.run(0.3, () => { h.input(a, { throttle: 0.3, buttons: BTN_FIRE }); h.input(b); });
  assert.equal(a.supply, SUPPLY_COMBAT);
  const held = a.hp;
  h.run(S.SUPPLY_FIRE_MS / 1000 - 0.5, idle);
  assert.equal(a.hp, held, 'nothing while the guns are hot');
  overField(a, AIRFIELDS[0], 90, 95);
  h.run(1.5, idle);
  assert.equal(a.supply, SUPPLY_ACTIVE);
  const priv = h.room as unknown as { damage(t: Player, dmg: number, from: number, w: string, x: number, y: number, z: number): void };
  priv.damage(a, 5, b.id, 'gun', 0, 0, 0);
  const hurt = a.hp;
  overField(a, AIRFIELDS[0], 90, 95);
  h.run(S.SUPPLY_QUIET_MS / 1000 - 0.5, idle);
  assert.equal(a.supply, SUPPLY_COMBAT);
  assert.equal(a.hp, hurt, 'no repairs while under fire');
});

test('resupply: gives no protection, and a kill on a resupplying aircraft still counts', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  strip(a); overField(a, AIRFIELDS[2], 90, 95, 100);
  h.run(0.5, () => { h.input(a, { throttle: 0.3 }); h.input(b); });
  assert.equal(a.supply, SUPPLY_ACTIVE);
  const priv = h.room as unknown as { damage(t: Player, dmg: number, from: number, w: string, x: number, y: number, z: number): void };
  priv.damage(a, 1000, b.id, 'gun', 0, 0, 0);
  assert.ok(!a.alive);
  assert.equal(b.kills, 1);
  // The results screen is not a repair shop either.
  h.run(W.RESPAWN_MS / 1000 + 0.5, () => { h.input(a); h.input(b); });
  assert.ok(a.alive);
  h.room.phase = 'ended';
  strip(a); overField(a, AIRFIELDS[2], 90, 95, 100);
  const hp = a.hp;
  h.run(1, () => { h.input(a, { throttle: 0.3 }); h.input(b); });
  assert.equal(a.hp, hp);
});

test('landing: a gentle touchdown rolls to a stop, is resupplied faster, and can take off again; a hard one is a crash', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  const f = AIRFIELDS[2];
  strip(a);
  overField(a, f, 12, 75, f.length / 2 - 40);
  a.state.vel.y = -4;
  h.run(6, () => { h.input(a, { throttle: 0, buttons: BTN_BRAKE, pitch: a.state.pos.y > f.elev + GEAR_HEIGHT + 1.5 ? -0.12 : 0 }); h.input(b); });
  assert.ok(a.alive, 'touched down without crashing');
  assert.ok(a.landed && Math.abs(a.state.pos.y - (f.elev + GEAR_HEIGHT)) < 0.01, `on its wheels (y ${a.state.pos.y})`);
  h.run(8, () => { h.input(a, { throttle: 0, buttons: BTN_BRAKE }); h.input(b); });
  assert.ok(a.state.vel.length() < 2, `rolled to a stop (${a.state.vel.length()})`);
  assert.ok(runwayAt(a.state.pos.x, a.state.pos.z), 'still on the runway');
  assert.ok(a.hp > a.def.hp * 0.9, 'repaired quickly on the ground');
  // Take off again.
  h.run(9, () => { h.input(a, { throttle: 1, pitch: a.state.vel.length() > a.def.minSpeed * 1.4 && a.state.vel.y < 12 ? 0.3 : 0 }); h.input(b); });
  assert.ok(a.alive && a.state.pos.y > f.elev + 40, `airborne again (y ${a.state.pos.y})`);

  // Diving into the runway is still fatal, and so is landing upside down.
  overField(a, f, 30, 120, 0);
  a.state.vel.set(0, -60, -100);
  h.run(1.5, () => { h.input(a, { pitch: -1 }); h.input(b); });
  assert.ok(!a.alive, 'hard impact destroys the aircraft');

  // The step itself: deterministic and only on a runway.
  const s = createFlightState(), def = aircraftDef(0);
  s.pos.set(f.x + 400, terrainHeight(f.x + 400, f.z) + 1, f.z); s.vel.set(0, -1, -60);
  assert.equal(runwayRoll(s, DT), false, 'grass far from the runway does not hold an aircraft');
  s.pos.set(f.x, f.elev + 1, f.z); s.vel.set(0, -3, -60); s.quat.identity();
  assert.equal(runwayRoll(s, DT), true);
  assert.equal(s.pos.y, f.elev + GEAR_HEIGHT);
  stepFlight(s, { pitch: 0, yaw: 0, roll: 0, throttle: 0, brake: false }, def, DT);
});

test('resupply: anti-aircraft guns leave an aircraft being serviced alone, but not one that is fighting', () => {
  const h = harness('ffa');
  const a = h.join('A'), b = h.join('B');
  h.run(2.5, () => { h.input(a); h.input(b); });
  const f = AIRFIELDS[0];
  b.state.pos.set(4000, 2500, 4000);
  // Slow and low along the runway for twenty seconds: never hit.
  strip(a);
  let hits = 0;
  for (let pass = 0; pass < 2; pass++) {
    overField(a, f, 90, 95);
    h.run(9, () => { h.input(a, { throttle: a.state.vel.length() > 100 ? 0.1 : 0.6, pitch: a.state.pos.y < f.elev + 80 ? 0.2 : 0 }); b.state.pos.set(4000, 2500, 4000); h.input(b); });
  }
  assert.ok(a.alive && a.hp >= a.def.hp * 0.99, `repaired in peace (${a.hp})`);
  assert.ok(!h.events.some((e) => e.k === 'flak'), 'no flak at a peaceful visitor');
  // Using weapons over the same field: the guns open up, and keep firing for a while after the last shot.
  for (let pass = 0; pass < 6 && a.alive; pass++) {
    overField(a, f, 250, 150);
    a.hp = a.def.hp;
    const hp = a.hp;
    h.run(4, () => { h.input(a, { throttle: 1, buttons: pass === 0 ? BTN_FIRE : 0 }); b.state.pos.set(4000, 2500, 4000); h.input(b); });
    if (a.hp < hp) hits++;
  }
  assert.ok(hits >= 2, `an aircraft that opens fire is engaged (${hits} passes hit)`);
});

test('resupply: a damaged AI pilot flies home, is repaired without crashing, and enemies are not served', { timeout: 120_000 }, () => {
  let repaired = 0, crashed = 0;
  for (const code of ['HOME1', 'HOME2', 'HOME3', 'HOME4']) {
    const h = harness('tdm', code, true);
    const me = h.join('Human');
    h.run(4, () => h.input(me));
    const bot = [...h.room.players.values()].find((p) => p.bot && p.alive && p.team !== me.team)!;
    assert.ok(bot, 'an AI pilot on the other team');
    // Everyone else far away and out of the fight.
    const park = (): void => {
      for (const o of h.room.players.values()) if (o !== bot && o.alive) { o.state.pos.set(o.team === bot.team ? 0 : -4200 * (bot.team === 1 ? 1 : -1) * -1, 2600, -4300 + o.id * 250); o.state.vel.set(0, 0, -120); o.state.quat.identity(); o.protectUntil = h.room.time + 5000; }
    };
    const home = AIRFIELDS[bot.team];
    bot.state.pos.set(home.x + (bot.team === 0 ? 1500 : -1500), 900, home.z + 1800); bot.state.quat.identity(); bot.state.vel.set(0, 0, -150);
    bot.hp = bot.def.hp * 0.25; bot.missiles = 0; bot.flares = 0; bot.bot!.supplyAt = 0; bot.bot!.thinkAt = 0; bot.protectUntil = 0;
    const deaths = bot.deaths;
    for (let i = 0; i < 60 * 30 && bot.hp < bot.def.hp * 0.9 && bot.deaths === deaths; i++) { park(); h.input(me); h.room.tick(); }
    if (bot.deaths > deaths) crashed++;
    else if (bot.hp >= bot.def.hp * 0.9) repaired++;
  }
  assert.equal(repaired, 4, `AI pilots get themselves repaired (${repaired}/4)`);
  assert.equal(crashed, 0, `without coming to grief (${crashed}/4)`);
});
