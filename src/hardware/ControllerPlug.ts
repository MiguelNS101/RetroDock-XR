import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { PlayerPort } from '../input/InputTypes.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';

export const PLUG_SNAP_RADIUS = 0.095;

export type ControllerPlugState =
  | 'hook'
  | 'held'
  | 'snapping'
  | 'plugged'
  | 'returning';

export interface ControllerPlugCallbacks {
  getPortWorldPosition: (out: THREE.Vector3) => THREE.Vector3;
  getPortDeskLocalTransform: (
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ) => void;
  onProximityUpdate: (plug: ControllerPlug, withinZone: boolean) => void;
  onPluggedIn: (plug: ControllerPlug) => void;
  onUnplugged: (plug: ControllerPlug) => void;
}

const _plugWorldPos = new THREE.Vector3();
const _portWorldPos = new THREE.Vector3();
const _cableStart = new THREE.Vector3();
const _cableMid1 = new THREE.Vector3();
const _cableMid2 = new THREE.Vector3();
const _cableEnd = new THREE.Vector3();
const _localTailOffset = new THREE.Vector3(0, 0, 0.028);
const _uprightQuat = new THREE.Quaternion();

/**
 * Grabbable 3D physical Controller Plug (P1 or P2) with an attached dynamic
 * procedural `THREE.TubeGeometry` flexible cable anchored to the front desk edge.
 * Snaps magnetically into PORT 1 or PORT 2 on the Console Deck's front face.
 */
export class ControllerPlug extends xb.Script {
  readonly port: PlayerPort;
  state: ControllerPlugState = 'hook';

  /** Dynamic flexible cable mesh added directly into deskRoot space by ConsoleStation. */
  readonly cableMesh: THREE.Mesh;

  private readonly callbacks: ControllerPlugCallbacks;
  private readonly cableMat: THREE.MeshStandardMaterial;
  private readonly collarMat: THREE.MeshStandardMaterial;
  private readonly labelTex: THREE.CanvasTexture;

  private readonly hookPos = new THREE.Vector3();
  private readonly hookQuat = new THREE.Quaternion();
  private readonly cableOriginDesk = new THREE.Vector3();
  private readonly lastCableEnd = new THREE.Vector3(999, 999, 999);

  private readonly animStartPos = new THREE.Vector3();
  private readonly animTargetPos = new THREE.Vector3();
  private readonly animTargetQuat = new THREE.Quaternion();
  private animProgress = 1;
  private hovered = false;

  constructor(
    port: PlayerPort,
    cableOriginDesk: THREE.Vector3,
    callbacks: ControllerPlugCallbacks,
  ) {
    super();
    this.port = port;
    this.callbacks = callbacks;
    this.cableOriginDesk.copy(cableOriginDesk);
    this.name = `ControllerPlug_P${port}`;

    this.xb = {
      manipulation: {
        actions: {
          translate: {
            faceCamera: false,
            minDistance: 0.14,
            maxDistance: 1.5,
          },
        },
      },
    };

    const accentHex = port === 1 ? 0x38bdf8 : 0xf472b6;
    const accentCss = port === 1 ? '#38bdf8' : '#f472b6';

    // Crisp procedural top badge ("P1" / "P2")
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = accentCss;
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, 118, 118);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 62px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`P${port}`, 64, 68);
    this.labelTex = new THREE.CanvasTexture(canvas);
    this.labelTex.colorSpace = THREE.SRGBColorSpace;
    this.labelTex.generateMipmaps = false;
    this.labelTex.minFilter = THREE.LinearFilter;
    this.labelTex.magFilter = THREE.LinearFilter;
    this.labelTex.needsUpdate = true;

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x1e2430,
      roughness: 0.45,
      metalness: 0.25,
    });
    const metalMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.2,
      metalness: 0.92,
    });
    this.collarMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: new THREE.Color(accentHex),
      emissiveIntensity: 0.45,
      roughness: 0.3,
      metalness: 0.2,
    });

    // 1. Primary sculpted plug housing (oriented so connector pins point along -Z into port)
    const housing = new THREE.Mesh(
      new THREE.BoxGeometry(0.026, 0.017, 0.036),
      bodyMat,
    );
    this.add(housing);

    // 2. Side finger grip ribs
    const ribGeo = new THREE.BoxGeometry(0.0285, 0.012, 0.003);
    for (let i = -1; i <= 1; i++) {
      const rib = new THREE.Mesh(ribGeo, bodyMat);
      rib.position.set(0, 0, i * 0.0065);
      this.add(rib);
    }

    // 3. Machined steel DB-9 / DIN front connector collar + internal gold pins (-Z)
    const metalShroud = new THREE.Mesh(
      new THREE.BoxGeometry(0.021, 0.012, 0.012),
      metalMat,
    );
    metalShroud.position.set(0, 0, -0.023);
    this.add(metalShroud);

    const pinBlock = new THREE.Mesh(
      new THREE.BoxGeometry(0.015, 0.006, 0.004),
      new THREE.MeshStandardMaterial({
        color: 0xfacc15,
        roughness: 0.25,
        metalness: 0.92,
      }),
    );
    pinBlock.position.set(0, 0, -0.028);
    this.add(pinBlock);

    // 4. Color-coded flexible strain-relief boot (+Z tail where cable emerges)
    const boot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0045, 0.0072, 0.016, 14),
      this.collarMat,
    );
    boot.rotation.x = Math.PI / 2;
    boot.position.set(0, 0, 0.024);
    this.add(boot);

    // 5. Top P1 / P2 procedural badge
    const badge = new THREE.Mesh(
      new THREE.PlaneGeometry(0.018, 0.018),
      new THREE.MeshBasicMaterial({
        map: this.labelTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    badge.rotation.x = -Math.PI / 2;
    badge.position.set(0, 0.0088, -0.002);
    this.add(badge);

    // 6. Generous invisible grab collider for easy XR pinch / click
    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.044, 0.036, 0.062),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    this.add(hitProxy);

    // 7. Procedural flexible braided cable mesh (lives in deskRoot space)
    this.cableMat = new THREE.MeshStandardMaterial({
      color: port === 1 ? 0x161d29 : 0x221728,
      roughness: 0.65,
      metalness: 0.15,
    });
    const dummyCurve = new THREE.CatmullRomCurve3([
      cableOriginDesk.clone(),
      cableOriginDesk.clone().add(new THREE.Vector3(0, -0.03, 0.02)),
      cableOriginDesk.clone().add(new THREE.Vector3(0, 0, 0.05)),
    ]);
    this.cableMesh = new THREE.Mesh(
      new THREE.TubeGeometry(dummyCurve, 18, 0.0034, 8, false),
      this.cableMat,
    );
    this.cableMesh.name = `ControllerCable_P${port}`;
    this.cableMesh.xb = { pointerEvents: 'none' };
  }

  setHookTransform(pos: THREE.Vector3, quat: THREE.Quaternion): void {
    this.hookPos.copy(pos);
    this.hookQuat.copy(quat);
    if (this.state === 'hook') {
      this.position.copy(pos);
      this.quaternion.copy(quat);
      this.rebuildCableIfNeeded(true);
    }
  }

  /** Immediately seats the plug into its ConsoleDeck port (e.g. P1 default on startup). */
  seatInPortImmediate(): void {
    this.callbacks.getPortDeskLocalTransform(this.position, this.quaternion);
    this.state = 'plugged';
    this.rebuildCableIfNeeded(true);
  }

  snapIntoPort(): void {
    this.callbacks.getPortDeskLocalTransform(
      this.animTargetPos,
      this.animTargetQuat,
    );
    this.animStartPos.copy(this.position);
    this.state = 'snapping';
    this.animProgress = 0;
  }

  returnToHook(): void {
    this.state = 'returning';
    this.animStartPos.copy(this.position);
    this.animTargetPos.copy(this.hookPos);
    this.animTargetQuat.copy(this.hookQuat);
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
      const wasPlugged = this.state === 'plugged' || this.state === 'snapping';
      this.state = 'held';
      if (wasPlugged) {
        this.callbacks.onUnplugged(this);
      }
    } else if (event.phase === 'update') {
      this.getWorldPosition(_plugWorldPos);
      this.callbacks.getPortWorldPosition(_portWorldPos);
      const within = _plugWorldPos.distanceTo(_portWorldPos) <= PLUG_SNAP_RADIUS;
      this.callbacks.onProximityUpdate(this, within);
    } else if (event.phase === 'end' || event.phase === 'cancel') {
      this.callbacks.onProximityUpdate(this, false);
      this.getWorldPosition(_plugWorldPos);
      this.callbacks.getPortWorldPosition(_portWorldPos);
      if (
        event.phase === 'end' &&
        _plugWorldPos.distanceTo(_portWorldPos) <= PLUG_SNAP_RADIUS
      ) {
        this.snapIntoPort();
      } else {
        this.returnToHook();
      }
    }
  }

  private rebuildCableIfNeeded(force = false): void {
    // Tail point in deskRoot space
    _cableEnd
      .copy(_localTailOffset)
      .applyQuaternion(this.quaternion)
      .add(this.position);

    if (!force && _cableEnd.distanceToSquared(this.lastCableEnd) < 0.000001) {
      return;
    }
    this.lastCableEnd.copy(_cableEnd);

    _cableStart.copy(this.cableOriginDesk);

    // Smooth catenary gravity sag between desk grommet anchor and plug strain-relief tail
    const span = _cableStart.distanceTo(_cableEnd);
    const sag = THREE.MathUtils.clamp(0.065 - span * 0.14, 0.015, 0.065);

    _cableMid1.lerpVectors(_cableStart, _cableEnd, 0.34);
    _cableMid1.y -= sag;
    _cableMid1.z += 0.022;

    _cableMid2.lerpVectors(_cableStart, _cableEnd, 0.72);
    _cableMid2.y -= sag * 0.65;
    _cableMid2.z += 0.026;

    const curve = new THREE.CatmullRomCurve3([
      _cableStart.clone(),
      _cableMid1.clone(),
      _cableMid2.clone(),
      _cableEnd.clone(),
    ]);

    const oldGeo = this.cableMesh.geometry;
    this.cableMesh.geometry = new THREE.TubeGeometry(curve, 18, 0.0034, 8, false);
    oldGeo.dispose();
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);

    if (this.state === 'held') {
      _uprightQuat.identity();
      this.quaternion.slerp(_uprightQuat, 1 - Math.exp(-10 * dt));
    } else if (this.state === 'snapping') {
      this.animProgress = Math.min(1, this.animProgress + dt * 7.2);
      const ease = 1 - Math.pow(1 - this.animProgress, 3);
      this.position.lerpVectors(this.animStartPos, this.animTargetPos, ease);
      this.quaternion.slerp(this.animTargetQuat, ease);
      if (this.animProgress >= 1) {
        this.position.copy(this.animTargetPos);
        this.quaternion.copy(this.animTargetQuat);
        this.state = 'plugged';
        this.callbacks.onPluggedIn(this);
      }
    } else if (this.state === 'returning') {
      this.animProgress = Math.min(1, this.animProgress + dt * 5.2);
      const ease = 1 - Math.pow(1 - this.animProgress, 3);
      this.position.lerpVectors(this.animStartPos, this.animTargetPos, ease);
      this.quaternion.slerp(this.animTargetQuat, ease);
      if (this.animProgress >= 1) {
        this.position.copy(this.hookPos);
        this.quaternion.copy(this.hookQuat);
        this.state = 'hook';
      }
    } else if (this.state === 'hook') {
      const targetY = this.hookPos.y + (this.hovered ? 0.006 : 0);
      this.position.y = THREE.MathUtils.damp(this.position.y, targetY, 14, dt);
    }

    this.collarMat.emissiveIntensity =
      this.state === 'plugged' ? 1.35 : this.hovered ? 1.1 : 0.4;

    this.rebuildCableIfNeeded();
  }

  dispose(): void {
    this.labelTex.dispose();
    this.cableMesh.geometry.dispose();
    this.cableMat.dispose();
    this.collarMat.dispose();
    disposeObject3DResources(this);
  }
}
