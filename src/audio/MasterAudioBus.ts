import * as THREE from 'three';

export const VU_FREQUENCY_BANDS = 8;

export interface AudioVisualizerLevels {
  /** Low-frequency bass energy (0..1) driving the woofer cone excursion. */
  bass: number;
  /** Overall RMS/spectral loudness (0..1) driving VU-meter height. */
  level: number;
  /** Peak-hold envelope (0..1) for crisp top VU peak LEDs. */
  peak: number;
  /** 8 logarithmic frequency bands (0..1) mapped directly to VU LED mesh bar scales. */
  bands: Float32Array;
}

export function createAudioVisualizerLevels(): AudioVisualizerLevels {
  return {
    bass: 0,
    level: 0,
    peak: 0,
    bands: new Float32Array(VU_FREQUENCY_BANDS),
  };
}

interface AttachedStreamEntry {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
}

interface ForeignContextBridge {
  input: GainNode;
  streamDest: MediaStreamAudioDestinationNode;
  localSource: MediaStreamAudioSourceNode;
}

/**
 * Unified WebAudio Master Bus for RetroDock XR.
 *
 * Routes ALL three audio sources through one cohesive mastering chain:
 *  1. Nostalgist.js / Emscripten WebAudio output (captured via safe AudioNode tap)
 *  2. Incoming WebRTC MediaStreams from PC Link & P2P Netplay
 *  3. Synthesized WebAudio UI/mechanical SFX & PhysicsAudioEngine clatter
 *
 * Signal flow:
 *   [gameInput (1.0) + sfxInput (0.78)]
 *     -> bassFilter (lowshelf @ 135 Hz, 0..+12 dB)
 *     -> masterGain (volume 0..1 & smooth mute ramp)
 *     -> analyser (fftSize = 128, real-time woofer + VU-meter telemetry)
 *     -> { stereoOutGain -> ctx.destination }
 *        OR
 *        { positionalOutGain -> THREE.PositionalAudio anchored on A/V Tower woofer }
 */
export class MasterAudioBus {
  private listener: THREE.AudioListener | null = null;
  private ctx: AudioContext | null = null;
  private gameInput: GainNode | null = null;
  private sfxInput: GainNode | null = null;
  private bassFilter: BiquadFilterNode | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private stereoOutGain: GainNode | null = null;
  private positionalOutGain: GainNode | null = null;
  private positionalAudio: THREE.PositionalAudio | null = null;
  private speakerConeAnchor: THREE.Object3D | null = null;
  private listenerCamera: THREE.Object3D | null = null;
  private broadcastDest: MediaStreamAudioDestinationNode | null = null;

  private readonly attachedStreams = new Map<string, AttachedStreamEntry>();
  private readonly pendingStreams = new Map<string, MediaStream>();
  private readonly foreignBridges = new WeakMap<AudioContext, ForeignContextBridge>();
  private readonly internalOutputNodes = new WeakSet<AudioNode>();

  // Pre-allocated FFT frequency buffer & per-band smoothed levels (zero per-frame GC)
  private freqBins: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(64));
  private readonly smoothedBands = new Float32Array(VU_FREQUENCY_BANDS);
  private smoothedBass = 0;
  private smoothedLevel = 0;
  private peakHold = 0;

  // User-controlled mixer parameters
  private volume = 0.85;
  private muted = false;
  private bassAmount = 0.25; // 0..1 -> 0..+12 dB low-shelf warmth
  private spatialSpeakerMode = false;

  // AudioNode.prototype.connect tap state
  private emscriptenTapInstalled = false;
  private originalConnect: ((...args: unknown[]) => unknown) | null = null;
  private disposed = false;

  /**
   * Attaches the shared THREE.AudioListener to the active XR camera so 3D
   * PositionalAudio tracks the user's head pose in Mixed Reality.
   */
  attachListenerToCamera(camera: THREE.Object3D | null): void {
    this.listenerCamera = camera;
    if (!camera) return;
    this.ensureGraph();
    if (this.listener && this.listener.parent !== camera) {
      camera.add(this.listener);
    }
  }

  /**
   * Anchors the THREE.PositionalAudio emitter directly onto the A/V Control
   * Tower's woofer cone so enabling "3D SPEAKER" radiates sound from the left
   * side of the user's room.
   */
  attachPositionalSpeaker(speakerCone: THREE.Object3D | null): void {
    this.speakerConeAnchor = speakerCone;
    if (!speakerCone) return;
    if (this.ctx && this.listener) {
      this.ensurePositionalAudioAttached();
    }
  }

  /**
   * Unlocks/resumes the unified AudioContext on any user gesture and flushes
   * any pending WebRTC MediaStreams or positional audio bindings.
   */
  unlock(): AudioContext | null {
    const ctx = this.ensureGraph();
    if (!ctx) return null;

    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    // Play a 1-sample silent buffer to satisfy strict mobile/Quest 3 autoplay rules
    try {
      const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      this.internalOutputNodes.add(src);
      src.buffer = silent;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // Safe fallback
    }

    this.flushPendingStreams();
    return ctx;
  }

  getAudioContext(): AudioContext | null {
    return this.ensureGraph();
  }

  getGameInput(): AudioNode | null {
    this.ensureGraph();
    return this.gameInput;
  }

  getSfxInput(): AudioNode | null {
    this.ensureGraph();
    return this.sfxInput;
  }

  /**
   * Exposes a live MediaStream tap of the game/emulator audio bus for P2P
   * Netplay streaming whenever the Host shares gameplay.
   */
  captureGameAudioStream(): MediaStream | null {
    const ctx = this.ensureGraph();
    if (!ctx || !this.gameInput || typeof ctx.createMediaStreamDestination !== 'function') {
      return null;
    }
    if (!this.broadcastDest) {
      this.broadcastDest = ctx.createMediaStreamDestination();
      this.internalOutputNodes.add(this.gameInput);
      this.gameInput.connect(this.broadcastDest);
    }
    return this.broadcastDest.stream;
  }

  // ---------------------------------------------------------------------------
  // Mixer Controls (Volume Fader, Mute Button, Bass Knob, 3D Speaker Toggle)
  // ---------------------------------------------------------------------------

  setVolume(value: number): void {
    this.volume = THREE.MathUtils.clamp(value, 0, 1);
    this.applyMasterGain();
  }

  getVolume(): number {
    return this.volume;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMasterGain();
  }

  isMuted(): boolean {
    return this.muted;
  }

  /**
   * Adjusts low-shelf warmth/bass boost (0..1 -> 0 dB to +12 dB at 135 Hz).
   */
  setBassBoost(normalized: number): void {
    this.bassAmount = THREE.MathUtils.clamp(normalized, 0, 1);
    if (this.bassFilter && this.ctx) {
      const targetDb = this.bassAmount * 12;
      this.bassFilter.gain.setTargetAtTime(targetDb, this.ctx.currentTime, 0.025);
    }
  }

  getBassBoost(): number {
    return this.bassAmount;
  }

  /**
   * Switches master output smoothly between standard Stereo and 3D Positional
   * Audio anchored to the left-side A/V Tower's studio speaker cone.
   */
  setSpatialSpeakerMode(enabled: boolean): void {
    this.spatialSpeakerMode = enabled;
    if (enabled && this.ctx && this.listener) {
      this.ensurePositionalAudioAttached();
    }
    this.applyOutputRouting();
  }

  isSpatialSpeakerMode(): boolean {
    return this.spatialSpeakerMode;
  }

  // ---------------------------------------------------------------------------
  // WebRTC MediaStream Audio Routing (PC Link & P2P Netplay)
  // ---------------------------------------------------------------------------

  attachMediaStream(id: string, stream: MediaStream | null): void {
    // Tear down any previous stream registered under this id
    this.pendingStreams.delete(id);
    const prev = this.attachedStreams.get(id);
    if (prev) {
      try {
        prev.source.disconnect();
      } catch {
        // Ignore already disconnected node
      }
      this.attachedStreams.delete(id);
    }

    if (!stream || stream.getAudioTracks().length === 0) return;

    const ctx = this.ensureGraph();
    if (!ctx || !this.gameInput) {
      this.pendingStreams.set(id, stream);
      return;
    }

    try {
      const audioOnly = new MediaStream(stream.getAudioTracks());
      const source = ctx.createMediaStreamSource(audioOnly);
      this.internalOutputNodes.add(source);
      source.connect(this.gameInput);
      this.attachedStreams.set(id, { stream, source });
    } catch (error) {
      console.warn(`[MasterAudioBus] Failed to attach MediaStream "${id}":`, error);
    }
  }

  private flushPendingStreams(): void {
    if (this.pendingStreams.size === 0 || !this.ctx || !this.gameInput) return;
    const entries = Array.from(this.pendingStreams.entries());
    this.pendingStreams.clear();
    for (const [id, stream] of entries) {
      this.attachMediaStream(id, stream);
    }
  }

  // ---------------------------------------------------------------------------
  // Nostalgist.js / Emscripten WebAudio Tap
  // ---------------------------------------------------------------------------

  /**
   * Installs a safe, loop-free interceptor on `AudioNode.prototype.connect` so
   * RetroArch / Emscripten audio nodes (OpenAL, SDL2, AudioWorklet, or
   * ScriptProcessorNode) automatically route into `MasterAudioBus.gameInput`
   * instead of bypassing the A/V Tower mixer directly to `ctx.destination`.
   */
  installEmscriptenAudioTap(): void {
    if (
      this.emscriptenTapInstalled ||
      typeof window === 'undefined' ||
      typeof AudioNode === 'undefined'
    ) {
      return;
    }

    this.ensureGraph();

    const proto = AudioNode.prototype as unknown as {
      connect: (...args: unknown[]) => unknown;
    };
    const origConnect = proto.connect;
    this.originalConnect = origConnect;
    this.emscriptenTapInstalled = true;

    const bus = this;
    proto.connect = function patchedConnect(
      this: AudioNode,
      destination: unknown,
      ...rest: unknown[]
    ): unknown {
      if (
        !bus.disposed &&
        destination &&
        typeof AudioDestinationNode !== 'undefined' &&
        destination instanceof AudioDestinationNode &&
        !bus.internalOutputNodes.has(this)
      ) {
        const nodeCtx = this.context as AudioContext | undefined;
        // Skip internal THREE.AudioListener gain nodes to prevent feedback loops
        const listenerGain = bus.listener?.getInput();
        if (this !== listenerGain && nodeCtx && bus.ctx && bus.gameInput) {
          try {
            if (nodeCtx === bus.ctx) {
              return origConnect.call(this, bus.gameInput, ...rest);
            }
            const bridge = bus.getOrCreateForeignBridge(nodeCtx);
            if (bridge) {
              return origConnect.call(this, bridge.input, ...rest);
            }
          } catch {
            // Fall through safely to native destination connect
          }
        }
      }
      return origConnect.call(this, destination, ...rest);
    };
  }

  private getOrCreateForeignBridge(
    foreignCtx: AudioContext,
  ): ForeignContextBridge | null {
    if (!this.ctx || !this.gameInput) return null;
    const existing = this.foreignBridges.get(foreignCtx);
    if (existing) return existing;

    if (typeof foreignCtx.createMediaStreamDestination !== 'function') {
      return null;
    }

    try {
      const input = foreignCtx.createGain();
      input.gain.value = 1.0;
      const streamDest = foreignCtx.createMediaStreamDestination();
      this.internalOutputNodes.add(input);
      if (this.originalConnect) {
        this.originalConnect.call(input, streamDest);
      } else {
        input.connect(streamDest);
      }

      const localSource = this.ctx.createMediaStreamSource(streamDest.stream);
      this.internalOutputNodes.add(localSource);
      if (this.originalConnect) {
        this.originalConnect.call(localSource, this.gameInput);
      } else {
        localSource.connect(this.gameInput);
      }

      const bridge: ForeignContextBridge = { input, streamDest, localSource };
      this.foreignBridges.set(foreignCtx, bridge);
      return bridge;
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Real-Time Analyser Telemetry (Zero-GC, 90Hz-safe)
  // ---------------------------------------------------------------------------

  sampleAudioLevels(out: AudioVisualizerLevels, dt = 0.016): void {
    const outBands = out.bands;
    if (!this.analyser || !this.ctx || this.ctx.state !== 'running') {
      const decay = Math.exp(-10 * dt);
      this.smoothedBass *= decay;
      this.smoothedLevel *= decay;
      this.peakHold = Math.max(0, this.peakHold - dt * 0.85);
      for (let b = 0; b < VU_FREQUENCY_BANDS; b++) {
        this.smoothedBands[b] *= decay;
        if (b < outBands.length) {
          outBands[b] = this.smoothedBands[b];
        }
      }
      out.bass = this.smoothedBass;
      out.level = this.smoothedLevel;
      out.peak = this.peakHold;
      return;
    }

    this.analyser.getByteFrequencyData(this.freqBins);

    // Low-frequency bass energy (bins 0..4 => ~0 Hz to ~1.5 kHz, weighted heavily on sub/kick)
    const bassRaw =
      (this.freqBins[0] * 1.35 +
        this.freqBins[1] * 1.25 +
        this.freqBins[2] * 1.0 +
        this.freqBins[3] * 0.75 +
        this.freqBins[4] * 0.5) /
      (4.85 * 255);

    // Broad audible spectrum energy for VU-meter columns (bins 0..24)
    let sum = 0;
    const count = Math.min(24, this.freqBins.length);
    for (let i = 0; i < count; i++) {
      sum += this.freqBins[i];
    }
    const levelRaw = Math.min(1, (sum / (count * 255)) * 1.65);

    // Map 64 FFT bins across 8 perceptually spaced frequency bands for LED mesh bar scaling
    // Ranges: [0..1], [1..2], [3..4], [5..7], [8..11], [12..17], [18..26], [27..40]
    const binStarts = [0, 1, 3, 5, 8, 12, 18, 27];
    const binEnds = [1, 2, 4, 7, 11, 17, 26, 40];
    const bandRelease = 1 - Math.exp(-14 * dt);
    const maxBin = this.freqBins.length - 1;
    for (let b = 0; b < VU_FREQUENCY_BANDS; b++) {
      const start = Math.min(maxBin, binStarts[b]);
      const end = Math.min(maxBin, binEnds[b]);
      let bandSum = 0;
      let bandCount = 0;
      for (let k = start; k <= end; k++) {
        bandSum += this.freqBins[k];
        bandCount++;
      }
      // Subtle high-frequency presence tilt so upper VU bars dance vividly with chiptune harmonics
      const presenceBoost = 1.2 + b * 0.14;
      const rawBand =
        bandCount > 0 ? Math.min(1, (bandSum / (bandCount * 255)) * presenceBoost) : 0;
      const prev = this.smoothedBands[b];
      const alpha = rawBand > prev ? 0.58 : bandRelease;
      const next = prev + (rawBand - prev) * alpha;
      this.smoothedBands[b] = next;
      if (b < outBands.length) {
        outBands[b] = next;
      }
    }

    // Fast attack, smooth release envelope
    const bassAlpha = bassRaw > this.smoothedBass ? 0.55 : 1 - Math.exp(-16 * dt);
    const lvlAlpha = levelRaw > this.smoothedLevel ? 0.45 : 1 - Math.exp(-12 * dt);

    this.smoothedBass = THREE.MathUtils.lerp(
      this.smoothedBass,
      Math.min(1, bassRaw * 1.35),
      bassAlpha,
    );
    this.smoothedLevel = THREE.MathUtils.lerp(this.smoothedLevel, levelRaw, lvlAlpha);

    if (this.smoothedLevel >= this.peakHold) {
      this.peakHold = this.smoothedLevel;
    } else {
      this.peakHold = Math.max(this.smoothedLevel, this.peakHold - dt * 0.55);
    }

    out.bass = this.smoothedBass;
    out.level = this.smoothedLevel;
    out.peak = this.peakHold;
  }

  // ---------------------------------------------------------------------------
  // Internal Graph Construction
  // ---------------------------------------------------------------------------

  private ensureGraph(): AudioContext | null {
    if (this.disposed || typeof window === 'undefined') return null;
    if (this.ctx) return this.ctx;

    try {
      const listener = new THREE.AudioListener();
      const ctx = listener.context;
      this.listener = listener;
      this.ctx = ctx;

      if (this.listenerCamera && listener.parent !== this.listenerCamera) {
        this.listenerCamera.add(listener);
      }

      const gameInput = ctx.createGain();
      gameInput.gain.value = 1.0;

      const sfxInput = ctx.createGain();
      sfxInput.gain.value = 0.78;

      const bassFilter = ctx.createBiquadFilter();
      bassFilter.type = 'lowshelf';
      bassFilter.frequency.value = 135;
      bassFilter.gain.value = this.bassAmount * 12;

      const masterGain = ctx.createGain();
      masterGain.gain.value = this.muted ? 0 : this.volume;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.72;
      this.freqBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

      const stereoOutGain = ctx.createGain();
      stereoOutGain.gain.value = this.spatialSpeakerMode ? 0 : 1;

      const positionalOutGain = ctx.createGain();
      positionalOutGain.gain.value = this.spatialSpeakerMode ? 1 : 0;

      // Mark internal nodes so the Emscripten tap never intercepts our own routing
      this.internalOutputNodes.add(gameInput);
      this.internalOutputNodes.add(sfxInput);
      this.internalOutputNodes.add(bassFilter);
      this.internalOutputNodes.add(masterGain);
      this.internalOutputNodes.add(analyser);
      this.internalOutputNodes.add(stereoOutGain);
      this.internalOutputNodes.add(positionalOutGain);
      this.internalOutputNodes.add(listener.getInput());

      const connectNode = (src: AudioNode, dst: AudioNode) => {
        if (this.originalConnect) {
          this.originalConnect.call(src, dst);
        } else {
          src.connect(dst);
        }
      };

      connectNode(gameInput, bassFilter);
      connectNode(sfxInput, bassFilter);
      connectNode(bassFilter, masterGain);
      connectNode(masterGain, analyser);
      connectNode(analyser, stereoOutGain);
      connectNode(stereoOutGain, ctx.destination);
      connectNode(analyser, positionalOutGain);

      this.gameInput = gameInput;
      this.sfxInput = sfxInput;
      this.bassFilter = bassFilter;
      this.masterGain = masterGain;
      this.analyser = analyser;
      this.stereoOutGain = stereoOutGain;
      this.positionalOutGain = positionalOutGain;

      if (this.speakerConeAnchor) {
        this.ensurePositionalAudioAttached();
      }
      this.flushPendingStreams();

      return ctx;
    } catch (error) {
      console.warn('[MasterAudioBus] Failed to initialize AudioContext:', error);
      return null;
    }
  }

  private ensurePositionalAudioAttached(): void {
    if (
      this.positionalAudio ||
      !this.listener ||
      !this.positionalOutGain ||
      !this.speakerConeAnchor
    ) {
      return;
    }

    try {
      const posAudio = new THREE.PositionalAudio(this.listener);
      posAudio.setRefDistance(0.75);
      posAudio.setMaxDistance(12);
      posAudio.setRolloffFactor(1.2);
      posAudio.setDistanceModel('inverse');
      posAudio.setDirectionalCone(150, 240, 0.35);

      // Register internal PositionalAudio nodes so connect tap ignores them
      this.internalOutputNodes.add(posAudio.gain);
      this.internalOutputNodes.add(posAudio.getOutput());
      this.internalOutputNodes.add(this.positionalOutGain);

      posAudio.setNodeSource(this.positionalOutGain as unknown as AudioScheduledSourceNode);
      this.speakerConeAnchor.add(posAudio);
      this.positionalAudio = posAudio;
      this.applyOutputRouting();
    } catch (error) {
      console.warn('[MasterAudioBus] Could not attach THREE.PositionalAudio:', error);
    }
  }

  private applyMasterGain(): void {
    if (!this.masterGain || !this.ctx) return;
    // Slight perceptual taper for natural studio fader feel
    const target = this.muted ? 0 : Math.pow(this.volume, 1.35);
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
  }

  private applyOutputRouting(): void {
    if (!this.ctx || !this.stereoOutGain || !this.positionalOutGain) return;
    const now = this.ctx.currentTime;
    const usePositional = this.spatialSpeakerMode && this.positionalAudio !== null;
    this.stereoOutGain.gain.setTargetAtTime(usePositional ? 0 : 1, now, 0.025);
    this.positionalOutGain.gain.setTargetAtTime(usePositional ? 1 : 0, now, 0.025);
  }

  dispose(): void {
    this.disposed = true;

    if (this.emscriptenTapInstalled && this.originalConnect && typeof AudioNode !== 'undefined') {
      (
        AudioNode.prototype as unknown as {
          connect: (...args: unknown[]) => unknown;
        }
      ).connect = this.originalConnect;
      this.emscriptenTapInstalled = false;
      this.originalConnect = null;
    }

    for (const entry of this.attachedStreams.values()) {
      try {
        entry.source.disconnect();
      } catch {
        // Ignore
      }
    }
    this.attachedStreams.clear();
    this.pendingStreams.clear();

    if (this.positionalAudio) {
      this.positionalAudio.removeFromParent();
      try {
        this.positionalAudio.disconnect();
      } catch {
        // Ignore
      }
      this.positionalAudio = null;
    }

    if (this.listener) {
      this.listener.removeFromParent();
      this.listener = null;
    }

    for (const node of [
      this.gameInput,
      this.sfxInput,
      this.bassFilter,
      this.masterGain,
      this.analyser,
      this.stereoOutGain,
      this.positionalOutGain,
    ]) {
      try {
        node?.disconnect();
      } catch {
        // Ignore
      }
    }

    this.gameInput = null;
    this.sfxInput = null;
    this.bassFilter = null;
    this.masterGain = null;
    this.analyser = null;
    this.stereoOutGain = null;
    this.positionalOutGain = null;
    this.broadcastDest = null;
    this.ctx = null;
  }
}
