import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { Effects, MAX_WRECKS } from '../src/client/render/effects.ts';
import { damageStage } from '../src/shared/weapons.ts';

test('damage effects: stages follow the hull left', () => {
  assert.deepEqual([1, 0.8, 0.75, 0.74, 0.5, 0.49, 0.25, 0.24, 0.01, 0, -1].map(damageStage), [0, 0, 0, 1, 1, 2, 2, 3, 3, 0, 0]);
});

test('damage effects: worse damage smokes more often, and low graphics smokes less', () => {
  const low = new Effects(0.5), high = new Effects(1.6);
  for (const fx of [low, high]) {
    assert.equal(fx.damageInterval(0), 0);
    assert.ok(fx.damageInterval(1) > fx.damageInterval(2) && fx.damageInterval(2) > fx.damageInterval(3) && fx.damageInterval(3) > 0.03);
  }
  for (const stage of [1, 2, 3]) assert.ok(low.damageInterval(stage) > high.damageInterval(stage));
});

test('damage effects: wreck fragments come from a fixed pool and always burn out', () => {
  const fx = new Effects(1.6), p = new Vector3(0, 1500, 0), v = new Vector3(0, 0, -150);
  for (let i = 0; i < 20; i++) fx.wreck(p, v);
  assert.equal(fx.wreckCount, MAX_WRECKS, 'never more than the pool holds');
  for (let stage = 0; stage <= 3; stage++) fx.damageTrail(p, stage);
  for (let i = 0; i < 60 * 6; i++) fx.update(1 / 60);
  assert.equal(fx.wreckCount, 0, 'all gone within six seconds');
  // A fragment that reaches the sea stops there.
  fx.wreck(new Vector3(4900, 3, 4900), new Vector3());
  for (let i = 0; i < 60 * 3; i++) fx.update(1 / 60);
  assert.equal(fx.wreckCount, 0);
});
