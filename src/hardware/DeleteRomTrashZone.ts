import * as THREE from 'three';
import * as xb from 'xrblocks';
import { createContactShadowPlane } from '../textures/ContactShadowFactory.ts';
import { createTrashZoneTexture } from '../textures/ProceduralTextures.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';

const IDLE_UPDATE_INTERVAL = 1 / 15;

export const TRASH_ZONE_RADIUS = 0.115;
export const DELETE_HOLD_SECONDS = 1.5;

/**
 * Physical "Delete ROM" trash pad mounted on the side of the Cartridge Rack.
 * Holding an imported ROM cartridge over the pad for 1.5 seconds fills the
 * circular crimson confirmation ring and removes the ROM from IndexedDB.
 */
export class DeleteRomTrashZone extends xb.Script {
  private readonly ringMat: THREE.MeshStandardMaterial;
  private readonly progressRing: THREE.Mesh;
  private readonly progressMat: THREE.MeshBasicMaterial;
  private readonly labelTex: THREE.CanvasTexture;

  private holdProgress = 0; // 0..1
  private state: 'idle' | 'holding' | 'protected' | 'confirmed' = 'idle';
  private flashTimer = 0;
  private updateAccum = 0;
  private dirty = true;

  constructor() {
    super();
    this.name = 'DeleteRomTrashZone';

    this.labelTex = createTrashZoneTexture();

    // Grounded dark octagonal trash pad plinth
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.058, 0.062, 0.012, 8),
      new THREE.MeshStandardMaterial({
        color: 0x180e13,
        roughness: 0.55,
        metalness: 0.4,
      }),
    );
    base.position.y = 0.006;
    this.add(base);

    const contactShadow = createContactShadowPlane(0.15, 0.15, 0.46, 'round');
    contactShadow.position.set(0, 0.0005, 0);
    this.add(contactShadow);

    // Outer hazard ring
    this.ringMat = new THREE.MeshStandardMaterial({
      color: 0xf43f5e,
      emissive: new THREE.Color(0xe11d48),
      emissiveIntensity: 0.45,
      roughness: 0.25,
    });
    const outerRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.056, 0.0032, 10, 32),
      this.ringMat,
    );
    outerRing.rotation.x = Math.PI / 2;
    outerRing.position.y = 0.0125;
    outerRing.xb = { pointerEvents: 'none' };
    this.add(outerRing);

    // Top procedural "DELETE ROM / HOLD 1.5s" decal
    const topDecal = new THREE.Mesh(
      new THREE.CircleGeometry(0.051, 24),
      new THREE.MeshBasicMaterial({
        map: this.labelTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    topDecal.rotation.x = -Math.PI / 2;
    topDecal.position.y = 0.0126;
    topDecal.xb = { pointerEvents: 'none' };
    this.add(topDecal);

    // Radial hold-to-delete progress ring (grows & intensifies over 1.5s)
    this.progressMat = new THREE.MeshBasicMaterial({
      color: 0xff2a55,
      transparent: true,
      opacity: 0.0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.progressRing = new THREE.Mesh(
      new THREE.RingGeometry(0.058, 0.072, 32),
      this.progressMat,
    );
    this.progressRing.rotation.x = -Math.PI / 2;
    this.progressRing.position.y = 0.015;
    this.progressRing.xb = { pointerEvents: 'none' };
    this.add(this.progressRing);
  }

  setHoldState(
    mode: 'idle' | 'holding' | 'protected' | 'confirmed',
    progress = 0,
  ): void {
    this.state = mode;
    this.holdProgress = THREE.MathUtils.clamp(progress, 0, 1);
    this.dirty = true;
    if (mode === 'confirmed') {
      this.flashTimer = 0.45;
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    if (this.flashTimer > 0) {
      this.flashTimer = Math.max(0, this.flashTimer - dt);
      this.dirty = true;
    }

    if (!this.dirty && this.state === 'idle') return;
    this.updateAccum += dt;
    if (this.state !== 'holding' && this.flashTimer === 0 && this.updateAccum < IDLE_UPDATE_INTERVAL && !this.dirty) {
      return;
    }
    this.updateAccum %= IDLE_UPDATE_INTERVAL;
    this.dirty = false;

    if (this.flashTimer > 0) {
      this.ringMat.color.setHex(0xffffff);
      this.ringMat.emissive.setHex(0xf43f5e);
      this.ringMat.emissiveIntensity = 3.2;
      this.progressMat.opacity = this.flashTimer * 2;
      this.progressRing.scale.setScalar(1.18);
    } else if (this.state === 'holding') {
      this.ringMat.color.setHex(0xff3355);
      this.ringMat.emissive.setHex(0xff1144);
      this.ringMat.emissiveIntensity = 1.4 + this.holdProgress * 2.4;
      this.progressMat.color.setHex(0xff2a55);
      this.progressMat.opacity = 0.3 + this.holdProgress * 0.7;
      this.progressRing.scale.setScalar(0.8 + this.holdProgress * 0.35);
      this.progressRing.position.y = 0.015 + this.holdProgress * 0.028;
    } else if (this.state === 'protected') {
      // Built-in modules like PC LINK STREAM cannot be deleted — soft amber pulse
      this.ringMat.color.setHex(0xf59e0b);
      this.ringMat.emissive.setHex(0xd97706);
      this.ringMat.emissiveIntensity = 1.6;
      this.progressMat.color.setHex(0xf59e0b);
      this.progressMat.opacity = 0.35;
      this.progressRing.scale.setScalar(1.0);
      this.progressRing.position.y = 0.016;
    } else {
      this.ringMat.color.setHex(0xf43f5e);
      this.ringMat.emissive.setHex(0xe11d48);
      this.ringMat.emissiveIntensity = 0.35;
      this.progressMat.opacity = 0;
      this.progressRing.position.y = 0.015;
    }
  }

  dispose(): void {
    this.labelTex.dispose();
    disposeObject3DResources(this);
  }
}
