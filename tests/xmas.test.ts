/**
 * Operation: Save Santa, the Christmas event: when it is open, the route, the map, the raids, the room that
 * runs a journey (escort, raiders, winning and losing), the reward and who gets it, and the Santa Sleigh itself.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { AIRCRAFT, CLASSES, cleanOwned, grantEvent, ownsAircraft, upgradedDef } from '../src/shared/aircraft.ts';
import { ROLE_ESCORT, ROLE_HUNT, ROLE_RAID, botThink, newBot } from '../src/shared/bots.ts';
import { BATTLE_MAPS, EVENT_VILLAGES, MAP_HALF, MAP_INFO, SITES, battleMap, terrainHeight, useMap } from '../src/shared/map.ts';
import { mulberry32 } from '../src/shared/math.ts';
import { MODE_NAME, RF_VIP, isTeamMode, type ServerMessage } from '../src/shared/protocol.ts';
import { GameRoom, MAX_PLAYERS, TICK_RATE, type Player } from '../src/shared/room.ts';
import { fieldOpen } from '../src/shared/supply.ts';
import { COIN_KILL_BOT } from '../src/shared/weapons.ts';
import { SANTA_STOPS, WAVE_AT, XMAS, pathAt, raidDelay, raiderSlots, santaHp, santaPath, santaSeconds, waveFor, xmasOpen } from '../src/shared/xmas.ts';
import { UPDATES, updateDate } from '../src/client/updates.ts';

const SLEIGH = AIRCRAFT.find((a) => a.key === 'sleigh')!;
type Open = { players: Map<number, Player>; santa: Player | null; santaDist: number; wave: number; phase: string; winner: number; teamScores: [number, number];
  world(): Parameters<typeof botThink>[0]; stepPlayer(p: Player, b: number, pressed: number, t: number): void; kill(v: Player, from: number, w: string): void; tick(): void; time: number };

/** An event room with `people` in it; everything it sends and every reward it calls for is recorded. */
function escort(people: number, code = 'XMAS1') {
  const sent: { to: number; m: ServerMessage }[] = [], unlocks: [number, string][] = [], coins: [number, number, string][] = [];
  const room = new GameRoom({
    code, name: 'Santa escort', mode: 'xmas', isPublic: true, bots: false, map: 0, seasonal: () => true,
    onUnlock: (id, key) => unlocks.push([id, key]), onReward: (id, n, why) => coins.push([id, n, why]),
  }, (to, msg) => { if (typeof msg === 'string') sent.push({ to, m: JSON.parse(msg) as ServerMessage }); });
  const humans = Array.from({ length: people }, (_, i) => room.addPlayer(`P${i}`, 0)!);
  const r = room as unknown as Open;
  const run = (seconds: number): void => { for (let i = 0; i < seconds * TICK_RATE; i++) room.tick(); };
  const all = (): Player[] => [...r.players.values()];
  return { room, r, humans, sent, unlocks, coins, run, all };
}

test('event window: open now and through 5 January 2027 everywhere on Earth, closed before and after', () => {
  assert.equal(xmasOpen(Date.UTC(2026, 11, 17)), true);
  assert.equal(xmasOpen(Date.UTC(2027, 0, 5, 23, 59)), true);
  assert.equal(xmasOpen(Date.UTC(2027, 0, 6, 11, 59)), true, 'still 5 January in the last time zone');
  assert.equal(xmasOpen(Date.UTC(2027, 0, 6, 12, 0)), false);
  assert.equal(xmasOpen(Date.UTC(2026, 10, 30)), false);
  assert.equal(xmasOpen(Date.UTC(2027, 11, 20)), false, 'next year needs next year\'s dates');
  assert.equal(XMAS.label, 'Christmas 2026');
  assert.equal(MODE_NAME.xmas, 'Operation: Save Santa');
  assert.ok(isTeamMode('xmas'));
});

test('event map: a fifth map that only the event uses, all of it friendly, with eight villages on the route', () => {
  assert.equal(XMAS.map, BATTLE_MAPS, 'the event map comes after the battle maps');
  assert.equal(battleMap(XMAS.map), 0);
  const m = useMap(XMAS.map);
  assert.equal(MAP_INFO[XMAS.map].key, 'northpole');
  assert.equal(m.look.scenery, 'snow');
  assert.ok(m.lakes.length >= 20, 'frozen lakes and two rivers');
  const villages = SITES.filter((s) => s.kind === 'village');
  assert.equal(villages.length, 8);
  assert.equal(villages[0].name, 'North Pole Village');
  villages.forEach((v, i) => assert.deepEqual([v.x, v.z], [EVENT_VILLAGES[i][0], EVENT_VILLAGES[i][1]]));
  for (const s of SITES) { assert.equal(s.team, 0, `${s.name} is friendly`); assert.ok(s.targets.length > 0, `${s.name} is built`); }
  for (const a of m.airfields) { assert.ok(fieldOpen('xmas', 0, a), 'escorts may resupply'); assert.ok(!fieldOpen('xmas', 1, a), 'raiders may not'); }
  // A room of any other mode asked for the event map gets a battle map instead.
  const other = new GameRoom({ code: 'TDM01', name: 'x', mode: 'tdm', isPublic: true, map: XMAS.map }, () => { /* unheard */ });
  assert.equal(other.map, 0);
  assert.equal(other.capacity, MAX_PLAYERS);
  useMap(0);
});

test('route: from the North Pole to Yulestad, inside the map, clear of the ground all the way, eight to twelve minutes', () => {
  useMap(XMAS.map);
  const path = santaPath(terrainHeight), p = new Vector3(), d = new Vector3(), prev = new Vector3();
  const secs = santaSeconds(path);
  assert.ok(secs >= 8 * 60 && secs <= 12 * 60, `${(secs / 60).toFixed(1)} minutes`);
  pathAt(path, 0, p);
  assert.ok(Math.hypot(p.x - SANTA_STOPS[0][0], p.z - SANTA_STOPS[0][1]) < 5, 'starts over the North Pole');
  pathAt(path, path.length, p);
  const last = SANTA_STOPS[SANTA_STOPS.length - 1];
  assert.ok(Math.hypot(p.x - last[0], p.z - last[1]) < 60, 'ends over Yulestad');
  let near = SANTA_STOPS.map(() => Infinity);
  for (let s = 0; s <= path.length; s += 20) {
    pathAt(path, s, p, d);
    assert.ok(Math.abs(p.x) < MAP_HALF - 1000 && Math.abs(p.z) < MAP_HALF - 1000, 'well inside the combat area');
    assert.ok(p.y - terrainHeight(p.x, p.z) >= XMAS.clearance, `clear of the ground at ${s} m`);
    assert.ok(Math.abs(d.y) < 0.3, 'never steep');
    if (s > 0) assert.ok(p.distanceTo(prev) < 21, 'no jumps');
    prev.copy(p);
    near = near.map((n, i) => Math.min(n, Math.hypot(p.x - SANTA_STOPS[i][0], p.z - SANTA_STOPS[i][1])));
  }
  near.forEach((n, i) => assert.ok(n < 60, `passes over ${SANTA_STOPS[i][2]}`));
  useMap(0);
});

test('raids: nine of them, growing along the journey and with the party, within the twelve-aircraft room', () => {
  assert.equal(WAVE_AT.length, 9);
  for (let i = 1; i < WAVE_AT.length; i++) assert.ok(WAVE_AT[i] > WAVE_AT[i - 1] && WAVE_AT[i] < 1);
  assert.equal(1 + XMAS.escorts + raiderSlots(), MAX_PLAYERS, 'sleigh, six escorts and the raiders make twelve');
  for (let people = 1; people <= 6; people++) {
    const waves = WAVE_AT.map((_, k) => waveFor(k, people));
    for (let k = 1; k < waves.length; k++) { assert.ok(waves[k].count >= waves[k - 1].count); assert.ok(waves[k].skill >= waves[k - 1].skill); }
    for (const w of waves) {
      assert.ok(w.count >= 2 && w.aircraft.length === w.count && w.raiders >= 1 && w.raiders <= w.count);
      assert.ok(w.skill >= 0.3 && w.skill <= 0.85);
      for (const a of w.aircraft) assert.ok(AIRCRAFT[a] && !AIRCRAFT[a].event, 'raiders fly ordinary aircraft');
    }
    if (people > 1) {
      assert.ok(waveFor(8, people).count >= waveFor(8, people - 1).count, 'more people, more raiders');
      assert.ok(waveFor(4, people).skill > waveFor(4, people - 1).skill, 'and better ones');
      assert.ok(raidDelay(people) < raidDelay(people - 1), 'who turn on the sleigh sooner');
      assert.ok(santaHp(people) >= santaHp(people - 1));
    }
  }
  assert.deepEqual([waveFor(0, 1).count, waveFor(8, 1).count], [2, 5], 'a lone pilot meets two raiders first and five last');
});

test('Santa Sleigh: an event aircraft with guns, missiles and bombs, flying like a multirole, never free and never for sale', () => {
  assert.equal(SLEIGH.name, 'Santa Sleigh');
  assert.equal(SLEIGH.cls, 'event');
  assert.equal(SLEIGH.event, 'Christmas 2026');
  assert.ok(CLASSES.some((c) => c.id === 'event' && c.plural === 'Event aircraft'));
  assert.equal(SLEIGH.price, 0);
  assert.equal(ownsAircraft(SLEIGH, []), false, 'not owned until granted, though it has no price');
  assert.equal(ownsAircraft(SLEIGH, undefined), false);
  assert.equal(ownsAircraft(SLEIGH, ['sleigh']), true);
  assert.equal(ownsAircraft(AIRCRAFT[0], []), true, 'free aircraft stay free');
  assert.deepEqual(cleanOwned(['sleigh', 'nonsense', 'skylance', 'sleigh']), ['sleigh'], 'kept in a save, once');
  // Weapons and handling inside the range the multirole fighters span, give or take a tenth.
  assert.ok(SLEIGH.gun.damage > 0 && SLEIGH.gun.mounts.length >= 2 && SLEIGH.missiles >= 2 && SLEIGH.bombs >= 2 && SLEIGH.pylons.length >= 2);
  const multi = AIRCRAFT.filter((a) => a.cls === 'multirole');
  // (Missiles excepted since it gained Christmas Spirit: it carries one fewer than any multirole, to pay for the ability.)
  assert.equal(SLEIGH.missiles, Math.min(...AIRCRAFT.filter((a) => a.cls === 'multirole').map((a) => a.missiles)) - 1);
  for (const k of ['maxSpeed', 'accel', 'pitchRate', 'rollRate', 'hp', 'bombs'] as const) {
    const lo = Math.min(...multi.map((a) => a[k])), hi = Math.max(...multi.map((a) => a[k]));
    assert.ok(SLEIGH[k] >= lo * 0.9 && SLEIGH[k] <= hi * 1.1, `${k} ${SLEIGH[k]} is in the multirole range ${lo}..${hi}`);
  }
  assert.ok(SLEIGH.gun.damage * SLEIGH.gun.rpm < AIRCRAFT[0].gun.damage * AIRCRAFT[0].gun.rpm && SLEIGH.gun.damage === AIRCRAFT[0].gun.damage, 'the Skylance\'s guns, firing a little slower');
  assert.ok(upgradedDef(SLEIGH, [5, 5, 5, 5, 5, 5, 5, 5, 5, 9]).hp > SLEIGH.hp, 'it takes upgrades like any aircraft');
});

test('reward: given once, only for an event aircraft', () => {
  const owned = ['anvil'];
  assert.equal(grantEvent(owned, 'sleigh'), true);
  assert.deepEqual(owned, ['anvil', 'sleigh']);
  assert.equal(grantEvent(owned, 'sleigh'), false, 'a second win changes nothing');
  assert.equal(grantEvent(owned, 'leviathan'), false, 'aircraft that are sold cannot be given this way');
  assert.equal(grantEvent(owned, 'skylance'), false);
  assert.equal(grantEvent(owned, 'nothing'), false);
  assert.deepEqual(owned, ['anvil', 'sleigh']);
});

test('escort: one side of up to six people, AI wingmen in every empty seat, Santa on rails along the route', () => {
  const e = escort(1), { r } = e;
  e.run(4);
  assert.equal(r.phase, 'playing', 'one pilot is enough to set out');
  const santa = r.santa!;
  assert.ok(santa.santa && santa.alive && santa.aircraft === SLEIGH.id && santa.team === 0);
  assert.equal(santa.def.hp, santaHp(1));
  const wing = e.all().filter((p) => p.bot && !p.raider);
  assert.equal(wing.length, XMAS.escorts - 1);
  for (const w of wing) { assert.equal(w.team, 0); assert.equal(w.bot!.role, ROLE_ESCORT); assert.ok(!AIRCRAFT[w.aircraft].event); }
  assert.equal(e.humans[0].team, 0);
  assert.ok(e.humans[0].alive && e.humans[0].state.pos.distanceTo(santa.state.pos) < 900, 'people start beside the sleigh');
  // On rails: exactly where the route says, at the route's speed, whatever happens around it.
  const path = santaPath(terrainHeight), at = new Vector3();
  const d0 = r.santaDist;
  e.run(10);
  assert.ok(Math.abs(r.santaDist - d0 - XMAS.speed * 10) < 1);
  pathAt(path, r.santaDist, at);
  assert.ok(Math.hypot(santa.state.pos.x - at.x, santa.state.pos.z - at.z) < 0.01 && Math.abs(santa.state.pos.y - at.y) < 4);
  assert.ok(Math.abs(santa.state.vel.length() - XMAS.speed) < 0.01);
  // The roster marks the sleigh, and the room reports on it twice a second.
  const roster = e.sent.filter((s) => s.m.t === 'roster').pop()!.m as Extract<ServerMessage, { t: 'roster' }>;
  assert.equal(roster.p.filter((row) => (row[9] & RF_VIP) !== 0).length, 1);
  const status = e.sent.filter((s) => s.m.t === 'xmas').pop()!.m as Extract<ServerMessage, { t: 'xmas' }>;
  assert.deepEqual([status.id, status.max, status.len, status.waves], [santa.id, santaHp(1), path.length, 9]);
  assert.ok(status.hp === santaHp(1) && status.d > 0);
  // More people: fewer wingmen, never more than six pilots, and a seventh is turned away.
  const full = escort(6, 'XMAS6');
  full.run(3);
  assert.equal(full.all().filter((p) => p.bot && !p.raider).length, 0);
  assert.equal(full.room.addPlayer('Seventh', 0), null);
  assert.equal(full.room.capacity, 6);
  assert.equal(full.r.santa!.def.hp, santaHp(6));
  useMap(0);
});

test('raiders: arrive with each raid on the other side, a few at a time, fight the escort first and then go for the sleigh', () => {
  const e = escort(1, 'RAID1'), { r } = e;
  e.run(3);
  const path = santaPath(terrainHeight);
  assert.equal(e.all().filter((p) => p.raider).length, 0, 'none before the first raid');
  r.santaDist = WAVE_AT[0] * path.length - 20;
  e.run(4);
  assert.equal(r.wave, 1);
  const raiders = e.all().filter((p) => p.raider);
  assert.equal(raiders.length, waveFor(0, 1).count);
  const santa = r.santa!;
  for (const x of raiders) {
    assert.equal(x.team, 1);
    assert.ok([ROLE_RAID, ROLE_HUNT].includes(x.bot!.role));
    assert.ok(x.bot!.raidAt > r.time, 'not on the sleigh at once');
    assert.ok(x.state.pos.distanceTo(santa.state.pos) > 1500, 'they come from a distance');
    assert.ok(Math.abs(x.state.pos.x) < MAP_HALF && Math.abs(x.state.pos.z) < MAP_HALF && x.state.pos.y > terrainHeight(x.state.pos.x, x.state.pos.z) + 200);
  }
  assert.ok(e.sent.some((s) => s.m.t === 'ev' && s.m.e.some((ev) => ev.k === 'wave' && ev.n === 1)), 'the raid is announced');
  assert.ok(raiders.some((x) => x.bot!.role === ROLE_RAID));
  // Several raids at once still leave the room at twelve aircraft.
  r.santaDist = WAVE_AT[5] * path.length;
  let most = 0;
  for (let i = 0; i < 30; i++) { e.run(1); most = Math.max(most, e.all().filter((p) => p.raider).length, 0); assert.ok(r.players.size <= MAX_PLAYERS); }
  assert.equal(most, raiderSlots());
  // A raider shot down is gone for good, pays the event's small bounty, and the count of raiders left falls.
  const before = (e.sent.filter((s) => s.m.t === 'xmas').pop()!.m as Extract<ServerMessage, { t: 'xmas' }>).left;
  const victim = e.all().find((p) => p.raider && p.alive)!;
  e.humans[0].activeTicks = 9999;
  r.kill(victim, e.humans[0].id, 'gun');
  assert.deepEqual(e.coins.filter((c) => c[2] === 'kill').pop(), [e.humans[0].id, XMAS.killCoins, 'kill']);
  assert.ok(XMAS.killCoins < COIN_KILL_BOT, 'less than an AI pilot pays elsewhere');
  e.run(4);
  assert.ok(!r.players.has(victim.id) || r.players.get(victim.id) !== victim, 'taken off the roster, not respawned');
  const after = (e.sent.filter((s) => s.m.t === 'xmas').pop()!.m as Extract<ServerMessage, { t: 'xmas' }>).left;
  assert.equal(after, before - 1);
  assert.ok(r.teamScores[0] >= 1);
  useMap(0);
});

test('winning: the sleigh arrives, the escort wins, and the reward goes once to each pilot who is there and really flew', () => {
  const e = escort(3, 'WIN01'), { r } = e, [flew, idle, left] = e.humans;
  e.run(3);
  const path = santaPath(terrainHeight);
  flew.activeTicks = XMAS.minActive * TICK_RATE;
  idle.activeTicks = XMAS.minActive * TICK_RATE - 1;
  left.activeTicks = 99999;
  e.room.disconnect(left.id);
  r.santaDist = path.length - 100;
  e.run(4);
  assert.equal(r.phase, 'ended');
  assert.equal(r.winner, 0);
  assert.deepEqual(e.unlocks, [[flew.id, 'sleigh']], 'not the idle pilot, not the one who left');
  const end = e.sent.filter((s) => s.m.t === 'xmas').pop()!.m as Extract<ServerMessage, { t: 'xmas' }>;
  assert.equal(end.d, path.length);
  // Voted for again, the next journey starts from the North Pole, with no raiders left over, and can be won again;
  // the room asks again, and it is the profile that refuses a second copy (see the reward test).
  e.room.vote(flew.id, 'mode', 'xmas');
  e.run(10.5);
  e.room.vote(flew.id, 'map', XMAS.map);
  e.run(11);
  assert.equal(r.phase, 'playing');
  assert.ok(r.santaDist < 200 && r.wave === 0 && r.santa!.alive && r.santa!.hp === r.santa!.def.hp);
  assert.equal(e.all().filter((p) => p.raider).length, 0);
  assert.equal(flew.activeTicks, 0, 'activity is counted afresh each journey');
  useMap(0);
});

test('losing: the sleigh has one life; shot down, the raiders win, nothing is unlocked, and it cannot be hurt by its own side', () => {
  const e = escort(1, 'LOSE1'), { r } = e, me = e.humans[0];
  e.run(5);
  const santa = r.santa!, hp = santa.hp;
  // Friendly fire: the pilot empties the guns into the sleigh from behind.
  me.state.pos.copy(santa.state.pos).addScaledVector(santa.state.vel, -3);
  me.state.quat.copy(santa.state.quat); me.state.vel.copy(santa.state.vel).multiplyScalar(2);
  for (let i = 0; i < 20; i++) { r.stepPlayer(me, 1, 1, 255); e.room.tick(); }
  assert.equal(santa.hp, hp, 'bullets from its own escort pass through');
  me.activeTicks = 99999;
  r.kill(santa, -1, 'gun');
  assert.equal(r.phase, 'ended');
  assert.equal(r.winner, 1);
  assert.deepEqual(e.unlocks, []);
  e.run(6);
  assert.ok(!santa.alive, 'no respawn during the results');
  // When everyone leaves, the journey is abandoned and the room goes quiet.
  e.run(8);
  e.room.removePlayer(me.id);
  e.run(8);
  assert.equal(r.phase, 'warmup');
  assert.equal(e.all().filter((p) => p.bot).length, 0);
  useMap(0);
});

test('a lone pilot who flies no better than an AI wingman can bring Santa home', { timeout: 240_000 }, () => {
  let wins = 0;
  const report: string[] = [];
  for (const code of ['SOLO1', 'SOLO2', 'SOLO3']) {
    const e = escort(1, code), { r } = e, me = e.humans[0], rnd = mulberry32(code.charCodeAt(4) * 7919);
    const brain = newBot(rnd);
    brain.role = ROLE_ESCORT; brain.skill = 0.7; brain.bomber = false;
    let low = 1, most = 0;
    for (let t = 0; t < 14 * 60 * TICK_RATE && r.phase !== 'ended'; t++) {
      if (me.alive) { const pressed = botThink(r.world(), me, brain); r.stepPlayer(me, me.buttons, pressed, me.wantTarget); me.activeTicks++; }
      e.room.tick();
      if (r.santa?.alive) low = Math.min(low, r.santa.hp / r.santa.def.hp);
      most = Math.max(most, r.players.size);
    }
    assert.equal(r.phase, 'ended', 'the journey ends one way or the other');
    assert.ok(most <= MAX_PLAYERS);
    assert.equal(r.wave, 9, 'all nine raids were flown');
    if (r.winner === 0) { wins++; assert.deepEqual(e.unlocks, [[me.id, 'sleigh']]); } else assert.deepEqual(e.unlocks, []);
    report.push(`${code}: ${r.winner === 0 ? 'won' : 'lost'}, sleigh down to ${Math.round(low * 100)}%, ${r.teamScores[0]} raiders shot down`);
  }
  assert.ok(wins >= 2, report.join('; '));
  useMap(0);
});

test('update log: newest first, complete entries, the Christmas Update among them', () => {
  assert.ok(UPDATES.length >= 8);
  const num = (v: string): number => Number(v.split('.')[0]) * 1000 + Number(v.split('.')[1] ?? 0);
  UPDATES.forEach((u, i) => {
    assert.match(u.version, /^\d+\.\d+$/);
    assert.match(u.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(u.title.length > 2 && (u.features?.length ?? 0) + (u.improvements?.length ?? 0) + (u.fixes?.length ?? 0) > 0, `${u.title} says what changed`);
    if (i > 0) { assert.ok(num(u.version) < num(UPDATES[i - 1].version), 'versions fall'); assert.ok(u.date <= UPDATES[i - 1].date, 'dates never rise'); }
  });
  // Later updates go above it; the Christmas Update stays in the history.
  const top = UPDATES.find((u) => u.title === 'The Christmas Update')!, text = JSON.stringify(top);
  assert.ok(top && top.version === '2.0');
  for (const must of ['Operation: Save Santa', 'Santa Sleigh', 'North Pole Run', 'Festive main menu', 'limited-time', '5 January 2027']) assert.ok(text.includes(must), `mentions ${must}`);
  assert.ok((top.improvements?.length ?? 0) > 0 && (top.fixes?.length ?? 0) > 0, 'recent improvements and fixes are listed');
  assert.equal(updateDate('2026-12-17'), '17 December 2026');
  assert.equal(UPDATES[UPDATES.length - 1].title, 'Launch');
});
