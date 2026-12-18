/**
 * The two sleighs: Santa's Christmas Spirit, the secret aircraft and how it is (and is not) earned, and its Christmas Thief bonus.
 * Everything here is decided by the room; the clients only draw it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AIRCRAFT, aircraftDef, cleanOwned, grantEvent, ownsAircraft } from '../src/shared/aircraft.ts';
import { SITES, TARGET_KINDS, GROUND_TARGETS } from '../src/shared/map.ts';
import { missionKinds } from '../src/shared/missions.ts';
import { BTN_BOOST, NO_TARGET, encodeInput, type GameEvent, type GameMode, type InputPacket, type RewardReason } from '../src/shared/protocol.ts';
import { xpFor } from '../src/shared/ranks.ts';
import { DT, GameRoom, SECRET_AIRCRAFT, type Player } from '../src/shared/room.ts';
import * as W from '../src/shared/weapons.ts';
import { UPDATES } from '../src/client/updates.ts';

const SANTA = AIRCRAFT.find((a) => a.key === 'sleigh')!, GRINCH = AIRCRAFT.find((a) => a.key === 'grinch')!;
type Internals = { damageTarget(i: number, dmg: number, from: number, w: string): void; kill(v: Player, from: number, w: string): void };

function harness(mode: GameMode, opts: { isPublic?: boolean; bots?: boolean } = {}) {
  const events: GameEvent[] = [], unlocks: { pid: number; key: string }[] = [];
  const rewards: { pid: number; n: number; why: RewardReason }[] = [];
  const room = new GameRoom({ code: 'SLEIGH', name: 'Test', mode, isPublic: opts.isPublic ?? true, bots: opts.bots ?? false,
    onReward: (pid, n, why) => rewards.push({ pid, n, why }), onUnlock: (pid, key) => unlocks.push({ pid, key }) }, (pid, msg) => {
    if (typeof msg !== 'string') return;
    const m = JSON.parse(msg);
    if (m.t === 'ev' && pid === listener) events.push(...m.e);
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
  const put = (p: Player, x: number): void => { p.state.pos.set(x, 2500, 3000); p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0); p.protectUntil = 0; };
  /** Everyone flies level at their given offset and wiggles the stick, so nobody counts as parked. */
  const fly = (seconds: number, at: [Player, number][], press: Player | null = null): void => {
    let first = true;
    run(seconds, () => { for (const [p, x] of at) { if (p.alive) put(p, x); input(p, { roll: 0.1, buttons: p === press && first ? BTN_BOOST : 0 }); } first = false; });
  };
  return { room, events, rewards, unlocks, input, run, join, put, fly, priv: room as unknown as Internals };
}

test('the two sleighs: event aircraft with their own abilities, and Santa hits a little softer than a fighter', () => {
  assert.deepEqual([SANTA.id, GRINCH.id, GRINCH.cls, GRINCH.price, SECRET_AIRCRAFT], [15, 16, 'event', 0, 'grinch']);
  assert.deepEqual(SANTA.spirit, { heal: 0.2, self: 0.1, radius: 500, cd: 60 });
  assert.equal(GRINCH.bombCoins, 1.5);
  assert.ok(GRINCH.secret && !SANTA.secret && SANTA.fx === 1 && GRINCH.fx === 2);
  for (const a of [SANTA, GRINCH]) assert.ok(a.perk && a.perk.length > 20 && /\d/.test(a.perk), `${a.name}: the Hangar says what its ability does`);
  // Never free, never sold: owned only once granted, and kept by a save.
  assert.ok(!ownsAircraft(GRINCH, []) && ownsAircraft(GRINCH, ['grinch']));
  const owned: string[] = [];
  assert.deepEqual([grantEvent(owned, 'grinch'), grantEvent(owned, 'grinch'), owned], [true, false, ['grinch']]);
  assert.deepEqual(cleanOwned(['grinch', 'sleigh', 'nonsense']).sort(), ['grinch', 'sleigh']);
  // Santa against the dedicated fighters: no more gun, and fewer missiles.
  const dps = (a: typeof SANTA): number => a.gun.damage * a.gun.rpm;
  for (const f of AIRCRAFT.filter((a) => a.cls === 'fighter')) assert.ok(dps(SANTA) <= dps(f) && SANTA.missiles < Math.max(...AIRCRAFT.filter((a) => a.cls === 'fighter').map((a) => a.missiles)), `Santa is no better armed than the ${f.name}`);
  // The green sleigh is a ground-attack aircraft: turns worse than Santa and every fighter, carries more bombs, and its bombs are ordinary bombs.
  for (const f of [SANTA, ...AIRCRAFT.filter((a) => a.cls === 'fighter')]) assert.ok(GRINCH.pitchRate < f.pitchRate && GRINCH.rollRate < f.rollRate, `turns worse than the ${f.name}`);
  assert.ok(GRINCH.bombs > SANTA.bombs && GRINCH.missiles < SANTA.missiles && GRINCH.blast === undefined && dps(GRINCH) < dps(SANTA));
});

test('Christmas Spirit: 20% to friends within 500 m, 10% to Santa, a 60 s rest, never an enemy and never in Free-for-All', () => {
  const h = harness('tdm');
  const s = h.join('Santa', SANTA.id), near = h.join('Near', 0), far = h.join('Far', 0), foe = h.join('Foe', 0);
  near.team = far.team = s.team; foe.team = 1 - s.team;
  const at: [Player, number][] = [[s, 0], [near, 450], [far, 560], [foe, -200]];
  h.fly(3, at);
  assert.equal(h.room.phase, 'playing');
  const hurt = (): void => { for (const [p] of at) p.hp = Math.round(p.def.hp * 0.5); };
  hurt();
  const hp0 = at.map(([p]) => p.hp);
  h.fly(0.2, at, s);
  assert.deepEqual(at.map(([p], i) => p.hp - hp0[i]), [Math.round(SANTA.hp * 0.1), Math.round(near.def.hp * 0.2), 0, 0], 'self 10%, friend inside 500 m 20%, friend outside and enemy nothing');
  assert.deepEqual(h.events.filter((e) => e.k === 'spirit'), [{ k: 'spirit', id: s.id, ids: [near.id] }]);
  assert.ok(s.boostCd > 59 && s.boostCd <= 60, 'resting for 60 seconds');
  // Pressed again during the rest: nothing.
  hurt(); h.fly(0.1, at); h.fly(0.2, at, s);
  assert.equal(near.hp, Math.round(near.def.hp * 0.5), 'no second use while it rests');
  // After the rest it works again, and never lifts a hull above its maximum.
  h.fly(60, at); near.hp = near.def.hp - 3; s.hp = s.def.hp - 1;
  h.fly(0.2, at, s);
  assert.deepEqual([near.hp, s.hp, h.events.filter((e) => e.k === 'spirit').length], [near.def.hp, s.def.hp, 2]);
  // An aircraft without the ability gets nothing from the key.
  h.fly(0.2, at, near);
  assert.equal(h.events.filter((e) => e.k === 'spirit').length, 2);

  // Free-for-All: off.
  const f = harness('ffa');
  const fs = f.join('Santa', SANTA.id), other = f.join('Other', 0);
  f.fly(3, [[fs, 0], [other, 300]]);
  fs.hp = other.hp = 50;
  f.fly(0.2, [[fs, 0], [other, 300]], fs);
  assert.deepEqual([fs.hp, other.hp, fs.boostCd, f.events.filter((e) => e.k === 'spirit').length], [50, 50, 0, 0]);
});

test('the secret aircraft: a person shooting down a person in Santa\'s sleigh, in a public match, and nothing short of that', () => {
  const idle: [Player, number][] = [];
  const setup = (mode: GameMode, opts: { isPublic?: boolean } = {}, victim = SANTA.id) => {
    const h = harness(mode, opts), k = h.join('Killer', 0), v = h.join('Victim', victim);
    if (mode !== 'ffa' && mode !== 'practice') { v.team = 1 - k.team; }
    idle.length = 0; idle.push([k, 0], [v, 400]);
    h.fly(4, idle);
    return { h, k, v };
  };
  // The real thing: gun, missile or bomb, in Free-for-All and in team modes.
  for (const [mode, w] of [['ffa', 'gun'], ['tdm', 'missile'], ['gw', 'bomb']] as const) {
    const { h, k, v } = setup(mode);
    assert.equal(h.room.phase, 'playing');
    h.priv.kill(v, k.id, w);
    assert.deepEqual(h.unlocks, [{ pid: k.id, key: 'grinch' }], `${mode}, ${w}`);
  }
  const none = (label: string, fn: (s: ReturnType<typeof setup>) => void, mode: GameMode = 'ffa', opts: { isPublic?: boolean } = {}, victim = SANTA.id): void => {
    const s = setup(mode, opts, victim);
    fn(s);
    assert.deepEqual(s.h.unlocks, [], label);
  };
  none('another aircraft shot down', ({ h, k, v }) => h.priv.kill(v, k.id, 'gun'), 'ffa', {}, 0);
  none('a private room', ({ h, k, v }) => h.priv.kill(v, k.id, 'gun'), 'ffa', { isPublic: false });
  none('Practice', ({ h, k, v }) => h.priv.kill(v, k.id, 'gun'), 'practice');
  none('the sleigh crashes by itself', ({ h, v }) => h.priv.kill(v, -1, 'crash'));
  none('the sleigh destroys itself', ({ h, v }) => h.priv.kill(v, v.id, 'bomb'));
  none('a crash credited to whoever hit it last', ({ h, k, v }) => { v.lastHitBy = k.id; v.lastHitAt = h.room.time; h.priv.kill(v, -1, 'crash'); });
  none('anti-aircraft fire', ({ h, v }) => h.priv.kill(v, -1, 'aa'));
  none('a team-mate', ({ h, k, v }) => { v.team = k.team; h.priv.kill(v, k.id, 'gun'); }, 'tdm');
  none('a parked sleigh', ({ h, k, v }) => { v.activeTicks = 0; h.priv.kill(v, k.id, 'gun'); });
  none('the same pilot shot down over and over', ({ h, k, v }) => { k.killsOn.set(v.id, W.COIN_REPEAT_AFTER); h.priv.kill(v, k.id, 'gun'); });
  // AI on either end.
  none('an AI pilot shoots it down', ({ h, v }) => { const bot = h.room.addPlayer('Bot', 0, true)!; h.priv.kill(v, bot.id, 'gun'); });
  none('an AI pilot is flying it', ({ h, k }) => { const bot = h.room.addPlayer('Bot', SANTA.id, true)!; h.fly(1, idle); bot.protectUntil = 0; h.priv.kill(bot, k.id, 'gun'); });
  // The escort mode: the sleigh there is the objective, on the escort's own side.
  const x = harness('xmas');
  const p = x.join('Pilot', 0);
  x.fly(4, [[p, 0]]);
  const vip = [...x.room.players.values()].find((q) => q.santa)!;
  x.priv.kill(vip, p.id, 'gun');
  assert.deepEqual(x.unlocks.filter((u) => u.key === 'grinch'), []);
});

test('Christmas Thief: half as much again for ground targets bombed, in coins only, once per structure', () => {
  const targets = (n: number, skip = 0): number[] => SITES.filter((s) => s.team < 0 && s.kind !== 'outpost').flatMap((s) => s.targets).slice(skip, skip + n);
  const paid = (h: ReturnType<typeof harness>, p: Player, why: RewardReason): number[] => h.rewards.filter((r) => r.pid === p.id && r.why === why).map((r) => r.n);
  const h = harness('ffa');
  const g = h.join('Thief', GRINCH.id), o = h.join('Other', 0);
  const at: [Player, number][] = [[g, 0], [o, 500]];
  h.fly(3, at);
  const [t0, t1, t2] = targets(3), coins = (i: number): number => TARGET_KINDS[GROUND_TARGETS[i].type].coins;
  // A bomb from the green sleigh: the usual rewards, plus half of them again under their own reason.
  h.priv.damageTarget(t0, 1e6, g.id, 'bomb');
  assert.deepEqual([paid(h, g, 'target'), paid(h, g, 'bomb'), paid(h, g, 'thief')], [[coins(t0)], [W.COIN_BOMB_BONUS], [Math.round((coins(t0) + W.COIN_BOMB_BONUS) * 0.5)]]);
  // The wreck pays nothing more, however often it is hit.
  h.priv.damageTarget(t0, 1e6, g.id, 'bomb'); h.priv.damageTarget(t0, 1e6, g.id, 'bomb');
  assert.equal(paid(h, g, 'thief').length, 1, 'a destroyed structure pays once');
  // Guns and missiles earn the ordinary reward and no bonus.
  h.fly(W.RUN_WINDOW_MS / 1000 + 1, at);
  h.priv.damageTarget(t1, 1e6, g.id, 'gun');
  assert.equal(paid(h, g, 'thief').length, 1, 'bombs only');
  // Another aircraft's bombs earn no bonus.
  h.priv.damageTarget(t2, 1e6, o.id, 'bomb');
  assert.deepEqual(paid(h, o, 'thief'), []);
  // The bonus carries no XP and moves no mission; the ordinary rewards are worth what they always were.
  assert.equal(xpFor('thief', 40), 0);
  assert.deepEqual(missionKinds('thief', 40, { gw: true, cls: 'event' }), []);
  assert.equal(xpFor('target', coins(t0)), coins(t0) * 2);
  // Bomb damage is the same as anyone's.
  assert.equal(aircraftDef(GRINCH.id).blast, undefined);
  // Practice pays nothing at all.
  const p = harness('practice');
  const pg = p.join('Thief', GRINCH.id);
  p.fly(1, [[pg, 0]]);
  p.priv.damageTarget(targets(1)[0], 1e6, pg.id, 'bomb');
  assert.deepEqual(p.rewards, []);
});

test('the update log tells of Santa\'s abilities and keeps the secret', () => {
  const text = JSON.stringify(UPDATES).toLowerCase();
  assert.ok(text.includes('christmas spirit') && text.includes('snowball'));
  for (const word of ['grinch', 'stole christmas', 'christmas thief', 'secret']) assert.ok(!text.includes(word), `the update log does not mention "${word}"`);
});
