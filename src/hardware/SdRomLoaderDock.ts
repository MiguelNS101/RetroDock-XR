import * as THREE from 'three';
import * as xb from 'xrblocks';
import { createContactShadowPlane } from '../textures/ContactShadowFactory.ts';
import { createSdDockLabelTexture } from '../textures/ProceduralTextures.ts';
import { disposeObject3DResources } from '../utils/disposeResources.ts';

const IDLE_PULSE_INTERVAL = 1 / 15;

/**
 * Physical SD Card / ROM Loader Dock mounted on the left edge of the floating
 * Console Desk. Features a glowing tactile "IMPORT ROMS" button that triggers
 * a hidden multi-file <input type="file"> for importing local ROM binaries into
 * IndexedDB.
 */
export class SdRomLoaderDock extends xb.Script {
  private readonly buttonCap: THREE.Mesh;
  private readonly buttonRimMat: THREE.MeshStandardMaterial;
  private readonly sdCardMesh: THREE.Mesh;
  private readonly labelTex: THREE.CanvasTexture;
  private readonly fileInput: HTMLInputElement;

  private pressOffset = 0;
  private hovered = false;
  private importPulse = 0;
  private elapsed = 0;
  private idleAccum = 0;
  private readonly onFilesSelected: (files: FileList) => void;

  constructor(onFilesSelected: (files: FileList) => void) {
    super();
    this.name = 'SdRomLoaderDock';
    this.onFilesSelected = onFilesSelected;

    // Hidden native multi-file input accepting supported retro ROM extensions
    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.multiple = true;
    this.fileInput.accept =
      '.sfc,.smc,.gba,.gbc,.gb,.md,.gen,.sms,.nes,.zip';
    this.fileInput.style.display = 'none';
    this.fileInput.addEventListener('change', () => {
      if (this.fileInput.files && this.fileInput.files.length > 0) {
        this.importPulse = 1.0;
        this.onFilesSelected(this.fileInput.files);
      }
      // Reset so re-selecting the same file works cleanly
      this.fileInput.value = '';
    });
    document.body.appendChild(this.fileInput);

    this.labelTex = createSdDockLabelTexture();

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x1a202c,
      roughness: 0.48,
      metalness: 0.35,
    });
    const aluMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.24,
      metalness: 0.88,
    });

    // 1. Sloped dock base housing (bottom grounded at y = 0)
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(0.115, 0.028, 0.145),
      bodyMat,
    );
    base.position.set(0, 0.014, 0);
    this.add(base);

    const contactShadow = createContactShadowPlane(0.15, 0.175, 0.48, 'rect');
    contactShadow.position.set(0, 0.0005, 0);
    this.add(contactShadow);

    // 2. Brushed aluminum side accent rails
    const railGeo = new THREE.BoxGeometry(0.006, 0.032, 0.149);
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(railGeo, aluMat);
      rail.position.set(side * 0.058, 0.016, 0);
      this.add(rail);
    }

    // 3. Recessed rear SD card reader slot + physical cyan SD card protruding cleanly
    const slotBezel = new THREE.Mesh(
      new THREE.BoxGeometry(0.068, 0.012, 0.022),
      new THREE.MeshStandardMaterial({
        color: 0x0b0f17,
        roughness: 0.6,
        metalness: 0.4,
      }),
    );
    slotBezel.position.set(0, 0.031, -0.046);
    this.add(slotBezel);

    this.sdCardMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.048, 0.032, 0.0055),
      new THREE.MeshStandardMaterial({
        color: 0x0891b2,
        emissive: new THREE.Color(0x06b6d4),
        emissiveIntensity: 0.45,
        roughness: 0.28,
        metalness: 0.25,
      }),
    );
    this.sdCardMesh.position.set(0, 0.048, -0.046);
    this.sdCardMesh.rotation.x = -0.15;
    this.add(this.sdCardMesh);

    // 4. Glowing "IMPORT ROMS" tactile physical push button on the angled front face
    this.buttonRimMat = new THREE.MeshStandardMaterial({
      color: 0x22d3ee,
      emissive: new THREE.Color(0x06b6d4),
      emissiveIntensity: 1.5,
      roughness: 0.22,
      metalness: 0.2,
    });
    const buttonCollar = new THREE.Mesh(
      new THREE.BoxGeometry(0.098, 0.008, 0.072),
      this.buttonRimMat,
    );
    buttonCollar.position.set(0, 0.03, 0.018);
    this.add(buttonCollar);

    this.buttonCap = new THREE.Mesh(
      new THREE.BoxGeometry(0.09, 0.011, 0.064),
      new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.3,
        metalness: 0.2,
      }),
    );
    this.buttonCap.position.set(0, 0.036, 0.018);
    this.add(this.buttonCap);

    // Crisp "IMPORT ROMS" procedural faceplate attached directly to the button cap
    const labelPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(0.086, 0.056),
      new THREE.MeshBasicMaterial({
        map: this.labelTex,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    labelPlane.rotation.x = -Math.PI / 2;
    labelPlane.position.set(0, 0.0058, 0);
    this.buttonCap.add(labelPlane);

    // Generous hit proxy for comfortable poking or clicking
    const hitProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.125, 0.068, 0.155),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitProxy.position.y = 0.034;
    this.add(hitProxy);
  }

  triggerImportDialog(): void {
    this.pressOffset = 0.0055;
    this.fileInput.click();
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
    this.triggerImportDialog();
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    if (event.source.type !== 'direct-touch') {
      this.triggerImportDialog();
    }
  }

  update(): void {
    const dt = Math.min(xb.getDeltaTime() || 0.016, 0.05);
    this.elapsed += dt;
    if (this.pressOffset > 0.0001) {
      this.pressOffset = THREE.MathUtils.damp(this.pressOffset, 0, 16, dt);
      this.buttonCap.position.y = 0.036 - this.pressOffset;
    }

    this.idleAccum += dt;
    if (this.idleAccum >= IDLE_PULSE_INTERVAL) {
      const stepDt = this.idleAccum;
      this.idleAccum %= IDLE_PULSE_INTERVAL;
      this.importPulse = THREE.MathUtils.damp(this.importPulse, 0, 3.5, stepDt);
      this.sdCardMesh.position.y = 0.048 + Math.sin(this.elapsed * 2.2) * 0.0012;

      const glowBase = this.hovered ? 2.4 : 1.15;
      this.buttonRimMat.emissiveIntensity = glowBase + this.importPulse * 2.4;
      this.buttonRimMat.color.setHex(this.importPulse > 0.25 ? 0x34d399 : 0x22d3ee);
      this.buttonRimMat.emissive.setHex(
        this.importPulse > 0.25 ? 0x10b981 : 0x06b6d4,
      );
    }
  }

  dispose(): void {
    this.labelTex.dispose();
    this.fileInput.remove();
    disposeObject3DResources(this);
  }
}
