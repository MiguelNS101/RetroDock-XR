import * as THREE from 'three';
import type { ConsoleThemeSpec } from '../console/ConsoleThemeManager.ts';
import type { CartridgeSpec } from '../types.ts';

function configureColorTexture(
  canvas: HTMLCanvasElement,
  _anisotropy = 1,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function createSeededRandom(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function getSourceDimensions(source: CanvasImageSource): {
  width: number;
  height: number;
} {
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return { width: source.naturalWidth || source.width, height: source.naturalHeight || source.height };
  }
  if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
    return { width: source.width, height: source.height };
  }
  if (typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement) {
    return { width: source.width, height: source.height };
  }
  return { width: 512, height: 512 };
}

/**
 * Draws subtle vintage paper grain & light edge wear onto a cartridge sticker canvas.
 */
function drawRetroWearOverlay(
  ctx: CanvasRenderingContext2D,
  seed: number,
  intensity = 1,
): void {
  const rand = createSeededRandom(seed ^ 0x9e3779b9);

  // Fine printed-label micro-speckle grain
  const specks = Math.floor(320 * intensity);
  for (let i = 0; i < specks; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const r = 0.7 + rand() * 1.4;
    const bright = rand() > 0.48;
    const alpha = (0.025 + rand() * 0.045) * intensity;
    ctx.fillStyle = bright
      ? `rgba(255,255,255,${alpha.toFixed(3)})`
      : `rgba(0,0,0,${(alpha * 1.35).toFixed(3)})`;
    ctx.fillRect(x, y, r, r);
  }

  // Subtle horizontal print-press sheen streaks
  ctx.strokeStyle = `rgba(255,255,255,${(0.03 * intensity).toFixed(3)})`;
  ctx.lineWidth = 1;
  for (let i = 0; i < 6; i++) {
    const y = 76 + rand() * 380;
    const x = 16 + rand() * 120;
    const len = 80 + rand() * 240;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(Math.min(496, x + len), y);
    ctx.stroke();
  }

  // Gentle edge vignette + light corner scuff highlights
  const vignette = ctx.createRadialGradient(256, 256, 150, 256, 256, 355);
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(1, `rgba(4,6,12,${(0.32 * intensity).toFixed(3)})`);
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, 512, 512);
}

/**
 * Renders either a fetched game box-art cover OR stylized procedural retro art
 * onto the 512x512 cartridge front sticker canvas.
 */
export function drawCartridgeFrontArt(
  canvas: HTMLCanvasElement,
  spec: CartridgeSpec,
  coverImage?: CanvasImageSource | null,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, 512, 512);

  // ---------------------------------------------------------------------------
  // 1. REAL BOX-ART COVER MODE (Libretro CDN / Offline IndexedDB cache)
  // ---------------------------------------------------------------------------
  if (coverImage) {
    const { width: srcW, height: srcH } = getSourceDimensions(coverImage);
    if (srcW > 0 && srcH > 0) {
      // Authentic dark molded plastic sticker base
      ctx.fillStyle = '#0a0e18';
      ctx.fillRect(0, 0, 512, 512);

      // Subtle side plastic frame trim tinted with console accent
      ctx.fillStyle = spec.accentHex;
      ctx.fillRect(0, 0, 10, 512);
      ctx.fillRect(502, 0, 10, 512);

      // Compact top console branding header strip
      ctx.fillStyle = '#090d16';
      ctx.fillRect(10, 0, 492, 56);
      ctx.fillStyle = spec.accentHex;
      ctx.fillRect(10, 53, 492, 4);

      ctx.font = '900 20px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(spec.consoleBadge, 24, 28);

      ctx.font = '800 16px monospace';
      ctx.fillStyle = spec.secondaryHex;
      ctx.textAlign = 'right';
      ctx.fillText(spec.coreTag, 488, 28);

      // Main box-art print window
      const frameX = 18;
      const frameY = 64;
      const frameW = 476;
      const frameH = 382;

      ctx.save();
      ctx.beginPath();
      ctx.rect(frameX, frameY, frameW, frameH);
      ctx.clip();

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      // Ambient blurred-look cover backdrop so non-square box art blends organically
      const coverScale = Math.max(frameW / srcW, frameH / srcH);
      const bgDrawW = srcW * coverScale;
      const bgDrawH = srcH * coverScale;
      ctx.save();
      ctx.globalAlpha = 0.34;
      ctx.drawImage(
        coverImage,
        frameX + (frameW - bgDrawW) * 0.5,
        frameY + (frameH - bgDrawH) * 0.5,
        bgDrawW,
        bgDrawH,
      );
      ctx.restore();

      // Subtle dark scrim over backdrop so primary cover art pops crisply
      ctx.fillStyle = 'rgba(7, 10, 18, 0.48)';
      ctx.fillRect(frameX, frameY, frameW, frameH);

      // Primary crisp box-art placement: fill if near-square, otherwise full contain
      const srcAspect = srcW / srcH;
      const frameAspect = frameW / frameH;
      const aspectRatioDelta = Math.max(
        srcAspect / frameAspect,
        frameAspect / srcAspect,
      );
      const useCover = aspectRatioDelta <= 1.24;
      const drawScale = useCover
        ? Math.max(frameW / srcW, frameH / srcH)
        : Math.min((frameW - 14) / srcW, (frameH - 12) / srcH);
      const drawW = srcW * drawScale;
      const drawH = srcH * drawScale;
      const drawX = frameX + (frameW - drawW) * 0.5;
      const drawY = frameY + (frameH - drawH) * 0.5;

      // Soft drop shadow behind contained box art
      if (!useCover) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.fillRect(drawX + 5, drawY + 6, drawW, drawH);
      }

      ctx.drawImage(coverImage, drawX, drawY, drawW, drawH);

      // Subtle glossy sticker highlight band across upper-left corner
      const sheen = ctx.createLinearGradient(frameX, frameY, frameX + 260, frameY + 220);
      sheen.addColorStop(0, 'rgba(255,255,255,0.13)');
      sheen.addColorStop(0.45, 'rgba(255,255,255,0.03)');
      sheen.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(frameX, frameY, frameW, frameH);

      ctx.restore();

      // Crisp inner bezel border around the box-art window
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 3;
      ctx.strokeRect(frameX + 1.5, frameY + 1.5, frameW - 3, frameH - 3);

      // Compact bottom cartridge footer strip with clean title + ROM seal
      ctx.fillStyle = '#090d16';
      ctx.fillRect(10, 452, 492, 54);
      ctx.fillStyle = spec.accentHex;
      ctx.fillRect(10, 452, 492, 3);

      ctx.font = '800 20px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(spec.title.slice(0, 26), 24, 480);

      // Verified box-art seal badge
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath();
      ctx.arc(472, 480, 17, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#090d16';
      ctx.font = '900 10px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('ROM', 472, 481);

      // Authentic outer cartridge sticker lip border
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, 504, 504);
      return;
    }
  }

  // ---------------------------------------------------------------------------
  // 2. STYLIZED PROCEDURAL ARTWORK (Showcase Carts + Imported ROM Fallback)
  // ---------------------------------------------------------------------------
  const seed = hashString(`${spec.title}:${spec.style}`);
  const hue1 = seed % 360;
  const hue2 = (hue1 + 52 + ((seed >> 4) % 74)) % 360;
  const accentColorA = spec.isImported ? `hsl(${hue1}, 82%, 60%)` : spec.accentHex;
  const accentColorB = spec.isImported ? `hsl(${hue2}, 88%, 64%)` : spec.secondaryHex;

  // Base background gradient tailored per cartridge / title hash
  const bg = ctx.createLinearGradient(0, 0, 512, 512);
  if (spec.id === 'chrono') {
    bg.addColorStop(0, '#0f172a');
    bg.addColorStop(0.55, '#1e3a8a');
    bg.addColorStop(1, '#312e81');
  } else if (spec.id === 'metroid') {
    bg.addColorStop(0, '#090d1f');
    bg.addColorStop(0.5, '#1e1b4b');
    bg.addColorStop(1, '#083344');
  } else if (spec.id === 'sonic') {
    bg.addColorStop(0, '#111827');
    bg.addColorStop(0.5, '#1d4ed8');
    bg.addColorStop(1, '#7f1d1d');
  } else if (spec.id === 'pclink') {
    bg.addColorStop(0, '#180c2e');
    bg.addColorStop(0.5, '#2e1065');
    bg.addColorStop(1, '#0f172a');
  } else {
    bg.addColorStop(0, `hsl(${hue1}, 58%, 16%)`);
    bg.addColorStop(0.52, `hsl(${hue2}, 62%, 24%)`);
    bg.addColorStop(1, `hsl(${hue1}, 42%, 9%)`);
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle retro halftone dot matrix background
  ctx.fillStyle = 'rgba(255,255,255,0.055)';
  for (let y = 12; y < 512; y += 16) {
    for (let x = 12; x < 512; x += 16) {
      ctx.beginPath();
      ctx.arc(x, y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Diagonal retro racing stripes across upper-right corner
  const stripes = spec.isImported
    ? [accentColorA, accentColorB, spec.stripeColors[0]]
    : spec.stripeColors;
  ctx.save();
  ctx.translate(310, -40);
  ctx.rotate(Math.PI / 5.5);
  stripes.forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.fillRect(i * 34, 0, 26, 560);
  });
  ctx.restore();

  // Top console system badge header bar
  ctx.fillStyle = 'rgba(8, 10, 18, 0.9)';
  ctx.fillRect(0, 0, 512, 74);
  ctx.fillStyle = accentColorA;
  ctx.fillRect(0, 70, 512, 5);

  ctx.font = '900 24px "Segoe UI", Roboto, sans-serif';
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(spec.consoleBadge, 24, 38);

  // Core badge stamp
  ctx.font = '700 18px monospace';
  ctx.fillStyle = accentColorB;
  ctx.textAlign = 'right';
  ctx.fillText(spec.coreTag, 488, 38);

  // Center stylized vector emblem unique to each title
  ctx.save();
  ctx.translate(256, 224);
  if (spec.id === 'chrono') {
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(0, 0, 96, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(0, 0, 74, 0, Math.PI * 2);
    ctx.stroke();

    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = i % 3 === 0 ? 5 : 2.5;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 62, Math.sin(a) * 62);
      ctx.lineTo(Math.cos(a) * 82, Math.sin(a) * 82);
      ctx.stroke();
    }
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-34, -46);
    ctx.moveTo(0, 0);
    ctx.lineTo(48, -14);
    ctx.stroke();
    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.arc(0, 0, 10, 0, Math.PI * 2);
    ctx.fill();
  } else if (spec.id === 'metroid') {
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(0, 0, 96, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#06b6d4';
    ctx.beginPath();
    ctx.moveTo(-78, -22);
    ctx.lineTo(-26, -34);
    ctx.lineTo(0, -16);
    ctx.lineTo(26, -34);
    ctx.lineTo(78, -22);
    ctx.lineTo(54, 34);
    ctx.lineTo(0, 16);
    ctx.lineTo(-54, 34);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ecfeff';
    ctx.beginPath();
    ctx.moveTo(-62, -16);
    ctx.lineTo(-24, -24);
    ctx.lineTo(-42, 6);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#f43f5e';
    [-34, 0, 34].forEach((ox) => {
      ctx.beginPath();
      ctx.arc(ox, 54, 8, 0, Math.PI * 2);
      ctx.fill();
    });
  } else if (spec.id === 'sonic') {
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.arc(0, 0, 88, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#10b981';
    ctx.beginPath();
    ctx.moveTo(0, -56);
    ctx.lineTo(50, -14);
    ctx.lineTo(0, 56);
    ctx.lineTo(-50, -14);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#6ee7b7';
    ctx.beginPath();
    ctx.moveTo(0, -56);
    ctx.lineTo(24, -14);
    ctx.lineTo(0, 10);
    ctx.lineTo(-24, -14);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-130, -34, 42, 10);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(88, 22, 42, 10);
  } else if (spec.id === 'pclink') {
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.75)';
    ctx.lineWidth = 4;
    [40, 68, 96].forEach((r) => {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
    });
    ctx.strokeStyle = 'rgba(255, 107, 26, 0.8)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-110, 0);
    ctx.lineTo(110, 0);
    ctx.moveTo(0, -110);
    ctx.lineTo(0, 110);
    ctx.stroke();

    ctx.fillStyle = '#ff6b1a';
    ctx.fillRect(-28, -28, 56, 56);
    ctx.fillStyle = '#1e1b4b';
    ctx.fillRect(-18, -18, 36, 36);
    ctx.fillStyle = '#22d3ee';
    ctx.fillRect(-8, -8, 16, 16);
  } else {
    // Stylized procedural retro box-art badge unique to every imported title
    const archetype = seed % 5;

    // Soft radial aura glow behind badge
    const aura = ctx.createRadialGradient(0, 0, 12, 0, 0, 118);
    aura.addColorStop(0, `hsla(${hue2}, 90%, 62%, 0.42)`);
    aura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, 0, 118, 0, Math.PI * 2);
    ctx.fill();

    if (archetype === 0) {
      // Polygonal retro sun-crest
      const sides = 5 + ((seed >> 3) % 4);
      ctx.strokeStyle = accentColorA;
      ctx.lineWidth = 8;
      ctx.beginPath();
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * Math.PI * 2 - Math.PI / 2;
        const rx = Math.cos(a) * 90;
        const ry = Math.sin(a) * 90;
        if (i === 0) ctx.moveTo(rx, ry);
        else ctx.lineTo(rx, ry);
      }
      ctx.closePath();
      ctx.stroke();

      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, 58, 0, Math.PI * 2);
      ctx.clip();
      const sun = ctx.createLinearGradient(0, -58, 0, 58);
      sun.addColorStop(0, accentColorB);
      sun.addColorStop(1, accentColorA);
      ctx.fillStyle = sun;
      ctx.fillRect(-62, -62, 124, 124);
      ctx.fillStyle = '#090d1a';
      for (let bar = 10; bar <= 48; bar += 12) {
        ctx.fillRect(-62, bar, 124, 5);
      }
      ctx.restore();
    } else if (archetype === 1) {
      // Synthwave diamond prism with horizon bars
      ctx.strokeStyle = accentColorB;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(0, -96);
      ctx.lineTo(96, 0);
      ctx.lineTo(0, 96);
      ctx.lineTo(-96, 0);
      ctx.closePath();
      ctx.stroke();

      const grad = ctx.createLinearGradient(-64, -64, 64, 64);
      grad.addColorStop(0, accentColorA);
      grad.addColorStop(1, accentColorB);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, -68);
      ctx.lineTo(68, 0);
      ctx.lineTo(0, 68);
      ctx.lineTo(-68, 0);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-124, 0);
      ctx.lineTo(-82, 0);
      ctx.moveTo(82, 0);
      ctx.lineTo(124, 0);
      ctx.stroke();
    } else if (archetype === 2) {
      // Orbital star-ring sci-fi crest
      ctx.strokeStyle = accentColorA;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(0, 0, 82, 0, Math.PI * 2);
      ctx.stroke();

      ctx.save();
      ctx.rotate(-0.42);
      ctx.strokeStyle = accentColorB;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.ellipse(0, 0, 118, 36, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      const coreGrad = ctx.createLinearGradient(0, -56, 0, 56);
      coreGrad.addColorStop(0, accentColorB);
      coreGrad.addColorStop(1, `hsl(${hue1}, 65%, 24%)`);
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 56, 0, Math.PI * 2);
      ctx.fill();
    } else if (archetype === 3) {
      // Twin arcade chevron shield
      const shieldGrad = ctx.createLinearGradient(0, -88, 0, 88);
      shieldGrad.addColorStop(0, accentColorA);
      shieldGrad.addColorStop(1, accentColorB);
      ctx.fillStyle = shieldGrad;
      ctx.beginPath();
      ctx.moveTo(-78, -66);
      ctx.lineTo(78, -66);
      ctx.lineTo(78, 12);
      ctx.lineTo(0, 92);
      ctx.lineTo(-78, 12);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(8, 12, 24, 0.72)';
      ctx.beginPath();
      ctx.moveTo(-60, -50);
      ctx.lineTo(60, -50);
      ctx.lineTo(60, 6);
      ctx.lineTo(0, 68);
      ctx.lineTo(-60, 6);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-42, 26);
      ctx.lineTo(0, 54);
      ctx.lineTo(42, 26);
      ctx.stroke();
    } else {
      // Bold arcade sunburst medallion
      ctx.strokeStyle = accentColorB;
      ctx.lineWidth = 4;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const inner = i % 2 === 0 ? 64 : 74;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
        ctx.lineTo(Math.cos(a) * 102, Math.sin(a) * 102);
        ctx.stroke();
      }
      const discGrad = ctx.createLinearGradient(-56, -56, 56, 56);
      discGrad.addColorStop(0, accentColorA);
      discGrad.addColorStop(1, accentColorB);
      ctx.fillStyle = discGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 58, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    // Bold monogram initials inside the geometric emblem
    const words = spec.title.split(/\s+/).filter(Boolean);
    const initials =
      words.length >= 2
        ? `${words[0][0]}${words[1][0]}`
        : spec.title.slice(0, 2);
    ctx.font = '900 48px "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillText(initials, 3, -3);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(initials, 0, -6);
  }
  ctx.restore();

  // Bottom dark title plate
  ctx.fillStyle = 'rgba(8, 11, 20, 0.93)';
  ctx.fillRect(0, 356, 512, 156);
  ctx.fillStyle = accentColorA;
  ctx.fillRect(0, 356, 512, 5);

  // Smart multi-line title wrapping with crisp drop shadow
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const words = spec.title.split(/\s+/).filter(Boolean);
  let line1 = spec.title;
  let line2 = '';
  if (spec.title.length > 12 && words.length > 1) {
    const mid = Math.ceil(words.length / 2);
    line1 = words.slice(0, mid).join(' ');
    line2 = words.slice(mid).join(' ');
  }

  if (line2) {
    ctx.font = `900 ${line1.length > 14 ? 30 : 38}px "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillText(line1.slice(0, 18), 258, 407);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(line1.slice(0, 18), 256, 405);

    ctx.font = `900 ${line2.length > 14 ? 28 : 36}px "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillText(line2.slice(0, 18), 258, 454);
    ctx.fillStyle = accentColorB;
    ctx.fillText(line2.slice(0, 18), 256, 452);
  } else {
    ctx.font = `900 ${line1.length > 12 ? 32 : 42}px "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillText(line1.slice(0, 18), 258, 430);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(line1.slice(0, 18), 256, 428);
  }

  // Quality / ROM seal badge in bottom-right
  ctx.fillStyle = spec.isImported ? '#22d3ee' : '#fbbf24';
  ctx.beginPath();
  ctx.arc(466, 470, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0f172a';
  ctx.font = '900 11px monospace';
  ctx.fillText(spec.isImported ? 'ROM' : 'XR', 466, 471);

  // Subtle vintage paper grain & light wear for authentic retro cartridge feel
  if (spec.isImported) {
    drawRetroWearOverlay(ctx, seed, 1);
  }

  // Crisp outer sticker border
  ctx.strokeStyle = 'rgba(255,255,255,0.24)';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, 504, 504);
}

/**
 * Generates crisp retro front cartridge artwork procedurally via HTML5 Canvas.
 * Supports built-in showcase cartridges AND dynamically imported ROM titles.
 */
export function createCartridgeFrontTexture(
  spec: CartridgeSpec,
  anisotropy = 8,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  drawCartridgeFrontArt(canvas, spec, null);
  return configureColorTexture(canvas, anisotropy);
}

/**
 * Generates top-edge cartridge spine label so each game is readable while seated in the rack.
 */
export function createCartridgeSpineTexture(
  spec: CartridgeSpec,
  anisotropy = 8,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0d111a';
  ctx.fillRect(0, 0, 512, 96);

  ctx.fillStyle = spec.accentHex;
  ctx.fillRect(0, 0, 18, 96);
  ctx.fillStyle = spec.secondaryHex;
  ctx.fillRect(18, 0, 8, 96);

  const label = spec.shortTitle.slice(0, 19);
  ctx.font = `900 ${label.length > 15 ? 24 : 29}px "Segoe UI", Roboto, sans-serif`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 36, 48);

  ctx.fillStyle = spec.accentHex;
  ctx.fillRect(386, 20, 112, 56);
  ctx.font = '800 17px monospace';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(spec.coreTag.split(' ')[0].slice(0, 8), 442, 49);

  return configureColorTexture(canvas, anisotropy);
}

/**
 * Draws (or live-updates) a crisp retro sticker onto a physical Memory Card canvas,
 * showing the card's custom name, color-coded header, and active save count.
 */
export function drawMemoryCardLabel(
  canvas: HTMLCanvasElement,
  label: string,
  colorHex: string,
  saveCount: number,
): void {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width;
  const h = canvas.height;

  const baseColor = new THREE.Color(colorHex);
  const darkBg = baseColor.clone().multiplyScalar(0.18);
  const brightAccent = baseColor.clone().lerp(new THREE.Color(0xffffff), 0.32);
  const darkCss = `#${darkBg.getHexString()}`;
  const accentCss = `#${brightAccent.getHexString()}`;

  ctx.fillStyle = darkCss;
  ctx.fillRect(0, 0, w, h);

  // Header band
  ctx.fillStyle = accentCss;
  ctx.fillRect(0, 0, w, 52);

  ctx.fillStyle = '#090d16';
  ctx.font = '900 20px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('VAULT SRAM', w / 2, 27);

  // Card custom label (auto-wrap or shrink to fit cleanly)
  const cleanLabel = (label || 'MEM CARD').toUpperCase().slice(0, 14);
  ctx.fillStyle = '#ffffff';
  const fontSize = cleanLabel.length > 10 ? 24 : 30;
  ctx.font = `900 ${fontSize}px "Segoe UI", Roboto, sans-serif`;
  ctx.fillText(cleanLabel, w / 2, 118);

  // Active save count pill badge
  const saveText =
    saveCount === 1 ? '1 ACTIVE SAVE' : `${saveCount} ACTIVE SAVES`;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.fillRect(22, 154, w - 44, 42);
  ctx.strokeStyle = accentCss;
  ctx.lineWidth = 2.5;
  ctx.strokeRect(22, 154, w - 44, 42);

  ctx.fillStyle = saveCount > 0 ? '#4ade80' : accentCss;
  ctx.font = '800 18px monospace';
  ctx.fillText(saveText, w / 2, 176);

  // Retro write-protect / block lines
  ctx.strokeStyle = 'rgba(255,255,255,0.24)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(28, 224 + i * 22);
    ctx.lineTo(w - 28, 224 + i * 22);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
  ctx.font = '700 14px monospace';
  ctx.fillText('128MB // AUTO-SYNC', w / 2, 296);

  ctx.strokeStyle = accentCss;
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, w - 6, h - 6);
}

/**
 * Procedural label for unlimited physical 3D Memory Cards.
 */
export function createMemoryCardTexture(
  label: string,
  colorHex: string,
  saveCount = 0,
  anisotropy = 8,
): { texture: THREE.CanvasTexture; canvas: HTMLCanvasElement } {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 320;
  drawMemoryCardLabel(canvas, label, colorHex, saveCount);
  return { texture: configureColorTexture(canvas, anisotropy), canvas };
}

/**
 * Procedural top faceplate label for the physical SD Card / ROM Loader Dock.
 */
export function createSdDockLabelTexture(anisotropy = 8): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0c1322';
  ctx.fillRect(0, 0, 512, 256);

  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 8, 496, 240);

  ctx.fillStyle = '#22d3ee';
  ctx.font = '900 44px "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('IMPORT ROMS', 256, 98);

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '700 22px monospace';
  ctx.fillText('SFC • GBA • GB • MD • NES • ZIP', 256, 168);

  ctx.fillStyle = '#34d399';
  ctx.font = '800 18px monospace';
  ctx.fillText('LOCAL VAULT // INDEXEDDB', 256, 212);

  return configureColorTexture(canvas, anisotropy);
}

/**
 * Procedural label for the Delete ROM Trash Zone pad next to the Cartridge Rack.
 */
export function createTrashZoneTexture(anisotropy = 8): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#18090d';
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = 'rgba(244, 63, 94, 0.75)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(128, 128, 114, 0, Math.PI * 2);
  ctx.stroke();

  // Trash icon silhouette
  ctx.fillStyle = '#fb7185';
  ctx.fillRect(96, 76, 64, 10);
  ctx.fillRect(114, 64, 28, 10);
  ctx.strokeStyle = '#fb7185';
  ctx.lineWidth = 6;
  ctx.strokeRect(102, 92, 52, 56);

  ctx.fillStyle = '#fecdd3';
  ctx.font = '900 22px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('DELETE ROM', 128, 180);

  ctx.fillStyle = '#fda4af';
  ctx.font = '700 16px monospace';
  ctx.fillText('HOLD 1.5s', 128, 208);

  return configureColorTexture(canvas, anisotropy);
}

/**
 * Procedural micro-grain bump texture for molded retro ABS plastics and matte desk finish.
 */
export function createMicroGrainBumpTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 112 + Math.floor(Math.random() * 32);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural directional brushed-metal bump texture for machined titanium/aluminum
 * hardware aesthetics (e.g. PRO STUDIO BRUSHED console shell).
 */
export function createBrushedMetalBumpTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const rand = createSeededRandom(90125);

  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 256, 256);

  for (let y = 0; y < 256; y++) {
    const base = 110 + Math.floor(rand() * 36);
    ctx.fillStyle = `rgb(${base},${base},${base})`;
    ctx.fillRect(0, y, 256, 1);
    // Fine horizontal CNC hairlines
    for (let s = 0; s < 4; s++) {
      const x = Math.floor(rand() * 220);
      const len = 18 + Math.floor(rand() * 64);
      const v = base + (rand() > 0.5 ? 24 : -22);
      const c = Math.max(60, Math.min(195, v));
      ctx.fillStyle = `rgb(${c},${c},${c})`;
      ctx.fillRect(x, y, len, 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Draws the Console Deck silk-screened faceplate legend tailored to the active theme.
 */
export function drawConsoleLegendPlate(
  canvas: HTMLCanvasElement,
  theme?: ConsoleThemeSpec,
): void {
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 1024, 512);

  const primaryText = theme?.legendTextCss ?? '#e2e8f0';
  const subText = theme?.legendSubCss ?? '#38bdf8';
  const stripes = theme?.stripeCss ?? ['#ef4444', '#facc15', '#38bdf8'];
  const title = theme?.badgeTitle ?? 'RETRODOCK';
  const subtitle = theme?.subtitle ?? 'MK.IV // WASM CORE DECK';

  ctx.strokeStyle =
    theme?.id === 'snes-classic' || theme?.id === 'handheld-dmg'
      ? 'rgba(30, 41, 59, 0.28)'
      : 'rgba(226, 232, 240, 0.25)';
  ctx.lineWidth = 3;
  ctx.strokeRect(24, 24, 976, 464);

  ctx.fillStyle = primaryText;
  ctx.font = '900 34px "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(title, 52, 76);

  ctx.fillStyle = subText;
  ctx.font = '800 20px monospace';
  ctx.fillText(subtitle, 52, 108);

  ctx.fillStyle = stripes[0];
  ctx.fillRect(790, 52, 180, 7);
  ctx.fillStyle = stripes[1];
  ctx.fillRect(820, 64, 150, 7);
  ctx.fillStyle = stripes[2];
  ctx.fillRect(850, 76, 120, 7);

  ctx.fillStyle = subText;
  ctx.font = '700 18px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('MAG-LOCK CARTRIDGE BAY', 460, 118);

  const drawLabel = (text: string, sub: string, x: number, y: number) => {
    ctx.fillStyle = primaryText;
    ctx.font = '800 20px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(text, x, y);
    if (sub) {
      ctx.fillStyle = subText;
      ctx.font = '700 15px monospace';
      ctx.fillText(sub, x, y + 22);
    }
  };

  // Balanced labels matching the decluttered center Console Deck (x = -0.088 & +0.088)
  drawLabel('POWER', 'I / O', 280, 444);
  drawLabel('ACTIVE PLAY DECK', 'P1 • P2 • SRAM • LINK', 512, 444);
  drawLabel('EJECT', 'CART POP', 744, 444);
}

/**
 * Draws the metallic front/top Console Badge Plate for the active theme.
 */
export function drawConsoleBadgePlate(
  canvas: HTMLCanvasElement,
  theme?: ConsoleThemeSpec,
): void {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width;
  const h = canvas.height;
  const isLight =
    theme?.id === 'snes-classic' || theme?.id === 'handheld-dmg';
  const accent = theme?.accentCss ?? '#38bdf8';

  const grad = ctx.createLinearGradient(0, 0, w, h);
  if (isLight) {
    grad.addColorStop(0, '#e2e8f0');
    grad.addColorStop(0.5, '#cbd5e1');
    grad.addColorStop(1, '#94a3b8');
  } else {
    grad.addColorStop(0, '#1e293b');
    grad.addColorStop(0.5, '#0f172a');
    grad.addColorStop(1, '#1e293b');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = accent;
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  ctx.fillStyle = accent;
  ctx.fillRect(14, 14, 10, h - 28);

  ctx.fillStyle = isLight ? '#0f172a' : '#f8fafc';
  ctx.font = '900 34px "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(theme?.badgeTitle ?? 'RETRODOCK', 38, h * 0.42);

  ctx.fillStyle = isLight ? '#334155' : accent;
  ctx.font = '800 16px monospace';
  ctx.fillText(theme?.badgeSub ?? 'MODULAR XR CONSOLE', 38, h * 0.76);
}

/**
 * Procedural silk-screened legend plate texture for the Console Deck faceplate.
 */
export function createConsoleLegendTexture(
  theme?: ConsoleThemeSpec,
  anisotropy = 8,
): { texture: THREE.CanvasTexture; canvas: HTMLCanvasElement } {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  drawConsoleLegendPlate(canvas, theme);
  return { texture: configureColorTexture(canvas, anisotropy), canvas };
}

export function createConsoleBadgeTexture(
  theme?: ConsoleThemeSpec,
  anisotropy = 8,
): { texture: THREE.CanvasTexture; canvas: HTMLCanvasElement } {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 112;
  drawConsoleBadgePlate(canvas, theme);
  return { texture: configureColorTexture(canvas, anisotropy), canvas };
}
