import {
  detectRomExtension,
  formatRomTitle,
  normalizeGameTitle,
  type CartridgeStyle,
  type DetectedRomInfo,
} from '../types.ts';

const JSZIP_CDN_URL = 'https://esm.sh/jszip';
const LIBRETRO_THUMBNAILS_BASE = 'https://thumbnails.libretro.com';
const BOX_ART_TIMEOUT_MS = 4000;
const MAX_CACHED_COVER_DIM = 512;

export const SUPPORTED_ROM_EXTENSIONS = [
  '.sfc',
  '.smc',
  '.gba',
  '.gb',
  '.gbc',
  '.md',
  '.gen',
  '.sms',
  '.nes',
] as const;

interface JsZipEntry {
  name: string;
  dir: boolean;
  async(type: 'blob'): Promise<Blob>;
}

interface JsZipArchive {
  files: Record<string, JsZipEntry>;
}

interface JsZipStatic {
  loadAsync(data: Blob | ArrayBuffer | Uint8Array): Promise<JsZipArchive>;
}

export interface ExtractedRomPayload {
  romBlob: Blob;
  detected: DetectedRomInfo;
  innerFileName: string;
  cleanTitle: string;
  displayTitle: string;
  extractedFromZip: boolean;
}

let jsZipPromise: Promise<JsZipStatic> | null = null;

async function loadJsZip(): Promise<JsZipStatic> {
  if (!jsZipPromise) {
    jsZipPromise = (async () => {
      const mod = (await import(
        /* @vite-ignore */ JSZIP_CDN_URL
      )) as unknown as { default?: JsZipStatic } & Partial<JsZipStatic>;
      const ctor = mod.default ?? mod;
      if (!ctor || typeof ctor.loadAsync !== 'function') {
        throw new Error('Failed to load JSZip module from CDN.');
      }
      return ctor as JsZipStatic;
    })().catch((err) => {
      jsZipPromise = null;
      throw err;
    });
  }
  return jsZipPromise;
}

function getFileExtension(filePath: string): string {
  const baseName = filePath.split(/[/\\]/).pop() ?? filePath;
  const dotIdx = baseName.lastIndexOf('.');
  return dotIdx >= 0 ? baseName.slice(dotIdx).toLowerCase() : '';
}

function getBaseName(filePath: string): string {
  return filePath.split(/[/\\]/).pop() ?? filePath;
}

function isSkippableZipEntry(entry: JsZipEntry): boolean {
  if (entry.dir) return true;
  const normalized = entry.name.replace(/\\/g, '/');
  if (normalized.startsWith('__MACOSX/') || normalized.includes('/__MACOSX/')) {
    return true;
  }
  const base = getBaseName(normalized);
  return base.startsWith('.') || base.startsWith('._');
}

/**
 * Extracts a playable uncompressed ROM `Blob` and exact platform/core metadata
 * from either a raw ROM file or a `.zip` archive (using JSZip in memory).
 */
export async function extractRomFromFile(
  file: File,
): Promise<ExtractedRomPayload> {
  const outerExt = getFileExtension(file.name);

  if (outerExt === '.zip') {
    const JSZip = await loadJsZip();
    const archive = await JSZip.loadAsync(file);

    const entries = Object.values(archive.files);
    let matchedEntry: JsZipEntry | null = null;
    let matchedDetected: DetectedRomInfo | null = null;

    for (const entry of entries) {
      if (isSkippableZipEntry(entry)) continue;
      const innerExt = getFileExtension(entry.name);
      const detected = detectRomExtension(innerExt);
      if (detected) {
        matchedEntry = entry;
        matchedDetected = detected;
        break;
      }
    }

    if (!matchedEntry || !matchedDetected) {
      throw new Error(
        `No supported ROM (${SUPPORTED_ROM_EXTENSIONS.join(', ')}) found inside "${file.name}".`,
      );
    }

    const extractedBlob = await matchedEntry.async('blob');
    const romBlob =
      extractedBlob.type === 'application/octet-stream'
        ? extractedBlob
        : extractedBlob.slice(0, extractedBlob.size, 'application/octet-stream');

    const innerBase = getBaseName(matchedEntry.name);
    const cleanTitle =
      normalizeGameTitle(innerBase) || normalizeGameTitle(file.name);
    const displayTitle = formatRomTitle(innerBase || file.name);

    return {
      romBlob,
      detected: matchedDetected,
      innerFileName: innerBase,
      cleanTitle,
      displayTitle,
      extractedFromZip: true,
    };
  }

  const detected = detectRomExtension(outerExt);
  if (!detected) {
    throw new Error(`Unsupported ROM format "${outerExt || file.name}".`);
  }

  const romBlob = file.slice(0, file.size, 'application/octet-stream');
  const cleanTitle = normalizeGameTitle(file.name);
  const displayTitle = formatRomTitle(file.name);

  return {
    romBlob,
    detected,
    innerFileName: file.name,
    cleanTitle,
    displayTitle,
    extractedFromZip: false,
  };
}

/**
 * Maps RetroDock console families to their Libretro Thumbnails repository folder.
 */
function getLibretroFolder(consoleType: CartridgeStyle): string | null {
  switch (consoleType) {
    case 'snes':
      return 'Nintendo%20-%20Super%20Nintendo%20Entertainment%20System';
    case 'gba':
      return 'Nintendo%20-%20Game%20Boy%20Advance';
    case 'gbc':
      return 'Nintendo%20-%20Game%20Boy%20Color';
    case 'megadrive':
      return 'Sega%20-%20Mega%20Drive%20-%20Genesis';
    case 'nes':
      return 'Nintendo%20-%20Nintendo%20Entertainment%20System';
    default:
      return null;
  }
}

/**
 * Loads an image URL with `crossOrigin = "anonymous"` and a strict deadline,
 * converting the loaded bitmap to a compact PNG `Blob` for offline IndexedDB caching.
 */
function loadImageAsBlob(url: string, timeoutMs: number): Promise<Blob | null> {
  if (timeoutMs <= 80) return Promise.resolve(null);

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    let settled = false;
    const finish = (blob: Blob | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(blob);
    };

    const timer = window.setTimeout(() => {
      // Cancel in-flight image decode on timeout
      img.src = '';
      finish(null);
    }, timeoutMs);

    img.onload = () => {
      if (settled) return;
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (w <= 0 || h <= 0) {
        finish(null);
        return;
      }

      try {
        const scale = Math.min(1, MAX_CACHED_COVER_DIM / Math.max(w, h));
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, targetW, targetH);

        canvas.toBlob(
          (blob) => {
            finish(blob);
          },
          'image/png',
        );
      } catch {
        // SecurityError if CORS tainted canvas or encode error
        finish(null);
      }
    };

    img.onerror = () => {
      finish(null);
    };

    img.src = url;
  });
}

/**
 * Attempts an asynchronous box-art fetch from the public Libretro Thumbnails
 * CDN with `crossOrigin = "anonymous"` and a strict 4-second overall timeout.
 *
 * Returns a PNG `Blob` ready for IndexedDB caching, or `null` when offline or
 * when no matching box art is available.
 */
export async function fetchBoxArtCoverBlob(
  cleanTitle: string,
  consoleType: CartridgeStyle,
  extension?: string,
): Promise<Blob | null> {
  const trimmed = cleanTitle.trim();
  if (!trimmed) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }

  const primaryFolder = getLibretroFolder(consoleType);
  if (!primaryFolder) return null;

  // Libretro sanitizes certain punctuation (`&`, `:`, `/`, `*`, `?`, `"`, `<`, `>`, `|`) to `_`
  const sanitized = trimmed.replace(/[&*/:`<>?\\|"]/g, '_');

  // Build prioritized candidate URLs within a single shared 4-second timeout budget:
  // 1. Exact clean title per spec
  // 2. Libretro region-tagged variants (common in Named_Boxarts)
  // 3. Original Game Boy folder fallback when `.gb` ROM has no GBC folder match
  const candidateUrls: string[] = [];
  const pushUnique = (folder: string, titleCandidate: string) => {
    const url = `${LIBRETRO_THUMBNAILS_BASE}/${folder}/Named_Boxarts/${encodeURIComponent(titleCandidate)}.png`;
    if (!candidateUrls.includes(url)) {
      candidateUrls.push(url);
    }
  };

  pushUnique(primaryFolder, trimmed);
  if (sanitized !== trimmed) {
    pushUnique(primaryFolder, sanitized);
  }
  pushUnique(primaryFolder, `${sanitized} (USA)`);
  pushUnique(primaryFolder, `${sanitized} (USA, Europe)`);
  pushUnique(primaryFolder, `${sanitized} (Europe)`);
  pushUnique(primaryFolder, `${sanitized} (World)`);

  if (consoleType === 'gbc' && extension?.toLowerCase() === '.gb') {
    const gbFolder = 'Nintendo%20-%20Game%20Boy';
    pushUnique(gbFolder, trimmed);
    pushUnique(gbFolder, `${sanitized} (USA)`);
    pushUnique(gbFolder, `${sanitized} (USA, Europe)`);
  }

  const deadline = performance.now() + BOX_ART_TIMEOUT_MS;

  for (const url of candidateUrls) {
    const remainingMs = Math.floor(deadline - performance.now());
    if (remainingMs <= 120) break;

    const blob = await loadImageAsBlob(url, remainingMs);
    if (blob) {
      return blob;
    }
  }

  return null;
}
