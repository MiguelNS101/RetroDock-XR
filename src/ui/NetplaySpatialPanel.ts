import * as xb from 'xrblocks';
import type { NetplaySnapshot } from '../netplay/NetplayTypes.ts';

export interface NetplayPanelCallbacks {
  onCreateRoom: () => void;
  onJoinRoom: (code: string) => void;
  onCopyCode: (code: string) => void;
  onToggleMic: () => void;
  onDisconnect: () => void;
  onKeypadBeep: (digit: number) => void;
  onButtonClick: () => void;
  onEjectCartridge: () => void;
}

/**
 * Floating 3D Spatial Netplay Panel (`xb.UICard`) spawned beside the console
 * when the translucent teal "NETPLAY LINK" cartridge snaps into the side
 * Expansion Port.
 *
 * Supports:
 * - Host Mode ("CREATE ROOM"): large glowing 4-digit retro room code + clipboard copy
 * - Guest Mode ("JOIN ROOM"): tactile 3D numeric keypad (0–9, CLEAR, CONNECT)
 * - Session Controls: live status, round-trip ping (ms), MIC MUTE/UNMUTE, DISCONNECT
 */
export class NetplaySpatialPanel extends xb.Script {
  readonly card: xb.UICard;

  private readonly callbacks: NetplayPanelCallbacks;
  private mode: 'host' | 'guest' = 'host';
  private guestEntry = '';
  private lastSnapshot: NetplaySnapshot = {
    role: 'idle',
    status: 'offline',
    roomCode: '',
    peerId: null,
    pingMs: null,
    micMuted: true,
    micAvailable: true,
    hasRemoteVideo: false,
    hasRemoteVoice: false,
    errorMessage: null,
  };

  private readonly modeHostBtn: xb.UIButton;
  private readonly modeGuestBtn: xb.UIButton;
  private readonly statusText: xb.UIText;
  private readonly pingText: xb.UIText;

  // Host view controls
  private readonly hostSection: xb.UIPanel;
  private readonly hostCodeDisplay: xb.UIText;
  private readonly hostCreateBtn: xb.UIButton;
  private readonly hostCopyBtn: xb.UIButton;

  // Guest view controls
  private readonly guestSection: xb.UIPanel;
  private readonly guestCodeDisplay: xb.UIText;
  private readonly guestConnectBtn: xb.UIButton;

  // Session controls
  private readonly micBtn: xb.UIButton;
  private readonly disconnectBtn: xb.UIButton;

  constructor(callbacks: NetplayPanelCallbacks) {
    super();
    this.callbacks = callbacks;
    this.name = 'NetplaySpatialPanel';

    // Header
    const titleText = new xb.UIText({
      text: 'SPATIAL COUCH CO-OP',
      style: { fontSize: 18, fontWeight: 'bold', color: '#5eead4' },
    });
    const subText = new xb.UIText({
      text: 'SERVERLESS P2P (TRYSTERO NOSTR)',
      style: { fontSize: 11, fontWeight: 'bold', color: '#94a3b8' },
    });
    const ejectBtn = new xb.UIButton({
      label: 'Eject',
      icon: 'eject',
      style: {
        fontSize: 12,
        paddingTop: 4,
        paddingBottom: 4,
        paddingLeft: 9,
        paddingRight: 9,
      },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.callbacks.onEjectCartridge();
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
          style: { flexDirection: 'column', alignItems: 'flex-start', gap: 2 },
          children: [titleText, subText],
        }),
        ejectBtn,
      ],
    });

    // Mode tabs: CREATE ROOM (Host) vs JOIN ROOM (Guest)
    this.modeHostBtn = new xb.UIButton({
      label: 'CREATE ROOM',
      icon: 'cast',
      style: { flexGrow: 1, fontSize: 13, paddingTop: 7, paddingBottom: 7 },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.setMode('host');
      },
    });
    this.modeGuestBtn = new xb.UIButton({
      label: 'JOIN ROOM',
      icon: 'dialpad',
      style: { flexGrow: 1, fontSize: 13, paddingTop: 7, paddingBottom: 7 },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.setMode('guest');
      },
    });

    const modeRow = new xb.UIPanel({
      style: { width: '100%', flexDirection: 'row', gap: 8 },
      children: [this.modeHostBtn, this.modeGuestBtn],
    });

    // Live connection status + ping banner
    this.statusText = new xb.UIText({
      text: 'LINK READY — CREATE OR JOIN A ROOM',
      style: { fontSize: 12, fontWeight: 'bold', color: '#cbd5e1' },
    });
    this.pingText = new xb.UIText({
      text: 'PING: -- ms',
      style: { fontSize: 12, fontWeight: 'bold', color: '#38bdf8' },
    });
    const statusBanner = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: 8,
        borderRadius: 10,
        backgroundColor: 'rgba(15, 23, 42, 0.92)',
      },
      children: [this.statusText, this.pingText],
    });

    // -------------------------------------------------------------------------
    // HOST SECTION (Large glowing retro 4-digit room code + Copy / Create)
    // -------------------------------------------------------------------------
    this.hostCodeDisplay = new xb.UIText({
      text: '----',
      style: {
        width: '100%',
        fontSize: 44,
        fontWeight: 'bold',
        color: '#2dd4bf',
        textAlign: 'center',
      },
    });

    const hostCodeBox = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 4,
        padding: 12,
        borderRadius: 14,
        backgroundColor: 'rgba(4, 47, 46, 0.55)',
      },
      children: [
        new xb.UIText({
          text: 'ROOM CODE',
          style: { fontSize: 11, fontWeight: 'bold', color: '#99f6e4' },
        }),
        this.hostCodeDisplay,
      ],
    });

    this.hostCreateBtn = new xb.UIButton({
      label: 'CREATE ROOM',
      icon: 'add_circle',
      style: {
        flexGrow: 1.2,
        fontSize: 13,
        paddingTop: 9,
        paddingBottom: 9,
        backgroundColor: '#0d9488',
      },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.callbacks.onCreateRoom();
      },
    });

    this.hostCopyBtn = new xb.UIButton({
      label: 'COPY CODE',
      icon: 'content_copy',
      disabled: true,
      style: {
        flexGrow: 1,
        fontSize: 13,
        paddingTop: 9,
        paddingBottom: 9,
      },
      onClick: () => {
        if (!this.lastSnapshot.roomCode) return;
        this.callbacks.onButtonClick();
        this.callbacks.onCopyCode(this.lastSnapshot.roomCode);
      },
    });

    this.hostSection = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'column',
        gap: 10,
      },
      children: [
        hostCodeBox,
        new xb.UIText({
          text: 'Streams 60fps CRT video & audio to Guest.\nGuest controls map automatically to PORT 2.',
          style: {
            fontSize: 12,
            lineHeight: 1.35,
            color: '#94a3b8',
            textAlign: 'center',
            whiteSpace: 'pre-line',
          },
        }),
        new xb.UIPanel({
          style: { width: '100%', flexDirection: 'row', gap: 8 },
          children: [this.hostCreateBtn, this.hostCopyBtn],
        }),
      ],
    });

    // -------------------------------------------------------------------------
    // GUEST SECTION (Tactile 3D numeric keypad 0–9, CLEAR, CONNECT)
    // -------------------------------------------------------------------------
    this.guestCodeDisplay = new xb.UIText({
      text: '_ _ _ _',
      style: {
        width: '100%',
        fontSize: 34,
        fontWeight: 'bold',
        color: '#38bdf8',
        textAlign: 'center',
      },
    });

    const guestCodeBox = new xb.UIPanel({
      style: {
        width: '100%',
        padding: 8,
        borderRadius: 12,
        backgroundColor: 'rgba(15, 23, 42, 0.92)',
      },
      children: [this.guestCodeDisplay],
    });

    const makeDigitKey = (digit: number) =>
      new xb.UIButton({
        label: String(digit),
        style: {
          flexGrow: 1,
          fontSize: 20,
          fontWeight: 'bold',
          paddingTop: 9,
          paddingBottom: 9,
          borderRadius: 10,
        },
        onClick: () => this.appendGuestDigit(digit),
      });

    const clearKey = new xb.UIButton({
      label: 'CLEAR',
      style: {
        flexGrow: 1,
        fontSize: 13,
        fontWeight: 'bold',
        paddingTop: 11,
        paddingBottom: 11,
        borderRadius: 10,
        backgroundColor: 'rgba(239, 68, 68, 0.3)',
      },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.guestEntry = '';
        this.refreshGuestCodeDisplay();
      },
    });

    this.guestConnectBtn = new xb.UIButton({
      label: 'CONNECT',
      disabled: true,
      style: {
        flexGrow: 1,
        fontSize: 13,
        fontWeight: 'bold',
        paddingTop: 11,
        paddingBottom: 11,
        borderRadius: 10,
        backgroundColor: '#2563eb',
      },
      onClick: () => {
        if (this.guestEntry.length !== 4) return;
        this.callbacks.onButtonClick();
        this.callbacks.onJoinRoom(this.guestEntry);
      },
    });

    const keypadRows = [
      new xb.UIPanel({
        style: { width: '100%', flexDirection: 'row', gap: 6 },
        children: [makeDigitKey(1), makeDigitKey(2), makeDigitKey(3)],
      }),
      new xb.UIPanel({
        style: { width: '100%', flexDirection: 'row', gap: 6 },
        children: [makeDigitKey(4), makeDigitKey(5), makeDigitKey(6)],
      }),
      new xb.UIPanel({
        style: { width: '100%', flexDirection: 'row', gap: 6 },
        children: [makeDigitKey(7), makeDigitKey(8), makeDigitKey(9)],
      }),
      new xb.UIPanel({
        style: { width: '100%', flexDirection: 'row', gap: 6 },
        children: [clearKey, makeDigitKey(0), this.guestConnectBtn],
      }),
    ];

    this.guestSection = new xb.UIPanel({
      visible: false,
      style: {
        width: '100%',
        flexDirection: 'column',
        gap: 6,
      },
      children: [guestCodeBox, ...keypadRows],
    });

    // -------------------------------------------------------------------------
    // SESSION CONTROLS (MIC MUTE / UNMUTE + DISCONNECT)
    // -------------------------------------------------------------------------
    this.micBtn = new xb.UIButton({
      label: 'MIC: MUTED',
      icon: 'mic_off',
      style: {
        flexGrow: 1,
        fontSize: 13,
        paddingTop: 8,
        paddingBottom: 8,
      },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.callbacks.onToggleMic();
      },
    });

    this.disconnectBtn = new xb.UIButton({
      label: 'DISCONNECT',
      icon: 'link_off',
      disabled: true,
      style: {
        flexGrow: 1,
        fontSize: 13,
        paddingTop: 8,
        paddingBottom: 8,
        backgroundColor: 'rgba(220, 38, 38, 0.35)',
      },
      onClick: () => {
        this.callbacks.onButtonClick();
        this.callbacks.onDisconnect();
      },
    });

    const sessionRow = new xb.UIPanel({
      style: { width: '100%', flexDirection: 'row', gap: 8 },
      children: [this.micBtn, this.disconnectBtn],
    });

    this.card = new xb.UICard({
      size: { width: 0.39, height: 'auto' },
      manipulation: true,
      edge: true,
      style: {
        flexDirection: 'column',
        gap: 10,
        padding: 14,
        borderRadius: 20,
        backgroundColor: 'rgba(10, 15, 26, 0.95)',
      },
      children: [
        headerRow,
        modeRow,
        statusBanner,
        this.hostSection,
        this.guestSection,
        sessionRow,
      ],
    });
    this.card.name = 'SpatialNetplayCard';
    this.add(this.card);

    // Ergonomically angled to the right of the Virtual Screen above the Expansion Port
    this.position.set(0.5, 0.34, -0.08);
    this.rotation.set(-0.08, -0.38, 0);
    this.visible = false;

    this.syncModeVisuals();
  }

  open(): void {
    this.visible = true;
    this.syncSnapshot(this.lastSnapshot);
  }

  close(): void {
    this.visible = false;
  }

  setMode(mode: 'host' | 'guest'): void {
    this.mode = mode;
    this.syncModeVisuals();
  }

  private syncModeVisuals(): void {
    const isHost = this.mode === 'host';
    this.hostSection.visible = isHost;
    this.guestSection.visible = !isHost;

    this.modeHostBtn.style.backgroundColor = isHost
      ? 'rgba(20, 184, 166, 0.45)'
      : 'rgba(30, 41, 59, 0.72)';
    this.modeGuestBtn.style.backgroundColor = !isHost
      ? 'rgba(59, 130, 246, 0.45)'
      : 'rgba(30, 41, 59, 0.72)';
  }

  private appendGuestDigit(digit: number): void {
    if (this.guestEntry.length >= 4) return;
    this.callbacks.onKeypadBeep(digit);
    this.guestEntry += String(digit);
    this.refreshGuestCodeDisplay();
  }

  private refreshGuestCodeDisplay(): void {
    const padded = this.guestEntry.padEnd(4, '_').split('').join(' ');
    this.guestCodeDisplay.text = padded;
    this.guestConnectBtn.disabled = this.guestEntry.length !== 4;
  }

  syncSnapshot(snapshot: NetplaySnapshot): void {
    this.lastSnapshot = snapshot;

    // Auto-switch view if room state belongs to a role
    if (snapshot.role === 'host' && this.mode !== 'host') {
      this.mode = 'host';
      this.syncModeVisuals();
    } else if (snapshot.role === 'guest' && this.mode !== 'guest') {
      this.mode = 'guest';
      this.syncModeVisuals();
    }

    // Room code display in Host mode
    if (snapshot.role === 'host' && snapshot.roomCode) {
      const nextCode = snapshot.roomCode.split('').join(' ');
      if (this.hostCodeDisplay.text !== nextCode) this.hostCodeDisplay.text = nextCode;
      const nextCodeColor = snapshot.status === 'connected' ? '#60a5fa' : '#2dd4bf';
      if (this.hostCodeDisplay.style.color !== nextCodeColor) {
        this.hostCodeDisplay.style.color = nextCodeColor;
      }
      if (this.hostCreateBtn.label !== 'NEW CODE') this.hostCreateBtn.label = 'NEW CODE';
      this.hostCopyBtn.disabled = false;
    } else {
      if (this.hostCodeDisplay.text !== '- - - -') this.hostCodeDisplay.text = '- - - -';
      if (this.hostCodeDisplay.style.color !== '#64748b') {
        this.hostCodeDisplay.style.color = '#64748b';
      }
      if (this.hostCreateBtn.label !== 'CREATE ROOM') this.hostCreateBtn.label = 'CREATE ROOM';
      this.hostCopyBtn.disabled = true;
    }

    // Status text & color
    let nextStatus = 'LINK READY — CREATE OR JOIN';
    let nextStatusColor = '#cbd5e1';
    if (snapshot.errorMessage) {
      nextStatus = snapshot.errorMessage.toUpperCase().slice(0, 32);
      nextStatusColor = '#fb7185';
    } else if (snapshot.status === 'connected') {
      nextStatus =
        snapshot.role === 'host'
          ? 'PEER CONNECTED (P2 ACTIVE)'
          : snapshot.hasRemoteVideo
            ? 'LIVE STREAMING FROM HOST'
            : 'CONNECTED — WAITING VIDEO';
      nextStatusColor = '#60a5fa';
    } else if (snapshot.status === 'waiting') {
      nextStatus =
        snapshot.role === 'host'
          ? `HOSTING ${snapshot.roomCode} — WAITING P2...`
          : `SEARCHING ROOM ${snapshot.roomCode}...`;
      nextStatusColor = '#fbbf24';
    } else if (snapshot.status === 'connecting') {
      nextStatus = 'CONNECTING NOSTR RELAYS...';
      nextStatusColor = '#fbbf24';
    }
    if (this.statusText.text !== nextStatus) this.statusText.text = nextStatus;
    if (this.statusText.style.color !== nextStatusColor) {
      this.statusText.style.color = nextStatusColor;
    }

    // Ping indicator
    let nextPing = 'PING: -- ms';
    let nextPingColor = '#64748b';
    if (snapshot.pingMs !== null && snapshot.status === 'connected') {
      nextPing = `PING: ${snapshot.pingMs} ms`;
      nextPingColor =
        snapshot.pingMs < 65
          ? '#4ade80'
          : snapshot.pingMs < 130
            ? '#fbbf24'
            : '#fb7185';
    }
    if (this.pingText.text !== nextPing) this.pingText.text = nextPing;
    if (this.pingText.style.color !== nextPingColor) {
      this.pingText.style.color = nextPingColor;
    }

    // Mic toggle visuals
    const nextMicLabel = snapshot.micMuted ? 'MIC: MUTED' : 'MIC: LIVE';
    const nextMicIcon = snapshot.micMuted ? 'mic_off' : 'mic';
    const nextMicBg = snapshot.micMuted
      ? 'rgba(30, 41, 59, 0.8)'
      : 'rgba(16, 185, 129, 0.55)';
    if (this.micBtn.label !== nextMicLabel) this.micBtn.label = nextMicLabel;
    if (this.micBtn.icon !== nextMicIcon) this.micBtn.icon = nextMicIcon;
    if (this.micBtn.style.backgroundColor !== nextMicBg) {
      this.micBtn.style.backgroundColor = nextMicBg;
    }

    // Disconnect active whenever hosting/joining/connected
    const sessionActive = snapshot.status !== 'offline';
    this.disconnectBtn.disabled = !sessionActive;
  }
}
