import * as THREE from 'three';
import * as xb from 'xrblocks';
import { DeleteRomTrashZone } from '../hardware/DeleteRomTrashZone.ts';
import type { MemoryCard } from '../hardware/MemoryCard.ts';
import { SdRomLoaderDock } from '../hardware/SdRomLoaderDock.ts';
import type { LocalBoxColliderSpec } from '../physics/CartridgePhysicsWorld.ts';
import { createContactShadowPlane } from '../textures/ContactShadowFactory.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';
import type { Cartridge } from './Cartridge.ts';

export const BOOKSHELF_COLS = 3;
export const BOOKSHELF_VISIBLE_ROWS = 3;
export const BOOKSHELF_DEFAULT_POS = new THREE.Vector3(0.65, 0.72, -0.5);
export const BOOKSHELF_DEFAULT_YAW = -THREE.MathUtils.degToRad(25);

// Core architectural dimensions (meters)
const BAY_INNER_W = 0.414;
const COL_SPACING = 0.132;
const ROW_SPACING = 0.118;
const SHELF_DEPTH = 0.148;
const LEFT_PILLAR_W = 0.028;
const RIGHT_PILLAR_W = 0.068;
const TOTAL_FRAME_W = LEFT_PILLAR_W + BAY_INNER_W + RIGHT_PILLAR_W; // ~0.51m
const BAY_CENTER_X = (LEFT_PILLAR_W - RIGHT_PILLAR_W) * 0.5; // -0.020m
const RIGHT_PILLAR_X = BAY_CENTER_X + BAY_INNER_W * 0.5 + RIGHT_PILLAR_W * 0.5;
const LEFT_PILLAR_X = BAY_CENTER_X - BAY_INNER_W * 0.5 - LEFT_PILLAR_W * 0.5;

const BOTTOM_SHELF_Y = 0.042;
const MID_SHELF_Y = BOTTOM_SHELF_Y + ROW_SPACING; // 0.160
const TOP_MAIN_SHELF_Y = BOTTOM_SHELF_Y + ROW_SPACING * 2; // 0.278
const UTILITY_DIVIDER_Y = 0.398;
const UTILITY_SHELF_Y = 0.412;
const CROWN_Y = 0.532;
const HANDLE_Y = 0.568;

const _tmpVec = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _shelfTiltQuat = new THREE.Quaternion().setFromEuler(
  new THREE.Euler(-0.15, 0, 0),
);
const _netplayTiltQuat = new THREE.Quaternion().setFromEuler(
  new THREE.Euler(0.32, 0, 0),
);
// Memory Cards sit tilted upright & angled slightly inward inside the upper-left bay
const _memCardBayQuat = new THREE.Quaternion().setFromEuler(
  new THREE.Euler(1.12, 0.14, 0),
);
const _ctrlWorldPos = new THREE.Vector3();

const MEM_BAY_CENTER_X = LEFT_PILLAR_X - 0.088;
const MEM_BAY_BASE_Y = 0.352;
const MEM_BAY_Z = 0.016;
const MEM_BAY_COLS = 2;
const MEM_BAY_ROWS = 4;
const MEM_BAY_PER_PAGE = MEM_BAY_COLS * MEM_BAY_ROWS; // 8 visible cards per page, unlimited pages!

function createShelfPlaqueTexture(
  title: string,
  subtitle: string,
  accentHex: string,
  width = 512,
  height = 96,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0c111d';
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 4;
  ctx.strokeRect(4, 4, width - 8, height - 8);

  ctx.fillStyle = accentHex;
  ctx.fillRect(10, 12, 8, height - 24);
  ctx.fillRect(width - 18, 12, 8, height - 24);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f8fafc';
  ctx.font = '900 30px monospace';
  ctx.fillText(title, width / 2, subtitle ? height * 0.38 : height * 0.52);

  if (subtitle) {
    ctx.fillStyle = accentHex;
    ctx.font = '700 18px monospace';
    ctx.fillText(subtitle, width / 2, height * 0.74);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function createButtonCapTexture(
  label: string,
  sublabel: string,
  accentHex: string,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 256, 160);

  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 8;
  ctx.strokeRect(6, 6, 244, 148);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.font = sublabel ? '900 36px sans-serif' : '900 74px sans-serif';
  ctx.fillText(label, 128, sublabel ? 60 : 84);

  if (sublabel) {
    ctx.fillStyle = accentHex;
    ctx.font = '800 24px monospace';
    ctx.fillText(sublabel, 128, 114);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Tactile 3D push-button mounted directly onto the Bookshelf frame (used for
 * Scroll Up ▲, Scroll Down ▼, and RECALL CARTRIDGES).
 */
class ShelfPushButton extends xb.Script {
  private readonly capMesh: THREE.Mesh;
  private readonly rimMat: THREE.MeshStandardMaterial;
  private readonly tex: THREE.CanvasTexture;
  private readonly baseAccentHex: number;
  private readonly onPress: () => void;

  private pressDepth = 0;
  private flashTimer = 0;
  private hovered = false;

  constructor(opts: {
    name: string;
    width: number;
    height: number;
    depth?: number;
    label: string;
    sublabel?: string;
    accentColor: number;
    accentCss: string;
    onPress: () => void;
  }) {
    super();
    this.name = opts.name;
    this.baseAccentHex = opts.accentColor;
    this.onPress = opts.onPress;

    const d = opts.depth ?? 0.016;
    this.tex = createButtonCapTexture(
      opts.label,
      opts.sublabel ?? '',
      opts.accentCss,
    );

    const housing = new THREE.Mesh(
      new THREE.BoxGeometry(opts.width + 0.008, opts.height + 0.008, d * 0.7),
      new THREE.MeshStandardMaterial({
        color: 0x111622,
        roughness: 0.55,
        metalness: 0.4,
      }),
    );
    housing.position.z = d * 0.35;
    this.add(housing);

    this.rimMat = new THREE.MeshStandardMaterial({
      color: opts.accentColor,
      emissive: new THREE.Color(opts.accentColor),
      emissiveIntensity: 0.85,
      roughness: 0.24,
      metalness: 0.25,
    });
    const rim = new THREE.Mesh(
      new THREE.BoxGeometry(opts.width + 0.004, opts.height + 0.004, d * 0.55),
      this.rimMat,
    );
    rim.position.z = d * 0.65;
    this.add(rim);

    this.capMesh = new THREE.Mesh(
      new THREE.BoxGeometry(opts.width - 0.003, opts.height - 0.003, d * 0.6),
      new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.3,
        metalness: 0.2,
      }),
    );
    this.capMesh.position.z = d * 0.9;
    this.add(this.capMesh);

    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(opts.width - 0.006, opts.height - 0.006),
      new THREE.MeshBasicMaterial({
        map: this.tex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    face.position.z = d * 0.31;
    face.xb = { pointerEvents: 'none' };
    this.capMesh.add(face);

    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(opts.width + 0.018, opts.height + 0.018, d + 0.024),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.z = d * 0.75;
    this.add(hitProxy);
  }

  private trigger(): void {
    this.pressDepth = 0.006;
    this.flashTimer = 0.24;
    this.onPress();
  }

  onHoverEnter(): void {
    this.hovered = true;
  }

  onHoverExit(): void {
    this.hovered = false;
  }

  onObjectTouchStart(event: xb.ObjectTouchStartEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.trigger();
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    if (event.source.type !== 'direct-touch') {
      this.trigger();
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    if (this.pressDepth > 0.0001) {
      this.pressDepth = THREE.MathUtils.damp(this.pressDepth, 0, 18, dt);
      this.capMesh.position.z = 0.0144 - this.pressDepth;
    }
    if (this.flashTimer > 0) {
      this.flashTimer = Math.max(0, this.flashTimer - dt);
    }
    const glow =
      this.flashTimer > 0
        ? 2.8
        : this.hovered
          ? 1.95
          : 0.72;
    this.rimMat.emissiveIntensity = glow;
    this.rimMat.color.setHex(this.flashTimer > 0 ? 0xffffff : this.baseAccentHex);
  }

  dispose(): void {
    this.tex.dispose();
    disposeObject3DResources(this);
  }
}

/**
 * Grabbable/rotatable ribbed metallic Scroll Wheel mounted on the Bookshelf's
 * right pillar. Pinching or clicking and dragging vertically spins the wheel
 * smoothly and scrubs the bookshelf rows.
 */
class ShelfScrollWheel extends xb.Script {
  private readonly drumGroup = new THREE.Group();
  private readonly glowMat: THREE.MeshStandardMaterial;
  private readonly onScrollDelta: (deltaRows: number) => void;

  private activeController: THREE.Object3D | null = null;
  private lastCtrlY = 0;
  private wheelAngle = 0;
  private targetWheelAngle = 0;
  private hovered = false;

  constructor(onScrollDelta: (deltaRows: number) => void) {
    super();
    this.name = 'BookshelfScrollWheel';
    this.onScrollDelta = onScrollDelta;

    const cradle = new THREE.Mesh(
      new THREE.BoxGeometry(0.036, 0.098, 0.022),
      new THREE.MeshStandardMaterial({
        color: 0x0b0f19,
        roughness: 0.65,
        metalness: 0.35,
      }),
    );
    cradle.position.z = 0.004;
    this.add(cradle);

    this.drumGroup.position.set(0, 0, 0.012);
    this.add(this.drumGroup);

    const drumMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.25,
      metalness: 0.88,
    });
    const fluteMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.55,
      metalness: 0.4,
    });
    this.glowMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: new THREE.Color(0x0ea5e9),
      emissiveIntensity: 1.1,
      roughness: 0.2,
    });

    const wheelRadius = 0.032;
    const wheelWidth = 0.024;
    const cyl = new THREE.Mesh(
      new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 24),
      drumMat,
    );
    cyl.rotation.z = Math.PI / 2;
    this.drumGroup.add(cyl);

    // Center glowing band around the wheel
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(
        wheelRadius + 0.0008,
        wheelRadius + 0.0008,
        0.0045,
        24,
      ),
      this.glowMat,
    );
    band.rotation.z = Math.PI / 2;
    this.drumGroup.add(band);

    // 12 tactile radial grip ribs around the wheel drum
    const ribGeo = new THREE.BoxGeometry(wheelWidth + 0.001, 0.0036, 0.004);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const rib = new THREE.Mesh(ribGeo, fluteMat);
      rib.position.set(0, Math.sin(a) * wheelRadius, Math.cos(a) * wheelRadius);
      rib.rotation.x = -a;
      this.drumGroup.add(rib);
    }

    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.056, 0.105, 0.068),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.z = 0.02;
    this.add(hitProxy);
  }

  nudgeSpin(deltaRows: number): void {
    this.targetWheelAngle += deltaRows * 0.95;
  }

  onHoverEnter(): void {
    this.hovered = true;
  }

  onHoverExit(): void {
    this.hovered = false;
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    const ctrl = event.source?.controller;
    if (!ctrl) return;
    this.activeController = ctrl;
    ctrl.getWorldPosition(_ctrlWorldPos);
    this.lastCtrlY = _ctrlWorldPos.y;
  }

  onObjectSelectEnd(event: xb.SelectEvent): void {
    if (event.source?.controller === this.activeController) {
      this.activeController = null;
      event.stopPropagation();
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);

    if (this.activeController) {
      this.activeController.getWorldPosition(_ctrlWorldPos);
      const dy = _ctrlWorldPos.y - this.lastCtrlY;
      this.lastCtrlY = _ctrlWorldPos.y;

      if (Math.abs(dy) > 0.0005) {
        // Dragging down scrolls down (+rows), dragging up scrolls up (-rows)
        const deltaRows = -dy * 14.0;
        this.targetWheelAngle += deltaRows * 1.4;
        this.onScrollDelta(deltaRows);
      }
    }

    this.wheelAngle = THREE.MathUtils.damp(
      this.wheelAngle,
      this.targetWheelAngle,
      16,
      dt,
    );
    this.drumGroup.rotation.x = this.wheelAngle;
    this.glowMat.emissiveIntensity = this.activeController
      ? 2.8
      : this.hovered
        ? 1.9
        : 0.95;
  }

  dispose(): void {
    disposeObject3DResources(this);
  }
}

/**
 * Invisible backing plane behind the 3x3 display window that detects hover
 * (for thumbstick & mouse-wheel scrolling) and vertical pinch-drag gestures.
 */
class ShelfScrollSurface extends xb.Script {
  hovered = false;
  private activeController: THREE.Object3D | null = null;
  private lastCtrlY = 0;
  private readonly onScrollDelta: (deltaRows: number) => void;

  constructor(
    width: number,
    height: number,
    onScrollDelta: (deltaRows: number) => void,
  ) {
    super();
    this.name = 'BookshelfScrollSurface';
    this.onScrollDelta = onScrollDelta;

    const plane = new THREE.Mesh(
      new THREE.BoxGeometry(width, height, 0.025),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    this.add(plane);
  }

  onHoverEnter(): void {
    this.hovered = true;
  }

  onHoverExit(): void {
    this.hovered = false;
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    const ctrl = event.source?.controller;
    if (!ctrl) return;
    this.activeController = ctrl;
    ctrl.getWorldPosition(_ctrlWorldPos);
    this.lastCtrlY = _ctrlWorldPos.y;
    event.stopPropagation();
  }

  onObjectSelectEnd(event: xb.SelectEvent): void {
    if (event.source?.controller === this.activeController) {
      this.activeController = null;
      event.stopPropagation();
    }
  }

  update(): void {
    if (!this.activeController) return;
    this.activeController.getWorldPosition(_ctrlWorldPos);
    const dy = _ctrlWorldPos.y - this.lastCtrlY;
    this.lastCtrlY = _ctrlWorldPos.y;

    if (Math.abs(dy) > 0.0008) {
      // Natural touch-scroll: dragging hand up reveals lower rows (+rows)
      this.onScrollDelta(dy * 9.5);
    }
  }
}

export interface CartridgeBookshelfCallbacks {
  onImportFiles: (files: FileList) => void;
  onRecallCartridges: () => void;
  onScrollTick: (up: boolean) => void;
  onButtonClick: () => void;
  onCreateMemoryCard: () => void;
}

/**
 * Standalone repositionable retro-futuristic 3D Cartridge Bookshelf ("Library Rack"):
 * - Top & side grab handles for independent MR repositioning & yaw rotation
 * - Dedicated Top Utility Bay pinning "PC LINK STREAM" and "NETPLAY LINK"
 * - Upper-left Memory Card Storage Bay with "+ NEW CARD" button & unlimited paged cards
 * - 3x3 scrollable display window (9 visible slots) with physical lip guards
 *   and 90Hz virtualization for 50+ ROM libraries
 * - Physical Scroll Up (▲), Scroll Down (▼), ribbed Scroll Wheel, glowing
 *   vertical Scrollbar LED Gauge, thumbstick hover scroll, & vertical pinch-drag
 * - Mounted ROM management tools: IMPORT ROMS dock, RECALL CARTRIDGES button,
 *   and recessed lower-right DELETE ROM hazard bin
 */
export class CartridgeBookshelf extends xb.Script {
  readonly sdLoaderDock: SdRomLoaderDock;
  readonly deleteTrashZone: DeleteRomTrashZone;
  readonly handlesGroup = new THREE.Group();

  private readonly callbacks: CartridgeBookshelfCallbacks;
  private readonly scrollUpBtn: ShelfPushButton;
  private readonly scrollDownBtn: ShelfPushButton;
  private readonly recallBtn: ShelfPushButton;
  private readonly newCardBtn: ShelfPushButton;
  private readonly memPagePrevBtn: ShelfPushButton;
  private readonly memPageNextBtn: ShelfPushButton;
  private readonly scrollWheel: ShelfScrollWheel;
  private readonly scrollSurface: ShelfScrollSurface;

  private readonly scrollbarThumb: THREE.Mesh;
  private readonly scrollbarThumbMat: THREE.MeshStandardMaterial;
  private readonly utilityHeaderTex: THREE.CanvasTexture;
  private readonly libraryHeaderTex: THREE.CanvasTexture;
  private readonly memBayHeaderCanvas: HTMLCanvasElement;
  private readonly memBayHeaderTex: THREE.CanvasTexture;

  private readonly pcLinkAnchor = new THREE.Object3D();
  private readonly netplayAnchor = new THREE.Object3D();

  private targetScrollRow = 0;
  private displayScrollRow = 0;
  private maxScrollRow = 0;
  private lastTickRow = 0;
  private totalRomCount = 0;
  private totalMemCardCount = 0;
  private memCardPage = 0;
  private lastMemHeaderKey = '';
  private thumbstickCooldown = 0;

  private readonly onWheelBound: (e: WheelEvent) => void;

  constructor(callbacks: CartridgeBookshelfCallbacks) {
    super();
    this.name = 'CartridgeBookshelf';
    this.callbacks = callbacks;

    this.position.copy(BOOKSHELF_DEFAULT_POS);
    this.rotation.set(0, BOOKSHELF_DEFAULT_YAW, 0);

    // Independent MR manipulation (driven exclusively by top/side grab handles)
    this.xb = {
      manipulation: {
        actions: {
          translate: {
            faceCamera: false,
            mode: 'cylindrical',
            minDistance: 0.35,
            maxDistance: 2.2,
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

    this.handlesGroup.name = 'BookshelfHandleGroup';
    this.add(this.handlesGroup);

    this.utilityHeaderTex = createShelfPlaqueTexture(
      'UTILITY BAY',
      'PC LINK  |  NETPLAY',
      '#a855f7',
    );
    this.libraryHeaderTex = createShelfPlaqueTexture(
      'LIBRARY RACK',
      '3x3 SCROLL BAY',
      '#38bdf8',
    );
    this.memBayHeaderCanvas = document.createElement('canvas');
    this.memBayHeaderCanvas.width = 384;
    this.memBayHeaderCanvas.height = 84;
    this.memBayHeaderTex = new THREE.CanvasTexture(this.memBayHeaderCanvas);
    this.memBayHeaderTex.colorSpace = THREE.SRGBColorSpace;
    this.memBayHeaderTex.generateMipmaps = false;
    this.memBayHeaderTex.minFilter = THREE.LinearFilter;
    this.memBayHeaderTex.magFilter = THREE.LinearFilter;
    this.redrawMemBayHeader();

    this.buildCompositeFrame();

    // Glowing vertical Scrollbar LED Gauge on the right pillar
    const gauge = this.buildScrollbarGauge();
    this.scrollbarThumb = gauge.thumb;
    this.scrollbarThumbMat = gauge.thumbMat;

    // Pinned Top Utility Bay Anchors
    this.pcLinkAnchor.position.set(
      BAY_CENTER_X - 0.102,
      UTILITY_SHELF_Y + 0.004,
      0.012,
    );
    this.pcLinkAnchor.quaternion.copy(_shelfTiltQuat);
    this.add(this.pcLinkAnchor);

    this.netplayAnchor.position.set(
      BAY_CENTER_X + 0.102,
      UTILITY_SHELF_Y + 0.012,
      0.018,
    );
    this.netplayAnchor.quaternion.copy(_netplayTiltQuat);
    this.add(this.netplayAnchor);

    // Physical Scroll Controls on Right Pillar
    this.scrollUpBtn = new ShelfPushButton({
      name: 'BookshelfScrollUpBtn',
      width: 0.044,
      height: 0.042,
      label: '▲',
      accentColor: 0x38bdf8,
      accentCss: '#38bdf8',
      onPress: () => this.stepScroll(-1),
    });
    this.scrollUpBtn.position.set(
      RIGHT_PILLAR_X - 0.008,
      TOP_MAIN_SHELF_Y + 0.072,
      SHELF_DEPTH * 0.5 - 0.002,
    );
    this.add(this.scrollUpBtn);

    this.scrollWheel = new ShelfScrollWheel((deltaRows) => {
      this.scrollBy(deltaRows);
    });
    this.scrollWheel.position.set(
      RIGHT_PILLAR_X - 0.01,
      MID_SHELF_Y + 0.052,
      SHELF_DEPTH * 0.5 - 0.006,
    );
    this.add(this.scrollWheel);

    this.scrollDownBtn = new ShelfPushButton({
      name: 'BookshelfScrollDownBtn',
      width: 0.044,
      height: 0.042,
      label: '▼',
      accentColor: 0x38bdf8,
      accentCss: '#38bdf8',
      onPress: () => this.stepScroll(1),
    });
    this.scrollDownBtn.position.set(
      RIGHT_PILLAR_X - 0.008,
      BOTTOM_SHELF_Y + 0.032,
      SHELF_DEPTH * 0.5 - 0.002,
    );
    this.add(this.scrollDownBtn);

    // Invisible scroll surface across the 3x3 bay for hover thumbstick & pinch-drag
    this.scrollSurface = new ShelfScrollSurface(
      BAY_INNER_W,
      ROW_SPACING * 3 + 0.01,
      (deltaRows) => this.scrollBy(deltaRows),
    );
    this.scrollSurface.position.set(
      BAY_CENTER_X,
      BOTTOM_SHELF_Y + ROW_SPACING * 1.45,
      -SHELF_DEPTH * 0.35,
    );
    this.add(this.scrollSurface);

    // Mounted Tools & Expandable Memory Card Bay on Left Side Wings
    // 0. "+ NEW CARD" physical push-button directly above the upper-left Memory Card Bay
    this.newCardBtn = new ShelfPushButton({
      name: 'BookshelfNewMemoryCardBtn',
      width: 0.128,
      height: 0.036,
      depth: 0.018,
      label: '+ NEW CARD',
      accentColor: 0x10b981,
      accentCss: '#34d399',
      onPress: () => {
        this.callbacks.onCreateMemoryCard();
      },
    });
    this.newCardBtn.position.set(
      MEM_BAY_CENTER_X,
      MEM_BAY_BASE_Y + 0.194,
      MEM_BAY_Z + 0.012,
    );
    this.newCardBtn.rotation.set(-0.08, 0.14, 0);
    this.add(this.newCardBtn);

    // Subtle ◄ / ► Memory Card bay page step buttons (active when > 8 cards exist)
    this.memPagePrevBtn = new ShelfPushButton({
      name: 'MemCardPagePrevBtn',
      width: 0.032,
      height: 0.024,
      depth: 0.014,
      label: '◄',
      accentColor: 0x38bdf8,
      accentCss: '#38bdf8',
      onPress: () => this.stepMemoryCardPage(-1),
    });
    this.memPagePrevBtn.position.set(
      MEM_BAY_CENTER_X - 0.056,
      MEM_BAY_BASE_Y + 0.156,
      MEM_BAY_Z + 0.024,
    );
    this.memPagePrevBtn.rotation.set(0, 0.14, 0);
    this.memPagePrevBtn.visible = false;
    this.add(this.memPagePrevBtn);

    this.memPageNextBtn = new ShelfPushButton({
      name: 'MemCardPageNextBtn',
      width: 0.032,
      height: 0.024,
      depth: 0.014,
      label: '►',
      accentColor: 0x38bdf8,
      accentCss: '#38bdf8',
      onPress: () => this.stepMemoryCardPage(1),
    });
    this.memPageNextBtn.position.set(
      MEM_BAY_CENTER_X + 0.056,
      MEM_BAY_BASE_Y + 0.156,
      MEM_BAY_Z + 0.024,
    );
    this.memPageNextBtn.rotation.set(0, 0.14, 0);
    this.memPageNextBtn.visible = false;
    this.add(this.memPageNextBtn);

    // 1. IMPORT ROMS dock on mid-left wing bracket
    this.sdLoaderDock = new SdRomLoaderDock((files) => {
      this.callbacks.onImportFiles(files);
    });
    this.sdLoaderDock.position.set(
      LEFT_PILLAR_X - 0.082,
      0.228,
      0.022,
    );
    this.sdLoaderDock.rotation.set(0.32, 0.14, 0);
    this.sdLoaderDock.scale.setScalar(0.84);
    this.add(this.sdLoaderDock);

    // 2. RECALL CARTRIDGES (+ Memory Cards) physical push-button on lower-left wing
    this.recallBtn = new ShelfPushButton({
      name: 'BookshelfRecallCartridgesBtn',
      width: 0.108,
      height: 0.06,
      depth: 0.02,
      label: 'RECALL',
      sublabel: 'CARTS & CARDS',
      accentColor: 0xf59e0b,
      accentCss: '#fbbf24',
      onPress: () => {
        this.callbacks.onRecallCartridges();
      },
    });
    this.recallBtn.position.set(
      LEFT_PILLAR_X - 0.082,
      0.095,
      0.026,
    );
    this.recallBtn.rotation.set(-0.22, 0.14, 0);
    this.add(this.recallBtn);

    // 3. DELETE ROM recessed red hazard bin on lower-right corner wing
    this.deleteTrashZone = new DeleteRomTrashZone();
    this.deleteTrashZone.position.set(
      RIGHT_PILLAR_X + 0.098,
      0.024,
      0.022,
    );
    this.deleteTrashZone.rotation.set(0.14, -0.1, 0);
    this.add(this.deleteTrashZone);

    // Desktop mouse wheel scrolling while hovering the bookshelf
    this.onWheelBound = (e: WheelEvent) => {
      if (!this.scrollSurface.hovered) return;
      e.preventDefault();
      this.scrollBy(e.deltaY > 0 ? 0.65 : -0.65);
    };
  }

  init(): void {
    window.addEventListener('wheel', this.onWheelBound, { passive: false });
  }

  private buildCompositeFrame(): void {
    const chassisMat = new THREE.MeshStandardMaterial({
      color: 0x161b26,
      roughness: 0.52,
      metalness: 0.34,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x0d111a,
      roughness: 0.78,
      metalness: 0.14,
    });
    const aluMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.24,
      metalness: 0.88,
    });
    const cyanGlowMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: new THREE.Color(0x0ea5e9),
      emissiveIntensity: 1.1,
      roughness: 0.2,
    });
    const purpleGlowMat = new THREE.MeshStandardMaterial({
      color: 0xc084fc,
      emissive: new THREE.Color(0xa855f7),
      emissiveIntensity: 1.15,
      roughness: 0.2,
    });
    const tealGlowMat = new THREE.MeshStandardMaterial({
      color: 0x2dd4bf,
      emissive: new THREE.Color(0x14b8a6),
      emissiveIntensity: 1.15,
      roughness: 0.2,
    });
    const dangerTrimMat = new THREE.MeshStandardMaterial({
      color: 0xf43f5e,
      emissive: new THREE.Color(0xe11d48),
      emissiveIntensity: 0.8,
      roughness: 0.3,
    });

    // 0. Soft pre-rendered contact shadow directly underneath the shelf plinth
    const contactShadow = createContactShadowPlane(
      TOTAL_FRAME_W + 0.14,
      SHELF_DEPTH + 0.1,
      0.52,
      'rect',
    );
    contactShadow.position.set(0, 0.0008, 0);
    this.add(contactShadow);

    // 1. Grounded base plinth
    const plinth = new THREE.Mesh(
      new THREE.BoxGeometry(TOTAL_FRAME_W + 0.024, 0.026, SHELF_DEPTH + 0.024),
      chassisMat,
    );
    plinth.position.set(0, 0.013, 0);
    this.add(plinth);

    // Base under-accent light bar
    const plinthLed = new THREE.Mesh(
      new THREE.BoxGeometry(TOTAL_FRAME_W - 0.01, 0.004, 0.005),
      cyanGlowMat,
    );
    plinthLed.position.set(0, 0.008, SHELF_DEPTH * 0.5 + 0.012);
    plinthLed.xb = { pointerEvents: 'none' };
    this.add(plinthLed);

    // 2. Solid rear backplate
    const backplate = new THREE.Mesh(
      new THREE.BoxGeometry(TOTAL_FRAME_W, CROWN_Y, 0.016),
      darkMat,
    );
    backplate.position.set(0, CROWN_Y * 0.5 + 0.01, -SHELF_DEPTH * 0.5 + 0.008);
    this.add(backplate);

    // 3. Left & Right vertical architectural pillars
    const leftPillar = new THREE.Mesh(
      new THREE.BoxGeometry(LEFT_PILLAR_W, CROWN_Y, SHELF_DEPTH),
      chassisMat,
    );
    leftPillar.position.set(LEFT_PILLAR_X, CROWN_Y * 0.5 + 0.01, 0);
    this.add(leftPillar);

    const rightPillar = new THREE.Mesh(
      new THREE.BoxGeometry(RIGHT_PILLAR_W, CROWN_Y, SHELF_DEPTH),
      chassisMat,
    );
    rightPillar.position.set(RIGHT_PILLAR_X, CROWN_Y * 0.5 + 0.01, 0);
    this.add(rightPillar);

    // Brushed aluminum vertical trim strips along pillar fronts
    const trimGeo = new THREE.BoxGeometry(0.006, CROWN_Y - 0.02, 0.006);
    const leftTrim = new THREE.Mesh(trimGeo, aluMat);
    leftTrim.position.set(
      LEFT_PILLAR_X - LEFT_PILLAR_W * 0.42,
      CROWN_Y * 0.5 + 0.01,
      SHELF_DEPTH * 0.5 + 0.002,
    );
    this.add(leftTrim);

    const rightTrim = new THREE.Mesh(trimGeo, aluMat);
    rightTrim.position.set(
      RIGHT_PILLAR_X + RIGHT_PILLAR_W * 0.44,
      CROWN_Y * 0.5 + 0.01,
      SHELF_DEPTH * 0.5 + 0.002,
    );
    this.add(rightTrim);

    // 4. Top Crown Cap + Utility Header Plaque
    const crown = new THREE.Mesh(
      new THREE.BoxGeometry(TOTAL_FRAME_W + 0.02, 0.024, SHELF_DEPTH + 0.016),
      chassisMat,
    );
    crown.position.set(0, CROWN_Y + 0.012, 0.004);
    this.add(crown);

    const utilityHeader = new THREE.Mesh(
      new THREE.PlaneGeometry(BAY_INNER_W - 0.02, 0.036),
      new THREE.MeshBasicMaterial({
        map: this.utilityHeaderTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    utilityHeader.position.set(
      BAY_CENTER_X,
      CROWN_Y - 0.006,
      SHELF_DEPTH * 0.5 + 0.009,
    );
    utilityHeader.xb = { pointerEvents: 'none' };
    this.add(utilityHeader);

    // 5. Dedicated Pinned Top Utility Bay Shelf + Divider + Dual Lip Guards
    const utilityShelf = new THREE.Mesh(
      new THREE.BoxGeometry(BAY_INNER_W, 0.014, SHELF_DEPTH - 0.014),
      chassisMat,
    );
    utilityShelf.position.set(BAY_CENTER_X, UTILITY_SHELF_Y - 0.007, 0.002);
    this.add(utilityShelf);

    const utilityLip = new THREE.Mesh(
      new THREE.BoxGeometry(BAY_INNER_W - 0.006, 0.012, 0.006),
      aluMat,
    );
    utilityLip.position.set(
      BAY_CENTER_X,
      UTILITY_SHELF_Y + 0.005,
      SHELF_DEPTH * 0.5 - 0.012,
    );
    this.add(utilityLip);

    // Center divider between PC LINK STREAM and NETPLAY LINK slots
    const utilCenterDiv = new THREE.Mesh(
      new THREE.BoxGeometry(0.008, 0.085, SHELF_DEPTH - 0.03),
      aluMat,
    );
    utilCenterDiv.position.set(BAY_CENTER_X, UTILITY_SHELF_Y + 0.044, -0.006);
    this.add(utilCenterDiv);

    // Accent LED bars under PC LINK (left, purple) and NETPLAY (right, teal)
    const pcLed = new THREE.Mesh(
      new THREE.BoxGeometry(BAY_INNER_W * 0.42, 0.0035, 0.004),
      purpleGlowMat,
    );
    pcLed.position.set(
      BAY_CENTER_X - BAY_INNER_W * 0.25,
      UTILITY_SHELF_Y - 0.002,
      SHELF_DEPTH * 0.5 - 0.004,
    );
    pcLed.xb = { pointerEvents: 'none' };
    this.add(pcLed);

    const netLed = new THREE.Mesh(
      new THREE.BoxGeometry(BAY_INNER_W * 0.42, 0.0035, 0.004),
      tealGlowMat,
    );
    netLed.position.set(
      BAY_CENTER_X + BAY_INNER_W * 0.25,
      UTILITY_SHELF_Y - 0.002,
      SHELF_DEPTH * 0.5 - 0.004,
    );
    netLed.xb = { pointerEvents: 'none' };
    this.add(netLed);

    // Library Bay Header Plaque between Utility Bay and 3x3 Main Bay
    const libraryHeader = new THREE.Mesh(
      new THREE.PlaneGeometry(BAY_INNER_W - 0.04, 0.028),
      new THREE.MeshBasicMaterial({
        map: this.libraryHeaderTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    libraryHeader.position.set(
      BAY_CENTER_X,
      UTILITY_DIVIDER_Y - 0.012,
      SHELF_DEPTH * 0.5 - 0.003,
    );
    libraryHeader.xb = { pointerEvents: 'none' };
    this.add(libraryHeader);

    // 6. 3 Horizontal Main Scrollable Shelves with Physical Front Lip Guards
    const shelfYs = [BOTTOM_SHELF_Y, MID_SHELF_Y, TOP_MAIN_SHELF_Y];
    for (const sy of shelfYs) {
      const deck = new THREE.Mesh(
        new THREE.BoxGeometry(BAY_INNER_W, 0.012, SHELF_DEPTH - 0.016),
        chassisMat,
      );
      deck.position.set(BAY_CENTER_X, sy - 0.006, 0.002);
      this.add(deck);

      // Rubberized dark non-slip shelf liner pad
      const pad = new THREE.Mesh(
        new THREE.BoxGeometry(BAY_INNER_W - 0.016, 0.0024, SHELF_DEPTH - 0.036),
        darkMat,
      );
      pad.position.set(BAY_CENTER_X, sy + 0.001, -0.002);
      this.add(pad);

      // Raised brushed-aluminum physical retainer lip guard so cartridges stay seated
      const lipGuard = new THREE.Mesh(
        new THREE.BoxGeometry(BAY_INNER_W - 0.006, 0.013, 0.0065),
        aluMat,
      );
      lipGuard.position.set(
        BAY_CENTER_X,
        sy + 0.0065,
        SHELF_DEPTH * 0.5 - 0.012,
      );
      this.add(lipGuard);

      // Subtle glowing slot guide dashes along front edge of shelf
      for (let c = 0; c < BOOKSHELF_COLS; c++) {
        const dash = new THREE.Mesh(
          new THREE.BoxGeometry(0.056, 0.0025, 0.003),
          cyanGlowMat,
        );
        dash.position.set(
          BAY_CENTER_X + (c - 1) * COL_SPACING,
          sy - 0.004,
          SHELF_DEPTH * 0.5 - 0.005,
        );
        dash.xb = { pointerEvents: 'none' };
        this.add(dash);
      }
    }

    // 7. Side Structural Mounting Wings:
    //    - Upper-Left Dedicated Memory Card Storage Bay (next to Utility Bay)
    //    - Mid-Left IMPORT ROMS bracket & Lower-Left RECALL bracket
    const memBayGroup = new THREE.Group();
    memBayGroup.name = 'MemoryCardStorageBay';
    memBayGroup.position.set(MEM_BAY_CENTER_X, MEM_BAY_BASE_Y, MEM_BAY_Z);
    memBayGroup.rotation.y = 0.14;
    this.add(memBayGroup);

    // Rear backing panel & side cheeks for the Memory Card caddy
    const memBack = new THREE.Mesh(
      new THREE.BoxGeometry(0.148, 0.172, 0.014),
      darkMat,
    );
    memBack.position.set(0, 0.086, -0.032);
    memBayGroup.add(memBack);

    const memLeftWall = new THREE.Mesh(
      new THREE.BoxGeometry(0.012, 0.172, 0.076),
      chassisMat,
    );
    memLeftWall.position.set(-0.074, 0.086, 0.002);
    memBayGroup.add(memLeftWall);

    const memRightWall = new THREE.Mesh(
      new THREE.BoxGeometry(0.012, 0.172, 0.076),
      chassisMat,
    );
    memRightWall.position.set(0.074, 0.086, 0.002);
    memBayGroup.add(memRightWall);

    const memTopCap = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.012, 0.082),
      chassisMat,
    );
    memTopCap.position.set(0, 0.174, 0.002);
    memBayGroup.add(memTopCap);

    // Header plaque showing "MEM CARDS" + count/page
    const memHeaderPlate = new THREE.Mesh(
      new THREE.PlaneGeometry(0.104, 0.022),
      new THREE.MeshBasicMaterial({
        map: this.memBayHeaderTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    );
    memHeaderPlate.position.set(0, 0.156, 0.036);
    memHeaderPlate.xb = { pointerEvents: 'none' };
    memBayGroup.add(memHeaderPlate);

    // 4 horizontal tiered card trays with brushed-aluminum front retainer lips
    for (let r = 0; r < MEM_BAY_ROWS; r++) {
      const trayY = 0.008 + r * 0.035;
      const tray = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 0.006, 0.068),
        chassisMat,
      );
      tray.position.set(0, trayY, 0.002);
      memBayGroup.add(tray);

      const lip = new THREE.Mesh(
        new THREE.BoxGeometry(0.136, 0.006, 0.004),
        aluMat,
      );
      lip.position.set(0, trayY + 0.005, 0.034);
      memBayGroup.add(lip);
    }

    // Glowing emerald-cyan side accent strip on the Memory Card Bay
    const memAccent = new THREE.Mesh(
      new THREE.BoxGeometry(0.004, 0.16, 0.004),
      tealGlowMat,
    );
    memAccent.position.set(-0.08, 0.086, 0.038);
    memAccent.xb = { pointerEvents: 'none' };
    memBayGroup.add(memAccent);

    const leftMidBracket = new THREE.Mesh(
      new THREE.BoxGeometry(0.132, 0.015, 0.132),
      chassisMat,
    );
    leftMidBracket.position.set(LEFT_PILLAR_X - 0.078, 0.216, 0.014);
    leftMidBracket.rotation.set(0.32, 0.14, 0);
    this.add(leftMidBracket);

    const leftLowerBracket = new THREE.Mesh(
      new THREE.BoxGeometry(0.13, 0.08, 0.024),
      chassisMat,
    );
    leftLowerBracket.position.set(LEFT_PILLAR_X - 0.078, 0.095, 0.01);
    leftLowerBracket.rotation.set(-0.22, 0.14, 0);
    this.add(leftLowerBracket);

    // Lower-right recessed hazard wing housing the DELETE ROM bin
    const rightTrashWing = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.026, 0.155),
      new THREE.MeshStandardMaterial({
        color: 0x1a0d13,
        roughness: 0.55,
        metalness: 0.36,
      }),
    );
    rightTrashWing.position.set(RIGHT_PILLAR_X + 0.098, 0.013, 0.018);
    this.add(rightTrashWing);

    const hazardBorder = new THREE.Mesh(
      new THREE.BoxGeometry(0.162, 0.004, 0.006),
      dangerTrimMat,
    );
    hazardBorder.position.set(RIGHT_PILLAR_X + 0.098, 0.025, 0.095);
    hazardBorder.xb = { pointerEvents: 'none' };
    this.add(hazardBorder);

    // 8. Top & Side Grab Handles (independent Translate + Y-axis Rotate in MR!)
    const handleBarMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.2,
      metalness: 0.92,
    });
    const rotateCapMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: new THREE.Color(0x0284c7),
      emissiveIntensity: 0.55,
      roughness: 0.26,
      metalness: 0.72,
    });

    const topBarLen = 0.26;
    const topBar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0105, 0.0105, topBarLen, 20),
      handleBarMat,
    );
    topBar.rotation.z = Math.PI / 2;
    topBar.position.set(0, HANDLE_Y, 0.012);
    topBar.name = 'BookshelfTopTranslateHandle';
    topBar.xb = {
      manipulationHandle: { action: xb.ManipulationAction.Translate },
    };
    this.handlesGroup.add(topBar);

    const topHitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(topBarLen + 0.02, 0.052, 0.068),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    topHitProxy.position.set(0, HANDLE_Y, 0.012);
    topHitProxy.xb = {
      manipulationHandle: { action: xb.ManipulationAction.Translate },
    };
    this.handlesGroup.add(topHitProxy);

    for (const sx of [-topBarLen * 0.42, topBarLen * 0.42]) {
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(0.016, 0.04, 0.018),
        aluMat,
      );
      post.position.set(sx, HANDLE_Y - 0.018, 0.012);
      post.xb = {
        manipulationHandle: { action: xb.ManipulationAction.Translate },
      };
      this.handlesGroup.add(post);
    }

    // Cyan Rotate End-Caps on top handle bar
    const capGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.038, 18);
    for (const side of [-1, 1]) {
      const cap = new THREE.Mesh(capGeo, rotateCapMat);
      cap.rotation.z = Math.PI / 2;
      cap.position.set(side * (topBarLen * 0.5 + 0.02), HANDLE_Y, 0.012);
      cap.name = side < 0 ? 'BookshelfRotateLeft' : 'BookshelfRotateRight';
      cap.xb = {
        manipulationHandle: { action: xb.ManipulationAction.Rotate },
      };
      this.handlesGroup.add(cap);
    }

    // Side Vertical Grab Rail on right pillar outer flank for easy side-grabbing
    const sideRail = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0085, 0.0085, 0.22, 16),
      handleBarMat,
    );
    sideRail.position.set(
      RIGHT_PILLAR_X + RIGHT_PILLAR_W * 0.5 + 0.022,
      0.34,
      0.01,
    );
    sideRail.name = 'BookshelfSideTranslateHandle';
    sideRail.xb = {
      manipulationHandle: { action: xb.ManipulationAction.Translate },
    };
    this.handlesGroup.add(sideRail);

    const sideHitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.044, 0.24, 0.056),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    sideHitProxy.position.copy(sideRail.position);
    sideHitProxy.xb = {
      manipulationHandle: { action: xb.ManipulationAction.Translate },
    };
    this.handlesGroup.add(sideHitProxy);

    for (const sy of [0.245, 0.435]) {
      const standoff = new THREE.Mesh(
        new THREE.BoxGeometry(0.026, 0.014, 0.014),
        aluMat,
      );
      standoff.position.set(RIGHT_PILLAR_X + RIGHT_PILLAR_W * 0.5 + 0.01, sy, 0.01);
      standoff.xb = {
        manipulationHandle: { action: xb.ManipulationAction.Translate },
      };
      this.handlesGroup.add(standoff);
    }
  }

  private buildScrollbarGauge(): {
    thumb: THREE.Mesh;
    thumbMat: THREE.MeshStandardMaterial;
  } {
    const trackH = 0.285;
    const trackY = BOTTOM_SHELF_Y + ROW_SPACING * 1.44;
    const trackX = RIGHT_PILLAR_X + 0.021;
    const trackZ = SHELF_DEPTH * 0.5 + 0.002;

    const channel = new THREE.Mesh(
      new THREE.BoxGeometry(0.011, trackH + 0.008, 0.005),
      new THREE.MeshStandardMaterial({
        color: 0x090d16,
        roughness: 0.7,
        metalness: 0.3,
      }),
    );
    channel.position.set(trackX, trackY, trackZ);
    channel.xb = { pointerEvents: 'none' };
    this.add(channel);

    const thumbMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: new THREE.Color(0x0ea5e9),
      emissiveIntensity: 2.0,
      roughness: 0.2,
    });
    const thumb = new THREE.Mesh(
      new THREE.BoxGeometry(0.008, trackH, 0.007),
      thumbMat,
    );
    thumb.position.set(trackX, trackY, trackZ + 0.0025);
    thumb.xb = { pointerEvents: 'none' };
    this.add(thumb);

    return { thumb, thumbMat };
  }

  /** Returns local-space box collider specs for Cannon-ES static physics sync. */
  getPhysicsColliderSpecs(): LocalBoxColliderSpec[] {
    return [
      // Bottom plinth
      {
        offset: new THREE.Vector3(0, 0.013, 0),
        halfExtents: new THREE.Vector3(TOTAL_FRAME_W * 0.52, 0.015, SHELF_DEPTH * 0.56),
      },
      // Backplate
      {
        offset: new THREE.Vector3(0, CROWN_Y * 0.5 + 0.01, -SHELF_DEPTH * 0.5 + 0.008),
        halfExtents: new THREE.Vector3(TOTAL_FRAME_W * 0.5, CROWN_Y * 0.5, 0.012),
      },
      // Left pillar
      {
        offset: new THREE.Vector3(LEFT_PILLAR_X, CROWN_Y * 0.5 + 0.01, 0),
        halfExtents: new THREE.Vector3(LEFT_PILLAR_W * 0.5, CROWN_Y * 0.5, SHELF_DEPTH * 0.5),
      },
      // Right pillar
      {
        offset: new THREE.Vector3(RIGHT_PILLAR_X, CROWN_Y * 0.5 + 0.01, 0),
        halfExtents: new THREE.Vector3(RIGHT_PILLAR_W * 0.5, CROWN_Y * 0.5, SHELF_DEPTH * 0.5),
      },
      // Top crown cap
      {
        offset: new THREE.Vector3(0, CROWN_Y + 0.012, 0.004),
        halfExtents: new THREE.Vector3(TOTAL_FRAME_W * 0.52, 0.014, SHELF_DEPTH * 0.54),
      },
      // Utility bay shelf
      {
        offset: new THREE.Vector3(BAY_CENTER_X, UTILITY_SHELF_Y - 0.007, 0.002),
        halfExtents: new THREE.Vector3(BAY_INNER_W * 0.5, 0.008, SHELF_DEPTH * 0.45),
      },
      // 3 main scrollable shelves
      {
        offset: new THREE.Vector3(BAY_CENTER_X, TOP_MAIN_SHELF_Y - 0.006, 0.002),
        halfExtents: new THREE.Vector3(BAY_INNER_W * 0.5, 0.007, SHELF_DEPTH * 0.45),
      },
      {
        offset: new THREE.Vector3(BAY_CENTER_X, MID_SHELF_Y - 0.006, 0.002),
        halfExtents: new THREE.Vector3(BAY_INNER_W * 0.5, 0.007, SHELF_DEPTH * 0.45),
      },
      {
        offset: new THREE.Vector3(BAY_CENTER_X, BOTTOM_SHELF_Y - 0.006, 0.002),
        halfExtents: new THREE.Vector3(BAY_INNER_W * 0.5, 0.007, SHELF_DEPTH * 0.45),
      },
      // Lower-right Delete ROM tray platform
      {
        offset: new THREE.Vector3(RIGHT_PILLAR_X + 0.098, 0.013, 0.018),
        halfExtents: new THREE.Vector3(0.08, 0.014, 0.078),
      },
      // Upper-left Memory Card Storage Bay housing
      {
        offset: new THREE.Vector3(MEM_BAY_CENTER_X, MEM_BAY_BASE_Y + 0.088, MEM_BAY_Z),
        halfExtents: new THREE.Vector3(0.082, 0.092, 0.045),
      },
    ];
  }

  getTotalRomCount(): number {
    return this.totalRomCount;
  }

  setRomCount(count: number): void {
    this.totalRomCount = Math.max(0, count);
    const totalRows = Math.ceil(this.totalRomCount / BOOKSHELF_COLS);
    this.maxScrollRow = Math.max(0, totalRows - BOOKSHELF_VISIBLE_ROWS);
    this.targetScrollRow = THREE.MathUtils.clamp(
      this.targetScrollRow,
      0,
      this.maxScrollRow,
    );
    this.displayScrollRow = THREE.MathUtils.clamp(
      this.displayScrollRow,
      0,
      this.maxScrollRow,
    );
  }

  stepScroll(rowDelta: number): void {
    const prev = this.targetScrollRow;
    const snapped = Math.round(this.targetScrollRow) + rowDelta;
    this.targetScrollRow = THREE.MathUtils.clamp(snapped, 0, this.maxScrollRow);
    this.scrollWheel.nudgeSpin(rowDelta);
    if (this.targetScrollRow !== prev) {
      this.callbacks.onScrollTick(rowDelta < 0);
    } else {
      this.callbacks.onButtonClick();
    }
  }

  scrollBy(deltaRows: number): void {
    if (this.maxScrollRow <= 0) return;
    const prevRounded = Math.round(this.targetScrollRow);
    this.targetScrollRow = THREE.MathUtils.clamp(
      this.targetScrollRow + deltaRows,
      0,
      this.maxScrollRow,
    );
    const nextRounded = Math.round(this.targetScrollRow);
    if (nextRounded !== prevRounded) {
      this.callbacks.onScrollTick(deltaRows < 0);
    }
  }

  isHoveredForThumbstick(): boolean {
    return this.scrollSurface.hovered;
  }

  /** Gets local-space slot transform inside the bookshelf for PC LINK STREAM. */
  getPcLinkLocalTransform(posOut: THREE.Vector3, quatOut: THREE.Quaternion): void {
    posOut.copy(this.pcLinkAnchor.position);
    quatOut.copy(this.pcLinkAnchor.quaternion);
  }

  /** Gets local-space slot transform inside the bookshelf for NETPLAY LINK. */
  getNetplayLocalTransform(posOut: THREE.Vector3, quatOut: THREE.Quaternion): void {
    posOut.copy(this.netplayAnchor.position);
    quatOut.copy(this.netplayAnchor.quaternion);
  }

  /** Gets world-space home transform for PC LINK STREAM. */
  getPcLinkWorldTransform(posOut: THREE.Vector3, quatOut: THREE.Quaternion): void {
    this.updateMatrixWorld(true);
    this.pcLinkAnchor.getWorldPosition(posOut);
    this.pcLinkAnchor.getWorldQuaternion(quatOut);
  }

  /** Gets world-space home transform for NETPLAY LINK. */
  getNetplayWorldTransform(posOut: THREE.Vector3, quatOut: THREE.Quaternion): void {
    this.updateMatrixWorld(true);
    this.netplayAnchor.getWorldPosition(posOut);
    this.netplayAnchor.getWorldQuaternion(quatOut);
  }

  /**
   * Computes local-space slot coordinates for a scrollable ROM cartridge at
   * `romIndex` (0-based across all non-utility cartridges). Also returns whether
   * the cartridge is within the visible 3x3 display window and its edge reveal scale.
   */
  getRomSlotLocalTransform(
    romIndex: number,
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ): { visible: boolean; edgeScale: number } {
    const col = romIndex % BOOKSHELF_COLS;
    const row = Math.floor(romIndex / BOOKSHELF_COLS);
    const visualRow = row - this.displayScrollRow; // 0 = top row, 1 = mid, 2 = bottom

    const x = BAY_CENTER_X + (col - 1) * COL_SPACING;
    const y = TOP_MAIN_SHELF_Y - visualRow * ROW_SPACING + 0.004;
    const z = 0.008;

    posOut.set(x, y, z);
    quatOut.copy(_shelfTiltQuat);

    const visible = visualRow >= -0.35 && visualRow <= 2.35;
    let edgeScale = 1;
    if (visualRow < 0) {
      edgeScale = THREE.MathUtils.clamp(1 + visualRow / 0.35, 0.05, 1);
    } else if (visualRow > 2) {
      edgeScale = THREE.MathUtils.clamp(1 - (visualRow - 2) / 0.35, 0.05, 1);
    }
    return { visible, edgeScale };
  }

  /** Computes world-space target transform for a scrollable ROM cartridge. */
  getRomSlotWorldTransform(
    romIndex: number,
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ): { visible: boolean } {
    const res = this.getRomSlotLocalTransform(romIndex, _tmpVec, _tmpQuat);
    // Clamp recalled cartridges to nearest visible slot edge if scrolled away
    if (!res.visible) {
      const col = romIndex % BOOKSHELF_COLS;
      const row = Math.floor(romIndex / BOOKSHELF_COLS);
      const clampedVisualRow = row < this.displayScrollRow ? 0 : 2;
      _tmpVec.set(
        BAY_CENTER_X + (col - 1) * COL_SPACING,
        TOP_MAIN_SHELF_Y - clampedVisualRow * ROW_SPACING + 0.004,
        0.008,
      );
    }
    this.updateMatrixWorld(true);
    posOut.copy(_tmpVec).applyMatrix4(this.matrixWorld);
    this.getWorldQuaternion(quatOut).multiply(_tmpQuat);
    return { visible: res.visible };
  }

  /**
   * Virtualizes and smoothly positions all seated ROM cartridges inside the 3x3
   * scrollable display window (and pins PC LINK STREAM in the Top Utility Bay).
   * Off-screen ROM cartridges have `visible = false` and `pointerEvents = 'none'`
   * so libraries of 50+ ROMs stay locked at 90Hz.
   */
  syncVirtualCartridges(
    romCartridges: readonly Cartridge[],
    pcLinkCartridge: Cartridge | null,
    playLockSuppressed: boolean,
  ): void {
    // 1. Pinned Top Utility Bay -> PC LINK STREAM
    if (pcLinkCartridge && pcLinkCartridge.state === 'rack') {
      if (pcLinkCartridge.parent !== this) {
        this.attach(pcLinkCartridge);
      }
      this.getPcLinkLocalTransform(_tmpVec, _tmpQuat);
      pcLinkCartridge.setShelfSlotTarget(_tmpVec, _tmpQuat, true, 1, playLockSuppressed);
    }

    // 2. Scrollable 3x3 Main Bay -> All ROM Cartridges (virtualized)
    for (let i = 0; i < romCartridges.length; i++) {
      const cart = romCartridges[i];
      if (cart.state !== 'rack') continue;

      if (cart.parent !== this) {
        this.attach(cart);
      }
      const { visible, edgeScale } = this.getRomSlotLocalTransform(
        i,
        _tmpVec,
        _tmpQuat,
      );
      cart.setShelfSlotTarget(
        _tmpVec,
        _tmpQuat,
        visible,
        edgeScale,
        playLockSuppressed,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Expandable Upper-Left Memory Card Storage Bay (Unlimited Paged Cards)
  // ---------------------------------------------------------------------------

  private redrawMemBayHeader(): void {
    const totalPages = Math.max(
      1,
      Math.ceil(this.totalMemCardCount / MEM_BAY_PER_PAGE),
    );
    const key = `${this.totalMemCardCount}|${this.memCardPage}|${totalPages}`;
    if (key === this.lastMemHeaderKey) return;
    this.lastMemHeaderKey = key;

    const c = this.memBayHeaderCanvas;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#090e1a';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = '#14b8a6';
    ctx.lineWidth = 4;
    ctx.strokeRect(3, 3, c.width - 6, c.height - 6);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f8fafc';
    ctx.font = '900 26px monospace';
    ctx.fillText('MEM CARDS', c.width / 2, 28);

    ctx.fillStyle = '#2dd4bf';
    ctx.font = '800 20px monospace';
    const sub =
      totalPages > 1
        ? `${this.totalMemCardCount} CARDS • P${this.memCardPage + 1}/${totalPages}`
        : `${this.totalMemCardCount} VAULT SLOTS`;
    ctx.fillText(sub, c.width / 2, 60);

    this.memBayHeaderTex.needsUpdate = true;
  }

  stepMemoryCardPage(delta: number): void {
    const totalPages = Math.max(
      1,
      Math.ceil(this.totalMemCardCount / MEM_BAY_PER_PAGE),
    );
    const next = (this.memCardPage + delta + totalPages) % totalPages;
    if (next !== this.memCardPage) {
      this.memCardPage = next;
      this.callbacks.onScrollTick(delta < 0);
      this.redrawMemBayHeader();
    } else {
      this.callbacks.onButtonClick();
    }
  }

  /** Jumps the Memory Card bay to the page showing `cardIndex` (e.g., after "+ NEW CARD"). */
  revealMemoryCardIndex(cardIndex: number): void {
    const page = Math.floor(Math.max(0, cardIndex) / MEM_BAY_PER_PAGE);
    if (page !== this.memCardPage) {
      this.memCardPage = page;
      this.redrawMemBayHeader();
    }
  }

  getMemoryCardSlotLocalTransform(
    cardIndex: number,
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ): { visible: boolean } {
    const page = Math.floor(cardIndex / MEM_BAY_PER_PAGE);
    const slotInPage = cardIndex % MEM_BAY_PER_PAGE;
    const col = slotInPage % MEM_BAY_COLS; // 0 = left, 1 = right
    const rowFromTop = Math.floor(slotInPage / MEM_BAY_COLS); // 0 = top tray .. 3 = bottom tray
    const trayIdx = MEM_BAY_ROWS - 1 - rowFromTop;

    const localInBayX = (col === 0 ? -1 : 1) * 0.032;
    const localInBayY = 0.015 + trayIdx * 0.035;
    const localInBayZ = 0.014;

    // Rotate bay-local offset by the bay's +0.14 rad Y yaw
    const cosY = Math.cos(0.14);
    const sinY = Math.sin(0.14);
    const rx = localInBayX * cosY + localInBayZ * sinY;
    const rz = -localInBayX * sinY + localInBayZ * cosY;

    posOut.set(
      MEM_BAY_CENTER_X + rx,
      MEM_BAY_BASE_Y + localInBayY,
      MEM_BAY_Z + rz,
    );
    quatOut.copy(_memCardBayQuat);
    return { visible: page === this.memCardPage };
  }

  getMemoryCardSlotWorldTransform(
    cardIndex: number,
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ): { visible: boolean } {
    const res = this.getMemoryCardSlotLocalTransform(cardIndex, _tmpVec, _tmpQuat);
    this.updateMatrixWorld(true);
    posOut.copy(_tmpVec).applyMatrix4(this.matrixWorld);
    this.getWorldQuaternion(quatOut).multiply(_tmpQuat);
    return res;
  }

  /** Seats & virtualizes all shelved Memory Cards in the upper-left bay. */
  syncMemoryCards(
    cards: readonly MemoryCard[],
    playLockSuppressed: boolean,
  ): void {
    const totalPages = Math.max(1, Math.ceil(cards.length / MEM_BAY_PER_PAGE));
    if (this.memCardPage >= totalPages) {
      this.memCardPage = Math.max(0, totalPages - 1);
    }
    if (cards.length !== this.totalMemCardCount) {
      this.totalMemCardCount = cards.length;
      this.redrawMemBayHeader();
    }
    const showPaging = totalPages > 1;
    if (this.memPagePrevBtn.visible !== showPaging) {
      this.memPagePrevBtn.visible = showPaging;
      this.memPageNextBtn.visible = showPaging;
    }

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      if (card.state !== 'shelf') continue;
      if (card.parent !== this) {
        this.attach(card);
      }
      const { visible } = this.getMemoryCardSlotLocalTransform(
        i,
        _tmpVec,
        _tmpQuat,
      );
      card.setShelfSlotTarget(_tmpVec, _tmpQuat, visible, playLockSuppressed);
    }
  }

  /** Polls XR controller thumbsticks when pointing at the bookshelf for smooth scrolling. */
  private pollHoverThumbstick(dt: number): void {
    if (!this.scrollSurface.hovered || this.maxScrollRow <= 0) return;

    const session = xb.core.renderer?.xr?.getSession?.();
    if (!session) return;

    let axisY = 0;
    for (const source of session.inputSources) {
      const gp = source.gamepad;
      if (!gp || !gp.axes) continue;
      // Quest Touch thumbstick Y is typically axes[3] (fallback to axes[1])
      const y =
        gp.axes.length >= 4 && Math.abs(gp.axes[3]) > 0.16
          ? gp.axes[3]
          : gp.axes.length >= 2 && Math.abs(gp.axes[1]) > 0.16
            ? gp.axes[1]
            : 0;
      if (Math.abs(y) > Math.abs(axisY)) {
        axisY = y;
      }
    }

    if (Math.abs(axisY) > 0.18) {
      this.scrollBy(axisY * 3.8 * dt);
      this.scrollWheel.nudgeSpin(axisY * 3.8 * dt);
      this.thumbstickCooldown -= dt;
      if (this.thumbstickCooldown <= 0) {
        this.thumbstickCooldown = 0.22;
      }
    }
  }

  private updateScrollbarGauge(): void {
    const trackH = 0.285;
    const trackCenterY = BOTTOM_SHELF_Y + ROW_SPACING * 1.44;
    const totalRows = Math.max(
      BOOKSHELF_VISIBLE_ROWS,
      Math.ceil(this.totalRomCount / BOOKSHELF_COLS),
    );
    const thumbRatio = THREE.MathUtils.clamp(
      BOOKSHELF_VISIBLE_ROWS / totalRows,
      0.16,
      1.0,
    );
    const thumbH = trackH * thumbRatio;
    this.scrollbarThumb.scale.y = thumbRatio;

    const travel = trackH - thumbH;
    const t =
      this.maxScrollRow > 0
        ? THREE.MathUtils.clamp(this.displayScrollRow / this.maxScrollRow, 0, 1)
        : 0;
    // t = 0 at top of track, t = 1 at bottom of track
    this.scrollbarThumb.position.y = trackCenterY + travel * 0.5 - t * travel;
    this.scrollbarThumbMat.emissiveIntensity =
      this.maxScrollRow > 0 ? 2.1 : 0.7;
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);

    this.pollHoverThumbstick(dt);

    // Smooth exponential scroll damping
    this.displayScrollRow = THREE.MathUtils.damp(
      this.displayScrollRow,
      this.targetScrollRow,
      14,
      dt,
    );
    if (Math.abs(this.displayScrollRow - this.targetScrollRow) < 0.001) {
      this.displayScrollRow = this.targetScrollRow;
    }

    const rounded = Math.round(this.displayScrollRow);
    if (rounded !== this.lastTickRow) {
      this.lastTickRow = rounded;
    }

    this.updateScrollbarGauge();
  }

  dispose(): void {
    window.removeEventListener('wheel', this.onWheelBound);
    this.sdLoaderDock.dispose();
    this.deleteTrashZone.dispose();
    this.scrollUpBtn.dispose();
    this.scrollDownBtn.dispose();
    this.recallBtn.dispose();
    this.newCardBtn.dispose();
    this.memPagePrevBtn.dispose();
    this.memPageNextBtn.dispose();
    this.scrollWheel.dispose();
    this.utilityHeaderTex.dispose();
    this.libraryHeaderTex.dispose();
    this.memBayHeaderTex.dispose();
    disposeObject3DResources(this);
  }
}
