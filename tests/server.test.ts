/**
 * End-to-end multiplayer tests: starts the real WebSocket server as a separate process and connects
 * independent clients to it over the network stack, exactly as browsers do.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import test, { after, before } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { aircraftDef } from '../src/shared/aircraft.ts';
import { createFlightState, steerToward, type FlightInput } from '../src/shared/flight.ts';
import {
  BTN_FIRE, BTN_MISSILE, NO_TARGET, PROTOCOL_VERSION, RF_OFFLINE, decodeSnapshot, encodeInput, quantizeInput,
  type GameEvent, type InputPacket, type MatchInfo, type ProfileMessage, type RosterRow, type RoomInfo, type ServerMessage, type Snapshot,
} from '../src/shared/protocol.ts';
import { MAX_PLAYERS } from '../src/shared/room.ts';
import { BULLET_SPEED, COIN_KILL_IDLE } from '../src/shared/weapons.ts';
import { upgradeCost } from '../src/shared/aircraft.ts';
import { createHmac } from 'node:crypto';
import { DAY_MS, dailyMissions, dayOf } from '../src/shared/missions.ts';
import { SKINS } from '../src/shared/skins.ts';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const HTTP = `http://127.0.0.1:${PORT}`, WS = `ws://127.0.0.1:${PORT}/ws`;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let server: ChildProcess;
const bots: Bot[] = [];

before(async () => {
  server = spawn(process.execPath, ['server/index.ts'], { env: { ...process.env, PORT: String(PORT), PROFILE_SECRET: 'test-only-secret' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${HTTP}/health`)).ok) return; } catch { /* not listening yet */ }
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
      else if (m.t === 'profile') { this.profile = m; this.save = m.save; }
      const i = this.waiters.findIndex((w) => w.types.includes(m.t));
      if (i >= 0) this.waiters.splice(i, 1)[0].ok(m);
    };
    await new Promise<void>((ok, fail) => { this.ws.onopen = () => ok(); this.ws.onerror = () => fail(new Error('connect failed')); });
    this.profile = null;
    const hello = await this.ask({ t: 'hello', name: this.name, aircraft: this.aircraft, save: this.save }, 'hello');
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
  const hunter = await new Bot('Hunter', 1).connect(), target = await new Bot('Target', 4).connect();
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
  x.ws.send('x'.repeat(5000)); // over the payload limit: this connection is dropped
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
  for (const junk of [{ t: 'buy', a: 99, cat: 0 }, { t: 'buy', a: 0, cat: 77 }, { t: 'buy', a: 0, cat: 'x' }, { t: 'buy' }]) a.send(junk);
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
