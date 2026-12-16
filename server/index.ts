/**
 * Plane Warfare multiplayer server: a single small Node process (HTTP health check + WebSockets).
 * Runs TypeScript directly (`node server/index.ts`, Node >= 22.18). No secrets are required;
 * configuration comes from optional environment variables only.
 */
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { AIRCRAFT } from '../src/shared/aircraft.ts';
import { PROTOCOL_VERSION, sanitizeName, type GameMode, type ServerMessage } from '../src/shared/protocol.ts';
import { GameRoom, MAX_PLAYERS, TICK_MS } from '../src/shared/room.ts';

const PORT = Number(process.env.PORT ?? 8080);
const MAX_ROOMS = Number(process.env.MAX_ROOMS ?? 40);
const MAX_CLIENTS = Number(process.env.MAX_CLIENTS ?? 300);
/** Optional comma-separated list of allowed browser origins; empty allows any. */
const ORIGINS = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const EMPTY_ROOM_MS = 60_000;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

interface Client {
  ws: WebSocket; name: string; aircraft: number;
  room: GameRoom | null; pid: number;
  msgs: number; alive: boolean;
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

function createRoom(mode: GameMode, name: string, isPublic: boolean): GameRoom | null {
  if (rooms.size >= MAX_ROOMS) return null;
  const list = new Map<number, Client>();
  const room = new GameRoom({ code: makeCode(), name, mode, isPublic }, (pid, msg) => {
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
      break;
    case 'list':
      send(c, { t: 'rooms', rooms: [...rooms.values()].filter((r) => r.isPublic).map((r) => r.info()) });
      break;
    case 'quick':
      quickPlay(c, m.mode);
      break;
    case 'create': {
      const room = createRoom(m.mode === 'ffa' ? 'ffa' : 'tdm', sanitizeName(m.name, 'Room', 24), m.pub === true);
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
      resume(c, m.token);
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
    res.end(JSON.stringify({ ok: true, game: 'plane-warfare', v: PROTOCOL_VERSION, rooms: rooms.size, players }));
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
  const c: Client = { ws, name: 'Pilot', aircraft: 0, room: null, pid: -1, msgs: 0, alive: true };
  clients.add(c);
  ws.on('message', (data, isBinary) => onMessage(c, data, isBinary));
  ws.on('pong', () => { c.alive = true; });
  ws.on('error', () => ws.terminate());
  ws.on('close', () => { leaveRoom(c, true); clients.delete(c); });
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

setInterval(() => { for (const c of clients) c.msgs = 0; }, 1000);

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
