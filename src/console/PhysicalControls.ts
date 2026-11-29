import * as THREE from 'three';
import * as xb from 'xrblocks';
import { disposeObject3DResources } from '../utils/disposeResources.ts';

// Scratch objects to avoid per-frame allocations in interaction handlers
const _knobWorldPos = new THREE.Vector3();
const _knobWorldUp = new THREE.Vector3();
const _knobWorldRight = new THREE.Vector3();
const _knobPlane = new THREE.Plane();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _ray = new THREE.Ray();
const _hitPoint = new THREE.Vector3();
const _deltaVec = new THREE.Vector3();
const _knobWorldQuat = new THREE.Quaternion();
const _ctrlWorldQuat = new THREE.Quaternion();

/**
 * 3D physical rocker switch on the console deck that tilts up/down when poked
 * or pinched/clicked, toggling console power and lighting its status LED.
 */
export class PowerRockerSwitch extends xb.Script {
  private readonly paddleGroup: THREE.Group;
  private readonly paddleMat: THREE.MeshStandardMaterial;
  private readonly ledMat: THREE.MeshStandardMaterial;
  private isOn = false;
  private currentAngle = -0.36;
  private hovered = false;
  private readonly onToggle: (on: boolean) => void;
  private onPaddleHex = 0xdc2626;
  private offPaddleHex = 0x881313;
  private ledOnColorHex = 0x4ade80;
  private ledOnEmissiveHex = 0x22c55e;

  constructor(onToggle: (on: boolean) => void) {
    super();
    this.name = 'PowerRockerSwitch';
    this.onToggle = onToggle;

    // Recessed housing bezel
    const collar = new THREE.Mesh(
      new THREE.BoxGeometry(0.036, 0.012, 0.052),
      new THREE.MeshStandardMaterial({
        color: 0x151821,
        roughness: 0.55,
        metalness: 0.35,
      }),
    );
    collar.position.y = 0.005;
    this.add(collar);

    // Metallic rim accent
    const rim = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.004, 0.056),
      new THREE.MeshStandardMaterial({
        color: 0x64748b,
        roughness: 0.24,
        metalness: 0.85,
      }),
    );
    rim.position.y = 0.002;
    this.add(rim);

    // Hinged beveled rocker paddle
    this.paddleGroup = new THREE.Group();
    this.paddleGroup.position.set(0, 0.011, 0);
    this.add(this.paddleGroup);

    this.paddleMat = new THREE.MeshStandardMaterial({
      color: 0xb91c1c,
      emissive: new THREE.Color(0x450a0a),
      emissiveIntensity: 0.2,
      roughness: 0.32,
      metalness: 0.12,
    });
    const paddle = new THREE.Mesh(
      new THREE.BoxGeometry(0.026, 0.012, 0.04),
      this.paddleMat,
    );
    paddle.position.y = 0.004;
    this.paddleGroup.add(paddle);

    // Tactile ridges on the ON end of the rocker
    const ridgeMat = new THREE.MeshStandardMaterial({
      color: 0xfef2f2,
      roughness: 0.4,
      metalness: 0.1,
    });
    const onBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.003, 0.002, 0.009),
      ridgeMat,
    );
    onBar.position.set(0, 0.0108, -0.011);
    this.paddleGroup.add(onBar);

    const offRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.0036, 0.001, 8, 16),
      ridgeMat,
    );
    offRing.rotation.x = Math.PI / 2;
    offRing.position.set(0, 0.0108, 0.011);
    this.paddleGroup.add(offRing);

    // Dedicated Power LED glass dome next to the switch
    const ledSocket = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0068, 0.0076, 0.004, 18),
      new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.2,
        metalness: 0.9,
      }),
    );
    ledSocket.position.set(0, 0.002, -0.038);
    this.add(ledSocket);

    this.ledMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      emissive: new THREE.Color(0xef4444),
      emissiveIntensity: 0.25,
      roughness: 0.18,
      metalness: 0.05,
    });
    const ledDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.0052, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      this.ledMat,
    );
    ledDome.position.set(0, 0.004, -0.038);
    this.add(ledDome);

    // Generous invisible collider for comfortable finger poke / ray click
    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.056, 0.036, 0.072),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.y = 0.014;
    this.add(hitProxy);
  }

  setPowerState(on: boolean): void {
    this.isOn = on;
  }

  applyThemeColors(opts: {
    onColor: number;
    offColor: number;
    ledOnColor: number;
    ledOnEmissive: number;
  }): void {
    this.onPaddleHex = opts.onColor;
    this.offPaddleHex = opts.offColor;
    this.ledOnColorHex = opts.ledOnColor;
    this.ledOnEmissiveHex = opts.ledOnEmissive;
  }

  private triggerToggle(): void {
    this.isOn = !this.isOn;
    this.onToggle(this.isOn);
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
    this.triggerToggle();
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    if (event.source.type !== 'direct-touch') {
      this.triggerToggle();
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    const targetAngle = this.isOn ? 0.34 : -0.34;
    this.currentAngle = THREE.MathUtils.damp(this.currentAngle, targetAngle, 16, dt);
    this.paddleGroup.rotation.x = this.currentAngle;

    if (this.isOn) {
      this.paddleMat.color.setHex(this.onPaddleHex);
      this.paddleMat.emissive.setHex(this.onPaddleHex);
      this.paddleMat.emissiveIntensity = this.hovered ? 0.72 : 0.36;
      this.ledMat.color.setHex(this.ledOnColorHex);
      this.ledMat.emissive.setHex(this.ledOnEmissiveHex);
      this.ledMat.emissiveIntensity = 2.4;
    } else {
      this.paddleMat.color.setHex(
        this.hovered ? this.onPaddleHex : this.offPaddleHex,
      );
      this.paddleMat.emissive.setHex(this.offPaddleHex);
      this.paddleMat.emissiveIntensity = this.hovered ? 0.3 : 0.08;
      this.ledMat.color.setHex(0x475569);
      this.ledMat.emissive.setHex(this.ledOnEmissiveHex);
      this.ledMat.emissiveIntensity = 0.2;
    }
  }

  dispose(): void {
    disposeObject3DResources(this);
  }
}

/**
 * Spring-loaded physical Eject push button next to the cartridge bay.
 * Depresses visibly when poked or clicked and pops any inserted cartridge upward.
 */
export class EjectPushButton extends xb.Script {
  private readonly capGroup: THREE.Group;
  private readonly capMat: THREE.MeshStandardMaterial;
  private pressOffset = 0;
  private pressVelocity = 0;
  private isHeld = false;
  private hovered = false;
  private readonly onPress: () => void;

  constructor(onPress: () => void) {
    super();
    this.name = 'EjectPushButton';
    this.onPress = onPress;

    // Chamfered socket collar
    const collar = new THREE.Mesh(
      new THREE.BoxGeometry(0.044, 0.01, 0.044),
      new THREE.MeshStandardMaterial({
        color: 0x151821,
        roughness: 0.52,
        metalness: 0.4,
      }),
    );
    collar.position.y = 0.005;
    this.add(collar);

    // Movable spring-loaded cap
    this.capGroup = new THREE.Group();
    this.capGroup.position.y = 0.012;
    this.add(this.capGroup);

    this.capMat = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      emissive: new THREE.Color(0x92400e),
      emissiveIntensity: 0.15,
      roughness: 0.36,
      metalness: 0.18,
    });
    const cap = new THREE.Mesh(
      new THREE.BoxGeometry(0.034, 0.014, 0.034),
      this.capMat,
    );
    this.capGroup.add(cap);

    // Embossed eject triangle + bar icon on top of cap
    const iconMat = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      roughness: 0.35,
      metalness: 0.1,
    });
    const bar = new THREE.Mesh(
      new THREE.BoxGeometry(0.016, 0.0018, 0.003),
      iconMat,
    );
    bar.position.set(0, 0.0076, 0.006);
    this.capGroup.add(bar);

    const triShape = new THREE.Shape();
    triShape.moveTo(0, 0.007);
    triShape.lineTo(-0.0075, -0.004);
    triShape.lineTo(0.0075, -0.004);
    triShape.closePath();
    const triGeo = new THREE.ExtrudeGeometry(triShape, {
      depth: 0.0016,
      bevelEnabled: false,
    });
    triGeo.rotateX(-Math.PI / 2);
    const tri = new THREE.Mesh(triGeo, iconMat);
    tri.position.set(0, 0.007, -0.002);
    this.capGroup.add(tri);

    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.056, 0.036, 0.056),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.y = 0.014;
    this.add(hitProxy);
  }

  applyThemeColors(capColor: number, capEmissive: number): void {
    this.capMat.color.setHex(capColor);
    this.capMat.emissive.setHex(capEmissive);
  }

  private depress(): void {
    this.isHeld = true;
    this.pressOffset = 0.0075;
    this.pressVelocity = 0;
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
    this.depress();
  }

  onObjectTouchEnd(): void {
    this.isHeld = false;
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    if (event.source.type !== 'direct-touch') {
      this.depress();
    }
  }

  onObjectSelectEnd(): void {
    this.isHeld = false;
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    const target = this.isHeld ? 0.007 : 0;
    // Spring return physics
    const k = 280;
    const d = 18;
    const force = (target - this.pressOffset) * k - this.pressVelocity * d;
    this.pressVelocity += force * dt;
    this.pressOffset += this.pressVelocity * dt;
    this.capGroup.position.y = 0.012 - Math.max(-0.0015, this.pressOffset);

    this.capMat.emissiveIntensity = this.hovered || this.isHeld ? 0.55 : 0.14;
  }

  dispose(): void {
    disposeObject3DResources(this);
  }
}

/**
 * Compact tactile micro-switch with amber status LED for toggling CRT scanlines.
 */
export class ScanlineToggleButton extends xb.Script {
  private readonly cap: THREE.Mesh;
  private readonly ledMat: THREE.MeshStandardMaterial;
  private enabled = true;
  private pressOffset = 0;
  private hovered = false;
  private readonly onToggle: (enabled: boolean) => void;

  constructor(onToggle: (enabled: boolean) => void) {
    super();
    this.name = 'ScanlineToggleButton';
    this.onToggle = onToggle;

    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.014, 0.016, 0.007, 20),
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.45,
        metalness: 0.65,
      }),
    );
    base.position.y = 0.0035;
    this.add(base);

    this.cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0105, 0.0115, 0.009, 20),
      new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.35,
        metalness: 0.35,
      }),
    );
    this.cap.position.y = 0.01;
    this.add(this.cap);

    this.ledMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: new THREE.Color(0x38bdf8),
      emissiveIntensity: 1.8,
      roughness: 0.2,
      metalness: 0.1,
    });
    const ledRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.0065, 0.0014, 8, 20),
      this.ledMat,
    );
    ledRing.rotation.x = Math.PI / 2;
    ledRing.position.y = 0.0046;
    this.cap.add(ledRing);

    const hitProxy = new THREE.Mesh(
      new THREE.CylinderGeometry(0.022, 0.022, 0.032, 16),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.y = 0.014;
    this.add(hitProxy);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  private trigger(): void {
    this.pressOffset = 0.0045;
    this.enabled = !this.enabled;
    this.onToggle(this.enabled);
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
    this.pressOffset = THREE.MathUtils.damp(this.pressOffset, 0, 18, dt);
    this.cap.position.y = 0.01 - this.pressOffset;

    if (this.enabled) {
      this.ledMat.color.setHex(0x38bdf8);
      this.ledMat.emissive.setHex(0x38bdf8);
      this.ledMat.emissiveIntensity = this.hovered ? 2.6 : 1.7;
    } else {
      this.ledMat.color.setHex(0x334155);
      this.ledMat.emissive.setHex(0x0f172a);
      this.ledMat.emissiveIntensity = this.hovered ? 0.5 : 0.1;
    }
  }

  dispose(): void {
    disposeObject3DResources(this);
  }
}

export interface RotaryKnobConfig {
  name: string;
  initialValue: number; // 0..1
  detents?: number; // If set (e.g. 3 for Environment moods), snaps to discrete steps
  ringColors?: number[]; // Optional distinct colors per LED segment
  onChange: (value: number, detentIndex: number) => void;
  onTick?: (normalized: number) => void;
}

/**
 * Physical knurled rotary dial with a diegetic LED indicator ring.
 * Supports smooth horizontal dragging (mouse, controller ray, or hand pinch)
 * AND quick click/poke preset cycling.
 */
export class RotaryKnob extends xb.Script {
  private readonly dialGroup: THREE.Group;
  private readonly bodyMat: THREE.MeshStandardMaterial;
  private readonly ledMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly ringColors: number[];
  private readonly detents: number;
  private readonly onChange: (value: number, detentIndex: number) => void;
  private readonly onTick?: (normalized: number) => void;

  private targetValue: number;
  private currentValue: number;
  private lastTickBucket: number;
  private hovered = false;

  // Active horizontal drag tracking
  private draggingController: xb.Controller | null = null;
  private dragStartWorld = new THREE.Vector3();
  private dragStartValue = 0;
  private maxDragDist = 0;

  constructor(config: RotaryKnobConfig) {
    super();
    this.name = config.name;
    this.detents = config.detents ?? 0;
    this.targetValue = THREE.MathUtils.clamp(config.initialValue, 0, 1);
    this.currentValue = this.targetValue;
    this.lastTickBucket = this.computeTickBucket(this.targetValue);
    this.onChange = config.onChange;
    this.onTick = config.onTick;
    this.ringColors = config.ringColors ?? [
      0x38bdf8, 0x38bdf8, 0x22d3ee, 0x22d3ee, 0x34d399, 0xa855f7, 0xc084fc,
      0xf472b6, 0xfb923c,
    ];

    // Base recessed escutcheon collar
    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.029, 0.031, 0.005, 32),
      new THREE.MeshStandardMaterial({
        color: 0x11151e,
        roughness: 0.55,
        metalness: 0.45,
      }),
    );
    collar.position.y = 0.0025;
    this.add(collar);

    // Diegetic LED indicator ring (9 discrete segments arranged in a 260-degree arc)
    const ledCount = this.ringColors.length;
    const ledGeo = new THREE.BoxGeometry(0.0036, 0.0024, 0.0055);
    for (let i = 0; i < ledCount; i++) {
      const t = ledCount > 1 ? i / (ledCount - 1) : 0.5;
      // Arc from -130 deg (bottom-left) clockwise over top to +130 deg (bottom-right)
      const angle = THREE.MathUtils.lerp(-2.27, 2.27, t);
      const r = 0.0255;
      const mat = new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        emissive: new THREE.Color(this.ringColors[i]),
        emissiveIntensity: 0.05,
        roughness: 0.2,
        metalness: 0.1,
      });
      this.ledMaterials.push(mat);

      const led = new THREE.Mesh(ledGeo, mat);
      led.position.set(Math.sin(angle) * r, 0.0056, -Math.cos(angle) * r);
      led.rotation.y = -angle;
      led.xb = { pointerEvents: 'none' };
      this.add(led);
    }

    // Rotating knurled dial assembly (LatheGeometry stepped skirt + aluminum cap + ridges)
    this.dialGroup = new THREE.Group();
    this.dialGroup.position.y = 0.005;
    this.add(this.dialGroup);

    const profile = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.02, 0.0),
      new THREE.Vector2(0.0195, 0.005),
      new THREE.Vector2(0.0175, 0.007),
      new THREE.Vector2(0.0168, 0.022),
      new THREE.Vector2(0.0145, 0.0245),
      new THREE.Vector2(0.0, 0.0245),
    ];
    this.bodyMat = new THREE.MeshStandardMaterial({
      color: 0x262c3a,
      roughness: 0.34,
      metalness: 0.72,
    });
    const dialMesh = new THREE.Mesh(new THREE.LatheGeometry(profile, 32), this.bodyMat);
    this.dialGroup.add(dialMesh);

    // Top brushed anodized aluminum crown disc
    const crown = new THREE.Mesh(
      new THREE.CylinderGeometry(0.014, 0.0145, 0.002, 28),
      new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.22,
        metalness: 0.9,
      }),
    );
    crown.position.y = 0.0248;
    this.dialGroup.add(crown);

    // Tactile knurling ribs around the perimeter (16 machined grooves)
    const ribGeo = new THREE.BoxGeometry(0.0018, 0.014, 0.0022);
    const ribMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.3,
      metalness: 0.8,
    });
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const rib = new THREE.Mesh(ribGeo, ribMat);
      rib.position.set(Math.sin(a) * 0.0172, 0.0145, Math.cos(a) * 0.0172);
      rib.rotation.y = a;
      this.dialGroup.add(rib);
    }

    // Glowing indicator pointer notch on top face (points forward at angle = 0)
    const pointer = new THREE.Mesh(
      new THREE.BoxGeometry(0.0028, 0.0026, 0.0095),
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: new THREE.Color(0x38bdf8),
        emissiveIntensity: 1.4,
        roughness: 0.2,
      }),
    );
    pointer.position.set(0, 0.026, -0.0068);
    this.dialGroup.add(pointer);

    // Generous hit cylinder for effortless grabbing/clicking
    const hitProxy = new THREE.Mesh(
      new THREE.CylinderGeometry(0.032, 0.032, 0.04, 18),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.y = 0.018;
    this.add(hitProxy);

    this.refreshLedRing();
  }

  setValue(value: number, silent = false): void {
    const clamped = THREE.MathUtils.clamp(value, 0, 1);
    const finalVal =
      this.detents > 1
        ? Math.round(clamped * (this.detents - 1)) / (this.detents - 1)
        : clamped;
    this.targetValue = finalVal;
    const bucket = this.computeTickBucket(finalVal);
    if (bucket !== this.lastTickBucket) {
      this.lastTickBucket = bucket;
      if (!silent) this.onTick?.(finalVal);
    }
    if (!silent) {
      const idx =
        this.detents > 1 ? Math.round(finalVal * (this.detents - 1)) : 0;
      this.onChange(finalVal, idx);
    }
    this.refreshLedRing();
  }

  getValue(): number {
    return this.targetValue;
  }

  private computeTickBucket(val: number): number {
    const steps = this.detents > 1 ? this.detents - 1 : 10;
    return Math.round(val * steps);
  }

  private stepPreset(): void {
    if (this.detents > 1) {
      const idx = Math.round(this.targetValue * (this.detents - 1));
      const nextIdx = (idx + 1) % this.detents;
      this.setValue(nextIdx / (this.detents - 1));
    } else {
      // Cycle 0% -> 50% -> 100% -> 0% on tap/poke
      if (this.targetValue < 0.25) this.setValue(0.5);
      else if (this.targetValue < 0.75) this.setValue(1.0);
      else this.setValue(0.0);
    }
  }

  private samplePointerOnKnobPlane(
    controller: xb.Controller,
    out: THREE.Vector3,
  ): boolean {
    this.getWorldPosition(_knobWorldPos);
    this.getWorldQuaternion(_knobWorldQuat);
    _knobWorldUp.set(0, 1, 0).applyQuaternion(_knobWorldQuat).normalize();
    _knobPlane.setFromNormalAndCoplanarPoint(_knobWorldUp, _knobWorldPos);

    controller.getWorldPosition(_rayOrigin);
    controller.getWorldQuaternion(_ctrlWorldQuat);
    _rayDir.set(0, 0, -1).applyQuaternion(_ctrlWorldQuat).normalize();
    _ray.set(_rayOrigin, _rayDir);

    if (_ray.intersectPlane(_knobPlane, out)) {
      return true;
    }
    // Fallback to controller world position for direct hand pinch
    out.copy(_rayOrigin);
    return true;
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
    this.stepPreset();
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    if (event.source.type === 'direct-touch') return;
    this.draggingController = event.source.controller;
    this.dragStartValue = this.targetValue;
    this.maxDragDist = 0;

    if (event.intersection) {
      this.dragStartWorld.copy(event.intersection.point);
    } else {
      this.samplePointerOnKnobPlane(event.source.controller, this.dragStartWorld);
    }
  }

  onSelecting(event: xb.SelectEvent): void {
    if (!this.draggingController || event.source.controller !== this.draggingController) {
      return;
    }

    this.samplePointerOnKnobPlane(this.draggingController, _hitPoint);
    _deltaVec.subVectors(_hitPoint, this.dragStartWorld);
    this.maxDragDist = Math.max(this.maxDragDist, _deltaVec.length());

    // Project horizontal drag onto the knob's world right vector (+X)
    this.getWorldQuaternion(_knobWorldQuat);
    _knobWorldRight.set(1, 0, 0).applyQuaternion(_knobWorldQuat).normalize();
    const horizDelta = _deltaVec.dot(_knobWorldRight);

    // 14cm horizontal sweep spans full knob range [0, 1]
    const sensitivity = 1 / 0.14;
    if (this.maxDragDist > 0.008) {
      const rawNext = THREE.MathUtils.clamp(
        this.dragStartValue + horizDelta * sensitivity,
        0,
        1,
      );
      if (Math.abs(rawNext - this.targetValue) > 0.004) {
        this.setValue(rawNext);
      }
    }
  }

  onSelectEnd(event: xb.SelectEndEvent): void {
    if (!this.draggingController || event.source.controller !== this.draggingController) {
      return;
    }
    const wasTap = this.maxDragDist <= 0.008;
    this.draggingController = null;
    if (wasTap) {
      this.stepPreset();
    }
  }

  private refreshLedRing(): void {
    const count = this.ledMaterials.length;
    if (this.detents > 1) {
      // Discrete mood mode: illuminate a vibrant cluster for the active mood
      const activeIdx = Math.round(this.targetValue * (this.detents - 1));
      const perCluster = Math.max(1, Math.floor(count / this.detents));
      const start = activeIdx * perCluster;
      const end = activeIdx === this.detents - 1 ? count : start + perCluster;
      for (let i = 0; i < count; i++) {
        const lit = i >= start && i < end;
        const mat = this.ledMaterials[i];
        mat.color.setHex(lit ? this.ringColors[i] : 0x1e293b);
        mat.emissiveIntensity = lit ? 2.2 : 0.06;
      }
    } else {
      // Continuous progress arc: fill LEDs up to current morph level
      const litCount = Math.round(this.targetValue * count);
      for (let i = 0; i < count; i++) {
        const lit = i < Math.max(1, litCount);
        const mat = this.ledMaterials[i];
        mat.color.setHex(lit ? this.ringColors[i] : 0x1e293b);
        mat.emissiveIntensity = lit ? (i < litCount ? 2.1 : 0.65) : 0.06;
      }
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.currentValue = THREE.MathUtils.damp(
      this.currentValue,
      this.targetValue,
      14,
      dt,
    );
    // Rotate dial from +130 deg (left) to -130 deg (right) around Y
    this.dialGroup.rotation.y = THREE.MathUtils.lerp(2.27, -2.27, this.currentValue);

    const activeHighlight = this.hovered || this.draggingController !== null;
    this.bodyMat.color.setHex(activeHighlight ? 0x334155 : 0x262c3a);
  }

  dispose(): void {
    disposeObject3DResources(this);
  }
}

/**
 * Compact front-panel tactile micro push-button with procedural label &
 * brief confirmation LED flash (used for instant SAVE and LOAD next to the
 * Memory Card slot).
 */
export class MicroActionButton extends xb.Script {
  private readonly cap: THREE.Mesh;
  private readonly rimMat: THREE.MeshStandardMaterial;
  private readonly labelTex: THREE.CanvasTexture;
  private readonly baseColorHex: number;
  private pressOffset = 0;
  private flashTimer = 0;
  private hovered = false;
  private readonly onPress: () => void;

  constructor(
    label: string,
    accentHex: number,
    accentCss: string,
    onPress: () => void,
  ) {
    super();
    this.name = `MicroActionButton_${label}`;
    this.baseColorHex = accentHex;
    this.onPress = onPress;

    const canvas = document.createElement('canvas');
    canvas.width = 192;
    canvas.height = 96;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 192, 96);
    ctx.strokeStyle = accentCss;
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, 184, 88);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 42px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 96, 50);

    this.labelTex = new THREE.CanvasTexture(canvas);
    this.labelTex.colorSpace = THREE.SRGBColorSpace;
    this.labelTex.generateMipmaps = false;
    this.labelTex.minFilter = THREE.LinearFilter;
    this.labelTex.magFilter = THREE.LinearFilter;
    this.labelTex.needsUpdate = true;

    this.rimMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: new THREE.Color(accentHex),
      emissiveIntensity: 0.45,
      roughness: 0.25,
    });
    const collar = new THREE.Mesh(
      new THREE.BoxGeometry(0.036, 0.018, 0.008),
      this.rimMat,
    );
    this.add(collar);

    this.cap = new THREE.Mesh(
      new THREE.BoxGeometry(0.032, 0.015, 0.01),
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.35,
        metalness: 0.3,
      }),
    );
    this.cap.position.z = 0.004;
    this.add(this.cap);

    const decal = new THREE.Mesh(
      new THREE.PlaneGeometry(0.03, 0.0135),
      new THREE.MeshBasicMaterial({
        map: this.labelTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    decal.position.z = 0.0054;
    this.cap.add(decal);

    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.044, 0.03, 0.028),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.z = 0.008;
    this.add(hitProxy);
  }

  flashConfirm(colorHex = 0x4ade80): void {
    this.rimMat.color.setHex(colorHex);
    this.rimMat.emissive.setHex(colorHex);
    this.flashTimer = 0.5;
  }

  private trigger(): void {
    this.pressOffset = 0.0045;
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
    this.pressOffset = THREE.MathUtils.damp(this.pressOffset, 0, 18, dt);
    this.cap.position.z = 0.004 - this.pressOffset;

    if (this.flashTimer > 0) {
      this.flashTimer = Math.max(0, this.flashTimer - dt);
      this.rimMat.emissiveIntensity = 2.8;
      if (this.flashTimer === 0) {
        this.rimMat.color.setHex(this.baseColorHex);
        this.rimMat.emissive.setHex(this.baseColorHex);
      }
    } else {
      this.rimMat.emissiveIntensity = this.hovered ? 1.5 : 0.45;
    }
  }

  dispose(): void {
    this.labelTex.dispose();
    disposeObject3DResources(this);
  }
}
