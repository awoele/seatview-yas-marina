import * as THREE from "three";

export const PALETTE = {
  paper: 0xd9dde0,
  skyTop: 0x4f86c6,
  skyHorizon: 0xdfe6e8,
  ground: 0xb7a37c,
  groundFar: 0xb9a981,
  grass: 0x5f7f3c,
  water: 0x2f7a8c,
  asphalt: 0x2a2c30,
  asphaltLight: 0x303236,
  pit: 0x5d6064,
  curbRed: 0xd9442f,
  curbWhite: 0xf4f0e6,
  building: 0xd9d3c6,
  wingBridge: 0xe8e6e0,
  wingUnderside: 0xd5d0c5,
  towerBuilding: 0xcfc8b8,
  glassTower: 0x6f94a8,
  redColumn: 0xc24332,
  buildingEdge: 0x8f887a,
  concrete: 0xb9b4a9,
  roof: 0xe9e7e2,
  wall: 0x9d978b,
  billboard: 0x1d2633,
  screen: 0x141a22,
  signal: 0xff5a1f, // 品牌信号橙：选中座位、可见路段
  fence: 0xf2b01e, // 隔网可见
  hidden: 0x3a3f48,
  car: 0xf6f3ec,
};

export const SECTION_COLORS = [0x2f6fab, 0x3c8f7c, 0x7a5ba6, 0xc0703c, 0x4d7a9c, 0x9a4f6a, 0x5f8b3a, 0x3f5f8f];

export const CONFIDENCE_COLOR: Record<string, string> = {
  参数估算: "#c98a12",
  照片校正: "#2f6fab",
  现场实测: "#2e8b57",
};

/** ENU 平面方向 → Three 方向向量（水平）。 */
export function enuDir3(dx: number, dy: number): THREE.Vector3 {
  return new THREE.Vector3(dx, 0, -dy);
}

/**
 * 在本地框架里生成定向盒子：dir/back 为 ENU 平面单位向量，
 * 盒子沿 dir 长 len，沿 back 深 depth，高 h；center 为三维中心（Three 坐标）。
 */
export function orientedBox(center: THREE.Vector3, dir: [number, number], back: [number, number], len: number, depth: number, h: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(len, h, depth);
  let x = enuDir3(dir[0], dir[1]);
  const y = new THREE.Vector3(0, 1, 0);
  const z = enuDir3(back[0], back[1]);
  if (new THREE.Vector3().crossVectors(x, y).dot(z) < 0) x = x.negate();
  const m = new THREE.Matrix4().makeBasis(x, y, z).setPosition(center);
  g.applyMatrix4(m);
  return g;
}

export function colorizeByNormal(g: THREE.BufferGeometry, top: number, side: number): void {
  const n = g.getAttribute("normal");
  const cols = new Float32Array(n.count * 3);
  const ct = new THREE.Color(top), cs = new THREE.Color(side);
  for (let i = 0; i < n.count; i++) {
    const c = n.getY(i) > 0.5 ? ct : cs;
    cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(cols, 3));
}

export function fenceTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 64, 64);
  ctx.strokeStyle = "rgba(70,78,88,0.85)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(64, 64);
  ctx.moveTo(64, 0); ctx.lineTo(0, 64);
  ctx.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function hash01(i: number): number {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** 转为非索引几何（已是非索引则原样返回，避免警告）。 */
export function ni(g: THREE.BufferGeometry): THREE.BufferGeometry {
  return g.index ? g.toNonIndexed() : g;
}
