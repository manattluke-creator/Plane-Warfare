/**
 * Owns the renderer, the scene and the frame loop. Outside a match it flies the selected aircraft
 * behind the menu; during one it hands each frame to the Session.
 */
import { Chat } from './ui/chat.ts';
import { Color, DirectionalLight, Fog, HemisphereLight, PerspectiveCamera, Scene, WebGLRenderer, type Object3D } from 'three';
import { aircraftDef } from '../shared/aircraft.ts';
import type { ServerMessage } from '../shared/protocol.ts';
import { Sfx } from './audio.ts';
import { Input } from './input.ts';
import { LocalLink, type Link } from './net.ts';
import { Effects } from './render/effects.ts';
import { PlaneModel, TEAM_NONE } from './render/models.ts';
import { TargetsView } from './render/targets.ts';
import { GROUND_LIGHT, SKY_LIGHT, SKY_POWER, SUN_DIR, SUN_LIGHT, SUN_POWER } from './render/light.ts';
import { World } from './render/world.ts';
import { MAP, keepEveryMap, useMap } from '../shared/map.ts';
import { Session } from './session.ts';
import { Tutorial } from './tutorial.ts';
import { AIRCRAFT } from '../shared/aircraft.ts';
import { PRESETS, activeKeys, detectQuality, type QualityLevel, type QualityPreset, type Settings } from './settings.ts';
import { Hud } from './ui/hud.ts';

const $ = (id: string): HTMLElement => document.getElementById(id)!;

export class Game {
  readonly settings: Settings;
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  /** The near plane sits 3 m out (1 m in the cockpit, see Session): three times the depth precision of 1 m, which is what stops distant paving and shorelines shimmering. */
  readonly camera = new PerspectiveCamera(70, 1, 3, 10000);
  readonly hud: Hud;
  readonly input: Input;
  readonly sfx = new Sfx();
  /** Ground targets; always in the scene, their state is driven by the running session. */
  targets = new TargetsView();
  /** The battle map whose scenery is built. */
  private mapId = 0;
  fx!: Effects;
  world!: World;
  quality!: QualityPreset;
  session: Session | null = null;
  /** Flight School, while its lessons are running. */
  tutorial: Tutorial | null = null;
  onSessionEnd: ((reason?: string) => void) | null = null;
  onPause: (() => void) | null = null;
  /** Text chat of an online match. */
  chat!: Chat;

  /** Latest measurements, also read by automated tests. */
  readonly perf = { fps: 0, draws: 0, tris: 0, scale: 1, frameMs: 0, worstMs: 0, cpuMs: 0 };
  private detected: QualityLevel;
  private fog = new Fog(MAP.look.skyHorizon, 1000, 5000);
  private link: Link | null = null;
  private paused = false;
  private showcase: PlaneModel | null = null;
  private preview = false; private orbit = 0;
  /** Pause-menu paint preview: a small second pass of the same renderer, copied onto a 2D canvas in the Hangar. */
  private stage: { scene: Scene; cam: PerspectiveCamera; model: PlaneModel | null; ctx: CanvasRenderingContext2D; spin: number; due: number } | null = null;
  private stageOn = false;
  /** The turntable is on a card shown during play (the event reward), not in the pause menu. */
  private stageFree = false;
  private showT = 0;
  private stats = $('stats');
  private last = performance.now();
  private cullT = 0;
  /** Set when scenery has been (re)built: the next frame compiles and uploads all of it at once. */
  private cold = true;
  private frames = 0; private statT = 0; private worst = 0; private cpu = 0;
  // Auto quality: resolution scale that follows the measured frame rate.
  private scale = 1; private slow = 0; private fast = 0; private probe = 0; private probeFps = 0; private holdUntil = 0; private holdMs = 60_000;

  constructor(settings: Settings) {
    this.settings = settings;
    const canvas = $('scene') as HTMLCanvasElement;
    this.renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.detected = detectQuality(this.renderer);
    keepEveryMap(false); // one match at a time: only its map is kept in memory
    this.scene.background = new Color(MAP.look.skyHorizon);
    this.scene.fog = this.fog;
    this.scene.add(new HemisphereLight(SKY_LIGHT, GROUND_LIGHT, SKY_POWER));
    const sun = new DirectionalLight(SUN_LIGHT, SUN_POWER);
    sun.position.copy(SUN_DIR);
    this.scene.add(sun, this.targets.group);
    this.hud = new Hud($('hud'), this.camera);
    this.input = new Input(canvas, activeKeys(this.settings));
    // Mouse flight pauses when the pointer is released; keyboard flight never captures it (Esc pauses instead).
    this.input.onLockChange = (locked, quiet) => { if (!locked && this.input.wantLock && !quiet) this.pause(); };
    this.chat = new Chat($('hud'), this.input, this.settings, () => this.paused);
    this.applySettings();
    addEventListener('resize', () => this.resize());
    this.resize();
    requestAnimationFrame(this.frame);
  }

  /** Re-reads the settings; rebuilds the scenery only when the quality level actually changed. */
  applySettings(): void {
    const s = this.settings;
    const level = s.quality === 'auto' ? this.detected : s.quality;
    if (this.quality?.level !== level) {
      this.quality = PRESETS[level];
      if (this.fx) { this.scene.remove(this.fx.group); this.fx.dispose(); }
      this.fx = new Effects(this.quality.particles);
      this.scene.add(this.fx.group);
      this.cold = true;
      this.buildWorld();
      this.fog.near = this.quality.viewDist * 0.3;
      this.fog.far = this.quality.viewDist * 0.92;
      this.camera.far = this.quality.viewDist * 1.05;
      this.camera.updateProjectionMatrix();
    }
    if (s.quality !== 'auto') this.scale = 1;
    this.input.setBinds(activeKeys(s));
    this.input.wantLock = s.control === 'mouseAim' || s.control === 'direct';
    this.sfx.setLevels(s.sfxVol, s.engineOn, s.engineVol);
    this.sfx.setFestive(s.festive, s.festiveVol);
    if (!this.input.wantLock) this.input.unlock();
    document.body.classList.toggle('pointer-steer', s.control === 'pointer');
    document.body.classList.toggle('no-map', !s.minimap);
    this.sfx.setVolume(s.volume);
    this.stats.hidden = !s.showFps;
    this.chat?.apply();
    this.resize();
  }

  /** Builds the scenery of the current map at the current quality, replacing what was there. */
  private buildWorld(): void {
    if (this.world) { this.scene.remove(this.world.group); this.world.dispose(); }
    this.world = new World(this.quality);
    this.scene.add(this.world.group);
    (this.scene.background as Color).set(MAP.look.skyHorizon);
    this.fog.color.set(MAP.look.skyHorizon);
    this.cold = true;
  }

  /**
   * Draws everything in the scene once into a single pixel, including what is hidden or out of view. That
   * compiles every shader and uploads every buffer now, while the map is loading, so none of it is left to
   * cause a hitch the first time a pilot turns towards a mountain or meets the boundary curtain.
   */
  private warm(): void {
    const hidden: Object3D[] = [], culled: Object3D[] = [];
    this.scene.traverse((o) => {
      if (!o.visible) { hidden.push(o); o.visible = true; }
      if (o.frustumCulled) { culled.push(o); o.frustumCulled = false; }
    });
    const r = this.renderer;
    r.setScissor(0, 0, 1, 1); r.setScissorTest(true);
    r.render(this.scene, this.camera);
    r.setScissorTest(false);
    for (const o of hidden) o.visible = false;
    for (const o of culled) o.frustumCulled = true;
    this.cold = false;
  }

  /** Switches to another battle map: its terrain, sites and sky replace the previous map's, which is freed. */
  setMap(id: number): void {
    if (useMap(id).id === this.mapId) return;
    this.mapId = MAP.id;
    this.buildWorld();
    this.scene.remove(this.targets.group);
    this.targets.dispose();
    this.targets = new TargetsView();
    this.scene.add(this.targets.group);
    this.hud.map.reset();
    this.cold = true;
  }

  private resize(): void {
    const w = innerWidth, h = innerHeight;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, this.quality.pixelRatio) * this.scale);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    // Keep the showcase clear of the menu column; while a paint scheme is being previewed, clear of the hangar panel too.
    if (!this.session) this.camera.setViewOffset(w, h, this.preview ? -w * 0.34 : -w * 0.16, this.preview ? h * 0.2 : 0, w, h);
    this.camera.updateProjectionMatrix();
    this.hud.resize();
  }

  // ---- match lifecycle --------------------------------------------------------------------

  /** Shows `aircraft` circling behind the menu. */
  setShowcase(aircraft: number, skin = 0): void {
    if (this.session) return;
    if (this.showcase) this.scene.remove(this.showcase.root);
    this.showcase = new PlaneModel(aircraft, TEAM_NONE, skin);
    this.scene.add(this.showcase.root);
    this.camera.fov = 50;
    this.resize();
  }

  /** Paint preview: the camera circles the showcase aircraft quickly, framed beside the hangar panel. */
  setPreview(on: boolean): void {
    if (this.preview === on) return;
    this.preview = on;
    if (!this.session) this.resize();
  }

  /**
   * Mid-match paint preview: shows `aircraft` in paint scheme `skin` turning slowly on the small
   * canvas in the pause-menu Hangar. Drawn only while that canvas is on screen.
   */
  setStage(aircraft: number, skin: number, id = 'skin-stage'): void {
    const canvas = $(id) as HTMLCanvasElement;
    if (!this.session) { this.clearStage(); return; }
    let st = this.stage;
    // The same turntable serves the reward screen: it simply draws to whichever canvas asked last.
    if (st && st.ctx.canvas !== canvas) {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      st.ctx.canvas.hidden = true;
      st.ctx = ctx;
    }
    if (!st) {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const scene = new Scene(), back = new Color(0x1b3246);
      scene.background = back;
      scene.fog = new Fog(back, 1000, 5000); // far beyond the model: only there so the shaders match the main scene's
      scene.add(new HemisphereLight(0xe6f1ff, 0x5b6a4c, 1.9));
      const sun = new DirectionalLight(0xfff1d6, 2.4);
      sun.position.set(0.5, 1, 0.7);
      scene.add(sun);
      const cam = new PerspectiveCamera(30, 2, 1, 200);
      cam.position.set(0, 3.4, 15.5);
      cam.lookAt(0, -0.2, 0);
      st = this.stage = { scene, cam, model: null, ctx, spin: 0.7, due: 0 };
    }
    if (st.model?.def.id !== aircraftDef(aircraft).id || st.model.skin !== skin) {
      if (st.model) st.scene.remove(st.model.root);
      st.model = new PlaneModel(aircraft, TEAM_NONE, skin);
      st.scene.add(st.model.root);
    }
    canvas.hidden = false;
    this.stageOn = true; this.stageFree = id !== 'skin-stage';
    st.due = 0;
  }

  clearStage(): void {
    if (!this.stageOn) return;
    this.stageOn = false;
    (this.stage?.ctx.canvas ?? ($('skin-stage') as HTMLCanvasElement)).hidden = true;
  }

  /** Draws the paint preview into a corner of the frame buffer and copies it out before the real frame covers it. */
  private drawStage(dt: number): void {
    const st = this.stage!, canvas = st.ctx.canvas, m = st.model;
    const w = Math.min(canvas.clientWidth, innerWidth), h = Math.min(canvas.clientHeight, innerHeight);
    if (!m || w < 40 || h < 40) return; // panel closed
    st.spin += dt * 0.7;
    if ((st.due -= dt) > 0) return; // thirty pictures a second is plenty for a turntable
    st.due = 1 / 31;
    const r = this.renderer, pr = r.getPixelRatio(), pw = Math.floor(w * pr), ph = Math.floor(h * pr);
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    m.root.rotation.set(0, st.spin, 0.1, 'YXZ');
    m.update(1 / 31, 0, 0, 0, 0.5, 0xf, true);
    st.cam.aspect = w / h;
    st.cam.updateProjectionMatrix();
    r.setViewport(0, 0, w, h); r.setScissor(0, 0, w, h); r.setScissorTest(true);
    r.render(st.scene, st.cam);
    r.setScissorTest(false); r.setViewport(0, 0, innerWidth, innerHeight);
    st.ctx.drawImage(r.domElement, 0, r.domElement.height - ph, pw, ph, 0, 0, pw, ph);
  }

  /** Starts Flight School at lesson `lesson`: an offline practice room that the tutorial drives. */
  startTutorial(name: string, lesson: number): void {
    // Flight School is flown in an aircraft: a captain who has a ship selected takes the stock one up (the naval lesson provides its own ship).
    const link = new LocalLink(name, AIRCRAFT[this.settings.aircraft]?.ship ? 0 : this.settings.aircraft, true);
    this.start(link, { t: 'welcome', id: link.playerId, token: '', code: '', name: 'Flight School', mode: 'practice', isPublic: false });
    this.tutorial = new Tutorial(this, this.session!, link, lesson);
    this.tutorial.onLeave = () => this.finish();
  }

  start(link: Link, welcome: Extract<ServerMessage, { t: 'welcome' }>): void {
    this.tutorial?.dispose();
    this.tutorial = null;
    this.session?.dispose();
    this.clearStage();
    if (this.showcase) { this.scene.remove(this.showcase.root); this.showcase = null; }
    this.link = link;
    this.setMap(welcome.map ?? 0);
    this.session = new Session(this, link, welcome);
    const session = this.session;
    if (link.online) this.chat.attach({ me: welcome.id, who: (id) => session.who(id), send: (o) => link.sendJson(o) });
    else this.chat.detach();
    this.camera.clearViewOffset();
    this.camera.fov = this.settings.fov;
    this.camera.updateProjectionMatrix();
    this.resume();
  }

  resume(): void {
    this.paused = false;
    this.clearStage();
    this.input.enabled = true;
    this.tutorial?.show(true);
    if (this.input.wantLock) this.input.lock();
  }

  /** Opens the pause menu. Online matches keep running; practice freezes. */
  pause(): void {
    if (!this.session || this.paused) return;
    this.paused = true;
    this.chat.close();
    this.input.enabled = false;
    this.input.clear();
    this.input.unlock();
    if (!this.link?.online) this.sfx.setEngine(false, 0, 0);
    this.tutorial?.show(false);
    this.onPause?.();
  }

  leave(): void { this.finish(); }

  /** Ends the current match and returns to the main menu, optionally explaining why. */
  finish(reason?: string): void {
    if (!this.session) return;
    this.tutorial?.dispose();
    this.tutorial = null;
    this.session.dispose();
    this.session = null;
    this.chat.detach();
    this.clearStage();
    this.link = null;
    this.paused = false;
    this.input.enabled = false;
    this.input.clear();
    this.input.unlock();
    this.camera.near = 3;
    this.onSessionEnd?.(reason);
  }

  // ---- frame ------------------------------------------------------------------------------

  private frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    const raw = (now - this.last) / 1000;
    this.last = now;
    if (raw <= 0) return;
    const dt = Math.min(raw, 0.1);
    this.worst = Math.max(this.worst, raw * 1000);

    if (this.session) {
      // A paused practice flight stands still; an online match cannot, the server keeps flying it.
      if (!this.paused || this.link?.online) { this.session.update(dt); this.tutorial?.update(dt); }
    } else this.flyShowcase(dt);
    this.chat.update(now);
    this.fx.update(dt);
    this.world.update(this.camera.position, this.session?.focus() ?? null, this.session?.supplyMask() ?? 0, this.session?.supplyPulse() ?? 0);
    if ((this.cullT -= dt) <= 0) { this.cullT = 0.5; this.targets.cull(this.camera.position, this.quality.viewDist); }
    if (this.stageOn && (this.paused || this.stageFree)) this.drawStage(raw);
    if (this.cold) this.warm();
    this.renderer.render(this.scene, this.camera);
    this.input.endFrame();
    this.cpu += performance.now() - now;
    this.measure(raw);
  };

  private flyShowcase(dt: number): void {
    const m = this.showcase;
    if (!m) return;
    this.showT += dt;
    const hull = m.def.ship;
    if (hull) {
      // A warship is shown under way on a wide turn in open water, her mounts sweeping the sky.
      const a = this.showT * 0.035, r = 520, x = -1500 + Math.cos(a) * r, z = 1350 + Math.sin(a) * r;
      m.root.position.set(x, 0, z);
      m.root.rotation.set(0, Math.PI - a, 0, 'YXZ');
      m.update(dt, 0.2 + Math.sin(this.showT * 0.4) * 0.12, 0.3, Math.sin(this.showT * 0.25) * 0.6, 0.7, 0, true);
      const o = (this.orbit += dt * (this.preview ? 0.5 : 0.12)), d = hull.len * 0.85 + 30;
      this.camera.position.set(x + Math.cos(o) * d, hull.top * 0.9 + 5 + Math.sin(o * 0.7) * 3, z + Math.sin(o) * d);
      this.camera.lookAt(x, hull.top * 0.3, z);
      this.camera.updateMatrixWorld();
      return;
    }
    const a = this.showT * 0.11, r = 900;
    const x = -2300 + Math.cos(a) * r, y = 560 + Math.sin(this.showT * 0.3) * 12, z = -300 + Math.sin(a) * r;
    m.root.position.set(x, y, z);
    m.root.rotation.set(0.03, Math.PI - a, -0.42, 'YXZ');
    m.update(dt, 0.25, 0, Math.sin(this.showT * 0.7) * 0.25, 0.85, 0xf, true);
    const o = (this.orbit += dt * (this.preview ? 0.75 : 0.16)), d = this.preview ? 30 : 25;
    this.camera.position.set(x + Math.cos(o) * d, y + 5 + Math.sin(o * 0.7) * 3, z + Math.sin(o) * d);
    this.camera.lookAt(x, y + 0.5, z);
    this.camera.updateMatrixWorld();
  }

  /** Performance counters, and on Auto quality the resolution scale that keeps the frame rate up. */
  private measure(raw: number): void {
    this.frames++;
    this.statT += raw;
    if (this.statT < 0.5) return;
    const info = this.renderer.info.render, p = this.perf;
    p.fps = Math.round(this.frames / this.statT);
    p.frameMs = Number(((this.statT / this.frames) * 1000).toFixed(1));
    p.worstMs = Math.round(this.worst);
    p.cpuMs = Number((this.cpu / this.frames).toFixed(2));
    p.draws = info.calls; p.tris = info.triangles; p.scale = this.scale;
    if (this.settings.showFps) {
      const ping = this.session && this.link?.online ? ` · ${Math.round(this.link.rtt)} ms` : '';
      this.stats.textContent = `${p.fps} FPS · ${p.draws} draws · ${(p.tris / 1000).toFixed(1)}k tris · ${this.quality.level}${ping}`;
    }
    if (this.settings.quality === 'auto' && !document.hidden) this.autoScale(p.fps);
    this.frames = 0; this.statT = 0; this.worst = 0; this.cpu = 0;
  }

  /**
   * Lowers the render resolution when the frame rate sags and restores it when there is headroom.
   * A step down that buys no frames (a 30 Hz display, a battery saver, a CPU-bound device) is undone,
   * so the picture is never made blurrier for nothing.
   */
  private autoScale(fps: number): void {
    const now = performance.now();
    if (this.probe > 0) {
      if (--this.probe > 0) return;
      // No gain: put the resolution back, and wait twice as long before trying again (a device that is simply slow should not be blurred every minute).
      if (fps < this.probeFps * 1.1) { this.setScale(this.scale + 0.15); this.holdUntil = now + this.holdMs; this.holdMs = Math.min(960_000, this.holdMs * 2); }
      else this.holdMs = 60_000;
      return;
    }
    this.slow = fps < 40 ? this.slow + 1 : 0;
    this.fast = fps > 56 ? this.fast + 1 : 0;
    if (this.slow >= 3 && this.scale > 0.61 && now > this.holdUntil) {
      this.probeFps = fps; this.probe = 4;
      this.setScale(this.scale - 0.15);
    } else if (this.fast >= 12 && this.scale < 1) this.setScale(this.scale + 0.1);
  }

  private setScale(v: number): void {
    this.scale = Math.min(1, Math.max(0.55, Math.round(v * 100) / 100));
    this.slow = this.fast = 0;
    this.resize();
  }
}
