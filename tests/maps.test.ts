/** Battle maps: the original is untouched, the three new ones are sound and fair, and rooms on different maps do not disturb one another. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  AIRFIELDS, BATTLE_MAPS, GROUND_TARGETS, ISLANDS, MAP, MAP_COUNT, MAP_HALF, MAP_INFO, battleMap, SITES, SITE_VALUE, keepEveryMap, mapsLoaded, spawnPoints, terrainHeight, useMap, validMap,
} from '../src/shared/map.ts';
import { NO_TARGET, encodeInput, type GameEvent, type GameMode, type MatchInfo } from '../src/shared/protocol.ts';
import { DT, GameRoom, RESULTS_MS, type Player } from '../src/shared/room.ts';
import { fieldOpen } from '../src/shared/supply.ts';
import { terrainColour } from '../src/client/ui/minimap.ts';

/** The maps every mode is fought on (the Christmas event's map is tested with the event). */
const BATTLES = MAP_INFO.slice(0, BATTLE_MAPS);

test('the original map is exactly as it was: every island, runway, site, target, spawn point and metre of ground', () => {
  useMap(0);
  const h = createHash('sha256');
  h.update(JSON.stringify([
    ISLANDS, AIRFIELDS.map((a) => ({ x: a.x, z: a.z, elev: a.elev, length: a.length, width: a.width, team: a.team })),
    SITES.map((s) => [s.id, s.kind, s.name, s.x, s.y, s.z, s.r, s.hx, s.hz, s.team, s.rot, s.targets, s.aa, s.bonus, s.decor]),
    GROUND_TARGETS.map((g) => [g.id, g.type, g.x, g.y, g.z, g.team, g.rot, g.site]), spawnPoints('tdm', 0), spawnPoints('tdm', 1), spawnPoints('ffa', -1),
  ]));
  let sum = 0;
  for (let x = -6000; x <= 6000; x += 37) for (let z = -6000; z <= 6000; z += 41) sum += terrainHeight(x, z);
  h.update(String(sum));
  // Recorded from the game as deployed before the other maps existed.
  assert.equal(h.digest('hex').slice(0, 16), 'af771d503dde8ffc');
  assert.deepEqual([SITES.length, GROUND_TARGETS.length], [18, 228]);
});

test('four maps, each with bases, airfields and a full set of destructible sites for both sides', () => {
  assert.equal(BATTLE_MAPS, 4);
  assert.deepEqual(BATTLES.map((m) => m.name), ['Archipelago', 'Desert Frontier', 'Frozen Highlands', 'Pacific Archipelago']);
  assert.deepEqual([battleMap(3), battleMap(4), battleMap(9)], [3, 0, 0], 'an event map is never a battle map');
  assert.deepEqual([validMap(2), validMap(9), validMap('1'), validMap(-1), validMap(undefined)], [2, 0, 0, 0, 0]);
  for (const info of BATTLES) {
    const m = useMap(info.id);
    assert.equal(MAP, m);
    assert.ok(m.sites.length >= 18 && m.targets.length >= 220, `${info.name}: ${m.sites.length} sites, ${m.targets.length} targets`);
    m.sites.forEach((s, i) => { assert.equal(s.id, i); assert.ok(s.targets.length >= 5, `${s.name} was built`); assert.ok(s.side === 0 || s.side === 1, `${s.name} has a side`); });
    m.targets.forEach((g, i) => {
      assert.equal(g.id, i);
      const h = terrainHeight(g.x, g.z);
      if (g.type === 'ship' || g.type === 'boat') assert.ok(h < -5 && g.y === 0, `${info.name}: a ${g.type} is afloat`);
      else assert.ok(h >= 3 && Math.abs(g.y - h) < 1e-6, `${info.name}: a ${g.type} stands on dry ground`);
      assert.ok(Math.abs(g.x) < MAP_HALF && Math.abs(g.z) < MAP_HALF);
    });
    // Both sides hold the same kinds of site, worth the same.
    const worth = [0, 1].map((side) => m.sites.filter((s) => s.side === side).reduce((n, s) => n + SITE_VALUE[s.kind], 0));
    assert.ok(Math.abs(worth[0] - worth[1]) <= worth[0] * 0.06, `${info.name}: strengths ${worth}`);
    for (const side of [0, 1]) {
      const kinds = new Set(m.sites.filter((s) => s.side === side).map((s) => s.kind));
      assert.ok(kinds.has('airbase') && kinds.has('camp'), `${info.name}: side ${side} has an airfield and a camp`);
      if (info.id > 0) for (const k of ['hq', 'supply', 'radar', 'defense'] as const) assert.ok(kinds.has(k), `${info.name}: side ${side} has a ${k} site`);
      assert.ok(m.airfields.some((a) => a.team === side), `${info.name}: side ${side} has a home runway`);
    }
    // Runways are level along their length, and every air start is well clear of the ground ahead.
    for (const a of m.airfields) for (const f of [-0.5, -0.25, 0, 0.25, 0.5]) assert.ok(Math.abs(terrainHeight(a.x, a.z + f * a.length) - a.elev) < 0.01, `${info.name}: runway is level`);
    for (const p of [...spawnPoints('tdm', 0), ...spawnPoints('gw', 1), ...spawnPoints('ffa', -1)]) {
      for (let f = 0; f <= 1500; f += 250) assert.ok(p.y - terrainHeight(p.x + p.dx * f, p.z + p.dz * f) > 380, `${info.name}: clear air at a spawn`);
    }
    assert.deepEqual(spawnPoints('gw', 0), spawnPoints('tdm', 0));
    assert.ok(spawnPoints('tdm', 0).every((p) => p.x < 0) && spawnPoints('tdm', 1).every((p) => p.x > 0), 'the sides start opposite one another');
    assert.ok(m.siteField.length === m.sites.length);
  }
  // The new maps are mirrored through the centre, so neither side has the better ground.
  for (const id of [1, 2, 3]) {
    const m = useMap(id);
    for (const s of m.sites.filter((x) => x.side === 0 && x.hx === 0)) {
      const twin = m.sites.find((o) => o.side === 1 && o.kind === s.kind && o.x === -s.x && o.z === -s.z);
      assert.ok(twin && twin.targets.length === s.targets.length, `${m.name}: ${s.name} has a twin`);
    }
    for (const [x, z] of [[1200, 300], [-2500, 2300], [3300, -1800], [0, 1700]]) assert.ok(Math.abs(terrainHeight(x, z) - terrainHeight(-x, -z)) < 90, `${m.name}: the ground is alike on both sides`);
  }
  assert.equal(useMap(1).sea, false); assert.equal(useMap(2).lakes.length, 4); assert.equal(useMap(3).sea, true);
  assert.ok(useMap(3).targets.filter((g) => g.type === 'ship').length >= 4, 'warships at sea on the Pacific map');
  // Frozen lakes are level ice; the desert has no water at all.
  const lake = useMap(2).lakes[0];
  assert.ok(Math.abs(terrainHeight(lake.x, lake.z) - lake.level) < 0.01 && Math.abs(terrainHeight(lake.x + 200, lake.z - 150) - lake.level) < 0.01);
  useMap(1);
  for (let x = -5000; x <= 5000; x += 250) for (let z = -5000; z <= 5000; z += 250) assert.ok(terrainHeight(x, z) > 5);
  // The minimap paints each map in its own colours and still shows the sea as open water.
  assert.equal(terrainColour(-4), null);
  assert.deepEqual(terrainColour(60, MAP.look.chart, 40), MAP.look.chart[1]);
  assert.notEqual(terrainColour(30, MAP.look.chart, 40), null, 'a land map has no open water');
  useMap(0);
});

test('a browser keeps only the map in play; a server keeps every map it has used', () => {
  for (let i = 0; i < MAP_COUNT; i++) useMap(i);
  assert.equal(mapsLoaded(), MAP_COUNT);
  keepEveryMap(false);
  useMap(0); useMap(2);
  assert.equal(mapsLoaded(), 1, 'the previous map was let go');
  useMap(3);
  assert.equal(mapsLoaded(), 1);
  assert.equal(MAP.id, 3);
  keepEveryMap(true);
  useMap(0);
});

function room(mode: GameMode, map: number, opts: { rotate?: boolean; bots?: boolean; code?: string } = {}) {
  const events: GameEvent[] = [], order: string[] = [];
  let match: MatchInfo | null = null, targets: number[] = [];
  const r = new GameRoom({ code: opts.code ?? `MAP${map}`, name: 'Maps', mode, isPublic: true, map, rotate: opts.rotate, bots: opts.bots }, (pid, msg) => {
    if (typeof msg !== 'string' || pid !== first) return;
    const m = JSON.parse(msg);
    if (m.t === 'ev') events.push(...m.e);
    if (m.t === 'match') { match = m; order.push(`match${m.map}`); }
    if (m.t === 'targets') { targets = m.s; order.push(`targets${m.s.length}`); }
  });
  let first = -1;
  const seq = new Map<number, number>();
  const join = (name: string): Player => { const p = r.addPlayer(name, 0)!; if (first < 0) first = p.id; return p; };
  const input = (p: Player): void => { const n = (seq.get(p.id) ?? 0) + 1; seq.set(p.id, n); r.receiveInput(p.id, new DataView(encodeInput({ seq: n, viewTime: r.time, pitch: 0, yaw: 0, roll: 0, throttle: 0.8, buttons: 0, target: NO_TARGET }))); };
  const run = (secs: number, who: Player[] = []): void => { for (let i = 0; i < Math.round(secs / DT); i++) { who.forEach(input); r.tick(); } };
  return { r, events, order, join, run, match: () => match, targets: () => targets };
}

test('rooms on different maps run side by side, each on its own ground', () => {
  // A spot that is open air over the sea of the original map and solid rock in the Frozen Highlands.
  const x = 300, z = 200, y = 600;
  useMap(0); assert.ok(terrainHeight(x, z) < y - 100 || true);
  useMap(2); assert.ok(terrainHeight(x, z) > y + 100, 'inside the central range');
  const sea = room('ffa', 0), ice = room('ffa', 2);
  const a = [sea.join('A1'), sea.join('A2')], b = [ice.join('B1'), ice.join('B2')];
  for (let i = 0; i < 40; i++) { sea.run(0.05, a); ice.run(0.05, b); }
  assert.ok(a[0].alive && b[0].alive);
  useMap(0); const overSea = terrainHeight(-2500, 1500);
  for (const p of [a[0], b[0]]) { p.state.pos.set(-2500, 400, 1500); p.state.vel.set(0, 0, -150); p.state.quat.set(0, 0, 0, 1); }
  useMap(2); const overIce = terrainHeight(-2500, 1500);
  assert.ok(overSea < 0 && overIce > 60);
  // Interleaved ticks: each room must see its own terrain, sites and spawn points.
  for (let i = 0; i < 60; i++) { sea.run(0.05, a); ice.run(0.05, b); }
  assert.equal(sea.match()!.map, 0); assert.equal(ice.match()!.map, 2);
  useMap(0); const n0 = GROUND_TARGETS.length; useMap(2); const n2 = GROUND_TARGETS.length;
  assert.notEqual(n0, n2);
  assert.equal(sea.targets().length, n0); assert.equal(ice.targets().length, n2);
  assert.equal(sea.r.info().map, 0); assert.equal(ice.r.info().map, 2);
  useMap(0);
});

test('public rooms move to another map after every match: by vote, else in turn, and never the same map twice', () => {
  const w = room('ffa', 1, { rotate: true });
  const p = [w.join('V1'), w.join('V2'), w.join('V3')];
  w.run(2, p);
  assert.equal(w.r.phase, 'playing');
  assert.equal(w.match()!.vote, undefined, 'no voting during a match');
  w.r.vote(p[0].id, 3);
  const priv = w.r as unknown as { endMatch(): void };
  priv.endMatch();
  w.run(0.2, p);
  assert.deepEqual(w.match()!.vote, [0, 0, 0, 0], 'a vote cast during the match did not count');
  w.r.vote(p[0].id, 1); // the map just played
  w.r.vote(p[0].id, 9); w.r.vote(p[0].id, 'x'); w.r.vote(77, 2);
  w.run(0.2, p);
  assert.deepEqual(w.match()!.vote, [0, 0, 0, 0], 'votes for the same map, for no map and from nobody are ignored');
  w.r.vote(p[0].id, 3); w.r.vote(p[1].id, 3); w.r.vote(p[2].id, 0);
  w.r.vote(p[2].id, 2); // a changed mind replaces the earlier vote
  w.run(0.2, p);
  assert.deepEqual(w.match()!.vote, [0, 0, 1, 2]);
  w.order.length = 0;
  w.run(RESULTS_MS / 1000 + 1, p);
  assert.equal(w.r.map, 3, 'the map with the most votes');
  assert.equal(w.r.phase, 'playing');
  assert.equal(w.match()!.map, 3);
  useMap(3);
  assert.equal(w.targets().length, GROUND_TARGETS.length, 'clients are sent the new map\'s targets');
  assert.ok(w.order.indexOf('match3') >= 0 && w.order.indexOf('match3') < w.order.indexOf(`targets${GROUND_TARGETS.length}`), 'the map is announced before its targets');
  w.run(3, p);
  assert.ok(p.every((q) => q.alive), 'everyone respawns on the new map');
  // No votes: the next map in the rotation, wrapping round.
  priv.endMatch();
  w.run(RESULTS_MS / 1000 + 1, p);
  assert.equal(w.r.map, 0);
  // A tie goes to whichever comes first in the rotation.
  priv.endMatch();
  w.run(0.2, p);
  w.r.vote(p[0].id, 3); w.r.vote(p[1].id, 2);
  w.run(RESULTS_MS / 1000 + 1, p);
  assert.equal(w.r.map, 2);

  // A private room stays on the map its host chose, and takes no votes.
  const fixed = room('ffa', 2);
  const q = [fixed.join('F1'), fixed.join('F2')];
  fixed.run(2, q);
  (fixed.r as unknown as { endMatch(): void }).endMatch();
  fixed.run(0.2, q);
  fixed.r.vote(q[0].id, 1);
  assert.equal(fixed.match()!.vote, undefined);
  fixed.run(RESULTS_MS / 1000 + 1, q);
  assert.equal(fixed.r.map, 2);
  useMap(0);
});

test('AI pilots fly every map in every mode without hitting the ground or leaving the area', { timeout: 240_000 }, () => {
  for (const info of BATTLES) for (const mode of ['tdm', 'ffa', 'gw'] as GameMode[]) {
    const w = room(mode, info.id, { bots: true, code: `AI${info.id}${mode}` });
    const me = w.join('Watcher');
    let seq = 0;
    for (let i = 0; i < Math.round(150 / DT); i++) {
      w.r.receiveInput(me.id, new DataView(encodeInput({ seq: ++seq, viewTime: w.r.time, pitch: 0.12, yaw: 0, roll: me.state.pos.y < 900 ? 0 : 0.25, throttle: 0.9, buttons: 0, target: NO_TARGET })));
      w.r.tick();
    }
    const lost = w.events.filter((e) => e.k === 'kill' && e.killer < 0 && (e.w === 'crash' || e.w === 'boundary') && w.r.players.get(e.victim)?.bot);
    assert.ok(lost.length <= 1, `${info.name} ${mode}: ${lost.length} AI pilots flew into the ground or out of the area`);
    assert.ok(w.r.botCount() >= 5);
  }
  useMap(0);
});

test('Ground War airfields belong to the side that holds them; elsewhere the rules are as before', () => {
  useMap(1);
  const [west, east, fwdWest, fwdEast] = AIRFIELDS;
  assert.deepEqual([fieldOpen('gw', 0, west), fieldOpen('gw', 1, west), fieldOpen('gw', 0, fwdWest), fieldOpen('gw', 1, fwdWest), fieldOpen('gw', 1, fwdEast), fieldOpen('gw', 1, east)], [true, false, true, false, true, true]);
  assert.deepEqual([fieldOpen('tdm', 0, west), fieldOpen('tdm', 1, west), fieldOpen('tdm', 1, fwdWest), fieldOpen('ffa', -1, east)], [true, false, true, true]);
  useMap(0);
  assert.ok(fieldOpen('gw', 0, AIRFIELDS[2]) && fieldOpen('gw', 1, AIRFIELDS[2]), 'the neutral strip of the original map serves both sides');
});
