import * as THREE from 'three';
import type { CartridgeSpec } from '../types.ts';

/**
 * Renders live animated 2D canvas content for the Virtual Screen when not
 * showing a live RetroArch WASM emulator canvas:
 * - No-signal static snow when powered on without a cartridge
 * - 1-second Retro BIOS boot splash (for both built-in showcase carts & imported ROMs)
 * - Retro diagnostic error screen if a ROM fails to boot
 * - Tailored animated canvas demos for built-in showcase cartridges & PC Link Stream
 */
export class ScreenCanvasRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly texture: THREE.CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;

  private activeSpec: CartridgeSpec | null = null;
  private diagnosticError: string | null = null;
  private holdInBiosBoot = false;
  private bootElapsed = 0;
  private totalTime = 0;
  private lastDrawAccum = 0;
  private pcLinkStatusLabel = 'STANDBY — USE PC LINK KEYPAD';
  private pcLinkPin = '';
  private readonly stars: Array<{ x: number; y: number; z: number; hue: number }>;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1024;
    this.canvas.height = 576;
    this.ctx = this.canvas.getContext('2d')!;

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;

    this.stars = Array.from({ length: 84 }, () => ({
      x: (Math.random() - 0.5) * 2,
      y: (Math.random() - 0.5) * 2,
      z: Math.random(),
      hue: 185 + Math.random() * 90,
    }));

    this.drawBlank();
  }

  setCartridgeSpec(spec: CartridgeSpec | null, holdInBiosBoot = false): void {
    this.diagnosticError = null;
    this.holdInBiosBoot = holdInBiosBoot;
    if (spec?.id !== this.activeSpec?.id || holdInBiosBoot) {
      this.activeSpec = spec;
      this.bootElapsed = 0;
    }
  }

  setDiagnosticError(detail?: string): void {
    this.diagnosticError = detail ?? 'CHECK ROM FORMAT';
    this.holdInBiosBoot = false;
    this.drawDiagnosticError(this.diagnosticError);
    this.texture.needsUpdate = true;
  }

  clearError(): void {
    this.diagnosticError = null;
  }

  setPcLinkStandbyStatus(statusLabel: string, pin = ''): void {
    this.pcLinkStatusLabel = statusLabel;
    this.pcLinkPin = pin;
  }

  resetBoot(): void {
    this.bootElapsed = 0;
    this.diagnosticError = null;
  }

  update(
    delta: number,
    powerOn: boolean,
    crtMorph: number,
    scanlineEnabled: boolean,
  ): void {
    this.totalTime += delta;
    if (powerOn && this.activeSpec) {
      this.bootElapsed += delta;
    }

    this.lastDrawAccum += delta;
    if (this.lastDrawAccum < 1 / 30) return;
    this.lastDrawAccum = 0;

    if (!powerOn) {
      this.drawBlank();
      return;
    }

    if (this.diagnosticError) {
      this.drawDiagnosticError(this.diagnosticError);
    } else if (!this.activeSpec) {
      this.drawNoSignalStatic();
    } else if (this.holdInBiosBoot) {
      // Loop smoothly near 92% while Nostalgist WASM finishes launching
      const p = Math.min(0.92, this.bootElapsed / 1.15);
      this.drawBootSequence(this.activeSpec, p, true);
    } else if (this.activeSpec.style === 'pclink') {
      // Enter PC Link Receiver standby immediately without BIOS delay
      this.drawCartridgeDemo(this.activeSpec, crtMorph, scanlineEnabled);
    } else if (this.bootElapsed < 1.65) {
      this.drawBootSequence(this.activeSpec, this.bootElapsed / 1.65, false);
    } else {
      this.drawCartridgeDemo(this.activeSpec, crtMorph, scanlineEnabled);
    }
    this.texture.needsUpdate = true;
  }

  private drawBlank(): void {
    const { ctx, canvas } = this;
    ctx.fillStyle = '#04060a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    this.texture.needsUpdate = true;
  }

  private drawDiagnosticError(detail: string): void {
    const { ctx, canvas, totalTime } = this;
    const w = canvas.width;
    const h = canvas.height;

    ctx.fillStyle = '#140710';
    ctx.fillRect(0, 0, w, h);

    // Subtle red diagnostic scan grid
    ctx.strokeStyle = 'rgba(244, 63, 94, 0.16)';
    ctx.lineWidth = 2;
    for (let x = 0; x < w; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 0; y < h; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Center alert terminal card
    const bx = w / 2 - 410;
    const by = h / 2 - 130;
    ctx.fillStyle = 'rgba(20, 8, 16, 0.94)';
    ctx.fillRect(bx, by, 820, 260);
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 5;
    ctx.strokeRect(bx, by, 820, 260);

    // Header warning bar
    ctx.fillStyle = '#f43f5e';
    ctx.fillRect(bx, by, 820, 48);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 24px monospace';
    ctx.fillText('RETRODOCK DIAGNOSTIC MONITOR // HALT', w / 2, by + 24);

    ctx.fillStyle = '#fecdd3';
    ctx.font = '900 32px monospace';
    ctx.fillText('CORE BOOT ERROR - CHECK ROM FORMAT', w / 2, h / 2 - 14);

    ctx.fillStyle = '#fda4af';
    ctx.font = '700 18px monospace';
    const trimmed = detail.toUpperCase().slice(0, 56);
    ctx.fillText(`DETAIL: ${trimmed}`, w / 2, h / 2 + 34);

    const blink = Math.floor(totalTime * 2.2) % 2 === 0;
    ctx.fillStyle = blink ? '#ffffff' : '#94a3b8';
    ctx.font = '700 18px monospace';
    ctx.fillText(
      'PRESS EJECT OR IMPORT A VALID .SFC/.GBA/.GB/.MD/.NES ROM',
      w / 2,
      h / 2 + 86,
    );
  }

  private drawNoSignalStatic(): void {
    const { ctx, canvas, totalTime } = this;
    const w = canvas.width;
    const h = canvas.height;

    ctx.fillStyle = '#080c16';
    ctx.fillRect(0, 0, w, h);

    const block = 16;
    for (let y = 0; y < h; y += block) {
      for (let x = 0; x < w; x += block * 2) {
        const v = Math.floor(18 + Math.random() * 58);
        ctx.fillStyle = `rgb(${v},${v + 4},${v + 12})`;
        ctx.fillRect(x, y, block * 2, block);
      }
    }

    const barY = ((totalTime * 190) % (h + 120)) - 60;
    const grad = ctx.createLinearGradient(0, barY - 40, 0, barY + 40);
    grad.addColorStop(0, 'rgba(56,189,248,0)');
    grad.addColorStop(0.5, 'rgba(56,189,248,0.22)');
    grad.addColorStop(1, 'rgba(56,189,248,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, barY - 40, w, 80);

    ctx.fillStyle = 'rgba(7, 12, 24, 0.88)';
    ctx.fillRect(w / 2 - 290, h / 2 - 74, 580, 148);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 4;
    ctx.strokeRect(w / 2 - 290, h / 2 - 74, 580, 148);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#38bdf8';
    ctx.font = '900 36px monospace';
    ctx.fillText('NO CARTRIDGE SIGNAL', w / 2, h / 2 - 22);

    const blink = Math.floor(totalTime * 2.2) % 2 === 0;
    ctx.fillStyle = blink ? '#f8fafc' : '#94a3b8';
    ctx.font = '700 21px monospace';
    ctx.fillText('SNAP A CARTRIDGE INTO THE MAG-LOCK BAY', w / 2, h / 2 + 28);
  }

  private drawBootSequence(
    spec: CartridgeSpec,
    progress: number,
    isWasmLaunch: boolean,
  ): void {
    const { ctx, canvas } = this;
    const w = canvas.width;
    const h = canvas.height;

    ctx.fillStyle = '#050811';
    ctx.fillRect(0, 0, w, h);

    const glow = ctx.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, 420);
    glow.addColorStop(0, spec.accentHex + '44');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    const drop = Math.min(1, progress * 1.9);
    const eased = 1 - Math.pow(1 - drop, 3);
    const titleY = 120 + eased * 125;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 24px monospace';
    ctx.fillStyle = spec.secondaryHex;
    ctx.fillText(
      `RETRODOCK BIOS v4.2 // ${spec.consoleBadge}`,
      w / 2,
      titleY - 58,
    );

    ctx.font = `900 ${spec.title.length > 18 ? 42 : 56}px "Segoe UI", Roboto, sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(spec.title.slice(0, 24), w / 2, titleY);

    const barW = 480;
    const barH = 18;
    const bx = w / 2 - barW / 2;
    const by = h / 2 + 78;
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.lineWidth = 3;
    ctx.strokeRect(bx, by, barW, barH);
    ctx.fillStyle = spec.accentHex;
    ctx.fillRect(
      bx + 4,
      by + 4,
      (barW - 8) * Math.min(1, progress * 1.08),
      barH - 8,
    );

    ctx.font = '700 20px monospace';
    ctx.fillStyle = '#cbd5e1';
    const stepText = isWasmLaunch
      ? `MOUNTING LIBRETRO WASM CORE [${(spec.core ?? spec.coreTag).toUpperCase()}]...`
      : progress < 0.4
        ? 'VERIFYING ROM CHECKSUM...'
        : progress < 0.78
          ? `LOADING CORE [${spec.coreTag}]...`
          : 'HANDSHAKE OK — LAUNCHING';
    ctx.fillText(stepText, w / 2, by + 48);

    if (!isWasmLaunch && progress > 0.88) {
      const alpha = Math.sin(((progress - 0.88) / 0.12) * Math.PI) * 0.7;
      ctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }
  }

  private drawCartridgeDemo(
    spec: CartridgeSpec,
    crtMorph: number,
    scanlineEnabled: boolean,
  ): void {
    const { ctx, canvas, totalTime } = this;
    const w = canvas.width;
    const h = canvas.height;

    if (spec.id === 'chrono') {
      this.drawChronoDemo(w, h, totalTime);
    } else if (spec.id === 'metroid') {
      this.drawMetroidDemo(w, h, totalTime);
    } else if (spec.id === 'sonic') {
      this.drawSonicDemo(w, h, totalTime);
    } else {
      this.drawPcLinkDemo(w, h, totalTime);
    }

    ctx.fillStyle = 'rgba(6, 10, 20, 0.78)';
    ctx.fillRect(0, 0, w, 54);
    ctx.fillStyle = spec.accentHex;
    ctx.fillRect(0, 52, w, 3);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '800 20px monospace';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(`● ${spec.consoleBadge}`, 28, 28);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#94a3b8';
    const aspectLabel = crtMorph > 0.5 ? '4:3 CRT' : '16:9 WIDE';
    const scanLabel = scanlineEnabled ? 'SCAN:ON' : 'SCAN:OFF';
    ctx.fillText(`${aspectLabel} | ${scanLabel} | 60.0 FPS`, w - 28, 28);

    ctx.fillStyle = 'rgba(6, 10, 20, 0.84)';
    ctx.fillRect(0, h - 68, w, 68);
    ctx.fillStyle = spec.secondaryHex;
    ctx.fillRect(0, h - 68, w, 3);

    ctx.textAlign = 'center';
    ctx.font = '900 26px monospace';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(`READY FOR CORE: ${spec.title}`, w / 2, h - 33);
  }

  private drawChronoDemo(w: number, h: number, t: number): void {
    const { ctx } = this;
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#070b1e');
    bg.addColorStop(0.5, '#172554');
    bg.addColorStop(1, '#1e1b4b');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    for (const s of this.stars) {
      const z = (((s.z - t * 0.22) % 1) + 1) % 1;
      const sx = w / 2 + (s.x / (z + 0.12)) * 290;
      const sy = h / 2 + (s.y / (z + 0.12)) * 180;
      const r = (1 - z) * 4.5;
      ctx.fillStyle = `hsla(${s.hue}, 90%, 80%, ${(1 - z).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.save();
    ctx.translate(w / 2, 130);
    const swing = Math.sin(t * 2.1) * 0.42;
    ctx.rotate(swing);
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 210);
    ctx.stroke();

    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.arc(0, 224, 34, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#fef3c7';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let x = 80; x <= w - 80; x += 8) {
      const u = (x - 80) / (w - 160);
      const env = Math.sin(u * Math.PI);
      const y =
        h * 0.72 +
        Math.sin(u * 20 + t * 5) * 28 * env +
        Math.cos(u * 35 - t * 3.5) * 12 * env;
      if (x === 80) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  private drawMetroidDemo(w: number, h: number, t: number): void {
    const { ctx } = this;
    ctx.fillStyle = '#050b18';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(6, 182, 212, 0.2)';
    ctx.lineWidth = 2;
    const offset = (t * 48) % 48;
    for (let x = -48 + offset; x < w; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 54);
      ctx.lineTo(x, h - 68);
      ctx.stroke();
    }
    for (let y = 54; y < h - 68; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const cx = w / 2;
    const cy = h / 2 - 14;
    for (let i = 0; i < 4; i++) {
      const phase = (t * 0.55 + i * 0.25) % 1;
      ctx.strokeStyle = `rgba(236, 72, 153, ${(1 - phase) * 0.75})`;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, 45 + phase * 185, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = '#06b6d4';
    ctx.beginPath();
    ctx.moveTo(-115, -28);
    ctx.lineTo(-38, -46);
    ctx.lineTo(0, -22);
    ctx.lineTo(38, -46);
    ctx.lineTo(115, -28);
    ctx.lineTo(82, 46);
    ctx.lineTo(0, 22);
    ctx.lineTo(-82, 46);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#a5f3fc';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    for (let x = 90; x <= w - 90; x += 6) {
      const u = (x - 90) / (w - 180);
      const spike = Math.exp(-Math.pow((u - ((t * 0.45) % 1)) * 18, 2)) * 55;
      const y = h * 0.77 + Math.sin(u * 40 + t * 8) * 8 - spike;
      if (x === 90) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  private drawSonicDemo(w: number, h: number, t: number): void {
    const { ctx } = this;
    const sky = ctx.createLinearGradient(0, 54, 0, h * 0.58);
    sky.addColorStop(0, '#0c1e5b');
    sky.addColorStop(1, '#2563eb');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 54, w, h * 0.58);

    const horizon = Math.floor(h * 0.56);
    const tile = 44;
    const scrollX = (t * 280) % (tile * 2);
    for (let row = 0; row < 5; row++) {
      const y = horizon + row * 38;
      for (let col = -2; col < Math.ceil(w / tile) + 2; col++) {
        const isDark = (col + row) % 2 === 0;
        ctx.fillStyle = isDark ? '#7c2d12' : '#d97706';
        ctx.fillRect(col * tile - scrollX, y, tile, 38);
      }
    }
    ctx.fillStyle = '#16a34a';
    ctx.fillRect(0, horizon - 14, w, 18);
    ctx.fillStyle = '#4ade80';
    ctx.fillRect(0, horizon - 14, w, 6);

    const cx = w / 2;
    const cy = h * 0.36;
    const ringScaleX = Math.max(0.18, Math.abs(Math.cos(t * 4.2)));
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(ringScaleX, 1);
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 18;
    ctx.beginPath();
    ctx.arc(0, 0, 74, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#fef08a';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.restore();

    const bars = 24;
    const barW = 24;
    const startX = w / 2 - (bars * (barW + 8)) / 2;
    for (let i = 0; i < bars; i++) {
      const amp =
        0.25 +
        0.75 *
          Math.abs(Math.sin(t * 6.5 + i * 0.55) * Math.cos(t * 2.3 - i * 0.25));
      const bh = 18 + amp * 76;
      ctx.fillStyle = i % 2 === 0 ? '#ef4444' : '#38bdf8';
      ctx.fillRect(startX + i * (barW + 8), h - 82 - bh, barW, bh);
    }
  }

  private drawPcLinkDemo(w: number, h: number, t: number): void {
    const { ctx } = this;
    ctx.fillStyle = '#070a14';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(34, 211, 238, 0.14)';
    ctx.lineWidth = 1.5;
    for (let x = 0; x < w; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 54);
      ctx.lineTo(x, h - 68);
      ctx.stroke();
    }
    for (let y = 54; y < h - 68; y += 40) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const rx = w * 0.3;
    const ry = h * 0.48;
    const radius = 148;
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
    ctx.lineWidth = 2.5;
    [0.33, 0.66, 1.0].forEach((s) => {
      ctx.beginPath();
      ctx.arc(rx, ry, radius * s, 0, Math.PI * 2);
      ctx.stroke();
    });
    ctx.beginPath();
    ctx.moveTo(rx - radius, ry);
    ctx.lineTo(rx + radius, ry);
    ctx.moveTo(rx, ry - radius);
    ctx.lineTo(rx, ry + radius);
    ctx.stroke();

    const sweepAngle = (t * 2.4) % (Math.PI * 2);
    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(sweepAngle);
    const sweepGrad = ctx.createLinearGradient(0, 0, radius, 0);
    sweepGrad.addColorStop(0, 'rgba(255, 107, 26, 0.05)');
    sweepGrad.addColorStop(1, 'rgba(34, 211, 238, 0.45)');
    ctx.fillStyle = sweepGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, radius, -0.45, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ff6b1a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(radius, 0);
    ctx.stroke();
    ctx.restore();

    const blips = [
      { a: 0.9, r: 0.62, label: 'WEBRTC' },
      { a: 2.7, r: 0.44, label: '60FPS' },
      { a: 4.5, r: 0.78, label: 'XINPUT' },
    ];
    for (const b of blips) {
      const bx = rx + Math.cos(b.a) * radius * b.r;
      const by = ry + Math.sin(b.a) * radius * b.r;
      const pulse = 0.5 + 0.5 * Math.sin(t * 6 + b.a * 3);
      ctx.fillStyle = `rgba(255, 107, 26, ${(0.45 + pulse * 0.55).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(bx, by, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '700 14px monospace';
      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'left';
      ctx.fillText(b.label, bx + 11, by + 4);
    }

    // Prominent retro-futuristic standby banner across top-middle
    const bannerY = 66;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fillRect(60, bannerY, w - 120, 48);
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2;
    ctx.strokeRect(60, bannerY, w - 120, 48);
    ctx.textAlign = 'center';
    ctx.font = '900 24px monospace';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText('PC LINK READY — ENTER HOST PIN', w / 2, bannerY + 32);

    const px = w * 0.51;
    const py = 132;
    const pw = 450;
    const ph = 338;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
    ctx.fillRect(px, py, pw, ph);
    ctx.strokeStyle = '#ff6b1a';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(px, py, pw, ph);

    ctx.textAlign = 'left';
    ctx.font = '900 20px monospace';
    ctx.fillStyle = '#ff8a3d';
    ctx.fillText('PC LINK RECEIVER MODE', px + 20, py + 36);

    const roomLabel = this.pcLinkPin
      ? `quest-pclink-${this.pcLinkPin}`
      : 'quest-pclink-____';
    const lines = [
      'STREAM   : 60FPS VIDEO + STEREO AUDIO',
      'CONTROL  : FULL XINPUT ANALOG + TRIG',
      `CHANNEL  : ${roomLabel}`,
      'DISPLAY  : AUTO 16:9 FLAT (CRT KNOB OK)',
      `STATUS   : ${this.pcLinkStatusLabel.slice(0, 26)}`,
    ];
    ctx.font = '700 16px monospace';
    lines.forEach((line, i) => {
      ctx.fillStyle = i === 2 ? '#22d3ee' : i === 4 ? '#4ade80' : '#cbd5e1';
      ctx.fillText(line, px + 20, py + 82 + i * 36);
    });

    // Animated signal carrier waveform
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let i = 0; i <= 36; i++) {
      const lx = px + 20 + (i / 36) * (pw - 40);
      const ly = py + ph - 32 - Math.abs(Math.sin(t * 7 + i * 0.45)) * 34;
      if (i === 0) ctx.moveTo(lx, ly);
      else ctx.lineTo(lx, ly);
    }
    ctx.stroke();
  }

  dispose(): void {
    this.texture.dispose();
  }
}
