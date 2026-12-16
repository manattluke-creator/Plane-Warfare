/** Tiny synthesised sound effects (WebAudio). No audio files, so nothing extra to download. */
export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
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
      this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const osc = ctx.createOscillator(), filter = ctx.createBiquadFilter(), gain = ctx.createGain();
      osc.type = 'sawtooth';
      filter.type = 'lowpass';
      gain.gain.value = 0;
      osc.connect(filter).connect(gain).connect(this.master);
      osc.start();
      this.engine = { osc, filter, gain };
    } catch { /* audio unavailable: the game stays silent */ }
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  /** Filtered noise burst with an exponential fade: the basis for guns, hits and explosions. */
  private burst(type: BiquadFilterType, freq: number, endFreq: number, dur: number, gain: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise || gain < 0.004) return;
    const src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), g = ctx.createGain();
    const t = ctx.currentTime;
    src.buffer = this.noise;
    src.loop = true;
    filter.type = type;
    filter.frequency.setValueAtTime(freq, t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(filter).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  private tone(freq: number, dur: number, gain: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const osc = ctx.createOscillator(), g = ctx.createGain();
    const t = ctx.currentTime;
    osc.type = 'square';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(gain, t);
    g.gain.setValueAtTime(0, t + dur);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  gun(): void { this.burst('bandpass', 1500, 500, 0.07, 0.22); }
  hit(): void { this.burst('highpass', 2600, 2000, 0.05, 0.25); }
  damage(): void { this.burst('lowpass', 900, 200, 0.18, 0.4); }
  missile(gain = 0.35): void { this.burst('bandpass', 1400, 250, 0.9, gain); }
  /** `dist` in metres; far explosions are quieter. */
  explosion(dist: number, size: number): void { this.burst('lowpass', 700, 50, 1.3, (0.9 * size) / (1 + dist / 350)); }
  lockTick(): void { this.tone(880, 0.05, 0.05); }
  lockOn(): void { this.tone(1320, 0.12, 0.06); }
  warning(): void { this.tone(520, 0.09, 0.07); }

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
