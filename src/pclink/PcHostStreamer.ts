import type { PcPadPacket } from './PcLinkTypes.ts';

const TRYSTERO_NOSTR_CDN = 'https://esm.sh/trystero/nostr';
const PCLINK_APP_ID = 'quest-pclink-stream-v1';
const LOCAL_XBOX_BRIDGE_WS = 'ws://127.0.0.1:8765';
const BRIDGE_RECONNECT_MS = 3500;

type ActionSender<T> = (
  data: T,
  targetPeers?: string | string[] | null,
) => Promise<void[]>;
type ActionReceiver<T> = (callback: (data: T, peerId: string) => void) => void;

interface TrysteroHostRoom {
  makeAction<T>(namespace: string): [ActionSender<T>, ActionReceiver<T>];
  addStream(stream: MediaStream, targetPeers?: string | string[] | null): void;
  removeStream?(
    stream: MediaStream,
    targetPeers?: string | string[] | null,
  ): void;
  onPeerJoin(cb: (peerId: string) => void): void;
  onPeerLeave(cb: (peerId: string) => void): void;
  leave(): Promise<void> | void;
}

interface TrysteroNostrModule {
  joinRoom: (
    config: { appId: string; relayUrls?: string[] },
    roomId: string,
  ) => TrysteroHostRoom;
}

export type PcHostStreamStatus = 'idle' | 'starting' | 'waiting' | 'connected' | 'error';

export interface PcHostStreamerSnapshot {
  pin: string;
  streamStatus: PcHostStreamStatus;
  peerCount: number;
  bridgeConnected: boolean;
  hasAudioTrack: boolean;
  errorMessage: string | null;
  lastPadActiveAt: number;
}

export interface PcHostStreamerCallbacks {
  onSnapshot: (snapshot: PcHostStreamerSnapshot) => void;
  onLocalStream: (stream: MediaStream | null) => void;
}

function generateFourDigitPin(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

/**
 * Built-in browser-native 60fps WebRTC PC Host Streamer & Local Xbox Controller
 * Bridge forwarder (`ws://127.0.0.1:8765`) for the 2D Desktop Landing Page.
 *
 * - Captures the user's screen/game + system audio via `getDisplayMedia` at 60fps.
 * - Publishes to Trystero room `quest-pclink-${pin}` (matching `PcLinkManager`).
 * - Forwards incoming Quest 3 `pcPad` inputs straight to the local Windows Xbox
 *   360 bridge WebSocket when active.
 */
export class PcHostStreamer {
  private readonly callbacks: PcHostStreamerCallbacks;
  private trysteroMod: TrysteroNostrModule | null = null;
  private room: TrysteroHostRoom | null = null;
  private stream: MediaStream | null = null;
  private readonly peers = new Set<string>();

  private pin = generateFourDigitPin();
  private streamStatus: PcHostStreamStatus = 'idle';
  private hasAudioTrack = false;
  private errorMessage: string | null = null;
  private lastPadActiveAt = 0;

  // Local Windows Xbox 360 WebSocket bridge (ws://127.0.0.1:8765)
  private bridgeWs: WebSocket | null = null;
  private bridgeConnected = false;
  private bridgePollingEnabled = false;
  private bridgeReconnectTimer: number | null = null;

  constructor(callbacks: PcHostStreamerCallbacks) {
    this.callbacks = callbacks;
  }

  getPin(): string {
    return this.pin;
  }

  isStreaming(): boolean {
    return this.stream !== null || this.streamStatus === 'starting';
  }

  regeneratePin(): string {
    if (this.isStreaming()) return this.pin;
    this.pin = generateFourDigitPin();
    this.errorMessage = null;
    this.emitSnapshot();
    return this.pin;
  }

  getSnapshot(): PcHostStreamerSnapshot {
    return {
      pin: this.pin,
      streamStatus: this.streamStatus,
      peerCount: this.peers.size,
      bridgeConnected: this.bridgeConnected,
      hasAudioTrack: this.hasAudioTrack,
      errorMessage: this.errorMessage,
      lastPadActiveAt: this.lastPadActiveAt,
    };
  }

  /**
   * Starts probing `ws://127.0.0.1:8765` while the 2D desktop host card is open.
   */
  setBridgePollingEnabled(enabled: boolean): void {
    this.bridgePollingEnabled = enabled;
    if (enabled) {
      this.connectBridgeIfNeeded();
    } else {
      this.clearBridgeTimer();
      if (!this.isStreaming()) {
        this.closeBridgeSocket();
      }
    }
  }

  async startStream(): Promise<void> {
    if (this.isStreaming()) return;

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getDisplayMedia !== 'function'
    ) {
      this.streamStatus = 'error';
      this.errorMessage =
        'Screen capture is unavailable in this browser. Open on a desktop PC.';
      this.emitSnapshot();
      return;
    }

    this.streamStatus = 'starting';
    this.errorMessage = null;
    this.emitSnapshot();

    try {
      const mediaStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 60, max: 60 },
        },
        audio: true,
      });

      this.stream = mediaStream;
      this.hasAudioTrack = mediaStream.getAudioTracks().length > 0;
      this.callbacks.onLocalStream(mediaStream);

      // Automatically stop streaming if user clicks the OS/browser "Stop sharing" bar
      for (const track of mediaStream.getVideoTracks()) {
        track.onended = () => {
          this.stopStream();
        };
      }

      // Ensure local Xbox Controller Bridge connection is active
      this.connectBridgeIfNeeded();

      const trystero = await this.loadTrystero();
      if (!this.stream) return; // stopped while loading module

      const roomId = `quest-pclink-${this.pin}`;
      const room = trystero.joinRoom({ appId: PCLINK_APP_ID }, roomId);
      this.room = room;
      this.peers.clear();

      room.addStream(mediaStream);

      room.onPeerJoin((peerId) => {
        this.peers.add(peerId);
        if (this.stream && this.room === room) {
          room.addStream(this.stream, peerId);
        }
        this.streamStatus = 'connected';
        this.sendBridgeStatus('connected');
        this.emitSnapshot();
      });

      room.onPeerLeave((peerId) => {
        this.peers.delete(peerId);
        if (this.peers.size === 0 && this.stream) {
          this.streamStatus = 'waiting';
          this.sendBridgeStatus('streaming');
          this.emitSnapshot();
        }
      });

      const [, onPcPad] = room.makeAction<PcPadPacket>('pcPad');
      onPcPad((packet) => {
        this.lastPadActiveAt = performance.now();
        if (this.bridgeWs && this.bridgeWs.readyState === WebSocket.OPEN) {
          try {
            this.bridgeWs.send(JSON.stringify(packet));
          } catch {
            // Non-fatal: bridge socket may be closing
          }
        }
      });

      this.streamStatus = this.peers.size > 0 ? 'connected' : 'waiting';
      this.sendBridgeStatus(this.peers.size > 0 ? 'connected' : 'streaming');
      this.emitSnapshot();
    } catch (error) {
      const domName =
        error && typeof error === 'object' && 'name' in error
          ? String((error as { name?: unknown }).name)
          : '';
      this.stopStream(/* clearError= */ false);
      if (domName === 'NotAllowedError' || domName === 'AbortError') {
        this.streamStatus = 'idle';
        this.errorMessage = null;
      } else {
        this.streamStatus = 'error';
        this.errorMessage =
          error instanceof Error ? error.message : 'Failed to start capture.';
      }
      this.emitSnapshot();
    }
  }

  stopStream(clearError = true): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.onended = null;
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
      this.stream = null;
    }

    if (this.room) {
      try {
        void this.room.leave();
      } catch {
        // Ignore room leave errors
      }
      this.room = null;
    }

    this.peers.clear();
    this.hasAudioTrack = false;
    this.streamStatus = 'idle';
    if (clearError) {
      this.errorMessage = null;
    }

    this.sendBridgeStatus('idle');
    this.callbacks.onLocalStream(null);
    this.emitSnapshot();
  }

  dispose(): void {
    this.bridgePollingEnabled = false;
    this.clearBridgeTimer();
    this.stopStream();
    this.closeBridgeSocket();
  }

  private async loadTrystero(): Promise<TrysteroNostrModule> {
    if (this.trysteroMod) return this.trysteroMod;
    const mod = (await import(
      /* @vite-ignore */ TRYSTERO_NOSTR_CDN
    )) as unknown as TrysteroNostrModule;
    this.trysteroMod = mod;
    return mod;
  }

  private connectBridgeIfNeeded(): void {
    if (typeof WebSocket === 'undefined') return;
    if (
      this.bridgeWs &&
      (this.bridgeWs.readyState === WebSocket.OPEN ||
        this.bridgeWs.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.clearBridgeTimer();

    try {
      const ws = new WebSocket(LOCAL_XBOX_BRIDGE_WS);
      this.bridgeWs = ws;

      ws.onopen = () => {
        if (this.bridgeWs !== ws) return;
        this.bridgeConnected = true;
        if (this.stream) {
          this.sendBridgeStatus(this.peers.size > 0 ? 'connected' : 'streaming');
        }
        this.emitSnapshot();
      };

      ws.onclose = () => {
        if (this.bridgeWs !== ws) return;
        this.bridgeWs = null;
        const wasConnected = this.bridgeConnected;
        this.bridgeConnected = false;
        if (wasConnected) {
          this.emitSnapshot();
        }
        this.scheduleBridgeReconnect();
      };

      ws.onerror = () => {
        // Silently degrade to Video-Only Mode when local bridge is not running
        if (this.bridgeWs !== ws) return;
        try {
          ws.close();
        } catch {
          // Ignore close error
        }
      };
    } catch {
      this.bridgeConnected = false;
      this.scheduleBridgeReconnect();
    }
  }

  private scheduleBridgeReconnect(): void {
    if (!this.bridgePollingEnabled && !this.isStreaming()) return;
    this.clearBridgeTimer();
    this.bridgeReconnectTimer = window.setTimeout(() => {
      this.bridgeReconnectTimer = null;
      if (this.bridgePollingEnabled || this.isStreaming()) {
        this.connectBridgeIfNeeded();
      }
    }, BRIDGE_RECONNECT_MS);
  }

  private clearBridgeTimer(): void {
    if (this.bridgeReconnectTimer !== null) {
      window.clearTimeout(this.bridgeReconnectTimer);
      this.bridgeReconnectTimer = null;
    }
  }

  private closeBridgeSocket(): void {
    if (this.bridgeWs) {
      const ws = this.bridgeWs;
      this.bridgeWs = null;
      ws.onopen = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    }
    this.bridgeConnected = false;
  }

  private sendBridgeStatus(state: 'idle' | 'streaming' | 'connected'): void {
    if (this.bridgeWs && this.bridgeWs.readyState === WebSocket.OPEN) {
      try {
        this.bridgeWs.send(JSON.stringify({ type: 'status', state }));
      } catch {
        // Non-fatal
      }
    }
  }

  private emitSnapshot(): void {
    this.callbacks.onSnapshot(this.getSnapshot());
  }
}
