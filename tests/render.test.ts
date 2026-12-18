import assert from 'node:assert/strict';
import test from 'node:test';
import { BufferGeometry, Float32BufferAttribute, Vector3, type BufferAttribute, type Mesh } from 'three';
import { AIRFIELDS, GROUND_TARGETS, MAP, MAP_COUNT, MAP_HALF, SITES, terrainHeight, useMap } from '../src/shared/map.ts';
import { BLOCK, planTerrain } from '../src/client/render/terrainPlan.ts';
import { flatAt, planFor, terrainGeometries } from '../src/client/render/terrain.ts';
import { bakeDaylight, daylight } from '../src/client/render/light.ts';
import { ACTIONS, CONTROL_MODES, PRESETS, activeKeys, defaultArrowKeys, defaultKeys, keyFlight, type Settings } from '../src/client/settings.ts';

// The settings live in the browser's storage; give them a stand-in.
const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } });
const { loadSettings, saveSettings } = await import('../src/client/settings.ts');
const { CULL_SLACK, TargetsView } = await import('../src/client/render/targets.ts');

const QUALITIES = ['low', 'medium', 'high'] as const;
const N = BLOCK + 1;

test('terrain: on every map and at every quality the ground is drawn exactly once, within its triangle budget', () => {
  for (let m = 0; m < MAP_COUNT; m++) for (const q of QUALITIES) {
    useMap(m);
    const plan = planFor(PRESETS[q]), where = `${MAP.name} / ${q}`;
    let area = 0;
    const seen = new Set<string>();
    for (const l of plan.leaves) {
      area += l.size * l.size;
      assert.ok(l.x >= -plan.half - 1e-6 && l.z >= -plan.half - 1e-6 && l.x + l.size <= plan.half + 1e-6 && l.z + l.size <= plan.half + 1e-6, `${where}: a block lies outside the map`);
      const k = `${l.depth}:${Math.round((l.x + plan.half) / l.size)}:${Math.round((l.z + plan.half) / l.size)}`;
      assert.ok(!seen.has(k), `${where}: a block is drawn twice`);
      seen.add(k);
      for (const h of l.hs) assert.ok(Number.isFinite(h), `${where}: a height is not a number`);
    }
    // Blocks never overlap (a quadtree), so covering the whole area exactly means no holes and nothing drawn twice.
    assert.ok(Math.abs(area / (4 * plan.half * plan.half) - 1) < 1e-9, `${where}: the blocks cover ${area / (4 * plan.half * plan.half)} of the map`);
    assert.ok(plan.tris <= PRESETS[q].terrain + 600, `${where}: ${plan.tris} triangles for a budget of ${PRESETS[q].terrain}`);
    assert.ok(plan.tris >= PRESETS[q].terrain * 0.9, `${where}: only ${plan.tris} triangles of ${PRESETS[q].terrain} were used`);
  }
});

test('terrain: structures, runways and pads stand on the drawn ground on every map, at every quality', () => {
  for (let m = 0; m < MAP_COUNT; m++) for (const q of QUALITIES) {
    useMap(m);
    const plan = planFor(PRESETS[q]), where = `${MAP.name} / ${q}`;
    for (const t of GROUND_TARGETS) {
      if (t.y <= 0.5) continue; // ships
      assert.ok(Math.abs(plan.surface(t.x, t.z) - t.y) < 0.15, `${where}: ${t.type} #${t.id} stands at ${t.y.toFixed(2)} but the ground is drawn at ${plan.surface(t.x, t.z).toFixed(2)}`);
    }
    for (const s of SITES) for (const d of s.decor) {
      assert.ok(Math.abs(plan.surface(d[0], d[1]) - terrainHeight(d[0], d[1])) < 0.15, `${where}: a shed at ${s.name} is off the ground`);
    }
    for (const a of AIRFIELDS) for (let f = -0.5; f <= 0.5; f += 0.05) for (const dx of [-a.width / 2, 0, a.width / 2]) {
      const x = a.x + dx, z = a.z + f * a.length;
      assert.ok(Math.abs(plan.surface(x, z) - terrainHeight(x, z)) < 0.05, `${where}: the runway at ${a.x}, ${a.z} is ${(plan.surface(x, z) - terrainHeight(x, z)).toFixed(2)} m off`);
    }
  }
});

test('terrain: an aircraft does not strike ground it cannot see', () => {
  // Collision uses the true height; what is drawn is triangles. Before the terrain was rebuilt, the true ground
  // stood more than 4 m above the drawn ground on 3.5-5 % of the land at Low.
  const limit = { low: 0.012, medium: 0.002, high: 0.001 };
  for (let m = 0; m < MAP_COUNT; m++) for (const q of QUALITIES) {
    useMap(m);
    const plan = planFor(PRESETS[q]);
    let seed = 11 + m, n = 0, hidden = 0;
    const rnd = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let k = 0; k < 20000; k++) {
      const x = (rnd() - 0.5) * 2 * MAP_HALF, z = (rnd() - 0.5) * 2 * MAP_HALF, h = terrainHeight(x, z), d = plan.surface(x, z);
      if (MAP.sea && h < 1 && d < 1) continue;
      n++;
      if (h - d > 4) hidden++;
    }
    assert.ok(hidden / n <= limit[q], `${MAP.name} / ${q}: the true ground is more than 4 m above the drawn ground on ${((100 * hidden) / n).toFixed(2)} % of the land`);
  }
});

test('terrain: blocks of the same size meet exactly, blocks of different sizes get a skirt, and pads are drawn level', () => {
  for (let m = 0; m < MAP_COUNT; m++) {
    useMap(m);
    const plan = planFor(PRESETS.low), at = new Map<string, (typeof plan.leaves)[number]>();
    const key = (depth: number, i: number, j: number): string => `${depth}:${i}:${j}`;
    const cell = (l: (typeof plan.leaves)[number]): [number, number] => [Math.round((l.x + plan.half) / l.size), Math.round((l.z + plan.half) / l.size)];
    for (const l of plan.leaves) { const [i, j] = cell(l); at.set(key(l.depth, i, j), l); }
    for (const l of plan.leaves) {
      const [i, j] = cell(l), east = at.get(key(l.depth, i + 1, j)), south = at.get(key(l.depth, i, j + 1));
      if (east) for (let k = 0; k < N; k++) assert.equal(l.hs[k * N + BLOCK], east.hs[k * N], `${MAP.name}: a seam between two blocks of the same size`);
      else assert.ok(l.skirt & 8, `${MAP.name}: no skirt on an edge whose neighbour is a different size`);
      if (south) for (let k = 0; k < N; k++) assert.equal(l.hs[BLOCK * N + k], south.hs[k], `${MAP.name}: a seam between two blocks of the same size`);
      else assert.ok(l.skirt & 2, `${MAP.name}: no skirt on an edge whose neighbour is a different size`);
      // Every corner on a pad or a plateau is drawn at exactly its height, lifted or not.
      const s = l.size / BLOCK;
      for (let b = 0; b < N; b++) for (let a = 0; a < N; a++) {
        const f = flatAt(l.x + a * s, l.z + b * s, 0);
        if (f === f) assert.ok(Math.abs(l.hs[b * N + a] - f) < 0.01, `${MAP.name}: level ground drawn ${(l.hs[b * N + a] - f).toFixed(2)} m off`);
      }
    }
  }
});

test('terrain: the planner spends its triangles where the ground is rough, and the same map always gives the same ground', () => {
  const bumpy = (x: number, z: number): number => (x > 0 ? 40 * Math.sin(x / 35) * Math.cos(z / 28) : 5);
  const plan = (): ReturnType<typeof planTerrain> => planTerrain(bumpy, {
    half: 1024, focus: 1024, budget: 6000, minDepth: 1, maxDepth: 6, tol: 0.5, exact: [], exactTol: 0.4, exactDepth: 6, sea: false, lift: 0, level: () => false, flat: () => NaN,
  });
  const a = plan(), b = plan();
  const flat = a.leaves.filter((l) => l.x + l.size <= 0), rough = a.leaves.filter((l) => l.x >= 0);
  assert.equal(flat.length, 2, 'level ground is left as the largest blocks');
  assert.ok(rough.length > 20, 'rough ground is split');
  assert.deepEqual(a.leaves.map((l) => [l.x, l.z, l.size]), b.leaves.map((l) => [l.x, l.z, l.size]));
  assert.ok(a.tris <= 6000 + 4 * 2 * BLOCK * BLOCK);
});

test('terrain: the meshes are lit once when built, carry no normals, and are a handful of draw calls', () => {
  useMap(1);
  const plan = planFor(PRESETS.low), geos = terrainGeometries(plan);
  assert.ok(geos.length > 0 && geos.length <= 16, `${geos.length} terrain meshes`);
  let tris = 0;
  for (const g of geos) {
    const pos = g.getAttribute('position'), col = g.getAttribute('color');
    assert.ok(pos && col && pos.count === col.count);
    assert.equal(g.getAttribute('normal'), undefined, 'lighting is baked into the colours');
    for (let i = 0; i < pos.array.length; i++) assert.ok(Number.isFinite(pos.array[i]));
    tris += (g.index ? g.index.count : pos.count) / 3;
    g.dispose();
  }
  assert.ok(tris >= plan.tris && tris < plan.tris * 1.25, `${tris} triangles drawn for a plan of ${plan.tris} (skirts are extra)`);
});

test('baked daylight: a face is coloured exactly as the daylight on its normal', () => {
  const g = new BufferGeometry();
  // One triangle facing straight up (counter-clockwise seen from above), in mid grey.
  g.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 0, 0, 1, 1, 0, 0], 3));
  g.setAttribute('color', new Float32BufferAttribute([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5], 3));
  g.computeVertexNormals();
  assert.ok(g.getAttribute('normal').getY(0) > 0.99);
  bakeDaylight(g);
  const light = { r: 0, g: 0, b: 0 };
  daylight(0, 1, 0, light);
  const col = g.getAttribute('color');
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(col.getX(i) - 0.5 * light.r) < 1e-5 && Math.abs(col.getY(i) - 0.5 * light.g) < 1e-5 && Math.abs(col.getZ(i) - 0.5 * light.b) < 1e-5);
  }
  assert.equal(g.getAttribute('normal'), undefined);
  const down = { r: 0, g: 0, b: 0 };
  daylight(0, -1, 0, down);
  assert.ok(down.r < light.r && down.g < light.g && down.b < light.b, 'a face turned from the sky is darker');
});

test('arrow-key flight: the arrows fly, W and S are the throttle, and no key does two things in either set', () => {
  const arrows = defaultArrowKeys(), wasd = defaultKeys();
  assert.deepEqual([arrows.pitchUp, arrows.pitchDown, arrows.turnLeft, arrows.turnRight], ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
  assert.deepEqual([arrows.throttleUp, arrows.throttleDown], ['KeyW', 'KeyS']);
  assert.deepEqual([arrows.rollLeft, arrows.rollRight], ['KeyQ', 'KeyE']);
  assert.deepEqual([arrows.fire, arrows.missile, arrows.bomb, arrows.flare], ['Space', 'KeyF', 'KeyB', 'KeyG']);
  for (const [name, set] of [['arrow', arrows], ['WASD', wasd]] as const) {
    const codes = Object.values(set);
    assert.equal(new Set(codes).size, codes.length, `the ${name} set binds one key to two actions: ${codes.filter((c, i) => codes.indexOf(c) !== i)}`);
    assert.deepEqual(Object.keys(set).sort(), ACTIONS.map((a) => a[0]).sort(), `the ${name} set covers every action`);
  }
  // Everything that is not flying or throttle stays where WASD players have it.
  for (const [id] of ACTIONS) {
    if (['pitchUp', 'pitchDown', 'turnLeft', 'turnRight', 'throttleUp', 'throttleDown'].includes(id)) continue;
    assert.equal(arrows[id], wasd[id], `${id} moved`);
  }
  assert.deepEqual(CONTROL_MODES.filter(keyFlight), ['keyboard', 'arrows'], 'both keyboard schemes get the same flight assistance');
  const s = { control: 'arrows', keys: wasd, arrowKeys: arrows } as Pick<Settings, 'control' | 'keys' | 'arrowKeys'>;
  assert.equal(activeKeys(s), arrows);
  assert.equal(activeKeys({ ...s, control: 'keyboard' }), wasd);
  assert.equal(activeKeys({ ...s, control: 'pointer' }), wasd);
});

test('settings: an existing player keeps their controls and keys; the new options start at their defaults; the choice is saved', () => {
  const KEY = 'planeWarfare.settings.v1';
  // A save from before this update: trackpad flight, one key moved, no arrow set, no marker setting.
  store.set(KEY, JSON.stringify({ v: 2, name: 'Ace', aircraft: 0, quality: 'low', control: 'pointer', keys: { ...defaultKeys(), fire: 'KeyJ' }, sensitivity: 1.4 }));
  let s = loadSettings();
  assert.equal(s.control, 'pointer');
  assert.equal(s.keys.fire, 'KeyJ');
  assert.equal(s.keys.objective, 'KeyO', 'an action added since the save gets its default key');
  assert.equal(s.quality, 'low');
  assert.equal(s.sensitivity, 1.4);
  assert.deepEqual(s.arrowKeys, defaultArrowKeys());
  assert.equal(s.objLabels, 'all');
  for (const mode of CONTROL_MODES) {
    store.set(KEY, JSON.stringify({ v: 2, name: 'Ace', control: mode }));
    assert.equal(loadSettings().control, mode, `${mode} was not kept`);
  }
  // Choosing arrow keys and changing one of them survives a reload, without touching the WASD set.
  s.control = 'arrows'; s.arrowKeys.bomb = 'KeyN'; s.objLabels = 'major';
  saveSettings(s);
  s = loadSettings();
  assert.equal(s.control, 'arrows');
  assert.equal(s.arrowKeys.bomb, 'KeyN');
  assert.equal(s.keys.bomb, 'KeyB');
  assert.equal(s.keys.fire, 'KeyJ');
  assert.equal(s.objLabels, 'major');
  assert.equal(activeKeys(s).pitchUp, 'ArrowUp');
  // Values this version does not know fall back safely.
  store.set(KEY, JSON.stringify({ v: 2, name: 'Ace', control: 'joystick', objLabels: 'loud', objRange: 7 }));
  s = loadSettings();
  assert.equal(s.control, 'keyboard');
  assert.equal(s.objLabels, 'all');
  assert.equal(s.objRange, 2);
  store.delete(KEY);
  assert.equal(loadSettings().control, 'keyboard', 'a new player starts on WASD');
});

test('structures: one mesh per site on every map, culled by distance without flicker, destroyed and restored in place', () => {
  for (let m = 0; m < MAP_COUNT; m++) {
    useMap(m);
    const view = new TargetsView(), meshes = view.group.children.length;
    assert.ok(meshes >= SITES.length && meshes <= SITES.length + 2, `${MAP.name}: ${meshes} meshes for ${SITES.length} sites`);
    const site = SITES[0], viewDist = 5000, cam = new Vector3(site.x, 300, site.z), mesh = view.group.children[0] as Mesh;
    const from = (d: number): boolean => { cam.set(site.x + site.r + viewDist + d, 300, site.z); view.cull(cam, viewDist); return mesh.visible; };
    assert.equal(from(-500), true, 'in range');
    assert.equal(from(CULL_SLACK - 20), true, 'a site in view stays until it is well out of range');
    assert.equal(from(CULL_SLACK + 20), false, 'out of range');
    assert.equal(from(20), false, 'and does not come back until it is in range again');
    assert.equal(from(-20), true);
    view.cull(new Vector3(0, 300, 0), 1e6);
    assert.equal(view.shownSites(), SITES.length);

    // Destroying a structure rewrites its own vertices and nothing else; restoring it puts them back exactly.
    const id = site.targets[0], other = site.targets[1], pos = mesh.geometry.getAttribute('position') as BufferAttribute, before = Float32Array.from(pos.array as Float32Array);
    const changed = (): number => { let n = 0; for (let i = 0; i < before.length; i++) if (before[i] !== pos.array[i]) n++; return n; };
    view.set(id, false);
    assert.equal(view.isAlive(id), false);
    assert.equal(view.isAlive(other), true);
    assert.ok(changed() > 0, `${MAP.name}: a destroyed structure looks the same`);
    for (let i = 0; i < pos.array.length; i++) assert.ok(Number.isFinite(pos.array[i]));
    view.reset();
    assert.equal(view.isAlive(id), true);
    assert.equal(changed(), 0, `${MAP.name}: a restored structure is not where it was`);
    // The same wreck twice is no work at all.
    view.set(id, false);
    const v = pos.version;
    view.set(id, false);
    assert.equal(pos.version, v);
    view.dispose();
  }
});
