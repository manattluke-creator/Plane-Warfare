/**
 * Plane Warfare multiplayer server: a single small Node process (HTTP health check + WebSockets).
 * Runs TypeScript directly (`node server/index.ts`, Node >= 22.18). Configuration comes from
 * environment variables only; PROFILE_SECRET (never committed) signs players' saved progress.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { CH_ALL, CH_TEAM, ChatLimiter, moderate, tidy, type ChatNote } from '../src/shared/chat.ts';
import { AIRCRAFT, UPGRADE_CATS, cleanLevels, grantEvent, ownsAircraft, upgradeCost, upgradeFits, upgradeMax } from '../src/shared/aircraft.ts';
import {
  MODE_NAME, PROTOCOL_VERSION, sanitizeName,
  type GameMode, type RewardReason, type ServerMessage,
} from '../src/shared/protocol.ts';
import { DAY_MS, claimMission, dayOf, missionsView, msToReset, rollMissions } from '../src/shared/missions.ts';
import { SKINS, ownsSkin, skinLocked, validSkin } from '../src/shared/skins.ts';
import { GameRoom, MAX_PLAYERS, TICK_MS } from '../src/shared/room.ts';
import { BATTLE_MAPS, MAP_INFO, battleMap } from '../src/shared/map.ts';
import { XMAS, xmasOpen } from '../src/shared/xmas.ts';
import { DEFAULT_PREFS, isSquadBoard, type FriendRow, type PartyView, type Presence, type SocialState } from '../src/shared/social.ts';
import { BOARD_PAGE, BOARD_SIZE, KD_MIN_MATCHES, isBoard, isSpan, type BoardPage, type BoardRow } from '../src/shared/boards.ts';
import { COSMETIC_KINDS, RANKS, canWear, packWorn, promoCoins, rankIndex, type CosmeticKind } from '../src/shared/ranks.ts';
import { countModes } from '../src/shared/popularity.ts';
import { Accounts, ApiError, type Session } from './accounts.ts';
import { Activity, type EndHow } from './activity.ts';
import { CODE_MAX, CODE_MIN, DevGate, IDLE_MS } from './devaccess.ts';
import { migrate, openDb, type Sql } from './db.ts';
import { Parties } from './party.ts';
import { Social, type Who } from './social.ts';
import { accountFrom, credit, earnCoins, freshProfile, mergeGuest, profileBody, profileFrom, rollPeriods, weekOf, type Profile } from './profile.ts';

const PORT = Number(process.env.PORT ?? 8080);
const MAX_ROOMS = Number(process.env.MAX_ROOMS ?? 40);
const MAX_CLIENTS = Number(process.env.MAX_CLIENTS ?? 300);
/** AI pilots fill quiet rooms unless BOTS=0 (a switch for the operator; nothing to pay for either way). */
const BOTS = process.env.BOTS !== '0';
/** Optional comma-separated list of allowed browser origins; empty allows any. */
const ORIGINS = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const EMPTY_ROOM_MS = 60_000;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

interface Client {
  ws: WebSocket; name: string; aircraft: number;
  /** The callsign the browser asked for; `name` is the one actually flown under. */
  asked: string;
  room: GameRoom | null; pid: number;
  msgs: number; alive: boolean;
  /** Chat: this sender's allowance, their last few messages (kept only to go with a report), until when their chat is paused, who has reported them and how many reports they have made. */
  chat: ChatLimiter; said: string[]; chatOff: number; flags: Set<Client>; reports: number;
  profile: Profile | null; dirty: boolean;
  /** Requests are handled one at a time, in order, because signing in to an account waits for the database. */
  queue: Promise<void>; gone: boolean;
  /** The developer's activity log: this connection's session there, and how it ended when the server ended it. */
  sess: string | null; end: EndHow | ''; key: string;
}

// ---- progression ------------------------------------------------------------------------------
// Nobody needs an account. The server owns each guest's profile and hands the browser a signed copy
// to keep; on the next visit the browser presents it and the signature proves it is unmodified.
// Nothing is written to this server's (temporary) disk. Players who choose to register have the same
// profile kept in the database instead (see the accounts section below).

const PERSIST = !!process.env.PROFILE_SECRET;
const SECRET = process.env.PROFILE_SECRET || randomBytes(32).toString('hex');
if (!PERSIST) console.warn('PROFILE_SECRET is not set: saved progress will not survive a server restart.');
/** Latest known state of profiles seen since start-up; stops an older save being replayed while awake. */
const profiles = new Map<string, Profile>();

const mac = (body: string): Buffer => createHmac('sha256', SECRET).update(body).digest();

function signProfile(p: Profile): string {
  const body = Buffer.from(JSON.stringify({ v: 1, id: p.id, ...profileBody(p) })).toString('base64url');
  return `${body}.${mac(body).toString('base64url')}`;
}

/** The longest save accepted. A pilot with every aircraft bought, upgraded, painted and flown is about 4,000 characters. */
const SAVE_MAX = 12_000;

function readSave(save: unknown): Profile | null {
  if (typeof save !== 'string' || save.length > SAVE_MAX) return null;
  const [body, sig] = save.split('.');
  if (!body || !sig) return null;
  const given = Buffer.from(sig, 'base64url'), want = mac(body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const d = JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, unknown>;
    if (d.v !== 1 || typeof d.id !== 'string') return null;
    return profileFrom(d.id.slice(0, 32), d, today());
  } catch { return null; }
}

/**
 * The guest progress a save proves, as the server knows it now. Null when the save is not genuine,
 * or when that guest identity has already been moved into an account (its old saves are then void).
 */
function guestOf(save: unknown): Profile | null {
  const p = readSave(save);
  if (!p || accounts?.claimed.has(p.id)) return null;
  const known = profiles.get(p.id);
  return known && known.n >= p.n ? known : p;
}

function loadProfile(save: unknown): Profile {
  let p = guestOf(save);
  if (p && profiles.get(p.id) === p) return p;
  p ??= freshProfile(randomBytes(12).toString('base64url'), today());
  if (profiles.size > 20_000) profiles.clear();
  profiles.set(p.id, p);
  return p;
}

// ---- optional durable copy of every profile --------------------------------------------------
// The signed save in the player's browser already carries progress across server restarts. When a
// free Upstash Redis database is configured (two environment variables, see README), the server also
// keeps the newest save per player there, so a cleared or rolled-back browser save is brought back
// up to date. Nothing is written to Render's disk, which is wiped on every restart.
const KV_URL = (process.env.UPSTASH_REDIS_REST_URL ?? '').replace(/\/+$/, ''), KV_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN ?? '';
const STORE = PERSIST && /^https?:\/\//.test(KV_URL) && KV_TOKEN.length > 0;
const unsaved = new Set<Profile>();

async function kv(cmd: string[]): Promise<unknown> {
  const r = await fetch(KV_URL, {
    method: 'POST', headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd), signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`profile store answered ${r.status}`);
  return ((await r.json()) as { result?: unknown }).result;
}

function storeSoon(p: Profile): void { if (p.acct) unsavedAcct.add(p); else if (STORE) unsaved.add(p); }

async function flushStore(): Promise<void> {
  const batch = [...unsaved];
  unsaved.clear();
  for (const p of batch) {
    if (p.acct) continue; // became an account meanwhile: the database holds it now
    try { await kv(['SET', `pw:profile:${p.id}`, signProfile(p)]); } catch { unsaved.add(p); /* retried on the next flush */ }
  }
}

/** Brings a returning player's profile up to the stored copy when that one is newer. */
async function syncFromStore(c: Client): Promise<void> {
  const p = c.profile;
  if (!STORE || !p || p.acct) return;
  try {
    const kept = readSave(await kv(['GET', `pw:profile:${p.id}`]));
    if (!kept || kept.id !== p.id || kept.n <= p.n || c.profile !== p) return;
    p.n = kept.n; p.coins = kept.coins; p.stats = kept.stats; p.m = kept.m; p.o = kept.o; p.pa = kept.pa;
    for (const k of Object.keys(p.k)) delete p.k[k];
    Object.assign(p.k, kept.k);
    for (const k of Object.keys(p.up)) delete p.up[k]; // same object: a room may already hold it
    Object.assign(p.up, kept.up);
    sendProfile(c);
  } catch { /* the store is a backup; the signed save still works without it */ }
}

function sendProfile(c: Client): void {
  const p = c.profile;
  if (!p) return;
  c.dirty = false;
  newDay(p);
  send(c, {
    t: 'profile', coins: p.coins, up: p.up, stats: p.stats, save: p.acct ? '' : signProfile(p), persist: PERSIST,
    missions: missionsView(p.m, Date.now()), skins: p.k, air: p.o, pa: p.pa, cos: p.cos, accounts: !!accounts, acct: p.acct ? { name: p.acct.name } : undefined,
    call: !p.acct && accounts?.taken(c.asked) ? guestCall(c.asked) : undefined,
  });
}

/** Adds coins a profile earned (never coins it was merely handed back) to its lifetime and period totals. */
function earn(p: Profile, coins: number): void { earnCoins(p, coins, today()); }

/**
 * Records one thing a room paid a player for. Rooms only pay during real online matches, so this is
 * the single source of every coin, statistic, XP point and leaderboard figure.
 */
function reward(c: Client | undefined, coins: number, why: RewardReason, n = 0): void {
  const p = c?.profile;
  if (!c || !p) return;
  newDay(p);
  // The aircraft the pilot is flying (or was shot down in) takes the credit in the per-aircraft records.
  const def = c.room?.players.get(c.pid)?.def;
  const was = p.rp, xp = credit(p, coins, why, n, today(), { gw: c.room?.mode === 'gw', key: def?.key, cls: def?.cls });
  if (xp > 0) c.room?.setRank(c.pid, rankIndex(p.stats.xp));
  // A promotion: its coins are already in the profile; tell the pilot now rather than with the next batch.
  if (p.rp > was) { send(c, { t: 'promoted', rank: p.rp, coins: promoCoins(was, p.rp) }); sendProfile(c); }
  c.dirty = true;
  storeSoon(p);
}

/** The UTC day by this server's clock: the only clock daily missions ever use. */
function today(): number { return dayOf(Date.now()); }

/** Starts a new day of missions for a profile whose progress is from an earlier one; pays what was finished but unclaimed. */
function newDay(p: Profile): boolean {
  if (p.m.d >= today()) return false;
  const owed = rollMissions(p.m, today());
  if (owed > 0) earn(p, owed);
  p.n++;
  storeSoon(p);
  return true;
}

function claim(c: Client, i: unknown): void {
  const p = c.profile;
  if (!p) return;
  newDay(p);
  const coins = claimMission(p.m, i);
  if (coins > 0) {
    p.n++;
    earn(p, coins);
    storeSoon(p);
    void flushAccounts();
  }
  sendProfile(c);
}

/** Buys a paint scheme (once) or equips one that is already owned. Cosmetic only. */
function paint(c: Client, aircraft: unknown, skin: unknown): void {
  const p = c.profile, def = AIRCRAFT[Number(aircraft)];
  if (!p || !def || !validSkin(skin)) return;
  if (!ownsAircraft(def, p.o)) { send(c, { t: 'error', msg: `Unlock the ${def.name} before painting it.` }); return; }
  // A rank reward is never sold: it is free to wear from its rank upwards, and refused below it.
  if (skinLocked(SKINS[skin], rankIndex(p.stats.xp))) { send(c, { t: 'error', msg: `${SKINS[skin].name} is a reward for reaching ${RANKS[SKINS[skin].rank!].name}.` }); return; }
  if (!ownsSkin(p.k, def.key, skin)) {
    const cost = SKINS[skin].price;
    if (p.coins < cost) { send(c, { t: 'error', msg: 'Not enough coins for that paint scheme.' }); return; }
    p.coins -= cost;
    (p.k[def.key] ??= [1, 0])[0] |= 1 << skin;
  }
  (p.k[def.key] ??= [1, 0])[1] = skin;
  p.n++;
  sendProfile(c);
  storeSoon(p);
  void flushStore();
  void flushAccounts();
}

/** Wears a title, flight trail or profile banner the pilot's rank has opened (0 takes it off). Cosmetic only. */
function wear(c: Client, kind: unknown, id: unknown): void {
  const p = c.profile, i = COSMETIC_KINDS.indexOf(kind as CosmeticKind);
  if (!p || i < 0) return;
  if (!canWear(COSMETIC_KINDS[i], id, rankIndex(p.stats.xp))) { send(c, { t: 'error', msg: 'That reward belongs to a higher rank.' }); return; }
  if (p.cos[i] !== id) {
    p.cos[i] = id;
    p.n++;
    c.room?.setWorn(c.pid, packWorn(p.cos));
    storeSoon(p);
    void flushStore();
    void flushAccounts();
  }
  sendProfile(c);
}

/** Unlocks an aircraft or warship for good, for coins. Rank is never asked for. */
function unlock(c: Client, aircraft: unknown): void {
  const p = c.profile, def = AIRCRAFT[Number(aircraft)];
  if (!p || !def) return;
  if (ownsAircraft(def, p.o)) { sendProfile(c); return; }
  if (def.event) { send(c, { t: 'error', msg: `The ${def.name} cannot be bought: it is earned in its event.` }); return; }
  if (p.coins < def.price) { send(c, { t: 'error', msg: `Not enough coins for the ${def.name}.` }); return; }
  p.coins -= def.price;
  p.o.push(def.key);
  p.n++;
  sendProfile(c);
  storeSoon(p);
  void flushStore();
  void flushAccounts();
}

/** The aircraft a connection may fly: the one it asked for when its profile owns it, else the first free one. */
/**
 * Adds an event aircraft that a room says this pilot has just earned. Only this server ever does so, only
 * for an aircraft marked as an event reward, and once: a pilot who already has it is left exactly as they were.
 */
function grant(c: Client | undefined, key: string): void {
  const p = c?.profile;
  if (!c || !p || !grantEvent(p.o, key)) return;
  p.n++;
  send(c, { t: 'unlocked', key });
  sendProfile(c);
  storeSoon(p);
  void flushStore();
  void flushAccounts();
}

function allowed(c: Client, id: unknown): number {
  const def = AIRCRAFT[Number(id)];
  return def && ownsAircraft(def, c.profile?.o) ? def.id : 0;
}

function buy(c: Client, aircraft: unknown, cat: unknown): void {
  const p = c.profile, def = AIRCRAFT[Number(aircraft)], i = Number(cat);
  if (!p || !def || !Number.isInteger(i) || i < 0 || i >= UPGRADE_CATS.length) return;
  if (!ownsAircraft(def, p.o)) { send(c, { t: 'error', msg: `Unlock the ${def.name} before upgrading it.` }); return; }
  if (!upgradeFits(def, i)) { send(c, { t: 'error', msg: 'That upgrade does nothing for a warship.' }); return; }
  const levels = (p.up[def.key] ??= cleanLevels(null));
  while (levels.length < UPGRADE_CATS.length) levels.push(0); // a save from before a category existed
  const cost = upgradeCost(levels[i], i);
  if (levels[i] >= upgradeMax(i)) { send(c, { t: 'error', msg: 'That upgrade is already at its maximum level.' }); return; }
  if (p.coins < cost) { send(c, { t: 'error', msg: 'Not enough coins for that upgrade.' }); return; }
  p.coins -= cost; levels[i]++; p.n++;
  sendProfile(c);
  storeSoon(p);
  void flushStore();
  void flushAccounts();
}

// ---- accounts ---------------------------------------------------------------------------------
// Optional. With DATABASE_URL set (a free PostgreSQL database; see README) players may register a
// username and password; their progress is then kept in the database and follows them to any
// computer. Without it, or while the database cannot be reached, guests play exactly as before.

const DB_URL = process.env.DATABASE_URL ?? '';
let db: Sql | null = null;
let accounts: Accounts | null = null;
let social: Social | null = null;
/** The Developer Panel's lock: opened only by the code in DEV_ACCESS_CODE, never by an account. */
let gate: DevGate | null = null;
const activity = new Activity();
const parties = new Parties();
/** Usernames of accounts seen lately, so a party can be shown without asking the database. */
const callsigns = new Map<string, string>();
/** Account profiles in use, by account id: one object per account however many devices are signed in. */
const live = new Map<string, Profile>();
const lastUse = new Map<Profile, number>();
const loadingAcct = new Map<string, Promise<Profile | null>>();
const unsavedAcct = new Set<Profile>();
/** Profiles whose stored copy is being replaced by a transfer; ordinary saves wait until it is done. */
const frozen = new Set<Profile>();
let writes: Promise<void> = Promise.resolve();

/** Never lets a database address (which contains a password) reach the logs. */
const scrub = (e: unknown): string => String((e as Error)?.message ?? e).split(DB_URL || '\0').join('[database]').replace(/\/\/[^@\s/]*@/g, '//…@');

async function startAccounts(): Promise<void> {
  if (!DB_URL || accounts) return;
  try {
    db ??= await openDb(DB_URL);
    await migrate(db);
    const a = new Accounts(db);
    await a.init();
    const so = new Social(db);
    await so.init();
    so.onTags = retag;
    social = so;
    gate = new DevGate(db, SECRET, process.env.DEV_ACCESS_CODE);
    const why = { unset: 'No DEV_ACCESS_CODE is set', short: `DEV_ACCESS_CODE is shorter than ${CODE_MIN} characters`, long: `DEV_ACCESS_CODE is longer than ${CODE_MAX} characters`, '': '' }[gate.problem];
    console.log(why ? `${why}: the Developer Panel stays locked.` : 'DEV_ACCESS_CODE is set: the Developer Panel can be opened with it.');
    await activity.use(db);
    accounts = a;
    console.log('Accounts and leaderboards are on.');
  } catch (e) {
    console.error(`The account database is not answering (${scrub(e)}). Guests are unaffected; trying again in a minute.`);
    setTimeout(() => void startAccounts(), 60_000).unref();
  }
}

/** Writes changed account profiles to the database. Failures are kept and retried; nothing is dropped. */
function flushAccounts(): Promise<void> {
  writes = writes.then(async () => {
    if (!accounts) return;
    for (const p of [...unsavedAcct]) {
      if (frozen.has(p)) continue;
      unsavedAcct.delete(p);
      if (!p.acct) continue;
      try { await accounts.save(p.acct.id, profileBody(p), p.n); } catch { unsavedAcct.add(p); return; }
    }
  });
  return writes;
}

/**
 * The callsign a guest flies under. A registered pilot's username belongs to that pilot: it is the
 * name on the leaderboards, so a guest who asks for it gets a marked variant instead. Usernames
 * cannot contain a hyphen, so the variant is never somebody else's.
 */
function guestCall(name: string): string {
  if (!accounts?.taken(name)) return name;
  return name.length <= 10 ? `${name}-guest` : `${name.slice(0, 14)}-G`;
}

/** The one in-memory profile of an account, read from the database the first time it is needed. */
function accountProfile(s: Session): Promise<Profile | null> {
  const have = live.get(s.id);
  if (have) { lastUse.set(have, Date.now()); return Promise.resolve(have); }
  let job = loadingAcct.get(s.id);
  if (!job) {
    job = accounts!.load(s.id).then((row) => {
      if (!row) return null;
      const p = live.get(s.id) ?? accountFrom(s.id, row, row.profile, today());
      live.set(s.id, p);
      loadTag(p);
      lastUse.set(p, Date.now());
      return p;
    }).finally(() => loadingAcct.delete(s.id));
    loadingAcct.set(s.id, job);
  }
  return job;
}

/** Looks up an account's squadron tag and shows it wherever that pilot is flying. */
function loadTag(p: Profile): void {
  const a = p.acct;
  if (!a || !social) return;
  social.tagOf(a.id).then((tag) => {
    if (a.tag === tag) return;
    a.tag = tag;
    for (const c of clients) if (c.profile === p && c.room) c.room.setTag(c.pid, tag);
  }).catch(() => { /* the tag simply stays as it was */ });
}
function retag(ids: string[]): void { for (const id of ids) { const p = live.get(id); if (p) loadTag(p); } }

/** The connection each signed-in account is on (the one in a match, when it has several). */
function online(): Map<string, Client> {
  const m = new Map<string, Client>();
  for (const c of clients) { const id = c.profile?.acct?.id; if (id && (c.room || !m.has(id))) m.set(id, c); }
  return m;
}
/** Tells the menus of these accounts that something social changed, so they look again at once. */
function nudge(ids: Iterable<string>, k?: 'party' | 'friend' | 'squad', from?: string): void {
  const want = new Set(ids);
  if (want.size) for (const c of clients) { const id = c.profile?.acct?.id; if (id && want.has(id)) send(c, { t: 'social', k, from }); }
}

/** Everything the Squadron & Friends screen shows one pilot, with who is online filled in from the live connections. */
async function socialState(s: Session): Promise<SocialState> {
  const t = await social!.tiesOf(s.id), on = online();
  const row = (w: Who, friend: boolean, mate: boolean): FriendRow => {
    const c = on.get(w.id), prefs = w.prefs ?? DEFAULT_PREFS;
    const status: Presence = !c || !prefs.status || t.blockedBy.has(w.id) ? 'off' : c.room ? 'game' : 'on';
    const r: FriendRow = { name: w.name, status, friend, mate };
    if (status === 'game' && c?.room) {
      r.where = `${MODE_NAME[c.room.mode]} · ${MAP_INFO[c.room.map].name}`;
      r.joinable = friend && prefs.join && c.room.humanCount(true) < MAX_PLAYERS && c.room !== on.get(s.id)?.room;
    }
    return r;
  };
  const friendIds = new Set(t.friends.map((w) => w.id)), mateIds = new Set(t.mates.map((w) => w.id));
  const party = parties.get(s.id), name = (id: string): string => callsigns.get(id) ?? on.get(id)?.profile?.acct?.name ?? 'Pilot';
  const view: PartyView | null = party ? {
    leader: name(party.leader), invited: [...party.invited.keys()].map(name),
    members: party.members.map((id) => ({ name: name(id), status: (on.get(id)?.room ? 'game' : on.has(id) ? 'on' : 'off') as Presence })),
  } : null;
  return {
    friends: t.friends.map((w) => row(w, true, mateIds.has(w.id))), mates: t.mates.filter((w) => !friendIds.has(w.id)).map((w) => row(w, false, true)),
    inbound: t.inbound.map((w) => w.name), outbound: t.outbound.map((w) => w.name), blocked: t.blocked.map((w) => w.name), prefs: t.prefs,
    squad: t.squad ? { name: t.squad.name, tag: t.squad.tag, role: t.squad.role } : null, squadInvites: t.squadInvites,
    party: view, partyInvites: parties.invitesFor(s.id).map(name),
  };
}

/** Squadrons, friends and parties: every request acts for the signed-in pilot it came from, and for nobody else. */
async function socialApi(s: Session, so: Social, path: string, b: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const me: Who = { id: s.id, name: s.name };
  callsigns.set(s.id, s.name);
  if (callsigns.size > 5000) callsigns.clear();
  // Squadron figures count from the moment of joining to the moment of leaving, so progress is written first.
  if (/^sq\/(create|join|leave|invite|answer|kick)$/.test(path)) await flushAccounts();
  switch (path) {
    case 'friend': {
      const r = await so.befriend(me, b.name);
      nudge([r.other.id], 'friend', s.name);
      return { friends: r.friends, name: r.other.name };
    }
    case 'unfriend': nudge([(await so.unfriend(me, b.name)).id]); return {};
    case 'block': {
      const other = await so.block(me, b.name, b.on !== false);
      if (b.on !== false) {
        parties.decline(s.id, other.id); parties.decline(other.id, s.id);
        const mine = parties.get(s.id);
        if (mine && mine === parties.get(other.id)) nudge(parties.leave(s.id), 'party');
      }
      nudge([other.id]);
      return {};
    }
    case 'prefs': return { prefs: await so.setPrefs(me, b) };
    case 'sq/create': return { ...await so.create(me, b.name, b.tag, b.open) };
    case 'sq/join': {
      const r = await so.join(me, b.name);
      nudge(r.notify, 'squad', s.name);
      return { joined: r.joined, name: r.name };
    }
    case 'sq/forget': await so.forget(me, b.name); return {};
    case 'sq/leave': nudge(await so.leave(me)); return {};
    case 'sq/invite': nudge([(await so.invite(me, b.name)).id], 'squad', s.name); return {};
    case 'sq/answer': nudge([(await so.answer(me, b.name, b.ok === true)).id], 'squad'); return {};
    case 'sq/kick': nudge([(await so.kick(me, b.name)).id], 'squad'); return {};
    case 'sq/role': nudge([(await so.setRole(me, b.name, b.role)).id], 'squad'); return {};
    case 'sq/open': await so.setOpen(me, b.open); return {};
    case 'party/invite': {
      const to = await so.mayInvite(me, b.name);
      callsigns.set(to.id, to.name);
      if (!online().has(to.id)) throw new ApiError(409, 'That pilot is not online.');
      parties.invite(s.id, to.id);
      nudge([to.id], 'party', s.name);
      return {};
    }
    case 'party/accept': case 'party/decline': {
      // Invitations are named by the leader's username; the leader must still be one of this pilot's ties.
      const t = await so.tiesOf(s.id), want = String(b.name ?? '').toLowerCase();
      const from = [...t.friends, ...t.mates].find((w) => w.name.toLowerCase() === want);
      if (!from) throw new ApiError(404, 'That invitation is no longer open.');
      if (path === 'party/decline') { nudge(parties.decline(s.id, from.id)?.members ?? []); return {}; }
      const old = parties.leave(s.id);
      nudge([...old, ...parties.accept(s.id, from.id).members], 'party');
      return {};
    }
    case 'party/leave': nudge(parties.leave(s.id), 'party'); return {};
    case 'party/kick': {
      const p = parties.get(s.id), want = String(b.name ?? '').toLowerCase();
      const id = p && [...p.members, ...p.invited.keys()].find((m) => (callsigns.get(m) ?? '').toLowerCase() === want);
      if (!id) throw new ApiError(404, 'That pilot is not in your party.');
      nudge([id, ...parties.kick(s.id, id)], 'party');
      return {};
    }
  }
  return null;
}

/** Notes in the activity log who this connection now is. Signing in or out starts a session of its own. */
function track(c: Client): void {
  const p = c.profile;
  if (!p || c.gone) return;
  const key = p.acct ? `a:${p.acct.id}` : `g:${p.id}`;
  if (c.sess && c.key === key) { activity.rename(c.sess, c.name); return; }
  activity.end(c.sess, 'switch');
  c.key = key;
  c.sess = activity.begin(key, p.acct?.id ?? null, c.name);
}

/** Decides whose progress a connection plays for: the account its session token names, else the guest save. */
async function identify(c: Client, tok: unknown, save: unknown): Promise<void> {
  if (c.room) { sendProfile(c); return; } // never mid-match
  if (typeof tok === 'string' && tok) {
    let state: 'expired' | 'unavailable' = 'unavailable';
    if (accounts) {
      try {
        const s = await accounts.resolve(tok), p = s && await accountProfile(s);
        if (c.gone) return;
        if (s && p) { c.profile = p; c.name = s.name; track(c); sendProfile(c); return; }
        state = 'expired';
      } catch { /* the database is not answering: play as a guest for now, the account is untouched */ }
    }
    send(c, { t: 'acct', state });
  }
  c.profile = loadProfile(save);
  c.name = guestCall(c.asked);
  track(c);
  sendProfile(c);
  void syncFromStore(c);
}

const ipOf = (req: IncomingMessage): string => String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket.remoteAddress || '?';

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 24_576) { reject(new ApiError(413, 'That request is too large.')); req.destroy(); } else parts.push(chunk);
    });
    req.on('error', () => reject(new ApiError(400, 'The request was interrupted.')));
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(parts).toString() || '{}') as unknown;
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('not an object');
        resolve(v as Record<string, unknown>);
      } catch { reject(new ApiError(400, 'That request could not be read.')); }
    });
  });
}

/** One pilot's own line on a board, from the live profile (fresher than the stored copy). */
async function standing(a: Accounts, s: Session, rows: BoardRow[], board: BoardPage['board'], span: BoardPage['span']): Promise<BoardPage['me']> {
  const p = await accountProfile(s);
  if (!p) return null;
  rollPeriods(p, today());
  const t = span === 'all' ? p.stats : span === 'day' ? p.d! : p.w!;
  const v = board === 'kd' ? t.kills / Math.max(t.deaths, 1) : t[board] ?? 0;
  const ranked = board === 'kd' ? t.matches >= KD_MIN_MATCHES[span] && t.kills > 0 : v > 0;
  const at = rows.findIndex((r) => r.name === s.name);
  let rank = 0;
  if (ranked) rank = at >= 0 ? at + 1 : Math.max(await a.ahead(s.id, board, span, today(), v) + 1, rows.length >= BOARD_SIZE ? BOARD_SIZE + 1 : 0);
  return { name: s.name, xp: p.stats.xp, v, kills: t.kills, deaths: t.deaths, matches: t.matches, rank };
}

/** Puts a newly created or changed account profile in front of every connection that is playing on it. */
function announce(p: Profile): void {
  for (const c of clients) if (c.profile === p) { if (p.acct && !c.room) c.name = p.acct.name; sendProfile(c); }
}

/** The account and leaderboard web API. Every answer is JSON; refusals carry a message fit to show the player. */
async function api(req: IncomingMessage, path: string, query: URLSearchParams): Promise<Record<string, unknown>> {
  const a = accounts;
  if (!a) throw new ApiError(503, DB_URL ? 'Accounts are starting up. Please try again in a minute.' : 'Accounts are not switched on for this server.');
  const ip = ipOf(req);
  if (!a.allow(ip)) throw new ApiError(429, 'Too many requests. Please slow down.');
  const bearer = /^Bearer ([\w-]{20,64})$/.exec(String(req.headers.authorization ?? ''))?.[1] ?? '';
  if (path.startsWith('dev/')) return devApi(req, path);

  if (req.method === 'GET') {
    if (path === 'board') {
      const board = query.get('b'), span = query.get('t') ?? 'all';
      if (!isBoard(board) || !isSpan(span)) throw new ApiError(400, 'No such leaderboard.');
      const rows = await a.board(board, span, today()), pages = Math.max(1, Math.ceil(rows.length / BOARD_PAGE));
      const page = Math.min(pages, Math.max(1, Math.floor(Number(query.get('page')) || 1)));
      const s = bearer ? await a.resolve(bearer) : null;
      const now = Date.now(), resets = span === 'all' ? 0 : span === 'day' ? msToReset(now) : (weekOf(today()) * 7 - 3 + 7) * DAY_MS - now;
      const out: BoardPage = { board, span, page, pages, total: rows.length, rows: rows.slice((page - 1) * BOARD_PAGE, page * BOARD_PAGE), me: s ? await standing(a, s, rows, board, span) : null, resets };
      return { ...out };
    }
    if (path === 'pilot') {
      const card = await a.pilot(query.get('u'));
      if (!card) throw new ApiError(404, 'No pilot with that name was found.');
      return { ...card };
    }
    if (social && path === 'squads') {
      const board = query.get('b') ?? 'xp';
      if (!isSquadBoard(board)) throw new ApiError(400, 'No such leaderboard.');
      return { board, rows: await social.list(board, query.get('q') ?? '') };
    }
    if (social && path === 'squad') return { ...await social.card(query.get('n'), bearer ? (await a.resolve(bearer))?.id ?? '' : '') };
    if (social && path === 'social') return { ...await socialState(await a.need(bearer)) };
    if (social && path === 'find') return { names: await social.find((await a.need(bearer)).id, query.get('u')) };
    throw new ApiError(404, 'Not found.');
  }
  if (req.method !== 'POST') throw new ApiError(405, 'Not allowed.');
  const b = await readJson(req);
  if (social && /^(friend|unfriend|block|prefs|sq\/\w+|party\/\w+)$/.test(path)) {
    const out = await socialApi(await a.need(bearer), social, path, b);
    if (out) return out;
    throw new ApiError(404, 'Not found.');
  }
  switch (path) {
    case 'register': {
      // Guest progress moves into the new account only when there is some: an untouched guest is not worth the one allowed move.
      const g = guestOf(b.save), move = g && g.n > 0 ? g : null;
      const out = await a.register(ip, b.username, b.password, move ? { id: move.id, save: String(b.save) } : null, move ? profileBody(move) : null, profileBody(freshProfile('', today())));
      // A moved guest profile simply carries on as the account's, so any match in progress keeps counting.
      const p = out.migrated && move ? move : freshProfile(out.id, today());
      if (out.migrated && move) profiles.delete(move.id);
      p.id = out.id;
      p.acct = { id: out.id, name: out.name, created: Date.now(), moved: out.migrated };
      rollPeriods(p, today());
      live.set(out.id, p);
      lastUse.set(p, Date.now());
      if (out.migrated) { storeSoon(p); announce(p); void flushAccounts(); }
      return { token: out.token, name: out.name, recovery: out.recovery, migrated: out.migrated };
    }
    case 'login': {
      const out = await a.login(ip, b.username, b.password);
      return { token: out.token, name: out.name };
    }
    case 'recover': {
      const out = await a.recover(ip, b.username, b.code, b.password);
      return { token: out.token, name: out.name, recovery: out.recovery };
    }
    case 'logout':
      await a.logout(bearer, b.all === true);
      return {};
    case 'password':
      await a.changePassword(bearer, b.current, b.password);
      return {};
    case 'recovery':
      return { recovery: await a.newRecovery(bearer, b.password) };
    case 'delete': {
      const s = await a.remove(bearer, b.password), p = live.get(s.id);
      live.delete(s.id);
      // The account's friendships and membership went with it; a squadron it owned passes to its next pilot.
      nudge(parties.leave(s.id), 'party');
      social?.refresh();
      if (social) retag(await social.heal().catch(() => []));
      if (p) {
        unsavedAcct.delete(p);
        for (const c of clients) if (c.profile === p) { c.profile = loadProfile(null); send(c, { t: 'acct', state: 'expired' }); sendProfile(c); }
      }
      return {};
    }
    case 'me': {
      const s = await a.need(bearer), p = await accountProfile(s);
      if (!p?.acct) throw new ApiError(404, 'That account no longer exists.');
      const g = p.acct.moved ? null : guestOf(b.save);
      return { name: s.name, joined: p.acct.created, moved: p.acct.moved, guest: g && g.n > 0 ? { coins: g.coins, xp: g.stats.xp, kills: g.stats.kills } : null };
    }
    case 'transfer': {
      const s = await a.need(bearer), p = await accountProfile(s);
      if (!p?.acct) throw new ApiError(404, 'That account no longer exists.');
      if (p.acct.moved) throw new ApiError(409, 'This account has already taken in guest progress once.');
      const g = guestOf(b.save);
      if (!g) throw new ApiError(400, 'That guest progress cannot be moved: it is not a genuine save, or it has already been moved into an account.');
      if (g.n === 0) throw new ApiError(400, 'There is no guest progress on this browser to move.');
      // The combined progress is stored in the very statement that records the move; only then is it applied here.
      const copy = mergeGuest(accountFrom(s.id, { name: s.name, created: p.acct.created, guest: false }, JSON.parse(JSON.stringify(profileBody(p))) as Record<string, unknown>, today()), g);
      frozen.add(p);
      let done = false;
      try { done = await a.transfer(s.id, { id: g.id, save: String(b.save) }, profileBody(copy), copy.n); } finally { frozen.delete(p); }
      if (!done) throw new ApiError(409, 'That guest progress has already been moved into an account.');
      mergeGuest(p, g);
      p.acct.moved = true;
      profiles.delete(g.id);
      for (const c of clients) if (c.profile === g) c.profile = p;
      storeSoon(p);
      announce(p);
      a.refresh();
      void flushAccounts();
      return { coins: p.coins };
    }
  }
  throw new ApiError(404, 'Not found.');
}

/**
 * The address used to count wrong Developer Panel codes per network. The first X-Forwarded-For entry can be
 * written by the browser itself, so the edge proxy's own headers are used, else the connection.
 */
const netOf = (req: IncomingMessage): string => String(req.headers['cf-connecting-ip'] ?? req.headers['true-client-ip'] ?? '').trim() || req.socket.remoteAddress || '?';

/** The Developer Panel's requests: all POST, all answered only through the gate. Accounts play no part. */
async function devApi(req: IncomingMessage, path: string): Promise<Record<string, unknown>> {
  const g = gate;
  if (!g || req.method !== 'POST') throw new ApiError(404, 'Not found.');
  const b = await readJson(req);
  // `setup` says only why an unusable code cannot be used (missing, too short, too long), never anything about a usable one.
  if (path === 'dev/status') return { ready: g.ready, setup: g.problem, ...await g.status(b.device, netOf(req)) };
  if (path === 'dev/unlock') {
    if (!g.ready) throw new ApiError(503, 'The Developer Panel is not set up on this server.');
    const r = await g.unlock(b.device, netOf(req), b.code);
    return { ...r, idle: IDLE_MS };
  }
  if (path === 'dev/lock') { g.lock(b.token); return {}; }
  if (!g.check(b.token, b.device, b.act === true)) throw new ApiError(401, 'The Developer Panel is locked.');
  const q = (k: string): string => (typeof b[k] === 'string' ? String(b[k]).slice(0, 64) : ''), n = (k: string): number => Number(b[k]) || 0;
  if (path === 'dev/overview') return { ...await activity.overview(n('tz')), matches: matches() };
  if (path === 'dev/log') return { ...await activity.log({ q: q('q'), from: n('from'), to: n('to'), mode: q('mode'), kind: q('kind'), session: q('s'), before: n('before') }) };
  if (path === 'dev/sessions') return { ...await activity.sessions({ q: q('q'), who: q('who'), from: n('from'), to: n('to'), mode: q('mode'), before: n('before') }) };
  throw new ApiError(404, 'Not found.');
}

function serveApi(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): void {
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '86400');
  const origin = req.headers.origin;
  const done = (status: number, body: Record<string, unknown>): void => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  // Like game connections, account requests are only accepted from the game's own pages.
  if (origin && ORIGINS.length > 0 && !ORIGINS.includes(origin)) { done(403, { ok: false, error: 'Not allowed from this page.' }); return; }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  api(req, path, query).then((body) => done(200, { ok: true, ...body }), (e: unknown) => {
    if (e instanceof ApiError) { done(e.status, { ok: false, error: e.message }); return; }
    console.error(`account request failed: ${scrub(e)}`);
    done(503, { ok: false, error: 'The account service is not answering right now. Your progress is safe; please try again shortly.' });
  });
}

const clients = new Set<Client>();
const rooms = new Map<string, GameRoom>();
const members = new Map<GameRoom, Map<number, Client>>();
const emptySince = new Map<GameRoom, number>();
const tokens = new Map<string, { code: string; pid: number }>();
let publicCount = 0;

/** The rooms with somebody in them, each with the number of people connected to it (AI pilots are not people). */
function matches(): { mode: GameMode; map: number; isPublic: boolean; people: number }[] {
  const out: { mode: GameMode; map: number; isPublic: boolean; people: number }[] = [];
  for (const [room, list] of members) if (list.size > 0) out.push({ mode: room.mode, map: room.map, isPublic: room.isPublic, people: list.size });
  return out;
}

function send(c: Client, msg: ServerMessage): void {
  if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
}

function makeCode(): string {
  for (;;) {
    const bytes = randomBytes(5);
    let code = '';
    for (let i = 0; i < 5; i++) code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
    if (!rooms.has(code)) return code;
  }
}

/** Every room votes on its next mode and map after each round; a private room starts on the map its host chose. */
function createRoom(mode: GameMode, name: string, isPublic: boolean, bots = isPublic, map = 0): GameRoom | null {
  if (rooms.size >= MAX_ROOMS) return null;
  const list = new Map<number, Client>();
  const room = new GameRoom({
    code: makeCode(), name, mode, isPublic, bots: BOTS && bots, map,
    onReward: (pid, coins, why, n) => reward(list.get(pid), coins, why, n),
    onUnlock: (pid, key) => grant(list.get(pid), key),
    onRound: (m, at) => { for (const c of list.values()) activity.event(c.sess, 'round', m, at); },
  }, (pid, msg) => {
    const c = list.get(pid);
    if (c && c.ws.readyState === c.ws.OPEN) c.ws.send(msg);
  });
  rooms.set(room.code, room);
  members.set(room, list);
  return room;
}

function attach(c: Client, room: GameRoom, pid: number, token: string, back = false): void {
  c.room = room; c.pid = pid;
  members.get(room)!.set(pid, c);
  activity.event(c.sess, back ? 'rejoin' : 'join', room.mode, room.map);
  room.setUpgrades(pid, c.profile?.up ?? null);
  room.setSkins(pid, c.profile?.k ?? null);
  room.setRank(pid, rankIndex(c.profile?.stats.xp ?? 0));
  room.setWorn(pid, c.profile ? packWorn(c.profile.cos) : 0);
  room.setTag(pid, c.profile?.acct?.tag ?? '');
  emptySince.delete(room);
  send(c, { t: 'welcome', id: pid, token, code: room.code, name: room.name, mode: room.mode, isPublic: room.isPublic, map: room.map });
}

/** keepSlot = true parks the player for reconnection instead of removing them. */
function leaveRoom(c: Client, keepSlot: boolean): void {
  const room = c.room;
  if (!room) return;
  members.get(room)?.delete(c.pid);
  // A dropped connection is logged as the disconnection it is, with the match it was in.
  if (!c.gone) activity.event(c.sess, 'leave', room.mode, room.map);
  if (keepSlot) room.disconnect(c.pid);
  else {
    const p = room.players.get(c.pid);
    if (p) tokens.delete(p.token);
    room.removePlayer(c.pid);
  }
  c.room = null; c.pid = -1;
  // Reports and the lines kept for them belong to the room that was left.
  c.flags.clear(); c.said = [];
}

function joinRoom(c: Client, room: GameRoom): void {
  if (c.room === room) return;
  if (room.event && !xmasOpen()) { send(c, { t: 'error', msg: EVENT_OVER }); return; }
  leaveRoom(c, false);
  if (!c.profile?.acct) c.name = guestCall(c.name);
  const acct = c.profile?.acct?.id, party = acct ? parties.get(acct) : null;
  const p = room.addPlayer(c.name, (c.aircraft = allowed(c, c.aircraft)), false, acct ? parties.group(acct) : 0);
  if (!p) { send(c, { t: 'error', msg: 'That room is full.' }); return; }
  p.token = randomBytes(12).toString('base64url');
  tokens.set(p.token, { code: room.code, pid: p.id });
  attach(c, room, p.id, p.token);
  // A party goes where its leader goes: members waiting in the menu are asked to follow.
  if (party && party.leader === acct) for (const f of followers(c)) send(f, { t: 'follow', code: room.code, by: c.name });
}

/** The members of a leader's party who are connected and not in a match: they will follow the leader in. */
function followers(c: Client): Client[] {
  const acct = c.profile?.acct?.id, party = acct ? parties.get(acct) : null;
  if (!party || party.leader !== acct) return [];
  const on = online();
  return party.members.filter((m) => m !== acct).map((m) => on.get(m)).filter((f): f is Client => !!f && !f.room);
}

/** Joins the match a friend is flying in, when that friend allows it. Works for private rooms too, without revealing the code first. */
async function joinFriend(c: Client, rawName: unknown): Promise<void> {
  const id = c.profile?.acct?.id, want = String(rawName ?? '').toLowerCase();
  const t = id && social ? await social.tiesOf(id).catch(() => null) : null;
  const friend = t?.friends.find((w) => w.name.toLowerCase() === want);
  const room = friend && !t!.blockedBy.has(friend.id) && (friend.prefs ?? DEFAULT_PREFS).join && (friend.prefs ?? DEFAULT_PREFS).status ? online().get(friend.id)?.room : null;
  if (c.gone) return;
  if (!room) { send(c, { t: 'error', msg: 'That friend\'s match cannot be joined right now.' }); return; }
  joinRoom(c, room);
}

function quickPlay(c: Client, want: unknown): void {
  const mode = want === 'ffa' || want === 'tdm' || want === 'gw' ? want : null;
  const acct = c.profile?.acct?.id, party = acct ? parties.get(acct) : null;
  let best: GameRoom | null = null;
  // A party member who presses Quick Play goes to the match the party is already in.
  if (party) {
    const on = online();
    for (const m of party.members) { const r = on.get(m)?.room; if (m !== acct && r && r.humanCount(true) < r.capacity) { best = r; break; } }
  }
  // A leader needs a room with seats for everyone who will follow.
  const seats = 1 + followers(c).length;
  if (!best) for (const r of rooms.values()) {
    if (!r.isPublic || r.event || (mode && r.mode !== mode) || r.humanCount(true) + seats > MAX_PLAYERS) continue;
    if (!best || r.humanCount() > best.humanCount()) best = r;
  }
  // Each new public room opens on the next map in turn, so the maps are all in play across the server.
  best ??= createRoom(mode ?? 'tdm', `Public ${++publicCount}`, true, true, (publicCount - 1) % BATTLE_MAPS);
  if (best) joinRoom(c, best);
  else send(c, { t: 'error', msg: 'The server is full. Please try again in a minute.' });
}

const EVENT_OVER = `${XMAS.name} has ended. Thank you for flying! Every Santa Sleigh that was earned is kept.`;
let eventCount = 0;

/**
 * Into the Christmas event: a public escort that still has a good part of its journey ahead (so the newcomer can
 * earn the reward on it), or a new one; `alone` opens a private escort instead, for one pilot or a party with the code.
 */
function eventPlay(c: Client, alone: boolean): void {
  if (!xmasOpen()) { send(c, { t: 'error', msg: EVENT_OVER }); return; }
  const seats = 1 + followers(c).length;
  let best: GameRoom | null = null;
  if (!alone) for (const r of rooms.values()) {
    if (!r.event || !r.isPublic || r.humanCount(true) + seats > r.capacity || (r.phase === 'playing' && r.journey > 0.5)) continue;
    if (!best || r.humanCount() > best.humanCount()) best = r;
  }
  // The escort flies with its own wingmen; should the lobby later vote itself into another mode, a public one is filled like any other.
  best ??= createRoom('xmas', alone ? 'Santa escort' : `Santa escort ${++eventCount}`, !alone, !alone);
  if (best) joinRoom(c, best);
  else send(c, { t: 'error', msg: 'The server is full. Please try again in a minute.' });
}

function resume(c: Client, token: unknown): void {
  const rec = typeof token === 'string' ? tokens.get(token) : undefined;
  const room = rec && rooms.get(rec.code);
  const p = rec && room ? room.reconnect(rec.pid) : null;
  if (!rec || !room || !p) { send(c, { t: 'error', msg: 'Your session expired.' }); return; }
  leaveRoom(c, false);
  c.name = p.name;
  attach(c, room, p.id, p.token, true);
}

function onText(c: Client, text: string): void {
  let m: Record<string, unknown>;
  try { m = JSON.parse(text); } catch { return; }
  if (typeof m !== 'object' || m === null) return;
  if (m.t === 'ping') {
    c.room?.setPing(c.pid, Number(m.rtt));
    send(c, { t: 'pong', c: Number(m.c) || 0 });
    return;
  }
  c.queue = c.queue.then(() => (c.gone ? undefined : handle(c, m))).catch((e: unknown) => console.error(`request failed: ${scrub(e)}`));
}

async function handle(c: Client, m: Record<string, unknown>): Promise<void> {
  switch (m.t) {
    case 'hello':
      if (!c.room) c.name = c.asked = sanitizeName(m.name);
      c.aircraft = AIRCRAFT[Number(m.aircraft)] ? Number(m.aircraft) : 0;
      send(c, { t: 'hello', v: PROTOCOL_VERSION });
      await identify(c, m.tok, m.save);
      c.aircraft = allowed(c, c.aircraft);
      break;
    case 'list':
      send(c, { t: 'rooms', rooms: [...rooms.values()].filter((r) => r.isPublic).map((r) => r.info()) });
      break;
    case 'quick':
      quickPlay(c, m.mode);
      break;
    case 'event':
      eventPlay(c, m.alone === true);
      break;
    case 'create': {
      const room = createRoom(m.mode === 'ffa' ? 'ffa' : m.mode === 'gw' ? 'gw' : 'tdm', sanitizeName(m.name, 'Room', 24), m.pub === true, typeof m.bots === 'boolean' ? m.bots : m.pub === true, battleMap(m.map));
      if (room) joinRoom(c, room);
      else send(c, { t: 'error', msg: 'The server is full. Please try again in a minute.' });
      break;
    }
    case 'joinFriend':
      await joinFriend(c, m.name);
      break;
    case 'join': {
      const room = rooms.get(String(m.code ?? '').toUpperCase().trim());
      if (room) joinRoom(c, room);
      else send(c, { t: 'error', msg: 'No room with that code was found.' });
      break;
    }
    case 'resume':
      if (!c.profile) await identify(c, m.tok, m.save);
      if (!c.gone) resume(c, m.token);
      break;
    case 'buy':
      buy(c, m.a, m.cat);
      break;
    case 'unlock':
      unlock(c, m.a);
      break;
    case 'claim':
      claim(c, m.i);
      break;
    case 'skin':
      paint(c, m.a, m.s);
      break;
    case 'wear':
      wear(c, m.k, m.id);
      break;
    case 'leave':
      leaveRoom(c, false);
      break;
    case 'vote':
      c.room?.vote(c.pid, m.s, m.v);
      break;
    case 'chat':
      chat(c, m.ch, m.m);
      break;
    case 'report':
      report(c, m.id);
      break;
    case 'gunlock':
      c.room?.setGunLock(c.pid, Number(m.id));
      break;
    case 'aircraft':
      if (AIRCRAFT[Number(m.id)] && allowed(c, m.id) === Number(m.id)) {
        c.aircraft = Number(m.id);
        c.room?.setAircraft(c.pid, c.aircraft);
      }
      break;
  }
}

// ---- text chat --------------------------------------------------------------------------------
// Messages go only to the people in the sender's room, and on the team channel only to the sender's side.
// Everything is checked here: length, rate, slurs, threats and personal details. Nothing is stored; a
// sender's last few lines are held in memory only so that a report has something to show.

const CHAT_SUSPEND_MS = 10 * 60_000, CHAT_REPORTS = 3, CHAT_REPORT_LIMIT = 10;

function chat(c: Client, ch: unknown, raw: unknown): void {
  const room = c.room, p = room?.players.get(c.pid);
  if (!room || !p) return;
  const now = Date.now(), no = (why: ChatNote): void => send(c, { t: 'chatno', why });
  if (now < c.chatOff) { no('muted'); return; }
  const text = tidy(raw);
  if (!text) return;
  const limited = c.chat.check(now, text);
  if (limited) { no(limited); return; }
  const v = moderate(text);
  if (!v.ok) { if (v.why !== 'empty') no(v.why); return; }
  const team = Number(ch) === CH_TEAM;
  if (team && p.team < 0) { no('noteam'); return; }
  c.said.push(v.text);
  if (c.said.length > 5) c.said.shift();
  const msg = JSON.stringify({ t: 'chat', id: c.pid, n: c.name, ch: team ? CH_TEAM : CH_ALL, m: v.text } satisfies ServerMessage);
  for (const o of members.get(room)?.values() ?? []) {
    if (team && room.players.get(o.pid)?.team !== p.team) continue;
    if (o.ws.readyState === o.ws.OPEN) o.ws.send(msg);
  }
}

/** One player reports another in the same room. The report is logged for the operator; three different reporters pause that player's chat. */
function report(c: Client, id: unknown): void {
  const room = c.room, o = room ? members.get(room)?.get(Number(id)) : undefined;
  if (!room || !o || o === c || c.reports >= CHAT_REPORT_LIMIT) return;
  send(c, { t: 'chatno', why: 'reported' });
  if (o.flags.has(c)) return;
  c.reports++;
  o.flags.add(c);
  console.log(`chat report: room ${room.code}: ${JSON.stringify(c.name)} reported ${JSON.stringify(o.name)} (${o.profile?.acct ? 'registered' : 'guest'}); recent messages: ${JSON.stringify(o.said)}`);
  if (o.flags.size >= CHAT_REPORTS && Date.now() >= o.chatOff) {
    o.chatOff = Date.now() + CHAT_SUSPEND_MS;
    o.flags.clear();
    send(o, { t: 'chatno', why: 'muted' });
  }
}

function onMessage(c: Client, data: RawData, isBinary: boolean): void {
  // Inputs arrive 30 times a second; anything far beyond that is dropped, then disconnected.
  if (++c.msgs > 400) { c.ws.terminate(); return; }
  if (c.msgs > 120) return;
  if (isBinary) {
    if (!c.room || !(data instanceof Buffer)) return;
    c.room.receiveInput(c.pid, new DataView(data.buffer, data.byteOffset, data.byteLength));
  } else onText(c, data.toString());
}

const http = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  const url = new URL(req.url ?? '/', 'http://server');
  if (url.pathname.startsWith('/api/')) serveApi(req, res, url.pathname.slice(5), url.searchParams);
  else if (url.pathname === '/modes') {
    // Live popularity for the main menu: counts only, of people only.
    let on = 0;
    for (const c of clients) if (c.profile) on++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ...countModes(matches(), on, xmasOpen()) }));
  } else if (req.url === '/' || req.url === '/health') {
    let players = 0;
    for (const r of rooms.values()) players += r.humanCount();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, game: 'plane-warfare', v: PROTOCOL_VERSION, rooms: rooms.size, players, persist: PERSIST, store: STORE, accounts: !!accounts }));
  } else {
    res.writeHead(404);
    res.end();
  }
});

const wss = new WebSocketServer({
  server: http, path: '/ws', maxPayload: 16_384,
  verifyClient: ({ origin }: { origin: string }) => ORIGINS.length === 0 || ORIGINS.includes(origin),
});

wss.on('connection', (ws) => {
  if (clients.size >= MAX_CLIENTS) { ws.close(1013, 'Server full'); return; }
  const c: Client = { ws, name: 'Pilot', asked: 'Pilot', aircraft: 0, room: null, pid: -1, msgs: 0, alive: true, chat: new ChatLimiter(), said: [], chatOff: 0, flags: new Set(), reports: 0, profile: null, dirty: false, queue: Promise.resolve(), gone: false, sess: null, end: '', key: '' };
  clients.add(c);
  ws.on('message', (data, isBinary) => onMessage(c, data, isBinary));
  ws.on('pong', () => { c.alive = true; });
  ws.on('error', () => ws.terminate());
  ws.on('close', (code) => {
    c.gone = true;
    leaveRoom(c, true);
    clients.delete(c);
    // 1006 is a connection that vanished without saying goodbye; anything else was closed on purpose.
    activity.end(c.sess, c.end || (code === 1006 ? 'lost' : 'left'));
    c.sess = null;
    void flushStore(); void flushAccounts();
  });
});

// Fixed-rate simulation: catch up after a stall, but never spiral.
let last = performance.now(), acc = 0;
setInterval(() => {
  const now = performance.now();
  acc += now - last; last = now;
  let steps = 0;
  while (acc >= TICK_MS && steps < 4) {
    for (const r of rooms.values()) r.tick();
    acc -= TICK_MS; steps++;
  }
  if (steps === 4) acc = 0;
}, 5);

setInterval(() => { for (const c of clients) { c.msgs = 0; if (c.dirty) sendProfile(c); } }, 1000);
// Players who are connected when the UTC day changes get the new missions without reconnecting.
setInterval(() => { for (const c of clients) if (c.profile && c.profile.m.d < today()) sendProfile(c); }, 30_000);
setInterval(() => void flushStore(), 15_000);
setInterval(() => void flushAccounts(), 10_000);
setInterval(() => void activity.flush(), 30_000);
setInterval(() => { activity.purge().catch(() => { /* housekeeping only */ }); }, 6 * 3_600_000);
// Account profiles nobody is using any more are dropped from memory once they are safely stored.
setInterval(() => {
  const inUse = new Set<Profile>(), now = Date.now();
  for (const c of clients) if (c.profile) inUse.add(c.profile);
  for (const [id, p] of live) {
    if (inUse.has(p) || unsavedAcct.has(p) || frozen.has(p) || now - (lastUse.get(p) ?? 0) < 5 * 60_000) continue;
    live.delete(id);
    lastUse.delete(p);
  }
}, 60_000);
setInterval(() => { accounts?.tidy().catch(() => { /* housekeeping only */ }); }, 30 * 60_000);
setInterval(() => { const on = online(); nudge(parties.sweep((id) => on.has(id)), 'party'); social?.sweep(); }, 30_000);

setInterval(() => {
  const now = Date.now();
  for (const c of clients) {
    if (!c.alive) { c.end = 'timeout'; c.ws.terminate(); continue; }
    c.alive = false;
    c.ws.ping();
  }
  for (const [code, room] of rooms) {
    if (room.humanCount(true) > 0) { emptySince.delete(room); continue; }
    const since = emptySince.get(room) ?? now;
    emptySince.set(room, since);
    if (now - since > EMPTY_ROOM_MS) { rooms.delete(code); members.delete(room); emptySince.delete(room); }
  }
  for (const [token, rec] of tokens) {
    const p = rooms.get(rec.code)?.players.get(rec.pid);
    if (!p || p.token !== token) tokens.delete(token);
  }
}, 10_000);

http.listen(PORT, () => console.log(`Plane Warfare server listening on :${PORT}`));
void startAccounts();

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    const stop = (): void => {
      for (const c of clients) c.ws.close(1001, 'Server restarting');
      http.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 1500).unref();
    };
    // Account progress is written out before anyone is disconnected, so a restart loses nothing.
    void Promise.allSettled([flushAccounts(), activity.stop()]).then(stop);
    setTimeout(() => process.exit(0), 9000).unref();
  });
}
