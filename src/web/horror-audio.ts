/**
 * Procedural Visceral Cosmic-Horror WebAudio Engine (Zero external audio files):
 * - Guttural multi-oscillator FM monster shriek / roar on flesh outbreak & eyeball rupture
 * - Wet organic flesh-squelch & heavy wet-glass thud when eyeballs slam against monitor glass
 * - Pounding sub-bass double cardiac throb (THUMP-thump...) proportional to infestation level
 */
export class HorrorAudioEngine {
  private ctx: AudioContext | null = null;
  public enabled = true;
  private unlocked = false;

  private ensureCtx(): AudioContext | null {
    if (!this.enabled || typeof window === 'undefined') return null;
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctx) return null;
      if (!this.ctx) this.ctx = new Ctx();
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      this.unlocked = this.ctx.state === 'running';
      return this.ctx;
    } catch {
      return null;
    }
  }

  public unlock(): boolean {
    const c = this.ensureCtx();
    return Boolean(c && c.state === 'running');
  }

  public isUnlocked(): boolean {
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  /** Frenzied visceral eldritch roar + wet tearing noise when flesh crawls over the screen! */
  public playOutbreakRoar(): void {
    const c = this.ensureCtx();
    if (!c) return;
    const now = c.currentTime;

    // 1. FM Monster Vocal Cord Shriek (carrier sawtooth modulated by dissonant growl LFO)
    const carrier = c.createOscillator();
    const mod = c.createOscillator();
    const modGain = c.createGain();
    const formant1 = c.createBiquadFilter();
    const master = c.createGain();

    carrier.type = 'sawtooth';
    carrier.frequency.setValueAtTime(145, now);
    carrier.frequency.exponentialRampToValueAtTime(420, now + 0.22);
    carrier.frequency.exponentialRampToValueAtTime(78, now + 1.25);

    mod.type = 'sine';
    mod.frequency.setValueAtTime(39, now);
    mod.frequency.linearRampToValueAtTime(67, now + 0.6);
    modGain.gain.setValueAtTime(190, now);
    modGain.gain.exponentialRampToValueAtTime(30, now + 1.2);

    formant1.type = 'bandpass';
    formant1.frequency.setValueAtTime(620, now);
    formant1.frequency.exponentialRampToValueAtTime(1450, now + 0.28);
    formant1.frequency.exponentialRampToValueAtTime(320, now + 1.25);
    formant1.Q.value = 2.4;

    master.gain.setValueAtTime(0.001, now);
    master.gain.linearRampToValueAtTime(0.16, now + 0.08);
    master.gain.exponentialRampToValueAtTime(0.001, now + 1.3);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(formant1);
    formant1.connect(master);
    master.connect(c.destination);

    mod.start(now);
    carrier.start(now);
    mod.stop(now + 1.32);
    carrier.stop(now + 1.32);

    // 2. Sub-bass abyssal chest impact
    const sub = c.createOscillator();
    const subGain = c.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(92, now);
    sub.frequency.exponentialRampToValueAtTime(28, now + 1.1);
    subGain.gain.setValueAtTime(0.22, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 1.15);
    sub.connect(subGain);
    subGain.connect(c.destination);
    sub.start(now);
    sub.stop(now + 1.18);

    // 3. Wet tearing flesh noise burst
    this.playWetSquelch(0.55, 0.14);
  }

  /** Wet squelching sound + heavy dull glass thud when a giant eyeball slams against the screen! */
  public playEyeballSlam(): void {
    const c = this.ensureCtx();
    if (!c) return;
    const now = c.currentTime;

    // Glass thud
    const thud = c.createOscillator();
    const g = c.createGain();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(135, now);
    thud.frequency.exponentialRampToValueAtTime(38, now + 0.16);
    g.gain.setValueAtTime(0.15, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    thud.connect(g);
    g.connect(c.destination);
    thud.start(now);
    thud.stop(now + 0.19);

    this.playWetSquelch(0.22, 0.09);
  }

  /** Agonized high shriek + wet rupture when the user slashes/gouges an eyeball! */
  public playEyeballSlashShriek(): void {
    const c = this.ensureCtx();
    if (!c) return;
    const now = c.currentTime;

    const shriek = c.createOscillator();
    const lfo = c.createOscillator();
    const lfoGain = c.createGain();
    const filt = c.createBiquadFilter();
    const g = c.createGain();

    shriek.type = 'sawtooth';
    shriek.frequency.setValueAtTime(680, now);
    shriek.frequency.exponentialRampToValueAtTime(210, now + 0.45);

    lfo.frequency.value = 54;
    lfoGain.gain.value = 140;
    lfo.connect(lfoGain);
    lfoGain.connect(shriek.frequency);

    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(1200, now);
    filt.frequency.exponentialRampToValueAtTime(420, now + 0.45);
    filt.Q.value = 3.2;

    g.gain.setValueAtTime(0.13, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.48);

    shriek.connect(filt);
    filt.connect(g);
    g.connect(c.destination);

    lfo.start(now);
    shriek.start(now);
    lfo.stop(now + 0.5);
    shriek.stop(now + 0.5);

    this.playWetSquelch(0.32, 0.14);
  }

  /** Heavy low arterial heartbeat thump */
  public playHeartbeatThump(intensity: number): void {
    const c = this.ensureCtx();
    if (!c || c.state !== 'running' || intensity < 0.15) return;
    const now = c.currentTime;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(64, now);
    osc.frequency.exponentialRampToValueAtTime(29, now + 0.14);
    g.gain.setValueAtTime(0.11 * intensity, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  private playWetSquelch(duration: number, volume: number): void {
    const c = this.ensureCtx();
    if (!c) return;
    const now = c.currentTime;
    const sampleCount = Math.floor(c.sampleRate * duration);
    const buf = c.createBuffer(1, sampleCount, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.sin(i * 0.04);
    }

    const src = c.createBufferSource();
    src.buffer = buf;

    const filt = c.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(950, now);
    filt.frequency.exponentialRampToValueAtTime(280, now + duration);
    filt.Q.value = 4.5;

    const g = c.createGain();
    g.gain.setValueAtTime(volume, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);

    src.connect(filt);
    filt.connect(g);
    g.connect(c.destination);
    src.start(now);
  }
}
