import assert from 'node:assert/strict';
import test from 'node:test';
import { Vector3 } from 'three';
import { bombImpact } from '../src/shared/bots.ts';
import { steerToward } from '../src/shared/flight.ts';
import { AIRFIELDS, GROUND_TARGETS, SITES } from '../src/shared/map.ts';
import {
  BTN_ASSIST, BTN_BOMB, BTN_BRAKE, BTN_FIRE, BTN_FLARE, BTN_MISSILE, NO_TARGET, encodeInput, type GameEvent, type InputPacket, type RewardReason,
} from '../src/shared/protocol.ts';
import { DT, GameRoom, type Player } from '../src/shared/room.ts';
import { GUN_LOCK, newGunLock, stepGunLock } from '../src/client/gunLock.ts';
import { defaultKeys } from '../src/client/settings.ts';
import * as W from '../src/shared/weapons.ts';

// The tutorial talks to a page and to the browser's storage; give it stand-ins before loading it.
const store = new Map<string, string>();
const fakeEl = (): Record<string, unknown> => ({ textContent: '', hidden: true, classList: { add() { /* no page */ }, remove() { /* no page */ } } });
const els = new Map<string, Record<string, unknown>>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
  document: { getElementById: (id: string) => { if (!els.has(id)) els.set(id, fakeEl()); return els.get(id); } },
});
const { LESSONS, Tutorial, lessonsDone, resetLessons } = await import('../src/client/tutorial.ts');

const FWD = new Vector3(0, 0, -1);

/** A practice room with a scripted pilot, wired to the tutorial the way the game wires it. */
function school(control: 'keyboard' | 'pointer', start = 0) {
  const rewards: RewardReason[] = [];
  const pending: GameEvent[] = [];
  const room = new GameRoom({ code: 'LOCAL', name: 'Flight School', mode: 'practice', isPublic: false, drones: 0, calm: true, onReward: (_p, _n, why) => rewards.push(why) }, (_pid, msg) => {
    if (typeof msg === 'string') { const m = JSON.parse(msg); if (m.t === 'ev') pending.push(...m.e); }
  });
  const me = room.addPlayer('Cadet', 0)!;
  const hits = new Set<string>();
  const settings = { control, keys: defaultKeys(), mapZoom: 1 };
  let sel = -1;
  // The gun lock as the client runs it: the same state machine, fed from the cadet's own aircraft.
  const gun = newGunLock();
  let cancel = false;
  const centre: string[] = [];
  const game = {
    settings, input: { hit: (code: string) => hits.has(code) },
    hud: { center: (a: string) => { centre.push(a); } }, sfx: { bonus() { /* silent */ }, lockOn() { /* silent */ } },
  };
  const session = {
    onEvent: null as ((e: GameEvent) => void) | null,
    resync() { /* nothing to predict here */ },
    tutor: () => {
      const f = FWD.clone().applyQuaternion(me.state.quat), t = room.players.get(me.lockId);
      return {
        alive: me.alive, pos: me.state.pos, speed: me.state.vel.length(), heading: Math.atan2(-f.x, -f.z), nose: f.y, throttle: me.input.throttle,
        own: me.alive ? { hp: me.hp, missiles: me.missiles, bombs: me.bombs, flares: me.flares, supply: me.supply } : null, def: me.def,
        lockReady: !!t && me.lockTime >= W.LOCK_TIME * t.def.lockTimeMul, lockId: me.lockId, sel, gun, aimYaw: me.aimYaw, aimPitch: me.aimPitch,
      };
    },
  };
  let left = false;
  const tutorial = new Tutorial(game as never, session as never, { room, playerId: me.id } as never, start);
  tutorial.onLeave = () => { left = true; };
  let seq = 0;
  const frame = (o: Partial<InputPacket>, keys: string[] = []): void => {
    room.receiveInput(me.id, new DataView(encodeInput({ seq: ++seq, viewTime: room.time, pitch: 0, yaw: 0, roll: 0, throttle: 0.8, buttons: 0, target: NO_TARGET, ...o })));
    room.tick();
    for (const e of pending.splice(0)) session.onEvent?.(e);
    const fwd = FWD.clone().applyQuaternion(me.state.quat);
    let best = -1, held = false;
    for (const d of room.players.values()) {
      if (!d.drone || !d.alive) continue;
      const rel = d.state.pos.clone().sub(me.state.pos), dist = rel.length(), ang = fwd.angleTo(rel);
      if (dist < GUN_LOCK.range && ang < GUN_LOCK.cone) best = d.id;
      if (d.id === gun.id) held = gun.phase === 'locked' ? dist < GUN_LOCK.trackRange && ang < GUN_LOCK.trackCone : dist < GUN_LOCK.range && ang < GUN_LOCK.cone;
    }
    stepGunLock(gun, DT, { on: me.alive, best, held, chosen: -1, box: true, blocked: false, manual: false, cancel, ground: false });
    cancel = false;
    hits.clear();
    for (const k of keys) hits.add(k);
    tutorial.update(DT);
  };
  return { room, me, tutorial, settings, rewards, frame, centre, left: () => left, select: (id: number) => { sel = id; }, gun, cancelGun: () => { cancel = true; }, text: () => String(els.get('tutor-text')!.textContent), title: () => String(els.get('tutor-title')!.textContent) };
}

type School = ReturnType<typeof school>;
const drones = (s: School): Player[] => [...s.room.players.values()].filter((p) => p.drone && p.alive);
const aim = new Vector3(), ctl = { pitch: 0, yaw: 0, roll: 0, throttle: 0.8, brake: false };
/** Stick inputs that fly the cadet towards a point. */
function towards(s: School, x: number, y: number, z: number): Partial<InputPacket> {
  aim.set(x - s.me.state.pos.x, y - s.me.state.pos.y, z - s.me.state.pos.z).normalize();
  steerToward(s.me.state, aim, ctl, 3);
  return { pitch: ctl.pitch, yaw: ctl.yaw, roll: ctl.roll };
}
const level = (s: School): Partial<InputPacket> => { const f = FWD.clone().applyQuaternion(s.me.state.quat); return towards(s, s.me.state.pos.x + f.x * 1000, s.me.state.pos.y, s.me.state.pos.z + f.z * 1000); };

/** What a competent cadet does in each lesson, frame by frame. */
const PILOTS: Record<string, (s: School, text: string) => [Partial<InputPacket>, string[]]> = {
  flight: (s, text) => {
    if (/^Climb/.test(text)) return [{ pitch: 0.5 }, []];
    if (/^Descend/.test(text)) return [{ pitch: -0.4 }, []];
    const f = FWD.clone().applyQuaternion(s.me.state.quat), p = s.me.state.pos;
    // A level turn: aim at a point abeam, as the keyboard's fly-by-wire and the pointer both do.
    if (/^Turn left/.test(text)) return [towards(s, p.x + f.z * 800 + f.x * 300, p.y, p.z - f.x * 800 + f.z * 300), []];
    if (/^Now turn right/.test(text)) return [towards(s, p.x - f.z * 800 + f.x * 300, p.y, p.z + f.x * 800 + f.z * 300), []];
    if (/^Throttle/.test(text)) return [{ ...level(s), throttle: 1 }, []];
    if (/^Slow down/.test(text)) return [{ ...level(s), throttle: 0.1 }, []];
    return [{ ...level(s), throttle: 0.8 }, ['Enter']];
  },
  guns: (s) => {
    const d = drones(s)[0];
    if (!d) return [level(s), []];
    const rel = d.state.pos.clone().sub(s.me.state.pos), tof = Math.max(0, W.leadTime(rel.x, rel.y, rel.z, d.state.vel.x - s.me.state.vel.x, d.state.vel.y - s.me.state.vel.y, d.state.vel.z - s.me.state.vel.z, W.BULLET_SPEED));
    const p = d.state.pos.clone().addScaledVector(d.state.vel, tof).addScaledVector(s.me.state.vel, -tof);
    return [{ ...towards(s, p.x, p.y, p.z), throttle: rel.length() < 250 ? 0.3 : 0.8, buttons: rel.length() < 900 ? BTN_FIRE | BTN_ASSIST : 0 }, []];
  },
  gunlock: (s, text) => {
    if (/Shaken off/.test(text)) return [level(s), ['Enter']];
    const f = FWD.clone().applyQuaternion(s.me.state.quat), p = s.me.state.pos;
    // Being hunted: a steady hard turn, which is what the lesson asks for.
    if (/enemy can lock you/.test(text)) return [towards(s, p.x + f.z * 800 + f.x * 200, p.y, p.z - f.x * 800 + f.z * 200), []];
    const [inp] = PILOTS.guns(s, text);
    if (/always in charge/.test(text) && s.gun.phase === 'locked') s.cancelGun();
    // The rounds are fired by hand, unguided, and only once the lock is held.
    return [{ ...inp, buttons: /^Locked/.test(text) ? BTN_FIRE : 0 }, []];
  },
  missiles: (s, text) => {
    const list = drones(s), d = list[0];
    if (!d) return [level(s), []];
    if (/select one/.test(text)) s.select(list[Math.floor(s.room.time / 700) % list.length].id); else s.select(d.id);
    const ready = s.me.lockId === d.id && s.me.lockTime >= W.LOCK_TIME * d.def.lockTimeMul && s.me.pylons.some((c) => c <= 0) && s.room.tickN % 8 === 0;
    const far = d.state.pos.distanceTo(s.me.state.pos);
    return [{ ...towards(s, d.state.pos.x, d.state.pos.y, d.state.pos.z), throttle: far < 450 ? 0.2 : 0.8, target: d.id, buttons: ready && far > 250 ? BTN_MISSILE : 0 }, []];
  },
  flares: (s) => {
    const priv = s.room as unknown as { missiles: { target: number; pos: Vector3 }[] };
    const m = priv.missiles.find((x) => x.target === s.me.id);
    const press = !!m && m.pos.distanceTo(s.me.state.pos) < 500 && s.room.tickN % 2 === 0;
    return [{ ...level(s), buttons: press ? BTN_FLARE : 0 }, ['Enter']];
  },
  bombing: (s) => {
    const site = SITES.find((x) => x.name === 'Outpost Alpha')!, pos = s.me.state.pos, out = new Vector3();
    bombImpact(pos, s.me.state.vel, site.y, out);
    const near = site.targets.some((i) => s.room.targetState(i).alive && Math.hypot(GROUND_TARGETS[i].x - out.x, GROUND_TARGETS[i].z - out.z) < 45);
    const dist = Math.hypot(site.x - pos.x, site.z - pos.z), away = s.me.state.vel.x * (site.x - pos.x) + s.me.state.vel.z * (site.z - pos.z) < 0;
    // Run in over the site; once past it, fly on level until the lesson brings the cadet round again.
    const steer = away && dist > 300 ? level(s) : towards(s, site.x, site.y + 400, site.z);
    return [{ ...steer, buttons: near ? BTN_BOMB : 0 }, ['Enter']];
  },
  resupply: (s) => {
    const a = AIRFIELDS[0], pos = s.me.state.pos, sp = s.me.state.vel.length();
    const over = Math.abs(pos.z - a.z) < a.length / 2 + 900;
    return [{ ...towards(s, a.x, a.elev + (over ? 100 : 220), pos.z - 500), throttle: sp > 100 ? 0.05 : 0.55, buttons: sp > 112 ? BTN_BRAKE : 0 }, ['Enter']];
  },
  minimap: (s, text) => {
    const site = SITES.find((x) => x.name === 'Ironworks Yard')!;
    if (/to change how much/.test(text)) s.settings.mapZoom = (s.settings.mapZoom + 1) % 3;
    return [/Now navigate/.test(text) ? towards(s, site.x, 1500, site.z) : level(s), ['Enter']];
  },
  naval: (s, text) => {
    const me = s.me, d = drones(s).find((x) => !x.def.ship), helm = { pitch: 0, roll: 0, throttle: 1 };
    if (/^Now put the rudder over/.test(text)) return [{ ...helm, yaw: 1 }, []];
    if (/^The weapons are aimed/.test(text)) return [{ ...helm, yaw: 0, aimYaw: me.aimYaw + 0.06, aimPitch: 0.1 }, []];
    if (d && /^A target drone|^Missiles:/.test(text)) {
      // Lay the mounts on the drone, leading it for the guns.
      const rel = d.state.pos.clone().sub(me.state.pos), tof = /^Missiles/.test(text) ? 0 : rel.length() / W.BULLET_SPEED;
      rel.addScaledVector(d.state.vel, tof);
      const locked = me.lockId === d.id && me.lockTime >= W.LOCK_TIME * d.def.lockTimeMul && s.room.tickN % 8 === 0;
      return [{ ...helm, yaw: 0, aimYaw: Math.atan2(-rel.x, -rel.z), aimPitch: Math.atan2(rel.y, Math.hypot(rel.x, rel.z)), buttons: /^Missiles/.test(text) ? (locked ? BTN_MISSILE : 0) : BTN_FIRE }, []];
    }
    if (/^The naval cannon/.test(text)) return [{ ...helm, yaw: 0, aimYaw: me.aimYaw, aimPitch: 0.2, buttons: s.room.tickN % 8 === 0 ? BTN_BOMB : 0 }, []];
    return [{ ...helm, yaw: 0, aimYaw: me.aimYaw, aimPitch: me.aimPitch }, ['Enter']];
  },
  progress: (s) => [level(s), ['Enter']],
};

test('flight school: every lesson can be completed by a pilot who follows it, with either way of steering, and pays nothing', { timeout: 180_000 }, () => {
  for (const control of ['keyboard', 'pointer'] as const) {
    resetLessons();
    const s = school(control);
    const seen = new Set<string>();
    for (let i = 0; i < LESSONS.length; i++) {
      const L = LESSONS[i];
      assert.equal(s.tutorial.current, i, `lesson ${i + 1} is running`);
      let frames = 0;
      while (!lessonsDone().has(L.id) && frames < 30 * 150) {
        const text = s.text();
        seen.add(text);
        assert.ok(text.length > 20 && !/undefined|NaN|\[object/.test(text), `a readable instruction: ${text}`);
        const [inp, keys] = PILOTS[L.id](s, text);
        // "Enter" is only pressed now and then, as a person would after reading.
        s.frame(inp, frames % 45 === 44 ? keys : []);
        frames++;
      }
      if (process.env.SHOW) console.log(control, L.id, (frames / 30).toFixed(1) + " s");
      assert.ok(lessonsDone().has(L.id), `${control}: "${L.name}" completed (stuck on: ${s.text()})`);
      assert.match(s.title(), new RegExp(`Lesson ${i + 1} of ${LESSONS.length}`));
      // Enter moves on to the next lesson (or out of the school after the last).
      for (let k = 0; k < 3; k++) s.frame(level(s), k === 1 ? ['Enter'] : []);
    }
    assert.ok(s.left(), 'the school closes after the last lesson');
    assert.equal(lessonsDone().size, LESSONS.length, 'completion is saved');
    assert.deepEqual(s.rewards, [], 'no coins, XP, missions or statistics from any lesson');
    assert.ok(seen.size > 29, 'the steps were shown');
  }
  assert.deepEqual(LESSONS.map((l) => l.id), ['flight', 'guns', 'gunlock', 'missiles', 'flares', 'bombing', 'resupply', 'minimap', 'naval', 'progress']);
});

test('flight school: lessons can be skipped, replayed out of order and restarted after a crash; completion survives a reload', () => {
  resetLessons();
  const s = school('keyboard', 3);
  assert.equal(s.tutorial.current, 3, 'starts at the lesson that was asked for');
  for (let i = 0; i < 30; i++) s.frame(level(s));
  // Skip two lessons with N: they are not ticked.
  s.frame(level(s), ['KeyN']); s.frame(level(s)); s.frame(level(s), ['KeyN']); s.frame(level(s));
  assert.equal(s.tutorial.current, 5);
  assert.equal(lessonsDone().size, 0, 'a skipped lesson is not marked complete');
  // Jump back to an earlier one from the lesson list and finish it.
  s.tutorial.go(LESSONS.findIndex((l) => l.id === 'progress'));
  let frames = 0;
  while (!lessonsDone().has('progress') && frames++ < 900) s.frame(level(s), frames % 20 === 0 ? ['Enter'] : []);
  assert.deepEqual([...lessonsDone()], ['progress']);
  // A crash puts the cadet back at the start of the lesson rather than ending the school.
  s.tutorial.go(0);
  for (let i = 0; i < 60; i++) s.frame(level(s), i % 20 === 19 ? ['Enter'] : []);
  assert.match(s.text(), /^Climb/);
  s.me.state.pos.y = -20;
  for (let i = 0; i < 30 * 6; i++) s.frame(level(s));
  assert.ok(s.me.alive, 'flying again');
  assert.match(s.text(), /Welcome to Flight School/, 'back at the first step of the same lesson');
  assert.ok(s.me.state.pos.y > 1000, 'and back at its starting position');
  // What was completed is read back from storage by a fresh page.
  assert.ok(store.get('planeWarfare.tutorial.v1')!.includes('progress'));
  assert.ok(lessonsDone().has('progress'));
});

test('flight school: the training aids exist only in Practice Mode', () => {
  const online = new GameRoom({ code: 'REAL1', name: 'Real', mode: 'ffa', isPublic: true, calm: true }, () => { /* nobody listening */ });
  const a = online.addPlayer('A', 0)!, b = online.addPlayer('B', 0)!;
  for (let i = 0; i < 90; i++) online.tick();
  const before = a.state.pos.clone(), hp = a.hp;
  online.drillPlace(a.id, 0, 500, 0, 0, 100);
  online.drillStores(a.id, 0.2, 0, 0, 0);
  online.drillMissile(b.id, 300);
  assert.equal(online.drillDrone('Cheat', 0, true), null);
  online.drillClear();
  assert.ok(a.state.pos.distanceTo(before) < 1e-9 && a.hp === hp, 'an online room ignores every one of them');
  assert.equal((online as unknown as { missiles: unknown[] }).missiles.length, 0);
  assert.equal(online.players.size, 2);
});
