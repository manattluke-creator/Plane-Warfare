import test from 'node:test';
import assert from 'node:assert/strict';
import { Color } from 'three';
import { AIRCRAFT } from '../src/shared/aircraft.ts';
import { GameRoom } from '../src/shared/room.ts';
import { SKINS, cleanSkins, equippedSkin, ownsSkin, skinColour, validSkin, type SkinState } from '../src/shared/skins.ts';
import { LIVERY, planeParts, TEAM_BLUE, TEAM_RED } from '../src/client/render/models.ts';

test('skins: at least eight purchasable schemes covering the requested styles, priced in coins', () => {
  assert.ok(SKINS.length - 1 >= 8);
  assert.deepEqual(SKINS.map((s) => s.id), SKINS.map((_, i) => i));
  assert.equal(SKINS[0].price, 0);
  // Schemes sold for coins; the rank rewards after them are never sold (tests/ranks.test.ts).
  assert.ok(SKINS.slice(1).every((s) => s.colors.length >= 2 && (s.rank !== undefined ? s.price === 0 : s.price >= 200 && s.price <= 1000)));
  for (const key of ['woodland', 'desert', 'arctic', 'night', 'metal']) assert.ok(SKINS.some((s) => s.key === key), key);
  assert.ok(SKINS.filter((s) => s.kind === 'camo').length >= 3 && SKINS.filter((s) => s.kind === 'stripes' || s.key === 'sunburst').length >= 2, 'camouflage and colourful schemes');
  assert.ok(SKINS.length <= 30, 'ownership fits one bitmask');
});

test('skins: ownership and equipped choice are sanitised; unowned schemes can never be worn', () => {
  const keys = AIRCRAFT.map((a) => a.key);
  assert.deepEqual(cleanSkins(null, keys), {});
  assert.deepEqual(cleanSkins({ skylance: [0b1010, 3], bogus: [255, 2], razorwing: [0, 5], ironhide: 'x', nightshade: [1 << 29, 9] }, keys), { skylance: [0b1011, 3] });
  const st: SkinState = { skylance: [0b0101, 2] };
  assert.equal(equippedSkin(st, 'skylance'), 2); assert.equal(equippedSkin(st, 'razorwing'), 0); assert.equal(equippedSkin(null, 'skylance'), 0);
  assert.equal(equippedSkin({ skylance: [0b0001, 4] }, 'skylance'), 0, 'equipped but not owned falls back to standard');
  assert.ok(ownsSkin(st, 'skylance', 0) && ownsSkin(st, 'skylance', 2) && !ownsSkin(st, 'skylance', 1) && ownsSkin(null, 'x', 0) && !ownsSkin(null, 'x', 1));
  for (const bad of [-1, SKINS.length, 1.5, '1', null]) assert.equal(validSkin(bad), false);
});

test('skins: every scheme paints with its own colours and varies across the airframe where it should', () => {
  for (const sk of SKINS.slice(1)) {
    const seen = new Set<number>();
    for (let x = -6; x <= 6; x += 0.7) for (let z = -8; z <= 8; z += 0.7) for (const ny of [1, -1]) seen.add(skinColour(sk, 0, x, ny * 0.3, z, ny));
    for (const c of seen) assert.ok(sk.colors.includes(c), `${sk.name} uses only its palette`);
    assert.ok(sk.kind === 'solid' ? seen.size === 1 : seen.size >= 2, `${sk.name} shows a pattern`);
  }
  assert.equal(skinColour(SKINS[0], 0, 0, 0, 0, 1), -1);
});

test('skins: a painted aircraft shares the standard geometry and changes only painted faces', () => {
  for (const a of AIRCRAFT) {
    const base = planeParts(a.id, TEAM_RED, 0);
    const main = new Color(LIVERY[a.key][0]), trim = new Color(LIVERY[a.key][1]);
    const col0 = base.body.getAttribute('color').array as Float32Array;
    const isPaint = (i: number): boolean => [main, trim].some((c) => Math.abs(col0[i] - c.r) < 2e-4 && Math.abs(col0[i + 1] - c.g) < 2e-4 && Math.abs(col0[i + 2] - c.b) < 2e-4);
    for (const sk of [SKINS[1], SKINS[6], SKINS[8]]) {
      const p = planeParts(a.id, TEAM_RED, sk.id);
      for (const [g, g0] of [[p.body, base.body], [p.lo, base.lo]] as const) {
        assert.equal(g.getAttribute('position'), g0.getAttribute('position'), 'vertex positions are the same buffer');
        assert.equal(g.getAttribute('normal'), g0.getAttribute('normal'));
        assert.notEqual(g.getAttribute('color'), g0.getAttribute('color'));
      }
      const col = p.body.getAttribute('color').array as Float32Array;
      let changed = 0, painted = 0;
      for (let i = 0; i < col.length; i += 3) {
        const differs = col[i] !== col0[i] || col[i + 1] !== col0[i + 1] || col[i + 2] !== col0[i + 2];
        if (isPaint(i)) { painted++; if (differs) changed++; } else assert.ok(!differs, `${a.name}: markings, glass and metalwork keep their colour`);
      }
      assert.ok(painted > 100 && changed > painted * 0.9, `${a.name} · ${sk.name}: ${changed}/${painted} painted vertices recoloured`);
      assert.equal(planeParts(a.id, TEAM_RED, sk.id), p, 'built once, then shared');
    }
    assert.notEqual(planeParts(a.id, TEAM_BLUE, 1).body, planeParts(a.id, TEAM_RED, 1).body);
  }
});

test("skins: the room flies the owner's equipped scheme from the next spawn and reports it in the roster", () => {
  let roster: unknown[][] = [];
  const room = new GameRoom({ code: 'SKIN1', name: 'Skins', mode: 'ffa', isPublic: false }, (_pid, msg) => { if (typeof msg === 'string') { const m = JSON.parse(msg); if (m.t === 'roster') roster = m.p; } });
  const a = room.addPlayer('A', 0)!, b = room.addPlayer('B', 1)!;
  const mine: SkinState = { skylance: [0b1001, 3], razorwing: [0b0011, 1] };
  room.setSkins(a.id, mine);
  for (let i = 0; i < 120; i++) room.tick();
  assert.ok(a.alive && b.alive);
  assert.deepEqual([a.skin, b.skin], [3, 0]);
  assert.deepEqual(roster.map((r) => r[10]), [3, 0], 'every client is told which scheme each aircraft wears');
  // Equipping another scheme (the server edits the same object) and switching aircraft both apply at the next spawn.
  mine.skylance[1] = 0; room.setAircraft(a.id, 1);
  assert.equal(a.skin, 3, 'nothing changes mid-life');
  a.state.pos.y = -50;
  for (let i = 0; i < 400 && (a.skin === 3 || !a.alive); i++) room.tick();
  assert.deepEqual([a.aircraft, a.skin], [1, 1]);
  // A scheme that is not owned is never flown, whatever the equipped slot says.
  room.setSkins(b.id, { razorwing: [0b0001, 7] });
  b.state.pos.y = -50;
  for (let i = 0; i < 400 && !(b.alive && b.deaths > 0); i++) room.tick();
  assert.equal(b.skin, 0);
  // Cosmetic only: the flown stats are the aircraft's own.
  assert.equal(a.def.hp, AIRCRAFT[1].hp); assert.equal(a.def.maxSpeed, AIRCRAFT[1].maxSpeed);
});
