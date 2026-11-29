import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { PlayerPort, PortLedStatus } from '../input/InputTypes.ts';
import type { ExpansionLedState } from '../netplay/NetplayTypes.ts';
import { createContactShadowPlane } from '../textures/ContactShadowFactory.ts';
import {
  createBrushedMetalBumpTexture,
  createConsoleBadgeTexture,
  createConsoleLegendTexture,
  createMicroGrainBumpTexture,
  drawConsoleBadgePlate,
  drawConsoleLegendPlate,
} from '../textures/ProceduralTextures.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';
import type { ConsoleThemeSpec } from './ConsoleThemeManager.ts';
import {
  EjectPushButton,
  MicroActionButton,
  PowerRockerSwitch,
} from './PhysicalControls.ts';

const LED_PULSE_INTERVAL = 1 / 15;

export interface ConsoleDeckCallbacks {
  onPowerToggle: (on: boolean) => void;
  onEjectPress: () => void;
  onSaveStatePress: () => void;
  onLoadStatePress: () => void;
  onRemapPress: () => void;
  onControllerPortPoke: (port: PlayerPort) => void;
  onExpansionPortPoke: () => void;
}

/**
 * Interactive recessed front controller port (PORT 1 or PORT 2) with
 * procedural stencil label, glowing 4-state status LED, proximity ring,
 * and tap-to-open-remap-panel interaction when plugged in.
 */
class ControllerPortBay extends xb.Script {
  readonly port: PlayerPort;
  readonly plugAnchor = new THREE.Object3D();

  private readonly ledMat: THREE.MeshStandardMaterial;
  private readonly borderMat: THREE.MeshStandardMaterial;
  private readonly labelTex: THREE.CanvasTexture;
  private readonly onPoke: (port: PlayerPort) => void;

  private ledStatus: PortLedStatus = 'unassigned';
  private proximity = false;
  private elapsed = 0;
  private ledThrottleAccum = LED_PULSE_INTERVAL;

  constructor(port: PlayerPort, onPoke: (port: PlayerPort) => void) {
    super();
    this.port = port;
    this.onPoke = onPoke;
    this.name = `ControllerPort_${port}`;

    // Stencil label plate ("PORT 1" / "PORT 2")
    const canvas = document.createElement('canvas');
    canvas.width = 192;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 192, 64);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '900 32px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`PORT ${port}`, 96, 34);
    this.labelTex = new THREE.CanvasTexture(canvas);
    this.labelTex.colorSpace = THREE.SRGBColorSpace;
    this.labelTex.generateMipmaps = false;
    this.labelTex.minFilter = THREE.LinearFilter;
    this.labelTex.magFilter = THREE.LinearFilter;
    this.labelTex.needsUpdate = true;

    const housingMat = new THREE.MeshStandardMaterial({
      color: 0x0f131c,
      roughness: 0.52,
      metalness: 0.4,
    });
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.25,
      metalness: 0.88,
    });

    // Recessed socket housing
    const bezel = new THREE.Mesh(
      new THREE.BoxGeometry(0.042, 0.022, 0.01),
      housingMat,
    );
    this.add(bezel);

    // Metallic connector socket collar + dark pin well
    const socket = new THREE.Mesh(
      new THREE.BoxGeometry(0.028, 0.014, 0.008),
      rimMat,
    );
    socket.position.set(0, -0.001, 0.002);
    this.add(socket);

    const cavity = new THREE.Mesh(
      new THREE.BoxGeometry(0.022, 0.01, 0.004),
      new THREE.MeshBasicMaterial({ color: 0x04060a }),
    );
    cavity.position.set(0, -0.001, 0.0045);
    this.add(cavity);

    // Glowing proximity border underline
    this.borderMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      emissive: new THREE.Color(0x38bdf8),
      emissiveIntensity: 0.15,
      roughness: 0.25,
    });
    const border = new THREE.Mesh(
      new THREE.BoxGeometry(0.036, 0.0026, 0.004),
      this.borderMat,
    );
    border.position.set(0, -0.0095, 0.005);
    border.xb = { pointerEvents: 'none' };
    this.add(border);

    // Status LED right above the socket:
    // Green = Bluetooth, Cyan = Quest Touch, Purple = Virtual Hand Pad, Dim Red = Unassigned
    this.ledMat = new THREE.MeshStandardMaterial({
      color: 0x450a0a,
      emissive: new THREE.Color(0x7f1d1d),
      emissiveIntensity: 0.25,
      roughness: 0.2,
    });
    const led = new THREE.Mesh(
      new THREE.SphereGeometry(0.0036, 14, 10),
      this.ledMat,
    );
    led.position.set(0.014, 0.012, 0.004);
    led.xb = { pointerEvents: 'none' };
    this.add(led);

    // Crisp "PORT 1" / "PORT 2" stencil above socket
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(0.032, 0.0105),
      new THREE.MeshBasicMaterial({
        map: this.labelTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    label.position.set(-0.004, 0.012, 0.0055);
    label.xb = { pointerEvents: 'none' };
    this.add(label);

    // Plug seating anchor (protrudes cleanly out from front face along +Z)
    this.plugAnchor.position.set(0, -0.001, 0.025);
    this.add(this.plugAnchor);

    // Poke/click proxy to open Spatial Remapping Panel focused on this port
    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.044, 0.032, 0.022),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.set(0, 0.002, 0.006);
    this.add(hitProxy);
  }

  setLedStatus(status: PortLedStatus): void {
    this.ledStatus = status;
  }

  setProximity(active: boolean): void {
    this.proximity = active;
  }

  onObjectTouchStart(event: xb.ObjectTouchStartEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.onPoke(this.port);
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    if (event.source.type !== 'direct-touch') {
      this.onPoke(this.port);
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.elapsed += dt;
    this.ledThrottleAccum += dt;
    if (this.ledThrottleAccum < LED_PULSE_INTERVAL) return;
    this.ledThrottleAccum = 0;

    if (this.ledStatus === 'bluetooth') {
      this.ledMat.color.setHex(0x4ade80);
      this.ledMat.emissive.setHex(0x22c55e);
      this.ledMat.emissiveIntensity = 2.6;
    } else if (this.ledStatus === 'quest-touch') {
      this.ledMat.color.setHex(0x22d3ee);
      this.ledMat.emissive.setHex(0x06b6d4);
      this.ledMat.emissiveIntensity = 2.6;
    } else if (this.ledStatus === 'virtual-hand') {
      this.ledMat.color.setHex(0xc084fc);
      this.ledMat.emissive.setHex(0xa855f7);
      this.ledMat.emissiveIntensity = 2.6;
    } else if (this.ledStatus === 'remote-p2') {
      // Bright Blue LED when remote Netplay Couch Co-Op Peer drives PORT 2
      this.ledMat.color.setHex(0x60a5fa);
      this.ledMat.emissive.setHex(0x3b82f6);
      this.ledMat.emissiveIntensity = 3.1;
    } else {
      this.ledMat.color.setHex(0x450a0a);
      this.ledMat.emissive.setHex(0x991b1b);
      this.ledMat.emissiveIntensity = 0.22;
    }

    if (this.proximity) {
      const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * 12);
      this.borderMat.color.setHex(0x22d3ee);
      this.borderMat.emissive.setHex(0x34d399);
      this.borderMat.emissiveIntensity = 2.4 + pulse * 1.2;
    } else if (this.ledStatus !== 'unassigned') {
      const accent =
        this.ledStatus === 'bluetooth'
          ? 0x22c55e
          : this.ledStatus === 'quest-touch'
            ? 0x22d3ee
            : this.ledStatus === 'remote-p2'
              ? 0x3b82f6
              : 0xa855f7;
      this.borderMat.color.setHex(accent);
      this.borderMat.emissive.setHex(accent);
      this.borderMat.emissiveIntensity = this.ledStatus === 'remote-p2' ? 1.85 : 1.05;
    } else {
      this.borderMat.color.setHex(0x475569);
      this.borderMat.emissive.setHex(0x7f1d1d);
      this.borderMat.emissiveIntensity = 0.14;
    }
  }

  dispose(): void {
    this.labelTex.dispose();
  }
}

/**
 * Recessed Side Expansion / Link Port mounted on the right flank (+X) of the
 * Console Deck with a dual-color Status LED (Amber = Searching/Hosting,
 * Bright Blue = Peer Connected) and magnetic anchor for the NETPLAY LINK cartridge.
 */
class ExpansionLinkPortBay extends xb.Script {
  readonly cartridgeAnchor = new THREE.Object3D();

  private readonly ledMat: THREE.MeshStandardMaterial;
  private readonly borderMat: THREE.MeshStandardMaterial;
  private readonly labelTex: THREE.CanvasTexture;
  private readonly onPoke: () => void;

  private ledState: ExpansionLedState = 'off';
  private occupied = false;
  private proximity = false;
  private elapsed = 0;
  private ledThrottleAccum = LED_PULSE_INTERVAL;

  constructor(onPoke: () => void) {
    super();
    this.onPoke = onPoke;
    this.name = 'SideExpansionLinkPort';

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 64);
    ctx.fillStyle = '#5eead4';
    ctx.font = '900 30px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('LINK / EXP', 128, 34);
    this.labelTex = new THREE.CanvasTexture(canvas);
    this.labelTex.colorSpace = THREE.SRGBColorSpace;
    this.labelTex.generateMipmaps = false;
    this.labelTex.minFilter = THREE.LinearFilter;
    this.labelTex.magFilter = THREE.LinearFilter;
    this.labelTex.needsUpdate = true;

    const housingMat = new THREE.MeshStandardMaterial({
      color: 0x111622,
      roughness: 0.48,
      metalness: 0.42,
    });
    const collarMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.24,
      metalness: 0.88,
    });

    // Side port housing along +X edge (local +X faces outward)
    const bezel = new THREE.Mesh(
      new THREE.BoxGeometry(0.012, 0.032, 0.072),
      housingMat,
    );
    this.add(bezel);

    const collar = new THREE.Mesh(
      new THREE.BoxGeometry(0.008, 0.022, 0.056),
      collarMat,
    );
    collar.position.set(0.003, -0.001, 0);
    this.add(collar);

    const slotWell = new THREE.Mesh(
      new THREE.BoxGeometry(0.005, 0.015, 0.048),
      new THREE.MeshBasicMaterial({ color: 0x04060a }),
    );
    slotWell.position.set(0.0052, -0.001, 0);
    this.add(slotWell);

    // Proximity teal/blue edge bar under slot
    this.borderMat = new THREE.MeshStandardMaterial({
      color: 0x0f766e,
      emissive: new THREE.Color(0x14b8a6),
      emissiveIntensity: 0.3,
      roughness: 0.25,
    });
    const border = new THREE.Mesh(
      new THREE.BoxGeometry(0.004, 0.0032, 0.062),
      this.borderMat,
    );
    border.position.set(0.006, -0.013, 0);
    border.xb = { pointerEvents: 'none' };
    this.add(border);

    // Dual-color Expansion Status LED (Amber = Searching/Hosting, Bright Blue = Connected)
    this.ledMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
      roughness: 0.18,
    });
    const led = new THREE.Mesh(
      new THREE.SphereGeometry(0.0045, 14, 10),
      this.ledMat,
    );
    led.position.set(0.0065, 0.014, -0.022);
    led.xb = { pointerEvents: 'none' };
    this.add(led);

    // Stencil label on side face (+X)
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(0.044, 0.011),
      new THREE.MeshBasicMaterial({
        map: this.labelTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    label.rotation.y = Math.PI / 2;
    label.position.set(0.0068, 0.014, 0.008);
    label.xb = { pointerEvents: 'none' };
    this.add(label);

    // Magnetic seating anchor for NetplayCartridge (cartridge extends outward along +X)
    this.cartridgeAnchor.position.set(0.036, -0.011, 0);
    this.add(this.cartridgeAnchor);

    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.026, 0.04, 0.076),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.set(0.008, 0, 0);
    this.add(hitProxy);
  }

  setLedState(state: ExpansionLedState): void {
    this.ledState = state;
  }

  setOccupied(occupied: boolean): void {
    this.occupied = occupied;
  }

  setProximity(active: boolean): void {
    this.proximity = active;
  }

  onObjectTouchStart(event: xb.ObjectTouchStartEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.onPoke();
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    if (event.source.type !== 'direct-touch') {
      this.onPoke();
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.elapsed += dt;
    this.ledThrottleAccum += dt;
    if (this.ledThrottleAccum < LED_PULSE_INTERVAL) return;
    this.ledThrottleAccum = 0;

    if (this.ledState === 'connected') {
      // Bright Blue: Peer Connected
      this.ledMat.color.setHex(0x60a5fa);
      this.ledMat.emissive.setHex(0x3b82f6);
      this.ledMat.emissiveIntensity = 3.2;
    } else if (this.ledState === 'searching') {
      // Amber: Searching / Hosting
      const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * 7.5);
      this.ledMat.color.setHex(0xfbbf24);
      this.ledMat.emissive.setHex(0xf59e0b);
      this.ledMat.emissiveIntensity = 1.6 + pulse * 1.6;
    } else if (this.occupied) {
      // Ready teal when link cartridge inserted but no room opened yet
      this.ledMat.color.setHex(0x2dd4bf);
      this.ledMat.emissive.setHex(0x14b8a6);
      this.ledMat.emissiveIntensity = 1.4;
    } else {
      this.ledMat.color.setHex(0x334155);
      this.ledMat.emissive.setHex(0x000000);
      this.ledMat.emissiveIntensity = 0;
    }

    if (this.proximity && !this.occupied) {
      const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * 11);
      this.borderMat.color.setHex(0x2dd4bf);
      this.borderMat.emissive.setHex(0x14b8a6);
      this.borderMat.emissiveIntensity = 2.6 + pulse * 1.4;
    } else if (this.ledState === 'connected') {
      this.borderMat.color.setHex(0x60a5fa);
      this.borderMat.emissive.setHex(0x3b82f6);
      this.borderMat.emissiveIntensity = 2.0;
    } else if (this.ledState === 'searching') {
      this.borderMat.color.setHex(0xfbbf24);
      this.borderMat.emissive.setHex(0xf59e0b);
      this.borderMat.emissiveIntensity = 1.5;
    } else if (this.occupied) {
      this.borderMat.color.setHex(0x14b8a6);
      this.borderMat.emissive.setHex(0x0d9488);
      this.borderMat.emissiveIntensity = 1.1;
    } else {
      this.borderMat.color.setHex(0x0f766e);
      this.borderMat.emissive.setHex(0x14b8a6);
      this.borderMat.emissiveIntensity = 0.24;
    }
  }

  dispose(): void {
    this.labelTex.dispose();
  }
}

/**
 * Detailed retro-futuristic desktop console deck housing on the left/center
 * of the floating desk. Features:
 * - Top-loading Magnetic Cartridge Slot with glowing LED proximity border
 * - Recessed front-left PORT 1 & PORT 2 controller sockets with 4-state status LEDs
 * - Tactile REMAP / INPUTS button next to PORT 1
 * - Recessed front-right Memory Card Slot with slot-color LED & SAVE/LOAD buttons
 * - Physical Power Rocker Switch & spring-loaded Eject Push Button
 */
export class ConsoleDeck extends xb.Script {
  readonly powerSwitch: PowerRockerSwitch;
  readonly ejectButton: EjectPushButton;
  readonly saveButton: MicroActionButton;
  readonly loadButton: MicroActionButton;
  readonly remapButton: MicroActionButton;

  readonly port1Bay: ControllerPortBay;
  readonly port2Bay: ControllerPortBay;
  readonly expansionPortBay: ExpansionLinkPortBay;

  /** Anchor point in local ConsoleDeck space where a seated cartridge sits. */
  readonly slotAnchor = new THREE.Object3D();

  /** Anchor point on front face where a seated Memory Card locks horizontally. */
  readonly memoryCardSlotAnchor = new THREE.Object3D();

  private readonly slotLedMat: THREE.MeshStandardMaterial;
  private readonly memCardLedMat: THREE.MeshStandardMaterial;
  private readonly memCardBorderMat: THREE.MeshStandardMaterial;
  private readonly dustFlap: THREE.Mesh;
  private readonly dustFlapMat: THREE.MeshStandardMaterial;
  private readonly legendTex: THREE.CanvasTexture;
  private readonly legendCanvas: HTMLCanvasElement;
  private readonly badgeTex: THREE.CanvasTexture;
  private readonly badgeCanvas: HTMLCanvasElement;
  private readonly grainTex: THREE.CanvasTexture;
  private readonly brushedMetalTex: THREE.CanvasTexture;

  // Dynamic modular theme PBR materials & iconic hardware overlay groups
  private readonly shellMat: THREE.MeshPhysicalMaterial;
  private readonly cowlMat: THREE.MeshStandardMaterial;
  private readonly frontPlateMat: THREE.MeshStandardMaterial;
  private readonly trimAccentMat: THREE.MeshStandardMaterial;
  private readonly pcbTraceMat: THREE.MeshStandardMaterial;
  private readonly internalPcbGroup = new THREE.Group();
  private readonly stealthGoldRingGroup = new THREE.Group();
  private readonly dmgGrilleGroup = new THREE.Group();
  private readonly themeStripLedMat: THREE.MeshStandardMaterial;

  private slotHighlightProximity = false;
  private slotOccupied = false;
  private slotAccentHex = 0x22d3ee;

  private memCardProximity = false;
  private activeMemoryCardColor: number | null = null;
  private memLedBlinkTimer = 0;
  private memLedBlinkColor = 0x4ade80;

  private powerOn = false;
  private dustFlapAngle = 0;
  private elapsed = 0;
  private idleSlotAccentHex = 0x38bdf8;

  constructor(callbacks: ConsoleDeckCallbacks) {
    super();
    this.name = 'ConsoleDeck';

    this.grainTex = createMicroGrainBumpTexture();
    this.brushedMetalTex = createBrushedMetalBumpTexture();
    const legendAsset = createConsoleLegendTexture();
    this.legendTex = legendAsset.texture;
    this.legendCanvas = legendAsset.canvas;
    const badgeAsset = createConsoleBadgeTexture();
    this.badgeTex = badgeAsset.texture;
    this.badgeCanvas = badgeAsset.canvas;

    // Primary shell material (supports both opaque matte/brushed & Atomic translucent polycarbonate)
    this.shellMat = new THREE.MeshPhysicalMaterial({
      color: 0xc9c6bf,
      roughness: 0.44,
      metalness: 0.05,
      clearcoat: 0.12,
      clearcoatRoughness: 0.45,
      bumpMap: this.grainTex,
      bumpScale: 0.00055,
      transparent: false,
      opacity: 1.0,
    });
    this.cowlMat = new THREE.MeshStandardMaterial({
      color: 0x8e8d96,
      roughness: 0.48,
      metalness: 0.08,
      bumpMap: this.grainTex,
      bumpScale: 0.00045,
    });
    this.frontPlateMat = new THREE.MeshStandardMaterial({
      color: 0x5c5b66,
      roughness: 0.52,
      metalness: 0.1,
    });
    this.trimAccentMat = new THREE.MeshStandardMaterial({
      color: 0x7c3aed,
      roughness: 0.32,
      metalness: 0.45,
    });
    this.themeStripLedMat = new THREE.MeshStandardMaterial({
      color: 0x8b5cf6,
      emissive: new THREE.Color(0x8b5cf6),
      emissiveIntensity: 0.9,
      roughness: 0.2,
    });
    this.pcbTraceMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: new THREE.Color(0x06b6d4),
      emissiveIntensity: 1.5,
      roughness: 0.2,
    });

    const darkTrimMat = this.frontPlateMat;
    const brushedAluMat = this.trimAccentMat;
    const chassisMat = this.shellMat;
    const goldPinMat = new THREE.MeshStandardMaterial({
      color: 0xeab308,
      roughness: 0.25,
      metalness: 0.92,
    });

    // 0. Soft pre-rendered contact shadow plane directly underneath the Console Deck
    const deckContactShadow = createContactShadowPlane(0.47, 0.315, 0.62, 'rect');
    deckContactShadow.position.set(0, 0.0008, 0);
    this.add(deckContactShadow);

    // 1. Primary lower console plinth (grounded at y = 0)
    const lowerBase = new THREE.Mesh(
      new THREE.BoxGeometry(0.41, 0.036, 0.26),
      darkTrimMat,
    );
    lowerBase.position.set(0, 0.022, 0);
    this.add(lowerBase);

    // 2. Rubber isolation feet
    const footGeo = new THREE.CylinderGeometry(0.012, 0.014, 0.005, 12);
    const footMat = new THREE.MeshStandardMaterial({
      color: 0x0b0d12,
      roughness: 0.9,
      metalness: 0.05,
    });
    for (const [fx, fz] of [
      [-0.18, -0.105],
      [0.18, -0.105],
      [-0.18, 0.105],
      [0.18, 0.105],
    ] as Array<[number, number]>) {
      const foot = new THREE.Mesh(footGeo, footMat);
      foot.position.set(fx, 0.0025, fz);
      this.add(foot);
    }

    // 3. Multi-Layered Beveled Molded Deck Cowl (ExtrudeGeometry with smooth bevels)
    const createBeveledSlab = (
      w: number,
      d: number,
      h: number,
      bevel = 0.004,
    ): THREE.ExtrudeGeometry => {
      const hw = w / 2 - bevel;
      const hd = d / 2 - bevel;
      const shape = new THREE.Shape();
      shape.moveTo(-hw, -hd);
      shape.lineTo(hw, -hd);
      shape.lineTo(hw, hd);
      shape.lineTo(-hw, hd);
      shape.closePath();
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: Math.max(0.004, h - bevel * 2),
        bevelEnabled: true,
        bevelThickness: bevel,
        bevelSize: bevel,
        bevelSegments: 2,
      });
      geo.rotateX(-Math.PI / 2);
      geo.center();
      return geo;
    };

    const upperRear = new THREE.Mesh(
      createBeveledSlab(0.402, 0.116, 0.032, 0.004),
      chassisMat,
    );
    upperRear.position.set(0, 0.053, -0.068);
    upperRear.renderOrder = 2;
    this.add(upperRear);

    const upperFront = new THREE.Mesh(
      createBeveledSlab(0.402, 0.14, 0.02, 0.0035),
      chassisMat,
    );
    upperFront.position.set(0, 0.047, 0.058);
    upperFront.renderOrder = 2;
    this.add(upperFront);

    // Secondary raised inner architectural bezel surrounding the cartridge bay
    const centerCowl = new THREE.Mesh(
      createBeveledSlab(0.245, 0.096, 0.008, 0.002),
      this.cowlMat,
    );
    centerCowl.position.set(-0.02, 0.066, -0.058);
    this.add(centerCowl);

    // Metallic divider accent strip + glowing LED pipe across deck waist
    const dividerStrip = new THREE.Mesh(
      new THREE.BoxGeometry(0.404, 0.005, 0.008),
      brushedAluMat,
    );
    dividerStrip.position.set(0, 0.061, -0.009);
    this.add(dividerStrip);

    const accentLedBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.388, 0.0028, 0.0035),
      this.themeStripLedMat,
    );
    accentLedBar.position.set(0, 0.057, 0.127);
    accentLedBar.xb = { pointerEvents: 'none' };
    this.add(accentLedBar);

    // Metallic brand badge plate mounted on top-right rear shoulder
    const badgeFrame = new THREE.Mesh(
      new THREE.BoxGeometry(0.098, 0.004, 0.026),
      brushedAluMat,
    );
    badgeFrame.position.set(0.14, 0.068, -0.088);
    this.add(badgeFrame);

    const badgePlate = new THREE.Mesh(
      new THREE.PlaneGeometry(0.092, 0.021),
      new THREE.MeshBasicMaterial({
        map: this.badgeTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    );
    badgePlate.rotation.x = -Math.PI / 2;
    badgePlate.position.set(0.14, 0.0704, -0.088);
    badgePlate.xb = { pointerEvents: 'none' };
    this.add(badgePlate);

    // Recessed top rear ventilation grille louvers (left & right of cartridge cowl)
    const topVentGeo = new THREE.BoxGeometry(0.044, 0.003, 0.0045);
    const ventRecessMat = new THREE.MeshStandardMaterial({
      color: 0x0b0e14,
      roughness: 0.72,
      metalness: 0.2,
    });
    for (let i = 0; i < 5; i++) {
      const vz = -0.102 + i * 0.011;
      const vTopL = new THREE.Mesh(topVentGeo, ventRecessMat);
      vTopL.position.set(-0.168, 0.0685, vz);
      this.add(vTopL);
      if (i >= 2) {
        const vTopR = new THREE.Mesh(topVentGeo, ventRecessMat);
        vTopR.position.set(0.144, 0.0685, vz + 0.026);
        this.add(vTopR);
      }
    }

    // Side cooling louver fins (leave right front flank clear for Side Expansion / Link Port)
    const ventGeo = new THREE.BoxGeometry(0.006, 0.018, 0.014);
    for (let i = 0; i < 6; i++) {
      const z = -0.09 + i * 0.024;
      const vL = new THREE.Mesh(ventGeo, darkTrimMat);
      vL.position.set(-0.203, 0.048, z);
      this.add(vL);
      if (i < 3) {
        const vR = new THREE.Mesh(ventGeo, darkTrimMat);
        vR.position.set(0.203, 0.048, z);
        this.add(vR);
      }
    }

    // 3a-i. Internal Glowing PCB + Copper Coils (revealed under translucent Atomic Cyberpunk shell)
    this.buildInternalPcbAssembly();
    this.internalPcbGroup.visible = false;
    this.add(this.internalPcbGroup);

    // 3a-ii. Signature 16-Bit Stealth Gold Circular Ring around the cartridge slot
    this.buildStealthGoldRing();
    this.stealthGoldRingGroup.visible = false;
    this.add(this.stealthGoldRingGroup);

    // 3a-iii. Signature Handheld DMG Dot-Matrix Status Grille overlay
    this.buildDmgDotMatrixGrille();
    this.dmgGrilleGroup.visible = false;
    this.add(this.dmgGrilleGroup);

    // 3b. Recessed Side Expansion / Link Port on the right edge of the Console Deck
    this.expansionPortBay = new ExpansionLinkPortBay(
      callbacks.onExpansionPortPoke,
    );
    this.expansionPortBay.position.set(0.206, 0.025, 0.032);
    this.add(this.expansionPortBay);

    // 4. Front-Left Diegetic Controller Ports (PORT 1 & PORT 2) + REMAP / INPUTS button
    const frontZ = 0.131;
    const frontY = 0.021;

    this.port1Bay = new ControllerPortBay(1, callbacks.onControllerPortPoke);
    this.port1Bay.position.set(-0.165, frontY, frontZ);
    this.add(this.port1Bay);

    this.port2Bay = new ControllerPortBay(2, callbacks.onControllerPortPoke);
    this.port2Bay.position.set(-0.112, frontY, frontZ);
    this.add(this.port2Bay);

    this.remapButton = new MicroActionButton(
      'REMAP',
      0xa855f7,
      '#c084fc',
      callbacks.onRemapPress,
    );
    this.remapButton.position.set(-0.052, frontY, frontZ + 0.001);
    this.add(this.remapButton);

    // 5. Recessed Front-Right Memory Card Slot + LED Indicator + SAVE / LOAD buttons
    const memSlotX = 0.024;

    const memHousing = new THREE.Mesh(
      new THREE.BoxGeometry(0.064, 0.022, 0.01),
      darkTrimMat,
    );
    memHousing.position.set(memSlotX, frontY, frontZ - 0.002);
    this.add(memHousing);

    const memOpening = new THREE.Mesh(
      new THREE.BoxGeometry(0.049, 0.012, 0.006),
      new THREE.MeshBasicMaterial({ color: 0x05070c }),
    );
    memOpening.position.set(memSlotX, frontY, frontZ + 0.001);
    this.add(memOpening);

    this.memCardBorderMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      emissive: new THREE.Color(0x38bdf8),
      emissiveIntensity: 0.18,
      roughness: 0.25,
    });
    const memBorder = new THREE.Mesh(
      new THREE.BoxGeometry(0.056, 0.0032, 0.005),
      this.memCardBorderMat,
    );
    memBorder.position.set(memSlotX, frontY - 0.008, frontZ + 0.002);
    memBorder.xb = { pointerEvents: 'none' };
    this.add(memBorder);

    // Small Memory Card LED directly above the slot
    this.memCardLedMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
      roughness: 0.2,
    });
    const memLed = new THREE.Mesh(
      new THREE.SphereGeometry(0.0042, 14, 10),
      this.memCardLedMat,
    );
    memLed.position.set(memSlotX, frontY + 0.012, frontZ + 0.002);
    memLed.xb = { pointerEvents: 'none' };
    this.add(memLed);

    // Anchor where a snapped Memory Card seats halfway into the front console bay
    this.memoryCardSlotAnchor.position.set(
      memSlotX,
      frontY - 0.0042,
      frontZ + 0.016,
    );
    this.add(this.memoryCardSlotAnchor);

    // Instant SAVE & LOAD tactile micro-buttons right beside the Memory Card slot
    this.saveButton = new MicroActionButton(
      'SAVE',
      0x10b981,
      '#34d399',
      callbacks.onSaveStatePress,
    );
    this.saveButton.position.set(0.098, frontY + 0.001, frontZ + 0.001);
    this.add(this.saveButton);

    this.loadButton = new MicroActionButton(
      'LOAD',
      0x38bdf8,
      '#38bdf8',
      callbacks.onLoadStatePress,
    );
    this.loadButton.position.set(0.144, frontY + 0.001, frontZ + 0.001);
    this.add(this.loadButton);

    // Silk-screened top control faceplate decal
    const legendPlate = new THREE.Mesh(
      new THREE.PlaneGeometry(0.39, 0.235),
      new THREE.MeshBasicMaterial({
        map: this.legendTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    legendPlate.rotation.x = -Math.PI / 2;
    legendPlate.position.set(0, 0.0568, 0.008);
    legendPlate.xb = { pointerEvents: 'none' };
    this.add(legendPlate);

    // 6. Recessed Top-Loading Magnetic Cartridge Slot
    const slotX = -0.02;
    const slotZ = -0.058;
    const slotY = 0.0685;

    const slotWell = new THREE.Mesh(
      new THREE.BoxGeometry(0.164, 0.012, 0.052),
      darkTrimMat,
    );
    slotWell.position.set(slotX, slotY - 0.002, slotZ);
    this.add(slotWell);

    const slotPocket = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.006, 0.032),
      new THREE.MeshBasicMaterial({ color: 0x05070c }),
    );
    slotPocket.position.set(slotX, slotY + 0.003, slotZ);
    this.add(slotPocket);

    const pinStrip = new THREE.Mesh(
      new THREE.BoxGeometry(0.118, 0.004, 0.006),
      goldPinMat,
    );
    pinStrip.position.set(slotX, slotY + 0.0045, slotZ);
    this.add(pinStrip);

    this.dustFlapMat = new THREE.MeshStandardMaterial({
      color: 0x3b3a44,
      roughness: 0.45,
      metalness: 0.25,
    });
    this.dustFlap = new THREE.Mesh(
      new THREE.BoxGeometry(0.136, 0.0025, 0.026),
      this.dustFlapMat,
    );
    this.dustFlap.position.set(slotX, slotY + 0.0055, slotZ);
    this.add(this.dustFlap);

    this.slotLedMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: new THREE.Color(0x22d3ee),
      emissiveIntensity: 0.35,
      roughness: 0.2,
    });
    const ledFront = new THREE.Mesh(
      new THREE.BoxGeometry(0.152, 0.0035, 0.0045),
      this.slotLedMat,
    );
    ledFront.position.set(slotX, slotY + 0.0052, slotZ + 0.02);
    const ledBack = ledFront.clone();
    ledBack.position.set(slotX, slotY + 0.0052, slotZ - 0.02);

    const ledLeft = new THREE.Mesh(
      new THREE.BoxGeometry(0.0045, 0.0035, 0.044),
      this.slotLedMat,
    );
    ledLeft.position.set(slotX - 0.074, slotY + 0.0052, slotZ);
    const ledRight = ledLeft.clone();
    ledRight.position.set(slotX + 0.074, slotY + 0.0052, slotZ);

    [ledFront, ledBack, ledLeft, ledRight].forEach((bar) => {
      bar.xb = { pointerEvents: 'none' };
      this.add(bar);
    });

    this.slotAnchor.position.set(slotX, slotY + 0.006, slotZ);
    this.add(this.slotAnchor);

    // 7. Clean, Gameplay-Focused Physical Deck Controls (Power Rocker + Eject Button)
    // Screen/CRT & Environment calibration controls now live on the standalone Left A/V Tower
    const controlY = 0.056;
    const controlZ = 0.054;

    this.powerSwitch = new PowerRockerSwitch(callbacks.onPowerToggle);
    this.powerSwitch.position.set(-0.088, controlY, controlZ + 0.002);
    this.add(this.powerSwitch);

    this.ejectButton = new EjectPushButton(callbacks.onEjectPress);
    this.ejectButton.position.set(0.088, controlY, controlZ - 0.004);
    this.add(this.ejectButton);
  }

  private buildInternalPcbAssembly(): void {
    const pcbBoardMat = new THREE.MeshStandardMaterial({
      color: 0x0b2520,
      roughness: 0.42,
      metalness: 0.28,
    });
    const siliconMat = new THREE.MeshStandardMaterial({
      color: 0x0b0f19,
      roughness: 0.35,
      metalness: 0.55,
    });
    const copperMat = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      roughness: 0.24,
      metalness: 0.94,
    });

    // Main green-teal internal motherboard nestled inside the shell
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(0.35, 0.005, 0.21),
      pcbBoardMat,
    );
    board.position.set(0, 0.036, -0.005);
    this.internalPcbGroup.add(board);

    // Central RISC/16-bit CPU die + SRAM chips
    const cpu = new THREE.Mesh(
      new THREE.BoxGeometry(0.052, 0.007, 0.052),
      siliconMat,
    );
    cpu.position.set(-0.085, 0.042, 0.02);
    this.internalPcbGroup.add(cpu);

    const dsp = new THREE.Mesh(
      new THREE.BoxGeometry(0.036, 0.006, 0.026),
      siliconMat,
    );
    dsp.position.set(0.095, 0.041, 0.035);
    this.internalPcbGroup.add(dsp);

    // Copper toroidal inductor coils & cylindrical capacitors
    const coilGeo = new THREE.TorusGeometry(0.011, 0.0038, 10, 18);
    for (const [cx, cz] of [
      [-0.145, -0.055],
      [-0.145, -0.022],
      [0.135, -0.048],
    ] as Array<[number, number]>) {
      const coil = new THREE.Mesh(coilGeo, copperMat);
      coil.rotation.x = Math.PI / 2;
      coil.position.set(cx, 0.043, cz);
      this.internalPcbGroup.add(coil);
    }

    // Glowing neon PCB bus traces
    const traceSpecs: Array<[number, number, number, number]> = [
      [-0.085, 0.062, 0.14, 0.003],
      [0.01, 0.022, 0.18, 0.003],
      [0.08, -0.018, 0.12, 0.003],
      [-0.12, 0.002, 0.003, 0.11],
      [0.045, 0.01, 0.003, 0.12],
      [0.125, 0.008, 0.003, 0.09],
    ];
    for (const [tx, tz, tw, td] of traceSpecs) {
      const trace = new THREE.Mesh(
        new THREE.BoxGeometry(tw, 0.002, td),
        this.pcbTraceMat,
      );
      trace.position.set(tx, 0.04, tz);
      trace.xb = { pointerEvents: 'none' };
      this.internalPcbGroup.add(trace);
    }
  }

  private buildStealthGoldRing(): void {
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd4af37,
      emissive: new THREE.Color(0x854d0e),
      emissiveIntensity: 0.25,
      roughness: 0.18,
      metalness: 0.96,
    });
    // Signature Mega Drive circular gold halo surrounding the top cartridge bay
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.098, 0.0038, 10, 48),
      goldMat,
    );
    ring.rotation.x = Math.PI / 2;
    ring.scale.set(1.06, 0.62, 1);
    ring.position.set(-0.02, 0.0712, -0.058);
    ring.xb = { pointerEvents: 'none' };
    this.stealthGoldRingGroup.add(ring);
  }

  private buildDmgDotMatrixGrille(): void {
    const slotMat = new THREE.MeshStandardMaterial({
      color: 0x3b3f37,
      roughness: 0.72,
      metalness: 0.1,
    });
    const accentMagentaMat = new THREE.MeshStandardMaterial({
      color: 0x9d174d,
      roughness: 0.4,
      metalness: 0.12,
    });
    // Iconic diagonal dot-matrix speaker louvers on the front-right shoulder
    const louverGeo = new THREE.BoxGeometry(0.0035, 0.0022, 0.036);
    for (let i = 0; i < 6; i++) {
      const louver = new THREE.Mesh(louverGeo, slotMat);
      louver.position.set(0.132 + i * 0.009, 0.058, 0.068);
      louver.rotation.y = -0.45;
      louver.xb = { pointerEvents: 'none' };
      this.dmgGrilleGroup.add(louver);
    }
    // Dual retro magenta + navy accent bars across upper bezel
    const bar1 = new THREE.Mesh(
      new THREE.BoxGeometry(0.36, 0.0022, 0.0035),
      accentMagentaMat,
    );
    bar1.position.set(0, 0.0695, -0.118);
    bar1.xb = { pointerEvents: 'none' };
    this.dmgGrilleGroup.add(bar1);
  }

  /**
   * Instantaneously morphs the Console Deck's 3D PBR materials, bump textures,
   * legend plate, metallic badge, button colors, and iconic hardware overlays
   * to the selected modular theme.
   */
  applyTheme(theme: ConsoleThemeSpec): void {
    const bump = theme.useBrushedMetalBump
      ? this.brushedMetalTex
      : this.grainTex;

    this.shellMat.color.setHex(theme.shellColor);
    this.shellMat.roughness = theme.shellRoughness;
    this.shellMat.metalness = theme.shellMetalness;
    this.shellMat.clearcoat = theme.shellClearcoat;
    this.shellMat.clearcoatRoughness = theme.shellClearcoatRoughness;
    this.shellMat.bumpMap = bump;
    this.shellMat.bumpScale = theme.bumpScale;
    this.shellMat.transparent = theme.shellTranslucent;
    this.shellMat.opacity = theme.shellOpacity;
    this.shellMat.depthWrite = !theme.shellTranslucent;
    this.shellMat.needsUpdate = true;

    this.cowlMat.color.setHex(theme.cowlColor);
    this.cowlMat.roughness = theme.cowlRoughness;
    this.cowlMat.metalness = theme.cowlMetalness;
    this.cowlMat.bumpMap = bump;
    this.cowlMat.bumpScale = theme.bumpScale * 0.85;
    this.cowlMat.transparent = theme.shellTranslucent;
    this.cowlMat.opacity = theme.shellTranslucent ? 0.65 : 1.0;
    this.cowlMat.needsUpdate = true;

    this.frontPlateMat.color.setHex(theme.frontPlateColor);
    this.frontPlateMat.roughness = theme.frontPlateRoughness;
    this.frontPlateMat.metalness = theme.frontPlateMetalness;

    this.dustFlapMat.color.setHex(theme.flapColor);

    this.trimAccentMat.color.setHex(theme.trimColor);
    this.trimAccentMat.metalness = theme.trimMetalness;
    this.trimAccentMat.roughness = theme.trimRoughness;

    this.themeStripLedMat.color.setHex(theme.accentLedColor);
    this.themeStripLedMat.emissive.setHex(theme.accentLedColor);
    this.themeStripLedMat.emissiveIntensity = theme.shellTranslucent ? 2.2 : 1.05;
    this.idleSlotAccentHex = theme.accentLedColor;

    this.pcbTraceMat.color.setHex(theme.pcbTraceGlowColor);
    this.pcbTraceMat.emissive.setHex(theme.pcbTraceGlowColor);

    this.internalPcbGroup.visible = theme.showInternalPcb;
    this.stealthGoldRingGroup.visible = theme.showStealthGoldRing;
    this.dmgGrilleGroup.visible = theme.showDmgDotGrille;

    this.powerSwitch.applyThemeColors({
      onColor: theme.powerOnColor,
      offColor: theme.powerOffColor,
      ledOnColor: theme.powerLedOnColor,
      ledOnEmissive: theme.powerLedOnEmissive,
    });
    this.ejectButton.applyThemeColors(
      theme.ejectCapColor,
      theme.ejectCapEmissive,
    );

    drawConsoleLegendPlate(this.legendCanvas, theme);
    this.legendTex.needsUpdate = true;
    drawConsoleBadgePlate(this.badgeCanvas, theme);
    this.badgeTex.needsUpdate = true;
  }

  getSlotWorldPosition(target: THREE.Vector3): THREE.Vector3 {
    return this.slotAnchor.getWorldPosition(target);
  }

  getMemoryCardSlotWorldPosition(target: THREE.Vector3): THREE.Vector3 {
    return this.memoryCardSlotAnchor.getWorldPosition(target);
  }

  getControllerPortAnchor(port: PlayerPort): THREE.Object3D {
    return port === 1 ? this.port1Bay.plugAnchor : this.port2Bay.plugAnchor;
  }

  getControllerPortWorldPosition(
    port: PlayerPort,
    target: THREE.Vector3,
  ): THREE.Vector3 {
    return this.getControllerPortAnchor(port).getWorldPosition(target);
  }

  setControllerPortLed(port: PlayerPort, status: PortLedStatus): void {
    if (port === 1) this.port1Bay.setLedStatus(status);
    else this.port2Bay.setLedStatus(status);
  }

  setControllerPortProximity(port: PlayerPort, active: boolean): void {
    if (port === 1) this.port1Bay.setProximity(active);
    else this.port2Bay.setProximity(active);
  }

  getExpansionPortAnchor(): THREE.Object3D {
    return this.expansionPortBay.cartridgeAnchor;
  }

  getExpansionPortWorldPosition(target: THREE.Vector3): THREE.Vector3 {
    return this.expansionPortBay.cartridgeAnchor.getWorldPosition(target);
  }

  setExpansionPortProximity(active: boolean): void {
    this.expansionPortBay.setProximity(active);
  }

  setExpansionPortOccupied(occupied: boolean): void {
    this.expansionPortBay.setOccupied(occupied);
  }

  setExpansionPortLed(state: ExpansionLedState): void {
    this.expansionPortBay.setLedState(state);
  }

  setPowerVisual(on: boolean): void {
    this.powerOn = on;
    this.powerSwitch.setPowerState(on);
  }

  setSlotProximityHighlight(active: boolean): void {
    this.slotHighlightProximity = active;
  }

  setSlotOccupied(occupied: boolean, accentHex?: number): void {
    this.slotOccupied = occupied;
    if (accentHex !== undefined) {
      this.slotAccentHex = accentHex;
    }
  }

  setMemoryCardProximity(active: boolean): void {
    this.memCardProximity = active;
  }

  setActiveMemoryCardColor(colorHex: number | null): void {
    this.activeMemoryCardColor = colorHex;
  }

  blinkMemoryCardLed(colorHex = 0x4ade80): void {
    this.memLedBlinkColor = colorHex;
    this.memLedBlinkTimer = 0.65;
  }

  private ledThrottleAccum = LED_PULSE_INTERVAL;

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.elapsed += dt;

    // Keep physical cartridge dust-flap motion silky smooth at native XR rate
    const targetFlap =
      this.slotOccupied || this.slotHighlightProximity ? -1.15 : 0;
    if (Math.abs(this.dustFlapAngle - targetFlap) > 0.0005) {
      this.dustFlapAngle = THREE.MathUtils.damp(
        this.dustFlapAngle,
        targetFlap,
        14,
        dt,
      );
      this.dustFlap.rotation.x = this.dustFlapAngle;
      this.dustFlap.position.y = 0.074 - Math.abs(this.dustFlapAngle) * 0.005;
    }

    // Throttle non-critical slot & memory-card LED pulsing to 15Hz
    this.ledThrottleAccum += dt;
    if (this.ledThrottleAccum < LED_PULSE_INTERVAL) return;
    const stepDt = this.ledThrottleAccum;
    this.ledThrottleAccum = 0;

    // Cartridge slot LED border
    if (this.slotHighlightProximity && !this.slotOccupied) {
      const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * 10);
      this.slotLedMat.color.setHex(pulse > 0.5 ? 0x22d3ee : 0x34d399);
      this.slotLedMat.emissive.setHex(pulse > 0.5 ? 0x06b6d4 : 0x10b981);
      this.slotLedMat.emissiveIntensity = 2.6 + pulse * 1.4;
    } else if (this.slotOccupied) {
      this.slotLedMat.color.setHex(this.powerOn ? this.slotAccentHex : 0x4ade80);
      this.slotLedMat.emissive.setHex(
        this.powerOn ? this.slotAccentHex : 0x22c55e,
      );
      this.slotLedMat.emissiveIntensity = this.powerOn ? 1.8 : 0.75;
    } else {
      this.slotLedMat.color.setHex(this.idleSlotAccentHex);
      this.slotLedMat.emissive.setHex(this.idleSlotAccentHex);
      this.slotLedMat.emissiveIntensity = this.powerOn ? 0.65 : 0.2;
    }

    // Memory card slot LED & proximity border (dynamically matches any inserted card's colorHex)
    if (this.memLedBlinkTimer > 0) {
      this.memLedBlinkTimer = Math.max(0, this.memLedBlinkTimer - stepDt);
      const blinkOn = Math.floor(this.memLedBlinkTimer * 16) % 2 === 0;
      this.memCardLedMat.color.setHex(
        blinkOn ? this.memLedBlinkColor : 0xffffff,
      );
      this.memCardLedMat.emissive.setHex(this.memLedBlinkColor);
      this.memCardLedMat.emissiveIntensity = blinkOn ? 3.2 : 0.4;
    } else if (this.activeMemoryCardColor !== null) {
      this.memCardLedMat.color.setHex(this.activeMemoryCardColor);
      this.memCardLedMat.emissive.setHex(this.activeMemoryCardColor);
      this.memCardLedMat.emissiveIntensity = 2.2;
    } else {
      this.memCardLedMat.color.setHex(0x334155);
      this.memCardLedMat.emissive.setHex(0x000000);
      this.memCardLedMat.emissiveIntensity = 0;
    }

    if (this.memCardProximity && this.activeMemoryCardColor === null) {
      const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * 11);
      this.memCardBorderMat.color.setHex(0x22d3ee);
      this.memCardBorderMat.emissive.setHex(0x06b6d4);
      this.memCardBorderMat.emissiveIntensity = 2.4 + pulse * 1.2;
    } else if (this.activeMemoryCardColor !== null) {
      this.memCardBorderMat.color.setHex(this.activeMemoryCardColor);
      this.memCardBorderMat.emissive.setHex(this.activeMemoryCardColor);
      this.memCardBorderMat.emissiveIntensity = 1.1;
    } else {
      this.memCardBorderMat.color.setHex(0x64748b);
      this.memCardBorderMat.emissive.setHex(0x38bdf8);
      this.memCardBorderMat.emissiveIntensity = 0.16;
    }
  }

  dispose(): void {
    this.legendTex.dispose();
    this.badgeTex.dispose();
    this.grainTex.dispose();
    this.brushedMetalTex.dispose();
    this.port1Bay.dispose();
    this.port2Bay.dispose();
    this.expansionPortBay.dispose();
    this.remapButton.dispose();
    this.saveButton.dispose();
    this.loadButton.dispose();
    disposeObject3DResources(this);
  }
}
