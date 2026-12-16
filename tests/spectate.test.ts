import assert from 'node:assert/strict';
import test from 'node:test';
import { spectateList, spectatePick, spectateStep } from '../src/client/spectate.ts';
import { NO_TARGET, RF_DRONE, decodeSnapshot, encodeInput, type GameMode, type InputPacket, type RosterRow, type Snapshot } from '../src/shared/protocol.ts';
import { DT, GameRoom, type Player } from '../src/shared/room.ts';
import * as W from '../src/shared/weapons.ts';

test('spectating: team games show only the pilot\'s own side, people and AI alike; without teams anyone flying', () => {
  const flying = [{ id: 0, team: 0 }, { id: 1, team: 1 }, { id: 2, team: 0 }, { id: 3, team: 1 }, { id: 7, team: 0 }];
  assert.deepEqual(spectateList('tdm', 0, 0, flying), [2, 7], 'red sees red, never blue');
  assert.deepEqual(spectateList('tdm', 1, 1, flying), [3]);
  assert.deepEqual(spectateList('tdm', 3, 1, [{ id: 0, team: 0 }, { id: 2, team: 0 }]), [], 'with no team-mate flying there is nobody to watch, not an opponent');
  assert.deepEqual(spectateList('tdm', 5, -1, flying), [], 'a pilot with no team yet sees nobody');
  const ffa = flying.map((p) => ({ id: p.id, team: -1 }));
  assert.deepEqual(spectateList('ffa', 2, -1, ffa), [0, 1, 3, 7]);
  assert.deepEqual(spectateList('practice', 0, 0, flying), [1, 2, 3, 7]);
  for (const mode of ['tdm', 'ffa', 'practice']) assert.ok(!spectateList(mode, 2, 0, flying).includes(2), 'never the pilot\'s own wreck');
});

test('spectating: starts on the killer where that is allowed, otherwise the nearest; previous and next wrap round', () => {
  assert.equal(spectatePick([1, 3, 7], -1, 3, 7), 3, 'the pilot who shot you down');
  assert.equal(spectatePick([2, 7], -1, 3, 7), 7, 'in a team game the killer is an opponent, so the nearest team-mate');
  assert.equal(spectatePick([2, 7], 2, 3, 7), 2, 'the choice sticks while that aircraft is flying');
  assert.equal(spectatePick([7], 2, 3, 9), 7, 'and moves on when it is shot down');
  assert.equal(spectatePick([], 2, 3, 9), -1);
  assert.deepEqual([spectateStep([1, 3, 7], 1, 1), spectateStep([1, 3, 7], 7, 1), spectateStep([1, 3, 7], 1, -1), spectateStep([1, 3, 7], 3, -1)], [3, 1, 7, 1]);
  assert.equal(spectateStep([], 1, 1), -1);
  assert.equal(spectateStep([4], 4, 1), 4);
});

function harness(mode: GameMode, bots = false) {
  const snaps = new Map<number, Snapshot>();
  let roster: RosterRow[] = [];
  const room = new GameRoom({ code: 'SPEC1', name: 'Test', mode, isPublic: true, bots }, (pid, msg) => {
    if (typeof msg === 'string') { const m = JSON.parse(msg); if (m.t === 'roster') roster = m.p; } else snaps.set(pid, decodeSnapshot(msg)!);
  });
  const seq = new Map<number, number>();
  const input = (p: Player, o: Partial<InputPacket> = {}): void => {
    const n = (seq.get(p.id) ?? 0) + 1;
    seq.set(p.id, n);
    room.receiveInput(p.id, new DataView(encodeInput({ seq: n, viewTime: room.time, pitch: 0, yaw: 0, roll: 0, throttle: 0.8, buttons: 0, target: NO_TARGET, ...o })));
  };
  const run = (seconds: number, each?: () => void): void => { for (let i = 0; i < Math.round(seconds / DT); i++) { each?.(); room.tick(); } };
  return { room, snaps, input, run, roster: () => roster };
}

test('spectating: a waiting pilot still receives every aircraft, the roster carries ranks, and nothing a spectator presses delays the respawn', () => {
  const h = harness('tdm', true);
  const a = h.room.addPlayer('A', 0)!, b = h.room.addPlayer('B', 0)!;
  h.room.setRank(a.id, 4); h.room.setRank(b.id, 0);
  h.run(4, () => { h.input(a); h.input(b); });
  const row = (id: number): RosterRow => h.roster().find((r) => r[0] === id)!;
  assert.equal(row(a.id)[11], 4);
  assert.equal(row(b.id)[11], 0);
  const ai = h.roster().find((r) => r[9] & RF_DRONE)!;
  assert.equal(ai[11], -1, 'AI pilots have no rank');
  h.room.setRank(ai[0], 9);
  h.run(0.5, () => { h.input(a); h.input(b); });
  assert.equal(row(ai[0])[11], -1, 'and cannot be given one');

  // Shoot A down, then hammer every button while waiting.
  a.state.pos.y = -50;
  h.run(0.1, () => { h.input(a); h.input(b); });
  assert.ok(!a.alive);
  const due = a.respawnAt;
  let ticks = 0;
  while (!a.alive && ticks < 600) { h.input(a, { buttons: ticks % 2 ? 0xff : 0, pitch: 1, roll: -1, target: b.id }); h.input(b); h.room.tick(); ticks++; if (!a.alive) { const s = h.snaps.get(a.id)!; assert.equal(s.own, null); assert.ok(s.planes.length >= 1, 'other aircraft keep arriving'); } }
  assert.ok(a.alive, 'respawned');
  assert.ok(Math.abs(h.room.time - due) <= 1000 / 30 + 1e-6, 'exactly on time');
  assert.ok(Math.abs(ticks * DT - W.RESPAWN_MS / 1000) < 0.2, `after the usual wait (${(ticks * DT).toFixed(2)} s)`);
});
