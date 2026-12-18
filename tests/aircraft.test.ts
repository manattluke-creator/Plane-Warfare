/** Aircraft classes, their traits and the unlock rules. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AIRCRAFT, CLASSES, PLANES, boostedDef, cleanOwned, flaresOf, ownsAircraft, upgradedDef } from '../src/shared/aircraft.ts';
import { botAircraft } from '../src/shared/bots.ts';
import { BTN_BOOST, NO_TARGET, PF_BOOST, decodeSnapshot, encodeInput, type InputPacket, type Snapshot } from '../src/shared/protocol.ts';
import { RANKS } from '../src/shared/ranks.ts';
import { DT, GameRoom, type Player } from '../src/shared/room.ts';
import { SKINS } from '../src/shared/skins.ts';
import { LIVERY } from '../src/client/render/models.ts';
import { mergeGuest, profileBody, profileFrom } from '../server/profile.ts';

test('roster: fifteen aircraft in five classes, every one distinct, the original five free for everybody', () => {
  assert.ok(AIRCRAFT.length >= 15);
  assert.deepEqual(AIRCRAFT.slice(0, 5).map((a) => a.key), ['skylance', 'razorwing', 'ironhide', 'nightshade', 'stormcrow'], 'the original aircraft keep their ids');
  for (const a of AIRCRAFT.slice(0, 5)) assert.deepEqual([a.price, a.rank], [0, 0], `${a.name} stays free`);
  AIRCRAFT.forEach((a, i) => assert.equal(a.id, i));
  assert.equal(new Set(AIRCRAFT.map((a) => a.key)).size, AIRCRAFT.length);
  assert.equal(new Set(AIRCRAFT.map((a) => a.name)).size, AIRCRAFT.length);
  // Every class a pilot can buy into offers a choice; event aircraft are rewards, one per event.
  for (const c of CLASSES) assert.ok(AIRCRAFT.filter((a) => a.cls === c.id).length >= (c.id === 'event' ? 1 : 2), `${c.plural}: at least two to choose from`);
  // No two aircraft handle alike.
  const sig = (a: (typeof AIRCRAFT)[number]): string => [a.maxSpeed, a.pitchRate, a.rollRate, a.hp, a.missiles, a.bombs].join('/');
  assert.equal(new Set(AIRCRAFT.map(sig)).size, AIRCRAFT.length);
  for (const a of AIRCRAFT) {
    assert.ok(LIVERY[a.key], `${a.name} has a model and factory paint`);
    assert.ok(a.pylons.length >= 1 && a.pylons.length <= 4, 'pylons fit the four-bit wire format');
    if (a.ship) { const full = upgradedDef(a, [5, 5, 5, 5, 5, 5, 5, 5, 5]); assert.ok(full.missiles <= 255 && full.bombs <= 255 && full.gun.ammo <= 65535 && full.hp <= 65535, 'a warship\'s stores fit the wire format when fully upgraded'); }
    else assert.ok(a.missiles + 3 <= 15 && a.bombs + 3 <= 31, 'stores fit the wire format when fully upgraded');
    assert.ok(a.rank >= 0 && a.rank < RANKS.length);
    if (a.price > 0) assert.ok(a.price >= 500 && a.price <= (a.ship ? 5000 : 3500) && a.rank >= 1, `${a.name}: priced and ranked within reach`);
  }
  assert.ok(SKINS.length >= 10, 'ten paint schemes apply to every aircraft');
});

test('classes: every aircraft of a class has that class trait, and nobody else does', () => {
  for (const a of AIRCRAFT) {
    assert.equal((a.lockRate ?? 1) > 1, a.cls === 'fighter', `${a.name} lock rate`);
    assert.equal(!!a.boost, a.cls === 'interceptor', `${a.name} afterburner`);
    assert.equal((a.blast ?? 1) > 1 && flaresOf(a) > 4, a.cls === 'bomber', `${a.name} bomb bay`);
    assert.equal((a.aaTaken ?? 1) < 1 && (a.groundGun ?? 1) > 1, a.cls === 'attack', `${a.name} armour`);
    // An event aircraft is a multirole in all but name, and shares its trait.
    assert.equal((a.supplyRate ?? 1) > 1, a.cls === 'multirole' || a.cls === 'event', `${a.name} turnaround`);
  }
});

test('balance: no paid aircraft beats a cheaper one of its class at everything', () => {
  const figures = (a: (typeof AIRCRAFT)[number]): number[] => [a.maxSpeed, a.pitchRate, a.rollRate, a.hp, a.gun.damage * a.gun.rpm, a.missiles, a.bombs];
  for (const a of PLANES) for (const b of PLANES) {
    if (a === b || a.price <= b.price) continue;
    const fa = figures(a), fb = figures(b);
    assert.ok(fa.some((v, i) => v < fb[i]), `the ${a.name} (${a.price}) gives something up against the ${b.name} (${b.price})`);
  }
  // Upgrades stay modest on the new aircraft too.
  for (const a of PLANES) {
    const full = upgradedDef(a, [5, 5, 5, 5, 5, 5, 5, 5, 5]);
    assert.ok(full.maxSpeed / a.maxSpeed < 1.08 && full.hp / a.hp <= 1.21);
  }
});

function room1(aircraft: number) {
  const snaps = new Map<number, Snapshot>();
  const room = new GameRoom({ code: 'AIR01', name: 'Air', mode: 'ffa', isPublic: false }, (pid, msg) => {
    if (typeof msg !== 'string') { const s = decodeSnapshot(msg); if (s) snaps.set(pid, s); }
  });
  const p = room.addPlayer('Pilot', aircraft)!;
  let seq = 0;
  const input = (o: Partial<InputPacket> = {}): void => {
    room.receiveInput(p.id, new DataView(encodeInput({ seq: ++seq, viewTime: room.time, pitch: 0, yaw: 0, roll: 0, throttle: 1, buttons: 0, target: NO_TARGET, ...o })));
  };
  const run = (secs: number, o: Partial<InputPacket> = {}): void => { for (let i = 0; i < Math.round(secs / DT); i++) { input(o); room.tick(); } };
  return { room, p, snaps, input, run };
}
const level = (p: Player): void => { p.state.pos.set(0, 1500, 0); p.state.quat.set(0, 0, 0, 1); p.state.vel.set(0, 0, -p.def.maxSpeed); p.state.ang.set(0, 0, 0); };

test('afterburner: an interceptor outruns its own top speed for four seconds, then has to cool down', () => {
  const key = AIRCRAFT.find((a) => a.key === 'razorwing')!, h = room1(key.id);
  h.run(0.5);
  level(h.p);
  h.run(3);
  const cruise = h.p.state.vel.length();
  assert.ok(cruise <= key.maxSpeed * 1.02, 'level flight tops out at the listed speed');
  h.input({ buttons: BTN_BOOST }); h.room.tick();
  assert.ok(h.p.boost > 0, 'lit');
  h.run(3);
  const lit = h.p.state.vel.length();
  assert.ok(lit > key.maxSpeed * 1.1, `afterburner speed ${lit.toFixed(0)} against ${key.maxSpeed}`);
  assert.ok(((h.snaps.get(h.p.id)!.planes.find((q) => q.id === h.p.id)!.flags) & PF_BOOST) !== 0, 'other pilots see the burner');
  assert.ok(h.snaps.get(h.p.id)!.own!.boost > 0);
  h.run(1.5);
  assert.equal(h.p.boost, 0);
  assert.ok(h.p.boostCd > 10, 'cooling');
  h.run(1, { buttons: BTN_BOOST });
  assert.equal(h.p.boost, 0, 'cannot relight while cooling');
  h.run(16);
  h.input({ buttons: BTN_BOOST }); h.room.tick();
  assert.ok(h.p.boost > 0, 'ready again after the cool-down');
  assert.equal(boostedDef(AIRCRAFT[0]), AIRCRAFT[0], 'aircraft without a burner are unchanged');

  // Anything that is not an interceptor ignores the button.
  const f = room1(0);
  f.run(0.5);
  f.run(1, { buttons: BTN_BOOST });
  assert.equal(f.p.boost, 0);
});

test('bombers carry six flares; AI pilots fly aircraft that can dogfight', () => {
  const anvil = AIRCRAFT.find((a) => a.key === 'anvil')!, h = room1(anvil.id);
  h.run(0.5);
  assert.equal(h.p.flares, 6);
  for (let r = 0; r < 1; r += 0.01) assert.notEqual(AIRCRAFT[botAircraft(r)].cls, 'bomber');
});

test('ownership: only bought aircraft are listed, saves without the list are untouched, a merged guest keeps every aircraft', () => {
  assert.ok(AIRCRAFT.slice(0, 5).every((a) => ownsAircraft(a, null) && ownsAircraft(a, [])));
  const paid = AIRCRAFT.filter((a) => a.price > 0);
  assert.ok(paid.every((a) => !ownsAircraft(a, []) && ownsAircraft(a, [a.key])));
  assert.deepEqual(cleanOwned(['skylance', 'anvil', 'anvil', 'nope', 7, 'sabretooth']), ['sabretooth', 'anvil']);
  assert.deepEqual(cleanOwned('anvil'), []);

  // A save written before Batch 3 reads back exactly as it was, and is written out byte for byte the same.
  const old = { n: 4, c: 345, u: { skylance: [1, 0, 0, 0, 0, 0, 0, 0, 0] }, s: { kills: 3, deaths: 2, assists: 1, targets: 5, wins: 1, matches: 2, earned: 400, pvp: 1, best: 2, xp: 380, multi: 0 }, k: { skylance: [3, 1] } };
  const p = profileFrom('guest1', old, 100);
  assert.deepEqual([p.coins, p.up.skylance[0], p.stats.xp, p.k.skylance, p.o, p.pa], [345, 1, 380, [3, 1], [], {}]);
  const body = profileBody(p);
  assert.ok(!('o' in body) && !('pa' in body));
  // Upgrades gain a level-1 entry for Gun Lock Range, which did not exist when this save was written; nothing else changes.
  assert.deepEqual([body.c, body.u, body.s, body.k], [old.c, { skylance: [...old.u.skylance, 0] }, old.s, old.k]);

  const g = profileFrom('guest2', { n: 9, c: 900, o: ['anvil'], pa: { anvil: [2, 1, 30, 500] } }, 100);
  const a = profileFrom('acct', { n: 1, c: 250, o: ['marauder'], pa: { anvil: [1, 0, 0, 50], skylance: [4, 4, 0, 90] } }, 100);
  mergeGuest(a, g);
  assert.deepEqual(a.o, ['anvil', 'marauder']);
  assert.deepEqual(a.pa, { anvil: [3, 1, 30, 550], skylance: [4, 4, 0, 90] });
  assert.equal(JSON.stringify(profileFrom('x', profileBody(a), 100).o), JSON.stringify(a.o), 'the list survives a save and load');
});
