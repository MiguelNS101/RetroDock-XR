import * as xb from 'xrblocks';
import type { InputRouter } from '../input/InputRouter.ts';
import {
  RETRO_BUTTONS,
  type InputSourceMode,
  type PlayerPort,
  type RetroButton,
} from '../input/InputTypes.ts';

export interface RemapPanelCallbacks {
  onPlayClick: () => void;
  onResetProfile: (player: PlayerPort) => void;
  onSourceModeCycled: (player: PlayerPort, nextMode: InputSourceMode) => void;
  onClose: () => void;
}

const SOURCE_LABELS: Record<InputSourceMode, string> = {
  bluetooth: 'Auto Bluetooth',
  'quest-touch': 'Quest Touch',
  'virtual-hand': 'Virtual Hand Pad',
};

const PANEL_UPDATE_INTERVAL = 1 / 15;

/**
 * Floating 3D Spatial Button Remapping Panel (`xb.UICard`) angled ergonomically
 * above the Console Deck. Features:
 * - PLAYER 1 / PLAYER 2 tabs + live input source cycle & device name indicator
 * - Interactive 12-button retro controller diagram (UP/DOWN/LEFT/RIGHT, A/B/X/Y,
 *   L/R, START/SELECT) with real-time Live Input Tester highlights
 * - Click-to-Bind pulsing orange listening mode persisted per console core
 * - "RESET DEFAULT" and "CLOSE" controls
 */
export class RemapSpatialPanel extends xb.Script {
  readonly card: xb.UICard;

  private readonly router: InputRouter;
  private readonly callbacks: RemapPanelCallbacks;

  private selectedPort: PlayerPort = 1;
  private readonly p1TabBtn: xb.UIButton;
  private readonly p2TabBtn: xb.UIButton;
  private readonly sourceCycleBtn: xb.UIButton;
  private readonly profileBadgeText: xb.UIText;
  private readonly deviceStatusText: xb.UIText;
  private readonly helperText: xb.UIText;
  private readonly diagramButtons = new Map<RetroButton, xb.UIButton>();
  private readonly lastButtonBg = new Map<RetroButton, string>();

  private pulseTime = 0;
  private updateAccum = 0;

  constructor(router: InputRouter, callbacks: RemapPanelCallbacks) {
    super();
    this.name = 'RemapSpatialPanel';
    this.router = router;
    this.callbacks = callbacks;

    // Header bar
    this.profileBadgeText = new xb.UIText({
      text: 'PROFILE: DEFAULT',
      style: {
        fontSize: 13,
        fontWeight: 'bold',
        color: '#38bdf8',
      },
    });

    const closeTopBtn = new xb.UIButton({
      label: 'Close',
      icon: 'close',
      style: {
        fontSize: 12,
        paddingTop: 4,
        paddingBottom: 4,
        paddingLeft: 10,
        paddingRight: 10,
      },
      onClick: () => {
        this.callbacks.onPlayClick();
        this.router.cancelListening();
        this.callbacks.onClose();
      },
    });

    const headerRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
      },
      children: [
        new xb.UIPanel({
          style: { flexDirection: 'column', gap: 2, alignItems: 'flex-start' },
          children: [
            new xb.UIText({
              text: 'CONTROLLER INPUT & REMAP',
              style: { fontSize: 19, fontWeight: 'bold', color: '#f8fafc' },
            }),
            this.profileBadgeText,
          ],
        }),
        closeTopBtn,
      ],
    });

    // Player 1 / Player 2 selector tabs + Source cycle button
    this.p1TabBtn = new xb.UIButton({
      label: 'PLAYER 1',
      style: { flexGrow: 1, fontSize: 14, paddingTop: 7, paddingBottom: 7 },
      onClick: () => this.selectPort(1),
    });
    this.p2TabBtn = new xb.UIButton({
      label: 'PLAYER 2',
      style: { flexGrow: 1, fontSize: 14, paddingTop: 7, paddingBottom: 7 },
      onClick: () => this.selectPort(2),
    });

    this.sourceCycleBtn = new xb.UIButton({
      label: 'Source: Auto Bluetooth',
      icon: 'sports_esports',
      style: { flexGrow: 1.4, fontSize: 13, paddingTop: 7, paddingBottom: 7 },
      onClick: () => {
        this.callbacks.onPlayClick();
        this.router.cancelListening();
        const next = this.router.cyclePortSourceMode(this.selectedPort);
        this.callbacks.onSourceModeCycled(this.selectedPort, next);
        this.syncLabels();
      },
    });

    const selectorRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        gap: 8,
        alignItems: 'center',
      },
      children: [this.p1TabBtn, this.p2TabBtn, this.sourceCycleBtn],
    });

    // Live detected device & port LED status banner
    this.deviceStatusText = new xb.UIText({
      text: 'PORT 1: CHECKING CONTROLLERS...',
      style: {
        width: '100%',
        fontSize: 13,
        color: '#94a3b8',
        textAlign: 'center',
        padding: 6,
        backgroundColor: 'rgba(15, 23, 42, 0.85)',
        borderRadius: 10,
      },
    });

    // Build interactive 12-button retro controller diagram
    const diagram = this.buildControllerDiagram();

    this.helperText = new xb.UIText({
      text: 'Click or poke any button slot to bind. Press physical inputs to test live.',
      style: {
        width: '100%',
        fontSize: 12,
        color: '#cbd5e1',
        textAlign: 'center',
      },
    });

    // Footer actions
    const resetBtn = new xb.UIButton({
      label: 'RESET DEFAULT',
      icon: 'restart_alt',
      style: { flexGrow: 1, fontSize: 13, paddingTop: 7, paddingBottom: 7 },
      onClick: () => {
        this.callbacks.onPlayClick();
        this.router.cancelListening();
        this.router.resetMapping(this.selectedPort);
        this.callbacks.onResetProfile(this.selectedPort);
        this.syncLabels();
      },
    });

    const cancelBindBtn = new xb.UIButton({
      label: 'CANCEL LISTEN',
      icon: 'block',
      style: { flexGrow: 1, fontSize: 13, paddingTop: 7, paddingBottom: 7 },
      onClick: () => {
        this.callbacks.onPlayClick();
        this.router.cancelListening();
        this.syncLabels();
      },
    });

    const footerRow = new xb.UIPanel({
      style: { width: '100%', flexDirection: 'row', gap: 10 },
      children: [resetBtn, cancelBindBtn],
    });

    this.card = new xb.UICard({
      size: { width: 0.56, height: 'auto' },
      manipulation: true,
      edge: true,
      style: {
        flexDirection: 'column',
        gap: 10,
        padding: 14,
        borderRadius: 20,
        backgroundColor: 'rgba(10, 15, 28, 0.94)',
      },
      children: [
        headerRow,
        selectorRow,
        this.deviceStatusText,
        diagram,
        this.helperText,
        footerRow,
      ],
    });
    this.card.name = 'SpatialRemapCard';
    this.add(this.card);

    // Ergonomically angled above the front console deck
    this.position.set(-0.04, 0.34, 0.03);
    this.rotation.set(-0.18, 0, 0);
    this.visible = false;
  }

  private createSlotButton(button: RetroButton, width = 82): xb.UIButton {
    const btn = new xb.UIButton({
      label: button,
      style: {
        width,
        height: 44,
        fontSize: 12,
        paddingTop: 4,
        paddingBottom: 4,
        paddingLeft: 4,
        paddingRight: 4,
        borderRadius: 10,
        backgroundColor: 'rgba(30, 41, 59, 0.92)',
      },
      onClick: () => {
        this.callbacks.onPlayClick();
        const cur = this.router.getListeningTarget();
        if (cur && cur.player === this.selectedPort && cur.button === button) {
          this.router.cancelListening();
        } else {
          this.router.startListening(this.selectedPort, button);
        }
        this.syncLabels();
      },
    });
    this.diagramButtons.set(button, btn);
    return btn;
  }

  private buildControllerDiagram(): xb.UIPanel {
    const spacer = (w = 82) =>
      new xb.UIPanel({
        pointerEvents: 'none',
        style: { width: w, height: 44 },
      });

    // Top shoulder bumper row: L on left, R on right
    const shoulderRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
      },
      children: [
        this.createSlotButton('L', 110),
        new xb.UIText({
          text: 'SHOULDERS',
          pointerEvents: 'none',
          style: { fontSize: 11, color: '#64748b', fontWeight: 'bold' },
        }),
        this.createSlotButton('R', 110),
      ],
    });

    // Left D-Pad 3x3 cross cluster
    const dpadCluster = new xb.UIPanel({
      style: {
        flexDirection: 'column',
        gap: 6,
        alignItems: 'center',
        padding: 8,
        backgroundColor: 'rgba(15, 23, 42, 0.72)',
        borderRadius: 14,
      },
      children: [
        new xb.UIPanel({
          style: { flexDirection: 'row', gap: 6 },
          children: [spacer(72), this.createSlotButton('UP', 72), spacer(72)],
        }),
        new xb.UIPanel({
          style: { flexDirection: 'row', gap: 6 },
          children: [
            this.createSlotButton('LEFT', 72),
            spacer(72),
            this.createSlotButton('RIGHT', 72),
          ],
        }),
        new xb.UIPanel({
          style: { flexDirection: 'row', gap: 6 },
          children: [spacer(72), this.createSlotButton('DOWN', 72), spacer(72)],
        }),
      ],
    });

    // Center SELECT / START vertical stack
    const centerCluster = new xb.UIPanel({
      style: {
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        gap: 10,
      },
      children: [
        this.createSlotButton('SELECT', 88),
        this.createSlotButton('START', 88),
      ],
    });

    // Right 4-button retro diamond cluster (X top, Y left, A right, B bottom)
    const faceCluster = new xb.UIPanel({
      style: {
        flexDirection: 'column',
        gap: 6,
        alignItems: 'center',
        padding: 8,
        backgroundColor: 'rgba(15, 23, 42, 0.72)',
        borderRadius: 14,
      },
      children: [
        new xb.UIPanel({
          style: { flexDirection: 'row', gap: 6 },
          children: [spacer(72), this.createSlotButton('X', 72), spacer(72)],
        }),
        new xb.UIPanel({
          style: { flexDirection: 'row', gap: 6 },
          children: [
            this.createSlotButton('Y', 72),
            spacer(72),
            this.createSlotButton('A', 72),
          ],
        }),
        new xb.UIPanel({
          style: { flexDirection: 'row', gap: 6 },
          children: [spacer(72), this.createSlotButton('B', 72), spacer(72)],
        }),
      ],
    });

    const mainRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 8,
      },
      children: [dpadCluster, centerCluster, faceCluster],
    });

    return new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'column',
        gap: 10,
        padding: 10,
        backgroundColor: 'rgba(255, 255, 255, 0.04)',
        borderRadius: 16,
      },
      children: [shoulderRow, mainRow],
    });
  }

  openForPort(port?: PlayerPort): void {
    if (port) {
      this.selectedPort = port;
    }
    this.visible = true;
    this.syncLabels();
  }

  close(): void {
    this.router.cancelListening();
    this.visible = false;
  }

  toggle(port?: PlayerPort): void {
    if (this.visible && (!port || port === this.selectedPort)) {
      this.close();
    } else {
      this.openForPort(port);
    }
  }

  selectPort(port: PlayerPort): void {
    this.callbacks.onPlayClick();
    this.router.cancelListening();
    this.selectedPort = port;
    this.syncLabels();
  }

  syncLabels(): void {
    const core = this.router.getActiveCore().toUpperCase();
    this.profileBadgeText.text = `PROFILE: ${core} (AUTO-SAVED)`;

    const status = this.router.getPortStatus(this.selectedPort);
    this.sourceCycleBtn.label = `Source: ${SOURCE_LABELS[status.sourceMode]}`;

    // Tab active visuals
    this.p1TabBtn.style.backgroundColor =
      this.selectedPort === 1 ? '#2563eb' : 'rgba(30, 41, 59, 0.85)';
    this.p2TabBtn.style.backgroundColor =
      this.selectedPort === 2 ? '#db2777' : 'rgba(30, 41, 59, 0.85)';

    const ledTag =
      status.ledStatus === 'bluetooth'
        ? '[BT GREEN]'
        : status.ledStatus === 'quest-touch'
          ? '[TOUCH CYAN]'
          : status.ledStatus === 'virtual-hand'
            ? '[HAND PURPLE]'
            : status.ledStatus === 'remote-p2'
              ? '[NETPLAY BLUE]'
              : '[OFF / UNASSIGNED]';

    this.deviceStatusText.text = `PORT ${this.selectedPort} ${ledTag}  •  ${status.detectedDeviceName}`;
    this.deviceStatusText.style.color =
      status.ledStatus === 'bluetooth'
        ? '#4ade80'
        : status.ledStatus === 'quest-touch'
          ? '#22d3ee'
          : status.ledStatus === 'virtual-hand'
            ? '#c084fc'
            : status.ledStatus === 'remote-p2'
              ? '#60a5fa'
              : '#f87171';

    const listening = this.router.getListeningTarget();
    const mapping = this.router.getMapping(this.selectedPort);

    if (listening && listening.player === this.selectedPort) {
      this.helperText.text = `PRESS ANY BUTTON OR STICK FOR [${listening.button}]...`;
      this.helperText.style.color = '#fb923c';
    } else if (status.sourceMode === 'virtual-hand') {
      this.helperText.text =
        'Hand-Tracking Virtual Pad active — poke the floating 3D gamepad to test live.';
      this.helperText.style.color = '#c084fc';
    } else {
      this.helperText.text =
        'Click any button slot to remap. Press controller buttons to verify live highlights.';
      this.helperText.style.color = '#cbd5e1';
    }

    for (const btn of RETRO_BUTTONS) {
      const uiBtn = this.diagramButtons.get(btn);
      if (!uiBtn) continue;

      if (listening && listening.player === this.selectedPort && listening.button === btn) {
        uiBtn.label = `${btn}\nPRESS...`;
      } else if (status.sourceMode === 'virtual-hand') {
        uiBtn.label = `${btn}\n3D PAD`;
      } else {
        const bound = mapping[btn]?.label ?? '--';
        uiBtn.label = `${btn}\n${bound}`;
      }
    }
  }

  update(): void {
    if (!this.visible) return;
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.pulseTime += dt;
    this.updateAccum += dt;
    if (this.updateAccum < PANEL_UPDATE_INTERVAL) return;
    this.updateAccum %= PANEL_UPDATE_INTERVAL;

    const status = this.router.getPortStatus(this.selectedPort);
    const listening = this.router.getListeningTarget();

    // Refresh device connection banner dynamically
    const ledTag =
      status.ledStatus === 'bluetooth'
        ? '[BT GREEN]'
        : status.ledStatus === 'quest-touch'
          ? '[TOUCH CYAN]'
          : status.ledStatus === 'virtual-hand'
            ? '[HAND PURPLE]'
            : status.ledStatus === 'remote-p2'
              ? '[NETPLAY BLUE]'
              : '[OFF / UNASSIGNED]';
    const nextBanner = `PORT ${this.selectedPort} ${ledTag}  •  ${status.detectedDeviceName}`;
    if (this.deviceStatusText.text !== nextBanner) {
      this.syncLabels();
    }

    // Live Input Tester + Pulsing Orange Listening Highlight (only mutate style on change)
    const pulseOn = Math.sin(this.pulseTime * 9.0) > 0;
    for (const btn of RETRO_BUTTONS) {
      const uiBtn = this.diagramButtons.get(btn);
      if (!uiBtn) continue;

      const isListening =
        listening !== null &&
        listening.player === this.selectedPort &&
        listening.button === btn;
      const isPressed = status.activeButtons[btn];

      const nextBg = isListening
        ? pulseOn
          ? '#f97316'
          : '#c2410c'
        : isPressed
          ? '#10b981'
          : 'rgba(30, 41, 59, 0.92)';

      if (this.lastButtonBg.get(btn) !== nextBg) {
        this.lastButtonBg.set(btn, nextBg);
        uiBtn.style.backgroundColor = nextBg;
      }
    }
  }
}
