import * as THREE from 'three';
import * as xb from 'xrblocks';
import { disposeObject3DResources } from '../utils/disposeResources.ts';
import type { CompactTransform, RemotePosePayload } from './NetplayTypes.ts';

const PULSE_INTERVAL = 1 / 15;

const _targetPos = new THREE.Vector3();
const _targetQuat = new THREE.Quaternion();
const _deskWorldQuat = new THREE.Quaternion();
const _camWorldPos = new THREE.Vector3();

/**
 * Stylized retro-futuristic 3D Spatial Avatar for the remote Couch Co-Op player.
 * Receives desk-relative head & hand coordinates, transforms them back into the
 * local user's world space via `deskGroup.localToWorld()`, and smoothly lerps/slerps
 * a translucent visor headset with glowing cyan/magenta eye strips, a floating
 * `"P2"` (or `"P1 HOST"`) nameplate, articulated floating hands/controllers, and
 * an optional `THREE.PositionalAudio` voice node parented to the avatar head.
 */
export class SpatialAvatar extends xb.Script {
  private readonly deskRoot: THREE.Object3D;

  private readonly headGroup = new THREE.Group();
  private readonly leftHandGroup = new THREE.Group();
  private readonly rightHandGroup = new THREE.Group();
  private readonly nameplateMesh: THREE.Mesh;
  private readonly nameplateCanvas: HTMLCanvasElement;
  private readonly nameplateTex: THREE.CanvasTexture;
  private readonly eyeStripMat: THREE.MeshStandardMaterial;
  private readonly haloMat: THREE.MeshStandardMaterial;

  // Target world-space transforms for silky 60/90Hz interpolation
  private readonly headTargetPos = new THREE.Vector3(0.42, 1.16, 0.08);
  private readonly headTargetQuat = new THREE.Quaternion();
  private readonly leftTargetPos = new THREE.Vector3();
  private readonly leftTargetQuat = new THREE.Quaternion();
  private readonly rightTargetPos = new THREE.Vector3();
  private readonly rightTargetQuat = new THREE.Quaternion();

  private hasReceivedPose = false;
  private leftTracked = false;
  private rightTracked = false;
  private currentLabel = 'P2';
  private elapsed = 0;
  private pulseAccum = 0;

  // Spatial PositionalAudio voice node
  private audioListener: THREE.AudioListener | null = null;
  private positionalAudio: THREE.PositionalAudio | null = null;
  private hiddenAudioEl: HTMLAudioElement | null = null;
  private voiceActive = false;

  constructor(deskRoot: THREE.Object3D) {
    super();
    this.deskRoot = deskRoot;
    this.name = 'RemoteSpatialAvatar';
    this.visible = false;
    this.xb = { pointerEvents: 'none' };

    // -------------------------------------------------------------------------
    // 1. Stylized Retro-Futuristic Visor / Headset Mesh (Composite Multi-Part)
    // -------------------------------------------------------------------------
    const shellMat = new THREE.MeshPhysicalMaterial({
      color: 0x0f172a,
      roughness: 0.2,
      metalness: 0.35,
      clearcoat: 1.0,
      clearcoatRoughness: 0.14,
      transparent: true,
      opacity: 0.82,
    });
    const visorGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0x1e293b,
      roughness: 0.08,
      metalness: 0.15,
      clearcoat: 1.0,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.26,
      metalness: 0.85,
    });

    this.eyeStripMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: new THREE.Color(0x06b6d4),
      emissiveIntensity: 2.8,
      roughness: 0.15,
    });
    const magentaAccentMat = new THREE.MeshStandardMaterial({
      color: 0xe879f9,
      emissive: new THREE.Color(0xd946ef),
      emissiveIntensity: 2.4,
      roughness: 0.15,
    });
    this.haloMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: new THREE.Color(0x38bdf8),
      emissiveIntensity: 1.4,
      roughness: 0.25,
      transparent: true,
      opacity: 0.78,
    });

    // Translucent stylized cranium dome
    const cranium = new THREE.Mesh(
      new THREE.SphereGeometry(0.092, 24, 18),
      shellMat,
    );
    cranium.scale.set(0.92, 1.04, 1.08);
    this.headGroup.add(cranium);

    // Swept translucent front visor shield (-Z is forward in WebXR head space)
    const visor = new THREE.Mesh(
      new THREE.CylinderGeometry(0.095, 0.09, 0.068, 24, 1, true, Math.PI * 0.66, Math.PI * 0.68),
      visorGlassMat,
    );
    visor.position.set(0, 0.008, -0.012);
    visor.renderOrder = 2;
    this.headGroup.add(visor);

    // Upper glowing cyan eye strip + lower magenta accent strip behind visor glass
    const cyanEyeBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.118, 0.012, 0.014),
      this.eyeStripMat,
    );
    cyanEyeBar.position.set(0, 0.014, -0.096);
    this.headGroup.add(cyanEyeBar);

    const magentaSubBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.088, 0.0055, 0.012),
      magentaAccentMat,
    );
    magentaSubBar.position.set(0, -0.002, -0.095);
    this.headGroup.add(magentaSubBar);

    // Side headphone/strap ear pods
    const earPodGeo = new THREE.CylinderGeometry(0.028, 0.028, 0.022, 18);
    for (const side of [-1, 1]) {
      const pod = new THREE.Mesh(earPodGeo, trimMat);
      pod.rotation.z = Math.PI / 2;
      pod.position.set(side * 0.092, 0.004, -0.005);
      this.headGroup.add(pod);

      const podRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.02, 0.0032, 10, 20),
        side < 0 ? this.eyeStripMat : magentaAccentMat,
      );
      podRing.rotation.y = Math.PI / 2;
      podRing.position.set(side * 0.104, 0.004, -0.005);
      this.headGroup.add(podRing);
    }

    // Subtle floating neon collar ring below head
    const collarHalo = new THREE.Mesh(
      new THREE.TorusGeometry(0.072, 0.0045, 10, 32),
      this.haloMat,
    );
    collarHalo.rotation.x = Math.PI / 2;
    collarHalo.position.set(0, -0.112, 0);
    this.headGroup.add(collarHalo);

    // -------------------------------------------------------------------------
    // 2. Floating "P2" Nameplate above Avatar Head
    // -------------------------------------------------------------------------
    this.nameplateCanvas = document.createElement('canvas');
    this.nameplateCanvas.width = 256;
    this.nameplateCanvas.height = 96;
    this.nameplateTex = new THREE.CanvasTexture(this.nameplateCanvas);
    this.nameplateTex.colorSpace = THREE.SRGBColorSpace;
    this.nameplateTex.generateMipmaps = false;
    this.nameplateTex.minFilter = THREE.LinearFilter;
    this.nameplateTex.magFilter = THREE.LinearFilter;
    this.drawNameplate('P2', false);

    this.nameplateMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.14, 0.052),
      new THREE.MeshBasicMaterial({
        map: this.nameplateTex,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.nameplateMesh.position.set(0, 0.165, 0);
    this.headGroup.add(this.nameplateMesh);

    this.add(this.headGroup);

    // -------------------------------------------------------------------------
    // 3. Two Articulated Floating Hands / Controllers
    // -------------------------------------------------------------------------
    this.buildFloatingHand(this.leftHandGroup, 0x22d3ee, -1);
    this.buildFloatingHand(this.rightHandGroup, 0xe879f9, 1);
    this.leftHandGroup.visible = false;
    this.rightHandGroup.visible = false;
    this.add(this.leftHandGroup, this.rightHandGroup);
  }

  private buildFloatingHand(
    group: THREE.Group,
    accentHex: number,
    side: -1 | 1,
  ): void {
    const handShellMat = new THREE.MeshPhysicalMaterial({
      color: 0x162033,
      roughness: 0.28,
      metalness: 0.35,
      clearcoat: 0.85,
      transparent: true,
      opacity: 0.84,
    });
    const glowMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: new THREE.Color(accentHex),
      emissiveIntensity: 2.2,
      roughness: 0.2,
    });

    // Palm / ergonomic controller grip body
    const palm = new THREE.Mesh(
      new THREE.BoxGeometry(0.056, 0.022, 0.068),
      handShellMat,
    );
    group.add(palm);

    // Wrist cuff ring
    const wrist = new THREE.Mesh(
      new THREE.TorusGeometry(0.026, 0.004, 10, 20),
      glowMat,
    );
    wrist.position.set(0, 0, 0.044);
    group.add(wrist);

    // Articulated glowing finger blades (index, middle, ring + thumb)
    const fingerOffsets = [-0.016, 0, 0.016];
    for (let i = 0; i < fingerOffsets.length; i++) {
      const fx = fingerOffsets[i];
      const len = i === 1 ? 0.042 : 0.036;
      const finger = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.0055, len, 6, 10),
        handShellMat,
      );
      finger.rotation.x = Math.PI / 2;
      finger.position.set(fx, -0.002, -(0.04 + len * 0.45));
      group.add(finger);

      if (i === 0) {
        const tip = new THREE.Mesh(
          new THREE.SphereGeometry(0.0062, 10, 8),
          glowMat,
        );
        tip.position.set(fx, -0.002, -(0.04 + len * 0.95));
        group.add(tip);
      }
    }

    // Articulated thumb on inner side
    const thumb = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.006, 0.028, 6, 10),
      handShellMat,
    );
    thumb.rotation.set(Math.PI / 2.4, 0, side * -0.55);
    thumb.position.set(-side * 0.034, -0.004, -0.014);
    group.add(thumb);
  }

  private drawNameplate(label: string, talking: boolean): void {
    const ctx = this.nameplateCanvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, 256, 96);

    // Rounded glass pill badge
    ctx.fillStyle = 'rgba(10, 16, 30, 0.88)';
    ctx.strokeStyle = talking ? '#34d399' : '#38bdf8';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(12, 14, 232, 68, 22);
    ctx.fill();
    ctx.stroke();

    // Accent bar
    ctx.fillStyle = talking ? '#34d399' : '#e879f9';
    ctx.fillRect(28, 30, 10, 36);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '900 34px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(talking ? `${label} LIVE` : label, 136, 49);

    this.nameplateTex.needsUpdate = true;
  }

  setActive(active: boolean, label = 'P2'): void {
    this.visible = active;
    if (this.currentLabel !== label) {
      this.currentLabel = label;
      this.drawNameplate(label, this.voiceActive);
    }
    if (!active) {
      this.hasReceivedPose = false;
      this.leftTracked = false;
      this.rightTracked = false;
      this.leftHandGroup.visible = false;
      this.rightHandGroup.visible = false;
      this.detachVoiceStream();
    } else if (!this.hasReceivedPose) {
      // Default ergonomic seated side-by-side pose beside the desk until first xrPose arrives
      this.deskRoot.updateWorldMatrix(true, false);
      this.deskRoot.getWorldQuaternion(_deskWorldQuat);
      this.headTargetPos.set(0.46, 0.42, 0.42);
      this.deskRoot.localToWorld(this.headTargetPos);
      this.headTargetQuat.copy(_deskWorldQuat);
      this.headGroup.position.copy(this.headTargetPos);
      this.headGroup.quaternion.copy(this.headTargetQuat);
    }
  }

  /**
   * Applies incoming desk-relative pose coordinates by converting them back
   * to local world space via `deskRoot.localToWorld()` and desk world quaternion.
   */
  applyRemotePose(pose: RemotePosePayload): void {
    if (!this.visible) {
      this.setActive(true, pose.role === 'host' ? 'P1 HOST' : 'P2');
    }

    this.deskRoot.updateWorldMatrix(true, false);
    this.deskRoot.getWorldQuaternion(_deskWorldQuat);

    this.decodeDeskRelativeTransform(
      pose.head,
      _deskWorldQuat,
      this.headTargetPos,
      this.headTargetQuat,
    );

    if (!this.hasReceivedPose) {
      this.headGroup.position.copy(this.headTargetPos);
      this.headGroup.quaternion.copy(this.headTargetQuat);
      this.hasReceivedPose = true;
    }

    if (pose.leftHand) {
      this.decodeDeskRelativeTransform(
        pose.leftHand,
        _deskWorldQuat,
        this.leftTargetPos,
        this.leftTargetQuat,
      );
      if (!this.leftTracked) {
        this.leftHandGroup.position.copy(this.leftTargetPos);
        this.leftHandGroup.quaternion.copy(this.leftTargetQuat);
      }
      this.leftTracked = true;
      this.leftHandGroup.visible = true;
    } else {
      this.leftTracked = false;
      this.leftHandGroup.visible = false;
    }

    if (pose.rightHand) {
      this.decodeDeskRelativeTransform(
        pose.rightHand,
        _deskWorldQuat,
        this.rightTargetPos,
        this.rightTargetQuat,
      );
      if (!this.rightTracked) {
        this.rightHandGroup.position.copy(this.rightTargetPos);
        this.rightHandGroup.quaternion.copy(this.rightTargetQuat);
      }
      this.rightTracked = true;
      this.rightHandGroup.visible = true;
    } else {
      this.rightTracked = false;
      this.rightHandGroup.visible = false;
    }
  }

  private decodeDeskRelativeTransform(
    t: CompactTransform,
    deskWorldQuat: THREE.Quaternion,
    posOut: THREE.Vector3,
    quatOut: THREE.Quaternion,
  ): void {
    _targetPos.set(t.p[0], t.p[1], t.p[2]);
    this.deskRoot.localToWorld(_targetPos);
    posOut.copy(_targetPos);

    _targetQuat.set(t.q[0], t.q[1], t.q[2], t.q[3]).normalize();
    quatOut.copy(deskWorldQuat).multiply(_targetQuat);
  }

  /**
   * Attaches the remote peer's voice MediaStream to a `THREE.PositionalAudio`
   * node parented to the avatar's head mesh so voice comes spatially from the
   * remote player sitting next to you.
   */
  attachVoiceStream(stream: MediaStream | null): void {
    this.detachVoiceStream();
    if (!stream) return;

    try {
      if (!this.audioListener) {
        this.audioListener = new THREE.AudioListener();
        xb.core.camera.add(this.audioListener);
      }
      if (this.audioListener.context.state === 'suspended') {
        void this.audioListener.context.resume();
      }

      // Chromium/Quest WebRTC workaround: keep a muted audio element bound to the
      // MediaStream so WebAudio's MediaStreamAudioSourceNode actively decodes frames.
      const hiddenEl = document.createElement('audio');
      hiddenEl.srcObject = stream;
      hiddenEl.muted = true;
      hiddenEl.autoplay = true;
      void hiddenEl.play().catch(() => {});
      this.hiddenAudioEl = hiddenEl;

      const posAudio = new THREE.PositionalAudio(this.audioListener);
      posAudio.setMediaStreamSource(stream);
      posAudio.setRefDistance(0.65);
      posAudio.setRolloffFactor(1.25);
      posAudio.setVolume(1.0);
      this.headGroup.add(posAudio);
      this.positionalAudio = posAudio;

      this.voiceActive = true;
      this.drawNameplate(this.currentLabel, true);
    } catch (error) {
      console.warn('[SpatialAvatar] Could not attach PositionalAudio stream:', error);
    }
  }

  detachVoiceStream(): void {
    if (this.positionalAudio) {
      try {
        this.positionalAudio.disconnect();
      } catch {
        // Ignore
      }
      this.positionalAudio.removeFromParent();
      this.positionalAudio = null;
    }
    if (this.hiddenAudioEl) {
      this.hiddenAudioEl.pause();
      this.hiddenAudioEl.srcObject = null;
      this.hiddenAudioEl = null;
    }
    if (this.voiceActive) {
      this.voiceActive = false;
      this.drawNameplate(this.currentLabel, false);
    }
  }

  update(): void {
    if (!this.visible) return;
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.elapsed += dt;

    const alpha = 1 - Math.exp(-16 * dt);
    this.headGroup.position.lerp(this.headTargetPos, alpha);
    this.headGroup.quaternion.slerp(this.headTargetQuat, alpha);

    if (this.leftTracked) {
      this.leftHandGroup.position.lerp(this.leftTargetPos, alpha);
      this.leftHandGroup.quaternion.slerp(this.leftTargetQuat, alpha);
    }
    if (this.rightTracked) {
      this.rightHandGroup.position.lerp(this.rightTargetPos, alpha);
      this.rightHandGroup.quaternion.slerp(this.rightTargetQuat, alpha);
    }

    // Billboard nameplate cleanly toward local viewer
    xb.core.camera.getWorldPosition(_camWorldPos);
    this.nameplateMesh.lookAt(_camWorldPos);

    // Subtle retro-futuristic breathing glow on eye strip & collar halo (throttled to 15Hz)
    this.pulseAccum += dt;
    if (this.pulseAccum >= PULSE_INTERVAL) {
      this.pulseAccum %= PULSE_INTERVAL;
      const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * 3.4);
      this.eyeStripMat.emissiveIntensity = (this.voiceActive ? 3.2 : 2.3) + pulse * 0.7;
      this.haloMat.emissiveIntensity = (this.voiceActive ? 1.9 : 1.1) + pulse * 0.5;
    }
  }

  dispose(): void {
    this.detachVoiceStream();
    if (this.audioListener) {
      this.audioListener.removeFromParent();
      this.audioListener = null;
    }
    this.nameplateTex.dispose();
    disposeObject3DResources(this);
  }
}
