import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { CartridgePhysicsBodyHandle } from '../physics/CartridgePhysicsWorld.ts';
import { createContactShadowPlane } from '../textures/ContactShadowFactory.ts';
import {
  createCartridgeFrontTexture,
  createCartridgeSpineTexture,
  drawCartridgeFrontArt,
} from '../textures/ProceduralTextures.ts';
import type { CartridgeSpec, CartridgeState } from '../types.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';

const IDLE_TICK_INTERVAL = 1 / 15; // 15Hz throttle for PCB LED pulsing & idle rack hover
const VEL_HISTORY_LEN = 6;
const AUTO_RECALL_FLOOR_Y = -0.5;
const SHELF_GENTLE_SNAP_RADIUS = 0.1;
const SHELF_GENTLE_SNAP_MAX_SPEED = 0.65;

const _cartWorldPos = new THREE.Vector3();
const _cartWorldQuat = new THREE.Quaternion();
const _targetWorldPos = new THREE.Vector3();
const _targetWorldQuat = new THREE.Quaternion();
const _homeWorldPos = new THREE.Vector3();
const _homeWorldQuat = new THREE.Quaternion();
const _bodyWorldPos = new THREE.Vector3();
const _bodyWorldQuat = new THREE.Quaternion();
const _offsetVec = new THREE.Vector3();
const _linVel = new THREE.Vector3();
const _angVel = new THREE.Vector3();
const _qDelta = new THREE.Quaternion();
const _qOldInv = new THREE.Quaternion();
const _uprightQuat = new THREE.Quaternion();

interface VelocitySample {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  dt: number;
}

export interface CartridgeCallbacks {
  getSlotWorldPosition: (out: THREE.Vector3) => THREE.Vector3;
  getSlotDeskLocalTransform: (
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ) => void;
  getHomeWorldTransform: (
    cartridge: Cartridge,
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ) => void;
  isSlotAvailable: (requester: Cartridge) => boolean;
  isOverTrashZone: (worldPos: THREE.Vector3) => boolean;
  onAttachToWorld: (cartridge: Cartridge) => void;
  onAttachToDesk: (cartridge: Cartridge) => void;
  onArrivedAtShelf: (cartridge: Cartridge) => void;
  onProximityUpdate: (cartridge: Cartridge, withinSnapZone: boolean) => void;
  onHeldWorldPosition?: (cartridge: Cartridge, worldPos: THREE.Vector3) => void;
  onHeldReleased?: (cartridge: Cartridge) => void;
  onDroppedInTrashZone?: (cartridge: Cartridge) => void;
  /** Fires strictly once when the cartridge's physics body enters the console's magnetic trigger area. */
  onMagneticTriggerEnter?: (cartridge: Cartridge) => void;
  onSnappedIn: (cartridge: Cartridge) => void;
  onRemovedFromSlot: (cartridge: Cartridge) => void;
  onAutoRecalled?: (cartridge: Cartridge) => void;
}

export const SNAP_ZONE_RADIUS = 0.125;

/**
 * Grabbable 3D retro game cartridge built as a multi-part composite model
 * tailored to its console hardware family (SNES, GBA, GBC Atomic Purple,
 * Mega Drive, NES Classic Grey, or Translucent Purple PC Link module).
 *
 * Supports:
 * - Clean KINEMATIC seating inside the virtualized Bookshelf or Console Slot
 * - 6-frame linear + angular velocity tracking while grabbed
 * - Full DYNAMIC rigid-body throw & collision physics (`cannon-es`) upon release
 * - Automatic magnetic recall if dropped below y = -0.5m
 */
export class Cartridge extends xb.Script {
  readonly spec: CartridgeSpec;
  state: CartridgeState = 'rack';

  private readonly callbacks: CartridgeCallbacks;
  private readonly frontTex: THREE.CanvasTexture;
  private readonly frontCanvas: HTMLCanvasElement;
  private readonly spineTex: THREE.CanvasTexture;
  private readonly dims: { w: number; h: number; d: number };

  private readonly homeLocalPos = new THREE.Vector3();
  private readonly homeLocalQuat = new THREE.Quaternion();
  private readonly animStartPos = new THREE.Vector3();
  private readonly animStartQuat = new THREE.Quaternion();
  private readonly animTargetPos = new THREE.Vector3();
  private readonly animTargetQuat = new THREE.Quaternion();

  private physicsHandle: CartridgePhysicsBodyHandle | null = null;
  private readonly velSamples: VelocitySample[] = [];
  private velSampleCount = 0;
  private velWriteIdx = 0;

  private animProgress = 1;
  private ejectVelocityY = 0;
  private ejectBaseY = 0;
  private hovered = false;
  private pcbLedMat: THREE.MeshStandardMaterial | null = null;
  private contactShadow!: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private spawnScale = 1;
  private shelfEdgeScale = 1;
  private elapsed = 0;
  private idleThrottleAccum = 0;
  private inMagneticTriggerZone = false;
  private disposed = false;

  constructor(
    spec: CartridgeSpec,
    callbacks: CartridgeCallbacks,
    animateSpawn = false,
  ) {
    super();
    this.spec = spec;
    this.callbacks = callbacks;
    this.name = `Cartridge_${spec.id}`;
    this.spawnScale = animateSpawn ? 0.05 : 1;
    if (animateSpawn) {
      this.scale.setScalar(this.spawnScale);
    }

    this.dims =
      spec.style === 'gba'
        ? { w: 0.098, h: 0.07, d: 0.017 }
        : spec.style === 'gbc'
          ? { w: 0.088, h: 0.082, d: 0.017 }
          : spec.style === 'nes'
            ? { w: 0.114, h: 0.096, d: 0.02 }
            : spec.style === 'megadrive'
              ? { w: 0.106, h: 0.086, d: 0.02 }
              : spec.style === 'pclink'
                ? { w: 0.108, h: 0.084, d: 0.021 }
                : { w: 0.118, h: 0.082, d: 0.021 };

    for (let i = 0; i < VEL_HISTORY_LEN; i++) {
      this.velSamples.push({
        pos: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        dt: 1 / 90,
      });
    }

    this.xb = {
      manipulation: {
        actions: {
          translate: {
            faceCamera: false,
            minDistance: 0.16,
            maxDistance: 2.2,
          },
        },
      },
    };

    this.frontTex = createCartridgeFrontTexture(spec);
    this.frontCanvas = this.frontTex.image as HTMLCanvasElement;
    this.spineTex = createCartridgeSpineTexture(spec);

    this.buildCompositeGeometry();

    if (spec.coverBlob) {
      void this.applyCoverBlob(spec.coverBlob);
    }
  }

  getPhysicsHalfExtents(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.dims.w * 0.5, this.dims.h * 0.48, this.dims.d * 0.5);
  }

  getCenterOffsetY(): number {
    return this.dims.h * 0.48;
  }

  attachPhysicsHandle(handle: CartridgePhysicsBodyHandle): void {
    this.physicsHandle = handle;
    this.syncBodyKinematic(false);
  }

  private buildCompositeGeometry(): void {
    const spec = this.spec;
    const dims = this.dims;
    const isTranslucent = Boolean(spec.translucent);

    const shellMat = isTranslucent
      ? new THREE.MeshPhysicalMaterial({
          color: spec.shellColor,
          roughness: 0.14,
          metalness: 0.05,
          clearcoat: 1.0,
          clearcoatRoughness: 0.12,
          transparent: true,
          opacity: 0.56,
          depthWrite: false,
        })
      : new THREE.MeshStandardMaterial({
          color: spec.shellColor,
          roughness: spec.style === 'megadrive' ? 0.68 : 0.48,
          metalness: 0.08,
        });

    const accentTrimMat = new THREE.MeshStandardMaterial({
      color:
        spec.style === 'snes' || spec.style === 'nes' ? 0x8f96a3 : 0x11131a,
      roughness: 0.42,
      metalness: 0.28,
    });

    const goldContactMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.22,
      metalness: 0.94,
    });

    // 1. Primary main body shell
    const mainBody = new THREE.Mesh(
      new THREE.BoxGeometry(dims.w, dims.h * 0.84, dims.d),
      shellMat,
    );
    mainBody.position.y = dims.h * 0.42 + 0.008;
    if (isTranslucent) mainBody.renderOrder = 3;
    this.add(mainBody);

    // Lightweight pre-rendered radial contact shadow resting under cartridge base
    this.contactShadow = createContactShadowPlane(
      dims.w * 1.18,
      dims.d * 2.1,
      0.48,
      'rect',
    );
    this.contactShadow.position.set(0, 0.0008, 0);
    this.add(this.contactShadow);

    // 2. Lower connector shroud + visible gold edge PCB fingers
    const connectorShroud = new THREE.Mesh(
      new THREE.BoxGeometry(dims.w * 0.86, 0.012, dims.d * 0.86),
      accentTrimMat,
    );
    connectorShroud.position.y = 0.006;
    this.add(connectorShroud);

    const goldPins = new THREE.Mesh(
      new THREE.BoxGeometry(dims.w * 0.72, 0.0045, dims.d * 0.24),
      goldContactMat,
    );
    goldPins.position.y = 0.0025;
    this.add(goldPins);

    // 3. Console-specific top silhouette & tactile details
    if (spec.style === 'snes') {
      const topCrest = new THREE.Mesh(
        new THREE.BoxGeometry(dims.w * 0.78, 0.012, dims.d * 0.94),
        shellMat,
      );
      topCrest.position.y = dims.h * 0.84 + 0.011;
      this.add(topCrest);

      const ribGeo = new THREE.BoxGeometry(0.004, 0.014, dims.d + 0.0022);
      for (const side of [-1, 1]) {
        for (let r = 0; r < 3; r++) {
          const rib = new THREE.Mesh(ribGeo, accentTrimMat);
          rib.position.set(
            side * (dims.w * 0.44 - r * 0.0065),
            dims.h * 0.78,
            0,
          );
          this.add(rib);
        }
      }
    } else if (spec.style === 'gba') {
      const topLip = new THREE.Mesh(
        new THREE.BoxGeometry(dims.w * 1.04, 0.011, dims.d * 1.12),
        shellMat,
      );
      topLip.position.y = dims.h * 0.84 + 0.01;
      this.add(topLip);

      const railGeo = new THREE.BoxGeometry(
        0.007,
        dims.h * 0.72,
        dims.d + 0.0024,
      );
      for (const side of [-1, 1]) {
        const rail = new THREE.Mesh(railGeo, accentTrimMat);
        rail.position.set(side * (dims.w / 2 - 0.002), dims.h * 0.44, 0);
        this.add(rail);
      }
    } else if (spec.style === 'gbc') {
      const topBulge = new THREE.Mesh(
        new THREE.BoxGeometry(dims.w * 0.96, 0.012, dims.d * 1.05),
        shellMat,
      );
      topBulge.position.y = dims.h * 0.84 + 0.01;
      topBulge.renderOrder = 3;
      this.add(topBulge);

      const pcb = new THREE.Mesh(
        new THREE.BoxGeometry(dims.w * 0.82, dims.h * 0.72, 0.003),
        new THREE.MeshStandardMaterial({
          color: 0x164e3b,
          roughness: 0.42,
          metalness: 0.3,
        }),
      );
      pcb.position.set(0, dims.h * 0.43 + 0.004, 0);
      pcb.renderOrder = 1;
      this.add(pcb);

      const battery = new THREE.Mesh(
        new THREE.CylinderGeometry(0.012, 0.012, 0.0045, 20),
        new THREE.MeshStandardMaterial({
          color: 0xe2e8f0,
          roughness: 0.2,
          metalness: 0.92,
        }),
      );
      battery.rotation.x = Math.PI / 2;
      battery.position.set(0.018, dims.h * 0.64, 0.001);
      battery.renderOrder = 2;
      this.add(battery);
    } else if (spec.style === 'nes') {
      const topBar = new THREE.Mesh(
        new THREE.BoxGeometry(dims.w, 0.012, dims.d),
        shellMat,
      );
      topBar.position.y = dims.h * 0.84 + 0.011;
      this.add(topBar);

      const gripChannel = new THREE.Mesh(
        new THREE.BoxGeometry(0.016, dims.h * 0.84, dims.d + 0.002),
        accentTrimMat,
      );
      gripChannel.position.set(-dims.w * 0.38, dims.h * 0.44 + 0.006, 0);
      this.add(gripChannel);
    } else if (spec.style === 'megadrive') {
      const crownCyl = new THREE.Mesh(
        new THREE.CylinderGeometry(
          dims.d * 0.48,
          dims.d * 0.48,
          dims.w * 0.92,
          16,
        ),
        shellMat,
      );
      crownCyl.rotation.z = Math.PI / 2;
      crownCyl.position.y = dims.h * 0.84 + 0.008;
      this.add(crownCyl);

      const fluteGeo = new THREE.BoxGeometry(0.003, 0.003, dims.d + 0.002);
      for (const side of [-1, 1]) {
        for (let f = 0; f < 5; f++) {
          const flute = new THREE.Mesh(fluteGeo, accentTrimMat);
          flute.position.set(
            side * (dims.w / 2 + 0.0005),
            0.024 + f * 0.01,
            0,
          );
          this.add(flute);
        }
      }
    } else if (spec.style === 'pclink') {
      const topCap = new THREE.Mesh(
        new THREE.BoxGeometry(dims.w * 0.96, 0.011, dims.d * 0.96),
        shellMat,
      );
      topCap.position.y = dims.h * 0.84 + 0.01;
      topCap.renderOrder = 3;
      this.add(topCap);

      const pcbBoard = new THREE.Mesh(
        new THREE.BoxGeometry(dims.w * 0.84, dims.h * 0.74, 0.0032),
        new THREE.MeshStandardMaterial({
          color: 0x0e2a20,
          roughness: 0.4,
          metalness: 0.35,
        }),
      );
      pcbBoard.position.set(0, dims.h * 0.43 + 0.004, 0);
      pcbBoard.renderOrder = 1;
      this.add(pcbBoard);

      const icChip = new THREE.Mesh(
        new THREE.BoxGeometry(0.026, 0.026, 0.006),
        new THREE.MeshStandardMaterial({
          color: 0x111827,
          roughness: 0.3,
          metalness: 0.5,
        }),
      );
      icChip.position.set(0, dims.h * 0.46, 0);
      icChip.renderOrder = 2;
      this.add(icChip);

      this.pcbLedMat = new THREE.MeshStandardMaterial({
        color: 0xff6b1a,
        emissive: new THREE.Color(0xff6b1a),
        emissiveIntensity: 2.2,
        roughness: 0.2,
      });

      const traceConfigs: Array<[number, number, number, number]> = [
        [-0.024, dims.h * 0.62, 0.032, 0.003],
        [0.024, dims.h * 0.62, 0.032, 0.003],
        [-0.028, dims.h * 0.32, 0.0035, 0.028],
        [0.028, dims.h * 0.32, 0.0035, 0.028],
        [0, dims.h * 0.24, 0.052, 0.0035],
        [-0.034, dims.h * 0.72, 0.01, 0.006],
        [0.034, dims.h * 0.72, 0.01, 0.006],
      ];
      for (const [tx, ty, tw, th] of traceConfigs) {
        const trace = new THREE.Mesh(
          new THREE.BoxGeometry(tw, th, 0.0052),
          this.pcbLedMat,
        );
        trace.position.set(tx, ty, 0);
        trace.renderOrder = 2;
        this.add(trace);
      }
    }

    // 4. Front artwork label sticker
    const labelW = dims.w * (spec.style === 'nes' ? 0.68 : 0.78);
    const labelH = dims.h * 0.68;
    const labelOffsetX = spec.style === 'nes' ? 0.01 : 0;
    const frontLabel = new THREE.Mesh(
      new THREE.PlaneGeometry(labelW, labelH),
      new THREE.MeshStandardMaterial({
        map: this.frontTex,
        roughness: 0.28,
        metalness: 0.05,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    frontLabel.position.set(
      labelOffsetX,
      dims.h * 0.45 + 0.005,
      dims.d / 2 + 0.0008,
    );
    frontLabel.renderOrder = 4;
    this.add(frontLabel);

    // 5. Top spine label
    const spineW = dims.w * 0.76;
    const spineD = dims.d * 0.78;
    const topSpine = new THREE.Mesh(
      new THREE.PlaneGeometry(spineW, spineD),
      new THREE.MeshStandardMaterial({
        map: this.spineTex,
        roughness: 0.3,
        metalness: 0.05,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    topSpine.rotation.x = -Math.PI / 2;
    topSpine.position.set(
      0,
      dims.h * 0.84 + (spec.style === 'megadrive' ? 0.0185 : 0.0172),
      0,
    );
    topSpine.renderOrder = 4;
    this.add(topSpine);

    // 6. Back serial recess
    const backRecess = new THREE.Mesh(
      new THREE.BoxGeometry(dims.w * 0.64, dims.h * 0.42, 0.0015),
      accentTrimMat,
    );
    backRecess.position.set(0, dims.h * 0.48, -(dims.d / 2 + 0.0004));
    this.add(backRecess);
  }

  /**
   * Called each frame by `CartridgeBookshelf.syncVirtualCartridges()` for seated
   * (`state === 'rack'`) cartridges to drive smooth scrolling & 90Hz virtualization.
   */
  setShelfSlotTarget(
    localPos: THREE.Vector3,
    localQuat: THREE.Quaternion,
    isVisible: boolean,
    edgeScale: number,
    playLockSuppressed: boolean,
  ): void {
    this.homeLocalPos.copy(localPos);
    this.homeLocalQuat.copy(localQuat);
    this.shelfEdgeScale = edgeScale;

    if (this.state !== 'rack') return;

    this.visible = isVisible;
    const desiredPointer: 'none' | 'auto' =
      !isVisible || playLockSuppressed ? 'none' : 'auto';
    if (this.xb?.pointerEvents !== desiredPointer) {
      this.xb = { ...(this.xb ?? {}), pointerEvents: desiredPointer };
    }

    if (!isVisible) return;

    this.position.set(
      localPos.x,
      localPos.y + (this.hovered ? 0.01 : 0),
      localPos.z,
    );
    this.quaternion.copy(localQuat);
    this.scale.setScalar(this.spawnScale * edgeScale);
  }

  private syncBodyKinematic(collideable = false): void {
    if (!this.physicsHandle) return;
    this.updateMatrixWorld(true);
    this.getWorldPosition(_cartWorldPos);
    this.getWorldQuaternion(_cartWorldQuat);
    _offsetVec.set(0, this.getCenterOffsetY(), 0).applyQuaternion(_cartWorldQuat);
    _bodyWorldPos.copy(_cartWorldPos).add(_offsetVec);
    this.physicsHandle.setKinematic(_bodyWorldPos, _cartWorldQuat, collideable);
  }

  /**
   * Computes the world-space position of this cartridge's physics body center
   * (directly from cannon-es while dynamic, or synced kinematic body center while held).
   */
  private getPhysicsBodyWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    if (
      this.state === 'dynamic' &&
      this.physicsHandle?.readWorldTransform(out, _bodyWorldQuat)
    ) {
      return out;
    }
    this.getWorldPosition(_cartWorldPos);
    this.getWorldQuaternion(_cartWorldQuat);
    _offsetVec.set(0, this.getCenterOffsetY(), 0).applyQuaternion(_cartWorldQuat);
    return out.copy(_cartWorldPos).add(_offsetVec);
  }

  /**
   * Edge-triggered test checking whether this cartridge's physics body is
   * currently inside the console's magnetic trigger volume. Fires
   * `onMagneticTriggerEnter` ONLY on the rising edge when the physics body
   * crosses into the magnetic trigger area while the slot is available.
   */
  private evaluateMagneticTriggerEntry(autoSnapIfDynamic: boolean): boolean {
    const slotWorld = this.callbacks.getSlotWorldPosition(_targetWorldPos);
    const bodyPos = this.getPhysicsBodyWorldPosition(_bodyWorldPos);
    // Offset slightly down to cartridge connector pins while still anchored to physics body
    const dist = bodyPos.distanceTo(slotWorld);
    const withinZone =
      dist <= SNAP_ZONE_RADIUS + this.getCenterOffsetY() * 0.45 &&
      this.callbacks.isSlotAvailable(this);

    if (withinZone && !this.inMagneticTriggerZone) {
      this.inMagneticTriggerZone = true;
      this.callbacks.onMagneticTriggerEnter?.(this);
      if (autoSnapIfDynamic && this.state === 'dynamic') {
        this.callbacks.onProximityUpdate(this, false);
        this.snapIntoSlot();
        return true;
      }
    } else if (!withinZone && this.inMagneticTriggerZone) {
      this.inMagneticTriggerZone = false;
    }

    return withinZone;
  }

  private recordVelocitySample(dt: number): void {
    this.getWorldPosition(_cartWorldPos);
    this.getWorldQuaternion(_cartWorldQuat);

    const sample = this.velSamples[this.velWriteIdx];
    sample.pos.copy(_cartWorldPos);
    sample.quat.copy(_cartWorldQuat);
    sample.dt = Math.max(dt, 0.004);
    this.velWriteIdx = (this.velWriteIdx + 1) % VEL_HISTORY_LEN;
    if (this.velSampleCount < VEL_HISTORY_LEN) {
      this.velSampleCount++;
    }
  }

  private computeReleaseVelocities(
    linOut: THREE.Vector3,
    angOut: THREE.Vector3,
  ): void {
    linOut.set(0, 0, 0);
    angOut.set(0, 0, 0);
    if (this.velSampleCount < 2) return;

    const newestIdx = (this.velWriteIdx - 1 + VEL_HISTORY_LEN) % VEL_HISTORY_LEN;
    const oldestIdx =
      this.velSampleCount < VEL_HISTORY_LEN
        ? 0
        : this.velWriteIdx;

    const newest = this.velSamples[newestIdx];
    const oldest = this.velSamples[oldestIdx];

    let totalDt = 0;
    for (let i = 1; i < this.velSampleCount; i++) {
      const idx = (oldestIdx + i) % VEL_HISTORY_LEN;
      totalDt += this.velSamples[idx].dt;
    }
    totalDt = Math.max(totalDt, 0.012);

    // Linear throw velocity with mild ergonomic throw boost for Quest 3 feel
    linOut
      .subVectors(newest.pos, oldest.pos)
      .divideScalar(totalDt)
      .multiplyScalar(1.12);

    // Angular spin velocity from quaternion delta over the window
    _qOldInv.copy(oldest.quat).invert();
    _qDelta.copy(newest.quat).multiply(_qOldInv).normalize();
    if (_qDelta.w < 0) {
      _qDelta.set(-_qDelta.x, -_qDelta.y, -_qDelta.z, -_qDelta.w);
    }
    const sinHalf = Math.hypot(_qDelta.x, _qDelta.y, _qDelta.z);
    if (sinHalf > 0.0005) {
      const angle = 2 * Math.atan2(sinHalf, _qDelta.w);
      const speed = angle / totalDt;
      angOut.set(
        (_qDelta.x / sinHalf) * speed,
        (_qDelta.y / sinHalf) * speed,
        (_qDelta.z / sinHalf) * speed,
      );
    }

    // Add natural subtle tumble spin proportional to fast throws when hand stayed level
    const linSpeed = linOut.length();
    if (linSpeed > 1.2 && angOut.length() < 1.2) {
      angOut.set(
        -linOut.z * 0.9,
        linOut.x * 0.65,
        linOut.x * 0.45,
      );
    }
  }

  /** Releases this cartridge into DYNAMIC rigid-body physics in world space. */
  launchDynamic(
    linearVel: THREE.Vector3,
    angularVel: THREE.Vector3,
  ): void {
    this.callbacks.onAttachToWorld(this);
    this.visible = true;
    this.scale.setScalar(1);
    this.state = 'dynamic';

    this.updateMatrixWorld(true);
    this.getWorldPosition(_cartWorldPos);
    this.getWorldQuaternion(_cartWorldQuat);

    if (this.physicsHandle) {
      _offsetVec
        .set(0, this.getCenterOffsetY(), 0)
        .applyQuaternion(_cartWorldQuat);
      _bodyWorldPos.copy(_cartWorldPos).add(_offsetVec);
      this.physicsHandle.launchDynamic(
        _bodyWorldPos,
        _cartWorldQuat,
        linearVel,
        angularVel,
      );
    }
  }

  ejectFromSlot(): void {
    if (this.state !== 'inserted' && this.state !== 'snapping') return;
    this.inMagneticTriggerZone = false;
    this.syncBodyKinematic(false);
    this.state = 'ejected';
    this.ejectBaseY = this.position.y;
    this.ejectVelocityY = 0.85;
  }

  /** Smoothly glides this cartridge back into its live home slot on the Bookshelf. */
  returnToRack(): void {
    this.inMagneticTriggerZone = false;
    this.syncBodyKinematic(false);
    this.callbacks.onAttachToWorld(this);
    this.visible = true;
    this.scale.setScalar(1);
    this.state = 'returning';
    this.animStartPos.copy(this.position);
    this.animStartQuat.copy(this.quaternion);
    this.animProgress = 0;
  }

  snapIntoSlot(): void {
    this.syncBodyKinematic(false);
    this.callbacks.onAttachToDesk(this);
    this.visible = true;
    this.scale.setScalar(1);
    this.callbacks.getSlotDeskLocalTransform(
      this.animTargetPos,
      this.animTargetQuat,
    );
    this.animStartPos.copy(this.position);
    this.animStartQuat.copy(this.quaternion);
    this.state = 'snapping';
    this.animProgress = 0;
  }

  onHoverEnter(): void {
    this.hovered = true;
  }

  onHoverExit(): void {
    this.hovered = false;
  }

  onObjectManipulate(event: xb.ManipulationEvent): void {
    if (event.action !== xb.ManipulationAction.Translate) return;
    event.stopPropagation();

    if (event.phase === 'start') {
      const wasInserted =
        this.state === 'inserted' || this.state === 'snapping';
      this.inMagneticTriggerZone = wasInserted;
      this.syncBodyKinematic(false);
      this.callbacks.onAttachToWorld(this);
      this.visible = true;
      this.scale.setScalar(1);
      this.state = 'held';
      this.velSampleCount = 0;
      this.velWriteIdx = 0;
      this.recordVelocitySample(1 / 90);
      if (wasInserted) {
        this.callbacks.onRemovedFromSlot(this);
      }
    } else if (event.phase === 'update') {
      this.syncBodyKinematic(false);
      this.getWorldPosition(_cartWorldPos);
      const canSnap = this.evaluateMagneticTriggerEntry(false);
      this.callbacks.onProximityUpdate(this, canSnap);
      this.callbacks.onHeldWorldPosition?.(this, _cartWorldPos);
    } else if (event.phase === 'end' || event.phase === 'cancel') {
      this.callbacks.onProximityUpdate(this, false);
      this.callbacks.onHeldReleased?.(this);
      if (!this.parent) return;

      this.syncBodyKinematic(false);
      this.getWorldPosition(_cartWorldPos);
      const withinTrigger = this.evaluateMagneticTriggerEntry(false);

      if (event.phase === 'end' && withinTrigger) {
        this.snapIntoSlot();
        return;
      }

      this.computeReleaseVelocities(_linVel, _angVel);
      const releaseSpeed = _linVel.length();

      // Check gentle drop near its own bookshelf home slot -> cleanly re-seat
      this.callbacks.getHomeWorldTransform(this, _homeWorldPos, _homeWorldQuat);
      const distToHome = _cartWorldPos.distanceTo(_homeWorldPos);
      if (
        distToHome <= SHELF_GENTLE_SNAP_RADIUS &&
        releaseSpeed <= SHELF_GENTLE_SNAP_MAX_SPEED &&
        !this.callbacks.isOverTrashZone(_cartWorldPos)
      ) {
        this.returnToRack();
        return;
      }

      // Check if dropped directly onto the Bookshelf's Delete ROM hazard bin
      if (this.callbacks.isOverTrashZone(_cartWorldPos)) {
        this.launchDynamic(_linVel.multiplyScalar(0.25), _angVel.multiplyScalar(0.25));
        this.callbacks.onDroppedInTrashZone?.(this);
        return;
      }

      // Otherwise release into full DYNAMIC rigid-body physics with throw velocity & spin!
      this.launchDynamic(_linVel, _angVel);
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.elapsed += dt;

    const showShadow = this.state === 'rack';
    if (this.contactShadow.visible !== showShadow) {
      this.contactShadow.visible = showShadow;
    }

    if (this.spawnScale < 0.999) {
      this.spawnScale = THREE.MathUtils.damp(this.spawnScale, 1, 10, dt);
      if (this.state === 'rack') {
        this.scale.setScalar(this.spawnScale * this.shelfEdgeScale);
      } else {
        this.scale.setScalar(this.spawnScale);
      }
    }

    if (this.state === 'held') {
      _uprightQuat.identity();
      this.quaternion.slerp(_uprightQuat, 1 - Math.exp(-8 * dt));
      this.recordVelocitySample(dt);
      this.getWorldPosition(_cartWorldPos);
      this.callbacks.onHeldWorldPosition?.(this, _cartWorldPos);
      return;
    }

    if (this.state === 'dynamic') {
      if (this.physicsHandle?.readWorldTransform(_bodyWorldPos, _bodyWorldQuat)) {
        // Convert physics box center back to bottom-center cartridge origin
        _offsetVec
          .set(0, -this.getCenterOffsetY(), 0)
          .applyQuaternion(_bodyWorldQuat);
        this.position.copy(_bodyWorldPos).add(_offsetVec);
        this.quaternion.copy(_bodyWorldQuat);

        // If a thrown/dynamic cartridge's physics body flies into the console's
        // magnetic trigger area, fire the heavy plastic click and magnetically snap it!
        if (this.evaluateMagneticTriggerEntry(true)) {
          return;
        }
      }

      // Auto-recall gently back to the shelf if a thrown cartridge falls below y = -0.5m
      if (this.position.y < AUTO_RECALL_FLOOR_Y) {
        this.returnToRack();
        this.callbacks.onAutoRecalled?.(this);
      }
      return;
    }

    if (this.state === 'snapping') {
      this.animProgress = Math.min(1, this.animProgress + dt * 5.8);
      const t = this.animProgress;
      const easeOut = 1 - Math.pow(1 - t, 3);

      const hoverOffset = Math.sin(t * Math.PI) * 0.025 * (1 - t);
      this.position.lerpVectors(this.animStartPos, this.animTargetPos, easeOut);
      this.position.y += hoverOffset;
      this.quaternion.slerpQuaternions(
        this.animStartQuat,
        this.animTargetQuat,
        easeOut,
      );

      if (this.animProgress >= 1) {
        this.position.copy(this.animTargetPos);
        this.quaternion.copy(this.animTargetQuat);
        this.state = 'inserted';
        this.callbacks.onSnappedIn(this);
      }
      return;
    }

    if (this.state === 'ejected') {
      const targetPopY = this.ejectBaseY + 0.082;
      const k = 120;
      const d = 14;
      const force = (targetPopY - this.position.y) * k - this.ejectVelocityY * d;
      this.ejectVelocityY += force * dt;
      this.position.y += this.ejectVelocityY * dt;
      return;
    }

    if (this.state === 'returning') {
      this.animProgress = Math.min(1, this.animProgress + dt * 3.8);
      const t = this.animProgress;
      const ease = 1 - Math.pow(1 - t, 3);

      // Track live bookshelf home transform in world space (even if shelf moved!)
      this.callbacks.getHomeWorldTransform(
        this,
        this.animTargetPos,
        this.animTargetQuat,
      );
      this.position.lerpVectors(this.animStartPos, this.animTargetPos, ease);
      this.position.y += Math.sin(t * Math.PI) * 0.065 * (1 - t);
      this.quaternion.slerpQuaternions(
        this.animStartQuat,
        this.animTargetQuat,
        ease,
      );

      if (this.animProgress >= 1) {
        this.state = 'rack';
        this.callbacks.onArrivedAtShelf(this);
      }
      return;
    }

    // Throttle non-critical PCB LED pulsing to 15Hz
    this.idleThrottleAccum += dt;
    if (this.idleThrottleAccum < IDLE_TICK_INTERVAL) return;
    this.idleThrottleAccum = 0;

    if (this.pcbLedMat) {
      const rate = this.state === 'inserted' ? 6.5 : 2.6;
      const base = this.state === 'inserted' ? 2.6 : 1.7;
      this.pcbLedMat.emissiveIntensity =
        base + Math.sin(this.elapsed * rate) * 0.7;
    }
  }

  async applyCoverBlob(blob: Blob): Promise<void> {
    if (this.disposed) return;

    if (typeof createImageBitmap === 'function') {
      let bitmap: ImageBitmap | null = null;
      try {
        bitmap = await createImageBitmap(blob);
        if (!this.disposed) {
          this.spec.coverBlob = blob;
          drawCartridgeFrontArt(this.frontCanvas, this.spec, bitmap);
          this.frontTex.needsUpdate = true;
        }
        return;
      } catch {
        // Fall through to HTMLImageElement fallback
      } finally {
        bitmap?.close();
      }
    }

    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode cover blob'));
        el.src = objectUrl;
      });
      if (!this.disposed) {
        this.spec.coverBlob = blob;
        drawCartridgeFrontArt(this.frontCanvas, this.spec, img);
        this.frontTex.needsUpdate = true;
      }
    } catch {
      // Keep stylized procedural fallback art intact
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.physicsHandle?.dispose();
    this.physicsHandle = null;
    this.frontTex.dispose();
    this.spineTex.dispose();
    disposeObject3DResources(this);
  }
}
