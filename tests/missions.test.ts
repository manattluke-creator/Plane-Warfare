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

test('Ground War and aircraft-class missions join the pools from a later day; every earlier day is untouched', async () => {
  const { POOLS_V2_DAY, POOLS_V3_DAY, missionKinds } = await import('../src/shared/missions.ts');
  const { AIRCRAFT } = await import('../src/shared/aircraft.ts');
  assert.ok(POOLS_V3_DAY > POOLS_V2_DAY && POOLS_V3_DAY > dayOf(Date.UTC(2026, 11, 17)), 'not before the update is out');
  // Printed by the game as deployed before this update (commit 7cc4403): the days already promised to players.
  assert.deepEqual([20790, 20803, 20805, 20806].map((d) => dailyMissions(d).map((m) => `${m.kind}${m.goal}`)), [
    ['kills3', 'bombs8', 'targets30'], ['assists2', 'bombs8', 'targets30'], ['kills3', 'bombs8', 'matches5'], ['matches1', 'targets15', 'sites2'],
  ]);
  const NEW = ['strike', 'fighter', 'multirole', 'gwmatches', 'gwwins', 'objectives'];
  for (let day = 20000; day < POOLS_V3_DAY; day++) assert.ok(dailyMissions(day).every((m) => !NEW.includes(m.kind)), `day ${day}`);
  const seen = new Set<string>();
  for (let day = POOLS_V3_DAY; day < POOLS_V3_DAY + 400; day++) {
    const ms = dailyMissions(day);
    assert.equal(new Set(ms.map((m) => m.kind)).size, 3);
    assert.deepEqual(ms.map((m) => m.tier), [0, 1, 2]);
    for (const m of ms) { seen.add(m.kind); assert.ok(missionText(m).length > 10 && m.coins >= 50 && m.coins <= 240, 'rewards stay within the old range'); }
  }
  for (const k of [...NEW, 'kills', 'targets', 'bombs', 'sites', 'wins', 'matches', 'assists', 'multi']) assert.ok(seen.has(k), `${k} comes up`);
  assert.equal(missionText({ kind: 'gwwins', goal: 1, coins: 1, tier: 2 }), 'Win 1 Ground War match');
  assert.equal(missionText({ kind: 'strike', goal: 4, coins: 1, tier: 0 }), 'Destroy 4 ground targets flying a bomber or attack aircraft');

  // What counts: the general mission as before, plus the class of the aircraft and the mode.
  const k = (why: Parameters<typeof missionKinds>[0], coins: number, cls: string, gw = false): string[] => missionKinds(why, coins, { gw, cls });
  assert.deepEqual(k('kill', 50, 'fighter'), ['kills', 'fighter']); assert.deepEqual(k('kill', 50, 'interceptor'), ['kills', 'fighter']);
  assert.deepEqual(k('kill', 50, 'multirole'), ['kills', 'multirole']); assert.deepEqual(k('kill', 50, 'bomber'), ['kills']);
  assert.deepEqual(k('kill', 10, 'fighter'), [], 'a token kill on an idle pilot counts for nothing, in any aircraft');
  assert.deepEqual(k('target', 30, 'bomber'), ['targets', 'strike']); assert.deepEqual(k('target', 30, 'attack'), ['targets', 'strike']);
  assert.deepEqual(k('target', 30, 'multirole'), ['targets', 'multirole']); assert.deepEqual(k('target', 30, 'fighter'), ['targets']);
  assert.deepEqual([k('complex', 90, 'attack'), k('complex', 90, 'attack', true)], [['sites'], ['sites', 'objectives']]);
  assert.deepEqual([k('match', 40, 'fighter'), k('match', 70, 'fighter', true)], [['matches'], ['matches', 'gwmatches']]);
  assert.deepEqual([k('win', 60, 'fighter'), k('win', 100, 'fighter', true)], [['wins'], ['wins', 'gwwins']]);
  assert.deepEqual(k('death', 0, 'fighter', true), []);
  // Every class mission can be flown in an aircraft that costs nothing.
  const free = new Set(AIRCRAFT.filter((a) => a.price === 0).map((a) => a.cls));
  assert.ok(free.has('fighter') && free.has('interceptor') && free.has('attack') && free.has('multirole'));
});

test('rewards are written into a profile once: Ground War victories and objectives, per-aircraft records, and the new missions', async () => {
  const { POOLS_V3_DAY } = await import('../src/shared/missions.ts');
  const { accountFrom, credit, freshProfile, mergeGuest, profileBody, profileFrom } = await import('../server/profile.ts');
  // A day whose missions include a Ground War one, so progress on it can be followed.
  let day = POOLS_V3_DAY;
  while (!dailyMissions(day).some((m) => m.kind === 'objectives')) day++;
  const slot = dailyMissions(day).findIndex((m) => m.kind === 'objectives');
  const p = accountFrom('acc', { name: 'Tester', created: 1, guest: false }, profileBody(freshProfile('acc', day)), day);
  assert.deepEqual([p.stats.gw, p.stats.obj], [undefined, undefined]);
  const before = JSON.stringify(profileBody(freshProfile('g', day)).s);
  assert.ok(!before.includes('gw') && !before.includes('obj'), 'a save with no Ground War record is written exactly as before');

  const gw = { gw: true, key: 'ironhide', cls: 'attack' }, tdm = { gw: false, key: 'nightshade', cls: 'fighter' };
  credit(p, 30, 'target', 0, day, gw); credit(p, 90, 'complex', 0, day, gw); credit(p, 70, 'match', 0, day, gw); credit(p, 100, 'win', 0, day, gw);
  credit(p, 90, 'complex', 0, day, tdm); credit(p, 60, 'win', 0, day, tdm); credit(p, 50, 'kill', 1, day, tdm); credit(p, 0, 'death', 0, day, tdm);
  assert.deepEqual([p.stats.gw, p.stats.obj, p.stats.wins, p.stats.matches, p.stats.targets, p.stats.kills, p.stats.pvp, p.stats.deaths], [1, 1, 2, 1, 1, 1, 1, 1]);
  assert.deepEqual([p.d!.gw, p.d!.obj, p.w!.gw, p.w!.obj, p.d!.wins], [1, 1, 1, 1, 2], 'today\'s and this week\'s boards count them too');
  // What was earned, plus the promotion bonuses of the ranks that XP reached (paid once each, and not counted as earnings).
  const { promoCoins, rankIndex } = await import('../src/shared/ranks.ts');
  assert.ok(rankIndex(p.stats.xp) >= 1);
  assert.equal(p.coins, 200 + 30 + 90 + 70 + 100 + 90 + 60 + 50 + promoCoins(0, rankIndex(p.stats.xp)));
  assert.equal(p.stats.earned, 490);
  assert.deepEqual([p.pa.ironhide.slice(0, 3), p.pa.nightshade.slice(0, 3)], [[0, 0, 1], [1, 1, 0]]);
  assert.equal(p.pa.ironhide[3] + p.pa.nightshade[3], p.stats.xp, 'every XP point belongs to the aircraft that earned it');
  assert.equal(p.m.p[slot], 1, 'only the Ground War site counted toward the Ground War mission');
  // Stored and read back, the figures are the same; folded into another profile, they add up.
  const back = profileFrom('acc', JSON.parse(JSON.stringify(profileBody(p))) as Record<string, unknown>, day);
  assert.deepEqual([back.stats.gw, back.stats.obj, back.pa], [1, 1, p.pa]);
  const merged = mergeGuest(profileFrom('x', JSON.parse(JSON.stringify(profileBody(p))) as Record<string, unknown>, day), back);
  assert.deepEqual([merged.stats.gw, merged.stats.obj, merged.stats.wins], [2, 2, 4]);
  const plain = mergeGuest(freshProfile('a', day), freshProfile('b', day));
  assert.deepEqual([plain.stats.gw, plain.stats.obj], [undefined, undefined]);
});
