import * as THREE from 'three';
import type { RetroButton } from '../input/InputTypes.ts';
import type {
  ExpansionLedState,
  NetplayConnectionStatus,
  NetplayRole,
  NetplaySnapshot,
  PingPayload,
  RemoteInputPayload,
  RemotePosePayload,
} from './NetplayTypes.ts';

const TRYSTERO_NOSTR_CDN = 'https://esm.sh/trystero/nostr';
const TRYSTERO_APP_ID = 'retrodock-xr-couch-coop-v1';

type ActionSender<T> = (data: T, targetPeers?: string | string[] | null) => Promise<void[]>;
type ActionReceiver<T> = (callback: (data: T, peerId: string) => void) => void;

interface TrysteroRoom {
  makeAction<T>(namespace: string): [ActionSender<T>, ActionReceiver<T>];
  onPeerJoin(cb: (peerId: string) => void): void;
  onPeerLeave(cb: (peerId: string) => void): void;
  onPeerStream(
    cb: (stream: MediaStream, peerId: string, metadata?: unknown) => void,
  ): void;
  addStream(
    stream: MediaStream,
    targetPeers?: string | string[] | null,
    metadata?: unknown,
  ): Promise<void[]> | void;
  removeStream(
    stream: MediaStream,
    targetPeers?: string | string[] | null,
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

export interface NetplayManagerCallbacks {
  onSnapshotChanged: (snapshot: NetplaySnapshot) => void;
  onPeerConnected: (role: NetplayRole, peerId: string) => void;
  onPeerDisconnected: (role: NetplayRole) => void;
  onRemoteP2Input: (button: RetroButton, pressed: boolean) => void;
  onRemotePose: (pose: RemotePosePayload) => void;
  onRemoteGameTexture: (texture: THREE.VideoTexture | null) => void;
  onRemoteGameAudioStream?: (stream: MediaStream | null) => void;
  onRemoteVoiceStream: (stream: MediaStream | null) => void;
  getHostGameStream: () => MediaStream | null;
}

/**
 * Serverless WebRTC P2P multiplayer engine powered by Trystero over public
 * Nostr relays (zero backend server or API keys required).
 *
 * Handles:
 *  - Host Mode: generates 4-digit room code, streams 60fps RetroArch canvas +
 *    WebAudio via `room.addStream`, receives `p2Input` actions -> Player 2 keys.
 *  - Guest Mode: joins `quest-retro-${code}`, receives incoming video/audio stream
 *    into a `THREE.VideoTexture` for the local CRT screen, forwards local P1 inputs
 *    over `p2Input`.
 *  - Bidirectional ~30Hz desk-relative `xrPose` streaming & opt-in spatial mic voice.
 */
export class NetplayManager {
  private readonly callbacks: NetplayManagerCallbacks;
  private trysteroMod: TrysteroNostrModule | null = null;
  private room: TrysteroRoom | null = null;

  private sendInputAction: ActionSender<RemoteInputPayload> | null = null;
  private sendPoseAction: ActionSender<RemotePosePayload> | null = null;
  private sendPingAction: ActionSender<PingPayload> | null = null;

  private role: NetplayRole = 'idle';
  private status: NetplayConnectionStatus = 'offline';
  private roomCode = '';
  private activePeerId: string | null = null;
  private pingMs: number | null = null;
  private errorMessage: string | null = null;

  // Host outbound game MediaStream
  private hostGameStream: MediaStream | null = null;

  // Guest inbound video element + Three.js VideoTexture
  private remoteVideoEl: HTMLVideoElement | null = null;
  private remoteVideoTexture: THREE.VideoTexture | null = null;

  // Optional opt-in spatial voice chat streams
  private localMicStream: MediaStream | null = null;
  private micMuted = true;
  private remoteVoiceStream: MediaStream | null = null;

  // Ping heartbeat timer
  private pingTimer: number | null = null;
  private sessionToken = 0;

  constructor(callbacks: NetplayManagerCallbacks) {
    this.callbacks = callbacks;
  }

  getSnapshot(): NetplaySnapshot {
    return {
      role: this.role,
      status: this.status,
      roomCode: this.roomCode,
      peerId: this.activePeerId,
      pingMs: this.pingMs,
      micMuted: this.micMuted,
      micAvailable:
        typeof navigator !== 'undefined' &&
        Boolean(navigator.mediaDevices?.getUserMedia),
      hasRemoteVideo: this.remoteVideoTexture !== null,
      hasRemoteVoice: this.remoteVoiceStream !== null,
      errorMessage: this.errorMessage,
    };
  }

  getRole(): NetplayRole {
    return this.role;
  }

  isPeerConnected(): boolean {
    return this.status === 'connected' && this.activePeerId !== null;
  }

  getExpansionLedState(): ExpansionLedState {
    if (this.status === 'connected' && this.activePeerId) return 'connected';
    if (this.status === 'connecting' || this.status === 'waiting') {
      return 'searching';
    }
    return 'off';
  }

  /** Generates a crisp 4-digit numeric room code (1000..9999). */
  static generateRoomCode(): string {
    return String(Math.floor(1000 + Math.random() * 9000));
  }

  private async loadTrystero(): Promise<TrysteroNostrModule> {
    if (this.trysteroMod) return this.trysteroMod;
    const mod = (await import(
      /* @vite-ignore */ TRYSTERO_NOSTR_CDN
    )) as unknown as TrysteroNostrModule;
    if (!mod || typeof mod.joinRoom !== 'function') {
      throw new Error('Failed to load Trystero Nostr P2P module.');
    }
    this.trysteroMod = mod;
    return mod;
  }

  async hostRoom(customCode?: string): Promise<string> {
    const code = customCode && /^\d{4}$/.test(customCode)
      ? customCode
      : NetplayManager.generateRoomCode();
    await this.connectInternal('host', code);
    return code;
  }

  async joinGuestRoom(code: string): Promise<void> {
    const cleaned = code.replace(/\D/g, '').slice(0, 4);
    if (cleaned.length !== 4) {
      this.errorMessage = 'Enter a 4-digit room code.';
      this.emitSnapshot();
      return;
    }
    await this.connectInternal('guest', cleaned);
  }

  private async connectInternal(role: 'host' | 'guest', code: string): Promise<void> {
    await this.disconnect(/* silent= */ true);
    const token = ++this.sessionToken;

    this.role = role;
    this.roomCode = code;
    this.status = 'connecting';
    this.activePeerId = null;
    this.pingMs = null;
    this.errorMessage = null;
    this.emitSnapshot();

    try {
      const { joinRoom } = await this.loadTrystero();
      if (token !== this.sessionToken) return;

      const roomId = `quest-retro-${code}`;
      const room = joinRoom({ appId: TRYSTERO_APP_ID }, roomId);
      this.room = room;

      // Setup typed Trystero data channels
      const [sendInput, getInput] = room.makeAction<RemoteInputPayload>('p2Input');
      const [sendPose, getPose] = room.makeAction<RemotePosePayload>('xrPose');
      const [sendPing, getPing] = room.makeAction<PingPayload>('ping');

      this.sendInputAction = sendInput;
      this.sendPoseAction = sendPose;
      this.sendPingAction = sendPing;

      getInput((payload, peerId) => {
        if (this.role === 'host' && peerId === this.activePeerId) {
          this.callbacks.onRemoteP2Input(payload.button, Boolean(payload.pressed));
        }
      });

      getPose((payload, peerId) => {
        if (peerId === this.activePeerId) {
          this.callbacks.onRemotePose(payload);
        }
      });

      getPing((payload, peerId) => {
        if (payload.reply) {
          const rtt = Math.max(1, Math.round(performance.now() - payload.t));
          this.pingMs = rtt;
          this.emitSnapshot();
        } else {
          void this.sendPingAction?.({ t: payload.t, reply: true }, peerId);
        }
      });

      room.onPeerJoin((peerId) => {
        if (token !== this.sessionToken) return;
        // Support 1-on-1 Couch Co-Op (accept first peer or replace departed peer)
        if (this.activePeerId && this.activePeerId !== peerId) return;

        this.activePeerId = peerId;
        this.status = 'connected';
        this.errorMessage = null;

        // Host immediately streams the active game canvas + audio to the Guest
        if (this.role === 'host') {
          this.publishHostGameStream(peerId);
        }

        // If local microphone is already unmuted, attach voice stream to the new peer
        if (this.localMicStream && !this.micMuted) {
          try {
            void room.addStream(this.localMicStream, peerId, { kind: 'voice' });
          } catch (err) {
            console.warn('[Netplay] Failed to share mic stream on peer join:', err);
          }
        }

        this.startPingLoop();
        this.callbacks.onPeerConnected(this.role, peerId);
        this.emitSnapshot();
      });

      room.onPeerLeave((peerId) => {
        if (token !== this.sessionToken) return;
        if (this.activePeerId !== peerId) return;

        this.activePeerId = null;
        this.pingMs = null;
        this.status = 'waiting';
        this.stopPingLoop();
        this.clearRemoteVideo();
        this.clearRemoteVoice();
        this.callbacks.onPeerDisconnected(this.role);
        this.emitSnapshot();
      });

      room.onPeerStream((stream, peerId, metadata) => {
        if (token !== this.sessionToken) return;
        if (this.activePeerId && peerId !== this.activePeerId) return;

        const metaKind =
          metadata && typeof metadata === 'object' && 'kind' in metadata
            ? (metadata as { kind?: string }).kind
            : undefined;
        const hasVideo = stream.getVideoTracks().length > 0;

        if (this.role === 'guest' && (metaKind === 'game' || hasVideo)) {
          this.attachRemoteGameStream(stream);
        } else if (metaKind === 'voice' || (!hasVideo && stream.getAudioTracks().length > 0)) {
          this.remoteVoiceStream = stream;
          this.callbacks.onRemoteVoiceStream(stream);
          this.emitSnapshot();
        }
      });

      this.status = 'waiting';
      this.emitSnapshot();
    } catch (error) {
      if (token !== this.sessionToken) return;
      console.error('[Netplay] Connection failed:', error);
      this.status = 'error';
      this.errorMessage =
        error instanceof Error ? error.message : 'Unable to reach Nostr relays';
      this.emitSnapshot();
    }
  }

  /**
   * Called by ConsoleStation whenever the Host boots a new ROM, stops emulation,
   * or changes active display source so the Guest always sees the live feed.
   */
  refreshHostGameStream(): void {
    if (this.role !== 'host' || !this.room || !this.activePeerId) return;
    this.publishHostGameStream(this.activePeerId);
  }

  private publishHostGameStream(peerId: string): void {
    if (!this.room) return;

    if (this.hostGameStream) {
      try {
        this.room.removeStream(this.hostGameStream, peerId);
      } catch {
        // Safe cleanup
      }
      this.stopStreamTracks(this.hostGameStream);
      this.hostGameStream = null;
    }

    const freshStream = this.callbacks.getHostGameStream();
    if (!freshStream) return;

    this.hostGameStream = freshStream;
    try {
      void this.room.addStream(freshStream, peerId, { kind: 'game' });
    } catch (err) {
      console.warn('[Netplay] addStream(game) warning:', err);
    }
  }

  private attachRemoteGameStream(stream: MediaStream): void {
    this.clearRemoteVideo();

    const routeViaAudioBus =
      Boolean(this.callbacks.onRemoteGameAudioStream) &&
      stream.getAudioTracks().length > 0;

    const video = document.createElement('video');
    video.setAttribute('aria-hidden', 'true');
    video.playsInline = true;
    video.autoplay = true;
    video.muted = routeViaAudioBus;
    video.srcObject = stream;
    video.style.position = 'fixed';
    video.style.left = '-9999px';
    video.style.top = '-9999px';
    video.style.width = '4px';
    video.style.height = '4px';
    video.style.opacity = '0.001';
    video.style.pointerEvents = 'none';
    document.body.appendChild(video);

    if (routeViaAudioBus) {
      this.callbacks.onRemoteGameAudioStream?.(stream);
    }

    const playPromise = video.play();
    if (playPromise) {
      playPromise.catch(() => {
        // Fallback if browser autoplay requires muted start before user gesture unlocks audio
        video.muted = true;
        void video.play().catch(() => {});
      });
    }

    const texture = new THREE.VideoTexture(video);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;

    this.remoteVideoEl = video;
    this.remoteVideoTexture = texture;
    this.callbacks.onRemoteGameTexture(texture);
    this.emitSnapshot();
  }

  /** Ensures guest remote video audio is unmuted once the user interacts. */
  unlockRemoteMediaAudio(): void {
    if (
      this.remoteVideoEl &&
      this.remoteVideoEl.muted &&
      !this.callbacks.onRemoteGameAudioStream
    ) {
      this.remoteVideoEl.muted = false;
      void this.remoteVideoEl.play().catch(() => {});
    }
  }

  sendGuestInput(button: RetroButton, pressed: boolean): void {
    if (
      this.role !== 'guest' ||
      !this.activePeerId ||
      !this.sendInputAction
    ) {
      return;
    }
    void this.sendInputAction({ button, pressed }, this.activePeerId);
  }

  sendLocalPose(pose: RemotePosePayload): void {
    if (!this.activePeerId || !this.sendPoseAction) return;
    void this.sendPoseAction(pose, this.activePeerId);
  }

  /** Optional opt-in spatial voice chat toggle (requests mic only when unmuting). */
  async toggleMic(): Promise<boolean> {
    if (!this.micMuted) {
      this.muteMic();
      return true;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      this.errorMessage = 'Microphone unavailable in this browser.';
      this.emitSnapshot();
      return false;
    }

    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      this.localMicStream = micStream;
      this.micMuted = false;
      this.errorMessage = null;

      if (this.room && this.activePeerId) {
        try {
          void this.room.addStream(micStream, this.activePeerId, {
            kind: 'voice',
          });
        } catch (err) {
          console.warn('[Netplay] addStream(voice) warning:', err);
        }
      }

      this.emitSnapshot();
      return true;
    } catch (error) {
      console.warn('[Netplay] Mic permission denied or unavailable:', error);
      this.micMuted = true;
      this.errorMessage = 'Mic permission denied.';
      this.emitSnapshot();
      return false;
    }
  }

  muteMic(): void {
    if (this.localMicStream) {
      if (this.room) {
        try {
          this.room.removeStream(this.localMicStream);
        } catch {
          // Ignore
        }
      }
      this.stopStreamTracks(this.localMicStream);
      this.localMicStream = null;
    }
    this.micMuted = true;
    this.emitSnapshot();
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    const sendOnce = () => {
      if (this.activePeerId && this.sendPingAction) {
        void this.sendPingAction({ t: performance.now() }, this.activePeerId);
      }
    };
    sendOnce();
    this.pingTimer = window.setInterval(sendOnce, 1500);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearRemoteVideo(): void {
    if (this.remoteVideoTexture) {
      this.remoteVideoTexture.dispose();
      this.remoteVideoTexture = null;
    }
    if (this.remoteVideoEl) {
      this.remoteVideoEl.pause();
      this.remoteVideoEl.srcObject = null;
      this.remoteVideoEl.remove();
      this.remoteVideoEl = null;
    }
    this.callbacks.onRemoteGameAudioStream?.(null);
    this.callbacks.onRemoteGameTexture(null);
  }

  private clearRemoteVoice(): void {
    if (this.remoteVoiceStream) {
      this.remoteVoiceStream = null;
      this.callbacks.onRemoteVoiceStream(null);
    }
  }

  private stopStreamTracks(stream: MediaStream): void {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore
      }
    }
  }

  async disconnect(silent = false): Promise<void> {
    this.sessionToken++;
    this.stopPingLoop();

    const prevRole = this.role;
    const hadPeer = this.activePeerId !== null;

    if (this.hostGameStream) {
      if (this.room) {
        try {
          this.room.removeStream(this.hostGameStream);
        } catch {
          // Ignore
        }
      }
      this.stopStreamTracks(this.hostGameStream);
      this.hostGameStream = null;
    }

    if (this.localMicStream) {
      if (this.room) {
        try {
          this.room.removeStream(this.localMicStream);
        } catch {
          // Ignore
        }
      }
      this.stopStreamTracks(this.localMicStream);
      this.localMicStream = null;
    }
    this.micMuted = true;

    this.clearRemoteVideo();
    this.clearRemoteVoice();

    if (this.room) {
      const oldRoom = this.room;
      this.room = null;
      try {
        await oldRoom.leave();
      } catch {
        // Ignore
      }
    }

    this.sendInputAction = null;
    this.sendPoseAction = null;
    this.sendPingAction = null;
    this.role = 'idle';
    this.status = 'offline';
    this.roomCode = '';
    this.activePeerId = null;
    this.pingMs = null;
    this.errorMessage = null;

    if (hadPeer && !silent) {
      this.callbacks.onPeerDisconnected(prevRole);
    }
    if (!silent) {
      this.emitSnapshot();
    }
  }

  private emitSnapshot(): void {
    this.callbacks.onSnapshotChanged(this.getSnapshot());
  }

  dispose(): void {
    void this.disconnect(/* silent= */ true);
  }
}
