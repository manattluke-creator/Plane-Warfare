/**
 * Sides. The server puts each pilot on side 0 (west) or 1 (east); every spawn must be at that side's own
 * spawn points, and everything on screen must colour the pilot's own side the same way whichever side it is.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { relation, sideOrder, SIDE_NAME } from '../src/client/sides.ts';
import { AIRFIELDS, BATTLE_MAPS, MAP, SITES, spawnPoints, useMap } from '../src/shared/map.ts';
import { GameRoom, type Player } from '../src/shared/room.ts';
import { fieldOpen } from '../src/shared/supply.ts';

type Mode = 'tdm' | 'gw' | 'ffa';
interface Watched { room: GameRoom; round: string; alive: Map<number, boolean>; team: Map<number, number>; humans: Player[] }
const players = (r: GameRoom): Player[] => [...(r as unknown as { players: Map<number, Player> }).players.values()];

test('every pilot, person or AI, always spawns at its own side\'s spawn points: both sides, all four maps, Team Deathmatch and Ground War', () => {
  const rooms: Watched[] = [];
  for (const mode of ['tdm', 'gw', 'ffa'] as const) for (let m = 0; m < BATTLE_MAPS; m++) {
    if (mode === 'ffa' && m > 0) continue;
    const room = new GameRoom({ code: `${mode}${m}`, name: 'T', mode, isPublic: true, bots: true, map: m, seasonal: () => false }, () => { /* nobody listening */ });
    // A pilot alone and a party of two, joined while another room's map is the current one.
    rooms.push({ room, round: '', alive: new Map(), team: new Map(), humans: [room.addPlayer('A', 0)!, room.addPlayer('B', 1, false, 7)!, room.addPlayer('C', 2, false, 7)!] });
  }
  let seed = 7, spawns = 0;
  const rnd = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const perSide = new Map<string, number>(), mapsSeen = new Set<string>();
  for (let t = 0; t < 30 * 150; t++) {
    for (const x of rooms) {
      const r = x.room, hs = x.humans;
      // People join mid-match, leave, drop and come back, and matches end (new round, next map), all between the ticks of other rooms.
      if (rnd() < 0.004) { const p = r.addPlayer(`J${t}`, Math.floor(rnd() * 5), false, rnd() < 0.3 ? 7 : 0); if (p) hs.push(p); }
      if (rnd() < 0.002 && hs.length > 2) r.removePlayer(hs.splice(Math.floor(rnd() * hs.length), 1)[0].id);
      if (rnd() < 0.003) { const p = hs[Math.floor(rnd() * hs.length)]; if (p.connected) r.disconnect(p.id); else r.reconnect(p.id); }
      if (rnd() < 0.002) (r as unknown as { endsAt: number; time: number }).endsAt = (r as unknown as { time: number }).time;
      r.tick();
      useMap(r.map);
      // The vote after each match takes the lobby to any mode on any map: everybody is dealt in afresh there.
      const mode = r.mode as Mode, round = `${mode}${r.map}`;
      if (round !== x.round) { x.round = round; x.alive.clear(); x.team.clear(); }
      for (const p of players(r)) {
        const was = x.alive.get(p.id) ?? false, before = x.team.get(p.id);
        if (mode === 'ffa') assert.equal(p.team, -1, 'Free-for-All has no sides');
        else assert.ok(p.team === 0 || p.team === 1, `${p.name} is on one of the two sides`);
        assert.ok(!(was && p.alive && before !== undefined && before !== p.team), `${p.name} changed sides in mid-air`);
        x.team.set(p.id, p.team);
        if (p.alive && !was) {
          spawns++;
          const at = p.state.pos, near = (list: { x: number; z: number }[]): number => Math.min(...list.map((s) => Math.hypot(s.x - at.x, s.z - at.z)));
          // A warship is launched from its own side's naval base instead.
          if (p.def.ship) assert.ok(near(MAP.naval.filter((b) => b.team === p.team)) < 250, `${mode} map ${r.map}: ${p.name} (side ${p.team}) launched away from its naval base`);
          else assert.ok(near(spawnPoints(mode, p.team)) < 30, `${mode} map ${r.map}: ${p.name} (side ${p.team}) spawned away from its spawn points`);
          if (mode !== 'ffa') {
            assert.ok(near(spawnPoints(mode, 1 - p.team)) > 3000, `${mode} map ${r.map}: ${p.name} (side ${p.team}) spawned at the other side's base`);
            assert.equal(at.x < 0, p.team === 0, 'side 0 holds the west, side 1 the east');
            perSide.set(`${mode}${r.map}${p.team}${p.drone ? 'ai' : 'p'}`, 1);
            mapsSeen.add(`${mode}${r.map}`);
          }
        }
        x.alive.set(p.id, p.alive);
      }
    }
  }
  assert.ok(spawns > 400, `enough spawns were checked (${spawns})`);
  for (const mode of ['tdm', 'gw']) for (let m = 0; m < BATTLE_MAPS; m++) for (const side of [0, 1]) for (const who of ['ai', 'p']) {
    assert.ok(perSide.has(`${mode}${m}${side}${who}`), `${mode} map ${m} side ${side}: ${who === 'ai' ? 'AI pilots' : 'people'} were seen spawning`);
  }
});

test('each side\'s ground is on its own half of every map, and only its own airfields resupply it', () => {
  for (let m = 0; m < BATTLE_MAPS; m++) {
    useMap(m);
    for (const side of [0, 1]) {
      const west = side === 0;
      for (const mode of ['tdm', 'gw']) for (const s of spawnPoints(mode, side)) assert.equal(s.x < 0, west, `map ${m}: spawn point of side ${side}`);
      for (const s of SITES) { if (s.side === side) assert.equal(s.x < 0, west, `map ${m}: ${s.name}`); if (s.team === side) assert.equal(s.side, side, `map ${m}: ${s.name} is a home base of the side that holds it`); }
      for (const a of AIRFIELDS) {
        if (a.side === side) { assert.equal(a.x < 0, west, `map ${m}: airfield held by side ${side}`); assert.equal(fieldOpen('gw', side, a), true, `map ${m}: a side's own airfield serves it in Ground War`); }
        if (a.side === 1 - side) assert.equal(fieldOpen('gw', side, a), false, `map ${m}: the other side's airfield does not serve side ${side} in Ground War`);
        if (a.team === 1 - side) assert.equal(fieldOpen('tdm', side, a), false, `map ${m}: the other side's home airfield does not serve side ${side}`);
        if (a.team === side) assert.equal(fieldOpen('tdm', side, a), true, `map ${m}: a side's home airfield serves it`);
      }
    }
  }
});

test('on screen a pilot\'s own side is blue and listed first, the other side red, whichever side the server chose', () => {
  for (const mine of [0, 1]) {
    assert.equal(relation(mine, mine), 'friend');
    assert.equal(relation(mine, 1 - mine), 'enemy');
    assert.equal(relation(mine, -1), 'none');
    assert.deepEqual(sideOrder(mine), [mine, 1 - mine]);
  }
  assert.equal(relation(-1, 0), 'none');
  assert.equal(relation(-1, -1), 'none');
  assert.deepEqual(sideOrder(-1), [0, 1]);
  assert.notEqual(SIDE_NAME.friend, SIDE_NAME.enemy);
});
