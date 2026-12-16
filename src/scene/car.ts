import { TRACK_SURFACE_FROM_CL } from "./layers";
import * as THREE from "three";
import { glowSpriteTexture } from "./realism";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { LapSample, Track } from "../types";
import { toThree } from "../data";
import { ni, PALETTE } from "./style";

export const TEAM_LIVERIES = [
  { name: "1号车", body: 0x142442, accent: 0xef2b24, helmet: 0xffb800, tireRing: 0xff3030, offsetS: 0.0, latM: 0.0 },
  { name: "4号车", body: 0xff7700, accent: 0x161c24, helmet: 0xd8ff38, tireRing: 0xffd32a, offsetS: -0.62, latM: 1.35 },
  { name: "16号车", body: 0xd91622, accent: 0xf6f7fa, helmet: 0xffffff, tireRing: 0xff3030, offsetS: -1.28, latM: -1.25 },
  { name: "14号车", body: 0x00685c, accent: 0xcce854, helmet: 0x3ec6ff, tireRing: 0xf2f2f2, offsetS: -5.8, latM: 0.65 },
  { name: "81号车", body: 0xc2ccd6, accent: 0x00c8c0, helmet: 0xff4c4c, tireRing: 0xffd32a, offsetS: -6.45, latM: -1.25 },
  { name: "63号车", body: 0x1a56d6, accent: 0xf6be24, helmet: 0xffffff, tireRing: 0xf2f2f2, offsetS: -13.4, latM: 0.0 },
];

export type Livery = (typeof TEAM_LIVERIES)[number];

/** 摩托赛场 6 车编队涂装（通用号码与配色，不含任何车队/赛事标识）；offsetS 为秒级前后间隔，latM 为横向错位。 */
export const MOTO_LIVERIES: Livery[] = [
  { name: "5号车", body: 0xe8eef5, accent: 0xe2231a, helmet: 0xffd400, tireRing: 0xff3030, offsetS: 0.0, latM: 0.0 },
  { name: "12号车", body: 0x1b2a6b, accent: 0x31c7ff, helmet: 0xffffff, tireRing: 0xffd32a, offsetS: -0.34, latM: 0.95 },
  { name: "27号车", body: 0xff6a00, accent: 0x15191f, helmet: 0x2bd46c, tireRing: 0xff3030, offsetS: -0.72, latM: -0.9 },
  { name: "38号车", body: 0x111418, accent: 0xb8ff2a, helmet: 0xff4fa0, tireRing: 0xf2f2f2, offsetS: -2.9, latM: 0.5 },
  { name: "54号车", body: 0xc8102e, accent: 0xf4f4f4, helmet: 0x1e88ff, tireRing: 0xffd32a, offsetS: -3.25, latM: -0.8 },
  { name: "71号车", body: 0x6a2bd8, accent: 0xffc21a, helmet: 0xffffff, tireRing: 0xf2f2f2, offsetS: -6.6, latM: 0.0 },
];

export function liveriesFor(vehicle: "car" | "moto" | undefined): Livery[] {
  return vehicle === "moto" ? MOTO_LIVERIES : (TEAM_LIVERIES as unknown as Livery[]);
}

let cachedCarbonTex: THREE.CanvasTexture | null = null;
/** 生成高精斜纹编织碳纤维纹理（用于底板、Halo、悬挂、扩散器与端板）。 */
function carbonWeaveTexture(): THREE.CanvasTexture {
  if (cachedCarbonTex) return cachedCarbonTex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#14181f";
  ctx.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 8) {
    for (let x = 0; x < 64; x += 8) {
      const alt = ((x + y) / 8) % 2 === 0;
      ctx.fillStyle = alt ? "#222933" : "#181d25";
      ctx.fillRect(x, y, 7, 4);
      ctx.fillStyle = alt ? "#181d25" : "#252d38";
      ctx.fillRect(x, y + 4, 7, 4);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(8, 8);
  t.colorSpace = THREE.SRGBColorSpace;
  cachedCarbonTex = t;
  return t;
}

/** 沿 X 轴多截面光滑圆角放样器（构建真正流线雕塑车身与下切侧箱，彻底告别积木方块）。 */
function loftFuselage(
  sections: { x: number; yBot: number; yTop: number; halfW: number; zOff?: number; round?: number }[],
  radialSegs = 16,
): THREE.BufferGeometry {
  const rings: THREE.Vector3[][] = [];
  for (const s of sections) {
    const cy = (s.yBot + s.yTop) * 0.5;
    const ry = Math.max(0.015, (s.yTop - s.yBot) * 0.5);
    const rz = Math.max(0.015, s.halfW);
    const z0 = s.zOff ?? 0;
    const exp = s.round ?? 0.72; // 超椭圆圆润度（0.72 = 现代流体曲面车壳）
    const ring: THREE.Vector3[] = [];
    for (let i = 0; i < radialSegs; i++) {
      const a = (i / radialSegs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const y = cy + Math.sign(sa) * Math.pow(Math.abs(sa), exp) * ry;
      const z = z0 + Math.sign(ca) * Math.pow(Math.abs(ca), exp) * rz;
      ring.push(new THREE.Vector3(s.x, y, z));
    }
    rings.push(ring);
  }
  const pos: number[] = [];
  const uvs: number[] = [];
  const nSec = Math.max(1, rings.length - 1);
  for (let r = 0; r + 1 < rings.length; r++) {
    const u0 = r / nSec, u1 = (r + 1) / nSec;
    for (let i = 0; i < radialSegs; i++) {
      const i1 = (i + 1) % radialSegs;
      const v0 = i / radialSegs, v1 = (i + 1) / radialSegs;
      const a = rings[r][i], b = rings[r][i1], c = rings[r + 1][i1], d = rings[r + 1][i];
      for (const p of [a, c, b, a, d, c]) pos.push(p.x, p.y, p.z);
      uvs.push(u0, v0, u1, v1, u0, v1, u0, v0, u1, v0, u1, v1);
    }
  }
  // 前后端封口
  const cap = (ring: THREE.Vector3[], x: number, y: number, z: number, flip: boolean) => {
    const c = new THREE.Vector3(x, y, z);
    for (let i = 0; i < radialSegs; i++) {
      const a = ring[i], b = ring[(i + 1) % radialSegs];
      const tris = flip ? [c, b, a] : [c, a, b];
      for (const p of tris) {
        pos.push(p.x, p.y, p.z);
        uvs.push(0.5, 0.5);
      }
    }
  };
  const s0 = sections[0], s1 = sections[sections.length - 1];
  cap(rings[0], s0.x, (s0.yBot + s0.yTop) * 0.5, s0.zOff ?? 0, false);
  cap(rings[rings.length - 1], s1.x, (s1.yBot + s1.yTop) * 0.5, s1.zOff ?? 0, true);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.computeVertexNormals();
  return g;
}

/** 用 LatheGeometry 车削真实圆肩 18 英寸赛车宽幅光头胎。 */
function sculptedTyreGeo(radius: number, width: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const rRim = radius * 0.60;
  const pts = [
    new THREE.Vector2(rRim, -hw * 0.96),
    new THREE.Vector2(radius * 0.86, -hw),
    new THREE.Vector2(radius * 0.96, -hw * 0.94),
    new THREE.Vector2(radius, -hw * 0.76),
    new THREE.Vector2(radius, hw * 0.76),
    new THREE.Vector2(radius * 0.96, hw * 0.94),
    new THREE.Vector2(radius * 0.86, hw),
    new THREE.Vector2(rRim, hw * 0.96),
  ];
  const g = new THREE.LatheGeometry(pts, 28);
  g.rotateX(Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

export function buildCar(
  bodyHex = PALETTE.car,
  accentHex = PALETTE.signal,
  showPin = true,
  helmetHex = 0xffd32a,
  tireRingHex = 0xff3030,
): THREE.Group {
  const g = new THREE.Group();
  // 汽车级 Clearcoat 金属清漆车体 + 斜纹编织碳纤维 + 哑光热熔胎 + 镀铬反光头盔面罩
  const body = new THREE.MeshPhysicalMaterial({
    color: bodyHex,
    metalness: 0.42,
    roughness: 0.22,
    clearcoat: 0.85,
    clearcoatRoughness: 0.10,
    envMapIntensity: 1.15,
  });
  const accent = new THREE.MeshPhysicalMaterial({
    color: accentHex,
    metalness: 0.32,
    roughness: 0.22,
    clearcoat: 0.75,
    clearcoatRoughness: 0.1,
    envMapIntensity: 1.1,
  });
  const carbon = new THREE.MeshStandardMaterial({
    color: 0x262d36,
    map: carbonWeaveTexture(),
    roughness: 0.38,
    metalness: 0.35,
  });
  const titanium = new THREE.MeshStandardMaterial({ color: 0xbcc6d2, roughness: 0.24, metalness: 0.88 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x1a1d22, roughness: 0.82, metalness: 0.05 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x2a313c, roughness: 0.32, metalness: 0.78 });
  const ringMat = new THREE.MeshBasicMaterial({ color: tireRingHex });
  const helmetMat = new THREE.MeshPhysicalMaterial({ color: helmetHex, metalness: 0.4, roughness: 0.15, clearcoat: 1.0 });
  const visorMat = new THREE.MeshStandardMaterial({ color: 0x162436, metalness: 0.96, roughness: 0.05, envMapIntensity: 2.2 });
  // 重刹赤红碳陶刹车盘共享材质（每辆车独立实例以便按自身重刹状态单独烧红！）
  const brakeDiscMat = new THREE.MeshStandardMaterial({
    color: 0x383c42,
    roughness: 0.42,
    metalness: 0.75,
    emissive: new THREE.Color(0x000000),
    emissiveIntensity: 1.0,
  });
  g.userData.brakeDiscMat = brakeDiscMat;

  const bodyParts: THREE.BufferGeometry[] = [];
  const accentParts: THREE.BufferGeometry[] = [];
  const carbonParts: THREE.BufferGeometry[] = [];
  const metalParts: THREE.BufferGeometry[] = [];
  const pushPart = (arr: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    if (rx) geo.rotateX(rx);
    if (ry) geo.rotateY(ry);
    if (rz) geo.rotateZ(rz);
    geo.translate(x, y, z);
    arr.push(ni(geo));
  };

  // 1. 雕塑级多截面流线单体壳主机身（鼻尖 -> 低趴鼻锥 -> 座舱 -> 引擎盖 -> 可乐瓶车尾）
  bodyParts.push(loftFuselage([
    { x: 2.86, yBot: 0.14, yTop: 0.20, halfW: 0.08, round: 0.85 },
    { x: 2.35, yBot: 0.16, yTop: 0.30, halfW: 0.17, round: 0.78 },
    { x: 1.55, yBot: 0.17, yTop: 0.47, halfW: 0.25, round: 0.72 },
    { x: 0.75, yBot: 0.14, yTop: 0.56, halfW: 0.33, round: 0.68 },
    { x: -0.05, yBot: 0.14, yTop: 0.64, halfW: 0.34, round: 0.68 },
    { x: -0.55, yBot: 0.15, yTop: 0.88, halfW: 0.26, round: 0.78 },
    { x: -1.35, yBot: 0.16, yTop: 0.66, halfW: 0.18, round: 0.75 },
    { x: -2.18, yBot: 0.22, yTop: 0.46, halfW: 0.11, round: 0.85 },
  ], 18));

  // 顶部鼻锥竞速拉花条与引擎盖撞色脊线
  accentParts.push(loftFuselage([
    { x: 2.80, yBot: 0.18, yTop: 0.215, halfW: 0.065, round: 0.85 },
    { x: 1.60, yBot: 0.43, yTop: 0.485, halfW: 0.13, round: 0.75 },
    { x: 0.82, yBot: 0.53, yTop: 0.575, halfW: 0.18, round: 0.75 },
  ], 10));

  // 2. 标志性雕塑下切侧箱（Sculpted Undercut Sidepods，前宽圆润 -> 中腰流线 -> 后部可乐瓶紧收）
  for (const sgn of [1, -1]) {
    bodyParts.push(loftFuselage([
      { x: 0.92, yBot: 0.26, yTop: 0.52, halfW: 0.21, zOff: sgn * 0.48, round: 0.65 },
      { x: 0.55, yBot: 0.19, yTop: 0.54, halfW: 0.26, zOff: sgn * 0.53, round: 0.68 },
      { x: -0.15, yBot: 0.16, yTop: 0.50, halfW: 0.24, zOff: sgn * 0.50, round: 0.72 },
      { x: -0.95, yBot: 0.15, yTop: 0.42, halfW: 0.18, zOff: sgn * 0.36, round: 0.78 },
      { x: -1.68, yBot: 0.17, yTop: 0.34, halfW: 0.09, zOff: sgn * 0.19, round: 0.85 },
    ], 14));
    // 侧箱肩部动感撞色流线饰条
    accentParts.push(loftFuselage([
      { x: 0.86, yBot: 0.49, yTop: 0.535, halfW: 0.16, zOff: sgn * 0.50, round: 0.8 },
      { x: 0.10, yBot: 0.49, yTop: 0.535, halfW: 0.21, zOff: sgn * 0.52, round: 0.8 },
      { x: -0.85, yBot: 0.40, yTop: 0.445, halfW: 0.13, zOff: sgn * 0.37, round: 0.8 },
    ], 10));
    // 深邃碳纤维侧箱进气口与下方文丘里导风片
    pushPart(carbonParts, new THREE.BoxGeometry(0.14, 0.19, 0.34), 0.92, 0.40, sgn * 0.49);
    pushPart(carbonParts, new THREE.BoxGeometry(0.45, 0.24, 0.03), 1.05, 0.24, sgn * 0.76, 0, sgn * 0.12, 0);
  }

  // 3. 地面效应碳纤维底板、导流边条、尾部多片扩散器与钛合金中置尾排
  pushPart(carbonParts, new THREE.BoxGeometry(3.45, 0.045, 1.62), -0.08, 0.095, 0);
  pushPart(accentParts, new THREE.BoxGeometry(2.65, 0.03, 0.03), -0.10, 0.12, 0.81);
  pushPart(accentParts, new THREE.BoxGeometry(2.65, 0.03, 0.03), -0.10, 0.12, -0.81);
  pushPart(carbonParts, new THREE.BoxGeometry(0.82, 0.14, 1.18), -2.02, 0.16, 0, 0, 0, -0.18);
  for (const dz of [-0.42, -0.18, 0.18, 0.42]) {
    pushPart(carbonParts, new THREE.BoxGeometry(0.55, 0.16, 0.024), -2.14, 0.16, dz);
  }
  pushPart(metalParts, new THREE.CylinderGeometry(0.055, 0.062, 0.32, 12), -2.26, 0.46, 0, 0, 0, Math.PI / 2);

  // 防滚架进气道（Airbox）、流线鲨鱼鳍与 T-Cam 摄像机架
  pushPart(carbonParts, new THREE.CylinderGeometry(0.10, 0.12, 0.18, 12), -0.10, 0.82, 0, 0, 0, Math.PI / 2);
  pushPart(accentParts, new THREE.BoxGeometry(1.25, 0.30, 0.028), -1.16, 0.76, 0, 0, 0, -0.06);
  pushPart(carbonParts, new THREE.BoxGeometry(0.07, 0.14, 0.05), -0.18, 0.96, 0);
  pushPart(accentParts, new THREE.BoxGeometry(0.10, 0.04, 0.36), -0.18, 1.04, 0);

  // 4. 敞开座舱凹槽 + 3D 钛碳 Halo 安全保护环 + 反光镀膜面罩车手头盔
  pushPart(carbonParts, new THREE.BoxGeometry(0.78, 0.12, 0.44), 0.34, 0.54, 0);
  pushPart(carbonParts, new THREE.CylinderGeometry(0.024, 0.032, 0.34, 10), 0.74, 0.65, 0, 0, 0, 0.46);
  const haloLoop = new THREE.TorusGeometry(0.32, 0.028, 10, 24, Math.PI * 1.14);
  haloLoop.rotateX(Math.PI / 2);
  haloLoop.rotateY(-Math.PI * 0.07);
  haloLoop.translate(0.42, 0.76, 0);
  carbonParts.push(ni(haloLoop));
  const helm = new THREE.Mesh(new THREE.SphereGeometry(0.148, 18, 14), helmetMat);
  helm.scale.set(1.12, 1.0, 0.94);
  helm.position.set(0.28, 0.66, 0);
  g.add(helm);
  const visor = new THREE.Mesh(new THREE.SphereGeometry(0.142, 14, 10, -Math.PI * 0.34, Math.PI * 0.68, Math.PI * 0.32, Math.PI * 0.28), visorMat);
  visor.position.set(0.305, 0.67, 0);
  g.add(visor);

  // 5. 三层后掠式现代下压力前定风翼 + 雕塑曲面端板 + 鼻锥挂柱（全宽 2.0 m）
  for (const sgn of [1, -1]) {
    // 左右后掠三层翼片（V 形前掠现代气动造型）
    pushPart(carbonParts, new THREE.BoxGeometry(0.32, 0.030, 0.98), 2.82, 0.115, sgn * 0.49, 0, -sgn * 0.12, 0.04);
    pushPart(bodyParts, new THREE.BoxGeometry(0.24, 0.028, 0.94), 2.68, 0.165, sgn * 0.48, 0, -sgn * 0.14, 0.14);
    pushPart(accentParts, new THREE.BoxGeometry(0.18, 0.026, 0.90), 2.55, 0.215, sgn * 0.47, 0, -sgn * 0.15, 0.22);
    // 流线弧形端板 + 外侧小翼
    pushPart(bodyParts, new THREE.BoxGeometry(0.54, 0.28, 0.034), 2.70, 0.23, sgn * 0.98, sgn * 0.08, 0, 0);
    pushPart(accentParts, new THREE.BoxGeometry(0.32, 0.03, 0.10), 2.72, 0.28, sgn * 0.99, sgn * 0.20, 0, 0);
    pushPart(carbonParts, new THREE.BoxGeometry(0.20, 0.14, 0.03), 2.74, 0.17, sgn * 0.10);
  }

  // 6. 天鹅颈碳纤吊架 DRS 双层尾翼 + 下部梁翼 + 弧形尾翼端板
  for (const sgn of [1, -1]) {
    pushPart(carbonParts, new THREE.BoxGeometry(0.14, 0.56, 0.026), -2.14, 0.70, sgn * 0.085, 0, 0, -0.16);
    pushPart(bodyParts, new THREE.BoxGeometry(0.54, 0.58, 0.034), -2.32, 0.80, sgn * 0.53);
    pushPart(accentParts, new THREE.BoxGeometry(0.54, 0.095, 0.040), -2.32, 1.05, sgn * 0.53);
  }
  pushPart(carbonParts, new THREE.BoxGeometry(0.24, 0.036, 1.02), -2.24, 0.44, 0, 0, 0, 0.14);
  pushPart(bodyParts, new THREE.BoxGeometry(0.34, 0.044, 1.04), -2.30, 0.88, 0, 0, 0, 0.08);
  pushPart(accentParts, new THREE.BoxGeometry(0.22, 0.038, 1.04), -2.39, 1.01, 0, 0, 0, 0.26);

  // 7. 纤细碳纤维前后双叉臂悬挂 + 推杆 + 前轮导流眉翼
  for (const sgn of [1, -1]) {
    for (const [ax, dy] of [[1.78, 0.08], [1.78, -0.07], [-1.68, 0.08], [-1.68, -0.07]]) {
      const armF = new THREE.CylinderGeometry(0.014, 0.014, 0.66, 6);
      pushPart(carbonParts, armF, ax + 0.08, 0.31 + dy, sgn * 0.48, Math.PI * 0.5 - sgn * 0.08, 0.16 * sgn, 0);
      const armR = new THREE.CylinderGeometry(0.014, 0.014, 0.66, 6);
      pushPart(carbonParts, armR, ax - 0.10, 0.31 + dy, sgn * 0.48, Math.PI * 0.5 - sgn * 0.08, -0.18 * sgn, 0);
    }
    // 前轮上方弧形导流眉翼
    pushPart(carbonParts, new THREE.BoxGeometry(0.42, 0.028, 0.24), 1.86, 0.74, sgn * 0.78, 0, 0, -0.22);
  }

  const mBody = new THREE.Mesh(mergeGeometries(bodyParts), body); mBody.castShadow = true; mBody.receiveShadow = true; g.add(mBody);
  const mAcc = new THREE.Mesh(mergeGeometries(accentParts), accent); mAcc.castShadow = true; g.add(mAcc);
  const mCarb = new THREE.Mesh(mergeGeometries(carbonParts), carbon); mCarb.castShadow = true; g.add(mCarb);
  if (metalParts.length) g.add(new THREE.Mesh(mergeGeometries(metalParts), titanium));

  // 8. 四只 18 英寸圆肩光头宽胎 + 多辐轮毂 + 重刹赤红碳陶刹车盘 + 亮丽胎壁配方彩环（支持真实高速滚动！）
  const wheels: THREE.Group[] = [];
  const wheelSpecs: [number, number, number][] = [
    [1.78, 0.85, 0.34],
    [1.78, -0.85, 0.34],
    [-1.68, 0.86, 0.43],
    [-1.68, -0.86, 0.43],
  ];
  for (const [wx, wz, width] of wheelSpecs) {
    const wg = new THREE.Group();
    wg.position.set(wx, 0.36, wz);
    const tyreMesh = new THREE.Mesh(sculptedTyreGeo(0.36, width), tireMat);
    tyreMesh.castShadow = true;
    wg.add(tyreMesh);
    const rim = new THREE.CylinderGeometry(0.215, 0.215, width * 0.94, 18);
    rim.rotateX(Math.PI / 2);
    wg.add(new THREE.Mesh(rim, rimMat));
    // 内部碳陶刹车盘（重刹时赤红发亮！）
    const disc = new THREE.CylinderGeometry(0.175, 0.175, width * 0.42, 16);
    disc.rotateX(Math.PI / 2);
    wg.add(new THREE.Mesh(disc, brakeDiscMat));
    const nut = new THREE.CylinderGeometry(0.052, 0.052, width + 0.025, 10);
    nut.rotateX(Math.PI / 2);
    wg.add(new THREE.Mesh(nut, accent));
    // 胎壁配方彩环 + 5 辐轮毂高亮细辐条（高速旋转时清晰可见动感！）
    for (const side of [-1, 1]) {
      const ring = new THREE.RingGeometry(0.235, 0.282, 28);
      if (side < 0) ring.rotateY(Math.PI);
      ring.translate(0, 0, side * (width / 2 + 0.002));
      wg.add(new THREE.Mesh(ring, ringMat));
      for (let sp = 0; sp < 5; sp++) {
        const ang = (sp / 5) * Math.PI * 2;
        const spoke = new THREE.BoxGeometry(0.18, 0.022, 0.012);
        spoke.rotateZ(ang);
        spoke.translate(Math.cos(ang) * 0.11, Math.sin(ang) * 0.11, side * (width * 0.47 + 0.006));
        wg.add(new THREE.Mesh(spoke, titanium));
      }
    }
    g.add(wg);
    wheels.push(wg);
  }
  g.userData.wheels = wheels;

  // 尾部刹车警示灯 / 雨灯（重刹时高亮闪烁）
  const brakeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 0.22, 0.16) });
  const brakeLight = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, 0.12), brakeMat);
  brakeLight.position.set(-2.40, 0.36, 0);
  brakeLight.name = "brakelight";
  const brakeGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowSpriteTexture(),
    color: 0xff2218,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  }));
  brakeGlow.name = "brakeglow";
  brakeGlow.scale.set(1.4, 1.4, 1);
  brakeLight.add(brakeGlow);
  g.add(brakeLight);

  // 开轮大奖赛赛车本身无前照大灯，保留空节点兼容历史代码，避免夜赛出现生硬白三角假光锥
  const headBeam = new THREE.Group();
  headBeam.name = "headbeam";
  headBeam.visible = false;
  g.add(headBeam);

  // 保留精密多截面放样 + Clearcoat 金属清漆 + 6 车队独立涂装 + 独立旋转圆肩宽胎与重刹红热刹车盘
  if (showPin) {
    const pin = new THREE.Mesh(new THREE.ConeGeometry(1.3, 3.2, 4), new THREE.MeshBasicMaterial({ color: bodyHex === 0x192338 ? accentHex : bodyHex }));
    pin.rotation.x = Math.PI;
    pin.position.y = 6.8;
    pin.name = "pin";
    g.add(pin);
  }
  return g;
}

/**
 * 公路赛车摩托 + 骑手（通用造型，无任何品牌标识）。车头朝 +X，总长约 2.05 m、轴距 1.45 m、17 英寸轮（半径 0.30 m）。
 * 层级：root（位置/航向）→ leanGroup（绕接地线侧倾）→ 车身 / 骑手（rider，可侧挂）。
 */
export function buildMoto(
  bodyHex = 0xe8eef5,
  accentHex = 0xe2231a,
  showPin = true,
  helmetHex = 0xffd400,
  tireRingHex = 0xff3030,
): THREE.Group {
  const g = new THREE.Group();
  const leanRoot = new THREE.Group();
  leanRoot.name = "lean";
  g.add(leanRoot);
  // 车架：绕后轴俯仰（重刹点头 / 出弯给油轻微下蹲）
  const lean = new THREE.Group();
  lean.name = "chassis";
  leanRoot.add(lean);
  const body = new THREE.MeshLambertMaterial({ color: bodyHex, flatShading: true });
  const accent = new THREE.MeshLambertMaterial({ color: accentHex, flatShading: true });
  const dark = new THREE.MeshLambertMaterial({ color: 0x15181d, flatShading: true });
  const metal = new THREE.MeshLambertMaterial({ color: 0x8d96a3, flatShading: true });
  const glass = new THREE.MeshLambertMaterial({ color: 0x27384a, transparent: true, opacity: 0.72 });
  const tireMat = new THREE.MeshLambertMaterial({ color: 0x1b1d22 });
  const suitMat = new THREE.MeshLambertMaterial({ color: bodyHex === 0xe8eef5 || bodyHex === 0x111418 ? accentHex : bodyHex, flatShading: true });
  const suitDark = new THREE.MeshLambertMaterial({ color: 0x1a1d24, flatShading: true });
  const helmetMat = new THREE.MeshLambertMaterial({ color: helmetHex, flatShading: true });
  const ringMat = new THREE.MeshBasicMaterial({ color: tireRingHex });

  const parts: Record<string, THREE.BufferGeometry[]> = { body: [], accent: [], dark: [], metal: [] };
  const add = (k: string, geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    if (rx) geo.rotateX(rx);
    if (ry) geo.rotateY(ry);
    if (rz) geo.rotateZ(rz);
    geo.translate(x, y, z);
    parts[k].push(ni(geo));
  };
  const WR = 0.3;
  // 1. 整流罩：鼻锥、侧整流板、腹底导流罩、侧翼小翼片
  add("body", new THREE.BoxGeometry(0.42, 0.34, 0.34), 0.62, 0.78, 0, 0, 0, -0.32);
  add("body", new THREE.BoxGeometry(0.3, 0.22, 0.28), 0.86, 0.68, 0, 0, 0, -0.55);
  add("body", new THREE.BoxGeometry(0.78, 0.42, 0.4), 0.22, 0.6, 0, 0, 0, -0.06);
  add("accent", new THREE.BoxGeometry(0.74, 0.07, 0.415), 0.22, 0.52, 0, 0, 0, -0.06);
  add("body", new THREE.BoxGeometry(0.7, 0.16, 0.3), 0.08, 0.34, 0, 0, 0, 0.08);
  for (const sgn of [1, -1]) {
    add("accent", new THREE.BoxGeometry(0.16, 0.02, 0.12), 0.6, 0.66, sgn * 0.22, sgn * -0.25, 0, 0);
    add("dark", new THREE.BoxGeometry(0.12, 0.1, 0.02), 0.42, 0.62, sgn * 0.205);
  }
  // 号码牌（鼻锥正面浅色块）
  add("accent", new THREE.BoxGeometry(0.03, 0.14, 0.2), 0.91, 0.75, 0, 0, 0, -0.32);
  // 2. 油箱、座垫、上翘尾段
  add("body", new THREE.BoxGeometry(0.42, 0.18, 0.32), 0.12, 0.9, 0, 0, 0, -0.08);
  add("dark", new THREE.BoxGeometry(0.3, 0.06, 0.24), -0.22, 0.88, 0);
  add("body", new THREE.BoxGeometry(0.46, 0.16, 0.24), -0.52, 0.94, 0, 0, 0, 0.16);
  add("accent", new THREE.BoxGeometry(0.2, 0.08, 0.2), -0.74, 1.0, 0, 0, 0, 0.2);
  // 3. 前叉（24° 倾角）、车把、摇臂、排气
  for (const sgn of [1, -1]) {
    add("metal", new THREE.BoxGeometry(0.62, 0.07, 0.04), -0.42, 0.33, sgn * 0.1, 0, 0, 0.12);
  }
  add("metal", new THREE.CylinderGeometry(0.05, 0.06, 0.42, 8), -0.42, 0.52, 0.14, 0, 0, Math.PI / 2 - 0.35);
  add("dark", new THREE.CylinderGeometry(0.035, 0.035, 0.04, 8), -0.62, 0.6, 0.14, 0, 0, Math.PI / 2 - 0.35);
  // 风挡
  const screen = new THREE.BoxGeometry(0.26, 0.02, 0.26);
  screen.rotateZ(0.62);
  screen.translate(0.5, 0.98, 0);
  lean.add(new THREE.Mesh(screen, glass));
  lean.add(new THREE.Mesh(mergeGeometries(parts.body), body));
  lean.add(new THREE.Mesh(mergeGeometries(parts.accent), accent));
  lean.add(new THREE.Mesh(mergeGeometries(parts.dark), dark));
  lean.add(new THREE.Mesh(mergeGeometries(parts.metal), metal));

  // 4. 轮胎（前 120 / 后 200 宽胎，碟刹与胎壁彩环）
  const wheels: THREE.Group[] = [];
  // 转向头 H 与前轴 A：转向轴倾角（rake）≈ 23°，与真实公路赛摩 23–24° 一致
  const H = new THREE.Vector3(0.47, 0.88, 0), A = new THREE.Vector3(0.72, WR, 0);
  const forkAxis = H.clone().sub(A).normalize(); // 指向上方
  const forkLen = H.distanceTo(A);
  const steer = new THREE.Group();
  steer.name = "steer";
  steer.position.copy(H);
  lean.add(steer);
  const slider = new THREE.Group(); // 前叉下管 + 前轮：沿前叉轴整体上移 = 前叉压缩
  slider.name = "forkSlider";
  steer.add(slider);
  const tubeQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), forkAxis);
  for (const sgn of [1, -1]) {
    // 上管（内管，镀铬）：固定在转向组
    const up = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, forkLen * 0.62, 8), metal);
    up.quaternion.copy(tubeQ);
    up.position.copy(forkAxis.clone().multiplyScalar(-forkLen * 0.31)).setZ(sgn * 0.085);
    steer.add(up);
    // 下管（外筒 + 卡钳）：随前轮一起滑动
    const lo = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.03, forkLen * 0.5, 8), dark);
    lo.quaternion.copy(tubeQ);
    lo.position.copy(A.clone().sub(H).add(forkAxis.clone().multiplyScalar(forkLen * 0.25))).setZ(sgn * 0.085);
    slider.add(lo);
    // 车把（分离式把手）：随转向组摆动
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.03, 0.2), dark);
    bar.position.set(0.03, 0.04, sgn * 0.17);
    bar.rotation.x = sgn * 0.12;
    steer.add(bar);
  }
  // 上下联板 + 前挡泥板
  const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.035, 0.22), metal);
  clamp.position.set(0, 0, 0);
  steer.add(clamp);
  const fender = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.03, 0.13), body);
  fender.position.copy(A.clone().sub(H)).add(new THREE.Vector3(0.02, WR + 0.04, 0));
  fender.rotation.z = -0.15;
  slider.add(fender);
  for (const [wx, width] of [[A.x, 0.12], [-0.73, 0.19]] as [number, number][]) {
    const wg = new THREE.Group();
    const isFront = wx === A.x;
    if (isFront) wg.position.copy(A.clone().sub(H));
    else wg.position.set(wx, WR, 0);
    const tread = new THREE.TorusGeometry(WR - width * 0.42, width * 0.45, 8, 22);
    wg.add(new THREE.Mesh(tread, tireMat));
    const rim = new THREE.CylinderGeometry(WR - width * 0.85, WR - width * 0.85, 0.05, 12);
    rim.rotateX(Math.PI / 2);
    wg.add(new THREE.Mesh(rim, metal));
    const disc = new THREE.CylinderGeometry(0.16, 0.16, width + 0.02, 14, 1, true);
    disc.rotateX(Math.PI / 2);
    wg.add(new THREE.Mesh(disc, dark));
    for (const side of [-1, 1]) {
      const ring = new THREE.RingGeometry(WR - width * 0.62, WR - width * 0.5, 22);
      if (side < 0) ring.rotateY(Math.PI);
      ring.translate(0, 0, side * (width * 0.46));
      wg.add(new THREE.Mesh(ring, ringMat));
      const tick = new THREE.BoxGeometry(0.07, 0.02, 0.01);
      tick.translate(WR - width * 0.56, 0, side * (width * 0.47));
      wg.add(new THREE.Mesh(tick, body));
    }
    (isFront ? slider : lean).add(wg);
    wheels.push(wg);
  }
  g.userData.wheels = wheels;
  g.userData.wheelR = WR;
  g.userData.steer = steer;
  g.userData.forkSlider = slider;
  g.userData.forkAxis = forkAxis;
  g.userData.chassis = lean;
  g.userData.rearAxle = new THREE.Vector3(-0.73, WR, 0);
  g.userData.wheelbase = A.x + 0.73;

  // 5. 骑手：趴伏姿态（头盔贴近油箱后缘）、上臂伸向车把、大腿夹油箱、小腿收在脚踏
  const rider = new THREE.Group();
  rider.name = "rider";
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.24, 0.34), suitMat);
  torso.position.set(-0.04, 1.08, 0);
  torso.rotation.z = -0.38;
  rider.add(torso);
  const hump = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.12, 0.22), suitDark);
  hump.position.set(-0.24, 1.2, 0);
  hump.rotation.z = -0.3;
  rider.add(hump);
  const hips = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.2, 0.34), suitDark);
  hips.position.set(-0.3, 0.98, 0);
  rider.add(hips);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.135, 12, 10), helmetMat);
  helmet.scale.set(1.15, 0.95, 0.95);
  helmet.position.set(0.3, 1.16, 0);
  rider.add(helmet);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.07, 0.18), new THREE.MeshLambertMaterial({ color: 0x0c1118 }));
  visor.position.set(0.42, 1.17, 0);
  rider.add(visor);
  for (const sgn of [1, -1]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.08, 0.08), suitMat);
    arm.position.set(0.32, 0.99, sgn * 0.17);
    arm.rotation.z = 0.5;
    rider.add(arm);
    // 大腿 + 小腿（膝关节可外展，作为“侧挂压弯”时的内侧膝滑块）
    const knee = new THREE.Group();
    knee.position.set(-0.2, 0.96, sgn * 0.16);
    const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.12, 0.12), suitDark);
    thigh.position.set(0.17, -0.1, 0);
    thigh.rotation.z = -0.55;
    knee.add(thigh);
    const shin = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.32, 0.1), suitMat);
    shin.position.set(0.2, -0.3, sgn * 0.02);
    shin.rotation.z = 0.7;
    knee.add(shin);
    const slider = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, 0.05), new THREE.MeshLambertMaterial({ color: 0xe7e7e7 }));
    slider.position.set(0.34, -0.2, sgn * 0.06);
    knee.add(slider);
    rider.add(knee);
    if (sgn < 0) g.userData.kneeL = knee;
    else g.userData.kneeR = knee;
  }
  lean.add(rider);
  g.userData.rider = rider;
  g.userData.leanGroup = leanRoot;

  // 尾灯（重刹时放大）
  const brakeLight = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.05, 0.12), new THREE.MeshBasicMaterial({ color: 0xff1e1e }));
  brakeLight.position.set(-0.85, 1.0, 0);
  brakeLight.name = "brakelight";
  lean.add(brakeLight);
  // 夜间前照灯锥
  const beamGeo = new THREE.ConeGeometry(1.8, 14, 10, 1, true);
  beamGeo.rotateZ(Math.PI / 2);
  beamGeo.translate(7.9, 0.72, 0);
  const headBeam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({
    color: 0xfff4d2, transparent: true, opacity: 0.13, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  }));
  headBeam.name = "headbeam";
  headBeam.visible = false;
  lean.add(headBeam);
  if (showPin) {
    const pin = new THREE.Mesh(new THREE.ConeGeometry(1.3, 3.2, 4), new THREE.MeshBasicMaterial({ color: bodyHex === 0xe8eef5 || bodyHex === 0x111418 ? accentHex : bodyHex }));
    pin.rotation.x = Math.PI;
    pin.position.y = 6.8;
    pin.name = "pin";
    g.add(pin);
  }
  g.userData.vehicle = "moto";
  return g;
}

export interface CarPack {
  group: THREE.Group;
  cars: THREE.Group[];
  leadCar: THREE.Group;
  setNight(on: boolean): void;
}

export function buildCarPack(vehicle: "car" | "moto" = "car"): CarPack {
  const grp = new THREE.Group();
  grp.name = vehicle === "moto" ? "moto-pack" : "car-pack";
  const cars = liveriesFor(vehicle).map((lv) => {
    const c = vehicle === "moto" ? buildMoto(lv.body, lv.accent, true, lv.helmet, lv.tireRing) : buildCar(lv.body, lv.accent, true, lv.helmet, lv.tireRing);
    grp.add(c);
    return c;
  });
  return {
    group: grp,
    cars,
    leadCar: cars[0],
    setNight(on: boolean) {
      for (const c of cars) {
        const hb = c.getObjectByName("headbeam");
        if (hb) hb.visible = on;
      }
    },
  };
}

export interface LapState {
  x: number;
  y: number;
  z: number;
  heading: number;
  speed: number;
  brake: number;
  gear: number;
  s: number;
  /** 车身压弯侧倾角（弧度，正值 = 向左压弯），由赛车线曲率与车速实时计算：tan(φ) = v²·κ / g */
  lean: number;
  /** 纵向加速度（m/s²，负值 = 减速），由遥测速度对时间求导 */
  accel: number;
  /** 行车线曲率（1/m，正值 = 左弯） */
  kappa: number;
}

export interface LapPlayer {
  duration: number;
  at(t: number, extraLatM?: number): LapState;
  sampleTrackIndex: Int32Array;
  sampleDt: Float64Array;
  t0: number;
}

export function makeLapPlayer(lap: LapSample, track: Track): LapPlayer {
  const S = lap.samples;
  const step = S.length > 1 ? S[1].t_s - S[0].t_s : 0.25;
  const duration = lap.lap_duration_s && lap.lap_duration_s > S[S.length - 1].t_s - S[0].t_s ? lap.lap_duration_s : S[S.length - 1].t_s - S[0].t_s + step;
  const t0 = S[0].t_s;
  const cl = track.centerline;
  const sArr = track.s_m;
  const L = track.length_m;
  const N = cl.length;

  // 1. 预计算赛道逐点切向、左法向与自然“外-内-外”赛车线横向偏移（100% 严格限制在左右白线以内）
  const leftX = new Float64Array(N);
  const leftY = new Float64Array(N);
  const curv = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const pm = cl[(i - 1 + N) % N], pp = cl[(i + 1) % N];
    const tx = pp[0] - pm[0], ty = pp[1] - pm[1];
    const tl = Math.hypot(tx, ty) || 1;
    leftX[i] = -ty / tl;
    leftY[i] = tx / tl;
    const pA = cl[(i - 4 + N) % N], pB = cl[i], pC = cl[(i + 4) % N];
    const v1x = pB[0] - pA[0], v1y = pB[1] - pA[1];
    const v2x = pC[0] - pB[0], v2y = pC[1] - pB[1];
    const l1 = Math.hypot(v1x, v1y) || 1, l2 = Math.hypot(v2x, v2y) || 1;
    // 正值表示左转（弯心在 +left 侧），负值表示右转（弯心在 -left 侧）
    curv[i] = ((v1x * v2y - v1y * v2x) / (l1 * l2)) * 6.0;
  }
  const smoothArr = (src: Float64Array, radius: number): Float64Array => {
    const out = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      let sum = 0, wSum = 0;
      for (let k = -radius; k <= radius; k++) {
        const w = radius + 1 - Math.abs(k);
        sum += src[(i + k + N) % N] * w;
        wSum += w;
      }
      out[i] = sum / wSum;
    }
    return out;
  };
  const kNarrow = smoothArr(curv, 4);  // 弯心贴内路肩
  const kWide = smoothArr(curv, 18);   // 入弯前与出弯后拉外线
  let raceLat = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const wl = Math.max(1.8, (track.width_left_m[i] ?? 6) - 2.2);
    const wr = Math.max(1.8, (track.width_right_m[i] ?? 6) - 2.2);
    const rawFrac = Math.max(-0.45, Math.min(0.45, kNarrow[i] * 0.9 - kWide[i] * 0.42));
    raceLat[i] = rawFrac >= 0 ? rawFrac * wl : rawFrac * wr;
  }
  raceLat = smoothArr(smoothArr(raceLat, 7), 6);

  // 按给定横向编队偏置预生成笛卡尔平滑闭合轨道缓存，彻底消除急弯法向偏移尖点（C2 级丝滑）
  const laneCache = new Map<number, { px: Float64Array; py: Float64Array; pz: Float64Array }>();
  const getLane = (extraLatM: number) => {
    const key = Math.round(extraLatM * 100);
    let lane = laneCache.get(key);
    if (lane) return lane;
    let px = new Float64Array(N);
    let py = new Float64Array(N);
    const pz = new Float64Array(N);
    for (let k = 0; k < N; k++) {
      const maxL = Math.max(1.0, (track.width_left_m[k] ?? 6) - 1.85);
      const maxR = Math.max(1.0, (track.width_right_m[k] ?? 6) - 1.85);
      const lat = Math.max(-maxR, Math.min(maxL, raceLat[k] + extraLatM));
      px[k] = cl[k][0] + leftX[k] * lat;
      py[k] = cl[k][1] + leftY[k] * lat;
      pz[k] = cl[k][2];
    }
    // 2 轮轻量笛卡尔圆整，使最急的发夹弯（T14 / T5 / T6）转角也柔顺无折角，且不会越出赛道
    for (let pass = 0; pass < 2; pass++) {
      const nx = new Float64Array(N), ny = new Float64Array(N);
      for (let k = 0; k < N; k++) {
        const km = (k - 1 + N) % N, kp = (k + 1) % N;
        nx[k] = 0.2 * px[km] + 0.6 * px[k] + 0.2 * px[kp];
        ny[k] = 0.2 * py[km] + 0.6 * py[k] + 0.2 * py[kp];
      }
      px = nx; py = ny;
    }
    lane = { px, py, pz };
    laneCache.set(key, lane);
    return lane;
  };

  const locateIdxS = (sIn: number): { i: number; u: number } => {
    const s = ((sIn % L) + L) % L;
    let lo = 0, hi = N - 1;
    if (s >= sArr[N - 1]) {
      const seg = Math.max(1e-6, L - sArr[N - 1]);
      return { i: N - 1, u: Math.min(1, Math.max(0, (s - sArr[N - 1]) / seg)) };
    }
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (sArr[m] <= s) lo = m;
      else hi = m;
    }
    const seg = Math.max(1e-6, sArr[hi] - sArr[lo]);
    return { i: lo, u: Math.min(1, Math.max(0, (s - sArr[lo]) / seg)) };
  };

  // 在闭合跑道上按弧长 s 与编队横向偏置求取 C1 连续三次 Catmull-Rom 位置与精确切向角
  const evalSplineAtS = (sIn: number, extraLatM: number): { x: number; y: number; z: number; heading: number; trackIdx: number } => {
    const { i, u } = locateIdxS(sIn);
    const lane = getLane(extraLatM);
    const ptAt = (kRaw: number): [number, number, number] => {
      const k = ((kRaw % N) + N) % N;
      return [lane.px[k], lane.py[k], lane.pz[k]];
    };
    const p0 = ptAt(i - 1), p1 = ptAt(i), p2 = ptAt(i + 1), p3 = ptAt(i + 2);
    const u2 = u * u, u3 = u2 * u;
    const cr = (a: number, b: number, c: number, d: number) =>
      0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3);
    const dcr = (a: number, b: number, c: number, d: number) =>
      0.5 * ((-a + c) + (4 * a - 10 * b + 8 * c - 2 * d) * u + (-3 * a + 9 * b - 9 * c + 3 * d) * u2);
    const x = cr(p0[0], p1[0], p2[0], p3[0]);
    const y = cr(p0[1], p1[1], p2[1], p3[1]);
    const z = cr(p0[2], p1[2], p2[2], p3[2]);
    const dx = dcr(p0[0], p1[0], p2[0], p3[0]);
    const dy = dcr(p0[1], p1[1], p2[1], p3[1]);
    return { x, y, z, heading: Math.atan2(dy, dx), trackIdx: u < 0.5 ? i : (i + 1) % N };
  };

  // 2. 将 OpenF1 采样时间戳与里程展开为严格单调序列，构造 PCHIP 单调三次埃尔米特样条 s(t)，消除折线跳变
  const M = S.length;
  const idx = new Int32Array(S.length);
  const useS = S.every((p) => Number.isFinite(p.s_m)) && sArr?.length === N;
  const rawS = new Float64Array(M);
  if (useS) {
    for (let k = 0; k < M; k++) {
      rawS[k] = S[k].s_m!;
      idx[k] = locateIdxS(rawS[k]).i;
    }
  } else {
    let hint = 0;
    for (let k = 0; k < M; k++) {
      let best = -1, bd = Infinity;
      for (let w = -40; w <= 80; w++) {
        const i = (hint + w + N) % N;
        const d = (cl[i][0] - S[k].x) ** 2 + (cl[i][1] - S[k].y) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
      if (bd > 900) {
        for (let i = 0; i < N; i++) {
          const d = (cl[i][0] - S[k].x) ** 2 + (cl[i][1] - S[k].y) ** 2;
          if (d < bd) { bd = d; best = i; }
        }
      }
      idx[k] = best;
      rawS[k] = sArr[best] ?? 0;
      hint = best;
    }
  }

  const tGrid = new Float64Array(M + 1);
  const sGrid = new Float64Array(M + 1);
  tGrid[0] = 0;
  sGrid[0] = rawS[0];
  for (let k = 1; k < M; k++) {
    tGrid[k] = Math.max(tGrid[k - 1] + 1e-3, S[k].t_s - t0);
    let ds = rawS[k] - rawS[k - 1];
    if (ds < -L * 0.4) ds += L;
    sGrid[k] = sGrid[k - 1] + Math.max(0.05, ds);
  }
  tGrid[M] = Math.max(tGrid[M - 1] + 1e-3, duration);
  sGrid[M] = sGrid[0] + L;

  const secant = new Float64Array(M);
  for (let k = 0; k < M; k++) secant[k] = (sGrid[k + 1] - sGrid[k]) / (tGrid[k + 1] - tGrid[k]);
  const slope = new Float64Array(M + 1);
  const endSlope = (secant[0] + secant[M - 1]) * 0.5;
  slope[0] = endSlope;
  slope[M] = endSlope;
  for (let k = 1; k < M; k++) {
    if (secant[k - 1] * secant[k] <= 0) slope[k] = 0;
    else {
      const h0 = tGrid[k] - tGrid[k - 1], h1 = tGrid[k + 1] - tGrid[k];
      const w1 = 2 * h1 + h0, w2 = h1 + 2 * h0;
      slope[k] = (w1 + w2) / (w1 / secant[k - 1] + w2 / secant[k]);
    }
  }

  const sampleDt = new Float64Array(M);
  for (let k = 0; k < M; k++) sampleDt[k] = tGrid[k + 1] - tGrid[k];

  const at = (tIn: number, extraLatM = 0): LapState => {
    const tau = (((tIn - t0) % duration) + duration) % duration;
    let lo = 0, hi = M;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (tGrid[m] <= tau) lo = m;
      else hi = m;
    }
    const h = tGrid[lo + 1] - tGrid[lo];
    const u = Math.min(1, Math.max(0, (tau - tGrid[lo]) / h));
    const u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    const sUnwrapped = h00 * sGrid[lo] + h10 * h * slope[lo] + h01 * sGrid[lo + 1] + h11 * h * slope[lo + 1];
    const curS = ((sUnwrapped % L) + L) % L;

    const sp = evalSplineAtS(curS, extraLatM);
    const a = S[lo], b = S[(lo + 1) % M];
    const speed = a.speed_kmh + (b.speed_kmh - a.speed_kmh) * u;
    const brake = a.brake * (1 - u) + b.brake * u > 0.35 ? 1 : 0;
    const gear = (u < 0.5 ? a.gear : b.gear) || 6;
    // 压弯角：取前后 ±6 m 的行车线航向差求曲率（含编队横向错位后的实际轨迹）
    const hA = evalSplineAtS(curS - 6, extraLatM).heading, hB = evalSplineAtS(curS + 6, extraLatM).heading;
    let dh = hB - hA;
    while (dh > Math.PI) dh -= Math.PI * 2;
    while (dh < -Math.PI) dh += Math.PI * 2;
    const kappa = dh / 12;
    const v = speed / 3.6;
    const lean = Math.max(-1.1, Math.min(1.1, Math.atan((v * v * kappa) / 9.81)));
    const accel = (b.speed_kmh - a.speed_kmh) / 3.6 / Math.max(0.05, h);
    return { x: sp.x, y: sp.y, z: sp.z, heading: sp.heading, speed, brake, gear, s: curS, lean, accel, kappa };
  };
  return { duration, t0, at, sampleTrackIndex: idx, sampleDt };
}

export function placeCar(
  car: THREE.Group,
  p: { x: number; y: number; z: number; heading: number; brake?: number; s?: number; lean?: number; accel?: number; kappa?: number },
  surfaceY?: number,
  latOffsetM = 0,
  visualScale = 1,
): void {
  const nx = -Math.sin(p.heading), ny = Math.cos(p.heading);
  const cx = p.x + nx * latOffsetM, cy = p.y + ny * latOffsetM;
  const y = (surfaceY ?? p.z + TRACK_SURFACE_FROM_CL) + 0.04;
  toThree(cx, cy, y, car.position);
  car.rotation.set(0, p.heading, 0);
  car.scale.setScalar(visualScale);
  // 摩托：绕轮胎接地线（车身本地 +X 前进轴）侧倾；骑手向弯内侧挂、内膝外展，出弯随侧倾回正
  const leanG = car.userData.leanGroup as THREE.Group | undefined;
  if (leanG) {
    const lean = p.lean ?? 0;
    const prev = (car.userData.leanNow as number | undefined) ?? lean;
    const sm = Math.abs(lean - prev) > 0.5 ? lean : prev + (lean - prev) * 0.35;
    car.userData.leanNow = sm;
    leanG.rotation.x = -sm; // 本地 +Z 为右侧：向左压弯 = 绕 +X 负向旋转
    const frac = Math.max(-1, Math.min(1, sm / 1.0));
    const rider = car.userData.rider as THREE.Group | undefined;
    if (rider) {
      rider.position.z = -frac * 0.17;
      rider.rotation.x = -frac * 0.2;
      rider.position.y = -Math.abs(frac) * 0.04;
    }
    const kneeL = car.userData.kneeL as THREE.Object3D | undefined;
    const kneeR = car.userData.kneeR as THREE.Object3D | undefined;
    if (kneeL) kneeL.rotation.x = frac > 0 ? frac * 0.75 : 0; // 左膝（-Z 侧）左弯外展、贴近路面
    if (kneeR) kneeR.rotation.x = frac < 0 ? frac * 0.75 : 0; // 右膝（+Z 侧）右弯外展
    // 车把转向：运动学转角 δ = atan(轴距 · κ)，慢速发夹弯最明显；限幅 ±25°
    const steer = car.userData.steer as THREE.Group | undefined;
    if (steer) {
      const wb = (car.userData.wheelbase as number) ?? 1.45;
      const target = Math.max(-0.44, Math.min(0.44, Math.atan(wb * (p.kappa ?? 0))));
      // 按真实时间做一阶平滑（与帧率无关）：转向 τ = 0.08 s、前叉 τ = 0.12 s
      const now = performance.now();
      const dtS = Math.min(0.5, Math.max(0, (now - ((car.userData.suspT as number | undefined) ?? now)) / 1000));
      car.userData.suspT = now;
      const prevD = (car.userData.steerNow as number | undefined) ?? target;
      const d = prevD + (target - prevD) * (1 - Math.exp(-dtS / 0.08));
      car.userData.steerNow = d;
      steer.quaternion.setFromAxisAngle(car.userData.forkAxis as THREE.Vector3, d);
      // 前叉压缩：1.4 g 减速 ≈ 全行程 95 mm；给油时前叉回弹伸长 ≤ 15 mm
      const ac = p.accel ?? 0;
      const tc = ac < 0 ? Math.min(1, -ac / (1.4 * 9.81)) * 0.095 : -Math.min(1, ac / 9.81) * 0.015;
      const prevC = (car.userData.forkNow as number | undefined) ?? tc;
      const c = prevC + (tc - prevC) * (1 - Math.exp(-dtS / 0.12));
      car.userData.forkNow = c;
      const slider = car.userData.forkSlider as THREE.Group;
      slider.position.copy(car.userData.forkAxis as THREE.Vector3).multiplyScalar(c);
      // 车架绕后轴俯仰：前端下沉量 ≈ c·cos(rake)，前轮仍着地
      const chassis = car.userData.chassis as THREE.Group;
      const R0 = car.userData.rearAxle as THREE.Vector3;
      const th = -(c * (car.userData.forkAxis as THREE.Vector3).y) / wb;
      chassis.rotation.z = th;
      const cz = Math.cos(th), sz = Math.sin(th);
      chassis.position.set(R0.x - (cz * R0.x - sz * R0.y), R0.y - (sz * R0.x + cz * R0.y), 0);
    }
  }
  const wheels = car.userData.wheels as THREE.Group[] | undefined;
  if (wheels && p.s !== undefined) {
    const spin = -(p.s / ((car.userData.wheelR as number | undefined) ?? 0.36));
    for (const wg of wheels) wg.rotation.z = spin;
  }
  const bl = car.getObjectByName("brakelight");
  if (bl) {
    bl.visible = true;
    const hardBrake = !!(p.brake && p.brake > 0);
    bl.scale.setScalar(hardBrake ? 2.4 : 0.85);
    const bg = bl.getObjectByName("brakeglow") as THREE.Sprite | undefined;
    if (bg) {
      const bm = bg.material as THREE.SpriteMaterial;
      bm.opacity = hardBrake ? 0.96 : 0.42;
      bg.scale.setScalar(hardBrake ? 3.2 : 1.15);
    }
    // 重刹时前后四只碳陶刹车盘瞬间烧成炽热赤红（配合 UnrealBloomPass 耀眼夺目）
    const bdm = car.userData.brakeDiscMat as THREE.MeshStandardMaterial | undefined;
    if (bdm) {
      if (hardBrake) bdm.emissive.setRGB(2.6, 0.32, 0.04);
      else bdm.emissive.setRGB(0, 0, 0);
    }
  }
}

/** 提取每个中心线采样点的车速与重刹标记，用于赛道“车速与重刹超车区”着色。 */
export function buildTrackDynamics(lap: LapSample | null, track: Track): { speedNorm: Float32Array; braking: Uint8Array } | null {
  if (!lap?.samples?.length) return null;
  const n = track.centerline.length;
  const speedArr = new Float32Array(n);
  const brakeArr = new Uint8Array(n);
  const player = makeLapPlayer(lap, track);
  const samples = 440;
  let vMin = Infinity, vMax = -Infinity;
  const rawV = new Float32Array(n);
  const counts = new Uint16Array(n);
  for (let k = 0; k < samples; k++) {
    const st = player.at(player.t0 + (player.duration * k) / samples);
    // 按里程找对应中心线点
    let best = 0, bd = Infinity;
    for (let i = 0; i < n; i++) {
      const d = (track.centerline[i][0] - st.x) ** 2 + (track.centerline[i][1] - st.y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    rawV[best] += st.speed;
    counts[best]++;
    if (st.brake > 0) brakeArr[best] = 1;
  }
  // 填补空缺并平滑
  let lastV = 200;
  for (let i = 0; i < n; i++) {
    if (counts[i] > 0) lastV = rawV[i] / counts[i];
    speedArr[i] = lastV;
    if (lastV < vMin) vMin = lastV;
    if (lastV > vMax) vMax = lastV;
  }
  // 扩展刹车区前后各 1 点使其连续醒目
  const brkOut = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (brakeArr[i] || brakeArr[(i - 1 + n) % n] || brakeArr[(i + 1) % n]) brkOut[i] = 1;
  }
  const span = Math.max(30, vMax - vMin);
  const speedNorm = new Float32Array(n);
  for (let i = 0; i < n; i++) speedNorm[i] = Math.min(1, Math.max(0, (speedArr[i] - vMin) / span));
  return { speedNorm, braking: brkOut };
}

export interface ScreenCarDot {
  x: number;
  y: number;
  s: number;
  heading: number;
  speed: number;
  gear: number;
  brake: number;
  visible: boolean;
  colorHex: number;
  tireHex: number;
  code: string;
}

/** 赛场巨幕实时转播纹理（640×360 高清共享 CanvasTexture：实时展示模拟赛道轨迹、6 车位置动态、所在弯道提示及距当前看台到站倒计时）。 */
export class LiveScreenDisplay {
  texture: THREE.CanvasTexture;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private lastDraw = 0;
  private track: Track | null = null;
  private mapPts: [number, number][] = [];
  private cornerMarks: { id: string; s: number; mx: number; my: number }[] = [];
  private toMap: ((x: number, y: number) => [number, number]) | null = null;
  private liveries: Livery[] = TEAM_LIVERIES as unknown as Livery[];

  /** 切换车型时同步排名塔涂装与间隔（摩托赛场为 6 辆公路赛摩托）。 */
  setLiveries(lv: Livery[]): void {
    this.liveries = lv;
  }

  constructor(maxAnisotropy = 4) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = 640;
    this.canvas.height = 360;
    this.ctx = this.canvas.getContext("2d")!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = maxAnisotropy;
    this.draw([], null, null);
  }

  /** 切换场馆时预计算赛道 2D 轨迹投影与代表性弯道锚点。 */
  setTrack(track: Track): void {
    this.track = track;
    const cl = track.centerline;
    if (!cl.length) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of cl) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    // 地图绘制框：右侧主画面 x=[206..622], y=[64..294]
    const boxX = 214, boxY = 66, boxW = 400, boxH = 222;
    const spanX = Math.max(1, maxX - minX), spanY = Math.max(1, maxY - minY);
    const scale = Math.min((boxW - 36) / spanX, (boxH - 28) / spanY);
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5;
    const midX = boxX + boxW * 0.5, midY = boxY + boxH * 0.5;
    this.toMap = (x: number, y: number): [number, number] => [
      midX + (x - cx) * scale,
      midY - (y - cy) * scale,
    ];
    this.mapPts = cl.map(([x, y]) => this.toMap!(x, y));

    // 挑选间隔清晰的关键弯道做屏幕标注，避免小地图文字互相挤压
    this.cornerMarks = [];
    let lastMx = -999, lastMy = -999;
    for (const c of track.corners) {
      let bestI = 0, bd = Infinity;
      for (let i = 0; i < cl.length; i++) {
        const d = (cl[i][0] - c.x) ** 2 + (cl[i][1] - c.y) ** 2;
        if (d < bd) { bd = d; bestI = i; }
      }
      const [mx, my] = this.toMap(cl[bestI][0], cl[bestI][1]);
      const s = track.s_m[bestI] ?? 0;
      this.cornerMarks.push({ id: c.id, s, mx, my });
      void lastMx; void lastMy;
    }
  }

  update(
    nowMs: number,
    cars: ScreenCarDot[],
    visState: Uint8Array | null,
    etaSec: number | null,
  ): void {
    if (nowMs - this.lastDraw < 95) return;
    this.lastDraw = nowMs;
    this.draw(cars, visState, etaSec);
  }

  private locationText(leadS: number): string {
    if (!this.track || !this.cornerMarks.length) return "主直道冲刺段";
    const L = this.track.length_m || 5400;
    const sf = this.track.start_finish?.s_m ?? 0;
    const dSf = Math.min(Math.abs(leadS - sf), L - Math.abs(leadS - sf));
    if (dSf < 180) return "起终点大直道";
    let best = this.cornerMarks[0];
    let bestD = Infinity;
    let signed = 0;
    for (const cm of this.cornerMarks) {
      let diff = leadS - cm.s;
      if (diff > L / 2) diff -= L;
      if (diff < -L / 2) diff += L;
      if (Math.abs(diff) < bestD) {
        bestD = Math.abs(diff);
        best = cm;
        signed = diff;
      }
    }
    if (bestD < 95) return `正在通过 ${best.id} 弯`;
    if (signed < 0) return `正驶向 ${best.id} 弯`;
    return `${best.id} 出弯加速段`;
  }

  private draw(cars: ScreenCarDot[], visState: Uint8Array | null, etaSec: number | null): void {
    const ctx = this.ctx;
    const W = 640, H = 360;
    ctx.fillStyle = "#0b1220";
    ctx.fillRect(0, 0, W, H);

    const lead = cars[0];
    const anyInView = cars.some((c) => c.visible);
    const locStr = lead ? this.locationText(lead.s) : "起终点直道";

    // 1. 顶部醒目到站与位置播报栏（高对比大字号，1× 座位视角即可直读）
    ctx.fillStyle = anyInView ? "#143829" : "#162238";
    ctx.fillRect(0, 0, W, 50);
    ctx.fillStyle = anyInView ? "#2ecc71" : "#ff5a1f";
    ctx.fillRect(0, 0, 118, 50);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 19px system-ui, sans-serif";
    ctx.fillText(anyInView ? "视野内实况" : "实时轨迹", 13, 32);

    let bannerMsg = `领航车阵：${locStr}`;
    if (visState) {
      if (anyInView) bannerMsg = `车阵已驶入本看台视野 · ${locStr}`;
      else if (etaSec !== null && etaSec >= 1) bannerMsg = `${locStr} · 约 ${Math.round(etaSec)}s 后进入本座视野`;
    }
    ctx.fillStyle = anyInView ? "#aef7cd" : "#ffd89b";
    ctx.font = "bold 21px system-ui, sans-serif";
    ctx.fillText(bannerMsg, 132, 32);

    // 2. 左侧 6 车实时排名塔（x: 10..198）
    const gaps = this.liveries.map((lv, i) => (i === 0 ? "LEADER" : `+${(-lv.offsetS).toFixed(2)}s`));
    this.liveries.forEach((lv, i) => {
      const y = 60 + i * 47;
      const cDot = cars[i];
      ctx.fillStyle = cDot?.visible ? "rgba(46, 204, 113, 0.16)" : i % 2 === 0 ? "rgba(255,255,255,0.06)" : "rgba(255,255,255,0.025)";
      ctx.fillRect(10, y, 188, 41);
      const teamColor = "#" + (lv.body === 0x192338 ? lv.accent : lv.body).toString(16).padStart(6, "0");
      ctx.fillStyle = teamColor;
      ctx.fillRect(10, y, 6, 41);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 17px ui-monospace, monospace";
      ctx.fillText(`P${i + 1}`, 22, y + 27);
      ctx.fillStyle = "#dce6f5";
      ctx.font = "bold 16px system-ui, sans-serif";
      ctx.fillText(lv.name, 56, y + 27);
      // 轮胎配方圆环标记
      ctx.strokeStyle = "#" + lv.tireRing.toString(16).padStart(6, "0");
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(118, y + 21, 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "#9fb4d4";
      ctx.font = "bold 14px ui-monospace, monospace";
      ctx.fillText(gaps[i], 132, y + 26);
    });

    // 3. 右侧主画面：全圈实时模拟轨迹地图（x: 208..630, y: 60..298）
    ctx.fillStyle = "#111b2e";
    ctx.fillRect(208, 60, 422, 238);
    ctx.strokeStyle = "#263859";
    ctx.lineWidth = 2;
    ctx.strokeRect(208, 60, 422, 238);

    if (this.mapPts.length > 2) {
      // 赛道底线（深灰蓝宽边 + 浅灰蓝内芯）
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      this.mapPts.forEach(([mx, my], idx) => (idx === 0 ? ctx.moveTo(mx, my) : ctx.lineTo(mx, my)));
      ctx.closePath();
      ctx.strokeStyle = "#2b3e5e";
      ctx.lineWidth = 13;
      ctx.stroke();
      ctx.strokeStyle = "#4d668f";
      ctx.lineWidth = 7;
      ctx.stroke();

      // 高亮当前所选座位能直接看到的赛道段（橙色荧光段）
      if (visState && visState.length === this.mapPts.length) {
        ctx.strokeStyle = "#ff6b2b";
        ctx.lineWidth = 9;
        ctx.beginPath();
        for (let i = 0; i < this.mapPts.length; i++) {
          if (visState[i] > 0) {
            const [ax, ay] = this.mapPts[i];
            const [bx, by] = this.mapPts[(i + 1) % this.mapPts.length];
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
          }
        }
        ctx.stroke();
      }

      // 起终点线白色横杠
      const [sfx, sfy] = this.mapPts[0];
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(sfx - 7, sfy - 7, 14, 5);

      // 关键弯道编号提示（自动隔开至少 44px 不重叠）
      const drawnLabels: [number, number][] = [];
      ctx.font = "bold 13px ui-monospace, monospace";
      for (const cm of this.cornerMarks) {
        if (drawnLabels.some(([ox, oy]) => Math.hypot(ox - cm.mx, oy - cm.my) < 46)) continue;
        drawnLabels.push([cm.mx, cm.my]);
        ctx.fillStyle = "rgba(11, 18, 32, 0.85)";
        ctx.fillRect(cm.mx + 7, cm.my - 10, 30, 17);
        ctx.fillStyle = "#cbd9f0";
        ctx.fillText(cm.id, cm.mx + 9, cm.my + 3);
      }

      // 绘制全部 6 辆模拟赛车的实时动态圆点（从后往前画，保证 1 号领航车在最上层并带脉冲光环）
      if (this.toMap) {
        for (let i = cars.length - 1; i >= 0; i--) {
          const c = cars[i];
          const [mx, my] = this.toMap(c.x, c.y);
          const hexColor = "#" + c.colorHex.toString(16).padStart(6, "0");
          if (i === 0) {
            ctx.beginPath();
            ctx.arc(mx, my, 15, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(255, 90, 31, 0.32)";
            ctx.fill();
          }
          ctx.beginPath();
          ctx.arc(mx, my, i === 0 ? 9.5 : 7.5, 0, Math.PI * 2);
          ctx.fillStyle = hexColor;
          ctx.fill();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = "#ffffff";
          ctx.stroke();
        }
      }

      // 地图角落图例说明
      ctx.fillStyle = "rgba(11, 18, 32, 0.78)";
      ctx.fillRect(216, 68, visState ? 156 : 98, 22);
      ctx.fillStyle = "#ff6b2b";
      if (visState) {
        ctx.fillRect(222, 76, 14, 6);
        ctx.fillStyle = "#e6eefc";
        ctx.font = "bold 12px system-ui, sans-serif";
        ctx.fillText("橙色段 = 本座可见区", 242, 84);
      } else {
        ctx.fillStyle = "#e6eefc";
        ctx.font = "bold 12px system-ui, sans-serif";
        ctx.fillText("全场实时轨迹", 224, 84);
      }
    }

    // 4. 右下角实时遥测底栏（x: 208..630, y: 306..348）
    const speed = lead?.speed ?? 285;
    const gear = lead?.gear ?? 7;
    const brake = lead?.brake ?? 0;
    ctx.fillStyle = "#162238";
    ctx.fillRect(208, 306, 422, 42);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 26px ui-monospace, monospace";
    ctx.fillText(`${Math.round(speed)}`, 220, 336);
    ctx.fillStyle = "#9fb4d4";
    ctx.font = "bold 14px ui-monospace, monospace";
    ctx.fillText("KM/H", 276, 335);

    ctx.fillStyle = "#263859";
    ctx.fillRect(328, 312, 68, 30);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 17px system-ui, sans-serif";
    ctx.fillText(`${gear} 挡`, 344, 333);

    ctx.fillStyle = brake > 0 ? "#e1251b" : "#1f7a54";
    ctx.fillRect(404, 312, 82, 30);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 16px system-ui, sans-serif";
    ctx.fillText(brake > 0 ? "重刹入弯" : "全油门", brake > 0 ? 413 : 421, 333);

    // 右下角 10 颗转速灯条
    const rpmFrac = Math.min(1, Math.max(0.15, ((speed % 46) / 46) * 0.65 + (speed / 330) * 0.45));
    const activeLeds = Math.round(rpmFrac * 10);
    for (let l = 0; l < 10; l++) {
      ctx.fillStyle = l >= activeLeds ? "#2a3850" : l < 4 ? "#2ecc71" : l < 7 ? "#ff4d2e" : "#a55eea";
      ctx.fillRect(498 + l * 12, 318, 9, 18);
    }
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
