/**
 * Plane Warfare multiplayer server: a single small Node process (HTTP health check + WebSockets).
 * Runs TypeScript directly (`node server/index.ts`, Node >= 22.18). Configuration comes from
 * environment variables only; PROFILE_SECRET (never committed) signs players' saved progress.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { AIRCRAFT, UPGRADE_CATS, UPGRADE_MAX, cleanLevels, upgradeCost } from '../src/shared/aircraft.ts';
import {
  PROTOCOL_VERSION, sanitizeName,
  type GameMode, type PlayerStats, type RewardReason, type ServerMessage,
} from '../src/shared/protocol.ts';
import { addProgress, claimMission, cleanMissions, dayOf, freshMissions, missionKind, missionsView, rollMissions, type MissionState } from '../src/shared/missions.ts';
import { SKINS, cleanSkins, ownsSkin, validSkin, type SkinState } from '../src/shared/skins.ts';
import { GameRoom, MAX_PLAYERS, TICK_MS } from '../src/shared/room.ts';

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
  room: GameRoom | null; pid: number;
  msgs: number; alive: boolean;
  profile: Profile | null; dirty: boolean;
}

// ---- progression ------------------------------------------------------------------------------
// Players have no accounts. The server owns each profile and hands the browser a signed copy to
// keep; on the next visit the browser presents it and the signature proves it is unmodified.
// Nothing is written to this server's (temporary) disk and no database is needed.

interface Profile { id: string; n: number; coins: number; up: Record<string, number[]>; stats: PlayerStats; m: MissionState; k: SkinState }

const START_COINS = 200;
const PERSIST = !!process.env.PROFILE_SECRET;
const SECRET = process.env.PROFILE_SECRET || randomBytes(32).toString('hex');
if (!PERSIST) console.warn('PROFILE_SECRET is not set: saved progress will not survive a server restart.');
/** Latest known state of profiles seen since start-up; stops an older save being replayed while awake. */
const profiles = new Map<string, Profile>();

const mac = (body: string): Buffer => createHmac('sha256', SECRET).update(body).digest();
const whole = (v: unknown, max: number): number => Math.min(max, Math.max(0, Math.floor(Number(v) || 0)));

function signProfile(p: Profile): string {
  const body = Buffer.from(JSON.stringify({ v: 1, id: p.id, n: p.n, c: p.coins, u: p.up, s: p.stats, m: p.m, k: p.k })).toString('base64url');
  return `${body}.${mac(body).toString('base64url')}`;
}

function readSave(save: unknown): Profile | null {
  if (typeof save !== 'string' || save.length > 1800) return null;
  const [body, sig] = save.split('.');
  if (!body || !sig) return null;
  const given = Buffer.from(sig, 'base64url'), want = mac(body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  try {
    const d = JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, unknown>;
    if (d.v !== 1 || typeof d.id !== 'string') return null;
    const u = (d.u ?? {}) as Record<string, unknown>, st = (d.s ?? {}) as Record<string, unknown>;
    const up: Record<string, number[]> = {};
    for (const a of AIRCRAFT) if (u[a.key]) up[a.key] = cleanLevels(u[a.key]);
    return {
      id: d.id.slice(0, 32), n: whole(d.n, 1e9), coins: whole(d.c, 1e7), up,
      stats: {
        kills: whole(st.kills, 1e7), deaths: whole(st.deaths, 1e7), assists: whole(st.assists, 1e7), targets: whole(st.targets, 1e7),
        wins: whole(st.wins, 1e7), matches: whole(st.matches, 1e7), earned: whole(st.earned, 1e9),
      },
      m: cleanMissions(d.m) ?? freshMissions(today()),
      k: cleanSkins(d.k, AIRCRAFT.map((a) => a.key)),
    };
  } catch { return null; }
}

function loadProfile(save: unknown): Profile {
  let p = readSave(save);
  if (p) {
    const known = profiles.get(p.id);
    if (known && known.n >= p.n) return known;
  } else {
    p = { id: randomBytes(12).toString('base64url'), n: 0, coins: START_COINS, up: {}, stats: { kills: 0, deaths: 0, assists: 0, targets: 0, wins: 0, matches: 0, earned: 0 }, m: freshMissions(today()), k: {} };
  }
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

function storeSoon(p: Profile): void { if (STORE) unsaved.add(p); }

async function flushStore(): Promise<void> {
  const batch = [...unsaved];
  unsaved.clear();
  for (const p of batch) {
    try { await kv(['SET', `pw:profile:${p.id}`, signProfile(p)]); } catch { unsaved.add(p); /* retried on the next flush */ }
  }
}

/** Brings a returning player's profile up to the stored copy when that one is newer. */
async function syncFromStore(c: Client): Promise<void> {
  const p = c.profile;
  if (!STORE || !p) return;
  try {
    const kept = readSave(await kv(['GET', `pw:profile:${p.id}`]));
    if (!kept || kept.id !== p.id || kept.n <= p.n || c.profile !== p) return;
    p.n = kept.n; p.coins = kept.coins; p.stats = kept.stats; p.m = kept.m;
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
  send(c, { t: 'profile', coins: p.coins, up: p.up, stats: p.stats, save: signProfile(p), persist: PERSIST, missions: missionsView(p.m, Date.now()), skins: p.k });
}

const STAT: Partial<Record<RewardReason, keyof PlayerStats>> = { kill: 'kills', assist: 'assists', target: 'targets', win: 'wins', match: 'matches', death: 'deaths' };

function reward(c: Client | undefined, coins: number, why: RewardReason): void {
  const p = c?.profile;
  if (!c || !p) return;
  p.n++;
  newDay(p);
  p.coins = Math.min(1e7, p.coins + coins);
  p.stats.earned += coins;
  const stat = STAT[why];
  if (stat) p.stats[stat]++;
  // Daily missions advance only from rewards the room actually paid, so Practice Mode and warm-up never count.
  const kind = missionKind(why, coins);
  if (kind) addProgress(p.m, kind);
  c.dirty = true;
  storeSoon(p);
}

/** The UTC day by this server's clock: the only clock daily missions ever use. */
function today(): number { return dayOf(Date.now()); }

/** Starts a new day of missions for a profile whose progress is from an earlier one; pays what was finished but unclaimed. */
function newDay(p: Profile): boolean {
  if (p.m.d >= today()) return false;
  const owed = rollMissions(p.m, today());
  if (owed > 0) { p.coins = Math.min(1e7, p.coins + owed); p.stats.earned += owed; }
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
    p.coins = Math.min(1e7, p.coins + coins);
    p.stats.earned += coins;
    storeSoon(p);
  }
  sendProfile(c);
}

/** Buys a paint scheme (once) or equips one that is already owned. Cosmetic only. */
function paint(c: Client, aircraft: unknown, skin: unknown): void {
  const p = c.profile, def = AIRCRAFT[Number(aircraft)];
  if (!p || !def || !validSkin(skin)) return;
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
}

function buy(c: Client, aircraft: unknown, cat: unknown): void {
  const p = c.profile, def = AIRCRAFT[Number(aircraft)], i = Number(cat);
  if (!p || !def || !Number.isInteger(i) || i < 0 || i >= UPGRADE_CATS.length) return;
  const levels = (p.up[def.key] ??= cleanLevels(null));
  const cost = upgradeCost(levels[i]);
  if (levels[i] >= UPGRADE_MAX) { send(c, { t: 'error', msg: 'That upgrade is already at its maximum level.' }); return; }
  if (p.coins < cost) { send(c, { t: 'error', msg: 'Not enough coins for that upgrade.' }); return; }
  p.coins -= cost; levels[i]++; p.n++;
  sendProfile(c);
  storeSoon(p);
  void flushStore();
}

const clients = new Set<Client>();
const rooms = new Map<string, GameRoom>();
const members = new Map<GameRoom, Map<number, Client>>();
const emptySince = new Map<GameRoom, number>();
const tokens = new Map<string, { code: string; pid: number }>();
let publicCount = 0;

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

function createRoom(mode: GameMode, name: string, isPublic: boolean, bots = isPublic): GameRoom | null {
  if (rooms.size >= MAX_ROOMS) return null;
  const list = new Map<number, Client>();
  const room = new GameRoom({
    code: makeCode(), name, mode, isPublic, bots: BOTS && bots,
    onReward: (pid, coins, why) => reward(list.get(pid), coins, why),
  }, (pid, msg) => {
    const c = list.get(pid);
    if (c && c.ws.readyState === c.ws.OPEN) c.ws.send(msg);
  });
  rooms.set(room.code, room);
  members.set(room, list);
  return room;
}

function attach(c: Client, room: GameRoom, pid: number, token: string): void {
  c.room = room; c.pid = pid;
  members.get(room)!.set(pid, c);
  room.setUpgrades(pid, c.profile?.up ?? null);
  room.setSkins(pid, c.profile?.k ?? null);
  emptySince.delete(room);
  send(c, { t: 'welcome', id: pid, token, code: room.code, name: room.name, mode: room.mode, isPublic: room.isPublic });
}

/** keepSlot = true parks the player for reconnection instead of removing them. */
function leaveRoom(c: Client, keepSlot: boolean): void {
  const room = c.room;
  if (!room) return;
  members.get(room)?.delete(c.pid);
  if (keepSlot) room.disconnect(c.pid);
  else {
    const p = room.players.get(c.pid);
    if (p) tokens.delete(p.token);
    room.removePlayer(c.pid);
  }
  c.room = null; c.pid = -1;
}

function joinRoom(c: Client, room: GameRoom): void {
  if (c.room === room) return;
  leaveRoom(c, false);
  const p = room.addPlayer(c.name, c.aircraft);
  if (!p) { send(c, { t: 'error', msg: 'That room is full.' }); return; }
  p.token = randomBytes(12).toString('base64url');
  tokens.set(p.token, { code: room.code, pid: p.id });
  attach(c, room, p.id, p.token);
}

function quickPlay(c: Client, want: unknown): void {
  const mode = want === 'ffa' || want === 'tdm' ? want : null;
  let best: GameRoom | null = null;
  for (const r of rooms.values()) {
    if (!r.isPublic || (mode && r.mode !== mode) || r.humanCount(true) >= MAX_PLAYERS) continue;
    if (!best || r.humanCount() > best.humanCount()) best = r;
  }
  best ??= createRoom(mode ?? 'tdm', `Public ${++publicCount}`, true);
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
  attach(c, room, p.id, p.token);
}

function onText(c: Client, text: string): void {
  let m: Record<string, unknown>;
  try { m = JSON.parse(text); } catch { return; }
  if (typeof m !== 'object' || m === null) return;
  switch (m.t) {
    case 'hello':
      c.name = sanitizeName(m.name);
      c.aircraft = AIRCRAFT[Number(m.aircraft)] ? Number(m.aircraft) : 0;
      send(c, { t: 'hello', v: PROTOCOL_VERSION });
      c.profile = loadProfile(m.save);
      sendProfile(c);
      void syncFromStore(c);
      break;
    case 'list':
      send(c, { t: 'rooms', rooms: [...rooms.values()].filter((r) => r.isPublic).map((r) => r.info()) });
      break;
    case 'quick':
      quickPlay(c, m.mode);
      break;
    case 'create': {
      const room = createRoom(m.mode === 'ffa' ? 'ffa' : 'tdm', sanitizeName(m.name, 'Room', 24), m.pub === true, typeof m.bots === 'boolean' ? m.bots : m.pub === true);
      if (room) joinRoom(c, room);
      else send(c, { t: 'error', msg: 'The server is full. Please try again in a minute.' });
      break;
    }
    case 'join': {
      const room = rooms.get(String(m.code ?? '').toUpperCase().trim());
      if (room) joinRoom(c, room);
      else send(c, { t: 'error', msg: 'No room with that code was found.' });
      break;
    }
    case 'resume':
      if (!c.profile) c.profile = loadProfile(m.save);
      resume(c, m.token);
      break;
    case 'buy':
      buy(c, m.a, m.cat);
      break;
    case 'claim':
      claim(c, m.i);
      break;
    case 'skin':
      paint(c, m.a, m.s);
      break;
    case 'leave':
      leaveRoom(c, false);
      break;
    case 'aircraft':
      if (AIRCRAFT[Number(m.id)]) {
        c.aircraft = Number(m.id);
        c.room?.setAircraft(c.pid, c.aircraft);
      }
      break;
    case 'ping':
      c.room?.setPing(c.pid, Number(m.rtt));
      send(c, { t: 'pong', c: Number(m.c) || 0 });
      break;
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
  if (req.url === '/' || req.url === '/health') {
    let players = 0;
    for (const r of rooms.values()) players += r.humanCount();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, game: 'plane-warfare', v: PROTOCOL_VERSION, rooms: rooms.size, players, persist: PERSIST, store: STORE }));
  } else {
    res.writeHead(404);
    res.end();
  }
});

const wss = new WebSocketServer({
  server: http, path: '/ws', maxPayload: 2048,
  verifyClient: ({ origin }: { origin: string }) => ORIGINS.length === 0 || ORIGINS.includes(origin),
});

wss.on('connection', (ws) => {
  if (clients.size >= MAX_CLIENTS) { ws.close(1013, 'Server full'); return; }
  const c: Client = { ws, name: 'Pilot', aircraft: 0, room: null, pid: -1, msgs: 0, alive: true, profile: null, dirty: false };
  clients.add(c);
  ws.on('message', (data, isBinary) => onMessage(c, data, isBinary));
  ws.on('pong', () => { c.alive = true; });
  ws.on('error', () => ws.terminate());
  ws.on('close', () => { leaveRoom(c, true); clients.delete(c); void flushStore(); });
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

setInterval(() => {
  const now = Date.now();
  for (const c of clients) {
    if (!c.alive) { c.ws.terminate(); continue; }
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

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    for (const c of clients) c.ws.close(1001, 'Server restarting');
    http.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
