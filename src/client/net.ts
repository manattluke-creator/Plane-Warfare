/**
 * Transport between the game client and a room. WsLink talks to the real multiplayer server;
 * LocalLink runs the very same room simulation inside the page for offline Practice Mode.
 */
import { readPopularity, type Popularity } from '../shared/popularity.ts';
import type { ServerMessage } from '../shared/protocol.ts';
import { GameRoom, TICK_MS } from '../shared/room.ts';
import { cleanWorn, packWorn, rankIndex } from '../shared/ranks.ts';
import { serverNotice, sessionToken } from './account.ts';
import { profile, savedToken, setProfile } from './profile.ts';

/**
 * Public address of the multiplayer server. This is not a secret: every player's browser
 * connects to it. Change it here if the server is hosted somewhere else (see README).
 */
export const DEFAULT_SERVER_URL = 'wss://plane-warfare-server.onrender.com';

/** Server to use: ?server= override, then a local dev server when running locally, then the default. */
export function serverUrl(): string | null {
  const q = new URLSearchParams(location.search).get('server');
  if (q) return q.replace(/^http/, 'ws').replace(/\/+$/, '');
  const h = location.hostname;
  if (h === 'localhost' || h === '127.0.0.1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return `ws://${h}:8080`;
  return DEFAULT_SERVER_URL || null;
}

export type Incoming = ServerMessage | ArrayBuffer | Uint8Array;
export type LinkStatus = 'open' | 'reconnecting' | 'closed';

export interface Link {
  readonly online: boolean;
  /** Latest measured round-trip time in ms (0 offline). */
  rtt: number;
  onMessage: ((m: Incoming) => void) | null;
  onStatus: ((s: LinkStatus, why?: string) => void) | null;
  sendJson(o: Record<string, unknown>): void;
  sendBin(b: ArrayBuffer): void;
  update(dt: number): void;
  /** Leaves the match; an online link stays connected to the lobby. */
  leave(): void;
  close(): void;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface ServerHealth { ok: boolean; v?: number; rooms: number; players: number }

/** Asks the server for its status. On free hosting this request is also what wakes a sleeping server. */
export async function probeServer(url: string, timeoutMs = 8000): Promise<ServerHealth | null> {
  // AbortController rather than AbortSignal.timeout: older Chromebook browsers do not have the latter.
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`${url.replace(/^ws/, 'http')}/health`, { cache: 'no-store', signal: ctl.signal });
    return r.ok ? ((await r.json()) as ServerHealth) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The live count of people in each game mode, for the main menu. One small request; null when the server cannot be asked. */
export async function modeCounts(url: string, timeoutMs = 8000, signal?: AbortSignal): Promise<Popularity | null> {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs), stop = (): void => ctl.abort();
  signal?.addEventListener('abort', stop);
  try {
    if (signal?.aborted) return null;
    const r = await fetch(`${url.replace(/^ws/, 'http')}/modes`, { cache: 'no-store', signal: ctl.signal });
    return r.ok ? readPopularity(await r.json()) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/** How long to keep trying to reach a server that may be waking from sleep. */
export const WAKE_MS = 110_000;
export type ConnectStage = 'connecting' | 'waking';

interface Waiter { types: string[]; resolve: (m: ServerMessage) => void; reject: (e: Error) => void; timer: number }

type SocialNote = Extract<ServerMessage, { t: 'follow' | 'social' }>;
let socialHook: ((m: SocialNote) => void) | null = null;
/** Party and friend notices arrive on whichever connection is open, in the menu or in a match. */
export function onSocial(fn: (m: SocialNote) => void): void { socialHook = fn; }
type Promotion = Extract<ServerMessage, { t: 'promoted' }>;
let promoHook: ((m: Promotion) => void) | null = null;
/** Promotions are announced wherever the pilot is: in a match or on the menu. */
export function onPromoted(fn: (m: Promotion) => void): void { promoHook = fn; }

export class WsLink implements Link {
  readonly online = true;
  rtt = 0;
  onMessage: ((m: Incoming) => void) | null = null;
  onStatus: ((s: LinkStatus, why?: string) => void) | null = null;
  private url: string;
  private ws: WebSocket | null = null;
  private token = '';
  private closed = false;
  private resuming = false;
  private lastRecv = 0;
  private lastPing = 0;
  private pingTimer = 0;
  private waiters: Waiter[] = [];

  constructor(url: string) {
    this.url = url;
  }

  /** Opens the socket, retrying while a sleeping free-tier server boots. */
  async connect(onProgress?: (stage: ConnectStage, seconds: number) => void): Promise<void> {
    const started = performance.now();
    // A plain web request is what reliably wakes a sleeping free-tier server; the socket keeps retrying meanwhile.
    void probeServer(this.url, 20_000);
    for (let attempt = 0; ; attempt++) {
      onProgress?.(attempt >= 1 ? 'waking' : 'connecting', Math.round((performance.now() - started) / 1000));
      try {
        await this.openSocket();
        return;
      } catch (err) {
        if (this.closed || performance.now() - started > WAKE_MS) throw err;
        if (attempt % 4 === 3) void probeServer(this.url, 20_000);
        await sleep(2500);
      }
    }
  }

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      let ws: WebSocket;
      try { ws = new WebSocket(`${this.url}/ws`); } catch { reject(new Error('Invalid server address.')); return; }
      ws.binaryType = 'arraybuffer';
      const fail = window.setTimeout(() => ws.close(), 12_000);
      ws.onopen = () => {
        clearTimeout(fail);
        this.ws = ws;
        this.lastRecv = performance.now();
        clearInterval(this.pingTimer);
        this.pingTimer = window.setInterval(() => this.heartbeat(), 2000);
        resolve();
      };
      ws.onmessage = (e) => this.recv(e.data);
      ws.onclose = () => {
        clearTimeout(fail);
        if (this.ws === ws) this.dropped();
        else reject(new Error('Could not reach the multiplayer server.'));
      };
    });
  }

  private heartbeat(): void {
    // Dead only if a ping has gone unanswered for 7 s. (Comparing against the clock alone would cut
    // healthy connections in background tabs, where timers run as rarely as once a minute.)
    const now = performance.now();
    if (this.lastPing > this.lastRecv && now - this.lastPing > 7000) { this.ws?.close(); return; }
    if (this.lastPing <= this.lastRecv) this.lastPing = now;
    this.sendJson({ t: 'ping', c: Math.round(now), rtt: Math.round(this.rtt) });
  }

  private recv(data: unknown): void {
    this.lastRecv = performance.now();
    if (typeof data !== 'string') { this.onMessage?.(data as ArrayBuffer); return; }
    let m: ServerMessage;
    try { m = JSON.parse(data); } catch { return; }
    if (m.t === 'pong') { this.rtt = this.rtt ? this.rtt * 0.7 + (performance.now() - m.c) * 0.3 : performance.now() - m.c; return; }
    if (m.t === 'profile') setProfile(m);
    if (m.t === 'acct') { serverNotice(m.state); return; }
    if (m.t === 'follow' || m.t === 'social') { socialHook?.(m); return; }
    if (m.t === 'promoted') { promoHook?.(m); return; }
    if (m.t === 'welcome') {
      this.token = m.token;
      if (this.resuming) { this.resuming = false; this.onStatus?.('open'); }
    }
    if (m.t === 'error' && this.resuming) { this.resuming = false; this.token = ''; this.onStatus?.('closed', m.msg); return; }
    for (let i = this.waiters.length - 1; i >= 0; i--) {
      const w = this.waiters[i];
      if (m.t !== 'error' && !w.types.includes(m.t)) continue;
      this.waiters.splice(i, 1);
      clearTimeout(w.timer);
      if (m.t === 'error') w.reject(new Error(m.msg)); else w.resolve(m);
    }
    this.onMessage?.(m);
  }

  /** Connection lost mid-match: try to resume the same player slot before giving up. */
  private dropped(): void {
    this.ws = null;
    clearInterval(this.pingTimer);
    if (this.closed) return;
    if (!this.token) { this.onStatus?.('closed', 'The connection to the server was lost.'); return; }
    this.onStatus?.('reconnecting');
    void this.retry();
  }

  private async retry(): Promise<void> {
    for (let i = 0; i < 8 && !this.closed; i++) {
      await sleep(Math.min(500 * 2 ** i, 4000));
      if (this.closed) return;
      try {
        await this.openSocket();
        this.resuming = true;
        this.sendJson({ t: 'resume', token: this.token, save: savedToken(), tok: sessionToken() || undefined });
        return;
      } catch { /* try again */ }
    }
    if (!this.closed) this.onStatus?.('closed', 'The connection to the server was lost.');
  }

  /** Sends a lobby request and resolves with the first reply of one of the given types. */
  request(msg: Record<string, unknown>, ...types: string[]): Promise<ServerMessage> {
    return new Promise((resolve, reject) => {
      const w: Waiter = {
        types, resolve, reject,
        timer: window.setTimeout(() => {
          this.waiters = this.waiters.filter((x) => x !== w);
          reject(new Error('The server did not answer in time.'));
        }, 9000),
      };
      this.waiters.push(w);
      this.sendJson(msg);
    });
  }

  sendJson(o: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o));
  }

  sendBin(b: ArrayBuffer): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(b);
  }

  update(): void { /* the server drives the simulation */ }

  /** True while the socket is usable. */
  get open(): boolean { return !this.closed && this.ws?.readyState === WebSocket.OPEN; }

  /** Leaves the current room but keeps the lobby connection open. */
  leave(): void {
    this.token = '';
    this.sendJson({ t: 'leave' });
  }

  close(): void {
    this.closed = true;
    clearInterval(this.pingTimer);
    this.ws?.close();
    this.ws = null;
  }
}

export class LocalLink implements Link {
  readonly online = false;
  rtt = 0;
  onMessage: ((m: Incoming) => void) | null = null;
  onStatus: ((s: LinkStatus, why?: string) => void) | null = null;
  readonly playerId: number;
  /** The room runs in this browser; the tutorial stages its lessons through it. */
  readonly room: GameRoom;
  readonly tutorial: boolean;
  private acc = 0;

  /** `map` is the practice range's battle map; Flight School is always taught over the original islands. */
  /** The aircraft this range was opened in: it may be one the pilot does not own, so it is not their saved choice. */
  readonly aircraft: number;

  constructor(name: string, aircraft: number, tutorial = false, map = 0) {
    this.tutorial = tutorial;
    this.aircraft = aircraft;
    this.room = new GameRoom({ code: 'LOCAL', name: tutorial ? 'Flight School' : 'Practice Range', mode: 'practice', isPublic: false, drones: tutorial ? 0 : 5, calm: tutorial, map: tutorial ? 0 : map }, (pid, msg) => {
      if (pid === this.playerId) this.onMessage?.(typeof msg === 'string' ? (JSON.parse(msg) as ServerMessage) : msg);
    });
    this.playerId = this.room.addPlayer(name, aircraft)!.id;
    // Practice flies the aircraft as upgraded online, but the practice room never pays coins.
    this.room.setUpgrades(this.playerId, profile()?.up ?? null);
    this.room.setSkins(this.playerId, profile()?.skins ?? null);
    this.room.setRank(this.playerId, rankIndex(profile()?.stats?.xp ?? 0));
    this.room.setWorn(this.playerId, packWorn(cleanWorn(profile()?.cos, rankIndex(profile()?.stats?.xp ?? 0))));
  }

  sendJson(o: Record<string, unknown>): void {
    if (o.t === 'aircraft') this.room.setAircraft(this.playerId, Number(o.id));
    else if (o.t === 'gunlock') this.room.setGunLock(this.playerId, Number(o.id));
  }

  sendBin(b: ArrayBuffer): void {
    this.room.receiveInput(this.playerId, new DataView(b));
  }

  update(dt: number): void {
    this.acc += dt * 1000;
    let n = 0;
    while (this.acc >= TICK_MS && n < 5) { this.room.tick(); this.acc -= TICK_MS; n++; }
    if (n === 5) this.acc = 0;
  }

  leave(): void { /* the room is dropped with the link */ }
  close(): void { /* nothing to release */ }
}
