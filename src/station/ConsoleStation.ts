import * as THREE from 'three';
import * as xb from 'xrblocks';
import {
  AV_TOWER_DEFAULT_YAW,
  AvControlTower,
} from '../audio/AvControlTower.ts';
import {
  createAudioVisualizerLevels,
  MasterAudioBus,
  type AudioVisualizerLevels,
} from '../audio/MasterAudioBus.ts';
import { PhysicsAudioEngine } from '../audio/PhysicsAudioEngine.ts';
import { SoundEngine } from '../audio/SoundEngine.ts';
import { Cartridge } from '../cartridges/Cartridge.ts';
import {
  BOOKSHELF_DEFAULT_YAW,
  CartridgeBookshelf,
} from '../cartridges/CartridgeBookshelf.ts';
import { ConsoleDeck } from '../console/ConsoleDeck.ts';
import { ConsoleThemeManager } from '../console/ConsoleThemeManager.ts';
import { EmulatorBridge } from '../emulation/EmulatorBridge.ts';
import { EnvironmentRig } from '../environment/EnvironmentRig.ts';
import { ControllerPlug } from '../hardware/ControllerPlug.ts';
import {
  DELETE_HOLD_SECONDS,
  DeleteRomTrashZone,
  TRASH_ZONE_RADIUS,
} from '../hardware/DeleteRomTrashZone.ts';
import { MemoryCard } from '../hardware/MemoryCard.ts';
import { NetplayCartridge } from '../hardware/NetplayCartridge.ts';
import { PlayLockSwitch } from '../hardware/PlayLockSwitch.ts';
import { SdRomLoaderDock } from '../hardware/SdRomLoaderDock.ts';
import { VirtualHandGamepad } from '../hardware/VirtualHandGamepad.ts';
import { InputRouter } from '../input/InputRouter.ts';
import type { PlayerPort } from '../input/InputTypes.ts';
import { NetplayManager } from '../netplay/NetplayManager.ts';
import type { CompactTransform, NetplaySnapshot } from '../netplay/NetplayTypes.ts';
import { SpatialAvatar } from '../netplay/SpatialAvatar.ts';
import { PcLinkManager } from '../pclink/PcLinkManager.ts';
import type { PcLinkSnapshot } from '../pclink/PcLinkTypes.ts';
import { CartridgePhysicsWorld } from '../physics/CartridgePhysicsWorld.ts';
import { VirtualScreen } from '../screen/VirtualScreen.ts';
import {
  CUSTOM_MEMORY_CARD_PALETTE,
  DEFAULT_MEMORY_CARDS,
  QuestRetroVaultDB,
} from '../storage/QuestRetroVaultDB.ts';
import {
  extractRomFromFile,
  fetchBoxArtCoverBlob,
} from '../storage/RomImportService.ts';
import { createContactShadowPlane } from '../textures/ContactShadowFactory.ts';
import {
  CARTRIDGE_SPECS,
  ENV_MOOD_LABELS,
  ENV_MOOD_ORDER,
  storedRomToCartridgeSpec,
  type CartridgeId,
  type CartridgeSpec,
  type CartridgeStyle,
  type EnvironmentMood,
  type MemoryCardId,
  type StoredMemoryCardRecord,
  type StoredRomRecord,
} from '../types.ts';
import { NetplaySpatialPanel } from '../ui/NetplaySpatialPanel.ts';
import { PcLinkSpatialPanel } from '../ui/PcLinkSpatialPanel.ts';
import { RemapSpatialPanel } from '../ui/RemapSpatialPanel.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';

const DESK_DEFAULT_POS = new THREE.Vector3(0, 0.75, -0.55);
const DESK_WIDTH = 0.68;
const DESK_DEPTH = 0.4;
const DESK_THICKNESS = 0.026;
const HUD_LED_INTERVAL = 1 / 15;

const _tmpPos = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _tmpForward = new THREE.Vector3();
const _tmpRight = new THREE.Vector3();
const _tmpHalfExtents = new THREE.Vector3();
const _deskInvMatrix = new THREE.Matrix4();
const _deskWorldQuatInv = new THREE.Quaternion();
const _slotWorldMatrix = new THREE.Matrix4();
const _slotLocalMatrix = new THREE.Matrix4();
const _tmpScale = new THREE.Vector3();
const _trashWorldPos = new THREE.Vector3();
const _cartCheckPos = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);

/**
 * Master Mixed Reality Retro Gaming & Emulation Station.
 * Coordinates:
 * - Ergonomic floating Console Desk (with grabbable front handle bar)
 * - Console Deck with magnetic Cartridge Bay, Memory Card Slot (SAVE/LOAD),
 *   recessed P1/P2 Controller Ports & LEDs, REMAP button, & physical knobs/switches
 * - Physical grabbable P1/P2 Controller Plugs with flexible procedural TubeGeometry cables
 * - Physical SD ROM Loader Dock, dynamically expanding Cartridge Rack, & 1.5s Delete Trash Zone
 * - Physical PLAY LOCK switch (plus dual-grip 1s toggle) suppressing XR grabs during gameplay
 * - Unified InputRouter (Bluetooth Gamepads + WebXR Quest Touch L+R + Hand-Tracking Virtual Pad)
 * - Floating 3D Spatial Button Remapping Panel with live tester & per-console localStorage profiles
 * - Nostalgist.js (RetroArch WASM) video/audio/input bridge & QuestRetroVaultDB (IndexedDB)
 */
export class ConsoleStation extends xb.Script {
  private readonly masterAudioBus = new MasterAudioBus();
  private readonly sound = new SoundEngine();
  private readonly physicsAudio = new PhysicsAudioEngine(
    () => this.masterAudioBus.getAudioContext(),
    () => this.masterAudioBus.getSfxInput(),
  );
  private readonly envRig = new EnvironmentRig();
  private readonly themeManager = new ConsoleThemeManager();
  private readonly vaultDB = new QuestRetroVaultDB();
  private readonly emulator = new EmulatorBridge();
  private readonly physicsWorld = new CartridgePhysicsWorld();
  private readonly inputRouter: InputRouter;
  private readonly netplay: NetplayManager;
  private readonly pcLink: PcLinkManager;

  /** Root of the decluttered floating console desk — movable & rotatable via its front handle bar. */
  private readonly deskRoot = new THREE.Group();
  private readonly deskHandlesGroup = new THREE.Group();
  private readonly consoleDeck: ConsoleDeck;
  private readonly avTower: AvControlTower;
  private readonly bookshelf: CartridgeBookshelf;
  private readonly virtualScreen: VirtualScreen;
  private readonly sdLoaderDock: SdRomLoaderDock;
  private readonly deleteTrashZone: DeleteRomTrashZone;
  private readonly playLockSwitch: PlayLockSwitch;
  private readonly remapPanel: RemapSpatialPanel;
  private readonly netplayPanel: NetplaySpatialPanel;
  private readonly pcLinkPanel: PcLinkSpatialPanel;
  private readonly netplayCartridge: NetplayCartridge;
  private readonly spatialAvatar: SpatialAvatar;
  private readonly virtualHandPad: VirtualHandGamepad;

  private readonly audioLevels: AudioVisualizerLevels =
    createAudioVisualizerLevels();

  private readonly cartridges: Cartridge[] = [];
  private readonly romCartridges: Cartridge[] = [];
  private pcLinkCartridge: Cartridge | null = null;
  private readonly memoryCards: MemoryCard[] = [];
  private memoryCardSaveCounts = new Map<MemoryCardId, number>();
  private memoryCardsHydrated = false;
  private unsubscribeThemeChange: (() => void) | null = null;
  private readonly controllerPlugs: ControllerPlug[] = [];

  // Side-edge Spatial UI controls (Recenter Desk + Passthrough/Void Toggle + Exit XR)
  private sideControlCard!: xb.UICard;
  private voidToggleBtn!: xb.UIButton;
  private statusLabel!: xb.UIText;
  private hudNotice = '';
  private hudNoticeTimer = 0;

  // Station state
  private powerOn = false;
  private playLockEnabled = false;
  private lockSuppressionApplied = false;
  private netplayInserted = false;
  private guestRemoteTexture: THREE.VideoTexture | null = null;
  private pcLinkModeActive = false;
  private pcLinkRemoteTexture: THREE.VideoTexture | null = null;
  private poseFrameCounter = 0;
  private hudLedAccum = 0;
  private insertedCartridge: Cartridge | null = null;
  private activeMemoryCard: MemoryCard | null = null;
  private currentMood: EnvironmentMood = 'passthrough';
  private proximityCartridges = new Set<Cartridge>();
  private proximityMemoryCards = new Set<MemoryCard>();

  // 1.5s Hold/Drop-to-Delete trash zone tracking
  private trashHoldCartridge: Cartridge | null = null;
  private trashHoldElapsed = 0;
  private trashNextTickAt = 0;
  private trashProtectedActive = false;

  // Smooth recenter glide animation (3-station cockpit: Center Desk + Left A/V Tower + Right Bookshelf)
  private recentering = false;
  private readonly recenterTargetPos = new THREE.Vector3();
  private readonly recenterTargetQuat = new THREE.Quaternion();
  private readonly avTowerRecenterPos = new THREE.Vector3();
  private readonly avTowerRecenterQuat = new THREE.Quaternion();
  private readonly bookshelfRecenterPos = new THREE.Vector3();
  private readonly bookshelfRecenterQuat = new THREE.Quaternion();

  // Guard against overlapping save/load operations
  private stateOpInFlight = false;

  // Keyboard listener reference for cleanup
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  constructor() {
    super();
    this.name = 'RetroDockConsoleStation';

    // Route synthesized hardware SFX & RetroArch WASM audio through the unified MasterAudioBus
    this.sound.attachMasterBus(this.masterAudioBus);
    this.emulator.attachMasterBus(this.masterAudioBus);

    this.add(this.envRig);

    // Unified Input Engine (Bluetooth + WebXR Quest Touch + Virtual Hand Pad)
    this.inputRouter = new InputRouter({
      onBindCaptured: (player, button, binding) => {
        this.sound.playBindConfirm();
        this.remapPanel.syncLabels();
        this.showHudNotice(`P${player} ${button} -> ${binding.label}`);
      },
      onDualGripTogglePlayLock: () => {
        this.setPlayLock(!this.playLockEnabled, /* announce= */ true);
      },
      onStateChanged: () => {
        this.remapPanel?.syncLabels();
        this.refreshStatusUI();
      },
    });

    // Serverless P2P Multiplayer Engine (Trystero Nostr WebRTC)
    this.netplay = new NetplayManager({
      onSnapshotChanged: (snap) => this.handleNetplaySnapshot(snap),
      onPeerConnected: (role) => {
        this.sound.playPeerConnected();
        this.spatialAvatar.setActive(true, role === 'host' ? 'P2' : 'P1 HOST');
        if (role === 'host') {
          this.inputRouter.setRemoteP2Connected(true);
          this.showHudNotice('CO-OP PEER JOINED — PORT 2 ONLINE');
        } else {
          this.inputRouter.setGuestInputForwarder((button, pressed) => {
            this.netplay.sendGuestInput(button, pressed);
          });
          this.showHudNotice('CONNECTED TO HOST — RECEIVING STREAM');
        }
        this.refreshStatusUI();
      },
      onPeerDisconnected: (role) => {
        this.spatialAvatar.setActive(false);
        this.inputRouter.setRemoteP2Connected(false);
        this.inputRouter.setGuestInputForwarder(null);
        if (role === 'guest') {
          this.restoreLocalScreenAfterGuestStream();
        }
        this.showHudNotice('CO-OP PEER DISCONNECTED');
        this.refreshStatusUI();
      },
      onRemoteP2Input: (button, pressed) => {
        this.inputRouter.setRemoteP2ButtonState(button, pressed);
      },
      onRemotePose: (pose) => {
        this.spatialAvatar.applyRemotePose(pose);
      },
      onRemoteGameTexture: (videoTex) => {
        this.handleGuestRemoteGameTexture(videoTex);
      },
      onRemoteGameAudioStream: (audioStream) => {
        this.masterAudioBus.attachMediaStream('netplay-game', audioStream);
      },
      onRemoteVoiceStream: (voiceStream) => {
        this.spatialAvatar.attachVoiceStream(voiceStream);
      },
      getHostGameStream: () => this.captureHostGameStream(),
    });

    // PC Link WebRTC Receiver Engine (60fps PC video/audio + full XInput telemetry)
    this.pcLink = new PcLinkManager({
      onSnapshotChanged: (snap) => this.handlePcLinkSnapshot(snap),
      onVideoTexture: (videoTex) => this.handlePcLinkVideoTexture(videoTex),
      onAudioStream: (audioStream) => {
        this.masterAudioBus.attachMediaStream('pclink-stream', audioStream);
      },
      onHostConnected: () => {
        this.sound.playPeerConnected();
        this.showHudNotice('PC HOST FOUND — SYNCING STREAM...');
      },
      onHostDisconnected: () => {
        this.showHudNotice('PC HOST DISCONNECTED');
      },
    });

    // Configure floating Desk Root at comfortable seated reach (0.55m forward, 0.75m height)
    this.deskRoot.name = 'ConsoleDeskRoot';
    this.deskRoot.position.copy(DESK_DEFAULT_POS);
    this.deskRoot.xb = {
      manipulation: {
        actions: {
          translate: {
            faceCamera: true,
            mode: 'cylindrical',
            minDistance: 0.35,
            maxDistance: 1.8,
          },
          rotate: {
            axis: 'y',
            space: 'world',
            sensitivity: 1.4,
          },
        },
        handle: { action: xb.ManipulationAction.None },
      },
    };
    this.add(this.deskRoot);

    // Remote Peer Desk-Relative 3D Spatial Avatar (lives in world space, driven by deskRoot.localToWorld)
    this.spatialAvatar = new SpatialAvatar(this.deskRoot);
    this.add(this.spatialAvatar);

    this.deskHandlesGroup.name = 'DeskFrontHandleGroup';
    this.deskRoot.add(this.deskHandlesGroup);

    this.buildFloatingDeskGeometry();

    // Floating Virtual Screen directly behind/above the console desk
    this.virtualScreen = new VirtualScreen();
    this.deskRoot.add(this.virtualScreen);

    // Physical "PLAY LOCK" toggle switch on the front-left desk apron
    this.playLockSwitch = new PlayLockSwitch((locked) => {
      this.sound.unlockAudioContext();
      this.netplay.unlockRemoteMediaAudio();
      this.pcLink.unlockAudio();
      this.setPlayLock(locked, /* announce= */ true);
    });
    this.playLockSwitch.position.set(-0.272, 0, 0.138);
    this.deskRoot.add(this.playLockSwitch);

    // Retro-futuristic Console Deck centered cleanly on the decluttered main desk
    this.consoleDeck = new ConsoleDeck({
      onPowerToggle: (on) => this.handlePowerToggle(on),
      onEjectPress: () => this.handleEjectPress(),
      onSaveStatePress: () => void this.handleManualSaveState(),
      onLoadStatePress: () => void this.handleManualLoadState(),
      onRemapPress: () => {
        this.sound.unlockAudioContext();
        this.sound.playButtonClick();
        this.consoleDeck.remapButton.flashConfirm(0xc084fc);
        this.remapPanel.toggle();
      },
      onControllerPortPoke: (port) => {
        this.sound.unlockAudioContext();
        this.sound.playButtonClick();
        if (this.inputRouter.isPortPlugged(port)) {
          this.remapPanel.openForPort(port);
        } else {
          const plug = this.controllerPlugs[port - 1];
          plug?.snapIntoPort();
        }
      },
      onExpansionPortPoke: () => {
        this.sound.unlockAudioContext();
        this.sound.playButtonClick();
        if (this.netplayInserted) {
          if (this.netplayPanel.visible) this.netplayPanel.close();
          else this.netplayPanel.open();
        } else {
          this.netplayCartridge.snapIntoPort();
        }
      },
    });
    this.consoleDeck.position.set(0, 0, -0.02);
    this.deskRoot.add(this.consoleDeck);

    // Standalone Left-Side A/V Control Tower (Reactive 3D Studio Speaker + Audio Mixer & CRT Calibration)
    this.avTower = new AvControlTower({
      onVolumeChange: (vol) => {
        this.masterAudioBus.unlock();
        this.masterAudioBus.setVolume(vol);
      },
      onMuteToggle: (muted) => {
        this.masterAudioBus.unlock();
        this.masterAudioBus.setMuted(muted);
        this.showHudNotice(muted ? 'MASTER AUDIO MUTED' : 'MASTER AUDIO ACTIVE');
      },
      onBassChange: (norm) => {
        this.masterAudioBus.unlock();
        this.masterAudioBus.setBassBoost(norm);
      },
      onSpatialSpeakerToggle: (spatial) => {
        this.masterAudioBus.unlock();
        this.masterAudioBus.setSpatialSpeakerMode(spatial);
        this.showHudNotice(
          spatial ? 'AUDIO: 3D STUDIO SPEAKER' : 'AUDIO: STEREO MIX',
        );
      },
      onCurvatureChange: (val) => this.handleCurvatureChange(val),
      onScanlineGlowChange: (val) => this.handleScanlineGlowChange(val),
      onAspectRatioChange: (mode) => this.handleAspectRatioChange(mode),
      onEnvMoodIndexChange: (idx) => this.handleEnvMoodIndex(idx),
      onCycleTheme: (dir) => {
        this.sound.unlockAudioContext();
        const spec = this.themeManager.cycleUserTheme(dir);
        this.sound.playThemeMorphChime();
        this.showHudNotice(`SHELL: ${spec.name}`);
      },
      onAutoMatchToggle: (enabled) => {
        this.sound.unlockAudioContext();
        const activeStyle = this.insertedCartridge?.spec.style ?? null;
        const spec = this.themeManager.setAutoMatchEnabled(
          enabled,
          activeStyle,
        );
        this.sound.playThemeMorphChime();
        this.showHudNotice(
          enabled
            ? `AUTO-MATCH CORE: ON (${spec.shortName})`
            : 'AUTO-MATCH CORE: OFF',
        );
      },
      onKnobTick: (norm) => {
        this.sound.unlockAudioContext();
        this.sound.playKnobTick(norm);
      },
      onButtonClick: () => {
        this.sound.unlockAudioContext();
        this.sound.playButtonClick();
      },
    });
    this.add(this.avTower);
    this.masterAudioBus.attachPositionalSpeaker(
      this.avTower.getSpeakerConeAnchor(),
    );

    // Sync modular 3D Console Shell Theme & Auto-Match state between ConsoleDeck & A/V Tower
    this.unsubscribeThemeChange = this.themeManager.onChange(
      (spec, isAutoMatched) => {
        this.consoleDeck.applyTheme(spec);
        this.avTower.syncConsoleTheme(spec.name, spec.accentCss, isAutoMatched);
      },
    );
    const initialTheme = this.themeManager.getEffectiveTheme();
    this.consoleDeck.applyTheme(initialTheme);
    this.avTower.syncConsoleTheme(
      initialTheme.name,
      initialTheme.accentCss,
      this.themeManager.isCurrentlyAutoMatched(),
    );
    this.avTower.syncAutoMatch(this.themeManager.isAutoMatchEnabled());

    // Standalone repositionable 3D Cartridge Bookshelf ("Library Rack") to the right
    // with mounted Memory Card Storage Bay (+ NEW CARD), IMPORT ROMS dock, RECALL button,
    // DELETE ROM hazard bin, & 3x3 scroll bay
    this.bookshelf = new CartridgeBookshelf({
      onImportFiles: (files) => {
        void this.handleRomFilesSelected(files);
      },
      onRecallCartridges: () => this.recallAllLooseCartridges(),
      onScrollTick: (up) => {
        this.sound.unlockAudioContext();
        this.sound.playScrollDetent(up);
      },
      onButtonClick: () => {
        this.sound.unlockAudioContext();
        this.sound.playButtonClick();
      },
      onCreateMemoryCard: () => {
        void this.handleCreateNewMemoryCard();
      },
    });
    this.add(this.bookshelf);
    this.sdLoaderDock = this.bookshelf.sdLoaderDock;
    this.deleteTrashZone = this.bookshelf.deleteTrashZone;

    // Register static/kinematic rigid-body collider boxes for Main Desk + Left A/V Tower + Right Bookshelf
    this.physicsWorld.setDeskColliderSpecs([
      // Main desk slab
      {
        offset: new THREE.Vector3(0, -DESK_THICKNESS * 0.5, 0),
        halfExtents: new THREE.Vector3(
          DESK_WIDTH * 0.5,
          DESK_THICKNESS * 0.5,
          DESK_DEPTH * 0.5,
        ),
      },
      // Centered Console Deck housing
      {
        offset: new THREE.Vector3(0, 0.034, -0.02),
        halfExtents: new THREE.Vector3(0.205, 0.034, 0.13),
      },
    ]);
    this.physicsWorld.setAvTowerColliderSpecs(
      this.avTower.getPhysicsColliderSpecs(),
    );
    this.physicsWorld.setBookshelfColliderSpecs(
      this.bookshelf.getPhysicsColliderSpecs(),
    );

    // Build physical P1 & P2 Controller Plugs + front desk hooks + procedural TubeGeometry cables
    this.buildControllerPlugs();

    // Physical grabbable translucent teal "NETPLAY LINK" pinned in the Bookshelf Top Utility Bay
    this.netplayCartridge = this.buildNetplayCartridge();

    // Floating 3D Spatial Button Remapping Panel angled above the console deck
    this.remapPanel = new RemapSpatialPanel(this.inputRouter, {
      onPlayClick: () => {
        this.sound.unlockAudioContext();
        this.sound.playButtonClick();
      },
      onResetProfile: (player) => {
        this.sound.playSaveConfirm();
        this.showHudNotice(`RESET P${player} PROFILE TO DEFAULT`);
      },
      onSourceModeCycled: (player, nextMode) => {
        const label =
          nextMode === 'bluetooth'
            ? 'AUTO BLUETOOTH'
            : nextMode === 'quest-touch'
              ? 'QUEST TOUCH'
              : 'VIRTUAL HAND PAD';
        this.showHudNotice(`P${player} INPUT: ${label}`);
      },
      onClose: () => {
        this.remapPanel.close();
      },
    });
    this.deskRoot.add(this.remapPanel);

    // Floating 3D Spatial Netplay Panel spawned when NETPLAY LINK snaps into Expansion Port
    this.netplayPanel = new NetplaySpatialPanel({
      onCreateRoom: () => {
        this.sound.unlockAudioContext();
        void this.handleHostCreateRoom();
      },
      onJoinRoom: (code) => {
        this.sound.unlockAudioContext();
        this.netplay.unlockRemoteMediaAudio();
        void this.netplay.joinGuestRoom(code);
        this.showHudNotice(`JOINING CO-OP ROOM ${code}...`);
      },
      onCopyCode: (code) => {
        this.copyRoomCodeToClipboard(code);
      },
      onToggleMic: () => {
        this.sound.unlockAudioContext();
        void this.netplay.toggleMic();
      },
      onDisconnect: () => {
        void this.handleNetplayDisconnect();
      },
      onKeypadBeep: (digit) => {
        this.sound.unlockAudioContext();
        this.sound.playKeypadBeep(digit);
      },
      onButtonClick: () => {
        this.sound.unlockAudioContext();
        this.sound.playButtonClick();
      },
      onEjectCartridge: () => {
        this.netplayCartridge.ejectToDesk();
      },
    });
    this.deskRoot.add(this.netplayPanel);

    // Compact floating PC Link Control Panel (spawns when PC LINK STREAM cart is powered ON)
    this.pcLinkPanel = new PcLinkSpatialPanel({
      onLinkPin: (pin) => {
        this.sound.unlockAudioContext();
        this.pcLink.unlockAudio();
        void this.pcLink.connect(pin);
        this.showHudNotice(`PC LINK: CONNECTING PIN ${pin}...`);
      },
      onDisconnect: () => {
        this.sound.unlockAudioContext();
        this.handlePcLinkManualDisconnect();
      },
      onToggleScreenMode: () => {
        this.sound.unlockAudioContext();
        this.togglePcLinkScreenMode();
      },
      onKeypadBeep: (digit) => {
        this.sound.unlockAudioContext();
        this.sound.playKeypadBeep(digit);
      },
      onButtonClick: () => {
        this.sound.unlockAudioContext();
        this.pcLink.unlockAudio();
        this.sound.playButtonClick();
      },
    });
    this.deskRoot.add(this.pcLinkPanel);

    // Diegetic Hand-Tracking Virtual Gamepad (0.28m wide) hovering in front of desk edge
    this.virtualHandPad = new VirtualHandGamepad((button, pressed) => {
      this.sound.unlockAudioContext();
      this.netplay.unlockRemoteMediaAudio();
      this.pcLink.unlockAudio();
      this.inputRouter.setVirtualButtonState(button, pressed);
      if (pressed) {
        const isDpad =
          button === 'UP' ||
          button === 'DOWN' ||
          button === 'LEFT' ||
          button === 'RIGHT';
        this.sound.playVirtualButtonClick(isDpad);
      }
    });
    this.deskRoot.add(this.virtualHandPad);

    // Build initial built-in cartridges (PC LINK STREAM pinned in Utility Bay, others in 3x3 Library)
    for (const spec of CARTRIDGE_SPECS) {
      this.spawnCartridge(spec, /* animateSpawn= */ false, /* immediateHome= */ true);
    }

    this.buildSideEdgeControls();

    this.onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);
  }

  async init(): Promise<void> {
    window.addEventListener('keydown', this.onKeyDownBound);
    this.refreshStatusUI();

    // Attach unified 3D AudioListener to XR camera & arm Emscripten audio tap
    this.masterAudioBus.attachListenerToCamera(xb.core.camera);
    this.masterAudioBus.installEmscriptenAudioTap();

    // Initialize Cannon-ES rigid-body physics asynchronously & sync initial colliders
    this.physicsWorld.syncDeskTransform(this.deskRoot);
    this.physicsWorld.syncAvTowerTransform(this.avTower);
    this.physicsWorld.syncBookshelfTransform(this.bookshelf);
    void this.physicsWorld.init();

    try {
      await this.vaultDB.init();
      await Promise.all([
        this.hydrateStoredRoms(),
        this.hydrateMemoryCards(),
      ]);
    } catch (error) {
      console.warn('[RetroDock] IndexedDB initialization warning:', error);
      if (!this.memoryCardsHydrated) {
        this.hydrateFallbackMemoryCards();
      }
    }
  }

  onSimulatorStarted(): void {
    // Frame the full balanced 3-station cockpit: Left A/V Tower, Center Console Desk + Screen, Right Bookshelf
    const cam = xb.core.camera;
    cam.position.set(0, 1.24, 0.42);
    cam.lookAt(0, 0.96, -0.52);
  }

  /**
   * Builds the two grabbable 3D Controller Plugs (P1 & P2), front desk hooks,
   * and flexible procedural TubeGeometry cables. P1 starts seated in PORT 1;
   * P2 rests on Hook 2 ready to snap into PORT 2 for local 2-player routing.
   */
  private buildControllerPlugs(): void {
    const hookMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.28,
      metalness: 0.86,
    });
    const grommetMat = new THREE.MeshStandardMaterial({
      color: 0x11151f,
      roughness: 0.7,
      metalness: 0.2,
    });

    const defs: Array<{ port: PlayerPort; hookX: number }> = [
      { port: 1, hookX: -0.168 },
      { port: 2, hookX: -0.112 },
    ];

    for (const def of defs) {
      const hookZ = DESK_DEPTH / 2 + 0.014;
      // Small anodized U-hook mounted on the front desk edge
      const hookBack = new THREE.Mesh(
        new THREE.BoxGeometry(0.032, 0.012, 0.018),
        hookMat,
      );
      hookBack.position.set(def.hookX, -0.008, DESK_DEPTH / 2 + 0.008);
      hookBack.xb = { pointerEvents: 'none' };
      this.deskRoot.add(hookBack);

      const hookLip = new THREE.Mesh(
        new THREE.BoxGeometry(0.032, 0.012, 0.004),
        hookMat,
      );
      hookLip.position.set(def.hookX, -0.003, hookZ + 0.012);
      hookLip.xb = { pointerEvents: 'none' };
      this.deskRoot.add(hookLip);

      // Under-desk cable exit grommet
      const grommetPos = new THREE.Vector3(
        def.hookX,
        -DESK_THICKNESS - 0.004,
        DESK_DEPTH / 2 - 0.01,
      );
      const grommet = new THREE.Mesh(
        new THREE.CylinderGeometry(0.007, 0.007, 0.008, 12),
        grommetMat,
      );
      grommet.position.copy(grommetPos);
      grommet.xb = { pointerEvents: 'none' };
      this.deskRoot.add(grommet);

      const plug = new ControllerPlug(def.port, grommetPos, {
        getPortWorldPosition: (out) =>
          this.consoleDeck.getControllerPortWorldPosition(def.port, out),
        getPortDeskLocalTransform: (posOut, quatOut) =>
          this.getAnchorTransformInDeskSpace(
            this.consoleDeck.getControllerPortAnchor(def.port),
            posOut,
            quatOut,
          ),
        onProximityUpdate: (_p, within) => {
          this.consoleDeck.setControllerPortProximity(def.port, within);
        },
        onPluggedIn: () => {
          this.sound.unlockAudioContext();
          this.consoleDeck.setControllerPortProximity(def.port, false);
          this.inputRouter.setPortPlugged(def.port, true);
          this.sound.playPlugSnap(true);
          this.showHudNotice(`PLAYER ${def.port} PLUGGED INTO PORT ${def.port}`);
        },
        onUnplugged: () => {
          this.inputRouter.setPortPlugged(def.port, false);
          this.sound.playPlugSnap(false);
          this.showHudNotice(`PLAYER ${def.port} UNPLUGGED`);
        },
      });

      _tmpPos.set(def.hookX, 0.006, hookZ + 0.002);
      _tmpQuat.setFromEuler(new THREE.Euler(0.32, 0, 0));
      plug.setHookTransform(_tmpPos, _tmpQuat);

      this.deskRoot.add(plug.cableMesh);
      this.deskRoot.add(plug);
      this.controllerPlugs.push(plug);

      // Plug 1 begins seated into PORT 1 so Player 1 input is immediately active
      if (def.port === 1) {
        plug.seatInPortImmediate();
        this.inputRouter.setPortPlugged(1, true);
      }
    }
  }

  /**
   * Loads all persisted ROM binaries from QuestRetroVaultDB on startup and
   * populates physical 3D cartridges on the dynamically expanding rack.
   */
  private async hydrateStoredRoms(): Promise<void> {
    const records = await this.vaultDB.getAllRoms();
    if (records.length === 0) return;

    this.bookshelf.setRomCount(this.romCartridges.length + records.length);

    for (const record of records) {
      const rackIndex = this.romCartridges.length;
      const spec = storedRomToCartridgeSpec(record, rackIndex);
      this.spawnCartridge(spec, /* animateSpawn= */ false, /* immediateHome= */ true);
    }

    this.reflowCartridgeRack(/* immediate= */ true);
    this.showHudNotice(
      `LOADED ${records.length} STORED ROM${records.length > 1 ? 'S' : ''}`,
    );
  }

  /**
   * Handles multi-file selection from the Bookshelf's physical IMPORT ROMS dock.
   * Extracts supported ROMs from `.zip` archives via JSZip in memory, saves
   * uncompressed `romBlob` binaries to IndexedDB, spawns 3D cartridges
   * immediately with stylized fallback art, and asynchronously fetches & caches
   * official box art from the Libretro Thumbnails CDN.
   */
  private async handleRomFilesSelected(files: FileList): Promise<void> {
    this.sound.unlockAudioContext();
    const list = Array.from(files);
    if (list.length === 0) return;

    let importedCount = 0;
    let unzippedCount = 0;
    let lastError = '';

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
          createdAt: Date.now() + importedCount,
        };

        await this.vaultDB.saveRom(record);

        const nextIndex = this.romCartridges.length;
        this.bookshelf.setRomCount(nextIndex + 1);
        const spec = storedRomToCartridgeSpec(record, nextIndex);
        const cart = this.spawnCartridge(
          spec,
          /* animateSpawn= */ true,
          /* immediateHome= */ true,
        );
        importedCount++;
        if (extracted.extractedFromZip) unzippedCount++;

        // Asynchronously fetch Libretro box art (4s timeout) and cache in IndexedDB
        void this.fetchAndCacheCoverArt(
          record.id,
          extracted.cleanTitle,
          extracted.detected.consoleType,
          extracted.detected.extension,
          cart,
        );
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        console.error('[RetroDock] Failed to import ROM:', file.name, error);
      }
    }

    if (importedCount > 0) {
      this.reflowCartridgeRack(/* immediate= */ false);
      this.sound.playImportSpawnChime();
      const zipNote =
        unzippedCount > 0 ? ` (${unzippedCount} UNZIPPED)` : '';
      this.showHudNotice(
        `IMPORTED ${importedCount} ROM${importedCount > 1 ? 'S' : ''}${zipNote}`,
      );
    } else {
      this.sound.playErrorTone();
      this.showHudNotice(
        lastError.toLowerCase().includes('no supported rom')
          ? 'NO VALID ROM IN ZIP'
          : 'ROM IMPORT FAILED',
      );
    }
  }

  /**
   * Fetches official box-art cover from Libretro CDN, caches `coverBlob` in
   * IndexedDB for offline reload, and upgrades the live 3D cartridge label.
   */
  private async fetchAndCacheCoverArt(
    romId: string,
    cleanTitle: string,
    consoleType: CartridgeStyle,
    extension: string,
    cartridge: Cartridge,
  ): Promise<void> {
    try {
      const coverBlob = await fetchBoxArtCoverBlob(
        cleanTitle,
        consoleType,
        extension,
      );
      if (!coverBlob) return;

      // Ensure cartridge wasn't deleted while cover was downloading
      if (!this.cartridges.includes(cartridge)) return;

      await this.vaultDB.updateRomCover(romId, coverBlob);
      await cartridge.applyCoverBlob(coverBlob);
    } catch {
      // Silently preserve stylized procedural fallback art when offline / unavailable
    }
  }

  private spawnCartridge(
    spec: CartridgeSpec,
    animateSpawn: boolean,
    immediateHome: boolean,
  ): Cartridge {
    const cart = new Cartridge(
      spec,
      {
        getSlotWorldPosition: (out) => this.consoleDeck.getSlotWorldPosition(out),
        getSlotDeskLocalTransform: (posOut, quatOut) =>
          this.getAnchorTransformInDeskSpace(
            this.consoleDeck.slotAnchor,
            posOut,
            quatOut,
          ),
        getHomeWorldTransform: (c, posOut, quatOut) => {
          if (c.spec.style === 'pclink') {
            this.bookshelf.getPcLinkWorldTransform(posOut, quatOut);
            return;
          }
          const idx = this.romCartridges.indexOf(c);
          this.bookshelf.getRomSlotWorldTransform(
            idx >= 0 ? idx : 0,
            posOut,
            quatOut,
          );
        },
        isSlotAvailable: (req) =>
          this.insertedCartridge === null || this.insertedCartridge === req,
        isOverTrashZone: (worldPos) => {
          this.deleteTrashZone.getWorldPosition(_trashWorldPos);
          return worldPos.distanceTo(_trashWorldPos) <= TRASH_ZONE_RADIUS + 0.02;
        },
        onAttachToWorld: (c) => {
          if (c.parent !== this) this.attach(c);
        },
        onAttachToDesk: (c) => {
          if (c.parent !== this.deskRoot) this.deskRoot.attach(c);
        },
        onArrivedAtShelf: (c) => {
          if (c.parent !== this.bookshelf) this.bookshelf.attach(c);
          this.bookshelf.syncVirtualCartridges(
            this.romCartridges,
            this.pcLinkCartridge,
            this.lockSuppressionApplied,
          );
        },
        onProximityUpdate: (c, inside) => this.handleCartridgeProximity(c, inside),
        onMagneticTriggerEnter: () => {
          this.sound.unlockAudioContext();
          this.sound.playHeavyPlasticClick();
        },
        onHeldWorldPosition: (c, worldPos) =>
          this.handleCartridgeHeldWorldPosition(c, worldPos),
        onHeldReleased: (c) => this.handleCartridgeHeldReleased(c),
        onDroppedInTrashZone: (c) => this.handleCartridgeDroppedInTrashZone(c),
        onSnappedIn: (c) => this.handleCartridgeSnapped(c),
        onRemovedFromSlot: (c) => this.handleCartridgeRemoved(c),
        onAutoRecalled: () => {
          this.sound.playRecallWhoosh();
          this.showHudNotice('CARTRIDGE AUTO-RECALLED TO SHELF');
        },
      },
      animateSpawn,
    );

    // Register Cannon-ES rigid-body handle with spatialized hollow plastic clatter audio
    cart.getPhysicsHalfExtents(_tmpHalfExtents);
    const bodyHandle = this.physicsWorld.registerBody(
      spec.id,
      _tmpHalfExtents,
      (impact) => {
        this.physicsAudio.playImpact({
          surface: impact.surface,
          speed: impact.speed,
          angularSpeed: impact.angularSpeed,
          worldPosition: impact.worldPosition,
          shellTimbre: spec.style,
        });
      },
    );
    cart.attachPhysicsHandle(bodyHandle);

    this.cartridges.push(cart);
    if (spec.style === 'pclink') {
      this.pcLinkCartridge = cart;
    } else {
      const romIdx = this.romCartridges.length;
      spec.rackIndex = romIdx;
      this.romCartridges.push(cart);
      this.bookshelf.setRomCount(this.romCartridges.length);
    }

    this.bookshelf.add(cart);
    this.bookshelf.syncVirtualCartridges(
      this.romCartridges,
      this.pcLinkCartridge,
      this.lockSuppressionApplied,
    );
    return cart;
  }

  private reflowCartridgeRack(_immediate = false): void {
    this.bookshelf.setRomCount(this.romCartridges.length);
    for (let i = 0; i < this.romCartridges.length; i++) {
      this.romCartridges[i].spec.rackIndex = i;
    }
    this.bookshelf.syncVirtualCartridges(
      this.romCartridges,
      this.pcLinkCartridge,
      this.lockSuppressionApplied,
    );
    this.refreshStatusUI();
  }

  /**
   * Smoothly animates any loose, thrown, or ejected cartridges back into their
   * neat assigned slots on the Standalone Bookshelf.
   */
  private recallAllLooseCartridges(): void {
    this.sound.unlockAudioContext();
    let recalled = 0;

    for (const cart of this.cartridges) {
      if (cart.state === 'dynamic' || cart.state === 'ejected') {
        if (this.trashHoldCartridge === cart) {
          this.resetTrashHold();
        }
        cart.returnToRack();
        recalled++;
      }
    }

    if (this.netplayCartridge.state === 'dynamic') {
      this.netplayCartridge.ejectToDesk();
      recalled++;
    }

    for (const card of this.memoryCards) {
      if (card.state === 'dynamic') {
        card.returnToShelf();
        recalled++;
      }
    }

    if (recalled > 0) {
      this.sound.playRecallWhoosh();
      this.showHudNotice(
        `RECALLED ${recalled} ITEM${recalled > 1 ? 'S' : ''} TO SHELF`,
      );
    } else {
      this.sound.playButtonClick();
      this.showHudNotice('ALL CARTS & CARDS SEATED');
    }
  }

  /**
   * Loads persisted Memory Cards & active save counts from IndexedDB and seats
   * them inside the right-side Bookshelf's upper-left Memory Card Storage Bay.
   */
  private async hydrateMemoryCards(): Promise<void> {
    if (this.memoryCardsHydrated) return;
    const [records, saveCounts] = await Promise.all([
      this.vaultDB.ensureAndGetMemoryCards(),
      this.vaultDB.countSavesByMemoryCard(),
    ]);
    this.memoryCardSaveCounts = saveCounts;
    this.memoryCardsHydrated = true;

    for (const record of records) {
      this.spawnMemoryCard(
        record,
        saveCounts.get(record.id) ?? 0,
        /* animateSpawn= */ false,
      );
    }

    this.bookshelf.syncMemoryCards(
      this.memoryCards,
      this.lockSuppressionApplied,
    );
  }

  private hydrateFallbackMemoryCards(): void {
    if (this.memoryCardsHydrated) return;
    this.memoryCardsHydrated = true;
    const now = Date.now();
    DEFAULT_MEMORY_CARDS.forEach((def, idx) => {
      this.spawnMemoryCard(
        {
          id: def.id,
          label: def.label,
          colorHex: def.colorHex,
          createdAt: now + idx,
        },
        0,
        /* animateSpawn= */ false,
      );
    });
    this.bookshelf.syncMemoryCards(
      this.memoryCards,
      this.lockSuppressionApplied,
    );
  }

  private spawnMemoryCard(
    record: StoredMemoryCardRecord,
    saveCount: number,
    animateSpawn: boolean,
  ): MemoryCard {
    const card = new MemoryCard(
      record,
      saveCount,
      {
        getSlotWorldPosition: (out) =>
          this.consoleDeck.getMemoryCardSlotWorldPosition(out),
        getSlotDeskLocalTransform: (posOut, quatOut) =>
          this.getAnchorTransformInDeskSpace(
            this.consoleDeck.memoryCardSlotAnchor,
            posOut,
            quatOut,
          ),
        getHomeWorldTransform: (c, posOut, quatOut) => {
          const idx = this.memoryCards.indexOf(c);
          this.bookshelf.getMemoryCardSlotWorldTransform(
            idx >= 0 ? idx : 0,
            posOut,
            quatOut,
          );
        },
        isSlotAvailable: (req) =>
          this.activeMemoryCard === null || this.activeMemoryCard === req,
        onAttachToWorld: (c) => {
          if (c.parent !== this) this.attach(c);
        },
        onAttachToDesk: (c) => {
          if (c.parent !== this.deskRoot) this.deskRoot.attach(c);
        },
        onArrivedAtShelf: (c) => {
          if (c.parent !== this.bookshelf) this.bookshelf.attach(c);
          this.bookshelf.syncMemoryCards(
            this.memoryCards,
            this.lockSuppressionApplied,
          );
        },
        onProximityUpdate: (c, within) =>
          this.handleMemoryCardProximity(c, within),
        onInserted: (c) => this.handleMemoryCardInserted(c),
        onRemoved: (c) => this.handleMemoryCardRemoved(c),
        onAutoRecalled: () => {
          this.sound.playRecallWhoosh();
          this.showHudNotice('MEMORY CARD AUTO-RECALLED TO SHELF');
        },
      },
      animateSpawn,
    );

    // Register Cannon-ES rigid-body physics handle with bright hollow plastic clatter
    const halfExtents = card.getHalfExtents();
    const bodyHandle = this.physicsWorld.registerBody(
      `memcard_${record.id}`,
      halfExtents,
      (impact) => {
        this.physicsAudio.playImpact({
          surface: impact.surface,
          speed: impact.speed,
          angularSpeed: impact.angularSpeed,
          worldPosition: impact.worldPosition,
          shellTimbre: 'memcard',
        });
      },
    );
    card.attachPhysicsHandle(bodyHandle);

    this.memoryCards.push(card);
    this.bookshelf.add(card);
    return card;
  }

  /**
   * Triggered by the physical "+ NEW CARD" push-button above the Bookshelf's
   * Memory Card Storage Bay. Persists a brand-new colored card to IndexedDB
   * and spawns it directly into the bay.
   */
  private async handleCreateNewMemoryCard(): Promise<void> {
    this.sound.unlockAudioContext();
    const nextNum = this.memoryCards.length + 1;
    const customIndex = Math.max(
      0,
      this.memoryCards.length - DEFAULT_MEMORY_CARDS.length,
    );
    const colorHex =
      CUSTOM_MEMORY_CARD_PALETTE[
        customIndex % CUSTOM_MEMORY_CARD_PALETTE.length
      ];
    const record: StoredMemoryCardRecord = {
      id: `memcard_${Date.now()}_${nextNum}`,
      label: `VAULT ${String(nextNum).padStart(2, '0')}`,
      colorHex,
      createdAt: Date.now(),
    };

    try {
      await this.vaultDB.saveMemoryCard(record);
    } catch (error) {
      console.warn('[RetroDock] Could not persist new Memory Card:', error);
    }

    this.spawnMemoryCard(record, 0, /* animateSpawn= */ true);
    this.bookshelf.revealMemoryCardIndex(this.memoryCards.length - 1);
    this.bookshelf.syncMemoryCards(
      this.memoryCards,
      this.lockSuppressionApplied,
    );
    this.sound.playNewCardChime();
    this.showHudNotice(`CREATED ${record.label} MEMORY CARD`);
  }

  private async refreshMemoryCardSaveCounts(): Promise<void> {
    try {
      const counts = await this.vaultDB.countSavesByMemoryCard();
      this.memoryCardSaveCounts = counts;
      for (const card of this.memoryCards) {
        card.updateSaveCount(counts.get(card.cardId) ?? 0);
      }
    } catch {
      // Ignore non-fatal count refresh failures
    }
  }

  /**
   * Builds the translucent teal "NETPLAY LINK" Expansion Cartridge pinned in
   * the Bookshelf's dedicated Top Utility Bay with full rigid-body throw physics.
   */
  private buildNetplayCartridge(): NetplayCartridge {
    const netCart = new NetplayCartridge({
      getPortWorldPosition: (out) =>
        this.consoleDeck.getExpansionPortWorldPosition(out),
      getPortDeskLocalTransform: (posOut, quatOut) =>
        this.getAnchorTransformInDeskSpace(
          this.consoleDeck.getExpansionPortAnchor(),
          posOut,
          quatOut,
        ),
      getHomeWorldTransform: (posOut, quatOut) => {
        this.bookshelf.getNetplayWorldTransform(posOut, quatOut);
      },
      onAttachToWorld: () => {
        if (netCart.parent !== this) this.attach(netCart);
      },
      onAttachToDesk: () => {
        if (netCart.parent !== this.deskRoot) this.deskRoot.attach(netCart);
      },
      onArrivedAtShelf: () => {
        if (netCart.parent !== this.bookshelf) this.bookshelf.attach(netCart);
        this.bookshelf.getNetplayLocalTransform(_tmpPos, _tmpQuat);
        netCart.setHomeTransform(_tmpPos, _tmpQuat);
      },
      onProximityUpdate: (within) => {
        this.consoleDeck.setExpansionPortProximity(within);
      },
      onSnappedIn: () => {
        this.sound.unlockAudioContext();
        this.netplayInserted = true;
        this.consoleDeck.setExpansionPortProximity(false);
        this.consoleDeck.setExpansionPortOccupied(true);
        this.sound.playNetplaySnap(true);
        this.netplayPanel.open();
        this.showHudNotice('NETPLAY LINK READY — CREATE OR JOIN CO-OP');
        this.refreshStatusUI();
      },
      onRemoved: () => {
        if (!this.netplayInserted) return;
        this.netplayInserted = false;
        this.consoleDeck.setExpansionPortOccupied(false);
        this.consoleDeck.setExpansionPortLed('off');
        this.netplayCartridge.setLinkStatus('off');
        this.sound.playNetplaySnap(false);
        this.netplayPanel.close();
        void this.handleNetplayDisconnect();
        this.showHudNotice('NETPLAY LINK EJECTED — P2P DISCONNECTED');
        this.refreshStatusUI();
      },
      onAutoRecalled: () => {
        this.sound.playRecallWhoosh();
        this.showHudNotice('NETPLAY LINK AUTO-RECALLED TO SHELF');
      },
    });

    netCart.getPhysicsHalfExtents(_tmpHalfExtents);
    const bodyHandle = this.physicsWorld.registerBody(
      'netplay_link_cart',
      _tmpHalfExtents,
      (impact) => {
        this.physicsAudio.playImpact({
          surface: impact.surface,
          speed: impact.speed,
          angularSpeed: impact.angularSpeed,
          worldPosition: impact.worldPosition,
          shellTimbre: 'netplay',
        });
      },
    );
    netCart.attachPhysicsHandle(bodyHandle);

    this.bookshelf.getNetplayLocalTransform(_tmpPos, _tmpQuat);
    netCart.setHomeTransform(_tmpPos, _tmpQuat);
    this.bookshelf.add(netCart);
    return netCart;
  }

  private buildFloatingDeskGeometry(): void {
    const deskTopMat = new THREE.MeshStandardMaterial({
      color: 0x1e222d,
      roughness: 0.52,
      metalness: 0.28,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.25,
      metalness: 0.86,
    });
    const matInlayMaterial = new THREE.MeshStandardMaterial({
      color: 0x11151f,
      roughness: 0.86,
      metalness: 0.05,
    });
    const underGlowMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: new THREE.Color(0x0ea5e9),
      emissiveIntensity: 0.85,
      roughness: 0.3,
    });

    const mainSlab = new THREE.Mesh(
      new THREE.BoxGeometry(DESK_WIDTH, DESK_THICKNESS, DESK_DEPTH),
      deskTopMat,
    );
    mainSlab.position.set(0, -DESK_THICKNESS / 2, 0);
    this.deskRoot.add(mainSlab);

    const frontTrim = new THREE.Mesh(
      new THREE.BoxGeometry(DESK_WIDTH + 0.012, 0.01, 0.01),
      trimMat,
    );
    frontTrim.position.set(0, -0.008, DESK_DEPTH / 2 + 0.002);
    this.deskRoot.add(frontTrim);

    const backTrim = frontTrim.clone();
    backTrim.position.set(0, -0.008, -(DESK_DEPTH / 2 + 0.002));
    this.deskRoot.add(backTrim);

    const sideTrimGeo = new THREE.BoxGeometry(0.01, 0.01, DESK_DEPTH + 0.012);
    const leftTrim = new THREE.Mesh(sideTrimGeo, trimMat);
    leftTrim.position.set(-(DESK_WIDTH / 2 + 0.002), -0.008, 0);
    this.deskRoot.add(leftTrim);

    const rightTrim = new THREE.Mesh(sideTrimGeo, trimMat);
    rightTrim.position.set(DESK_WIDTH / 2 + 0.002, -0.008, 0);
    this.deskRoot.add(rightTrim);

    const deskMat = new THREE.Mesh(
      new THREE.BoxGeometry(DESK_WIDTH - 0.06, 0.002, DESK_DEPTH - 0.05),
      matInlayMaterial,
    );
    deskMat.position.set(0, -0.0005, 0);
    this.deskRoot.add(deskMat);

    // Subtle soft ambient occlusion shadow under the floating desk underside
    const deskUnderShadow = createContactShadowPlane(
      DESK_WIDTH + 0.08,
      DESK_DEPTH + 0.08,
      0.34,
      'rect',
    );
    deskUnderShadow.position.set(0, -DESK_THICKNESS - 0.021, 0);
    this.deskRoot.add(deskUnderShadow);

    const underChassis = new THREE.Mesh(
      new THREE.BoxGeometry(DESK_WIDTH - 0.1, 0.018, DESK_DEPTH - 0.09),
      new THREE.MeshStandardMaterial({
        color: 0x0f1219,
        roughness: 0.65,
        metalness: 0.3,
      }),
    );
    underChassis.position.set(0, -DESK_THICKNESS - 0.009, 0);
    this.deskRoot.add(underChassis);

    const underGlow = new THREE.Mesh(
      new THREE.BoxGeometry(DESK_WIDTH - 0.08, 0.004, DESK_DEPTH - 0.07),
      underGlowMat,
    );
    underGlow.position.set(0, -DESK_THICKNESS - 0.002, 0);
    underGlow.xb = { pointerEvents: 'none' };
    this.deskRoot.add(underGlow);

    const pylon = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 0.14, 0.016),
      trimMat,
    );
    pylon.position.set(0, 0.06, -DESK_DEPTH / 2 - 0.015);
    pylon.rotation.x = -0.18;
    pylon.xb = { pointerEvents: 'none' };
    this.deskRoot.add(pylon);

    // Grabbable Front Handle Bar (center = translate, end-caps = rotate)
    const handleZ = DESK_DEPTH / 2 + 0.044;
    const handleY = -0.01;
    const barLength = 0.24;

    const handleBarMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.22,
      metalness: 0.9,
    });
    const rotateCapMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: new THREE.Color(0x0284c7),
      emissiveIntensity: 0.45,
      roughness: 0.28,
      metalness: 0.72,
    });

    const handleBar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0105, 0.0105, barLength, 24),
      handleBarMat,
    );
    handleBar.rotation.z = Math.PI / 2;
    handleBar.position.set(0, handleY, handleZ);
    handleBar.name = 'DeskHandleTranslate';
    handleBar.xb = {
      manipulationHandle: { action: xb.ManipulationAction.Translate },
    };
    this.deskHandlesGroup.add(handleBar);

    const handleHitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(barLength, 0.044, 0.048),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    handleHitProxy.position.set(0, handleY, handleZ);
    handleHitProxy.xb = {
      manipulationHandle: { action: xb.ManipulationAction.Translate },
    };
    this.deskHandlesGroup.add(handleHitProxy);

    const bracketGeo = new THREE.BoxGeometry(0.016, 0.016, 0.048);
    for (const sx of [-barLength / 2 + 0.02, barLength / 2 - 0.02]) {
      const bracket = new THREE.Mesh(bracketGeo, trimMat);
      bracket.position.set(sx, handleY, DESK_DEPTH / 2 + 0.022);
      bracket.xb = {
        manipulationHandle: { action: xb.ManipulationAction.Translate },
      };
      this.deskHandlesGroup.add(bracket);
    }

    const capGeo = new THREE.CylinderGeometry(0.0135, 0.0135, 0.036, 20);
    for (const side of [-1, 1]) {
      const cap = new THREE.Mesh(capGeo, rotateCapMat);
      cap.rotation.z = Math.PI / 2;
      cap.position.set(side * (barLength / 2 + 0.02), handleY, handleZ);
      cap.name = side < 0 ? 'DeskRotateHandleLeft' : 'DeskRotateHandleRight';
      cap.xb = {
        manipulationHandle: { action: xb.ManipulationAction.Rotate },
      };
      this.deskHandlesGroup.add(cap);
    }
  }

  private buildSideEdgeControls(): void {
    this.statusLabel = new xb.UIText({
      text: 'MR PASSTHROUGH',
      style: {
        fontSize: 13,
        fontWeight: 'bold',
        color: '#38bdf8',
        textAlign: 'center',
      },
    });

    const recenterBtn = new xb.UIButton({
      label: 'Recenter Desk',
      icon: 'my_location',
      style: {
        width: '100%',
        fontSize: 14,
        paddingTop: 8,
        paddingBottom: 8,
      },
      onClick: () => this.recenterDesk(),
    });

    this.voidToggleBtn = new xb.UIButton({
      label: 'Dark Void',
      icon: 'dark_mode',
      style: {
        width: '100%',
        fontSize: 14,
        paddingTop: 8,
        paddingBottom: 8,
      },
      onClick: () => this.togglePassthroughVoid(),
    });

    const exitXrBtn = new xb.UIExitButton({
      label: 'Exit XR',
      icon: 'logout',
      ariaLabel: 'Exit XR session',
      style: {
        position: 'relative',
        top: 0,
        left: 0,
        width: '100%',
        height: 'auto',
        borderRadius: 12,
        fontSize: 14,
        paddingTop: 8,
        paddingBottom: 8,
        backgroundColor: 'rgba(153, 27, 27, 0.72)',
        borderColor: 'rgba(248, 113, 113, 0.45)',
        borderWidth: 1,
      },
    });

    this.sideControlCard = new xb.UICard({
      size: { width: 0.165, height: 'auto' },
      manipulation: false,
      style: {
        flexDirection: 'column',
        gap: 8,
        padding: 10,
        borderRadius: 16,
        backgroundColor: 'rgba(13, 18, 30, 0.92)',
      },
      children: [this.statusLabel, recenterBtn, this.voidToggleBtn, exitXrBtn],
    });
    this.sideControlCard.name = 'DeskSideEdgeControls';
    // Tucked cleanly on the left wing of the main desk with generous clearance from the Left A/V Tower
    this.sideControlCard.position.set(-0.295, 0.085, -0.02);
    this.sideControlCard.rotation.set(-0.22, 0.26, 0);
    this.deskRoot.add(this.sideControlCard);
  }

  private getAnchorTransformInDeskSpace(
    anchor: THREE.Object3D,
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ): void {
    this.deskRoot.updateWorldMatrix(true, false);
    anchor.updateWorldMatrix(true, false);
    _deskInvMatrix.copy(this.deskRoot.matrixWorld).invert();
    _slotWorldMatrix.copy(anchor.matrixWorld);
    _slotLocalMatrix.multiplyMatrices(_deskInvMatrix, _slotWorldMatrix);
    _slotLocalMatrix.decompose(posOut, quatOut, _tmpScale);
  }

  // ---------------------------------------------------------------------------
  // Gameplay Input Lock (PLAY LOCK)
  // ---------------------------------------------------------------------------

  private setPlayLock(locked: boolean, announce = false): void {
    this.playLockEnabled = locked;
    this.playLockSwitch.setLocked(locked);
    this.applyPlayLockSuppression();
    if (announce) {
      this.sound.playPlayLockToggle(locked);
      this.showHudNotice(
        locked
          ? 'PLAY LOCK ON — DESK & CONSOLE GRABS LOCKED'
          : 'PLAY LOCK OFF — DESK INTERACTION RESTORED',
      );
    }
    this.refreshStatusUI();
  }

  /**
   * Suppresses XR raycast/desk-grabbing from Quest Touch controllers on the
   * floating desk handles, screen bezel, console deck, cartridges, plugs, and
   * memory cards while PLAY LOCK is active during gameplay—while always leaving
   * the physical PLAY LOCK switch, VirtualHandGamepad, and RemapSpatialPanel active.
   */
  private applyPlayLockSuppression(): void {
    const isGameplayActive =
      this.emulator.isRunning() ||
      this.guestRemoteTexture !== null ||
      this.pcLinkRemoteTexture !== null;
    const shouldSuppress = this.playLockEnabled && isGameplayActive;
    if (shouldSuppress === this.lockSuppressionApplied) return;
    this.lockSuppressionApplied = shouldSuppress;

    const pointerMode: 'none' | 'auto' = shouldSuppress ? 'none' : 'auto';
    const setBranchPointer = (obj: THREE.Object3D, mode: 'none' | 'auto') => {
      obj.xb = { ...(obj.xb ?? {}), pointerEvents: mode };
    };

    setBranchPointer(this.deskHandlesGroup, pointerMode);
    setBranchPointer(this.virtualScreen, pointerMode);
    setBranchPointer(this.consoleDeck, pointerMode);
    setBranchPointer(this.avTower.handlesGroup, pointerMode);
    setBranchPointer(this.bookshelf, pointerMode);
    setBranchPointer(this.bookshelf.handlesGroup, pointerMode);
    setBranchPointer(this.sdLoaderDock, pointerMode);
    setBranchPointer(this.netplayCartridge, pointerMode);
    for (const c of this.cartridges) setBranchPointer(c, pointerMode);
    for (const m of this.memoryCards) setBranchPointer(m, pointerMode);
    for (const p of this.controllerPlugs) setBranchPointer(p, pointerMode);
  }

  // ---------------------------------------------------------------------------
  // Serverless P2P Multiplayer ("Spatial Couch Co-Op") Handlers
  // ---------------------------------------------------------------------------

  private async handleHostCreateRoom(): Promise<void> {
    const code = await this.netplay.hostRoom();
    this.copyRoomCodeToClipboard(code);
    this.showHudNotice(`CO-OP ROOM ${code} CREATED (COPIED)`);
  }

  private copyRoomCodeToClipboard(code: string): void {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(code)
        .then(() => this.showHudNotice(`COPIED ROOM CODE ${code}`))
        .catch(() => {
          // Clipboard may require desktop focus; ignore gracefully in Quest VR
        });
    }
  }

  private async handleNetplayDisconnect(): Promise<void> {
    this.spatialAvatar.setActive(false);
    this.inputRouter.setRemoteP2Connected(false);
    this.inputRouter.setGuestInputForwarder(null);
    await this.netplay.disconnect();
    this.restoreLocalScreenAfterGuestStream();
    this.refreshStatusUI();
  }

  private handleNetplaySnapshot(snapshot: NetplaySnapshot): void {
    const ledState = this.netplay.getExpansionLedState();
    this.consoleDeck.setExpansionPortLed(ledState);
    this.netplayCartridge.setLinkStatus(ledState);
    this.netplayPanel.syncSnapshot(snapshot);
    this.refreshStatusUI();
  }

  private captureHostGameStream(): MediaStream | null {
    // Prefer active 60fps Nostalgist RetroArch canvas + audio stream
    if (this.emulator.isRunning()) {
      const emuStream = this.emulator.captureMediaStream(60);
      if (emuStream) return emuStream;
    }
    // Fallback to VirtualScreen 2D canvas (BIOS / Demo / PC Link) until ROM boots
    const fallbackCanvas = this.virtualScreen.screenRenderer.canvas;
    if (typeof fallbackCanvas.captureStream === 'function') {
      try {
        return fallbackCanvas.captureStream(60);
      } catch {
        return null;
      }
    }
    return null;
  }

  private handleGuestRemoteGameTexture(videoTex: THREE.VideoTexture | null): void {
    this.guestRemoteTexture = videoTex;
    if (videoTex) {
      // Automatically power on Guest's Virtual Screen so Host's live game appears with local CRT shaders
      if (!this.powerOn) {
        this.powerOn = true;
        this.consoleDeck.setPowerVisual(true);
        this.virtualScreen.setPower(true);
      }
      this.virtualScreen.bindExternalTexture(videoTex);
      this.setPlayLock(true, /* announce= */ false);
      this.showHudNotice('LIVE HOST STREAM ACTIVE (CRT SHADERS ON)');
    } else {
      this.restoreLocalScreenAfterGuestStream();
    }
    this.refreshStatusUI();
  }

  private restoreLocalScreenAfterGuestStream(): void {
    this.guestRemoteTexture = null;
    if (this.emulator.isRunning()) {
      this.virtualScreen.bindExternalTexture(this.emulator.getActiveTexture());
    } else {
      this.virtualScreen.bindExternalTexture(null);
      this.setPlayLock(false, /* announce= */ false);
      if (this.insertedCartridge) {
        this.virtualScreen.setCartridge(this.insertedCartridge.spec, false);
      }
    }
  }

  /**
   * Normalizes local XR camera (`head`) and active hands/controllers (`leftHand`,
   * `rightHand`) into `deskRoot` local coordinate space (`deskRoot.worldToLocal`)
   * and broadcasts at ~30Hz (every 3rd XR frame) so the remote player appears
   * seated directly beside the user looking at the same CRT screen.
   */
  private broadcastDeskRelativePose(): void {
    if (!this.netplay.isPeerConnected()) return;
    const role = this.netplay.getRole();
    if (role !== 'host' && role !== 'guest') return;

    this.deskRoot.updateWorldMatrix(true, false);
    this.deskRoot.getWorldQuaternion(_deskWorldQuatInv).invert();

    const encodeWorldObject = (obj: THREE.Object3D): CompactTransform => {
      obj.getWorldPosition(_tmpPos);
      this.deskRoot.worldToLocal(_tmpPos);
      obj.getWorldQuaternion(_tmpQuat);
      _tmpQuat.premultiply(_deskWorldQuatInv);
      return {
        p: [
          Number(_tmpPos.x.toFixed(4)),
          Number(_tmpPos.y.toFixed(4)),
          Number(_tmpPos.z.toFixed(4)),
        ],
        q: [
          Number(_tmpQuat.x.toFixed(4)),
          Number(_tmpQuat.y.toFixed(4)),
          Number(_tmpQuat.z.toFixed(4)),
          Number(_tmpQuat.w.toFixed(4)),
        ],
      };
    };

    const head = encodeWorldObject(xb.core.camera);
    let leftHand: CompactTransform | null = null;
    let rightHand: CompactTransform | null = null;

    // Prefer tracked XR hand wrist/palm when hands are active, else active XR controllers
    const hands = xb.core.user?.hands;
    const leftWrist = hands?.getWrist?.(xb.Handedness.LEFT);
    const rightWrist = hands?.getWrist?.(xb.Handedness.RIGHT);

    if (leftWrist && leftWrist.visible) {
      leftHand = encodeWorldObject(leftWrist);
    }
    if (rightWrist && rightWrist.visible) {
      rightHand = encodeWorldObject(rightWrist);
    }

    if (!leftHand || !rightHand) {
      const controllers = xb.core.input?.controllers ?? [];
      for (const ctrl of controllers) {
        if (!ctrl || !ctrl.visible) continue;
        const handedness = ctrl.userData?.handedness as string | undefined;
        if (handedness === 'left' && !leftHand) {
          leftHand = encodeWorldObject(ctrl);
        } else if (handedness === 'right' && !rightHand) {
          rightHand = encodeWorldObject(ctrl);
        }
      }
    }

    this.netplay.sendLocalPose({ head, leftHand, rightHand, role });
  }

  // ---------------------------------------------------------------------------
  // PC Link Stream Receiver Mode (WebRTC 60fps Video + Stereo Audio + XInput)
  // ---------------------------------------------------------------------------

  private enterPcLinkMode(spec: CartridgeSpec): void {
    this.pcLinkModeActive = true;
    this.virtualScreen.bindExternalTexture(null);
    this.virtualScreen.screenRenderer.setPcLinkStandbyStatus(
      this.pcLink.getSnapshot().connectionLabel,
      this.pcLink.getSnapshot().pin,
    );
    this.virtualScreen.setCartridge(spec, /* holdInBiosBoot= */ false);
    this.pcLinkPanel.syncScreenMode(this.virtualScreen.getCrtMorph());
    this.pcLinkPanel.open();
    this.sound.playBootChime('pclink');
    this.showHudNotice('PC LINK READY — ENTER 4-DIGIT HOST PIN');
    this.refreshStatusUI();
  }

  private exitPcLinkMode(): void {
    const wasActive =
      this.pcLinkModeActive ||
      this.pcLinkRemoteTexture !== null ||
      this.pcLink.isActive();

    this.pcLinkModeActive = false;
    this.pcLinkRemoteTexture = null;
    this.inputRouter.setPcLinkTelemetrySink(null);
    this.pcLinkPanel.close();
    this.pcLink.disconnect();
    this.virtualScreen.screenRenderer.setPcLinkStandbyStatus('STANDBY', '');

    if (wasActive && !this.guestRemoteTexture && !this.emulator.isRunning()) {
      this.virtualScreen.bindExternalTexture(null);
      this.setPlayLock(false, /* announce= */ false);
    }
  }

  private handlePcLinkManualDisconnect(): void {
    this.inputRouter.setPcLinkTelemetrySink(null);
    this.pcLink.disconnect();
    this.pcLinkRemoteTexture = null;
    if (
      this.pcLinkModeActive &&
      this.powerOn &&
      this.insertedCartridge?.spec.style === 'pclink'
    ) {
      this.virtualScreen.bindExternalTexture(null);
      this.virtualScreen.setCartridge(this.insertedCartridge.spec, false);
      this.setPlayLock(false, /* announce= */ false);
    }
    this.showHudNotice('PC LINK DISCONNECTED');
    this.refreshStatusUI();
  }

  private handlePcLinkSnapshot(snapshot: PcLinkSnapshot): void {
    this.pcLinkPanel.syncSnapshot(snapshot);
    this.virtualScreen.screenRenderer.setPcLinkStandbyStatus(
      snapshot.connectionLabel,
      snapshot.pin,
    );
    this.refreshStatusUI();
  }

  private handlePcLinkVideoTexture(videoTex: THREE.VideoTexture | null): void {
    this.pcLinkRemoteTexture = videoTex;
    if (!this.pcLinkModeActive || !this.powerOn) {
      if (videoTex) {
        this.pcLink.disconnect();
      }
      return;
    }

    if (videoTex) {
      // Automatically switch Virtual Screen to 16:9 Flat Widescreen on PC Link connect
      this.virtualScreen.setCrtMorph(0);
      this.avTower.syncCurvature(0);
      this.avTower.syncAspectRatio('16:9');
      this.pcLinkPanel.syncScreenMode(0);

      this.virtualScreen.bindExternalTexture(videoTex);
      this.inputRouter.setPcLinkTelemetrySink((packet) => {
        this.pcLink.sendPadPacket(packet);
      });
      this.setPlayLock(true, /* announce= */ false);
      this.showHudNotice('PC LINK LIVE — 16:9 FLAT WIDESCREEN (PLAY LOCK ON)');
    } else {
      this.inputRouter.setPcLinkTelemetrySink(null);
      this.setPlayLock(false, /* announce= */ false);
      if (this.insertedCartridge?.spec.style === 'pclink') {
        this.virtualScreen.bindExternalTexture(null);
        this.virtualScreen.setCartridge(this.insertedCartridge.spec, false);
      }
    }
    this.refreshStatusUI();
  }

  private togglePcLinkScreenMode(): void {
    const currentlyCrt = this.virtualScreen.getCrtMorph() >= 0.45;
    const nextMorph = currentlyCrt ? 0 : 1;
    this.virtualScreen.setCrtMorph(nextMorph);
    this.avTower.syncCurvature(nextMorph);
    this.avTower.syncAspectRatio(nextMorph === 0 ? '16:9' : '4:3');
    this.pcLinkPanel.syncScreenMode(nextMorph);
    this.showHudNotice(
      nextMorph === 0 ? 'SCREEN: 16:9 FLAT WIDESCREEN' : 'SCREEN: 4:3 CURVED CRT',
    );
  }

  // ---------------------------------------------------------------------------
  // Console Power, Emulation Boot, Auto-Save, & Shutdown Lifecycle
  // ---------------------------------------------------------------------------

  private handlePowerToggle(on: boolean): void {
    this.sound.unlockAudioContext();
    this.netplay.unlockRemoteMediaAudio();
    this.pcLink.unlockAudio();
    this.powerOn = on;
    this.sound.playPowerClick(on);
    this.consoleDeck.setPowerVisual(on);
    this.virtualScreen.setPower(on);

    if (on && this.guestRemoteTexture) {
      this.virtualScreen.bindExternalTexture(this.guestRemoteTexture);
    } else if (on && this.insertedCartridge) {
      void this.bootActiveCartridgeIfReady();
    } else if (!on) {
      // Immediately terminate PC Link stream & dispose VideoTexture when powered OFF
      this.exitPcLinkMode();
      const activeCart = this.insertedCartridge;
      void this.shutdownEmulatorWithAutoSave(
        activeCart ? activeCart.spec : null,
      );
    }
    this.refreshStatusUI();
  }

  private handleEjectPress(): void {
    this.sound.unlockAudioContext();
    this.sound.playEjectPop();
    if (!this.insertedCartridge) return;

    const ejected = this.insertedCartridge;
    this.insertedCartridge = null;
    ejected.ejectFromSlot();
    this.consoleDeck.setSlotOccupied(false);
    this.inputRouter.setActiveCore('default');

    if (this.themeManager.notifyCartridgeEjected()) {
      this.sound.playThemeMorphChime();
    }

    // Ejecting PC LINK STREAM immediately closes WebRTC stream, stops input, disposes VideoTexture, & powers down Virtual Screen
    if (ejected.spec.style === 'pclink' || this.pcLinkModeActive) {
      this.exitPcLinkMode();
      this.powerOn = false;
      this.consoleDeck.setPowerVisual(false);
      this.virtualScreen.setPower(false);
      this.virtualScreen.setCartridge(null, false);
      this.showHudNotice('PC LINK CARTRIDGE EJECTED — STREAM CLOSED');
    }

    void this.shutdownEmulatorWithAutoSave(null);
    this.refreshStatusUI();
  }

  private async bootActiveCartridgeIfReady(): Promise<void> {
    const cart = this.insertedCartridge;
    if (!this.powerOn || !cart) return;

    const spec = cart.spec;
    this.sound.unlockAudioContext();

    // Sync active console core profile for button remapping
    this.inputRouter.setActiveCore(spec.core ?? 'default');

    // Special translucent "PC LINK STREAM" cartridge -> PC Link Receiver Mode (never launch Nostalgist)
    if (spec.style === 'pclink') {
      await this.emulator.exit();
      this.applyPlayLockSuppression();
      if (!this.powerOn || this.insertedCartridge !== cart) return;
      this.enterPcLinkMode(spec);
      return;
    }

    // Ensure PC Link Mode is cleanly closed when booting any non-PC-Link cartridge
    if (this.pcLinkModeActive || this.pcLink.isActive()) {
      this.exitPcLinkMode();
    }

    // Non-imported built-in showcase cartridges
    if (!spec.isImported || !spec.romBlob || !spec.core) {
      await this.emulator.exit();
      this.applyPlayLockSuppression();
      if (!this.powerOn || this.insertedCartridge !== cart) return;
      this.virtualScreen.setCartridge(spec, /* holdInBiosBoot= */ false);
      this.sound.playBootChime(spec.style);
      this.refreshStatusUI();
      return;
    }

    // Imported ROM: 1-second retro BIOS splash while Nostalgist WASM core boots
    this.virtualScreen.setCartridge(spec, /* holdInBiosBoot= */ true);
    this.sound.playBootChime(spec.style);
    this.showHudNotice(`BOOTING ${spec.core.toUpperCase()}...`);

    const fileName = `${spec.title.replace(/[^A-Z0-9_-]/gi, '_')}${spec.extension ?? '.sfc'}`;
    const result = await this.emulator.launch({
      romId: spec.id,
      core: spec.core,
      romBlob: spec.romBlob,
      fileName,
      minBiosDelayMs: 1000,
    });

    if (!this.powerOn || this.insertedCartridge !== cart) {
      await this.emulator.exit();
      this.applyPlayLockSuppression();
      return;
    }

    if (!result.ok || !result.texture) {
      this.virtualScreen.setDiagnosticError(result.errorMessage);
      this.sound.playErrorTone();
      this.showHudNotice('CORE BOOT ERROR - CHECK ROM FORMAT');
      this.applyPlayLockSuppression();
      return;
    }

    this.virtualScreen.bindExternalTexture(result.texture);
    // Automatically engage PLAY LOCK when a ROM cartridge boots cleanly
    this.setPlayLock(true, /* announce= */ false);
    // If hosting a Couch Co-Op room, seamlessly switch peer video/audio stream to this live ROM canvas
    this.netplay.refreshHostGameStream();
    this.showHudNotice(`RUNNING ${spec.shortTitle} (PLAY LOCK ON)`);

    // Auto-load existing save state if a Memory Card is inserted
    const memCard = this.activeMemoryCard;
    if (memCard) {
      try {
        const saved = await this.vaultDB.loadState(spec.id, memCard.cardId);
        if (
          saved?.stateBlob &&
          this.powerOn &&
          this.insertedCartridge === cart &&
          this.emulator.isRunning()
        ) {
          const ok = await this.emulator.loadState(saved.stateBlob);
          if (ok) {
            this.consoleDeck.blinkMemoryCardLed(0x38bdf8);
            this.sound.playLoadConfirm();
            this.showHudNotice(`AUTO-LOADED ${memCard.record.label}`);
          }
        }
      } catch (error) {
        console.warn('[RetroDock] Auto-load save state failed:', error);
      }
    }

    this.refreshStatusUI();
  }

  private async shutdownEmulatorWithAutoSave(
    nextDisplaySpec: CartridgeSpec | null,
  ): Promise<void> {
    this.inputRouter.releaseAllKeys();

    const runningRomId = this.emulator.getActiveRomId();
    const activeCard = this.activeMemoryCard;

    if (this.emulator.isRunning() && runningRomId && activeCard !== null) {
      try {
        const captured = await this.emulator.saveState();
        if (captured) {
          await this.vaultDB.saveState(
            runningRomId,
            activeCard.cardId,
            captured.state,
            captured.sram,
          );
          this.consoleDeck.blinkMemoryCardLed(0x4ade80);
          this.sound.playSaveConfirm();
          this.showHudNotice(`AUTO-SAVED TO ${activeCard.record.label}`);
          void this.refreshMemoryCardSaveCounts();
        }
      } catch (error) {
        console.warn('[RetroDock] Auto-save on shutdown failed:', error);
      }
    }

    await this.emulator.exit();
    this.setPlayLock(false, /* announce= */ false);
    if (!this.guestRemoteTexture) {
      this.virtualScreen.bindExternalTexture(null);
      this.virtualScreen.setCartridge(nextDisplaySpec, /* holdInBiosBoot= */ false);
    }
    this.netplay.refreshHostGameStream();
    this.refreshStatusUI();
  }

  // ---------------------------------------------------------------------------
  // Physical Memory Cards & On-the-Fly SAVE / LOAD Controls
  // ---------------------------------------------------------------------------

  private handleMemoryCardProximity(card: MemoryCard, withinZone: boolean): void {
    if (withinZone) {
      this.proximityMemoryCards.add(card);
    } else {
      this.proximityMemoryCards.delete(card);
    }
    this.consoleDeck.setMemoryCardProximity(this.proximityMemoryCards.size > 0);
  }

  private handleMemoryCardInserted(card: MemoryCard): void {
    this.proximityMemoryCards.delete(card);
    this.consoleDeck.setMemoryCardProximity(false);
    this.activeMemoryCard = card;
    this.consoleDeck.setActiveMemoryCardColor(card.colorNumber);
    this.sound.playMemoryCardSnap(true);
    this.showHudNotice(`${card.record.label} INSERTED`);
    this.refreshStatusUI();
  }

  private handleMemoryCardRemoved(card: MemoryCard): void {
    if (this.activeMemoryCard === card) {
      this.activeMemoryCard = null;
      this.consoleDeck.setActiveMemoryCardColor(null);
      this.sound.playMemoryCardSnap(false);
      this.showHudNotice(`${card.record.label} REMOVED`);
      this.refreshStatusUI();
    }
  }

  private async handleManualSaveState(): Promise<void> {
    this.sound.unlockAudioContext();
    if (this.stateOpInFlight) return;

    const romId = this.emulator.getActiveRomId();
    if (!this.emulator.isRunning() || !romId) {
      this.sound.playErrorTone();
      this.showHudNotice('RUN AN IMPORTED ROM TO SAVE STATE');
      return;
    }
    if (!this.activeMemoryCard) {
      this.sound.playErrorTone();
      this.showHudNotice('INSERT A MEMORY CARD TO SAVE');
      return;
    }

    this.stateOpInFlight = true;
    const activeCard = this.activeMemoryCard;
    try {
      const captured = await this.emulator.saveState();
      if (!captured) {
        this.sound.playErrorTone();
        this.showHudNotice('CORE SAVE STATE UNAVAILABLE');
        return;
      }
      await this.vaultDB.saveState(
        romId,
        activeCard.cardId,
        captured.state,
        captured.sram,
      );
      this.consoleDeck.saveButton.flashConfirm();
      this.consoleDeck.blinkMemoryCardLed(0x4ade80);
      this.sound.playSaveConfirm();
      this.showHudNotice(`SAVED TO ${activeCard.record.label}`);
      void this.refreshMemoryCardSaveCounts();
    } catch (error) {
      console.error('[RetroDock] Manual saveState error:', error);
      this.sound.playErrorTone();
      this.showHudNotice('SAVE STATE FAILED');
    } finally {
      this.stateOpInFlight = false;
    }
  }

  private async handleManualLoadState(): Promise<void> {
    this.sound.unlockAudioContext();
    if (this.stateOpInFlight) return;

    const romId = this.emulator.getActiveRomId();
    if (!this.emulator.isRunning() || !romId) {
      this.sound.playErrorTone();
      this.showHudNotice('RUN AN IMPORTED ROM TO LOAD STATE');
      return;
    }
    if (!this.activeMemoryCard) {
      this.sound.playErrorTone();
      this.showHudNotice('INSERT A MEMORY CARD TO LOAD');
      return;
    }

    this.stateOpInFlight = true;
    const activeCard = this.activeMemoryCard;
    try {
      const saved = await this.vaultDB.loadState(romId, activeCard.cardId);
      if (!saved?.stateBlob) {
        this.sound.playErrorTone();
        this.showHudNotice(`NO SAVE DATA ON ${activeCard.record.label}`);
        return;
      }
      const ok = await this.emulator.loadState(saved.stateBlob);
      if (ok) {
        this.consoleDeck.loadButton.flashConfirm();
        this.consoleDeck.blinkMemoryCardLed(0x38bdf8);
        this.sound.playLoadConfirm();
        this.showHudNotice(`LOADED FROM ${activeCard.record.label}`);
      } else {
        this.sound.playErrorTone();
        this.showHudNotice('LOAD STATE FAILED');
      }
    } catch (error) {
      console.error('[RetroDock] Manual loadState error:', error);
      this.sound.playErrorTone();
      this.showHudNotice('LOAD STATE FAILED');
    } finally {
      this.stateOpInFlight = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Cartridge Slot & 1.5-Second Hold-to-Delete Trash Zone Logic
  // ---------------------------------------------------------------------------

  private handleCartridgeProximity(cartridge: Cartridge, withinZone: boolean): void {
    if (withinZone) {
      this.proximityCartridges.add(cartridge);
    } else {
      this.proximityCartridges.delete(cartridge);
    }
    this.consoleDeck.setSlotProximityHighlight(this.proximityCartridges.size > 0);
  }

  private handleCartridgeSnapped(cartridge: Cartridge): void {
    this.sound.unlockAudioContext();
    this.proximityCartridges.delete(cartridge);
    this.consoleDeck.setSlotProximityHighlight(false);
    this.insertedCartridge = cartridge;
    this.consoleDeck.setSlotOccupied(true, cartridge.spec.accentColor);

    if (this.themeManager.notifyCartridgeInserted(cartridge.spec.style)) {
      this.sound.playThemeMorphChime();
    }

    this.inputRouter.setActiveCore(cartridge.spec.core ?? 'default');

    if (this.powerOn) {
      void this.bootActiveCartridgeIfReady();
    } else {
      this.virtualScreen.setCartridge(cartridge.spec, false);
    }
    this.refreshStatusUI();
  }

  private handleCartridgeRemoved(cartridge: Cartridge): void {
    if (this.insertedCartridge === cartridge) {
      this.insertedCartridge = null;
      this.consoleDeck.setSlotOccupied(false);
      this.inputRouter.setActiveCore('default');
      this.sound.playButtonClick();
      if (this.themeManager.notifyCartridgeEjected()) {
        this.sound.playThemeMorphChime();
      }
      if (cartridge.spec.style === 'pclink' || this.pcLinkModeActive) {
        this.exitPcLinkMode();
        this.powerOn = false;
        this.consoleDeck.setPowerVisual(false);
        this.virtualScreen.setPower(false);
        this.virtualScreen.setCartridge(null, false);
        this.showHudNotice('PC LINK CARTRIDGE REMOVED — STREAM CLOSED');
      }
      void this.shutdownEmulatorWithAutoSave(null);
      this.refreshStatusUI();
    }
  }

  private handleCartridgeHeldWorldPosition(
    cartridge: Cartridge,
    worldPos: THREE.Vector3,
  ): void {
    this.deleteTrashZone.getWorldPosition(_trashWorldPos);
    const dist = worldPos.distanceTo(_trashWorldPos);

    if (dist <= TRASH_ZONE_RADIUS) {
      if (!cartridge.spec.isImported) {
        this.trashHoldCartridge = null;
        this.trashHoldElapsed = 0;
        this.trashProtectedActive = true;
        this.deleteTrashZone.setHoldState('protected', 0);
        return;
      }

      this.trashProtectedActive = false;
      if (this.trashHoldCartridge !== cartridge) {
        this.trashHoldCartridge = cartridge;
        this.trashHoldElapsed = 0;
        this.trashNextTickAt = 0.05;
      }
    } else {
      if (this.trashHoldCartridge === cartridge) {
        this.resetTrashHold();
      } else if (this.trashProtectedActive && !cartridge.spec.isImported) {
        this.trashProtectedActive = false;
        this.deleteTrashZone.setHoldState('idle', 0);
      }
    }
  }

  private handleCartridgeHeldReleased(cartridge: Cartridge): void {
    if (this.trashHoldCartridge === cartridge || this.trashProtectedActive) {
      this.resetTrashHold();
    }
  }

  private handleCartridgeDroppedInTrashZone(cartridge: Cartridge): void {
    if (!cartridge.spec.isImported) {
      this.sound.playErrorTone();
      this.deleteTrashZone.setHoldState('protected', 0);
      this.showHudNotice('BUILT-IN CARTRIDGE PROTECTED');
      cartridge.returnToRack();
      return;
    }

    this.trashProtectedActive = false;
    this.trashHoldCartridge = cartridge;
    this.trashHoldElapsed = 0;
    this.trashNextTickAt = 0.05;
    this.showHudNotice(`DELETING ${cartridge.spec.shortTitle}...`);
  }

  private resetTrashHold(): void {
    this.trashHoldCartridge = null;
    this.trashHoldElapsed = 0;
    this.trashNextTickAt = 0;
    this.trashProtectedActive = false;
    this.deleteTrashZone.setHoldState('idle', 0);
  }

  private async confirmDeleteCartridge(cartridge: Cartridge): Promise<void> {
    this.resetTrashHold();
    this.deleteTrashZone.setHoldState('confirmed', 1);
    this.sound.playDeleteConfirm();

    const romId = cartridge.spec.id;
    const title = cartridge.spec.shortTitle;

    if (this.insertedCartridge === cartridge) {
      this.insertedCartridge = null;
      this.consoleDeck.setSlotOccupied(false);
      this.themeManager.notifyCartridgeEjected();
      await this.shutdownEmulatorWithAutoSave(null);
    }

    this.proximityCartridges.delete(cartridge);
    const idx = this.cartridges.indexOf(cartridge);
    if (idx >= 0) {
      this.cartridges.splice(idx, 1);
    }
    const romIdx = this.romCartridges.indexOf(cartridge);
    if (romIdx >= 0) {
      this.romCartridges.splice(romIdx, 1);
    }

    cartridge.removeFromParent();
    cartridge.dispose();
    this.reflowCartridgeRack(/* immediate= */ false);

    try {
      await this.vaultDB.deleteRom(romId);
      void this.refreshMemoryCardSaveCounts();
      this.showHudNotice(`DELETED ${title}`);
    } catch (error) {
      console.error('[RetroDock] Failed to delete ROM from IndexedDB:', error);
      this.showHudNotice('DELETE FAILED');
    }
  }

  // ---------------------------------------------------------------------------
  // Display Shaders, Environment Mood, & Ergonomic 3-Station Recenter
  // ---------------------------------------------------------------------------

  private handleCurvatureChange(value: number): void {
    this.virtualScreen.setCurvature(value);
    this.pcLinkPanel.syncScreenMode(this.virtualScreen.getCrtMorph());
  }

  private handleScanlineGlowChange(value: number): void {
    this.virtualScreen.setScanlineGlow(value);
  }

  private handleAspectRatioChange(mode: '16:9' | '4:3'): void {
    this.virtualScreen.setAspectRatio(mode);
    this.pcLinkPanel.syncScreenMode(this.virtualScreen.getCrtMorph());
    this.showHudNotice(
      mode === '4:3' ? 'ASPECT: 4:3 RETRO CRT' : 'ASPECT: 16:9 WIDESCREEN',
    );
  }

  private handleEnvMoodIndex(index: number): void {
    const mood =
      ENV_MOOD_ORDER[THREE.MathUtils.clamp(index, 0, ENV_MOOD_ORDER.length - 1)];
    this.applyEnvironmentMood(mood, /* syncKnob= */ false);
  }

  private togglePassthroughVoid(): void {
    this.sound.playButtonClick();
    const next: EnvironmentMood =
      this.currentMood === 'passthrough' ? 'dark-void' : 'passthrough';
    this.applyEnvironmentMood(next, /* syncKnob= */ true);
  }

  private applyEnvironmentMood(mood: EnvironmentMood, syncKnob: boolean): void {
    this.currentMood = mood;
    this.envRig.setMood(mood);

    if (syncKnob) {
      this.avTower.syncEnvMood(mood);
    }
    this.refreshStatusUI();
  }

  recenterDesk(): void {
    this.sound.playButtonClick();
    const cam = xb.core.camera;
    cam.getWorldPosition(_tmpPos);
    cam.getWorldDirection(_tmpForward);
    _tmpForward.y = 0;
    if (_tmpForward.lengthSq() < 0.0001) {
      _tmpForward.set(0, 0, -1);
    } else {
      _tmpForward.normalize();
    }

    const yaw = Math.atan2(-_tmpForward.x, -_tmpForward.z);
    const targetY = THREE.MathUtils.clamp(_tmpPos.y - 0.43, 0.68, 1.12);
    const sideStationY = THREE.MathUtils.clamp(targetY - 0.03, 0.65, 1.09);

    // Center Console Desk (~0.55m forward)
    this.recenterTargetPos.set(
      _tmpPos.x + _tmpForward.x * 0.55,
      targetY,
      _tmpPos.z + _tmpForward.z * 0.55,
    );
    this.recenterTargetQuat.setFromAxisAngle(_upAxis, yaw);

    _tmpRight.crossVectors(_tmpForward, _upAxis).normalize();

    // Left A/V Control Tower (~0.65m left, 0.50m forward, angled +25° inward)
    this.avTowerRecenterPos.set(
      _tmpPos.x + _tmpForward.x * 0.5 - _tmpRight.x * 0.65,
      sideStationY,
      _tmpPos.z + _tmpForward.z * 0.5 - _tmpRight.z * 0.65,
    );
    this.avTowerRecenterQuat.setFromAxisAngle(
      _upAxis,
      yaw + AV_TOWER_DEFAULT_YAW,
    );

    // Right Cartridge Bookshelf (~0.65m right, 0.50m forward, angled -25° inward)
    this.bookshelfRecenterPos.set(
      _tmpPos.x + _tmpForward.x * 0.5 + _tmpRight.x * 0.65,
      sideStationY,
      _tmpPos.z + _tmpForward.z * 0.5 + _tmpRight.z * 0.65,
    );
    this.bookshelfRecenterQuat.setFromAxisAngle(
      _upAxis,
      yaw + BOOKSHELF_DEFAULT_YAW,
    );

    this.recentering = true;

    this.virtualScreen.resetTransform();
  }

  private showHudNotice(message: string): void {
    this.hudNotice = message;
    this.hudNoticeTimer = 3.2;
    this.refreshStatusUI();
  }

  private refreshStatusUI(): void {
    const isPassthrough = this.currentMood === 'passthrough';
    const nextVoidLabel = isPassthrough ? 'Dark Void' : 'Passthrough';
    const nextVoidIcon = isPassthrough ? 'dark_mode' : 'view_in_ar';
    if (this.voidToggleBtn.label !== nextVoidLabel) {
      this.voidToggleBtn.label = nextVoidLabel;
    }
    if (this.voidToggleBtn.icon !== nextVoidIcon) {
      this.voidToggleBtn.icon = nextVoidIcon;
    }

    const nextDeskLabel =
      this.hudNoticeTimer > 0 && this.hudNotice
        ? this.hudNotice
        : ENV_MOOD_LABELS[this.currentMood].toUpperCase();
    if (this.statusLabel.text !== nextDeskLabel) {
      this.statusLabel.text = nextDeskLabel;
    }
  }

  /**
   * Desktop shortcuts alongside full XR/controller interaction:
   *  F2 = Toggle Remap Panel, F4 = Toggle Play Lock, F5 = Save State, F9 = Load State,
   *  (when idle): P = Power, E = Eject, M = Mood, R = Recenter, I = Import ROMs,
   *  1-9 = Quick-snap cartridge, [ / ] = Snap Memory Card 1 / 2
   */
  private handleKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
    ) {
      return;
    }

    if (e.key === 'F2') {
      e.preventDefault();
      this.sound.playButtonClick();
      this.remapPanel.toggle();
      return;
    }
    if (e.key === 'F4') {
      e.preventDefault();
      this.setPlayLock(!this.playLockEnabled, true);
      return;
    }
    if (e.key === 'F5') {
      e.preventDefault();
      void this.handleManualSaveState();
      return;
    }
    if (e.key === 'F6') {
      e.preventDefault();
      if (!this.netplayInserted) {
        this.netplayCartridge.snapIntoPort();
      } else {
        this.netplayCartridge.ejectToDesk();
      }
      return;
    }
    if (e.key === 'F9') {
      e.preventDefault();
      void this.handleManualLoadState();
      return;
    }

    // Do not hijack RetroArch game controls while an emulator core is running
    if (this.emulator.isRunning()) {
      return;
    }

    const key = e.key.toLowerCase();
    if (key === 'p') {
      this.handlePowerToggle(!this.powerOn);
    } else if (key === 'e') {
      this.handleEjectPress();
    } else if (key === 'm') {
      const nextIdx =
        (ENV_MOOD_ORDER.indexOf(this.currentMood) + 1) % ENV_MOOD_ORDER.length;
      this.applyEnvironmentMood(ENV_MOOD_ORDER[nextIdx], true);
      this.sound.playKnobTick(nextIdx / 2);
    } else if (key === 'r') {
      this.recenterDesk();
    } else if (key === 'i') {
      this.sdLoaderDock.triggerImportDialog();
    } else if (key === 't') {
      this.sound.unlockAudioContext();
      const spec = this.themeManager.cycleUserTheme(1);
      this.sound.playThemeMorphChime();
      this.showHudNotice(`SHELL: ${spec.name}`);
    } else if (key === 'l') {
      this.recallAllLooseCartridges();
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      this.bookshelf.stepScroll(-1);
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      this.bookshelf.stepScroll(1);
    } else if (key === '[' || key === ']') {
      const slotIdx = key === '[' ? 0 : 1;
      const card = this.memoryCards[slotIdx];
      if (!card) return;
      if (this.activeMemoryCard === card) {
        this.handleMemoryCardRemoved(card);
        card.returnToShelf();
      } else {
        if (this.activeMemoryCard) {
          const prev = this.activeMemoryCard;
          this.handleMemoryCardRemoved(prev);
          prev.returnToShelf();
        }
        card.snapIntoSlot();
      }
    } else if (key >= '1' && key <= '9') {
      const idx = Number(key) - 1;
      const targetCart = this.cartridges[idx];
      if (!targetCart) return;
      if (this.insertedCartridge && this.insertedCartridge !== targetCart) {
        const prev = this.insertedCartridge;
        this.insertedCartridge = null;
        if (prev.spec.style === 'pclink' || this.pcLinkModeActive) {
          this.exitPcLinkMode();
        }
        prev.returnToRack();
        this.consoleDeck.setSlotOccupied(false);
        void this.shutdownEmulatorWithAutoSave(null);
      }
      if (targetCart.state !== 'inserted' && targetCart.state !== 'snapping') {
        targetCart.snapIntoSlot();
      }
    }
  }

  insertCartridgeById(id: CartridgeId): void {
    const target = this.cartridges.find((c) => c.spec.id === id);
    if (!target) return;
    if (this.insertedCartridge && this.insertedCartridge !== target) {
      const prev = this.insertedCartridge;
      this.insertedCartridge = null;
      if (prev.spec.style === 'pclink' || this.pcLinkModeActive) {
        this.exitPcLinkMode();
      }
      prev.returnToRack();
      void this.shutdownEmulatorWithAutoSave(null);
    }
    target.snapIntoSlot();
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    const isRunning = this.emulator.isRunning();

    // 1. Poll unified InputRouter (Bluetooth + WebXR Quest Touch + Virtual Hand Pad)
    this.inputRouter.poll(dt, this.emulator.getCanvas(), isRunning);

    // 2. Non-critical LED, Virtual Hand Pad visibility, & HUD banner updates throttled to 15Hz
    this.hudLedAccum += dt;
    if (this.hudLedAccum >= HUD_LED_INTERVAL) {
      const stepDt = this.hudLedAccum;
      this.hudLedAccum %= HUD_LED_INTERVAL;

      this.consoleDeck.setControllerPortLed(
        1,
        this.inputRouter.getPortStatus(1).ledStatus,
      );
      this.consoleDeck.setControllerPortLed(
        2,
        this.inputRouter.getPortStatus(2).ledStatus,
      );
      this.virtualHandPad.setShown(this.inputRouter.shouldShowVirtualHandPad());
      this.applyPlayLockSuppression();

      if (this.hudNoticeTimer > 0) {
        this.hudNoticeTimer = Math.max(0, this.hudNoticeTimer - stepDt);
        if (this.hudNoticeTimer === 0) {
          this.hudNotice = '';
          this.refreshStatusUI();
        }
      }
    }

    // 3. Upload live RetroArch WASM frame to Virtual Screen shader every frame
    if (isRunning && !this.guestRemoteTexture) {
      this.emulator.updateFrame();
    }

    // 3b. Broadcast desk-relative XR Head & Hand pose at ~30Hz (every 3rd XR frame)
    if (this.netplay.isPeerConnected()) {
      this.poseFrameCounter++;
      if (this.poseFrameCounter % 3 === 0) {
        this.broadcastDeskRelativePose();
      }
    }

    // 3c. Sync Desk, Left A/V Tower, Right Bookshelf, & detected WebXR Room Planes into Cannon-ES
    this.physicsWorld.syncDeskTransform(this.deskRoot);
    this.physicsWorld.syncAvTowerTransform(this.avTower);
    this.physicsWorld.syncBookshelfTransform(this.bookshelf);
    const detectedPlanes = xb.world?.planes?.get?.() ?? [];
    this.physicsWorld.syncDetectedPlanes(detectedPlanes, dt);
    this.physicsWorld.step(dt);
    this.physicsAudio.syncListener(xb.core.camera, dt);

    // 3c-2. Drive reactive 3D Studio Speaker woofer excursion & flanking LED VU-meter columns
    this.masterAudioBus.sampleAudioLevels(this.audioLevels, dt);
    this.avTower.updateAudioVisualizer(this.audioLevels);

    // 3d. Virtualize 3x3 scrollable Bookshelf slots & upper-left Memory Card Bay (culls off-screen items for locked 90Hz)
    this.bookshelf.syncVirtualCartridges(
      this.romCartridges,
      this.pcLinkCartridge,
      this.lockSuppressionApplied,
    );
    this.bookshelf.syncMemoryCards(
      this.memoryCards,
      this.lockSuppressionApplied,
    );

    // 4. Advance 1.5s hold/drop-to-delete countdown when an imported cartridge is over or dropped in the trash bin
    if (this.trashHoldCartridge) {
      const state = this.trashHoldCartridge.state;
      let stillInBin = state === 'held';
      if (state === 'dynamic') {
        this.deleteTrashZone.getWorldPosition(_trashWorldPos);
        this.trashHoldCartridge.getWorldPosition(_cartCheckPos);
        stillInBin =
          _cartCheckPos.distanceTo(_trashWorldPos) <= TRASH_ZONE_RADIUS + 0.04;
      }

      if (!stillInBin) {
        this.resetTrashHold();
      } else {
        this.trashHoldElapsed += dt;
        const progress = Math.min(
          1,
          this.trashHoldElapsed / DELETE_HOLD_SECONDS,
        );
        this.deleteTrashZone.setHoldState('holding', progress);
        if (this.trashHoldElapsed >= this.trashNextTickAt) {
          this.sound.playDeleteTick(progress);
          this.trashNextTickAt += 0.25;
        }
        if (this.trashHoldElapsed >= DELETE_HOLD_SECONDS) {
          void this.confirmDeleteCartridge(this.trashHoldCartridge);
        }
      }
    }

    // 5. Smooth recenter glide (3-station cockpit: Center Desk + Left A/V Tower + Right Bookshelf)
    if (this.recentering) {
      const alpha = 1 - Math.exp(-8.5 * dt);
      this.deskRoot.position.lerp(this.recenterTargetPos, alpha);
      this.deskRoot.quaternion.slerp(this.recenterTargetQuat, alpha);
      this.avTower.position.lerp(this.avTowerRecenterPos, alpha);
      this.avTower.quaternion.slerp(this.avTowerRecenterQuat, alpha);
      this.bookshelf.position.lerp(this.bookshelfRecenterPos, alpha);
      this.bookshelf.quaternion.slerp(this.bookshelfRecenterQuat, alpha);
      if (
        this.deskRoot.position.distanceTo(this.recenterTargetPos) < 0.002 &&
        this.deskRoot.quaternion.angleTo(this.recenterTargetQuat) < 0.004 &&
        this.avTower.position.distanceTo(this.avTowerRecenterPos) < 0.002 &&
        this.avTower.quaternion.angleTo(this.avTowerRecenterQuat) < 0.004 &&
        this.bookshelf.position.distanceTo(this.bookshelfRecenterPos) < 0.002 &&
        this.bookshelf.quaternion.angleTo(this.bookshelfRecenterQuat) < 0.004
      ) {
        this.deskRoot.position.copy(this.recenterTargetPos);
        this.deskRoot.quaternion.copy(this.recenterTargetQuat);
        this.avTower.position.copy(this.avTowerRecenterPos);
        this.avTower.quaternion.copy(this.avTowerRecenterQuat);
        this.bookshelf.position.copy(this.bookshelfRecenterPos);
        this.bookshelf.quaternion.copy(this.bookshelfRecenterQuat);
        this.recentering = false;
      }
    }
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    this.unsubscribeThemeChange?.();
    this.unsubscribeThemeChange = null;
    this.inputRouter.setPcLinkTelemetrySink(null);
    this.inputRouter.releaseAllKeys();
    this.pcLink.dispose();
    this.netplay.dispose();
    this.spatialAvatar.dispose();
    this.netplayCartridge.dispose();
    for (const p of this.controllerPlugs) p.dispose();
    for (const c of this.cartridges) c.dispose();
    for (const m of this.memoryCards) m.dispose();
    this.playLockSwitch.dispose();
    this.virtualHandPad.dispose();
    this.consoleDeck.dispose();
    this.avTower.dispose();
    this.bookshelf.dispose();
    this.physicsWorld.dispose();
    this.virtualScreen.dispose();
    this.envRig.dispose();
    disposeObject3DResources(this.deskRoot);
    void this.emulator.exit();
    this.physicsAudio.dispose();
    this.sound.dispose();
    this.masterAudioBus.dispose();
  }
}
