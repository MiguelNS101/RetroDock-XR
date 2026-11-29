import type { RetroButton } from '../input/InputTypes.ts';

export type NetplayRole = 'idle' | 'host' | 'guest';

export type NetplayConnectionStatus =
  | 'offline'
  | 'connecting'
  | 'waiting'
  | 'connected'
  | 'error';

export type ExpansionLedState = 'off' | 'searching' | 'connected';

export interface RemoteInputPayload {
  button: RetroButton;
  pressed: boolean;
}

export interface CompactTransform {
  p: [number, number, number];
  q: [number, number, number, number];
}

/**
 * Desk-relative tracking pose transmitted at ~30Hz between peers.
 * All positions and orientations are expressed in ConsoleDesk local space so
 * two Quest 3 users in different physical rooms sit side-by-side at the same desk.
 */
export interface RemotePosePayload {
  head: CompactTransform;
  leftHand: CompactTransform | null;
  rightHand: CompactTransform | null;
  role: 'host' | 'guest';
}

export interface PingPayload {
  t: number;
  reply?: boolean;
}

export interface NetplaySnapshot {
  role: NetplayRole;
  status: NetplayConnectionStatus;
  roomCode: string;
  peerId: string | null;
  pingMs: number | null;
  micMuted: boolean;
  micAvailable: boolean;
  hasRemoteVideo: boolean;
  hasRemoteVoice: boolean;
  errorMessage: string | null;
}
