import * as THREE from "three";
import { modelGeo, litMat } from "./models";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { EYE_HEIGHT_M } from "../seats";

/**
 * 简化坐姿观众（低多边形）。本地坐标：原点 = 座面中心，+Y 向上，-Z 朝赛道（座椅靠背在 +Z）。
 * 头部中心对齐「人眼 = 座面 + 1.2 m」（规范 2.6，可见性分析的遮挡线同一高度），保证画面与热力图结论一致。
 * 两个实例化网格：衣物（按实例着色：上衣颜色，裤子为暗色顶点色 × 实例色）与皮肤/头发（按实例肤色）。
 */
function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const ng = g.index ? g.toNonIndexed() : g;
  ng.deleteAttribute("uv");
  const n = ng.getAttribute("position").count;
  const c = new THREE.Color(hex);
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  ng.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return ng;
}
function limb(r: number, len: number, from: THREE.Vector3, to: THREE.Vector3, seg = 6): THREE.BufferGeometry {
  const g = new THREE.CapsuleGeometry(r, len, 2, seg);
  const dir = to.clone().sub(from).normalize();
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir));
  const mid = from.clone().add(to).multiplyScalar(0.5);
  g.translate(mid.x, mid.y, mid.z);
  return g;
}

export interface PeopleGeometry {
  clothes: THREE.BufferGeometry;
  skin: THREE.BufferGeometry;
  hair: THREE.BufferGeometry;
  cap: THREE.BufferGeometry;
}

export function seatedPersonGeometry(): PeopleGeometry {
  const headY = EYE_HEIGHT_M + 0.02;
  const shoulderY = headY - 0.27;
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const clothes: THREE.BufferGeometry[] = [];
  const skin: THREE.BufferGeometry[] = [];
  // 躯干：上宽下窄的八棱柱，前后压扁
  const torsoH = shoulderY - 0.1;
  const torso = new THREE.CylinderGeometry(0.2, 0.16, torsoH, 8, 1);
  torso.scale(1, 1, 0.62);
  torso.translate(0, 0.1 + torsoH / 2, 0.06);
  clothes.push(paint(torso, 0xffffff));
  // 肩部圆顶
  const sh = new THREE.SphereGeometry(0.2, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  sh.scale(1, 0.32, 0.62);
  sh.translate(0, shoulderY, 0.06);
  clothes.push(paint(sh, 0xffffff));
  // 手臂：上臂下垂、前臂搭在大腿上
  for (const sx of [-1, 1]) {
    const s0 = V(sx * 0.22, shoulderY - 0.03, 0.06);
    const e = V(sx * 0.24, shoulderY - 0.33, 0.02);
    const w = V(sx * 0.16, 0.2, -0.26);
    clothes.push(paint(limb(0.055, s0.distanceTo(e) - 0.05, s0, e), 0xffffff));
    clothes.push(paint(limb(0.047, e.distanceTo(w) - 0.04, e, w), 0xffffff));
    skin.push(paint(limb(0.042, 0.03, w, V(sx * 0.15, 0.17, -0.31), 5), 0xffffff));
    // 大腿（水平向前）与小腿（垂下）：深色裤子
    const hip = V(sx * 0.1, 0.1, 0.04);
    const knee = V(sx * 0.11, 0.12, -0.38);
    const ankle = V(sx * 0.11, -0.36, -0.42);
    clothes.push(paint(limb(0.08, hip.distanceTo(knee) - 0.06, hip, knee), 0x3a4150));
    clothes.push(paint(limb(0.062, knee.distanceTo(ankle) - 0.05, knee, ankle), 0x3a4150));
    const shoe = new THREE.BoxGeometry(0.1, 0.08, 0.24);
    shoe.translate(sx * 0.11, -0.41, -0.48);
    clothes.push(paint(shoe, 0x22252b));
  }
  // 脖子、头、头发
  const neck = new THREE.CylinderGeometry(0.05, 0.055, 0.12, 6);
  neck.translate(0, shoulderY + 0.06, 0.05);
  skin.push(paint(neck, 0xffffff));
  // 头部按成人尺寸：宽 0.155 m、高 0.22 m、前后 0.19 m
  const head = new THREE.SphereGeometry(0.1, 12, 9);
  head.scale(0.78, 1.1, 0.95);
  head.translate(0, headY, 0.03);
  skin.push(paint(head, 0xffffff));
  const hair = new THREE.SphereGeometry(0.104, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.56);
  hair.scale(0.82, 1.06, 1.0);
  hair.rotateX(0.38); // 发际线前高后低，后脑露出发型轮廓
  hair.translate(0, headY + 0.012, 0.042);
  // 棒球帽：帽冠 + 朝前帽檐（赛车场观众常见，一眼能认出是人）
  const crown = new THREE.SphereGeometry(0.104, 12, 5, 0, Math.PI * 2, 0, Math.PI * 0.5);
  crown.scale(0.84, 0.8, 1.0);
  crown.translate(0, headY + 0.045, 0.03);
  const brim = new THREE.CylinderGeometry(0.075, 0.075, 0.012, 10, 1, false, Math.PI / 2, Math.PI);
  brim.scale(1, 1, 1.25);
  brim.translate(0, headY + 0.048, -0.05);
  // 鼻子（帮助判断朝向）
  const nose = new THREE.ConeGeometry(0.018, 0.04, 4);
  nose.rotateX(-Math.PI / 2);
  nose.translate(0, headY - 0.01, -0.075);
  skin.push(paint(nose, 0xffffff));
  return {
    clothes: mergeGeometries(clothes),
    skin: mergeGeometries(skin),
    hair: paint(hair, 0xffffff),
    cap: mergeGeometries([paint(crown, 0xffffff), paint(brim, 0xdddddd)]),
  };
}

export const SHIRT_TONES = [0x3f6fa8, 0xd8d4ca, 0xb8403a, 0x2f2f35, 0xe0a83a, 0x4f7a55, 0x8a5aa0, 0xf2f2ee, 0x5a6878, 0xd0763a];
export const HAIR_TONES = [0x1f1a17, 0x2b211b, 0x4a3426, 0x6b4a2e, 0x8f6a3e, 0xb9935a, 0x8c8780, 0x1b1b1d];
export const CAP_TONES = [0xd23a32, 0x1f3f7a, 0xf2f2ee, 0x1d1d22, 0xf0b429, 0x2f8a4c, 0xe8622c];
export const SKIN_TONES = [0xf1c9a5, 0xe0ac86, 0xc68a64, 0x9a6a4a, 0xf5d6bc, 0x7a5038];

export class SpectatorCrowd {
  readonly group = new THREE.Group();
  private clothes: THREE.InstancedMesh;
  private skin: THREE.InstancedMesh;
  private hair: THREE.InstancedMesh;
  private cap: THREE.InstancedMesh;
  private k = 0;
  private kh = 0;
  private kc = 0;
  private glb: THREE.InstancedMesh | null = null;
  constructor(geo: PeopleGeometry, capacity: number) {
    const pg = modelGeo("spectator_lo", { ty: 0.35, s: 1.3, ry: Math.PI / 2 });
    if (pg) {
      this.glb = new THREE.InstancedMesh(pg, litMat("spectator_lo", 0.85), capacity);
      this.glb.castShadow = true;
      this.group.add(this.glb);
      this.group.name = "spectators";
      this.clothes = this.skin = this.hair = this.cap = this.glb;
      return;
    }
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.clothes = new THREE.InstancedMesh(geo.clothes, mat, capacity);
    this.skin = new THREE.InstancedMesh(geo.skin, mat, capacity);
    this.hair = new THREE.InstancedMesh(geo.hair, mat, capacity);
    this.cap = new THREE.InstancedMesh(geo.cap, mat, capacity);
    this.group.add(this.clothes, this.skin, this.hair, this.cap);
    this.group.name = "spectators";
  }
  add(m: THREE.Matrix4, hash: number): void {
    const c = new THREE.Color();
    if (this.glb) {
      this.glb.setMatrixAt(this.k, m);
      const v = 0.82 + (hash % 7) * 0.03;
      this.glb.setColorAt(this.k, c.setRGB(v, v * (0.97 + (hash % 5) * 0.012), v));
      this.k++;
      return;
    }
    this.clothes.setMatrixAt(this.k, m);
    this.skin.setMatrixAt(this.k, m);
    this.clothes.setColorAt(this.k, c.setHex(SHIRT_TONES[hash % SHIRT_TONES.length]));
    this.skin.setColorAt(this.k, c.setHex(SKIN_TONES[Math.floor(hash / 7) % SKIN_TONES.length]));
    this.k++;
    if (Math.floor(hash / 53) % 10 < 3) {
      this.cap.setMatrixAt(this.kc, m);
      this.cap.setColorAt(this.kc++, c.setHex(CAP_TONES[Math.floor(hash / 11) % CAP_TONES.length]));
    } else {
      this.hair.setMatrixAt(this.kh, m);
      this.hair.setColorAt(this.kh++, c.setHex(HAIR_TONES[Math.floor(hash / 13) % HAIR_TONES.length]));
    }
  }
  finish(): void {
    if (this.glb) { this.glb.count = this.k; this.glb.instanceMatrix.needsUpdate = true; if (this.glb.instanceColor) this.glb.instanceColor.needsUpdate = true; return; }
    const counts = new Map<THREE.InstancedMesh, number>([[this.clothes, this.k], [this.skin, this.k], [this.hair, this.kh], [this.cap, this.kc]]);
    for (const [im, n] of counts) {
      im.count = n;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
  }
  dispose(): void {
    if (this.glb) { this.glb.dispose(); return; }
    for (const im of [this.clothes, this.skin, this.hair, this.cap]) im.dispose();
  }
}
