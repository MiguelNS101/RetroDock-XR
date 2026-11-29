import * as THREE from 'three';

const TEXTURE_KEYS = [
  'map',
  'alphaMap',
  'bumpMap',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
] as const;

/**
 * Recursively disposes geometries, materials, and owned CanvasTexture /
 * VideoTexture instances within an Object3D hierarchy while respecting
 * shared singleton assets flagged with `userData.sharedAsset = true`.
 */
export function disposeObject3DResources(root: THREE.Object3D): void {
  const disposedGeos = new Set<THREE.BufferGeometry>();
  const disposedMats = new Set<THREE.Material>();
  const disposedTexs = new Set<THREE.Texture>();

  const disposeMaterial = (mat: THREE.Material) => {
    if (disposedMats.has(mat) || mat.userData?.sharedAsset) return;
    disposedMats.add(mat);

    const record = mat as unknown as Record<string, unknown>;
    for (const key of TEXTURE_KEYS) {
      const val = record[key];
      if (
        val instanceof THREE.Texture &&
        !disposedTexs.has(val) &&
        !val.userData?.sharedAsset
      ) {
        disposedTexs.add(val);
        val.dispose();
      }
    }
    mat.dispose();
  };

  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points) {
      const geo = obj.geometry as THREE.BufferGeometry | undefined;
      if (geo && !disposedGeos.has(geo) && !geo.userData?.sharedAsset) {
        disposedGeos.add(geo);
        geo.dispose();
      }

      const mat = obj.material;
      if (Array.isArray(mat)) {
        for (const m of mat) disposeMaterial(m);
      } else if (mat) {
        disposeMaterial(mat);
      }
    }
  });
}
