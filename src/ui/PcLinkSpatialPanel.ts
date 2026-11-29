import * as xb from 'xrblocks';
import {
  loadLastPcLinkPin,
  type PcLinkSnapshot,
} from '../pclink/PcLinkTypes.ts';

export interface PcLinkPanelCallbacks {
  onLinkPin: (pin: string) => void;
  onDisconnect: () => void;
  onToggleScreenMode: () => void;
  onKeypadBeep: (digit: number) => void;
  onButtonClick: () => void;
}

/**
 * Compact floating 3D Spatial PC Link Control Panel (`xb.UICard`) spawned
 * beside the console whenever the translucent "PC LINK STREAM" cartridge is
 * snapped into the main slot while the Power Switch is ON.
 *
 * Includes:
 * - Tactile 3D numeric keypad (0–9, CLEAR, LINK) with localStorage last-PIN auto-fill
 * - "SCREEN MODE" quick toggle (16:9 FLAT <-> 4:3 CRT)
 * - "STATS HUD" toggle displaying incoming resolution, live FPS, & connection state
 * - "DISCONNECT" button
 */
export class PcLinkSpatialPanel extends xb.Script {
  readonly card: xb.UICard;

  private readonly callbacks: PcLinkPanelCallbacks;
  private pinEntry = '';
  private statsHudVisible = true;
  private screenIsCrt = false;

  private lastSnapshot: PcLinkSnapshot = {
    status: 'standby',
    pin: '',
    peerId: null,
    resolutionWidth: 0,
    resolutionHeight: 0,
    fps: 0,
    connectionLabel: 'STANDBY',
    hasStream: false,
    errorMessage: null,
  };

  private readonly pinDisplayText: xb.UIText;
  private readonly statusBannerText: xb.UIText;
  private readonly linkBtn: xb.UIButton;
  private readonly screenModeBtn: xb.UIButton;
  private readonly statsHudToggleBtn: xb.UIButton;
  private readonly statsHudPanel: xb.UIPanel;
  private readonly statsStateText: xb.UIText;
  private readonly statsResText: xb.UIText;
  private readonly statsFpsText: xb.UIText;
  private readonly disconnectBtn: xb.UIButton;

  constructor(callbacks: PcLinkPanelCallbacks) {
    super();
    this.callbacks = callbacks;
    this.name = 'PcLinkSpatialPanel';

    // Auto-fill last used 4-digit PIN from localStorage
    this.pinEntry = loadLastPcLinkPin();

    // Header
    const titleText = new xb.UIText({
      text: 'PC LINK STREAM',
      style: { fontSize: 17, fontWeight: 'bold', color: '#ff8a3d' },
    });
    const subtitleText = new xb.UIText({
      text: '60FPS WEBRTC + XINPUT RECEIVER',
      style: { fontSize: 10, fontWeight: 'bold', color: '#22d3ee' },
    });

    const headerPanel = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 2,
      },
      children: [titleText, subtitleText],
    });

    // Status pill
    this.statusBannerText = new xb.UIText({
      text: 'PC LINK READY — ENTER HOST PIN',
      style: {
        fontSize: 11,
        fontWeight: 'bold',
        color: '#94a3b8',
        textAlign: 'center',
      },
    });
    const statusBox = new xb.UIPanel({
      style: {
        width: '100%',
        padding: 7,
        borderRadius: 10,
        backgroundColor: 'rgba(15, 23, 42, 0.92)',
        alignItems: 'center',
      },
      children: [this.statusBannerText],
    });

    // 4-Digit PIN readout
    this.pinDisplayText = new xb.UIText({
      text: this.formatPinDisplay(this.pinEntry),
      style: {
        fontSize: 28,
        fontWeight: 'bold',
        color: '#22d3ee',
        textAlign: 'center',
      },
    });
    const pinReadoutBox = new xb.UIPanel({
      style: {
        width: '100%',
        paddingTop: 8,
        paddingBottom: 8,
        borderRadius: 12,
        backgroundColor: 'rgba(8, 13, 24, 0.96)',
        alignItems: 'center',
      },
      children: [
        new xb.UIText({
          text: 'HOST 4-DIGIT PIN',
          style: { fontSize: 10, fontWeight: 'bold', color: '#64748b' },
        }),
        this.pinDisplayText,
      ],
    });

    // Tactile 3D Numeric Keypad (0–9, CLEAR, LINK)
    const makeDigitBtn = (digit: number) =>
      new xb.UIButton({
        label: String(digit),
        style: {
          flexGrow: 1,
          fontSize: 16,
          fontWeight: 'bold',
          paddingTop: 8,
          paddingBottom: 8,
        },
        onClick: () => {
          this.callbacks.onKeypadBeep(digit);
          if (this.pinEntry.length < 4) {
            this.pinEntry += String(digit);
            this.refreshPinDisplay();
          }
        },
      });

    const clearBtn = new xb.UIButton({
      label: 'CLEAR',
      style: {
        flexGrow: 1,
        fontSize: 12,
        fontWeight: 'bold',
        paddingTop: 8,
        paddingBottom: 8,
      },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.pinEntry = '';
        this.refreshPinDisplay();
      },
    });

    this.linkBtn = new xb.UIButton({
      label: 'LINK',
      style: {
        flexGrow: 1,
        fontSize: 13,
        fontWeight: 'bold',
        paddingTop: 8,
        paddingBottom: 8,
      },
      onClick: () => {
        this.callbacks.onButtonClick();
        if (this.pinEntry.length === 4) {
          this.callbacks.onLinkPin(this.pinEntry);
        }
      },
    });

    const keypadRows = [
      [makeDigitBtn(1), makeDigitBtn(2), makeDigitBtn(3)],
      [makeDigitBtn(4), makeDigitBtn(5), makeDigitBtn(6)],
      [makeDigitBtn(7), makeDigitBtn(8), makeDigitBtn(9)],
      [clearBtn, makeDigitBtn(0), this.linkBtn],
    ].map(
      (rowChildren) =>
        new xb.UIPanel({
          style: { width: '100%', flexDirection: 'row', gap: 6 },
          children: rowChildren,
        }),
    );

    const keypadContainer = new xb.UIPanel({
      style: { width: '100%', flexDirection: 'column', gap: 6 },
      children: keypadRows,
    });

    // Quick toggles row: SCREEN MODE + STATS HUD
    this.screenModeBtn = new xb.UIButton({
      label: 'SCREEN: 16:9 FLAT',
      icon: 'tv',
      style: {
        flexGrow: 1,
        fontSize: 11,
        fontWeight: 'bold',
        paddingTop: 7,
        paddingBottom: 7,
      },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.callbacks.onToggleScreenMode();
      },
    });

    this.statsHudToggleBtn = new xb.UIButton({
      label: 'STATS HUD: ON',
      icon: 'monitoring',
      style: {
        flexGrow: 1,
        fontSize: 11,
        fontWeight: 'bold',
        paddingTop: 7,
        paddingBottom: 7,
      },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.statsHudVisible = !this.statsHudVisible;
        this.statsHudPanel.visible = this.statsHudVisible;
        this.statsHudToggleBtn.label = this.statsHudVisible
          ? 'STATS HUD: ON'
          : 'STATS HUD: OFF';
      },
    });

    const quickRow = new xb.UIPanel({
      style: { width: '100%', flexDirection: 'row', gap: 6 },
      children: [this.screenModeBtn, this.statsHudToggleBtn],
    });

    // Collapsible STATS HUD panel (Resolution, FPS, Connection State)
    this.statsStateText = new xb.UIText({
      text: 'STATE : STANDBY',
      style: { fontSize: 11, fontWeight: 'bold', color: '#94a3b8' },
    });
    this.statsResText = new xb.UIText({
      text: 'RES   : -- x --',
      style: { fontSize: 11, fontWeight: 'bold', color: '#e2e8f0' },
    });
    this.statsFpsText = new xb.UIText({
      text: 'RATE  : -- FPS',
      style: { fontSize: 11, fontWeight: 'bold', color: '#22d3ee' },
    });

    this.statsHudPanel = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'column',
        alignItems: 'flex-start',
        gap: 3,
        padding: 8,
        borderRadius: 10,
        backgroundColor: 'rgba(6, 12, 22, 0.94)',
      },
      children: [this.statsStateText, this.statsResText, this.statsFpsText],
    });

    // DISCONNECT button
    this.disconnectBtn = new xb.UIButton({
      label: 'DISCONNECT',
      icon: 'link_off',
      disabled: true,
      style: {
        width: '100%',
        fontSize: 13,
        fontWeight: 'bold',
        paddingTop: 8,
        paddingBottom: 8,
      },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.callbacks.onDisconnect();
      },
    });

    this.card = new xb.UICard({
      size: { width: 0.36, height: 'auto' },
      manipulation: true,
      edge: true,
      style: {
        flexDirection: 'column',
        gap: 9,
        padding: 13,
        borderRadius: 20,
        backgroundColor: 'rgba(11, 16, 28, 0.95)',
      },
      children: [
        headerPanel,
        statusBox,
        pinReadoutBox,
        keypadContainer,
        quickRow,
        this.statsHudPanel,
        this.disconnectBtn,
      ],
    });
    this.card.name = 'PcLinkControlCard';

    // Floats cleanly to the left of the console/Virtual Screen with zero overlap
    this.card.position.set(-0.49, 0.34, -0.08);
    this.card.rotation.set(-0.08, 0.36, 0);
    this.add(this.card);

    this.visible = false;
    this.refreshPinDisplay();
  }

  open(): void {
    // Re-sync last saved PIN if user hasn't typed a partial new one
    if (this.pinEntry.length === 0) {
      this.pinEntry = loadLastPcLinkPin();
    }
    this.visible = true;
    this.refreshPinDisplay();
    this.syncSnapshot(this.lastSnapshot);
  }

  close(): void {
    this.visible = false;
  }

  getEnteredPin(): string {
    return this.pinEntry;
  }

  /** Syncs the SCREEN MODE button label with VirtualScreen's crtMorph (0=16:9, 1=4:3 CRT). */
  syncScreenMode(crtMorph: number): void {
    this.screenIsCrt = crtMorph >= 0.45;
    const nextLabel = this.screenIsCrt ? 'SCREEN: 4:3 CRT' : 'SCREEN: 16:9 FLAT';
    if (this.screenModeBtn.label !== nextLabel) {
      this.screenModeBtn.label = nextLabel;
    }
  }

  syncSnapshot(snapshot: PcLinkSnapshot): void {
    this.lastSnapshot = snapshot;

    // Banner status text + color
    let nextBanner = 'PC LINK READY — ENTER HOST PIN';
    let nextBannerColor = '#94a3b8';
    if (snapshot.status === 'connected') {
      nextBanner = `${snapshot.connectionLabel} (PIN ${snapshot.pin})`;
      nextBannerColor = '#4ade80';
    } else if (snapshot.status === 'waiting') {
      nextBanner = snapshot.connectionLabel;
      nextBannerColor = '#38bdf8';
    } else if (snapshot.status === 'connecting') {
      nextBanner = snapshot.connectionLabel;
      nextBannerColor = '#fbbf24';
    } else if (snapshot.status === 'error') {
      nextBanner = snapshot.errorMessage || 'LINK ERROR';
      nextBannerColor = '#f87171';
    }
    if (this.statusBannerText.text !== nextBanner) {
      this.statusBannerText.text = nextBanner;
    }
    if (this.statusBannerText.style.color !== nextBannerColor) {
      this.statusBannerText.style.color = nextBannerColor;
    }

    // Live STATS HUD rows
    const nextState = `STATE : ${snapshot.connectionLabel}`;
    const nextStateColor =
      snapshot.status === 'connected'
        ? '#4ade80'
        : snapshot.status === 'error'
          ? '#f87171'
          : '#fbbf24';
    if (this.statsStateText.text !== nextState) {
      this.statsStateText.text = nextState;
    }
    if (this.statsStateText.style.color !== nextStateColor) {
      this.statsStateText.style.color = nextStateColor;
    }

    const resLabel =
      snapshot.resolutionWidth > 0 && snapshot.resolutionHeight > 0
        ? `${snapshot.resolutionWidth} x ${snapshot.resolutionHeight}`
        : '-- x --';
    const nextRes = `RES   : ${resLabel}`;
    if (this.statsResText.text !== nextRes) {
      this.statsResText.text = nextRes;
    }

    const fpsLabel =
      snapshot.hasStream && snapshot.fps > 0
        ? `${snapshot.fps} FPS`
        : snapshot.hasStream
          ? 'SYNCING...'
          : '-- FPS';
    const nextFps = `RATE  : ${fpsLabel}`;
    if (this.statsFpsText.text !== nextFps) {
      this.statsFpsText.text = nextFps;
    }

    const isSessionLive =
      snapshot.status === 'connecting' ||
      snapshot.status === 'waiting' ||
      snapshot.status === 'connected';
    this.disconnectBtn.disabled = !isSessionLive;

    this.refreshPinDisplay();
  }

  private refreshPinDisplay(): void {
    const nextPin = this.formatPinDisplay(this.pinEntry);
    if (this.pinDisplayText.text !== nextPin) {
      this.pinDisplayText.text = nextPin;
    }
    const isBusy =
      this.lastSnapshot.status === 'connecting' ||
      this.lastSnapshot.status === 'waiting' ||
      this.lastSnapshot.status === 'connected';
    this.linkBtn.disabled = this.pinEntry.length !== 4 || isBusy;
  }

  private formatPinDisplay(digits: string): string {
    const padded = digits.padEnd(4, '_');
    return padded.split('').join(' ');
  }
}
