import * as THREE from 'three';

export type ContactShadowShape = 'rect' | 'round';

let sharedPlaneGeo: THREE.PlaneGeometry | null = null;
let sharedRectTex: THREE.CanvasTexture | null = null;
let sharedRoundTex: THREE.CanvasTexture | null = null;

function getSharedPlaneGeometry(): THREE.PlaneGeometry {
  if (!sharedPlaneGeo) {
    sharedPlaneGeo = new THREE.PlaneGeometry(1, 1);
    sharedPlaneGeo.rotateX(-Math.PI / 2);
    sharedPlaneGeo.userData.sharedAsset = true;
  }
  return sharedPlaneGeo;
}

function createRadialContactTexture(shape: ContactShadowShape): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  if (shape === 'round') {
    const cx = size / 2;
    const grad = ctx.createRadialGradient(cx, cx, size * 0.08, cx, cx, cx);
    grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.92)');
    grad.addColorStop(0.45, 'rgba(0, 0, 0, 0.56)');
    grad.addColorStop(0.78, 'rgba(0, 0, 0, 0.16)');
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  } else {
    // Soft multi-layer blurred rounded rectangle for console / rack / cartridges
    const drawLayer = (inset: number, radius: number, alpha: number) => {
      const x = inset;
      const y = inset;
      const w = size - inset * 2;
      const h = size - inset * 2;
      ctx.fillStyle = `rgba(0, 0, 0, ${alpha})`;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, radius);
      ctx.fill();
    };
    const steps = 14;
    for (let i = 0; i < steps; i++) {
      const t = i / (steps - 1); // 0 = outer faint halo, 1 = dense core
      const inset = 6 + t * 20;
      const radius = 26 - t * 12;
      const alpha = 0.03 + t * t * 0.12;
      drawLayer(inset, Math.max(4, radius), alpha);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = THREE.NoColorSpace;
  tex.userData.sharedAsset = true;
  tex.needsUpdate = true;
  return tex;
}

function getSharedContactTexture(shape: ContactShadowShape): THREE.CanvasTexture {
  if (shape === 'round') {
    sharedRoundTex ??= createRadialContactTexture('round');
    return sharedRoundTex;
  }
  sharedRectTex ??= createRadialContactTexture('rect');
  return sharedRectTex;
}

/**
 * Creates a zero-shadow-map soft contact shadow plane using a pre-rendered
 * radial-gradient alpha texture. Replaces expensive real-time PCFSoftShadowMap
 * passes for locked 90Hz standalone Meta Quest 3 performance.
 */
export function createContactShadowPlane(
  width: number,
  depth: number,
  opacity = 0.52,
  shape: ContactShadowShape = 'rect',
): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
  const mat = new THREE.MeshBasicMaterial({
    map: getSharedContactTexture(shape),
    transparent: true,
    opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const mesh = new THREE.Mesh(getSharedPlaneGeometry(), mat);
  mesh.scale.set(width, 1, depth);
  mesh.name = 'ContactShadowPlane';
  mesh.renderOrder = 0;
  mesh.xb = { pointerEvents: 'none' };
  return mesh;
}
