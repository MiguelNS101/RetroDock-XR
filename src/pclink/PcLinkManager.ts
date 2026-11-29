import * as THREE from 'three';
import {
  createNeutralPcPadPacket,
  saveLastPcLinkPin,
  type PcLinkSnapshot,
  type PcLinkStatus,
  type PcPadPacket,
} from './PcLinkTypes.ts';

const TRYSTERO_NOSTR_CDN = 'https://esm.sh/trystero/nostr';
const PCLINK_APP_ID = 'quest-pclink-stream-v1';

type ActionSender<T> = (
  data: T,
  targetPeers?: string | string[] | null,
) => Promise<void[]>;
type ActionReceiver<T> = (callback: (data: T, peerId: string) => void) => void;

interface TrysteroRoom {
  makeAction<T>(namespace: string): [ActionSender<T>, ActionReceiver<T>];
  onPeerJoin(cb: (peerId: string) => void): void;
  onPeerLeave(cb: (peerId: string) => void): void;
  onPeerStream(
    cb: (stream: MediaStream, peerId: string, metadata?: unknown) => void,
  ): void;
  leave(): Promise<void> | void;
  getPeers(): Record<string, RTCPeerConnection>;
}

interface TrysteroNostrModule {
  joinRoom: (
    config: { appId: string; relayUrls?: string[] },
    roomId: string,
  ) => TrysteroRoom;
}

export interface PcLinkManagerCallbacks {
  onSnapshotChanged: (snapshot: PcLinkSnapshot) => void;
  onVideoTexture: (texture: THREE.VideoTexture | null) => void;
  onAudioStream?: (stream: MediaStream | null) => void;
  onHostConnected?: (peerId: string) => void;
  onHostDisconnected?: () => void;
}

/**
 * WebRTC PC Link Receiver & Controller Telemetry Transmitter powered by
 * Trystero over public Nostr relays (`quest-pclink-${pin}`).
 *
 * - Joins `quest-pclink-${pin}` and receives the Windows host's 60fps video +
 *   stereo audio stream into a hidden `<video autoplay playsinline>` element.
 * - Binds the stream as a low-latency `THREE.VideoTexture` (`LinearFilter`,
 *   `SRGBColorSpace`, `generateMipmaps = false`).
 * - Measures live incoming resolution (`videoWidth x videoHeight`) and FPS.
 * - Streams full analog/digital XInput telemetry (`pcPad`) back to the PC host.
 */
export class PcLinkManager {
  private readonly callbacks: PcLinkManagerCallbacks;
  private trysteroMod: TrysteroNostrModule | null = null;
  private room: TrysteroRoom | null = null;
  private sendPcPadAction: ActionSender<PcPadPacket> | null = null;

  private status: PcLinkStatus = 'standby';
  private pin = '';
  private activePeerId: string | null = null;
  private resolutionWidth = 0;
  private resolutionHeight = 0;
  private fps = 0;
  private connectionLabel = 'STANDBY';
  private errorMessage: string | null = null;

  // Hidden <video> + Three.js VideoTexture
  private videoEl: HTMLVideoElement | null = null;
  private videoTexture: THREE.VideoTexture | null = null;
  private audioBlockedMuted = false;

  // Live FPS + resolution polling
  private vfcHandle: number | null = null;
  private vfcFrameCount = 0;
  private lastQualityFrames = 0;
  private lastStatsSampleMs = 0;
  private statsTimer: number | null = null;

  private sessionToken = 0;

  constructor(callbacks: PcLinkManagerCallbacks) {
    this.callbacks = callbacks;
  }

  getSnapshot(): PcLinkSnapshot {
    return {
      status: this.status,
      pin: this.pin,
      peerId: this.activePeerId,
      resolutionWidth: this.resolutionWidth,
      resolutionHeight: this.resolutionHeight,
      fps: this.fps,
      connectionLabel: this.connectionLabel,
      hasStream: this.videoTexture !== null,
      errorMessage: this.errorMessage,
    };
  }

  isActive(): boolean {
    return this.room !== null || this.status === 'connecting';
  }

  isConnectedWithStream(): boolean {
    return this.status === 'connected' && this.videoTexture !== null;
  }

  /** Connects to the Windows companion host using the 4-digit PIN. */
  async connect(pinInput: string): Promise<void> {
    const cleanPin = pinInput.replace(/\D/g, '').slice(0, 4);
    if (cleanPin.length !== 4) {
      this.errorMessage = 'ENTER 4-DIGIT HOST PIN';
      this.connectionLabel = 'INVALID PIN';
      this.emitSnapshot();
      return;
    }

    this.disconnect(/* emitStandby= */ false);
    const token = ++this.sessionToken;

    this.pin = cleanPin;
    saveLastPcLinkPin(cleanPin);
    this.status = 'connecting';
    this.connectionLabel = `CONNECTING (${cleanPin})...`;
    this.errorMessage = null;
    this.emitSnapshot();

    try {
      const trystero = await this.loadTrystero();
      if (token !== this.sessionToken) return;

      const roomId = `quest-pclink-${cleanPin}`;
      const room = trystero.joinRoom({ appId: PCLINK_APP_ID }, roomId);
      this.room = room;

      const [sendPcPad] = room.makeAction<PcPadPacket>('pcPad');
      this.sendPcPadAction = sendPcPad;

      this.status = 'waiting';
      this.connectionLabel = `WAITING FOR HOST (${cleanPin})`;
      this.emitSnapshot();

      room.onPeerJoin((peerId) => {
        if (token !== this.sessionToken) return;
        this.activePeerId = peerId;
        if (!this.videoTexture) {
          this.connectionLabel = 'HOST FOUND — SYNCING VIDEO...';
        } else {
          this.status = 'connected';
          this.connectionLabel = 'LAN P2P CONNECTED';
        }
        this.emitSnapshot();
        this.callbacks.onHostConnected?.(peerId);
      });

      room.onPeerLeave((peerId) => {
        if (token !== this.sessionToken) return;
        if (this.activePeerId === peerId) {
          this.activePeerId = null;
          this.teardownVideoStream();
          this.status = 'waiting';
          this.connectionLabel = `HOST LOST — WAITING (${this.pin})`;
          this.emitSnapshot();
          this.callbacks.onHostDisconnected?.();
        }
      });

      room.onPeerStream((stream, peerId) => {
        if (token !== this.sessionToken) return;
        this.activePeerId = peerId;
        this.attachIncomingStream(stream);
      });
    } catch (error) {
      if (token !== this.sessionToken) return;
      console.error('[RetroDock PC Link] Failed to join room:', error);
      this.status = 'error';
      this.connectionLabel = 'CONNECTION FAILED';
      this.errorMessage =
        error instanceof Error ? error.message : 'Unable to reach Nostr relays';
      this.emitSnapshot();
    }
  }

  /**
   * Sends a full analog/digital XInput telemetry packet (`pcPad`) to the
   * connected Windows host over WebRTC data channel.
   */
  sendPadPacket(packet: PcPadPacket): void {
    if (!this.sendPcPadAction || !this.activePeerId) return;
    try {
      void this.sendPcPadAction(packet, this.activePeerId);
    } catch {
      // Ignore transient data-channel backpressure
    }
  }

  /** Unmutes the hidden `<video>` element if browser autoplay required muted start. */
  unlockAudio(): void {
    if (!this.videoEl) return;
    if (this.audioBlockedMuted || this.videoEl.muted) {
      this.videoEl.muted = false;
      this.audioBlockedMuted = false;
      void this.videoEl.play().catch(() => {
        // Keep streaming silently if user gesture still pending
      });
    }
  }

  /**
   * Immediately closes the WebRTC stream, stops controller transmission,
   * disposes the `THREE.VideoTexture`, removes the hidden `<video>`, and resets
   * to standby.
   */
  disconnect(emitStandby = true): void {
    this.sessionToken++;

    // Send one final neutral packet so no sticks/buttons remain stuck on the PC
    if (this.sendPcPadAction && this.activePeerId) {
      try {
        void this.sendPcPadAction(createNeutralPcPadPacket(), this.activePeerId);
      } catch {
        // Ignore if channel already closed
      }
    }

    this.sendPcPadAction = null;
    this.activePeerId = null;

    const prevRoom = this.room;
    this.room = null;
    if (prevRoom) {
      try {
        void prevRoom.leave();
      } catch {
        // Safe cleanup
      }
    }

    this.teardownVideoStream();

    this.status = 'standby';
    this.connectionLabel = 'STANDBY';
    this.errorMessage = null;
    if (emitStandby) {
      this.emitSnapshot();
    }
  }

  dispose(): void {
    this.disconnect(false);
  }

  // ---------------------------------------------------------------------------
  // Internal Stream & Telemetry Helpers
  // ---------------------------------------------------------------------------

  private async loadTrystero(): Promise<TrysteroNostrModule> {
    if (this.trysteroMod) return this.trysteroMod;
    const mod = (await import(
      /* @vite-ignore */ TRYSTERO_NOSTR_CDN
    )) as unknown as TrysteroNostrModule;
    this.trysteroMod = mod;
    return mod;
  }

  private attachIncomingStream(stream: MediaStream): void {
    this.teardownVideoStream(/* notifyNull= */ false);

    const routeViaAudioBus =
      Boolean(this.callbacks.onAudioStream) && stream.getAudioTracks().length > 0;

    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    // Keep <video> muted when routing audio through MasterAudioBus to prevent double playback
    video.muted = routeViaAudioBus;
    video.setAttribute('autoplay', '');
    video.setAttribute('playsinline', '');
    video.style.position = 'fixed';
    video.style.width = '1px';
    video.style.height = '1px';
    video.style.opacity = '0';
    video.style.pointerEvents = 'none';
    video.style.left = '-9999px';
    video.style.top = '-9999px';
    video.srcObject = stream;
    document.body.appendChild(video);

    if (routeViaAudioBus) {
      this.callbacks.onAudioStream?.(stream);
    }

    const updateDims = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        this.resolutionWidth = video.videoWidth;
        this.resolutionHeight = video.videoHeight;
        this.emitSnapshot();
      }
    };
    video.addEventListener('loadedmetadata', updateDims);
    video.addEventListener('resize', updateDims);

    // Ensure playback with graceful autoplay-blocked recovery
    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        video.muted = true;
        if (!routeViaAudioBus) {
          this.audioBlockedMuted = true;
        }
        void video.play().catch(() => {
          // Will resume once user interacts
        });
      });
    }

    const texture = new THREE.VideoTexture(video);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = false;

    this.videoEl = video;
    this.videoTexture = texture;
    this.status = 'connected';
    this.connectionLabel = 'LAN P2P CONNECTED';
    this.errorMessage = null;

    this.startStatsSampling(video);
    this.callbacks.onVideoTexture(texture);
    this.emitSnapshot();
  }

  private startStatsSampling(video: HTMLVideoElement): void {
    this.stopStatsSampling();
    this.vfcFrameCount = 0;
    this.lastQualityFrames =
      typeof video.getVideoPlaybackQuality === 'function'
        ? video.getVideoPlaybackQuality().totalVideoFrames
        : 0;
    this.lastStatsSampleMs = performance.now();

    if (typeof video.requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        if (this.videoEl !== video) return;
        this.vfcFrameCount++;
        this.vfcHandle = video.requestVideoFrameCallback(onFrame);
      };
      this.vfcHandle = video.requestVideoFrameCallback(onFrame);
    }

    this.statsTimer = window.setInterval(() => {
      if (this.videoEl !== video) return;
      const now = performance.now();
      const elapsedSec = Math.max(0.25, (now - this.lastStatsSampleMs) / 1000);
      this.lastStatsSampleMs = now;

      let measuredFps = 0;
      if (this.vfcHandle !== null) {
        measuredFps = Math.round(this.vfcFrameCount / elapsedSec);
        this.vfcFrameCount = 0;
      } else if (typeof video.getVideoPlaybackQuality === 'function') {
        const total = video.getVideoPlaybackQuality().totalVideoFrames;
        const delta = Math.max(0, total - this.lastQualityFrames);
        this.lastQualityFrames = total;
        measuredFps = Math.round(delta / elapsedSec);
      }

      if (video.videoWidth > 0 && video.videoHeight > 0) {
        this.resolutionWidth = video.videoWidth;
        this.resolutionHeight = video.videoHeight;
      }
      this.fps = measuredFps;
      this.emitSnapshot();
    }, 1000);
  }

  private stopStatsSampling(): void {
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    if (
      this.vfcHandle !== null &&
      this.videoEl &&
      typeof this.videoEl.cancelVideoFrameCallback === 'function'
    ) {
      try {
        this.videoEl.cancelVideoFrameCallback(this.vfcHandle);
      } catch {
        // Safe cleanup
      }
    }
    this.vfcHandle = null;
    this.vfcFrameCount = 0;
  }

  private teardownVideoStream(notifyNull = true): void {
    this.stopStatsSampling();

    const hadTexture = this.videoTexture !== null;
    if (this.videoTexture) {
      this.videoTexture.dispose();
      this.videoTexture = null;
    }

    if (this.videoEl) {
      try {
        this.videoEl.pause();
        this.videoEl.srcObject = null;
        this.videoEl.remove();
      } catch {
        // Safe cleanup
      }
      this.videoEl = null;
    }

    this.audioBlockedMuted = false;
    this.resolutionWidth = 0;
    this.resolutionHeight = 0;
    this.fps = 0;
    this.callbacks.onAudioStream?.(null);

    if (notifyNull && hadTexture) {
      this.callbacks.onVideoTexture(null);
    }
  }

  private emitSnapshot(): void {
    this.callbacks.onSnapshotChanged(this.getSnapshot());
  }
}
