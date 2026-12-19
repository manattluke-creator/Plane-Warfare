/** Ground War: two sides wear down each other's bases; nothing is rebuilt, the headquarters falls last, and strength decides a timed-out match. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { aircraftDef } from '../src/shared/aircraft.ts';
import { BOT_FILL_GW, ROLE_DEFEND, ROLE_HUNT, ROLE_STRIKE } from '../src/shared/bots.ts';
import { GROUND_TARGETS, MAP_INFO, SITES, SITE_VALUE, TARGET_KINDS, useMap, type GroundTarget, type Site } from '../src/shared/map.ts';
import { MODE_NAME, NO_TARGET, SUPPLY_ACTIVE, encodeInput, isTeamMode, type GameEvent, type GameMode, type InputPacket, type MatchInfo, type RewardReason } from '../src/shared/protocol.ts';
import { DT, GameRoom, MAX_PLAYERS, RESULTS_MS, SCORE_LIMIT, type Player } from '../src/shared/room.ts';
import * as W from '../src/shared/weapons.ts';

type Internals = {
  damageTarget(i: number, dmg: number, from: number, w: string): void; canHitTarget(team: number, g: GroundTarget): boolean; kill(v: Player, from: number, w: string): void;
  objective(team: number): number; guardPost(team: number): number; hq: [number, number]; endsAt: number; targets: { alive: boolean; hp: number }[];
};

function harness(map = 1, mode: GameMode = 'gw', bots = false) {
  const events: GameEvent[] = [];
  const rewards: { pid: number; n: number; why: RewardReason }[] = [];
  let match: MatchInfo | null = null;
  const room = new GameRoom({ code: `GW${map}`, name: 'War', mode, isPublic: true, map, bots, onReward: (pid, n, why) => rewards.push({ pid, n, why }) }, (pid, msg) => {
    if (typeof msg !== 'string' || pid !== listener) return;
    const m = JSON.parse(msg);
    if (m.t === 'ev') events.push(...m.e);
    if (m.t === 'match') match = m;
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
  const priv = room as unknown as Internals;
  /** Destroys every target of a site, credited to one pilot. */
  const raze = (s: Site, by: Player): void => { useMap(room.map); for (const id of s.targets) priv.damageTarget(id, 1e6, by.id, 'bomb'); };
  const paid = (p: Player, why: RewardReason): number[] => rewards.filter((r) => r.pid === p.id && r.why === why).map((r) => r.n);
  return { room, priv, events, rewards, input, run, join, raze, paid, match: () => match! };
}
/** Keeps two pilots circling high over the middle, out of everyone's reach, and counted as active. */
const hold = (h: ReturnType<typeof harness>, ps: Player[]) => (): void => {
  ps.forEach((p, i) => { p.state.pos.set(i * 400 - 200, 3000, 0); p.state.quat.identity(); p.state.vel.set(0, 0, -150); p.state.ang.set(0, 0, 0); h.input(p, { roll: 0.1 }); });
};
const sitesOf = (side: number, kind?: string): Site[] => SITES.filter((s) => s.side === side && (!kind || s.kind === kind));

test('a Ground War is a fifteen-minute team match with no score limit, scored on targets, sites and aircraft', () => {
  assert.equal(MODE_NAME.gw, 'Ground War');
  assert.ok(isTeamMode('gw') && isTeamMode('tdm') && !isTeamMode('ffa') && !isTeamMode('practice'));
  assert.equal(SCORE_LIMIT.gw, 0);
  assert.deepEqual([SCORE_LIMIT.tdm, SCORE_LIMIT.ffa], [30, 15], 'the other modes are as they were');
  assert.equal(W.GW_MATCH_MS, 15 * 60_000);
  assert.equal(MAX_PLAYERS, 12);
  const h = harness(1);
  const a = h.join('Red'), b = h.join('Blue');
  const idle = hold(h, [a, b]);
  h.run(2.5, idle);
  assert.equal(h.room.phase, 'playing');
  assert.deepEqual([a.team, b.team], [0, 1]);
  const m = h.match();
  assert.equal(m.mode, 'gw'); assert.equal(m.map, 1);
  assert.ok(Math.abs(m.endsAt - h.room.time - W.GW_MATCH_MS) < 3000);
  assert.deepEqual(m.gw, { s: [100, 100], open: [false, false] });
  assert.deepEqual(m.teamScores, [0, 0]);

  // One target: points for its worth, strength down a little, and it shows in the match report.
  const camp = sitesOf(1, 'camp')[0], first = camp.targets[0], kind = TARGET_KINDS[GROUND_TARGETS[first].type];
  h.priv.damageTarget(first, 1e6, a.id, 'gun');
  h.run(0.2, idle);
  assert.deepEqual(h.room.teamScores, [Math.max(1, Math.round(kind.coins / 15)), 0]);
  assert.deepEqual(h.paid(a, 'target'), [kind.coins], 'the pilot is paid as in any other mode');
  assert.ok(h.room.strength(1) < 100 && h.room.strength(1) >= 97 && h.room.strength(0) === 100);
  assert.deepEqual(h.match().gw!.s, [100, h.room.strength(1)]);
  // The whole site: its value on top, and the shared site bonus.
  const before = h.room.teamScores[0];
  h.raze(camp, a);
  h.run(0.2, idle);
  const rest = camp.targets.slice(1).reduce((n, id) => n + Math.max(1, Math.round(TARGET_KINDS[GROUND_TARGETS[id].type].coins / 15)), 0);
  assert.equal(h.room.teamScores[0], before + rest + SITE_VALUE.camp);
  assert.ok(h.events.some((e) => e.k === 'site' && e.id === camp.id && e.by === a.id));
  assert.deepEqual(h.paid(a, 'complex'), [camp.bonus]);
  const worth = sitesOf(1).reduce((n, s) => n + SITE_VALUE[s.kind], 0);
  assert.equal(h.room.strength(1), Math.round(100 * (worth - SITE_VALUE.camp) / worth));
  // An aircraft shot down counts for more than in a deathmatch, but far less than a base.
  assert.ok(a.alive && b.alive);
  h.priv.kill(a, b.id, 'gun');
  assert.deepEqual(h.room.teamScores, [before + rest + SITE_VALUE.camp, W.GW_KILL_POINTS]);
  assert.ok(W.GW_KILL_POINTS < SITE_VALUE.outpost && SITE_VALUE.hq > SITE_VALUE.airbase && SITE_VALUE.airbase > SITE_VALUE.camp && SITE_VALUE.camp > SITE_VALUE.outpost, 'major objectives are worth more');
  useMap(0);
});

test('nothing destroyed in a Ground War comes back until the match is over; the other modes still rebuild', () => {
  const h = harness(2);
  const a = h.join('Red'), b = h.join('Blue');
  const idle = hold(h, [a, b]);
  h.run(2.5, idle);
  const depot = sitesOf(1, 'supply')[0], radar = sitesOf(0, 'radar')[0];
  h.raze(depot, a);
  h.priv.damageTarget(radar.targets[0], 1e6, b.id, 'missile');
  const s = [h.room.strength(0), h.room.strength(1)];
  // Longer than any rebuilding time used elsewhere in the game.
  h.run((W.TARGET_RESPAWN_MS + W.SITE_RESPAWN_MS + W.SITE_HOLD_MS) / 1000 + 20, idle);
  assert.equal(h.room.phase, 'playing');
  assert.ok(depot.targets.every((id) => !h.priv.targets[id].alive), 'the supply complex is still in ruins');
  assert.ok(!h.priv.targets[radar.targets[0]].alive);
  assert.deepEqual([h.room.strength(0), h.room.strength(1)], s);
  assert.ok(!h.events.some((e) => e.k === 'tup'), 'no target was reported rebuilt');
  // The next match starts with both sides at full strength.
  h.priv.endsAt = h.room.time;
  // The lobby votes for another Ground War on the same map.
  h.run(1, idle);
  for (const p of h.room.players.values()) h.room.vote(p.id, 'mode', 'gw');
  h.run(RESULTS_MS / 2000, idle);
  for (const p of h.room.players.values()) h.room.vote(p.id, 'map', h.room.map);
  h.run(RESULTS_MS / 2000 + 3, idle);
  assert.deepEqual([h.room.mode, h.room.phase], ['gw', 'playing']);
  assert.deepEqual([h.room.strength(0), h.room.strength(1)], [100, 100]);
  assert.ok(depot.targets.every((id) => h.priv.targets[id].alive));

  const t = harness(2, 'tdm');
  const c = t.join('C'), d = t.join('D');
  const idle2 = hold(t, [c, d]);
  t.run(2.5, idle2);
  useMap(2);
  const id = SITES.find((x) => x.team < 0)!.targets[0];
  t.priv.damageTarget(id, 1e6, c.id, 'gun');
  assert.ok(!t.priv.targets[id].alive);
  t.run(W.TARGET_RESPAWN_MS / 1000 + 2, idle2);
  assert.ok(t.priv.targets[id].alive, 'a Team Deathmatch target is rebuilt as before');
  assert.equal(t.match().gw, undefined);
  useMap(0);
});

test('sides, not deathmatch teams, decide what may be attacked; a headquarters is shielded until its side is worn down, and its fall ends the war', () => {
  for (const map of [0, 3]) {
    const h = harness(map);
    const a = h.join('Red'), b = h.join('Blue');
    const idle = hold(h, [a, b]);
    h.run(2.5, idle);
    useMap(map);
    const hq = h.priv.hq.map((i) => SITES[i]);
    assert.deepEqual(hq.map((s) => s.side), [0, 1]);
    assert.deepEqual(hq.map((s) => s.kind), map === 0 ? ['airbase', 'airbase'] : ['hq', 'hq'], MAP_INFO[map].name);
    // Every site belongs to one side or the other, including those nobody owns in a deathmatch.
    for (const g of GROUND_TARGETS) {
      if (g.site === hq[g.side].id) continue;
      assert.equal(h.priv.canHitTarget(g.side, g), false, 'never your own');
      assert.equal(h.priv.canHitTarget(1 - g.side, g), true);
    }
    const hqTarget = GROUND_TARGETS[hq[1].targets[0]];
    assert.equal(h.priv.canHitTarget(0, hqTarget), false, 'the headquarters cannot be hit while its side stands');
    assert.equal(h.priv.objective(0) >= 0 && h.priv.objective(0) !== hq[1].id, true);
    assert.equal(SITES[h.priv.objective(0)].side, 1);
    // Wear blue down, most valuable sites first.
    const order = sitesOf(1).filter((s) => s.id !== hq[1].id).sort((x, y) => SITE_VALUE[y.kind] - SITE_VALUE[x.kind]);
    let razed = 0;
    while (h.room.strength(1) > W.GW_HQ_OPEN_AT) { assert.equal(h.room.hqOpen(1), false); h.raze(order[razed++], a); }
    assert.ok(razed >= 2 && razed < order.length, `${razed} of ${order.length} sites had to go first`);
    assert.equal(h.room.hqOpen(1), true); assert.equal(h.room.hqOpen(0), false);
    assert.equal(h.priv.canHitTarget(0, hqTarget), true);
    assert.equal(h.priv.objective(0), hq[1].id, 'the AI goes for the headquarters as soon as it can');
    h.run(0.2, idle);
    assert.deepEqual(h.match().gw!.open, [false, true]);
    assert.equal(h.room.phase, 'playing');
    // Live long enough for the match to count, then finish it.
    h.run(W.COIN_MIN_MATCH_MS / 1000, idle);
    h.raze(hq[1], a);
    assert.equal(h.room.phase, 'ended');
    assert.equal(h.room.winner, 0, 'the side that destroyed the headquarters wins, whatever the score');
    h.run(0.2, idle);
    assert.equal(h.match().winner, 0);
    assert.deepEqual([h.paid(a, 'match'), h.paid(a, 'win')], [[W.COIN_MATCH_GW], [W.COIN_WIN_GW]]);
    assert.deepEqual([h.paid(b, 'match'), h.paid(b, 'win')], [[W.COIN_MATCH_GW], []], 'the losing side is still paid for taking part');
    // Nothing more can be destroyed or earned on the results screen.
    const n = h.rewards.length, left = sitesOf(1).find((s) => s.targets.some((id) => h.priv.targets[id].alive));
    if (left) h.raze(left, a);
    assert.equal(h.rewards.length, n);
  }
  assert.ok(W.COIN_MATCH_GW > W.COIN_MATCH && W.COIN_WIN_GW > W.COIN_WIN, 'a match twice as long pays more');
  assert.ok(W.COIN_MATCH_GW / W.GW_MATCH_MS <= W.COIN_MATCH / (8 * 60_000) && W.COIN_WIN_GW / W.GW_MATCH_MS <= W.COIN_WIN / (8 * 60_000), 'but no more per minute than the other modes');
  useMap(0);
});

test('when time runs out the side with more of its forces left wins, then the side that scored more', () => {
  const timed = (setup: (h: ReturnType<typeof harness>, a: Player, b: Player) => void): number => {
    const h = harness(1);
    const a = h.join('Red'), b = h.join('Blue');
    const idle = hold(h, [a, b]);
    h.run(2.5, idle);
    useMap(1);
    setup(h, a, b);
    h.priv.endsAt = h.room.time;
    h.run(0.2, idle);
    assert.equal(h.room.phase, 'ended');
    return h.room.winner;
  };
  assert.equal(timed((h, a) => h.raze(sitesOf(1, 'radar')[0], a)), 0, 'red did more damage');
  assert.equal(timed((h, a, b) => { h.raze(sitesOf(1, 'radar')[0], a); h.raze(sitesOf(0, 'supply')[0], b); }), 1, 'blue has more left');
  assert.equal(timed((h, a, b) => { h.raze(sitesOf(1, 'radar')[0], a); h.raze(sitesOf(0, 'radar')[0], b); h.priv.kill(a, b.id, 'gun'); }), 1, 'level strength: the higher score');
  assert.equal(timed(() => {}), -1, 'nothing happened: a draw');
  useMap(0);
});

test('AI pilots fill a Ground War to eight, split into strike aircraft, defenders and hunters, and do real damage to both sides', { timeout: 240_000 }, () => {
  const h = harness(1, 'gw', true);
  const me = h.join('Watcher');
  let rearmed = 0;
  const fly = (): void => {
    h.input(me, { pitch: 0.12, roll: me.state.pos.y < 900 ? 0 : 0.25, throttle: 0.9 });
    for (const p of h.room.players.values()) if (p.bot && p.supply === SUPPLY_ACTIVE) rearmed++;
  };
  h.run(20, fly);
  assert.equal(h.room.phase, 'playing');
  assert.equal(BOT_FILL_GW, 8);
  assert.equal(h.room.botCount(), BOT_FILL_GW - 1);
  const bots = [...h.room.players.values()].filter((p) => p.bot);
  for (const team of [0, 1]) {
    const mine = bots.filter((p) => p.team === team), roles = mine.map((p) => p.bot!.role);
    assert.ok(mine.length >= 3, 'both sides are manned');
    assert.ok(roles.includes(ROLE_STRIKE), `side ${team} has strike aircraft`);
    assert.ok(roles.includes(ROLE_DEFEND) || roles.includes(ROLE_HUNT), `side ${team} has fighter cover`);
    for (const p of mine) {
      const cls = aircraftDef(p.aircraft).cls;
      assert.equal(p.bot!.role === ROLE_STRIKE, cls === 'bomber' || cls === 'attack', `${cls} flying role ${p.bot!.role}`);
    }
    assert.equal(h.priv.guardPost(team) >= 0 && SITES[h.priv.guardPost(team)].side === team, true, 'defenders cover their own side');
    assert.equal(SITES[h.priv.objective(team)].side, 1 - team, 'strike aircraft are sent at the enemy');
  }
  h.run(8 * 60, fly);
  const s = [h.room.strength(0), h.room.strength(1)];
  assert.ok(s[0] < 100 && s[1] < 100, `both sides lost ground forces: ${s}`);
  assert.ok(h.room.teamScores[0] > 5 && h.room.teamScores[1] > 5, `both sides scored: ${h.room.teamScores}`);
  assert.ok(h.events.some((e) => e.k === 'tdead' && h.room.players.get(e.by)?.bot), 'AI pilots destroyed ground targets');
  assert.ok(h.events.some((e) => e.k === 'kill' && e.killer >= 0), 'and fought in the air');
  assert.ok(rearmed > 60, `and went home to rearm (${rearmed} ticks)`);
  useMap(0);
});
