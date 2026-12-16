/**
 * One match from the player's side. Each 1/30 s it samples the controls, sends them to the room and
 * immediately simulates the local aircraft with the same flight model the server uses (prediction).
 * Server snapshots then correct that prediction (reconciliation) and feed the interpolation buffers
 * every other aircraft and missile is drawn from.
 */
import { Matrix4, Mesh, Quaternion, Vector3 } from 'three';
import { aircraftDef, type AircraftDef } from '../shared/aircraft.ts';
import { copyFlightState, createFlightState, steerToward, stepFlight, type FlightInput } from '../shared/flight.ts';
import { MAP_CEILING, MAP_HALF, OOB_LIMIT, terrainHeight } from '../shared/map.ts';
import { clamp } from '../shared/math.ts';
import {
  BTN_BRAKE, BTN_FIRE, BTN_MISSILE, BTN_RELOAD, NO_TARGET, PF_FIRING, PF_PROTECTED, decodeSnapshot, encodeInput, quantizeInput,
  type GameEvent, type InputPacket, type MatchInfo, type OwnSnap, type RosterRow, type ServerMessage, type Snapshot,
} from '../shared/protocol.ts';
import { DT } from '../shared/room.ts';
import * as W from '../shared/weapons.ts';
import type { Game } from './game.ts';
import type { Incoming, Link } from './net.ts';
import { PlaneModel, TEAM_BLUE, TEAM_NONE, TEAM_RED, missileGeometry, planeMaterial } from './render/models.ts';
import { saveSettings } from './settings.ts';
import { Track } from './track.ts';

/** Other aircraft are drawn this far in the past so there are always two snapshots to blend between. */
const INTERP_MS = 130;
const FWD = new Vector3(0, 0, -1), UP = new Vector3(0, 1, 0), ZERO = new Vector3();
const va = new Vector3(), vb = new Vector3(), vc = new Vector3(), qa = new Quaternion(), m4 = new Matrix4();

interface PlaneView {
  id: number; model: PlaneModel; track: Track; aircraft: number; accent: number;
  pos: Vector3; quat: Quaternion; vel: Vector3;
  hp: number; flags: number; throttle: number; pitch: number; yaw: number; roll: number;
  seen: number; shown: boolean; gunT: number; gunIdx: number; smokeT: number;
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
  private planes = new Map<number, PlaneView>();
  private missiles = new Map<number, MissileView>();
  // Server clock estimate.
  private offset = 0; private clocked = false; private renderTime = 0; private lastTick = -1;
  // Prediction.
  private pred = createFlightState(); private prev = createFlightState(); private scratch = createFlightState();
  private pending: { seq: number; inp: FlightInput }[] = [];
  private seq = 0; private acc = 0; private alive = false; private myAircraft: number;
  private err = new Vector3(); private own: OwnSnap | null = null;
  private pos = new Vector3(); private quat = new Quaternion();
  // Controls.
  private ctl: FlightInput = { pitch: 0, yaw: 0, roll: 0, throttle: 0.8, brake: false };
  private aimYaw = 0; private aimPitch = 0; private aim = new Vector3(0, 0, -1);
  private stickX = 0; private stickY = 0; private throttle = 0.8;
  private wantMissile = false; private wantReload = false;
  private gunT = 0; private gunIdx = 0; private gunSoundT = 0;
  // Targeting and warnings.
  private lockId = -1; private lockT = 0; private lockReady = false; private lockSoundT = 0; private warnT = 0; private oob = 0;
  // Camera.
  private camQ = new Quaternion(); private shake = 0; private orbit = 0; private deathPos = new Vector3(0, 800, 0); private respawnAt = 0;
  private boardShown = false; private rosterDirty = true; private disposed = false;

  constructor(game: Game, link: Link, welcome: Extract<ServerMessage, { t: 'welcome' }>) {
    this.game = game;
    this.link = link;
    this.myId = welcome.id;
    this.code = welcome.mode === 'practice' ? '' : welcome.code;
    this.myAircraft = game.settings.aircraft;
    link.onMessage = (m) => this.onMessage(m);
    link.onStatus = (s, why) => {
      if (s === 'reconnecting') game.hud.center('CONNECTION LOST', 'Reconnecting…', 0);
      else if (s === 'open') game.hud.center('RECONNECTED', '', 1500);
      else game.finish(why ?? 'The connection to the server was lost.');
    };
    link.sendJson({ t: 'aircraft', id: this.myAircraft });
    game.hud.show(true);
    game.hud.center(welcome.name.toUpperCase(), welcome.mode === 'practice' ? 'Shoot down the training drones' : 'Get ready', 2600);
    game.camera.position.set(0, 1500, 0);
  }

  inviteCode(): string { return this.code; }
  setAircraft(id: number): void { this.link.sendJson({ t: 'aircraft', id }); }
  /** Position the world should treat as "the player" (boundary curtains), or null while dead. */
  focus(): Vector3 | null { return this.alive ? this.pos : null; }

  /** State summary for automated tests. */
  debug(): Record<string, unknown> {
    const me = this.roster.get(this.myId);
    return {
      id: this.myId, alive: this.alive, phase: this.match?.phase, mode: this.match?.mode, code: this.code,
      pos: this.pos.toArray().map(Math.round), hp: this.own?.hp ?? 0, ammo: this.own?.ammo ?? 0,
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
    this.game.hud.show(false);
    this.game.sfx.setEngine(false, 0, 0);
  }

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
        break;
      case 'match':
        this.match = m;
        this.rosterDirty = true;
        break;
      case 'ev':
        this.onEvents(m.e);
        break;
      case 'welcome': // resumed after a reconnect: resynchronise the clock and buffers
        this.clocked = false;
        for (const v of this.planes.values()) v.track.clear();
        break;
    }
  }

  private accentFor(id: number): number {
    const team = this.roster.get(id)?.[2] ?? -1;
    return team === 0 ? TEAM_RED : team === 1 ? TEAM_BLUE : TEAM_NONE;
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
      const accent = this.accentFor(p.id);
      if (!v || v.aircraft !== p.aircraft || v.accent !== accent) {
        if (v) this.game.scene.remove(v.model.root);
        const model = new PlaneModel(p.aircraft, accent);
        model.root.visible = false;
        this.game.scene.add(model.root);
        v = {
          id: p.id, model, track: v?.track ?? new Track(), aircraft: p.aircraft, accent,
          pos: v?.pos ?? new Vector3(), quat: v?.quat ?? new Quaternion(), vel: v?.vel ?? new Vector3(),
          hp: 1, flags: 0, throttle: 0, pitch: 0, yaw: 0, roll: 0, seen: v?.seen ?? -1, shown: false, gunT: 0, gunIdx: 0, smokeT: 0,
        };
        this.planes.set(p.id, v);
      }
      if (v.seen !== prevTick) v.track.clear(); // (re)spawned: never blend in from the old position
      v.seen = s.tick;
      v.track.push(s.time, p.x, p.y, p.z, p.qx, p.qy, p.qz, p.qw, p.vx, p.vy, p.vz);
      v.hp = p.hp; v.flags = p.flags; v.throttle = p.throttle; v.pitch = p.pitch; v.yaw = p.yaw; v.roll = p.roll;
      if (p.id === this.myId) { mine = true; this.myAircraft = p.aircraft; }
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
      this.respawnAt = now + W.RESPAWN_MS;
    }
  }

  /** Rewinds to the server's authoritative state and replays the inputs it has not processed yet. */
  private reconcile(o: OwnSnap): void {
    this.own = o;
    const f = o.f, t = this.scratch, def = aircraftDef(this.myAircraft);
    t.pos.set(f[0], f[1], f[2]); t.quat.set(f[3], f[4], f[5], f[6]); t.vel.set(f[7], f[8], f[9]); t.ang.set(f[10], f[11], f[12]); t.throttle = f[13];
    for (const p of this.pending) stepFlight(t, p.inp, def, DT);
    if (!this.alive) {
      // Just spawned: adopt the server state outright and point the controls where the nose points.
      this.alive = true;
      copyFlightState(this.pred, t);
      copyFlightState(this.prev, t);
      this.err.set(0, 0, 0);
      va.copy(FWD).applyQuaternion(t.quat);
      this.aimYaw = Math.atan2(-va.x, -va.z);
      this.aimPitch = Math.asin(clamp(va.y, -1, 1));
      this.stickX = this.stickY = 0;
      this.throttle = 0.8;
      this.lockId = -1; this.oob = 0;
      this.camQ.copy(t.quat);
      return;
    }
    // Any disagreement is blended away over a few frames instead of snapping the view.
    va.subVectors(this.pred.pos, t.pos);
    if (va.lengthSq() > 1600) this.err.set(0, 0, 0); else this.err.add(va);
    this.prev.pos.sub(va);
    copyFlightState(this.pred, t);
  }

  private name(id: number): string { return this.roster.get(id)?.[1] ?? 'Pilot'; }

  private isFriend(id: number): boolean {
    if (id === this.myId) return true;
    const mine = this.roster.get(this.myId)?.[2] ?? -1;
    return mine >= 0 && this.match?.mode === 'tdm' && this.roster.get(id)?.[2] === mine;
  }

  private onEvents(list: GameEvent[]): void {
    const g = this.game, hud = g.hud, ear = g.camera.position;
    for (const e of list) {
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
        case 'start':
          hud.center('MATCH START', this.match?.mode === 'tdm' ? 'Team Deathmatch' : 'Free-for-All', 2500);
          break;
        case 'kill': {
          const victim = this.name(e.victim), vf = this.isFriend(e.victim);
          if (e.killer >= 0) {
            const verb = e.w === 'missile' ? 'missiled' : e.w === 'gun' ? 'shot down' : 'forced down';
            hud.feed(this.name(e.killer), this.isFriend(e.killer), verb, victim, vf, e.assists.length ? `(+${e.assists.length} assist)` : '');
          } else hud.feed('', false, e.w === 'boundary' ? 'Out of bounds:' : 'Crashed:', victim, vf);
          if (e.killer === this.myId) hud.center('ENEMY DOWN', `${victim}  +100`, 2200);
          else if (e.assists.includes(this.myId)) hud.center('ASSIST', `${victim}  +50`, 1800);
          if (e.victim === this.myId) {
            hud.center(e.killer >= 0 ? `SHOT DOWN BY ${this.name(e.killer).toUpperCase()}` : e.w === 'boundary' ? 'LEFT THE COMBAT AREA' : 'YOU CRASHED', '', 3000);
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

    if (inp.hit('KeyC')) { s.cockpit = !s.cockpit; saveSettings(s); }
    const k = 0.0016 * s.sensitivity, inv = s.invertY ? -1 : 1;
    if (s.control === 'mouseAim') {
      this.aimYaw -= inp.mouseX * k;
      this.aimPitch = clamp(this.aimPitch - inp.mouseY * k * inv, -1.5, 1.5);
    } else {
      const ease = Math.exp(-1.6 * dt);
      this.stickX = clamp(this.stickX + inp.mouseX * k * 2.2, -1, 1) * ease;
      this.stickY = clamp(this.stickY + inp.mouseY * k * 2.2, -1, 1) * ease;
    }
    const cp = Math.cos(this.aimPitch);
    this.aim.set(-Math.sin(this.aimYaw) * cp, Math.sin(this.aimPitch), -Math.cos(this.aimYaw) * cp);
    this.throttle = clamp(this.throttle + ((inp.down('KeyW') ? 1 : 0) - (inp.down('KeyS') ? 1 : 0)) * 0.7 * dt - inp.wheel * 0.08, 0, 1);
    if (inp.mouseHit(2) || inp.hit('KeyF')) this.wantMissile = true;
    if (inp.hit('KeyR')) this.wantReload = true;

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
      if (s.control === 'mouseAim') {
        steerToward(this.pred, this.aim, this.ctl);
        pkt.pitch = this.ctl.pitch; pkt.yaw = this.ctl.yaw; pkt.roll = this.ctl.roll;
      } else { pkt.pitch = -this.stickY * inv; pkt.roll = this.stickX; }
      const kp = (inp.down('ArrowUp') ? 1 : 0) - (inp.down('ArrowDown') ? 1 : 0);
      const kr = (inp.down('ArrowRight') || inp.down('KeyE') ? 1 : 0) - (inp.down('ArrowLeft') || inp.down('KeyQ') ? 1 : 0);
      const ky = (inp.down('KeyD') ? 1 : 0) - (inp.down('KeyA') ? 1 : 0);
      if (kp !== 0) pkt.pitch = kp * inv;
      if (kr !== 0) pkt.roll = kr;
      if (ky !== 0) pkt.yaw = ky;
      if (inp.mouseDown(0) || inp.down('Space')) pkt.buttons |= BTN_FIRE;
      if (inp.down('KeyX')) pkt.buttons |= BTN_BRAKE;
      if (this.wantMissile) { pkt.buttons |= BTN_MISSILE; if (this.lockReady) pkt.target = this.lockId; }
      if (this.wantReload) pkt.buttons |= BTN_RELOAD;
    }
    this.wantMissile = this.wantReload = false;
    quantizeInput(pkt);
    this.link.sendBin(encodeInput(pkt));
    const fi: FlightInput = { pitch: pkt.pitch, yaw: pkt.yaw, roll: pkt.roll, throttle: pkt.throttle, brake: (pkt.buttons & BTN_BRAKE) !== 0 };
    this.pending.push({ seq: pkt.seq, inp: fi });
    if (this.pending.length > 120) this.pending.shift();
    this.ctl.pitch = fi.pitch; this.ctl.yaw = fi.yaw; this.ctl.roll = fi.roll; this.ctl.brake = fi.brake;
    if (!this.alive) return;

    const def = aircraftDef(this.myAircraft);
    copyFlightState(this.prev, this.pred);
    stepFlight(this.pred, fi, def, DT);

    // Show our own gunfire immediately; the server decides what it actually hits.
    const own = this.own;
    if ((pkt.buttons & BTN_FIRE) !== 0 && own && own.ammo > 0 && own.reload <= 0 && this.match?.phase !== 'ended') {
      this.gunT -= DT;
      while (this.gunT <= 0) { this.gunT += 120 / def.gun.rpm; this.tracer(this.pred.pos, this.pred.quat, this.pred.vel, def, this.gunIdx++); }
      if ((this.gunSoundT -= DT) <= 0) { this.gunSoundT = 0.09; g.sfx.gun(); }
    } else this.gunT = 0;
  }

  private tracer(pos: Vector3, quat: Quaternion, vel: Vector3, def: AircraftDef, idx: number): void {
    const m = def.gun.mounts[idx % def.gun.mounts.length];
    vb.set(m[0], m[1], m[2] - 1).applyQuaternion(quat).add(pos);
    vc.copy(FWD).applyQuaternion(quat).multiplyScalar(W.BULLET_SPEED).add(vel);
    this.game.fx.tracer(vb, vc, W.BULLET_LIFE * 0.85);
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
      root.visible = v.shown && ((v.flags & PF_PROTECTED) === 0 || blink);
      if (!v.shown) continue;
      root.position.copy(v.pos);
      root.quaternion.copy(v.quat);
      const near = me || v.pos.distanceToSquared(cam) < lod2;
      if (me) {
        let ready = 0;
        this.own?.pylons.forEach((c, i) => { if (c <= 0) ready |= 1 << i; });
        v.model.update(dt, this.ctl.pitch, this.ctl.yaw, this.ctl.roll, this.pred.throttle, ready, true);
      } else {
        v.model.update(dt, v.pitch, v.yaw, v.roll, v.throttle, 0xf, near);
        if ((v.flags & PF_FIRING) !== 0) {
          const def = v.model.def;
          v.gunT -= dt;
          while (v.gunT <= 0) { v.gunT += 120 / def.gun.rpm; this.tracer(v.pos, v.quat, v.vel, def, v.gunIdx++); }
        } else v.gunT = 0;
      }
      if (v.hp < 0.5 && near && (v.smokeT -= dt) <= 0) {
        v.smokeT = 0.07;
        g.fx.damageSmoke(vb.set(0, 0.3, 5).applyQuaternion(v.quat).add(v.pos), v.hp < 0.25);
      }
    }
    for (const m of this.missiles.values()) {
      m.mesh.visible = m.track.sample(this.renderTime, m.pos, qa, m.vel);
      if (!m.mesh.visible) continue;
      m.mesh.position.copy(m.pos);
      if (m.vel.lengthSq() > 1) m.mesh.quaternion.setFromUnitVectors(FWD, vb.copy(m.vel).normalize());
      if ((m.trailT -= dt) <= 0) { m.trailT = 0.03; g.fx.missileTrail(m.pos); }
    }
  }

  private updateCamera(dt: number): void {
    const g = this.game, cam = g.camera, s = g.settings;
    let fov = s.fov;
    if (this.alive) {
      const mouseAim = s.control === 'mouseAim';
      // Mouse aim looks where the mouse points; direct control trails the aircraft's own attitude.
      if (mouseAim) qa.setFromRotationMatrix(m4.lookAt(ZERO, this.aim, UP)); else qa.copy(this.quat);
      this.camQ.slerp(qa, 1 - Math.exp(-(mouseAim ? 14 : 7) * dt));
      if (s.cockpit) {
        const c = aircraftDef(this.myAircraft).cockpit;
        cam.position.set(c[0], c[1], c[2]).applyQuaternion(this.quat).add(this.pos);
        cam.quaternion.copy(mouseAim ? this.camQ : this.quat);
      } else {
        cam.position.set(0, 4.4, 18).applyQuaternion(this.camQ).add(this.pos);
        cam.quaternion.copy(this.camQ);
      }
      const def = aircraftDef(this.myAircraft);
      fov += clamp(this.pred.vel.length() / def.maxSpeed - 0.6, 0, 0.7) * 16;
    } else {
      // Death camera: slow orbit around the wreck.
      this.orbit += dt * 0.35;
      cam.position.set(this.deathPos.x + Math.cos(this.orbit) * 70, this.deathPos.y + 28, this.deathPos.z + Math.sin(this.orbit) * 70);
      cam.lookAt(this.deathPos);
    }
    if (this.shake > 0.01) {
      cam.position.x += (Math.random() - 0.5) * this.shake; cam.position.y += (Math.random() - 0.5) * this.shake; cam.position.z += (Math.random() - 0.5) * this.shake;
      this.shake *= Math.exp(-6 * dt);
    }
    const floor = Math.max(0, terrainHeight(cam.position.x, cam.position.z)) + 2;
    if (cam.position.y < floor) cam.position.y = floor;
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 4); cam.updateProjectionMatrix(); }
    cam.updateMatrixWorld();
  }

  /** Missile lock logic plus everything drawn on the HUD canvas. */
  private drawHud(dt: number): void {
    const g = this.game, hud = g.hud;
    hud.begin();
    if (this.alive) {
      const fwd = va.copy(FWD).applyQuaternion(this.quat);
      const canLock = this.own?.pylons.some((c) => c <= 0) ?? false;
      let best = -1, bestAng = W.LOCK_CONE, lead: PlaneView | null = null, leadAng = 0.45;
      for (const v of this.planes.values()) {
        if (!v.shown || this.isFriend(v.id)) continue;
        vb.subVectors(v.pos, this.pos);
        const dist = vb.length(), ang = fwd.angleTo(vb);
        if (canLock && dist < W.LOCK_RANGE && ang < bestAng) { bestAng = ang; best = v.id; }
        if (dist < 1400 && ang < leadAng) { leadAng = ang; lead = v; }
      }
      if (best >= 0 && best === this.lockId) this.lockT += dt; else { this.lockId = best; this.lockT = 0; }
      const target = this.planes.get(this.lockId);
      const lock = target ? Math.min(1, this.lockT / (W.LOCK_TIME * target.model.def.lockTimeMul)) : -1;
      this.lockReady = lock >= 1;
      if (lock >= 0 && (this.lockSoundT -= dt) <= 0) {
        this.lockSoundT = lock >= 1 ? 0.4 : 0.2;
        if (lock >= 1) g.sfx.lockOn(); else g.sfx.lockTick();
      }
      for (const v of this.planes.values()) {
        if (!v.shown || v.id === this.myId) continue;
        hud.marker(v.pos, this.name(v.id), v.pos.distanceTo(this.pos), this.isFriend(v.id), v.id === this.lockId ? lock : -1, v.hp);
      }
      if (lead) {
        const tof = lead.pos.distanceTo(this.pos) / W.BULLET_SPEED;
        hud.leadPip(vb.copy(lead.pos).addScaledVector(lead.vel, tof).addScaledVector(this.pred.vel, -tof));
      }
      hud.crosshair(vb.copy(this.pos).addScaledVector(fwd, 800));
      if (g.settings.control === 'mouseAim') hud.aimRing(vb.copy(this.pos).addScaledVector(this.aim, 800));
      hud.radarBegin(this.pos.x, this.pos.z, Math.atan2(-fwd.x, -fwd.z));
      for (const v of this.planes.values()) {
        if (v.shown && v.id !== this.myId) hud.radarBlip(v.pos.x - this.pos.x, v.pos.z - this.pos.z, this.isFriend(v.id));
      }
      for (const m of this.missiles.values()) hud.radarBlip(m.pos.x - this.pos.x, m.pos.z - this.pos.z, false, true);
    }
    hud.end(dt);
  }

  private resultTitle(): string {
    const m = this.match;
    if (!m || m.winner < 0) return 'DRAW';
    if (m.mode === 'tdm') {
      const won = this.roster.get(this.myId)?.[2] === m.winner;
      return `${m.winner === 0 ? 'RED' : 'BLUE'} TEAM WINS · ${won ? 'VICTORY' : 'DEFEAT'}`;
    }
    return m.winner === this.myId ? 'VICTORY' : `${this.name(m.winner).toUpperCase()} WINS`;
  }

  private updateStatus(dt: number): void {
    const g = this.game, m = this.match, def = aircraftDef(this.myAircraft);
    const speed = this.alive ? this.pred.vel.length() : 0;
    const outside = this.alive && (Math.abs(this.pos.x) > MAP_HALF || Math.abs(this.pos.z) > MAP_HALF || this.pos.y > MAP_CEILING + 300);
    this.oob = outside ? this.oob + dt : 0;
    let missileWarn = false;
    for (const mi of this.missiles.values()) if (mi.target === this.myId) missileWarn = true;
    if (missileWarn && (this.warnT -= dt) <= 0) { this.warnT = 0.3; g.sfx.warning(); }

    const me = this.roster.get(this.myId);
    const serverNow = performance.now() + this.offset;
    let scoreLine = '', timer = '', note = '';
    if (m) {
      if (m.mode === 'tdm') scoreLine = `RED ${m.teamScores[0]}  :  ${m.teamScores[1]} BLUE   ·   first to ${m.scoreLimit}`;
      else if (m.mode === 'ffa') {
        const top = this.rows.reduce<RosterRow | null>((a, r) => (!a || r[4] > a[4] ? r : a), null);
        scoreLine = `KILLS ${me?.[4] ?? 0} / ${m.scoreLimit}` + (top && top[0] !== this.myId ? `   ·   Leader: ${top[1]} ${top[4]}` : '');
      } else scoreLine = `PRACTICE   ·   Drones destroyed: ${me?.[4] ?? 0}`;
      if (m.mode !== 'practice') {
        if (m.phase === 'playing') timer = mmss(m.endsAt - serverNow);
        else if (m.phase === 'ended') timer = `Next match in ${Math.max(0, Math.ceil((m.endsAt - serverNow) / 1000))}`;
        else { timer = 'WARM-UP'; note = `Waiting for another pilot. Invite code: ${m.code}`; }
      }
    }
    const ground = this.alive ? Math.max(0, terrainHeight(this.pos.x, this.pos.z)) : 0;
    g.hud.status({
      alive: this.alive, speed, alt: this.pos.y, throttle: this.alive ? this.pred.throttle : 0, brake: this.ctl.brake,
      hp: this.own?.hp ?? 0, maxHp: def.hp, ammo: this.own?.ammo ?? 0, reload: this.own?.reload ?? 0, pylons: this.own?.pylons ?? [],
      shield: this.alive && ((this.planes.get(this.myId)?.flags ?? 0) & PF_PROTECTED) !== 0,
      oobLeft: outside ? Math.max(0, OOB_LIMIT - this.oob) : -1,
      respawnIn: this.alive || m?.phase === 'ended' ? 0 : (this.respawnAt - performance.now()) / 1000,
      missileWarn, stall: this.alive && speed < def.minSpeed * 1.15,
      pullUp: this.alive && this.pos.y - ground < 150 && this.pred.vel.y < -15,
      scoreLine, timer, note,
    }, dt);
    g.hud.setHint(g.input.enabled && !g.input.locked ? 'Click to take control of your aircraft' : '');

    const ended = m?.phase === 'ended';
    const show = ended || (g.input.enabled && g.input.down('Tab'));
    if (show !== this.boardShown || (show && this.rosterDirty)) {
      g.hud.scoreboard(show, this.rows, m, this.myId, ended ? this.resultTitle() : '');
      this.boardShown = show;
      this.rosterDirty = false;
    }
    g.sfx.setEngine(this.alive, this.pred.throttle, speed);
  }
}
