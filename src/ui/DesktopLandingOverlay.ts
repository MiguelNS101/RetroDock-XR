import * as xb from 'xrblocks';
import { downloadPcHostKitZip } from '../pclink/PcHostKitGenerator.ts';
import {
  PcHostStreamer,
  type PcHostStreamerSnapshot,
} from '../pclink/PcHostStreamer.ts';
import { QuestRetroVaultDB } from '../storage/QuestRetroVaultDB.ts';
import {
  extractRomFromFile,
  fetchBoxArtCoverBlob,
  SUPPORTED_ROM_EXTENSIONS,
} from '../storage/RomImportService.ts';
import type { StoredRomRecord } from '../types.ts';

/**
 * Direct Windows `.EXE` download URL for the minimal Xbox 360 Controller Bridge
 * compiled by `.github/workflows/build-windows-exe.yml`.
 *
 * Replace with your repository's GitHub Releases latest asset URL once published:
 * e.g. `https://github.com/<owner>/<repo>/releases/latest/download/Quest3_XboxBridge.exe`
 */
export const BRIDGE_EXE_DOWNLOAD_URL = './releases/Quest3_XboxBridge.exe';

/**
 * 2D Desktop Landing Page & Built-In 60fps WebRTC PC Host Streamer.
 *
 * Strictly lives in the 2D DOM layer outside WebXR:
 * - Automatically hides on WebXR `sessionstart` (`renderer.xr.isPresenting === true`)
 *   and reappears on `sessionend`.
 * - Left Card: Meta Quest 3 (Client) -> "ENTER MIXED REALITY".
 * - Right Card: Windows PC Host (Streamer) -> 4-Digit PIN, "START 60FPS STREAM",
 *   local `ws://127.0.0.1:8765` Xbox Controller Bridge status + forwarding,
 *   direct `.EXE` download button, and client-side `JSZip` PC Host Kit download.
 */
export class DesktopLandingOverlay {
  private readonly rootEl: HTMLDivElement;
  private readonly returnToHubBtn: HTMLButtonElement;
  private readonly streamer: PcHostStreamer;

  // Dynamic UI references
  private readonly enterXrBtn: HTMLButtonElement;
  private readonly xrModeNoteEl: HTMLParagraphElement;
  private readonly pinDigitsEl: HTMLSpanElement;
  private readonly copyPinBtn: HTMLButtonElement;
  private readonly regenPinBtn: HTMLButtonElement;
  private readonly streamBtn: HTMLButtonElement;
  private readonly streamStatusEl: HTMLSpanElement;
  private readonly streamErrorEl: HTMLParagraphElement;
  private readonly previewVideoEl: HTMLVideoElement;
  private readonly previewWrapEl: HTMLDivElement;
  private readonly bridgePillEl: HTMLDivElement;
  private readonly bridgeDotEl: HTMLSpanElement;
  private readonly bridgeTextEl: HTMLSpanElement;
  private readonly kitDownloadBtn: HTMLButtonElement;
  private readonly lanBarEl: HTMLDivElement;
  private readonly lanUrlEl: HTMLElement;
  private readonly copyLanUrlBtn: HTMLButtonElement;
  private readonly lanVaultPathEl: HTMLElement;
  private readonly lanRomCountEl: HTMLSpanElement;
  private readonly openDataDirBtn: HTMLButtonElement;
  private readonly importHostRomBtn: HTMLButtonElement;
  private readonly openBrowserBtn: HTMLButtonElement;
  private readonly hostRomInputEl: HTMLInputElement;
  private readonly hostVaultDB = new QuestRetroVaultDB();

  private isInXrSession = false;
  private isHiddenForDesktopPreview = false;
  private copyResetTimer: number | null = null;
  private lanCopyResetTimer: number | null = null;
  private lanQuestUrl = '';
  private hostRomCount = 0;
  private xrListenersAttached = false;

  constructor() {
    this.streamer = new PcHostStreamer({
      onSnapshot: (snap) => this.renderStreamerSnapshot(snap),
      onLocalStream: (stream) => this.attachPreviewStream(stream),
    });

    this.rootEl = document.createElement('div');
    this.rootEl.id = 'retrodock-landing-overlay';
    this.rootEl.className = 'rd-landing';
    this.rootEl.setAttribute('role', 'region');
    this.rootEl.setAttribute('aria-label', 'RetroDock XR Launch & PC Host Hub');

    const shell = document.createElement('div');
    shell.className = 'rd-shell';

    // Clean top header
    const header = document.createElement('header');
    header.className = 'rd-header';

    const brand = document.createElement('div');
    brand.className = 'rd-brand';
    brand.textContent = 'RetroDock XR';

    const headerMeta = document.createElement('div');
    headerMeta.className = 'rd-header-meta';
    headerMeta.textContent =
      'Mixed Reality Retro Console · 60fps WebRTC PC Link';

    header.append(brand, headerMeta);

    // Compact LAN XR Server + Host PC Vault bar (auto-revealed only when served by RetroDock_XR_Portable.exe)
    this.lanBarEl = document.createElement('div');
    this.lanBarEl.className = 'rd-lan-bar';
    this.lanBarEl.hidden = true;

    const lanTopRow = document.createElement('div');
    lanTopRow.className = 'rd-lan-row';

    const lanInfoGroup = document.createElement('div');
    lanInfoGroup.className = 'rd-lan-info';

    const lanLabel = document.createElement('span');
    lanLabel.className = 'rd-lan-label';
    lanLabel.textContent = 'Servidor LAN XR Ativo · Abra no Meta Quest 3:';

    this.lanUrlEl = document.createElement('code');
    this.lanUrlEl.className = 'rd-lan-url';
    this.lanUrlEl.textContent = '';

    lanInfoGroup.append(lanLabel, this.lanUrlEl);

    const lanTopBtns = document.createElement('div');
    lanTopBtns.className = 'rd-lan-actions';

    this.copyLanUrlBtn = document.createElement('button');
    this.copyLanUrlBtn.type = 'button';
    this.copyLanUrlBtn.className = 'rd-btn-ghost';
    this.copyLanUrlBtn.textContent = 'Copiar URL Quest 3';
    this.copyLanUrlBtn.addEventListener('click', () => {
      void this.handleCopyLanUrl();
    });

    this.openBrowserBtn = document.createElement('button');
    this.openBrowserBtn.type = 'button';
    this.openBrowserBtn.className = 'rd-btn-ghost';
    this.openBrowserBtn.textContent = 'Abrir no Navegador';
    this.openBrowserBtn.hidden = true;
    this.openBrowserBtn.addEventListener('click', () => {
      void fetch('/api/open-external', {
        method: 'POST',
        headers: { 'X-RetroDock-Client': '1' },
      }).catch(() => {});
    });

    lanTopBtns.append(this.copyLanUrlBtn, this.openBrowserBtn);
    lanTopRow.append(lanInfoGroup, lanTopBtns);

    const lanVaultRow = document.createElement('div');
    lanVaultRow.className = 'rd-lan-row rd-lan-vault-row';

    const vaultInfoGroup = document.createElement('div');
    vaultInfoGroup.className = 'rd-lan-info';

    const vaultLabel = document.createElement('span');
    vaultLabel.className = 'rd-lan-vault-label';
    vaultLabel.textContent = 'Biblioteca & Saves no PC:';

    this.lanVaultPathEl = document.createElement('code');
    this.lanVaultPathEl.className = 'rd-lan-path';
    this.lanVaultPathEl.textContent = 'RetroDock_Data';

    this.lanRomCountEl = document.createElement('span');
    this.lanRomCountEl.className = 'rd-lan-count';
    this.lanRomCountEl.textContent = '0 ROMs';

    vaultInfoGroup.append(vaultLabel, this.lanVaultPathEl, this.lanRomCountEl);

    const vaultActions = document.createElement('div');
    vaultActions.className = 'rd-lan-actions';

    this.hostRomInputEl = document.createElement('input');
    this.hostRomInputEl.type = 'file';
    this.hostRomInputEl.multiple = true;
    this.hostRomInputEl.accept = [...SUPPORTED_ROM_EXTENSIONS, '.zip'].join(',');
    this.hostRomInputEl.hidden = true;
    this.hostRomInputEl.addEventListener('change', () => {
      if (this.hostRomInputEl.files && this.hostRomInputEl.files.length > 0) {
        void this.handleImportRomsToHostPc(this.hostRomInputEl.files);
      }
      this.hostRomInputEl.value = '';
    });

    this.importHostRomBtn = document.createElement('button');
    this.importHostRomBtn.type = 'button';
    this.importHostRomBtn.className = 'rd-btn-ghost';
    this.importHostRomBtn.textContent = '+ Importar ROMs no PC';
    this.importHostRomBtn.addEventListener('click', () => {
      this.hostRomInputEl.click();
    });

    this.openDataDirBtn = document.createElement('button');
    this.openDataDirBtn.type = 'button';
    this.openDataDirBtn.className = 'rd-btn-ghost';
    this.openDataDirBtn.textContent = 'Abrir Pasta ROMs/Saves';
    this.openDataDirBtn.addEventListener('click', () => {
      void fetch('/api/open-data-dir', {
        method: 'POST',
        headers: { 'X-RetroDock-Client': '1' },
      }).catch(() => {});
    });

    vaultActions.append(
      this.hostRomInputEl,
      this.importHostRomBtn,
      this.openDataDirBtn,
    );
    lanVaultRow.append(vaultInfoGroup, vaultActions);

    this.lanBarEl.append(lanTopRow, lanVaultRow);

    // Two-column balanced card grid
    const grid = document.createElement('main');
    grid.className = 'rd-grid';

    // -------------------------------------------------------------------------
    // LEFT CARD — META QUEST 3 (CLIENT)
    // -------------------------------------------------------------------------
    const clientCard = document.createElement('section');
    clientCard.className = 'rd-card rd-card-client';

    const clientKicker = document.createElement('div');
    clientKicker.className = 'rd-kicker rd-kicker-purple';
    clientKicker.textContent = 'Meta Quest 3 (Client)';

    const clientTitle = document.createElement('h1');
    clientTitle.className = 'rd-card-title';
    clientTitle.textContent = 'Enter the Mixed Reality Console Room';

    const clientDesc = document.createElement('p');
    clientDesc.className = 'rd-card-desc';
    clientDesc.textContent =
      'Step into your 90Hz passthrough retro desk with magnetic ROM cartridges, morphing CRT glass, and the translucent PC Link receiver cartridge.';

    const clientList = document.createElement('ul');
    clientList.className = 'rd-feature-list';
    const features = [
      'Snap .zip or raw ROM cartridges into the console slot with cached box art',
      'Dial in 4:3 CRT curvature, scanlines, and Memory Card save slots by hand',
      'Insert PC LINK STREAM and type the 4-digit PIN to play PC games at 60fps',
    ];
    for (const itemText of features) {
      const li = document.createElement('li');
      li.textContent = itemText;
      clientList.appendChild(li);
    }

    const clientFooter = document.createElement('div');
    clientFooter.className = 'rd-card-actions';

    this.enterXrBtn = document.createElement('button');
    this.enterXrBtn.type = 'button';
    this.enterXrBtn.className = 'rd-btn rd-btn-purple';
    this.enterXrBtn.textContent = 'ENTER MIXED REALITY';
    this.enterXrBtn.addEventListener('click', () => {
      this.handleEnterMixedReality();
    });

    this.xrModeNoteEl = document.createElement('p');
    this.xrModeNoteEl.className = 'rd-footnote';
    this.xrModeNoteEl.textContent =
      'Launches native WebXR passthrough on Quest 3, or desktop 3D preview on PC.';

    clientFooter.append(this.enterXrBtn, this.xrModeNoteEl);
    clientCard.append(
      clientKicker,
      clientTitle,
      clientDesc,
      clientList,
      clientFooter,
    );

    // -------------------------------------------------------------------------
    // RIGHT CARD — WINDOWS PC HOST (STREAMER)
    // -------------------------------------------------------------------------
    const hostCard = document.createElement('section');
    const urlParams = new URLSearchParams(window.location.search);
    const isPcHostFocus = urlParams.get('mode')?.toLowerCase() === 'pchost';
    hostCard.className = isPcHostFocus
      ? 'rd-card rd-card-host is-focused-host'
      : 'rd-card rd-card-host';

    const hostKicker = document.createElement('div');
    hostKicker.className = 'rd-kicker rd-kicker-orange';
    hostKicker.textContent = 'Windows PC Host (Streamer)';

    const hostTitle = document.createElement('h2');
    hostTitle.className = 'rd-card-title';
    hostTitle.textContent = 'Stream 60fps Gameplay Directly from Browser';

    const hostDesc = document.createElement('p');
    hostDesc.className = 'rd-card-desc';
    hostDesc.textContent =
      'Share any PC game or monitor with stereo audio directly to your Quest 3 over peer-to-peer WebRTC — no external video software required.';

    // 4-Digit PIN section (separated by clean hairline divider, no nested card box)
    const pinSection = document.createElement('div');
    pinSection.className = 'rd-pin-row';

    const pinLeft = document.createElement('div');
    pinLeft.className = 'rd-pin-group';

    const pinCaption = document.createElement('span');
    pinCaption.className = 'rd-label';
    pinCaption.textContent = 'Host Pairing PIN';

    this.pinDigitsEl = document.createElement('span');
    this.pinDigitsEl.className = 'rd-pin-digits';
    this.pinDigitsEl.textContent = this.formatPin(this.streamer.getPin());

    pinLeft.append(pinCaption, this.pinDigitsEl);

    const pinBtns = document.createElement('div');
    pinBtns.className = 'rd-pin-btns';

    this.copyPinBtn = document.createElement('button');
    this.copyPinBtn.type = 'button';
    this.copyPinBtn.className = 'rd-btn-ghost';
    this.copyPinBtn.textContent = 'Copy PIN';
    this.copyPinBtn.addEventListener('click', () => {
      void this.handleCopyPin();
    });

    this.regenPinBtn = document.createElement('button');
    this.regenPinBtn.type = 'button';
    this.regenPinBtn.className = 'rd-btn-ghost';
    this.regenPinBtn.textContent = 'New PIN';
    this.regenPinBtn.addEventListener('click', () => {
      this.streamer.regeneratePin();
    });

    pinBtns.append(this.copyPinBtn, this.regenPinBtn);
    pinSection.append(pinLeft, pinBtns);

    // Primary 60fps Stream Button + live stream state
    const streamSection = document.createElement('div');
    streamSection.className = 'rd-stream-section';

    this.streamBtn = document.createElement('button');
    this.streamBtn.type = 'button';
    this.streamBtn.className = 'rd-btn rd-btn-orange';
    this.streamBtn.textContent = 'START 60FPS STREAM';
    this.streamBtn.addEventListener('click', () => {
      if (this.streamer.isStreaming()) {
        this.streamer.stopStream();
      } else {
        void this.streamer.startStream();
      }
    });

    const streamMetaRow = document.createElement('div');
    streamMetaRow.className = 'rd-stream-meta';

    this.streamStatusEl = document.createElement('span');
    this.streamStatusEl.className = 'rd-stream-status';
    this.streamStatusEl.textContent = 'Standby · Ready to capture display';
    streamMetaRow.appendChild(this.streamStatusEl);

    this.streamErrorEl = document.createElement('p');
    this.streamErrorEl.className = 'rd-error-text';
    this.streamErrorEl.hidden = true;

    this.previewWrapEl = document.createElement('div');
    this.previewWrapEl.className = 'rd-preview-wrap';
    this.previewWrapEl.hidden = true;

    this.previewVideoEl = document.createElement('video');
    this.previewVideoEl.className = 'rd-preview-video';
    this.previewVideoEl.autoplay = true;
    this.previewVideoEl.playsInline = true;
    this.previewVideoEl.muted = true;
    this.previewWrapEl.appendChild(this.previewVideoEl);

    streamSection.append(
      this.streamBtn,
      streamMetaRow,
      this.streamErrorEl,
      this.previewWrapEl,
    );

    // Controller Bridge Live Status Pill + Direct .EXE Download + Full Kit .ZIP
    const bridgeSection = document.createElement('div');
    bridgeSection.className = 'rd-bridge-section';

    this.bridgePillEl = document.createElement('div');
    this.bridgePillEl.className = 'rd-bridge-pill is-offline';
    this.bridgePillEl.setAttribute('role', 'status');
    this.bridgePillEl.setAttribute('aria-live', 'polite');

    this.bridgeDotEl = document.createElement('span');
    this.bridgeDotEl.className = 'rd-bridge-dot';
    this.bridgeDotEl.setAttribute('aria-hidden', 'true');

    this.bridgeTextEl = document.createElement('span');
    this.bridgeTextEl.textContent =
      'Controller Bridge: Offline (Video-Only Mode)';

    this.bridgePillEl.append(this.bridgeDotEl, this.bridgeTextEl);

    const downloadActions = document.createElement('div');
    downloadActions.className = 'rd-download-stack';

    const exeDownloadLink = document.createElement('a');
    exeDownloadLink.href = BRIDGE_EXE_DOWNLOAD_URL;
    exeDownloadLink.download = 'Quest3_XboxBridge.exe';
    exeDownloadLink.className = 'rd-btn rd-btn-secondary';
    exeDownloadLink.textContent = 'Download Xbox Controller Bridge (.EXE)';

    this.kitDownloadBtn = document.createElement('button');
    this.kitDownloadBtn.type = 'button';
    this.kitDownloadBtn.className = 'rd-btn rd-btn-outline';
    this.kitDownloadBtn.textContent = 'DOWNLOAD PC HOST KIT (.ZIP)';
    this.kitDownloadBtn.addEventListener('click', () => {
      void this.handleDownloadKitZip();
    });

    downloadActions.append(exeDownloadLink, this.kitDownloadBtn);
    bridgeSection.append(this.bridgePillEl, downloadActions);

    hostCard.append(
      hostKicker,
      hostTitle,
      hostDesc,
      pinSection,
      streamSection,
      bridgeSection,
    );

    grid.append(clientCard, hostCard);
    shell.append(header, this.lanBarEl, grid);
    this.rootEl.appendChild(shell);

    // Subtle desktop-only button to return from 3D simulator preview back to the 2D PC Host landing page.
    // Strictly hidden whenever `renderer.xr.isPresenting === true`.
    this.returnToHubBtn = document.createElement('button');
    this.returnToHubBtn.type = 'button';
    this.returnToHubBtn.className = 'rd-return-btn';
    this.returnToHubBtn.textContent = '← Desktop Hub / PC Host';
    this.returnToHubBtn.hidden = true;
    this.returnToHubBtn.addEventListener('click', () => {
      if (this.isPresentingXR()) return;
      this.isHiddenForDesktopPreview = false;
      this.syncOverlayVisibility();
    });
  }

  /**
   * Mounts the 2D landing screen into the DOM and starts local Xbox bridge probing.
   */
  mount(): void {
    const host = document.getElementById('root') ?? document.body;
    host.appendChild(this.rootEl);
    document.body.appendChild(this.returnToHubBtn);
    this.streamer.setBridgePollingEnabled(true);
    this.renderStreamerSnapshot(this.streamer.getSnapshot());
    this.syncOverlayVisibility();
    void this.probePortableLanServer();
  }

  /**
   * Binds directly to XR Blocks' WebXR renderer (`sessionstart` / `sessionend`)
   * and hides the default `#XRButtonWrapper` so our two-card landing screen acts
   * as the sole 2D entry hub.
   */
  attachToXRBlocks(): void {
    // Keep XR Blocks' native XRButton hidden so our "ENTER MIXED REALITY" CTA drives it cleanly
    const defaultWrapper = xb.core.xrButton?.domElement;
    if (defaultWrapper) {
      defaultWrapper.style.display = 'none';
    }

    if (this.xrListenersAttached) return;
    this.xrListenersAttached = true;

    const onSessionStart = () => {
      this.isInXrSession = true;
      this.syncOverlayVisibility();
    };

    const onSessionEnd = () => {
      this.isInXrSession = false;
      this.isHiddenForDesktopPreview = false;
      this.syncOverlayVisibility();
    };

    const xr = xb.core.renderer?.xr as
      | {
          addEventListener?: (type: string, listener: () => void) => void;
          isPresenting?: boolean;
        }
      | undefined;
    if (xr?.addEventListener) {
      xr.addEventListener('sessionstart', onSessionStart);
      xr.addEventListener('sessionend', onSessionEnd);
    }

    const sessionMgr = (
      xb.core as unknown as {
        webXRSessionManager?: EventTarget;
      }
    ).webXRSessionManager;
    if (sessionMgr) {
      sessionMgr.addEventListener('sessionstart', onSessionStart);
      sessionMgr.addEventListener('sessionend', onSessionEnd);
    }

    // Update client card hint once we know whether real WebXR is supported
    if (xb.core.xrButton?.xrButtonElement) {
      this.xrModeNoteEl.textContent =
        'WebXR Ready · Tap to enter Quest 3 Mixed Reality passthrough.';
    } else {
      this.xrModeNoteEl.textContent =
        'Desktop Mode · Opens the interactive 3D Mixed Reality simulator.';
    }

    this.syncOverlayVisibility();
  }

  private isPresentingXR(): boolean {
    return (
      this.isInXrSession || Boolean(xb.core.renderer?.xr?.isPresenting)
    );
  }

  private syncOverlayVisibility(): void {
    const presenting = this.isPresentingXR();

    if (presenting) {
      // Strictly hide ALL 2D landing & desktop host UI inside WebXR
      this.rootEl.hidden = true;
      this.rootEl.style.display = 'none';
      this.returnToHubBtn.hidden = true;
      this.streamer.setBridgePollingEnabled(false);
      return;
    }

    if (this.isHiddenForDesktopPreview) {
      this.rootEl.hidden = true;
      this.rootEl.style.display = 'none';
      this.returnToHubBtn.hidden = false;
      // Keep bridge polling alive if user started a stream in the background
      this.streamer.setBridgePollingEnabled(this.streamer.isStreaming());
      return;
    }

    this.rootEl.hidden = false;
    this.rootEl.style.display = 'flex';
    this.returnToHubBtn.hidden = true;
    this.streamer.setBridgePollingEnabled(true);
  }

  private handleEnterMixedReality(): void {
    const nativeXrBtn = xb.core.xrButton?.xrButtonElement;
    if (nativeXrBtn && !nativeXrBtn.disabled) {
      // On Quest 3 / WebXR-capable headset, invoke real immersive-ar session start
      nativeXrBtn.click();
      return;
    }

    // On desktop browsers where XR Blocks runs the 3D simulator, dismiss 2D landing
    const simBtn = xb.core.xrButton?.simulatorButtonElement;
    if (simBtn && !simBtn.disabled) {
      simBtn.click();
    }
    this.isHiddenForDesktopPreview = true;
    this.syncOverlayVisibility();
  }

  private async handleCopyPin(): Promise<void> {
    const pin = this.streamer.getPin();
    try {
      await navigator.clipboard.writeText(pin);
      this.copyPinBtn.textContent = 'Copied';
    } catch {
      this.copyPinBtn.textContent = pin;
    }
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
    }
    this.copyResetTimer = window.setTimeout(() => {
      this.copyResetTimer = null;
      this.copyPinBtn.textContent = 'Copy PIN';
    }, 1500);
  }

  private async probePortableLanServer(): Promise<void> {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 1500);
    try {
      const response = await fetch('/api/lan-info', {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok) return;
      const data = (await response.json()) as {
        portableServer?: boolean;
        vaultEnabled?: boolean;
        webviewMode?: boolean;
        questHttpsUrl?: string;
        dataDir?: string;
        romCount?: number;
      };
      if (data.portableServer && typeof data.questHttpsUrl === 'string' && data.questHttpsUrl) {
        this.lanQuestUrl = data.questHttpsUrl;
        this.lanUrlEl.textContent = data.questHttpsUrl;
        if (typeof data.dataDir === 'string' && data.dataDir) {
          this.lanVaultPathEl.textContent = data.dataDir;
        }
        if (typeof data.romCount === 'number') {
          this.hostRomCount = data.romCount;
          this.updateHostRomCountLabel();
        }
        const isLocalhost =
          window.location.hostname === '127.0.0.1' ||
          window.location.hostname === 'localhost';
        this.openDataDirBtn.hidden = !isLocalhost;
        this.openBrowserBtn.hidden = !(isLocalhost && data.webviewMode);
        this.lanBarEl.hidden = false;
      }
    } catch {
      // Running outside the portable Rust server (e.g. static host / dev server) — stay silent
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  private updateHostRomCountLabel(): void {
    this.lanRomCountEl.textContent =
      this.hostRomCount === 1 ? '1 ROM no PC' : `${this.hostRomCount} ROMs no PC`;
  }

  private async handleImportRomsToHostPc(files: FileList): Promise<void> {
    if (this.importHostRomBtn.disabled) return;
    const list = Array.from(files);
    if (list.length === 0) return;

    this.importHostRomBtn.disabled = true;
    this.importHostRomBtn.textContent = 'Importando...';
    let imported = 0;

    try {
      await this.hostVaultDB.init();
      for (const file of list) {
        try {
          const extracted = await extractRomFromFile(file);
          const id = `rom_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const record: StoredRomRecord = {
            id,
            title: extracted.displayTitle,
            consoleType: extracted.detected.consoleType,
            core: extracted.detected.core,
            extension: extracted.detected.extension,
            romBlob: extracted.romBlob,
            shellColor: extracted.detected.shellColor,
            createdAt: Date.now() + imported,
          };
          await this.hostVaultDB.saveRom(record);
          imported++;

          // Fetch & cache box-art cover on the Host PC asynchronously
          void fetchBoxArtCoverBlob(
            extracted.cleanTitle,
            extracted.detected.consoleType,
            extracted.detected.extension,
          ).then((cover) => {
            if (cover) {
              void this.hostVaultDB.updateRomCover(record.id, cover);
            }
          });
        } catch (err) {
          console.error('[RetroDock] Failed to import ROM into Host PC:', file.name, err);
        }
      }

      if (imported > 0) {
        this.hostRomCount += imported;
        this.updateHostRomCountLabel();
        this.importHostRomBtn.textContent = `+${imported} ROM(s) Salva(s)!`;
      } else {
        this.importHostRomBtn.textContent = 'Nenhuma ROM válida';
      }
    } finally {
      window.setTimeout(() => {
        this.importHostRomBtn.textContent = '+ Importar ROMs no PC';
        this.importHostRomBtn.disabled = false;
      }, 2000);
    }
  }

  private async handleCopyLanUrl(): Promise<void> {
    if (!this.lanQuestUrl) return;
    try {
      await navigator.clipboard.writeText(this.lanQuestUrl);
      this.copyLanUrlBtn.textContent = 'URL Copiada!';
    } catch {
      this.copyLanUrlBtn.textContent = this.lanQuestUrl;
    }
    if (this.lanCopyResetTimer !== null) {
      window.clearTimeout(this.lanCopyResetTimer);
    }
    this.lanCopyResetTimer = window.setTimeout(() => {
      this.lanCopyResetTimer = null;
      this.copyLanUrlBtn.textContent = 'Copiar URL Quest 3';
    }, 1800);
  }

  private async handleDownloadKitZip(): Promise<void> {
    if (this.kitDownloadBtn.disabled) return;
    const originalText = this.kitDownloadBtn.textContent ?? 'DOWNLOAD PC HOST KIT (.ZIP)';
    this.kitDownloadBtn.disabled = true;
    this.kitDownloadBtn.textContent = 'GENERATING KIT (.ZIP)...';
    try {
      await downloadPcHostKitZip();
      this.kitDownloadBtn.textContent = 'KIT DOWNLOADED (.ZIP)';
      window.setTimeout(() => {
        this.kitDownloadBtn.textContent = originalText;
        this.kitDownloadBtn.disabled = false;
      }, 1800);
    } catch (error) {
      console.error('[RetroDock] Failed to generate PC Host Kit ZIP:', error);
      this.kitDownloadBtn.textContent = 'DOWNLOAD FAILED — RETRY';
      this.kitDownloadBtn.disabled = false;
    }
  }

  private attachPreviewStream(stream: MediaStream | null): void {
    if (stream) {
      this.previewVideoEl.srcObject = stream;
      this.previewWrapEl.hidden = false;
      void this.previewVideoEl.play().catch(() => {});
    } else {
      this.previewVideoEl.pause();
      this.previewVideoEl.srcObject = null;
      this.previewWrapEl.hidden = true;
    }
  }

  private renderStreamerSnapshot(snap: PcHostStreamerSnapshot): void {
    this.pinDigitsEl.textContent = this.formatPin(snap.pin);
    const live =
      snap.streamStatus === 'starting' ||
      snap.streamStatus === 'waiting' ||
      snap.streamStatus === 'connected';
    this.regenPinBtn.disabled = live;

    if (snap.streamStatus === 'starting') {
      this.streamBtn.textContent = 'STARTING CAPTURE...';
      this.streamBtn.className = 'rd-btn rd-btn-orange';
      this.streamStatusEl.textContent = 'Select a screen or game window...';
      this.streamStatusEl.dataset.state = 'waiting';
    } else if (snap.streamStatus === 'waiting') {
      this.streamBtn.textContent = 'STOP STREAM';
      this.streamBtn.className = 'rd-btn rd-btn-danger';
      const audioTag = snap.hasAudioTrack ? 'Video + Stereo Audio' : 'Video Only';
      this.streamStatusEl.textContent = `Streaming 60fps (${audioTag}) · Waiting for Quest 3 PIN ${snap.pin}`;
      this.streamStatusEl.dataset.state = 'waiting';
    } else if (snap.streamStatus === 'connected') {
      this.streamBtn.textContent = 'STOP STREAM';
      this.streamBtn.className = 'rd-btn rd-btn-danger';
      const audioTag = snap.hasAudioTrack ? '60fps + Audio' : '60fps Video';
      this.streamStatusEl.textContent = `Quest 3 Connected · Live P2P (${audioTag})`;
      this.streamStatusEl.dataset.state = 'connected';
    } else {
      this.streamBtn.textContent = 'START 60FPS STREAM';
      this.streamBtn.className = 'rd-btn rd-btn-orange';
      this.streamStatusEl.textContent = 'Standby · Ready to capture display at 60fps';
      this.streamStatusEl.dataset.state = 'idle';
    }

    if (snap.errorMessage) {
      this.streamErrorEl.textContent = snap.errorMessage;
      this.streamErrorEl.hidden = false;
    } else {
      this.streamErrorEl.hidden = true;
    }

    if (snap.bridgeConnected) {
      this.bridgePillEl.className = 'rd-bridge-pill is-online';
      this.bridgeTextEl.textContent = 'Controller Bridge: Xbox 360 Active';
    } else {
      this.bridgePillEl.className = 'rd-bridge-pill is-offline';
      this.bridgeTextEl.textContent =
        'Controller Bridge: Offline (Video-Only Mode)';
    }
  }

  private formatPin(pin: string): string {
    return pin.split('').join(' ');
  }

  dispose(): void {
    if (this.copyResetTimer !== null) {
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = null;
    }
    if (this.lanCopyResetTimer !== null) {
      window.clearTimeout(this.lanCopyResetTimer);
      this.lanCopyResetTimer = null;
    }
    this.streamer.dispose();
    this.rootEl.remove();
    this.returnToHubBtn.remove();
  }
}
