import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import * as xb from 'xrblocks';
import type { EnvironmentMood } from '../types.ts';

const GRID_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const GRID_FRAGMENT_SHADER = /* glsl */ `
  precision mediump float;
  uniform vec3 uPrimaryColor;
  uniform vec3 uAccentColor;
  uniform vec3 uFloorColor;
  uniform float uOpacity;
  uniform float uTime;

  varying vec3 vWorldPos;

  float gridLine(vec2 coord, float width) {
    vec2 grid = abs(fract(coord - 0.5) - 0.5) / max(fwidth(coord), 0.001);
    float line = min(grid.x, grid.y);
    return 1.0 - min(line / width, 1.0);
  }

  void main() {
    float dist = length(vWorldPos.xz);
    float fade = 1.0 - smoothstep(2.2, 13.5, dist);

    // Primary 0.5m grid + fine 0.1m sub-grid
    float major = gridLine(vWorldPos.xz * 2.0, 1.35);
    float minor = gridLine(vWorldPos.xz * 10.0, 0.85) * 0.25;

    // Gentle radial synthwave pulse wave
    float pulse = 0.5 + 0.5 * sin(dist * 1.4 - uTime * 1.2);
    vec3 lineCol = mix(uPrimaryColor, uAccentColor, pulse * 0.35);

    vec3 col = mix(uFloorColor, lineCol, clamp(major + minor, 0.0, 1.0));
    float alpha = fade * uOpacity * (0.55 + 0.45 * clamp(major + minor, 0.0, 1.0));
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Manages studio PBR RoomEnvironment reflections, three-point warm/cool lighting,
 * and smooth transitions between:
 *  - 'passthrough': Mixed Reality default (transparent AR passthrough)
 *  - 'dark-void': Sleek Dark Retro Void with custom GLSL neon floor grid
 *  - 'warm-90s': Cozy tungsten 90s retro room lighting mood
 */
export class EnvironmentRig extends xb.Script {
  private hemiLight!: THREE.HemisphereLight;
  private keyLight!: THREE.DirectionalLight;
  private rimLight!: THREE.DirectionalLight;
  private accentLamp!: THREE.PointLight;

  private gridMesh!: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private gridMat!: THREE.ShaderMaterial;
  private skyDome!: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;

  private envTexture: THREE.Texture | null = null;
  private mood: EnvironmentMood = 'passthrough';
  private elapsed = 0;
  private throttleAccum = 0;

  // Target lighting interpolation states
  private targetGridOpacity = 0;
  private currentGridOpacity = 0;
  private readonly targetKeyColor = new THREE.Color(0xfff4e6);
  private readonly targetHemiSky = new THREE.Color(0xcbd5f5);
  private readonly targetHemiGround = new THREE.Color(0x3a3f50);
  private readonly targetRimColor = new THREE.Color(0x60a5fa);
  private targetKeyIntensity = 2.4;
  private targetHemiIntensity = 1.6;
  private targetRimIntensity = 1.0;
  private targetLampIntensity = 0.0;
  private readonly targetLampColor = new THREE.Color(0xff9b4a);

  init(): void {
    const renderer = xb.core.renderer;
    const scene = xb.core.scene;

    // Configure mobile XR WebGLRenderer for locked 90Hz Quest 3 performance:
    // - pixelRatio = 1 (avoid mobile oversampling)
    // - real-time PCFSoftShadowMap disabled (replaced by pre-rendered contact shadows)
    // - maximum fixed foveated rendering requested on XR session start
    if (renderer instanceof THREE.WebGLRenderer) {
      renderer.setPixelRatio(1);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.shadowMap.enabled = false;
      renderer.shadowMap.autoUpdate = false;

      if (typeof renderer.xr?.setFoveation === 'function') {
        try {
          renderer.xr.setFoveation(1.0);
        } catch {
          // Applied again once XR session starts
        }
      }

      const pmrem = new THREE.PMREMGenerator(renderer);
      this.envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environment = this.envTexture;
      pmrem.dispose();
    }

    // Balanced 3-point PBR studio rig (shadow-map free; objects use baked contact shadows)
    this.hemiLight = new THREE.HemisphereLight(0xcbd5f5, 0x3a3f50, 1.6);
    this.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff4e6, 2.4);
    this.keyLight.position.set(1.8, 3.2, 1.6);
    this.keyLight.castShadow = false;
    this.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x60a5fa, 1.0);
    this.rimLight.position.set(-2.2, 2.0, -2.4);
    this.add(this.rimLight);

    this.accentLamp = new THREE.PointLight(0xff9b4a, 0, 4.5, 1.6);
    this.accentLamp.position.set(-0.9, 1.45, -0.45);
    this.add(this.accentLamp);

    // Subtle neon retro floor grid (visible in Dark Retro Void & softly warm in 90s Room)
    this.gridMat = new THREE.ShaderMaterial({
      uniforms: {
        uPrimaryColor: { value: new THREE.Color(0x22d3ee) },
        uAccentColor: { value: new THREE.Color(0xc026d3) },
        uFloorColor: { value: new THREE.Color(0x060814) },
        uOpacity: { value: 0 },
        uTime: { value: 0 },
      },
      vertexShader: GRID_VERTEX_SHADER,
      fragmentShader: GRID_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const gridGeo = new THREE.PlaneGeometry(30, 30);
    gridGeo.rotateX(-Math.PI / 2);
    this.gridMesh = new THREE.Mesh(gridGeo, this.gridMat);
    this.gridMesh.position.y = 0.005;
    this.gridMesh.visible = false;
    this.gridMesh.xb = { pointerEvents: 'none' };
    this.add(this.gridMesh);

    // Seamless surrounding backdrop sphere for Void & Warm 90s Room modes
    const skyGeo = new THREE.SphereGeometry(26, 32, 20);
    const skyMat = new THREE.MeshBasicMaterial({
      color: 0x070914,
      side: THREE.BackSide,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.skyDome.visible = false;
    this.skyDome.xb = { pointerEvents: 'none' };
    this.add(this.skyDome);

    this.setMood('passthrough');
  }

  /**
   * Requests maximum fixed foveated rendering (`fixedFoveation = 1.0`) and
   * enforces `pixelRatio = 1` as soon as the WebXR session begins on Quest 3.
   */
  onXRSessionStarted(): void {
    const renderer = xb.core.renderer;
    if (!(renderer instanceof THREE.WebGLRenderer)) return;

    renderer.setPixelRatio(1);
    renderer.shadowMap.enabled = false;

    if (typeof renderer.xr?.setFoveation === 'function') {
      try {
        renderer.xr.setFoveation(1.0);
      } catch {
        // Fallback to direct layer configuration below
      }
    }

    const session = renderer.xr.getSession?.();
    if (!session) return;

    try {
      const renderState = session.renderState as XRRenderState & {
        layers?: Array<{ fixedFoveation?: number }>;
      };
      if (renderState.layers && renderState.layers.length > 0) {
        for (const layer of renderState.layers) {
          if (layer && 'fixedFoveation' in layer) {
            layer.fixedFoveation = 1.0;
          }
        }
      }
      const baseLayer = renderState.baseLayer as
        | (XRWebGLLayer & { fixedFoveation?: number })
        | undefined;
      if (baseLayer && 'fixedFoveation' in baseLayer) {
        baseLayer.fixedFoveation = 1.0;
        if (typeof session.updateRenderState === 'function') {
          session.updateRenderState({ baseLayer });
        }
      }
    } catch {
      // Browser/device does not expose mutable fixedFoveation on renderState
    }
  }

  getMood(): EnvironmentMood {
    return this.mood;
  }

  setMood(mood: EnvironmentMood): void {
    this.mood = mood;
    const scene = xb.core.scene;
    const transition = xb.core.transition;

    if (mood === 'passthrough') {
      // Mixed Reality Passthrough (default)
      this.targetGridOpacity = 0;
      this.targetKeyColor.setHex(0xfff6eb);
      this.targetKeyIntensity = 2.4;
      this.targetHemiSky.setHex(0xdbeafe);
      this.targetHemiGround.setHex(0x3f4354);
      this.targetHemiIntensity = 1.65;
      this.targetRimColor.setHex(0x60a5fa);
      this.targetRimIntensity = 0.9;
      this.targetLampIntensity = 0.0;

      scene.fog = null;
      if (transition && transition.currentMode !== 'AR') {
        transition.toAR();
      }
    } else if (mood === 'dark-void') {
      // Sleek Dark Retro Void with subtle cyan/magenta neon floor grid
      this.targetGridOpacity = 0.95;
      this.gridMat.uniforms.uPrimaryColor.value.setHex(0x22d3ee);
      this.gridMat.uniforms.uAccentColor.value.setHex(0xd946ef);
      this.gridMat.uniforms.uFloorColor.value.setHex(0x060814);
      this.skyDome.material.color.setHex(0x060814);

      this.targetKeyColor.setHex(0xdbeafe);
      this.targetKeyIntensity = 1.85;
      this.targetHemiSky.setHex(0x312e81);
      this.targetHemiGround.setHex(0x090d1e);
      this.targetHemiIntensity = 1.15;
      this.targetRimColor.setHex(0x22d3ee);
      this.targetRimIntensity = 2.1;
      this.targetLampColor.setHex(0xc026d3);
      this.targetLampIntensity = 1.15;

      scene.fog = new THREE.FogExp2(0x060814, 0.065);
      if (transition) {
        transition.toVR({ color: 0x060814 });
      }
    } else {
      // Warm 90s Bedroom / Den Lighting Mood
      this.targetGridOpacity = 0.55;
      this.gridMat.uniforms.uPrimaryColor.value.setHex(0xf59e0b);
      this.gridMat.uniforms.uAccentColor.value.setHex(0xf97316);
      this.gridMat.uniforms.uFloorColor.value.setHex(0x19120e);
      this.skyDome.material.color.setHex(0x16100c);

      this.targetKeyColor.setHex(0xffc98b);
      this.targetKeyIntensity = 2.2;
      this.targetHemiSky.setHex(0x7c4a2d);
      this.targetHemiGround.setHex(0x1c1512);
      this.targetHemiIntensity = 1.15;
      this.targetRimColor.setHex(0x38bdf8);
      this.targetRimIntensity = 0.85;
      this.targetLampColor.setHex(0xff9436);
      this.targetLampIntensity = 2.6;

      scene.fog = new THREE.FogExp2(0x16100c, 0.07);
      if (transition) {
        transition.toVR({ color: 0x16100c });
      }
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.elapsed += dt;
    this.throttleAccum += dt;

    // Throttle non-critical ambient lighting transitions & floor grid pulse to 15Hz
    if (this.throttleAccum < 1 / 15) return;
    const stepDt = this.throttleAccum;
    this.throttleAccum = 0;

    const alpha = 1 - Math.exp(-5.5 * stepDt);

    this.keyLight.color.lerp(this.targetKeyColor, alpha);
    this.keyLight.intensity = THREE.MathUtils.lerp(
      this.keyLight.intensity,
      this.targetKeyIntensity,
      alpha,
    );
    this.hemiLight.color.lerp(this.targetHemiSky, alpha);
    this.hemiLight.groundColor.lerp(this.targetHemiGround, alpha);
    this.hemiLight.intensity = THREE.MathUtils.lerp(
      this.hemiLight.intensity,
      this.targetHemiIntensity,
      alpha,
    );
    this.rimLight.color.lerp(this.targetRimColor, alpha);
    this.rimLight.intensity = THREE.MathUtils.lerp(
      this.rimLight.intensity,
      this.targetRimIntensity,
      alpha,
    );
    this.accentLamp.color.lerp(this.targetLampColor, alpha);
    this.accentLamp.intensity = THREE.MathUtils.lerp(
      this.accentLamp.intensity,
      this.targetLampIntensity,
      alpha,
    );

    this.currentGridOpacity = THREE.MathUtils.damp(
      this.currentGridOpacity,
      this.targetGridOpacity,
      6,
      stepDt,
    );
    this.gridMat.uniforms.uOpacity.value = this.currentGridOpacity;
    if (this.currentGridOpacity > 0.01) {
      this.gridMat.uniforms.uTime.value = this.elapsed;
    }
    this.gridMesh.visible = this.currentGridOpacity > 0.01;

    // SkyDome smoothly fades in when outside passthrough (also visible in desktop simulator!)
    const targetSkyOpacity = this.mood === 'passthrough' ? 0 : 1;
    this.skyDome.material.opacity = THREE.MathUtils.damp(
      this.skyDome.material.opacity,
      targetSkyOpacity,
      5,
      stepDt,
    );
    this.skyDome.visible = this.skyDome.material.opacity > 0.01;
  }

  dispose(): void {
    this.gridMesh.geometry.dispose();
    this.gridMat.dispose();
    this.skyDome.geometry.dispose();
    this.skyDome.material.dispose();
    if (this.envTexture) {
      this.envTexture.dispose();
      this.envTexture = null;
    }
  }
}
