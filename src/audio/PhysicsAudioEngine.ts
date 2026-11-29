import * as THREE from 'three';
import type { CartridgeStyle } from '../types.ts';

export type ImpactSurfaceType = 'desk' | 'shelf' | 'floor' | 'cartridge' | 'tower';
export type CartridgeShellTimbre = CartridgeStyle | 'netplay' | 'memcard';

export interface PhysicsImpactAudioParams {
  surface: ImpactSurfaceType;
  speed: number;
  angularSpeed: number;
  worldPosition: THREE.Vector3;
  shellTimbre?: CartridgeShellTimbre;
}

interface SurfaceAcousticProfile {
  /** Base playback rate multiplier capturing surface hardness/brightness. */
  pitchMult: number;
  /** Lowpass cutoff range [softTapHz, hardThrowHz] driven by impact velocity. */
  lowpassMinHz: number;
  lowpassMaxHz: number;
  /** Peaking resonant EQ frequency & gain (dB) representing surface timbre. */
  resonanceHz: number;
  resonanceQ: number;
  resonanceGainDb: number;
  /** Low-frequency body thump frequency (Hz) and amplitude multiplier. */
  thumpHz: number;
  thumpGain: number;
  /** Overall surface loudness scale. */
  gainScale: number;
  /** Probability/strength multiplier for secondary corner-rocking micro-clatters. */
  rattleFactor: number;
}

const SURFACE_PROFILES: Record<ImpactSurfaceType, SurfaceAcousticProfile> = {
  desk: {
    pitchMult: 0.98,
    lowpassMinHz: 1150,
    lowpassMaxHz: 5200,
    resonanceHz: 680,
    resonanceQ: 1.6,
    resonanceGainDb: 3.5,
    thumpHz: 145,
    thumpGain: 0.24,
    gainScale: 1.0,
    rattleFactor: 1.0,
  },
  shelf: {
    pitchMult: 1.12,
    lowpassMinHz: 1650,
    lowpassMaxHz: 6800,
    resonanceHz: 2150,
    resonanceQ: 2.2,
    resonanceGainDb: 4.2,
    thumpHz: 225,
    thumpGain: 0.14,
    gainScale: 0.96,
    rattleFactor: 1.18,
  },
  floor: {
    pitchMult: 0.87,
    lowpassMinHz: 820,
    lowpassMaxHz: 3900,
    resonanceHz: 440,
    resonanceQ: 1.35,
    resonanceGainDb: 3.0,
    thumpHz: 98,
    thumpGain: 0.34,
    gainScale: 1.08,
    rattleFactor: 1.05,
  },
  cartridge: {
    pitchMult: 1.19,
    lowpassMinHz: 1900,
    lowpassMaxHz: 7400,
    resonanceHz: 2550,
    resonanceQ: 2.5,
    resonanceGainDb: 4.5,
    thumpHz: 310,
    thumpGain: 0.1,
    gainScale: 0.92,
    rattleFactor: 0.85,
  },
  tower: {
    pitchMult: 0.94,
    lowpassMinHz: 1050,
    lowpassMaxHz: 4800,
    resonanceHz: 540,
    resonanceQ: 1.8,
    resonanceGainDb: 3.8,
    thumpHz: 124,
    thumpGain: 0.28,
    gainScale: 1.02,
    rattleFactor: 0.95,
  },
};

const SHELL_PITCH_BY_TIMBRE: Record<CartridgeShellTimbre, number> = {
  nes: 0.9,
  snes: 0.96,
  megadrive: 1.0,
  pclink: 1.04,
  gbc: 1.14,
  gba: 1.2,
  netplay: 1.18,
  memcard: 1.32,
};

const SAMPLE_BANK_SIZE = 12;
const SAMPLE_DURATION_S = 0.135;
const MAX_CONCURRENT_VOICES = 14;
const MIN_AUDIBLE_SPEED = 0.18;
const MAX_REF_SPEED = 5.4;
const LISTENER_SYNC_INTERVAL = 1 / 30;

const _camPos = new THREE.Vector3();
const _camForward = new THREE.Vector3();
const _camUp = new THREE.Vector3();

/** Deterministic PRNG for reproducible, rich procedural sample bank synthesis. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Physics-based WebAudio engine for hollow ABS plastic cartridge collisions.
 *
 * Pre-renders a bank of 12 distinct hollow plastic 'clatter' AudioBuffers via
 * modal cavity synthesis (5 damped shell modes + crisp ABS contact click +
 * internal PCB micro-rattle). On every physics collision, selects a
 * non-repeating sample, shapes timbre by surface ('desk', 'shelf', 'floor',
 * 'cartridge') and shell size, scales dynamics & brightness from impact
 * velocity, triggers velocity/spin-driven corner-rocking sub-clatters, and
 * spatializes in 3D via a lightweight WebAudio PannerNode.
 */
export class PhysicsAudioEngine {
  private readonly getContext: () => AudioContext | null;
  private readonly getOutputNode?: () => AudioNode | null;

  private boundCtx: AudioContext | null = null;
  private masterBus: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private clatterSamples: AudioBuffer[] = [];

  private activeVoices = 0;
  private lastSampleIndex = -1;
  private secondLastSampleIndex = -1;
  private listenerSyncAccum = 0;

  constructor(
    getContext: () => AudioContext | null,
    getOutputNode?: () => AudioNode | null,
  ) {
    this.getContext = getContext;
    this.getOutputNode = getOutputNode;
  }

  /**
   * Ensures the shared AudioContext is bound and the 12-sample hollow plastic
   * clatter bank is pre-synthesized in memory (idempotent, <100 KB total).
   */
  warmUp(): boolean {
    const ctx = this.getContext();
    if (!ctx) return false;

    if (this.boundCtx !== ctx || this.clatterSamples.length === 0) {
      this.boundCtx = ctx;

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -9;
      limiter.knee.value = 12;
      limiter.ratio.value = 6;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.08;

      const master = ctx.createGain();
      master.gain.value = 0.88;
      master.connect(limiter);
      limiter.connect(this.getOutputNode?.() ?? ctx.destination);

      this.masterBus = master;
      this.limiter = limiter;
      this.clatterSamples = this.synthesizeClatterBank(ctx);
    }

    return true;
  }

  /**
   * Pre-renders 12 unique hollow ABS plastic cartridge impact samples using
   * modal synthesis (inharmonic plastic box modes + sharp contact impulse +
   * subtle internal PCB micro-rattle).
   */
  private synthesizeClatterBank(ctx: AudioContext): AudioBuffer[] {
    const sr = ctx.sampleRate;
    const frameCount = Math.floor(sr * SAMPLE_DURATION_S);
    const buffers: AudioBuffer[] = [];

    for (let variant = 0; variant < SAMPLE_BANK_SIZE; variant++) {
      const rand = mulberry32(0x52455452 + variant * 7919);
      const buffer = ctx.createBuffer(1, frameCount, sr);
      const ch = buffer.getChannelData(0);

      // 3 timbre families across the 12 variants:
      // 0: crisp edge clack, 1: flat hollow face knock, 2: corner bounce rattle
      const family = variant % 3;

      // 5 inharmonic resonant modes of a hollow injection-molded ABS shell
      const f0 = (family === 1 ? 395 : family === 0 ? 485 : 445) * (0.9 + rand() * 0.2);
      const modes = [
        // Hollow interior air/shell fundamental
        {
          freq: f0,
          amp: family === 1 ? 0.56 : 0.44,
          decay: 0.022 + rand() * 0.014,
          phase: rand() * Math.PI * 2,
          pitchDrop: 1.12,
        },
        // Primary side-wall bending mode
        {
          freq: f0 * (1.84 + rand() * 0.22),
          amp: 0.36 + rand() * 0.1,
          decay: 0.015 + rand() * 0.01,
          phase: rand() * Math.PI * 2,
          pitchDrop: 1.07,
        },
        // Ribbed shell cavity overtone
        {
          freq: f0 * (3.15 + rand() * 0.38),
          amp: family === 0 ? 0.32 : 0.24,
          decay: 0.01 + rand() * 0.007,
          phase: rand() * Math.PI * 2,
          pitchDrop: 1.04,
        },
        // Hard ABS edge-lip clack mode
        {
          freq: 2150 + rand() * 950,
          amp: family === 0 ? 0.28 : 0.2,
          decay: 0.0055 + rand() * 0.004,
          phase: rand() * Math.PI * 2,
          pitchDrop: 1.02,
        },
        // Brittle high-frequency plastic click
        {
          freq: 3650 + rand() * 1400,
          amp: 0.14 + rand() * 0.07,
          decay: 0.003 + rand() * 0.0022,
          phase: rand() * Math.PI * 2,
          pitchDrop: 1.0,
        },
      ];

      // Subtle internal PCB / shell micro-rattle delayed 5–13ms inside the shell
      const rattleDelayS =
        family === 2 ? 0.0055 + rand() * 0.0055 : 0.008 + rand() * 0.006;
      const rattleFreq = 1480 + rand() * 880;
      const rattleAmp = family === 2 ? 0.3 : 0.14 + rand() * 0.08;
      const rattleDecay = 0.007 + rand() * 0.004;

      // Simple one-pole bandpass state for contact impulse noise burst
      let lpState = 0;
      let hpState = 0;
      let prevNoise = 0;
      const lpAlpha = 0.36 + rand() * 0.22;
      const hpAlpha = 0.84;

      let peak = 0;
      for (let i = 0; i < frameCount; i++) {
        const t = i / sr;

        // 1. Filtered contact impulse noise (ultra-short 3-6ms plastic strike)
        const white = rand() * 2 - 1;
        lpState += lpAlpha * (white - lpState);
        hpState = hpAlpha * (hpState + lpState - prevNoise);
        prevNoise = lpState;
        const noiseEnv = Math.exp(-t / (0.0028 + (variant % 4) * 0.0007));
        let sample = hpState * noiseEnv * 0.68;

        // 2. Sum of hollow plastic cavity resonant modes
        const attack = Math.min(1, t / 0.00065);
        for (let m = 0; m < modes.length; m++) {
          const mode = modes[m];
          const env = Math.exp(-t / mode.decay) * attack;
          if (env < 0.0004) continue;
          // Slight downward pitch bend on initial impact compression
          const instFreq =
            mode.freq * (1 + (mode.pitchDrop - 1) * Math.exp(-t / 0.0035));
          sample += Math.sin(2 * Math.PI * instFreq * t + mode.phase) * mode.amp * env;
        }

        // 3. Internal PCB / hollow corner micro-rattle secondary tap
        if (t >= rattleDelayS) {
          const tr = t - rattleDelayS;
          const rEnv = Math.exp(-tr / rattleDecay) * Math.min(1, tr / 0.0004);
          if (rEnv > 0.0005) {
            sample +=
              (Math.sin(2 * Math.PI * rattleFreq * tr) * 0.65 +
                hpState * 0.35) *
              rattleAmp *
              rEnv;
          }
        }

        // Smooth tail fade over last 12ms so zero buffer-end clicks ever occur
        const fadeStart = SAMPLE_DURATION_S - 0.012;
        if (t > fadeStart) {
          sample *= Math.max(0, (SAMPLE_DURATION_S - t) / 0.012);
        }

        ch[i] = sample;
        const abs = Math.abs(sample);
        if (abs > peak) peak = abs;
      }

      // Normalize each clatter sample consistently to ~0.92 peak
      const norm = peak > 0.0001 ? 0.92 / peak : 1;
      for (let i = 0; i < frameCount; i++) {
        ch[i] *= norm;
      }

      buffers.push(buffer);
    }

    return buffers;
  }

  /**
   * Syncs the WebAudio 3D AudioListener to the active XR camera (throttled to 30Hz)
   * so cartridge bounces on the desk, right bookshelf, or floor sound accurately localized.
   */
  syncListener(camera: THREE.Camera, dt: number): void {
    const ctx = this.boundCtx;
    if (!ctx || ctx.state !== 'running') return;

    this.listenerSyncAccum += dt;
    if (this.listenerSyncAccum < LISTENER_SYNC_INTERVAL) return;
    this.listenerSyncAccum = 0;

    camera.getWorldPosition(_camPos);
    camera.getWorldDirection(_camForward);
    _camUp.set(0, 1, 0).applyQuaternion(camera.quaternion).normalize();

    const listener = ctx.listener;
    const now = ctx.currentTime;
    if (listener.positionX) {
      listener.positionX.setValueAtTime(_camPos.x, now);
      listener.positionY.setValueAtTime(_camPos.y, now);
      listener.positionZ.setValueAtTime(_camPos.z, now);
      listener.forwardX.setValueAtTime(_camForward.x, now);
      listener.forwardY.setValueAtTime(_camForward.y, now);
      listener.forwardZ.setValueAtTime(_camForward.z, now);
      listener.upX.setValueAtTime(_camUp.x, now);
      listener.upY.setValueAtTime(_camUp.y, now);
      listener.upZ.setValueAtTime(_camUp.z, now);
    } else {
      // Legacy WebAudio API fallback
      const legacy = listener as unknown as {
        setPosition?: (x: number, y: number, z: number) => void;
        setOrientation?: (
          fx: number,
          fy: number,
          fz: number,
          ux: number,
          uy: number,
          uz: number,
        ) => void;
      };
      legacy.setPosition?.(_camPos.x, _camPos.y, _camPos.z);
      legacy.setOrientation?.(
        _camForward.x,
        _camForward.y,
        _camForward.z,
        _camUp.x,
        _camUp.y,
        _camUp.z,
      );
    }
  }

  /**
   * Plays a randomized, velocity-scaled hollow plastic clatter sample tailored
   * to the impacted surface and cartridge shell timbre, plus natural micro-clatter
   * sub-bounces when tumbling at speed.
   */
  playImpact(params: PhysicsImpactAudioParams): void {
    const { surface, speed, angularSpeed, worldPosition, shellTimbre = 'snes' } = params;
    if (speed < MIN_AUDIBLE_SPEED) return;
    if (!this.warmUp()) return;

    const ctx = this.boundCtx;
    const bus = this.masterBus;
    if (!ctx || !bus || this.clatterSamples.length === 0) return;
    if (this.activeVoices >= MAX_CONCURRENT_VOICES) return;

    const profile = SURFACE_PROFILES[surface];
    const shellPitch = SHELL_PITCH_BY_TIMBRE[shellTimbre] ?? 1.0;

    // Non-linear velocity intensity [0..1] for expressive soft taps vs hard throws
    const linearNorm = THREE.MathUtils.clamp(
      (speed - MIN_AUDIBLE_SPEED) / (MAX_REF_SPEED - MIN_AUDIBLE_SPEED),
      0,
      1,
    );
    const intensity = Math.pow(linearNorm, 0.72);
    const now = ctx.currentTime;

    // Primary impact clatter voice
    this.triggerSampleVoice(
      ctx,
      bus,
      now,
      intensity,
      profile,
      shellPitch,
      worldPosition,
      1.0,
    );

    // Optional damped low-end surface thump (noticeable on desk & floor impacts)
    if (intensity > 0.14 && profile.thumpGain > 0.05) {
      this.triggerSurfaceThump(ctx, bus, now, intensity, profile, worldPosition);
    }

    // Secondary corner-rocking micro-clatter echoes when cartridge tumbles or hits briskly
    const tumbleEnergy = THREE.MathUtils.clamp(
      intensity * 0.75 + Math.min(1, angularSpeed / 12) * 0.45,
      0,
      1,
    );
    if (tumbleEnergy > 0.28 && this.activeVoices < MAX_CONCURRENT_VOICES - 2) {
      const firstDelay = (0.02 + Math.random() * 0.022) / profile.rattleFactor;
      const firstStrength = (0.34 + Math.random() * 0.16) * profile.rattleFactor;
      this.triggerSampleVoice(
        ctx,
        bus,
        now + firstDelay,
        intensity * firstStrength,
        profile,
        shellPitch * (1.03 + Math.random() * 0.06),
        worldPosition,
        0.72,
      );

      if (tumbleEnergy > 0.56 && this.activeVoices < MAX_CONCURRENT_VOICES - 1) {
        const secondDelay = firstDelay + 0.024 + Math.random() * 0.028;
        this.triggerSampleVoice(
          ctx,
          bus,
          now + secondDelay,
          intensity * 0.22 * profile.rattleFactor,
          profile,
          shellPitch * (1.07 + Math.random() * 0.08),
          worldPosition,
          0.55,
        );
      }
    }
  }

  private pickRandomSampleIndex(): number {
    const count = this.clatterSamples.length;
    if (count <= 2) return Math.floor(Math.random() * count);

    let idx = Math.floor(Math.random() * count);
    for (let tries = 0; tries < 5; tries++) {
      if (idx !== this.lastSampleIndex && idx !== this.secondLastSampleIndex) {
        break;
      }
      idx = Math.floor(Math.random() * count);
    }
    this.secondLastSampleIndex = this.lastSampleIndex;
    this.lastSampleIndex = idx;
    return idx;
  }

  private triggerSampleVoice(
    ctx: AudioContext,
    bus: GainNode,
    startTime: number,
    intensity: number,
    profile: SurfaceAcousticProfile,
    shellPitch: number,
    worldPosition: THREE.Vector3,
    gainWeight: number,
  ): void {
    const sampleIdx = this.pickRandomSampleIndex();
    const buffer = this.clatterSamples[sampleIdx];

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    // Velocity-scaled playback pitch + organic micro-randomization (+/- 8%)
    const jitter = 0.92 + Math.random() * 0.16;
    const velocityPitch = 0.93 + intensity * 0.17;
    src.playbackRate.setValueAtTime(
      THREE.MathUtils.clamp(profile.pitchMult * shellPitch * velocityPitch * jitter, 0.55, 1.85),
      startTime,
    );

    // Surface timbre peaking filter
    const bodyEq = ctx.createBiquadFilter();
    bodyEq.type = 'peaking';
    bodyEq.frequency.setValueAtTime(profile.resonanceHz * (0.94 + Math.random() * 0.12), startTime);
    bodyEq.Q.setValueAtTime(profile.resonanceQ, startTime);
    bodyEq.gain.setValueAtTime(profile.resonanceGainDb, startTime);

    // Velocity-controlled brightness lowpass (soft taps stay warm, hard throws snap bright)
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    const cutoff = THREE.MathUtils.lerp(
      profile.lowpassMinHz,
      profile.lowpassMaxHz,
      intensity,
    );
    lowpass.frequency.setValueAtTime(cutoff, startTime);
    lowpass.Q.setValueAtTime(0.85, startTime);

    const gain = ctx.createGain();
    const level = THREE.MathUtils.clamp(
      (0.055 + intensity * 0.62) * profile.gainScale * gainWeight,
      0.015,
      0.85,
    );
    gain.gain.setValueAtTime(level, startTime);

    const panner = this.createSpatialPanner(ctx, worldPosition, startTime);

    src.connect(bodyEq);
    bodyEq.connect(lowpass);
    lowpass.connect(gain);
    if (panner) {
      gain.connect(panner);
      panner.connect(bus);
    } else {
      gain.connect(bus);
    }

    this.activeVoices++;
    src.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      src.disconnect();
      bodyEq.disconnect();
      lowpass.disconnect();
      gain.disconnect();
      panner?.disconnect();
    };

    src.start(startTime);
  }

  private triggerSurfaceThump(
    ctx: AudioContext,
    bus: GainNode,
    startTime: number,
    intensity: number,
    profile: SurfaceAcousticProfile,
    worldPosition: THREE.Vector3,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const jitter = 0.93 + Math.random() * 0.14;

    osc.type = 'triangle';
    const startFreq = profile.thumpHz * (1.1 + intensity * 0.25) * jitter;
    osc.frequency.setValueAtTime(startFreq, startTime);
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(42, profile.thumpHz * 0.55 * jitter),
      startTime + 0.045,
    );

    const amp = Math.min(0.42, (0.04 + intensity * profile.thumpGain) * profile.gainScale);
    gain.gain.setValueAtTime(amp, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.052);

    const panner = this.createSpatialPanner(ctx, worldPosition, startTime);
    osc.connect(gain);
    if (panner) {
      gain.connect(panner);
      panner.connect(bus);
    } else {
      gain.connect(bus);
    }

    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
      panner?.disconnect();
    };

    osc.start(startTime);
    osc.stop(startTime + 0.058);
  }

  private createSpatialPanner(
    ctx: AudioContext,
    worldPos: THREE.Vector3,
    time: number,
  ): PannerNode | null {
    if (typeof ctx.createPanner !== 'function') return null;
    try {
      const panner = ctx.createPanner();
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = 0.75;
      panner.maxDistance = 8.0;
      panner.rolloffFactor = 1.15;

      if (panner.positionX) {
        panner.positionX.setValueAtTime(worldPos.x, time);
        panner.positionY.setValueAtTime(worldPos.y, time);
        panner.positionZ.setValueAtTime(worldPos.z, time);
      } else {
        (panner as unknown as { setPosition?: (x: number, y: number, z: number) => void })
          .setPosition?.(worldPos.x, worldPos.y, worldPos.z);
      }
      return panner;
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.clatterSamples = [];
    this.masterBus?.disconnect();
    this.limiter?.disconnect();
    this.masterBus = null;
    this.limiter = null;
    this.boundCtx = null;
    this.activeVoices = 0;
  }
}
