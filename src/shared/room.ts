/**
 * Authoritative match simulation for one room. It has no network or DOM dependencies:
 * the Node server drives it over WebSockets and Practice Mode runs the same class in the browser.
 */
import { Euler, Quaternion, Vector3 } from 'three';
import { AIRCRAFT, PLANES, SHIPS, GUN_LOCK_CONE, GUN_LOCK_TIME, GUN_LOCK_TRACK, GUN_LOCK_TRACK_CONE, aircraftDef, boostedDef, flaresOf, gunLockRange, upgradedDef, type AircraftDef } from './aircraft.ts';
import { GEAR_HEIGHT, createFlightState, runwayRoll, steerToward, stepFlight, type FlightInput } from './flight.ts';
import {
  AIRFIELDS, BATTLE_MAPS, GROUND_TARGETS, HARD_LIMIT, MAP, MAP_CEILING, MAP_HALF, OOB_LIMIT, SITES, SITE_VALUE, TARGET_KINDS, battleMap, spawnPoints, terrainHeight, useMap,
  type GroundTarget, type SpawnPoint,
} from './map.ts';
import { clamp, hashString, mulberry32, segSphere } from './math.ts';
import {
  BTN_ASSIST, BTN_BOMB, BTN_BOOST, BTN_BRAKE, BTN_FIRE, BTN_FLARE, BTN_MISSILE, BTN_RELOAD, NO_TARGET, PF_BOOST, PF_BRAKE, PF_FIRING, PF_PROTECTED, RF_DRONE, RF_OFFLINE, RF_VIP,
  SUPPLY_ACTIVE, SUPPLY_COMBAT, SUPPLY_FAST, SUPPLY_FULL, SUPPLY_HIGH, SUPPLY_NONE,
  decodeInput, encodeBody, encodeSnapshot,
  type GameEvent, type GameMode, type InputPacket, type MatchInfo, type VoteStage, type MissileSnap, type Phase, type PlaneSnap,
  type RewardReason, type RoomInfo, type RosterRow, type Weapon,
} from './protocol.ts';
import * as W from './weapons.ts';
import * as S from './supply.ts';
import * as N from './ship.ts';
import { PARTY_TILT } from './social.ts';
import { BOT_FILL, BOT_FILL_GW, BOT_NAMES, ROLE_DEFEND, ROLE_ESCORT, ROLE_HUNT, ROLE_RAID, ROLE_STRIKE, botAircraft, botThink, newBot, type BotState, type BotWorld } from './bots.ts';
import { WAVE_AT, XMAS, xmasOpen, pathAt, raidDelay, raiderSlots, santaHp, santaPath, santaSeconds, waveFor, type SantaPath } from './xmas.ts';
import { SHOP_SKINS, equippedSkin, type SkinState } from './skins.ts';

export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;
export const TICK_MS = 1000 / TICK_RATE;
/** A snapshot is broadcast every this many ticks (15 Hz). */
export const SNAP_EVERY = 2;
export const MAX_PLAYERS = 12;
export const MATCH_MS = 8 * 60_000;
/** The results screen is a vote in two halves: first the next game mode, then a map that suits it. */
export const VOTE_STAGE_MS = 10_000;
export const RESULTS_MS = 2 * VOTE_STAGE_MS;
/** Every mode a round can be voted into, in the order offered. Seasonal ones are offered only while their event runs. */
export const VOTE_MODES: readonly GameMode[] = ['tdm', 'ffa', 'gw', 'xmas'];
/** The maps a mode can be played on. */
export const modeMaps = (mode: GameMode): number[] => (mode === 'xmas' ? [XMAS.map] : Array.from({ length: BATTLE_MAPS }, (_, i) => i));
export const SCORE_LIMIT: Record<GameMode, number> = { ffa: 15, tdm: 30, gw: 0, practice: 0, xmas: 0 };
/** A dropped player keeps their slot and score this long so they can reconnect. */
export const RECONNECT_MS = 30_000;

const HISTORY = 16;
/**
 * Gun Lock Assist, as the room allows it: a lock steers for eight seconds and rests four on the client; the room
 * gives each a little room for latency, and the same for distance (two aircraft closing fast, a quarter second apart).
 */
export const GUN_LOCK_HOLD_MS = 8750, GUN_LOCK_REST_MS = 3250, GUN_LOCK_SLACK = 120;
/**
 * The room keeps its own account of who has been in whose sights: an enemy must have stayed in the acquisition cone
 * and range for the five seconds (less the room's sampling and the journey of the message) before a lock on it is
 * allowed. The angles get a margin, because a client sees its own nose a moment ahead and the enemy a moment behind.
 */
export const GUN_LOCK_ACQ_MS = GUN_LOCK_TIME * 1000 - 600, GUN_LOCK_CONE_SLACK = 0.1;
const FWD = new Vector3(0, 0, -1);
const UP = new Vector3(0, 1, 0);
const va = new Vector3(), vb = new Vector3(), vf = new Vector3(), qa = new Quaternion(), ea = new Euler(0, 0, 0, 'YXZ');
const slot = { x: 0, z: 0 };
/** An angle brought into -π..π. */
const relTurn = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
/** Where along a segment it enters the hull of ship `t` (grown by `pad` metres), or -1; and how far a point is from that hull. */
const segShip = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, t: Player, pad = 0): number =>
  N.segShip(x0, y0, z0, x1, y1, z1, t.state.pos.x, t.state.pos.z, N.headingOf(t.state.quat), t.def.ship as NonNullable<AircraftDef['ship']>, pad);
const shipDist = (x: number, y: number, z: number, t: Player): number =>
  N.shipDist(x, y, z, t.state.pos.x, t.state.pos.z, N.headingOf(t.state.quat), t.def.ship as NonNullable<AircraftDef['ship']>);
/** Below this height over the ground an aircraft is checked against what stands there. */
const CRASH_CHECK_ALT = 60;
/** How tall a ground target stands, for an aircraft that flies into it. */
const TALL = new Set(['tower', 'radar']), LOW = new Set(['tank', 'truck', 'tent', 'aa']);
const targetHeight = (type: string): number => (TALL.has(type) ? 16 : LOW.has(type) ? 4 : type === 'ship' ? 12 : 9);
/** The hull of the heaviest aircraft of each class: what a crash's weight is measured against. */
const CLASS_HULL = new Map<string, number>();
for (const a of PLANES) CLASS_HULL.set(a.cls, Math.max(CLASS_HULL.get(a.cls) ?? 0, a.hp));
/** What the AI wingmen of the Christmas event fly (indices into AIRCRAFT). */
/** The aircraft given for the secret above. */
export const SECRET_AIRCRAFT = 'grinch';
const ESCORT_AIRCRAFT = [0, 3, 13, 1, 14, 4];

export interface RoomOptions {
  code: string; name: string; mode: GameMode; isPublic: boolean; drones?: number;
  /** Practice only: anti-aircraft guns hold their fire (the tutorial stages its own threats). */
  calm?: boolean;
  /** Top the room up with AI pilots while few people are in it. */
  bots?: boolean;
  /** Which battle map (index into MAP_INFO); the original map when omitted. */
  map?: number;
  /** Whether seasonal modes may be voted for right now (the event's own calendar when omitted). */
  seasonal?: () => boolean;
  /** Called as each round begins, with the mode and map it is played on. */
  onRound?: (mode: GameMode, map: number) => void;
  /** Called when a player earns coins or a career statistic. Never called in Practice Mode. */
  /** `n` is 1 for a full kill on a real pilot, and the run length for a streak. */
  onReward?: (playerId: number, coins: number, why: RewardReason, n?: number) => void;
  /** Called when a pilot has earned an event aircraft (its key in AIRCRAFT). The caller decides whether it is new to them. */
  onUnlock?: (playerId: number, aircraft: string) => void;
}
export type SendFn = (playerId: number, msg: string | Uint8Array) => void;

interface Bullet { owner: number; team: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; ttl: number; dmg: number; lag: number; seek: number; /** Damage multiplier against ground targets. */ gnd: number; /** Fired by a ship's anti-aircraft battery. */ flak?: boolean }
interface Bomb { id: number; owner: number; team: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; /** Blast radius multiplier. */ blast: number; /** A shell from a naval cannon: its damage. */ shell?: number }
interface TargetState { hp: number; alive: boolean; respawnAt: number; cd: number }
interface Missile { id: number; owner: number; team: number; target: number; pos: Vector3; dir: Vector3; speed: number; ttl: number; age: number; decoy: number }
interface Flare { id: number; owner: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; ttl: number }

export class Player {
  id: number; name: string; drone: boolean;
  team = -1; aircraft = 0; nextAircraft = 0;
  /** Paint scheme flown this life (cosmetic), and the owner's equipped scheme per aircraft key. */
  skin = 0; skins: SkinState | null = null;
  /** Index into RANKS, for display only (-1 = none: AI pilots and drones). */
  rank = -1;
  /** Title and flight trail worn (packWorn): shown to others, never read by the simulation. */
  worn = 0;
  /** AI pilot state for online bots (null for people and for practice drones). */
  bot: BotState | null = null;
  connected = true; token = ''; leftAt = 0; ping = 0;
  state = createFlightState();
  input: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 0.8, brake: false };
  buttons = 0; queue: InputPacket[] = []; lastSeq = 0; starve = 0; credit = 2;
  /** How far in the past this player sees everyone else, ms. */
  lag = 0;
  alive = false; hp = 0; respawnAt = 0; protectUntil = 0;
  ammo = 0; reloadLeft = 0; gunCd = 0; gunIdx = 0; pylons: number[] = []; firing = false;
  kills = 0; deaths = 0; assists = 0; score = 0;
  /** Kills in a row this life (only kills that are worth full value count). */
  streak = 0;
  dmgBy = new Map<number, { dmg: number; t: number }>(); lastHitBy = -1; lastHitAt = -1e9;
  oob = 0; lockId = -1; lockTime = 0;
  /** Gun Lock Assist: the enemy this pilot's client says it is steering on (checked here), until when, and when the next may start. */
  gunLockId = -1; gunLockEnds = 0; gunLockRest = 0;
  /** Enemies now in this pilot's gun sights (cone and bought range), with the time each came into them. */
  gunSeen = new Map<number, number>();
  hist = new Float32Array(HISTORY * 3); histTick = new Int32Array(HISTORY).fill(-1);
  waypoint = new Vector3(); waypointUntil = 0;
  /** Stats in use this life: the aircraft's base stats plus the owner's upgrades. */
  def: AircraftDef = aircraftDef(0);
  /** Upgrade levels per aircraft key (owned by the server's profile store). */
  upgrades: Record<string, number[]> | null = null;
  missiles = 0; bombs = 0; bombRegen = 0; bombCd = 0; wantTarget = NO_TARGET;
  flares = 0; flareCd = 0;
  /** Afterburner: seconds of burn left, then seconds of cool-down left. */
  boost = 0; boostCd = 0;
  /** Airfield resupply: state code shown to the pilot, loading timer, fractional rounds, and when the pilot was last hit or last used a weapon. */
  /** Ground targets destroyed by this pilot's bombs in the current bombing run, and when the last one fell. */
  run = 0; runAt = -1e9;
  /** Practice drones only: flies its route and never shoots (a target for the tutorial). */
  passive = false;
  /** Christmas event: the sleigh being escorted, or one of the raiders after it (taken off the roster at `goneAt` once shot down). */
  santa = false; raider = false; goneAt = 0;
  supply = SUPPLY_NONE; supT = 0; ammoAcc = 0; hurtAt = -1e9; shotAt = -1e9; landed = false;
  /** Ticks with real control input this match. Used to keep idle players from earning or being farmed. */
  activeTicks = 0;
  /** Party number (0 = flying alone) and squadron tag. */
  group = 0; tag = '';
  killsOn = new Map<number, number>(); needTargets = true;
  /** Warships: where the weapons point (heading and elevation, radians) and seconds until the next missile may leave. */
  aimYaw = 0; aimPitch = 0; launchCd = 0;
  /** An AI-crewed warship (never a person, and not one of the AI pilots), and what its helm is doing. */
  fleet = false;
  nav = { wx: 0, wz: 0, until: 0, still: 0, astern: 0, missileAt: 0, shellAt: 0, ex: 0, ey: 0, errAt: 0 };

  constructor(id: number, name: string, drone: boolean) {
    this.id = id; this.name = name; this.drone = drone;
  }
}

export class GameRoom {
  readonly code: string; readonly name: string; readonly isPublic: boolean;
  /** The mode being played; the vote on the results screen may change it for the next round. */
  mode: GameMode;
  readonly players = new Map<number, Player>();
  /** Room clock in ms; advances exactly one tick at a time. */
  time = 0; tickN = 0;
  phase: Phase = 'warmup'; endsAt = 0; teamScores: [number, number] = [0, 0]; winner = -1;
  private send: SendFn;
  private bullets: Bullet[] = [];
  private missiles: Missile[] = [];
  private events: GameEvent[] = [];
  private hits = new Map<number, Extract<GameEvent, { k: 'hit' }>>();
  private rosterDirty = true; private matchDirty = true; private rosterAt = -1e9;
  private missileId = 0; private bombId = 0; private flareId = 0;
  private flares: Flare[] = [];
  private bombs: Bomb[] = [];
  private targets: TargetState[] = [];
  private targetHits = new Set<number>();
  /** Per military site: targets still standing, gun cooldown, and who has destroyed how many since it was last whole. */
  private sites: { alive: number; cd: number; contrib: Map<number, number> }[] = [];
  /** The battle map this room is on; a rotating room moves on after each match. */
  map: number;
  /** Results-screen votes of the current stage, by player id: a mode, then a map. */
  private votes = new Map<number, GameMode | number>();
  private voteStage: VoteStage = 'mode';
  private voteModes: GameMode[] = []; private voteMaps: number[] = [];
  private voteMode: GameMode | null = null; private stageEnds = 0;
  private seasonal: () => boolean;
  private onRound: RoomOptions['onRound'];
  /** Ground War: the site each side must keep standing, and the value of everything each side holds. */
  private hq: [number, number] = [-1, -1];
  private worth: [number, number] = [1, 1];
  private aim = new Vector3();
  private startedAt = 0;
  private onReward: RoomOptions['onReward'];
  private rng: () => number;
  /** Whether AI pilots fill this room (the event brings its own), and the view of the room they fly by. */
  private wantBots: boolean;
  get bots(): boolean { return this.wantBots && !this.event; }
  private botWorld: BotWorld | null = null;
  private botSeq = 0;
  private calm: boolean;
  /** Christmas event: the sleigh, its route, metres flown, raids sent so far, raiders still to arrive, and the escort size the match was scaled for. */
  private santa: Player | null = null;
  private path: SantaPath | null = null;
  santaDist = 0; wave = 0;
  private raidQueue: { aircraft: number; skill: number; raid: boolean }[] = [];
  private raidLeft = 0; private raiderSeq = 0; private escortSize = 1;
  private onUnlock: RoomOptions['onUnlock'];

  constructor(opts: RoomOptions, send: SendFn) {
    this.code = opts.code; this.name = opts.name; this.mode = opts.mode; this.isPublic = opts.isPublic;
    this.send = send;
    this.onReward = opts.onReward; this.onUnlock = opts.onUnlock;
    const event = opts.mode === 'xmas';
    this.map = event ? XMAS.map : battleMap(opts.map);
    this.seasonal = opts.seasonal ?? (() => xmasOpen());
    this.onRound = opts.onRound;
    this.loadMap();
    if (event) this.path = santaPath(terrainHeight);
    this.wantBots = opts.bots === true && opts.mode !== 'practice';
    this.rng = mulberry32(hashString(opts.code) || 1);
    this.calm = opts.calm === true && opts.mode === 'practice';
    if (opts.mode === 'practice') {
      this.phase = 'playing';
      for (let i = 0; i < (opts.drones ?? 5); i++) this.addPlayer(`Drone ${i + 1}`, PLANES[i % PLANES.length].id, true);
      // Somewhere to try bombs, missiles and shells on a ship: an AI destroyer off the far shore.
      if ((opts.drones ?? 5) > 0 && !this.calm && MAP.naval.length > 1) this.addFleet('Target Ship', 1);
    }
  }

  /** Two sides (Team Deathmatch and Ground War) rather than everyone for themselves. */
  get teams(): boolean { return this.mode === 'tdm' || this.mode === 'gw'; }
  /** The Christmas event: one side of people and their wingmen, one of raiders, and nobody changes sides. */
  get event(): boolean { return this.mode === 'xmas'; }
  /** Christmas event: how much of the journey is done, 0 to 1. */
  get journey(): number { return this.path ? clamp(this.santaDist / this.path.length, 0, 1) : 0; }
  /** Most people a room of this mode holds. */
  get capacity(): number { return this.event ? XMAS.maxPlayers : MAX_PLAYERS; }

  /** Makes this room's map the current one and sets up its targets afresh. */
  private loadMap(): void {
    useMap(this.map);
    this.targets = GROUND_TARGETS.map((g) => ({ hp: TARGET_KINDS[g.type].hp, alive: true, respawnAt: 0, cd: 0 }));
    this.sites = SITES.map((s) => ({ alive: s.targets.length, cd: 0, contrib: new Map<number, number>() }));
    this.targetHits.clear();
    for (const side of [0, 1]) {
      const own = SITES.filter((s) => s.side === side);
      this.hq[side] = (own.find((s) => s.kind === 'hq') ?? own.find((s) => s.kind === 'airbase'))?.id ?? -1;
      this.worth[side] = own.reduce((n, s) => n + SITE_VALUE[s.kind], 0) || 1;
    }
  }

  // ---- maps and Ground War ------------------------------------------------------------------

  /** Who owns a site or target in this mode: a side in Ground War, the home bases in Team Deathmatch. */
  private owner(g: { team: number; side: number }): number { return this.mode === 'gw' ? g.side : g.team; }

  /** A side's remaining military strength, 0 to 100: every site counts for its value, in proportion to what still stands. */
  strength(side: number): number {
    let v = 0;
    for (const s of SITES) if (s.side === side) v += (SITE_VALUE[s.kind] * this.sites[s.id].alive) / Math.max(1, s.targets.length);
    return Math.round((100 * v) / this.worth[side]);
  }

  /** A headquarters cannot be touched until the rest of its side has been worn down. */
  hqOpen(side: number): boolean { return this.strength(side) <= W.GW_HQ_OPEN_AT; }

  /**
   * One vote on the results screen: for a mode in the first half, for a map in the second. Only people
   * vote, only for what is on offer in the stage they name, and a later vote replaces an earlier one.
   */
  vote(id: number, stage: unknown, choice: unknown): void {
    const p = this.players.get(id);
    if (!p || p.drone || !p.connected || this.phase !== 'ended' || stage !== this.voteStage) return;
    const opts: readonly (GameMode | number)[] = this.voteStage === 'mode' ? this.voteModes : this.voteMaps;
    if (!opts.includes(choice as GameMode | number)) return;
    this.votes.set(id, choice as GameMode | number);
    this.matchDirty = true;
  }

  /** Votes so far for each option of the current stage, in the order offered. */
  private tally(): number[] {
    const opts: readonly (GameMode | number)[] = this.voteStage === 'mode' ? this.voteModes : this.voteMaps;
    const n = opts.map(() => 0);
    for (const [pid, v] of this.votes) { const i = opts.indexOf(v); if (i >= 0 && this.players.get(pid)?.connected) n[i]++; }
    return n;
  }

  /** The option with the most votes; a tie for first place, or no votes at all, is settled by chance among those tied. */
  private pick<T>(opts: readonly T[], n: number[]): T {
    const most = Math.max(...n), tied = opts.filter((_, i) => n[i] === most);
    return tied[Math.floor(this.rng() * tied.length) % tied.length];
  }

  /** A seasonal mode is on offer only while its event runs, and only to a lobby it has room for. */
  private offered(mode: GameMode): boolean {
    return mode !== 'xmas' || (this.seasonal() && this.humanCount(true) <= XMAS.maxPlayers);
  }

  /** The results screen opens the vote: ten seconds for the mode, then ten for one of its maps. */
  private openVote(): void {
    this.votes.clear();
    this.voteStage = 'mode'; this.voteMode = null; this.voteMaps = [];
    this.voteModes = VOTE_MODES.filter((m) => this.offered(m));
    this.stageEnds = this.time + VOTE_STAGE_MS;
  }

  /** Runs the vote, and at its end takes the whole lobby into the winning mode on the winning map. */
  private updateVote(): void {
    if (this.voteStage === 'mode' && this.time >= this.stageEnds) {
      // A lobby that has grown past what the seasonal mode holds since the vote opened cannot be taken there.
      const still = this.voteModes.map((m) => this.offered(m)), n = this.tally().map((v, i) => (still[i] ? v : -1));
      this.voteMode = this.pick(this.voteModes, n);
      this.voteStage = 'map'; this.voteMaps = modeMaps(this.voteMode);
      this.votes.clear();
      this.stageEnds = this.endsAt;
      this.matchDirty = true;
    }
    if (this.time < this.endsAt) return;
    const mode = this.voteMode ?? this.mode;
    this.setup(mode, this.pick(this.voteMaps.length ? this.voteMaps : modeMaps(mode), this.tally()));
    this.votes.clear();
    const people = this.humanCount();
    if (this.event) { if (people > 0) this.startMatch(); else this.stopEvent(); return; }
    this.syncBots(); this.syncFleet();
    if (people > 0 && people + this.botCount() >= 2) this.startMatch();
    else { this.phase = 'warmup'; this.matchDirty = true; }
  }

  /**
   * Makes the room over for another mode and map without anybody leaving it: the AI of the old mode
   * goes (the new one brings its own), the map is loaded, and everybody is put on a side that the
   * new mode has. Scores are reset by the match that follows; what was earned is already in profiles.
   */
  private setup(mode: GameMode, map: number): void {
    const was = this.mode, moved = map !== this.map;
    if (mode !== was) {
      for (const p of [...this.players.values()]) if (p.drone) this.players.delete(p.id);
      this.santa = null; this.raidQueue.length = 0; this.raidLeft = 0; this.santaDist = 0; this.wave = 0;
      this.mode = mode;
    }
    if (moved || mode !== was) {
      this.map = map;
      this.loadMap();
      this.path = this.event ? santaPath(terrainHeight) : null;
      this.bullets.length = 0; this.missiles.length = 0; this.bombs.length = 0; this.flares.length = 0;
      for (const p of this.players.values()) {
        p.alive = false; p.respawnAt = this.time + 1500; p.needTargets = true;
        if (p.bot) { p.bot = newBot(this.rng); this.assignRole(p); }
      }
    }
    if (mode !== was) {
      // Sides: two team modes keep them (the match start evens them out); otherwise everybody is dealt in afresh, parties together.
      const people = [...this.players.values()];
      if (!(this.teams && (was === 'tdm' || was === 'gw'))) {
        for (const p of people) p.team = -1;
        for (const p of people) p.team = this.teams ? this.partyTeam(p.group) : this.event ? 0 : -1;
      }
    }
    this.rosterDirty = this.matchDirty = true;
  }

  /**
   * The enemy site an attacking side should be working on: the headquarters as soon as it can be
   * hit, otherwise the most valuable site still standing, finishing what has been started first.
   */
  private objective(team: number): number {
    if (this.mode !== 'gw' || team < 0) return -1;
    const foe = 1 - team;
    if (this.hqOpen(foe) && this.hq[foe] >= 0 && this.sites[this.hq[foe]].alive > 0) return this.hq[foe];
    let best = -1, bestScore = -1;
    for (const s of SITES) {
      const left = this.sites[s.id].alive;
      if (s.side !== foe || left === 0 || s.id === this.hq[foe]) continue;
      const score = SITE_VALUE[s.kind] * (left < s.targets.length ? 2 : 1) - Math.abs(s.x) / 2000;
      if (score > bestScore) { bestScore = score; best = s.id; }
    }
    return best;
  }

  /** The site a defending side should cover: the one with an enemy closest to it, else its headquarters. */
  private guardPost(team: number): number {
    if (this.mode !== 'gw' || team < 0) return -1;
    let best = this.hq[team], bd = 2600;
    for (const s of SITES) {
      if (s.side !== team || this.sites[s.id].alive === 0) continue;
      for (const o of this.players.values()) {
        if (!o.alive || o.team === team) continue;
        const d = Math.hypot(o.state.pos.x - s.x, o.state.pos.z - s.z);
        if (d < bd) { bd = d; best = s.id; }
      }
    }
    return best;
  }

  /** Gives an AI pilot its Ground War orders: strike aircraft attack sites, and the fighters split between defence and hunting. */
  private assignRole(p: Player): void {
    if (!p.bot) return;
    if (this.mode !== 'gw') { p.bot.role = 0; return; }
    const cls = aircraftDef(p.aircraft).cls;
    if (cls === 'bomber' || cls === 'attack') { p.bot.role = ROLE_STRIKE; p.bot.bomber = true; return; }
    let defend = 0, hunt = 0;
    for (const o of this.players.values()) if (o !== p && o.bot && o.team === p.team) { if (o.bot.role === ROLE_DEFEND) defend++; else if (o.bot.role === ROLE_HUNT) hunt++; }
    p.bot.role = defend <= hunt ? ROLE_DEFEND : ROLE_HUNT;
    p.bot.bomber = false;
  }

  // ---- membership -------------------------------------------------------------------------

  humanCount(includeOffline = false): number {
    let n = 0;
    for (const p of this.players.values()) if (!p.drone && (p.connected || includeOffline)) n++;
    return n;
  }

  /** `group` marks a party: its members are put on the same side while that leaves the sides close enough. */
  addPlayer(name: string, aircraft: number, drone = false, group = 0): Player | null {
    useMap(this.map);
    if (!drone && this.humanCount(true) >= this.capacity) return null;
    let id = 0;
    while (this.players.has(id)) id++;
    if (id >= NO_TARGET) return null;
    const p = new Player(id, name, drone);
    p.aircraft = p.nextAircraft = aircraftDef(aircraft).id;
    p.group = group;
    p.team = this.teams ? this.partyTeam(group) : this.event ? 0 : this.mode === 'practice' ? (drone ? 1 : 0) : -1;
    p.respawnAt = this.time + (drone ? 800 + id * 500 : 300);
    this.players.set(id, p);
    this.rosterDirty = this.matchDirty = true;
    return p;
  }

  removePlayer(id: number): void {
    if (this.players.delete(id)) this.rosterDirty = true;
  }

  /** Connection dropped: park the slot (score kept) so the player can resume. */
  disconnect(id: number): void {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = false; p.leftAt = this.time; p.queue.length = 0; p.alive = false;
    this.rosterDirty = true;
    // On the results screen their vote goes with them, and the counts everybody sees must say so.
    if (this.phase === 'ended') this.matchDirty = true;
  }

  reconnect(id: number): Player | null {
    useMap(this.map);
    const p = this.players.get(id);
    if (!p || p.connected) return null;
    p.connected = true; p.starve = 0; p.needTargets = true;
    p.respawnAt = Math.max(p.respawnAt, this.time + 1000);
    this.rosterDirty = this.matchDirty = true;
    return p;
  }

  setAircraft(id: number, aircraft: number): void {
    const p = this.players.get(id);
    if (p) p.nextAircraft = aircraftDef(aircraft).id;
  }

  /** Owned and equipped paint schemes per aircraft key (server-owned, like upgrades); used from the next spawn. */
  setSkins(id: number, skins: SkinState | null): void {
    const p = this.players.get(id);
    if (p) p.skins = skins;
  }

  /** The pilot's rank (an index into RANKS), shown to spectators and nowhere else in the simulation. */
  /** The squadron tag shown beside a pilot's name (empty for none). */
  setTag(id: number, tag: string): void {
    const p = this.players.get(id);
    if (!p || p.drone || p.tag === tag) return;
    p.tag = tag.slice(0, 4);
    this.rosterDirty = true;
  }

  setWorn(id: number, worn: number): void {
    const p = this.players.get(id);
    if (!p || p.drone || p.worn === worn) return;
    p.worn = clamp(Math.round(worn), 0, 1023);
    this.rosterDirty = true;
  }

  setRank(id: number, rank: number): void {
    const p = this.players.get(id);
    if (!p || p.drone || p.rank === rank) return;
    p.rank = clamp(Math.round(rank), -1, 50);
    this.rosterDirty = true;
  }

  /**
   * A client reports the gun lock it has taken (or -1 when it lets go). The lock only steers that client's own
   * aircraft, but how far away it may be held is bought, so the room checks every one against the aircraft's
   * upgrades as they stood at spawn, and against the lock's own time limits, and tells the client to let go if not.
   */
  setGunLock(id: number, target: number): void {
    const p = this.players.get(id);
    if (!p) return;
    if (p.gunLockId >= 0) p.gunLockRest = this.time + GUN_LOCK_REST_MS;
    p.gunLockId = -1;
    if (!Number.isInteger(target) || target < 0) return;
    useMap(this.map);
    // In the sights long enough, by the room's own watch: a client cannot shorten the five seconds.
    const since = p.gunSeen.get(target);
    if (this.time < p.gunLockRest || since === undefined || this.time - since < GUN_LOCK_ACQ_MS || !this.gunLockOk(p, target)) { this.send(p.id, JSON.stringify({ t: 'gunlock', id: -1 })); return; }
    p.gunLockId = target; p.gunLockEnds = this.time + GUN_LOCK_HOLD_MS;
  }

  /** A lock may stand: a living, unprotected enemy inside the tracking cone and range, with no ground in between. */
  private gunLockOk(p: Player, target: number): boolean {
    const t = this.players.get(target);
    return !!t && this.inSights(p, t, gunLockRange(p.def) * GUN_LOCK_TRACK, GUN_LOCK_TRACK_CONE) && this.gunLockClear(p, t);
  }

  private inSights(p: Player, t: Player, range: number, cone: number): boolean {
    if (!p.alive || !t.alive || !this.isEnemy(p, t) || this.time < t.protectUntil) return false;
    const a = p.state.pos, b = t.state.pos, q = p.state.quat, dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, dist = Math.hypot(dx, dy, dz);
    if (dist > range + GUN_LOCK_SLACK) return false;
    // The nose: -z turned by the aircraft's attitude.
    const fx = -2 * (q.x * q.z + q.w * q.y), fy = 2 * (q.w * q.x - q.y * q.z), fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
    return Math.acos(Math.max(-1, Math.min(1, (dx * fx + dy * fy + dz * fz) / Math.max(dist, 1)))) <= cone + GUN_LOCK_CONE_SLACK;
  }

  /** No ground clearly in the straight line between two aircraft (a sample every 200 m or so; a ridge must stand 15 m proud). */
  private gunLockClear(p: Player, t: Player): boolean {
    const a = p.state.pos, b = t.state.pos;
    if (Math.min(a.y, b.y) > 1100) return true;
    const n = Math.min(16, Math.max(6, Math.ceil(a.distanceTo(b) / 200)));
    for (let k = 1; k <= n; k++) {
      const f = k / (n + 1), y = a.y + (b.y - a.y) * f;
      if (y < 1100 && y + 15 < terrainHeight(a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f)) return false;
    }
    return true;
  }

  /**
   * The aim-assist box would be on `t` for `p`: the test the client draws it by (`aimBoxInRange`), with latency allowance.
   * `range` is the Gun Lock Range this aircraft has bought, which is as far as the box reaches.
   */
  private inAimBox(p: Player, t: Player, range: number): boolean {
    const s = p.state, o = t.state, x = o.pos.x - s.pos.x, y = o.pos.y - s.pos.y, z = o.pos.z - s.pos.z;
    const vx = o.vel.x - s.vel.x, vy = o.vel.y - s.vel.y, vz = o.vel.z - s.vel.z, tof = W.leadTime(x, y, z, vx, vy, vz, W.BULLET_SPEED);
    return tof > 0 && W.aimBoxInRange(Math.hypot(x + vx * tof, y + vy * tof, z + vz * tof) - GUN_LOCK_SLACK, Math.hypot(x, y, z), range + GUN_LOCK_SLACK);
  }

  /** Five times a second: which enemies are in this pilot's acquisition cone and range, under the aim-assist box, and since when. */
  private gunSights(p: Player): void {
    const seen = p.gunSeen, range = gunLockRange(p.def), assist = (p.buttons & BTN_ASSIST) !== 0;
    for (const id of seen.keys()) if (!this.players.has(id)) seen.delete(id);
    for (const t of this.players.values()) {
      if (t === p) continue;
      // The count belongs to the aim-assist box: aim assist on, and the enemy within the range the box reaches for this aircraft.
      if (!assist || !this.inSights(p, t, range, GUN_LOCK_CONE) || !this.inAimBox(p, t, range)) seen.delete(t.id);
      else if (!seen.has(t.id)) seen.set(t.id, this.time);
    }
  }

  /** Upgrade levels per aircraft key; they take effect at the player's next spawn. */
  setUpgrades(id: number, upgrades: Record<string, number[]> | null): void {
    const p = this.players.get(id);
    if (p) p.upgrades = upgrades;
  }

  // ---- training aids (Practice Mode only; the tutorial stages its lessons with these) -------------

  /** Puts an aircraft at a point, flying level on `heading` (radians, 0 = north, positive = towards the west) at `speed`. */
  drillPlace(id: number, x: number, y: number, z: number, heading: number, speed: number): void {
    const p = this.players.get(id);
    if (!p || this.mode !== 'practice') return;
    const s = p.state;
    s.pos.set(x, y, z);
    s.quat.setFromAxisAngle(UP, heading);
    s.vel.set(-Math.sin(heading), 0, -Math.cos(heading)).multiplyScalar(speed);
    s.ang.set(0, 0, 0);
    p.histTick.fill(-1);
    p.lockId = -1; p.lockTime = 0; p.oob = 0;
  }

  /** Adds a practice drone that appears at once; a passive one flies towards (wx, wy, wz) and never fires. */
  drillDrone(name: string, aircraft: number, passive: boolean, wx = 0, wy = 1200, wz = 0): Player | null {
    if (this.mode !== 'practice') return null;
    const p = this.addPlayer(name, aircraft, true);
    if (!p) return null;
    p.passive = passive;
    p.waypoint.set(wx, wy, wz); p.waypointUntil = passive ? 1e12 : 0;
    p.respawnAt = this.time;
    this.spawn(p);
    p.protectUntil = 0;
    return p;
  }

  /** Removes every drone and everything in flight, and rebuilds the ground targets. */
  /** Practice only: puts a player straight into another aircraft or ship, as if just launched (the Naval Training lesson). */
  drillVehicle(id: number, aircraft: number): void {
    const p = this.players.get(id);
    if (!p || this.mode !== 'practice') return;
    p.nextAircraft = aircraftDef(aircraft).id;
    this.spawn(p);
  }

  drillClear(): void {
    if (this.mode !== 'practice') return;
    for (const p of [...this.players.values()]) if (p.drone) this.removePlayer(p.id);
    this.missiles.length = 0; this.bombs.length = 0; this.bullets.length = 0; this.flares.length = 0;
    for (let i = 0; i < this.targets.length; i++) {
      const st = this.targets[i];
      if (!st.alive) this.events.push({ k: 'tup', id: i });
      st.alive = true; st.hp = TARGET_KINDS[GROUND_TARGETS[i].type].hp; st.respawnAt = 0;
    }
    this.sites.forEach((ss, i) => { ss.alive = SITES[i].targets.length; ss.contrib.clear(); });
  }

  /** Launches an unowned missile from `back` metres behind an aircraft, homing on it. */
  drillMissile(targetId: number, back: number): void {
    const t = this.players.get(targetId);
    if (!t || !t.alive || this.mode !== 'practice') return;
    const dir = new Vector3(0, 0, -1).applyQuaternion(t.state.quat);
    this.missileId = (this.missileId % 65000) + 1;
    this.missiles.push({
      id: this.missileId, owner: -1, team: -1, target: t.id, pos: t.state.pos.clone().addScaledVector(dir, -back), dir,
      speed: W.MISSILE_SPEED * 0.8, ttl: W.MISSILE_LIFE, age: 1, decoy: -1,
    });
    t.protectUntil = 0;
    this.events.push({ k: 'launch', id: -1, x: t.state.pos.x - dir.x * back, y: t.state.pos.y - dir.y * back, z: t.state.pos.z - dir.z * back });
  }

  /** Sets an aircraft's hull (as a fraction) and stores, for lessons that start damaged or need full racks. */
  drillStores(id: number, hull: number, missiles: number, bombs: number, flares: number): void {
    const p = this.players.get(id);
    if (!p || !p.alive || this.mode !== 'practice') return;
    const def = p.def;
    p.hp = clamp(hull, 0.05, 1) * def.hp;
    p.missiles = clamp(Math.round(missiles), 0, def.missiles); p.bombs = clamp(Math.round(bombs), 0, def.bombs); p.flares = clamp(Math.round(flares), 0, flaresOf(def));
    p.pylons = def.pylons.map(() => 0); p.flareCd = 0; p.bombCd = 0;
    p.ammo = def.gun.ammo; p.reloadLeft = 0;
    p.hurtAt = p.shotAt = -1e9;
  }

  /** Read-only view of ground target state (tests and debugging). */
  targetState(i: number): Readonly<TargetState> { return this.targets[i]; }

  setPing(id: number, ms: number): void {
    const p = this.players.get(id);
    if (p && Number.isFinite(ms)) p.ping = clamp(Math.round(ms), 0, 9999);
  }

  receiveInput(id: number, view: DataView): void {
    const p = this.players.get(id);
    if (!p || p.drone) return;
    const inp = decodeInput(view);
    if (!inp) return;
    if (p.queue.length >= 30) p.queue.shift();
    p.queue.push(inp);
  }

  info(): RoomInfo {
    return {
      code: this.code, name: this.name, mode: this.mode, players: this.humanCount(), max: this.capacity,
      phase: this.phase, timeLeft: this.phase === 'playing' ? Math.max(0, this.endsAt - this.time) : 0, isPublic: this.isPublic,
      bots: this.botCount(), map: this.map,
    };
  }

  private matchInfo(): MatchInfo {
    return {
      code: this.code, name: this.name, isPublic: this.isPublic, mode: this.mode, phase: this.phase, endsAt: this.endsAt,
      scoreLimit: SCORE_LIMIT[this.mode], teamScores: this.teamScores, winner: this.winner, map: this.map,
      vote: this.phase === 'ended' && this.mode !== 'practice' ? { stage: this.voteStage, ends: this.stageEnds, modes: this.voteModes, mode: this.voteMode ?? undefined, maps: this.voteStage === 'map' ? this.voteMaps : undefined, n: this.tally() } : undefined,
      gw: this.mode === 'gw' ? { s: [this.strength(0), this.strength(1)], open: [this.hqOpen(0), this.hqOpen(1)] } : undefined,
    };
  }

  private roster(): RosterRow[] {
    const rows: RosterRow[] = [];
    for (const p of this.players.values()) {
      const row: RosterRow = [p.id, p.name, p.team, p.aircraft, p.kills, p.deaths, p.assists, p.score, p.ping,
        (p.drone ? RF_DRONE : 0) | (p.connected ? 0 : RF_OFFLINE) | (p.santa ? RF_VIP : 0), p.skin, p.rank];
      if (p.tag || p.worn) row.push(p.tag);
      if (p.worn) row.push(p.worn);
      rows.push(row);
    }
    return rows;
  }

  /**
   * The side a person joins: the one with fewer people flying (parked, disconnected slots do not
   * count), then the one that is behind on score, so a newcomer never piles onto the leaders. AI
   * pilots are then removed or moved to even the totals out.
   */
  private smallerTeam(): number {
    const [a, b] = this.teamPeople();
    if (a !== b) return a < b ? 0 : 1;
    return this.teamScores[0] <= this.teamScores[1] ? 0 : 1;
  }

  /** A party member joins the side the party is on, unless that side would then be too far ahead in numbers. */
  private partyTeam(group: number): number {
    if (group > 0) {
      for (const o of this.players.values()) {
        if (o.group !== group || !o.connected || o.team < 0) continue;
        const n = this.teamPeople();
        if (n[o.team] + 1 - n[1 - o.team] <= PARTY_TILT) return o.team;
        break;
      }
    }
    return this.smallerTeam();
  }

  /** Connected people on each side of a team game. */
  private teamPeople(): [number, number] {
    let a = 0, b = 0;
    for (const p of this.players.values()) if (!p.drone && p.connected) { if (p.team === 0) a++; else if (p.team === 1) b++; }
    return [a, b];
  }

  botCount(): number {
    let n = 0;
    for (const p of this.players.values()) if (p.bot) n++;
    return n;
  }

  private world(): BotWorld {
    const w = (this.botWorld ??= {
      time: 0, players: this.players, missiles: this.missiles, rng: this.rng,
      isEnemy: (a, b) => this.isEnemy(a, b),
      canBomb: (p, i) => !this.event && this.targets[i].alive && this.canHitTarget(p.team, GROUND_TARGETS[i]),
      canSupply: (p, a) => !this.event && S.fieldOpen(this.mode, p.team, a),
      objective: (p) => this.objective(p.team),
      guard: (p) => this.guardPost(p.team),
    });
    w.time = this.time; w.vip = this.santa;
    return w;
  }

  /**
   * Keeps the room topped up with AI pilots: enough to make BOT_FILL participants while people are
   * present, none once enough people have joined or everyone has left. In team games the AI are
   * placed (and, if need be, moved) so the two sides stay even, and a few stay on when the people
   * alone are lopsided.
   */
  private syncBots(): void {
    if (this.event) { this.syncEscort(); return; }
    const people = this.humanCount(true);
    let want = this.bots && this.humanCount() > 0 ? Math.max(0, Math.min(this.mode === 'gw' ? BOT_FILL_GW : BOT_FILL, MAX_PLAYERS) - people) : 0;
    if (this.bots && this.teams && this.humanCount() > 0) {
      // People cannot be moved between sides, so when one side is two or more short (others left,
      // or a group joined together) AI pilots make up the difference even in a busy room.
      const [a, b] = this.teamPeople(), short = Math.abs(a - b);
      if (short >= 2) want = Math.max(want, Math.min(short, MAX_PLAYERS - people));
    }
    const bots = [...this.players.values()].filter((p) => p.bot);
    const size = (team: number): number => { let n = 0; for (const p of this.players.values()) if (p.team === team && (p.bot || p.connected)) n++; return n; };
    // Too many: the next to go is on the larger side, and preferably not in the middle of a fight.
    while (bots.length > want) {
      const big = this.teams ? (size(0) >= size(1) ? 0 : 1) : -1;
      bots.sort((a, b) => Number(b.team === big) - Number(a.team === big) || Number(a.alive) - Number(b.alive) || a.score - b.score);
      const gone = bots.shift()!;
      this.removePlayer(gone.id);
    }
    while (bots.length < want) {
      const used = new Set(bots.map((b) => b.name));
      const name = `Bot ${BOT_NAMES.find((n) => !used.has(`Bot ${n}`)) ?? ++this.botSeq}`;
      const p = this.addPlayer(name, botAircraft(this.rng(), this.mode), true);
      if (!p) break;
      p.bot = newBot(this.rng);
      if (this.teams) p.team = size(0) - Number(p.team === 0) <= size(1) - Number(p.team === 1) ? 0 : 1;
      if (this.mode === 'gw') {
        // Each side's AI alternate between strike aircraft and escorts, so both always have something to bomb with.
        const mates = bots.filter((o) => o.team === p.team), strikes = mates.filter((o) => o.bot?.role === ROLE_STRIKE).length;
        p.aircraft = p.nextAircraft = botAircraft(this.rng(), 'gw', strikes * 2 <= mates.length);
      }
      // A little variety on the flight line: some AI wear a paint scheme (cosmetic only).
      if (this.rng() < 0.5) { const sk = 1 + Math.floor(this.rng() * SHOP_SKINS); p.skins = { [aircraftDef(p.aircraft).key]: [1 | (1 << sk), sk] }; }
      this.assignRole(p);
      p.respawnAt = this.time + 600 + bots.length * 700;
      bots.push(p);
    }
    if (this.teams) {
      for (let guard = 0; guard < 4; guard++) {
        const a = size(0), b = size(1);
        if (Math.abs(a - b) < 2) break;
        const big = a > b ? 0 : 1, mover = bots.filter((p) => p.team === big).sort((x, y) => Number(x.alive) - Number(y.alive))[0];
        if (!mover) break;
        mover.team = 1 - big;
        this.assignRole(mover);
        if (mover.alive) { mover.alive = false; mover.respawnAt = this.time + 800; }
        this.rosterDirty = true;
      }
    }
  }

  private isEnemy(a: Player, b: Player): boolean {
    return a.id !== b.id && (a.team < 0 || a.team !== b.team);
  }

  // ---- simulation -------------------------------------------------------------------------

  tick(): void {
    useMap(this.map);
    this.tickN++;
    this.time += TICK_MS;
    // Gun locks reported by clients are looked at again five times a second.
    if (this.tickN % 6 === 0) for (const p of this.players.values()) {
      if (p.drone) continue;
      this.gunSights(p);
      if (p.gunLockId < 0 || (this.time <= p.gunLockEnds && this.gunLockOk(p, p.gunLockId))) continue;
      p.gunLockId = -1; p.gunLockRest = this.time + GUN_LOCK_REST_MS;
      this.send(p.id, JSON.stringify({ t: 'gunlock', id: -1 }));
    }
    for (const p of this.players.values()) {
      if (p.drone) {
        if (p.alive) {
          if (p.santa) this.moveSanta(p);
          else if (p.fleet) { const pressed = this.shipThink(p); this.stepPlayer(p, p.buttons, pressed, p.wantTarget); }
          else if (p.bot) { const pressed = botThink(this.world(), p, p.bot); this.stepPlayer(p, p.buttons, pressed, p.wantTarget); }
          else { this.droneThink(p); this.stepPlayer(p, p.buttons, 0, NO_TARGET); }
        }
        continue;
      }
      if (!p.connected) {
        if (this.time - p.leftAt > RECONNECT_MS) this.removePlayer(p.id);
        continue;
      }
      // One input per tick; a small credit bank lets late packets catch up without allowing speed hacks.
      p.credit = Math.min(p.credit + 1, 5);
      let n = 0;
      while (p.queue.length > 0 && p.credit >= 1 && n < (p.queue.length > 3 ? 3 : 1)) {
        this.applyInput(p, p.queue.shift()!);
        p.credit--; n++;
      }
      if (n > 0) p.starve = 0;
      else if (++p.starve > 6 && p.alive && p.credit >= 1) { p.credit--; this.stepPlayer(p, p.buttons & BTN_BRAKE, 0, NO_TARGET); }
    }
    this.updatePlayers();
    this.updateBullets();
    this.updateFlares();
    this.updateMissiles();
    this.updateBombs();
    this.updateTargets();
    this.updateMatch();
    this.flush();
  }

  private applyInput(p: Player, inp: InputPacket): void {
    p.lastSeq = inp.seq;
    p.lag = clamp(this.time - inp.viewTime, 0, 400);
    p.input.pitch = inp.pitch; p.input.yaw = inp.yaw; p.input.roll = inp.roll; p.input.throttle = inp.throttle;
    p.wantTarget = inp.target;
    p.aimYaw = inp.aimYaw ?? 0; p.aimPitch = clamp(inp.aimPitch ?? 0, N.AIM_MIN, N.AIM_MAX);
    if (p.alive && ((inp.buttons & ~BTN_ASSIST) !== 0 || Math.abs(inp.pitch) > 0.05 || Math.abs(inp.roll) > 0.05 || Math.abs(inp.yaw) > 0.05)) p.activeTicks++;
    const pressed = inp.buttons & ~p.buttons;
    p.buttons = inp.buttons;
    if (p.alive) this.stepPlayer(p, inp.buttons, pressed, inp.target);
  }

  /** Christmas Spirit: hull back to every friendly aircraft near `p` (never the escorted sleigh, which is the objective) and a little to `p`. */
  private spirit(p: Player, s: NonNullable<AircraftDef['spirit']>): void {
    const ids: number[] = [], mend = (t: Player, share: number): void => { t.hp = Math.min(t.def.hp, t.hp + Math.round(t.def.hp * share)); };
    for (const t of this.players.values()) {
      if (t === p || !t.alive || t.santa || this.isEnemy(p, t) || t.state.pos.distanceTo(p.state.pos) > s.radius) continue;
      mend(t, s.heal); ids.push(t.id);
    }
    mend(p, s.self);
    p.boostCd = s.cd;
    this.events.push({ k: 'spirit', id: p.id, ids });
  }

  private stepPlayer(p: Player, buttons: number, pressed: number, target: number): void {
    const def = p.def;
    p.input.brake = (buttons & BTN_BRAKE) !== 0;
    // Afterburner: counted per input step, exactly as the client predicts it.
    if (def.boost) {
      if ((pressed & BTN_BOOST) !== 0 && p.boost <= 0 && p.boostCd <= 0 && this.phase !== 'ended') p.boost = def.boost.secs;
      else if (p.boost > 0) { if ((p.boost -= DT) <= 0) { p.boost = 0; p.boostCd = def.boost.cd; } }
      else if (p.boostCd > 0) p.boostCd = Math.max(0, p.boostCd - DT);
    } else if (def.spirit) {
      // Christmas Spirit shares the ability key and its cooldown gauge. Free-for-All has no friends to heal, so it is off there.
      if (p.boostCd > 0) p.boostCd = Math.max(0, p.boostCd - DT);
      else if ((pressed & BTN_BOOST) !== 0 && this.phase !== 'ended' && this.mode !== 'ffa') this.spirit(p, def.spirit);
    }
    if (def.ship) { N.stepShip(p.state, p.input, def, DT); p.landed = false; }
    else { stepFlight(p.state, p.input, p.boost > 0 ? boostedDef(def) : def, DT); p.landed = runwayRoll(p.state, DT); }
    const live = this.phase !== 'ended';
    p.gunCd -= DT;
    if (live && (buttons & BTN_FIRE) !== 0 && p.ammo > 0 && p.reloadLeft <= 0) {
      const interval = 60 / def.gun.rpm;
      const seek = p.gunCd <= 0 && (buttons & BTN_ASSIST) !== 0 ? this.assistTarget(p) : null;
      while (p.gunCd <= 0 && p.ammo > 0) { this.fireBullet(p, def, seek ? seek.id : -1); p.gunCd += interval; p.ammo--; }
      p.firing = true;
      p.protectUntil = 0; p.shotAt = this.time;
      if (p.ammo <= 0) p.reloadLeft = def.gun.reload;
    } else if (p.gunCd < 0) p.gunCd = 0;
    if ((pressed & BTN_RELOAD) !== 0 && p.reloadLeft <= 0 && p.ammo < def.gun.ammo) p.reloadLeft = def.gun.reload;
    if (live && (pressed & BTN_MISSILE) !== 0) this.launchMissile(p, def, target);
    if (live && (buttons & BTN_BOMB) !== 0 && p.bombs > 0 && p.bombCd <= 0) { if (def.ship) this.fireShell(p, def); else this.dropBomb(p, def); }
    if (live && (pressed & BTN_FLARE) !== 0 && p.flares > 0 && p.flareCd <= 0) this.dropFlare(p);
  }

  /**
   * Aim assist. Returns the enemy whose lead box (the green box on the shooter's HUD) contains the
   * gun line, and leaves the direction to fire in `this.aim`. Range, line of sight and the box size
   * are all decided here, so an assisted round is still a real round: it costs ammunition, takes
   * time to arrive and cannot pass through a hill.
   */
  private assistTarget(p: Player): Player | null {
    const s = p.state, lagTicks = Math.round(p.lag / TICK_MS);
    this.sightQuat(p, qa).invert();
    let best: Player | null = null, bestScore = 1e9, bestDist = 0;
    for (const t of this.players.values()) {
      if (!t.alive || !this.isEnemy(p, t) || this.time < t.protectUntil) continue;
      this.histPos(t, lagTicks, va).sub(s.pos);
      const tv = t.state.vel, tof = W.leadTime(va.x, va.y, va.z, tv.x - s.vel.x, tv.y - s.vel.y, tv.z - s.vel.z, W.BULLET_SPEED);
      if (tof <= 0) continue;
      va.addScaledVector(tv, tof).addScaledVector(s.vel, -tof);
      const dist = va.length();
      if (dist > W.ASSIST_RANGE || dist < 15) continue;
      vb.copy(va).applyQuaternion(qa);
      if (vb.z >= 0) continue;
      const half = W.assistHalf(dist), ax = Math.abs(Math.atan2(vb.x, -vb.z)), ay = Math.abs(Math.atan2(vb.y, -vb.z));
      if (ax > half || ay > half) continue;
      const score = Math.max(ax, ay) / half - (t.id === p.wantTarget ? 2 : 0);
      if (score < bestScore) { bestScore = score; best = t; bestDist = dist; this.aim.copy(va).divideScalar(dist); }
    }
    if (!best) return null;
    for (let k = 1; k <= 6; k++) {
      const f = (k / 7) * bestDist, y = s.pos.y + this.aim.y * f;
      if (y < 1100 && y < terrainHeight(s.pos.x + this.aim.x * f, s.pos.z + this.aim.z * f)) return null;
    }
    return best;
  }

  /** The frame a player's weapons are sighted in: the airframe itself, or for a ship the direction its mounts are trained. */
  private sightQuat(p: Player, out: Quaternion): Quaternion {
    return p.def.ship ? out.setFromEuler(ea.set(p.aimPitch, p.aimYaw, 0, 'YXZ')) : out.copy(p.state.quat);
  }

  private fireBullet(p: Player, def: AircraftDef, seek = -1): void {
    const s = p.state, sh = def.ship;
    const m = def.gun.mounts[p.gunIdx++ % def.gun.mounts.length];
    va.set(m[0], m[1], m[2]).applyQuaternion(s.quat).add(s.pos);
    const spread = (seek >= 0 ? W.GUN_SPREAD * 0.3 : W.GUN_SPREAD) * (sh ? sh.spread : 1);
    if (seek >= 0) vf.copy(this.aim); else if (sh) N.aimDir(p.aimYaw, p.aimPitch, vf); else vf.copy(FWD).applyQuaternion(s.quat);
    vf.x += (this.rng() - 0.5) * spread; vf.y += (this.rng() - 0.5) * spread; vf.z += (this.rng() - 0.5) * spread;
    vf.normalize().multiplyScalar(W.BULLET_SPEED).add(s.vel);
    this.bullets.push({
      owner: p.id, team: p.team, x: va.x, y: va.y, z: va.z, vx: vf.x, vy: vf.y, vz: vf.z,
      ttl: sh ? sh.gunLife : W.BULLET_LIFE, dmg: def.gun.damage * (p.bot || p.fleet ? W.BOT_DAMAGE : p.drone ? W.DRONE_DAMAGE : 1), lag: Math.round(p.lag / TICK_MS), seek, gnd: def.groundGun ?? 1,
      flak: !!sh,
    });
  }

  private launchMissile(p: Player, def: AircraftDef, target: number): void {
    const slot = p.pylons.findIndex((c) => c <= 0), sh = def.ship;
    if (slot < 0 || p.missiles <= 0 || (sh && p.launchCd > 0)) return;
    p.missiles--;
    if (sh) p.launchCd = sh.salvo;
    // A guided shot needs a lock the server has tracked itself; otherwise the missile flies straight.
    const t = this.players.get(target);
    const locked = t && t.alive && this.isEnemy(p, t) && p.lockId === t.id
      && p.lockTime >= W.LOCK_TIME * aircraftDef(t.aircraft).lockTimeMul * 0.6;
    const m = def.pylons[slot];
    const pos = new Vector3(m[0], m[1], m[2]).applyQuaternion(p.state.quat).add(p.state.pos);
    this.missileId = (this.missileId % 65000) + 1;
    this.missiles.push({
      id: this.missileId, owner: p.id, team: p.team, target: locked ? t.id : -1, pos,
      // A ship's missile leaves its launcher climbing, clear of the sea and of its own masts, then turns onto the target.
      dir: sh ? N.aimDir(p.aimYaw, Math.max(p.aimPitch, 0.5), new Vector3()) : new Vector3(0, 0, -1).applyQuaternion(p.state.quat),
      speed: p.state.vel.length() + (sh ? 60 : 20), ttl: W.MISSILE_LIFE, age: 0, decoy: -1,
    });
    // A flare the target already has burning can spoil the shot, though less often than one timed to the launch.
    if (locked) {
      const m = this.missiles[this.missiles.length - 1];
      for (const f of this.flares) if (f.owner === t.id && m.target >= 0) this.tryDecoy(m, f, W.FLARE_PRE);
    }
    p.pylons[slot] = def.missileReload;
    p.protectUntil = 0; p.shotAt = this.time;
    this.events.push({ k: 'launch', id: p.id, x: pos.x, y: pos.y, z: pos.z });
  }

  private dropBomb(p: Player, def: AircraftDef): void {
    const s = p.state;
    va.set(0, -1.6, 0).applyQuaternion(s.quat).add(s.pos);
    this.bombId = (this.bombId % 60000) + 1;
    this.bombs.push({ id: this.bombId, owner: p.id, team: p.team, x: va.x, y: va.y, z: va.z, vx: s.vel.x, vy: s.vel.y, vz: s.vel.z, blast: def.blast ?? 1 });
    if (p.bombs === def.bombs) p.bombRegen = def.bombReload;
    p.bombs--; p.bombCd = W.BOMB_CD; p.protectUntil = 0; p.shotAt = this.time;
    this.events.push({ k: 'bomb', id: this.bombId, o: p.id, x: va.x, y: va.y, z: va.z, vx: s.vel.x, vy: s.vel.y, vz: s.vel.z });
  }

  /** One round from the naval cannon: it flies where the mounts are trained and falls like a bomb, onto ships and shore targets alike. */
  private fireShell(p: Player, def: AircraftDef): void {
    const s = p.state, sh = def.ship as NonNullable<AircraftDef['ship']>;
    va.set(0, sh.top * 0.45, -sh.len * 0.3).applyQuaternion(s.quat).add(s.pos);
    N.aimDir(p.aimYaw, p.aimPitch, vf).multiplyScalar(N.SHELL_SPEED).add(s.vel);
    this.bombId = (this.bombId % 60000) + 1;
    this.bombs.push({ id: this.bombId, owner: p.id, team: p.team, x: va.x, y: va.y, z: va.z, vx: vf.x, vy: vf.y, vz: vf.z, blast: sh.shell.blast / W.BOMB_BLAST, shell: sh.shell.damage * (p.fleet ? W.BOT_DAMAGE : 1) });
    if (p.bombs === def.bombs) p.bombRegen = def.bombReload;
    p.bombs--; p.bombCd = sh.shell.cd; p.protectUntil = 0; p.shotAt = this.time;
    this.events.push({ k: 'bomb', id: this.bombId, o: p.id, x: va.x, y: va.y, z: va.z, vx: vf.x, vy: vf.y, vz: vf.z, s: 1 });
  }

  /** Releases one flare behind and below the aircraft; every missile homing on it gets one chance to be drawn off. */
  private dropFlare(p: Player): void {
    const s = p.state;
    p.flares--; p.flareCd = W.FLARE_CD;
    va.set(0, -1.2, 3).applyQuaternion(s.quat).add(s.pos);
    this.flareId = (this.flareId % 60000) + 1;
    const f: Flare = { id: this.flareId, owner: p.id, x: va.x, y: va.y, z: va.z, vx: s.vel.x * 0.45, vy: s.vel.y * 0.45 - 10, vz: s.vel.z * 0.45, ttl: W.FLARE_LIFE };
    this.flares.push(f);
    this.events.push({ k: 'flare', id: f.id, o: p.id, x: f.x, y: f.y, z: f.z, vx: f.vx, vy: f.vy, vz: f.vz });
    for (const m of this.missiles) if (m.target === p.id) this.tryDecoy(m, f, 1);
  }

  private tryDecoy(m: Missile, f: Flare, scale: number): void {
    const d = Math.hypot(m.pos.x - f.x, m.pos.y - f.y, m.pos.z - f.z);
    if (this.rng() >= W.flareChance(d) * scale) return;
    this.events.push({ k: 'decoy', o: m.target, by: m.owner });
    m.target = -1; m.decoy = f.id;
  }

  private updateFlares(): void {
    const fs = this.flares;
    for (let i = fs.length - 1; i >= 0; i--) {
      const f = fs[i];
      W.stepFlare(f, DT);
      if ((f.ttl -= DT) <= 0 || f.y < Math.max(0, terrainHeight(f.x, f.z))) { fs[i] = fs[fs.length - 1]; fs.pop(); }
    }
  }

  /** Position of `p` a number of ticks ago (lag compensation); falls back to the present. */
  private histPos(p: Player, ticksAgo: number, out: Vector3): Vector3 {
    const t = this.tickN - Math.min(ticksAgo, HISTORY - 1);
    const i = t % HISTORY;
    if (p.histTick[i] !== t) return out.copy(p.state.pos);
    return out.set(p.hist[i * 3], p.hist[i * 3 + 1], p.hist[i * 3 + 2]);
  }

  private updatePlayers(): void {
    for (const p of this.players.values()) {
      if (!p.alive) {
        if ((p.connected || p.drone) && this.phase !== 'ended' && this.time >= p.respawnAt) this.spawn(p);
        continue;
      }
      const def = p.def;
      if (p.reloadLeft > 0 && (p.reloadLeft -= DT) <= 0) { p.reloadLeft = 0; p.ammo = def.gun.ammo; }
      if (p.bombCd > 0) p.bombCd -= DT;
      if (p.flareCd > 0) p.flareCd = Math.max(0, p.flareCd - DT);
      if (p.bombs < def.bombs && (p.bombRegen -= DT) <= 0) { p.bombs++; p.bombRegen = def.bombReload; }
      for (let i = 0; i < p.pylons.length; i++) if (p.pylons[i] > 0) p.pylons[i] = Math.max(0, p.pylons[i] - DT);
      if (p.launchCd > 0) p.launchCd -= DT;
      const s = p.state.pos;
      // A ship cannot crash or leave the map: its own step keeps it afloat and inside.
      if (!def.ship) {
        const ground = terrainHeight(s.x, s.z);
        if (s.y < Math.max(0, ground) + 2.5) { this.crash(p, ground < 0); continue; }
        if (!p.santa && s.y < Math.max(0, ground) + CRASH_CHECK_ALT && this.struck(p)) { this.crash(p, false); continue; }
        const outside = Math.abs(s.x) > MAP_HALF || Math.abs(s.z) > MAP_HALF || s.y > MAP_CEILING + 300;
        p.oob = outside ? p.oob + DT : 0;
        if (p.oob > OOB_LIMIT || Math.abs(s.x) > HARD_LIMIT || Math.abs(s.z) > HARD_LIMIT) { this.kill(p, -1, 'boundary'); continue; }
      }
      if (!p.drone || p.bot || p.fleet) { this.trackLock(p); if (def.ship) this.navalSupply(p); else this.resupply(p); }
      const i = this.tickN % HISTORY;
      p.hist[i * 3] = s.x; p.hist[i * 3 + 1] = s.y; p.hist[i * 3 + 2] = s.z; p.histTick[i] = this.tickN;
    }
  }

  /**
   * Repairs and re-arms an aircraft flying low and slowly along (or standing on) a runway open to it.
   * Nothing here protects the aircraft: it can be shot the whole time, service stops for a while
   * whenever it is hit or uses a weapon, and nothing is ever raised above the aircraft's own limits.
   */
  private resupply(p: Player): void {
    const pos = p.state.pos, def = p.def;
    const a = this.phase === 'ended' ? null : S.supplyField(pos.x, pos.z);
    if (!a || pos.y - a.elev > S.SUPPLY_NOTICE_ALT || !S.fieldOpen(this.mode, p.team, a)) { p.supply = SUPPLY_NONE; return; }
    const flares = flaresOf(def);
    const full = p.hp >= def.hp && p.ammo >= def.gun.ammo && p.reloadLeft <= 0 && p.missiles >= def.missiles && p.bombs >= def.bombs && p.flares >= flares;
    const high = pos.y - a.elev > S.SUPPLY_ALT, hot = this.time - p.hurtAt < S.SUPPLY_QUIET_MS || this.time - p.shotAt < S.SUPPLY_FIRE_MS;
    const fast = p.state.vel.length() > S.SUPPLY_SPEED;
    // Nothing needed: say so only to a pilot who is actually in the pattern, not to one racing past.
    if (full) { p.supply = high || hot || fast ? SUPPLY_NONE : SUPPLY_FULL; return; }
    if (high) { p.supply = SUPPLY_HIGH; return; }
    if (hot) { p.supply = SUPPLY_COMBAT; return; }
    if (fast) { p.supply = SUPPLY_FAST; return; }
    p.supply = SUPPLY_ACTIVE;
    const k = (p.landed && pos.y <= a.elev + GEAR_HEIGHT + 0.5 ? S.SUPPLY_LANDED : 1) * (def.supplyRate ?? 1) * DT;
    p.hp = Math.min(def.hp, p.hp + def.hp * S.SUPPLY_HULL * k);
    if (p.reloadLeft > 0) p.reloadLeft = Math.max(0.001, p.reloadLeft - 2 * k);
    else if (p.ammo < def.gun.ammo) {
      p.ammoAcc += def.gun.ammo * S.SUPPLY_AMMO * k;
      const n = Math.floor(p.ammoAcc);
      p.ammoAcc -= n;
      p.ammo = Math.min(def.gun.ammo, p.ammo + n);
    }
    if ((p.supT += k) >= S.SUPPLY_ITEM) {
      p.supT = 0;
      if (p.missiles < def.missiles) p.missiles++;
      if (p.bombs < def.bombs) p.bombs++;
      if (p.flares < flares) p.flares++;
    }
  }

  /**
   * A ship lying slow or stopped in its own side's naval base is repaired and re-armed. As at an airfield, nothing protects
   * it while it is there, and the work stops for a while whenever it is hit or fires.
   */
  private navalSupply(p: Player): void {
    const pos = p.state.pos, def = p.def;
    const b = this.phase === 'ended' ? null : N.navalAt(pos.x, pos.z);
    if (!b || !N.navalOpen(this.mode, p.team, b)) { p.supply = SUPPLY_NONE; return; }
    const full = p.hp >= def.hp && p.missiles >= def.missiles && p.bombs >= def.bombs;
    const hot = this.time - p.hurtAt < S.SUPPLY_QUIET_MS || this.time - p.shotAt < S.SUPPLY_FIRE_MS, fast = p.state.vel.length() > N.NAVAL_SPEED;
    if (full) { p.supply = hot || fast ? SUPPLY_NONE : SUPPLY_FULL; return; }
    if (hot) { p.supply = SUPPLY_COMBAT; return; }
    if (fast) { p.supply = SUPPLY_FAST; return; }
    p.supply = SUPPLY_ACTIVE;
    p.hp = Math.min(def.hp, p.hp + def.hp * N.NAVAL_HULL * DT);
    if ((p.supT += DT) >= N.NAVAL_ITEM) {
      p.supT = 0;
      if (p.missiles < def.missiles) p.missiles++;
      p.bombs = Math.min(def.bombs, p.bombs + 2);
    }
  }

  /** Server-side missile lock timer, so a modified client cannot skip the lock-on time. */
  private trackLock(p: Player): void {
    const sh = p.def.ship, reach = (sh ? sh.lockRange : W.LOCK_RANGE) * 1.15;
    if (sh) N.aimDir(p.aimYaw, p.aimPitch, vf); else vf.copy(FWD).applyQuaternion(p.state.quat);
    const lagTicks = Math.round(p.lag / TICK_MS);
    let best = -1, bestAng = W.LOCK_CONE * 1.35, wanted = false;
    for (const t of this.players.values()) {
      if (!t.alive || !this.isEnemy(p, t)) continue;
      this.histPos(t, lagTicks, va).sub(p.state.pos);
      const d = va.length();
      if (d > reach || d < 1) continue;
      const ang = Math.acos(clamp(va.dot(vf) / d, -1, 1));
      if (t.id === p.wantTarget && ang < W.LOCK_CONE * 1.35) wanted = true;
      if (ang < bestAng) { bestAng = ang; best = t.id; }
    }
    // The pilot's selected target wins over whichever enemy happens to be nearest the nose.
    if (wanted) best = p.wantTarget;
    if (best >= 0 && best === p.lockId) p.lockTime += DT * (p.def.lockRate ?? 1);
    else { p.lockId = best; p.lockTime = 0; }
  }

  private spawn(p: Player): void {
    // A warship that cannot be had (no sea in this match, or the side's limit at sea is reached) is replaced by the stock aircraft for this life.
    const no = aircraftDef(p.nextAircraft).ship ? this.shipDenied(p) : 0;
    p.aircraft = no ? 0 : p.nextAircraft;
    p.skin = equippedSkin(p.skins, aircraftDef(p.aircraft).key);
    const base = aircraftDef(p.aircraft), levels = p.upgrades?.[base.key] ?? null;
    // The sleigh being escorted is far tougher than the one a pilot can fly, and a bigger target.
    const def = p.def = p.santa ? { ...base, hp: santaHp(this.escortSize), hitRadius: 9 } : upgradedDef(base, levels);
    if (!p.drone && p.connected) this.send(p.id, JSON.stringify(no ? { t: 'loadout', a: p.aircraft, lv: levels ?? [], no } : { t: 'loadout', a: p.aircraft, lv: levels ?? [] }));
    const s = p.state, nb = def.ship ? N.navalBase(p.team) : null;
    s.ang.set(0, 0, 0);
    if (nb) {
      // Alongside at the side's naval base: the first berth with no other ship lying in it.
      let k = 0;
      for (; k < 3; k++) {
        N.berth(nb, k, slot);
        let free = true;
        for (const o of this.players.values()) if (o !== p && o.alive && o.def.ship && Math.hypot(o.state.pos.x - slot.x, o.state.pos.z - slot.z) < 90) free = false;
        if (free) break;
      }
      N.berth(nb, k, slot);
      s.pos.set(slot.x, 0, slot.z);
      s.quat.setFromAxisAngle(UP, nb.dir);
      s.vel.set(0, 0, 0);
      s.throttle = p.input.throttle = 0; p.input.yaw = 0; p.input.brake = false;
      p.aimYaw = nb.dir; p.aimPitch = 0.1;
    } else {
      const sp = this.pickSpawn(p);
      s.pos.set(sp.x, sp.y, sp.z);
      s.quat.setFromAxisAngle(UP, Math.atan2(-sp.dx, -sp.dz));
      s.vel.set(sp.dx, 0, sp.dz).normalize().multiplyScalar(def.maxSpeed * 0.75);
      s.throttle = p.input.throttle = 0.8;
    }
    p.alive = true; p.hp = def.hp; p.ammo = def.gun.ammo; p.reloadLeft = 0; p.gunCd = 0;
    p.pylons = def.pylons.map(() => 0);
    p.missiles = def.missiles; p.bombs = def.bombs; p.bombRegen = def.bombReload; p.bombCd = 0;
    p.flares = flaresOf(def); p.flareCd = 0; p.boost = 0; p.boostCd = 0; p.launchCd = 0;
    p.run = 0; p.runAt = -1e9;
    p.supply = SUPPLY_NONE; p.supT = 0; p.ammoAcc = 0; p.hurtAt = p.shotAt = -1e9; p.landed = false;
    p.protectUntil = this.time + W.SPAWN_PROTECT_MS;
    p.oob = 0; p.lockId = -1; p.lockTime = 0; p.starve = 0;
    p.dmgBy.clear(); p.lastHitBy = -1;
    p.histTick.fill(-1);
    this.events.push({ k: 'spawn', id: p.id });
    this.rosterDirty = true;
  }

  /** Why `p` may not have the warship asked for: 0 = it may, 1 = this match has no sea for it, 2 = the side has its limit of crewed ships at sea. */
  private shipDenied(p: Player): number {
    if (!N.shipMode(this.mode) || MAP.naval.length === 0) return 1;
    if (p.fleet || this.mode === 'practice') return 0;
    let n = 0;
    for (const o of this.players.values()) if (o !== p && o.alive && !o.fleet && o.def.ship && o.team === p.team) n++;
    return n >= N.SHIP_LIMIT ? 2 : 0;
  }

  /** An AI-crewed destroyer for one side. It is not one of the AI pilots: it is never moved between sides or counted to fill the room. */
  private addFleet(name: string, team: number): Player | null {
    const p = this.addPlayer(name, SHIPS[Math.min(1, SHIPS.length - 1)].id, true);
    if (!p) return null;
    p.fleet = true; p.team = team;
    return p;
  }

  /** Team games on a map with a sea: one AI warship a side while people are playing and AI are allowed, none otherwise. */
  private syncFleet(): void {
    const want = this.bots && this.teams && MAP.naval.length > 1 && this.humanCount() > 0;
    for (const side of [0, 1]) {
      let have: Player | null = null;
      for (const p of this.players.values()) if (p.fleet && p.team === side) have = p;
      if (have && !want) this.removePlayer(have.id);
      else if (!have && want) { const p = this.addFleet(side === 0 ? 'RNS Kraken' : 'BNS Leviathan', side); if (p) p.respawnAt = this.time + 1500; }
    }
  }

  /**
   * The helm and the gunnery of an AI warship. It keeps to open water near the middle of the sea between the two bases, trains its
   * mounts on the nearest enemy aircraft (guns, and a missile once the lock is on), and shells enemy ships and shore targets otherwise.
   * Returns the buttons pressed this tick.
   */
  private shipThink(p: Player): number {
    const s = p.state, pos = s.pos, nav = p.nav, def = p.def, sh = def.ship as NonNullable<AircraftDef['ship']>, now = this.time;
    const h = N.headingOf(s.quat), fx = -Math.sin(h), fz = -Math.cos(h);
    // Helm: a waypoint in deep water, a new one when it is reached, has gone stale, or the way to it is blocked.
    const sp = s.vel.length();
    nav.still = sp < 1.5 && now > nav.astern ? nav.still + DT : 0;
    const shoal = N.aground(pos.x + fx * (sh.len * 0.5 + 160), pos.z + fz * (sh.len * 0.5 + 160));
    if (nav.still > 4) { nav.astern = now + 5000; nav.still = 0; nav.until = 0; }
    if (now > nav.until || Math.hypot(nav.wx - pos.x, nav.wz - pos.z) < 150 || shoal) {
      const home = N.navalBase(p.team);
      for (let tries = 0; tries < 12; tries++) {
        const a = this.rng() * Math.PI * 2, r = 300 + this.rng() * 1500;
        const x = clamp((home ? home.x * 0.6 : 0) + Math.cos(a) * r, -MAP_HALF + 400, MAP_HALF - 400), z = clamp((home ? home.z * 0.6 : 0) + Math.sin(a) * r, -MAP_HALF + 400, MAP_HALF - 400);
        let open = !N.aground(x, z);
        // The straight course there must be water all the way.
        for (let f = 0.15; open && f < 1; f += 0.15) open = !N.aground(pos.x + (x - pos.x) * f, pos.z + (z - pos.z) * f);
        if (open || tries === 11) { nav.wx = x; nav.wz = z; break; }
      }
      nav.until = now + 40_000;
    }
    const want = Math.atan2(-(nav.wx - pos.x), -(nav.wz - pos.z));
    let off = want - h;
    off -= 2 * Math.PI * Math.round(off / (2 * Math.PI));
    const astern = now < nav.astern;
    p.input.yaw = clamp(-off * 2, -1, 1) * (astern ? -1 : 1);
    p.input.throttle = astern ? 1 : shoal ? 0.3 : 0.75;
    p.input.brake = astern;

    // Gunnery. Aircraft first: they are what a destroyer is for.
    let air: Player | null = null, ad = sh.lockRange, sea: Player | null = null, sd = 2600;
    for (const o of this.players.values()) {
      if (!o.alive || !this.isEnemy(p, o) || this.time < o.protectUntil) continue;
      const d = o.state.pos.distanceTo(pos);
      if (o.def.ship) { if (d < sd) { sd = d; sea = o; } } else if (d < ad) { ad = d; air = o; }
    }
    let fire = false, shell = false, pressed = 0;
    p.wantTarget = NO_TARGET;
    if (now >= nav.errAt) { nav.ex = (this.rng() - 0.5) * 0.07; nav.ey = (this.rng() - 0.5) * 0.07; nav.errAt = now + 600 + this.rng() * 800; }
    va.set(0, sh.top * 0.5, 0).add(pos);
    if (air) {
      vb.copy(air.state.pos).sub(va);
      const tof = W.leadTime(vb.x, vb.y, vb.z, air.state.vel.x - s.vel.x, air.state.vel.y, air.state.vel.z - s.vel.z, W.BULLET_SPEED);
      vb.addScaledVector(air.state.vel, Math.max(0, tof)).normalize();
      p.aimYaw = Math.atan2(-vb.x, -vb.z) + nav.ex; p.aimPitch = clamp(Math.asin(clamp(vb.y, -1, 1)) + nav.ey, N.AIM_MIN, N.AIM_MAX);
      // Bursts, as the AI pilots fire them.
      fire = ad < W.BULLET_SPEED * sh.gunLife * 0.9 && (now + p.id * 700) % 3200 < 1700;
      p.wantTarget = air.id;
      if (p.lockId === air.id && p.lockTime >= W.LOCK_TIME * air.def.lockTimeMul && now >= nav.missileAt && p.missiles > 0 && ad > 300) {
        pressed |= BTN_MISSILE;
        nav.missileAt = now + 7000 + this.rng() * 5000;
      }
    } else {
      // No aircraft about: an enemy ship in reach, else the nearest enemy shore target.
      let tx = 0, tz = 0, lead = 0, found = false;
      if (sea) { tx = sea.state.pos.x; tz = sea.state.pos.z; lead = 1; found = true; }
      else if (now >= nav.shellAt) {
        let bd = 2400;
        for (let i = 0; i < GROUND_TARGETS.length; i++) {
          const g = GROUND_TARGETS[i];
          if (!this.targets[i].alive || !this.canHitTarget(p.team, g) || this.owner(g) < 0) continue;
          const d = Math.hypot(g.x - pos.x, g.z - pos.z);
          if (d < bd) { bd = d; tx = g.x; tz = g.z; found = true; }
        }
      }
      if (found) {
        let range = Math.hypot(tx - va.x, tz - va.z);
        if (lead && sea) {
          const t = range / (N.SHELL_SPEED * Math.cos(N.shellElevation(range)));
          tx += sea.state.vel.x * t; tz += sea.state.vel.z * t;
          range = Math.hypot(tx - va.x, tz - va.z);
        }
        p.aimYaw = Math.atan2(-(tx - va.x), -(tz - va.z)) + nav.ex * 0.5; p.aimPitch = N.shellElevation(range) + nav.ey * 0.3;
        shell = now >= nav.shellAt && p.bombs > 0;
        if (shell) nav.shellAt = now + 2500 + this.rng() * 2500;
      } else p.aimPitch = 0.1;
    }
    p.buttons = (fire ? BTN_FIRE : 0) | (shell ? BTN_BOMB : 0) | (astern ? BTN_BRAKE : 0);
    return pressed;
  }

  /** Picks the spawn point furthest from enemies (and not on top of a team-mate). */
  private pickSpawn(p: Player): SpawnPoint {
    if (this.event) return this.eventSpawn(p);
    const cands = spawnPoints(this.mode, p.team);
    let best = cands[0], bestScore = -Infinity;
    for (const c of cands) {
      let score = 1e5;
      for (const o of this.players.values()) {
        if (!o.alive || o === p) continue;
        const d = Math.hypot(o.state.pos.x - c.x, o.state.pos.z - c.z);
        if (this.isEnemy(p, o)) score = Math.min(score, d);
        else if (d < 200) score -= 5000;
      }
      score += this.rng() * 400;
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return best;
  }

  private updateBullets(): void {
    const bs = this.bullets;
    const live = this.phase !== 'ended';
    for (let i = bs.length - 1; i >= 0; i--) {
      const b = bs[i];
      const x0 = b.x, y0 = b.y, z0 = b.z;
      if (b.seek >= 0) {
        // An assisted round keeps correcting toward where its target will be.
        const t = this.players.get(b.seek);
        if (t && t.alive) {
          this.histPos(t, b.lag, va);
          const sp = Math.hypot(b.vx, b.vy, b.vz), tgo = Math.hypot(va.x - b.x, va.y - b.y, va.z - b.z) / sp;
          va.addScaledVector(t.state.vel, tgo);
          vb.set(va.x - b.x, va.y - b.y, va.z - b.z).normalize();
          vf.set(b.vx / sp, b.vy / sp, b.vz / sp);
          const ang = vf.angleTo(vb);
          if (ang > 1e-4) vf.lerp(vb, Math.min(1, (W.ASSIST_TURN * DT) / ang)).normalize();
          b.vx = vf.x * sp; b.vy = vf.y * sp; b.vz = vf.z * sp;
        } else b.seek = -1;
      }
      b.x += b.vx * DT; b.y += b.vy * DT; b.z += b.vz * DT; b.ttl -= DT;
      // A round that ends its step in the sea or the ground can still have struck a ship on the way down.
      const spent = b.y < 0 || (b.y < 1100 && b.y < terrainHeight(b.x, b.z));
      let dead = b.ttl <= 0;
      if (!dead && live) {
        for (const t of this.players.values()) {
          if (!t.alive || t.id === b.owner || (b.team >= 0 && t.team === b.team)) continue;
          const hull = t.def.ship;
          if (hull) {
            // Armour stops a share of every round; an attack aircraft's cannon is made for this.
            if (segShip(x0, y0, z0, b.x, b.y, b.z, t) < 0) continue;
            this.damage(t, b.dmg * hull.armor * b.gnd, b.owner, 'gun', b.x, Math.max(1, b.y), b.z);
            dead = true;
            break;
          }
          if (spent) continue;
          // Rewind the target to where the shooter saw it when the round was fired.
          this.histPos(t, b.lag, va);
          if (segSphere(x0, y0, z0, b.x, b.y, b.z, va.x, va.y, va.z, aircraftDef(t.aircraft).hitRadius * (t.id === b.seek ? 1.6 : 1)) >= 0) {
            this.damage(t, b.dmg * (b.flak ? t.def.aaTaken ?? 1 : 1), b.owner, 'gun', t.state.pos.x, t.state.pos.y, t.state.pos.z);
            dead = true;
            break;
          }
        }
        if (!dead && !spent && b.y < 120) dead = this.bulletVsTargets(b, x0, y0, z0);
      }
      if (spent) dead = true;
      if (dead) { bs[i] = bs[bs.length - 1]; bs.pop(); }
    }
  }

  private updateMissiles(): void {
    const ms = this.missiles;
    for (let i = ms.length - 1; i >= 0; i--) {
      const m = ms[i];
      m.age += DT; m.ttl -= DT;
      m.speed = Math.min(W.MISSILE_SPEED, m.speed + W.MISSILE_ACCEL * DT);
      const t = m.target >= 0 ? this.players.get(m.target) : undefined;
      if (t && t.alive) {
        // At a ship it flies for the superstructure, not the waterline.
        va.copy(t.state.pos);
        if (t.def.ship) va.y += t.def.ship.top * 0.4;
        const dist = va.sub(m.pos).length();
        va.addScaledVector(t.state.vel, (dist / m.speed) * W.MISSILE_LEAD).normalize();
        const ang = m.dir.angleTo(va);
        if (ang > W.MISSILE_GIMBAL) m.target = -1;
        else if (ang > 1e-4) m.dir.applyAxisAngle(vb.crossVectors(m.dir, va).normalize(), Math.min(ang, W.MISSILE_TURN * DT)).normalize();
      } else m.target = -1;
      // Drawn off by a flare: chase it instead, and go off beside it. If it burns out first the missile flies on blind.
      let lure: Flare | null = null;
      if (m.decoy >= 0) {
        for (const f of this.flares) if (f.id === m.decoy) { lure = f; break; }
        if (!lure) m.decoy = -1;
        else {
          va.set(lure.x, lure.y, lure.z).sub(m.pos).normalize();
          const ang = m.dir.angleTo(va);
          if (ang > 1e-4) m.dir.applyAxisAngle(vb.crossVectors(m.dir, va).normalize(), Math.min(ang, W.MISSILE_TURN * DT)).normalize();
        }
      }
      const x0 = m.pos.x, y0 = m.pos.y, z0 = m.pos.z;
      m.pos.addScaledVector(m.dir, m.speed * DT);
      let boom = m.ttl <= 0 || m.pos.y < Math.max(0, terrainHeight(m.pos.x, m.pos.z));
      if (!boom && lure) {
        const hit = segSphere(x0, y0, z0, m.pos.x, m.pos.y, m.pos.z, lure.x, lure.y, lure.z, W.FLARE_PROX);
        if (hit >= 0) { m.pos.set(x0 + (m.pos.x - x0) * hit, y0 + (m.pos.y - y0) * hit, z0 + (m.pos.z - z0) * hit); boom = true; }
      }
      if (!boom && m.age > W.MISSILE_ARM) {
        for (const p of this.players.values()) {
          if (!p.alive || p.id === m.owner || (m.team >= 0 && p.team === m.team)) continue;
          const c = p.state.pos;
          const hit = p.def.ship ? segShip(x0, y0, z0, m.pos.x, m.pos.y, m.pos.z, p, 2) : segSphere(x0, y0, z0, m.pos.x, m.pos.y, m.pos.z, c.x, c.y, c.z, W.MISSILE_PROX);
          if (hit >= 0) { m.pos.set(x0 + (m.pos.x - x0) * hit, y0 + (m.pos.y - y0) * hit, z0 + (m.pos.z - z0) * hit); boom = true; break; }
        }
      }
      if (boom) {
        for (const p of this.players.values()) {
          if (!p.alive || p.id === m.owner || (m.team >= 0 && p.team === m.team)) continue;
          const d = p.def.ship ? shipDist(m.pos.x, m.pos.y, m.pos.z, p) : p.state.pos.distanceTo(m.pos);
          if (d < W.MISSILE_BLAST) this.damage(p, W.MISSILE_DAMAGE * (1 - (0.6 * d) / W.MISSILE_BLAST), m.owner, 'missile', m.pos.x, m.pos.y, m.pos.z);
        }
        this.events.push({ k: 'boom', x: m.pos.x, y: m.pos.y, z: m.pos.z, s: 0.6 });
        ms[i] = ms[ms.length - 1]; ms.pop();
      }
    }
  }

  // ---- crashes ------------------------------------------------------------------------------

  /** True when an aircraft has flown into a standing structure, a vehicle or a ship's hull. */
  private struck(p: Player): boolean {
    const s = p.state.pos;
    for (let k = 0; k < GROUND_TARGETS.length; k++) {
      if (!this.targets[k].alive) continue;
      const g = GROUND_TARGETS[k], r = TARGET_KINDS[g.type].radius * W.CRASH_FOOTPRINT;
      if (Math.abs(g.x - s.x) < r && Math.abs(g.z - s.z) < r && s.y < g.y + targetHeight(g.type) && Math.hypot(g.x - s.x, g.z - s.z) < r) return true;
    }
    for (const o of this.players.values()) if (o.alive && o.def.ship && o !== p && shipDist(s.x, s.y, s.z, o) < 1) return true;
    return false;
  }

  /**
   * An aircraft has flown into the ground, the sea or something standing on them. Whoever shot it down
   * keeps the kill, as ever. The wreck then does blast damage to enemy structures, vehicles and ships
   * around the point of impact, by its class, weight and speed. That damage belongs to nobody: it
   * scores nothing, pays nothing and counts toward no bombing bonus, so there is nothing to farm by
   * crashing; and an aircraft still under spawn protection (which nothing could have stopped) does none.
   */
  private crash(p: Player, water: boolean): void {
    const s = p.state.pos, x = s.x, z = s.z, y = Math.max(0, terrainHeight(x, z), water ? 0 : s.y - 2.5);
    const armed = this.time >= p.protectUntil && this.phase !== 'ended', team = p.team;
    const c = W.crashSplash(p.def.cls, p.def.hp / (CLASS_HULL.get(p.def.cls) ?? p.def.hp), p.state.vel.length());
    this.kill(p, -1, 'crash');
    this.events.push({ k: 'crash', x: Math.round(x), y: Math.round(y), z: Math.round(z), r: c.radius, w: water ? 1 : 0 });
    if (!armed || c.dmg <= 0) return;
    for (let k = 0; k < GROUND_TARGETS.length; k++) {
      const g = GROUND_TARGETS[k];
      if (!this.targets[k].alive || !this.canHitTarget(team, g)) continue;
      const dmg = W.crashDamage(c.dmg, c.radius, Math.hypot(g.x - x, g.z - z) - TARGET_KINDS[g.type].radius * 0.5);
      if (dmg > 0) this.damageTarget(k, dmg, -1, 'ram');
    }
    for (const o of this.players.values()) {
      if (!o.alive || !o.def.ship || o === p || !this.isEnemy(p, o)) continue;
      const dmg = W.crashDamage(c.dmg, c.radius, shipDist(x, y, z, o));
      if (dmg > 0) this.damage(o, dmg, -1, 'ram', x, y, z);
    }
  }

  // ---- bombs and ground targets -------------------------------------------------------------

  /** In Team Deathmatch a team cannot attack its own base. */
  private canHitTarget(team: number, g: GroundTarget): boolean {
    if (this.mode === 'gw') return g.side !== team && (g.site !== this.hq[g.side] || this.hqOpen(g.side));
    return this.mode !== 'tdm' || g.team < 0 || g.team !== team;
  }

  private bulletVsTargets(b: Bullet, x0: number, y0: number, z0: number): boolean {
    for (const site of SITES) {
      const reach = site.r + 40;
      if (Math.abs(site.x - b.x) > reach || Math.abs(site.z - b.z) > reach || this.sites[site.id].alive === 0) continue;
      for (const i of site.targets) {
        const g = GROUND_TARGETS[i];
        if (!this.targets[i].alive || Math.abs(g.x - b.x) > 60 || Math.abs(g.z - b.z) > 60 || !this.canHitTarget(b.team, g)) continue;
        const kind = TARGET_KINDS[g.type];
        if (segSphere(x0, y0, z0, b.x, b.y, b.z, g.x, g.y + kind.radius * 0.4, g.z, kind.radius) < 0) continue;
        this.damageTarget(i, b.dmg * kind.gun * b.gnd, b.owner, 'gun');
        return true;
      }
    }
    return false;
  }

  private damageTarget(i: number, dmg: number, from: number, w: Weapon): void {
    const st = this.targets[i], g = GROUND_TARGETS[i], kind = TARGET_KINDS[g.type];
    if (!st.alive || this.phase === 'ended') return;
    st.hp -= dmg;
    if (st.hp > 0) { this.targetHits.add(i); return; }
    const gw = this.mode === 'gw';
    // Nothing is rebuilt during a Ground War: what is destroyed stays destroyed until the match is over.
    st.hp = 0; st.alive = false; st.respawnAt = gw ? Infinity : this.time + W.TARGET_RESPAWN_MS;
    this.targetHits.delete(i);
    this.events.push({ k: 'tdead', id: i, by: from, w });
    this.events.push({ k: 'boom', x: g.x, y: g.y + 4, z: g.z, s: 1.3 });
    const site = SITES[g.site], ss = this.sites[g.site];
    ss.alive--;
    // A site under attack stays down: each new loss holds back the rebuilding of its other wrecks.
    for (const id of site.targets) { const o = this.targets[id]; if (!o.alive) o.respawnAt = Math.max(o.respawnAt, this.time + W.SITE_HOLD_MS); }
    const p = this.players.get(from);
    if (gw) {
      this.matchDirty = true;
      if (p && p.team >= 0) this.teamScores[p.team] += Math.max(1, Math.round(kind.coins / 15));
    }
    if (p) {
      p.score += W.TARGET_SCORE;
      this.rosterDirty = true;
      ss.contrib.set(p.id, (ss.contrib.get(p.id) ?? 0) + 1);
      if (this.pays(p)) {
        this.reward(p, kind.coins, 'target');
        if (w === 'bomb') this.reward(p, W.COIN_BOMB_BONUS, 'bomb');
        // Christmas Thief: half as much again for a structure bombed, paid as coins alone. A structure pays once until it is rebuilt.
        if (w === 'bomb' && p.def.bombCoins) this.reward(p, Math.round((kind.coins + W.COIN_BOMB_BONUS) * (p.def.bombCoins - 1)), 'thief');
      }
      // Several targets in one bombing run. Only bombs count, each target can only fall once until it is
      // rebuilt minutes later, and each bonus level is reached once per run, so there is nothing to repeat.
      if (w === 'bomb') {
        if (this.time - p.runAt > W.RUN_WINDOW_MS) p.run = 0;
        p.run++; p.runAt = this.time;
        const tier = W.destructionTier(p.run);
        if (tier) {
          this.events.push({ k: 'multi', id: p.id, n: p.run });
          if (this.pays(p)) { this.reward(p, tier.coins, 'multi'); if (p.def.bombCoins) this.reward(p, Math.round(tier.coins * (p.def.bombCoins - 1)), 'thief'); }
        }
      }
    }
    if (ss.alive > 0) return;
    // The whole complex is gone: everyone who destroyed part of it shares the bonus, and it is rebuilt in one go.
    if (!gw) for (const id of site.targets) this.targets[id].respawnAt = this.time + W.SITE_RESPAWN_MS;
    this.events.push({ k: 'site', id: site.id, by: from });
    if (gw && p && p.team >= 0) this.teamScores[p.team] += SITE_VALUE[site.kind];
    let total = 0;
    for (const n of ss.contrib.values()) total += n;
    for (const [pid, n] of ss.contrib) {
      const pl = this.players.get(pid);
      if (!pl) continue;
      pl.score += Math.round((W.SITE_SCORE * n) / total);
      if (this.pays(pl)) this.reward(pl, Math.round((site.bonus * n) / total), 'complex');
    }
    ss.contrib.clear();
    // The headquarters has fallen: the war is over.
    if (gw && this.phase === 'playing' && site.id === this.hq[site.side]) this.endMatch(1 - site.side);
  }

  private updateBombs(): void {
    const bs = this.bombs;
    for (let i = bs.length - 1; i >= 0; i--) {
      const b = bs[i];
      b.vy -= W.BOMB_GRAVITY * DT;
      b.x += b.vx * DT; b.y += b.vy * DT; b.z += b.vz * DT;
      const x0 = b.x - b.vx * DT, y0 = b.y - b.vy * DT, z0 = b.z - b.vz * DT;
      let ground = Math.max(0, terrainHeight(b.x, b.z)), struck = false;
      // A shell (or a bomb) that meets a hull on the way down goes off there, not in the water beyond it.
      for (const p of this.players.values()) {
        if (!p.alive || !p.def.ship || p.id === b.owner || (b.team >= 0 && p.team === b.team)) continue;
        const hit = segShip(x0, y0, z0, b.x, b.y, b.z, p);
        if (hit < 0) continue;
        b.x = x0 + (b.x - x0) * hit; b.y = y0 + (b.y - y0) * hit; b.z = z0 + (b.z - z0) * hit;
        ground = Math.max(0, b.y); struck = true;
        break;
      }
      if (!struck && b.y > ground) continue;
      const w: Weapon = b.shell ? 'shell' : 'bomb';
      for (let k = 0; k < GROUND_TARGETS.length; k++) {
        const g = GROUND_TARGETS[k];
        if (!this.targets[k].alive || !this.canHitTarget(b.team, g)) continue;
        const d = Math.hypot(g.x - b.x, g.z - b.z) - TARGET_KINDS[g.type].radius * 0.5, blast = W.BOMB_BLAST * b.blast;
        if (d < blast) this.damageTarget(k, (b.shell ?? W.BOMB_DAMAGE) * (1 - 0.7 * clamp(d / blast, 0, 1)), b.owner, w);
      }
      for (const p of this.players.values()) {
        if (!p.alive || p.id === b.owner || (b.team >= 0 && p.team === b.team)) continue;
        if (p.def.ship) {
          // Ships cannot dodge: a bomb on the deck does full damage, and a near miss a good part of it.
          const d = shipDist(b.x, ground, b.z, p), blast = (b.shell ? W.BOMB_BLAST : N.SHIP_BLAST) * b.blast;
          if (d < blast) this.damage(p, (b.shell ?? N.SHIP_BOMB_DAMAGE) * (1 - 0.7 * d / blast), b.owner, w, b.x, ground, b.z);
          continue;
        }
        const d = Math.hypot(p.state.pos.x - b.x, p.state.pos.y - ground, p.state.pos.z - b.z);
        if (d < W.BOMB_PLANE_BLAST) this.damage(p, W.BOMB_PLANE_DAMAGE * (1 - d / W.BOMB_PLANE_BLAST), b.owner, w, b.x, ground, b.z);
      }
      this.events.push({ k: 'boom', x: b.x, y: ground, z: b.z, s: 1.5 * b.blast });
      bs[i] = bs[bs.length - 1]; bs.pop();
    }
  }

  /**
   * Target respawns and the anti-aircraft guns. No shells are simulated, just a hit chance that
   * manoeuvring lowers; each site fires one stream at a time, from the gun nearest its victim.
   */
  private updateTargets(): void {
    for (let i = 0; i < GROUND_TARGETS.length; i++) {
      const st = this.targets[i];
      if (st.alive || this.time < st.respawnAt) continue;
      st.alive = true; st.hp = TARGET_KINDS[GROUND_TARGETS[i].type].hp;
      this.sites[GROUND_TARGETS[i].site].alive++;
      this.events.push({ k: 'tup', id: i });
    }
    if (this.phase === 'ended' || this.calm) return;
    for (const site of SITES) {
      const ss = this.sites[site.id];
      if (site.aa.length === 0 || (ss.cd -= DT) > 0) continue;
      ss.cd = W.AA_INTERVAL;
      const field = MAP.siteField[site.id], holder = this.owner(site);
      let near: Player | null = null, nd = W.AA_RANGE;
      for (const p of this.players.values()) {
        if (!p.alive || p.def.ship || this.time < p.protectUntil || (holder >= 0 && p.team === holder)) continue;
        // A field that would service this pilot fires only if the pilot has just been using weapons.
        if (field >= 0 && this.time - p.shotAt > S.SUPPLY_TRUCE_MS && S.fieldOpen(this.mode, p.team, AIRFIELDS[field])) continue;
        const c = p.state.pos, reach = W.AA_RANGE + site.r;
        if (Math.abs(c.x - site.x) > reach || Math.abs(c.z - site.z) > reach) continue;
        for (const id of site.aa) {
          if (!this.targets[id].alive) continue;
          const g = GROUND_TARGETS[id], d = Math.hypot(c.x - g.x, c.y - g.y, c.z - g.z);
          if (d < nd) { nd = d; near = p; }
        }
      }
      if (!near) continue;
      const chance = W.AA_HIT * (1 - 0.75 * clamp(near.state.ang.length(), 0, 1)) * (1 - 0.5 * nd / W.AA_RANGE);
      const hit = this.rng() < chance, miss = hit ? 6 : 30, c = near.state.pos;
      const x = c.x + (this.rng() - 0.5) * miss, y = c.y + (this.rng() - 0.5) * miss, z = c.z + (this.rng() - 0.5) * miss;
      this.events.push({ k: 'flak', x, y, z });
      if (hit) this.damage(near, W.AA_DAMAGE * (near.def.aaTaken ?? 1), -1, 'aa', x, y, z);
    }
  }

  // ---- rewards ----------------------------------------------------------------------------------

  /** Coins exist only in live online matches: never in practice, the warm-up or on the results screen. */
  private pays(p: Player): boolean {
    return this.mode !== 'practice' && this.phase === 'playing' && !p.drone;
  }

  private reward(p: Player, coins: number, why: RewardReason, n = 0): void {
    this.onReward?.(p.id, coins, why, n);
    if (coins > 0) this.events.push({ k: 'coin', id: p.id, n: coins, why });
  }

  private damage(t: Player, dmg: number, from: number, w: Weapon, x: number, y: number, z: number): void {
    if (!t.alive || this.time < t.protectUntil || this.phase === 'ended') return;
    if (t.santa && w === 'missile') dmg *= XMAS.missileTaken;
    t.hp -= dmg;
    if (from >= 0 && from !== t.id) {
      t.hurtAt = this.time;
      const rec = t.dmgBy.get(from);
      if (rec) { rec.dmg += dmg; rec.t = this.time; } else t.dmgBy.set(from, { dmg, t: this.time });
      t.lastHitBy = from; t.lastHitAt = this.time;
      const key = from * 256 + t.id;
      const h = this.hits.get(key);
      if (h) h.d += dmg; else this.hits.set(key, { k: 'hit', a: from, v: t.id, d: dmg, x, y, z });
    }
    if (t.hp <= 0) this.kill(t, from, w);
  }

  private kill(v: Player, from: number, w: Weapon): void {
    if (!v.alive) return;
    v.alive = false; v.hp = 0; v.deaths++; v.streak = 0;
    // The sleigh has one life, and a raider that is shot down is not replaced: the next raid is.
    v.respawnAt = v.santa || v.raider ? Infinity : this.time + W.RESPAWN_MS;
    if (v.raider) { v.goneAt = this.time + 2500; this.raidLeft = Math.max(0, this.raidLeft - 1); }
    let killerId = from, streak = 0;
    if ((killerId < 0 || killerId === v.id) && v.lastHitBy >= 0 && this.time - v.lastHitAt < W.CRASH_CREDIT_MS) killerId = v.lastHitBy;
    const killer = killerId >= 0 && killerId !== v.id ? this.players.get(killerId) : undefined;
    if (killer) {
      killer.kills++; killer.score += 100;
      if ((this.teams || this.event) && killer.team >= 0) { this.teamScores[killer.team] += this.mode === 'gw' ? W.GW_KILL_POINTS : 1; this.matchDirty = true; }
      // Shooting a parked or repeatedly farmed aircraft pays little and never builds a streak.
      const repeats = killer.killsOn.get(v.id) ?? 0;
      const cheap = !v.drone && v.activeTicks < W.COIN_IDLE_TICKS, farmed = !v.drone && repeats >= W.COIN_REPEAT_AFTER;
      killer.killsOn.set(v.id, repeats + 1);
      // Sinking a warship pays a bounty on top of the kill, by its size; an AI crew's is worth less, and a parked or farmed hull nothing extra.
      if (v.def.ship && this.pays(killer) && !cheap && !farmed) this.reward(killer, Math.round(v.def.ship.bounty * (v.drone ? N.SHIP_BOT_BOUNTY : 1)), 'ship');
      if (this.pays(killer)) this.reward(killer, v.raider ? XMAS.killCoins : v.bot || v.fleet ? W.COIN_KILL_BOT : cheap ? W.COIN_KILL_IDLE : farmed ? W.COIN_KILL_REPEAT : W.COIN_KILL, 'kill', !v.bot && !v.drone && !cheap && !farmed ? 1 : 0);
      if (killer.alive && !cheap && !farmed && this.phase !== 'ended') streak = ++killer.streak;
      // The secret: a person shoots down a person flying Santa's sleigh, with their own weapon, in a public match that is under way.
      // Not an AI on either end, not a crash credited afterwards, not a parked or repeatedly farmed victim, not a private room.
      if (v.def.key === XMAS.reward && !v.santa && !v.drone && !killer.drone && from === killer.id && (w === 'gun' || w === 'missile' || w === 'bomb')
        && this.isPublic && !this.event && this.pays(killer) && !cheap && !farmed && this.isEnemy(killer, v)) this.onUnlock?.(killer.id, SECRET_AIRCRAFT);
    } else if (w === 'crash' || w === 'boundary') v.score = Math.max(0, v.score - 25);
    if (this.pays(v)) this.reward(v, 0, 'death');
    const assists: number[] = [];
    for (const [id, rec] of v.dmgBy) {
      if (id === killer?.id || this.time - rec.t > W.ASSIST_MS || rec.dmg < W.ASSIST_MIN_DMG) continue;
      const a = this.players.get(id);
      if (a) { a.assists++; a.score += 50; assists.push(id); if (this.pays(a)) this.reward(a, v.raider ? XMAS.assistCoins : v.bot || v.fleet ? W.COIN_ASSIST_BOT : W.COIN_ASSIST, 'assist'); }
    }
    v.dmgBy.clear(); v.lastHitBy = -1;
    const s = v.state.pos;
    this.events.push({ k: 'kill', killer: killer ? killer.id : -1, victim: v.id, assists, w });
    if (killer && streak > 0) {
      this.events.push({ k: 'streak', id: killer.id, n: streak });
      const tier = W.streakTier(streak);
      if (this.pays(killer)) this.onReward?.(killer.id, 0, 'streak', streak); // for the pilot's record; pays nothing
      if (tier && this.pays(killer)) this.reward(killer, tier.coins, 'streak');
    }
    this.events.push({ k: 'boom', x: s.x, y: s.y, z: s.z, s: 1 });
    this.rosterDirty = true;
    if (v.santa && this.phase === 'playing') { this.endMatch(1); return; }
    const limit = SCORE_LIMIT[this.mode];
    if (this.phase === 'playing' && limit > 0 && killer) {
      if ((this.teams ? Math.max(this.teamScores[0], this.teamScores[1]) : killer.kills) >= limit) this.endMatch();
    }
  }

  /** Practice-only AI. Drones are always labelled as drones and never join online rooms. */
  private droneThink(p: Player): void {
    const s = p.state, pos = s.pos;
    let target: Player | null = null, td = 2600;
    for (const o of this.players.values()) {
      if (o.drone || !o.alive || !this.isEnemy(p, o) || this.time < o.protectUntil) continue;
      const d = o.state.pos.distanceTo(pos);
      if (d < td) { td = d; target = o; }
    }
    let fire = false;
    if (p.passive) target = null;
    if (target) {
      va.copy(target.state.pos).addScaledVector(target.state.vel, td / W.BULLET_SPEED).sub(pos).normalize();
      va.x += Math.sin(this.time * 0.0011 + p.id) * 0.04; va.y += Math.cos(this.time * 0.0013 + p.id * 2) * 0.04;
      va.normalize();
      vf.copy(FWD).applyQuaternion(s.quat);
      fire = td < 900 && vf.angleTo(va) < 0.07 && (this.time + p.id * 700) % 3600 < 1400;
    } else {
      if (this.time > p.waypointUntil || pos.distanceTo(p.waypoint) < 300) {
        p.waypoint.set((this.rng() - 0.5) * 7000, 500 + this.rng() * 900, (this.rng() - 0.5) * 7000);
        p.waypointUntil = this.time + 25_000;
      }
      va.copy(p.waypoint).sub(pos).normalize();
    }
    let ground = Math.max(0, terrainHeight(pos.x, pos.z));
    for (const t of [1.5, 3, 5]) ground = Math.max(ground, terrainHeight(pos.x + s.vel.x * t, pos.z + s.vel.z * t));
    const clear = pos.y - ground;
    if (clear < 350) { va.y = Math.max(va.y, clear < 150 ? 0.95 : 0.6); va.normalize(); }
    if (pos.y > 2400) { va.y = Math.min(va.y, -0.3); va.normalize(); }
    if (Math.abs(pos.x) > MAP_HALF - 700 || Math.abs(pos.z) > MAP_HALF - 700) va.lerp(vb.set(-pos.x, 0, -pos.z).normalize(), 0.7).normalize();
    steerToward(s, va, p.input, 3);
    p.input.pitch *= 0.85; p.input.roll *= 0.85; p.input.throttle = p.passive ? 0.42 : 0.85;
    p.buttons = fire ? BTN_FIRE : 0;
  }

  // ---- match flow -------------------------------------------------------------------------

  private updateMatch(): void {
    if (this.mode === 'practice') return;
    if (this.phase === 'ended') { if (this.event && this.tickN % 15 === 0) this.syncEscort(); this.updateVote(); return; }
    if (this.event) { this.updateEvent(); return; }
    if (this.tickN % 15 === 0) { this.syncBots(); this.syncFleet(); }
    // A match needs two participants, at least one of them a person: AI pilots count as opponents.
    const people = this.humanCount(), humans = people > 0 ? people + this.botCount() : 0;
    if (this.phase === 'warmup') {
      if (humans >= 2) this.startMatch();
    } else if (this.phase === 'playing') {
      if (humans < 2) { this.phase = 'warmup'; this.matchDirty = true; }
      else if (this.time >= this.endsAt) this.endMatch();
    }
  }

  private startMatch(): void {
    this.phase = 'playing'; this.endsAt = this.time + (this.mode === 'gw' ? W.GW_MATCH_MS : MATCH_MS);
    if (this.event) this.startEvent();
    this.teamScores = [0, 0]; this.winner = -1; this.startedAt = this.time;
    this.bullets.length = 0; this.missiles.length = 0; this.bombs.length = 0;
    this.targets.forEach((st, i) => { st.alive = true; st.hp = TARGET_KINDS[GROUND_TARGETS[i].type].hp; st.cd = 0; });
    this.sites.forEach((ss, i) => { ss.alive = SITES[i].targets.length; ss.cd = 0; ss.contrib.clear(); });
    this.targetHits.clear();
    if (this.teams) {
      // Even the teams out, moving the most recent joiners first. A party stays together: pilots flying
      // alone move before it does, and it is only split to close a gap of more than two.
      const humans = [...this.players.values()].filter((p) => !p.drone);
      for (;;) {
        const a = humans.filter((p) => p.team === 0), b = humans.filter((p) => p.team === 1), gap = Math.abs(a.length - b.length);
        if (gap <= 1) break;
        const big = a.length > b.length ? a : b;
        let mover = [...big].reverse().find((p) => !p.group || !big.some((o) => o !== p && o.group === p.group));
        if (!mover) { if (gap <= PARTY_TILT) break; mover = big[big.length - 1]; }
        mover.team = a.length > b.length ? 1 : 0;
      }
    }
    for (const p of this.players.values()) {
      p.kills = p.deaths = p.assists = p.score = p.streak = 0;
      p.activeTicks = 0; p.killsOn.clear(); p.needTargets = true;
      p.dmgBy.clear(); p.lastHitBy = -1;
      p.alive = false; p.respawnAt = this.time + 1500;
    }
    this.events.push({ k: 'start' });
    this.rosterDirty = this.matchDirty = true;
    this.onRound?.(this.mode, this.map);
  }

  /** `won` names the winning side outright (a headquarters destroyed); otherwise the result is worked out from the scores. */
  private endMatch(won = -1): void {
    for (const p of this.players.values()) p.streak = 0;
    this.endsAt = this.time + RESULTS_MS;
    this.openVote();
    if (this.mode === 'gw') {
      // Time has run out: the side with more of its forces left wins, then the side that scored more.
      const a = this.strength(0), b = this.strength(1), [x, y] = this.teamScores;
      this.winner = won >= 0 ? won : a !== b ? (a > b ? 0 : 1) : x !== y ? (x > y ? 0 : 1) : -1;
    } else if (this.event) {
      // The escort (side 0) wins when the sleigh arrives; the raiders (side 1) win when it is shot down.
      this.winner = won === 0 ? 0 : 1;
    } else if (this.mode === 'tdm') {
      this.winner = this.teamScores[0] === this.teamScores[1] ? -1 : this.teamScores[0] > this.teamScores[1] ? 0 : 1;
    } else {
      let best: Player | null = null, tie = false;
      for (const p of this.players.values()) {
        if (!best || p.score > best.score) { best = p; tie = false; } else if (p.score === best.score) tie = true;
      }
      this.winner = best && !tie ? best.id : -1;
    }
    // End-of-match payout, for pilots who actually flew in a match that actually happened.
    if (this.time - this.startedAt >= W.COIN_MIN_MATCH_MS) {
      for (const p of this.players.values()) {
        if (p.drone || !p.connected || !this.pays(p)) continue;
        if (p.activeTicks < W.COIN_MIN_ACTIVE_TICKS && p.kills + p.assists === 0) continue;
        const gw = this.mode === 'gw';
        this.reward(p, gw ? W.COIN_MATCH_GW : W.COIN_MATCH, 'match');
        if (this.winner >= 0 && (this.teams || this.event ? p.team === this.winner : p.id === this.winner)) this.reward(p, this.humanCount() >= 2 ? (gw ? W.COIN_WIN_GW : W.COIN_WIN) : W.COIN_WIN_BOTS, 'win');
      }
    }
    // The event's reward goes to every pilot who is here and has really flown the escort.
    if (this.event && this.winner === 0) {
      for (const p of this.players.values()) if (!p.drone && p.connected && p.activeTicks >= XMAS.minActive * TICK_RATE) this.onUnlock?.(p.id, XMAS.reward);
    }
    this.phase = 'ended';
    this.rosterDirty = this.matchDirty = true;
    if (this.event) this.sendEvent();
  }

  // ---- Christmas event: Operation: Save Santa ------------------------------------------------

  private raiders(): Player[] { return [...this.players.values()].filter((p) => p.raider); }

  /** Keeps the sleigh on the roster and the escort at strength: AI wingmen fly wherever people do not. */
  private syncEscort(): void {
    if (!this.santa || this.players.get(this.santa.id) !== this.santa) {
      const s = this.santa = this.addPlayer('Santa', AIRCRAFT.find((a) => a.key === XMAS.reward)?.id ?? 0, true);
      if (s) { s.santa = true; s.respawnAt = Infinity; }
    }
    const wing = [...this.players.values()].filter((p) => p.bot && !p.raider);
    const want = this.humanCount() > 0 ? Math.max(0, XMAS.escorts - this.humanCount(true)) : 0;
    while (wing.length > want) {
      wing.sort((a, b) => Number(a.alive) - Number(b.alive));
      this.removePlayer(wing.shift()!.id);
    }
    while (wing.length < want) {
      const used = new Set(wing.map((b) => b.name));
      const p = this.addPlayer(`Bot ${BOT_NAMES.find((n) => !used.has(`Bot ${n}`)) ?? ++this.botSeq}`, ESCORT_AIRCRAFT[wing.length % ESCORT_AIRCRAFT.length], true);
      if (!p) break;
      p.bot = newBot(this.rng);
      p.bot.role = ROLE_ESCORT; p.bot.bomber = false; p.bot.skill = 0.4 + this.rng() * 0.2;
      p.respawnAt = this.time + 600 + wing.length * 500;
      wing.push(p);
    }
  }

  /** A new journey: the sleigh back at the North Pole, the sky empty of raiders. */
  private startEvent(): void {
    for (const r of this.raiders()) this.removePlayer(r.id);
    this.santaDist = 0; this.wave = 0; this.raidQueue.length = 0; this.raidLeft = 0;
    this.escortSize = clamp(this.humanCount(), 1, XMAS.maxPlayers);
    this.syncEscort();
    this.endsAt = this.time + 1500 + santaSeconds(this.path!) * 1000;
  }

  /** The sleigh flies its route on rails: nothing a raider does can turn it, only stop it. */
  private moveSanta(p: Player): void {
    const s = p.state, path = this.path!;
    if (this.phase !== 'warmup') this.santaDist += XMAS.speed * DT;
    // Past the last village it simply flies on the way it was going (the results screen is up by then).
    const over = Math.max(0, this.santaDist - path.length);
    pathAt(path, this.santaDist, s.pos, vf);
    s.pos.addScaledVector(vf, over);
    s.pos.y += Math.sin(this.time * 0.0013) * 3;
    s.vel.copy(vf).multiplyScalar(XMAS.speed);
    s.quat.setFromEuler(ea.set(Math.asin(clamp(vf.y, -1, 1)), Math.atan2(-vf.x, -vf.z), 0));
    s.throttle = 0.6;
  }

  private updateEvent(): void {
    if (this.tickN % 15 === 0) this.syncEscort();
    const people = this.humanCount();
    if (this.phase === 'warmup') { if (people > 0) this.startMatch(); return; }
    if (people === 0) { this.stopEvent(); return; }
    const path = this.path!;
    if (this.santaDist >= path.length || this.time >= this.endsAt + 3000) { this.endMatch(this.santa?.alive ? 0 : 1); return; }
    // The next raid sets out when the sleigh reaches its mark on the route.
    while (this.wave < WAVE_AT.length && this.santaDist >= WAVE_AT[this.wave] * path.length) {
      const w = waveFor(this.wave++, people);
      w.aircraft.forEach((aircraft, i) => this.raidQueue.push({ aircraft, skill: w.skill, raid: i < w.raiders }));
      this.raidLeft += w.count;
      this.events.push({ k: 'wave', n: this.wave });
    }
    for (const r of this.raiders()) if (!r.alive && r.goneAt > 0 && this.time >= r.goneAt) this.removePlayer(r.id);
    if (this.tickN % 10 === 0 && this.raidQueue.length > 0 && this.santa?.alive && this.raiders().length < raiderSlots()) {
      const q = this.raidQueue.shift()!, p = this.addPlayer(`Raider ${++this.raiderSeq}`, q.aircraft, true);
      if (p) {
        p.raider = true; p.team = 1;
        p.bot = newBot(this.rng);
        p.bot.skill = clamp(q.skill + (this.rng() - 0.5) * 0.1, 0.3, 0.85); p.bot.bomber = false; p.bot.role = q.raid ? ROLE_RAID : ROLE_HUNT;
        p.bot.raidAt = this.time + raidDelay(people) * (1 + this.rng() * 0.5);
        p.respawnAt = this.time + 200;
      }
    }
    if (this.tickN % 15 === 0) this.sendEvent();
  }

  /** Everyone has gone: the journey is abandoned and the room waits for the next escort. */
  private stopEvent(): void {
    for (const r of this.raiders()) this.removePlayer(r.id);
    this.raidQueue.length = 0; this.raidLeft = 0;
    if (this.santa) { this.santa.alive = false; this.santa.respawnAt = Infinity; }
    this.phase = 'warmup';
    this.rosterDirty = this.matchDirty = true;
  }

  private sendEvent(): void {
    const s = this.santa, path = this.path;
    if (!s || !path) return;
    this.broadcast(JSON.stringify({
      t: 'xmas', id: s.id, hp: Math.max(0, Math.round(s.alive ? s.hp : 0)), max: s.def.hp, d: Math.round(Math.min(this.santaDist, path.length)), len: path.length,
      w: this.wave, waves: WAVE_AT.length, left: this.raidLeft,
    }));
  }

  /** Where an aircraft of the event starts: the sleigh at the North Pole, its escort close behind it, raiders a few kilometres out and coming in. */
  private eventSpawn(p: Player): SpawnPoint {
    const path = this.path!, s = this.santa;
    if (p.santa || !s || !s.alive) {
      pathAt(path, p.santa ? 0 : this.santaDist, va, vf);
      const k = p.santa ? 0 : 1 + (p.id % 5);
      return { x: va.x - vf.x * 260 * Math.sign(k) + vf.z * (k - 3) * 90 * Math.sign(k), y: va.y + (p.santa ? 0 : 60), z: va.z - vf.z * 260 * Math.sign(k) - vf.x * (k - 3) * 90 * Math.sign(k), dx: vf.x, dz: vf.z };
    }
    const c = s.state.pos, v = s.state.vel, sp = Math.hypot(v.x, v.z) || 1, fx = v.x / sp, fz = v.z / sp;
    if (!p.raider) {
      const k = p.id % 5, back = 240 + (p.id % 3) * 90, side = (k - 2) * 110;
      const x = c.x - fx * back - fz * side, z = c.z - fz * back + fx * side;
      return { x, y: Math.max(c.y + 40 + (p.id % 4) * 35, terrainHeight(x, z) + 250), z, dx: fx, dz: fz };
    }
    // Raiders come from ahead and from the flanks, never from inside the escort.
    const a = Math.atan2(fz, fx) + (this.rng() - 0.5) * 4.4, d = 2600 + this.rng() * 600, lim = MAP_HALF - 400;
    const x = clamp(c.x + Math.cos(a) * d, -lim, lim), z = clamp(c.z + Math.sin(a) * d, -lim, lim);
    const tx = c.x + v.x * 8 - x, tz = c.z + v.z * 8 - z, tl = Math.hypot(tx, tz) || 1;
    let top = terrainHeight(x, z);
    for (let f = 250; f <= 1500; f += 250) top = Math.max(top, terrainHeight(x + (tx / tl) * f, z + (tz / tl) * f));
    return { x, y: Math.max(c.y + (this.rng() - 0.3) * 300, top + 380), z, dx: tx / tl, dz: tz / tl };
  }

  // ---- output -----------------------------------------------------------------------------

  private broadcast(msg: string): void {
    for (const p of this.players.values()) if (!p.drone && p.connected) this.send(p.id, msg);
  }

  private flush(): void {
    if (this.hits.size > 0) { for (const h of this.hits.values()) this.events.push(h); this.hits.clear(); }
    if (this.targetHits.size > 0) {
      for (const i of this.targetHits) this.events.push({ k: 'tgt', id: i, hp: Math.ceil((100 * this.targets[i].hp) / TARGET_KINDS[GROUND_TARGETS[i].type].hp) });
      this.targetHits.clear();
    }
    // The match (and with it the map) goes out before the state of that map's targets.
    if (this.matchDirty) { this.matchDirty = false; this.broadcast(JSON.stringify({ t: 'match', ...this.matchInfo() })); }
    for (const p of this.players.values()) {
      if (!p.needTargets || p.drone || !p.connected) continue;
      p.needTargets = false;
      this.send(p.id, JSON.stringify({
        t: 'targets', s: this.targets.map((st, i) => (st.alive ? Math.ceil((100 * st.hp) / TARGET_KINDS[GROUND_TARGETS[i].type].hp) : 0)),
      }));
    }
    if (this.events.length > 0) {
      this.broadcast(JSON.stringify({ t: 'ev', e: this.events }, (_k, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v)));
      this.events.length = 0;
    }
    const since = this.time - this.rosterAt;
    if ((this.rosterDirty && since >= 200) || since >= 3000) {
      this.rosterDirty = false; this.rosterAt = this.time;
      this.broadcast(JSON.stringify({ t: 'roster', p: this.roster() }));
    }
    if (this.tickN % SNAP_EVERY === 0) this.sendSnapshots();
  }

  private sendSnapshots(): void {
    const planes: PlaneSnap[] = [];
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const s = p.state;
      planes.push({
        id: p.id, aircraft: p.aircraft,
        flags: (p.firing ? PF_FIRING : 0) | (this.time < p.protectUntil ? PF_PROTECTED : 0) | (p.input.brake ? PF_BRAKE : 0) | (p.boost > 0 ? PF_BOOST : 0),
        x: s.pos.x, y: s.pos.y, z: s.pos.z, qx: s.quat.x, qy: s.quat.y, qz: s.quat.z, qw: s.quat.w,
        vx: s.vel.x, vy: s.vel.y, vz: s.vel.z, hp: p.hp / p.def.hp,
        // A ship has no stick to show: those places carry where its mounts are trained, relative to the bow.
        throttle: Math.abs(s.throttle), pitch: p.def.ship ? p.aimPitch / (Math.PI / 2) : p.input.pitch, yaw: p.input.yaw,
        roll: p.def.ship ? relTurn(p.aimYaw - N.headingOf(s.quat)) / Math.PI : p.input.roll,
      });
      p.firing = false;
    }
    const missiles: MissileSnap[] = this.missiles.map((m) => ({
      id: m.id, owner: m.owner, target: m.target < 0 ? NO_TARGET : m.target,
      x: m.pos.x, y: m.pos.y, z: m.pos.z, vx: m.dir.x * m.speed, vy: m.dir.y * m.speed, vz: m.dir.z * m.speed,
    }));
    const body = encodeBody(planes, missiles);
    for (const p of this.players.values()) {
      if (p.drone || !p.connected) continue;
      const def = p.def;
      const own = p.alive ? {
        pos: p.state.pos, quat: p.state.quat, vel: p.state.vel, ang: p.state.ang, throttle: p.state.throttle,
        hp: p.hp, ammo: p.ammo, reload: p.reloadLeft / def.gun.reload, pylons: p.pylons.map((c) => c / def.missileReload),
        missiles: p.missiles, bombs: p.bombs, bombRegen: p.bombs < def.bombs ? p.bombRegen / def.bombReload : 0,
        flares: p.flares, flareCd: p.flareCd / W.FLARE_CD, supply: p.supply,
        boost: def.boost ? p.boost / def.boost.secs : 0, boostCd: def.boost ? p.boostCd / def.boost.cd : def.spirit ? p.boostCd / def.spirit.cd : 0,
      } : null;
      this.send(p.id, encodeSnapshot(this.time, this.tickN, p.lastSeq, own, body));
    }
  }
}
