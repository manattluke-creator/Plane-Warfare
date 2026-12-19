/**
 * End-to-end multiplayer tests: starts the real WebSocket server as a separate process and connects
 * independent clients to it over the network stack, exactly as browsers do.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import test, { after, before } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { AIRCRAFT, aircraftDef } from '../src/shared/aircraft.ts';
import { createFlightState, steerToward, type FlightInput } from '../src/shared/flight.ts';
import {
  BTN_FIRE, BTN_MISSILE, NO_TARGET, PROTOCOL_VERSION, RF_OFFLINE, decodeSnapshot, encodeInput, quantizeInput,
  type GameEvent, type InputPacket, type MatchInfo, type ProfileMessage, type RosterRow, type RoomInfo, type ServerMessage, type Snapshot,
} from '../src/shared/protocol.ts';
import { MAX_PLAYERS } from '../src/shared/room.ts';
import { BOT_FILL_GW } from '../src/shared/bots.ts';
import { BATTLE_MAPS, MAP_INFO } from '../src/shared/map.ts';
import { RF_VIP } from '../src/shared/protocol.ts';
import { XMAS } from '../src/shared/xmas.ts';
import { BULLET_SPEED, COIN_KILL_IDLE } from '../src/shared/weapons.ts';
import { SHIPS, UPGRADE_CATS, upgradeCost, upgradeFits } from '../src/shared/aircraft.ts';
import { createHmac } from 'node:crypto';
import { DAY_MS, dailyMissions, dayOf } from '../src/shared/missions.ts';
import { SKINS } from '../src/shared/skins.ts';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const HTTP = `http://127.0.0.1:${PORT}`, WS = `ws://127.0.0.1:${PORT}/ws`;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let server: ChildProcess;
const bots: Bot[] = [];

before(async () => {
  server = spawn(process.execPath, ['server/index.ts'], { env: { ...process.env, PORT: String(PORT), PROFILE_SECRET: 'test-only-secret', DATABASE_URL: 'pglite://memory' }, stdio: 'ignore' });
  // Every test below runs with accounts switched on, so guests are also proven unaffected by them.
  for (let i = 0; i < 150; i++) {
    try { if (((await (await fetch(`${HTTP}/health`)).json()) as { accounts?: boolean }).accounts) return; } catch { /* not listening yet */ }
    await sleep(100);
  }
  throw new Error('server did not start');
});
after(() => { for (const b of bots) b.close(); server.kill(); });

type Welcome = Extract<ServerMessage, { t: 'welcome' }>;

/** A headless player: one real WebSocket connection speaking the game protocol. */
class Bot {
  ws!: WebSocket;
  id = -1; token = ''; code = '';
  roster: RosterRow[] = []; match: MatchInfo | null = null; snap: Snapshot | null = null;
  events: GameEvent[] = []; snaps = 0; bytes = 0; closed = false;
  /** Latest server-owned progression, and the signed save to present next time. */
  profile: ProfileMessage | null = null; save = '';
  /** Account session token (empty for a guest) and the latest account notice from the server. */
  tok = ''; notice = '';
  /** Room codes the party leader asked this pilot to follow into, and the social nudges received. */
  follows: string[] = []; nudges: string[] = [];
  /** Chat lines delivered to this pilot, and notes about their own chat. */
  chats: { id: number; n: string; ch: number; m: string }[] = []; notes: string[] = [];
  private seq = 0;
  private waiters: { ok: (m: ServerMessage) => void; types: string[] }[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  name: string; aircraft: number;

  constructor(name: string, aircraft = 0) { this.name = name; this.aircraft = aircraft; bots.push(this); }

  async connect(): Promise<this> {
    this.ws = new WebSocket(WS);
    this.ws.binaryType = 'arraybuffer';
    this.closed = false;
    this.ws.onclose = () => { this.closed = true; };
    this.ws.onmessage = (e) => {
      if (typeof e.data !== 'string') {
        const buf = e.data as ArrayBuffer;
        this.bytes += buf.byteLength; this.snaps++;
        this.snap = decodeSnapshot(buf) ?? this.snap;
        return;
      }
      this.bytes += e.data.length;
      const m = JSON.parse(e.data) as ServerMessage;
      if (m.t === 'welcome') { this.id = m.id; this.token = m.token; this.code = m.code; }
      else if (m.t === 'roster') this.roster = m.p;
      else if (m.t === 'match') this.match = m;
      else if (m.t === 'ev') this.events.push(...m.e);
      else if (m.t === 'profile') { this.profile = m; if (!m.acct) this.save = m.save; }
      else if (m.t === 'acct') this.notice = m.state;
      else if (m.t === 'follow') this.follows.push(m.code);
      else if (m.t === 'chat') this.chats.push({ id: m.id, n: m.n, ch: m.ch, m: m.m });
      else if (m.t === 'chatno') this.notes.push(m.why);
      else if (m.t === 'social') this.nudges.push(`${m.k ?? ''}:${m.from ?? ''}`);
      const i = this.waiters.findIndex((w) => w.types.includes(m.t));
      if (i >= 0) this.waiters.splice(i, 1)[0].ok(m);
    };
    await new Promise<void>((ok, fail) => { this.ws.onopen = () => ok(); this.ws.onerror = () => fail(new Error('connect failed')); });
    this.profile = null;
    const hello = await this.ask({ t: 'hello', name: this.name, aircraft: this.aircraft, save: this.save, tok: this.tok || undefined }, 'hello');
    assert.equal(hello.t === 'hello' && hello.v, PROTOCOL_VERSION);
    await until(() => !!this.profile, 2000, 'profile after hello');
    return this;
  }

  send(o: Record<string, unknown>): void { this.ws.send(JSON.stringify(o)); }
  ask(o: Record<string, unknown>, ...types: string[]): Promise<ServerMessage> {
    return new Promise((ok, fail) => {
      const t = setTimeout(() => fail(new Error(`no ${types.join('/')} reply to ${String(o.t)}`)), 4000);
      this.waiters.push({ types, ok: (m) => { clearTimeout(t); ok(m); } });
      this.send(o);
    });
  }
  async enter(o: Record<string, unknown>): Promise<Welcome> {
    const m = await this.ask(o, 'welcome', 'error');
    assert.equal(m.t, 'welcome', m.t === 'error' ? m.msg : '');
    return m as Welcome;
  }

  input(o: Partial<InputPacket> = {}): void {
    const p: InputPacket = { seq: ++this.seq, viewTime: this.snap?.time ?? 0, pitch: 0, yaw: 0, roll: 0, throttle: 1, buttons: 0, target: NO_TARGET, ...o };
    quantizeInput(p);
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(encodeInput(p));
  }
  /** Sends one input 30 times a second, built by `think` from the newest snapshot. */
  fly(think: (b: Bot) => Partial<InputPacket> = () => ({})): void {
    this.stop();
    this.timer = setInterval(() => this.input(think(this)), 1000 / 30);
  }
  stop(): void { clearInterval(this.timer); }
  me(): RosterRow | undefined { return this.roster.find((r) => r[0] === this.id); }
  close(): void { this.stop(); this.ws?.close(); }
}

type ApiReply = { status: number; ok: boolean; error?: string } & Record<string, unknown>;
/** One request to the account and leaderboard web API, as the game's menu makes them. */
async function api(path: string, body?: Record<string, unknown>, tok = ''): Promise<ApiReply> {
  const r = await fetch(`${HTTP}/api/${path}`, {
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
  });
  return { status: r.status, ...(await r.json() as { ok: boolean }) };
}

async function until(cond: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

test('health endpoint reports the game and protocol version', async () => {
  const h = await (await fetch(`${HTTP}/health`)).json() as { ok: boolean; game: string; v: number };
  assert.deepEqual([h.ok, h.game, h.v], [true, 'plane-warfare', PROTOCOL_VERSION]);
});

test('private room: join by code, match starts, both clients receive synchronised snapshots', async () => {
  const a = await new Bot('Alpha', 0).connect(), b = await new Bot('Bravo', 4).connect();
  const w = await a.enter({ t: 'create', mode: 'ffa', name: 'Test room', pub: false });
  assert.match(w.code, /^[A-Z2-9]{5}$/);
  assert.equal(w.isPublic, false);

  const list = await b.ask({ t: 'list' }, 'rooms');
  assert.ok(list.t === 'rooms' && !list.rooms.some((r: RoomInfo) => r.code === w.code), 'private rooms are not listed');
  const bad = await b.ask({ t: 'join', code: 'ZZZZZ' }, 'welcome', 'error');
  assert.equal(bad.t, 'error');
  const wb = await b.enter({ t: 'join', code: w.code.toLowerCase() });
  assert.equal(wb.code, w.code);
  assert.notEqual(wb.id, w.id);

  a.fly(() => ({ pitch: 0.3, roll: 0.2 })); b.fly();
  await until(() => a.match?.phase === 'playing' && b.match?.phase === 'playing', 3000, 'match start');
  await until(() => a.roster.length === 2 && b.roster.length === 2, 2000, 'rosters');
  assert.deepEqual(a.roster.map((r) => r[1]).sort(), ['Alpha', 'Bravo']);
  assert.equal(b.roster.find((r) => r[0] === b.id)![3], 4, 'aircraft choice is shared');
  await until(() => !!a.snap?.own && !!b.snap?.own && a.snap.planes.length === 2 && b.snap.planes.length === 2, 5000, 'both aircraft in snapshots');

  // Snapshot rate and bandwidth.
  const n0 = a.snaps, by0 = a.bytes;
  await sleep(2000);
  const rate = (a.snaps - n0) / 2, kbps = ((a.bytes - by0) / 2) * 8 / 1000;
  assert.ok(rate > 12 && rate < 18, `snapshot rate ${rate}/s`);
  console.log(`      2 players: ${rate.toFixed(1)} snapshots/s, ${kbps.toFixed(1)} kbit/s down per client`);

  // Both clients describe the same world: A as B sees it equals A as A's own authoritative state.
  await until(() => a.snap!.tick === b.snap!.tick, 2000, 'same tick on both clients');
  const mine = a.snap!.own!.f, seen = b.snap!.planes.find((p) => p.id === a.id)!;
  assert.ok(Math.hypot(seen.x - mine[0], seen.y - mine[1], seen.z - mine[2]) < 0.6, 'positions agree');
  // A's controls really moved A on B's screen.
  const before = { ...b.snap!.planes.find((p) => p.id === a.id)! };
  await sleep(1000);
  const later = b.snap!.planes.find((p) => p.id === a.id)!;
  const moved = Math.hypot(later.x - before.x, later.y - before.y, later.z - before.z);
  assert.ok(moved > 120 && moved < 330, `A moved ${moved.toFixed(0)} m in 1 s on B's client`);
  a.close(); b.close();
});

test('combat over the network: hits, kill, scoreboard and respawn reach both clients', { timeout: 120_000 }, async () => {
  // The hunter flies on a registered account, so this fight is also what the leaderboard tests below read back.
  const ace = new Bot('Hunter', 1);
  ace.tok = String((await api('register', { username: 'AceHunter', password: 'correct-horse-7' })).token);
  const hunter = await ace.connect(), target = await new Bot('Target', 4).connect();
  assert.equal(hunter.profile!.acct?.name, 'AceHunter');
  const w = await hunter.enter({ t: 'create', mode: 'ffa', name: 'Duel', pub: false });
  await target.enter({ t: 'join', code: w.code });
  const st = createFlightState(), ctl: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 1, brake: false };
  const aim = new Vector3(), fwd = new Vector3(), q = new Quaternion();
  let lockT = 0, lastMissile = 0;

  const steer = (b: Bot, x: number, y: number, z: number): { dist: number; angle: number } => {
    const f = b.snap!.own!.f;
    st.pos.set(f[0], f[1], f[2]); st.quat.set(f[3], f[4], f[5], f[6]); st.vel.set(f[7], f[8], f[9]);
    aim.set(x - f[0], y - f[1], z - f[2]);
    const dist = aim.length();
    aim.normalize();
    steerToward(st, aim, ctl);
    fwd.set(0, 0, -1).applyQuaternion(q.copy(st.quat));
    return { dist, angle: fwd.angleTo(aim) };
  };
  hunter.fly((b) => {
    const t = b.snap?.planes.find((p) => p.id === target.id);
    if (!b.snap?.own || !t) return {};
    const f = b.snap.own.f, d0 = Math.hypot(t.x - f[0], t.y - f[1], t.z - f[2]), tof = d0 / BULLET_SPEED;
    const { dist, angle } = steer(b, t.x + (t.vx - f[7]) * tof, t.y + (t.vy - f[8]) * tof, t.z + (t.vz - f[9]) * tof);
    let buttons = dist < 800 && angle < 0.05 ? BTN_FIRE : 0, tgt = NO_TARGET;
    lockT = dist < 1500 && angle < 0.2 ? lockT + 1 / 30 : 0;
    if (lockT > 3 && Date.now() - lastMissile > 2500) { buttons |= BTN_MISSILE; tgt = target.id; lastMissile = Date.now(); }
    return { pitch: ctl.pitch, yaw: ctl.yaw, roll: ctl.roll, throttle: dist > 500 ? 1 : 0.55, buttons, target: tgt };
  });
  target.fly((b) => {
    const h = b.snap?.planes.find((p) => p.id === hunter.id);
    if (!b.snap?.own) return {};
    const f = b.snap.own.f, far = h ? Math.hypot(h.x - f[0], h.z - f[2]) > 2500 : false;
    // Close the distance, then cruise gently around the middle of the map.
    if (far && h) steer(b, h.x, 1200, h.z); else if (Math.hypot(f[0], f[2]) > 2500) steer(b, 0, 1200, 0); else steer(b, f[0] + f[7] * 5, 1200, f[2] + f[9] * 5);
    return { pitch: ctl.pitch, yaw: ctl.yaw, roll: ctl.roll, throttle: 0.5 };
  });

  const killed = (b: Bot): boolean => b.events.some((e) => e.k === 'kill' && e.killer === hunter.id && e.victim === target.id);
  await until(() => killed(hunter) && killed(target), 100_000, 'the hunter to shoot the target down');
  const kill = hunter.events.find((e) => e.k === 'kill')!;
  assert.ok(hunter.events.some((e) => e.k === 'hit' && e.a === hunter.id && e.v === target.id), 'hit events were sent');
  await until(() => hunter.me()?.[4] === 1 && target.me()?.[5] === 1, 2000, 'scoreboard update');
  assert.equal(target.roster.find((r) => r[0] === hunter.id)![7], 100, 'kill score');
  // (The exact amount depends on the anti-farming rules, which the simulation tests cover.)
  await until(() => hunter.profile!.coins >= 200 + COIN_KILL_IDLE && hunter.profile!.stats.kills === 1, 3000, 'the kill to be paid into the hunter\'s profile');
  await until(() => target.profile!.stats.deaths === 1, 3000, 'the death to be recorded');
  assert.equal(target.profile!.coins, 200, 'being shot down earns nothing');
  await until(() => !target.snap!.own, 1000, 'target to be dead');
  await until(() => !!target.snap!.own, 7000, 'target to respawn');
  assert.equal(Math.round(target.snap!.own!.hp), aircraftDef(4).hp, 'respawned at full health');
  console.log(`      kill by ${kill.k === 'kill' ? kill.w : '?'}; missiles launched: ${hunter.events.filter((e) => e.k === 'launch').length}`);
  hunter.close(); target.close();
});

test('quick play fills a room to 12, overflows into a second, balances teams; server browser lists them', { timeout: 30_000 }, async () => {
  const crowd: Bot[] = [];
  for (let i = 0; i < MAX_PLAYERS + 1; i++) {
    const b = await new Bot(`Pilot ${i + 1}`, i % 5).connect();
    await b.enter({ t: 'quick', mode: 'tdm' });
    b.fly(() => ({ roll: 0.15, pitch: 0.2, throttle: 0.7 }));
    crowd.push(b);
  }
  const first = crowd[0].code;
  assert.ok(crowd.slice(0, MAX_PLAYERS).every((b) => b.code === first), 'first 12 share one room');
  assert.notEqual(crowd[MAX_PLAYERS].code, first, '13th player gets a new room');
  await until(() => crowd[0].roster.length === MAX_PLAYERS, 2000, 'full roster');
  const teams = [0, 1].map((t) => crowd[0].roster.filter((r) => r[2] === t).length);
  assert.deepEqual(teams, [6, 6], 'teams are balanced');

  const viewer = await new Bot('Viewer').connect();
  const list = await viewer.ask({ t: 'list' }, 'rooms');
  assert.ok(list.t === 'rooms');
  const full = list.rooms.find((r: RoomInfo) => r.code === first)!;
  assert.deepEqual([full.players, full.max, full.mode, full.phase], [MAX_PLAYERS, MAX_PLAYERS, 'tdm', 'playing']);
  assert.equal(list.rooms.find((r: RoomInfo) => r.code === crowd[MAX_PLAYERS].code)!.players, 1);
  const refused = await viewer.ask({ t: 'join', code: first }, 'welcome', 'error');
  assert.ok(refused.t === 'error' && /full/.test(refused.msg), 'a full room refuses joins');

  await until(() => crowd[0].snap?.planes.length === MAX_PLAYERS, 6000, 'all 12 aircraft in one snapshot');
  const n0 = crowd[0].snaps, by0 = crowd[0].bytes;
  await sleep(2000);
  console.log(`      12 players: ${((crowd[0].snaps - n0) / 2).toFixed(1)} snapshots/s, ${(((crowd[0].bytes - by0) / 2) * 8 / 1000).toFixed(1)} kbit/s down per client`);
  for (const b of [...crowd, viewer]) b.close();
});

test('Ground War and map choice over the network: private rooms start on the host\'s map, public rooms list theirs, AI fill the sides, votes are safe', { timeout: 30_000 }, async () => {
  const host = await new Bot('Host').connect();
  const w = await host.enter({ t: 'create', name: 'Ice war', mode: 'gw', map: 2, pub: false, bots: true });
  assert.deepEqual([w.mode, w.map, w.isPublic], ['gw', 2, false]);
  const guest = await new Bot('Guest').connect();
  const w2 = await guest.enter({ t: 'join', code: w.code });
  assert.deepEqual([w2.mode, w2.map], ['gw', 2], 'everyone who joins is told the map by the server');
  host.fly(() => ({ roll: 0.15, pitch: 0.2, throttle: 0.7 })); guest.fly(() => ({ roll: -0.15, pitch: 0.2, throttle: 0.7 }));
  await until(() => host.match?.phase === 'playing' && !!host.match.gw, 6000, 'a Ground War under way');
  assert.equal(host.match!.map, 2);
  assert.deepEqual(host.match!.gw!.s, [100, 100]);
  assert.ok(host.match!.endsAt > 14 * 60_000, 'fifteen minutes on the clock');
  await until(() => host.roster.length === BOT_FILL_GW, 6000, 'AI pilots fill the room to eight');
  assert.deepEqual([0, 1].map((t) => host.roster.filter((r) => r[2] === t).length), [4, 4]);
  assert.deepEqual([host.me()![2], guest.me()![2]].sort(), [0, 1], 'the two people are on opposite sides');
  // A vote outside the results screen, or for nonsense, changes nothing and upsets nothing.
  for (const v of [1, 99, 'x', null, 'tdm']) { host.send({ t: 'vote', m: v }); host.send({ t: 'vote', s: 'mode', v }); host.send({ t: 'vote', s: 'map', v }); host.send({ t: 'vote', s: v, v }); }
  await sleep(300);
  assert.equal(host.match!.vote, undefined);
  assert.ok(!host.closed);

  // A map that does not exist falls back to the original; Team Deathmatch and Free-for-All take a map too.
  const odd = await new Bot('Odd').connect();
  assert.equal((await odd.enter({ t: 'create', name: 'Odd', mode: 'ffa', map: 44 })).map, 0);
  const sand = await new Bot('Sand').connect();
  const ws = await sand.enter({ t: 'create', name: 'Sand', mode: 'tdm', map: 1, pub: true });
  assert.deepEqual([ws.mode, ws.map], ['tdm', 1]);

  // Quick Play: Ground War has its own public rooms, and the browser shows every room's map.
  const q = await new Bot('Quick').connect();
  const wq = await q.enter({ t: 'quick', mode: 'gw' });
  assert.deepEqual([wq.mode, wq.isPublic], ['gw', true]);
  assert.notEqual(wq.code, w.code, 'never into a private room');
  assert.ok(Number.isInteger(wq.map) && wq.map! >= 0 && wq.map! < BATTLE_MAPS, 'a battle map, never the event\'s');
  const q2 = await new Bot('Quick 2').connect();
  assert.equal((await q2.enter({ t: 'quick', mode: 'gw' })).code, wq.code, 'the next Ground War pilot joins the same room');
  const list = await q.ask({ t: 'list' }, 'rooms');
  assert.ok(list.t === 'rooms');
  const mine = list.rooms.find((r: RoomInfo) => r.code === wq.code)!, sandRoom = list.rooms.find((r: RoomInfo) => r.code === ws.code)!;
  assert.deepEqual([mine.mode, mine.map, mine.max], ['gw', wq.map, MAX_PLAYERS]);
  assert.deepEqual([sandRoom.mode, sandRoom.map], ['tdm', 1]);
  assert.ok(!list.rooms.some((r: RoomInfo) => r.code === w.code), 'private rooms stay out of the browser');
  for (const b of [host, guest, odd, sand, q, q2]) b.close();
});

test('a dropped connection can resume its slot and score with the reconnect token', async () => {
  const a = await new Bot('Stay').connect(), b = await new Bot('Drop').connect();
  const w = await a.enter({ t: 'create', mode: 'ffa', name: 'Reconnect', pub: true });
  const wb = await b.enter({ t: 'join', code: w.code });
  a.fly(); b.fly();
  await until(() => !!b.snap?.own, 5000, 'spawn');
  b.close();
  await until(() => ((a.roster.find((r) => r[0] === wb.id)?.[9] ?? 0) & RF_OFFLINE) !== 0, 2000, 'offline flag');
  await b.connect();
  const back = await b.enter({ t: 'resume', token: wb.token });
  assert.equal(back.id, wb.id, 'same player slot');
  b.fly();
  await until(() => ((a.roster.find((r) => r[0] === wb.id)?.[9] ?? 1) & RF_OFFLINE) === 0, 2000, 'online again');
  await until(() => !!b.snap?.own || b.snaps > 5, 5000, 'snapshots after resume');
  const stale = await new Bot('Thief').connect();
  assert.equal((await stale.ask({ t: 'resume', token: 'not-a-real-token' }, 'welcome', 'error')).t, 'error');
  for (const x of [a, b, stale]) x.close();
});

test('malformed and hostile messages do not crash the server', async () => {
  const x = await new Bot('Fuzz').connect();
  for (const junk of ['not json', '{"t":"join","code":12345}', '{"t":"create","mode":"nope","name":{"a":1},"pub":"x"}', '[]', 'null', '{"t":"aircraft","id":"99"}', '{"t":"resume"}']) x.ws.send(junk);
  x.ws.send(new Uint8Array(15).fill(255)); // input before joining any room
  x.ws.send(new Uint8Array(3));
  await sleep(250); // let the error replies to the junk above arrive
  await x.enter({ t: 'quick', mode: 'ffa' });
  x.ws.send(new Uint8Array(15).fill(255));
  x.ws.send(new Uint8Array(200));
  await sleep(200);
  assert.equal(x.closed, false, 'junk is ignored, not fatal');
  x.ws.send('x'.repeat(20_000)); // over the payload limit (16 KB since saves grew with the larger roster): this connection is dropped
  await until(() => x.closed, 2000, 'oversized message to close the connection');
  const flood = await new Bot('Flood').connect();
  for (let i = 0; i < 600; i++) flood.ws.send('{"t":"list"}');
  await until(() => flood.closed, 3000, 'flooding client to be disconnected');
  const h = await (await fetch(`${HTTP}/health`)).json() as { ok: boolean };
  assert.equal(h.ok, true);
  assert.equal(server.exitCode, null, 'server process is still running');
});

test('progression: anonymous signed profile, upgrade purchases, persistence across connections, tamper and replay protection', async () => {
  const h = await (await fetch(`${HTTP}/health`)).json() as { persist: boolean };
  assert.equal(h.persist, true);
  const a = await new Bot('Saver').connect();
  assert.equal(a.profile!.coins, 200, 'new players get the starting coins');
  assert.equal(a.profile!.persist, true);
  const fresh = a.save;

  // Buy engine level 1 for the Skylance; the second level is then unaffordable.
  const bought = await a.ask({ t: 'buy', a: 0, cat: 0 }, 'profile', 'error');
  assert.ok(bought.t === 'profile');
  assert.deepEqual([a.profile!.coins, a.profile!.up.skylance?.[0]], [200 - upgradeCost(0), 1]);
  const refused = await a.ask({ t: 'buy', a: 0, cat: 0 }, 'profile', 'error');
  assert.ok(refused.t === 'error' && /coins/.test(refused.msg), 'cannot spend coins you do not have');
  // Warships: an upgrade that does nothing for a ship is refused before any coins move, and a ship not owned cannot be upgraded.
  const coins = a.profile!.coins, boat = SHIPS[0], wrong = UPGRADE_CATS.findIndex((_c, i) => !upgradeFits(boat, i));
  const noFit = await a.ask({ t: 'buy', a: boat.id, cat: wrong }, 'profile', 'error');
  assert.ok(noFit.t === 'error' && /warship/.test(noFit.msg));
  const locked = await a.ask({ t: 'buy', a: SHIPS[2].id, cat: 0 }, 'profile', 'error');
  assert.ok(locked.t === 'error' && /Unlock/.test(locked.msg));
  assert.deepEqual([a.profile!.coins, a.profile!.up[boat.key]?.[wrong] ?? 0], [coins, 0]);
  for (const junk of [{ t: 'buy', a: 99, cat: 0 }, { t: 'buy', a: 0, cat: 77 }, { t: 'buy', a: 0, cat: 'x' }, { t: 'buy' }, { t: 'gunlock', id: 3 }, { t: 'gunlock' }]) a.send(junk);
  await sleep(200);
  assert.equal(a.profile!.coins, 200 - upgradeCost(0), 'invalid purchases change nothing');
  const saved = a.save;
  a.close();

  // A brand-new connection presenting the save gets the same progress back.
  const b = new Bot('Saver'); b.save = saved;
  await b.connect();
  assert.deepEqual([b.profile!.coins, b.profile!.up.skylance?.[0]], [200 - upgradeCost(0), 1], 'progress restored from the signed save');

  // The upgrade is applied by the server in a match.
  const w = await b.enter({ t: 'create', mode: 'ffa', name: 'Loadout', pub: false });
  assert.ok(w.code);
  b.close();

  // Edited saves are rejected: the player simply starts over.
  const [body, sig] = saved.split('.');
  const forged = JSON.parse(Buffer.from(body, 'base64url').toString());
  forged.c = 999999;
  const cheat = new Bot('Cheat'); cheat.save = `${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${sig}`;
  await cheat.connect();
  assert.equal(cheat.profile!.coins, 200, 'a forged balance is ignored');
  cheat.close();

  // Replaying the older save (from before the purchase) does not refund the coins.
  const replay = new Bot('Replay'); replay.save = fresh;
  await replay.connect();
  assert.deepEqual([replay.profile!.coins, replay.profile!.up.skylance?.[0]], [200 - upgradeCost(0), 1], 'an older save cannot roll progress back');
  replay.close();
});

test('optional profile store: the newest save is kept in the database and survives a server restart', { timeout: 30_000 }, async () => {
  // Stand-in for the Upstash Redis REST API: POST a JSON command array, get { result }.
  const data = new Map<string, string>();
  let calls = 0, unauthorised = 0;
  const db = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.headers.authorization !== 'Bearer test-db-token') { unauthorised++; res.writeHead(401).end('{}'); return; }
      calls++;
      const [cmd, key, value] = JSON.parse(body) as string[];
      if (cmd === 'SET') data.set(key, value);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ result: cmd === 'GET' ? data.get(key) ?? null : 'OK' }));
    });
  });
  await new Promise<void>((ok) => db.listen(0, '127.0.0.1', ok));
  const dbUrl = `http://127.0.0.1:${(db.address() as { port: number }).port}`;
  const port = PORT + 1;
  const start = async (): Promise<ChildProcess> => {
    const p = spawn(process.execPath, ['server/index.ts'], {
      env: { ...process.env, PORT: String(port), PROFILE_SECRET: 'test-only-secret', UPSTASH_REDIS_REST_URL: dbUrl, UPSTASH_REDIS_REST_TOKEN: 'test-db-token' }, stdio: 'ignore',
    });
    for (let i = 0; i < 50; i++) {
      try { const h = await (await fetch(`http://127.0.0.1:${port}/health`)).json() as { store: boolean }; assert.equal(h.store, true); return p; } catch { await sleep(100); }
    }
    throw new Error('second server did not start');
  };
  const talk = async (save: string, buy: boolean): Promise<ProfileMessage[]> => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`), seen: ProfileMessage[] = [];
    ws.onmessage = (e) => { const m = JSON.parse(String(e.data)) as ServerMessage; if (m.t === 'profile') seen.push(m); };
    await new Promise<void>((ok) => { ws.onopen = () => ok(); });
    ws.send(JSON.stringify({ t: 'hello', name: 'Keeper', aircraft: 0, save }));
    await sleep(400);
    if (buy) { ws.send(JSON.stringify({ t: 'buy', a: 0, cat: 4 })); await sleep(500); }
    ws.close();
    await sleep(200);
    return seen;
  };
  let second = await start();
  try {
    const first = await talk('', true);
    const fresh = first[0].save, bought = first.at(-1)!;
    assert.deepEqual([first[0].coins, bought.coins, bought.up.skylance?.[4]], [200, 200 - upgradeCost(0), 1]);
    assert.equal(data.size, 1, 'the purchase was written to the database');
    assert.ok([...data.values()][0] === bought.save, 'what is stored is the signed save itself');
    // Restart: the server's memory is gone. The player returns with the save from before the purchase.
    second.kill();
    await sleep(300);
    second = await start();
    const back = await talk(fresh, false);
    const last = back.at(-1)!;
    assert.deepEqual([last.coins, last.up.skylance?.[4]], [200 - upgradeCost(0), 1], 'the stored copy wins over an older browser save');
    assert.equal(unauthorised, 0);
    assert.ok(calls >= 3);
  } finally { second.kill(); db.close(); }
});

/** A save signed with the test server's secret, as the server itself would have issued it. */
function issue(body: Record<string, unknown>): string {
  const b = Buffer.from(JSON.stringify(body)).toString('base64url');
  return `${b}.${createHmac('sha256', 'test-only-secret').update(b).digest('base64url')}`;
}

test('aircraft unlocks over the network: coins are checked by the server and rank is never asked for, locked aircraft cannot be flown or upgraded, big saves still load', { timeout: 30_000 }, async () => {
  const anvil = AIRCRAFT.find((x) => x.key === 'anvil')!, leviathan = AIRCRAFT.find((x) => x.key === 'leviathan')!;
  // A new guest: no coins to speak of.
  const poor = await new Bot('Poor', anvil.id).connect();
  assert.deepEqual(poor.profile!.air, []);
  const no = await poor.ask({ t: 'unlock', a: anvil.id }, 'profile', 'error');
  assert.ok(no.t === 'error' && /coins/.test(no.msg) && !/rank/i.test(no.msg), 'only the price stands in the way');
  const up = await poor.ask({ t: 'buy', a: anvil.id, cat: 0 }, 'profile', 'error');
  assert.ok(up.t === 'error' && /Unlock/.test(up.msg), 'a locked aircraft cannot be upgraded');
  const paint = await poor.ask({ t: 'skin', a: anvil.id, s: 1 }, 'profile', 'error');
  assert.ok(paint.t === 'error' && /Unlock/.test(paint.msg), 'or painted');
  assert.equal(poor.profile!.coins, 200);
  // Asking to fly it anyway gets the first free aircraft.
  await poor.enter({ t: 'create', mode: 'ffa', name: 'Locked', pub: false });
  await until(() => !!poor.me(), 3000, 'roster');
  assert.equal(poor.me()![3], 0, 'the server put the pilot in a free aircraft');
  poor.send({ t: 'aircraft', id: leviathan.id });
  poor.close();

  // A junior pilot (Senior Airman) with coins buys the Leviathan, which once needed Squadron Leader, and then the Anvil.
  const stats = { kills: 0, deaths: 0, assists: 0, targets: 0, wins: 0, matches: 0, earned: 0, pvp: 0, best: 0, xp: 900, multi: 0 };
  const rich = new Bot('Rich', anvil.id); rich.save = issue({ v: 1, id: 'richpilot0001', n: 5, c: 5000, u: {}, s: stats, k: {} });
  await rich.connect();
  const far = await rich.ask({ t: 'unlock', a: leviathan.id }, 'profile', 'error');
  assert.equal(far.t, 'profile', 'rank does not stand in the way');
  assert.deepEqual([rich.profile!.coins, rich.profile!.air], [5000 - leviathan.price, ['leviathan']]);
  // Event aircraft are still earned, never bought, whatever the coins.
  for (const ev of AIRCRAFT.filter((x) => x.event)) { const r = await rich.ask({ t: 'unlock', a: ev.id }, 'profile', 'error'); assert.ok(r.t === 'error' && /earned in its event/.test(r.msg), ev.key); }
  const got = await rich.ask({ t: 'unlock', a: anvil.id }, 'profile', 'error');
  assert.equal(got.t, 'profile');
  assert.deepEqual([rich.profile!.coins, [...rich.profile!.air!].sort()], [5000 - leviathan.price - anvil.price, ['anvil', 'leviathan']]);
  await rich.ask({ t: 'unlock', a: anvil.id }, 'profile', 'error');
  assert.equal(rich.profile!.coins, 5000 - leviathan.price - anvil.price, 'never charged twice');
  for (const junk of [{ t: 'unlock', a: 0 }, { t: 'unlock', a: 99 }, { t: 'unlock' }, { t: 'unlock', a: 'anvil' }]) rich.send(junk);
  const bought = await rich.ask({ t: 'buy', a: anvil.id, cat: 4 }, 'profile', 'error');
  assert.equal(bought.t, 'profile', 'now it can be upgraded');
  rich.send({ t: 'aircraft', id: anvil.id });
  await rich.enter({ t: 'create', mode: 'ffa', name: 'Owned', pub: false });
  await until(() => !!rich.me(), 3000, 'roster');
  assert.equal(rich.me()![3], anvil.id, 'and flown');
  const saved = rich.save;
  rich.close();
  const back = new Bot('Rich'); back.save = saved;
  await back.connect();
  assert.deepEqual([[...back.profile!.air!].sort(), back.profile!.up.anvil?.[4]], [['anvil', 'leviathan'], 1], 'the unlocks are in the signed save');
  back.close();

  // The largest save a pilot can build up (everything bought, upgraded, painted and flown) is still accepted.
  const u: Record<string, number[]> = {}, k: Record<string, number[]> = {}, pa: Record<string, number[]> = {};
  for (const x of AIRCRAFT) { u[x.key] = [5, 5, 5, 5, 5, 5, 5, 5, 5]; k[x.key] = [(1 << SKINS.length) - 1, SKINS.length - 1]; pa[x.key] = [9999999, 9999999, 9999999, 999999999]; }
  const big = issue({ v: 1, id: 'everything00001', n: 123456, c: 9999999, u, s: { ...stats, kills: 9999999, deaths: 9999999, earned: 999999999, xp: 999999999 }, k, o: AIRCRAFT.filter((x) => x.price > 0).map((x) => x.key), pa });
  const ace = new Bot('Ace', leviathan.id); ace.save = big;
  await ace.connect();
  assert.equal(ace.profile!.coins, 9999999, `a ${big.length}-character save loads`);
  assert.equal(ace.profile!.air!.length, AIRCRAFT.filter((x) => x.price > 0).length);
  assert.ok(ace.save.length < 12_000, `re-issued save is ${ace.save.length} characters`);
  ace.close();
});

test('rank rewards over the network: worn only from their rank, kept in the save, shown on the roster, and never paid for after the fact', { timeout: 20_000 }, async () => {
  // A Flight Sergeant from before rank rewards: the save says nothing about promotions or cosmetics.
  const stats = { kills: 0, deaths: 0, assists: 0, targets: 0, wins: 0, matches: 0, earned: 0, pvp: 0, best: 0, xp: 3100, multi: 0 };
  const vet = new Bot('Veteran'); vet.save = issue({ v: 1, id: 'veteranpilot01', n: 7, c: 640, u: {}, s: stats, k: {} });
  await vet.connect();
  assert.deepEqual([vet.profile!.coins, vet.profile!.stats.xp, vet.profile!.cos], [640, 3100, [0, 0, 0]], 'nothing reset, nothing paid for ranks already held');
  // Title 2 (Sergeant), trail 1 (Sergeant) and banner 1 (Flight Sergeant) are theirs; title 6 (Air Commodore) is not.
  for (const [k, id] of [['title', 2], ['trail', 1], ['banner', 1]] as const) assert.equal((await vet.ask({ t: 'wear', k, id }, 'profile', 'error')).t, 'profile', k);
  assert.deepEqual(vet.profile!.cos, [2, 1, 1]);
  const high = await vet.ask({ t: 'wear', k: 'title', id: 6 }, 'profile', 'error');
  assert.ok(high.t === 'error' && /higher rank/.test(high.msg));
  for (const junk of [{ t: 'wear', k: 'trail', id: 99 }, { t: 'wear', k: 'trail', id: '1' }, { t: 'wear', k: 'banner', id: -1 }, { t: 'wear', k: 'title' }]) assert.equal((await vet.ask(junk, 'profile', 'error')).t, 'error', JSON.stringify(junk));
  for (const junk of [{ t: 'wear' }, { t: 'wear', k: 'hat', id: 1 }]) vet.send(junk);
  // Rank paint: Cadet Stripes (Senior Airman) is free to wear; Squadron Crimson (Squadron Leader) is refused, whatever the coins.
  assert.equal((await vet.ask({ t: 'skin', a: 0, s: 11 }, 'profile', 'error')).t, 'profile');
  assert.deepEqual([vet.profile!.skins!.skylance, vet.profile!.coins], [[1 | (1 << 11), 11], 640]);
  const crimson = await vet.ask({ t: 'skin', a: 0, s: 13 }, 'profile', 'error');
  assert.ok(crimson.t === 'error' && /Squadron Leader/.test(crimson.msg));
  assert.deepEqual([vet.profile!.cos, vet.profile!.coins], [[2, 1, 1], 640], 'the junk changed nothing');
  // In a match the others see the badge, the title and the trail.
  await vet.enter({ t: 'create', mode: 'ffa', name: 'Dressed', pub: false });
  await until(() => !!vet.me(), 3000, 'roster');
  assert.deepEqual(vet.me()!.slice(11), [4, '', 2 | (1 << 5)]);
  // Taking the title off mid-match shows at once.
  await vet.ask({ t: 'wear', k: 'title', id: 0 }, 'profile', 'error');
  await until(() => vet.me()![13] === 1 << 5, 3000, 'roster without the title');
  const saved = vet.save;
  vet.close();
  const back = new Bot('Veteran'); back.save = saved;
  await back.connect();
  assert.deepEqual([back.profile!.cos, back.profile!.coins, back.profile!.skins!.skylance[1]], [[0, 1, 1], 640, 11], 'it is all in the signed save');
  back.close();
});

test('daily missions over the network: listed with progress, claimed once, replay-proof, rolled over by the server clock', async () => {
  const day = dayOf(Date.now()), list = dailyMissions(day);
  const fresh = await new Bot('Fresh').connect();
  const v = fresh.profile!.missions!;
  assert.deepEqual(v.list.map((m) => [m.kind, m.goal, m.coins, m.p, m.c]), list.map((m) => [m.kind, m.goal, m.coins, 0, 0]));
  assert.ok(v.left > 0 && v.left <= DAY_MS);
  await fresh.ask({ t: 'claim', i: 0 }, 'profile');
  assert.equal(fresh.profile!.coins, 200, 'an unfinished mission pays nothing');
  for (const junk of [{ t: 'claim' }, { t: 'claim', i: -1 }, { t: 'claim', i: 99 }, { t: 'claim', i: 'x' }, { t: 'claim', i: 1.5 }]) fresh.send(junk);
  await sleep(200);
  assert.equal(fresh.profile!.coins, 200);
  fresh.close();

  // A pilot who has finished the first two missions of today.
  const stats = { kills: 0, deaths: 0, assists: 0, targets: 0, wins: 0, matches: 0, earned: 0 };
  const done = issue({ v: 1, id: 'mission-pilot-1', n: 5, c: 300, u: {}, s: stats, m: { d: day, p: [list[0].goal, list[1].goal, 0], c: [0, 0, 0] } });
  const a = new Bot('Claimer'); a.save = done;
  await a.connect();
  assert.deepEqual(a.profile!.missions!.list.map((m) => m.p), [list[0].goal, list[1].goal, 0]);
  await a.ask({ t: 'claim', i: 0 }, 'profile');
  assert.equal(a.profile!.coins, 300 + list[0].coins);
  await a.ask({ t: 'claim', i: 0 }, 'profile');
  a.send({ t: 'claim', i: 0 }); a.send({ t: 'claim', i: 0 }); a.send({ t: 'claim', i: 2 });
  await sleep(250);
  assert.equal(a.profile!.coins, 300 + list[0].coins, 'repeat claims and unfinished missions pay nothing');
  assert.deepEqual(a.profile!.missions!.list.map((m) => m.c), [1, 0, 0]);
  const after = a.save;
  a.close();
  // Presenting the save from before the claim does not bring the reward back.
  const r = new Bot('Replay'); r.save = done;
  await r.connect();
  assert.equal(r.profile!.coins, 300 + list[0].coins);
  await r.ask({ t: 'claim', i: 0 }, 'profile');
  assert.equal(r.profile!.coins, 300 + list[0].coins);
  await r.ask({ t: 'claim', i: 1 }, 'profile');
  assert.equal(r.profile!.coins, 300 + list[0].coins + list[1].coins, 'the second finished mission is still claimable, once');
  r.close();
  assert.ok(after.length < 1800, 'the save still fits');

  // Yesterday's progress: finished missions are paid automatically, then today's start from zero.
  const old = dailyMissions(day - 1);
  const y = new Bot('Yesterday'); y.save = issue({ v: 1, id: 'mission-pilot-2', n: 3, c: 100, u: {}, s: stats, m: { d: day - 1, p: [old[0].goal, 0, old[2].goal], c: [1, 0, 0] } });
  await y.connect();
  assert.equal(y.profile!.coins, 100 + old[2].coins, 'unclaimed finished mission paid at the reset; the claimed one is not paid again');
  assert.deepEqual(y.profile!.missions!.list.map((m) => [m.kind, m.p, m.c]), list.map((m) => [m.kind, 0, 0]));
  y.close();

  // A save from before missions existed is still accepted, with its coins intact.
  const legacy = new Bot('Legacy'); legacy.save = issue({ v: 1, id: 'legacy-pilot-1', n: 9, c: 777, u: { skylance: [2, 0, 0, 0, 0, 0, 0, 0, 0] }, s: stats });
  await legacy.connect();
  assert.deepEqual([legacy.profile!.coins, legacy.profile!.up.skylance?.[0], legacy.profile!.missions!.list.length], [777, 2, 3]);
  legacy.close();
});

test('skins over the network: bought once, equipped freely, saved, and shown to the other players', async () => {
  const stats = { kills: 0, deaths: 0, assists: 0, targets: 0, wins: 0, matches: 0, earned: 0 };
  const a = new Bot('Painter'); a.save = issue({ v: 1, id: 'skin-pilot-1', n: 2, c: 1000, u: {}, s: stats });
  await a.connect();
  assert.deepEqual(a.profile!.skins, {}, 'a save from before skins existed starts with the standard finish');
  // Buy Woodland (1) for the Skylance: paid once and equipped.
  await a.ask({ t: 'skin', a: 0, s: 1 }, 'profile', 'error');
  assert.deepEqual([a.profile!.coins, a.profile!.skins!.skylance], [1000 - SKINS[1].price, [0b11, 1]]);
  // Equip it again, switch back to standard, and back: all free.
  await a.ask({ t: 'skin', a: 0, s: 1 }, 'profile', 'error');
  await a.ask({ t: 'skin', a: 0, s: 0 }, 'profile', 'error');
  assert.deepEqual([a.profile!.coins, a.profile!.skins!.skylance], [1000 - SKINS[1].price, [0b11, 0]]);
  await a.ask({ t: 'skin', a: 0, s: 1 }, 'profile', 'error');
  assert.equal(a.profile!.coins, 1000 - SKINS[1].price, 'an owned scheme is never charged again');
  // Ownership is per aircraft; too expensive is refused; junk is ignored.
  assert.equal(a.profile!.skins!.razorwing, undefined);
  await a.ask({ t: 'skin', a: 1, s: 6 }, 'profile', 'error');
  const left = 1000 - SKINS[1].price - SKINS[6].price;
  assert.deepEqual([a.profile!.coins, a.profile!.skins!.razorwing], [left, [(1 << 6) | 1, 6]]);
  const refused = await a.ask({ t: 'skin', a: 2, s: 10 }, 'profile', 'error');
  assert.ok(refused.t === 'error' && /coins/.test(refused.msg));
  for (const junk of [{ t: 'skin' }, { t: 'skin', a: 0, s: 99 }, { t: 'skin', a: 99, s: 1 }, { t: 'skin', a: 0, s: -1 }, { t: 'skin', a: 0, s: 'x' }, { t: 'skin', a: 0, s: 1.5 }]) a.send(junk);
  await sleep(200);
  assert.deepEqual([a.profile!.coins, a.profile!.skins!.skylance, a.profile!.skins!.ironhide], [left, [0b11, 1], undefined]);

  // In a match, the other player's client is told which scheme each aircraft wears.
  const room = await a.enter({ t: 'create', mode: 'ffa', name: 'Paint', pub: false });
  const b = await new Bot('Watcher', 1).connect();
  await b.enter({ t: 'join', code: room.code });
  a.fly(); b.fly();
  await until(() => (b.roster.find((r) => r[0] === a.id)?.[10] ?? -1) === 1 && (a.roster.find((r) => r[0] === b.id)?.[10] ?? -1) === 0, 8000, 'skins in both rosters');
  const saved = a.save;
  a.close(); b.close();

  // The scheme is still owned and equipped on the next visit.
  const again = new Bot('Painter'); again.save = saved;
  await again.connect();
  assert.deepEqual([again.profile!.coins, again.profile!.skins!.skylance, again.profile!.skins!.razorwing], [left, [0b11, 1], [(1 << 6) | 1, 6]]);
  again.close();
  // A save claiming to wear a scheme it does not own is put back on the standard finish.
  const cheat = new Bot('Cheat'); cheat.save = issue({ v: 1, id: 'skin-pilot-2', n: 1, c: 0, u: {}, s: stats, k: { skylance: [1, 8], bogus: [255, 3] } });
  await cheat.connect();
  assert.deepEqual(cheat.profile!.skins, {});
  cheat.close();
});

// ---- accounts, migration and leaderboards over the network ---------------------------------------

const PW = 'correct-horse-7';
/** A guest's progress as a save from before missions, paint, XP and PvP counts existed. */
const veteran = (id: string): string => issue({ v: 1, id, n: 41, c: 1850, u: { skylance: [3, 2, 0, 1, 0, 0, 0, 0, 0] }, s: { kills: 37, deaths: 20, assists: 9, targets: 55, wins: 6, matches: 14, earned: 3900 } });

test('accounts: a guest registers and the verified progress moves in once; forged, repeated and failed attempts change nothing', { timeout: 30_000 }, async () => {
  const save = veteran('net-guest-1');
  const g = new Bot('OldHand'); g.save = save; await g.connect();
  assert.deepEqual([g.profile!.coins, g.profile!.stats.kills, g.profile!.stats.xp, g.profile!.stats.pvp, g.profile!.acct, g.profile!.accounts], [1850, 37, 7800, 37, undefined, true]);
  const original = g.save;

  // A failed registration (name taken, weak password) leaves the guest exactly as it was.
  assert.equal((await api('register', { username: 'AceHunter', password: PW, save })).status, 409);
  assert.equal((await api('register', { username: 'NetVeteran', password: 'short', save })).status, 400);
  const still = new Bot('OldHand'); still.save = original; await still.connect();
  assert.equal(still.profile!.coins, 1850); still.close();

  // A forged or altered save proves nothing: the account is made, with a new pilot's progress.
  const [body, sig] = save.split('.');
  const rich = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), c: 999999 })).toString('base64url');
  const forged = await api('register', { username: 'Forger', password: PW, save: `${rich}.${sig}` });
  assert.deepEqual([forged.status, forged.migrated], [200, false]);
  const f = new Bot('x'); f.tok = String(forged.token); await f.connect();
  assert.equal(f.profile!.coins, 200); f.close();

  const reg = await api('register', { username: 'NetVeteran', password: PW, save: original });
  assert.deepEqual([reg.status, reg.migrated, reg.name], [200, true, 'NetVeteran']);
  assert.match(String(reg.recovery), /^([A-Z2-9]{4}-){3}[A-Z2-9]{4}$/);
  // The connection that was playing as the guest carries straight on as the account.
  await until(() => g.profile!.acct?.name === 'NetVeteran', 2000, 'the open connection to become the account');
  assert.deepEqual([g.profile!.coins, g.profile!.save], [1850, '']);
  g.close();

  // The old guest save is now void: presenting it again, or registering with it again, yields a new pilot.
  const ghost = new Bot('Ghost'); ghost.save = original; await ghost.connect();
  assert.deepEqual([ghost.profile!.coins, ghost.profile!.stats.kills, ghost.profile!.acct], [200, 0, undefined]);
  ghost.close();
  const twin = await api('register', { username: 'Twin', password: PW, save: original });
  assert.deepEqual([twin.status, twin.migrated], [200, false]);

  // Another computer: log in, and the whole profile is there.
  const login = await api('login', { username: 'netveteran', password: PW });
  assert.equal(login.status, 200);
  const d = new Bot('ignored'); d.tok = String(login.token); await d.connect();
  assert.deepEqual([d.profile!.acct?.name, d.profile!.coins, d.profile!.up.skylance, d.profile!.stats.kills, d.profile!.stats.xp], ['NetVeteran', 1850, [3, 2, 0, 1, 0, 0, 0, 0, 0, 0], 37, 7800]);
  d.send({ t: 'buy', a: 0, cat: 2 });
  await until(() => d.profile!.coins === 1850 - upgradeCost(0), 2000, 'an upgrade bought on the account');
  const e = new Bot('ignored'); e.tok = String(reg.token); await e.connect();
  assert.equal(e.profile!.coins, 1850 - upgradeCost(0), 'both devices see the same account');
  // Gun Lock Range is bought on the server like any upgrade: four levels fit this purse, the fifth does not.
  const left = 1850 - upgradeCost(0) - [0, 1, 2, 3].reduce((sum, l) => sum + upgradeCost(l, 9), 0);
  for (let l = 0; l < 4; l++) e.send({ t: 'buy', a: 0, cat: 9 });
  await until(() => e.profile!.coins === left, 2000, 'four levels of gun lock range bought');
  const tooDear = await e.ask({ t: 'buy', a: 0, cat: 9 }, 'profile', 'error');
  assert.ok(tooDear.t === 'error' && /coins/.test(tooDear.msg), 'the next level is refused, not given on credit');
  assert.deepEqual([e.profile!.up.skylance?.[9], e.profile!.up.skylance?.[2], e.profile!.coins], [4, 1, left]);
  const w = await e.enter({ t: 'create', mode: 'ffa', name: 'Named', pub: false });
  await until(() => e.roster.some((r) => r[0] === w.id), 2000, 'roster');
  assert.equal(e.me()![1], 'NetVeteran', 'an account flies under its username');
  d.close(); e.close();
});

test('callsigns: an account flies under its username, and a guest cannot borrow a registered pilot\'s name', { timeout: 30_000 }, async () => {
  const reg = await api('register', { username: 'RealOwner', password: PW });
  assert.equal(reg.status, 200);
  // The owner types some other callsign: signed in, the username is what everyone sees.
  const owner = new Bot('Something Else'); owner.tok = String(reg.token);
  await owner.connect();
  assert.equal(owner.profile!.acct?.name, 'RealOwner'); assert.equal(owner.profile!.call, undefined);
  const room = await owner.enter({ t: 'create', name: 'Names', mode: 'ffa', pub: false, bots: false });
  // A guest asking for that name (in any capitals) plays on, under a marked variant, and is told so.
  const copy = new Bot('realowner'); await copy.connect();
  assert.equal(copy.profile!.call, 'realowner-guest'); assert.equal(copy.profile!.acct, undefined);
  await copy.enter({ t: 'join', code: room.code });
  // A guest with a free callsign is left alone.
  const free = new Bot('Free Bird'); await free.connect();
  assert.equal(free.profile!.call, undefined);
  await free.enter({ t: 'join', code: room.code });
  await until(() => owner.roster.length === 3, 3000, 'three pilots in the roster');
  assert.deepEqual(owner.roster.map((r) => r[1]).sort(), ['Free Bird', 'RealOwner', 'realowner-guest']);
  // Long names keep their start: the marker replaces the end.
  const long = await api('register', { username: 'A_Very_Long_Name', password: PW });
  assert.equal(long.status, 200);
  const twin = new Bot('A_Very_Long_Name'); await twin.connect();
  assert.equal(twin.profile!.call, 'A_Very_Long_Na-G');
  // Once the account is deleted the name is free for guests again.
  assert.equal((await api('delete', { password: PW }, String(long.token))).status, 200);
  twin.close(); await twin.connect();
  assert.equal(twin.profile!.call, undefined);
  for (const b of [owner, copy, free, twin]) b.close();
});

test('accounts: sessions, recovery and limits protect an account from anyone but its owner', { timeout: 30_000 }, async () => {
  const reg = await api('register', { username: 'Keeper_1', password: PW });
  const tok = String(reg.token);
  assert.equal((await api('me', {}, tok)).name, 'Keeper_1');
  for (const bad of ['', 'x'.repeat(43), `${tok.slice(0, -1)}_`]) assert.equal((await api('me', {}, bad)).status, 401);
  assert.equal((await api('password', { current: 'not-the-password', password: 'new-password-1' }, tok)).status, 403);
  assert.equal((await api('delete', { password: 'not-the-password' }, tok)).status, 403);
  assert.equal((await api('login', { username: 'Keeper_1', password: 'not-the-password' })).status, 401);

  // A made-up session token: told it is not signed in, and plays as a guest.
  const x = new Bot('Intruder'); x.tok = 'A'.repeat(43); await x.connect();
  assert.deepEqual([x.notice, x.profile!.acct, x.profile!.coins], ['expired', undefined, 200]);
  x.close();

  // Forgotten password: the recovery code sets a new one and ends every session.
  const rec = await api('recover', { username: 'Keeper_1', code: reg.recovery, password: 'new-password-1' });
  assert.equal(rec.status, 200);
  assert.equal((await api('me', {}, tok)).status, 401, 'the old session ended');
  assert.equal((await api('recover', { username: 'Keeper_1', code: reg.recovery, password: 'new-password-2' })).status, 401, 'a code works once');
  assert.equal((await api('login', { username: 'Keeper_1', password: 'new-password-1' })).status, 200);
  assert.equal((await api('logout', {}, String(rec.token))).status, 200);
  assert.equal((await api('me', {}, String(rec.token))).status, 401);

  for (let i = 0; i < 8; i++) assert.equal((await api('login', { username: 'Keeper_1', password: `guess-${i}-guess` })).status, 401);
  assert.equal((await api('login', { username: 'Keeper_1', password: 'new-password-1' })).status, 429, 'password guessing is cut off');

  // Hostile requests are refused without harm.
  assert.equal((await fetch(`${HTTP}/api/login`, { method: 'POST', body: '{"username":' })).status, 400);
  assert.equal((await fetch(`${HTTP}/api/login`, { method: 'POST', body: JSON.stringify({ username: 'a', password: 'x'.repeat(40_000) }) }).catch(() => ({ status: 413 }))).status, 413);
  assert.equal((await api('nothing-here', {})).status, 404);
  assert.equal((await api('register', { username: { $ne: 1 }, password: ['x'] })).status, 400);
});

test('accounts: guest progress from another browser can be folded into an account once', { timeout: 30_000 }, async () => {
  const reg = await api('register', { username: 'HomeFirst', password: PW }), tok = String(reg.token);
  const school = veteran('net-guest-2');
  const me = await api('me', { save: school }, tok);
  assert.deepEqual([me.moved, me.guest], [false, { coins: 1850, xp: 7800, kills: 37 }]);
  assert.equal((await api('transfer', { save: `${school}x` }, tok)).status, 400, 'a damaged save is refused');
  assert.equal((await api('transfer', { save: veteran('net-guest-1') }, tok)).status, 400, 'progress already moved into another account is refused');
  assert.equal((await api('transfer', { save: school })).status, 401, 'signed-out requests are refused');
  const done = await api('transfer', { save: school }, tok);
  assert.deepEqual([done.status, done.coins], [200, 200 + 1850 - 200]);
  assert.equal((await api('transfer', { save: veteran('net-guest-3') }, tok)).status, 409, 'only once per account');
  assert.equal((await api('me', { save: veteran('net-guest-3') }, tok)).guest, null);
  const b = new Bot('x'); b.tok = tok; await b.connect();
  assert.deepEqual([b.profile!.coins, b.profile!.stats.kills, b.profile!.up.skylance], [1850, 37, [3, 2, 0, 1, 0, 0, 0, 0, 0, 0]]);
  b.close();
  // The moved guest save is void, and the one that was refused still works.
  const gone = new Bot('x'); gone.save = school; await gone.connect();
  const kept = new Bot('x'); kept.save = veteran('net-guest-3'); await kept.connect();
  assert.deepEqual([gone.profile!.coins, kept.profile!.coins], [200, 1850]);
  gone.close(); kept.close();
});

test('leaderboards: server-recorded results, ranked and filtered, with the pilot\'s own place and public profiles', { timeout: 30_000 }, async () => {
  type Row = { name: string; v: number; xp: number };
  type Page = ApiReply & { rows: Row[]; me: (Row & { rank: number }) | null; total: number; pages: number; page: number; resets: number };
  const ace = String((await api('login', { username: 'AceHunter', password: PW })).token);
  const all = await api('board?b=kills&t=all', undefined, ace) as Page;
  assert.equal(all.status, 200);
  // NetVeteran and HomeFirst brought 37 kills each from their guest saves; AceHunter shot one aircraft down in the combat test above.
  assert.deepEqual(all.rows.map((r) => [r.name, r.v]), [['HomeFirst', 37], ['NetVeteran', 37], ['AceHunter', 1]]);
  assert.deepEqual([all.me!.name, all.me!.rank, all.me!.v, all.total, all.pages, all.resets], ['AceHunter', 3, 1, 3, 1, 0]);
  assert.ok(!all.rows.some((r) => r.name === 'Target' || r.name === 'Forger'), 'guests and pilots with nothing to show are not listed');

  // Only today's and this week's flying counts on the daily and weekly boards.
  for (const span of ['day', 'week']) {
    const p = await api(`board?b=kills&t=${span}`, undefined, ace) as Page;
    assert.deepEqual(p.rows.map((r) => [r.name, r.v]), [['AceHunter', 1]], span);
    assert.equal(p.me!.rank, 1);
    assert.ok(p.resets > 0 && p.resets <= 7 * DAY_MS);
  }
  const xp = await api('board?b=xp&t=all') as Page;
  assert.equal(xp.me, null, 'no standing without signing in');
  assert.deepEqual(xp.rows.slice(0, 2).map((r) => r.v), [7800, 7800]);
  const aceXp = xp.rows.find((r) => r.name === 'AceHunter')!.v;
  assert.ok(aceXp >= 2 * COIN_KILL_IDLE, 'the kill earned XP');
  assert.equal((await api('board?b=xp&t=day') as Page).rows[0].v, aceXp, 'all of it today');
  // Not enough matches for a ratio ranking yet: listed nowhere on that board, and told so.
  const kd = await api('board?b=kd&t=day', undefined, ace) as Page;
  assert.deepEqual([kd.rows.length, kd.me!.rank], [0, 0]);
  assert.deepEqual(((await api('board?b=kd&t=all')) as Page).rows.map((r) => r.name), ['HomeFirst', 'NetVeteran']);

  const card = await api('pilot?u=acehunter');
  assert.deepEqual([card.status, card.name, (card.stats as { kills: number }).kills], [200, 'AceHunter', 1]);
  assert.ok(!('coins' in card) && !JSON.stringify(card).includes('pass'), 'nothing private in a public profile');
  assert.equal((await api('pilot?u=nobody_here')).status, 404);
  assert.equal((await api('board?b=coins')).status, 400);
  assert.equal((await api("board?b=xp&t=day' OR 1=1")).status, 400);
  assert.equal(((await api('board?b=kills&page=99')) as Page).page, 1, 'page numbers are clamped');
});

test('squadrons, friends and parties over the network: tags in the roster, parties matched onto one side, friends joined, privacy respected', { timeout: 60_000 }, async () => {
  const PW = 'correct-horse-7';
  const mk = async (name: string): Promise<Bot> => {
    const b = new Bot(name);
    const reg = await api('register', { username: name, password: PW });
    assert.equal(reg.status, 200, String(reg.error));
    b.tok = String(reg.token);
    return b.connect();
  };
  const lead = await mk('SqLeader'), wing = await mk('SqWing'), third = await mk('SqThird'), out = await mk('Outsider');
  const guest = await new Bot('Just Visiting').connect();
  type State = { friends: { name: string; status: string; where?: string; joinable?: boolean; friend?: boolean; mate?: boolean }[]; inbound: string[]; outbound: string[]; blocked: string[];
    squad: { name: string; tag: string; role: number } | null; party: { leader: string; members: { name: string; status: string }[]; invited: string[] } | null; partyInvites: string[]; mates: { name: string }[]; prefs: Record<string, unknown> };
  const state = async (b: Bot): Promise<State> => { const r = await api('social', undefined, b.tok); assert.equal(r.status, 200, String(r.error)); return r as unknown as State; };
  const ok = async (path: string, body: Record<string, unknown>, b: Bot): Promise<ApiReply> => { const r = await api(path, body, b.tok); assert.equal(r.status, 200, `${path}: ${String(r.error)}`); return r; };

  // Guests have none of this, and are refused politely; a made-up token is no better.
  for (const path of ['social', 'find?u=sq']) assert.equal((await api(path)).status, 401, path);
  for (const path of ['friend', 'sq/create', 'party/invite', 'block', 'prefs']) assert.equal((await api(path, { name: 'SqLeader', tag: 'XX' })).status, 401, path);
  assert.equal((await api('friend', { name: 'SqWing' }, 'x'.repeat(40))).status, 401);
  assert.equal((await api('sq/nonsense', {}, lead.tok)).status, 404);

  // A squadron: created, asked to join, approved.
  assert.deepEqual((await api('find?u=sqw', undefined, lead.tok)).names, ['SqWing']);
  const made = await ok('sq/create', { name: 'Night Owls', tag: 'owl', open: false }, lead);
  assert.deepEqual([made.name, made.tag], ['Night Owls', 'OWL']);
  assert.equal((await api('sq/create', { name: 'Night Owls', tag: 'OWX' }, wing.tok)).status, 409);
  assert.equal((await ok('sq/join', { name: 'Night Owls' }, wing)).joined, false);
  await until(() => lead.nudges.includes('squad:SqWing'), 2000, 'the owner hears of the request');
  assert.equal((await api('sq/answer', { name: 'SqWing', ok: true }, out.tok)).status, 409, 'an outsider cannot approve anyone');
  assert.equal((await api('sq/answer', { name: 'SqWing', ok: true }, wing.tok)).status, 409, 'nor can the applicant');
  await ok('sq/answer', { name: 'SqWing', ok: true }, lead);
  const card = await api('squad?n=owl', undefined, lead.tok);
  assert.deepEqual((card.members as { name: string; role: number }[]).map((m) => [m.name, m.role]), [['SqLeader', 2], ['SqWing', 0]]);
  assert.deepEqual(card.requests, []);
  assert.equal((await api('squad?n=Night%20Owls')).requests, undefined, 'the public page has no waiting list');
  assert.equal((await api('sq/kick', { name: 'SqLeader' }, wing.tok)).status, 403);
  assert.ok(((await api('squads?b=xp')).rows as { tag: string }[]).some((r) => r.tag === 'OWL'), 'listed on the squadron leaderboard');
  assert.equal((await api('squads?b=coins')).status, 400);

  // Friends, with who is online.
  assert.equal((await ok('friend', { name: 'SqWing' }, lead)).friends, false);
  await until(() => wing.nudges.includes('friend:SqLeader'), 2000, 'the request is announced');
  assert.deepEqual((await state(wing)).inbound, ['SqLeader']);
  assert.equal((await ok('friend', { name: 'SqLeader' }, wing)).friends, true);
  await ok('friend', { name: 'SqWing' }, third); await ok('friend', { name: 'SqThird' }, wing);
  let s = await state(lead);
  assert.deepEqual(s.friends, [{ name: 'SqWing', status: 'on', friend: true, mate: true }]);
  assert.deepEqual([s.squad, s.party, s.mates], [{ name: 'Night Owls', tag: 'OWL', role: 2 }, null, []]);

  // A party: friends and squadron mates only, by invitation, and only the invited pilot can accept.
  assert.equal((await api('party/invite', { name: 'Outsider' }, lead.tok)).status, 403);
  assert.equal((await api('party/accept', { name: 'SqLeader' }, wing.tok)).status, 404, 'nothing to accept yet');
  await ok('party/invite', { name: 'SqWing' }, lead);
  await until(() => wing.nudges.includes('party:SqLeader'), 2000, 'the invitation is announced');
  assert.deepEqual((await state(wing)).partyInvites, ['SqLeader']);
  assert.equal((await api('party/accept', { name: 'SqLeader' }, third.tok)).status, 404, 'an invitation is for one pilot');
  await ok('party/accept', { name: 'SqLeader' }, wing);
  s = await state(lead);
  assert.deepEqual(s.party, { leader: 'SqLeader', members: [{ name: 'SqLeader', status: 'on' }, { name: 'SqWing', status: 'on' }], invited: [] });
  assert.equal((await api('party/invite', { name: 'SqThird' }, wing.tok)).status, 403, 'only the leader invites');
  assert.equal((await api('party/kick', { name: 'SqLeader' }, wing.tok)).status, 403);

  // The leader goes into matchmaking: the party is told where, lands on the same side, and wears its tag.
  const w = await lead.enter({ t: 'quick', mode: 'tdm' });
  await until(() => wing.follows.includes(w.code), 2000, 'the party is asked to follow');
  assert.deepEqual(third.follows, [], 'nobody else is');
  await wing.enter({ t: 'join', code: wing.follows[0] });
  lead.fly(() => ({ roll: 0.15, pitch: 0.2, throttle: 0.7 })); wing.fly(() => ({ roll: -0.15, pitch: 0.2, throttle: 0.7 }));
  await until(() => !!lead.me() && lead.roster.some((r) => r[0] === wing.id), 3000, 'both in the roster');
  const rowOf = (viewer: Bot, b: Bot): RosterRow => viewer.roster.find((r) => r[0] === b.id)!;
  assert.equal(rowOf(lead, wing)[2], lead.me()![2], 'party members are on the same side');
  await until(() => rowOf(lead, wing)[12] === 'OWL' && lead.me()![12] === 'OWL', 3000, 'squadron tags in the roster');
  await guest.enter({ t: 'join', code: w.code });
  await until(() => lead.roster.some((r) => r[0] === guest.id), 3000, 'a guest in the same room');
  assert.equal(rowOf(lead, guest).length, 12, 'a guest has no tag, and plays as ever');

  // Friends see where a friend is flying and can join; pilots who are not friends cannot.
  let t = await state(third);
  assert.deepEqual(t.friends, [{ name: 'SqWing', status: 'game', friend: true, mate: false, where: `Team Deathmatch · ${MAP_INFO[w.map ?? 0].name}`, joinable: true }]);
  assert.equal((await state(lead)).friends[0].joinable, false, 'already in the same match');
  const refusal = await out.ask({ t: 'joinFriend', name: 'SqWing' }, 'welcome', 'error');
  assert.equal(refusal.t, 'error');
  assert.equal((await guest.ask({ t: 'joinFriend', name: 'SqLeader' }, 'welcome', 'error')).t, 'error');
  assert.equal((await third.enter({ t: 'joinFriend', name: 'sqwing' })).code, w.code);
  third.send({ t: 'leave' });
  // Privacy: a pilot can stop friends joining, or hide being online at all.
  await ok('prefs', { requests: true, invites: 0, status: true, join: false }, wing);
  assert.equal((await state(third)).friends[0].joinable, false);
  assert.equal((await third.ask({ t: 'joinFriend', name: 'SqWing' }, 'welcome', 'error')).t, 'error');
  await ok('prefs', { requests: true, invites: 2, status: false, join: true }, wing);
  t = await state(third);
  assert.deepEqual([t.friends[0].status, t.friends[0].where, t.friends[0].joinable], ['off', undefined, undefined]);
  assert.equal((await api('party/invite', { name: 'SqWing' }, third.tok)).status, 403, 'invitations switched off');
  await ok('prefs', {}, wing);

  // Leaving the squadron takes the tag off at once; blocking ends the friendship and the shared party.
  await ok('sq/leave', {}, wing);
  await until(() => rowOf(lead, wing).length === 12, 3000, 'the tag is gone from the roster');
  assert.equal(lead.me()![12], 'OWL');
  await ok('block', { name: 'SqLeader' }, wing);
  s = await state(lead);
  assert.deepEqual([s.friends, s.party, s.blocked], [[], null, []]);
  assert.deepEqual((await state(wing)).blocked, ['SqLeader']);
  assert.equal((await api('friend', { name: 'SqWing' }, lead.tok)).status, 403);
  assert.equal((await api('party/invite', { name: 'SqWing' }, lead.tok)).status, 403);
  // None of it touched anybody's progress.
  assert.equal(wing.profile!.coins, 200);
  for (const b of [lead, wing, third, out, guest]) b.close();
});

test('Christmas event: its own rooms on its own map, a shared escort of people and AI, and a sleigh that cannot be bought', async () => {
  const a = await new Bot('Elf One').connect(), b = await new Bot('Elf Two').connect();
  const sleigh = AIRCRAFT.find((x) => x.key === XMAS.reward)!;
  const w = await a.enter({ t: 'event' });
  assert.deepEqual([w.mode, w.map, w.isPublic], ['xmas', XMAS.map, true]);
  assert.equal((await b.enter({ t: 'event' })).code, w.code, 'the next pilot joins the same escort');
  a.fly(); b.fly();
  await until(() => a.match?.phase === 'playing' && a.roster.some((r) => (r[9] & RF_VIP) !== 0) && a.roster.length === 2 + XMAS.escorts - 1, 6000, 'the journey to start with Santa and four AI wingmen');
  const santa = a.roster.find((r) => (r[9] & RF_VIP) !== 0)!;
  assert.deepEqual([santa[1], santa[2], santa[3]], ['Santa', 0, sleigh.id]);
  assert.ok(a.roster.every((r) => r[2] === 0), 'everyone starts on the escort\'s side');
  assert.equal(a.me()![3], 0);
  // Both clients are sent the same sleigh in the same place.
  await until(() => !!a.snap?.planes.some((p) => p.id === santa[0]) && !!b.snap?.planes.some((p) => p.id === santa[0]), 4000, 'Santa in both clients\' snapshots');
  await sleep(400);
  const pa = a.snap!.planes.find((p) => p.id === santa[0])!, pb = b.snap!.planes.find((p) => p.id === santa[0])!;
  assert.ok(Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z) < XMAS.speed * 0.5, 'the two clients agree where the sleigh is');
  assert.ok(Math.abs(Math.hypot(pa.vx, pa.vy, pa.vz) - XMAS.speed) < 1);
  // The sleigh is not for sale, cannot be picked by someone who has not earned it, and is not in a fresh profile.
  const coins = a.profile!.coins;
  const no = await a.ask({ t: 'unlock', a: sleigh.id }, 'profile', 'error');
  assert.ok(no.t === 'error' && /earned/.test(no.msg));
  a.send({ t: 'aircraft', id: sleigh.id });
  await sleep(300);
  assert.equal(a.profile!.coins, coins);
  assert.ok(!(a.profile!.air ?? []).includes(sleigh.key));
  assert.equal(a.me()![3], 0);
  // A private escort is a different room; Quick Play never lands in the event; the browser lists the public escort with six seats.
  const c = await new Bot('Elf Three').connect();
  const solo = await c.enter({ t: 'event', alone: true });
  assert.deepEqual([solo.mode, solo.isPublic, solo.code !== w.code], ['xmas', false, true]);
  const q = await new Bot('Passer-by').connect();
  const wq = await q.enter({ t: 'quick' });
  assert.notEqual(wq.mode, 'xmas');
  const list = await q.ask({ t: 'list' }, 'rooms');
  assert.ok(list.t === 'rooms');
  const row = list.rooms.find((r: RoomInfo) => r.code === w.code)!;
  assert.deepEqual([row.mode, row.max, row.players, row.map], ['xmas', XMAS.maxPlayers, 2, XMAS.map]);
  assert.ok(!list.rooms.some((r: RoomInfo) => r.code === solo.code));
  // A friend joins the private escort with its code.
  const d = await new Bot('Elf Four').connect();
  assert.equal((await d.enter({ t: 'join', code: solo.code })).mode, 'xmas');
  for (const x of [a, b, c, d, q]) x.close();
});

test('text chat over the network: All reaches the match and nobody else, Team reaches one side, and the server filters, limits and takes reports', { timeout: 40_000 }, async () => {
  const [a, b, c, d, out, idle] = await Promise.all(['ChatA', 'ChatB', 'ChatC', 'ChatD', 'ChatOut', 'ChatIdle'].map((n) => new Bot(n).connect()));
  const w = await a.enter({ t: 'create', mode: 'tdm', name: 'Chat room', pub: false, bots: false });
  for (const x of [b, c, d]) await x.enter({ t: 'join', code: w.code });
  await out.enter({ t: 'create', mode: 'ffa', name: 'Elsewhere', pub: false, bots: false });
  const room = [a, b, c, d];
  await until(() => room.every((x) => x.roster.length === 4 && (x.me()?.[2] ?? -1) >= 0), 3000, 'four pilots on two sides');
  const side = (x: Bot): number => x.me()![2];
  const mates = room.filter((x) => side(x) === side(a)), others = room.filter((x) => side(x) !== side(a));
  assert.ok(mates.length >= 2 && others.length >= 1, 'two sides');
  const last = (x: Bot): string => x.chats.at(-1)?.m ?? '';
  const settle = (): Promise<void> => sleep(650);

  // All chat: everyone in the room, as plain text, with the sender's id and callsign set by the server. Guests can talk.
  a.send({ t: 'chat', ch: 0, m: '  hello   <b>all</b> \n ', id: 99, n: 'Somebody Else' });
  await until(() => room.every((x) => x.chats.length === 1), 2000, 'all chat delivered');
  for (const x of room) assert.deepEqual(x.chats[0], { id: a.id, n: 'ChatA', ch: 0, m: 'hello <b>all</b>' });
  assert.equal(a.profile?.acct, undefined, 'the sender is a guest');
  // Team chat: only the sender's side.
  await settle();
  a.send({ t: 'chat', ch: 1, m: 'team only' });
  await until(() => mates.every((x) => last(x) === 'team only'), 2000, 'team chat delivered');
  await sleep(250);
  assert.ok(mates.every((x) => x.chats.at(-1)!.ch === 1) && others.every((x) => x.chats.length === 1), 'the other side never sees it');
  // The other side has its own team channel.
  others[0].send({ t: 'chat', ch: 1, m: 'their plan' });
  await until(() => others.every((x) => last(x) === 'their plan'), 2000, 'the other side\'s team chat');
  await sleep(250);
  assert.ok(mates.every((x) => last(x) === 'team only'));
  // Slurs are masked for everyone, swearing is not.
  await settle();
  b.send({ t: 'chat', ch: 0, m: 'what a ch1nk move, damn' });
  await until(() => room.every((x) => last(x) === 'what a **** move, damn'), 2000, 'masked');
  // Threats and personal details are refused: only the sender hears about it.
  const seen = room.map((x) => x.chats.length);
  c.send({ t: 'chat', ch: 0, m: 'i know where you live' });
  await until(() => c.notes.includes('threat'), 2000, 'threat refused');
  await settle();
  c.send({ t: 'chat', ch: 0, m: 'call me on 555-867-5309' });
  await until(() => c.notes.includes('private'), 2000, 'personal details refused');
  // Too long is cut to 250 characters; junk is ignored.
  await settle();
  d.send({ t: 'chat', ch: 0, m: 'x'.repeat(5000) });
  await until(() => room.every((x) => last(x).length === 250), 2000, 'cut to length');
  for (const junk of [{ t: 'chat' }, { t: 'chat', m: 42 }, { t: 'chat', ch: 'x', m: {} }, { t: 'chat', m: '   ' }, { t: 'report' }, { t: 'report', id: 'x' }, { t: 'report', id: d.id }]) d.send(junk);
  await sleep(300);
  assert.deepEqual(room.map((x) => x.chats.length), seen.map((n) => n + 1), 'nothing else was delivered');
  assert.deepEqual([d.notes, b.notes], [[], []]);
  // Another room and the lobby hear nothing, and cannot speak into this room.
  out.send({ t: 'chat', ch: 0, m: 'anyone there' });
  await until(() => last(out) === 'anyone there', 2000, 'the other room has its own chat');
  await settle();
  out.send({ t: 'chat', ch: 1, m: 'no teams here' });
  await until(() => out.notes.includes('noteam'), 2000, 'no team channel without teams');
  idle.send({ t: 'chat', ch: 0, m: 'from the lobby' });
  await sleep(300);
  assert.equal(out.chats.length, 1);
  assert.equal(idle.chats.length + idle.notes.length, 0);
  assert.ok(room.every((x) => !x.chats.some((m) => /anyone|lobby|teams here/.test(m.m))));
  // Rate limit: a flood is mostly dropped, and the sender is told.
  const before = b.chats.length;
  for (let i = 0; i < 25; i++) { a.send({ t: 'chat', ch: 0, m: `spam ${i}` }); await sleep(40); }
  await sleep(300);
  assert.ok(b.chats.length - before <= 3, `${b.chats.length - before} of 25 got through`);
  assert.ok(a.notes.includes('fast'));
  // Reports: acknowledged, logged by the server, and three different reporters pause that pilot's chat.
  for (const x of [b, c]) x.send({ t: 'report', id: a.id });
  await until(() => b.notes.includes('reported') && c.notes.includes('reported'), 2000, 'reports acknowledged');
  b.send({ t: 'report', id: a.id }); // the same reporter twice counts once
  await sleep(200);
  assert.ok(!a.notes.includes('muted'));
  d.send({ t: 'report', id: a.id });
  await until(() => a.notes.includes('muted'), 2000, 'chat paused after three reports');
  const n = c.chats.length;
  a.send({ t: 'chat', ch: 0, m: 'still here?' });
  await sleep(300);
  assert.equal(c.chats.length, n, 'a paused pilot is not heard');
  // Everyone else carries on, and the game was never disturbed.
  await settle();
  c.send({ t: 'chat', ch: 0, m: 'gg' });
  await until(() => room.every((x) => last(x) === 'gg'), 2000, 'chat still works');
  assert.ok(room.every((x) => !x.closed));
});
