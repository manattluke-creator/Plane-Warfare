import test from 'node:test';
import assert from 'node:assert/strict';
import { MAP_ZOOMS, clampToRim, mapPoint, nextZoom, terrainColour, validZoom } from '../src/client/ui/minimap.ts';

test('minimap: heading-up projection puts what is ahead at the top and what is right on the right', () => {
  const p = { x: 0, y: 0 }, k = 0.01;
  // Flying north (world -z): heading 0.
  mapPoint(0, -1000, 0, k, p); assert.ok(Math.abs(p.x) < 1e-9 && Math.abs(p.y + 10) < 1e-9);
  mapPoint(1000, 0, 0, k, p); assert.ok(Math.abs(p.x - 10) < 1e-9 && Math.abs(p.y) < 1e-9);
  // Flying east (world +x): heading = atan2(-1, 0). A point further east is ahead, a point south is on the right.
  const east = Math.atan2(-1, -0);
  mapPoint(1000, 0, east, k, p); assert.ok(Math.abs(p.x) < 1e-6 && Math.abs(p.y + 10) < 1e-6);
  mapPoint(0, 1000, east, k, p); assert.ok(Math.abs(p.x - 10) < 1e-6 && Math.abs(p.y) < 1e-6);
  // Rotation never changes distance.
  mapPoint(300, -400, 1.234, 1, p); assert.ok(Math.abs(Math.hypot(p.x, p.y) - 500) < 1e-6);
});

test('minimap: far contacts are held on the rim, near ones are left alone', () => {
  const p = { x: 30, y: 40 };
  assert.equal(clampToRim(p, 60), false); assert.deepEqual(p, { x: 30, y: 40 });
  assert.equal(clampToRim(p, 25), true); assert.ok(Math.abs(Math.hypot(p.x, p.y) - 25) < 1e-9 && Math.abs(p.x / p.y - 0.75) < 1e-9);
});

test('minimap: zoom cycles through every level and bad saved values fall back to the default', () => {
  let z = 0; const seen = new Set<number>();
  for (let i = 0; i < MAP_ZOOMS.length; i++) { seen.add(z); z = nextZoom(z); }
  assert.equal(seen.size, MAP_ZOOMS.length); assert.equal(z, 0);
  for (const bad of [undefined, null, -1, 99, 1.5, 'x']) assert.equal(validZoom(bad), 1);
  assert.ok(MAP_ZOOMS[0] < MAP_ZOOMS[1] && MAP_ZOOMS[1] < MAP_ZOOMS[2]);
});

test('minimap: water is left clear and land is coloured by height', () => {
  assert.equal(terrainColour(-5), null); assert.equal(terrainColour(0), null);
  const sand = terrainColour(3), grass = terrainColour(60), rock = terrainColour(700);
  assert.ok(sand && grass && rock);
  assert.notDeepEqual(sand, grass); assert.notDeepEqual(grass, rock);
});
