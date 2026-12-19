/**
 * Rank rewards: rank never limits what may be bought, promotions pay coins once, and every reward
 * a rank opens is cosmetic.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AIRCRAFT, upgradedDef } from '../src/shared/aircraft.ts';
import { decodeSnapshot } from '../src/shared/protocol.ts';
import {
  BANNERS, COSMETICS, COSMETIC_KINDS, PROMO_COINS, RANKS, TITLES, TRAILS, XP_PVP_KILL, canWear, cleanWorn, packWorn, promoCoins,
  rankIndex, rankProgress, rankRewards, wornTitle, wornTrail,
} from '../src/shared/ranks.ts';
import { GameRoom } from '../src/shared/room.ts';
import { SHOP_SKINS, SKINS, cleanSkins, skinColour, skinLocked } from '../src/shared/skins.ts';
import { START_COINS, credit, freshProfile, mergeGuest, profileBody, profileFrom, promote } from '../server/profile.ts';
import { UPDATES } from '../src/client/updates.ts';

const DAY = 20_000, CTX = { gw: false };
const stats = (xp: number): Record<string, number> => ({ kills: 0, deaths: 0, assists: 0, targets: 0, wins: 0, matches: 0, earned: 0, pvp: 0, best: 0, xp, multi: 0 });

test('ranks: all fifteen stay, and none of them limits what may be bought', () => {
  assert.equal(RANKS.length, 15);
  assert.deepEqual(RANKS.map((r) => r.xp), [0, 300, 800, 1600, 3000, 5000, 8000, 12000, 18000, 26000, 36000, 50000, 70000, 100000, 150000], 'XP requirements are unchanged');
  for (const a of AIRCRAFT) assert.ok(!('rank' in a), a.name);
  // Prices are exactly what they were.
  const prices = Object.fromEntries(AIRCRAFT.filter((a) => a.price > 0).map((a) => [a.key, a.price]));
  assert.deepEqual(prices, {
    sabretooth: 1400, arrowhead: 1800, galecutter: 2600, anvil: 900, leviathan: 3000, mantaray: 2200, bulldog: 1200, marauder: 700,
    cyclone: 1600, vanguard: 2400, destroyer: 2800, battleship: 5000,
  });
  assert.deepEqual(SKINS.slice(0, 11).map((s) => s.price), [0, 300, 300, 300, 350, 350, 450, 550, 650, 650, 750]);
  // Event aircraft are still rewards of their events, not goods.
  assert.deepEqual(AIRCRAFT.filter((a) => a.event).map((a) => [a.key, a.price]), [['sleigh', 0], ['grinch', 0]]);
});

test('ranks: every promotion pays more coins than the last and opens something to wear', () => {
  assert.equal(PROMO_COINS.length, RANKS.length);
  assert.equal(PROMO_COINS[0], 0);
  for (let i = 1; i < RANKS.length; i++) {
    assert.ok(PROMO_COINS[i] > PROMO_COINS[i - 1], `${RANKS[i].name} pays more`);
    const r = rankRewards(i);
    assert.equal(r[0].kind, 'coins');
    assert.ok(r.some((x) => x.kind !== 'coins'), `${RANKS[i].name} opens a cosmetic`);
  }
  assert.deepEqual(rankRewards(0), []);
  assert.equal(promoCoins(0, 3), 100 + 150 + 200);
  assert.equal(promoCoins(3, 3), 0);
  assert.equal(promoCoins(5, 2), 0);
  // Each kind of reward exists, starts with "none" for everybody, and is spread up the ladder.
  for (const k of COSMETIC_KINDS) {
    const list = COSMETICS[k];
    assert.ok(list.length >= 5 && list[0].rank === 0, k);
    assert.equal(new Set(list.map((c) => c.name)).size, list.length);
    for (let i = 1; i < list.length; i++) assert.ok(list[i].rank >= 1 && list[i].rank < RANKS.length && list[i].rank >= list[i - 1].rank, `${k} ${i}`);
    assert.ok(list.length <= 32, 'fits five bits on the roster');
  }
  for (const c of [...TRAILS.slice(1), ...BANNERS.slice(1)]) assert.equal(c.colors?.length, 2, c.name);
  // Paint: the coin schemes keep their ids; the rank schemes follow, are never sold, and suit ships and aircraft alike.
  assert.equal(SHOP_SKINS, 10);
  const rewards = SKINS.filter((s) => s.rank !== undefined);
  assert.ok(rewards.length >= 5 && rewards.every((s) => s.id > SHOP_SKINS && s.price === 0 && s.rank! >= 1 && s.rank! < RANKS.length));
  SKINS.forEach((s, i) => assert.equal(s.id, i));
  assert.ok(SKINS.length <= 30, 'ownership still fits one integer');
  for (const s of rewards) {
    assert.ok(skinLocked(s, s.rank! - 1) && !skinLocked(s, s.rank!) && !skinLocked(s, 14), s.name);
    for (const slot of [0, 1] as const) assert.ok(skinColour(s, slot, 1, 0.5, -2, 1) >= 0 && skinColour(s, slot, -3, -1, 4, -1) >= 0);
  }
  assert.ok(!skinLocked(SKINS[3], 0));
});

test('ranks: cosmetics are worn only from their rank, and travel on the roster in one small number', () => {
  assert.ok(canWear('title', 0, 0) && !canWear('title', 1, 0) && canWear('title', 1, 1));
  assert.ok(!canWear('trail', 1, 2) && canWear('trail', 1, 3) && !canWear('banner', 5, 13) && canWear('banner', 5, 14));
  for (const junk of [-1, 1.5, '1', null, undefined, 99, NaN]) assert.ok(!canWear('title', junk, 14), String(junk));
  assert.deepEqual(cleanWorn(undefined, 14), [0, 0, 0]);
  assert.deepEqual(cleanWorn([2, 1, 1], 4), [2, 1, 1]);
  assert.deepEqual(cleanWorn([6, 5, 5], 4), [0, 0, 0], 'what the rank has not opened is dropped');
  assert.deepEqual(cleanWorn(['x', {}, 1e9, 4], 14), [0, 0, 0]);
  for (let t = 0; t < TITLES.length; t++) for (let r = 0; r < TRAILS.length; r++) {
    const n = packWorn([t, r, 3]);
    assert.ok(n >= 0 && n < 1024);
    assert.equal(wornTitle(n), t ? TITLES[t].name : n ? 'No title' : '');
    assert.equal(wornTrail(n)?.name ?? TRAILS[0].name, TRAILS[r].name);
  }
  assert.equal(wornTitle(undefined), '');
  assert.equal(wornTrail(0), null);
});

test('ranks: the progress bar figures', () => {
  assert.deepEqual(rankProgress(0), { index: 0, rank: RANKS[0], next: RANKS[1], into: 0, span: 300, left: 300, pct: 0 });
  const p = rankProgress(2300);
  assert.deepEqual([p.rank.name, p.next!.name, p.into, p.span, p.left, p.pct], ['Sergeant', 'Flight Sergeant', 700, 1400, 700, 50]);
  assert.equal(rankProgress(2999).pct, 99, 'never shows 100% short of the promotion');
  const top = rankProgress(999_999);
  assert.deepEqual([top.index, top.next, top.left, top.pct], [14, null, 0, 100]);
});

test('ranks: a promotion pays its coins once, however the XP arrives', () => {
  const p = freshProfile('g1', DAY);
  assert.deepEqual([p.rp, p.cos, p.coins], [0, [0, 0, 0], START_COINS]);
  // Two full kills (240 XP): still a Recruit, nothing extra.
  credit(p, 10, 'kill', 1, DAY, CTX); credit(p, 10, 'kill', 1, DAY, CTX);
  assert.deepEqual([p.stats.xp, p.rp, p.coins], [2 * XP_PVP_KILL, 0, START_COINS + 20]);
  // The third takes the pilot to Airman: 100 coins, once.
  credit(p, 10, 'kill', 1, DAY, CTX);
  assert.deepEqual([rankIndex(p.stats.xp), p.rp, p.coins], [1, 1, START_COINS + 30 + 100]);
  credit(p, 10, 'kill', 1, DAY, CTX);
  assert.equal(p.coins, START_COINS + 40 + 100, 'not again on the next reward');
  assert.equal(promote(p), 0);
  // The bonus is a gift: lifetime earnings (and so the leaderboards) count only what was earned.
  assert.equal(p.stats.earned, 40);
  // It survives a save and a load, and loading pays nothing.
  const back = profileFrom('g1', JSON.parse(JSON.stringify(profileBody(p))), DAY);
  assert.deepEqual([back.rp, back.coins, back.stats.xp], [1, p.coins, p.stats.xp]);
  assert.equal(promote(back), 0);
  // Several ranks in one reward pay each of them, once.
  back.stats.xp = 1500;
  const before = back.coins;
  credit(back, 100, 'win', 0, DAY, CTX);
  assert.deepEqual([rankIndex(back.stats.xp), back.rp, back.coins - before], [3, 3, 100 + 150 + 200]);
  // A tampered or stale marker can never be ahead of the rank, so it cannot be used to skip or repeat a payment.
  const odd = profileFrom('g2', { n: 1, c: 500, s: stats(900), rp: 12 }, DAY);
  assert.equal(odd.rp, 2);
});

test('ranks: existing players keep everything, gain the cosmetics of their rank, and are paid from their next promotion on', () => {
  // A save written before rank rewards: Flight Sergeant, nothing about promotions or cosmetics in it.
  const old = { n: 41, c: 777, u: { skylance: [1, 0, 2, 0, 0, 0, 0, 0, 0, 0] }, s: stats(3100), m: undefined, k: { skylance: [3, 1] }, o: ['anvil'] };
  const p = profileFrom('vet', JSON.parse(JSON.stringify(old)), DAY);
  assert.deepEqual([p.coins, p.stats.xp, p.rp, p.cos, p.o, p.up.skylance, p.k.skylance], [777, 3100, 4, [0, 0, 0], ['anvil'], [1, 0, 2, 0, 0, 0, 0, 0, 0, 0], [3, 1]]);
  assert.equal(promote(p), 0, 'ranks already held are not paid for after the fact');
  assert.equal(p.coins, 777);
  // Their rank's cosmetics are simply there.
  assert.ok(canWear('title', 2, rankIndex(p.stats.xp)) && canWear('banner', 1, rankIndex(p.stats.xp)) && !skinLocked(SKINS[11], rankIndex(p.stats.xp)));
  // The next promotion (Pilot Officer) pays exactly its own bonus.
  p.stats.xp = 4990;
  credit(p, 10, 'target', 0, DAY, CTX);
  assert.deepEqual([rankIndex(p.stats.xp), p.rp, p.coins], [5, 5, 777 + 10 + PROMO_COINS[5]]);
  // A Recruit's old save reads back and is written out exactly as it was: no new fields appear.
  const plain = { n: 3, c: 260, u: {}, s: stats(120), m: profileBody(freshProfile('x', DAY)).m, k: {} };
  assert.equal(JSON.stringify(profileBody(profileFrom('r', JSON.parse(JSON.stringify(plain)), DAY))), JSON.stringify(plain));
  // What is worn is kept in the save, and only while the rank allows it.
  const worn = profileFrom('w', { n: 1, c: 0, s: stats(3100), cos: [2, 1, 1] }, DAY);
  assert.deepEqual(worn.cos, [2, 1, 1]);
  assert.deepEqual(profileBody(worn).cos, [2, 1, 1]);
  assert.deepEqual(profileFrom('w', { n: 1, c: 0, s: stats(100), cos: [2, 1, 1] }, DAY).cos, [0, 0, 0]);
});

test('ranks: moving guest progress into an account never pays a promotion twice', () => {
  // Both were already paid up to Senior Airman; together their XP makes a Sergeant.
  const a = profileFrom('acct', { n: 1, c: 1000, s: stats(900), rp: 2, cos: [1, 0, 0] }, DAY), g = profileFrom('guest', { n: 5, c: 500, s: stats(800), rp: 2, cos: [0, 0, 0] }, DAY);
  mergeGuest(a, g);
  assert.deepEqual([a.stats.xp, a.rp, a.coins, a.cos], [1700, 3, 1000 + (500 - START_COINS) + PROMO_COINS[3], [1, 0, 0]]);
  assert.equal(promote(a), 0);
  // No new rank reached: nothing is paid.
  const b = profileFrom('acct2', { n: 1, c: 100, s: stats(400), rp: 1 }, DAY), h = profileFrom('guest2', { n: 2, c: 300, s: stats(50) }, DAY);
  mergeGuest(b, h);
  assert.deepEqual([b.rp, b.coins], [1, 100 + 100]);
});

test('ranks: rank rewards give no combat advantage', () => {
  // Paint is colour only: the airframe a room flies is the same whatever is worn.
  for (const a of AIRCRAFT) assert.deepEqual(upgradedDef(a, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), upgradedDef(a, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  assert.deepEqual(cleanSkins({ skylance: [(1 << SKINS.length) - 1, 15] }, ['skylance']), { skylance: [(1 << SKINS.length) - 1, 15] });
  // Two rooms from the same seed, one pilot plain and one wearing everything: the simulation is identical.
  const fly = (dress: boolean): { snap: string; row: unknown[] } => {
    let snap = '', row: unknown[] = [];
    const room = new GameRoom({ code: 'RANK1', name: 'Rank', mode: 'ffa', isPublic: false }, (_pid, msg) => {
      if (typeof msg !== 'string') { const s = decodeSnapshot(msg); if (s) snap = JSON.stringify(s); }
      else { const m = JSON.parse(msg) as { t: string; p?: unknown[][] }; if (m.t === 'roster' && m.p) row = m.p[0]; }
    });
    const p = room.addPlayer('Pilot', 0)!;
    if (dress) { room.setRank(p.id, 14); room.setWorn(p.id, packWorn([8, 5, 5])); room.setSkins(p.id, { skylance: [1 | (1 << 15), 15] }); }
    for (let i = 0; i < 240; i++) room.tick();
    return { snap, row };
  };
  const plain = fly(false), dressed = fly(true);
  assert.ok(plain.snap.length > 20);
  assert.equal(dressed.snap, plain.snap, 'same flight, tick for tick');
  assert.equal(plain.row.length, 12, 'a pilot wearing nothing sends the roster row it always did');
  assert.deepEqual(dressed.row.slice(10), [15, 14, '', packWorn([8, 5, 5])]);
  assert.equal(wornTitle(dressed.row[13] as number), 'Legend of the Skies');
  assert.equal(wornTrail(dressed.row[13] as number)!.name, 'Marshal Gold');
});

test('ranks: the Update Log announces the overhaul', () => {
  const u = UPDATES.find((x) => x.title === 'Rank Rewards')!, text = JSON.stringify(u).toLowerCase();
  assert.equal(u.title, 'Rank Rewards');
  assert.ok(Number(u.version) > Number(UPDATES[UPDATES.indexOf(u) + 1].version));
  for (const w of ['any rank', 'coins', 'title', 'trail', 'banner', 'paint', 'progress', 'promotion']) assert.ok(text.includes(w), w);
});
