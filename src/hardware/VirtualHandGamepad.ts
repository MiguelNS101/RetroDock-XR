import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { RetroButton } from '../input/InputTypes.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';

const PULSE_INTERVAL = 1 / 15;

interface PadButtonConfig {
  button: RetroButton;
  label: string;
  x: number;
  z: number;
  shape: 'dpad' | 'round' | 'pill' | 'bumper';
  w: number;
  d: number;
  colorHex: number;
  cssColor: string;
}

/**
 * Individual physical 3D poke-able button on the Hand-Tracking Virtual Gamepad.
 * Depresses cleanly on index-finger touch or ray click and tracks simultaneous
 * touches so multi-button combos (e.g., D-Pad + A/B) work smoothly.
 */
class VirtualPadKey extends xb.Script {
  readonly button: RetroButton;
  private readonly capMesh: THREE.Mesh;
  private readonly capMat: THREE.MeshStandardMaterial;
  private readonly labelTex: THREE.CanvasTexture | null;
  private readonly baseY: number;
  private readonly onStateChange: (button: RetroButton, pressed: boolean) => void;

  private activePressCount = 0;
  private currentDepression = 0;
  private hovered = false;

  constructor(
    cfg: PadButtonConfig,
    onStateChange: (button: RetroButton, pressed: boolean) => void,
  ) {
    super();
    this.button = cfg.button;
    this.onStateChange = onStateChange;
    this.name = `VirtualPadKey_${cfg.button}`;
    this.position.set(cfg.x, 0.011, cfg.z);

    this.capMat = new THREE.MeshStandardMaterial({
      color: cfg.colorHex,
      emissive: new THREE.Color(cfg.colorHex),
      emissiveIntensity: 0.28,
      roughness: 0.3,
      metalness: 0.15,
    });

    let geo: THREE.BufferGeometry;
    if (cfg.shape === 'round') {
      geo = new THREE.CylinderGeometry(cfg.w / 2, cfg.w / 2 + 0.001, 0.011, 20);
    } else {
      geo = new THREE.BoxGeometry(cfg.w, 0.01, cfg.d);
    }

    this.baseY = 0.0055;
    this.capMesh = new THREE.Mesh(geo, this.capMat);
    this.capMesh.position.y = this.baseY;
    this.add(this.capMesh);

    // Crisp procedural top glyph label
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 128);
    ctx.fillStyle = '#ffffff';
    ctx.font =
      cfg.label.length > 2
        ? '900 32px monospace'
        : '900 62px "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cfg.label, 64, 66);
    this.labelTex = new THREE.CanvasTexture(canvas);
    this.labelTex.colorSpace = THREE.SRGBColorSpace;
    this.labelTex.generateMipmaps = false;
    this.labelTex.minFilter = THREE.LinearFilter;
    this.labelTex.magFilter = THREE.LinearFilter;
    this.labelTex.needsUpdate = true;

    const labelPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(cfg.w * 0.85, cfg.d * 0.85),
      new THREE.MeshBasicMaterial({
        map: this.labelTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    labelPlane.rotation.x = -Math.PI / 2;
    labelPlane.position.y = 0.0057;
    this.capMesh.add(labelPlane);

    // Generous finger-poke / click collider
    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(cfg.w + 0.009, 0.024, cfg.d + 0.009),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.y = 0.01;
    this.add(hitProxy);
  }

  private pushDown(): void {
    const wasDown = this.activePressCount > 0;
    this.activePressCount++;
    if (!wasDown) {
      this.onStateChange(this.button, true);
    }
  }

  private releaseUp(): void {
    if (this.activePressCount <= 0) return;
    this.activePressCount--;
    if (this.activePressCount === 0) {
      this.onStateChange(this.button, false);
    }
  }

  forceRelease(): void {
    if (this.activePressCount > 0) {
      this.activePressCount = 0;
      this.onStateChange(this.button, false);
    }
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
    this.pushDown();
  }

  onObjectTouchEnd(event: xb.ObjectTouchEvent): void {
    event.stopPropagation();
    this.releaseUp();
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    if (event.source.type !== 'direct-touch') {
      this.pushDown();
    }
  }

  onObjectSelectEnd(event: xb.SelectEndEvent): void {
    event.stopPropagation();
    if (event.source.type !== 'direct-touch') {
      this.releaseUp();
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    const pressed = this.activePressCount > 0;
    const targetDepress = pressed ? 0.0055 : 0;
    this.currentDepression = THREE.MathUtils.damp(
      this.currentDepression,
      targetDepress,
      26,
      dt,
    );
    this.capMesh.position.y = this.baseY - this.currentDepression;
    this.capMat.emissiveIntensity = pressed ? 2.4 : this.hovered ? 0.95 : 0.28;
  }

  dispose(): void {
    this.labelTex?.dispose();
    this.capMesh.geometry.dispose();
    this.capMat.dispose();
  }
}

/**
 * Diegetic Hand-Tracking Virtual Gamepad (0.28m wide) hovering ergonomically
 * in front of the desk edge. Semi-translucent futuristic retro shell with
 * 12 poke-able tactile 3D buttons (4-way D-Pad, A/B/X/Y, START/SELECT, L/R)
 * ideal for hands-free RPG & retro gameplay in Mixed Reality.
 */
export class VirtualHandGamepad extends xb.Script {
  private readonly keys: VirtualPadKey[] = [];
  private readonly accentMat: THREE.MeshStandardMaterial;
  private readonly onButtonChange: (button: RetroButton, pressed: boolean) => void;
  private elapsed = 0;
  private pulseAccum = 0;

  constructor(onButtonChange: (button: RetroButton, pressed: boolean) => void) {
    super();
    this.name = 'VirtualHandGamepad';
    this.onButtonChange = onButtonChange;

    // Allow users to reposition the floating gamepad slightly via its top grip strip
    this.xb = {
      manipulation: {
        actions: {
          translate: {
            faceCamera: false,
            minDistance: 0.22,
            maxDistance: 1.4,
          },
        },
        handle: { action: xb.ManipulationAction.None },
      },
    };

    const padW = 0.28;
    const padD = 0.118;
    const padH = 0.016;

    // 1. Sleek semi-translucent rounded handheld body (ExtrudeGeometry silhouette)
    const shape = new THREE.Shape();
    const hw = padW / 2;
    const hd = padD / 2;
    const r = 0.036;
    shape.moveTo(-hw + r, -hd);
    shape.lineTo(hw - r, -hd);
    shape.quadraticCurveTo(hw, -hd, hw, -hd + r);
    shape.lineTo(hw, hd - r);
    shape.quadraticCurveTo(hw, hd, hw - r, hd);
    shape.lineTo(-hw + r, hd);
    shape.quadraticCurveTo(-hw, hd, -hw, hd - r);
    shape.lineTo(-hw, -hd + r);
    shape.quadraticCurveTo(-hw, -hd, -hw + r, -hd);

    const bodyGeo = new THREE.ExtrudeGeometry(shape, {
      depth: padH,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.003,
      bevelSegments: 3,
    });
    bodyGeo.rotateX(Math.PI / 2);
    bodyGeo.translate(0, padH, 0);

    const shellMat = new THREE.MeshPhysicalMaterial({
      color: 0x3b1d6e,
      roughness: 0.18,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.14,
      transparent: true,
      opacity: 0.64,
      depthWrite: false,
    });
    const shell = new THREE.Mesh(bodyGeo, shellMat);
    shell.renderOrder = 2;
    shell.xb = { pointerEvents: 'none' };
    this.add(shell);

    // 2. Internal glowing circuit trace inlay visible through translucent shell
    this.accentMat = new THREE.MeshStandardMaterial({
      color: 0xc084fc,
      emissive: new THREE.Color(0xa855f7),
      emissiveIntensity: 1.2,
      roughness: 0.25,
    });
    const innerRing = new THREE.Mesh(
      new THREE.BoxGeometry(padW * 0.72, 0.0025, 0.004),
      this.accentMat,
    );
    innerRing.position.set(0, padH * 0.45, 0);
    innerRing.renderOrder = 1;
    innerRing.xb = { pointerEvents: 'none' };
    this.add(innerRing);

    // 3. Sculpted circular wells under D-Pad (left) and Face Diamond (right)
    const wellMat = new THREE.MeshStandardMaterial({
      color: 0x131624,
      roughness: 0.55,
      metalness: 0.35,
      transparent: true,
      opacity: 0.85,
    });
    for (const wx of [-0.086, 0.086]) {
      const well = new THREE.Mesh(
        new THREE.CylinderGeometry(0.039, 0.041, 0.003, 28),
        wellMat,
      );
      well.position.set(wx, padH + 0.001, 0.004);
      well.xb = { pointerEvents: 'none' };
      this.add(well);
    }

    // 4. Top center drag handle bar so user can adjust floating pad height/position
    const handleBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.078, 0.008, 0.012),
      new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        emissive: new THREE.Color(0xa855f7),
        emissiveIntensity: 0.35,
        roughness: 0.25,
        metalness: 0.8,
      }),
    );
    handleBar.position.set(0, padH * 0.65, -hd - 0.006);
    handleBar.name = 'VirtualPadMoveHandle';
    handleBar.xb = {
      manipulationHandle: { action: xb.ManipulationAction.Translate },
    };
    this.add(handleBar);

    // 5. Physical 3D Poke-able Buttons (D-Pad + A/B/X/Y + START/SELECT + L/R)
    const buttonConfigs: PadButtonConfig[] = [
      // 4-Way D-Pad (Left Cluster)
      { button: 'UP', label: '▲', x: -0.086, z: -0.02, shape: 'dpad', w: 0.022, d: 0.024, colorHex: 0x334155, cssColor: '#38bdf8' },
      { button: 'DOWN', label: '▼', x: -0.086, z: 0.028, shape: 'dpad', w: 0.022, d: 0.024, colorHex: 0x334155, cssColor: '#38bdf8' },
      { button: 'LEFT', label: '◀', x: -0.11, z: 0.004, shape: 'dpad', w: 0.024, d: 0.022, colorHex: 0x334155, cssColor: '#38bdf8' },
      { button: 'RIGHT', label: '▶', x: -0.062, z: 0.004, shape: 'dpad', w: 0.024, d: 0.022, colorHex: 0x334155, cssColor: '#38bdf8' },

      // Center START / SELECT pills
      { button: 'SELECT', label: 'SEL', x: -0.019, z: 0.016, shape: 'pill', w: 0.03, d: 0.013, colorHex: 0x475569, cssColor: '#cbd5e1' },
      { button: 'START', label: 'STR', x: 0.019, z: 0.016, shape: 'pill', w: 0.03, d: 0.013, colorHex: 0x475569, cssColor: '#cbd5e1' },

      // SNES / Retro 4-Button Face Diamond (Right Cluster)
      { button: 'X', label: 'X', x: 0.086, z: -0.019, shape: 'round', w: 0.023, d: 0.023, colorHex: 0x3b82f6, cssColor: '#60a5fa' },
      { button: 'B', label: 'B', x: 0.086, z: 0.027, shape: 'round', w: 0.023, d: 0.023, colorHex: 0xeab308, cssColor: '#facc15' },
      { button: 'Y', label: 'Y', x: 0.063, z: 0.004, shape: 'round', w: 0.023, d: 0.023, colorHex: 0x10b981, cssColor: '#34d399' },
      { button: 'A', label: 'A', x: 0.109, z: 0.004, shape: 'round', w: 0.023, d: 0.023, colorHex: 0xef4444, cssColor: '#f87171' },

      // Top shoulder L & R paddles
      { button: 'L', label: 'L', x: -0.086, z: -0.052, shape: 'bumper', w: 0.052, d: 0.014, colorHex: 0x475569, cssColor: '#c084fc' },
      { button: 'R', label: 'R', x: 0.086, z: -0.052, shape: 'bumper', w: 0.052, d: 0.014, colorHex: 0x475569, cssColor: '#c084fc' },
    ];

    for (const cfg of buttonConfigs) {
      const key = new VirtualPadKey(cfg, (btn, pressed) => {
        this.onButtonChange(btn, pressed);
      });
      this.keys.push(key);
      this.add(key);
    }

    // Center D-Pad pivot cap
    const dpadHub = new THREE.Mesh(
      new THREE.CylinderGeometry(0.009, 0.01, 0.009, 14),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4 }),
    );
    dpadHub.position.set(-0.086, padH + 0.004, 0.004);
    dpadHub.xb = { pointerEvents: 'none' };
    this.add(dpadHub);

    // Ergonomic hovering pose right in front of the desk edge angled toward the user
    this.position.set(0, 0.115, 0.275);
    this.rotation.set(0.46, 0, 0);
    this.visible = false;
  }

  setShown(shown: boolean): void {
    if (this.visible === shown) return;
    this.visible = shown;
    if (!shown) {
      this.releaseAll();
    }
  }

  releaseAll(): void {
    for (const key of this.keys) {
      key.forceRelease();
    }
  }

  update(): void {
    if (!this.visible) return;
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.elapsed += dt;
    this.pulseAccum += dt;
    if (this.pulseAccum >= PULSE_INTERVAL) {
      this.pulseAccum %= PULSE_INTERVAL;
      this.accentMat.emissiveIntensity = 1.0 + Math.sin(this.elapsed * 3.0) * 0.25;
    }
  }

  dispose(): void {
    this.releaseAll();
    for (const key of this.keys) {
      key.dispose();
    }
    this.accentMat.dispose();
    disposeObject3DResources(this);
  }
}
