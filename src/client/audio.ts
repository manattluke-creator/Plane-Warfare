/** Tiny synthesised sound effects (WebAudio). No audio files, so nothing extra to download. */
export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  /** Everything except the engine goes through `fx`; the engine has its own bus so it can be silenced alone. */
  private fx: GainNode | null = null;
  private engineBus: GainNode | null = null;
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

  private tone(freq: number, dur: number, gain: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.fx) return;
    const osc = ctx.createOscillator(), g = ctx.createGain();
    const t = ctx.currentTime;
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
