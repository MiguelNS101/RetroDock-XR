export type PcLinkStatus =
  | 'standby'
  | 'connecting'
  | 'waiting'
  | 'connected'
  | 'error';

/** Full standard XInput digital button map sent to the Windows companion host. */
export interface PcPadButtons {
  a: boolean;
  b: boolean;
  x: boolean;
  y: boolean;
  lb: boolean;
  rb: boolean;
  back: boolean;
  start: boolean;
  l3: boolean;
  r3: boolean;
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
}

/**
 * Full analog + digital gamepad telemetry packet sent over WebRTC (`pcPad`)
 * to the Windows companion host.
 */
export interface PcPadPacket {
  /** [leftX, leftY, rightX, rightY] in [-1, 1] with 0.08 deadzone applied. */
  axes: [number, number, number, number];
  /** [leftTrigger, rightTrigger] in [0, 1]. */
  triggers: [number, number];
  buttons: PcPadButtons;
}

/** Live UI telemetry snapshot for the floating PC Link Control Panel & Stats HUD. */
export interface PcLinkSnapshot {
  status: PcLinkStatus;
  pin: string;
  peerId: string | null;
  resolutionWidth: number;
  resolutionHeight: number;
  fps: number;
  connectionLabel: string;
  hasStream: boolean;
  errorMessage: string | null;
}

const LAST_PIN_STORAGE_KEY = 'retrodock_pclink_last_pin_v1';

export function loadLastPcLinkPin(): string {
  if (typeof window === 'undefined' || !window.localStorage) return '';
  try {
    const raw = window.localStorage.getItem(LAST_PIN_STORAGE_KEY) ?? '';
    return raw.replace(/\D/g, '').slice(0, 4);
  } catch {
    return '';
  }
}

export function saveLastPcLinkPin(pin: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const clean = pin.replace(/\D/g, '').slice(0, 4);
  if (clean.length !== 4) return;
  try {
    window.localStorage.setItem(LAST_PIN_STORAGE_KEY, clean);
  } catch {
    // Ignore storage quota / private mode restrictions
  }
}

export function createNeutralPcPadPacket(): PcPadPacket {
  return {
    axes: [0, 0, 0, 0],
    triggers: [0, 0],
    buttons: {
      a: false,
      b: false,
      x: false,
      y: false,
      lb: false,
      rb: false,
      back: false,
      start: false,
      l3: false,
      r3: false,
      up: false,
      down: false,
      left: false,
      right: false,
    },
  };
}
