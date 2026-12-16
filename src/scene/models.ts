import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
export interface ModelPart { geo: THREE.BufferGeometry; mat: THREE.Material; }
export const MODELS: Record<string, ModelPart> = {};
const NAMES = ["palm_lo", "yacht_lo", "seat_lo", "spectator_lo", "floodlight", "sails"];
export async function loadModels(): Promise<void> {
  const L = new GLTFLoader();
  await Promise.all(NAMES.map(async (n) => {
    try {
      const g = await L.loadAsync(`/models/${n}.glb`);
      g.scene.updateMatrixWorld(true);
      let part: ModelPart | null = null;
      g.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!part && m.isMesh) { const geo = m.geometry.clone(); geo.applyMatrix4(m.matrixWorld); part = { geo, mat: m.material as THREE.Material }; }
      });
      if (part) MODELS[n] = part;
    } catch (e) { console.warn("model load failed", n, e); }
  }));
}
/** 取模型几何的克隆，并做 平移→缩放→绕 Y 旋转。 */
export function modelGeo(n: string, o: { ty?: number; s?: number | [number, number, number]; ry?: number }): THREE.BufferGeometry | null {
  const p = MODELS[n]; if (!p) return null;
  const g = p.geo.clone();
  if (o.ty) g.translate(0, o.ty, 0);
  if (o.s !== undefined) { const s = typeof o.s === "number" ? [o.s, o.s, o.s] : o.s; g.scale(s[0], s[1], s[2]); }
  if (o.ry) g.rotateY(o.ry);
  return g;
}
export function litMat(n: string, rough = 0.8): THREE.MeshStandardMaterial {
  const src = MODELS[n]?.mat as THREE.MeshStandardMaterial | undefined;
  const m = new THREE.MeshStandardMaterial({ map: src?.map ?? null, color: 0xffffff, roughness: rough, metalness: 0.05 });
  if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
  return m;
}
