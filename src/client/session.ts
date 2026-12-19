/**
 * One match from the player's side. Each 1/30 s it samples the controls, sends them to the room and
 * immediately simulates the local aircraft with the same flight model the server uses (prediction).
 * Server snapshots then correct that prediction (reconciliation) and feed the interpolation buffers
 * every other aircraft and missile is drawn from.
 */
import { Euler, Matrix4, Mesh, Quaternion, Vector3 } from 'three';
import { AIRCRAFT, aircraftDef, boostedDef, flaresOf, ownsAircraft, upgradedDef, type AircraftDef, GUN_LOCK_TRACK, gunLockRange } from '../shared/aircraft.ts';
import { XMAS, santaPath } from '../shared/xmas.ts';
import { hideEventResult, showAchievement, showEventResult } from './ui/eventUi.ts';
import { GEAR_HEIGHT, copyFlightState, createFlightState, runwayAt, runwayRoll, steerToward, stepFlight, type FlightInput } from '../shared/flight.ts';
import { nextZoom, validZoom } from './ui/minimap.ts';
import { AIRFIELDS, GROUND_TARGETS, MAP, MAP_CEILING, MAP_HALF, MAP_INFO, OOB_LIMIT, SITES, SITE_LABEL, TARGET_KINDS, hasSea, terrainHeight, type GroundTarget, type NavalBase, type Site } from '../shared/map.ts';
import { clamp } from '../shared/math.ts';
import { RANKS } from '../shared/ranks.ts';
import { tagged } from '../shared/social.ts';
import {
  MODE_BLURB, MODE_NAME, isTeamMode, BTN_ASSIST, BTN_BOMB, BTN_BOOST, BTN_BRAKE, BTN_FIRE, BTN_FLARE, BTN_MISSILE, BTN_RELOAD, NO_TARGET, PF_BOOST, PF_FIRING, PF_PROTECTED, RF_DRONE,
  SUPPLY_ACTIVE, SUPPLY_COMBAT, SUPPLY_FAST, SUPPLY_FULL, SUPPLY_HIGH, decodeSnapshot, encodeInput, quantizeInput,
  type GameEvent, type InputPacket, type MatchInfo, type OwnSnap, type RewardReason, type RosterRow, type ServerMessage, type Snapshot,
} from '../shared/protocol.ts';
import { DT } from '../shared/room.ts';
import * as W from '../shared/weapons.ts';
import * as S from '../shared/supply.ts';
import * as N from '../shared/ship.ts';
import { SIDE_NAME, relation } from './sides.ts';
import { isMajor, pickObjectives, type ObjectivePick } from './objectives.ts';
import { GUN_LOCK, GUN_LOCK_END, groundGuard, gunLockKeys, gunLockStick, newGunLock, stepGunLock, type GunLockLimits } from './gunLock.ts';
import { DIVE_KEEP, diveHold, keyboardControls, type DiveHold, type KeyCommand } from './flyByWire.ts';
import type { Game } from './game.ts';
import { LocalLink, type Incoming, type Link } from './net.ts';
import { PlaneModel, TEAM_BLUE, TEAM_NONE, TEAM_RED, missileGeometry, planeMaterial, planeParts } from './render/models.ts';
import { profile } from './profile.ts';
import { labelFade, CAMERAS, SHIP_CAMERAS, activeKeys, keyFlight, keyName, saveSettings, shipAim, shipHelm } from './settings.ts';
import { spectateList, spectatePick, spectateStep } from './spectate.ts';
import { Track } from './track.ts';

/** Other aircraft are drawn this far in the past so there are always two snapshots to blend between. */
const INTERP_MS = 130;
const FWD = new Vector3(0, 0, -1), UP = new Vector3(0, 1, 0), ZERO = new Vector3();
const va = new Vector3(), vb = new Vector3(), vc = new Vector3(), qa = new Quaternion(), m4 = new Matrix4();
const eu = new Euler(0, 0, 0, 'YXZ');
const COIN_TEXT: Record<RewardReason, string> = {
  kill: 'Enemy aircraft destroyed', assist: 'Assist', target: 'Ground target destroyed', bomb: 'Bombing bonus', complex: 'Whole site destroyed', streak: 'Kill streak bonus',
  multi: 'Multi-target bonus',
  win: 'Victory bonus', match: 'Match completed', death: '', thief: 'Christmas Thief', ship: 'Warship sunk',
};
const range = (d: number): string => (d < 1000 ? `${Math.round(d)}m` : `${(d / 1000).toFixed(1)}km`);

interface PlaneView {
  id: number; model: PlaneModel; track: Track; aircraft: number; accent: number;
  pos: Vector3; quat: Quaternion; vel: Vector3;
  hp: number; flags: number; throttle: number; pitch: number; yaw: number; roll: number;
  seen: number; shown: boolean; gunT: number; gunIdx: number; smokeT: number; sparkT: number; trailT: number;
}
interface MissileView { mesh: Mesh; track: Track; pos: Vector3; vel: Vector3; target: number; seen: number; trailT: number }

const mmss = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export class Session {
  readonly myId: number;
  private game: Game;
  private link: Link;
  private code: string;
  private roster = new Map<number, RosterRow>();
  private rows: RosterRow[] = [];
  private match: MatchInfo | null = null;
  /** Christmas event: the latest word on the sleigh, how low its health has been called out, and an aircraft the server has just granted. */
  private xm: Extract<ServerMessage, { t: 'xmas' }> | null = null;
  private santaCalled = 1; private unlocked = '';
  private planes = new Map<number, PlaneView>();
  private missiles = new Map<number, MissileView>();
  // Server clock estimate.
  private offset = 0; private clocked = false; private renderTime = 0; private lastTick = -1;
  // Prediction.
  private pred = createFlightState(); private prev = createFlightState(); private scratch = createFlightState();
  private pending: { seq: number; inp: FlightInput }[] = [];
  private seq = 0; private acc = 0; private alive = false; private myAircraft: number;
  /** Stats in use this life (base aircraft plus the upgrades the server applied at spawn). */
  private def: AircraftDef;
  private err = new Vector3(); private own: OwnSnap | null = null;
  private pos = new Vector3(); private quat = new Quaternion();
  // Controls.
  private ctl: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 0.8, brake: false };
  private aimYaw = 0; private aimPitch = 0; private aim = new Vector3(0, 0, -1);
  private stickX = 0; private stickY = 0; private throttle = 0.8;
  private wantMissile = false; private wantReload = false; private wantFlare = false; private wantBoost = false;
  // Keyboard flight: eased key axes and what the assist is holding.
  private kPitch = 0; private kTurn = 0; private kRoll = 0; private holdPitch = 0; private leveling = false;
  private cmd: KeyCommand = { pitch: 0, turn: 0, roll: 0, levelWings: true, holdPitch: 0 };
  /** Pointer flight: a dive flown with the pitch keys, kept after the key is released. */
  private dive: DiveHold = { on: false, pitch: 0, ref: 0 };
  // Ground targets (health percent, 0 = destroyed), bombing aid and earnings.
  private targetHp: number[] = GROUND_TARGETS.map(() => 100);
  /** Kills in a row this life, as counted by the server. */
  private streak = 0;
  private near: GroundTarget[] = []; private nearT = 0;
  private siteAlive: number[] = SITES.map((s) => s.targets.length); private nearSite: Site | null = null;
  /** Sites marked on the HUD, most important first, and the one being tracked (`objSel` = the pilot's own choice, -1 = the nearest enemy site). */
  private objs: ObjectivePick<Site>[] = []; private objSel = -1;
  // Gun aiming: smoothed lead offset to the enemy being aimed at, and the aim-assist state shown on the HUD.
  private lead = new Vector3(); private leadId = -1; private leadHalf = 0; private assistState = 0;
  /** Terrain stands between the guns and the aim point. */
  private leadBlocked = false;
  private glHidId = -1; private glHidT = 0;
  /** The room has refused the gun lock this client reported. */
  private glDenied = false;
  /** The aim-assist box (the green lead box, as it has always been drawn) was on the screen last frame. */
  private glBox = false;
  // Gun Lock Assist: its state, what the pilot allows it (see GunLockLimits), whether the pilot is steering hard by
  // hand, and where the pointer or aim was when the lock took hold (moving it far from there takes the aircraft back).
  private gl = newGunLock(); private glLim: GunLockLimits = { dive: false, noDown: false }; private glGround = false; private glGuardN = 0;
  private glManual = false; private glRefX = 0; private glRefY = 0; private glRefAim = new Vector3(); private glTickT = 0;
  private impact = new Vector3(); private impactOk = false; private impactT = 0;
  private targetSel = -1; private targetLine = '';
  private earned = 0; private balance = -1; private xpStart = profile()?.stats?.xp ?? 0; private xpSeen = -1; private helpUntil = performance.now() + 45_000;
  private gunT = 0; private gunIdx = 0; private gunSoundT = 0;
  /** Warships: the engine order (-1 full astern to 1 full ahead), the rudder, how long the aim keys have been held, and where the mounts point. */
  private shipOrder = 0; private shipRudder = 0; private aimRamp = 0; private aimQ = new Quaternion();
  /** Hulls on their way to the bottom: the mesh, seconds since the ship was lost, and which way it rolls over. */
  private wrecks: { mesh: Mesh; t: number; side: number; len: number; top: number }[] = [];
  private navalNear: NavalBase | null = null; private deathR = 70;
  // Targeting and warnings.
  private lockId = -1; private lockT = 0; private lockReady = false; private lockSoundT = 0; private warnT = 0; private alarmT = 0; private oob = 0;
  // Camera.
  private camQ = new Quaternion(); private shake = 0; private orbit = 0; private deathPos = new Vector3(0, 800, 0); private respawnAt = 0;
  private boardShown = false; private rosterDirty = true; private disposed = false;
  /** Flight School: the tutorial gives the instructions, so the usual prompts stay quiet. */
  readonly training: boolean;
  /** Flight School's Gun Lock lesson: the assist works there even when the pilot has it switched off. */
  gunLockLesson = false;
  /** Gun Lock Assist is in use this frame (its setting, or the lesson that teaches it). */
  private glOn = false;
  /** Every game event, as it arrives (the tutorial watches for what the pilot has done). */
  onEvent: ((e: GameEvent) => void) | null = null;
  // Resupply: last state seen (for the completion notice) and the nearest field that will serve this pilot.
  private supplyWas = 0; private supplyNear = -1; private supplyDist = 0;
  private adopt = false;
  /** What this pilot voted for in the current stage of the results-screen vote (a mode, then a map), or -1. */
  private voted: string | number = -1;
  private voteStage = '';
  // Spectating while waiting to respawn: who is being watched, who shot us down, and the smoothed camera.
  private specId = -1; private killerId = -1; private specCam = new Vector3(); private specQ = new Quaternion(); private specFresh = true;

  constructor(game: Game, link: Link, welcome: Extract<ServerMessage, { t: 'welcome' }>) {
    this.game = game;
    this.link = link;
    this.myId = welcome.id;
    this.code = welcome.mode === 'practice' ? '' : welcome.code;
    this.training = link instanceof LocalLink && link.tutorial;
    this.myAircraft = link instanceof LocalLink ? link.aircraft : game.settings.aircraft;
    this.def = aircraftDef(this.myAircraft);
    game.targets.reset();
    game.targets.setSides(welcome.mode === 'gw');
    game.hud.onVote = (choice) => this.castVote(choice);
    link.onMessage = (m) => this.onMessage(m);
    link.onStatus = (s, why) => {
      if (s === 'reconnecting') game.hud.center('CONNECTION LOST', 'Reconnecting…', 0);
      else if (s === 'open') game.hud.center('RECONNECTED', '', 1500);
      else game.finish(why ?? 'The connection to the server was lost.');
    };
    link.sendJson({ t: 'aircraft', id: this.myAircraft });
    game.hud.show(true);
    game.hud.center(welcome.name.toUpperCase(), this.training ? '' : welcome.mode === 'practice' ? 'Shoot down the training drones' : 'Get ready', 2600);
    game.camera.position.set(0, 1500, 0);
  }

  inviteCode(): string { return this.code; }
  setAircraft(id: number): void { this.link.sendJson({ t: 'aircraft', id }); }
  /** True on the offline practice range, where coins are never earned and any aircraft may be flown. */
  get practice(): boolean { return this.link instanceof LocalLink; }
  /** Bit i set when airfield i will repair and re-arm this pilot. */
  supplyMask(): number {
    const team = this.roster.get(this.myId)?.[2] ?? -1, mode = this.match?.mode ?? 'ffa';
    let mask = 0;
    AIRFIELDS.forEach((a, i) => { if (S.fieldOpen(mode, team, a)) mask |= 1 << i; });
    return mask;
  }
  /** 0..1 flash for the zone markers while the ground crew is working. */
  supplyPulse(): number { return this.alive && this.own?.supply === SUPPLY_ACTIVE ? 0.5 + 0.5 * Math.sin(performance.now() / 160) : 0; }

  /** Position the world should treat as "the player" (boundary curtains), or null while dead. */
  focus(): Vector3 | null { return this.alive ? this.pos : null; }

  /** After the aircraft has been moved by the room (a tutorial lesson starting): take the next server state as it is, like a fresh spawn. */
  resync(): void { this.adopt = true; }

  /** What the tutorial needs to know about the pilot's aircraft this frame. */
  tutor(): { alive: boolean; pos: Vector3; speed: number; heading: number; nose: number; throttle: number; own: OwnSnap | null; def: AircraftDef; lockReady: boolean; lockId: number; sel: number; gun: { phase: string; id: number }; aimYaw: number; aimPitch: number } {
    const f = va.copy(FWD).applyQuaternion(this.quat);
    return {
      alive: this.alive, pos: this.pos, speed: this.pred.vel.length(), heading: Math.atan2(-f.x, -f.z), nose: f.y, throttle: this.throttle,
      own: this.own, def: this.def, lockReady: this.lockReady, lockId: this.lockId, sel: this.targetSel, gun: this.gl, aimYaw: this.aimYaw, aimPitch: this.aimPitch,
    };
  }

  /** State summary for automated tests. */
  debug(): Record<string, unknown> {
    const me = this.roster.get(this.myId);
    return {
      id: this.myId, alive: this.alive, phase: this.match?.phase, mode: this.match?.mode, code: this.code,
      pos: this.pos.toArray().map(Math.round), hp: this.own?.hp ?? 0, ammo: this.own?.ammo ?? 0,
      missiles: this.own?.missiles ?? 0, bombs: this.own?.bombs ?? 0, flares: this.own?.flares ?? 0, supply: this.own?.supply ?? 0, earned: this.earned, maxHp: this.def.hp,
      targetsAlive: this.targetHp.filter((h) => h > 0).length, sel: this.targetSel, lock: this.lockId, lockReady: this.lockReady, gun: `${this.gl.phase}:${this.gl.id}:${this.gl.t.toFixed(1)}`, lead: this.leadId, assist: this.assistState,
      throttle: Number(this.throttle.toFixed(2)), speed: Math.round(this.pred.vel.length()),
      kills: me?.[4] ?? 0, deaths: me?.[5] ?? 0, roster: this.rows.length, pending: this.pending.length,
      err: Number(this.err.length().toFixed(3)), rtt: Math.round(this.link.rtt),
      others: [...this.planes.values()].filter((v) => v.shown && v.id !== this.myId).map((v) => ({ id: v.id, pos: v.pos.toArray().map(Math.round) })),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.link.onMessage = this.link.onStatus = null;
    this.link.leave();
    for (const v of this.planes.values()) this.game.scene.remove(v.model.root);
    for (const m of this.missiles.values()) this.game.scene.remove(m.mesh);
    for (const w of this.wrecks) this.game.scene.remove(w.mesh);
    this.game.hud.votePanel(null);
    this.game.hud.onVote = null;
    this.game.hud.show(false);
    this.game.sfx.setEngine(false, 0, 0);
    hideEventResult();
  }

  /** The roster row of a player in this match (name, team, rank and so on), if they are still in it. */
  who(id: number): RosterRow | undefined { return this.roster.get(id); }

  // ---- network ----------------------------------------------------------------------------

  private onMessage(m: Incoming): void {
    if (this.disposed) return;
    if (m instanceof ArrayBuffer || m instanceof Uint8Array) {
      const s = decodeSnapshot(m);
      if (s) this.onSnapshot(s);
      return;
    }
    switch (m.t) {
      case 'roster':
        this.rows = m.p;
        this.roster.clear();
        for (const r of m.p) this.roster.set(r[0], r);
        for (const [id, v] of this.planes) if (!this.roster.has(id)) { this.game.scene.remove(v.model.root); this.planes.delete(id); }
        this.rosterDirty = true;
        this.showSides();
        break;
      case 'match': {
        const was = this.match?.phase;
        // The lobby has voted itself out of the Christmas event: its own screens and state go with it.
        if (this.match?.mode === 'xmas' && m.mode !== 'xmas') { hideEventResult(); this.xm = null; this.unlocked = ''; }
        if (m.phase !== 'playing') this.streak = 0;
        if (m.phase !== 'ended') this.voted = -1;
        this.match = m;
        if (m.mode === 'xmas') {
          if (m.phase === 'ended' && was === 'playing') this.eventOver(m.winner === 0);
          else if (m.phase !== 'ended') { hideEventResult(); this.unlocked = ''; if (was !== 'playing') { this.xm = null; this.santaCalled = 1; } }
        }
        if (m.map !== undefined && m.map !== MAP.id) this.changeMap(m.map);
        this.showSides();
        this.rosterDirty = true;
        break;
      }
      case 'chat':
        this.game.chat.receive(m);
        break;
      case 'chatno':
        this.game.chat.note(m.why);
        break;
      case 'xmas':
        this.xm = m;
        this.santaAlert(m.max > 0 ? m.hp / m.max : 1);
        break;
      case 'unlocked':
        this.unlocked = m.key;
        // Anything but the event's own reward is a secret found: say so, whatever is going on.
        if (m.key !== XMAS.reward) { showAchievement('You Stole Christmas!', `${AIRCRAFT.find((a) => a.key === m.key)?.name ?? 'A secret aircraft'} unlocked · it is in your Hangar`); this.game.sfx.lament(); this.game.sfx.bells(4, 1.2); }
        if (this.match?.mode === 'xmas' && this.match.phase === 'ended') this.eventOver(this.match.winner === 0);
        break;
      case 'ev':
        this.onEvents(m.e);
        break;
      case 'targets':
        this.targetHp = m.s.slice(0, GROUND_TARGETS.length);
        this.targetHp.forEach((hp, i) => this.game.targets.setHp(i, hp));
        break;
      case 'gunlock':
        if (m.id < 0) this.glDenied = true;
        break;
      case 'loadout':
        if (AIRCRAFT[m.a]) { this.myAircraft = m.a; this.def = upgradedDef(aircraftDef(m.a), m.lv); }
        if (m.no) this.game.hud.center(m.no === 2 ? 'FLEET AT ITS LIMIT' : 'NO SEA TO SAIL', `${m.no === 2 ? `Your side already has ${N.SHIP_LIMIT} crewed warships out` : 'Warships sail in Team Deathmatch, Ground War and Practice on the island maps'} · flying the ${aircraftDef(m.a).name}`, 4200);
        break;
      case 'welcome': // resumed after a reconnect: resynchronise the clock and buffers
        this.clocked = false;
        for (const v of this.planes.values()) v.track.clear();
        break;
    }
  }

  /** The journey is over: the victory or defeat card, with the reward if the server has just granted it. */
  private eventOver(won: boolean): void {
    const g = this.game, reward = AIRCRAFT.find((a) => a.key === XMAS.reward);
    if (won) g.sfx.jingle(); else g.sfx.lament();
    showEventResult(won, this.unlocked, !!reward && ownsAircraft(reward, profile()?.air), (canvas) => { if (reward) g.setStage(reward.id, 0, canvas); }, () => g.clearStage());
  }

  /** Calls out the sleigh's health the first time it falls through a half and a quarter. */
  private santaAlert(frac: number): void {
    const hud = this.game.hud;
    for (const mark of [0.5, 0.25]) {
      if (frac > mark || this.santaCalled <= mark || frac <= 0) continue;
      this.santaCalled = mark;
      hud.center(mark === 0.5 ? 'THE SLEIGH IS TAKING HITS' : 'SANTA IS IN DANGER', `Sleigh at ${Math.round(frac * 100)}% · shoot the raiders off it`, 3000);
      this.game.sfx.bells(mark === 0.5 ? 2 : 4);
      return;
    }
  }

  /** The room has moved to another battle map: load it and forget everything that belonged to the old one. */
  private changeMap(map: number): void {
    const g = this.game;
    g.setMap(map);
    g.fx.clearGround();
    this.showSides();
    this.targetHp = GROUND_TARGETS.map(() => 100);
    this.siteAlive = SITES.map((s) => s.targets.length);
    this.near = []; this.nearT = 0; this.nearSite = null; this.objs = []; this.objSel = -1;
    this.targetSel = -1; this.supplyNear = -1; this.impactOk = false;
    for (const [, v] of this.missiles) g.scene.remove(v.mesh);
    this.missiles.clear();
    g.hud.center(MAP.name.toUpperCase(), 'New battlefield', 2600);
  }

  /** Tells the site renderer whose side this pilot is on, so friendly bases are painted blue and enemy ones red. */
  private showSides(): void {
    const mode = this.match?.mode;
    this.game.targets.setSides(mode === 'gw', isTeamMode(mode) ? this.roster.get(this.myId)?.[2] ?? -1 : -1);
  }

  /** Who holds a site or one of its structures: a side in Ground War, the home bases in Team Deathmatch. */
  private holder(s: { team: number; side: number }): number { return this.match?.mode === 'gw' ? s.side : s.team; }

  /** Trim colour of an aircraft: blue for this pilot's side, red for the other, as on every marker. */
  private accentFor(id: number): number {
    const rel = relation(this.roster.get(this.myId)?.[2] ?? -1, this.roster.get(id)?.[2] ?? -1);
    return rel === 'friend' ? TEAM_BLUE : rel === 'enemy' ? TEAM_RED : TEAM_NONE;
  }

  private onSnapshot(s: Snapshot): void {
    const now = performance.now();
    // The freshest packets (largest sample) define the clock; late ones only nudge it.
    const sample = s.time - now;
    if (!this.clocked) { this.offset = sample; this.clocked = true; }
    else this.offset += (sample - this.offset) * (sample > this.offset ? 0.25 : 0.02);
    const prevTick = this.lastTick;
    this.lastTick = s.tick;

    let mine = false;
    for (const p of s.planes) {
      let v = this.planes.get(p.id);
      const accent = this.accentFor(p.id), skin = this.roster.get(p.id)?.[10] ?? 0;
      if (!v || v.aircraft !== p.aircraft || v.accent !== accent || v.model.skin !== skin) {
        if (v) this.game.scene.remove(v.model.root);
        const model = new PlaneModel(p.aircraft, accent, skin);
        model.root.visible = false;
        this.game.scene.add(model.root);
        v = {
          id: p.id, model, track: v?.track ?? new Track(), aircraft: p.aircraft, accent,
          pos: v?.pos ?? new Vector3(), quat: v?.quat ?? new Quaternion(), vel: v?.vel ?? new Vector3(),
          hp: 1, flags: 0, throttle: 0, pitch: 0, yaw: 0, roll: 0, seen: v?.seen ?? -1, shown: false, gunT: 0, gunIdx: 0, smokeT: 0, sparkT: 0, trailT: 0,
        };
        this.planes.set(p.id, v);
      }
      if (v.seen !== prevTick) v.track.clear(); // (re)spawned: never blend in from the old position
      v.seen = s.tick;
      v.track.push(s.time, p.x, p.y, p.z, p.qx, p.qy, p.qz, p.qw, p.vx, p.vy, p.vz);
      v.hp = p.hp; v.flags = p.flags; v.throttle = p.throttle; v.pitch = p.pitch; v.yaw = p.yaw; v.roll = p.roll;
      if (p.id === this.myId) mine = true;
    }

    for (const mi of s.missiles) {
      let v = this.missiles.get(mi.id);
      if (!v) {
        v = { mesh: new Mesh(missileGeometry, planeMaterial), track: new Track(), pos: new Vector3(), vel: new Vector3(), target: mi.target, seen: 0, trailT: 0 };
        v.mesh.visible = false;
        this.game.scene.add(v.mesh);
        this.missiles.set(mi.id, v);
      }
      v.seen = s.tick; v.target = mi.target;
      v.track.push(s.time, mi.x, mi.y, mi.z, 0, 0, 0, 1, mi.vx, mi.vy, mi.vz);
    }
    for (const [id, v] of this.missiles) if (v.seen !== s.tick) { this.game.scene.remove(v.mesh); this.missiles.delete(id); }

    while (this.pending.length > 0 && this.pending[0].seq <= s.ack) this.pending.shift();
    if (s.own && mine) this.reconcile(s.own);
    else if (this.alive) {
      this.alive = false; this.own = null;
      this.deathPos.copy(this.pos);
      this.deathR = this.def.ship ? 70 + this.def.ship.len : 70;
      if (this.def.ship) this.deathPos.y = this.def.ship.top * 0.5;
      this.respawnAt = now + W.RESPAWN_MS;
      this.specId = -1; this.specFresh = true;
    }
  }

  /** Rewinds to the server's authoritative state and replays the inputs it has not processed yet. */
  private reconcile(o: OwnSnap): void {
    this.own = o;
    const f = o.f, t = this.scratch, def = o.boost > 0 ? boostedDef(this.def) : this.def;
    t.pos.set(f[0], f[1], f[2]); t.quat.set(f[3], f[4], f[5], f[6]); t.vel.set(f[7], f[8], f[9]); t.ang.set(f[10], f[11], f[12]); t.throttle = f[13];
    for (const p of this.pending) { if (def.ship) N.stepShip(t, p.inp, def, DT); else { stepFlight(t, p.inp, def, DT); runwayRoll(t, DT); } }
    if (!this.alive || this.adopt) {
      // Just spawned: adopt the server state outright and point the controls where the nose points.
      this.alive = true; this.adopt = false;
      copyFlightState(this.pred, t);
      copyFlightState(this.prev, t);
      this.err.set(0, 0, 0);
      va.copy(FWD).applyQuaternion(t.quat);
      this.aimYaw = Math.atan2(-va.x, -va.z);
      this.aimPitch = Math.asin(clamp(va.y, -1, 1));
      this.stickX = this.stickY = 0;
      this.throttle = this.def.ship ? 0 : 0.8;
      this.shipOrder = this.shipRudder = 0;
      if (this.def.ship) this.aimPitch = 0.12;
      this.lockId = -1; this.oob = 0;
      this.kPitch = this.kTurn = this.kRoll = 0; this.leveling = false; this.dive.on = false; this.gl = newGunLock();
      this.holdPitch = this.aimPitch;
      this.camQ.copy(t.quat);
      return;
    }
    // Any disagreement is blended away over a few frames instead of snapping the view.
    va.subVectors(this.pred.pos, t.pos);
    if (va.lengthSq() > 1600) this.err.set(0, 0, 0); else this.err.add(va);
    this.prev.pos.sub(va);
    copyFlightState(this.pred, t);
  }

  /** A pilot's name as shown everywhere in a match, squadron tag first. */
  private name(id: number): string { const r = this.roster.get(id); return r ? tagged(r[1], r[12]) : 'Pilot'; }

  private isFriend(id: number): boolean {
    if (id === this.myId) return true;
    const mine = this.roster.get(this.myId)?.[2] ?? -1;
    return mine >= 0 && isTeamMode(this.match?.mode) && this.roster.get(id)?.[2] === mine;
  }

  private onEvents(list: GameEvent[]): void {
    const g = this.game, hud = g.hud, ear = g.camera.position;
    for (const e of list) {
      this.onEvent?.(e);
      switch (e.k) {
        case 'hit':
          g.fx.spark(va.set(e.x, e.y, e.z));
          if (e.a === this.myId) { hud.hitMarker(); g.sfx.hit(); }
          if (e.v === this.myId) { hud.hurt(); g.sfx.damage(); this.shake = Math.min(1.6, this.shake + e.d * 0.06); }
          break;
        case 'boom': {
          const d = va.set(e.x, e.y, e.z).distanceTo(ear);
          g.fx.explosion(va, e.s);
          g.sfx.explosion(d, e.s);
          if (d < 400) this.shake = Math.min(2, this.shake + (1 - d / 400) * 1.5);
          break;
        }
        case 'launch':
          g.sfx.missile(e.id === this.myId ? 0.35 : 0.3 / (1 + va.set(e.x, e.y, e.z).distanceTo(ear) / 300));
          break;
        case 'flare': {
          const d = va.set(e.x, e.y, e.z).distanceTo(ear);
          if (d < 3500) g.fx.flare(va, vb.set(e.vx, e.vy, e.vz));
          g.sfx.flare(e.o === this.myId ? 0.3 : 0.25 / (1 + d / 200));
          break;
        }
        case 'decoy':
          if (e.o === this.myId) { hud.center('MISSILE DECOYED', 'It went for the flare', 1600); g.sfx.lockOn(); }
          else if (e.by === this.myId) hud.notice('Missile decoyed', `${this.name(e.o)} released a flare`);
          break;
        case 'multi': {
          const tier = W.destructionTier(e.n);
          if (!tier) break;
          if (e.id === this.myId) {
            hud.center(tier.name.toUpperCase(), `${e.n} ground targets in one bombing run${this.match?.mode === 'practice' ? '' : `  ·  +${tier.coins} coins`}`, 2800);
            g.sfx.bonus(tier.n);
            this.shake = Math.min(1.2, this.shake + 0.25);
          } else hud.feed(this.name(e.id), this.isFriend(e.id), `${tier.name}:`, `${e.n} targets in one run`, false);
          break;
        }
        case 'streak': {
          const tier = W.streakTier(e.n);
          if (e.id === this.myId) {
            this.streak = e.n;
            if (tier) { hud.center(tier.name.toUpperCase(), `${e.n} kills without dying${this.match?.mode === 'practice' ? '' : `  ·  +${tier.coins} coins`}`, 2600); g.sfx.lockOn(); }
          } else if (tier) hud.feed(this.name(e.id), this.isFriend(e.id), `${tier.name}:`, `${e.n} in a row`, false);
          break;
        }
        case 'start':
          this.streak = 0;
          this.earned = 0;
          this.xpStart = profile()?.stats?.xp ?? 0;
          if (this.match?.mode === 'xmas') { hud.center('OPERATION: SAVE SANTA', 'Escort the sleigh to Yulestad · shoot down the raiders before they turn on it', 5200); g.sfx.bells(4); break; }
          hud.center('MATCH START', this.match?.mode === 'gw' ? `Ground War · ${MAP.name} · destroy the enemy's bases` : `${MODE_NAME[this.match?.mode ?? 'ffa']} · ${MAP.name}`, this.match?.mode === 'gw' ? 4200 : 2500);
          break;
        case 'wave':
          hud.center(`RAID ${e.n} OF ${this.xm?.waves ?? 9}`, 'Raiders inbound: stop them before they reach the sleigh', 2800);
          g.sfx.bells(3);
          break;
        case 'spirit': {
          // Christmas Spirit: a ring from the sleigh that used it, and motes on everyone it healed.
          const src = this.planes.get(e.id), mine = e.id === this.myId;
          if (src && (src.shown || mine)) g.fx.spirit(mine ? this.pos : src.pos, mine ? this.pred.vel : src.vel);
          for (const id of e.ids) { const t = this.planes.get(id), me = id === this.myId; if (t && (t.shown || me)) g.fx.heal(me ? this.pos : t.pos, me ? this.pred.vel : t.vel); }
          if (mine) { hud.center('CHRISTMAS SPIRIT', e.ids.length ? `${e.ids.length} friendly aircraft healed` : 'No friendly aircraft within 500 m', 1800); g.sfx.bells(2); }
          else if (e.ids.includes(this.myId)) { hud.center('', `Christmas Spirit from ${this.name(e.id)}: hull restored`, 1800); g.sfx.bells(1); }
          break;
        }
        case 'bomb':
          g.fx.bomb(e.id, va.set(e.x, e.y, e.z), vb.set(e.vx, e.vy, e.vz), e.s ? 3 : (e.o === this.myId ? this.def : this.planes.get(e.o)?.model.def)?.fx ?? 0);
          if (e.s) { g.fx.muzzle(va, vc.set(0, 0, 0)); g.fx.explosion(va, 0.22); g.sfx.explosion(va.distanceTo(ear), 0.5); if (e.o === this.myId) this.shake = Math.min(1.2, this.shake + 0.35); }
          else if (e.o === this.myId) g.sfx.missile(0.12);
          break;
        case 'tgt':
          this.targetHp[e.id] = e.hp;
          g.targets.setHp(e.id, e.hp);
          break;
        case 'site': {
          const s = SITES[e.id];
          if (!s) break;
          hud.center(`${s.name.toUpperCase()} DESTROYED`, e.by === this.myId ? 'You struck the final blow' : `Final blow: ${this.name(e.by)}`, 3200);
          break;
        }
        case 'tup':
          this.targetHp[e.id] = 100;
          g.targets.set(e.id, true);
          break;
        case 'crash': {
          // The fireball itself comes with the kill; this is what a crash adds: debris, a burning wreck and a scorch mark, or a column of spray.
          const d = va.set(e.x, e.y, e.z).distanceTo(ear);
          if (d < 6000) g.fx.crash(va, e.r, e.w === 1);
          if (d < 500) this.shake = Math.min(2, this.shake + (1 - d / 500) * (e.r / 60));
          break;
        }
        case 'tdead': {
          this.targetHp[e.id] = 0;
          g.targets.set(e.id, false);
          const t = GROUND_TARGETS[e.id];
          if (t && e.by >= 0) hud.feed(this.name(e.by), this.isFriend(e.by), e.w === 'bomb' ? 'bombed' : e.w === 'shell' ? 'shelled' : 'destroyed', TARGET_KINDS[t.type].name, this.friendlyTarget(t));
          break;
        }
        case 'flak': {
          const d = va.set(e.x, e.y, e.z).distanceTo(ear);
          if (d < 2500) g.fx.flak(va);
          if (d < 300) g.sfx.explosion(d * 3, 0.3);
          break;
        }
        case 'coin':
          if (e.id === this.myId) { this.earned += e.n; this.rosterDirty = true; hud.coin(e.n, COIN_TEXT[e.why] ?? 'Bonus'); }
          break;
        case 'kill': {
          const victim = this.name(e.victim), vf = this.isFriend(e.victim), wreck = this.planes.get(e.victim);
          const hull = wreck?.model.def.ship;
          if (wreck && hull && (wreck.shown || e.victim === this.myId)) this.sink(wreck);
          else if (wreck && (wreck.shown || e.victim === this.myId)) g.fx.wreck(wreck.pos, wreck.vel);
          if (e.killer >= 0) {
            const verb = hull ? 'sank' : e.w === 'missile' ? 'missiled' : e.w === 'gun' ? 'shot down' : e.w === 'bomb' ? 'bombed' : 'forced down';
            hud.feed(this.name(e.killer), this.isFriend(e.killer), verb, victim, vf, e.assists.length ? `(+${e.assists.length} assist)` : '');
          } else hud.feed('', false, e.w === 'boundary' ? 'Out of bounds:' : e.w === 'aa' ? 'Shot down by flak:' : e.w === 'ram' ? 'Sunk by a crashing aircraft:' : 'Crashed:', victim, vf);
          if (e.killer === this.myId) hud.center(hull ? 'WARSHIP SUNK' : 'ENEMY DOWN', `${victim}  +100`, 2200);
          else if (e.assists.includes(this.myId)) hud.center('ASSIST', `${victim}  +50`, 1800);
          if (e.victim === this.myId) {
            this.streak = 0;
            this.killerId = e.killer;
            hud.center(e.killer >= 0 ? `${hull ? 'SUNK' : 'SHOT DOWN'} BY ${this.name(e.killer).toUpperCase()}` : e.w === 'boundary' ? 'LEFT THE COMBAT AREA' : e.w === 'aa' ? 'SHOT DOWN BY FLAK' : e.w === 'ram' ? 'SUNK BY A CRASHING AIRCRAFT' : 'YOU CRASHED', '', 3000);
          }
          break;
        }
      }
    }
  }

  // ---- per-frame --------------------------------------------------------------------------

  update(dt: number): void {
    const g = this.game, inp = g.input, s = g.settings;
    this.link.update(dt);
    this.renderTime = performance.now() + this.offset - INTERP_MS;

    if (inp.actHit('mapZoom')) {
      s.mapZoom = nextZoom(validZoom(s.mapZoom));
      saveSettings(s);
    }
    if (inp.actHit('camera')) {
      s.camera = (s.camera + 1) % CAMERAS.length;
      saveSettings(s);
      g.hud.center('', `${(this.def.ship ? SHIP_CAMERAS : CAMERAS)[s.camera]} camera`, 900);
    }
    const k = 0.0016 * s.sensitivity, inv = s.invertY ? -1 : 1;
    const level = inp.actHit('level');
    if (this.def.ship) this.shipControls(dt, level);
    else if (s.control === 'mouseAim') {
      this.aimYaw -= inp.mouseX * k;
      this.aimPitch = clamp(this.aimPitch - inp.mouseY * k * inv, -1.5, 1.5);
      // A dive pushed into with the pitch keys takes the aim point with it, so letting go does not pull the nose back up.
      const f = va.copy(FWD).applyQuaternion(this.pred.quat);
      if (this.alive && inp.axis('pitchUp', 'pitchDown') !== 0 && f.y < DIVE_KEEP) { this.aimYaw = Math.atan2(-f.x, -f.z); this.aimPitch = Math.asin(clamp(f.y, -1, 1)); }
      if (level) this.aimPitch = 0;
    } else if (s.control === 'pointer' && this.alive) {
      // Pointer steering. Left and right: the aim point sits off the nose by an angle that grows with the pointer's
      // distance from the screen centre, so the turn tightens the farther out it is and the centre flies straight.
      // Up and down: the pointer's height is the climb angle itself, so returning to the centre levels the aircraft.
      const shape = (v: number): number => { const a = Math.max(0, Math.abs(v) - 0.06) / 0.94; return Math.sign(v) * a * (0.6 + 0.4 * a); };
      const f = va.copy(FWD).applyQuaternion(this.pred.quat), gain = clamp(s.sensitivity, 0.5, 1.6);
      this.aimYaw = Math.atan2(-f.x, -f.z) - shape(inp.px) * 0.28 * gain;
      this.aimPitch = diveHold(this.dive, inp.axis('pitchUp', 'pitchDown'), Math.asin(clamp(f.y, -1, 1)), inp.py, level) ?? -shape(inp.py) * 0.8 * inv;
    } else if (s.control === 'direct') {
      const ease = Math.exp(-1.6 * dt);
      this.stickX = clamp(this.stickX + inp.mouseX * k * 2.2, -1, 1) * ease;
      this.stickY = clamp(this.stickY + inp.mouseY * k * 2.2, -1, 1) * ease;
    }
    const cp = Math.cos(this.aimPitch);
    this.aim.set(-Math.sin(this.aimYaw) * cp, Math.sin(this.aimPitch), -Math.cos(this.aimYaw) * cp);
    if (!this.def.ship) this.throttle = clamp(this.throttle + inp.axis('throttleUp', 'throttleDown') * 0.7 * dt - inp.wheel * 0.08, 0, 1);
    this.aimQ.setFromEuler(eu.set(this.aimPitch, this.aimYaw, 0, 'YXZ'));
    if (inp.mouseHit(2) || inp.actHit('missile')) this.wantMissile = true;
    if (inp.actHit('reload')) this.wantReload = true;
    if (inp.actHit('boost') && this.def.boost && this.alive) {
      if ((this.own?.boostCd ?? 0) > 0) g.hud.center('', 'Afterburner cooling down', 1000);
      else if ((this.own?.boost ?? 0) <= 0) { this.wantBoost = true; g.sfx.burner(); }
    }
    if (inp.actHit('boost') && this.def.spirit && this.alive) {
      const cd = (this.own?.boostCd ?? 0) * this.def.spirit.cd;
      if (this.match?.mode === 'ffa') g.hud.center('', 'Christmas Spirit is off in Free-for-All', 1200);
      else if (cd > 0) g.hud.center('', `Christmas Spirit ready in ${Math.ceil(cd)} s`, 1000);
      else this.wantBoost = true;
    }
    if (inp.actHit('flare') && !this.def.ship) {
      if (this.alive && (this.own?.flares ?? 0) <= 0) g.hud.center('', 'No flares left · resupply at a friendly airfield', 1400);
      else this.wantFlare = true;
    }
    if (inp.actHit('target')) this.cycleTarget();
    if (inp.actHit('objective')) this.cycleObjective();
    if (level && !this.def.ship) { this.leveling = true; this.holdPitch = 0; }
    // Waiting to respawn: step through the aircraft that may be watched. None of this reaches the server.
    if (!this.alive) {
      if (inp.actHit('turnRight') || inp.hit('ArrowRight') || inp.mouseHit(0)) this.stepSpectate(1);
      else if (inp.actHit('turnLeft') || inp.hit('ArrowLeft') || inp.mouseHit(2)) this.stepSpectate(-1);
    }

    // Gun lock: a firm hand on the controls takes the aircraft back. A tap of a key or a small move of the pointer does not.
    const G = GUN_LOCK, kp0 = inp.axis('pitchUp', 'pitchDown'), kt0 = inp.axis('turnRight', 'turnLeft');
    this.glManual = keyFlight(s.control) ? Math.abs(this.kPitch) > G.overrideKey || Math.abs(this.kTurn) > G.overrideKey
      : kp0 !== 0 || kt0 !== 0 || (s.control === 'pointer' ? Math.hypot(inp.px - this.glRefX, inp.py - this.glRefY) > G.overridePointer
        : s.control === 'mouseAim' ? this.aim.angleTo(this.glRefAim) > 0.15 : Math.hypot(this.stickX, this.stickY) > 0.7);

    this.acc += dt;
    let steps = 0;
    while (this.acc >= DT && steps < 5) { this.step(); this.acc -= DT; steps++; }
    if (steps === 5) this.acc = 0;

    if (this.alive) {
      const a = this.acc / DT;
      this.pos.lerpVectors(this.prev.pos, this.pred.pos, a).add(this.err);
      this.quat.slerpQuaternions(this.prev.quat, this.pred.quat, a);
      this.err.multiplyScalar(Math.exp(-10 * dt));
    }
    this.updateViews(dt);
    this.updateCamera(dt);
    this.drawHud(dt);
    this.updateStatus(dt);
  }

  /** One 1/30 s control sample: send it, remember it, and predict its effect locally. */
  private step(): void {
    const g = this.game, inp = g.input, s = g.settings;
    const pkt: InputPacket = {
      seq: ++this.seq, viewTime: this.renderTime, pitch: 0, yaw: 0, roll: 0, throttle: this.throttle, buttons: 0, target: NO_TARGET,
    };
    if (this.alive) {
      const inv = s.invertY ? -1 : 1;
      const kp = inp.axis('pitchUp', 'pitchDown') * inv, kt = inp.axis('turnRight', 'turnLeft'), kr = inp.axis('rollRight', 'rollLeft');
      // Gun lock steering: only while the lead point being shown is the locked aircraft's.
      const steering = this.gl.phase === 'locked' && this.leadId === this.gl.id;
      let assisted = false;
      if (steering && ++this.glGuardN % 3 === 0) this.guardGround();
      if (this.def.ship) {
        // A ship: the helm is an engine order and a rudder; the weapons go where the aim points, whatever the hull is doing.
        pkt.yaw = this.shipRudder; pkt.throttle = Math.abs(this.shipOrder);
        if (this.shipOrder < 0) pkt.buttons |= BTN_BRAKE;
        pkt.aimYaw = this.aimYaw; pkt.aimPitch = this.aimPitch;
      } else if (keyFlight(s.control)) {
        // Keys ease in and out so a tap is a small correction; sensitivity sets how quickly and how far.
        const rate = clamp(DT * 5 * s.sensitivity, 0.05, 1), gain = clamp(0.45 + 0.4 * s.sensitivity, 0.5, 1);
        // Letting go takes effect about three times faster than pressing, so the aircraft stops where the pilot meant.
        const off = Math.min(1, rate * 3);
        this.kPitch += (kp * gain - this.kPitch) * (kp === 0 ? off : rate);
        this.kTurn += (kt - this.kTurn) * (kt === 0 ? off : rate);
        this.kRoll += (kr - this.kRoll) * (kr === 0 ? off : rate);
        if (kp !== 0 || kt !== 0 || kr !== 0) this.leveling = false;
        const c = this.cmd;
        c.pitch = Math.abs(this.kPitch) < 0.03 ? 0 : this.kPitch;
        c.turn = Math.abs(this.kTurn) < 0.03 ? 0 : this.kTurn;
        c.roll = Math.abs(this.kRoll) < 0.03 ? 0 : this.kRoll;
        // A pitch key during a lock says what the pilot wants of the nose: a dive stays theirs (see GunLockLimits).
        if (kp !== 0) this.glLim.dive = va.copy(FWD).applyQuaternion(this.pred.quat).y < Math.sin(DIVE_KEEP);
        const pilotPitch = c.pitch !== 0;
        if (steering && gunLockKeys(this.pred, this.lead, c, this.glLim) && !pilotPitch) assisted = true;
        // While the pilot is pitching or rolling by hand, the attitude to hold afterwards follows the nose.
        if (c.pitch !== 0 || c.roll !== 0 || assisted) this.holdPitch = Math.asin(clamp(va.copy(FWD).applyQuaternion(this.pred.quat).y, -1, 1));
        c.holdPitch = this.holdPitch;
        c.levelWings = s.autoLevel || this.leveling;
        keyboardControls(this.pred, this.def, c, this.ctl);
        pkt.pitch = this.ctl.pitch; pkt.yaw = this.ctl.yaw; pkt.roll = this.ctl.roll;
      } else {
        if (s.control === 'mouseAim' || s.control === 'pointer') {
          steerToward(this.pred, this.aim, this.ctl);
          if (steering) { this.glLim.dive = this.aimPitch < DIVE_KEEP; gunLockStick(this.pred, this.lead, this.ctl, this.glLim); }
          pkt.pitch = this.ctl.pitch; pkt.yaw = this.ctl.yaw; pkt.roll = this.ctl.roll;
        } else {
          this.ctl.pitch = -this.stickY * inv; this.ctl.roll = this.stickX; this.ctl.yaw = 0;
          if (steering) { this.glLim.dive = false; gunLockStick(this.pred, this.lead, this.ctl, this.glLim); }
          pkt.pitch = this.ctl.pitch; pkt.yaw = this.ctl.yaw; pkt.roll = this.ctl.roll;
        }
        if (kp !== 0) pkt.pitch = kp;
        if (kr !== 0) pkt.roll = kr;
        if (kt !== 0) pkt.yaw = kt;
      }
      if (inp.mouseDown(0) || inp.act('fire')) pkt.buttons |= BTN_FIRE;
      // While the gun lock steers the rounds are not guided as well: one aid at a time.
      if (s.aimAssist && this.gl.phase !== 'locked') pkt.buttons |= BTN_ASSIST;
      if (inp.act('brake') && !this.def.ship) pkt.buttons |= BTN_BRAKE;
      if (inp.act('bomb')) pkt.buttons |= BTN_BOMB;
      if (this.wantMissile) pkt.buttons |= BTN_MISSILE;
      if (this.wantReload) pkt.buttons |= BTN_RELOAD;
      if (this.wantFlare) pkt.buttons |= BTN_FLARE;
      if (this.wantBoost) pkt.buttons |= BTN_BOOST;
      // The server tracks the lock itself; this tells it which enemy the pilot means.
      if (this.lockId >= 0) pkt.target = this.lockId;
    }
    this.wantMissile = this.wantReload = this.wantFlare = this.wantBoost = false;
    quantizeInput(pkt);
    this.link.sendBin(encodeInput(pkt));
    const fi: FlightInput = { pitch: pkt.pitch, yaw: pkt.yaw, roll: pkt.roll, throttle: pkt.throttle, brake: (pkt.buttons & BTN_BRAKE) !== 0 };
    this.pending.push({ seq: pkt.seq, inp: fi });
    if (this.pending.length > 120) this.pending.shift();
    this.ctl.pitch = fi.pitch; this.ctl.yaw = fi.yaw; this.ctl.roll = fi.roll; this.ctl.brake = fi.brake;
    if (!this.alive) return;

    const def = this.def;
    copyFlightState(this.prev, this.pred);
    if (def.ship) N.stepShip(this.pred, fi, def, DT);
    else { stepFlight(this.pred, fi, (this.own?.boost ?? 0) > 0 ? boostedDef(def) : def, DT); runwayRoll(this.pred, DT); }

    // Show our own gunfire immediately; the server decides what it actually hits.
    const own = this.own;
    if ((pkt.buttons & BTN_FIRE) !== 0 && own && own.ammo > 0 && own.reload <= 0 && this.match?.phase !== 'ended') {
      this.gunT -= DT;
      // With the crosshair in the aim box the server guides the rounds, so draw them going to the aim point.
      const to = this.assistState === 2 && this.leadId >= 0 ? va.copy(this.lead).normalize() : def.ship ? va.copy(this.aim) : null;
      while (this.gunT <= 0) { this.gunT += 120 / def.gun.rpm; this.tracer(this.pred.pos, this.pred.quat, this.pred.vel, def, this.gunIdx++, to); }
      if ((this.gunSoundT -= DT) <= 0) { this.gunSoundT = 0.09; g.sfx.gun(); }
    } else this.gunT = 0;
  }

  /**
   * A warship's controls. The helm: W/S or the up and down arrows move the engine order, which stays where it is left (X stops
   * the engines); A/D or the left and right arrows put the rudder over. The weapons are aimed apart from the hull with whatever
   * the captain flies with: the other set of keys under either keyboard scheme, the pointer under pointer steering, the captured
   * mouse otherwise. Under the pointer and mouse schemes both sets of keys are the helm.
   */
  private shipControls(dt: number, stop: boolean): void {
    const inp = this.game.input, s = this.game.settings;
    const ax = (plus: string, minus: string): number => (inp.down(plus) ? 1 : 0) - (inp.down(minus) ? 1 : 0);
    let ahead = 0, turn = 0;
    if (s.control !== 'arrows') { ahead += ax('KeyW', 'KeyS'); turn += ax('KeyD', 'KeyA'); }
    if (s.control !== 'keyboard') { ahead += ax('ArrowUp', 'ArrowDown'); turn += ax('ArrowRight', 'ArrowLeft'); }
    if (!this.alive) ahead = turn = 0;
    this.shipOrder = stop ? 0 : clamp(this.shipOrder + clamp(ahead, -1, 1) * 0.8 * dt, -1, 1);
    this.shipRudder = clamp(turn, -1, 1);
    this.throttle = Math.abs(this.shipOrder);
    const gain = clamp(s.sensitivity, 0.5, 1.6), inv = s.invertY ? -1 : 1;
    if (keyFlight(s.control)) {
      const left = s.control === 'keyboard' ? ax('ArrowLeft', 'ArrowRight') : ax('KeyA', 'KeyD'), up = s.control === 'keyboard' ? ax('ArrowUp', 'ArrowDown') : ax('KeyW', 'KeyS');
      // A tap is a fine correction; a held key gathers speed.
      this.aimRamp = left !== 0 || up !== 0 ? Math.min(1, this.aimRamp + dt * 1.8) : 0.15;
      this.aimYaw += left * 1.5 * gain * this.aimRamp * dt;
      this.aimPitch += up * 0.8 * gain * this.aimRamp * dt;
    } else if (s.control === 'pointer') {
      // The pointer's distance left or right of centre is how fast the mounts swing; its height is their elevation.
      const a = Math.max(0, Math.abs(inp.px) - 0.08) / 0.92;
      this.aimYaw -= Math.sign(inp.px) * a * (0.5 + 0.5 * a) * 2.4 * gain * dt;
      this.aimPitch += (0.12 - inp.py * 0.85 * inv - this.aimPitch) * Math.min(1, dt * 8);
    } else {
      const k = 0.0016 * s.sensitivity;
      this.aimYaw -= inp.mouseX * k;
      this.aimPitch -= inp.mouseY * k * inv;
    }
    this.aimPitch = clamp(this.aimPitch, N.AIM_MIN, N.AIM_MAX);
  }

  /** A ship that has been lost stays in sight while she goes down: her whole hull as one mesh, rolled over and sunk by `updateViews`. */
  private sink(v: PlaneView): void {
    const sh = v.model.def.ship, g = this.game;
    if (!sh || this.wrecks.length >= 4) return;
    const mesh = new Mesh(planeParts(v.aircraft, v.accent, v.model.skin).lo, planeMaterial);
    mesh.rotation.order = 'YXZ';
    mesh.position.copy(v.pos);
    mesh.rotation.y = N.headingOf(v.quat);
    g.scene.add(mesh);
    this.wrecks.push({ mesh, t: 0, side: Math.random() < 0.5 ? -1 : 1, len: sh.len, top: sh.top });
    g.fx.explosion(va.copy(v.pos).setY(sh.top * 0.5), 2.4);
    g.sfx.explosion(va.distanceTo(g.camera.position), 1);
  }

  /** Gun lock: how much clear air lies under the next three seconds of flight, and what the assist may do about it. */
  private guardGround(): void {
    const p = this.pred.pos, v = this.pred.vel;
    let clear = p.y - Math.max(0, terrainHeight(p.x, p.z));
    for (let t = 1; t <= 3; t++) clear = Math.min(clear, p.y + v.y * t - Math.max(0, terrainHeight(p.x + v.x * t, p.z + v.z * t)));
    const g = groundGuard(clear);
    this.glLim.noDown = g >= 1;
    this.glGround = g === 2;
  }

  private tracer(pos: Vector3, quat: Quaternion, vel: Vector3, def: AircraftDef, idx: number, dir: Vector3 | null = null): void {
    const m = def.gun.mounts[idx % def.gun.mounts.length];
    vb.set(m[0], m[1], m[2] - 1).applyQuaternion(quat).add(pos);
    if (dir) vc.copy(dir); else vc.copy(FWD).applyQuaternion(quat);
    vc.multiplyScalar(W.BULLET_SPEED).add(vel);
    this.game.fx.tracer(vb, vc, (def.ship ? def.ship.gunLife : W.BULLET_LIFE) * 0.85, def.fx ?? 0);
    this.game.fx.muzzle(vb, vel);
  }

  private updateViews(dt: number): void {
    const g = this.game, cam = g.camera.position, lod2 = g.quality.lodDist ** 2;
    const blink = performance.now() % 300 < 190;
    for (const v of this.planes.values()) {
      const me = v.id === this.myId;
      if (me) {
        v.shown = this.alive;
        if (v.shown) { v.pos.copy(this.pos); v.quat.copy(this.quat); v.vel.copy(this.pred.vel); }
      } else v.shown = v.seen === this.lastTick && v.track.sample(this.renderTime, v.pos, v.quat, v.vel);
      const root = v.model.root;
      root.visible = v.shown && ((v.flags & PF_PROTECTED) === 0 || blink) && !(me && g.settings.camera === 2);
      if (!v.shown) continue;
      root.position.copy(v.pos);
      root.quaternion.copy(v.quat);
      const near = me || v.pos.distanceToSquared(cam) < lod2;
      if (me) {
        let ready = 0;
        this.own?.pylons.forEach((c, i) => { if (c <= 0) ready |= 1 << i; });
        if (this.def.ship) v.model.update(dt, this.aimPitch / (Math.PI / 2), this.shipRudder, (this.aimYaw - N.headingOf(this.quat)) / Math.PI, Math.abs(this.pred.throttle), 0, true);
        else v.model.update(dt, this.ctl.pitch, this.ctl.yaw, this.ctl.roll, (this.own?.boost ?? 0) > 0 ? 1.7 : this.pred.throttle, ready, true);
      } else {
        v.model.update(dt, v.pitch, v.yaw, v.roll, (v.flags & PF_BOOST) !== 0 ? 1.7 : v.throttle, 0xf, near);
        if ((v.flags & PF_FIRING) !== 0) {
          const def = v.model.def;
          v.gunT -= dt;
          // Another ship's rounds leave along where its mounts are trained, which the snapshot carries in place of a stick.
          const to = def.ship ? N.aimDir(N.headingOf(v.quat) + v.roll * Math.PI, v.pitch * (Math.PI / 2), va) : null;
          while (v.gunT <= 0) { v.gunT += 120 / def.gun.rpm; this.tracer(v.pos, v.quat, v.vel, def, v.gunIdx++, to); }
        } else v.gunT = 0;
      }
      const stage = W.damageStage(v.hp), hull = v.model.def.ship;
      if (stage && near && (v.smokeT -= dt) <= 0) {
        v.smokeT = g.fx.damageInterval(stage);
        // A ship burns amidships, and from more than one place once she is badly hurt.
        if (hull) g.fx.damageTrail(vb.set((Math.random() - 0.5) * hull.beam * 0.5, hull.top * 0.5, (Math.random() - 0.5) * hull.len * (stage > 1 ? 0.6 : 0.15)).applyQuaternion(v.quat).add(v.pos), stage, 0);
        else g.fx.damageTrail(vb.set(0, 0.3, 5).applyQuaternion(v.quat).add(v.pos), stage, v.model.def.fx ?? 0);
      }
      // A rank flight trail: a thin coloured wake behind an aircraft in flight. Looks only; nothing reads it.
      const trail = hull ? 0 : ((this.roster.get(v.id)?.[13] ?? 0) >> 5) & 31;
      if (trail && near && (v.trailT -= dt) <= 0) {
        v.trailT = g.fx.trailInterval();
        if (v.vel.lengthSq() > 900) g.fx.trail(vb.set(0, 0.2, 5.5).applyQuaternion(v.quat).add(v.pos), trail);
      }
      // Under way: a wake astern and a bow wave, scaled to the hull and its speed.
      if (hull && near && (v.sparkT -= dt) <= 0) {
        const sp = v.vel.length();
        v.sparkT = sp > 2 ? 0.09 : 0.5;
        if (sp > 2) {
          g.fx.wake(vb.set((Math.random() - 0.5) * hull.beam * 0.7, 0.4, hull.len * 0.5).applyQuaternion(v.quat).add(v.pos), hull.beam * 0.45, sp);
          const side = Math.random() < 0.5 ? -1 : 1;
          g.fx.wake(vb.set(side * hull.beam * 0.2, 0.5, -hull.len * 0.42).applyQuaternion(v.quat).add(v.pos), hull.beam * 0.22, sp);
        }
      }
      // A sleigh leaves a thin trail of sparks behind its runners.
      if (v.model.def.fx && near && (v.sparkT -= dt) <= 0) {
        v.sparkT = 0.07;
        g.fx.sparkle(vb.set((Math.random() - 0.5) * 2.2, -1.1, 5.2).applyQuaternion(v.quat).add(v.pos), v.model.def.fx);
      }
    }
    // Sinking hulls: over she goes, down by the stern, burning until the sea closes over her.
    for (let i = this.wrecks.length - 1; i >= 0; i--) {
      const w = this.wrecks[i], t = (w.t += dt), k = Math.min(1, t / 7);
      w.mesh.rotation.set(0.3 * k * k, w.mesh.rotation.y, w.side * (0.15 + 0.75 * k));
      w.mesh.position.y = -(w.top + 4) * k * k;
      if (Math.random() < dt * 7 * (1 - k)) g.fx.damageTrail(vb.set((Math.random() - 0.5) * w.len * 0.6, w.top * 0.4 * (1 - k), 0).applyEuler(eu.set(0, w.mesh.rotation.y, 0)).add(w.mesh.position).setY(Math.max(1, w.top * 0.5 * (1 - k))), 3, 0);
      if (t < 2.4 && Math.random() < dt * 2.2) g.fx.explosion(vb.set((Math.random() - 0.5) * w.len * 0.7, w.top * 0.4, 0).applyEuler(eu.set(0, w.mesh.rotation.y, 0)).add(w.mesh.position).setY(w.top * 0.4), 0.5 + Math.random() * 0.6);
      if (t > 7.5) { g.scene.remove(w.mesh); this.wrecks.splice(i, 1); }
    }
    for (const m of this.missiles.values()) {
      m.mesh.visible = m.track.sample(this.renderTime, m.pos, qa, m.vel);
      if (!m.mesh.visible) continue;
      m.mesh.position.copy(m.pos);
      if (m.vel.lengthSq() > 1) m.mesh.quaternion.setFromUnitVectors(FWD, vb.copy(m.vel).normalize());
      if ((m.trailT -= dt) <= 0) { m.trailT = 0.03; g.fx.missileTrail(m.pos); }
    }
  }

  private friendlySite(s: Site): boolean {
    const mine = this.roster.get(this.myId)?.[2] ?? -1;
    return isTeamMode(this.match?.mode) && this.holder(s) >= 0 && this.holder(s) === mine;
  }

  private friendlyTarget(t: GroundTarget): boolean {
    const mine = this.roster.get(this.myId)?.[2] ?? -1;
    return isTeamMode(this.match?.mode) && this.holder(t) >= 0 && this.holder(t) === mine;
  }

  /** Sites a pilot may attack that still have something standing, nearest first. */
  private openSites(): Site[] {
    const d2 = (s: Site): number => (s.x - this.pos.x) ** 2 + (s.z - this.pos.z) ** 2;
    return SITES.filter((s) => this.siteAlive[s.id] > 0 && !this.friendlySite(s)).sort((a, b) => d2(a) - d2(b));
  }

  /** Chooses which sites get a marker, by the pilot's Ground Objective Labels settings (see `pickObjectives`). */
  private pickObjectives(): void {
    const st = this.game.settings, open = this.openSites();
    if (this.objSel >= 0 && !open.some((s) => s.id === this.objSel)) this.objSel = -1; // destroyed, or changed hands
    this.objs = pickObjectives(SITES, this.pos.x, this.pos.y, this.pos.z, {
      labels: st.objLabels, rangeKm: st.objRange, arrows: st.objArrows, wrecks: st.objWrecks, tracked: this.objSel >= 0 ? this.objSel : open[0]?.id ?? -1,
      friendly: (s) => this.friendlySite(s), standing: (s) => this.siteAlive[s.id] > 0,
    });
  }

  /** O: track the next enemy site out from the aircraft; past the farthest, go back to following the nearest. */
  private cycleObjective(): void {
    if (!this.alive) return;
    const open = this.openSites(), hud = this.game.hud;
    if (!open.length) { hud.center('', 'No enemy sites left standing', 1200); return; }
    const i = open.findIndex((s) => s.id === (this.objSel >= 0 ? this.objSel : open[0].id)), next = open[i + 1];
    this.objSel = next ? next.id : -1;
    const s = next ?? open[0];
    hud.center('', `${next ? 'Tracking' : 'Tracking the nearest site:'} ${s.name}  ·  ${range(Math.hypot(s.x - this.pos.x, s.z - this.pos.z))}`, 1300);
    this.game.sfx.lockTick();
    this.pickObjectives();
  }

  /** T: step through the enemy aircraft in view, nearest the nose first. */
  private cycleTarget(): void {
    if (!this.alive) return;
    const fwd = va.copy(FWD).applyQuaternion(this.quat);
    const list: { id: number; ang: number }[] = [];
    for (const v of this.planes.values()) {
      if (!v.shown || this.isFriend(v.id)) continue;
      vb.subVectors(v.pos, this.pos);
      if (vb.length() < 6000) list.push({ id: v.id, ang: fwd.angleTo(vb) });
    }
    if (!list.length) { this.targetSel = -1; this.game.hud.center('', 'No enemy aircraft in range', 900); return; }
    list.sort((a, b) => a.ang - b.ang);
    const i = list.findIndex((e) => e.id === this.targetSel);
    this.targetSel = list[(i + 1) % list.length].id;
    this.game.sfx.lockTick();
  }

  /**
   * Aircraft a waiting pilot may watch. In team games only the pilot's own side, people and AI alike,
   * so a spectator never follows an opponent around; with no teams there is nobody to favour.
   */
  private spectateIds(): number[] {
    const flying: { id: number; team: number }[] = [];
    for (const v of this.planes.values()) if (v.shown) flying.push({ id: v.id, team: this.roster.get(v.id)?.[2] ?? -1 });
    return spectateList(this.match?.mode ?? 'ffa', this.myId, this.roster.get(this.myId)?.[2] ?? -1, flying);
  }

  /** The aircraft being watched, choosing one when there is none (or it has gone): the killer where allowed, else the nearest. */
  private spectated(): PlaneView | null {
    if (this.alive || this.match?.phase === 'ended') return null;
    const list = this.spectateIds();
    let nearest = -1, best = Infinity;
    for (const id of list) { const d = this.planes.get(id)!.pos.distanceToSquared(this.deathPos); if (d < best) { best = d; nearest = id; } }
    const id = spectatePick(list, this.specId, this.killerId, nearest);
    if (id !== this.specId) { this.specId = id; this.specFresh = true; }
    return this.planes.get(id) ?? null;
  }

  private stepSpectate(dir: number): void {
    const list = this.spectateIds();
    if (list.length < 2 || this.match?.phase === 'ended') return;
    this.specId = spectateStep(list, this.specId, dir);
    this.specFresh = true;
    this.game.sfx.lockTick();
  }

  /** Name, aircraft, rank, hull and score of the aircraft being watched, for the spectator panel. */
  private spectateLine(): string {
    const v = this.spectated(), r = v ? this.roster.get(v.id) : undefined;
    if (!v || !r) return '';
    const rank = r[9] & RF_DRONE ? 'AI pilot' : RANKS[r[11]] ? `${RANKS[r[11]].mark} ${RANKS[r[11]].name}` : 'Pilot';
    return `${tagged(r[1], r[12])}  ·  ${v.model.def.name}  ·  ${rank}  ·  Hull ${Math.round(clamp(v.hp, 0, 1) * 100)}%  ·  Score ${r[7]}  (${r[4]} K / ${r[5]} D)`;
  }

  private updateCamera(dt: number): void {
    const g = this.game, cam = g.camera, s = g.settings;
    let fov = s.fov;
    if (this.alive) {
      const mouseAim = s.control === 'mouseAim';
      const fwd = va.copy(FWD).applyQuaternion(this.quat);
      const hull = this.def.ship;
      if (hull) {
        // A ship's camera looks where the weapons point and swings round the ship with them: the hull turns underneath it.
        this.camQ.slerp(this.aimQ, 1 - Math.exp(-14 * dt));
        if (s.camera === 1) {
          const c = this.def.cockpit;
          cam.position.set(c[0], c[1] + 1.5, c[2]).applyQuaternion(this.quat).add(this.pos);
        } else {
          // Chase, and a higher, wider view on the third setting. The eye stays above the sea however high the guns are raised.
          const far = s.camera === 2 ? 2 : 1, back = (hull.len * 0.78 + 30) * far, up = (hull.top * 1.5 + 10) * (far === 2 ? 2.2 : 1);
          cam.position.set(Math.sin(this.aimYaw) * back, up, Math.cos(this.aimYaw) * back).add(this.pos);
        }
        cam.quaternion.copy(this.camQ);
      } else if (s.camera === 2) {
        // Bomb sight: look down and ahead along the heading, so the ground scrolls toward the impact marker.
        const h = Math.hypot(fwd.x, fwd.z);
        if (h > 0.15) {
          vb.set(fwd.x / h * 0.74, -0.67, fwd.z / h * 0.74);
          qa.setFromRotationMatrix(m4.lookAt(ZERO, vb, vc.set(fwd.x, 0, fwd.z)));
          this.camQ.slerp(qa, 1 - Math.exp(-6 * dt));
        }
        cam.position.set(0, -2.5, 0).add(this.pos);
        cam.quaternion.copy(this.camQ);
      } else {
        if (mouseAim) qa.setFromRotationMatrix(m4.lookAt(ZERO, this.aim, UP));
        else {
          // Follow the nose but only part of the bank, so turns read clearly without the horizon spinning.
          vb.copy(UP).applyQuaternion(this.quat);
          const w = 0.62 * clamp(vb.y * 2, 0, 1) * (1 - fwd.y * fwd.y);
          vb.multiplyScalar(1 - w).addScaledVector(UP, w);
          qa.setFromRotationMatrix(m4.lookAt(ZERO, fwd, vb));
        }
        this.camQ.slerp(qa, 1 - Math.exp(-(mouseAim ? 14 : 5.5) * dt));
        if (s.camera === 1) {
          const c = this.def.cockpit;
          cam.position.set(c[0], c[1], c[2]).applyQuaternion(this.quat).add(this.pos);
          cam.quaternion.copy(mouseAim ? this.camQ : this.quat);
        } else {
          if (mouseAim) cam.position.set(0, 4.4, 18); else cam.position.set(0, 5.6, 21);
          cam.position.applyQuaternion(this.camQ).add(this.pos);
          cam.quaternion.copy(this.camQ);
        }
      }
      if (!hull) fov += clamp(this.pred.vel.length() / this.def.maxSpeed - 0.6, 0, 0.7) * (s.camera === 2 ? 0 : 16);
    } else {
      const sv = this.spectated();
      if (sv) {
        // Spectating: a chase camera that eases after the aircraft, so cuts between pilots and snapshot steps stay smooth.
        const f = va.copy(FWD).applyQuaternion(sv.quat);
        vb.copy(UP).applyQuaternion(sv.quat);
        const w = 0.62 * clamp(vb.y * 2, 0, 1) * (1 - f.y * f.y);
        vb.multiplyScalar(1 - w).addScaledVector(UP, w);
        qa.setFromRotationMatrix(m4.lookAt(ZERO, f, vb));
        if (this.specFresh) { this.specQ.copy(qa); }
        else this.specQ.slerp(qa, 1 - Math.exp(-5 * dt));
        const sh = sv.model.def.ship;
        if (sh) vc.set(0, sh.top + 8, sh.len * 0.7 + 24).applyQuaternion(this.specQ).add(sv.pos);
        else vc.set(0, 6.4, 24).applyQuaternion(this.specQ).add(sv.pos);
        // A new subject: glide across for a moment if it is near, cut if it is far away.
        if (this.specFresh && this.specCam.distanceToSquared(vc) > 1500 * 1500) this.specCam.copy(vc);
        else this.specCam.lerp(vc, 1 - Math.exp(-(this.specFresh ? 4 : 12) * dt));
        if (this.specCam.distanceToSquared(vc) < 9) this.specFresh = false;
        cam.position.copy(this.specCam);
        cam.quaternion.copy(this.specQ);
      } else {
        // Death camera: slow orbit around the wreck.
        this.orbit += dt * 0.35;
        cam.position.set(this.deathPos.x + Math.cos(this.orbit) * this.deathR, this.deathPos.y + 28 + (this.deathR - 70) * 0.25, this.deathPos.z + Math.sin(this.orbit) * this.deathR);
        cam.lookAt(this.deathPos);
        this.specCam.copy(cam.position);
      }
    }
    if (this.shake > 0.01) {
      cam.position.x += (Math.random() - 0.5) * this.shake; cam.position.y += (Math.random() - 0.5) * this.shake; cam.position.z += (Math.random() - 0.5) * this.shake;
      this.shake *= Math.exp(-6 * dt);
    }
    const floor = Math.max(0, terrainHeight(cam.position.x, cam.position.z)) + 2;
    if (cam.position.y < floor) cam.position.y = floor;
    // From the cockpit the airframe is within a metre of the eye; every other view can afford a near plane three times farther out.
    const near = this.alive && s.camera === 1 ? 1 : 3;
    if (cam.near !== near) { cam.near = near; cam.updateProjectionMatrix(); }
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 4); cam.updateProjectionMatrix(); }
    cam.updateMatrixWorld();
  }

  /** Standing targets near the aircraft, the site they belong to, and where a bomb dropped now would land. */
  private scanGround(dt: number): void {
    if ((this.nearT -= dt) <= 0) {
      this.nearT = 0.4;
      const list: { t: GroundTarget; d: number }[] = [];
      let site: Site | null = null, sd = 2600;
      for (const s of SITES) {
        const d = Math.hypot(s.x - this.pos.x, s.z - this.pos.z) - s.r;
        let alive = 0;
        for (const id of s.targets) if (this.targetHp[id] > 0) alive++;
        this.siteAlive[s.id] = alive;
        if (d < sd && !this.friendlySite(s)) { sd = d; site = s; }
        if (d > 1700) continue;
        for (const id of s.targets) {
          if (this.targetHp[id] <= 0) continue;
          const t = GROUND_TARGETS[id];
          list.push({ t, d: Math.hypot(t.x - this.pos.x, t.z - this.pos.z) });
        }
      }
      list.sort((a, b) => a.d - b.d);
      this.near = list.slice(0, 22).map((e) => e.t);
      this.nearSite = site;
      this.pickObjectives();
    }
    if ((this.impactT -= dt) <= 0) {
      this.impactT = 0.1;
      this.impactOk = false;
      const hull = this.def.ship;
      if (hull && (this.own?.bombs ?? 0) > 0) {
        // Fall of shot: where a shell fired now, at this elevation, would come down.
        N.shellImpact(vb.set(0, hull.top * 0.45, -hull.len * 0.3).applyQuaternion(this.quat).add(this.pos), this.aim, this.impact);
        this.impactOk = true;
      } else if ((this.own?.bombs ?? 0) > 0) {
        const p = vb.set(0, -1.6, 0).applyQuaternion(this.quat).add(this.pos), v = vc.copy(this.pred.vel), h = 0.1;
        for (let i = 0; i < 250; i++) {
          v.y -= W.BOMB_GRAVITY * h;
          p.addScaledVector(v, h);
          const ground = Math.max(0, terrainHeight(p.x, p.z));
          if (p.y <= ground) { this.impact.set(p.x, ground, p.z); this.impactOk = true; break; }
        }
      }
    }
  }

  /**
   * Predicted aim point for guns against `v` (smoothed so it glides as the enemy manoeuvres) and whether
   * the crosshair is inside its aim-assist box. Mirrors the server's test; the server has the final say.
   */
  private aimAt(v: PlaneView, dt: number): void {
    const rel = vb.subVectors(v.pos, this.pos), own = this.pred.vel, away = rel.length();
    const tof = W.leadTime(rel.x, rel.y, rel.z, v.vel.x - own.x, v.vel.y - own.y, v.vel.z - own.z, W.BULLET_SPEED);
    this.assistState = 0; this.leadBlocked = false;
    if (tof <= 0) { this.leadId = -1; return; }
    rel.addScaledVector(v.vel, tof).addScaledVector(own, -tof);
    if (this.leadId === v.id) this.lead.lerp(rel, 1 - Math.exp(-16 * dt)); else this.lead.copy(rel);
    this.leadId = v.id;
    const dist = this.lead.length(), half = W.assistHalf(dist);
    this.leadHalf = half;
    // The gun lock works from the same aim point, whether or not the rounds are being guided.
    // A lock that is on steers from the same aim point. Until then this is the aim-assist box, under its own setting.
    // Rounds are guided inside ASSIST_RANGE only; with the gun lock in use the box is also offered as far as this
    // aircraft's Gun Lock Range, because the lock's count starts under it.
    const lock = this.gl.id === v.id && this.gl.phase === 'locked', assist = this.game.settings.aimAssist;
    const guide = assist && dist <= W.ASSIST_RANGE;
    const box = assist && W.aimBoxInRange(dist, away, this.glOn ? gunLockRange(this.def) : 0);
    if ((!box && !lock) || dist < 15 || (v.flags & PF_PROTECTED) !== 0) return;
    const l = vc.copy(this.lead).applyQuaternion(qa.copy(this.def.ship ? this.aimQ : this.quat).invert());
    const inside = l.z < 0 && Math.abs(Math.atan2(l.x, -l.z)) < half && Math.abs(Math.atan2(l.y, -l.z)) < half;
    // A long gun lock looks for ground along more of the line (one sample every 150 m or so, sixteen at most).
    const n = lock || !guide ? Math.min(16, Math.max(6, Math.ceil(dist / 150))) : 6;
    for (let k = 1; k <= n; k++) {
      const f = k / (n + 1), y = this.pos.y + this.lead.y * f;
      if (y < 1100 && y < terrainHeight(this.pos.x + this.lead.x * f, this.pos.z + this.lead.z * f)) { this.leadBlocked = true; break; }
    }
    // 4 and 5: the gun lock is steering here (5 = on the aim point); the rounds fly straight.
    this.assistState = this.leadBlocked ? 3 : lock ? (inside && dist <= W.BULLET_SPEED * W.BULLET_LIFE ? 5 : 4) : inside && guide ? 2 : 1;
  }

  /** Missile lock logic plus everything drawn on the HUD canvas. */
  private drawHud(dt: number): void {
    const g = this.game, hud = g.hud;
    hud.begin();
    this.targetLine = '';
    this.assistState = 0;
    if (this.alive) {
      this.scanGround(dt);
      // Everything sighted is sighted along the nose; on a ship, along the weapons.
      const hull = this.def.ship, lockR = hull ? hull.lockRange : W.LOCK_RANGE;
      const fwd = hull ? va.copy(this.aim) : va.copy(FWD).applyQuaternion(this.quat);
      const stock = this.own?.missiles ?? 0;
      const canLock = stock > 0 && (this.own?.pylons.some((c) => c <= 0) ?? false);
      let sel = this.planes.get(this.targetSel) ?? null;
      if (sel && (!sel.shown || this.isFriend(sel.id))) { sel = null; this.targetSel = -1; }
      let best = -1, bestAng = W.LOCK_CONE, lead: PlaneView | null = null, leadAng = 0.45;
      // Gun lock, from the same pass: the enemy nearest the crosshair that may be acquired, and whether the current one still holds.
      const gl = this.gl, G = GUN_LOCK, tracking = gl.phase === 'locked', glR = gunLockRange(this.def);
      const glOn = this.glOn = (g.settings.gunLock || this.gunLockLesson) && this.match?.phase !== 'ended' && !hull;
      // How far off an enemy may be and still be given the aim point: as far as the box can reach.
      const leadR = glOn && g.settings.aimAssist ? Math.max(1400, glR) : 1400;
      let glBest = -1, glAng: number = G.cone, glHeld = false, glChosen = -1;
      for (const v of this.planes.values()) {
        if (!v.shown || this.isFriend(v.id)) continue;
        vb.subVectors(v.pos, this.pos);
        const dist = vb.length(), ang = fwd.angleTo(vb);
        if ((v.flags & PF_PROTECTED) === 0) {
          if (dist < glR && ang < G.cone) { if (ang < glAng) { glAng = ang; glBest = v.id; } if (v === sel) glChosen = v.id; }
          if (v.id === gl.id) glHeld = tracking ? dist < glR * GUN_LOCK_TRACK && ang < G.trackCone : dist < glR && ang < G.cone;
        }
        if (canLock && dist < lockR && ang < W.LOCK_CONE) {
          if (v === sel) { best = v.id; bestAng = -1; } else if (ang < bestAng) { bestAng = ang; best = v.id; }
        }
        if (dist < leadR && ang < leadAng) { leadAng = ang; lead = v; }
      }
      if (best >= 0 && best === this.lockId) this.lockT += dt * (this.def.lockRate ?? 1); else { this.lockId = best; this.lockT = 0; }
      const target = this.planes.get(this.lockId);
      const lock = target ? Math.min(1, this.lockT / (W.LOCK_TIME * target.model.def.lockTimeMul)) : -1;
      this.lockReady = lock >= 1;
      if (lock >= 0 && (this.lockSoundT -= dt) <= 0) {
        this.lockSoundT = lock >= 1 ? 0.4 : 0.2;
        if (lock >= 1) g.sfx.lockOn(); else g.sfx.lockTick();
      }
      const practice = this.match?.mode === 'practice';

      // Ground: every site that matters has a pointer above it; the structures of nearby sites are marked one by one.
      // Only a few carry words, so the sky does not fill with labels; the radar shows the rest.
      const set = g.settings;
      for (const o of this.objs) {
        const st = o.s, flat = Math.hypot(st.x - this.pos.x, st.z - this.pos.z), d = Math.hypot(flat, st.y - this.pos.y), friend = this.friendlySite(st), inside = flat < st.r + 500;
        // Labels fade out towards the pilot's distance limit; the tracked site keeps its pointer, without the words.
        const fade = labelFade(d, set.objRange);
        hud.objective(vb.set(st.x, st.y + (o.major ? 105 : 75), st.z), {
          name: st.name, dist: d, frac: this.siteAlive[st.id] / st.targets.length, friend, major: o.major, tracked: o.tracked, edge: o.edge,
          note: o.major || o.tracked ? this.siteNote(st) || SITE_LABEL[st.kind] : '',
          // Over the site itself its structures carry the markers; far off, a name is enough unless the site matters.
          brief: inside || (!o.major && !o.tracked && d > 4500),
          alpha: o.tracked ? 1 : fade, words: o.tracked ? fade : 1, showName: set.objNames, showDist: set.objDist, showHealth: set.objHealth,
        });
      }
      let labels = 0;
      if (set.objLabels !== 'off') for (const t of this.near) {
        const d = vb.set(t.x, t.y + 6, t.z).distanceTo(this.pos), friend = this.friendlyTarget(t), fade = labelFade(d, set.objRange);
        if (fade <= 0 || (friend && set.objLabels === 'enemy') || (set.objLabels === 'major' && !isMajor(SITES[t.site].kind))) continue;
        const named = !friend && set.objNames && labels < 4 && d < 1300 && fwd.angleTo(vc.subVectors(vb, this.pos)) < 0.5;
        if (named) labels++;
        hud.groundMarker(vb, named ? TARGET_KINDS[t.type].name : '', d, this.targetHp[t.id] / 100, friend, set.objBars, set.objDist, fade);
      }
      if (this.impactOk) hud.impact(this.impact);
      // The nearest field that will take this aircraft, once there is something to fix or reload.
      if (hull) {
        if (this.navalNear && this.supplyDist > 0 && this.wantsSupply() > 0) hud.supplyMarker(vb.set(this.navalNear.x, 40, this.navalNear.z), this.supplyDist, this.wantsSupply() > 1);
      } else if (this.supplyNear >= 0 && this.supplyDist > 250 && this.wantsSupply() > 0) {
        const a = AIRFIELDS[this.supplyNear];
        hud.supplyMarker(vb.set(a.x, a.elev + 30, a.z), this.supplyDist, this.wantsSupply() > 1);
      }

      for (const v of this.planes.values()) {
        if (!v.shown || v.id === this.myId) continue;
        if (v.id === this.xm?.id && this.match?.mode === 'xmas') { hud.vip(v.pos, 'SANTA', v.pos.distanceTo(this.pos), v.hp); continue; }
        // A ship's marker stands over her masts rather than in the water.
        const top = v.model.def.ship?.top ?? 0;
        hud.marker(top ? vb.copy(v.pos).setY(top + 6) : v.pos, (top ? '⚓ ' : '') + this.name(v.id), v.pos.distanceTo(this.pos), this.isFriend(v.id), v.id === this.lockId ? lock : -1, v.hp, v === sel);
      }
      const shown = sel ?? target ?? null;
      if (shown) {
        const d = shown.pos.distanceTo(this.pos);
        if (sel) hud.selected(sel.pos, d);
        const state = shown.id !== this.lockId ? (stock <= 0 ? 'NO MISSILES' : d > lockR ? 'OUT OF RANGE' : !canLock ? 'RELOADING' : 'NOT IN SIGHT')
          : lock >= 1 ? 'LOCKED · FIRE' : `LOCKING ${Math.round(lock * 100)}%`;
        this.targetLine = `TARGET  ${this.name(shown.id)} · ${shown.model.def.name} · ${range(d)} · HP ${Math.round(shown.hp * 100)}%  —  ${state}`;
      } else if (this.nearSite) {
        const s = this.nearSite, left = this.siteAlive[s.id], d = Math.max(0, Math.hypot(s.x - this.pos.x, s.z - this.pos.z) - s.r);
        this.targetLine = `${s.name.toUpperCase()}${this.match?.mode === 'gw' ? ` (${this.siteNote(s) || SITE_LABEL[s.kind]})` : ''}  ${left}/${s.targets.length} targets · ${Math.round((100 * left) / s.targets.length)}% standing · ${range(d)}`
          + (left === 0 ? ' · DESTROYED' : practice ? '' : ` · bonus ${s.bonus} coins`);
      }

      // Gun lock: step it with what this frame found. The aim point it steers to is last frame's, like everything the pilot sees.
      // Ground in the line of fire rules a target out for half a second after it clears, so a ridge does not make the ring flicker.
      const glWant = gl.id >= 0 ? gl.id : glChosen >= 0 ? glChosen : glBest;
      if (this.leadBlocked && this.leadId === glWant) { this.glHidId = glWant; this.glHidT = 0.5; } else if (this.glHidT > 0) this.glHidT -= dt;
      // The count needs the aim-assist box itself on that enemy, on the screen: last frame's, like the aim point.
      // The gun lock's own ring is no substitute, and neither puts the box anywhere it would not otherwise be.
      const was = gl.phase, ev = stepGunLock(gl, dt, {
        on: glOn, best: glBest, held: glHeld, chosen: glChosen, box: this.glBox && this.leadId === glWant,
        blocked: this.glHidT > 0 && this.glHidId === glWant, manual: this.glManual, cancel: g.input.actHit('gunCancel'), ground: this.glGround, denied: this.glDenied,
      });
      this.glDenied = false;
      // The room is told of every lock taken and let go: it checks the distance against the range this aircraft has bought.
      if (ev === 'locked') this.link.sendJson({ t: 'gunlock', id: gl.id });
      else if (was === 'locked' && gl.phase !== 'locked') this.link.sendJson({ t: 'gunlock', id: -1 });
      if (ev === 'locked') {
        g.sfx.gunLock();
        // From here a firm move of the pointer or the mouse takes the aircraft back; remember where they were.
        this.glRefX = g.input.px; this.glRefY = g.input.py; this.glRefAim.copy(this.aim);
        this.glLim.dive = keyFlight(g.settings.control) ? this.holdPitch < DIVE_KEEP : this.aimPitch < DIVE_KEEP;
        this.glLim.noDown = false; this.glGround = false;
      } else if (ev) {
        hud.center('', GUN_LOCK_END[ev], 1300);
        // Mouse aim: the aim point goes with the nose, so the aircraft does not swing back to where the mouse last pointed.
        if (g.settings.control === 'mouseAim') { this.aimYaw = Math.atan2(-fwd.x, -fwd.z); this.aimPitch = Math.asin(clamp(fwd.y, -1, 1)); }
        this.glGround = false;
      } else if (gl.phase === 'acquiring' && (was !== 'acquiring' || (this.glTickT -= dt) <= 0)) { this.glTickT = 0.5; g.sfx.gunTick(); }
      const locked = gl.id >= 0 ? this.planes.get(gl.id) ?? null : null;
      if (locked?.shown) hud.gunRing(locked.pos, locked.pos.distanceTo(this.pos), gl.phase === 'locked' ? gl.t / G.hold : gl.t / G.time, gl.phase === 'locked');

      // Guns: the aircraft a gun lock is steering on; otherwise, as ever, the selected enemy if it is in front, else whoever
      // is nearest the crosshair. While a lock is only being acquired the box stays where aim assist alone would put it.
      const gunAt = gl.phase === 'locked' && locked?.shown ? locked : sel && fwd.angleTo(vb.subVectors(sel.pos, this.pos)) < 0.6 && sel.pos.distanceTo(this.pos) < leadR ? sel : lead;
      if (gunAt) {
        this.aimAt(gunAt, dt);
        this.glBox = this.leadId >= 0 && hud.aimBox(vb.copy(this.pos).add(this.lead), this.leadHalf, this.assistState);
      } else { this.leadId = -1; this.leadBlocked = false; this.glBox = false; }
      hud.crosshair(vb.copy(this.pos).addScaledVector(fwd, 800), this.assistState === 2 || this.assistState === 5, gl.phase === 'cooldown' ? gl.t / G.cooldown : 0);
      if (!hull && (g.settings.control === 'mouseAim' || g.settings.control === 'pointer')) hud.aimRing(vb.copy(this.pos).addScaledVector(this.aim, 800));
      if (g.settings.minimap) {
        const map = hud.map, zoom = g.settings.mapZoom, me = this.roster.get(this.myId)?.[2] ?? -1, teams = isTeamMode(this.match?.mode);
        map.begin(this.pos.x, this.pos.z, Math.atan2(-fwd.x, -fwd.z), zoom, teams ? me : -1, this.match?.mode === 'gw', this.match?.mode === 'xmas' ? santaPath(terrainHeight).pts : null);
        for (const s of SITES) {
          map.site(s.x - this.pos.x, s.z - this.pos.z, s.kind, this.friendlySite(s) ? 'friend' : teams && this.holder(s) >= 0 ? 'enemy' : 'neutral', this.siteAlive[s.id] > 0);
        }
        if (zoom === 0) for (const t of this.near) map.ground(t.x - this.pos.x, t.z - this.pos.z, this.friendlyTarget(t));
        if (hull) { if (this.navalNear && this.wantsSupply() > 0) map.supply(this.navalNear.x - this.pos.x, this.navalNear.z - this.pos.z); }
        else if (this.wantsSupply() > 0) { const mask = this.supplyMask(); AIRFIELDS.forEach((a, i) => { if (mask & (1 << i)) map.supply(a.x - this.pos.x, a.z - this.pos.z); }); }
        for (const b of MAP.naval) map.naval(b.x - this.pos.x, b.z - this.pos.z, !teams || b.team === me);
        if (hull) map.ship(0, 0, N.headingOf(this.quat), true, false);
        for (const v of this.planes.values()) {
          if (v.shown && v.id !== this.myId && v.model.def.ship) map.ship(v.pos.x - this.pos.x, v.pos.z - this.pos.z, N.headingOf(v.quat), this.isFriend(v.id), v.id === this.targetSel);
          else if (v.shown && v.id === this.xm?.id && this.match?.mode === 'xmas') map.vip(v.pos.x - this.pos.x, v.pos.z - this.pos.z);
          else if (v.shown && v.id !== this.myId) map.plane(v.pos.x - this.pos.x, v.pos.z - this.pos.z, v.vel.x, v.vel.z, this.isFriend(v.id), v.id === this.targetSel);
        }
        for (const m of this.missiles.values()) map.missile(m.pos.x - this.pos.x, m.pos.z - this.pos.z);
        map.end(zoom);
      }
    }
    hud.end(dt);
  }

  private onWheels(): boolean {
    const a = runwayAt(this.pos.x, this.pos.z);
    return !!a && this.pos.y <= a.elev + GEAR_HEIGHT + 0.4;
  }

  /** 0 = nothing needed, 1 = something to top up, 2 = urgent (badly damaged or out of missiles and flares). */
  private wantsSupply(): number {
    const o = this.own, def = this.def;
    if (!o || !this.alive) return 0;
    if (def.ship) return o.hp < def.hp * 0.4 || o.missiles === 0 ? 2 : o.hp < def.hp * 0.85 || o.missiles < def.missiles * 0.6 || o.bombs < def.bombs * 0.3 ? 1 : 0;
    if (o.hp < def.hp * 0.45 || (o.missiles === 0 && o.flares === 0)) return 2;
    return o.hp < def.hp * 0.9 || o.missiles < def.missiles || o.flares < flaresOf(def) || (def.bombs > 0 && o.bombs === 0) ? 1 : 0;
  }

  /** The resupply panel: what the ground crew is doing, or why it is not. */
  private supplyStatus(): { line: string; frac: number; on: boolean } {
    const o = this.own, def = this.def, k = activeKeys(this.game.settings);
    if (!o || !this.alive || !o.supply) return { line: '', frac: -1, on: false };
    if (def.ship) {
      const frac = (Math.min(1, o.hp / def.hp) + Math.min(1, o.missiles / def.missiles) + Math.min(1, o.bombs / def.bombs)) / 3;
      switch (o.supply) {
        case SUPPLY_ACTIVE: return { line: `ALONGSIDE: REPAIRING AND RE-ARMING ${Math.round(frac * 100)}%  ·  hull ${Math.round((100 * o.hp) / def.hp)}%  ·  missiles ${o.missiles}/${def.missiles}  ·  shells ${o.bombs}/${def.bombs}`, frac, on: true };
        case SUPPLY_FAST: return { line: `NAVAL BASE  ·  TOO FAST: slow below ${Math.round(N.NAVAL_SPEED * 1.944)} knots to come alongside (S or ↓ eases the engines, X stops them)`, frac, on: false };
        case SUPPLY_COMBAT: return { line: 'NAVAL BASE  ·  no work while you are firing or being hit', frac, on: false };
        case SUPPLY_FULL: return { line: 'FULLY REPAIRED AND RE-ARMED', frac: -1, on: true };
      }
      return { line: '', frac: -1, on: false };
    }
    const parts = [o.hp / def.hp, o.reload > 0 ? 1 - o.reload : o.ammo / def.gun.ammo, def.missiles ? o.missiles / def.missiles : 1, def.bombs ? o.bombs / def.bombs : 1, o.flares / flaresOf(def)];
    const frac = parts.reduce((a, b) => a + Math.min(1, b), 0) / parts.length;
    switch (o.supply) {
      case SUPPLY_ACTIVE:
        return { line: `RESUPPLYING ${Math.round(frac * 100)}%  ·  hull ${Math.round((100 * o.hp) / def.hp)}%  ·  missiles ${o.missiles}/${def.missiles}  ·  bombs ${o.bombs}/${def.bombs}  ·  flares ${o.flares}/${flaresOf(def)}`, frac, on: true };
      case SUPPLY_FAST: return { line: `RESUPPLY ZONE  ·  TOO FAST: slow below ${Math.round(S.SUPPLY_SPEED * 3.6)} km/h (${keyName(k.throttleDown)} throttle down, ${keyName(k.brake)} air brake)`, frac, on: false };
      case SUPPLY_HIGH: return { line: `RESUPPLY ZONE BELOW  ·  descend to under ${Math.round(AIRFIELDS[Math.max(0, this.supplyNear)].elev + S.SUPPLY_ALT)} m and slow down`, frac, on: false };
      case SUPPLY_COMBAT: return { line: 'RESUPPLY PAUSED  ·  no service while you are firing or being hit', frac, on: false };
      case SUPPLY_FULL: return { line: 'FULLY REPAIRED AND RE-ARMED', frac: -1, on: true };
    }
    return { line: '', frac: -1, on: false };
  }

  /** Ground War: what a pilot needs to know about a site at a glance. */
  private siteNote(s: Site): string {
    const gw = this.match?.gw;
    if (!gw || this.siteAlive[s.id] === 0) return '';
    const hq = s.kind === 'hq' || (s.kind === 'airbase' && !SITES.some((o) => o.side === s.side && o.kind === 'hq'));
    if (!hq) return SITE_LABEL[s.kind];
    return gw.open[s.side] ? 'HQ EXPOSED' : 'HQ · SHIELDED';
  }

  /** The results-screen vote for the next map: three other maps, by click or by number key. */
  /** The results-screen vote: the next mode for ten seconds, then one of that mode's maps for ten more. */
  private updateVote(serverNow: number): void {
    const m = this.match, hud = this.game.hud, inp = this.game.input, v = m?.phase === 'ended' ? m.vote : undefined;
    if (!m || !v) { hud.votePanel(null); return; }
    if (v.stage !== this.voteStage) { this.voteStage = v.stage; this.voted = -1; }
    const opts = v.stage === 'mode'
      ? v.modes.map((id, i) => ({ id: id as string | number, cls: `vm-${id}`, name: MODE_NAME[id], desc: MODE_BLURB[id], votes: v.n[i] ?? 0 }))
      : (v.maps ?? []).map((id, i) => ({
        id: id as string | number, cls: `m${id}`, name: MAP_INFO[id]?.name ?? 'Map', votes: v.n[i] ?? 0,
        desc: v.mode === 'xmas' ? 'The sleigh\'s route to Yulestad' : hasSea(id) && N.shipMode(v.mode ?? m.mode) ? '\u2693 Sea map \u00b7 naval combat' : hasSea(id) ? 'Sea map \u00b7 no naval combat' : 'Land map \u00b7 no naval combat',
      }));
    opts.forEach((o, i) => { if (!this.game.chat.isTyping && (inp.hit(`Digit${i + 1}`) || inp.hit(`Numpad${i + 1}`))) this.castVote(o.id); });
    hud.votePanel({
      title: v.stage === 'mode' ? 'VOTE: NEXT GAME MODE' : `VOTE: MAP FOR ${MODE_NAME[v.mode ?? m.mode].toUpperCase()}`,
      opts, mine: this.voted, secs: Math.max(0, Math.ceil((v.ends - serverNow) / 1000)),
    });
  }

  private castVote(choice: string | number): void {
    const v = this.match?.vote;
    if (!v) return;
    this.voted = choice;
    this.link.sendJson({ t: 'vote', s: v.stage, v: choice });
  }

  private resultTitle(): string {
    const m = this.match;
    if (!m || m.winner < 0) return 'DRAW';
    if (m.mode === 'xmas') return m.winner === 0 ? 'SANTA IS SAFE · VICTORY' : 'THE SLEIGH WAS SHOT DOWN · DEFEAT';
    if (isTeamMode(m.mode)) {
      const won = this.roster.get(this.myId)?.[2] === m.winner;
      return `${SIDE_NAME[won ? 'friend' : 'enemy']} WINS${m.gw ? ' THE GROUND WAR' : ''} · ${won ? 'VICTORY' : 'DEFEAT'}`;
    }
    return m.winner === this.myId ? 'VICTORY' : `${this.name(m.winner).toUpperCase()} WINS`;
  }

  /** Key reminder for the first part of a sortie, written from the player's own bindings. */
  private helpLine(): string {
    const s = this.game.settings, k = activeKeys(s), n = keyName;
    if (performance.now() > this.helpUntil || this.training) return '';
    if (this.def.ship) return `${shipHelm(s.control)} · ${shipAim(s.control)} · ${n(k.fire)} anti-aircraft guns · ${n(k.missile)} missile (when locked) · ${n(k.bomb)} cannon · X all stop · ${n(k.camera)} camera`;
    const fly = keyFlight(s.control)
      ? `${n(k.pitchUp)}/${n(k.pitchDown)} climb/dive · ${n(k.turnLeft)}/${n(k.turnRight)} turn · ${n(k.rollLeft)}/${n(k.rollRight)} roll`
      : s.control === 'pointer' ? 'Move the pointer to steer · click fires' : 'Mouse steers';
    return `${fly} · ${n(k.throttleUp)}/${n(k.throttleDown)} throttle · ${n(k.fire)} guns · ${n(k.missile)} missile · ${n(k.bomb)} bomb · ${n(k.flare)} flare${this.def.boost ? ` · ${n(k.boost)} afterburner` : this.def.spirit ? ` · ${n(k.boost)} Christmas Spirit` : ''} · ${n(k.target)} target · ${n(k.level)} level · ${n(k.camera)} camera`;
  }

  private updateStatus(dt: number): void {
    const g = this.game, m = this.match, def = this.def, xm = this.xm;
    const speed = this.alive ? this.pred.vel.length() : 0;
    const outside = this.alive && !def.ship && (Math.abs(this.pos.x) > MAP_HALF || Math.abs(this.pos.z) > MAP_HALF || this.pos.y > MAP_CEILING + 300);
    this.oob = outside ? this.oob + dt : 0;
    let missileWarn = false;
    for (const mi of this.missiles.values()) if (mi.target === this.myId) missileWarn = true;
    if (missileWarn && (this.warnT -= dt) <= 0) { this.warnT = 0.3; g.sfx.warning(); }
    const hurt = this.alive ? W.damageStage((this.own?.hp ?? 0) / def.hp) : 0;
    if (hurt >= 3 && !missileWarn && (this.alarmT -= dt) <= 0) { this.alarmT = 1.5; g.sfx.alarm(); }

    // Resupply: find the nearest field that serves this pilot, and announce the moment the work is finished.
    const sup = this.alive ? this.own?.supply ?? 0 : 0;
    if (sup === SUPPLY_FULL && this.supplyWas === SUPPLY_ACTIVE) { g.hud.center('RESUPPLY COMPLETE', 'Repaired and re-armed', 2200); g.sfx.lockOn(); }
    this.supplyWas = sup;
    this.supplyNear = -1; this.navalNear = null;
    if (this.alive && def.ship) {
      const me = this.roster.get(this.myId)?.[2] ?? -1;
      let best = 1e9;
      for (const b of MAP.naval) {
        if (!N.navalOpen(m?.mode ?? 'practice', me, b)) continue;
        const d = Math.max(0, Math.hypot(b.x - this.pos.x, b.z - this.pos.z) - N.NAVAL_RADIUS);
        if (d < best) { best = d; this.navalNear = b; }
      }
      this.supplyDist = best;
    } else if (this.alive) {
      const mask = this.supplyMask();
      let best = 1e9;
      AIRFIELDS.forEach((a, i) => {
        if (!(mask & (1 << i))) return;
        const d = Math.max(Math.abs(a.x - this.pos.x) - S.SUPPLY_HALF_WIDTH, Math.abs(a.z - this.pos.z) - a.length / 2 - S.SUPPLY_OVERRUN, 0);
        if (d < best) { best = d; this.supplyNear = i; }
      });
      this.supplyDist = best;
    }
    const supply = this.supplyStatus();
    const spec = this.spectateLine();

    const me = this.roster.get(this.myId);
    const serverNow = performance.now() + this.offset;
    const practice = m?.mode === 'practice';
    let scoreLine = '', timer = '', note = '';
    if (m) {
      if (m.mode === 'tdm') scoreLine = `RED ${m.teamScores[0]}  :  ${m.teamScores[1]} BLUE   ·   first to ${m.scoreLimit}`;
      else if (m.mode === 'xmas') scoreLine = `OPERATION: SAVE SANTA   ·   RAIDERS SHOT DOWN ${m.teamScores[0]}`;
      else if (m.mode === 'gw') scoreLine = `GROUND WAR   ·   RED ${m.teamScores[0]}  :  ${m.teamScores[1]} BLUE`;
      else if (m.mode === 'ffa') {
        const top = this.rows.reduce<RosterRow | null>((a, r) => (!a || r[4] > a[4] ? r : a), null);
        scoreLine = `KILLS ${me?.[4] ?? 0} / ${m.scoreLimit}` + (top && top[0] !== this.myId ? `   ·   Leader: ${top[1]} ${top[4]}` : '');
      } else scoreLine = this.training ? `${def.ship ? 'NAVAL TRAINING' : 'FLIGHT SCHOOL'}   ·   no coins or XP here` : `PRACTICE   ·   Drones destroyed: ${me?.[4] ?? 0}`;
      if (!practice) {
        const xmas = m.mode === 'xmas';
        if (m.phase === 'playing') timer = `${xmas ? 'ARRIVAL IN ' : ''}${mmss(m.endsAt - serverNow)}`;
        else if (m.phase === 'ended') timer = `Next ${xmas ? 'journey' : 'match'} in ${Math.max(0, Math.ceil((m.endsAt - serverNow) / 1000))}`;
        else if (xmas) timer = 'THE SLEIGH IS BEING LOADED';
        else { timer = 'WARM-UP'; note = `Waiting for another pilot (no coins in warm-up). Invite code: ${m.code}`; }
      }
    }
    const ground = this.alive ? Math.max(0, terrainHeight(this.pos.x, this.pos.z)) : 0;
    g.hud.status({
      alive: this.alive, speed, alt: this.pos.y, throttle: this.alive ? Math.abs(this.pred.throttle) : 0, brake: this.ctl.brake && !def.ship,
      naval: def.ship ? { order: this.shipOrder, ready: (this.own?.bombs ?? 0) > 0 } : null,
      hp: this.own?.hp ?? 0, maxHp: def.hp, ammo: this.own?.ammo ?? 0, reload: this.own?.reload ?? 0, pylons: this.own?.pylons ?? [],
      shield: this.alive && ((this.planes.get(this.myId)?.flags ?? 0) & PF_PROTECTED) !== 0,
      oobLeft: outside ? Math.max(0, OOB_LIMIT - this.oob) : -1,
      respawnIn: this.alive || m?.phase === 'ended' ? 0 : (this.respawnAt - performance.now()) / 1000,
      missileWarn, damage: hurt, stall: this.alive && speed < def.minSpeed * 1.15 && !this.onWheels(),
      pullUp: this.alive && this.pos.y - ground < 150 && this.pred.vel.y < -15,
      scoreLine, timer, note, gw: m?.gw ? { s: m.gw.s, open: m.gw.open, mine: me?.[2] ?? -1 } : null,
      xmas: xm && m?.mode === 'xmas' && m.phase === 'playing' ? { hp: xm.max > 0 ? xm.hp / xm.max : 0, prog: xm.len > 0 ? xm.d / xm.len : 0, toGo: Math.max(0, xm.len - xm.d), wave: xm.w, waves: xm.waves, left: xm.left } : null,
      missiles: this.own?.missiles ?? 0, bombs: this.own?.bombs ?? 0, bombMax: def.bombs, bombRegen: this.own?.bombRegen ?? 0,
      flares: this.own?.flares ?? 0, flareCd: this.own?.flareCd ?? 0, flareKey: keyName(activeKeys(g.settings).flare),
      boost: def.boost ? this.own?.boost ?? 0 : -1, boostCd: this.own?.boostCd ?? 0, boostKey: keyName(activeKeys(g.settings).boost),
      ability: def.spirit ? ((cd: number, off: boolean) => ({ label: 'SPIRIT', ready: !off && cd <= 0, text: off ? 'OFF IN FFA' : cd > 0 ? `${Math.ceil(cd)} s` : `READY [${keyName(activeKeys(g.settings).boost)}]` }))((this.own?.boostCd ?? 0) * def.spirit.cd, m?.mode === 'ffa')
        : def.bombCoins ? { label: 'THIEF', ready: false, text: `BOMBS +${Math.round((def.bombCoins - 1) * 100)}%` } : null,
      supplyLine: supply.line, supplyFrac: supply.frac, supplyOn: supply.on,
      spec, specKeys: spec ? `${keyFlight(g.settings.control) ? `${keyName(activeKeys(g.settings).turnLeft)} / ${keyName(activeKeys(g.settings).turnRight)}` : 'Click / right-click, or ← / →'}: next or previous pilot${m?.mode === 'tdm' ? '  ·  your team only' : ''}` : '',
      target: this.targetLine, help: this.alive ? this.helpLine() : '', coins: practice ? -1 : this.earned, streak: this.alive ? this.streak : 0,
    }, dt);
    g.hud.setHint(g.input.enabled && g.input.wantLock && !g.input.locked ? 'Click to take control of your aircraft' : '');

    const ended = m?.phase === 'ended';
    const show = ended || (g.input.enabled && g.input.act('scoreboard'));
    const balance = profile()?.coins ?? 0, xp = profile()?.stats?.xp ?? -1;
    if (balance !== this.balance || xp !== this.xpSeen) { this.balance = balance; this.xpSeen = xp; this.rosterDirty = true; }
    g.hud.setRank(g.settings.rankBar && !this.training ? xp : -1);
    if (show !== this.boardShown || (show && this.rosterDirty)) {
      const footer = practice ? 'Practice Mode · coins are only earned in online matches'
        : `Coins earned this match: +${this.earned}   ·   Balance: ${balance}`;
      g.hud.scoreboard(show, this.rows, m, this.myId, ended ? this.resultTitle() : '', footer, ended && !practice && xp >= 0 ? { from: Math.min(this.xpStart, xp), to: xp } : null);
      this.boardShown = show;
      this.rosterDirty = false;
    }
    this.updateVote(serverNow);
    g.sfx.setEngine(this.alive, this.pred.throttle, speed);
  }
}
