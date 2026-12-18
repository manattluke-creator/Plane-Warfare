/** Ground Objective Labels: the settings, how they are kept, and which sites they leave marked. */
import assert from 'node:assert/strict';
import test from 'node:test';

const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } });
const { ACTIONS, OBJ_RANGES, OBJ_TOGGLES, defaultArrowKeys, defaultKeys, labelFade, loadSettings, mergeKeys, saveSettings } = await import('../src/client/settings.ts');
const { pickObjectives } = await import('../src/client/objectives.ts');
const KEY = 'planeWarfare.settings.v1';

test('label settings: 2 km and all objectives by default, every part on; choices are kept, and the earlier marker setting carries over', () => {
  store.clear();
  let s = loadSettings();
  assert.equal(s.objLabels, 'all');
  assert.equal(s.objRange, 2);
  for (const k of OBJ_TOGGLES) assert.equal(s[k], true, k);
  assert.equal(s.gunLock, true, 'Gun Lock Assist is on for a new player');
  assert.equal(s.aimAssist, true);
  assert.deepEqual([...OBJ_RANGES], [0.25, 0.5, 1, 2, 3, 5, 0]);
  s.objLabels = 'enemy'; s.objRange = 0.25; s.objNames = false; s.objBars = false; s.objWrecks = false; s.gunLock = false;
  saveSettings(s);
  s = loadSettings();
  assert.deepEqual([s.objLabels, s.objRange, s.objNames, s.objDist, s.objHealth, s.objBars, s.objArrows, s.objWrecks], ['enemy', 0.25, false, true, true, false, true, false]);
  assert.equal(s.gunLock, false, 'switching Gun Lock Assist off is kept');
  assert.equal(s.aimAssist, true, 'and leaves the regular aim assist as it was');
  s.objRange = 0; saveSettings(s);
  assert.equal(loadSettings().objRange, 0, 'unlimited is kept');
  // A player from before this update: their marker choice, controls and keys are all kept.
  for (const [old, now] of [['key', 'major'], ['off', 'off'], ['all', 'all']] as const) {
    store.set(KEY, JSON.stringify({ v: 2, name: 'Ace', control: 'pointer', aimAssist: false, objMarkers: old, keys: { fire: 'KeyJ' } }));
    s = loadSettings();
    assert.equal(s.objLabels, now, `objMarkers ${old}`);
    assert.equal(s.objRange, 2);
    assert.equal(s.control, 'pointer');
    assert.equal(s.aimAssist, false, 'aim assist stays off for a player who turned it off');
    assert.equal(s.gunLock, true);
    assert.equal(s.keys.fire, 'KeyJ');
    assert.equal('objMarkers' in s, false);
  }
  // Nonsense in storage falls back to the defaults.
  store.set(KEY, JSON.stringify({ v: 2, objLabels: 'loud', objRange: 4, objNames: 'yes', gunLock: 1 }));
  s = loadSettings();
  assert.deepEqual([s.objLabels, s.objRange, s.objNames, s.gunLock], ['all', 2, true, true]);
});

test('keys: the cancel-gun-lock key is new, rebindable and never shares a key, even with a player\'s own bindings', () => {
  for (const keys of [defaultKeys(), defaultArrowKeys()]) {
    assert.equal(keys.gunCancel, 'KeyZ');
    assert.equal(new Set(Object.values(keys)).size, ACTIONS.length, 'no two actions share a key');
  }
  // A player who had already put something on Z keeps it; the new action takes a spare key instead.
  const merged = mergeKeys(defaultKeys(), { ...defaultKeys(), fire: 'KeyZ', gunCancel: undefined } as never);
  assert.equal(merged.fire, 'KeyZ');
  assert.notEqual(merged.gunCancel, 'KeyZ');
  assert.equal(new Set(Object.values(merged)).size, ACTIONS.length);
  // A player who rebinds it keeps their choice.
  store.set(KEY, JSON.stringify({ v: 2, keys: { ...defaultKeys(), gunCancel: 'KeyH' } }));
  assert.equal(loadSettings().keys.gunCancel, 'KeyH');
});

test('label fade: full inside the limit, gone at it, and never a sudden step', () => {
  for (const km of [0.25, 0.5, 1, 2, 3, 5]) {
    const limit = km * 1000;
    assert.equal(labelFade(limit * 0.5, km), 1);
    assert.equal(labelFade(limit, km), 0);
    assert.equal(labelFade(limit + 500, km), 0);
    let prev = 1;
    for (let d = 0; d <= limit + 50; d += 5) { const a = labelFade(d, km); assert.ok(a <= prev && prev - a < 0.15, `${km} km: smooth at ${d} m`); prev = a; }
  }
  assert.equal(labelFade(50_000, 0), 1, 'unlimited');
});

test('which sites are marked: by kind, by straight-line distance, with the tracked site always findable', () => {
  // Enemy sites E1 (camp) to E4, an enemy headquarters far away, two friendly sites and a destroyed camp.
  const sites = [
    { id: 0, x: 500, y: 0, z: 0, kind: 'camp', friend: false, up: true },
    { id: 1, x: 1500, y: 0, z: 0, kind: 'town', friend: false, up: true },
    { id: 2, x: 2500, y: 0, z: 0, kind: 'camp', friend: false, up: true },
    { id: 3, x: 9000, y: 0, z: 0, kind: 'hq', friend: false, up: true },
    { id: 4, x: -600, y: 0, z: 0, kind: 'camp', friend: true, up: true },
    { id: 5, x: -900, y: 0, z: 0, kind: 'airbase', friend: true, up: true },
    { id: 6, x: 0, y: 0, z: 700, kind: 'camp', friend: false, up: false },
  ];
  type S = (typeof sites)[number];
  const rules = (o: Partial<Parameters<typeof pickObjectives<S>>[4]> = {}) => ({ labels: 'all' as const, rangeKm: 2, arrows: true, wrecks: true, tracked: 0, friendly: (s: S) => s.friend, standing: (s: S) => s.up, ...o });
  const ids = (alt: number, o = {}): number[] => pickObjectives(sites, 0, alt, 0, rules(o)).map((p) => p.s.id).sort();
  // Defaults, flying low: everything within 2 km, plus the far headquarters (for its edge arrow only).
  assert.deepEqual(ids(100), [0, 1, 3, 4, 5, 6]);
  let far = pickObjectives(sites, 0, 100, 0, rules()).find((p) => p.s.id === 3)!;
  assert.ok(far.edge && far.major && !far.tracked);
  // The limit is a straight line from the aircraft: at 1,900 m up, a site 1,500 m away over the ground is 2.4 km off.
  assert.deepEqual(ids(1900), [0, 3, 4, 5, 6].filter((id) => id === 0 || id === 3 || Math.hypot(sites[id].x, 1900, sites[id].z) < 2000));
  assert.ok(!ids(1900).includes(1));
  // Each distance choice.
  assert.deepEqual(ids(0, { rangeKm: 0.25, arrows: false }), [0], 'only the tracked site, as a bare pointer');
  assert.deepEqual(ids(0, { rangeKm: 0.5, arrows: false, tracked: -1 }), []);
  assert.deepEqual(ids(0, { rangeKm: 1, arrows: false }), [0, 4, 5, 6]);
  assert.deepEqual(ids(0, { rangeKm: 3, arrows: false }), [0, 1, 2, 4, 5, 6]);
  assert.deepEqual(ids(0, { rangeKm: 5, arrows: false }), [0, 1, 2, 4, 5, 6]);
  assert.deepEqual(ids(0, { rangeKm: 0, arrows: false }), [0, 1, 2, 3, 4, 5, 6], 'unlimited');
  // Kinds.
  assert.deepEqual(ids(0, { labels: 'enemy', rangeKm: 0 }), [0, 1, 2, 3, 6]);
  assert.deepEqual(ids(0, { labels: 'major', rangeKm: 0 }), [0, 3, 5], 'major sites, and the one being tracked');
  assert.deepEqual(ids(0, { labels: 'off', rangeKm: 0 }), []);
  // Toggles.
  assert.ok(!ids(0, { wrecks: false, rangeKm: 0 }).includes(6), 'destroyed sites can be left unmarked');
  assert.ok(pickObjectives(sites, 0, 0, 0, rules({ arrows: false, rangeKm: 0 })).every((p) => !p.edge), 'no edge arrows when they are switched off');
  assert.ok(!ids(100, { arrows: false }).includes(3), 'and then nothing beyond the limit but the tracked site');
  // Tracking a far site keeps it.
  far = pickObjectives(sites, 0, 100, 0, rules({ tracked: 2, arrows: false })).find((p) => p.s.id === 2)!;
  assert.ok(far.tracked);
});
