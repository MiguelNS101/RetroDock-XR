import type { CartridgeStyle } from '../types.ts';
import type { MasterAudioBus } from './MasterAudioBus.ts';

/**
 * Pure Web Audio API procedural sound synthesizer for tactile retro hardware
 * mechanics, cartridge/memory-card snaps, ROM import chimes, save/load cues,
 * and cartridge boot chimes. Zero external audio files required.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private masterBus: MasterAudioBus | null = null;

  /** Routes all synthesized SFX through the unified MasterAudioBus. */
  attachMasterBus(bus: MasterAudioBus): void {
    this.masterBus = bus;
  }

  /**
   * Explicitly unlocks/resumes the browser AudioContext on user gesture
   * (essential for reliable RetroArch / WebAudio playback on Meta Quest 3).
   */
  unlockAudioContext(): void {
    if (this.masterBus) {
      this.masterBus.unlock();
      this.ensureContext();
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    // Play a 1-sample silent buffer to satisfy strict mobile/XR audio autoplay policies
    try {
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // Safe fallback
    }
  }

  /** Returns the shared WebAudio context for auxiliary engines (e.g. PhysicsAudioEngine). */
  getAudioContext(): AudioContext | null {
    return this.ensureContext();
  }

  private getOutputNode(ctx: AudioContext): AudioNode {
    return this.masterBus?.getSfxInput() ?? ctx.destination;
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (this.masterBus) {
      const busCtx = this.masterBus.getAudioContext();
      if (busCtx) {
        if (this.ctx !== busCtx) {
          this.ctx = busCtx;
          this.noiseBuffer = this.createNoiseBuffer(busCtx);
        }
        if (busCtx.state === 'suspended') {
          void busCtx.resume();
        }
        return busCtx;
      }
    }
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.5);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  /**
   * Heavy ABS plastic click + magnetic detent latch triggered strictly when a
   * cartridge's physics body enters the console's magnetic trigger area.
   */
  playHeavyPlasticClick(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputNode(ctx);

    // 1. Sharp front-edge heavy ABS housing clack transient (0 ms)
    if (this.noiseBuffer) {
      const impact = ctx.createBufferSource();
      impact.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1180, now);
      bp.Q.setValueAtTime(2.6, now);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.42, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.042);
      impact.connect(bp).connect(gain).connect(out);
      impact.start(now);
      impact.stop(now + 0.048);

      // Secondary crisp spring-latch snap click (+24 ms)
      const latch = ctx.createBufferSource();
      latch.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(2450, now + 0.024);
      hp.Q.setValueAtTime(3.2, now + 0.024);
      const lGain = ctx.createGain();
      lGain.gain.setValueAtTime(0.32, now + 0.024);
      lGain.gain.exponentialRampToValueAtTime(0.001, now + 0.056);
      latch.connect(hp).connect(lGain).connect(out);
      latch.start(now + 0.024);
      latch.stop(now + 0.062);
    }

    // 2. Hollow molded-ABS shell body knock (190 Hz -> 62 Hz)
    const bodyKnock = ctx.createOscillator();
    const knockGain = ctx.createGain();
    bodyKnock.type = 'triangle';
    bodyKnock.frequency.setValueAtTime(192, now);
    bodyKnock.frequency.exponentialRampToValueAtTime(62, now + 0.065);
    knockGain.gain.setValueAtTime(0.5, now);
    knockGain.gain.exponentialRampToValueAtTime(0.001, now + 0.092);
    bodyKnock.connect(knockGain).connect(out);
    bodyKnock.start(now);
    bodyKnock.stop(now + 0.098);

    // 3. Deep magnetic rail seat thump (+14 ms)
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(102, now + 0.014);
    sub.frequency.exponentialRampToValueAtTime(42, now + 0.095);
    subGain.gain.setValueAtTime(0.4, now + 0.014);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.115);
    sub.connect(subGain).connect(out);
    sub.start(now + 0.014);
    sub.stop(now + 0.12);
  }

  /** Heavy tactile ABS plastic clunk + connector seat latch (delegates to heavy plastic click). */
  playCartridgeSnap(): void {
    this.playHeavyPlasticClick();
  }

  /** Mechanical chassis click + subtle dual-harmonic chime when morphing console themes. */
  playThemeMorphChime(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputNode(ctx);

    const tones = [392, 587.33];
    tones.forEach((freq, i) => {
      const t = now + i * 0.045;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.12);
    });
  }

  /** Crisp celebratory arpeggio when spawning a brand-new Memory Card on the bookshelf. */
  playNewCardChime(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputNode(ctx);

    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const t = now + i * 0.05;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.16, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      osc.connect(gain).connect(out);
      osc.start(t);
      osc.stop(t + 0.14);
    });
  }

  /** Crisp lighter mechanical slide-click for Memory Card insertion/removal. */
  playMemoryCardSnap(inserted: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(inserted ? 320 : 480, now);
    osc.frequency.exponentialRampToValueAtTime(inserted ? 720 : 210, now + 0.045);
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain).connect(this.getOutputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.06);

    if (this.noiseBuffer) {
      const click = ctx.createBufferSource();
      click.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.setValueAtTime(2200, now + 0.015);
      const cGain = ctx.createGain();
      cGain.gain.setValueAtTime(0.18, now + 0.015);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
      click.connect(filter).connect(cGain).connect(this.getOutputNode(ctx));
      click.start(now + 0.015);
      click.stop(now + 0.05);
    }
  }

  /** Spring-loaded mechanical pop when pressing the Eject button. */
  playEjectPop(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (this.noiseBuffer) {
      const click = ctx.createBufferSource();
      click.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1600, now);
      filter.Q.setValueAtTime(3.0, now);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.24, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
      click.connect(filter).connect(gain).connect(this.getOutputNode(ctx));
      click.start(now);
      click.stop(now + 0.035);
    }

    const pop = ctx.createOscillator();
    const popGain = ctx.createGain();
    pop.type = 'triangle';
    pop.frequency.setValueAtTime(165, now + 0.015);
    pop.frequency.exponentialRampToValueAtTime(490, now + 0.095);
    popGain.gain.setValueAtTime(0.32, now + 0.015);
    popGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    pop.connect(popGain).connect(this.getOutputNode(ctx));
    pop.start(now + 0.015);
    pop.stop(now + 0.14);

    const coil = ctx.createOscillator();
    const coilGain = ctx.createGain();
    coil.type = 'sine';
    coil.frequency.setValueAtTime(920, now + 0.025);
    coil.frequency.exponentialRampToValueAtTime(610, now + 0.16);
    coilGain.gain.setValueAtTime(0.08, now + 0.025);
    coilGain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    coil.connect(coilGain).connect(this.getOutputNode(ctx));
    coil.start(now + 0.025);
    coil.stop(now + 0.18);
  }

  /** Crisp mechanical rocker click + subtle CRT degauss/capacitor sweep on power toggle. */
  playPowerClick(on: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (this.noiseBuffer) {
      const snap = ctx.createBufferSource();
      snap.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(on ? 2400 : 1850, now);
      filter.Q.setValueAtTime(2.6, now);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.34, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
      snap.connect(filter).connect(gain).connect(this.getOutputNode(ctx));
      snap.start(now);
      snap.stop(now + 0.032);
    }

    const knock = ctx.createOscillator();
    const kGain = ctx.createGain();
    knock.type = 'square';
    knock.frequency.setValueAtTime(on ? 240 : 180, now);
    knock.frequency.exponentialRampToValueAtTime(75, now + 0.03);
    kGain.gain.setValueAtTime(0.14, now);
    kGain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    knock.connect(kGain).connect(this.getOutputNode(ctx));
    knock.start(now);
    knock.stop(now + 0.04);

    const tube = ctx.createOscillator();
    const tGain = ctx.createGain();
    tube.type = 'sine';
    if (on) {
      tube.frequency.setValueAtTime(110, now + 0.02);
      tube.frequency.exponentialRampToValueAtTime(170, now + 0.22);
      tGain.gain.setValueAtTime(0.001, now + 0.02);
      tGain.gain.linearRampToValueAtTime(0.075, now + 0.08);
      tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      tube.connect(tGain).connect(this.getOutputNode(ctx));
      tube.start(now + 0.02);
      tube.stop(now + 0.35);
    } else {
      tube.frequency.setValueAtTime(1950, now + 0.01);
      tube.frequency.exponentialRampToValueAtTime(140, now + 0.14);
      tGain.gain.setValueAtTime(0.055, now + 0.01);
      tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      tube.connect(tGain).connect(this.getOutputNode(ctx));
      tube.start(now + 0.01);
      tube.stop(now + 0.17);
    }
  }

  /** Subtle mechanical detent tick when turning rotary knobs. */
  playKnobTick(normalized = 0.5): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const baseFreq = 950 + normalized * 680;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.45, now + 0.016);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.018);
    osc.connect(gain).connect(this.getOutputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.02);
  }

  /** Crisp micro-switch click for auxiliary buttons. */
  playButtonClick(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1320, now);
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.024);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    osc.connect(gain).connect(this.getOutputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.03);
  }

  /** Subtle crystalline chime when an imported ROM cartridge spawns onto the rack. */
  playImportSpawnChime(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const freqs = [587.33, 880, 1174.66];
    freqs.forEach((f, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + i * 0.055);
      gain.gain.setValueAtTime(0.001, now + i * 0.055);
      gain.gain.linearRampToValueAtTime(0.16, now + i * 0.055 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.055 + 0.24);
      osc.connect(gain).connect(this.getOutputNode(ctx));
      osc.start(now + i * 0.055);
      osc.stop(now + i * 0.055 + 0.26);
    });
  }

  /** Tactile ascending chime for Save State confirmation. */
  playSaveConfirm(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [523.25, 783.99, 1046.5].forEach((f, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + i * 0.05);
      gain.gain.setValueAtTime(0.16, now + i * 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.05 + 0.16);
      osc.connect(gain).connect(this.getOutputNode(ctx));
      osc.start(now + i * 0.05);
      osc.stop(now + i * 0.05 + 0.18);
    });
  }

  /** Tactile warp chime for Load State confirmation. */
  playLoadConfirm(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [783.99, 659.25, 1046.5].forEach((f, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + i * 0.055);
      gain.gain.setValueAtTime(0.16, now + i * 0.055);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.055 + 0.18);
      osc.connect(gain).connect(this.getOutputNode(ctx));
      osc.start(now + i * 0.055);
      osc.stop(now + i * 0.055 + 0.2);
    });
  }

  /** Rising warning tick while holding a ROM over the Delete Trash Zone. */
  playDeleteTick(progress: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(320 + progress * 480, now);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    osc.connect(gain).connect(this.getOutputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.04);
  }

  /** Clean dissolve/purge tone when ROM deletion is confirmed. */
  playDeleteConfirm(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(85, now + 0.22);
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(gain).connect(this.getOutputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.25);
  }

  /** Gentle low double-buzz for core boot error or unavailable save slot. */
  playErrorTone(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [0, 0.13].forEach((offset) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(165, now + offset);
      gain.gain.setValueAtTime(0.11, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.1);
      osc.connect(gain).connect(this.getOutputNode(ctx));
      osc.start(now + offset);
      osc.stop(now + offset + 0.11);
    });
  }

  /** Metallic DIN connector click when plugging or unplugging P1/P2 controller plugs. */
  playPlugSnap(pluggedIn: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pluggedIn ? 210 : 390, now);
    osc.frequency.exponentialRampToValueAtTime(pluggedIn ? 540 : 140, now + 0.055);
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(gain).connect(this.getOutputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.075);

    if (this.noiseBuffer) {
      const click = ctx.createBufferSource();
      click.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(pluggedIn ? 1800 : 1200, now + 0.01);
      filter.Q.setValueAtTime(2.5, now + 0.01);
      const cGain = ctx.createGain();
      cGain.gain.setValueAtTime(0.22, now + 0.01);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
      click.connect(filter).connect(cGain).connect(this.getOutputNode(ctx));
      click.start(now + 0.01);
      click.stop(now + 0.05);
    }
  }

  /** Subtle tactile micro-dome click for Virtual Hand-Tracking Gamepad buttons. */
  playVirtualButtonClick(isDpad = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isDpad ? 780 : 1080, now);
    osc.frequency.exponentialRampToValueAtTime(isDpad ? 360 : 520, now + 0.02);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
    osc.connect(gain).connect(this.getOutputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.028);
  }

  /** Mechanical toggle lock tone for PLAY LOCK engagement/release. */
  playPlayLockToggle(locked: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const freqs = locked ? [440, 659.25] : [659.25, 392];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + idx * 0.055);
      gain.gain.setValueAtTime(0.16, now + idx * 0.055);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.055 + 0.11);
      osc.connect(gain).connect(this.getOutputNode(ctx));
      osc.start(now + idx * 0.055);
      osc.stop(now + idx * 0.055 + 0.12);
    });
  }

  /** Crisp two-note confirmation tone when binding a button on the Spatial Remapping Panel. */
  playBindConfirm(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [659.25, 987.77].forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.05);
      gain.gain.setValueAtTime(0.18, now + idx * 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.05 + 0.14);
      osc.connect(gain).connect(this.getOutputNode(ctx));
      osc.start(now + idx * 0.05);
      osc.stop(now + idx * 0.05 + 0.16);
    });
  }

  /** Retro modem / expansion-bus latch chirp when snapping or pulling the NETPLAY LINK cartridge. */
  playNetplaySnap(inserted: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = inserted ? [440, 660, 880, 1320] : [880, 520, 310];
    notes.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + idx * 0.038);
      gain.gain.setValueAtTime(0.16, now + idx * 0.038);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.038 + 0.09);
      osc.connect(gain).connect(this.getOutputNode(ctx));
      osc.start(now + idx * 0.038);
      osc.stop(now + idx * 0.038 + 0.1);
    });
  }

  /** Bright harmonic uplink chime when a remote Couch Co-Op peer joins the room. */
  playPeerConnected(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.055);
      gain.gain.setValueAtTime(0.18, now + idx * 0.055);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.055 + 0.24);
      osc.connect(gain).connect(this.getOutputNode(ctx));
      osc.start(now + idx * 0.055);
      osc.stop(now + idx * 0.055 + 0.26);
    });
  }

  /** Crisp DTMF-inspired tone for the 3D Guest Room Code numeric keypad. */
  playKeypadBeep(digit: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const freqs = [697, 740, 784, 830, 880, 932, 987, 1046, 1108, 1174];
    const f = freqs[Math.abs(digit) % freqs.length];
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, now);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain).connect(this.getOutputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.06);
  }

  /** Retro polyphonic boot chime tailored to each console style. */
  playBootChime(style: CartridgeStyle): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + 0.08;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.18, now);
    master.connect(this.getOutputNode(ctx));

    const playNote = (
      freq: number,
      startOffset: number,
      duration: number,
      type: OscillatorType,
      volume = 0.45,
      detune = 0,
    ) => {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      if (detune !== 0) osc.detune.setValueAtTime(detune, now + startOffset);
      env.gain.setValueAtTime(0.0001, now + startOffset);
      env.gain.linearRampToValueAtTime(volume, now + startOffset + 0.014);
      env.gain.exponentialRampToValueAtTime(
        0.0008,
        now + startOffset + duration,
      );
      osc.connect(env).connect(master);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    switch (style) {
      case 'snes': {
        const notes = [293.66, 440.0, 554.37, 659.25, 880.0];
        notes.forEach((f, idx) => {
          playNote(f, idx * 0.085, 0.55, 'triangle', 0.42);
          playNote(f * 2, idx * 0.085, 0.35, 'sine', 0.16, 4);
        });
        break;
      }
      case 'gba':
      case 'gbc': {
        playNote(659.25, 0.0, 0.22, 'square', 0.22);
        playNote(1318.5, 0.11, 0.65, 'triangle', 0.48);
        playNote(1975.5, 0.11, 0.55, 'sine', 0.24);
        playNote(987.77, 0.11, 0.55, 'sine', 0.2, -5);
        break;
      }
      case 'megadrive': {
        const chord1 = [261.63, 329.63, 392.0, 523.25];
        const chord2 = [293.66, 369.99, 440.0, 587.33];
        chord1.forEach((f) => {
          playNote(f, 0.0, 0.24, 'sawtooth', 0.18, 6);
          playNote(f, 0.0, 0.24, 'triangle', 0.22, -6);
        });
        chord2.forEach((f) => {
          playNote(f, 0.2, 0.52, 'sawtooth', 0.2, 5);
          playNote(f * 2, 0.2, 0.45, 'sine', 0.16);
        });
        break;
      }
      case 'nes': {
        // Classic crisp 8-bit pulse arpeggio
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((f, idx) => {
          playNote(f, idx * 0.07, 0.22, 'square', 0.2);
        });
        break;
      }
      case 'pclink': {
        const pings = [520, 780, 1040, 1560];
        pings.forEach((f, idx) => {
          playNote(f, idx * 0.06, 0.14, 'sine', 0.32);
        });
        playNote(390, 0.28, 0.45, 'triangle', 0.35);
        playNote(585, 0.28, 0.45, 'sine', 0.25);
        playNote(1170, 0.28, 0.4, 'sine', 0.18);
        break;
      }
    }
  }

  /**
   * Velocity-scaled hollow ABS plastic clatter/impact synthesized via WebAudio
   * whenever a thrown cartridge collides with the desk, shelf, floor, or walls.
   */
  playPlasticImpact(speed: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (speed < 0.22) return;

    const now = ctx.currentTime;
    const intensity = Math.min(1, Math.max(0.08, (speed - 0.22) / 4.2));
    const jitter = 0.88 + Math.random() * 0.24;

    // 1. Hollow plastic shell cavity knock
    const body = ctx.createOscillator();
    const bodyGain = ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime((540 + intensity * 280) * jitter, now);
    body.frequency.exponentialRampToValueAtTime(215 * jitter, now + 0.045);
    bodyGain.gain.setValueAtTime(0.06 + intensity * 0.28, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.052);
    body.connect(bodyGain).connect(this.getOutputNode(ctx));
    body.start(now);
    body.stop(now + 0.058);

    // 2. Crisp upper ABS plastic rim overtone
    const rim = ctx.createOscillator();
    const rimGain = ctx.createGain();
    rim.type = 'sine';
    rim.frequency.setValueAtTime((1360 + intensity * 420) * jitter, now);
    rim.frequency.exponentialRampToValueAtTime(640 * jitter, now + 0.024);
    rimGain.gain.setValueAtTime(0.03 + intensity * 0.14, now);
    rimGain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    rim.connect(rimGain).connect(this.getOutputNode(ctx));
    rim.start(now);
    rim.stop(now + 0.032);

    // 3. Sharp bandpass noise transient for physical contact click
    if (this.noiseBuffer) {
      const snap = ctx.createBufferSource();
      snap.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime((1750 + intensity * 750) * jitter, now);
      filter.Q.setValueAtTime(2.8, now);
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.05 + intensity * 0.26, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
      snap.connect(filter).connect(nGain).connect(this.getOutputNode(ctx));
      snap.start(now);
      snap.stop(now + 0.034);
    }
  }

  /** Ascending magnetic recall shimmer when cartridges glide back onto the bookshelf. */
  playRecallWhoosh(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const sweep = ctx.createOscillator();
    const sweepGain = ctx.createGain();
    sweep.type = 'triangle';
    sweep.frequency.setValueAtTime(260, now);
    sweep.frequency.exponentialRampToValueAtTime(980, now + 0.22);
    sweepGain.gain.setValueAtTime(0.001, now);
    sweepGain.gain.linearRampToValueAtTime(0.16, now + 0.04);
    sweepGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    sweep.connect(sweepGain).connect(this.getOutputNode(ctx));
    sweep.start(now);
    sweep.stop(now + 0.28);

    [523.25, 783.99, 1046.5].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + 0.05 + idx * 0.045);
      gain.gain.setValueAtTime(0.11, now + 0.05 + idx * 0.045);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22 + idx * 0.045);
      osc.connect(gain).connect(this.getOutputNode(ctx));
      osc.start(now + 0.05 + idx * 0.045);
      osc.stop(now + 0.24 + idx * 0.045);
    });
  }

  /** Subtle tactile ratchet detent tick when scrolling the bookshelf rack. */
  playScrollDetent(up: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const startFreq = up ? 980 : 760;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(startFreq * 0.48, now + 0.017);
    gain.gain.setValueAtTime(0.095, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.02);
    osc.connect(gain).connect(this.getOutputNode(ctx));
    osc.start(now);
    osc.stop(now + 0.022);
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.noiseBuffer = null;
    }
  }
}
