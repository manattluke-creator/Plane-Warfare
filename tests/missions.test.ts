import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_MS, MISSION_COUNT, addProgress, claimMission, cleanMissions, dailyMissions, dayOf, freshMissions, missionKind, missionText, missionsView, msToReset, rollMissions,
} from '../src/shared/missions.ts';

test('daily missions: three per UTC day, one per difficulty, no repeats, same for everyone, rotating', () => {
  const seen = new Set<string>();
  let changes = 0;
  for (let day = 20000; day < 20200; day++) {
    const list = dailyMissions(day);
    assert.equal(list.length, MISSION_COUNT);
    assert.deepEqual(list.map((m) => m.tier), [0, 1, 2]);
    assert.equal(new Set(list.map((m) => m.kind)).size, 3, 'three different kinds');
    assert.ok(list[0].coins < list[1].coins && list[1].coins < list[2].coins, 'harder pays more');
    assert.ok(list.every((m) => m.goal > 0 && m.coins > 0 && m.coins <= 250 && missionText(m).length > 8));
    assert.deepEqual(dailyMissions(day), list, 'the day alone decides');
    if (JSON.stringify(dailyMissions(day + 1)) !== JSON.stringify(list)) changes++;
    for (const m of list) seen.add(m.kind);
  }
  assert.ok(changes > 180, 'the set changes from day to day');
  assert.deepEqual([...seen].sort(), ['assists', 'bombs', 'kills', 'matches', 'sites', 'targets', 'wins']);
});

test('daily missions: the reset is midnight UTC whatever the time of day', () => {
  const noon = Date.UTC(2026, 11, 15, 12, 0, 0);
  assert.equal(msToReset(noon), DAY_MS / 2);
  assert.equal(msToReset(Date.UTC(2026, 11, 15, 23, 59, 59)), 1000);
  assert.equal(msToReset(Date.UTC(2026, 11, 16, 0, 0, 0)), DAY_MS);
  assert.equal(dayOf(Date.UTC(2026, 11, 15, 23, 59, 59)) + 1, dayOf(Date.UTC(2026, 11, 16, 0, 0, 0)));
});

test('daily missions: progress is capped, completion is reported once, rewards cannot be claimed twice', () => {
  const day = 20500, list = dailyMissions(day), st = freshMissions(day);
  assert.equal(claimMission(st, 0), 0, 'nothing to claim before the goal is reached');
  const m = list[0];
  let completions = 0;
  for (let i = 0; i < m.goal + 5; i++) completions += addProgress(st, m.kind).filter((k) => k === 0).length;
  assert.equal(st.p[0], m.goal, 'progress stops at the goal');
  assert.equal(completions, 1);
  assert.equal(claimMission(st, 0), m.coins);
  assert.equal(claimMission(st, 0), 0, 'second claim pays nothing');
  for (const bad of [-1, 3, 1.5, '0', null, undefined, {}]) assert.equal(claimMission(st, bad), 0);
  assert.equal(claimMission(st, 1), 0, 'other missions are unaffected');
  const view = missionsView(st, day * DAY_MS + 1000);
  assert.deepEqual([view.list[0].p, view.list[0].c, view.list[1].p, view.left], [m.goal, 1, 0, DAY_MS - 1000]);
});

test('daily missions: a new day clears progress and pays what was finished but unclaimed, exactly once', () => {
  const day = 20500, list = dailyMissions(day), st = freshMissions(day);
  addProgress(st, list[0].kind, 999); addProgress(st, list[1].kind, 999); addProgress(st, list[2].kind, 1);
  assert.equal(claimMission(st, 0), list[0].coins);
  assert.equal(rollMissions(st, day), 0, 'same day: nothing happens');
  assert.equal(rollMissions(st, day + 1), list[1].coins, 'the finished, unclaimed one is paid; the claimed and unfinished ones are not');
  assert.deepEqual(st, freshMissions(day + 1));
  assert.equal(rollMissions(st, day + 1), 0);
  // A save from "tomorrow" (server clock moved back) is never rolled backwards or paid.
  const future = freshMissions(day + 5); addProgress(future, dailyMissions(day + 5)[0].kind, 999);
  assert.equal(rollMissions(future, day + 1), 0); assert.equal(future.d, day + 5);
});

test('daily missions: only real rewards count, and saved progress is sanitised', () => {
  assert.equal(missionKind('kill', 50), 'kills'); assert.equal(missionKind('kill', 10), null, 'idle victim'); assert.equal(missionKind('kill', 15), null, 'farmed victim');
  assert.deepEqual((['assist', 'bomb', 'target', 'complex', 'match', 'win'] as const).map((w) => missionKind(w, 1)), ['assists', 'bombs', 'targets', 'sites', 'matches', 'wins']);
  assert.equal(missionKind('death', 0), null); assert.equal(missionKind('streak', 10), null);
  assert.equal(cleanMissions(null), null); assert.equal(cleanMissions({ d: 'x', p: [], c: [] }), null); assert.equal(cleanMissions({ d: 5 }), null);
  assert.deepEqual(cleanMissions({ d: 7, p: [3, -4, 'x', 99], c: [1, 0, 'yes'] }), { d: 7, p: [3, 0, 0], c: [1, 0, 1] });
});
