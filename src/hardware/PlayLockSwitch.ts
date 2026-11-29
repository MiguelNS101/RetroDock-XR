import * as THREE from 'three';
import * as xb from 'xrblocks';
import { createContactShadowPlane } from '../textures/ContactShadowFactory.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';

/**
 * Physical diegetic "PLAY LOCK" toggle switch mounted on the front desk edge.
 * When engaged during gameplay, suppresses XR raycast/desk-grabbing from Quest
 * Touch controllers so thumbsticks & face buttons never accidentally move the
 * station or eject cartridges. Always stays interactive so the user can unlock
 * at any time (in addition to holding both Touch Grips for 1 second).
 */
export class PlayLockSwitch extends xb.Script {
  private readonly leverGroup: THREE.Group;
  private readonly ledMat: THREE.MeshStandardMaterial;
  private readonly rimMat: THREE.MeshStandardMaterial;
  private readonly labelTex: THREE.CanvasTexture;

  private locked = false;
  private currentAngle = -0.45;
  private hovered = false;
  private readonly onToggle: (locked: boolean) => void;

  constructor(onToggle: (locked: boolean) => void) {
    super();
    this.name = 'PlayLockSwitch';
    this.onToggle = onToggle;

    // Procedural faceplate ("PLAY LOCK")
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0e1422';
    ctx.fillRect(0, 0, 256, 128);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 6;
    ctx.strokeRect(4, 4, 248, 120);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '900 32px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PLAY LOCK', 128, 46);
    ctx.fillStyle = '#fbbf24';
    ctx.font = '700 18px monospace';
    ctx.fillText('HOLD L+R GRIP 1s', 128, 92);

    this.labelTex = new THREE.CanvasTexture(canvas);
    this.labelTex.colorSpace = THREE.SRGBColorSpace;
    this.labelTex.generateMipmaps = false;
    this.labelTex.minFilter = THREE.LinearFilter;
    this.labelTex.magFilter = THREE.LinearFilter;
    this.labelTex.needsUpdate = true;

    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x161b26,
      roughness: 0.5,
      metalness: 0.4,
    });
    const metalMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.22,
      metalness: 0.9,
    });

    // 1. Grounded metal housing box
    const housing = new THREE.Mesh(
      new THREE.BoxGeometry(0.088, 0.018, 0.056),
      baseMat,
    );
    housing.position.y = 0.009;
    this.add(housing);

    const contactShadow = createContactShadowPlane(0.114, 0.08, 0.45, 'rect');
    contactShadow.position.set(0, 0.0005, 0);
    this.add(contactShadow);

    // 2. Glowing status border rim
    this.rimMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      emissive: new THREE.Color(0xf59e0b),
      emissiveIntensity: 0.15,
      roughness: 0.3,
    });
    const rim = new THREE.Mesh(
      new THREE.BoxGeometry(0.092, 0.005, 0.06),
      this.rimMat,
    );
    rim.position.y = 0.003;
    this.add(rim);

    // 3. Top label decal on front half
    const decal = new THREE.Mesh(
      new THREE.PlaneGeometry(0.078, 0.03),
      new THREE.MeshBasicMaterial({
        map: this.labelTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    decal.rotation.x = -Math.PI / 2;
    decal.position.set(0, 0.0184, 0.01);
    this.add(decal);

    // 4. Threaded toggle bushing + flipping bat-handle metallic lever
    const nut = new THREE.Mesh(
      new THREE.CylinderGeometry(0.007, 0.008, 0.006, 6),
      metalMat,
    );
    nut.position.set(-0.022, 0.021, -0.013);
    this.add(nut);

    this.leverGroup = new THREE.Group();
    this.leverGroup.position.set(-0.022, 0.022, -0.013);
    this.add(this.leverGroup);

    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0028, 0.0022, 0.022, 12),
      metalMat,
    );
    shaft.position.y = 0.011;
    this.leverGroup.add(shaft);

    const tip = new THREE.Mesh(
      new THREE.SphereGeometry(0.005, 14, 10),
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        roughness: 0.25,
        metalness: 0.3,
      }),
    );
    tip.position.y = 0.022;
    this.leverGroup.add(tip);

    // 5. Status LED dome on right side of switch
    this.ledMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
      roughness: 0.2,
    });
    const led = new THREE.Mesh(
      new THREE.SphereGeometry(0.0055, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      this.ledMat,
    );
    led.position.set(0.022, 0.018, -0.013);
    this.add(led);

    // Generous hit box
    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.104, 0.052, 0.072),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.y = 0.024;
    this.add(hitProxy);
  }

  setLocked(locked: boolean): void {
    this.locked = locked;
  }

  isLocked(): boolean {
    return this.locked;
  }

  private trigger(): void {
    this.locked = !this.locked;
    this.onToggle(this.locked);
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
    const targetAngle = this.locked ? 0.48 : -0.48;
    this.currentAngle = THREE.MathUtils.damp(this.currentAngle, targetAngle, 16, dt);
    this.leverGroup.rotation.x = this.currentAngle;

    if (this.locked) {
      this.ledMat.color.setHex(0xf59e0b);
      this.ledMat.emissive.setHex(0xf59e0b);
      this.ledMat.emissiveIntensity = 2.6;
      this.rimMat.color.setHex(0xf59e0b);
      this.rimMat.emissive.setHex(0xd97706);
      this.rimMat.emissiveIntensity = this.hovered ? 2.2 : 1.35;
    } else {
      this.ledMat.color.setHex(0x334155);
      this.ledMat.emissive.setHex(0x22c55e);
      this.ledMat.emissiveIntensity = 0.25;
      this.rimMat.color.setHex(0x475569);
      this.rimMat.emissive.setHex(0x38bdf8);
      this.rimMat.emissiveIntensity = this.hovered ? 0.9 : 0.16;
    }
  }

  dispose(): void {
    this.labelTex.dispose();
    disposeObject3DResources(this);
  }
}
