/**
 * Wire protocol. High-rate traffic (inputs up, snapshots down) is compact binary;
 * everything else (lobby, roster, events) is small JSON text messages.
 */
import type { Quaternion, Vector3 } from 'three';
import { clamp } from './math.ts';

export const PROTOCOL_VERSION = 12;

export type GameMode = 'ffa' | 'tdm' | 'gw' | 'practice' | 'xmas';
export type VoteStage = 'mode' | 'map';
/** One line on what a mode asks of its pilots, for the vote and the main menu. */
export const MODE_BLURB: Record<GameMode, string> = {
  tdm: 'Two sides. First to 30 kills.',
  ffa: 'All against all. First to 15.',
  gw: 'Destroy the enemy bases and HQ.',
  practice: 'A quiet range with training drones.',
  xmas: 'Escort Santa\'s sleigh home.',
};
/** Team Deathmatch and Ground War are fought between two sides; so is the Christmas event, with every pilot on the same one. */
export const isTeamMode = (m: string | undefined): boolean => m === 'tdm' || m === 'gw' || m === 'xmas';
export const MODE_NAME: Record<GameMode, string> = { tdm: 'Team Deathmatch', ffa: 'Free-for-All', gw: 'Ground War', practice: 'Practice', xmas: 'Operation: Save Santa' };
export type Phase = 'warmup' | 'playing' | 'ended';
/** 'crash': the aircraft flew into something. 'ram': caught in the blast of somebody else's crash. */
export type Weapon = 'gun' | 'missile' | 'bomb' | 'shell' | 'aa' | 'crash' | 'boundary' | 'ram';
export type RewardReason = 'kill' | 'assist' | 'target' | 'bomb' | 'complex' | 'streak' | 'multi' | 'win' | 'match' | 'death' | 'thief' | 'ship';

export const MSG_INPUT = 1;
export const MSG_SNAPSHOT = 2;

export const BTN_FIRE = 1;
export const BTN_MISSILE = 2;
export const BTN_BRAKE = 4;
export const BTN_RELOAD = 8;
export const BTN_BOMB = 16;
/** Set while the pilot has aim assist switched on; the server decides whether a shot qualifies. */
export const BTN_ASSIST = 32;
export const BTN_FLARE = 64;
/** Afterburner (interceptors). */
export const BTN_BOOST = 128;

/** Airfield resupply states sent to the pilot. */
export const SUPPLY_NONE = 0, SUPPLY_ACTIVE = 1, SUPPLY_FAST = 2, SUPPLY_HIGH = 3, SUPPLY_COMBAT = 4, SUPPLY_FULL = 5;

export const PF_FIRING = 1;
export const PF_PROTECTED = 2;
export const PF_BRAKE = 4;
export const PF_BOOST = 8;

export const NO_TARGET = 255;

/** Roster flag bits. */
export const RF_DRONE = 1;
export const RF_OFFLINE = 2;
/** The aircraft everyone is there to protect (Santa's sleigh in the Christmas event). */
export const RF_VIP = 4;

export interface RoomInfo {
  code: string; name: string; mode: GameMode; players: number; max: number; phase: Phase; timeLeft: number; isPublic: boolean;
  /** AI pilots currently filling the room. */
  bots?: number;
  /** Which battle map (index into MAP_INFO). */
  map?: number;
}
export interface MatchInfo {
  code: string; name: string; isPublic: boolean; mode: GameMode; phase: Phase;
  /** Room clock time (ms) at which the current phase ends. */
  endsAt: number;
  scoreLimit: number; teamScores: [number, number];
  /** Winning team (team modes) or player id (FFA); -1 for none/draw. */
  winner: number;
  /** Which battle map the room is on (index into MAP_INFO). */
  map?: number;
  /**
   * On the results screen: the vote for the next round. `stage` is 'mode' for the first half and 'map' for the
   * second; `ends` is the room clock time at which the stage closes; `modes` are on offer, `mode` the one that won;
   * `maps` are on offer for it; `n` counts the votes for each option of the current stage, in the order offered.
   */
  vote?: { stage: VoteStage; ends: number; modes: GameMode[]; mode?: GameMode; maps?: number[]; n: number[] };
  /** Ground War: each side's remaining military strength in percent, and whether its headquarters can be attacked yet. */
  gw?: { s: [number, number]; open: [boolean, boolean] };
}
/** [id, name, team, aircraft, kills, deaths, assists, score, ping, flags, skin, rank, squadron tag, worn title and trail (see packWorn)] */
export type RosterRow = [number, string, number, number, number, number, number, number, number, number, number, number, string?, number?];

export type GameEvent =
  | { k: 'hit'; a: number; v: number; d: number; x: number; y: number; z: number }
  | { k: 'kill'; killer: number; victim: number; assists: number[]; w: Weapon }
  | { k: 'boom'; x: number; y: number; z: number; s: number }
  /** An aircraft has crashed at (x, y, z): `r` is its blast radius in metres, `w` 1 when it went into the water. */
  | { k: 'crash'; x: number; y: number; z: number; r: number; w: number }
  | { k: 'launch'; id: number; x: number; y: number; z: number }
  | { k: 'spawn'; id: number }
  /** Christmas event: raid `n` (1-based) has set out for the sleigh. */
  | { k: 'wave'; n: number }
  /** Christmas Spirit used by `id`: the friendly aircraft it healed. */
  | { k: 'spirit'; id: number; ids: number[] }
  | { k: 'start' }
  /** A bomb was released; clients fly it locally from this state until the matching boom. */
  | { k: 'bomb'; id: number; o: number; x: number; y: number; z: number; vx: number; vy: number; vz: number; /** 1 = a shell from a naval cannon. */ s?: number }
  /** Ground target `id` now has `hp` percent of its health left. */
  | { k: 'tgt'; id: number; hp: number }
  | { k: 'tdead'; id: number; by: number; w: Weapon }
  | { k: 'tup'; id: number }
  /** Every target of a military site has been destroyed; `by` struck the final blow. */
  | { k: 'site'; id: number; by: number }
  | { k: 'flak'; x: number; y: number; z: number }
  | { k: 'coin'; id: number; n: number; why: RewardReason }
  /** A pilot's run of kills without dying reached n. */
  | { k: 'streak'; id: number; n: number }
  /** A flare released by aircraft `o`; clients fly it locally with the shared flare constants. */
  | { k: 'flare'; id: number; o: number; x: number; y: number; z: number; vx: number; vy: number; vz: number }
  /** A missile fired by `by` was drawn away from aircraft `o` by a flare. */
  | { k: 'decoy'; o: number; by: number }
  /** Pilot `id` has destroyed `n` ground targets in one bombing run (sent at each bonus level). */
  | { k: 'multi'; id: number; n: number };

import type { MissionsView } from './missions.ts';
import type { SkinState } from './skins.ts';
export interface PlayerStats {
  kills: number; deaths: number; assists: number; targets: number; wins: number; matches: number; earned: number;
  /** Full kills on real, active pilots (never AI, parked or farmed aircraft). */
  pvp: number;
  /** Longest run of kills without dying. */
  best: number;
  xp: number;
  /** Multi-target destruction bonuses earned (absent in saves from before they existed). */
  multi?: number;
  /** Ground War matches won, and enemy sites the pilot helped to destroy in Ground War (absent until there are some). */
  gw?: number; obj?: number;
}
/** Server-owned progression. `save` is a signed copy the browser stores and hands back next time. */
export interface ProfileMessage {
  coins: number;
  /** Upgrade levels per aircraft key. */
  up: Record<string, number[]>;
  stats: PlayerStats;
  save: string;
  /** False when the server cannot keep progress across restarts. */
  persist: boolean;
  /** Today's missions with this player's progress. */
  missions?: MissionsView;
  /** Paint schemes per aircraft key: [bitmask of owned skins, equipped skin]. */
  skins?: SkinState;
  /** Present when signed in to an account: progress then lives in the server's database, and `save` is empty. */
  acct?: { name: string };
  /** True when this server offers accounts and leaderboards. */
  accounts?: boolean;
  /** Keys of the aircraft this pilot has unlocked (the free ones are never listed). */
  air?: string[];
  /** Per-aircraft records by aircraft key: [kills, deaths, ground targets, XP]. */
  pa?: Record<string, number[]>;
  /** Rank cosmetics worn: [title, trail, banner] (absent from servers older than rank rewards). */
  cos?: number[];
  /** For a guest whose callsign is a registered pilot's username: the name they fly under online instead. */
  call?: string;
  /** Present only for the game's developer: shows the tools that the server will open for that account alone. */
  dev?: boolean;
}

export type ServerMessage =
  | { t: 'hello'; v: number }
  | { t: 'welcome'; id: number; token: string; code: string; name: string; mode: GameMode; isPublic: boolean; map?: number }
  | { t: 'rooms'; rooms: RoomInfo[] }
  | { t: 'roster'; p: RosterRow[] }
  /** The pilot's party leader has entered a room: follow them in. */
  | { t: 'follow'; code: string; by: string }
  /** Something changed among the pilot's friends, party or squadron: the menu should look again. */
  | { t: 'social'; k?: 'party' | 'friend' | 'squad'; from?: string }
  | ({ t: 'match' } & MatchInfo)
  | { t: 'ev'; e: GameEvent[] }
  | { t: 'pong'; c: number }
  /** Health percent of every ground target (0 = destroyed), sent on joining and at match start. */
  | { t: 'targets'; s: number[] }
  /** Aircraft and upgrade levels the server applied at this player's latest spawn. */
  | { t: 'loadout'; a: number; lv: number[]; /** Why the warship asked for was not given: 1 = no sea to sail in this match, 2 = the side already has its limit at sea. */ no?: number }
  /** A gun lock the room does not allow (too far for the range bought, not an enemy, over time): the client lets go. */
  | { t: 'gunlock'; id: number }
  /**
   * Christmas event, twice a second: Santa's player id, health and full health, metres flown and the
   * length of the route, the wave now attacking (1-based, 0 before the first) of `waves`, and raiders left in it.
   */
  | { t: 'xmas'; id: number; hp: number; max: number; d: number; len: number; w: number; waves: number; left: number }
  /** The server has just added an event aircraft to this pilot's profile. */
  | { t: 'unlocked'; key: string }
  /** The pilot has just been promoted to `rank`; `coins` is the bonus already added to their profile. */
  | { t: 'promoted'; rank: number; coins: number }
  | ({ t: 'profile' } & ProfileMessage)
  /** The session presented with `hello` could not be used: it ended, or the account service is not answering. */
  | { t: 'acct'; state: 'expired' | 'unavailable' }
  /** A chat message for this pilot: the sender's player id and callsign, the channel (0 = everyone in the match, 1 = the sender's team) and the text, already moderated. Plain text. */
  | { t: 'chat'; id: number; n: string; ch: number; m: string }
  /** A note about chat for this pilot alone: why a message was not sent, or that a report was received (a key of CHAT_NOTES). */
  | { t: 'chatno'; why: string }
  | { t: 'error'; msg: string };

export interface InputPacket {
  seq: number;
  /** Room clock time the client was rendering other aircraft at (for lag compensation). */
  viewTime: number;
  pitch: number; yaw: number; roll: number; throttle: number;
  buttons: number;
  target: number;
  /** Warships: where the weapons point, as a compass heading and an elevation, radians. Aircraft leave both out. */
  aimYaw?: number; aimPitch?: number;
}

const q8 = (v: number): number => Math.round(clamp(v, -1, 1) * 127);
const i16 = (v: number): number => clamp(Math.round(v), -32768, 32767);
const u8f = (v: number): number => Math.round(clamp(v, 0, 1) * 255);

/** Rounds controls exactly as the wire format does, so client prediction matches the server bit for bit. */
export function quantizeInput(p: InputPacket): InputPacket {
  p.pitch = q8(p.pitch) / 127;
  p.yaw = q8(p.yaw) / 127;
  p.roll = q8(p.roll) / 127;
  p.throttle = u8f(p.throttle) / 255;
  return p;
}

const INPUT_BYTES = 19;
const wrapPi = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

export function encodeInput(p: InputPacket): ArrayBuffer {
  const buf = new ArrayBuffer(INPUT_BYTES);
  const v = new DataView(buf);
  v.setUint8(0, MSG_INPUT);
  v.setUint32(1, p.seq >>> 0, true);
  v.setUint32(5, Math.max(0, p.viewTime) >>> 0, true);
  v.setInt8(9, q8(p.pitch));
  v.setInt8(10, q8(p.yaw));
  v.setInt8(11, q8(p.roll));
  v.setUint8(12, u8f(p.throttle));
  v.setUint8(13, p.buttons & 0xff);
  v.setUint8(14, p.target & 0xff);
  v.setInt16(15, i16((wrapPi(p.aimYaw ?? 0) / Math.PI) * 32767), true);
  v.setInt16(17, i16(((p.aimPitch ?? 0) / (Math.PI / 2)) * 32767), true);
  return buf;
}

export function decodeInput(v: DataView): InputPacket | null {
  if (v.byteLength !== INPUT_BYTES || v.getUint8(0) !== MSG_INPUT) return null;
  return {
    seq: v.getUint32(1, true),
    viewTime: v.getUint32(5, true),
    pitch: v.getInt8(9) / 127,
    yaw: v.getInt8(10) / 127,
    roll: v.getInt8(11) / 127,
    throttle: v.getUint8(12) / 255,
    buttons: v.getUint8(13),
    target: v.getUint8(14),
    aimYaw: (v.getInt16(15, true) / 32767) * Math.PI,
    aimPitch: (v.getInt16(17, true) / 32767) * (Math.PI / 2),
  };
}

export interface PlaneSnap {
  id: number; flags: number; aircraft: number;
  x: number; y: number; z: number;
  qx: number; qy: number; qz: number; qw: number;
  vx: number; vy: number; vz: number;
  /** Health as a 0..1 fraction. */
  hp: number;
  throttle: number; pitch: number; yaw: number; roll: number;
}
export interface MissileSnap {
  id: number; owner: number; target: number;
  x: number; y: number; z: number; vx: number; vy: number; vz: number;
}
/** Full-precision state of the receiving player's own aircraft, used for prediction reconciliation. */
export interface OwnState {
  pos: Vector3; quat: Quaternion; vel: Vector3; ang: Vector3; throttle: number;
  hp: number; ammo: number;
  /** Fraction of the reload still remaining (0 = ready). */
  reload: number;
  /** Per-pylon cooldown fraction remaining (0 = ready). */
  pylons: number[];
  missiles: number; bombs: number;
  /** Fraction of the next bomb's re-arm time remaining (0 = full). */
  bombRegen: number;
  /** Flares left, and the fraction of the release cooldown remaining (0 = ready). */
  flares: number; flareCd: number;
  /** Airfield resupply state (one of the SUPPLY_ codes). */
  supply: number;
  /** Afterburner: fraction of the burn left while lit (else 0), and fraction of the cool-down left (0 = ready). */
  boost: number; boostCd: number;
}
export interface OwnSnap {
  /** pos(3) quat(4) vel(3) ang(3) throttle(1) */
  f: Float32Array;
  hp: number; ammo: number; reload: number; pylons: number[];
  missiles: number; bombs: number; bombRegen: number;
  flares: number; flareCd: number; supply: number;
  boost: number; boostCd: number;
}
export interface Snapshot {
  time: number; tick: number; ack: number;
  own: OwnSnap | null;
  planes: PlaneSnap[];
  missiles: MissileSnap[];
}
export interface SnapshotBody { bytes: Uint8Array; planes: number; missiles: number }

const HEADER_BYTES = 16;
const OWN_BYTES = 74;
const PLANE_BYTES = 34;
const MISSILE_BYTES = 22;

/** Encodes the part of a snapshot that is identical for every recipient (done once per tick). */
export function encodeBody(planes: PlaneSnap[], missiles: MissileSnap[]): SnapshotBody {
  const np = Math.min(planes.length, 255), nm = Math.min(missiles.length, 255);
  const bytes = new Uint8Array(np * PLANE_BYTES + nm * MISSILE_BYTES);
  const v = new DataView(bytes.buffer);
  let o = 0;
  for (let i = 0; i < np; i++) {
    const p = planes[i];
    v.setUint8(o, p.id); v.setUint8(o + 1, p.flags); v.setUint8(o + 2, p.aircraft);
    v.setFloat32(o + 3, p.x, true); v.setFloat32(o + 7, p.y, true); v.setFloat32(o + 11, p.z, true);
    v.setInt16(o + 15, i16(p.qx * 32767), true); v.setInt16(o + 17, i16(p.qy * 32767), true);
    v.setInt16(o + 19, i16(p.qz * 32767), true); v.setInt16(o + 21, i16(p.qw * 32767), true);
    v.setInt16(o + 23, i16(p.vx * 10), true); v.setInt16(o + 25, i16(p.vy * 10), true); v.setInt16(o + 27, i16(p.vz * 10), true);
    v.setUint8(o + 29, u8f(p.hp)); v.setUint8(o + 30, u8f(p.throttle));
    v.setInt8(o + 31, q8(p.pitch)); v.setInt8(o + 32, q8(p.yaw)); v.setInt8(o + 33, q8(p.roll));
    o += PLANE_BYTES;
  }
  for (let i = 0; i < nm; i++) {
    const m = missiles[i];
    v.setUint16(o, m.id, true); v.setUint8(o + 2, m.owner); v.setUint8(o + 3, m.target);
    v.setFloat32(o + 4, m.x, true); v.setFloat32(o + 8, m.y, true); v.setFloat32(o + 12, m.z, true);
    v.setInt16(o + 16, i16(m.vx * 10), true); v.setInt16(o + 18, i16(m.vy * 10), true); v.setInt16(o + 20, i16(m.vz * 10), true);
    o += MISSILE_BYTES;
  }
  return { bytes, planes: np, missiles: nm };
}

export function encodeSnapshot(time: number, tick: number, ack: number, own: OwnState | null, body: SnapshotBody): Uint8Array {
  const out = new Uint8Array(HEADER_BYTES + (own ? OWN_BYTES : 0) + body.bytes.length);
  const v = new DataView(out.buffer);
  v.setUint8(0, MSG_SNAPSHOT);
  v.setUint8(1, own ? 1 : 0);
  v.setUint32(2, time >>> 0, true);
  v.setUint32(6, tick >>> 0, true);
  v.setUint32(10, ack >>> 0, true);
  v.setUint8(14, body.planes);
  v.setUint8(15, body.missiles);
  let o = HEADER_BYTES;
  if (own) {
    const f = [
      own.pos.x, own.pos.y, own.pos.z, own.quat.x, own.quat.y, own.quat.z, own.quat.w,
      own.vel.x, own.vel.y, own.vel.z, own.ang.x, own.ang.y, own.ang.z, own.throttle,
    ];
    for (let i = 0; i < 14; i++) v.setFloat32(o + i * 4, f[i], true);
    o += 56;
    v.setUint16(o, clamp(Math.ceil(own.hp), 0, 65535), true);
    v.setUint16(o + 2, clamp(own.ammo, 0, 65535), true);
    v.setUint8(o + 4, u8f(own.reload));
    v.setUint8(o + 5, Math.min(own.pylons.length, 4));
    for (let i = 0; i < 4; i++) v.setUint8(o + 6 + i, u8f(own.pylons[i] ?? 0));
    v.setUint8(o + 10, clamp(own.missiles, 0, 255)); v.setUint8(o + 11, clamp(own.bombs, 0, 255)); v.setUint8(o + 12, u8f(own.bombRegen));
    v.setUint8(o + 13, clamp(own.flares, 0, 255)); v.setUint8(o + 14, u8f(own.flareCd)); v.setUint8(o + 15, clamp(own.supply, 0, 255));
    v.setUint8(o + 16, u8f(own.boost)); v.setUint8(o + 17, u8f(own.boostCd));
    o += 18;
  }
  out.set(body.bytes, o);
  return out;
}

export function decodeSnapshot(data: ArrayBuffer | Uint8Array): Snapshot | null {
  const v = data instanceof Uint8Array ? new DataView(data.buffer, data.byteOffset, data.byteLength) : new DataView(data);
  if (v.byteLength < HEADER_BYTES || v.getUint8(0) !== MSG_SNAPSHOT) return null;
  const hasOwn = (v.getUint8(1) & 1) !== 0;
  const np = v.getUint8(14), nm = v.getUint8(15);
  if (v.byteLength !== HEADER_BYTES + (hasOwn ? OWN_BYTES : 0) + np * PLANE_BYTES + nm * MISSILE_BYTES) return null;
  const snap: Snapshot = {
    time: v.getUint32(2, true), tick: v.getUint32(6, true), ack: v.getUint32(10, true),
    own: null, planes: [], missiles: [],
  };
  let o = HEADER_BYTES;
  if (hasOwn) {
    const f = new Float32Array(14);
    for (let i = 0; i < 14; i++) f[i] = v.getFloat32(o + i * 4, true);
    o += 56;
    const n = v.getUint8(o + 5);
    const pylons: number[] = [];
    for (let i = 0; i < n; i++) pylons.push(v.getUint8(o + 6 + i) / 255);
    snap.own = {
      f, hp: v.getUint16(o, true), ammo: v.getUint16(o + 2, true), reload: v.getUint8(o + 4) / 255, pylons,
      missiles: v.getUint8(o + 10), bombs: v.getUint8(o + 11), bombRegen: v.getUint8(o + 12) / 255,
      flares: v.getUint8(o + 13), flareCd: v.getUint8(o + 14) / 255, supply: v.getUint8(o + 15),
      boost: v.getUint8(o + 16) / 255, boostCd: v.getUint8(o + 17) / 255,
    };
    o += 18;
  }
  for (let i = 0; i < np; i++) {
    snap.planes.push({
      id: v.getUint8(o), flags: v.getUint8(o + 1), aircraft: v.getUint8(o + 2),
      x: v.getFloat32(o + 3, true), y: v.getFloat32(o + 7, true), z: v.getFloat32(o + 11, true),
      qx: v.getInt16(o + 15, true) / 32767, qy: v.getInt16(o + 17, true) / 32767,
      qz: v.getInt16(o + 19, true) / 32767, qw: v.getInt16(o + 21, true) / 32767,
      vx: v.getInt16(o + 23, true) / 10, vy: v.getInt16(o + 25, true) / 10, vz: v.getInt16(o + 27, true) / 10,
      hp: v.getUint8(o + 29) / 255, throttle: v.getUint8(o + 30) / 255,
      pitch: v.getInt8(o + 31) / 127, yaw: v.getInt8(o + 32) / 127, roll: v.getInt8(o + 33) / 127,
    });
    o += PLANE_BYTES;
  }
  for (let i = 0; i < nm; i++) {
    snap.missiles.push({
      id: v.getUint16(o, true), owner: v.getUint8(o + 2), target: v.getUint8(o + 3),
      x: v.getFloat32(o + 4, true), y: v.getFloat32(o + 8, true), z: v.getFloat32(o + 12, true),
      vx: v.getInt16(o + 16, true) / 10, vy: v.getInt16(o + 18, true) / 10, vz: v.getInt16(o + 20, true) / 10,
    });
    o += MISSILE_BYTES;
  }
  return snap;
}

const BLOCKED = /(fuck|shit|bitch|cunt|nigg|fag|dick|cock|pussy|slut|whore|rape|nazi|hitler)/i;

/** Player and room names are shown to everyone, so they are restricted to plain characters and filtered. */
export function sanitizeName(raw: unknown, fallback = 'Pilot', max = 16): string {
  let s = typeof raw === 'string' ? raw : '';
  s = s.replace(/[^\p{L}\p{N} _.-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, max);
  const plain = s.toLowerCase().replace(/[1!|]/g, 'i').replace(/3/g, 'e').replace(/[4@]/g, 'a').replace(/0/g, 'o')
    .replace(/[5$]/g, 's').replace(/[^a-z]/g, '');
  if (s.length < 2 || BLOCKED.test(plain)) s = `${fallback} ${Math.floor(100 + Math.random() * 900)}`;
  return s;
}
