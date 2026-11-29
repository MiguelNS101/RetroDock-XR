export type EnvironmentMood = 'passthrough' | 'dark-void' | 'warm-90s';

export type CartridgeId = string;

export type CartridgeStyle =
  | 'snes'
  | 'gba'
  | 'gbc'
  | 'megadrive'
  | 'nes'
  | 'pclink';

export type CoreName =
  | 'snes9x'
  | 'mgba'
  | 'gambatte'
  | 'genesis_plus_gx'
  | 'fceumm';

export type CartridgeState =
  | 'rack'
  | 'held'
  | 'dynamic'
  | 'snapping'
  | 'inserted'
  | 'ejected'
  | 'returning';

export type MemoryCardSlot = 1 | 2;
export type MemoryCardId = string;

export type ConsoleThemeId =
  | 'snes-classic'
  | 'atomic-cyberpunk'
  | 'stealth-16bit'
  | 'handheld-dmg'
  | 'pro-studio';

export interface StoredMemoryCardRecord {
  id: MemoryCardId;
  label: string;
  colorHex: string;
  createdAt: number;
}

export interface CartridgeSpec {
  id: CartridgeId;
  title: string;
  shortTitle: string;
  consoleBadge: string;
  coreTag: string;
  style: CartridgeStyle;
  shellColor: number;
  shellHex: string;
  accentColor: number;
  accentHex: string;
  secondaryHex: string;
  stripeColors: [string, string, string];
  rackIndex: number;
  translucent?: boolean;
  pcbGlowHex?: string;
  /** True when loaded from user ROM file / IndexedDB. */
  isImported?: boolean;
  core?: CoreName;
  extension?: string;
  romBlob?: Blob;
  /** Optional cached game box-art cover image blob from IndexedDB / Libretro CDN. */
  coverBlob?: Blob;
}

export interface StoredRomRecord {
  id: string;
  title: string;
  consoleType: CartridgeStyle;
  core: CoreName;
  extension: string;
  romBlob: Blob;
  coverBlob?: Blob;
  shellColor: number;
  createdAt: number;
}

export interface StoredSaveRecord {
  id: string; // `${romId}_${memoryCardId}`
  romId: string;
  memoryCardId: MemoryCardId;
  /** Legacy slot field retained optionally for migration of v1 records. */
  slot?: MemoryCardSlot;
  stateBlob: Blob;
  sramBlob?: Blob;
  updatedAt: number;
}

export interface DetectedRomInfo {
  consoleType: Exclude<CartridgeStyle, 'pclink'>;
  core: CoreName;
  extension: string;
  shellColor: number;
  shellHex: string;
  accentColor: number;
  accentHex: string;
  secondaryHex: string;
  stripeColors: [string, string, string];
  consoleBadge: string;
  coreTag: string;
  translucent?: boolean;
}

export const CARTRIDGE_SPECS: readonly CartridgeSpec[] = [
  {
    id: 'chrono',
    title: 'CHRONO TRIGGER',
    shortTitle: 'CHRONO TRIGGER',
    consoleBadge: 'SUPER 16-BIT',
    coreTag: 'SNES-16',
    style: 'snes',
    shellColor: 0xb7bcc5,
    shellHex: '#b7bcc5',
    accentColor: 0x3b82f6,
    accentHex: '#3b82f6',
    secondaryHex: '#f59e0b',
    stripeColors: ['#2563eb', '#ef4444', '#facc15'],
    rackIndex: 0,
  },
  {
    id: 'metroid',
    title: 'METROID FUSION',
    shortTitle: 'METROID FUSION',
    consoleBadge: 'ADVANCE 32',
    coreTag: 'GBA-32',
    style: 'gba',
    shellColor: 0x3c4092,
    shellHex: '#3c4092',
    accentColor: 0x06b6d4,
    accentHex: '#06b6d4',
    secondaryHex: '#ec4899',
    stripeColors: ['#06b6d4', '#a855f7', '#f43f5e'],
    rackIndex: 1,
  },
  {
    id: 'sonic',
    title: 'SONIC 3 & KNUCKLES',
    shortTitle: 'SONIC 3 & KNUCKLES',
    consoleBadge: 'MEGA 16-BIT',
    coreTag: 'MD-16',
    style: 'megadrive',
    shellColor: 0x1d2027,
    shellHex: '#1d2027',
    accentColor: 0xef4444,
    accentHex: '#ef4444',
    secondaryHex: '#38bdf8',
    stripeColors: ['#ef4444', '#facc15', '#2563eb'],
    rackIndex: 2,
  },
  {
    id: 'pclink',
    title: 'PC LINK STREAM',
    shortTitle: 'PC LINK STREAM',
    consoleBadge: 'XR-LINK MODULE',
    coreTag: 'PC-LINK 120HZ',
    style: 'pclink',
    shellColor: 0x733fb8,
    shellHex: '#733fb8',
    accentColor: 0xff6b1a,
    accentHex: '#ff6b1a',
    secondaryHex: '#22d3ee',
    stripeColors: ['#ff6b1a', '#a855f7', '#22d3ee'],
    rackIndex: 3,
    translucent: true,
    pcbGlowHex: '#ff6b1a',
  },
] as const;

export const ENV_MOOD_ORDER: readonly EnvironmentMood[] = [
  'passthrough',
  'dark-void',
  'warm-90s',
] as const;

export const ENV_MOOD_LABELS: Record<EnvironmentMood, string> = {
  passthrough: 'Passthrough (MR)',
  'dark-void': 'Dark Retro Void',
  'warm-90s': 'Warm 90s Room',
};

export function getPlatformVisualMeta(
  consoleType: CartridgeStyle,
  extension = '.sfc',
): DetectedRomInfo {
  switch (consoleType) {
    case 'gba':
      return {
        consoleType: 'gba',
        core: 'mgba',
        extension,
        shellColor: 0x3c4092,
        shellHex: '#3c4092',
        accentColor: 0x06b6d4,
        accentHex: '#06b6d4',
        secondaryHex: '#38bdf8',
        stripeColors: ['#06b6d4', '#6366f1', '#ec4899'],
        consoleBadge: 'ADVANCE 32',
        coreTag: 'mGBA',
      };
    case 'gbc':
      return {
        consoleType: 'gbc',
        core: 'gambatte',
        extension,
        shellColor: 0x7e4bc4,
        shellHex: '#7e4bc4',
        accentColor: 0xc084fc,
        accentHex: '#c084fc',
        secondaryHex: '#34d399',
        stripeColors: ['#a855f7', '#34d399', '#facc15'],
        consoleBadge: 'GAME BOY COLOR',
        coreTag: 'GAMBATTE',
        translucent: true,
      };
    case 'megadrive':
      return {
        consoleType: 'megadrive',
        core: 'genesis_plus_gx',
        extension,
        shellColor: 0x1d2027,
        shellHex: '#1d2027',
        accentColor: 0xef4444,
        accentHex: '#ef4444',
        secondaryHex: '#38bdf8',
        stripeColors: ['#ef4444', '#facc15', '#3b82f6'],
        consoleBadge: 'MEGA 16-BIT',
        coreTag: 'GENESIS+',
      };
    case 'nes':
      return {
        consoleType: 'nes',
        core: 'fceumm',
        extension,
        shellColor: 0xc7ced6,
        shellHex: '#c7ced6',
        accentColor: 0xdc2626,
        accentHex: '#dc2626',
        secondaryHex: '#f87171',
        stripeColors: ['#dc2626', '#1e293b', '#94a3b8'],
        consoleBadge: 'CLASSIC 8-BIT',
        coreTag: 'FCEUMM',
      };
    case 'snes':
    default:
      return {
        consoleType: 'snes',
        core: 'snes9x',
        extension,
        shellColor: 0xb7bcc5,
        shellHex: '#b7bcc5',
        accentColor: 0x6366f1,
        accentHex: '#6366f1',
        secondaryHex: '#f59e0b',
        stripeColors: ['#4f46e5', '#ef4444', '#facc15'],
        consoleBadge: 'SUPER 16-BIT',
        coreTag: 'SNES9X',
      };
  }
}

export function detectRomExtension(ext: string): DetectedRomInfo | null {
  const normalized = ext.toLowerCase();
  if (normalized === '.sfc' || normalized === '.smc') {
    return getPlatformVisualMeta('snes', normalized);
  }
  if (normalized === '.gba') {
    return getPlatformVisualMeta('gba', normalized);
  }
  if (normalized === '.gb' || normalized === '.gbc') {
    return getPlatformVisualMeta('gbc', normalized);
  }
  if (normalized === '.md' || normalized === '.gen' || normalized === '.sms') {
    return getPlatformVisualMeta('megadrive', normalized);
  }
  if (normalized === '.nes') {
    return getPlatformVisualMeta('nes', normalized);
  }
  return null;
}

/**
 * Peeks inside a ZIP file's first local file header to detect the inner ROM extension
 * without requiring external ZIP libraries.
 */
export async function detectRomPlatformFromFile(
  file: File,
): Promise<DetectedRomInfo> {
  const name = file.name;
  const dotIdx = name.lastIndexOf('.');
  const ext = dotIdx >= 0 ? name.slice(dotIdx).toLowerCase() : '';

  const direct = detectRomExtension(ext);
  if (direct) return direct;

  if (ext === '.zip') {
    try {
      const headerSlice = await file.slice(0, 512).arrayBuffer();
      const view = new DataView(headerSlice);
      // ZIP local file header signature: 0x04034b50
      if (headerSlice.byteLength >= 30 && view.getUint32(0, true) === 0x04034b50) {
        const nameLen = view.getUint16(26, true);
        if (nameLen > 0 && 30 + nameLen <= headerSlice.byteLength) {
          const innerName = new TextDecoder().decode(
            new Uint8Array(headerSlice, 30, nameLen),
          );
          const innerDot = innerName.lastIndexOf('.');
          if (innerDot >= 0) {
            const innerExt = innerName.slice(innerDot).toLowerCase();
            const detected = detectRomExtension(innerExt);
            if (detected) {
              return { ...detected, extension: '.zip' };
            }
          }
        }
      }
    } catch {
      // Fallback to filename keyword heuristic below
    }

    const lower = name.toLowerCase();
    if (/\b(gba|advance)\b/.test(lower)) return getPlatformVisualMeta('gba', '.zip');
    if (/\b(gbc|gb|gameboy)\b/.test(lower)) return getPlatformVisualMeta('gbc', '.zip');
    if (/\b(md|gen|genesis|megadrive|sms)\b/.test(lower)) {
      return getPlatformVisualMeta('megadrive', '.zip');
    }
    if (/\b(nes|famicom)\b/.test(lower)) return getPlatformVisualMeta('nes', '.zip');
    return getPlatformVisualMeta('snes', '.zip');
  }

  return getPlatformVisualMeta('snes', ext || '.sfc');
}

/**
 * Normalizes a ROM or ZIP filename into a clean game title suitable for box-art
 * lookups (e.g. `"Chrono Trigger (USA) [!].zip"` -> `"Chrono Trigger"`).
 */
export function normalizeGameTitle(filename: string): string {
  const baseName = filename.split(/[/\\]/).pop() ?? filename;
  const withoutExt = baseName.replace(/\.[^/.]+$/, '');
  const cleaned = withoutExt
    .replace(/\([^)]*\)/g, '') // strip region/revision tags like (USA), (Europe), (Rev 1)
    .replace(/\[[^\]]*\]/g, '') // strip dump tags like [!], [h1]
    .replace(/\{[^}]*\}/g, '') // strip curly metadata tags
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || withoutExt.trim();
}

export function formatRomTitle(filename: string): string {
  const cleaned = normalizeGameTitle(filename)
    .replace(/-+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'UNTITLED ROM').toUpperCase().slice(0, 32);
}

export function storedRomToCartridgeSpec(
  record: StoredRomRecord,
  rackIndex: number,
): CartridgeSpec {
  const meta = getPlatformVisualMeta(record.consoleType, record.extension);
  return {
    id: record.id,
    title: record.title,
    shortTitle: record.title.slice(0, 22),
    consoleBadge: meta.consoleBadge,
    coreTag: meta.coreTag,
    style: record.consoleType,
    shellColor: record.shellColor,
    shellHex: meta.shellHex,
    accentColor: meta.accentColor,
    accentHex: meta.accentHex,
    secondaryHex: meta.secondaryHex,
    stripeColors: meta.stripeColors,
    rackIndex,
    translucent: meta.translucent,
    isImported: true,
    core: record.core,
    extension: record.extension,
    romBlob: record.romBlob,
    coverBlob: record.coverBlob,
  };
}
