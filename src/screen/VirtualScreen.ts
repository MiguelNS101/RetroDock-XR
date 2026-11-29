import * as THREE from 'three';
import * as xb from 'xrblocks';
import type { CartridgeSpec } from '../types.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';
import { ScreenCanvasRenderer } from './ScreenCanvasRenderer.ts';

const WIDE_WIDTH = 0.65;
const WIDE_HEIGHT = WIDE_WIDTH * (9 / 16); // 0.365625m
const CRT_WIDTH = 0.54;
const CRT_HEIGHT = CRT_WIDTH * (3 / 4); // 0.405m
const LED_GLOW_INTERVAL = 1 / 15; // 15Hz throttle for bezel LED & ambient screen glow

/**
 * Lightweight 2-triangle quad vertex shader (zero per-vertex curvature deformation).
 * Aspect ratio smoothly morphs via `uHalfSize`; all CRT curvature, scanlines,
 * aperture grille, analog static, and power beam collapse run in a single
 * `precision mediump float;` fragment pass.
 */
const SCREEN_VERTEX_SHADER = /* glsl */ `
  uniform vec2 uHalfSize;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec3 scaledPos = vec3(position.x * uHalfSize.x * 2.0, position.y * uHalfSize.y * 2.0, 0.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(scaledPos, 1.0);
  }
`;

const SCREEN_FRAGMENT_SHADER = /* glsl */ `
  precision mediump float;

  uniform sampler2D uScreenMap;
  uniform float uCurvature;
  uniform float uScanlineIntensity;
  uniform float uGlowBoost;
  uniform float uStaticAmount;
  uniform float uPowerBeam;
  uniform float uTime;
  uniform vec3 uGlowTint;

  varying vec2 vUv;

  // Fast rounded-box signed distance for authentic CRT glass corners
  float roundedBoxSdf(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  // Fast mediump hash for procedural analog TV static snow
  float fastHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    // 1. Mathematical UV barrel distortion controlled by physical Curvature Knob (uCurvature)
    vec2 centered = vUv * 2.0 - 1.0;
    float r2 = dot(centered, centered);
    float warpStrength = 0.17 * uCurvature;
    vec2 warped = centered * (1.0 + warpStrength * r2);
    vec2 sampleUv = warped * 0.5 + 0.5;

    // Discard pixels outside [0, 1] bounds or outside rounded CRT glass corners
    float cornerRadius = mix(0.015, 0.14, uCurvature);
    float cornerSdf = roundedBoxSdf(warped, vec2(1.0), cornerRadius);
    if (
      sampleUv.x < 0.0 ||
      sampleUv.x > 1.0 ||
      sampleUv.y < 0.0 ||
      sampleUv.y > 1.0 ||
      cornerSdf > 0.0
    ) {
      discard;
    }

    // Soft glass edge AA inside rounded corner mask
    float edgeMask = 1.0 - smoothstep(-0.02, 0.0, cornerSdf);

    // 2. Single texture fetch (or zero texture work when full GPU static snow is active)
    vec3 col;
    if (uStaticAmount > 0.99) {
      col = vec3(0.0);
    } else {
      col = texture2D(uScreenMap, sampleUv).rgb;
    }

    // 3. Procedural analog static noise directly inside the fragment shader (uStaticAmount)
    if (uStaticAmount > 0.005) {
      float timeBucket = floor(uTime * 30.0);
      vec2 noiseCell = floor(sampleUv * vec2(256.0, 160.0));
      float snow = fastHash(noiseCell + timeBucket * 17.13);
      float rollBar = 0.85 + 0.15 * sin(sampleUv.y * 18.0 - uTime * 9.0);
      vec3 staticCol = vec3(snow * 0.72 * rollBar) + vec3(0.03, 0.05, 0.08);
      col = mix(col, staticCol, uStaticAmount);
    }

    // 4. Analytical scanlines & RGB phosphor aperture grille (fast trig/modulo, zero extra textures)
    if (uScanlineIntensity > 0.001) {
      float scanCount = mix(240.0, 196.0, uCurvature);
      float scanWave = 0.5 + 0.5 * sin(sampleUv.y * scanCount * 3.14159265);
      float scanFactor = 1.0 - uScanlineIntensity * 0.34 * (1.0 - scanWave);

      // Subtle RGB aperture grille triad tinting via fast modulo/trig math
      float triad = mod(sampleUv.x * 720.0, 3.0);
      vec3 phosphor = vec3(
        1.0 + 0.08 * (1.0 - smoothstep(0.0, 1.0, abs(triad - 0.5))),
        1.0 + 0.08 * (1.0 - smoothstep(0.0, 1.0, abs(triad - 1.5))),
        1.0 + 0.08 * (1.0 - smoothstep(0.0, 1.0, abs(triad - 2.5)))
      );
      col *= scanFactor * mix(vec3(1.0), phosphor, uScanlineIntensity * 0.65);
    }

    // 5. CRT power-on / power-off horizontal beam collapse (uPowerBeam)
    float hOpen = smoothstep(0.0, 0.38, uPowerBeam);
    float vOpen = smoothstep(0.26, 0.96, uPowerBeam);
    float beamMask =
      (1.0 - smoothstep(hOpen * 0.98, hOpen + 0.03, abs(warped.x))) *
      (1.0 - smoothstep(max(0.01, vOpen * 0.98), max(0.032, vOpen + 0.04), abs(warped.y)));
    float beamFlash =
      (1.0 - smoothstep(0.0, 0.05, abs(warped.y))) *
      (1.0 - smoothstep(0.0, 0.95, abs(warped.x))) *
      smoothstep(0.02, 0.22, uPowerBeam) *
      (1.0 - smoothstep(0.32, 0.65, uPowerBeam));

    // Subtle analytic CRT vignette & off-glass studio sheen
    float vig = 1.0 - smoothstep(0.55, 1.38, r2) * mix(0.12, 0.38, uCurvature);
    col *= vig;

    float glassSheen = (1.0 - smoothstep(0.0, 0.85, length(centered - vec2(-0.32, 0.42)))) * 0.08;
    vec3 offGlass = vec3(0.022, 0.028, 0.038) + vec3(0.12, 0.15, 0.2) * (glassSheen + r2 * 0.05);

    col += uGlowTint * (0.025 + 0.04 * uCurvature + 0.095 * uGlowBoost) * uPowerBeam;
    vec3 activeScreen = mix(offGlass, col, beamMask * smoothstep(0.0, 0.2, uPowerBeam));
    activeScreen += vec3(0.88, 0.95, 1.0) * beamFlash * 1.35;
    activeScreen += vec3(glassSheen * 0.55);

    // Subtle dark inner tube bevel right inside rounded corner cutoff
    vec3 finalCol = mix(vec3(0.025, 0.028, 0.034), activeScreen, edgeMask);
    gl_FragColor = vec4(finalCol, 1.0);
  }
`;

export class VirtualScreen extends xb.Script {
  readonly screenRenderer = new ScreenCanvasRenderer();

  private readonly screenMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly screenMaterial: THREE.ShaderMaterial;

  // Dynamic bezel bars + corner scale grips + tilt handle + CRT back shell
  private readonly bezelTop: THREE.Mesh;
  private readonly bezelBottom: THREE.Mesh;
  private readonly bezelLeft: THREE.Mesh;
  private readonly bezelRight: THREE.Mesh;
  private readonly cornerGrips: THREE.Mesh[] = [];
  private readonly tiltHandle: THREE.Mesh;
  private readonly rearShell: THREE.Mesh;
  private readonly rearVents: THREE.Mesh;
  private readonly statusLed: THREE.Mesh;
  private readonly statusLedMat: THREE.MeshStandardMaterial;
  private readonly screenGlowLight: THREE.PointLight;

  private targetPowerOn = false;
  private powerBeam = 0;
  private targetCurvature = 0;
  private currentCurvature = 0;
  private targetAspectMorph = 0; // 0 = 16:9 widescreen, 1 = 4:3 classic CRT
  private currentAspectMorph = 0;
  private targetScanlineGlow = 0.38;
  private scanlineLevel = 0.38;
  private hasCartridge = false;
  private hasDiagnosticError = false;
  private externalTexture: THREE.Texture | null = null;
  private elapsed = 0;
  private ledThrottleAccum = 0;
  private lastLedPowerState: boolean | null = null;

  private readonly defaultLocalPos = new THREE.Vector3(0, 0.34, -0.24);
  private readonly defaultLocalQuat = new THREE.Quaternion();
  private readonly defaultLocalScale = new THREE.Vector3(1, 1, 1);

  constructor() {
    super();
    this.name = 'VirtualScreen';

    // Independent manipulation on outer bezel, corner scale grips, and bottom tilt grip
    this.xb = {
      manipulation: {
        actions: {
          translate: {
            faceCamera: true,
            mode: 'capsule',
            capsuleHalfHeight: 0.35,
            minDistance: 0.35,
            maxDistance: 2.4,
          },
          rotate: {
            axis: 'x',
            space: 'local',
            sensitivity: 1.4,
          },
          scale: {
            minScale: 0.65,
            maxScale: 1.65,
          },
        },
        handle: { action: xb.ManipulationAction.None },
      },
    };

    // Single 2-triangle quad — zero per-frame vertex deformation cost
    const screenGeo = new THREE.PlaneGeometry(1, 1, 1, 1);
    this.screenMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uScreenMap: { value: this.screenRenderer.texture },
        uCurvature: { value: 0 },
        uScanlineIntensity: { value: 0.38 },
        uGlowBoost: { value: 0.38 },
        uStaticAmount: { value: 0 },
        uPowerBeam: { value: 0 },
        uTime: { value: 0 },
        uHalfSize: { value: new THREE.Vector2(WIDE_WIDTH / 2, WIDE_HEIGHT / 2) },
        uGlowTint: { value: new THREE.Color(0x38bdf8) },
      },
      vertexShader: SCREEN_VERTEX_SHADER,
      fragmentShader: SCREEN_FRAGMENT_SHADER,
    });

    this.screenMesh = new THREE.Mesh(screenGeo, this.screenMaterial);
    this.screenMesh.name = 'VirtualScreenGlass';
    // Allow bezel handles to be grabbed cleanly while glass itself doesn't steal drags
    this.screenMesh.xb = { pointerEvents: 'none' };
    this.add(this.screenMesh);

    const bezelMat = new THREE.MeshStandardMaterial({
      color: 0x1b1f29,
      roughness: 0.42,
      metalness: 0.48,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.25,
      metalness: 0.82,
    });
    const rearMat = new THREE.MeshStandardMaterial({
      color: 0x10131b,
      roughness: 0.68,
      metalness: 0.22,
    });

    // Outer grabbable bezel bars (Translate handle)
    const barGeo = new THREE.BoxGeometry(1, 1, 1);
    const makeBezelBar = (name: string) => {
      const mesh = new THREE.Mesh(barGeo, bezelMat);
      mesh.name = name;
      mesh.xb = { manipulationHandle: { action: xb.ManipulationAction.Translate } };
      this.add(mesh);
      return mesh;
    };

    this.bezelTop = makeBezelBar('ScreenBezelTop');
    this.bezelBottom = makeBezelBar('ScreenBezelBottom');
    this.bezelLeft = makeBezelBar('ScreenBezelLeft');
    this.bezelRight = makeBezelBar('ScreenBezelRight');

    // 4 Corner scale grips (anodized aluminum caps — drag to scale independently)
    const cornerGeo = new THREE.BoxGeometry(0.032, 0.032, 0.036);
    for (let i = 0; i < 4; i++) {
      const cap = new THREE.Mesh(cornerGeo, trimMat);
      cap.name = `ScreenCornerScale_${i}`;
      cap.xb = { manipulationHandle: { action: xb.ManipulationAction.Scale } };
      this.cornerGrips.push(cap);
      this.add(cap);
    }

    // Bottom center tilt handle bar (drag to tilt display pitch)
    this.tiltHandle = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.0085, 0.11, 6, 12),
      trimMat,
    );
    this.tiltHandle.rotation.z = Math.PI / 2;
    this.tiltHandle.name = 'ScreenTiltHandle';
    this.tiltHandle.xb = {
      manipulationHandle: { action: xb.ManipulationAction.Rotate },
    };
    this.add(this.tiltHandle);

    // Rear CRT monitor housing (also acts as opaque dark tube backing behind rounded CRT corners)
    this.rearShell = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), rearMat);
    this.rearShell.name = 'ScreenRearHousing';
    this.rearShell.xb = {
      manipulationHandle: { action: xb.ManipulationAction.Translate },
    };
    this.add(this.rearShell);

    // Rear cooling vent detail strip
    this.rearVents = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.06, 0.015),
      trimMat,
    );
    this.rearVents.xb = { pointerEvents: 'none' };
    this.add(this.rearVents);

    // Small glowing power/signal LED on lower-right bezel
    this.statusLedMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
      roughness: 0.2,
      metalness: 0.1,
    });
    this.statusLed = new THREE.Mesh(
      new THREE.SphereGeometry(0.0055, 10, 8),
      this.statusLedMat,
    );
    this.statusLed.xb = { pointerEvents: 'none' };
    this.add(this.statusLed);

    // Soft ambient glow cast from screen onto console desk below
    this.screenGlowLight = new THREE.PointLight(0x38bdf8, 0, 1.35, 2);
    this.screenGlowLight.position.set(0, -0.05, 0.18);
    this.add(this.screenGlowLight);

    this.defaultLocalQuat.setFromEuler(new THREE.Euler(-0.08, 0, 0));
    this.resetTransform();
    this.updateBezelGeometry(0, 0);
  }

  resetTransform(): void {
    this.position.copy(this.defaultLocalPos);
    this.quaternion.copy(this.defaultLocalQuat);
    this.scale.copy(this.defaultLocalScale);
  }

  setPower(on: boolean): void {
    this.targetPowerOn = on;
    if (on) {
      this.screenRenderer.resetBoot();
    } else {
      this.bindExternalTexture(null);
    }
  }

  /**
   * Binds a live external texture (Nostalgist.js CanvasTexture or WebRTC VideoTexture)
   * directly into the single-pass CRT shader. Pass null to revert to procedural renderer.
   */
  bindExternalTexture(tex: THREE.Texture | null): void {
    this.externalTexture = tex;
    this.screenMaterial.uniforms.uScreenMap.value =
      tex ?? this.screenRenderer.texture;
  }

  setCartridge(spec: CartridgeSpec | null, holdInBiosBoot = false): void {
    this.bindExternalTexture(null);
    this.hasCartridge = spec !== null;
    this.hasDiagnosticError = false;
    this.screenRenderer.setCartridgeSpec(spec, holdInBiosBoot);
    const accentColorHex = spec?.accentColor ?? 0x38bdf8;
    this.screenMaterial.uniforms.uGlowTint.value.setHex(accentColorHex);
    this.screenGlowLight.color.setHex(accentColorHex);
  }

  setDiagnosticError(detail?: string): void {
    this.bindExternalTexture(null);
    this.hasDiagnosticError = true;
    this.screenRenderer.setDiagnosticError(detail);
    this.screenMaterial.uniforms.uGlowTint.value.setHex(0xf43f5e);
    this.screenGlowLight.color.setHex(0xf43f5e);
  }

  /**
   * Combined legacy morph helper (used by PC Link quick-toggle & auto-16:9 connect):
   * 0 = Flat 16:9 Widescreen, 1 = Curved 4:3 CRT Monitor.
   */
  setCrtMorph(morph: number): void {
    const clamped = THREE.MathUtils.clamp(morph, 0, 1);
    this.targetCurvature = clamped;
    this.targetAspectMorph = clamped >= 0.5 ? 1 : 0;
  }

  /** Independently controls CRT barrel curvature (0 = flat glass, 1 = deep curved CRT). */
  setCurvature(value: number): void {
    this.targetCurvature = THREE.MathUtils.clamp(value, 0, 1);
  }

  getCurvature(): number {
    return this.targetCurvature;
  }

  /** Independently controls scanline sharpness & phosphor glow intensity (0..1). */
  setScanlineGlow(value: number): void {
    this.targetScanlineGlow = THREE.MathUtils.clamp(value, 0, 1);
  }

  getScanlineGlow(): number {
    return this.targetScanlineGlow;
  }

  /** Independently snaps display aspect ratio between '16:9' widescreen and '4:3' CRT. */
  setAspectRatio(mode: '16:9' | '4:3'): void {
    this.targetAspectMorph = mode === '4:3' ? 1 : 0;
  }

  getAspectRatio(): '16:9' | '4:3' {
    return this.targetAspectMorph >= 0.5 ? '4:3' : '16:9';
  }

  setScanlinesEnabled(enabled: boolean): void {
    this.targetScanlineGlow = enabled ? Math.max(0.38, this.targetScanlineGlow) : 0;
  }

  getScanlinesEnabled(): boolean {
    return this.targetScanlineGlow > 0.02;
  }

  getCrtMorph(): number {
    return Math.max(this.targetCurvature, this.targetAspectMorph);
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.elapsed += dt;

    // Smoothly damp power-on/off raster beam collapse animation
    const targetBeam = this.targetPowerOn ? 1 : 0;
    this.powerBeam = THREE.MathUtils.damp(
      this.powerBeam,
      targetBeam,
      this.targetPowerOn ? 5.5 : 8.5,
      dt,
    );

    // Smoothly damp independent CRT curvature and 16:9 <-> 4:3 aspect ratio
    const prevCurve = this.currentCurvature;
    const prevAspect = this.currentAspectMorph;
    this.currentCurvature = THREE.MathUtils.damp(
      this.currentCurvature,
      this.targetCurvature,
      8.0,
      dt,
    );
    this.currentAspectMorph = THREE.MathUtils.damp(
      this.currentAspectMorph,
      this.targetAspectMorph,
      8.5,
      dt,
    );

    // Smoothly damp scanline & phosphor glow knob
    this.scanlineLevel = THREE.MathUtils.damp(
      this.scanlineLevel,
      this.targetScanlineGlow,
      10,
      dt,
    );

    // Drive procedural GPU analog static when powered on with empty bay (saves CPU 2D canvas redraws!)
    const showGpuStatic =
      this.targetPowerOn &&
      !this.externalTexture &&
      !this.hasCartridge &&
      !this.hasDiagnosticError;
    const staticAmount = showGpuStatic ? 1.0 : 0.0;

    const uniforms = this.screenMaterial.uniforms;
    uniforms.uCurvature.value = this.currentCurvature;
    uniforms.uPowerBeam.value = this.powerBeam;
    uniforms.uScanlineIntensity.value = this.scanlineLevel;
    uniforms.uGlowBoost.value = this.scanlineLevel;
    uniforms.uStaticAmount.value = staticAmount;
    uniforms.uTime.value = this.elapsed;

    if (
      Math.abs(this.currentCurvature - prevCurve) > 0.0002 ||
      Math.abs(this.currentAspectMorph - prevAspect) > 0.0002
    ) {
      this.updateBezelGeometry(this.currentAspectMorph, this.currentCurvature);
    }

    // Update live 2D canvas demo ONLY when powered on and not showing external video or GPU static
    if (this.targetPowerOn && !this.externalTexture && !showGpuStatic) {
      this.screenRenderer.update(
        dt,
        true,
        this.currentCurvature,
        this.scanlineLevel > 0.02,
      );
    }

    // Throttle non-critical bezel LED & subtle ambient glow pulsing to 15Hz
    this.ledThrottleAccum += dt;
    if (this.ledThrottleAccum >= LED_GLOW_INTERVAL) {
      this.ledThrottleAccum = 0;

      if (this.lastLedPowerState !== this.targetPowerOn) {
        this.lastLedPowerState = this.targetPowerOn;
        if (this.targetPowerOn) {
          this.statusLedMat.color.setHex(0x4ade80);
          this.statusLedMat.emissive.setHex(0x22c55e);
          this.statusLedMat.emissiveIntensity = 1.6;
        } else {
          this.statusLedMat.color.setHex(0x475569);
          this.statusLedMat.emissive.setHex(0xef4444);
          this.statusLedMat.emissiveIntensity = 0.25;
        }
      }

      const glowPulse = 0.92 + 0.08 * Math.sin(this.elapsed * 3.2);
      const glowFactor = 0.4 + this.scanlineLevel * 0.28;
      this.screenGlowLight.intensity = this.powerBeam * glowFactor * glowPulse;
    }
  }

  private updateBezelGeometry(aspectMorph: number, curvature: number): void {
    const w = THREE.MathUtils.lerp(WIDE_WIDTH, CRT_WIDTH, aspectMorph);
    const h = THREE.MathUtils.lerp(WIDE_HEIGHT, CRT_HEIGHT, aspectMorph);
    const frameThick = THREE.MathUtils.lerp(0.022, 0.04, curvature);
    const frameDepth = THREE.MathUtils.lerp(0.024, 0.056, curvature);
    const zFront = THREE.MathUtils.lerp(0.004, 0.022, curvature);

    // Update 2-triangle quad half-size uniform directly
    this.screenMaterial.uniforms.uHalfSize.value.set(w / 2, h / 2);

    // Top & bottom bezel bars
    this.bezelTop.scale.set(w + frameThick * 2, frameThick, frameDepth);
    this.bezelTop.position.set(0, h / 2 + frameThick / 2, zFront - frameDepth / 2);

    this.bezelBottom.scale.set(w + frameThick * 2, frameThick * 1.25, frameDepth);
    this.bezelBottom.position.set(
      0,
      -(h / 2 + (frameThick * 1.25) / 2),
      zFront - frameDepth / 2,
    );

    // Left & right bezel bars
    this.bezelLeft.scale.set(frameThick, h, frameDepth);
    this.bezelLeft.position.set(-(w / 2 + frameThick / 2), 0, zFront - frameDepth / 2);

    this.bezelRight.scale.set(frameThick, h, frameDepth);
    this.bezelRight.position.set(w / 2 + frameThick / 2, 0, zFront - frameDepth / 2);

    // 4 Corner scale caps
    const cx = w / 2 + frameThick * 0.72;
    const cyTop = h / 2 + frameThick * 0.72;
    const cyBot = -(h / 2 + frameThick * 0.85);
    const corners: Array<[number, number]> = [
      [-cx, cyTop],
      [cx, cyTop],
      [-cx, cyBot],
      [cx, cyBot],
    ];
    corners.forEach(([x, y], idx) => {
      this.cornerGrips[idx].position.set(x, y, zFront - frameDepth * 0.35);
    });

    // Bottom tilt bar
    this.tiltHandle.position.set(
      0,
      -(h / 2 + frameThick * 1.25 + 0.015),
      zFront - frameDepth * 0.2,
    );

    // Rear monitor housing expands into a retro CRT chassis & backs rounded corners
    const rearDepth = THREE.MathUtils.lerp(0.026, 0.16, curvature);
    const rearW = w + frameThick * 0.35;
    const rearH = h + frameThick * 0.35;
    this.rearShell.scale.set(rearW, rearH, rearDepth);
    this.rearShell.position.set(0, 0, -0.004 - rearDepth / 2);

    this.rearVents.position.set(0, rearH * 0.18, -0.004 - rearDepth - 0.004);

    // Status LED on lower right chin
    this.statusLed.position.set(
      w / 2 - 0.018,
      -(h / 2 + frameThick * 0.62),
      zFront + 0.003,
    );
  }

  dispose(): void {
    this.screenRenderer.dispose();
    disposeObject3DResources(this);
  }
}
