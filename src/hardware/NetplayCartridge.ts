import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { CartridgePhysicsBodyHandle } from '../physics/CartridgePhysicsWorld.ts';
import { createContactShadowPlane } from '../textures/ContactShadowFactory.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';

const LED_PULSE_INTERVAL = 1 / 15;
const VEL_HISTORY_LEN = 6;
const AUTO_RECALL_FLOOR_Y = -0.5;
const SHELF_GENTLE_SNAP_RADIUS = 0.1;
const SHELF_GENTLE_SNAP_MAX_SPEED = 0.65;

export const NETPLAY_SNAP_RADIUS = 0.115;

export type NetplayCartridgeState =
  | 'desk'
  | 'held'
  | 'dynamic'
  | 'snapping'
  | 'inserted'
  | 'returning';

export interface NetplayCartridgeCallbacks {
  getPortWorldPosition: (out: THREE.Vector3) => THREE.Vector3;
  getPortDeskLocalTransform: (
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ) => void;
  getHomeWorldTransform: (
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ) => void;
  onAttachToWorld: () => void;
  onAttachToDesk: () => void;
  onArrivedAtShelf: () => void;
  onProximityUpdate: (withinSnapZone: boolean) => void;
  onSnappedIn: () => void;
  onRemoved: () => void;
  onAutoRecalled?: () => void;
}

interface VelocitySample {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  dt: number;
}

const _cartWorldPos = new THREE.Vector3();
const _cartWorldQuat = new THREE.Quaternion();
const _portWorldPos = new THREE.Vector3();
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

const NETPLAY_W = 0.068;
const NETPLAY_H = 0.022;
const NETPLAY_D = 0.056;

/**
 * Grabbable 3D "NETPLAY LINK" Expansion Cartridge pinned in the Bookshelf's
 * Top Utility Bay. Supports full rigid-body throw physics (`cannon-es`),
 * velocity-scaled impact sounds, magnetic recall, and snapping into the side
 * Expansion Port on the Console Deck.
 */
export class NetplayCartridge extends xb.Script {
  state: NetplayCartridgeState = 'desk';

  private readonly callbacks: NetplayCartridgeCallbacks;
  private readonly labelTex: THREE.CanvasTexture;
  private readonly ledMat: THREE.MeshStandardMaterial;
  private readonly contactShadow: THREE.Mesh;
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
  private hovered = false;
  private linkStatus: 'off' | 'searching' | 'connected' = 'off';
  private elapsed = 0;
  private ledAccum = 0;

  constructor(callbacks: NetplayCartridgeCallbacks) {
    super();
    this.callbacks = callbacks;
    this.name = 'NetplayLinkCartridge';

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

    this.labelTex = this.createModemLabelTexture();

    const w = NETPLAY_W;
    const h = NETPLAY_H;
    const d = NETPLAY_D;

    // 1. Primary translucent teal modem casing
    const tealShellMat = new THREE.MeshPhysicalMaterial({
      color: 0x0d9488,
      roughness: 0.16,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.12,
      transparent: true,
      opacity: 0.78,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), tealShellMat);
    body.position.y = h / 2;
    this.add(body);

    this.contactShadow = createContactShadowPlane(w + 0.016, d + 0.016, 0.44, 'rect');
    this.contactShadow.position.set(0, 0.0005, 0);
    this.add(this.contactShadow);

    // 2. Internal dark PCB + copper transceiver chip
    const pcbMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.45,
      metalness: 0.4,
    });
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.74, h * 0.34, d * 0.74),
      pcbMat,
    );
    pcb.position.set(0, h * 0.46, 0);
    this.add(pcb);

    const modemChip = new THREE.Mesh(
      new THREE.BoxGeometry(0.022, 0.005, 0.02),
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.3,
        metalness: 0.65,
      }),
    );
    modemChip.position.set(-0.004, h * 0.66, 0);
    this.add(modemChip);

    // 3. Left-edge (-X) gold connector blade
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      roughness: 0.22,
      metalness: 0.94,
    });
    const edgePins = new THREE.Mesh(
      new THREE.BoxGeometry(0.007, h * 0.45, d * 0.66),
      goldMat,
    );
    edgePins.position.set(-(w / 2 + 0.0025), h * 0.48, 0);
    this.add(edgePins);

    // 4. Molded grip collar + top status LED
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x134e4a,
      roughness: 0.38,
      metalness: 0.25,
    });
    const outerCollar = new THREE.Mesh(
      new THREE.BoxGeometry(0.012, h + 0.003, d + 0.003),
      trimMat,
    );
    outerCollar.position.set(w / 2 - 0.004, h / 2, 0);
    this.add(outerCollar);

    this.ledMat = new THREE.MeshStandardMaterial({
      color: 0x14b8a6,
      emissive: new THREE.Color(0x14b8a6),
      emissiveIntensity: 0.65,
      roughness: 0.18,
    });
    const led = new THREE.Mesh(
      new THREE.SphereGeometry(0.0038, 12, 10),
      this.ledMat,
    );
    led.position.set(w / 2 - 0.004, h + 0.0028, -0.014);
    led.xb = { pointerEvents: 'none' };
    this.add(led);

    // 5. Procedural "NETPLAY LINK" top label sticker
    const labelMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 0.68, d * 0.78),
      new THREE.MeshStandardMaterial({
        map: this.labelTex,
        roughness: 0.24,
        metalness: 0.06,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    labelMesh.rotation.x = -Math.PI / 2;
    labelMesh.position.set(-0.005, h + 0.0006, 0);
    this.add(labelMesh);

    // 6. Coiled procedural link cable
    const coilPts: THREE.Vector3[] = [];
    const turns = 4.2;
    const samples = 44;
    const startX = w / 2 + 0.003;
    const coilLen = 0.032;
    const coilRadius = 0.0052;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const angle = t * turns * Math.PI * 2;
      const x = startX + t * coilLen;
      const y = h * 0.5 + Math.sin(angle) * coilRadius;
      const z = 0.008 + Math.cos(angle) * coilRadius;
      coilPts.push(new THREE.Vector3(x, y, z));
    }
    const coilCurve = new THREE.CatmullRomCurve3(coilPts);
    const coilGeo = new THREE.TubeGeometry(coilCurve, 44, 0.0017, 7, false);
    const coilMat = new THREE.MeshStandardMaterial({
      color: 0x0f766e,
      roughness: 0.42,
      metalness: 0.18,
    });
    const coilMesh = new THREE.Mesh(coilGeo, coilMat);
    coilMesh.xb = { pointerEvents: 'none' };
    this.add(coilMesh);

    const miniPlug = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0042, 0.0038, 0.01, 10),
      new THREE.MeshStandardMaterial({
        color: 0x2dd4bf,
        roughness: 0.3,
        metalness: 0.65,
      }),
    );
    miniPlug.rotation.z = Math.PI / 2;
    miniPlug.position.set(startX + coilLen + 0.004, h * 0.5, 0.012);
    miniPlug.xb = { pointerEvents: 'none' };
    this.add(miniPlug);

    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(w + 0.026, h + 0.026, d + 0.024),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.set(0.006, h * 0.65, 0);
    this.add(hitProxy);
  }

  getPhysicsHalfExtents(out: THREE.Vector3): THREE.Vector3 {
    return out.set(NETPLAY_W * 0.52, NETPLAY_H * 0.5, NETPLAY_D * 0.52);
  }

  attachPhysicsHandle(handle: CartridgePhysicsBodyHandle): void {
    this.physicsHandle = handle;
    this.syncBodyKinematic(false);
  }

  private syncBodyKinematic(collideable = false): void {
    if (!this.physicsHandle) return;
    this.updateMatrixWorld(true);
    this.getWorldPosition(_cartWorldPos);
    this.getWorldQuaternion(_cartWorldQuat);
    _offsetVec.set(0, NETPLAY_H * 0.5, 0).applyQuaternion(_cartWorldQuat);
    _bodyWorldPos.copy(_cartWorldPos).add(_offsetVec);
    this.physicsHandle.setKinematic(_bodyWorldPos, _cartWorldQuat, collideable);
  }

  private recordVelocitySample(dt: number): void {
    this.getWorldPosition(_cartWorldPos);
    this.getWorldQuaternion(_cartWorldQuat);
    const sample = this.velSamples[this.velWriteIdx];
    sample.pos.copy(_cartWorldPos);
    sample.quat.copy(_cartWorldQuat);
    sample.dt = Math.max(dt, 0.004);
    this.velWriteIdx = (this.velWriteIdx + 1) % VEL_HISTORY_LEN;
    if (this.velSampleCount < VEL_HISTORY_LEN) this.velSampleCount++;
  }

  private computeReleaseVelocities(
    linOut: THREE.Vector3,
    angOut: THREE.Vector3,
  ): void {
    linOut.set(0, 0, 0);
    angOut.set(0, 0, 0);
    if (this.velSampleCount < 2) return;

    const newestIdx = (this.velWriteIdx - 1 + VEL_HISTORY_LEN) % VEL_HISTORY_LEN;
    const oldestIdx = this.velSampleCount < VEL_HISTORY_LEN ? 0 : this.velWriteIdx;
    const newest = this.velSamples[newestIdx];
    const oldest = this.velSamples[oldestIdx];

    let totalDt = 0;
    for (let i = 1; i < this.velSampleCount; i++) {
      totalDt += this.velSamples[(oldestIdx + i) % VEL_HISTORY_LEN].dt;
    }
    totalDt = Math.max(totalDt, 0.012);

    linOut
      .subVectors(newest.pos, oldest.pos)
      .divideScalar(totalDt)
      .multiplyScalar(1.12);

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

  private createModemLabelTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;

    const grad = ctx.createLinearGradient(0, 0, 256, 256);
    grad.addColorStop(0, '#042f2e');
    grad.addColorStop(1, '#0f172a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);

    ctx.strokeStyle = '#2dd4bf';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, 240, 240);

    ctx.fillStyle = '#14b8a6';
    ctx.fillRect(16, 18, 224, 44);
    ctx.fillStyle = '#042f2e';
    ctx.font = '900 24px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('P2P EXPANSION', 128, 41);

    ctx.fillStyle = '#f0fdfa';
    ctx.font = '900 34px sans-serif';
    ctx.fillText('NETPLAY', 128, 114);
    ctx.fillStyle = '#5eead4';
    ctx.font = '900 32px monospace';
    ctx.fillText('LINK', 128, 154);

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(46, 206);
    ctx.lineTo(92, 206);
    ctx.lineTo(108, 188);
    ctx.lineTo(128, 222);
    ctx.lineTo(148, 188);
    ctx.lineTo(164, 206);
    ctx.lineTo(210, 206);
    ctx.stroke();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }

  setHomeTransform(pos: THREE.Vector3, quat: THREE.Quaternion): void {
    this.homeLocalPos.copy(pos);
    this.homeLocalQuat.copy(quat);
    if (this.state === 'desk') {
      this.position.copy(pos);
      this.quaternion.copy(quat);
    }
  }

  setLinkStatus(status: 'off' | 'searching' | 'connected'): void {
    this.linkStatus = status;
  }

  snapIntoPort(): void {
    this.syncBodyKinematic(false);
    this.callbacks.onAttachToDesk();
    this.callbacks.getPortDeskLocalTransform(
      this.animTargetPos,
      this.animTargetQuat,
    );
    this.animStartPos.copy(this.position);
    this.animStartQuat.copy(this.quaternion);
    this.state = 'snapping';
    this.animProgress = 0;
  }

  ejectToDesk(): void {
    const wasInserted = this.state === 'inserted' || this.state === 'snapping';
    this.syncBodyKinematic(false);
    this.callbacks.onAttachToWorld();
    this.state = 'returning';
    this.animStartPos.copy(this.position);
    this.animStartQuat.copy(this.quaternion);
    this.animProgress = 0;
    if (wasInserted) {
      this.callbacks.onRemoved();
    }
  }

  launchDynamic(linVel: THREE.Vector3, angVel: THREE.Vector3): void {
    this.callbacks.onAttachToWorld();
    this.state = 'dynamic';
    this.updateMatrixWorld(true);
    this.getWorldPosition(_cartWorldPos);
    this.getWorldQuaternion(_cartWorldQuat);
    if (this.physicsHandle) {
      _offsetVec.set(0, NETPLAY_H * 0.5, 0).applyQuaternion(_cartWorldQuat);
      _bodyWorldPos.copy(_cartWorldPos).add(_offsetVec);
      this.physicsHandle.launchDynamic(_bodyWorldPos, _cartWorldQuat, linVel, angVel);
    }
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
      this.callbacks.onAttachToWorld();
      this.state = 'held';
      this.velSampleCount = 0;
      this.velWriteIdx = 0;
      this.recordVelocitySample(1 / 90);
      if (wasInserted) {
        this.callbacks.onRemoved();
      }
    } else if (event.phase === 'update') {
      this.getWorldPosition(_cartWorldPos);
      this.callbacks.getPortWorldPosition(_portWorldPos);
      const near =
        _cartWorldPos.distanceTo(_portWorldPos) <= NETPLAY_SNAP_RADIUS;
      this.callbacks.onProximityUpdate(near);
    } else if (event.phase === 'end' || event.phase === 'cancel') {
      this.callbacks.onProximityUpdate(false);
      this.getWorldPosition(_cartWorldPos);
      this.callbacks.getPortWorldPosition(_portWorldPos);
      if (
        event.phase === 'end' &&
        _cartWorldPos.distanceTo(_portWorldPos) <= NETPLAY_SNAP_RADIUS
      ) {
        this.snapIntoPort();
        return;
      }

      this.computeReleaseVelocities(_linVel, _angVel);
      this.callbacks.getHomeWorldTransform(_homeWorldPos, _homeWorldQuat);
      if (
        _cartWorldPos.distanceTo(_homeWorldPos) <= SHELF_GENTLE_SNAP_RADIUS &&
        _linVel.length() <= SHELF_GENTLE_SNAP_MAX_SPEED
      ) {
        this.ejectToDesk();
      } else {
        this.launchDynamic(_linVel, _angVel);
      }
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.elapsed += dt;
    this.contactShadow.visible = this.state === 'desk';

    // Cartridge onboard transceiver LED feedback (throttled to 15Hz)
    this.ledAccum += dt;
    if (this.ledAccum >= LED_PULSE_INTERVAL) {
      this.ledAccum %= LED_PULSE_INTERVAL;
      if (this.linkStatus === 'connected') {
        this.ledMat.color.setHex(0x60a5fa);
        this.ledMat.emissive.setHex(0x3b82f6);
        this.ledMat.emissiveIntensity = 3.0;
      } else if (this.linkStatus === 'searching') {
        const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * 8);
        this.ledMat.color.setHex(0xfbbf24);
        this.ledMat.emissive.setHex(0xf59e0b);
        this.ledMat.emissiveIntensity = 1.6 + pulse * 1.4;
      } else if (this.state === 'inserted') {
        this.ledMat.color.setHex(0x2dd4bf);
        this.ledMat.emissive.setHex(0x14b8a6);
        this.ledMat.emissiveIntensity = 1.8;
      } else {
        this.ledMat.color.setHex(0x14b8a6);
        this.ledMat.emissive.setHex(0x0d9488);
        this.ledMat.emissiveIntensity = 0.45;
      }
    }

    if (this.state === 'held') {
      _uprightQuat.identity();
      this.quaternion.slerp(_uprightQuat, 1 - Math.exp(-8 * dt));
      this.recordVelocitySample(dt);
      return;
    }

    if (this.state === 'dynamic') {
      if (this.physicsHandle?.readWorldTransform(_bodyWorldPos, _bodyWorldQuat)) {
        _offsetVec.set(0, -NETPLAY_H * 0.5, 0).applyQuaternion(_bodyWorldQuat);
        this.position.copy(_bodyWorldPos).add(_offsetVec);
        this.quaternion.copy(_bodyWorldQuat);
      }
      if (this.position.y < AUTO_RECALL_FLOOR_Y) {
        this.ejectToDesk();
        this.callbacks.onAutoRecalled?.();
      }
      return;
    }

    if (this.state === 'snapping') {
      this.animProgress = Math.min(1, this.animProgress + dt * 6.0);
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
        this.callbacks.onSnappedIn();
      }
      return;
    }

    if (this.state === 'returning') {
      this.animProgress = Math.min(1, this.animProgress + dt * 4.0);
      const t = this.animProgress;
      const ease = 1 - Math.pow(1 - t, 3);
      this.callbacks.getHomeWorldTransform(
        this.animTargetPos,
        this.animTargetQuat,
      );
      this.position.lerpVectors(this.animStartPos, this.animTargetPos, ease);
      this.position.y += Math.sin(t * Math.PI) * 0.055 * (1 - t);
      this.quaternion.slerpQuaternions(
        this.animStartQuat,
        this.animTargetQuat,
        ease,
      );
      if (this.animProgress >= 1) {
        this.state = 'desk';
        this.callbacks.onArrivedAtShelf();
      }
      return;
    }

    if (this.state === 'desk') {
      const targetY = this.homeLocalPos.y + (this.hovered ? 0.008 : 0);
      this.position.y = THREE.MathUtils.damp(this.position.y, targetY, 14, dt);
    }
  }

  dispose(): void {
    this.physicsHandle?.dispose();
    this.physicsHandle = null;
    this.labelTex.dispose();
    disposeObject3DResources(this);
  }
}
