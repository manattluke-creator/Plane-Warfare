/** Tiny synthesised sound effects (WebAudio). No audio files, so nothing extra to download. */
export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  /** Everything except the engine goes through `fx`; the engine has its own bus so it can be silenced alone. */
  private fx: GainNode | null = null;
  private engineBus: GainNode | null = null;
  /** Seasonal sounds have a bus of their own, so they can be turned down or off without touching anything else. */
  private festive: GainNode | null = null;
  private festiveLevel = 0.8;
  private levels = { sfx: 1, engineOn: true, engine: 0.7 };
  private noise: AudioBuffer | null = null;
  private engine: { osc: OscillatorNode; filter: BiquadFilterNode; gain: GainNode } | null = null;
  private volume = 0.6;

  /** Browsers only allow audio after a user gesture, so call this from a click or key press. */
  unlock(): void {
    if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
    try {
      const ctx = new AudioContext();
      this.ctx = ctx;
      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(ctx.destination);
      this.fx = ctx.createGain();
      this.fx.connect(this.master);
      this.engineBus = ctx.createGain();
      this.engineBus.connect(this.master);
      this.festive = ctx.createGain();
      this.festive.gain.value = this.festiveLevel;
      this.festive.connect(this.master);
      this.setLevels(this.levels.sfx, this.levels.engineOn, this.levels.engine);
      this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const osc = ctx.createOscillator(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
      osc.type = 'sawtooth';
      filter.type = 'lowpass';
      gain.gain.value = 0;
      // One engine voice for the whole session: respawns and aircraft changes only retune it.
      osc.connect(filter).connect(gain).connect(this.engineBus);
      osc.start();
      this.engine = { osc, filter, gain };
    } catch { /* audio unavailable: the game stays silent */ }
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  /** Sound-effect level, and the engine drone's own switch and level. Switching the engine off is immediate. */
  setLevels(sfx: number, engineOn: boolean, engine: number): void {
    this.levels = { sfx, engineOn, engine };
    if (this.fx) this.fx.gain.value = sfx;
    if (this.engineBus && this.ctx) {
      this.engineBus.gain.cancelScheduledValues(this.ctx.currentTime);
      this.engineBus.gain.value = engineOn ? engine : 0;
    }
  }

  /** Festive sounds: off, or at `vol` (0..1). */
  setFestive(on: boolean, vol: number): void {
    this.festiveLevel = on ? vol : 0;
    if (this.festive) this.festive.gain.value = this.festiveLevel;
  }

  /** Current festive level (0 when switched off), for tests. */
  festiveGain(): number { return this.festive ? this.festive.gain.value : this.festiveLevel; }

  /** One bell-like note, `at` seconds from now. */
  private chime(freq: number, at: number, dur: number, gain: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.festive || this.festiveLevel <= 0) return;
    const osc = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
    osc.type = 'triangle';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0004, t + dur);
    osc.connect(g).connect(this.festive);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }

  /** Sleigh bells: a few bright shakes. */
  bells(shakes = 3, at = 0): void {
    for (let i = 0; i < shakes; i++) for (const f of [2637, 3136, 3951]) this.chime(f * (0.99 + Math.random() * 0.02), at + i * 0.16, 0.15, 0.03);
  }

  /** The first line of Jingle Bells (1857, long in the public domain), for a journey safely ended. */
  jingle(): void {
    const E = 659.25, G = 783.99, C = 523.25, D = 587.33;
    const tune: [number, number][] = [[E, 0], [E, 0.22], [E, 0.44], [E, 0.88], [E, 1.1], [E, 1.32], [E, 1.76], [G, 1.98], [C, 2.2], [D, 2.42], [E, 2.64]];
    tune.forEach(([f, at], i) => { this.chime(f, at, i === tune.length - 1 ? 1.1 : 0.32, 0.085); this.chime(f * 2, at, 0.2, 0.025); });
    for (const at of [0, 0.88, 1.76]) this.bells(2, at);
  }

  /** Two falling notes: the sleigh is lost. */
  lament(): void { this.chime(392, 0, 0.6, 0.08); this.chime(311.13, 0.4, 1.1, 0.08); }

  /** Current engine output level (0 when switched off), for tests. */
  engineLevel(): number { return this.engineBus ? this.engineBus.gain.value * (this.engine?.gain.gain.value ?? 0) : 0; }

  /** Filtered noise burst with an exponential fade: the basis for guns, hits and explosions. */
  private burst(type: BiquadFilterType, freq: number, endFreq: number, dur: number, gain: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.fx || !this.noise || gain < 0.004) return;
    const src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), g = ctx.createGain();
    const t = ctx.currentTime;
    src.buffer = this.noise;
    src.loop = true;
    filter.type = type;
    filter.frequency.setValueAtTime(freq, t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(filter).connect(g).connect(this.fx);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  private tone(freq: number, dur: number, gain: number, at = 0): void {
    const ctx = this.ctx;
    if (!ctx || !this.fx) return;
    const osc = ctx.createOscillator(), g = ctx.createGain();
    const t = ctx.currentTime + at;
    osc.type = 'square';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(gain, t);
    g.gain.setValueAtTime(0, t + dur);
    osc.connect(g).connect(this.fx);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  gun(): void { this.burst('bandpass', 1500, 500, 0.07, 0.22); }
  hit(): void { this.burst('highpass', 2600, 2000, 0.05, 0.25); }
  damage(): void { this.burst('lowpass', 900, 200, 0.18, 0.4); }
  missile(gain = 0.35): void { this.burst('bandpass', 1400, 250, 0.9, gain); }
  /** `dist` in metres; far explosions are quieter. */
  explosion(dist: number, size: number): void { this.burst('lowpass', 700, 50, 1.3, (0.9 * size) / (1 + dist / 350)); }
  /** An afterburner lighting: a low roar that fades over a second. */
  burner(): void { this.burst('lowpass', 500, 160, 1.4, 0.5); }
  /** A flare leaving the aircraft: a short bright hiss. */
  flare(gain = 0.3): void { this.burst('highpass', 3200, 900, 0.35, gain); }
  /** Rising notes for a multi-target bonus; a bigger bonus plays more of them. */
  bonus(n: number): void {
    const notes = [660, 880, 1100, 1320].slice(0, n >= 5 ? 4 : n >= 3 ? 3 : 2);
    notes.forEach((f, i) => setTimeout(() => this.tone(f, 0.09, 0.06), i * 95));
  }
  lockTick(): void { this.tone(880, 0.05, 0.05); }
  lockOn(): void { this.tone(1320, 0.12, 0.06); }
  /** A promotion: three rising notes. */
  promotion(): void { [660, 880, 1320].forEach((f, i) => this.tone(f, i === 2 ? 0.3 : 0.12, 0.05, i * 0.13)); }
  /** Gun lock: a soft, low tick while it is being acquired, and two rising notes when it holds. */
  gunTick(): void { this.tone(620, 0.04, 0.028); }
  gunLock(): void { this.tone(740, 0.07, 0.045); setTimeout(() => this.tone(990, 0.1, 0.045), 80); }
  warning(): void { this.tone(520, 0.09, 0.07); }
  /** Low double note while the hull is critical. */
  alarm(): void { this.tone(300, 0.1, 0.045); setTimeout(() => this.tone(240, 0.14, 0.045), 130); }

  /** Continuous engine drone; pass active = false to silence it (menus, death). */
  setEngine(active: boolean, throttle: number, speed: number): void {
    const e = this.engine;
    if (!e || !this.ctx) return;
    const t = this.ctx.currentTime;
    e.gain.gain.setTargetAtTime(active ? 0.05 + throttle * 0.07 : 0, t, 0.15);
    e.osc.frequency.setTargetAtTime(48 + throttle * 55 + speed * 0.12, t, 0.2);
    e.filter.frequency.setTargetAtTime(300 + throttle * 900, t, 0.2);
  }
}
