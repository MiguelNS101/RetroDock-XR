import * as THREE from 'three';
import * as xb from 'xrblocks';
import { RotaryKnob } from '../console/PhysicalControls.ts';
import type { LocalBoxColliderSpec } from '../physics/CartridgePhysicsWorld.ts';
import { createContactShadowPlane } from '../textures/ContactShadowFactory.ts';
import { createMicroGrainBumpTexture } from '../textures/ProceduralTextures.ts';
import { ENV_MOOD_ORDER, type EnvironmentMood } from '../types.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';
import type { AudioVisualizerLevels } from './MasterAudioBus.ts';

export const AV_TOWER_DEFAULT_POS = new THREE.Vector3(-0.65, 0.72, -0.5);
export const AV_TOWER_DEFAULT_YAW = THREE.MathUtils.degToRad(25);

const TOWER_WIDTH = 0.37;
const SPEAKER_HEIGHT = 0.275;
const SPEAKER_DEPTH = 0.175;
const MIXER_HEIGHT = 0.245;
const MIXER_DEPTH = 0.215;
const VU_SEGMENTS = 8;

// Scratch objects (zero per-frame GC allocations)
const _faderWorldPos = new THREE.Vector3();
const _faderWorldQuat = new THREE.Quaternion();
const _faderPlaneNormal = new THREE.Vector3();
const _faderUpAxis = new THREE.Vector3();
const _faderPlane = new THREE.Plane();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _ray = new THREE.Ray();
const _hitPoint = new THREE.Vector3();
const _deltaVec = new THREE.Vector3();
const _ctrlQuat = new THREE.Quaternion();

export interface AvControlTowerCallbacks {
  onVolumeChange: (volume: number) => void;
  onMuteToggle: (muted: boolean) => void;
  onBassChange: (normalized: number) => void;
  onSpatialSpeakerToggle: (spatial: boolean) => void;
  onCurvatureChange: (value: number) => void;
  onScanlineGlowChange: (value: number) => void;
  onAspectRatioChange: (mode: '16:9' | '4:3') => void;
  onEnvMoodIndexChange: (index: number) => void;
  onCycleTheme: (direction: 1 | -1) => void;
  onAutoMatchToggle: (enabled: boolean) => void;
  onKnobTick: (normalized: number) => void;
  onButtonClick: () => void;
}

function makeCanvasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Physical vertical sliding Master Volume Fader mounted on the angled mixer deck.
 * Slides along local -Z (top = 100%) to +Z (bottom = 0%) via ray or pinch drag.
 */
class MasterVolumeFader extends xb.Script {
  private readonly trackLength = 0.098;
  private readonly capGroup = new THREE.Group();
  private readonly capBodyMat: THREE.MeshStandardMaterial;
  private readonly centerLedMat: THREE.MeshStandardMaterial;
  private readonly fillBarMesh: THREE.Mesh;
  private readonly fillBarMat: THREE.MeshStandardMaterial;
  private readonly onChange: (value: number) => void;
  private readonly onTick?: (value: number) => void;

  private value: number;
  private visualValue: number;
  private muted = false;
  private hovered = false;
  private lastTickBucket = 8;
  private draggingController: xb.Controller | null = null;
  private dragStartWorld = new THREE.Vector3();
  private dragStartValue = 0.85;

  constructor(
    initialValue: number,
    onChange: (value: number) => void,
    onTick?: (value: number) => void,
  ) {
    super();
    this.name = 'AvMasterVolumeFader';
    this.value = THREE.MathUtils.clamp(initialValue, 0, 1);
    this.visualValue = this.value;
    this.lastTickBucket = Math.round(this.value * 10);
    this.onChange = onChange;
    this.onTick = onTick;

    // Recessed brushed metal fader bezel
    const bezel = new THREE.Mesh(
      new THREE.BoxGeometry(0.036, 0.004, this.trackLength + 0.022),
      new THREE.MeshStandardMaterial({
        color: 0x151923,
        roughness: 0.5,
        metalness: 0.45,
      }),
    );
    bezel.position.y = 0.002;
    this.add(bezel);

    // Dark recessed center slot groove
    const groove = new THREE.Mesh(
      new THREE.BoxGeometry(0.006, 0.003, this.trackLength + 0.006),
      new THREE.MeshBasicMaterial({ color: 0x05070c }),
    );
    groove.position.y = 0.0036;
    this.add(groove);

    // Illuminated cyan level bar underneath the fader cap
    this.fillBarMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: new THREE.Color(0x06b6d4),
      emissiveIntensity: 1.5,
      roughness: 0.25,
    });
    this.fillBarMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.0042, 0.0022, 1),
      this.fillBarMat,
    );
    this.fillBarMesh.position.y = 0.0046;
    this.fillBarMesh.xb = { pointerEvents: 'none' };
    this.add(this.fillBarMesh);

    // Calibrated tick marks flanking the groove
    const tickMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.4,
      metalness: 0.6,
    });
    const tickGeo = new THREE.BoxGeometry(0.0055, 0.001, 0.0014);
    for (let i = 0; i <= 10; i++) {
      const z = THREE.MathUtils.lerp(
        this.trackLength * 0.5,
        -this.trackLength * 0.5,
        i / 10,
      );
      const scaleX = i % 5 === 0 ? 1.4 : 0.85;
      for (const side of [-1, 1]) {
        const tick = new THREE.Mesh(tickGeo, tickMat);
        tick.scale.x = scaleX;
        tick.position.set(side * 0.0115, 0.0044, z);
        tick.xb = { pointerEvents: 'none' };
        this.add(tick);
      }
    }

    // Machined studio T-bar fader cap
    this.capBodyMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.28,
      metalness: 0.82,
    });
    const capBase = new THREE.Mesh(
      new THREE.BoxGeometry(0.025, 0.011, 0.019),
      this.capBodyMat,
    );
    capBase.position.y = 0.009;
    this.capGroup.add(capBase);

    const capTop = new THREE.Mesh(
      new THREE.BoxGeometry(0.026, 0.004, 0.014),
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.45,
        metalness: 0.35,
      }),
    );
    capTop.position.y = 0.015;
    this.capGroup.add(capTop);

    this.centerLedMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: new THREE.Color(0x22d3ee),
      emissiveIntensity: 2.0,
      roughness: 0.2,
    });
    const centerLine = new THREE.Mesh(
      new THREE.BoxGeometry(0.024, 0.0022, 0.0026),
      this.centerLedMat,
    );
    centerLine.position.y = 0.0172;
    this.capGroup.add(centerLine);

    this.add(this.capGroup);

    // Generous hit box spanning the full fader travel for comfortable pinching/dragging
    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.048, 0.036, this.trackLength + 0.034),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.y = 0.014;
    this.add(hitProxy);

    this.syncVisualPosition();
  }

  setValue(val: number, silent = false): void {
    const next = THREE.MathUtils.clamp(val, 0, 1);
    this.value = next;
    const bucket = Math.round(next * 10);
    if (bucket !== this.lastTickBucket) {
      this.lastTickBucket = bucket;
      if (!silent) this.onTick?.(next);
    }
    if (!silent) {
      this.onChange(next);
    }
  }

  setMutedVisual(muted: boolean): void {
    this.muted = muted;
  }

  private samplePointerOnFaderPlane(
    controller: xb.Controller,
    out: THREE.Vector3,
  ): void {
    this.getWorldPosition(_faderWorldPos);
    this.getWorldQuaternion(_faderWorldQuat);
    _faderPlaneNormal.set(0, 1, 0).applyQuaternion(_faderWorldQuat).normalize();
    _faderPlane.setFromNormalAndCoplanarPoint(_faderPlaneNormal, _faderWorldPos);

    controller.getWorldPosition(_rayOrigin);
    controller.getWorldQuaternion(_ctrlQuat);
    _rayDir.set(0, 0, -1).applyQuaternion(_ctrlQuat).normalize();
    _ray.set(_rayOrigin, _rayDir);

    if (!_ray.intersectPlane(_faderPlane, out)) {
      out.copy(_rayOrigin);
    }
  }

  private applyWorldPointDirect(worldPt: THREE.Vector3): void {
    this.getWorldPosition(_faderWorldPos);
    this.getWorldQuaternion(_faderWorldQuat);
    // Local -Z points UP the slanted mixer panel (100% volume)
    _faderUpAxis.set(0, 0, -1).applyQuaternion(_faderWorldQuat).normalize();
    _deltaVec.subVectors(worldPt, _faderWorldPos);
    const alongTrack = _deltaVec.dot(_faderUpAxis);
    const normalized = THREE.MathUtils.clamp(
      (alongTrack + this.trackLength * 0.5) / this.trackLength,
      0,
      1,
    );
    this.setValue(normalized);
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
    event.source.controller.getWorldPosition(_hitPoint);
    this.applyWorldPointDirect(_hitPoint);
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    if (event.source.type === 'direct-touch') return;
    this.draggingController = event.source.controller;
    if (event.intersection) {
      this.applyWorldPointDirect(event.intersection.point);
      this.dragStartWorld.copy(event.intersection.point);
    } else {
      this.samplePointerOnFaderPlane(event.source.controller, this.dragStartWorld);
    }
    this.dragStartValue = this.value;
  }

  onSelecting(event: xb.SelectEvent): void {
    if (
      !this.draggingController ||
      event.source.controller !== this.draggingController
    ) {
      return;
    }
    this.samplePointerOnFaderPlane(this.draggingController, _hitPoint);
    this.getWorldQuaternion(_faderWorldQuat);
    _faderUpAxis.set(0, 0, -1).applyQuaternion(_faderWorldQuat).normalize();
    _deltaVec.subVectors(_hitPoint, this.dragStartWorld);
    const deltaUp = _deltaVec.dot(_faderUpAxis);
    const next = THREE.MathUtils.clamp(
      this.dragStartValue + deltaUp / this.trackLength,
      0,
      1,
    );
    if (Math.abs(next - this.value) > 0.004) {
      this.setValue(next);
    }
  }

  onSelectEnd(event: xb.SelectEndEvent): void {
    if (
      this.draggingController &&
      event.source.controller === this.draggingController
    ) {
      this.draggingController = null;
    }
  }

  private syncVisualPosition(): void {
    const z = THREE.MathUtils.lerp(
      this.trackLength * 0.5,
      -this.trackLength * 0.5,
      this.visualValue,
    );
    this.capGroup.position.z = z;

    const fillLen = Math.max(0.002, this.trackLength * this.visualValue);
    this.fillBarMesh.scale.z = fillLen;
    this.fillBarMesh.position.z = this.trackLength * 0.5 - fillLen * 0.5;
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.visualValue = THREE.MathUtils.damp(this.visualValue, this.value, 18, dt);
    this.syncVisualPosition();

    const active = this.hovered || this.draggingController !== null;
    this.capBodyMat.color.setHex(active ? 0xf8fafc : 0xcbd5e1);

    if (this.muted) {
      this.centerLedMat.color.setHex(0xf87171);
      this.centerLedMat.emissive.setHex(0xef4444);
      this.centerLedMat.emissiveIntensity = 1.6;
      this.fillBarMat.color.setHex(0xef4444);
      this.fillBarMat.emissive.setHex(0x991b1b);
      this.fillBarMat.emissiveIntensity = 0.65;
    } else {
      this.centerLedMat.color.setHex(0x38bdf8);
      this.centerLedMat.emissive.setHex(0x22d3ee);
      this.centerLedMat.emissiveIntensity = active ? 2.8 : 1.9;
      this.fillBarMat.color.setHex(0x22d3ee);
      this.fillBarMat.emissive.setHex(0x06b6d4);
      this.fillBarMat.emissiveIntensity = 1.45;
    }
  }

  dispose(): void {
    disposeObject3DResources(this);
  }
}

/**
 * Tactile backlit studio toggle button used for MUTE, 4:3 / 16:9 ASPECT, and
 * 3D SPEAKER / STEREO spatial audio routing.
 */
class TactileBacklitSwitch extends xb.Script {
  private readonly cap: THREE.Mesh;
  private readonly capMat: THREE.MeshStandardMaterial;
  private readonly ledMat: THREE.MeshStandardMaterial;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly tex: THREE.CanvasTexture;
  private readonly onToggle: (active: boolean) => void;

  private readonly labelOff: string;
  private readonly labelOn: string;
  private readonly colorOffHex: number;
  private readonly colorOnHex: number;
  private readonly cssOff: string;
  private readonly cssOn: string;

  private active: boolean;
  private pressOffset = 0;
  private hovered = false;

  constructor(config: {
    name: string;
    width: number;
    depth: number;
    labelOff: string;
    labelOn: string;
    colorOffHex: number;
    colorOnHex: number;
    cssOff: string;
    cssOn: string;
    initialActive?: boolean;
    onToggle: (active: boolean) => void;
  }) {
    super();
    this.name = config.name;
    this.labelOff = config.labelOff;
    this.labelOn = config.labelOn;
    this.colorOffHex = config.colorOffHex;
    this.colorOnHex = config.colorOnHex;
    this.cssOff = config.cssOff;
    this.cssOn = config.cssOn;
    this.active = Boolean(config.initialActive);
    this.onToggle = config.onToggle;

    this.canvas = document.createElement('canvas');
    this.canvas.width = 256;
    this.canvas.height = 112;
    this.ctx = this.canvas.getContext('2d')!;
    this.tex = makeCanvasTexture(this.canvas);

    // Socket housing
    const housing = new THREE.Mesh(
      new THREE.BoxGeometry(config.width + 0.006, 0.008, config.depth + 0.006),
      new THREE.MeshStandardMaterial({
        color: 0x111520,
        roughness: 0.55,
        metalness: 0.4,
      }),
    );
    housing.position.y = 0.004;
    this.add(housing);

    // Backlit tactile cap
    this.capMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      emissive: new THREE.Color(this.colorOffHex),
      emissiveIntensity: 0.18,
      roughness: 0.34,
      metalness: 0.25,
    });
    this.cap = new THREE.Mesh(
      new THREE.BoxGeometry(config.width, 0.009, config.depth),
      this.capMat,
    );
    this.cap.position.y = 0.01;
    this.add(this.cap);

    // Crisp silk-screened dynamic label on top of cap
    const decal = new THREE.Mesh(
      new THREE.PlaneGeometry(config.width - 0.004, config.depth - 0.004),
      new THREE.MeshBasicMaterial({
        map: this.tex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    decal.rotation.x = -Math.PI / 2;
    decal.position.y = 0.0048;
    decal.xb = { pointerEvents: 'none' };
    this.cap.add(decal);

    // Status LED strip along front edge of cap
    this.ledMat = new THREE.MeshStandardMaterial({
      color: this.colorOffHex,
      emissive: new THREE.Color(this.colorOffHex),
      emissiveIntensity: 1.5,
      roughness: 0.2,
    });
    const ledBar = new THREE.Mesh(
      new THREE.BoxGeometry(config.width * 0.72, 0.0022, 0.0028),
      this.ledMat,
    );
    ledBar.position.set(0, 0.0048, config.depth * 0.36);
    ledBar.xb = { pointerEvents: 'none' };
    this.cap.add(ledBar);

    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(config.width + 0.016, 0.032, config.depth + 0.016),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.y = 0.014;
    this.add(hitProxy);

    this.redrawCap();
  }

  setActive(active: boolean, silent = true): void {
    if (this.active === active) return;
    this.active = active;
    this.redrawCap();
    if (!silent) {
      this.onToggle(this.active);
    }
  }

  isActive(): boolean {
    return this.active;
  }

  private trigger(): void {
    this.pressOffset = 0.0045;
    this.active = !this.active;
    this.redrawCap();
    this.onToggle(this.active);
  }

  private redrawCap(): void {
    const { ctx, canvas } = this;
    const accent = this.active ? this.cssOn : this.cssOff;
    const label = this.active ? this.labelOn : this.labelOff;

    ctx.fillStyle = this.active ? '#1a1118' : '#0f172a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = accent;
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);

    ctx.fillStyle = '#f8fafc';
    ctx.font = `900 ${label.length > 9 ? 28 : 34}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, canvas.width / 2, canvas.height * 0.44);

    this.tex.needsUpdate = true;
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

    const hex = this.active ? this.colorOnHex : this.colorOffHex;
    this.capMat.emissive.setHex(hex);
    this.capMat.emissiveIntensity = this.active
      ? this.hovered
        ? 0.65
        : 0.42
      : this.hovered
        ? 0.35
        : 0.14;
    this.ledMat.color.setHex(hex);
    this.ledMat.emissive.setHex(hex);
    this.ledMat.emissiveIntensity = this.active ? 2.6 : 1.1;
  }

  dispose(): void {
    this.tex.dispose();
    disposeObject3DResources(this);
  }
}

/**
 * Standalone Left-Side Retro-Futuristic A/V Control Tower:
 *  - Upper Section: Reactive 3D Studio Monitor Speaker with audio-driven woofer
 *    excursion, flanking 8-segment LED VU-meter columns, tweeter dome, bass port,
 *    and physical "3D SPKR / STEREO" spatial audio toggle.
 *  - Lower Section: Angled Audio Mixer & Screen Calibration Console featuring:
 *    Master Volume Fader + Live Digital Readout, Backlit MUTE Button, Retro Bass/Tone
 *    Rotary Knob, CRT Curvature Knob, Scanline & Glow Knob, 4:3/16:9 Aspect Switch,
 *    and 3-detent Environment Mood Knob.
 *  - Top & side anodized grab handles for independent MR repositioning/rotation.
 */
export class AvControlTower extends xb.Script {
  readonly handlesGroup = new THREE.Group();

  private readonly callbacks: AvControlTowerCallbacks;
  private readonly grainTex: THREE.CanvasTexture;
  private readonly mixerLegendTex: THREE.CanvasTexture;
  private readonly speakerBadgeTex: THREE.CanvasTexture;
  private readonly volReadoutCanvas: HTMLCanvasElement;
  private readonly volReadoutCtx: CanvasRenderingContext2D;
  private readonly volReadoutTex: THREE.CanvasTexture;

  // Upper reactive studio speaker components
  private readonly speakerConeAnchor = new THREE.Object3D();
  private readonly wooferConeGroup = new THREE.Group();
  private readonly wooferAccentRingMat: THREE.MeshStandardMaterial;
  private readonly vuLeftMats: THREE.MeshStandardMaterial[] = [];
  private readonly vuRightMats: THREE.MeshStandardMaterial[] = [];
  private readonly vuLeftMeshes: THREE.Mesh[] = [];
  private readonly vuRightMeshes: THREE.Mesh[] = [];
  private readonly spatialToggle: TactileBacklitSwitch;

  // Lower mixer & screen calibration controls
  private readonly volumeFader: MasterVolumeFader;
  private readonly muteButton: TactileBacklitSwitch;
  private readonly bassKnob: RotaryKnob;
  private readonly curvatureKnob: RotaryKnob;
  private readonly scanlineKnob: RotaryKnob;
  private readonly aspectSwitch: TactileBacklitSwitch;
  private readonly envKnob: RotaryKnob;

  // Modular Console Shell Theme controls (lower-front sub-deck)
  private readonly themeCycleBtn: TactileBacklitSwitch;
  private readonly autoMatchSwitch: TactileBacklitSwitch;
  private readonly themePlateCanvas: HTMLCanvasElement;
  private readonly themePlateCtx: CanvasRenderingContext2D;
  private readonly themePlateTex: THREE.CanvasTexture;
  private readonly themePlateBorderMat: THREE.MeshStandardMaterial;

  private lastReadoutKey = '';
  private lastThemePlateKey = '';
  private currentVolume = 0.85;
  private currentMuted = false;

  constructor(callbacks: AvControlTowerCallbacks) {
    super();
    this.name = 'AvControlTower';
    this.callbacks = callbacks;

    this.position.copy(AV_TOWER_DEFAULT_POS);
    this.rotation.y = AV_TOWER_DEFAULT_YAW;

    // Independent MR manipulation via top & side grab handles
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

    this.grainTex = createMicroGrainBumpTexture();
    this.mixerLegendTex = this.createMixerLegendTexture();
    this.speakerBadgeTex = this.createSpeakerBadgeTexture();

    this.volReadoutCanvas = document.createElement('canvas');
    this.volReadoutCanvas.width = 256;
    this.volReadoutCanvas.height = 96;
    this.volReadoutCtx = this.volReadoutCanvas.getContext('2d')!;
    this.volReadoutTex = makeCanvasTexture(this.volReadoutCanvas);

    this.themePlateCanvas = document.createElement('canvas');
    this.themePlateCanvas.width = 512;
    this.themePlateCanvas.height = 144;
    this.themePlateCtx = this.themePlateCanvas.getContext('2d')!;
    this.themePlateTex = makeCanvasTexture(this.themePlateCanvas);
    this.themePlateBorderMat = new THREE.MeshStandardMaterial({
      color: 0x8b5cf6,
      emissive: new THREE.Color(0x8b5cf6),
      emissiveIntensity: 1.1,
      roughness: 0.25,
    });

    // Pre-rendered soft contact shadow beneath the A/V Tower plinth
    const shadow = createContactShadowPlane(
      TOWER_WIDTH + 0.08,
      MIXER_DEPTH + 0.08,
      0.58,
      'rect',
    );
    shadow.position.set(0, 0.001, 0.012);
    this.add(shadow);

    const cabinetMat = new THREE.MeshStandardMaterial({
      color: 0x1d222e,
      roughness: 0.56,
      metalness: 0.25,
      bumpMap: this.grainTex,
      bumpScale: 0.0007,
    });
    const darkMatteMat = new THREE.MeshStandardMaterial({
      color: 0x0e1118,
      roughness: 0.72,
      metalness: 0.18,
    });
    const brushedAluMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.24,
      metalness: 0.88,
    });
    const accentCyanMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: new THREE.Color(0x0284c7),
      emissiveIntensity: 0.85,
      roughness: 0.25,
    });

    // =========================================================================
    // 1. LOWER MIXER CHASSIS (grounded at y = 0, angled console face)
    // =========================================================================
    const lowerPlinth = new THREE.Mesh(
      new THREE.BoxGeometry(TOWER_WIDTH, 0.026, MIXER_DEPTH),
      darkMatteMat,
    );
    lowerPlinth.position.set(0, 0.013, 0.015);
    this.add(lowerPlinth);

    // Rubber acoustic isolation feet
    const footGeo = new THREE.CylinderGeometry(0.014, 0.016, 0.006, 12);
    for (const [fx, fz] of [
      [-TOWER_WIDTH * 0.42, -MIXER_DEPTH * 0.4],
      [TOWER_WIDTH * 0.42, -MIXER_DEPTH * 0.4],
      [-TOWER_WIDTH * 0.42, MIXER_DEPTH * 0.46],
      [TOWER_WIDTH * 0.42, MIXER_DEPTH * 0.46],
    ] as Array<[number, number]>) {
      const foot = new THREE.Mesh(footGeo, darkMatteMat);
      foot.position.set(fx, 0.003, fz);
      this.add(foot);
    }

    // Rear lower enclosure block supporting the speaker tower above
    const lowerRearBody = new THREE.Mesh(
      new THREE.BoxGeometry(TOWER_WIDTH - 0.008, MIXER_HEIGHT - 0.02, SPEAKER_DEPTH),
      cabinetMat,
    );
    lowerRearBody.position.set(0, 0.026 + (MIXER_HEIGHT - 0.02) * 0.5, -0.004);
    this.add(lowerRearBody);

    // Brushed metallic cheek rails flanking the angled mixer deck
    const sideCheekGeo = new THREE.BoxGeometry(0.012, MIXER_HEIGHT - 0.015, MIXER_DEPTH + 0.006);
    for (const side of [-1, 1]) {
      const cheek = new THREE.Mesh(sideCheekGeo, brushedAluMat);
      cheek.position.set(
        side * (TOWER_WIDTH * 0.5 - 0.002),
        0.02 + (MIXER_HEIGHT - 0.015) * 0.5,
        0.015,
      );
      this.add(cheek);
    }

    // Subtle cyan under-lip accent bar along the front base
    const baseGlowStrip = new THREE.Mesh(
      new THREE.BoxGeometry(TOWER_WIDTH - 0.03, 0.004, 0.005),
      accentCyanMat,
    );
    baseGlowStrip.position.set(0, 0.024, MIXER_DEPTH * 0.5 + 0.017);
    baseGlowStrip.xb = { pointerEvents: 'none' };
    this.add(baseGlowStrip);

    // =========================================================================
    // 2. UPPER REACTIVE 3D STUDIO MONITOR SPEAKER ENCLOSURE
    // =========================================================================
    const speakerBaseY = MIXER_HEIGHT + 0.008;
    const speakerCenterY = speakerBaseY + SPEAKER_HEIGHT * 0.5;

    // Isolation divider plate between mixer and studio monitor
    const dividerPlate = new THREE.Mesh(
      new THREE.BoxGeometry(TOWER_WIDTH + 0.008, 0.012, SPEAKER_DEPTH + 0.016),
      brushedAluMat,
    );
    dividerPlate.position.set(0, speakerBaseY - 0.004, -0.002);
    this.add(dividerPlate);

    // Main speaker cabinet body
    const speakerCabinet = new THREE.Mesh(
      new THREE.BoxGeometry(TOWER_WIDTH - 0.006, SPEAKER_HEIGHT, SPEAKER_DEPTH),
      cabinetMat,
    );
    speakerCabinet.position.set(0, speakerCenterY, -0.004);
    this.add(speakerCabinet);

    // Recessed matte-black front acoustic baffle
    const baffleZ = SPEAKER_DEPTH * 0.5 - 0.006;
    const baffle = new THREE.Mesh(
      new THREE.BoxGeometry(TOWER_WIDTH - 0.032, SPEAKER_HEIGHT - 0.026, 0.01),
      darkMatteMat,
    );
    baffle.position.set(0, speakerCenterY, baffleZ);
    this.add(baffle);

    // Brushed aluminum outer speaker frame bars
    const frameHBarGeo = new THREE.BoxGeometry(TOWER_WIDTH - 0.004, 0.012, 0.018);
    const frameTop = new THREE.Mesh(frameHBarGeo, brushedAluMat);
    frameTop.position.set(0, speakerBaseY + SPEAKER_HEIGHT - 0.006, baffleZ + 0.004);
    this.add(frameTop);

    const frameBot = new THREE.Mesh(frameHBarGeo, brushedAluMat);
    frameBot.position.set(0, speakerBaseY + 0.006, baffleZ + 0.004);
    this.add(frameBot);

    const frameVBarGeo = new THREE.BoxGeometry(0.012, SPEAKER_HEIGHT, 0.018);
    for (const side of [-1, 1]) {
      const bar = new THREE.Mesh(frameVBarGeo, brushedAluMat);
      bar.position.set(side * (TOWER_WIDTH * 0.5 - 0.008), speakerCenterY, baffleZ + 0.004);
      this.add(bar);
    }

    // Studio monitor brand badge plate (top-left of speaker baffle)
    const badgePlate = new THREE.Mesh(
      new THREE.PlaneGeometry(0.115, 0.032),
      new THREE.MeshBasicMaterial({
        map: this.speakerBadgeTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    );
    badgePlate.position.set(-0.095, speakerBaseY + SPEAKER_HEIGHT - 0.034, baffleZ + 0.006);
    badgePlate.xb = { pointerEvents: 'none' };
    this.add(badgePlate);

    // Silk-dome Tweeter + brushed waveguide (upper center)
    const tweeterY = speakerBaseY + SPEAKER_HEIGHT - 0.044;
    const tweeterRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.024, 0.0042, 12, 28),
      brushedAluMat,
    );
    tweeterRing.position.set(0, tweeterY, baffleZ + 0.006);
    this.add(tweeterRing);

    const tweeterDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.016, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.55),
      new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.22,
        metalness: 0.72,
      }),
    );
    tweeterDome.rotation.x = Math.PI / 2;
    tweeterDome.position.set(0, tweeterY, baffleZ + 0.005);
    this.add(tweeterDome);

    // Physical Spatial Audio Toggle ("3D SPKR / STEREO") on top-right of speaker bezel
    this.spatialToggle = new TactileBacklitSwitch({
      name: 'SpatialSpeakerToggle',
      width: 0.072,
      depth: 0.032,
      labelOff: 'STEREO',
      labelOn: '3D SPKR',
      colorOffHex: 0xf59e0b,
      colorOnHex: 0x22d3ee,
      cssOff: '#f59e0b',
      cssOn: '#22d3ee',
      initialActive: false,
      onToggle: (spatial) => {
        this.callbacks.onButtonClick();
        this.callbacks.onSpatialSpeakerToggle(spatial);
      },
    });
    // Rotate so the switch cap faces forward (+Z) out of the speaker baffle
    this.spatialToggle.rotation.x = Math.PI / 2;
    this.spatialToggle.position.set(0.108, speakerBaseY + SPEAKER_HEIGHT - 0.038, baffleZ + 0.003);
    this.add(this.spatialToggle);

    // Large Reactive 3D Woofer Assembly (center of speaker baffle)
    const wooferY = speakerBaseY + 0.122;
    this.speakerConeAnchor.name = 'StudioSpeakerConeAnchor';
    this.speakerConeAnchor.position.set(0, wooferY, baffleZ + 0.006);
    this.add(this.speakerConeAnchor);

    // Machined outer metallic basket rim
    const wooferRim = new THREE.Mesh(
      new THREE.TorusGeometry(0.078, 0.0065, 14, 36),
      brushedAluMat,
    );
    this.speakerConeAnchor.add(wooferRim);

    // Subtle emissive acoustic halo ring that breathes with bass energy
    this.wooferAccentRingMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: new THREE.Color(0x06b6d4),
      emissiveIntensity: 0.35,
      roughness: 0.25,
    });
    const wooferHalo = new THREE.Mesh(
      new THREE.TorusGeometry(0.0835, 0.0018, 8, 36),
      this.wooferAccentRingMat,
    );
    wooferHalo.position.z = 0.0015;
    wooferHalo.xb = { pointerEvents: 'none' };
    this.speakerConeAnchor.add(wooferHalo);

    // 6 perimeter hex mounting bolts around the woofer rim
    const boltGeo = new THREE.CylinderGeometry(0.003, 0.003, 0.004, 6);
    boltGeo.rotateX(Math.PI / 2);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const bolt = new THREE.Mesh(boltGeo, darkMatteMat);
      bolt.position.set(Math.cos(a) * 0.078, Math.sin(a) * 0.078, 0.0055);
      this.speakerConeAnchor.add(bolt);
    }

    // Flexible rubber roll surround
    const surround = new THREE.Mesh(
      new THREE.TorusGeometry(0.068, 0.0072, 12, 32),
      new THREE.MeshStandardMaterial({
        color: 0x0b0e14,
        roughness: 0.82,
        metalness: 0.06,
      }),
    );
    surround.position.z = 0.002;
    this.speakerConeAnchor.add(surround);

    // Animated Woofer Cone Group (displaces along +Z driven by AnalyserNode bass energy)
    this.speakerConeAnchor.add(this.wooferConeGroup);

    const coneProfile = [
      new THREE.Vector2(0.02, -0.015),
      new THREE.Vector2(0.036, -0.01),
      new THREE.Vector2(0.052, -0.004),
      new THREE.Vector2(0.065, 0.002),
    ];
    const coneGeo = new THREE.LatheGeometry(coneProfile, 32);
    coneGeo.rotateX(Math.PI / 2);
    const coneMesh = new THREE.Mesh(
      coneGeo,
      new THREE.MeshStandardMaterial({
        color: 0x222733,
        roughness: 0.48,
        metalness: 0.22,
        side: THREE.DoubleSide,
      }),
    );
    this.wooferConeGroup.add(coneMesh);

    // Concentric acoustic stiffness ribs on the cone
    const ribMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.4,
      metalness: 0.35,
    });
    for (const [r, z] of [
      [0.034, -0.01],
      [0.049, -0.0045],
    ] as Array<[number, number]>) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(r, 0.0014, 8, 28), ribMat);
      rib.position.z = z;
      this.wooferConeGroup.add(rib);
    }

    // Center Kevlar/metallic dome dust cap
    const dustCap = new THREE.Mesh(
      new THREE.SphereGeometry(0.022, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.5),
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: new THREE.Color(0x92400e),
        emissiveIntensity: 0.14,
        roughness: 0.32,
        metalness: 0.55,
      }),
    );
    dustCap.rotation.x = Math.PI / 2;
    dustCap.position.z = -0.015;
    this.wooferConeGroup.add(dustCap);

    // Bass-reflex slot port directly beneath the woofer
    const bassPort = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 0.014, 0.008),
      new THREE.MeshBasicMaterial({ color: 0x030408 }),
    );
    bassPort.position.set(0, speakerBaseY + 0.025, baffleZ + 0.004);
    this.add(bassPort);

    // Flanking Left & Right 8-Segment LED VU-Meter Columns
    const vuSegGeo = new THREE.BoxGeometry(0.014, 0.012, 0.004);
    const vuHousingGeo = new THREE.BoxGeometry(0.022, 0.162, 0.004);
    for (const side of [-1, 1]) {
      const vx = side * 0.132;
      const vuHousing = new THREE.Mesh(vuHousingGeo, new THREE.MeshBasicMaterial({ color: 0x05070c }));
      vuHousing.position.set(vx, wooferY, baffleZ + 0.005);
      vuHousing.xb = { pointerEvents: 'none' };
      this.add(vuHousing);

      const list = side < 0 ? this.vuLeftMats : this.vuRightMats;
      const meshList = side < 0 ? this.vuLeftMeshes : this.vuRightMeshes;
      for (let i = 0; i < VU_SEGMENTS; i++) {
        const segColor =
          i < 4 ? 0x22c55e : i < 6 ? 0xf59e0b : 0xef4444;
        const mat = new THREE.MeshStandardMaterial({
          color: 0x1e293b,
          emissive: new THREE.Color(segColor),
          emissiveIntensity: 0.06,
          roughness: 0.2,
        });
        list.push(mat);

        const seg = new THREE.Mesh(vuSegGeo, mat);
        const y = wooferY - 0.068 + i * 0.0195;
        seg.position.set(vx, y, baffleZ + 0.0075);
        seg.xb = { pointerEvents: 'none' };
        meshList.push(seg);
        this.add(seg);
      }
    }

    // =========================================================================
    // 3. LOWER ANGLED MIXER & SCREEN CALIBRATION DECK
    // =========================================================================
    // Slanted faceplate: rotated +0.96 rad (~55 deg from flat XZ) so local +Y
    // points cleanly up & toward the user, +X is right, and -Z is up the panel.
    const mixerFaceGroup = new THREE.Group();
    mixerFaceGroup.name = 'AvMixerDeckFace';
    mixerFaceGroup.position.set(0, 0.132, 0.095);
    mixerFaceGroup.rotation.x = 0.96;
    this.add(mixerFaceGroup);

    const faceplateW = TOWER_WIDTH - 0.024;
    const faceplateD = 0.215;

    const faceplateSlab = new THREE.Mesh(
      new THREE.BoxGeometry(faceplateW, 0.014, faceplateD),
      new THREE.MeshStandardMaterial({
        color: 0x1b212e,
        roughness: 0.48,
        metalness: 0.32,
        bumpMap: this.grainTex,
        bumpScale: 0.0005,
      }),
    );
    faceplateSlab.position.y = -0.007;
    mixerFaceGroup.add(faceplateSlab);

    // Silk-screened calibration & mixer legend overlay
    const legendMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(faceplateW - 0.008, faceplateD - 0.008),
      new THREE.MeshBasicMaterial({
        map: this.mixerLegendTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    legendMesh.rotation.x = -Math.PI / 2;
    legendMesh.position.y = 0.0012;
    legendMesh.xb = { pointerEvents: 'none' };
    mixerFaceGroup.add(legendMesh);

    // --- LEFT ZONE: AUDIO MIXER (Volume Fader + Readout + Mute + Bass Knob) ---

    // Live Digital Volume Readout Screen above the fader
    const volReadoutBezel = new THREE.Mesh(
      new THREE.BoxGeometry(0.068, 0.004, 0.026),
      darkMatteMat,
    );
    volReadoutBezel.position.set(-0.125, 0.002, -0.072);
    mixerFaceGroup.add(volReadoutBezel);

    const volReadoutMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.062, 0.021),
      new THREE.MeshBasicMaterial({
        map: this.volReadoutTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    );
    volReadoutMesh.rotation.x = -Math.PI / 2;
    volReadoutMesh.position.set(-0.125, 0.0045, -0.072);
    volReadoutMesh.xb = { pointerEvents: 'none' };
    mixerFaceGroup.add(volReadoutMesh);

    // Master Volume Sliding Fader (0%..100%)
    this.volumeFader = new MasterVolumeFader(
      this.currentVolume,
      (vol) => {
        this.currentVolume = vol;
        this.redrawVolumeReadout();
        this.callbacks.onVolumeChange(vol);
      },
      (norm) => this.callbacks.onKnobTick(norm),
    );
    this.volumeFader.position.set(-0.125, 0.001, 0.012);
    mixerFaceGroup.add(this.volumeFader);

    // Retro Bass / Tone Rotary Knob (0..+12 dB low-shelf warmth)
    this.bassKnob = new RotaryKnob({
      name: 'AvBassToneKnob',
      initialValue: 0.25,
      ringColors: [
        0x38bdf8, 0x38bdf8, 0x34d399, 0xfacc15, 0xfbbf24, 0xf59e0b, 0xf97316,
        0xfb7185, 0xef4444,
      ],
      onChange: (val) => this.callbacks.onBassChange(val),
      onTick: (norm) => this.callbacks.onKnobTick(norm),
    });
    this.bassKnob.scale.setScalar(0.84);
    this.bassKnob.position.set(-0.048, 0.001, -0.036);
    mixerFaceGroup.add(this.bassKnob);

    // Physical Backlit MUTE Button (glows crimson red when muted)
    this.muteButton = new TactileBacklitSwitch({
      name: 'AvMuteButton',
      width: 0.056,
      depth: 0.028,
      labelOff: 'MUTE',
      labelOn: 'MUTED',
      colorOffHex: 0x475569,
      colorOnHex: 0xef4444,
      cssOff: '#64748b',
      cssOn: '#ef4444',
      initialActive: false,
      onToggle: (muted) => {
        this.currentMuted = muted;
        this.volumeFader.setMutedVisual(muted);
        this.redrawVolumeReadout();
        this.callbacks.onButtonClick();
        this.callbacks.onMuteToggle(muted);
      },
    });
    this.muteButton.position.set(-0.048, 0.001, 0.046);
    mixerFaceGroup.add(this.muteButton);

    // --- RIGHT ZONE: SCREEN & ROOM CALIBRATION (Migrated from Center Deck) ---

    // CRT Curvature Rotary Knob (0 = Flat -> 1 = Deep Curved CRT)
    this.curvatureKnob = new RotaryKnob({
      name: 'AvCrtCurvatureKnob',
      initialValue: 0,
      onChange: (val) => this.callbacks.onCurvatureChange(val),
      onTick: (norm) => this.callbacks.onKnobTick(norm),
    });
    this.curvatureKnob.scale.setScalar(0.84);
    this.curvatureKnob.position.set(0.042, 0.001, -0.036);
    mixerFaceGroup.add(this.curvatureKnob);

    // Scanline & Phosphor Glow Rotary Knob (0 = Clean -> 1 = Intense CRT Scanlines/Glow)
    this.scanlineKnob = new RotaryKnob({
      name: 'AvScanlineGlowKnob',
      initialValue: 0.38,
      ringColors: [
        0x38bdf8, 0x38bdf8, 0x22d3ee, 0x22d3ee, 0x60a5fa, 0x818cf8, 0xa855f7,
        0xc084fc, 0xe879f9,
      ],
      onChange: (val) => this.callbacks.onScanlineGlowChange(val),
      onTick: (norm) => this.callbacks.onKnobTick(norm),
    });
    this.scanlineKnob.scale.setScalar(0.84);
    this.scanlineKnob.position.set(0.122, 0.001, -0.036);
    mixerFaceGroup.add(this.scanlineKnob);

    // Physical Aspect Ratio Toggle Switch ("16:9" / "4:3")
    this.aspectSwitch = new TactileBacklitSwitch({
      name: 'AvAspectRatioSwitch',
      width: 0.06,
      depth: 0.028,
      labelOff: '16:9 WIDE',
      labelOn: '4:3 CRT',
      colorOffHex: 0x38bdf8,
      colorOnHex: 0xa855f7,
      cssOff: '#38bdf8',
      cssOn: '#c084fc',
      initialActive: false,
      onToggle: (isFourThree) => {
        this.callbacks.onButtonClick();
        this.callbacks.onAspectRatioChange(isFourThree ? '4:3' : '16:9');
      },
    });
    this.aspectSwitch.position.set(0.042, 0.001, 0.046);
    mixerFaceGroup.add(this.aspectSwitch);

    // 3-Detent Environment Selector Rotary Knob (MR / VOID / 90s ROOM)
    this.envKnob = new RotaryKnob({
      name: 'AvEnvMoodKnob',
      initialValue: 0,
      detents: 3,
      ringColors: [
        0x38bdf8, 0x38bdf8, 0x38bdf8,
        0xc026d3, 0xc026d3, 0xc026d3,
        0xf59e0b, 0xf59e0b, 0xf59e0b,
      ],
      onChange: (_val, idx) => this.callbacks.onEnvMoodIndexChange(idx),
      onTick: (norm) => this.callbacks.onKnobTick(norm),
    });
    this.envKnob.scale.setScalar(0.84);
    this.envKnob.position.set(0.122, 0.001, 0.044);
    mixerFaceGroup.add(this.envKnob);

    // =========================================================================
    // 3b. MODULAR CONSOLE SHELL THEME BAR (Lower-Front Angled Sub-Deck)
    // =========================================================================
    const themeDeckGroup = new THREE.Group();
    themeDeckGroup.name = 'AvConsoleThemeBar';
    themeDeckGroup.position.set(0, 0.036, 0.168);
    themeDeckGroup.rotation.x = 0.56;
    this.add(themeDeckGroup);

    const themeBarSlab = new THREE.Mesh(
      new THREE.BoxGeometry(TOWER_WIDTH - 0.012, 0.016, 0.068),
      cabinetMat,
    );
    themeBarSlab.position.y = -0.008;
    themeDeckGroup.add(themeBarSlab);

    const themeBarRim = new THREE.Mesh(
      new THREE.BoxGeometry(TOWER_WIDTH - 0.006, 0.004, 0.006),
      this.themePlateBorderMat,
    );
    themeBarRim.position.set(0, 0.001, 0.032);
    themeBarRim.xb = { pointerEvents: 'none' };
    themeDeckGroup.add(themeBarRim);

    // 1. Tactile "THEME" cycle button (momentary toggle that cycles the 5 hardware shells)
    this.themeCycleBtn = new TactileBacklitSwitch({
      name: 'AvConsoleThemeCycleBtn',
      width: 0.068,
      depth: 0.036,
      labelOff: 'THEME ▸',
      labelOn: 'THEME ▸',
      colorOffHex: 0x8b5cf6,
      colorOnHex: 0xa855f7,
      cssOff: '#c084fc',
      cssOn: '#e879f9',
      initialActive: false,
      onToggle: () => {
        this.themeCycleBtn.setActive(false, /* silent= */ true);
        this.callbacks.onButtonClick();
        this.callbacks.onCycleTheme(1);
      },
    });
    this.themeCycleBtn.position.set(-0.132, 0.001, 0.0);
    themeDeckGroup.add(this.themeCycleBtn);

    // 2. Glowing Console Theme Nameplate displaying active shell name + [AUTO] status
    const plateBezel = new THREE.Mesh(
      new THREE.BoxGeometry(0.146, 0.005, 0.044),
      darkMatteMat,
    );
    plateBezel.position.set(-0.014, 0.0025, 0.0);
    themeDeckGroup.add(plateBezel);

    const plateMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.138, 0.038),
      new THREE.MeshBasicMaterial({
        map: this.themePlateTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    );
    plateMesh.rotation.x = -Math.PI / 2;
    plateMesh.position.set(-0.014, 0.0055, 0.0);
    plateMesh.xb = { pointerEvents: 'none' };
    themeDeckGroup.add(plateMesh);

    // 3. Physical "AUTO-MATCH CORE" backlit toggle switch
    this.autoMatchSwitch = new TactileBacklitSwitch({
      name: 'AvAutoMatchCoreSwitch',
      width: 0.094,
      depth: 0.036,
      labelOff: 'AUTO: OFF',
      labelOn: 'AUTO-CORE',
      colorOffHex: 0x475569,
      colorOnHex: 0x10b981,
      cssOff: '#94a3b8',
      cssOn: '#34d399',
      initialActive: false,
      onToggle: (enabled) => {
        this.callbacks.onButtonClick();
        this.callbacks.onAutoMatchToggle(enabled);
      },
    });
    this.autoMatchSwitch.position.set(0.118, 0.001, 0.0);
    themeDeckGroup.add(this.autoMatchSwitch);

    // =========================================================================
    // 4. TOP & SIDE GRAB HANDLES FOR INDEPENDENT MR REPOSITIONING
    // =========================================================================
    this.handlesGroup.name = 'AvTowerGrabHandles';
    this.add(this.handlesGroup);
    this.buildGrabHandles(speakerBaseY + SPEAKER_HEIGHT);

    this.redrawVolumeReadout();
    this.syncConsoleTheme('90s SUPER DECK', '#8b5cf6', false);
  }

  private buildGrabHandles(topY: number): void {
    const barMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.22,
      metalness: 0.9,
    });
    const rotateCapMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: new THREE.Color(0x0284c7),
      emissiveIntensity: 0.45,
      roughness: 0.28,
      metalness: 0.72,
    });
    const bracketMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.28,
      metalness: 0.85,
    });

    const handleY = topY + 0.032;
    const barLen = 0.21;

    // Top horizontal translate bar
    const topBar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.01, 0.01, barLen, 20),
      barMat,
    );
    topBar.rotation.z = Math.PI / 2;
    topBar.position.set(0, handleY, -0.004);
    topBar.name = 'AvTowerTopTranslateHandle';
    topBar.xb = { manipulationHandle: { action: xb.ManipulationAction.Translate } };
    this.handlesGroup.add(topBar);

    const topHit = new THREE.Mesh(
      new THREE.BoxGeometry(barLen, 0.048, 0.056),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    topHit.position.set(0, handleY, -0.004);
    topHit.xb = { manipulationHandle: { action: xb.ManipulationAction.Translate } };
    this.handlesGroup.add(topHit);

    // Support brackets
    const bracketGeo = new THREE.BoxGeometry(0.014, 0.036, 0.016);
    for (const sx of [-barLen * 0.42, barLen * 0.42]) {
      const b = new THREE.Mesh(bracketGeo, bracketMat);
      b.position.set(sx, topY + 0.016, -0.004);
      b.xb = { manipulationHandle: { action: xb.ManipulationAction.Translate } };
      this.handlesGroup.add(b);
    }

    // Cyan end-caps for smooth Y-axis rotation
    const capGeo = new THREE.CylinderGeometry(0.013, 0.013, 0.034, 18);
    for (const side of [-1, 1]) {
      const cap = new THREE.Mesh(capGeo, rotateCapMat);
      cap.rotation.z = Math.PI / 2;
      cap.position.set(side * (barLen * 0.5 + 0.018), handleY, -0.004);
      cap.name = side < 0 ? 'AvTowerRotateLeft' : 'AvTowerRotateRight';
      cap.xb = { manipulationHandle: { action: xb.ManipulationAction.Rotate } };
      this.handlesGroup.add(cap);
    }

    // Left vertical side grab bar for comfortable seated pulling
    const sideX = -(TOWER_WIDTH * 0.5 + 0.022);
    const sideBar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0085, 0.0085, 0.16, 16),
      barMat,
    );
    sideBar.position.set(sideX, 0.36, 0.0);
    sideBar.name = 'AvTowerSideTranslateHandle';
    sideBar.xb = { manipulationHandle: { action: xb.ManipulationAction.Translate } };
    this.handlesGroup.add(sideBar);

    const sideHit = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.19, 0.048),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    sideHit.position.set(sideX, 0.36, 0.0);
    sideHit.xb = { manipulationHandle: { action: xb.ManipulationAction.Translate } };
    this.handlesGroup.add(sideHit);

    const sideBracketGeo = new THREE.BoxGeometry(0.024, 0.014, 0.014);
    for (const sy of [0.295, 0.425]) {
      const sb = new THREE.Mesh(sideBracketGeo, bracketMat);
      sb.position.set(-(TOWER_WIDTH * 0.5 + 0.01), sy, 0.0);
      sb.xb = { manipulationHandle: { action: xb.ManipulationAction.Translate } };
      this.handlesGroup.add(sb);
    }
  }

  /** Returns the speaker cone anchor for attaching THREE.PositionalAudio. */
  getSpeakerConeAnchor(): THREE.Object3D {
    return this.speakerConeAnchor;
  }

  /** Returns static box collider specs in local space for Cannon-ES cartridge bounces. */
  getPhysicsColliderSpecs(): LocalBoxColliderSpec[] {
    return [
      // Upper studio monitor cabinet
      {
        offset: new THREE.Vector3(0, MIXER_HEIGHT + 0.008 + SPEAKER_HEIGHT * 0.5, -0.004),
        halfExtents: new THREE.Vector3(
          TOWER_WIDTH * 0.5,
          SPEAKER_HEIGHT * 0.5,
          SPEAKER_DEPTH * 0.5,
        ),
      },
      // Lower mixer & calibration console base (includes front theme sub-deck)
      {
        offset: new THREE.Vector3(0, MIXER_HEIGHT * 0.5, 0.036),
        halfExtents: new THREE.Vector3(
          TOWER_WIDTH * 0.5,
          MIXER_HEIGHT * 0.5,
          MIXER_DEPTH * 0.5 + 0.03,
        ),
      },
    ];
  }

  /**
   * Drives the reactive 3D woofer cone excursion and flanking 8-segment LED
   * VU-meter columns every frame by mapping AnalyserNode frequency band data
   * directly to the 3D scale and emissive brilliance of the LED mesh bars.
   */
  updateAudioVisualizer(levels: AudioVisualizerLevels): void {
    // Displace woofer cone forward (+Z) proportional to low-frequency bass energy
    const excursion = Math.min(1, levels.bass) * 0.0095;
    this.wooferConeGroup.position.z = excursion;

    // Subtle glowing acoustic halo ring pulse around the woofer basket
    this.wooferAccentRingMat.emissiveIntensity = 0.25 + levels.bass * 2.1;

    // Map AnalyserNode frequency bands directly onto the 3D scale & brightness of each VU LED bar
    const bands = levels.bands;
    const litCount = Math.round(levels.level * VU_SEGMENTS);
    const peakIndex =
      levels.peak > 0.04
        ? Math.min(VU_SEGMENTS - 1, Math.floor(levels.peak * VU_SEGMENTS))
        : -1;

    for (let i = 0; i < VU_SEGMENTS; i++) {
      const bandEnergy = i < bands.length ? bands[i] : levels.level;
      const isPeak = i === peakIndex;
      const lit = bandEnergy > 0.08 || i < litCount || isPeak;
      const segColor = i < 4 ? 0x22c55e : i < 6 ? 0xf59e0b : 0xef4444;

      // Scale LED bar width (X), height (Y), and forward relief (Z) directly with FFT frequency energy
      const scaleX = 0.62 + bandEnergy * 0.92 + (isPeak ? 0.22 : 0);
      const scaleY = 0.28 + bandEnergy * 1.08 + (isPeak ? 0.16 : 0);
      const scaleZ = 0.72 + bandEnergy * 1.45 + (isPeak ? 0.35 : 0);

      const meshL = this.vuLeftMeshes[i];
      const meshR = this.vuRightMeshes[i];
      meshL.scale.set(scaleX, scaleY, scaleZ);
      meshR.scale.set(scaleX, scaleY, scaleZ);

      const intensity = isPeak
        ? 2.8
        : lit
          ? 0.45 + bandEnergy * 2.4
          : 0.05;

      const matL = this.vuLeftMats[i];
      const matR = this.vuRightMats[i];
      matL.color.setHex(lit ? segColor : 0x1e293b);
      matL.emissiveIntensity = intensity;
      matR.color.setHex(lit ? segColor : 0x1e293b);
      matR.emissiveIntensity = intensity;
    }
  }

  // ---------------------------------------------------------------------------
  // External State Synchronization Helpers (e.g. PC Link Auto-16:9 / Themes)
  // ---------------------------------------------------------------------------

  syncCurvature(value: number): void {
    this.curvatureKnob.setValue(value, /* silent= */ true);
  }

  syncScanlineGlow(value: number): void {
    this.scanlineKnob.setValue(value, /* silent= */ true);
  }

  syncAspectRatio(mode: '16:9' | '4:3'): void {
    this.aspectSwitch.setActive(mode === '4:3', /* silent= */ true);
  }

  syncEnvMood(mood: EnvironmentMood): void {
    const idx = ENV_MOOD_ORDER.indexOf(mood);
    if (idx < 0) return;
    const normalized = idx / (ENV_MOOD_ORDER.length - 1);
    this.envKnob.setValue(normalized, /* silent= */ true);
  }

  syncSpatialSpeaker(enabled: boolean): void {
    this.spatialToggle.setActive(enabled, /* silent= */ true);
  }

  syncAutoMatch(enabled: boolean): void {
    this.autoMatchSwitch.setActive(enabled, /* silent= */ true);
  }

  syncConsoleTheme(
    themeName: string,
    accentCss: string,
    isAutoMatched: boolean,
  ): void {
    const key = `${themeName}|${accentCss}|${isAutoMatched ? 'A' : 'M'}`;
    if (key === this.lastThemePlateKey) return;
    this.lastThemePlateKey = key;

    const accentColor = new THREE.Color(accentCss);
    this.themePlateBorderMat.color.copy(accentColor);
    this.themePlateBorderMat.emissive.copy(accentColor);

    const { themePlateCtx: ctx, themePlateCanvas: c } = this;
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.strokeStyle = accentCss;
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, c.width - 8, c.height - 8);

    ctx.fillStyle = accentCss;
    ctx.fillRect(12, 12, 12, c.height - 24);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '800 22px monospace';
    ctx.fillText(
      isAutoMatched ? 'CONSOLE SHELL  [AUTO-MATCH]' : 'CONSOLE SHELL THEME',
      38,
      40,
    );

    ctx.fillStyle = '#f8fafc';
    ctx.font = '900 38px "Segoe UI", Roboto, sans-serif';
    ctx.fillText(themeName.slice(0, 18), 38, 96);

    this.themePlateTex.needsUpdate = true;
  }

  // ---------------------------------------------------------------------------
  // Procedural Textures (Zero-Mipmap LinearFilter for Quest 3 90Hz)
  // ---------------------------------------------------------------------------

  private redrawVolumeReadout(): void {
    const pct = Math.round(this.currentVolume * 100);
    const key = this.currentMuted ? 'MUTED' : `VOL:${pct}`;
    if (key === this.lastReadoutKey) return;
    this.lastReadoutKey = key;

    const { volReadoutCtx: ctx, volReadoutCanvas: c } = this;
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.strokeStyle = this.currentMuted ? '#ef4444' : '#22d3ee';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, c.width - 6, c.height - 6);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = this.currentMuted ? '#f87171' : '#38bdf8';
    ctx.font = '900 44px monospace';
    ctx.fillText(this.currentMuted ? 'MUTED' : `VOL ${pct}%`, c.width / 2, c.height / 2 + 2);

    this.volReadoutTex.needsUpdate = true;
  }

  private createSpeakerBadgeTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 384;
    canvas.height = 112;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#0a0f1c';
    ctx.fillRect(0, 0, 384, 112);

    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(0, 0, 12, 112);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '900 32px "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('A/V STUDIO', 26, 40);

    ctx.fillStyle = '#38bdf8';
    ctx.font = '800 20px monospace';
    ctx.fillText('MONITOR MK.II', 26, 80);

    return makeCanvasTexture(canvas);
  }

  private createMixerLegendTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 640;
    const ctx = canvas.getContext('2d')!;

    ctx.clearRect(0, 0, 1024, 640);

    // Outer technical frame
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.32)';
    ctx.lineWidth = 4;
    ctx.strokeRect(14, 14, 996, 612);

    // Center vertical divider separating Audio Mixer (left) from Screen Calibration (right)
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(492, 26);
    ctx.lineTo(492, 614);
    ctx.stroke();

    // Section headers
    ctx.fillStyle = '#38bdf8';
    ctx.font = '900 26px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('AUDIO MIXER', 252, 54);

    ctx.fillStyle = '#c084fc';
    ctx.fillText('CRT & ROOM CALIBRATION', 754, 54);

    const drawSub = (title: string, sub: string, x: number, y: number) => {
      ctx.fillStyle = '#f1f5f9';
      ctx.font = '800 22px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(title, x, y);
      if (sub) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '700 17px monospace';
        ctx.fillText(sub, x, y + 24);
      }
    };

    // Left Zone labels (mapping faceplate coordinates: x in [-0.173..+0.173], z in [-0.107..+0.107])
    drawSub('MASTER', 'FADER', 138, 568);
    drawSub('BASS / TONE', '0 .. +12dB', 368, 314);
    drawSub('AUDIO CUT', 'LATCH', 368, 568);

    // Right Zone labels
    drawSub('CRT CURVE', 'FLAT ◄ ► TUBE', 636, 314);
    drawSub('SCAN / GLOW', 'PHOSPHOR FX', 876, 314);
    drawSub('ASPECT', '16:9 / 4:3', 636, 568);
    drawSub('ROOM ENV', 'MR • VOID • 90S', 876, 568);

    return makeCanvasTexture(canvas);
  }

  dispose(): void {
    this.grainTex.dispose();
    this.mixerLegendTex.dispose();
    this.speakerBadgeTex.dispose();
    this.volReadoutTex.dispose();
    this.themePlateTex.dispose();
    this.volumeFader.dispose();
    this.muteButton.dispose();
    this.spatialToggle.dispose();
    this.aspectSwitch.dispose();
    this.themeCycleBtn.dispose();
    this.autoMatchSwitch.dispose();
    this.bassKnob.dispose();
    this.curvatureKnob.dispose();
    this.scanlineKnob.dispose();
    this.envKnob.dispose();
    disposeObject3DResources(this);
  }
}
