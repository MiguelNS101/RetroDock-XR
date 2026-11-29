import type { CartridgeStyle, ConsoleThemeId } from '../types.ts';

export interface ConsoleThemeSpec {
  id: ConsoleThemeId;
  name: string;
  shortName: string;
  subtitle: string;
  badgeTitle: string;
  badgeSub: string;
  accentCss: string;
  stripeCss: [string, string, string];
  legendTextCss: string;
  legendSubCss: string;
  // Primary molded shell PBR
  shellColor: number;
  shellRoughness: number;
  shellMetalness: number;
  shellClearcoat: number;
  shellClearcoatRoughness: number;
  shellTranslucent: boolean;
  shellOpacity: number;
  useBrushedMetalBump: boolean;
  bumpScale: number;
  // Secondary inset / deck cowl / front plate
  cowlColor: number;
  cowlRoughness: number;
  cowlMetalness: number;
  frontPlateColor: number;
  frontPlateRoughness: number;
  frontPlateMetalness: number;
  // Cartridge flap & trim accents
  flapColor: number;
  trimColor: number;
  trimMetalness: number;
  trimRoughness: number;
  // Action hardware (Power rocker, Eject cap, LEDs)
  powerOnColor: number;
  powerOffColor: number;
  powerLedOnColor: number;
  powerLedOnEmissive: number;
  ejectCapColor: number;
  ejectCapEmissive: number;
  accentLedColor: number;
  // Iconic modular hardware overlays
  showInternalPcb: boolean;
  pcbTraceGlowColor: number;
  showStealthGoldRing: boolean;
  showDmgDotGrille: boolean;
}

export const CONSOLE_THEME_ORDER: readonly ConsoleThemeId[] = [
  'snes-classic',
  'atomic-cyberpunk',
  'stealth-16bit',
  'handheld-dmg',
  'pro-studio',
] as const;

export const CONSOLE_THEMES: Record<ConsoleThemeId, ConsoleThemeSpec> = {
  'snes-classic': {
    id: 'snes-classic',
    name: '90s SUPER DECK',
    shortName: '90s SUPER',
    subtitle: 'SUPER 16-BIT HOME DECK',
    badgeTitle: 'SUPER DECK',
    badgeSub: '16-BIT ENTERTAINMENT SYSTEM',
    accentCss: '#8b5cf6',
    stripeCss: ['#7c3aed', '#a78bfa', '#c4b5fd'],
    legendTextCss: '#1e1b4b',
    legendSubCss: '#4c1d95',
    shellColor: 0xc9c6bf,
    shellRoughness: 0.44,
    shellMetalness: 0.05,
    shellClearcoat: 0.12,
    shellClearcoatRoughness: 0.45,
    shellTranslucent: false,
    shellOpacity: 1.0,
    useBrushedMetalBump: false,
    bumpScale: 0.00055,
    cowlColor: 0x8e8d96,
    cowlRoughness: 0.48,
    cowlMetalness: 0.08,
    frontPlateColor: 0x5c5b66,
    frontPlateRoughness: 0.52,
    frontPlateMetalness: 0.1,
    flapColor: 0x3b3a44,
    trimColor: 0x7c3aed,
    trimMetalness: 0.16,
    trimRoughness: 0.36,
    powerOnColor: 0x6d28d9,
    powerOffColor: 0x5b21b6,
    powerLedOnColor: 0x86efac,
    powerLedOnEmissive: 0x22c55e,
    ejectCapColor: 0xa78bfa,
    ejectCapEmissive: 0x4c1d95,
    accentLedColor: 0x8b5cf6,
    showInternalPcb: false,
    pcbTraceGlowColor: 0x22d3ee,
    showStealthGoldRing: false,
    showDmgDotGrille: false,
  },
  'atomic-cyberpunk': {
    id: 'atomic-cyberpunk',
    name: 'ATOMIC CYBERPUNK',
    shortName: 'ATOMIC PURP',
    subtitle: 'TRANSLUCENT POLYCARBONATE EDITION',
    badgeTitle: 'ATOMIC-XR',
    badgeSub: 'CLEAR POLYCARBONATE // PCB REV.4',
    accentCss: '#22d3ee',
    stripeCss: ['#22d3ee', '#ff6b1a', '#a855f7'],
    legendTextCss: '#e0f2fe',
    legendSubCss: '#fb923c',
    shellColor: 0x6d28d9,
    shellRoughness: 0.14,
    shellMetalness: 0.06,
    shellClearcoat: 1.0,
    shellClearcoatRoughness: 0.08,
    shellTranslucent: true,
    shellOpacity: 0.44,
    useBrushedMetalBump: false,
    bumpScale: 0.00018,
    cowlColor: 0x4c1d95,
    cowlRoughness: 0.18,
    cowlMetalness: 0.08,
    frontPlateColor: 0x2e1065,
    frontPlateRoughness: 0.24,
    frontPlateMetalness: 0.14,
    flapColor: 0x1e1b4b,
    trimColor: 0xff6b1a,
    trimMetalness: 0.78,
    trimRoughness: 0.24,
    powerOnColor: 0xff6b1a,
    powerOffColor: 0x9a3412,
    powerLedOnColor: 0x67e8f9,
    powerLedOnEmissive: 0x06b6d4,
    ejectCapColor: 0xf97316,
    ejectCapEmissive: 0x7c2d12,
    accentLedColor: 0x22d3ee,
    showInternalPcb: true,
    pcbTraceGlowColor: 0x22d3ee,
    showStealthGoldRing: false,
    showDmgDotGrille: false,
  },
  'stealth-16bit': {
    id: 'stealth-16bit',
    name: '16-BIT STEALTH',
    shortName: '16-BIT GOLD',
    subtitle: 'HIGH DEFINITION GRAPHICS',
    badgeTitle: 'MEGA-16',
    badgeSub: 'HIGH DEFINITION GRAPHICS // STEREO',
    accentCss: '#f59e0b',
    stripeCss: ['#f59e0b', '#e2e8f0', '#ef4444'],
    legendTextCss: '#f8fafc',
    legendSubCss: '#fbbf24',
    shellColor: 0x111319,
    shellRoughness: 0.16,
    shellMetalness: 0.24,
    shellClearcoat: 0.92,
    shellClearcoatRoughness: 0.14,
    shellTranslucent: false,
    shellOpacity: 1.0,
    useBrushedMetalBump: false,
    bumpScale: 0.00022,
    cowlColor: 0x181c26,
    cowlRoughness: 0.28,
    cowlMetalness: 0.34,
    frontPlateColor: 0x0b0e14,
    frontPlateRoughness: 0.34,
    frontPlateMetalness: 0.42,
    flapColor: 0x090b10,
    trimColor: 0xd4af37,
    trimMetalness: 0.94,
    trimRoughness: 0.18,
    powerOnColor: 0xdc2626,
    powerOffColor: 0x7f1d1d,
    powerLedOnColor: 0xfca5a5,
    powerLedOnEmissive: 0xef4444,
    ejectCapColor: 0xcbd5e1,
    ejectCapEmissive: 0x334155,
    accentLedColor: 0xef4444,
    showInternalPcb: false,
    pcbTraceGlowColor: 0xf59e0b,
    showStealthGoldRing: true,
    showDmgDotGrille: false,
  },
  'handheld-dmg': {
    id: 'handheld-dmg',
    name: 'HANDHELD DMG',
    shortName: 'DMG-01',
    subtitle: 'DOT MATRIX WITH STEREO SOUND',
    badgeTitle: 'DMG-01 XR',
    badgeSub: 'DOT MATRIX WITH STEREO SOUND',
    accentCss: '#be185d',
    stripeCss: ['#9d174d', '#1e3a8a', '#64748b'],
    legendTextCss: '#1e3a8a',
    legendSubCss: '#831843',
    shellColor: 0xd9d4c5,
    shellRoughness: 0.56,
    shellMetalness: 0.03,
    shellClearcoat: 0.08,
    shellClearcoatRoughness: 0.52,
    shellTranslucent: false,
    shellOpacity: 1.0,
    useBrushedMetalBump: false,
    bumpScale: 0.00075,
    cowlColor: 0x656960,
    cowlRoughness: 0.54,
    cowlMetalness: 0.06,
    frontPlateColor: 0x52564e,
    frontPlateRoughness: 0.58,
    frontPlateMetalness: 0.08,
    flapColor: 0x474b44,
    trimColor: 0x9d174d,
    trimMetalness: 0.12,
    trimRoughness: 0.42,
    powerOnColor: 0x9d174d,
    powerOffColor: 0x701a3c,
    powerLedOnColor: 0xfda4af,
    powerLedOnEmissive: 0xe11d48,
    ejectCapColor: 0xbe185d,
    ejectCapEmissive: 0x500724,
    accentLedColor: 0x9d174d,
    showInternalPcb: false,
    pcbTraceGlowColor: 0x84cc16,
    showStealthGoldRing: false,
    showDmgDotGrille: true,
  },
  'pro-studio': {
    id: 'pro-studio',
    name: 'PRO STUDIO BRUSHED',
    shortName: 'PRO STUDIO',
    subtitle: 'MACHINED TITANIUM REFERENCE DECK',
    badgeTitle: 'RETRODOCK PRO',
    badgeSub: 'CNC TITANIUM // STUDIO REFERENCE',
    accentCss: '#f59e0b',
    stripeCss: ['#f59e0b', '#fbbf24', '#94a3b8'],
    legendTextCss: '#f1f5f9',
    legendSubCss: '#f59e0b',
    shellColor: 0x2b303a,
    shellRoughness: 0.3,
    shellMetalness: 0.86,
    shellClearcoat: 0.25,
    shellClearcoatRoughness: 0.28,
    shellTranslucent: false,
    shellOpacity: 1.0,
    useBrushedMetalBump: true,
    bumpScale: 0.0009,
    cowlColor: 0x1e222b,
    cowlRoughness: 0.32,
    cowlMetalness: 0.82,
    frontPlateColor: 0x151820,
    frontPlateRoughness: 0.34,
    frontPlateMetalness: 0.88,
    flapColor: 0x111319,
    trimColor: 0xcbd5e1,
    trimMetalness: 0.96,
    trimRoughness: 0.18,
    powerOnColor: 0xd97706,
    powerOffColor: 0x78350f,
    powerLedOnColor: 0xfde68a,
    powerLedOnEmissive: 0xf59e0b,
    ejectCapColor: 0x94a3b8,
    ejectCapEmissive: 0x334155,
    accentLedColor: 0xf59e0b,
    showInternalPcb: false,
    pcbTraceGlowColor: 0xf59e0b,
    showStealthGoldRing: false,
    showDmgDotGrille: false,
  },
};

const STORAGE_THEME_KEY = 'retrodock_console_theme';
const STORAGE_AUTOMATCH_KEY = 'retrodock_console_automatch';

/**
 * Maps a cartridge core/platform style to its iconic matching console aesthetic
 * when "AUTO-MATCH CORE" is enabled on the A/V Control Tower.
 */
export function getAutoMatchThemeForCartridge(
  style: CartridgeStyle,
): ConsoleThemeId {
  switch (style) {
    case 'snes':
    case 'nes':
      return 'snes-classic';
    case 'gba':
    case 'gbc':
      return 'handheld-dmg';
    case 'megadrive':
      return 'stealth-16bit';
    case 'pclink':
      return 'atomic-cyberpunk';
    default:
      return 'pro-studio';
  }
}

/**
 * Manages the active modular 3D Console Shell Theme, Auto-Match Core overrides,
 * and persistent user preference in `localStorage`.
 */
export class ConsoleThemeManager {
  private userThemeId: ConsoleThemeId = 'snes-classic';
  private autoMatchEnabled = false;
  private autoMatchedThemeId: ConsoleThemeId | null = null;
  private readonly listeners = new Set<
    (spec: ConsoleThemeSpec, isAutoMatched: boolean) => void
  >();

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage(): void {
    try {
      const savedTheme = localStorage.getItem(STORAGE_THEME_KEY);
      if (
        savedTheme &&
        (CONSOLE_THEME_ORDER as readonly string[]).includes(savedTheme)
      ) {
        this.userThemeId = savedTheme as ConsoleThemeId;
      }
      const savedAuto = localStorage.getItem(STORAGE_AUTOMATCH_KEY);
      if (savedAuto !== null) {
        this.autoMatchEnabled = savedAuto === 'true';
      }
    } catch {
      // Ignore storage restrictions
    }
  }

  private persist(): void {
    try {
      localStorage.setItem(STORAGE_THEME_KEY, this.userThemeId);
      localStorage.setItem(
        STORAGE_AUTOMATCH_KEY,
        this.autoMatchEnabled ? 'true' : 'false',
      );
    } catch {
      // Ignore storage restrictions
    }
  }

  getUserThemeId(): ConsoleThemeId {
    return this.userThemeId;
  }

  isAutoMatchEnabled(): boolean {
    return this.autoMatchEnabled;
  }

  isCurrentlyAutoMatched(): boolean {
    return this.autoMatchEnabled && this.autoMatchedThemeId !== null;
  }

  getEffectiveTheme(): ConsoleThemeSpec {
    const id =
      this.autoMatchEnabled && this.autoMatchedThemeId
        ? this.autoMatchedThemeId
        : this.userThemeId;
    return CONSOLE_THEMES[id];
  }

  setUserTheme(id: ConsoleThemeId): ConsoleThemeSpec {
    this.userThemeId = id;
    // Manual theme selection overrides any active cartridge match until next insert
    this.autoMatchedThemeId = null;
    this.persist();
    const spec = this.getEffectiveTheme();
    this.emit();
    return spec;
  }

  cycleUserTheme(direction: 1 | -1 = 1): ConsoleThemeSpec {
    const currentId = this.getEffectiveTheme().id;
    const idx = CONSOLE_THEME_ORDER.indexOf(currentId);
    const nextIdx =
      (idx + direction + CONSOLE_THEME_ORDER.length) %
      CONSOLE_THEME_ORDER.length;
    return this.setUserTheme(CONSOLE_THEME_ORDER[nextIdx]);
  }

  setAutoMatchEnabled(
    enabled: boolean,
    activeCartridgeStyle: CartridgeStyle | null = null,
  ): ConsoleThemeSpec {
    this.autoMatchEnabled = enabled;
    if (enabled && activeCartridgeStyle) {
      this.autoMatchedThemeId =
        getAutoMatchThemeForCartridge(activeCartridgeStyle);
    } else if (!enabled) {
      this.autoMatchedThemeId = null;
    }
    this.persist();
    const spec = this.getEffectiveTheme();
    this.emit();
    return spec;
  }

  /** Called when a cartridge snaps into the console slot. */
  notifyCartridgeInserted(style: CartridgeStyle): boolean {
    if (!this.autoMatchEnabled) return false;
    const target = getAutoMatchThemeForCartridge(style);
    const prevEffective = this.getEffectiveTheme().id;
    this.autoMatchedThemeId = target;
    if (prevEffective !== target) {
      this.emit();
      return true;
    }
    this.emit();
    return false;
  }

  /** Called when the cartridge is ejected or removed from the slot. */
  notifyCartridgeEjected(): boolean {
    if (!this.autoMatchedThemeId) return false;
    const prevEffective = this.getEffectiveTheme().id;
    this.autoMatchedThemeId = null;
    this.emit();
    return prevEffective !== this.userThemeId;
  }

  onChange(
    listener: (spec: ConsoleThemeSpec, isAutoMatched: boolean) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const spec = this.getEffectiveTheme();
    const autoMatched = this.isCurrentlyAutoMatched();
    for (const listener of this.listeners) {
      listener(spec, autoMatched);
    }
  }
}
