import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { AIRCRAFT } from '../src/shared/aircraft.ts';
import { BOT_FILL, bombImpact } from '../src/shared/bots.ts';
import { MAP_HALF, terrainHeight } from '../src/shared/map.ts';
import { missionKind } from '../src/shared/missions.ts';
import { BTN_ASSIST, BTN_FIRE, NO_TARGET, RF_DRONE, encodeInput, type GameEvent, type GameMode, type InputPacket, type RewardReason, type RosterRow } from '../src/shared/protocol.ts';
import { DT, GameRoom, MAX_PLAYERS, type Player } from '../src/shared/room.ts';
import * as W from '../src/shared/weapons.ts';

function world(mode: GameMode, bots: boolean, code = 'BOTS1') {
  const events: GameEvent[] = [], rewards: { pid: number; n: number; why: RewardReason }[] = [];
  let roster: RosterRow[] = [];
  const room = new GameRoom({ code, name: 'Bots', mode, isPublic: true, bots, onReward: (pid, n, why) => rewards.push({ pid, n, why }) }, (pid, msg) => {
    if (typeof msg !== 'string') return;
    const m = JSON.parse(msg);
    if (m.t === 'ev' && pid === first) events.push(...m.e);
    if (m.t === 'roster') roster = m.p;
  });
  let first = -1;
  const seq = new Map<number, number>();
  const input = (p: Player, o: Partial<InputPacket> = {}): void => {
    const n = (seq.get(p.id) ?? 0) + 1; seq.set(p.id, n);
    room.receiveInput(p.id, new DataView(encodeInput({ seq: n, viewTime: room.time, pitch: 0, yaw: 0, roll: 0, throttle: 0.8, buttons: 0, target: NO_TARGET, ...o })));
  };
  const join = (name: string): Player => { const p = room.addPlayer(name, 0)!; assert.ok(p, 'room has space'); if (first < 0) first = p.id; return p; };
  const run = (seconds: number, each?: () => void): void => { for (let i = 0; i < Math.round(seconds / DT); i++) { each?.(); room.tick(); } };
  const people = (): Player[] => [...room.players.values()].filter((p) => !p.drone);
  const bots_ = (): Player[] => [...room.players.values()].filter((p) => p.bot);
  return { room, events, rewards, input, join, run, people, bots: bots_, roster: () => roster };
}

test('AI pilots: fill a quiet public room to six, make way for people, and come back when they leave', () => {
  const w = world('ffa', true);
  w.run(1);
  assert.equal(w.bots().length, 0, 'an empty room has no AI');
  const humans: Player[] = [w.join('P1')];
  w.run(1, () => humans.forEach((p) => w.input(p)));
  assert.equal(w.bots().length, BOT_FILL - 1);
  assert.equal(w.room.phase, 'playing', 'one person and AI opponents make a match');
  assert.ok(w.bots().every((b) => b.name.startsWith('Bot ') && b.drone), 'named as bots');
  assert.equal(new Set(w.bots().map((b) => b.name)).size, BOT_FILL - 1, 'distinct names');
  assert.ok(w.roster().filter((r) => r[9] & RF_DRONE).length === BOT_FILL - 1 && w.roster().filter((r) => !(r[9] & RF_DRONE)).length === 1, 'flagged as AI in the roster every client receives');
  for (let n = 2; n <= MAX_PLAYERS; n++) {
    humans.push(w.join(`P${n}`));
    w.run(1, () => humans.forEach((p) => w.input(p)));
    assert.equal(w.bots().length, Math.max(0, BOT_FILL - n), `${n} people`);
    assert.ok(w.room.players.size <= MAX_PLAYERS);
  }
  assert.equal(w.room.addPlayer('Thirteen', 0), null, 'still twelve people at most');
  while (humans.length > 2) w.room.removePlayer(humans.pop()!.id);
  w.run(1, () => humans.forEach((p) => w.input(p)));
  assert.equal(w.bots().length, BOT_FILL - 2, 'AI return when people leave');
  for (const p of humans) w.room.removePlayer(p.id);
  w.run(1);
  assert.equal(w.bots().length, 0, 'and all go when the room empties');
  assert.equal(w.room.phase, 'warmup');

  const priv = world('ffa', false, 'NOBOT');
  const solo = priv.join('Solo');
  priv.run(2, () => priv.input(solo));
  assert.equal(priv.bots().length, 0, 'rooms created without AI never get any');
  assert.equal(priv.room.phase, 'warmup');
});

test('AI pilots: team games stay even as people come and go', () => {
  const w = world('tdm', true, 'TEAMS');
  const humans: Player[] = [];
  const sizes = (): [number, number] => [0, 1].map((t) => [...w.room.players.values()].filter((p) => p.team === t && !p.fleet).length) as [number, number];
  for (let n = 1; n <= 9; n++) {
    humans.push(w.join(`P${n}`));
    w.run(1.2, () => humans.forEach((p) => w.input(p)));
    const [a, b] = sizes();
    assert.ok(Math.abs(a - b) <= 1, `${n} people: teams ${a} v ${b}`);
    assert.equal(a + b, Math.max(n, BOT_FILL));
  }
  // Everyone on one side leaves.
  for (const p of humans.filter((h) => h.team === 0)) { w.room.removePlayer(p.id); humans.splice(humans.indexOf(p), 1); }
  w.run(2.5, () => humans.forEach((p) => w.input(p)));
  const [a, b] = sizes();
  const small = a <= b ? 0 : 1;
  assert.ok(Math.abs(a - b) <= 1 || w.bots().every((p) => p.team === small), `after one side left: ${a} v ${b}, with every AI pilot on the smaller side`);
  assert.ok(w.bots().length > 0);
});

test('AI pilots: make up the numbers when the people in a team game are lopsided, and newcomers join the side that is behind', () => {
  const w = world('tdm', true, 'UNEVN');
  const humans: Player[] = [];
  const count = (t: number, f: (p: Player) => boolean): number => [...w.room.players.values()].filter((p) => p.team === t && !p.fleet && f(p)).length;
  const fly = (s = 1.2): void => w.run(s, () => humans.forEach((p) => w.input(p)));
  for (let n = 1; n <= 8; n++) { humans.push(w.join(`P${n}`)); fly(); }
  assert.equal(w.bots().length, 0, 'eight people, four a side, need no AI');
  // Three of one side leave: 4 v 1.
  for (const p of humans.filter((h) => h.team === 1).slice(0, 3)) { w.room.removePlayer(p.id); humans.splice(humans.indexOf(p), 1); }
  fly(2.5);
  assert.equal(count(0, (p) => !p.drone), 4); assert.equal(count(1, (p) => !p.drone), 1);
  assert.equal(w.bots().length, 3, 'three AI pilots fill the gap');
  assert.ok(w.bots().every((b) => b.team === 1), 'all on the short side');
  assert.equal(count(0, () => true), count(1, () => true));
  // A newcomer joins the side with fewer people and takes an AI pilot's place.
  const late = w.join('Late'); humans.push(late); fly(2.5);
  assert.equal(late.team, 1);
  assert.equal(w.bots().length, 2);
  assert.equal(count(0, () => true), 4); assert.equal(count(1, () => true), 4);
  // With equal numbers of people, the next person joins the side that is losing.
  for (const p of humans.filter((h) => h.team === 0).slice(0, 2)) { w.room.removePlayer(p.id); humans.splice(humans.indexOf(p), 1); }
  fly(2.5);
  assert.deepEqual([count(0, (p) => !p.drone), count(1, (p) => !p.drone)], [2, 2]);
  w.room.teamScores[0] = 9; w.room.teamScores[1] = 3;
  assert.equal(w.join('Behind').team, 1, 'joins the trailing side');
  // A parked (disconnected) slot does not make its side look full.
  const t = world('tdm', true, 'PARKD');
  const a = t.join('A'), b = t.join('B');
  assert.notEqual(a.team, b.team);
  t.room.disconnect(a.id);
  assert.equal(t.join('C').team, a.team, 'takes the place of the pilot who dropped');
});

test('AI pilots: fly, fight, launch missiles, bomb, and stay inside the map without hitting the ground', { timeout: 120_000 }, () => {
  const w = world('ffa', true, 'FIGHT');
  const me = w.join('Human');
  let maxSpeedRatio = 0, assistUsed = false, outside = 0;
  const t0 = performance.now();
  let ticks = 0;
  w.run(240, () => {
    w.input(me, { roll: 0.05 });
    ticks++;
    for (const b of w.bots()) {
      if (!b.alive) continue;
      maxSpeedRatio = Math.max(maxSpeedRatio, b.state.vel.length() / b.def.maxSpeed);
      if (b.buttons & BTN_ASSIST) assistUsed = true;
      if (Math.abs(b.state.pos.x) > MAP_HALF || Math.abs(b.state.pos.z) > MAP_HALF) outside++;
      assert.ok(Math.abs(b.input.pitch) <= 1 && Math.abs(b.input.roll) <= 1 && Math.abs(b.input.yaw) <= 1 && b.input.throttle <= 1, 'controls within the same limits as a player');
    }
    if (w.room.phase === 'ended') { /* results screen: carry on into the next match */ }
  });
  const msPerTick = (performance.now() - t0) / ticks;
  const botIds = new Set(w.bots().map((b) => b.id));
  const kills = w.events.filter((e) => e.k === 'kill') as Extract<GameEvent, { k: 'kill' }>[];
  const byBots = kills.filter((k) => botIds.has(k.killer)), lost = kills.filter((k) => botIds.has(k.victim) && (k.w === 'crash' || k.w === 'boundary') && k.killer < 0);
  const launches = w.events.filter((e) => e.k === 'launch' && botIds.has(e.id)).length;
  const bombs = w.events.filter((e) => e.k === 'bomb' && botIds.has(e.o)).length;
  const wrecked = w.events.filter((e) => e.k === 'tdead').length;
  console.log(`    bots over 4 simulated minutes: ${byBots.length} kills (${byBots.filter((k) => k.w === 'gun').length} gun, ${byBots.filter((k) => k.w === 'missile').length} missile), ${launches} missiles launched, ${bombs} bombs dropped, ${wrecked} ground targets destroyed, ${lost.length} crashes or boundary losses, ${outside} bot-ticks outside the map; ${msPerTick.toFixed(3)} ms per tick with ${BOT_FILL - 1} AI`);
  assert.ok(byBots.length >= 3, 'they shoot aircraft down');
  assert.ok(launches >= 1, 'they launch missiles');
  assert.ok(bombs >= 2 && wrecked >= 1, 'they bomb ground targets');
  assert.ok(lost.length <= 6, 'they rarely crash or wander off');
  assert.equal(assistUsed, false, 'no aim assist');
  assert.ok(maxSpeedRatio < 1.6, 'no faster than the airframe allows in a dive');
  assert.ok(msPerTick < 1.5, 'cheap enough for the free server');
  const skills = w.bots().map((b) => b.bot!.skill);
  assert.ok(skills.every((s) => s >= 0.3 && s <= 0.85) && Math.max(...skills) - Math.min(...skills) > 0.08, 'skill varies between pilots');
  for (const b of w.bots()) { assert.equal(b.def.hp, AIRCRAFT[b.aircraft].hp); assert.equal(b.def.maxSpeed, AIRCRAFT[b.aircraft].maxSpeed); assert.equal(b.upgrades, null); }
});

test('AI pilots: weaker guns than a person, imperfect aim, and they break when a missile is on them', () => {
  const w = world('ffa', true, 'FAIR1');
  const me = w.join('Human');
  w.run(4, () => w.input(me));
  const bot = w.bots().find((b) => b.alive)!;
  // The same aircraft firing the same gun: an AI pilot's rounds carry less damage, and are never guided.
  const priv = w.room as unknown as { fireBullet(p: Player, def: Player['def'], seek?: number): void; bullets: { owner: number; dmg: number; seek: number }[] };
  bot.def = me.def;
  priv.bullets.length = 0;
  priv.fireBullet(me, me.def); priv.fireBullet(bot, bot.def);
  const [mine, theirs] = priv.bullets;
  assert.equal(mine.dmg, me.def.gun.damage);
  assert.ok(Math.abs(theirs.dmg - me.def.gun.damage * W.BOT_DAMAGE) < 1e-9 && theirs.dmg < mine.dmg * 0.8, `AI round ${theirs.dmg} against ${mine.dmg}`);
  assert.equal(theirs.seek, -1, 'unguided');

  // Aim error is never zero while attacking.
  const fights = world('ffa', true, 'AIM22');
  const h = fights.join('Human');
  let attacked = 0, exact = 0;
  fights.run(40, () => { fights.input(h, { roll: 0.05 }); for (const b of fights.bots()) if (b.alive && b.bot!.mode === 1) { attacked++; if (b.bot!.errX === 0 && b.bot!.errY === 0) exact++; } });
  assert.ok(attacked > 50, 'bots went on the attack');
  assert.ok(exact <= fights.bots().length, 'aim always carries an error');

  // A missile homing on a skilled AI pilot makes it break; its controls change away from straight flight.
  const ev = world('ffa', true, 'EVADE');
  const hunter = ev.join('Hunter');
  ev.run(4, () => ev.input(hunter));
  const prey = ev.bots().find((b) => b.alive)!;
  prey.bot!.skill = 0.85;
  let broke = 0;
  for (let trial = 0; trial < 12; trial++) {
    prey.state.pos.set(0, 2200, 0); prey.state.quat.identity(); prey.state.vel.set(0, 0, -150); prey.bot!.mode = 0; prey.bot!.thinkAt = 0; prey.bot!.seenMissile = -1; prey.hp = prey.def.hp;
    const room = ev.room as unknown as { missiles: { id: number; owner: number; team: number; target: number; pos: Vector3; dir: Vector3; speed: number; ttl: number; age: number }[] };
    room.missiles.length = 0;
    room.missiles.push({ id: 900 + trial, owner: hunter.id, team: -1, target: prey.id, pos: new Vector3(0, 2200, 700), dir: new Vector3(0, 0, -1), speed: 400, ttl: 6, age: 1 });
    for (const o of ev.bots()) if (o !== prey) { o.state.pos.set(-4000, 2500, -4000 + o.id * 300); o.state.vel.set(0, 0, -150); o.state.quat.identity(); }
    hunter.state.pos.set(4000, 2500, 4000);
    ev.input(hunter); ev.room.tick();
    if (prey.bot!.mode === 3) broke++;
  }
  assert.ok(broke >= 8 && broke <= 12, `a veteran reacts to most missiles (${broke}/12)`);
});

test('AI pilots: worth fewer coins than people, still count for missions, and a win against AI pays less', () => {
  assert.ok(W.COIN_KILL_BOT < W.COIN_KILL && W.COIN_ASSIST_BOT < W.COIN_ASSIST && W.COIN_WIN_BOTS < W.COIN_WIN && W.BOT_DAMAGE < 1);
  assert.equal(missionKind('kill', W.COIN_KILL_BOT), 'kills');
  const w = world('ffa', true, 'COINS');
  const me = w.join('Human');
  w.run(4, () => w.input(me, { roll: 0.1 }));
  const bot = w.bots().find((b) => b.alive)!;
  const park = (): void => { for (const o of w.bots()) if (o !== bot) { o.state.pos.set(-4000, 2500, -4000 + o.id * 300); o.state.vel.set(0, 0, -150); o.state.quat.identity(); o.hp = o.def.hp; } };
  me.state.pos.set(4000, 2200, 3000); bot.state.pos.set(4000, 2200, 2780);
  for (const p of [me, bot]) { p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0); p.protectUntil = 0; }
  for (let i = 0; i < 120 && bot.alive; i++) { park(); w.input(me, { buttons: BTN_FIRE }); bot.state.quat.identity(); bot.state.ang.set(0, 0, 0); bot.state.pos.set(me.state.pos.x, me.state.pos.y, me.state.pos.z - 220); bot.state.vel.copy(me.state.vel); me.hp = me.def.hp; w.room.tick(); }
  assert.ok(!bot.alive, 'bot shot down');
  assert.deepEqual(w.rewards.filter((r) => r.pid === me.id && r.why === 'kill').map((r) => r.n), [W.COIN_KILL_BOT]);
  assert.ok(w.rewards.every((r) => r.pid === me.id), 'AI never earn coins');
  // Win the match against AI only: the smaller win bonus.
  me.kills = 14; me.score = 5000;
  const priv = w.room as unknown as { endMatch(): void; startedAt: number };
  priv.startedAt = w.room.time - W.COIN_MIN_MATCH_MS - 1000; me.activeTicks = W.COIN_MIN_ACTIVE_TICKS + 1;
  priv.endMatch();
  assert.deepEqual(w.rewards.filter((r) => r.why === 'win').map((r) => r.n), [W.COIN_WIN_BOTS]);
  assert.deepEqual(w.rewards.filter((r) => r.why === 'match').map((r) => r.n), [W.COIN_MATCH]);
});

test('AI pilots: bomb aiming matches where a bomb really lands', () => {
  const pos = new Vector3(100, 800, 200), vel = new Vector3(120, -10, -60), out = new Vector3();
  bombImpact(pos, vel, 20, out);
  // Integrate the same fall the room simulates.
  let x = pos.x, y = pos.y - 1.6, z = pos.z, vy = vel.y;
  for (let i = 0; i < 5000 && y > 20; i++) { vy -= W.BOMB_GRAVITY * DT; x += vel.x * DT; y += vy * DT; z += vel.z * DT; }
  assert.ok(Math.hypot(out.x - x, out.z - z) < 12, `predicted ${out.x.toFixed(0)},${out.z.toFixed(0)} landed ${x.toFixed(0)},${z.toFixed(0)}`);
  assert.ok(terrainHeight(0, 0) > 0);
});
