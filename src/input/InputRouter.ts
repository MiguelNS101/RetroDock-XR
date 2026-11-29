import * as xb from 'xrblocks';
import {
  P1_RETROARCH_KEYS,
  P2_RETROARCH_KEYS,
  RETRO_BUTTONS,
  formatBindingLabel,
  loadButtonProfile,
  resetButtonProfile,
  saveButtonProfile,
  type BindingDescriptor,
  type ButtonMapping,
  type ConsoleProfileKey,
  type InputDeviceKind,
  type InputSourceMode,
  type KeyDef,
  type PlayerPort,
  type PortLedStatus,
  type RetroButton,
} from './InputTypes.ts';
import type { PcPadButtons, PcPadPacket } from '../pclink/PcLinkTypes.ts';

const STICK_THRESHOLD = 0.45;
const BIND_AXIS_THRESHOLD = 0.6;
const DUAL_GRIP_HOLD_SECONDS = 1.0;
const PC_PAD_DEADZONE = 0.08;
const PC_PAD_HEARTBEAT_SEC = 0.1; // 10Hz heartbeat for smooth analog steering/camera
const PC_PAD_ANALOG_EPS = 0.008;

export interface PortRuntimeState {
  port: PlayerPort;
  pluggedIn: boolean;
  sourceMode: InputSourceMode;
  ledStatus: PortLedStatus;
  detectedDeviceName: string;
  connected: boolean;
  activeButtons: Record<RetroButton, boolean>;
}

export interface InputRouterCallbacks {
  onBindCaptured?: (
    player: PlayerPort,
    button: RetroButton,
    binding: BindingDescriptor,
  ) => void;
  onDualGripTogglePlayLock?: () => void;
  onStateChanged?: () => void;
}

interface RawPollSnapshot {
  btGamepads: Gamepad[];
  xrLeftGamepad: Gamepad | null;
  xrRightGamepad: Gamepad | null;
  xrHandsTracked: boolean;
}

function createEmptyButtonState(): Record<RetroButton, boolean> {
  return {
    UP: false,
    DOWN: false,
    LEFT: false,
    RIGHT: false,
    A: false,
    B: false,
    X: false,
    Y: false,
    L: false,
    R: false,
    START: false,
    SELECT: false,
  };
}

/**
 * Unified Input Engine polled every XR animation frame.
 * Simultaneously reads:
 *  1. Standard Bluetooth Gamepads (`navigator.getGamepads()`)
 *  2. WebXR Quest Touch Controllers (`xrSession.inputSources` L+R unified)
 *  3. Diegetic Hand-Tracking Virtual Pad buttons
 *
 * Injects deterministic SDL2-compatible `KeyboardEvent`s (`key`, `code`, `keyCode`)
 * onto both `window` and `nostalgist.getCanvas()` for Player 1 & Player 2, supports
 * click-to-bind remapping persisted per console core in `localStorage`, and detects
 * holding both Quest Touch Grips for 1s to toggle `PLAY LOCK`.
 */
export class InputRouter {
  private readonly callbacks: InputRouterCallbacks;
  private activeCore: ConsoleProfileKey = 'default';

  private readonly portPlugged: Record<PlayerPort, boolean> = {
    1: true, // Player 1 starts plugged into PORT 1 by default so controls work immediately
    2: false,
  };
  private readonly portSourceMode: Record<PlayerPort, InputSourceMode> = {
    1: 'bluetooth',
    2: 'bluetooth',
  };

  private readonly mappings: Record<PlayerPort, ButtonMapping>;
  private readonly liveState: Record<PlayerPort, Record<RetroButton, boolean>> = {
    1: createEmptyButtonState(),
    2: createEmptyButtonState(),
  };
  private readonly injectedKeys: Record<PlayerPort, Record<RetroButton, boolean>> = {
    1: createEmptyButtonState(),
    2: createEmptyButtonState(),
  };

  // Virtual Hand-Tracking Gamepad live states (drives Player 1)
  private readonly virtualPadButtons: Record<RetroButton, boolean> =
    createEmptyButtonState();

  // Netplay Remote P2 state (when acting as Host) & Guest input forwarding
  private remoteP2Connected = false;
  private readonly remoteP2Buttons: Record<RetroButton, boolean> =
    createEmptyButtonState();
  private guestInputForwarder:
    | ((button: RetroButton, pressed: boolean) => void)
    | null = null;
  private readonly forwardedGuestButtons: Record<RetroButton, boolean> =
    createEmptyButtonState();

  // PC Link full analog + digital XInput telemetry sink (change-driven + 10Hz heartbeat)
  private pcLinkTelemetrySink: ((packet: PcPadPacket) => void) | null = null;
  private lastPcPadPacket: PcPadPacket | null = null;
  private pcPadHeartbeatElapsed = 0;

  // Detected hardware metadata
  private btDeviceNames: string[] = [];
  private xrTouchConnected = false;
  private xrHandsTracked = false;

  // Click-to-bind listening state
  private listeningTarget: { player: PlayerPort; button: RetroButton } | null = null;
  private listenBaselineKeys = new Set<string>();

  // Dual-grip 1s hold detection for toggling PLAY LOCK
  private dualGripElapsed = 0;
  private dualGripTriggered = false;

  // Cached target canvas for clean keyup releases
  private lastCanvas: HTMLCanvasElement | null = null;

  constructor(callbacks: InputRouterCallbacks = {}) {
    this.callbacks = callbacks;
    this.mappings = {
      1: loadButtonProfile(this.activeCore, 1, this.portSourceMode[1]),
      2: loadButtonProfile(this.activeCore, 2, this.portSourceMode[2]),
    };
  }

  setActiveCore(core: ConsoleProfileKey): void {
    if (this.activeCore === core) return;
    this.activeCore = core;
    this.mappings[1] = loadButtonProfile(core, 1, this.portSourceMode[1]);
    this.mappings[2] = loadButtonProfile(core, 2, this.portSourceMode[2]);
    this.callbacks.onStateChanged?.();
  }

  getActiveCore(): ConsoleProfileKey {
    return this.activeCore;
  }

  setPortPlugged(port: PlayerPort, pluggedIn: boolean): void {
    if (this.portPlugged[port] === pluggedIn) return;
    this.portPlugged[port] = pluggedIn;
    if (!pluggedIn) {
      this.releasePortKeys(port);
    }
    this.callbacks.onStateChanged?.();
  }

  isPortPlugged(port: PlayerPort): boolean {
    return this.portPlugged[port];
  }

  setPortSourceMode(port: PlayerPort, mode: InputSourceMode): void {
    if (this.portSourceMode[port] === mode) return;
    this.releasePortKeys(port);
    this.portSourceMode[port] = mode;
    this.mappings[port] = loadButtonProfile(this.activeCore, port, mode);
    this.callbacks.onStateChanged?.();
  }

  getPortSourceMode(port: PlayerPort): InputSourceMode {
    return this.portSourceMode[port];
  }

  cyclePortSourceMode(port: PlayerPort): InputSourceMode {
    const order: InputSourceMode[] =
      port === 1
        ? ['bluetooth', 'quest-touch', 'virtual-hand']
        : ['bluetooth', 'quest-touch'];
    const idx = order.indexOf(this.portSourceMode[port]);
    const next = order[(idx + 1) % order.length];
    this.setPortSourceMode(port, next);
    return next;
  }

  getMapping(port: PlayerPort): ButtonMapping {
    return this.mappings[port];
  }

  resetMapping(port: PlayerPort): ButtonMapping {
    const fresh = resetButtonProfile(
      this.activeCore,
      port,
      this.portSourceMode[port],
    );
    this.mappings[port] = fresh;
    this.callbacks.onStateChanged?.();
    return fresh;
  }

  setVirtualButtonState(button: RetroButton, pressed: boolean): void {
    this.virtualPadButtons[button] = pressed;
  }

  /** Enables/disables Host remote P2 Netplay routing onto PORT 2 (bright blue LED). */
  setRemoteP2Connected(connected: boolean): void {
    if (this.remoteP2Connected === connected) return;
    this.remoteP2Connected = connected;
    if (!connected) {
      for (const btn of RETRO_BUTTONS) this.remoteP2Buttons[btn] = false;
      if (!this.portPlugged[2]) {
        this.releasePortKeys(2);
      }
    }
    this.callbacks.onStateChanged?.();
  }

  /** Feeds incoming WebRTC Guest input events directly into Player 2's Libretro keys. */
  setRemoteP2ButtonState(button: RetroButton, pressed: boolean): void {
    this.remoteP2Buttons[button] = pressed;
  }

  /**
   * When acting as Netplay Guest, captures local Player 1 button transitions
   * (Bluetooth, Quest Touch, or Virtual Hand Pad) and forwards them to the Host.
   */
  setGuestInputForwarder(
    forwarder: ((button: RetroButton, pressed: boolean) => void) | null,
  ): void {
    if (this.guestInputForwarder && !forwarder) {
      // Release any held buttons cleanly on disconnect
      for (const btn of RETRO_BUTTONS) {
        if (this.forwardedGuestButtons[btn]) {
          this.forwardedGuestButtons[btn] = false;
          this.guestInputForwarder(btn, false);
        }
      }
    }
    this.guestInputForwarder = forwarder;
    for (const btn of RETRO_BUTTONS) {
      this.forwardedGuestButtons[btn] = false;
    }
  }

  /**
   * Registers (or clears) the WebRTC PC Link telemetry sink. While active,
   * Player 1's full analog sticks (0.08 deadzone), analog triggers, and XInput
   * buttons are transmitted on any change plus a 10Hz heartbeat.
   */
  setPcLinkTelemetrySink(
    sink: ((packet: PcPadPacket) => void) | null,
  ): void {
    this.pcLinkTelemetrySink = sink;
    this.lastPcPadPacket = null;
    this.pcPadHeartbeatElapsed = 0;
  }

  shouldShowVirtualHandPad(): boolean {
    if (!this.portPlugged[1]) return false;
    if (this.portSourceMode[1] === 'virtual-hand') return true;
    // Auto-show Virtual Hand Pad when hands are tracked and no physical controller is connected
    const hasPhysical = this.btDeviceNames.length > 0 || this.xrTouchConnected;
    return this.xrHandsTracked && !hasPhysical;
  }

  getPortStatus(port: PlayerPort): PortRuntimeState {
    const pluggedIn = this.portPlugged[port];
    const mode = this.portSourceMode[port];

    if (port === 2 && this.remoteP2Connected) {
      return {
        port: 2,
        pluggedIn: true,
        sourceMode: mode,
        ledStatus: 'remote-p2',
        detectedDeviceName: 'NETPLAY CO-OP P2 (REMOTE)',
        connected: true,
        activeButtons: this.liveState[2],
      };
    }

    if (!pluggedIn) {
      return {
        port,
        pluggedIn: false,
        sourceMode: mode,
        ledStatus: 'unassigned',
        detectedDeviceName: 'UNPLUGGED — SNAP PLUG INTO PORT',
        connected: false,
        activeButtons: this.liveState[port],
      };
    }

    // Resolve effective device & LED color
    const btIndex = this.resolveBluetoothIndexForPort(port);
    const btName = btIndex >= 0 ? this.btDeviceNames[btIndex] : null;

    if (mode === 'virtual-hand' && port === 1) {
      return {
        port,
        pluggedIn: true,
        sourceMode: mode,
        ledStatus: 'virtual-hand',
        detectedDeviceName: 'HAND-TRACKING VIRTUAL PAD',
        connected: true,
        activeButtons: this.liveState[port],
      };
    }

    if (mode === 'quest-touch') {
      return {
        port,
        pluggedIn: true,
        sourceMode: mode,
        ledStatus: this.xrTouchConnected ? 'quest-touch' : 'unassigned',
        detectedDeviceName: this.xrTouchConnected
          ? 'QUEST TOUCH L+R (UNIFIED)'
          : 'QUEST TOUCH (NOT DETECTED)',
        connected: this.xrTouchConnected,
        activeButtons: this.liveState[port],
      };
    }

    // Default 'bluetooth' mode: use Bluetooth if paired, else gracefully auto-fallback
    // to Quest Touch or Virtual Hand Pad for P1 so the port LED accurately reflects live routing
    if (btName) {
      return {
        port,
        pluggedIn: true,
        sourceMode: mode,
        ledStatus: 'bluetooth',
        detectedDeviceName: btName,
        connected: true,
        activeButtons: this.liveState[port],
      };
    }

    if (port === 1 && this.xrTouchConnected) {
      return {
        port,
        pluggedIn: true,
        sourceMode: mode,
        ledStatus: 'quest-touch',
        detectedDeviceName: 'AUTO: QUEST TOUCH L+R',
        connected: true,
        activeButtons: this.liveState[port],
      };
    }

    if (port === 1 && this.xrHandsTracked) {
      return {
        port,
        pluggedIn: true,
        sourceMode: mode,
        ledStatus: 'virtual-hand',
        detectedDeviceName: 'AUTO: HAND VIRTUAL PAD',
        connected: true,
        activeButtons: this.liveState[port],
      };
    }

    return {
      port,
      pluggedIn: true,
      sourceMode: mode,
      ledStatus: 'unassigned',
      detectedDeviceName: 'NO BLUETOOTH GAMEPAD DETECTED',
      connected: false,
      activeButtons: this.liveState[port],
    };
  }

  // ---------------------------------------------------------------------------
  // Click-to-Bind Listening API
  // ---------------------------------------------------------------------------

  startListening(player: PlayerPort, button: RetroButton): void {
    this.listeningTarget = { player, button };
    // Snapshot currently held inputs so held sticks/buttons don't bind instantaneously
    const raw = this.captureRawInputs();
    this.listenBaselineKeys = this.collectActiveRawKeys(raw, player);
    this.callbacks.onStateChanged?.();
  }

  cancelListening(): void {
    if (!this.listeningTarget) return;
    this.listeningTarget = null;
    this.listenBaselineKeys.clear();
    this.callbacks.onStateChanged?.();
  }

  getListeningTarget(): { player: PlayerPort; button: RetroButton } | null {
    return this.listeningTarget;
  }

  // ---------------------------------------------------------------------------
  // Per-Frame Unified Polling & RetroArch SDL2 Injection
  // ---------------------------------------------------------------------------

  poll(
    dt: number,
    targetCanvas: HTMLCanvasElement | null,
    isGameRunning: boolean,
  ): void {
    this.lastCanvas = targetCanvas;
    const raw = this.captureRawInputs();

    // Track hardware connection metadata
    this.btDeviceNames = raw.btGamepads.map((gp) =>
      gp.id.replace(/\s*\([^)]*\)/g, '').trim().slice(0, 34) || 'BLUETOOTH GAMEPAD',
    );
    this.xrTouchConnected = Boolean(raw.xrLeftGamepad || raw.xrRightGamepad);
    this.xrHandsTracked = raw.xrHandsTracked;

    // 1. Check dual Quest Touch Grip 1-second hold to toggle PLAY LOCK
    const leftGrip = Boolean(raw.xrLeftGamepad?.buttons?.[1]?.pressed);
    const rightGrip = Boolean(raw.xrRightGamepad?.buttons?.[1]?.pressed);
    if (leftGrip && rightGrip) {
      this.dualGripElapsed += dt;
      if (this.dualGripElapsed >= DUAL_GRIP_HOLD_SECONDS && !this.dualGripTriggered) {
        this.dualGripTriggered = true;
        this.callbacks.onDualGripTogglePlayLock?.();
      }
    } else {
      this.dualGripElapsed = 0;
      this.dualGripTriggered = false;
    }

    // 2. If in click-to-bind listening mode, capture the next newly pressed input
    if (this.listeningTarget) {
      this.pollBindListener(raw);
    }

    // 3. Evaluate logical button states for Player 1 & Player 2
    for (const port of [1, 2] as const) {
      this.evaluatePortState(port, raw);
    }

    // 4. When acting as Netplay Guest, forward Player 1 button deltas to the Host as P2
    if (this.guestInputForwarder && !this.listeningTarget) {
      const p1 = this.liveState[1];
      for (const btn of RETRO_BUTTONS) {
        const want = p1[btn];
        if (want !== this.forwardedGuestButtons[btn]) {
          this.forwardedGuestButtons[btn] = want;
          this.guestInputForwarder(btn, want);
        }
      }
    }

    // 4b. When PC Link Stream is active, transmit full analog/digital XInput telemetry
    if (this.pcLinkTelemetrySink && !this.listeningTarget) {
      this.emitPcLinkTelemetry(dt, raw);
    }

    // 5. Inject deterministic KeyboardEvents into RetroArch/Emscripten SDL2 when running
    if (isGameRunning && !this.listeningTarget) {
      this.syncKeyboardInjection(1, targetCanvas);
      this.syncKeyboardInjection(2, targetCanvas);
    } else {
      this.releaseAllKeys();
    }
  }

  // ---------------------------------------------------------------------------
  // PC Link Full Analog & Digital XInput Telemetry (Change-Driven + 10Hz Heartbeat)
  // ---------------------------------------------------------------------------

  private emitPcLinkTelemetry(dt: number, raw: RawPollSnapshot): void {
    if (!this.pcLinkTelemetrySink) return;
    const packet = this.buildPcPadPacket(raw);
    this.pcPadHeartbeatElapsed += dt;

    const changed =
      !this.lastPcPadPacket ||
      this.hasPcPadChanged(this.lastPcPadPacket, packet);

    if (changed || this.pcPadHeartbeatElapsed >= PC_PAD_HEARTBEAT_SEC) {
      this.pcPadHeartbeatElapsed = 0;
      this.lastPcPadPacket = packet;
      this.pcLinkTelemetrySink(packet);
    }
  }

  private applyDeadzone(rawValue: number, deadzone = PC_PAD_DEADZONE): number {
    const abs = Math.abs(rawValue);
    if (abs < deadzone) return 0;
    const rescaled = Math.min(1, (abs - deadzone) / (1 - deadzone));
    const signed = rawValue < 0 ? -rescaled : rescaled;
    return Math.round(signed * 1000) / 1000;
  }

  private clampTrigger(value: number): number {
    if (!Number.isFinite(value) || value < 0.01) return 0;
    return Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
  }

  private buildPcPadPacket(raw: RawPollSnapshot): PcPadPacket {
    const p1Plugged = this.portPlugged[1];
    const mode = this.portSourceMode[1];
    const btIndex = this.resolveBluetoothIndexForPort(1);
    const btPad = btIndex >= 0 ? raw.btGamepads[btIndex] : null;
    const xrL = raw.xrLeftGamepad;
    const xrR = raw.xrRightGamepad;

    const useBluetooth = p1Plugged && mode === 'bluetooth' && btPad !== null;
    const useQuestTouch =
      p1Plugged &&
      (mode === 'quest-touch' ||
        (mode === 'bluetooth' && !btPad && Boolean(xrL || xrR)));

    let lx = 0;
    let ly = 0;
    let rx = 0;
    let ry = 0;
    let lt = 0;
    let rt = 0;

    const buttons: PcPadButtons = {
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
    };

    const isBtn = (gp: Gamepad | null, index: number): boolean => {
      const b = gp?.buttons?.[index];
      return Boolean(b && (b.pressed || b.value > 0.5));
    };

    if (useBluetooth && btPad) {
      lx = this.applyDeadzone(btPad.axes[0] ?? 0);
      ly = this.applyDeadzone(btPad.axes[1] ?? 0);
      rx = this.applyDeadzone(btPad.axes[2] ?? 0);
      ry = this.applyDeadzone(btPad.axes[3] ?? 0);

      lt = this.clampTrigger(btPad.buttons[6]?.value ?? 0);
      rt = this.clampTrigger(btPad.buttons[7]?.value ?? 0);

      buttons.a = isBtn(btPad, 0);
      buttons.b = isBtn(btPad, 1);
      buttons.x = isBtn(btPad, 2);
      buttons.y = isBtn(btPad, 3);
      buttons.lb = isBtn(btPad, 4);
      buttons.rb = isBtn(btPad, 5);
      buttons.back = isBtn(btPad, 8);
      buttons.start = isBtn(btPad, 9);
      buttons.l3 = isBtn(btPad, 10);
      buttons.r3 = isBtn(btPad, 11);
      buttons.up = isBtn(btPad, 12);
      buttons.down = isBtn(btPad, 13);
      buttons.left = isBtn(btPad, 14);
      buttons.right = isBtn(btPad, 15);
    } else if (useQuestTouch) {
      // Quest Touch thumbsticks typically reside on axes[2,3] (fallback [0,1])
      const lAxisX =
        xrL && xrL.axes.length >= 4 ? xrL.axes[2] ?? 0 : xrL?.axes[0] ?? 0;
      const lAxisY =
        xrL && xrL.axes.length >= 4 ? xrL.axes[3] ?? 0 : xrL?.axes[1] ?? 0;
      const rAxisX =
        xrR && xrR.axes.length >= 4 ? xrR.axes[2] ?? 0 : xrR?.axes[0] ?? 0;
      const rAxisY =
        xrR && xrR.axes.length >= 4 ? xrR.axes[3] ?? 0 : xrR?.axes[1] ?? 0;

      lx = this.applyDeadzone(lAxisX);
      ly = this.applyDeadzone(lAxisY);
      rx = this.applyDeadzone(rAxisX);
      ry = this.applyDeadzone(rAxisY);

      // L/R Index Triggers (buttons[0]) map directly to analog LT / RT
      lt = this.clampTrigger(xrL?.buttons?.[0]?.value ?? 0);
      rt = this.clampTrigger(xrR?.buttons?.[0]?.value ?? 0);

      // Standard Quest Touch -> XInput button mapping
      buttons.a = isBtn(xrR, 4); // Right A
      buttons.b = isBtn(xrR, 5); // Right B
      buttons.x = isBtn(xrL, 4); // Left X
      buttons.y = isBtn(xrL, 5); // Left Y
      buttons.lb = isBtn(xrL, 1); // Left Grip
      buttons.rb = isBtn(xrR, 1); // Right Grip
      buttons.l3 = isBtn(xrL, 3); // Left Stick Click
      buttons.r3 = isBtn(xrR, 3); // Right Stick Click
      buttons.back = isBtn(xrL, 6) || isBtn(xrL, 2);
      buttons.start = isBtn(xrR, 6) || isBtn(xrR, 2);
    }

    // OR-merge Virtual Hand Pad buttons so hand-tracking users can drive PC menus/games too
    if (p1Plugged) {
      const vp = this.virtualPadButtons;
      if (vp.A) buttons.a = true;
      if (vp.B) buttons.b = true;
      if (vp.X) buttons.x = true;
      if (vp.Y) buttons.y = true;
      if (vp.L) buttons.lb = true;
      if (vp.R) buttons.rb = true;
      if (vp.SELECT) buttons.back = true;
      if (vp.START) buttons.start = true;
      if (vp.UP) buttons.up = true;
      if (vp.DOWN) buttons.down = true;
      if (vp.LEFT) buttons.left = true;
      if (vp.RIGHT) buttons.right = true;
    }

    return {
      axes: [lx, ly, rx, ry],
      triggers: [lt, rt],
      buttons,
    };
  }

  private hasPcPadChanged(prev: PcPadPacket, next: PcPadPacket): boolean {
    for (let i = 0; i < 4; i++) {
      if (Math.abs(prev.axes[i] - next.axes[i]) > PC_PAD_ANALOG_EPS) {
        return true;
      }
    }
    if (
      Math.abs(prev.triggers[0] - next.triggers[0]) > PC_PAD_ANALOG_EPS ||
      Math.abs(prev.triggers[1] - next.triggers[1]) > PC_PAD_ANALOG_EPS
    ) {
      return true;
    }
    const keys = Object.keys(prev.buttons) as Array<keyof PcPadButtons>;
    for (const k of keys) {
      if (prev.buttons[k] !== next.buttons[k]) return true;
    }
    return false;
  }

  private captureRawInputs(): RawPollSnapshot {
    const btGamepads: Gamepad[] = [];
    if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
      const pads = navigator.getGamepads();
      for (const pad of pads) {
        if (pad && pad.connected) {
          btGamepads.push(pad);
        }
      }
    }

    let xrLeftGamepad: Gamepad | null = null;
    let xrRightGamepad: Gamepad | null = null;
    let xrHandsTracked = false;

    const renderer = xb.core.renderer;
    const session =
      renderer && 'xr' in renderer ? renderer.xr.getSession?.() : null;
    if (session) {
      for (const src of session.inputSources) {
        if (src.hand) {
          xrHandsTracked = true;
        }
        if (src.gamepad) {
          if (src.handedness === 'left') xrLeftGamepad = src.gamepad;
          else if (src.handedness === 'right') xrRightGamepad = src.gamepad;
        }
      }
    }

    return {
      btGamepads,
      xrLeftGamepad,
      xrRightGamepad,
      xrHandsTracked,
    };
  }

  private resolveBluetoothIndexForPort(port: PlayerPort): number {
    if (this.btDeviceNames.length === 0) return -1;
    if (port === 1) return 0;
    // If P1 is plugged in and using Bluetooth, P2 takes gamepad #1; otherwise P2 can use #0
    const p1UsesBt = this.portPlugged[1] && this.portSourceMode[1] === 'bluetooth';
    if (p1UsesBt) {
      return this.btDeviceNames.length > 1 ? 1 : -1;
    }
    return 0;
  }

  private evaluatePortState(port: PlayerPort, raw: RawPollSnapshot): void {
    const out = this.liveState[port];
    if (port === 2 && this.remoteP2Connected) {
      // Remote Couch Co-Op Guest drives Player 2 directly (also allows local plug fallback OR)
      for (const btn of RETRO_BUTTONS) {
        out[btn] = this.remoteP2Buttons[btn];
      }
      if (!this.portPlugged[2]) return;
    } else if (!this.portPlugged[port]) {
      for (const btn of RETRO_BUTTONS) out[btn] = false;
      return;
    }

    const mode = this.portSourceMode[port];
    const mapping = this.mappings[port];
    const btIndex = this.resolveBluetoothIndexForPort(port);
    const btPad = btIndex >= 0 ? raw.btGamepads[btIndex] : null;

    // Determine whether to read Bluetooth, Quest Touch, and/or Virtual Hand Pad
    const useVirtualPad =
      port === 1 &&
      (mode === 'virtual-hand' ||
        (mode === 'bluetooth' && !btPad && !this.xrTouchConnected));
    const useQuestTouch =
      mode === 'quest-touch' || (port === 1 && mode === 'bluetooth' && !btPad && this.xrTouchConnected);
    const useBluetooth = mode === 'bluetooth' && btPad !== null;

    // If mode is 'bluetooth' and we're auto-falling back to Quest Touch, use default Quest Touch mapping
    const effectiveMapping =
      mode === 'bluetooth' && !btPad && useQuestTouch
        ? loadButtonProfile(this.activeCore, port, 'quest-touch')
        : mapping;

    for (const btn of RETRO_BUTTONS) {
      let pressed = false;

      if (useVirtualPad && this.virtualPadButtons[btn]) {
        pressed = true;
      }

      const binding = effectiveMapping[btn];
      if (!pressed && binding) {
        if (useBluetooth && binding.device === 'bluetooth' && btPad) {
          pressed = this.readBindingFromGamepad(btPad, binding);
          // Also allow Left Analog Stick (axes 0, 1) to drive D-pad smoothly on Bluetooth pads
          if (!pressed) {
            if (btn === 'LEFT' && (btPad.axes[0] ?? 0) < -STICK_THRESHOLD) pressed = true;
            if (btn === 'RIGHT' && (btPad.axes[0] ?? 0) > STICK_THRESHOLD) pressed = true;
            if (btn === 'UP' && (btPad.axes[1] ?? 0) < -STICK_THRESHOLD) pressed = true;
            if (btn === 'DOWN' && (btPad.axes[1] ?? 0) > STICK_THRESHOLD) pressed = true;
          }
        } else if (useQuestTouch) {
          if (binding.device === 'xr-left' && raw.xrLeftGamepad) {
            pressed = this.readBindingFromGamepad(raw.xrLeftGamepad, binding);
          } else if (binding.device === 'xr-right' && raw.xrRightGamepad) {
            pressed = this.readBindingFromGamepad(raw.xrRightGamepad, binding);
          }
        }
      }

      out[btn] =
        port === 2 && this.remoteP2Connected
          ? pressed || this.remoteP2Buttons[btn]
          : pressed;
    }
  }

  private readBindingFromGamepad(
    gp: Gamepad,
    binding: BindingDescriptor,
  ): boolean {
    if (binding.kind === 'button') {
      const btn = gp.buttons[binding.index];
      return Boolean(btn && (btn.pressed || btn.value > 0.5));
    }
    const axisVal = gp.axes[binding.index] ?? 0;
    const dir = binding.direction ?? 1;
    return dir > 0 ? axisVal > STICK_THRESHOLD : axisVal < -STICK_THRESHOLD;
  }

  private collectActiveRawKeys(raw: RawPollSnapshot, player: PlayerPort): Set<string> {
    const keys = new Set<string>();
    const btIndex = this.resolveBluetoothIndexForPort(player);
    const btPad = btIndex >= 0 ? raw.btGamepads[btIndex] : raw.btGamepads[0] ?? null;

    const scanPad = (gp: Gamepad | null, device: InputDeviceKind) => {
      if (!gp) return;
      gp.buttons.forEach((b, i) => {
        if (b && (b.pressed || b.value > 0.55)) {
          keys.add(`${device}:button:${i}:0`);
        }
      });
      gp.axes.forEach((a, i) => {
        if (a > BIND_AXIS_THRESHOLD) keys.add(`${device}:axis:${i}:1`);
        if (a < -BIND_AXIS_THRESHOLD) keys.add(`${device}:axis:${i}:-1`);
      });
    };

    scanPad(btPad, 'bluetooth');
    scanPad(raw.xrLeftGamepad, 'xr-left');
    scanPad(raw.xrRightGamepad, 'xr-right');
    return keys;
  }

  private pollBindListener(raw: RawPollSnapshot): void {
    const target = this.listeningTarget;
    if (!target) return;

    const activeNow = this.collectActiveRawKeys(raw, target.player);
    // Remove keys from baseline once released
    for (const k of Array.from(this.listenBaselineKeys)) {
      if (!activeNow.has(k)) this.listenBaselineKeys.delete(k);
    }

    for (const key of activeNow) {
      if (this.listenBaselineKeys.has(key)) continue;

      const [deviceStr, kindStr, idxStr, dirStr] = key.split(':');
      const device = deviceStr as InputDeviceKind;
      const kind = kindStr as 'button' | 'axis';
      const index = Number(idxStr);
      const direction = Number(dirStr) as 1 | -1;

      // Filter by compatible device if user explicitly selected Bluetooth or Quest Touch
      const mode = this.portSourceMode[target.player];
      if (mode === 'bluetooth' && device !== 'bluetooth') continue;
      if (mode === 'quest-touch' && device === 'bluetooth') continue;

      const descriptor: BindingDescriptor = {
        kind,
        device,
        index,
        ...(kind === 'axis' ? { direction } : {}),
        label: formatBindingLabel(
          device,
          kind,
          index,
          kind === 'axis' ? direction : undefined,
        ),
      };

      this.mappings[target.player] = {
        ...this.mappings[target.player],
        [target.button]: descriptor,
      };
      saveButtonProfile(
        this.activeCore,
        target.player,
        mode,
        this.mappings[target.player],
      );

      this.listeningTarget = null;
      this.listenBaselineKeys.clear();
      this.callbacks.onBindCaptured?.(target.player, target.button, descriptor);
      this.callbacks.onStateChanged?.();
      return;
    }
  }

  private syncKeyboardInjection(
    port: PlayerPort,
    canvas: HTMLCanvasElement | null,
  ): void {
    const keyTable = port === 1 ? P1_RETROARCH_KEYS : P2_RETROARCH_KEYS;
    const current = this.liveState[port];
    const injected = this.injectedKeys[port];

    for (const btn of RETRO_BUTTONS) {
      const want = current[btn];
      const have = injected[btn];
      if (want === have) continue;

      injected[btn] = want;
      this.dispatchEmscriptenKey(
        want ? 'keydown' : 'keyup',
        keyTable[btn],
        canvas,
      );
    }
  }

  private releasePortKeys(port: PlayerPort): void {
    const keyTable = port === 1 ? P1_RETROARCH_KEYS : P2_RETROARCH_KEYS;
    const injected = this.injectedKeys[port];
    for (const btn of RETRO_BUTTONS) {
      if (injected[btn]) {
        injected[btn] = false;
        this.dispatchEmscriptenKey('keyup', keyTable[btn], this.lastCanvas);
      }
      this.liveState[port][btn] = false;
    }
  }

  releaseAllKeys(): void {
    this.releasePortKeys(1);
    this.releasePortKeys(2);
  }

  /**
   * Dispatches a deterministic KeyboardEvent with populated `key`, `code`,
   * `keyCode`, and `which` properties onto BOTH `window` and the active
   * RetroArch `<canvas>` for reliable Emscripten SDL2 input ingestion.
   */
  private dispatchEmscriptenKey(
    type: 'keydown' | 'keyup',
    def: KeyDef,
    canvas: HTMLCanvasElement | null,
  ): void {
    const createEvent = () => {
      const evt = new KeyboardEvent(type, {
        key: def.key,
        code: def.code,
        keyCode: def.keyCode,
        which: def.keyCode,
        bubbles: true,
        cancelable: true,
      });
      // Ensure legacy numeric keyCode/which getters return exact SDL2 values across all browsers
      try {
        Object.defineProperty(evt, 'keyCode', { value: def.keyCode });
        Object.defineProperty(evt, 'which', { value: def.keyCode });
      } catch {
        // Safe fallback if browser marks property non-configurable
      }
      return evt;
    };

    window.dispatchEvent(createEvent());
    if (canvas) {
      canvas.dispatchEvent(createEvent());
    }
  }
}
