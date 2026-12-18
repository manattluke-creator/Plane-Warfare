/**
 * Flight School: an optional, offline, step-by-step tutorial. It runs on the same in-browser practice
 * room as Practice Mode (so nothing in it can reach the server or earn anything), stages each lesson
 * with the room's training aids, and watches what the pilot does to tick the steps off.
 */
import { SHIPS, gunLockRange } from '../shared/aircraft.ts';
import { NAVAL_SPEED, SHIP_LIMIT } from '../shared/ship.ts';
import { AIRFIELDS, SITES } from '../shared/map.ts';
import { SUPPLY_ACTIVE, SUPPLY_FULL, type GameEvent } from '../shared/protocol.ts';
import type { GameRoom, Player } from '../shared/room.ts';
import { SUPPLY_ALT, SUPPLY_SPEED } from '../shared/supply.ts';
import { FLARES } from '../shared/weapons.ts';
import type { Game } from './game.ts';
import type { LocalLink } from './net.ts';
import type { Session } from './session.ts';
import { GUN_LOCK } from './gunLock.ts';
import { CAMERAS, activeKeys, keyFlight, keyName, shipAim, shipHelm } from './settings.ts';

const KEY = 'planeWarfare.tutorial.v1';

/** Ids of the lessons this browser has completed. */
export function lessonsDone(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { done?: unknown };
    return new Set(Array.isArray(raw.done) ? raw.done.filter((x): x is string => typeof x === 'string') : []);
  } catch { return new Set(); }
}
function saveDone(done: Set<string>): void {
  try { localStorage.setItem(KEY, JSON.stringify({ done: [...done] })); } catch { /* storage unavailable: the lessons still work */ }
}
/** Forgets completed lessons (the menu's "start over"). */
export function resetLessons(): void { saveDone(new Set()); }

type View = ReturnType<Session['tutor']>;
interface Ctx {
  game: Game; room: GameRoom; me: Player; v: View;
  /** Events since the current step began, and numbers a step wants to remember. */
  ev: GameEvent[]; m: Record<string, number>;
  /** Seconds in the current step. */
  t: number;
  k: (action: Parameters<typeof keyOf>[1]) => string;
  pointer: boolean; keyboard: boolean;
  /** Arrow-key flight (a kind of keyboard flight). */
  arrows: boolean;
}
interface Step {
  text: (c: Ctx) => string;
  /** Runs when the step begins. */
  enter?: (c: Ctx) => void;
  /** Runs every frame of the step. */
  tick?: (c: Ctx) => void;
  /** Finished when this returns true. A step without it is a page to read: Enter continues. */
  done?: (c: Ctx) => boolean;
}
export interface Lesson { id: string; name: string; blurb: string; setup: (c: Ctx) => void; steps: Step[]; /** Taken at the helm of a Patrol Boat rather than in the pilot's aircraft. */ ship?: boolean }

function keyOf(game: Game, a: keyof Game['settings']['keys']): string { return keyName(activeKeys(game.settings)[a]); }
const turned = (from: number, to: number): number => { let d = to - from; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
const dist2 = (c: Ctx, x: number, z: number): number => Math.hypot(c.v.pos.x - x, c.v.pos.z - z);
const mine = (c: Ctx, f: (e: GameEvent) => boolean): boolean => c.ev.some(f);
const site = (name: string) => SITES.find((s) => s.name === name)!;
const HOME = AIRFIELDS[0];

/**
 * Keeps `want` passive target drones in front of the pilot: a missing one is replaced, and one that has
 * been left behind or wandered off is brought back (at most every few seconds, and never while it is
 * close enough to be shot at, so a drone does not vanish from under the guns).
 */
function keepAhead(c: Ctx, want: number, aircraft: number): void {
  const drones = [...c.room.players.values()].filter((p) => p.drone);
  const fx = -Math.sin(c.v.heading), fz = -Math.cos(c.v.heading), me = c.v.pos, y = Math.max(900, Math.min(2000, me.y));
  const spot = (i: number): [number, number] => { const side = want > 1 ? (i - (want - 1) / 2) * 300 : 0; return [me.x + fx * 600 - fz * side, me.z + fz * 600 + fx * side]; };
  if (c.t < c.m.re) return;
  for (let i = drones.length; i < want; i++) {
    const [x, z] = spot(i), d = c.room.drillDrone('Target drone', aircraft, true, x + fx * 9000, y, z + fz * 9000);
    if (d) { c.room.drillPlace(d.id, x, y, z, c.v.heading, 110); c.m.re = c.t + 4; }
  }
  drones.forEach((d, i) => {
    if (!d.alive) return;
    const rx = d.state.pos.x - me.x, rz = d.state.pos.z - me.z, far = Math.hypot(rx, rz), front = rx * fx + rz * fz;
    if (far < 1500 && front > -200) return;
    const [x, z] = spot(i);
    d.waypoint.set(x + fx * 9000, y, z + fz * 9000);
    c.room.drillPlace(d.id, x, y, z, c.v.heading, 110);
    c.m.re = c.t + 5;
  });
}

/**
 * Naval Training: one passive drone kept within reach of the ship's weapons, crossing ahead of where they point. A missing one is
 * replaced and one that has flown off is brought back, never while it is close enough to be under fire.
 */
function droneForShip(c: Ctx): void {
  if (c.t < (c.m.re ?? 0)) return;
  const me = c.v.pos, fx = -Math.sin(c.v.aimYaw), fz = -Math.cos(c.v.aimYaw), x = me.x + fx * 650, z = me.z + fz * 650, y = 260;
  let d = [...c.room.players.values()].find((p) => p.drone && !p.def.ship);
  if (!d) d = c.room.drillDrone('Target drone', 2, true, x - fz * 9000, y, z + fx * 9000) ?? undefined;
  else if (d.alive && Math.hypot(d.state.pos.x - me.x, d.state.pos.z - me.z) < 1100 && d.state.pos.y > 120) return;
  if (!d) return;
  d.waypoint.set(x - fz * 9000, y, z + fx * 9000);
  c.room.drillPlace(d.id, x + fz * 350, y, z - fx * 350, c.v.aimYaw + Math.PI / 2, 75);
  c.m.re = c.t + 5;
}

/** A calm stretch of sky, well above every peak, heading north. */
function openSky(c: Ctx): void { c.room.drillClear(); c.room.drillPlace(c.me.id, 1400, 1500, 4300, 0, 150); c.room.drillStores(c.me.id, 1, 99, 99, 99); }

export const LESSONS: Lesson[] = [
  {
    id: 'flight', name: 'Flight controls', blurb: 'Climbing, diving, turning and the throttle, with the keyboard or the trackpad.',
    setup: openSky,
    steps: [
      {
        text: (c) => (c.keyboard
          ? `Welcome to Flight School. You are flying with the ${c.arrows ? 'arrow keys' : 'keyboard'}: ${c.k('pitchUp')} and ${c.k('pitchDown')} raise and lower the nose, ${c.k('turnLeft')} and ${c.k('turnRight')} turn. Let go and the wings level themselves while the nose stays where you left it.`
          : c.pointer ? 'Welcome to Flight School. You are steering with the trackpad or mouse: the aircraft flies towards the pointer. Keep the pointer in the middle of the screen to fly straight and level.'
            : 'Welcome to Flight School. The aircraft follows your mouse; the keyboard keys work as well.')
          + ' You can change how you steer on the main menu at any time.',
      },
      {
        text: (c) => (c.keyboard ? `Climb: hold ${c.k('pitchUp')} until you have gained 150 m.` : c.pointer ? 'Climb: move the pointer above the middle of the screen until you have gained 150 m.' : 'Climb: pull the nose up until you have gained 150 m.'),
        enter: (c) => { c.m.y = c.v.pos.y; },
        done: (c) => c.v.pos.y > c.m.y + 150,
      },
      {
        text: (c) => (c.keyboard ? `Descend: hold ${c.k('pitchDown')} until you have lost 150 m. Speed builds up in a dive.` : c.pointer ? 'Descend: move the pointer below the middle until you have lost 150 m. Speed builds up in a dive.' : 'Descend: push the nose down until you have lost 150 m.'),
        enter: (c) => { c.m.y = c.v.pos.y; },
        done: (c) => c.v.pos.y < c.m.y - 150,
      },
      {
        text: (c) => (c.keyboard ? `Turn left: hold ${c.k('turnLeft')} and watch the compass arrow on the minimap swing round.` : c.pointer ? 'Turn left: move the pointer to the left side of the screen. The farther out, the tighter the turn.' : 'Turn left through a quarter of a circle.'),
        enter: (c) => { c.m.h = c.v.heading; c.m.sum = 0; },
        tick: (c) => { c.m.sum += turned(c.m.h, c.v.heading); c.m.h = c.v.heading; },
        done: (c) => c.m.sum > 1.2,
      },
      {
        text: (c) => (c.keyboard ? `Now turn right with ${c.k('turnRight')}. ${c.k('rollLeft')} and ${c.k('rollRight')} roll the wings if you want a steeper bank.` : c.pointer ? 'Now turn right: pointer to the right side of the screen.' : 'Now turn right through a quarter of a circle.'),
        enter: (c) => { c.m.h = c.v.heading; c.m.sum = 0; },
        tick: (c) => { c.m.sum += turned(c.m.h, c.v.heading); c.m.h = c.v.heading; },
        done: (c) => c.m.sum < -1.2,
      },
      {
        text: (c) => `Throttle: hold ${c.k('throttleUp')} for full power. The THR bar on the left shows the setting.`,
        done: (c) => c.v.throttle > 0.97,
      },
      {
        text: (c) => `Slow down: hold ${c.k('throttleDown')} to close the throttle, and ${c.k('brake')} is the air brake. Slow aircraft turn tighter, but below the stall speed the nose drops.`,
        done: (c) => c.v.throttle < 0.3,
      },
      {
        text: (c) => `Set the throttle back to about 80% with ${c.k('throttleUp')}. ${c.k('level')} levels the aircraft whenever you lose track of the horizon, and ${c.k('camera')} changes the camera.`,
        done: (c) => c.v.throttle > 0.7 && c.v.throttle < 0.92,
      },
    ],
  },
  {
    id: 'guns', name: 'Machine guns and aim assist', blurb: 'Leading a target and using the green aim box.',
    setup: (c) => { openSky(c); const d = c.room.drillDrone('Target drone', 2, true, 1400, 1500, -4500); if (d) c.room.drillPlace(d.id, 1400, 1500, 3800, 0, 110); },
    steps: [
      {
        text: (c) => `A slow target drone is ahead, marked in red with its distance. Bullets take time to arrive, so the green box shows where to aim: ahead of the target, not at it. Put the crosshair inside the green box and hold ${c.k('fire')}${c.pointer ? ' (or click)' : ''}.`,
        enter: (c) => { c.m.re = 0; },
        tick: (c) => keepAhead(c, 1, 2),
        done: (c) => mine(c, (e) => e.k === 'hit' && e.a === c.me.id),
      },
      {
        text: (c) => `Good hits. With aim assist on, rounds fired inside the box are guided onto the target. Keep firing in short bursts until the drone is destroyed. The GUN counter shows your rounds; ${c.k('reload')} reloads early.`,
        enter: (c) => { c.m.re = 0; },
        tick: (c) => keepAhead(c, 1, 2),
        done: (c) => mine(c, (e) => e.k === 'kill' && e.killer === c.me.id),
      },
    ],
  },
  {
    id: 'gunlock', name: 'Gun Lock Assist', blurb: 'Getting a gun lock, firing with it, taking back control and shaking off an enemy.',
    setup: (c) => { openSky(c); const d = c.room.drillDrone('Target drone', 2, true, 1400, 1500, -4500); if (d) c.room.drillPlace(d.id, 1400, 1500, 3850, 0, 110); },
    steps: [
      {
        text: (c) => `Gun Lock Assist helps you hold your aim. Keep the red drone near your crosshair, closer than ${gunLockRange(c.me.def).toLocaleString('en-US')} m, for ${GUN_LOCK.time} seconds. The count starts when the green aim-assist box (AIM HERE) appears on it and runs only while that box is on your screen: a yellow ring fills up around it and turns green when you have the lock.${c.game.settings.gunLock ? '' : ' (It is switched off in Settings, but works during this lesson.)'}${c.game.settings.aimAssist ? '' : ' Aim assist is switched off in Settings: switch it on first, because the count starts with its green box.'}`,
        enter: (c) => { c.m.re = 0; },
        tick: (c) => keepAhead(c, 1, 2),
        done: (c) => c.v.gun.phase === 'locked',
      },
      {
        text: (c) => `Locked. For up to ${GUN_LOCK.hold} seconds your aircraft eases its own nose toward the green aim box, gently: it never uses more than ${Math.round(GUN_LOCK.authority * 100)}% of its turning power, and the rounds are not guided. You still fire: hold ${c.k('fire')}${c.pointer ? ' (or click)' : ''} when the box reads FIRE and hit the drone. If the lock runs out, hold the drone in your sights again.`,
        enter: (c) => { c.m.re = 0; },
        tick: (c) => keepAhead(c, 1, 2),
        done: (c) => mine(c, (e) => e.k === 'hit' && e.a === c.me.id),
      },
      {
        text: (c) => `You are always in charge. Get a lock again, then take the aircraft back: ${c.keyboard ? `hold ${c.k('turnLeft')} or ${c.k('turnRight')} firmly` : c.pointer ? 'move the pointer well away' : 'steer firmly away'}, or press ${c.k('gunCancel')} to cancel. After a lock ends it rests for ${GUN_LOCK.cooldown} seconds (the grey arc round the crosshair).`,
        enter: (c) => { c.m.re = 0; c.m.had = 0; c.room.drillStores(c.me.id, 1, 99, 99, 99); },
        tick: (c) => { keepAhead(c, 1, 2); if (c.v.gun.phase === 'locked') c.m.had = 1; },
        done: (c) => c.m.had === 1 && c.v.gun.phase === 'cooldown',
      },
      {
        text: (c) => `An enemy can lock you the same way, and you get out the same way a target gets out of yours: do not fly straight. A hostile drone is behind you. The warning in the middle of the screen shows how long you have been in its sights. ${c.keyboard ? `Hold ${c.k('turnLeft')} or ${c.k('turnRight')}` : 'Turn hard'} and keep turning until you have been out of its sights for three seconds.`,
        enter: (c) => {
          c.room.drillClear();
          const h = c.v.heading, bx = c.v.pos.x + Math.sin(h) * 420, bz = c.v.pos.z + Math.cos(h) * 420;
          const d = c.room.drillDrone('Hunter drone', 0, false, bx, c.v.pos.y, bz);
          if (d) c.room.drillPlace(d.id, bx, c.v.pos.y, bz, h, c.v.speed);
          c.m.id = d ? d.id : -1; c.m.in = 0; c.m.out = 0; c.m.seen = 0; c.m.top = 0;
        },
        tick: (c) => {
          const d = c.room.players.get(c.m.id);
          if (!d || !d.alive) { c.m.out += 1 / 60; return; }
          // The drone's guns do little, and the hull is kept topped up: this is about getting out of its sights.
          if (c.t > c.m.top) { c.m.top = c.t + 1; c.room.drillStores(c.me.id, 1, 99, 99, 99); }
          const rx = c.v.pos.x - d.state.pos.x, ry = c.v.pos.y - d.state.pos.y, rz = c.v.pos.z - d.state.pos.z, dist = Math.hypot(rx, ry, rz);
          const q = d.state.quat, fx = -2 * (q.x * q.z + q.w * q.y), fy = 2 * (q.w * q.x - q.y * q.z), fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
          const sights = dist < GUN_LOCK.range && Math.acos(Math.max(-1, Math.min(1, (rx * fx + ry * fy + rz * fz) / Math.max(dist, 1)))) < GUN_LOCK.cone;
          const dt = c.t - (c.m.at ?? c.t);
          c.m.at = c.t;
          if (sights) { c.m.in += dt; c.m.out = 0; c.m.seen = 1; } else { c.m.out += dt; c.m.in = 0; }
          if (sights) c.game.hud.center('', c.m.in >= GUN_LOCK.time ? 'ENEMY GUN LOCK · break hard!' : `In the enemy's sights · gun lock in ${Math.max(0, GUN_LOCK.time - c.m.in).toFixed(0)} s`, 400);
        },
        done: (c) => c.m.seen === 1 && c.m.out >= 3,
      },
      {
        text: () => `Shaken off. A lock needs five steady seconds, so an enemy that keeps turning is hard to lock and one that breaks hard flies out of it. Gun Lock Assist can be switched off in Settings; the regular aim assist is separate.`,
        enter: (c) => { c.room.drillClear(); },
      },
    ],
  },
  {
    id: 'missiles', name: 'Homing missiles and targets', blurb: 'Choosing a target, getting a lock and launching.',
    setup: (c) => {
      openSky(c);
      for (const dx of [-150, 150]) { const d = c.room.drillDrone('Target drone', 0, true, 1400 + dx, 1500, -4500); if (d) c.room.drillPlace(d.id, 1400 + dx, 1500, 3600, 0, 110); }
    },
    steps: [
      {
        text: (c) => `Two drones are ahead. Press ${c.k('target')} to select one: yellow brackets mark it and a line at the top left describes it. Press ${c.k('target')} again for the next.`,
        enter: (c) => { c.m.n = 0; c.m.sel = c.v.sel; c.m.re = 0; },
        tick: (c) => { keepAhead(c, 2, 0); if (c.v.sel !== c.m.sel) { c.m.sel = c.v.sel; if (c.v.sel >= 0) c.m.n++; } },
        done: (c) => c.m.n >= 2,
      },
      {
        text: () => 'Missiles need a lock. Keep the selected drone near the middle of the screen: the ring around it closes, the tone speeds up, and the target line says LOCKED.',
        enter: (c) => { c.m.re = 0; },
        tick: (c) => keepAhead(c, 2, 0),
        done: (c) => c.v.lockReady,
      },
      {
        text: (c) => `Locked. Press ${c.k('missile')}${c.pointer ? ' (or right-click)' : ''} to launch. You carry only a few missiles each life (MSL on the right), and each rail takes time to re-arm.`,
        enter: (c) => { c.m.re = 0; },
        tick: (c) => keepAhead(c, 2, 0),
        done: (c) => mine(c, (e) => e.k === 'launch' && e.id === c.me.id),
      },
      {
        text: () => 'Missile away. Lock and launch again until a drone goes down. A missile fired without a lock flies straight.',
        enter: (c) => { c.m.re = 0; },
        tick: (c) => { keepAhead(c, 2, 0); if ((c.v.own?.missiles ?? 1) === 0) c.room.drillStores(c.me.id, 1, 99, 99, 99); },
        done: (c) => mine(c, (e) => e.k === 'kill' && e.killer === c.me.id && e.w === 'missile'),
      },
    ],
  },
  {
    id: 'flares', name: 'Flares and missile defence', blurb: 'Decoying a missile that is homing on you.',
    setup: openSky,
    steps: [
      {
        text: (c) => `When an enemy launches at you, MISSILE INCOMING flashes and an alarm sounds. Press ${c.k('flare')} to release a flare, then turn hard away. You carry ${FLARES} (FLARE on the right) and must wait three seconds between releases.`,
      },
      {
        text: (c) => `A training missile has been launched behind you. Press ${c.k('flare')} now!`,
        enter: (c) => { c.room.drillStores(c.me.id, 1, 99, 99, 99); c.room.drillMissile(c.me.id, 1100); c.m.next = 9; },
        tick: (c) => { if (c.t > c.m.next) { c.m.next = c.t + 9; c.room.drillStores(c.me.id, 1, 99, 99, 99); c.room.drillMissile(c.me.id, 1100); } },
        done: (c) => mine(c, (e) => e.k === 'flare' && e.o === c.me.id),
      },
      {
        text: (c) => `Flare away. Flares work best with the missile a few hundred metres out, and not every time: keep turning. More missiles are coming; decoy one with ${c.k('flare')}.`,
        enter: (c) => { c.m.next = 6; },
        tick: (c) => { if (c.t > c.m.next) { c.m.next = c.t + 9; c.room.drillStores(c.me.id, 1, 99, 99, 99); c.room.drillMissile(c.me.id, 900); } },
        done: (c) => mine(c, (e) => e.k === 'decoy' && e.o === c.me.id),
      },
      { text: () => 'Missile decoyed. Flares are not replaced until you resupply at a friendly airfield or start a new life, so save them for missiles that are really on you. AI pilots use flares too.' },
    ],
  },
  {
    id: 'bombing', name: 'Bombing ground targets', blurb: 'Camps, sites and the bomb sight.',
    setup: (c) => { const s = site('Outpost Alpha'); c.room.drillClear(); c.room.drillPlace(c.me.id, s.x + 3000, s.y + 420, s.z, Math.PI / 2, 140); c.room.drillStores(c.me.id, 1, 99, 99, 99); },
    steps: [
      {
        text: (c) => `Every camp, town, airfield and outpost has a red pointer in the sky above it with its name, its distance and how much of it is still standing, and a red band painted round it on the ground. An arrow at the edge of the screen points to the one you are tracking when it is out of view; ${c.k('objective')} tracks the next. An outpost is straight ahead. Fly towards its marker; stay at about this height.`,
        done: (c) => dist2(c, site('Outpost Alpha').x, site('Outpost Alpha').z) < 1500,
      },
      {
        text: (c) => `The ring on the ground shows where a bomb dropped now would land. ${c.k('camera')} cycles the cameras: the ${CAMERAS[2]} view looks down. When the ring is on the buildings, hold ${c.k('bomb')}.`,
        tick: (c) => { if (dist2(c, site('Outpost Alpha').x, site('Outpost Alpha').z) > 3400 && c.t > 6) { const s = site('Outpost Alpha'); c.room.drillPlace(c.me.id, s.x + 2600, s.y + 420, s.z, Math.PI / 2, 140); } },
        done: (c) => mine(c, (e) => e.k === 'bomb' && e.o === c.me.id),
      },
      {
        text: () => 'Bombs away. Come round and keep bombing until a structure is destroyed. Bombs re-arm slowly (BOMB on the right); guns also hurt soft targets.',
        tick: (c) => {
          if ((c.v.own?.bombs ?? 1) === 0) c.room.drillStores(c.me.id, 1, 99, 99, 99);
          if (dist2(c, site('Outpost Alpha').x, site('Outpost Alpha').z) > 3600) { const s = site('Outpost Alpha'); c.room.drillPlace(c.me.id, s.x + 2600, s.y + 420, s.z, Math.PI / 2, 140); }
        },
        done: (c) => mine(c, (e) => e.k === 'tdead' && e.by === c.me.id),
      },
      { text: () => 'Target destroyed. In online matches each structure pays coins, bombs pay a bonus, and two, three or five structures in one bombing run earn Double, Triple and Mass Destruction bonuses. Destroying a whole site pays a large bonus shared by everyone who helped. Sites have anti-aircraft guns: weave on the way in.' },
    ],
  },
  {
    id: 'resupply', name: 'Repairs and resupply', blurb: 'Using a friendly airfield to repair and re-arm.',
    setup: (c) => { c.room.drillClear(); c.room.drillPlace(c.me.id, HOME.x, HOME.elev + 320, HOME.z + 2900, 0, 130); c.room.drillStores(c.me.id, 0.35, 0, 0, 1); },
    steps: [
      {
        text: () => 'Your aircraft is damaged and out of missiles. Friendly airfields repair and re-arm you. A green RESUPPLY marker and a green cross on the minimap show the nearest one; its runway is straight ahead. Fly towards it and start descending.',
        done: (c) => dist2(c, HOME.x, HOME.z) < 1500,
      },
      {
        text: (c) => `Fly between the green gates along the runway: lower than ${Math.round(HOME.elev + SUPPLY_ALT)} m on the ALT read-out and slower than ${Math.round(SUPPLY_SPEED * 3.6)} km/h. Close the throttle with ${c.k('throttleDown')} and hold ${c.k('brake')} to brake.`,
        tick: (c) => { if (c.v.pos.z < HOME.z - 1500 || dist2(c, HOME.x, HOME.z) > 3600) { c.room.drillPlace(c.me.id, HOME.x, HOME.elev + 260, HOME.z + 2300, 0, 120); c.room.drillStores(c.me.id, 0.35, 0, 0, 1); } },
        done: (c) => c.v.own?.supply === SUPPLY_ACTIVE,
      },
      {
        text: () => 'The ground crew is working: watch the panel at the bottom. Stay low and slow over the runway until the hull is back above 80%. If you overshoot, come round for another pass.',
        tick: (c) => { if (dist2(c, HOME.x, HOME.z) > 3600) c.room.drillPlace(c.me.id, HOME.x, HOME.elev + 260, HOME.z + 2300, 0, 120); },
        done: (c) => (c.v.own?.hp ?? 0) > c.v.def.hp * 0.8 || c.v.own?.supply === SUPPLY_FULL,
      },
      { text: () => 'Repaired. You can also land: touch down gently on the runway with the wings level and you are served faster on the ground. Service stops for a few seconds whenever you fire or are hit, an enemy base will never serve you, and nothing protects you while you resupply.' },
    ],
  },
  {
    id: 'minimap', name: 'Minimap navigation', blurb: 'Reading the map and finding your way.',
    setup: (c) => { c.room.drillClear(); c.room.drillPlace(c.me.id, -600, 1500, 3700, 0, 150); c.room.drillStores(c.me.id, 1, 99, 99, 99); },
    steps: [
      { text: () => 'The minimap is at the top left. You are the white arrow in the middle and the map turns with you, so up is always ahead; N marks north. Aircraft are arrowheads (blue friendly, red enemy), white dots are missiles, grey lines are runways.' },
      { text: () => 'Sites have shapes: triangles are camps, squares are towns, diamonds are industry, circles are airbases and small dots are outposts. Blue belongs to your team, red to the enemy, amber to nobody; a cross means destroyed.' },
      {
        text: (c) => `Press ${c.k('mapZoom')} to change how much of the island chain the map shows.`,
        enter: (c) => { c.m.z = c.game.settings.mapZoom; },
        done: (c) => c.game.settings.mapZoom !== c.m.z,
      },
      {
        text: () => 'Now navigate: Ironworks Yard is the amber diamond to your right, about three kilometres away. Turn until it is at the top of the map and fly to it.',
        done: (c) => dist2(c, site('Ironworks Yard').x, site('Ironworks Yard').z) < 900,
      },
      { text: (c) => `You found it. Red curtains mark the edge of the combat area: turn back when you see them. The minimap can be switched off in Settings, and ${c.k('scoreboard')} shows the scoreboard.` },
    ],
  },
  {
    id: 'naval', name: 'Naval Training', blurb: 'Taking a warship to sea: the helm, the weapons and the naval base.', ship: true,
    setup: (c) => { c.room.drillClear(); c.room.drillStores(c.me.id, 1, 99, 99, 0); },
    steps: [
      {
        text: (c) => `You are at the helm of a Patrol Boat at your side's naval base. Warships are far tougher and better armed than aircraft, but slow, and bound to the sea. The helm: ${shipHelm(c.game.settings.control)}. The engine order stays where you leave it, so your hands are free for the weapons; X stops the engines. Get under way: bring her above 20 knots on the SPD read-out.`,
        done: (c) => c.v.speed > 10.4,
      },
      {
        text: () => 'Now put the rudder over and turn through a quarter of a circle. A ship answers slowly, and she will not sail into the shallows: she stops short, and you back her off with the engines astern.',
        enter: (c) => { c.m.h0 = c.v.heading; },
        done: (c) => Math.abs(turned(c.m.h0, c.v.heading)) > 1.2,
      },
      {
        text: (c) => `The weapons are aimed on their own, whatever the hull is doing: ${shipAim(c.game.settings.control)}, and the crosshair shows where they point. The camera swings round the ship with them. Train them a quarter turn to either side.`,
        enter: (c) => { c.m.a0 = c.v.aimYaw; },
        done: (c) => Math.abs(turned(c.m.a0, c.v.aimYaw)) > 1.1,
      },
      {
        text: (c) => `A target drone is crossing ahead. Put the crosshair on it, or just ahead of it where the green aim box appears, and hold ${c.k('fire')}: the anti-aircraft guns have a deep magazine and reload themselves. Hit the drone.`,
        tick: droneForShip,
        done: (c) => mine(c, (e) => e.k === 'hit' && e.a === c.me.id),
      },
      {
        text: (c) => `Missiles: keep the crosshair on the drone until its marker reads LOCK, then press ${c.k('missile')}. Each launcher needs a few seconds before it can fire again, so a ship's magazine cannot be emptied at once. Launch a missile.`,
        tick: droneForShip,
        done: (c) => mine(c, (e) => e.k === 'launch' && e.id === c.me.id),
      },
      {
        text: (c) => `The naval cannon is for ships and shore targets. ${c.k('bomb')} fires a shell, which falls like a bomb: the orange ring on the water or the shore shows where it will land, and raising the guns throws it farther. Fire a shell.`,
        done: (c) => mine(c, (e) => e.k === 'bomb' && e.o === c.me.id),
      },
      { text: () => `On the right of the screen: hull, anti-aircraft rounds, missiles and shells. On the left: speed in knots and the engine order. The minimap shows ships as long hulls and naval bases as anchors. To repair and re-arm, lie inside your own base's ring of buoys at under ${Math.round(NAVAL_SPEED * 1.944)} knots. A side may have ${SHIP_LIMIT} crewed warships at sea at once, and ships sail only on the island maps. Watch the sky: bombers and attack aircraft are what sink ships.` },
    ],
  },
  {
    id: 'progress', name: 'Coins, upgrades, ranks and accounts', blurb: 'What you earn online and where to spend it.',
    setup: openSky,
    steps: [
      { text: () => 'Coins are earned only in online matches: for shooting down aircraft, assists, ground targets, bonuses, finishing and winning matches, and three daily missions. Practice Mode and Flight School never pay coins, XP or leaderboard points.' },
      { text: () => 'Spend coins in the Hangar. Each aircraft has nine upgrade categories with five levels, and paint schemes that only change how it looks. Upgrades apply the next time you take off.' },
      { text: () => 'Everything that pays coins also pays XP, and XP raises your rank from Recruit to Air Chief Marshal. Your rank is shown beside your coins on the main menu.' },
      { text: () => 'You can play as a guest for ever: progress is kept in this browser. Creating a free account (a username and password, nothing else) keeps your progress on any device and puts you on the global leaderboards. That is everything: good hunting!' },
    ],
  },
];

export class Tutorial {
  private game: Game; private session: Session; private room: GameRoom; private me: Player;
  private el: HTMLElement; private title: HTMLElement; private text: HTMLElement; private keys: HTMLElement; private dots: HTMLElement;
  private lesson = 0; private step = 0; private t = 0; private ev: GameEvent[] = []; private m: Record<string, number> = {};
  /** 0 = in a step, 1 = step just passed (short pause), 2 = lesson finished and waiting for Enter. */
  private phase = 0; private wait = 0; private wasAlive = false; private placed = false;
  private done = lessonsDone();
  /** The aircraft the pilot brought to the school: every lesson but the naval one is flown in it. */
  private home: number;
  /** Called when the last lesson is finished or the pilot leaves the school. */
  onLeave: (() => void) | null = null;

  constructor(game: Game, session: Session, link: LocalLink, start = 0) {
    this.game = game; this.session = session; this.room = link.room;
    this.me = this.room.players.get(link.playerId)!;
    this.home = this.me.nextAircraft;
    this.el = document.getElementById('tutor')!;
    this.title = document.getElementById('tutor-title')!;
    this.text = document.getElementById('tutor-text')!;
    this.keys = document.getElementById('tutor-keys')!;
    this.dots = document.getElementById('tutor-dots')!;
    this.lesson = Math.max(0, Math.min(LESSONS.length - 1, start));
    session.onEvent = (e) => { if (this.ev.length < 400) this.ev.push(e); };
    this.el.hidden = false;
    this.render();
  }

  get current(): number { return this.lesson; }

  /** Starts lesson `i` from its beginning (used by the lesson list, skipping and replaying). */
  go(i: number): void {
    if (i >= LESSONS.length) { this.finish(); return; }
    this.lesson = Math.max(0, i); this.step = 0; this.phase = 0; this.placed = false;
    this.render();
  }

  /** Hidden while the pause menu is open. */
  show(on: boolean): void { this.el.hidden = !on; }

  dispose(): void {
    this.session.onEvent = null;
    this.el.hidden = true;
  }

  private finish(): void {
    this.game.hud.center('TRAINING COMPLETE', 'Quick Play is waiting for you', 2500);
    this.onLeave?.();
  }

  private ctx(): Ctx {
    const g = this.game, control = g.settings.control;
    return {
      game: g, room: this.room, me: this.me, v: this.session.tutor(), ev: this.ev, m: this.m, t: this.t,
      k: (a) => keyOf(g, a), pointer: control === 'pointer', keyboard: keyFlight(control), arrows: control === 'arrows',
    };
  }

  private begin(c: Ctx): void {
    this.t = 0; this.ev.length = 0; this.m = c.m = {};
    c.t = 0;
    LESSONS[this.lesson].steps[this.step].enter?.(c);
    this.render();
  }

  update(dt: number): void {
    const inp = this.game.input, L = LESSONS[this.lesson], c = this.ctx();
    this.session.gunLockLesson = L.id === 'gunlock';
    if (inp.hit('KeyN')) { this.go(this.lesson + 1); return; }
    // Each life (and each new lesson) starts from the lesson's opening position.
    if (!c.v.alive) { this.wasAlive = false; return; }
    if (!this.wasAlive || !this.placed) {
      const again = this.placed && !this.wasAlive;
      this.wasAlive = true; this.placed = true;
      // The naval lesson is taken in a Patrol Boat, launched from the naval base; every other in the pilot's own aircraft.
      const want = L.ship ? SHIPS[0].id : this.home;
      if (this.me.aircraft !== want) this.room.drillVehicle(this.me.id, want);
      L.setup(c);
      this.session.resync();
      if (this.phase !== 2) { this.step = again ? 0 : this.step; this.phase = 0; this.begin(c); }
      if (again) this.game.hud.center('', 'Back to the start of the lesson', 1800);
      return;
    }
    if (this.phase === 1) {
      if ((this.wait -= dt) > 0) return;
      this.phase = 0;
      if (++this.step >= L.steps.length) {
        this.step = L.steps.length - 1; this.phase = 2;
        this.done.add(L.id); saveDone(this.done);
        this.game.hud.center('LESSON COMPLETE', L.name, 2200);
        this.game.sfx.bonus(3);
        this.render();
        return;
      }
      this.begin(c);
      return;
    }
    if (this.phase === 2) {
      if (inp.hit('Enter') || inp.hit('NumpadEnter')) this.go(this.lesson + 1);
      return;
    }
    const s = L.steps[this.step];
    this.t += dt; c.t = this.t;
    s.tick?.(c);
    const ok = s.done ? s.done(c) : inp.hit('Enter') || inp.hit('NumpadEnter');
    if (ok) {
      this.phase = 1; this.wait = s.done ? 1.1 : 0.15;
      if (s.done) { this.game.sfx.lockOn(); this.el.classList.add('ok'); }
      this.render(true);
    }
  }

  private render(passed = false): void {
    const L = LESSONS[this.lesson], s = L.steps[this.step];
    if (!passed) this.el.classList.remove('ok');
    this.title.textContent = `Lesson ${this.lesson + 1} of ${LESSONS.length}  ·  ${L.name}`;
    if (this.phase === 2) {
      const next = LESSONS[this.lesson + 1];
      this.text.textContent = next ? `Lesson complete. Next: ${next.name}.` : 'That was the last lesson. Flight School is complete.';
      this.keys.textContent = next ? 'Enter: next lesson  ·  Esc: lesson list' : 'Enter: back to the main menu  ·  Esc: lesson list';
    } else {
      this.text.textContent = (passed ? '✓ ' : '') + s.text(this.ctx());
      this.keys.textContent = `${s.done ? '' : 'Enter: continue  ·  '}N: skip this lesson  ·  Esc: lesson list`;
    }
    this.dots.textContent = L.steps.map((_s, i) => (i < this.step || this.phase === 2 || (passed && i === this.step) ? '●' : i === this.step ? '◉' : '○')).join(' ');
  }
}
