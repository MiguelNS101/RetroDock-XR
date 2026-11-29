import * as THREE from 'three';
import type { MasterAudioBus } from '../audio/MasterAudioBus.ts';
import { getPlayer2RetroArchConfig } from '../input/InputTypes.ts';
import type { CoreName } from '../types.ts';

interface NostalgistInstance {
  getCanvas(): HTMLCanvasElement;
  getEmscripten?(): {
    AL?: { currentCtx?: { audioCtx?: AudioContext; gain?: AudioNode } };
    SDL2?: { audioContext?: AudioContext };
  };
  saveState(): Promise<{ state: Blob; thumbnail?: Blob }>;
  loadState(state: Blob): Promise<void>;
  saveSRAM?(): Promise<Blob>;
  exit(options?: { removeCanvas?: boolean }): Promise<void>;
  resume?(): void;
  pause?(): void;
}

interface NostalgistStatic {
  launch(options: {
    core: string;
    rom: Blob | { fileName: string; fileContent: Blob };
    element?: HTMLCanvasElement;
    style?: Record<string, string>;
    retroarchConfig?: Record<string, unknown>;
  }): Promise<NostalgistInstance>;
}

export interface EmulatorLaunchResult {
  ok: boolean;
  texture?: THREE.CanvasTexture;
  errorMessage?: string;
}

const NOSTALGIST_CDN_URLS = [
  'https://cdn.jsdelivr.net/npm/nostalgist@0.23.0/dist/nostalgist.js',
  'https://unpkg.com/nostalgist@0.23.0/dist/nostalgist.js',
] as const;

/**
 * Bridges Nostalgist.js (RetroArch WASM cores) into the Three.js / XR Blocks
 * Virtual Screen texture pipeline with hidden offscreen rendering, graceful
 * error recovery, and clean resource disposal.
 */
export class EmulatorBridge {
  private nostalgistClass: NostalgistStatic | null = null;
  private instance: NostalgistInstance | null = null;
  private hostContainer: HTMLDivElement | null = null;
  private activeTexture: THREE.CanvasTexture | null = null;
  private activeRomId: string | null = null;
  private masterBus: MasterAudioBus | null = null;
  private launchToken = 0;

  attachMasterBus(bus: MasterAudioBus): void {
    this.masterBus = bus;
  }

  isRunning(): boolean {
    return this.instance !== null && this.activeTexture !== null;
  }

  getActiveRomId(): string | null {
    return this.activeRomId;
  }

  getActiveTexture(): THREE.CanvasTexture | null {
    return this.activeTexture;
  }

  getCanvas(): HTMLCanvasElement | null {
    try {
      return this.instance ? this.instance.getCanvas() : null;
    } catch {
      return null;
    }
  }

  /**
   * Captures the active RetroArch `<canvas>` at 60fps (`canvas.captureStream(60)`)
   * and combines it with the emulator's WebAudio output stream if accessible.
   */
  captureMediaStream(fps = 60): MediaStream | null {
    const canvas = this.getCanvas();
    if (!canvas || typeof canvas.captureStream !== 'function') return null;

    const combined = new MediaStream();
    try {
      const videoStream = canvas.captureStream(fps);
      for (const track of videoStream.getVideoTracks()) {
        combined.addTrack(track);
      }
    } catch (err) {
      console.warn('[RetroDock EmulatorBridge] canvas.captureStream failed:', err);
      return null;
    }

    // Prefer MasterAudioBus game stream (already taps Emscripten audio cleanly)
    const busAudioStream = this.masterBus?.captureGameAudioStream() ?? null;
    if (busAudioStream && busAudioStream.getAudioTracks().length > 0) {
      for (const track of busAudioStream.getAudioTracks()) {
        combined.addTrack(track);
      }
    } else {
      // Direct fallback to RetroArch/Emscripten WebAudio output node if exposed
      try {
        const em = this.instance?.getEmscripten?.();
        const audioCtx = em?.AL?.currentCtx?.audioCtx ?? em?.SDL2?.audioContext;
        const sourceNode = em?.AL?.currentCtx?.gain;
        if (audioCtx && sourceNode && typeof audioCtx.createMediaStreamDestination === 'function') {
          const dest = audioCtx.createMediaStreamDestination();
          sourceNode.connect(dest);
          for (const track of dest.stream.getAudioTracks()) {
            combined.addTrack(track);
          }
        }
      } catch {
        // Non-fatal: video stream continues cleanly even if core audio graph is sealed
      }
    }

    return combined.getTracks().length > 0 ? combined : null;
  }

  private async loadNostalgistModule(): Promise<NostalgistStatic> {
    if (this.nostalgistClass) return this.nostalgistClass;

    let lastError: unknown = null;
    for (const url of NOSTALGIST_CDN_URLS) {
      try {
        const mod = (await import(/* @vite-ignore */ url)) as {
          Nostalgist?: NostalgistStatic;
          default?: NostalgistStatic;
        };
        const cls = mod.Nostalgist ?? mod.default;
        if (cls && typeof cls.launch === 'function') {
          this.nostalgistClass = cls;
          return cls;
        }
      } catch (error) {
        lastError = error;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Failed to load Nostalgist ES module from CDN.');
  }

  /**
   * Launches a Libretro WASM core via Nostalgist.js for the given ROM blob
   * and binds its live offscreen WebGL/2D canvas to a THREE.CanvasTexture.
   */
  async launch(params: {
    romId: string;
    core: CoreName;
    romBlob: Blob;
    fileName: string;
    minBiosDelayMs?: number;
  }): Promise<EmulatorLaunchResult> {
    // Clean up any previous running core first
    await this.exit();

    const token = ++this.launchToken;
    const startedAt = performance.now();
    const minDelay = params.minBiosDelayMs ?? 1000;

    try {
      // Ensure Nostalgist/Emscripten audio routes cleanly into the left-side A/V Tower mixer
      this.masterBus?.unlock();
      this.masterBus?.installEmscriptenAudioTap();

      const Nostalgist = await this.loadNostalgistModule();
      if (token !== this.launchToken) {
        return { ok: false, errorMessage: 'Boot canceled.' };
      }

      // Create an isolated hidden offscreen container so RetroArch does not cover the XR viewport
      const container = document.createElement('div');
      container.setAttribute('aria-hidden', 'true');
      container.style.position = 'fixed';
      container.style.left = '-9999px';
      container.style.top = '-9999px';
      container.style.width = '640px';
      container.style.height = '480px';
      container.style.overflow = 'hidden';
      container.style.opacity = '0.001';
      container.style.pointerEvents = 'none';

      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 480;
      container.appendChild(canvas);
      document.body.appendChild(container);
      this.hostContainer = container;

      const launched = await Nostalgist.launch({
        core: params.core,
        rom: {
          fileName: params.fileName,
          fileContent: params.romBlob,
        },
        element: canvas,
        style: {
          width: '640px',
          height: '480px',
        },
        retroarchConfig: {
          audio_enable: true,
          video_smooth: false,
          ...getPlayer2RetroArchConfig(),
        },
      });

      // If user powered off / ejected while WASM core was still starting, tear down immediately
      if (token !== this.launchToken) {
        try {
          await launched.exit({ removeCanvas: true });
        } catch {
          // Ignore teardown noise on aborted boot
        }
        this.removeHostContainer();
        return { ok: false, errorMessage: 'Boot canceled.' };
      }

      // Ensure at least ~1s of retro BIOS splash visibility for tactile feedback
      const elapsed = performance.now() - startedAt;
      if (elapsed < minDelay) {
        await new Promise((r) => setTimeout(r, minDelay - elapsed));
      }

      if (token !== this.launchToken) {
        try {
          await launched.exit({ removeCanvas: true });
        } catch {
          // Ignore
        }
        this.removeHostContainer();
        return { ok: false, errorMessage: 'Boot canceled.' };
      }

      const emuCanvas = launched.getCanvas();
      const tex = new THREE.CanvasTexture(emuCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;

      this.instance = launched;
      this.activeTexture = tex;
      this.activeRomId = params.romId;

      return { ok: true, texture: tex };
    } catch (error) {
      this.removeHostContainer();
      const detail =
        error instanceof Error ? error.message : 'Invalid ROM or core launch error';
      console.error('[RetroDock EmulatorBridge] Launch failed:', error);
      return {
        ok: false,
        errorMessage: detail,
      };
    }
  }

  /** Called every frame in the XR render loop to upload fresh RetroArch frames to the Virtual Screen. */
  updateFrame(): void {
    if (this.instance && this.activeTexture) {
      this.activeTexture.needsUpdate = true;
    }
  }

  async saveState(): Promise<{ state: Blob; sram?: Blob } | null> {
    if (!this.instance) return null;
    try {
      const { state } = await this.instance.saveState();
      let sram: Blob | undefined;
      if (typeof this.instance.saveSRAM === 'function') {
        try {
          sram = await this.instance.saveSRAM();
        } catch {
          // SRAM is optional per core
        }
      }
      return { state, sram };
    } catch (error) {
      console.warn('[RetroDock EmulatorBridge] saveState failed:', error);
      return null;
    }
  }

  async loadState(stateBlob: Blob): Promise<boolean> {
    if (!this.instance) return false;
    try {
      await this.instance.loadState(stateBlob);
      return true;
    } catch (error) {
      console.warn('[RetroDock EmulatorBridge] loadState failed:', error);
      return false;
    }
  }

  async exit(): Promise<void> {
    // Invalidate any in-flight launch promise
    this.launchToken++;

    const inst = this.instance;
    this.instance = null;
    this.activeRomId = null;

    if (this.activeTexture) {
      this.activeTexture.dispose();
      this.activeTexture = null;
    }

    if (inst) {
      try {
        await inst.exit({ removeCanvas: true });
      } catch (error) {
        console.warn('[RetroDock EmulatorBridge] exit warning:', error);
      }
    }

    this.removeHostContainer();
  }

  private removeHostContainer(): void {
    if (this.hostContainer) {
      this.hostContainer.remove();
      this.hostContainer = null;
    }
  }
}
