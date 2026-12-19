/** The results-screen vote: ten seconds for the next mode, ten for one of its maps, then the whole lobby moves there. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { BATTLE_MAPS, GROUND_TARGETS, MAP_HALF, terrainHeight, useMap } from '../src/shared/map.ts';
import { NO_TARGET, encodeInput, type GameEvent, type GameMode, type MatchInfo, type RewardReason } from '../src/shared/protocol.ts';
import { DT, GameRoom, RESULTS_MS, VOTE_MODES, VOTE_STAGE_MS, modeMaps, type Player } from '../src/shared/room.ts';
import { XMAS } from '../src/shared/xmas.ts';
import * as W from '../src/shared/weapons.ts';

type Opts = { map?: number; bots?: boolean; code?: string; seasonal?: boolean; pub?: boolean };
function lobby(mode: GameMode, o: Opts = {}) {
  const events: GameEvent[] = [], order: string[] = [], rewards: { pid: number; n: number; why: RewardReason }[] = [], rounds: string[] = [];
  let match: MatchInfo | null = null, first = -1;
  const r = new GameRoom({
    code: o.code ?? 'VOTE1', name: 'Vote', mode, isPublic: o.pub !== false, map: o.map ?? 0, bots: o.bots, seasonal: () => o.seasonal === true,
    onReward: (pid, n, why) => rewards.push({ pid, n, why }), onRound: (m, map) => rounds.push(`${m}${map}`),
  }, (pid, msg) => {
    if (typeof msg !== 'string' || pid !== first) return;
    const m = JSON.parse(msg);
    if (m.t === 'ev') events.push(...m.e);
    if (m.t === 'match') { match = m; order.push(`match:${m.mode}${m.map}`); }
    if (m.t === 'targets') order.push(`targets${m.s.length}`);
  });
  const seq = new Map<number, number>(), people: Player[] = [];
  const join = (name: string): Player => { const p = r.addPlayer(name, 0)!; if (first < 0) first = p.id; people.push(p); return p; };
  const run = (secs: number): void => {
    for (let i = 0; i < Math.round(secs / DT); i++) {
      for (const p of people) { const n = (seq.get(p.id) ?? 0) + 1; seq.set(p.id, n); r.receiveInput(p.id, new DataView(encodeInput({ seq: n, viewTime: r.time, pitch: 0, yaw: 0, roll: 0.2, throttle: 0.8, buttons: 0, target: NO_TARGET }))); }
      r.tick();
    }
  };
  const end = (): void => { (r as unknown as { endMatch(): void }).endMatch(); run(0.2); };
  /** Ends the round and has everybody vote the lobby into `mode` on `map`. */
  const go = (to: GameMode, map: number): void => {
    end();
    for (const p of people) r.vote(p.id, 'mode', to);
    run(VOTE_STAGE_MS / 1000);
    for (const p of people) r.vote(p.id, 'map', map);
    run(VOTE_STAGE_MS / 1000 + 0.3);
  };
  return { r, events, order, rewards, rounds, people, join, run, end, go, match: () => match };
}
const half = VOTE_STAGE_MS / 1000;

test('voting: ten seconds for the mode, ten for the map, live counts, changed minds, and nothing else counts', () => {
  const w = lobby('tdm', { map: 1 }), p = [w.join('V1'), w.join('V2'), w.join('V3')];
  assert.equal(RESULTS_MS, 2 * VOTE_STAGE_MS);
  assert.equal(RESULTS_MS, 20_000);
  w.run(2);
  assert.equal(w.r.phase, 'playing');
  assert.equal(w.match()!.vote, undefined, 'no vote while a round is being played');
  w.r.vote(p[0].id, 'mode', 'gw');
  w.end();
  let v = w.match()!.vote!;
  assert.deepEqual([v.stage, v.modes, v.n, v.mode, v.maps], ['mode', ['tdm', 'ffa', 'gw'], [0, 0, 0], undefined, undefined], 'seasonal modes are not on offer outside their event');
  assert.ok(Math.abs(v.ends - (w.match()!.endsAt - VOTE_STAGE_MS)) < 1, 'the countdown of the first half');
  // Nonsense, the wrong stage, a mode not on offer, and people who are not here.
  for (const bad of ['xmas', 'practice', 'x', 3, null, undefined]) w.r.vote(p[0].id, 'mode', bad);
  w.r.vote(p[0].id, 'map', 2); w.r.vote(p[0].id, 'x', 'tdm'); w.r.vote(77, 'mode', 'tdm');
  w.run(0.2);
  assert.deepEqual(w.match()!.vote!.n, [0, 0, 0]);
  w.r.vote(p[0].id, 'mode', 'ffa'); w.r.vote(p[1].id, 'mode', 'ffa'); w.r.vote(p[2].id, 'mode', 'gw');
  w.run(0.2);
  assert.deepEqual(w.match()!.vote!.n, [0, 2, 1], 'counts are live');
  w.r.vote(p[2].id, 'mode', 'tdm');
  w.run(0.2);
  assert.deepEqual(w.match()!.vote!.n, [1, 2, 0], 'a changed mind replaces the earlier vote');
  // Somebody who leaves takes their vote with them.
  w.r.disconnect(p[2].id); w.run(0.2);
  assert.deepEqual(w.match()!.vote!.n, [0, 2, 0]);
  w.r.reconnect(p[2].id);
  w.run(half - 1.3);
  assert.equal(w.match()!.vote!.stage, 'mode', 'still the first half just before ten seconds');
  w.run(0.5);
  v = w.match()!.vote!;
  assert.deepEqual([v.stage, v.mode, v.maps, v.n], ['map', 'ffa', [0, 1, 2, 3], [0, 0, 0, 0]], 'then every map the winning mode can be played on');
  assert.equal(v.ends, w.match()!.endsAt);
  assert.deepEqual([w.r.mode, w.r.map, w.r.phase], ['tdm', 1, 'ended'], 'nothing moves until the vote is over');
  w.r.vote(p[0].id, 'mode', 'gw'); w.r.vote(p[0].id, 'map', 9); w.r.vote(p[0].id, 'map', 'ffa');
  w.r.vote(p[0].id, 'map', 3); w.r.vote(p[1].id, 'map', 3); w.r.vote(p[2].id, 'map', 1);
  w.run(0.2);
  assert.deepEqual(w.match()!.vote!.n, [0, 1, 0, 2], 'the map just played may be chosen again');
  w.order.length = 0;
  w.run(half);
  assert.deepEqual([w.r.mode, w.r.map, w.r.phase], ['ffa', 3, 'playing'], 'the lobby is taken to the winning mode and map');
  assert.equal(w.match()!.vote, undefined);
  assert.deepEqual([...w.r.players.values()].filter((q) => !q.drone).map((q) => q.id), p.map((q) => q.id), 'everybody is still in the same lobby');
  assert.ok(p.every((q) => q.team === -1), 'no sides in Free-for-All');
  useMap(3);
  assert.ok(w.order.indexOf('match:ffa3') >= 0 && w.order.indexOf('match:ffa3') < w.order.indexOf(`targets${GROUND_TARGETS.length}`), 'the new mode and map are announced before the map\'s targets');
  assert.deepEqual(w.rounds.slice(-1), ['ffa3']);
  w.run(3);
  assert.ok(p.every((q) => q.alive), 'everyone respawns');
  useMap(0);
});

test('voting: a tie for first place, and a lobby that does not vote, are settled by chance among what is eligible', () => {
  const tied = new Set<string>(), free = new Set<string>(), maps = new Set<number>();
  for (let i = 0; i < 40; i++) {
    const w = lobby('ffa', { code: `TIE${i}` }), p = [w.join('A'), w.join('B'), w.join('C')];
    w.run(1); w.end();
    w.r.vote(p[0].id, 'mode', 'tdm'); w.r.vote(p[1].id, 'mode', 'gw');
    w.run(half + 0.2);
    tied.add(w.match()!.vote!.mode!);
    w.r.vote(p[0].id, 'map', 0); w.r.vote(p[1].id, 'map', 2); w.r.vote(p[2].id, 'map', 2); w.r.vote(p[2].id, 'map', 0);
    w.run(half + 0.2);
    assert.ok(w.r.map === 0, 'two votes beat one');
    const n = lobby('tdm', { code: `NONE${i}`, map: 2 });
    n.join('A'); n.join('B');
    n.run(1); n.end(); n.run(RESULTS_MS / 1000 + 0.3);
    free.add(n.r.mode); maps.add(n.r.map);
    assert.equal(n.r.phase, 'playing');
  }
  assert.deepEqual([...tied].sort(), ['gw', 'tdm'], 'only the tied modes can win, and either may');
  assert.deepEqual([...free].sort(), ['ffa', 'gw', 'tdm'], 'with no votes any eligible mode may come up');
  assert.equal(maps.size, BATTLE_MAPS, 'and any of its maps');
  useMap(0);
});

test('voting: only people vote, in private rooms as in public ones', () => {
  const w = lobby('tdm', { bots: true, pub: false, code: 'PRIV1' }), me = w.join('Solo');
  w.run(2);
  const ai = [...w.r.players.values()].filter((q) => q.drone);
  assert.ok(ai.length >= 3 && w.r.phase === 'playing');
  w.end();
  assert.ok(w.match()!.vote, 'a private room votes too');
  for (const b of ai) w.r.vote(b.id, 'mode', 'ffa');
  w.r.vote(me.id, 'mode', 'gw');
  w.run(0.2);
  assert.deepEqual(w.match()!.vote!.n, [0, 0, 1], 'AI pilots have no vote');
  w.run(half);
  for (const b of ai) w.r.vote(b.id, 'map', 3);
  w.r.vote(me.id, 'map', 2);
  w.run(half + 0.3);
  assert.deepEqual([w.r.mode, w.r.map, w.r.phase], ['gw', 2, 'playing']);
  useMap(0);
});

test('voting: every mode leads into every other on every map, with sides rebalanced and everybody spawning somewhere sound', { timeout: 120_000 }, () => {
  const modes: GameMode[] = ['tdm', 'ffa', 'gw'];
  for (const from of modes) {
    const w = lobby(from, { code: `MOVE${from}`, bots: true }), p = ['A', 'B', 'C', 'D', 'E'].map((n) => w.join(n));
    w.run(2);
    let map = 0;
    for (const to of [...modes, from]) {
      map = (map + 1) % BATTLE_MAPS;
      const paid = w.rewards.length;
      w.go(to, map);
      assert.deepEqual([w.r.mode, w.r.map, w.r.phase], [to, map, 'playing'], `${from} to ${to}`);
      assert.equal(w.rewards.length, paid, 'the move itself pays nothing and takes nothing back');
      const sides = [0, 1].map((t) => p.filter((q) => q.team === t).length);
      if (to === 'ffa') assert.ok(p.every((q) => q.team === -1));
      else assert.ok(sides[0] + sides[1] === p.length && Math.abs(sides[0] - sides[1]) <= 1, `sides ${sides} in ${to}`);
      const ai = [...w.r.players.values()].filter((q) => q.drone);
      assert.ok(ai.length > 0 && ai.every((q) => q.team === (to === 'ffa' ? -1 : q.team) && (to === 'ffa' || q.team >= 0)), 'the AI is on the new mode\'s terms');
      w.run(2.5);
      useMap(map);
      for (const q of p) {
        const s = q.state.pos;
        assert.ok(q.alive, `${q.name} spawned in ${to} on map ${map}`);
        assert.ok(Math.abs(s.x) < MAP_HALF && Math.abs(s.z) < MAP_HALF && s.y > Math.max(0, terrainHeight(s.x, s.z)) + 15, 'inside the map and clear of the ground');
      }
      assert.ok(p.every((q) => q.kills === 0 && q.deaths === 0 && q.score === 0), 'a fresh scoreboard');
    }
  }
  useMap(0);
});

test('voting: rewards earned in a round are paid before the lobby moves and are never touched by the move', () => {
  const w = lobby('tdm', { code: 'PAY01' }), p = [w.join('A'), w.join('B')];
  w.run(2);
  const priv = w.r as unknown as { startedAt: number };
  priv.startedAt = w.r.time - W.COIN_MIN_MATCH_MS - 1000;
  for (const q of p) q.activeTicks = W.COIN_MIN_ACTIVE_TICKS + 1;
  w.r.teamScores[p[0].team] = 5;
  w.end();
  const paid = w.rewards.map((x) => `${x.pid}:${x.why}:${x.n}`);
  assert.deepEqual(w.rewards.filter((x) => x.why === 'match').map((x) => x.n), [W.COIN_MATCH, W.COIN_MATCH]);
  assert.deepEqual(w.rewards.filter((x) => x.why === 'win').map((x) => [x.pid, x.n]), [[p[0].id, W.COIN_WIN]]);
  for (const q of p) w.r.vote(q.id, 'mode', 'gw');
  w.run(RESULTS_MS / 1000 + 0.3);
  assert.equal(w.r.mode, 'gw');
  assert.deepEqual(w.rewards.map((x) => `${x.pid}:${x.why}:${x.n}`), paid, 'exactly what was paid, once');
  useMap(0);
});

test('voting: a seasonal mode is on offer only while its event runs, and the lobby can go there and come back', () => {
  assert.deepEqual([...VOTE_MODES], ['tdm', 'ffa', 'gw', 'xmas']);
  assert.deepEqual(modeMaps('xmas'), [XMAS.map]);
  assert.deepEqual(modeMaps('gw'), [0, 1, 2, 3]);
  const w = lobby('tdm', { code: 'XMAS1', bots: true, seasonal: true }), p = [w.join('A'), w.join('B'), w.join('C')];
  w.run(2);
  w.end();
  assert.deepEqual(w.match()!.vote!.modes, ['tdm', 'ffa', 'gw', 'xmas']);
  for (const q of p) w.r.vote(q.id, 'mode', 'xmas');
  w.run(half + 0.2);
  assert.deepEqual([w.match()!.vote!.mode, w.match()!.vote!.maps], ['xmas', [XMAS.map]], 'the event has one map: its own');
  w.run(half + 0.3);
  assert.deepEqual([w.r.mode, w.r.map, w.r.phase, w.r.event], ['xmas', XMAS.map, 'playing', true]);
  const all = (): Player[] => [...w.r.players.values()];
  assert.ok(p.every((q) => q.team === 0), 'everybody escorts');
  assert.equal(all().filter((q) => q.santa).length, 1, 'the sleigh is there');
  assert.equal(all().filter((q) => q.bot && !q.raider).length, XMAS.escorts - p.length, 'with wingmen making up the escort');
  w.run(3);
  assert.ok(p.every((q) => q.alive));
  // Back out of the event: the sleigh, wingmen and raiders go; the AI of the new mode comes in.
  w.go('tdm', 2);
  assert.deepEqual([w.r.mode, w.r.map, w.r.phase, w.r.event], ['tdm', 2, 'playing', false]);
  assert.ok(!all().some((q) => q.santa || q.raider));
  const sides = [0, 1].map((t) => p.filter((q) => q.team === t).length);
  assert.ok(Math.abs(sides[0] - sides[1]) <= 1 && sides[0] + sides[1] === 3);
  assert.ok(all().filter((q) => q.bot).length >= 3, 'fill-in pilots are back');
  w.run(3);
  assert.ok(p.every((q) => q.alive));

  // Outside the event it is not offered, and a lobby too big for it is not offered it either.
  const off = lobby('ffa', { code: 'XMAS2', seasonal: false }), q = [off.join('A'), off.join('B')];
  off.run(1); off.end();
  assert.ok(!off.match()!.vote!.modes.includes('xmas'));
  off.r.vote(q[0].id, 'mode', 'xmas'); off.r.vote(q[1].id, 'mode', 'xmas');
  off.run(RESULTS_MS / 1000 + 0.3);
  assert.notEqual(off.r.mode, 'xmas');
  const big = lobby('ffa', { code: 'XMAS3', seasonal: true });
  for (let i = 0; i <= XMAS.maxPlayers; i++) big.join(`P${i}`);
  big.run(1); big.end();
  assert.ok(!big.match()!.vote!.modes.includes('xmas'), 'seven pilots do not fit an escort of six');
  useMap(0);
});

test('the Update Log announces the vote, the live counts and crash explosions, and says nothing of the developer\'s tools', async () => {
  const { UPDATES } = await import('../src/client/updates.ts');
  const u = UPDATES.find((x) => x.title === 'Votes, Live Modes & Crash Explosions')!, text = JSON.stringify(u).toLowerCase();
  assert.ok(Number(u.version) > Number(UPDATES[UPDATES.indexOf(u) + 1].version));
  for (const w of ['vote', '20 seconds', 'map', 'tie', 'most popular', '15 seconds', 'join', 'crash', 'splash', 'smoke', 'spawn-protected']) assert.ok(text.includes(w), w);
  for (const w of ['developer', 'dashboard', 'activity log', 'dev panel', 'admin']) assert.ok(!JSON.stringify(UPDATES).toLowerCase().includes(w), `the log is public and must not mention: ${w}`);
});
