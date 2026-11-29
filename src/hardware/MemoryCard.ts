import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { CartridgePhysicsBodyHandle } from '../physics/CartridgePhysicsWorld.ts';
import { createContactShadowPlane } from '../textures/ContactShadowFactory.ts';
import {
  createMemoryCardTexture,
  drawMemoryCardLabel,
} from '../textures/ProceduralTextures.ts';
import type { MemoryCardId, StoredMemoryCardRecord } from '../types.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';

export const MEM_CARD_SNAP_RADIUS = 0.098;
const VEL_HISTORY_LEN = 6;
const AUTO_RECALL_FLOOR_Y = -0.5;
const SHELF_GENTLE_SNAP_RADIUS = 0.095;
const SHELF_GENTLE_SNAP_MAX_SPEED = 0.65;

export const MEM_CARD_WIDTH = 0.044;
export const MEM_CARD_HEIGHT = 0.0085;
export const MEM_CARD_DEPTH = 0.056;

export type MemoryCardState =
  | 'shelf'
  | 'held'
  | 'dynamic'
  | 'snapping'
  | 'inserted'
  | 'returning';

interface VelocitySample {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  dt: number;
}

export interface MemoryCardCallbacks {
  getSlotWorldPosition: (out: THREE.Vector3) => THREE.Vector3;
  getSlotDeskLocalTransform: (
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ) => void;
  getHomeWorldTransform: (
    card: MemoryCard,
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ) => void;
  isSlotAvailable: (requester: MemoryCard) => boolean;
  onAttachToWorld: (card: MemoryCard) => void;
  onAttachToDesk: (card: MemoryCard) => void;
  onArrivedAtShelf: (card: MemoryCard) => void;
  onProximityUpdate: (card: MemoryCard, withinSnapZone: boolean) => void;
  onInserted: (card: MemoryCard) => void;
  onRemoved: (card: MemoryCard) => void;
  onAutoRecalled?: (card: MemoryCard) => void;
}

const _cardWorldPos = new THREE.Vector3();
const _cardWorldQuat = new THREE.Quaternion();
const _slotWorldPos = new THREE.Vector3();
const _homeWorldPos = new THREE.Vector3();
const _homeWorldQuat = new THREE.Quaternion();
const _bodyWorldPos = new THREE.Vector3();
const _bodyWorldQuat = new THREE.Quaternion();
const _offsetVec = new THREE.Vector3();
const _linVel = new THREE.Vector3();
const _angVel = new THREE.Vector3();
const _qDelta = new THREE.Quaternion();
const _qOldInv = new THREE.Quaternion();
const _flatQuat = new THREE.Quaternion();

/**
 * Grabbable, throwable 3D Memory Card with full Cannon-ES rigid-body physics,
 * procedural CanvasTexture label showing card name & live active save count,
 * Bookshelf Memory Card Bay seating, and magnetic snapping into the center
 * Console Deck's front Memory Card Reader Slot.
 */
export class MemoryCard extends xb.Script {
  readonly cardId: MemoryCardId;
  readonly record: StoredMemoryCardRecord;
  readonly colorNumber: number;
  state: MemoryCardState = 'shelf';

  private readonly callbacks: MemoryCardCallbacks;
  private readonly labelTex: THREE.CanvasTexture;
  private readonly labelCanvas: HTMLCanvasElement;
  private readonly contactShadow: THREE.Mesh;
  private readonly animStartPos = new THREE.Vector3();
  private readonly animStartQuat = new THREE.Quaternion();
  private readonly animTargetPos = new THREE.Vector3();
  private readonly animTargetQuat = new THREE.Quaternion();

  private physicsHandle: CartridgePhysicsBodyHandle | null = null;
  private readonly velSamples: VelocitySample[] = [];
  private velSampleCount = 0;
  private velWriteIdx = 0;

  private saveCount: number;
  private animProgress = 1;
  private spawnScale = 1;
  private hovered = false;
  private disposed = false;

  constructor(
    record: StoredMemoryCardRecord,
    saveCount: number,
    callbacks: MemoryCardCallbacks,
    animateSpawn = false,
  ) {
    super();
    this.cardId = record.id;
    this.record = record;
    this.saveCount = saveCount;
    this.callbacks = callbacks;
    this.name = `MemoryCard_${record.id}`;

    const baseColor = new THREE.Color(record.colorHex);
    this.colorNumber = baseColor.getHex();
    const accentColor = baseColor.clone().lerp(new THREE.Color(0xffffff), 0.35);

    this.xb = {
      manipulation: {
        actions: {
          translate: {
            faceCamera: false,
            minDistance: 0.16,
            maxDistance: 2.0,
          },
        },
      },
    };

    for (let i = 0; i < VEL_HISTORY_LEN; i++) {
      this.velSamples.push({
        pos: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        dt: 1 / 90,
      });
    }

    const labelAsset = createMemoryCardTexture(
      record.label,
      record.colorHex,
      saveCount,
    );
    this.labelTex = labelAsset.texture;
    this.labelCanvas = labelAsset.canvas;

    const w = MEM_CARD_WIDTH;
    const h = MEM_CARD_HEIGHT;
    const d = MEM_CARD_DEPTH;

    // 1. Primary translucent retro Memory Card shell
    const shellMat = new THREE.MeshPhysicalMaterial({
      color: this.colorNumber,
      roughness: 0.18,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.15,
      transparent: true,
      opacity: 0.84,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), shellMat);
    body.position.y = h / 2;
    this.add(body);

    // Lightweight pre-rendered soft contact shadow underneath when resting on shelf
    this.contactShadow = createContactShadowPlane(
      w + 0.01,
      d + 0.01,
      0.38,
      'rect',
    );
    this.contactShadow.position.set(0, 0.0005, 0);
    this.add(this.contactShadow);

    // 2. Internal silicon SRAM chip visible softly through casing
    const sramChip = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.56, h * 0.42, d * 0.46),
      new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.4,
        metalness: 0.5,
      }),
    );
    sramChip.position.set(0, h * 0.5, -0.004);
    this.add(sramChip);

    // 3. Front gold connector pins (edge that slides into front console slot at -Z)
    const goldPins = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.72, h * 0.45, 0.0045),
      new THREE.MeshStandardMaterial({
        color: 0xfacc15,
        roughness: 0.22,
        metalness: 0.94,
      }),
    );
    goldPins.position.set(0, h * 0.48, -(d / 2 + 0.001));
    this.add(goldPins);

    // 4. Tactile rear grip ridges (+Z pull lip)
    const gripMat = new THREE.MeshStandardMaterial({
      color: accentColor,
      roughness: 0.35,
      metalness: 0.2,
    });
    for (let i = 0; i < 3; i++) {
      const ridge = new THREE.Mesh(
        new THREE.BoxGeometry(w * 0.78, 0.0018, 0.0024),
        gripMat,
      );
      ridge.position.set(0, h + 0.0008, d / 2 - 0.006 - i * 0.0045);
      this.add(ridge);
    }

    // 5. Procedural crisp top sticker showing card name & active save count
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 0.82, d * 0.62),
      new THREE.MeshStandardMaterial({
        map: this.labelTex,
        roughness: 0.26,
        metalness: 0.05,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    label.rotation.x = -Math.PI / 2;
    label.position.set(0, h + 0.0005, -0.005);
    this.add(label);

    // Generous grab proxy for easy hand pinch / controller ray / mouse drag
    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.016, 0.028, d + 0.016),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.y = 0.01;
    this.add(hitProxy);

    if (animateSpawn) {
      this.spawnScale = 0.05;
      this.scale.setScalar(0.05);
    }
  }

  getHalfExtents(): THREE.Vector3 {
    return new THREE.Vector3(
      MEM_CARD_WIDTH * 0.5,
      MEM_CARD_HEIGHT * 0.5,
      MEM_CARD_DEPTH * 0.5,
    );
  }

  getCenterOffsetY(): number {
    return MEM_CARD_HEIGHT * 0.5;
  }

  attachPhysicsHandle(handle: CartridgePhysicsBodyHandle): void {
    this.physicsHandle = handle;
    this.syncBodyKinematic(false);
  }

  updateSaveCount(count: number): void {
    if (this.disposed || count === this.saveCount) return;
    this.saveCount = count;
    drawMemoryCardLabel(
      this.labelCanvas,
      this.record.label,
      this.record.colorHex,
      count,
    );
    this.labelTex.needsUpdate = true;
  }

  /**
   * Called each frame by `CartridgeBookshelf.syncMemoryCards()` for cards seated
   * in the Bookshelf Memory Card Storage Bay.
   */
  setShelfSlotTarget(
    localPos: THREE.Vector3,
    localQuat: THREE.Quaternion,
    isVisible: boolean,
    playLockSuppressed: boolean,
  ): void {
    if (this.state !== 'shelf') return;

    this.visible = isVisible;
    const desiredPointer: 'none' | 'auto' =
      !isVisible || playLockSuppressed ? 'none' : 'auto';
    if (this.xb?.pointerEvents !== desiredPointer) {
      this.xb = { ...(this.xb ?? {}), pointerEvents: desiredPointer };
    }

    if (!isVisible) return;

    this.position.set(
      localPos.x,
      localPos.y + (this.hovered ? 0.008 : 0),
      localPos.z + (this.hovered ? 0.008 : 0),
    );
    this.quaternion.copy(localQuat);
    this.scale.setScalar(this.spawnScale);
  }

  private syncBodyKinematic(collideable = false): void {
    if (!this.physicsHandle) return;
    this.updateMatrixWorld(true);
    this.getWorldPosition(_cardWorldPos);
    this.getWorldQuaternion(_cardWorldQuat);
    _offsetVec
      .set(0, this.getCenterOffsetY(), 0)
      .applyQuaternion(_cardWorldQuat);
    _bodyWorldPos.copy(_cardWorldPos).add(_offsetVec);
    this.physicsHandle.setKinematic(_bodyWorldPos, _cardWorldQuat, collideable);
  }

  private recordVelocitySample(dt: number): void {
    this.getWorldPosition(_cardWorldPos);
    this.getWorldQuaternion(_cardWorldQuat);
    const sample = this.velSamples[this.velWriteIdx];
    sample.pos.copy(_cardWorldPos);
    sample.quat.copy(_cardWorldQuat);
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
      this.velSampleCount < VEL_HISTORY_LEN ? 0 : this.velWriteIdx;

    const newest = this.velSamples[newestIdx];
    const oldest = this.velSamples[oldestIdx];

    let totalDt = 0;
    for (let i = 1; i < this.velSampleCount; i++) {
      const idx = (oldestIdx + i) % VEL_HISTORY_LEN;
      totalDt += this.velSamples[idx].dt;
    }
    totalDt = Math.max(totalDt, 0.012);

    linOut
      .subVectors(newest.pos, oldest.pos)
      .divideScalar(totalDt)
      .multiplyScalar(1.1);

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
  }

  launchDynamic(linearVel: THREE.Vector3, angularVel: THREE.Vector3): void {
    this.callbacks.onAttachToWorld(this);
    this.visible = true;
    this.scale.setScalar(1);
    this.state = 'dynamic';

    this.updateMatrixWorld(true);
    this.getWorldPosition(_cardWorldPos);
    this.getWorldQuaternion(_cardWorldQuat);

    if (this.physicsHandle) {
      _offsetVec
        .set(0, this.getCenterOffsetY(), 0)
        .applyQuaternion(_cardWorldQuat);
      _bodyWorldPos.copy(_cardWorldPos).add(_offsetVec);
      this.physicsHandle.launchDynamic(
        _bodyWorldPos,
        _cardWorldQuat,
        linearVel,
        angularVel,
      );
    }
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

  returnToShelf(): void {
    this.syncBodyKinematic(false);
    this.callbacks.onAttachToWorld(this);
    this.visible = true;
    this.scale.setScalar(1);
    this.state = 'returning';
    this.animStartPos.copy(this.position);
    this.animStartQuat.copy(this.quaternion);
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
      this.syncBodyKinematic(false);
      this.callbacks.onAttachToWorld(this);
      this.visible = true;
      this.scale.setScalar(1);
      this.state = 'held';
      this.velSampleCount = 0;
      this.velWriteIdx = 0;
      this.recordVelocitySample(1 / 90);
      if (wasInserted) {
        this.callbacks.onRemoved(this);
      }
    } else if (event.phase === 'update') {
      this.getWorldPosition(_cardWorldPos);
      this.callbacks.getSlotWorldPosition(_slotWorldPos);
      const canSnap =
        _cardWorldPos.distanceTo(_slotWorldPos) <= MEM_CARD_SNAP_RADIUS &&
        this.callbacks.isSlotAvailable(this);
      this.callbacks.onProximityUpdate(this, canSnap);
    } else if (event.phase === 'end' || event.phase === 'cancel') {
      this.callbacks.onProximityUpdate(this, false);
      if (!this.parent) return;

      this.getWorldPosition(_cardWorldPos);
      this.callbacks.getSlotWorldPosition(_slotWorldPos);
      if (
        event.phase === 'end' &&
        _cardWorldPos.distanceTo(_slotWorldPos) <= MEM_CARD_SNAP_RADIUS &&
        this.callbacks.isSlotAvailable(this)
      ) {
        this.snapIntoSlot();
        return;
      }

      this.computeReleaseVelocities(_linVel, _angVel);
      const releaseSpeed = _linVel.length();

      // Gentle drop near its own Bookshelf Memory Card Bay slot -> smoothly re-seat
      this.callbacks.getHomeWorldTransform(this, _homeWorldPos, _homeWorldQuat);
      const distToHome = _cardWorldPos.distanceTo(_homeWorldPos);
      if (
        distToHome <= SHELF_GENTLE_SNAP_RADIUS &&
        releaseSpeed <= SHELF_GENTLE_SNAP_MAX_SPEED
      ) {
        this.returnToShelf();
        return;
      }

      // Release into full dynamic rigid-body physics!
      this.launchDynamic(_linVel, _angVel);
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    const showShadow = this.state === 'shelf';
    if (this.contactShadow.visible !== showShadow) {
      this.contactShadow.visible = showShadow;
    }

    if (this.spawnScale < 0.999) {
      this.spawnScale = THREE.MathUtils.damp(this.spawnScale, 1, 10, dt);
      this.scale.setScalar(this.spawnScale);
    }

    if (this.state === 'held') {
      _flatQuat.identity();
      this.quaternion.slerp(_flatQuat, 1 - Math.exp(-10 * dt));
      this.recordVelocitySample(dt);
      return;
    }

    if (this.state === 'dynamic') {
      if (this.physicsHandle?.readWorldTransform(_bodyWorldPos, _bodyWorldQuat)) {
        _offsetVec
          .set(0, -this.getCenterOffsetY(), 0)
          .applyQuaternion(_bodyWorldQuat);
        this.position.copy(_bodyWorldPos).add(_offsetVec);
        this.quaternion.copy(_bodyWorldQuat);

        // If a thrown Memory Card flies into the console's front reader slot, snap it in!
        this.callbacks.getSlotWorldPosition(_slotWorldPos);
        if (
          _bodyWorldPos.distanceTo(_slotWorldPos) <= MEM_CARD_SNAP_RADIUS &&
          this.callbacks.isSlotAvailable(this)
        ) {
          this.snapIntoSlot();
          return;
        }
      }

      if (this.position.y < AUTO_RECALL_FLOOR_Y) {
        this.returnToShelf();
        this.callbacks.onAutoRecalled?.(this);
      }
      return;
    }

    if (this.state === 'snapping') {
      this.animProgress = Math.min(1, this.animProgress + dt * 6.5);
      const ease = 1 - Math.pow(1 - this.animProgress, 3);
      this.position.lerpVectors(this.animStartPos, this.animTargetPos, ease);
      this.quaternion.slerpQuaternions(
        this.animStartQuat,
        this.animTargetQuat,
        ease,
      );
      if (this.animProgress >= 1) {
        this.position.copy(this.animTargetPos);
        this.quaternion.copy(this.animTargetQuat);
        this.state = 'inserted';
        this.callbacks.onInserted(this);
      }
      return;
    }

    if (this.state === 'returning') {
      this.animProgress = Math.min(1, this.animProgress + dt * 4.5);
      const t = this.animProgress;
      const ease = 1 - Math.pow(1 - t, 3);
      this.callbacks.getHomeWorldTransform(
        this,
        this.animTargetPos,
        this.animTargetQuat,
      );
      this.position.lerpVectors(this.animStartPos, this.animTargetPos, ease);
      this.position.y += Math.sin(t * Math.PI) * 0.045 * (1 - t);
      this.quaternion.slerpQuaternions(
        this.animStartQuat,
        this.animTargetQuat,
        ease,
      );
      if (this.animProgress >= 1) {
        this.state = 'shelf';
        this.callbacks.onArrivedAtShelf(this);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.physicsHandle?.dispose();
    this.physicsHandle = null;
    this.labelTex.dispose();
    disposeObject3DResources(this);
  }
}
