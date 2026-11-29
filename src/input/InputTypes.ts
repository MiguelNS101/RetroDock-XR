import type { CoreName } from '../types.ts';

export type PlayerPort = 1 | 2;

export type InputSourceMode = 'bluetooth' | 'quest-touch' | 'virtual-hand';

export type PortLedStatus =
  | 'unassigned'
  | 'bluetooth'
  | 'quest-touch'
  | 'virtual-hand'
  | 'remote-p2';

export type RetroButton =
  | 'UP'
  | 'DOWN'
  | 'LEFT'
  | 'RIGHT'
  | 'A'
  | 'B'
  | 'X'
  | 'Y'
  | 'L'
  | 'R'
  | 'START'
  | 'SELECT';

export const RETRO_BUTTONS: readonly RetroButton[] = [
  'UP',
  'DOWN',
  'LEFT',
  'RIGHT',
  'A',
  'B',
  'X',
  'Y',
  'L',
  'R',
  'START',
  'SELECT',
] as const;

export type InputDeviceKind = 'bluetooth' | 'xr-left' | 'xr-right';

export interface BindingDescriptor {
  kind: 'button' | 'axis';
  device: InputDeviceKind;
  index: number;
  /** For axis bindings: +1 for positive deflection, -1 for negative deflection. */
  direction?: 1 | -1;
  label: string;
}

export type ButtonMapping = Record<RetroButton, BindingDescriptor>;

export type ConsoleProfileKey = CoreName | 'default';

export interface KeyDef {
  key: string;
  code: string;
  keyCode: number;
  retroarchKey: string;
}

/**
 * Deterministic Libretro / Emscripten SDL2 key map for Player 1.
 * Matches standard RetroArch web defaults verbatim.
 */
export const P1_RETROARCH_KEYS: Record<RetroButton, KeyDef> = {
  UP: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, retroarchKey: 'up' },
  DOWN: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, retroarchKey: 'down' },
  LEFT: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, retroarchKey: 'left' },
  RIGHT: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, retroarchKey: 'right' },
  B: { key: 'z', code: 'KeyZ', keyCode: 90, retroarchKey: 'z' },
  A: { key: 'x', code: 'KeyX', keyCode: 88, retroarchKey: 'x' },
  Y: { key: 'a', code: 'KeyA', keyCode: 65, retroarchKey: 'a' },
  X: { key: 's', code: 'KeyS', keyCode: 83, retroarchKey: 's' },
  L: { key: 'q', code: 'KeyQ', keyCode: 81, retroarchKey: 'q' },
  R: { key: 'w', code: 'KeyW', keyCode: 87, retroarchKey: 'w' },
  START: { key: 'Enter', code: 'Enter', keyCode: 13, retroarchKey: 'enter' },
  SELECT: { key: 'Shift', code: 'ShiftRight', keyCode: 16, retroarchKey: 'rshift' },
};

/**
 * Configurable secondary Libretro key map for Player 2 local multiplayer.
 * Passed into Nostalgist `retroarchConfig` at core boot so P2 inputs work seamlessly.
 */
export const P2_RETROARCH_KEYS: Record<RetroButton, KeyDef> = {
  UP: { key: 'i', code: 'KeyI', keyCode: 73, retroarchKey: 'i' },
  DOWN: { key: 'k', code: 'KeyK', keyCode: 75, retroarchKey: 'k' },
  LEFT: { key: 'j', code: 'KeyJ', keyCode: 74, retroarchKey: 'j' },
  RIGHT: { key: 'l', code: 'KeyL', keyCode: 76, retroarchKey: 'l' },
  B: { key: 'n', code: 'KeyN', keyCode: 78, retroarchKey: 'n' },
  A: { key: 'm', code: 'KeyM', keyCode: 77, retroarchKey: 'm' },
  Y: { key: 'h', code: 'KeyH', keyCode: 72, retroarchKey: 'h' },
  X: { key: 'u', code: 'KeyU', keyCode: 85, retroarchKey: 'u' },
  L: { key: 'o', code: 'KeyO', keyCode: 79, retroarchKey: 'o' },
  R: { key: 'p', code: 'KeyP', keyCode: 80, retroarchKey: 'p' },
  START: { key: '8', code: 'Digit8', keyCode: 56, retroarchKey: 'num8' },
  SELECT: { key: '9', code: 'Digit9', keyCode: 57, retroarchKey: 'num9' },
};

export function getPlayer2RetroArchConfig(): Record<string, string> {
  return {
    input_player2_up: P2_RETROARCH_KEYS.UP.retroarchKey,
    input_player2_down: P2_RETROARCH_KEYS.DOWN.retroarchKey,
    input_player2_left: P2_RETROARCH_KEYS.LEFT.retroarchKey,
    input_player2_right: P2_RETROARCH_KEYS.RIGHT.retroarchKey,
    input_player2_b: P2_RETROARCH_KEYS.B.retroarchKey,
    input_player2_a: P2_RETROARCH_KEYS.A.retroarchKey,
    input_player2_y: P2_RETROARCH_KEYS.Y.retroarchKey,
    input_player2_x: P2_RETROARCH_KEYS.X.retroarchKey,
    input_player2_l: P2_RETROARCH_KEYS.L.retroarchKey,
    input_player2_r: P2_RETROARCH_KEYS.R.retroarchKey,
    input_player2_start: P2_RETROARCH_KEYS.START.retroarchKey,
    input_player2_select: P2_RETROARCH_KEYS.SELECT.retroarchKey,
  };
}

/** Standard W3C Gamepad mapping (Xbox / PlayStation / 8BitDo Bluetooth). */
export function createDefaultBluetoothMapping(
  core: ConsoleProfileKey = 'default',
): ButtonMapping {
  // Mega Drive / Genesis 6-button layout ergonomics vs Nintendo diamond layout
  const isGenesis = core === 'genesis_plus_gx';
  return {
    UP: { kind: 'button', device: 'bluetooth', index: 12, label: 'D-UP' },
    DOWN: { kind: 'button', device: 'bluetooth', index: 13, label: 'D-DN' },
    LEFT: { kind: 'button', device: 'bluetooth', index: 14, label: 'D-LT' },
    RIGHT: { kind: 'button', device: 'bluetooth', index: 15, label: 'D-RT' },
    B: {
      kind: 'button',
      device: 'bluetooth',
      index: isGenesis ? 0 : 0,
      label: isGenesis ? 'BTN B (0)' : 'SOUTH (0)',
    },
    A: {
      kind: 'button',
      device: 'bluetooth',
      index: isGenesis ? 1 : 1,
      label: isGenesis ? 'BTN C (1)' : 'EAST (1)',
    },
    Y: {
      kind: 'button',
      device: 'bluetooth',
      index: isGenesis ? 2 : 2,
      label: isGenesis ? 'BTN A (2)' : 'WEST (2)',
    },
    X: {
      kind: 'button',
      device: 'bluetooth',
      index: isGenesis ? 3 : 3,
      label: isGenesis ? 'BTN X (3)' : 'NORTH (3)',
    },
    L: { kind: 'button', device: 'bluetooth', index: 4, label: 'LB (4)' },
    R: { kind: 'button', device: 'bluetooth', index: 5, label: 'RB (5)' },
    SELECT: { kind: 'button', device: 'bluetooth', index: 8, label: 'SEL (8)' },
    START: { kind: 'button', device: 'bluetooth', index: 9, label: 'START (9)' },
  };
}

/**
 * Unified WebXR Quest Touch Controllers layout combining Left & Right Touch
 * controllers into one seamless retro gamepad.
 * Quest Touch xr-standard button indices:
 *   0 = Trigger, 1 = Squeeze/Grip, 3 = Thumbstick Click, 4 = X (L) / A (R), 5 = Y (L) / B (R)
 * Quest Touch axes:
 *   2 = Thumbstick X, 3 = Thumbstick Y
 */
export function createDefaultQuestTouchMapping(
  core: ConsoleProfileKey = 'default',
): ButtonMapping {
  const isGenesis = core === 'genesis_plus_gx';
  return {
    UP: { kind: 'axis', device: 'xr-left', index: 3, direction: -1, label: 'L-STK UP' },
    DOWN: { kind: 'axis', device: 'xr-left', index: 3, direction: 1, label: 'L-STK DN' },
    LEFT: { kind: 'axis', device: 'xr-left', index: 2, direction: -1, label: 'L-STK LT' },
    RIGHT: { kind: 'axis', device: 'xr-left', index: 2, direction: 1, label: 'L-STK RT' },
    B: { kind: 'button', device: 'xr-right', index: 4, label: 'R-A' },
    A: { kind: 'button', device: 'xr-right', index: 5, label: 'R-B' },
    Y: {
      kind: 'button',
      device: 'xr-left',
      index: isGenesis ? 4 : 4,
      label: 'L-X',
    },
    X: {
      kind: 'button',
      device: 'xr-left',
      index: isGenesis ? 5 : 5,
      label: 'L-Y',
    },
    L: { kind: 'button', device: 'xr-left', index: 0, label: 'L-TRIG' },
    R: { kind: 'button', device: 'xr-right', index: 0, label: 'R-TRIG' },
    SELECT: { kind: 'button', device: 'xr-left', index: 3, label: 'L-CLICK' },
    START: { kind: 'button', device: 'xr-right', index: 3, label: 'R-CLICK' },
  };
}

export function createDefaultMapping(
  sourceMode: InputSourceMode,
  core: ConsoleProfileKey = 'default',
): ButtonMapping {
  if (sourceMode === 'quest-touch') {
    return createDefaultQuestTouchMapping(core);
  }
  return createDefaultBluetoothMapping(core);
}

const STORAGE_PREFIX = 'retrodock_input_profile_v1';

function profileStorageKey(
  core: ConsoleProfileKey,
  player: PlayerPort,
  sourceMode: InputSourceMode,
): string {
  return `${STORAGE_PREFIX}:${core}:p${player}:${sourceMode}`;
}

export function loadButtonProfile(
  core: ConsoleProfileKey,
  player: PlayerPort,
  sourceMode: InputSourceMode,
): ButtonMapping {
  const defaults = createDefaultMapping(sourceMode, core);
  try {
    const raw = localStorage.getItem(profileStorageKey(core, player, sourceMode));
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<ButtonMapping>;
    const merged = { ...defaults };
    for (const btn of RETRO_BUTTONS) {
      const candidate = parsed[btn];
      if (
        candidate &&
        (candidate.kind === 'button' || candidate.kind === 'axis') &&
        typeof candidate.index === 'number' &&
        typeof candidate.label === 'string'
      ) {
        merged[btn] = candidate;
      }
    }
    return merged;
  } catch {
    return defaults;
  }
}

export function saveButtonProfile(
  core: ConsoleProfileKey,
  player: PlayerPort,
  sourceMode: InputSourceMode,
  mapping: ButtonMapping,
): void {
  try {
    localStorage.setItem(
      profileStorageKey(core, player, sourceMode),
      JSON.stringify(mapping),
    );
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function resetButtonProfile(
  core: ConsoleProfileKey,
  player: PlayerPort,
  sourceMode: InputSourceMode,
): ButtonMapping {
  try {
    localStorage.removeItem(profileStorageKey(core, player, sourceMode));
  } catch {
    // Ignore
  }
  return createDefaultMapping(sourceMode, core);
}

export function formatBindingLabel(
  device: InputDeviceKind,
  kind: 'button' | 'axis',
  index: number,
  direction?: 1 | -1,
): string {
  if (device === 'bluetooth') {
    if (kind === 'axis') {
      const axisName =
        index === 0 ? 'LX' : index === 1 ? 'LY' : index === 2 ? 'RX' : index === 3 ? 'RY' : `AX${index}`;
      return `${axisName}${direction && direction < 0 ? '-' : '+'}`;
    }
    const stdNames: Record<number, string> = {
      0: 'BTN A/×',
      1: 'BTN B/○',
      2: 'BTN X/□',
      3: 'BTN Y/△',
      4: 'LB',
      5: 'RB',
      6: 'LT',
      7: 'RT',
      8: 'SELECT',
      9: 'START',
      10: 'L3',
      11: 'R3',
      12: 'D-UP',
      13: 'D-DN',
      14: 'D-LT',
      15: 'D-RT',
    };
    return stdNames[index] ?? `BTN ${index}`;
  }

  const side = device === 'xr-left' ? 'L' : 'R';
  if (kind === 'axis') {
    if (index === 2 || index === 0) return `${side}-STK ${direction && direction < 0 ? 'LT' : 'RT'}`;
    if (index === 3 || index === 1) return `${side}-STK ${direction && direction < 0 ? 'UP' : 'DN'}`;
    return `${side}-AX${index}${direction && direction < 0 ? '-' : '+'}`;
  }
  const xrNames: Record<number, string> = {
    0: `${side}-TRIG`,
    1: `${side}-GRIP`,
    3: `${side}-STK`,
    4: side === 'L' ? 'L-X' : 'R-A',
    5: side === 'L' ? 'L-Y' : 'R-B',
  };
  return xrNames[index] ?? `${side}-B${index}`;
}
