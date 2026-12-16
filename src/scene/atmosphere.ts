import { treeLayout, treeScale } from "./layout";
import { LAYER } from "./layers";
import * as THREE from "three";
import { modelGeo, litMat } from "./models";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Dataset, Grandstand, Section } from "../types";
import { toThree } from "../data";
import { pointInPoly, roofZ, type Occluders, castRay } from "../visibility";
import { seatPosition, sectionFrame } from "../seats";
import type { TrackMeshes } from "./world";
import { hash01, ni, PALETTE } from "./style";
import { computeTimeline, applyTimeline } from "../timeline";

export type LightMode = "day" | "sun" | "night";

export interface SunCheck {
  shadedByRoof: boolean;
  sunInEyes: boolean;
  label: string;
}

export interface AtmosphereRig {
  group: THREE.Group;
  setMode(mode: LightMode): void;
  setTime(t: number): void;
  mode: LightMode;
  timeState?: import("../timeline").TimelineState;
  sunDirENU: [number, number, number]; // 指向太阳的单位向量（ENU：东、北、上）
}

/** 各场馆正赛发车时刻的太阳高度角与方位角（亚斯码头 2026-12-06 17:00 UTC+4 正赛发车，与 sessions.ts 一致）。 */
export function venueRaceSun(venueId: string | undefined): { azDeg: number; altDeg: number; timeLabel: string } {
  if (venueId === "ymc") return { azDeg: 242, altDeg: 6, timeLabel: "17:00 正赛发车" };
  return { azDeg: 228, altDeg: 46, timeLabel: "15:00 正赛时段" };
}

export function sunVectorENU(azDeg: number, altDeg: number): [number, number, number] {
  const az = (azDeg * Math.PI) / 180;
  const alt = (altDeg * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt)];
}

export type SunState = "night" | "shade" | "glare" | "sun";
export interface SunSpec { azDeg: number; altDeg: number; timeLabel: string }

/** 给定太阳方位与高度，判断座位是否被顶棚/看台/建筑遮住。 */
function seatShaded(
  occ: Occluders, stand: Grandstand, sec: Section, row: number, seat: number, sv: [number, number, number],
): boolean {
  const eye = seatPosition(stand, sec, row, seat).eye;
  const farSun: [number, number, number] = [eye[0] + sv[0] * 800, eye[1] + sv[1] * 800, eye[2] + sv[2] * 800];
  // 永久看台的背面是封闭的（实拍：砂岩色背墙，张拉膜顶棚向后一直落到地面锚墩），太阳在看台背后时照不到座席。
  // 两座临时看台背面是敞开的钢架，没有这条规则。
  if (stand.roof?.exists && stand.structure !== "temporary") {
    const back = sectionFrame(stand, sec).back;
    const h = Math.hypot(sv[0], sv[1]) || 1;
    if ((sv[0] * back[0] + sv[1] * back[1]) / h > 0.3) return true;
  }
  if (stand.roof?.exists && stand.roof.footprint?.length >= 3 && sv[2] > 0.02) {
    const rz = roofZ(stand) - 0.4;
    if (rz > eye[2]) {
      const t = (rz - eye[2]) / (farSun[2] - eye[2]);
      const rx = eye[0] + (farSun[0] - eye[0]) * t;
      const ry = eye[1] + (farSun[1] - eye[1]) * t;
      if (pointInPoly(rx, ry, stand.roof.footprint)) return true;
    }
  }
  return castRay(occ, eye, farSun, { stand, sec, row, seat }, false).state === 0;
}

/** 某一时刻的日照状态：日落后 / 遮荫 / 正面迎光 / 日晒。altDeg 低于 -0.83° 视为日落后。 */
export function seatSunState(
  _ds: Dataset, occ: Occluders, stand: Grandstand, sec: Section, row: number, seat: number,
  faceDirENU: [number, number], azDeg: number, altDeg: number,
): SunState {
  if (altDeg <= -0.83) return "night";
  const sv = sunVectorENU(azDeg, Math.max(altDeg, 0.3));
  if (seatShaded(occ, stand, sec, row, seat, sv)) return "shade";
  const horizLen = Math.hypot(sv[0], sv[1]) || 1;
  const cosFace = (sv[0] / horizLen) * faceDirENU[0] + (sv[1] / horizLen) * faceDirENU[1];
  return cosFace > 0.55 && altDeg < 38 ? "glare" : "sun";
}

/** 检测所选座位在正赛时段是否被顶棚/看台结构遮荫，以及是否正面迎光晃眼。sun 不给时用场馆的典型时刻。 */
export function evaluateSeatSun(
  ds: Dataset, occ: Occluders, stand: Grandstand, sec: Section, row: number, seat: number,
  faceDirENU: [number, number], sun?: SunSpec,
): SunCheck {
  const { azDeg, altDeg, timeLabel } = sun ?? venueRaceSun(ds.venue?.id);
  const sv = sunVectorENU(azDeg, Math.max(altDeg, 0.3));
  const shaded = seatShaded(occ, stand, sec, row, seat, sv);
  const horizLen = Math.hypot(sv[0], sv[1]) || 1;
  const cosFace = (sv[0] / horizLen) * faceDirENU[0] + (sv[1] / horizLen) * faceDirENU[1];
  const sunInEyes = !shaded && cosFace > 0.55 && altDeg < 38;
  if (shaded) return { shadedByRoof: true, sunInEyes: false, label: `顶棚/建筑遮荫（${timeLabel}）` };
  if (sunInEyes) return { shadedByRoof: false, sunInEyes: true, label: `迎光偏晒（${timeLabel}）` };
  if (cosFace < -0.25) return { shadedByRoof: false, sunInEyes: false, label: `背阳顺光（${timeLabel}）` };
  return { shadedByRoof: false, sunInEyes: false, label: `侧晒（${timeLabel}）` };
}
/** 构造发车格标线、五红灯起跑龙门架、赛道距离牌、照明灯塔、绿植树木与码头游艇。 */
export function buildCircuitAtmosphere(
  ds: Dataset,
  track: TrackMeshes,
  meshZ: (x: number, y: number) => number,
  skyMesh: THREE.Mesh,
  hemiLight: THREE.HemisphereLight,
  sunLight: THREE.DirectionalLight,
  sceneFog: THREE.Fog,
  scene: THREE.Scene,
): AtmosphereRig {
  const grp = new THREE.Group();
  grp.name = "atmosphere";
  const tr = ds.track;
  const n = tr.centerline.length;

  // 1. 起终点五红灯龙门架 + 20 个发车格白框
  const sf = tr.start_finish?.s_m ?? 0;
  let k0 = 0, best = Infinity;
  tr.s_m.forEach((s, i) => { if (Math.abs(s - sf) < best) { best = Math.abs(s - sf); k0 = i; } });
  const f0 = track.frames[k0];
  const wl0 = tr.width_left_m[k0], wr0 = tr.width_right_m[k0];
  const span = wl0 + wr0 + 3.2;

  const gantryGrp = new THREE.Group(); gantryGrp.name = "startGantry";
  const legL = f0.p.clone().addScaledVector(f0.left, wl0 + 1.6);
  const legR = f0.p.clone().addScaledVector(f0.left, -(wr0 + 1.6));
  const gantryH = 7.8;
  const clearH = 6.2; // 赛道上方 6.2 m 完全镂空净空，零遮挡
  const steelGeos: THREE.BufferGeometry[] = [];
  const fasciaGeos: THREE.BufferGeometry[] = [];
  const accentGeos: THREE.BufferGeometry[] = [];
  const footGeos: THREE.BufferGeometry[] = [];
  const midCenter = legL.clone().lerp(legR, 0.5);
  const acrossDir = new THREE.Vector3().subVectors(legR, legL).normalize();
  const trackDir = f0.t.clone().normalize();
  const upDir = new THREE.Vector3(0, 1, 0);
  const beamQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), acrossDir);
  const pushStrut = (arr: THREE.BufferGeometry[], a: THREE.Vector3, b: THREE.Vector3, rad: number) => {
    const v = new THREE.Vector3().subVectors(b, a);
    const len = v.length();
    if (len < 0.02) return;
    const cyl = new THREE.CylinderGeometry(rad, rad, len, 6);
    const q = new THREE.Quaternion().setFromUnitVectors(upDir, v.clone().divideScalar(len));
    cyl.applyMatrix4(new THREE.Matrix4().compose(a.clone().lerp(b, 0.5), q, new THREE.Vector3(1, 1, 1)));
    arr.push(ni(cyl));
  };
  // 两侧镂空四肢钢桁架立塔（完全位于赛道边缘之外）
  const tw = 0.52, td = 0.52;
  for (const lp of [legL, legR]) {
    const baseY = lp.y - 0.35;
    const topY = lp.y + gantryH;
    const pad = new THREE.BoxGeometry(1.65, 0.75, 1.65);
    pad.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(lp.x, lp.y + 0.05, lp.z), beamQ, new THREE.Vector3(1, 1, 1)));
    footGeos.push(ni(pad));
    const corners: [number, number][] = [[-tw, -td], [tw, -td], [tw, td], [-tw, td]];
    for (const [cx, cz] of corners) {
      const p0 = lp.clone().addScaledVector(acrossDir, cx).addScaledVector(trackDir, cz); p0.y = baseY;
      const p1 = p0.clone(); p1.y = topY;
      pushStrut(steelGeos, p0, p1, 0.09);
    }
    const levels = 5;
    for (let lv = 0; lv <= levels; lv++) {
      const y = baseY + 0.55 + (lv / levels) * (topY - baseY - 0.65);
      const ring = corners.map(([cx, cz]) => {
        const p = lp.clone().addScaledVector(acrossDir, cx).addScaledVector(trackDir, cz); p.y = y; return p;
      });
      for (let i = 0; i < 4; i++) pushStrut(steelGeos, ring[i], ring[(i + 1) % 4], 0.055);
      if (lv < levels) {
        const y2 = baseY + 0.55 + ((lv + 1) / levels) * (topY - baseY - 0.65);
        const r2 = corners.map(([cx, cz]) => {
          const p = lp.clone().addScaledVector(acrossDir, cx).addScaledVector(trackDir, cz); p.y = y2; return p;
        });
        for (let i = 0; i < 4; i++) pushStrut(steelGeos, ring[i], r2[(i + 1) % 4], 0.045);
      }
    }
  }
  // 顶部镂空空间钢桁架横梁（4 根主弦杆 + 腹杆 + 简洁珍珠白与亚斯蓝眉板，无任何商标文字）
  const trussSpan = span + 1.0;
  const yBot = midCenter.y + clearH, yTop = midCenter.y + gantryH;
  const bd = 0.52;
  for (const [yy, zz] of [[yBot, -bd], [yBot, bd], [yTop, -bd], [yTop, bd]] as [number, number][]) {
    const a = midCenter.clone().addScaledVector(acrossDir, -trussSpan * 0.5).addScaledVector(trackDir, zz); a.y = yy;
    const b = midCenter.clone().addScaledVector(acrossDir, trussSpan * 0.5).addScaledVector(trackDir, zz); b.y = yy;
    pushStrut(steelGeos, a, b, 0.085);
  }
  const bays = 10;
  for (let i = 0; i <= bays; i++) {
    const s0 = -trussSpan * 0.5 + (i / bays) * trussSpan;
    const pBL = midCenter.clone().addScaledVector(acrossDir, s0).addScaledVector(trackDir, -bd); pBL.y = yBot;
    const pBR = midCenter.clone().addScaledVector(acrossDir, s0).addScaledVector(trackDir, bd); pBR.y = yBot;
    const pTL = midCenter.clone().addScaledVector(acrossDir, s0).addScaledVector(trackDir, -bd); pTL.y = yTop;
    const pTR = midCenter.clone().addScaledVector(acrossDir, s0).addScaledVector(trackDir, bd); pTR.y = yTop;
    pushStrut(steelGeos, pBL, pTL, 0.055); pushStrut(steelGeos, pBR, pTR, 0.055);
    pushStrut(steelGeos, pBL, pBR, 0.055); pushStrut(steelGeos, pTL, pTR, 0.055);
    if (i < bays) {
      const s1 = -trussSpan * 0.5 + ((i + 1) / bays) * trussSpan;
      const nTL = midCenter.clone().addScaledVector(acrossDir, s1).addScaledVector(trackDir, -bd); nTL.y = yTop;
      const nTR = midCenter.clone().addScaledVector(acrossDir, s1).addScaledVector(trackDir, bd); nTR.y = yTop;
      const nBL = midCenter.clone().addScaledVector(acrossDir, s1).addScaledVector(trackDir, -bd); nBL.y = yBot;
      const nBR = midCenter.clone().addScaledVector(acrossDir, s1).addScaledVector(trackDir, bd); nBR.y = yBot;
      pushStrut(steelGeos, i % 2 ? pTL : pBL, i % 2 ? nBL : nTL, 0.048);
      pushStrut(steelGeos, i % 2 ? pTR : pBR, i % 2 ? nBR : nTR, 0.048);
    }
  }
  // 前后纤薄珍珠白眉条 + 亚斯蓝细饰线（现代赛事建筑质感）
  for (const sgn of [-1, 1]) {
    const fc = midCenter.clone().addScaledVector(trackDir, sgn * (bd + 0.14)); fc.y = yTop - 0.34;
    const fBox = new THREE.BoxGeometry(trussSpan - 0.6, 0.58, 0.09);
    fBox.applyMatrix4(new THREE.Matrix4().compose(fc, beamQ, new THREE.Vector3(1, 1, 1)));
    fasciaGeos.push(ni(fBox));
    const ac = midCenter.clone().addScaledVector(trackDir, sgn * (bd + 0.19)); ac.y = yTop - 0.62;
    const aBox = new THREE.BoxGeometry(trussSpan - 0.8, 0.11, 0.05);
    aBox.applyMatrix4(new THREE.Matrix4().compose(ac, beamQ, new THREE.Vector3(1, 1, 1)));
    accentGeos.push(ni(aBox));
  }
  // 5 组起跑灯盒
  const podGeos: THREE.BufferGeometry[] = [];
  const lightDots: THREE.BufferGeometry[] = [];
  for (let p = -2; p <= 2; p++) {
    const pc = midCenter.clone().addScaledVector(acrossDir, p * 1.2).add(new THREE.Vector3(0, clearH - 0.56, 0));
    const pod = new THREE.BoxGeometry(0.55, 1.05, 0.32);
    pod.applyMatrix4(new THREE.Matrix4().compose(pc, beamQ, new THREE.Vector3(1, 1, 1)));
    podGeos.push(ni(pod));
    for (const dy of [-0.22, 0.22]) {
      const dot = new THREE.SphereGeometry(0.13, 8, 6);
      const dc = pc.clone().add(new THREE.Vector3(0, dy, 0)).addScaledVector(f0.t, -0.2);
      dot.translate(dc.x, dc.y, dc.z);
      lightDots.push(ni(dot));
    }
  }
  const trussMesh = new THREE.Mesh(mergeGeometries(steelGeos), new THREE.MeshStandardMaterial({ color: 0xdbe3ec, roughness: 0.38, metalness: 0.42 }));
  trussMesh.castShadow = true;
  gantryGrp.add(trussMesh);
  gantryGrp.add(new THREE.Mesh(mergeGeometries(fasciaGeos), new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.45, metalness: 0.1 })));
  gantryGrp.add(new THREE.Mesh(mergeGeometries(accentGeos), new THREE.MeshBasicMaterial({ color: 0x28b6d9 })));
  gantryGrp.add(new THREE.Mesh(mergeGeometries(footGeos), new THREE.MeshStandardMaterial({ color: 0xb7c1cc, roughness: 0.85 })));
  gantryGrp.add(new THREE.Mesh(mergeGeometries(podGeos), new THREE.MeshLambertMaterial({ color: 0x151920 })));
  const startLightsMat = new THREE.MeshBasicMaterial({ color: 0xff2a1a });
  gantryGrp.add(new THREE.Mesh(mergeGeometries(lightDots), startLightsMat));
  grp.add(gantryGrp);

  // 20 个交错发车格标线（沿起跑线向后每隔 8 m 一格，左右两列交错）
  const gridPos: number[] = [];
  for (let gIdx = 0; gIdx < 20; gIdx++) {
    const backDist = 10 + gIdx * 8; // 每约 8 m 一辆车位
    const idx = (((k0 - Math.round(backDist / 5)) % n) + n) % n;
    const fg = track.frames[idx];
    const lat = (gIdx % 2 === 0 ? 1 : -1) * Math.min(3.1, (tr.width_left_m[idx] + tr.width_right_m[idx]) * 0.22);
    const center = fg.p.clone().addScaledVector(fg.left, lat).add(new THREE.Vector3(0, 0.08, 0));
    const hw = 1.35, hl = 2.4, lw = 0.16;
    // 前横线 + 左右短纵线（U 形发车格）
    const pFL = center.clone().addScaledVector(fg.t, hl).addScaledVector(fg.left, hw);
    const pFR = center.clone().addScaledVector(fg.t, hl).addScaledVector(fg.left, -hw);
    const pFLb = pFL.clone().addScaledVector(fg.t, -lw);
    const pFRb = pFR.clone().addScaledVector(fg.t, -lw);
    for (const v of [pFL, pFR, pFLb, pFR, pFRb, pFLb]) gridPos.push(v.x, v.y, v.z);
    for (const sgn of [1, -1]) {
      const a0 = center.clone().addScaledVector(fg.t, hl).addScaledVector(fg.left, sgn * hw);
      const a1 = a0.clone().addScaledVector(fg.left, -sgn * lw);
      const b0 = a0.clone().addScaledVector(fg.t, -1.8);
      const b1 = a1.clone().addScaledVector(fg.t, -1.8);
      for (const v of [a0, a1, b0, a1, b1, b0]) gridPos.push(v.x, v.y, v.z);
    }
  }
  if (gridPos.length) {
    const gg = new THREE.BufferGeometry();
    gg.setAttribute("position", new THREE.Float32BufferAttribute(gridPos, 3));
    const gm = new THREE.Mesh(gg, new THREE.MeshBasicMaterial({ color: 0xf4f0e6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -7, polygonOffsetUnits: -7 }));
    gm.renderOrder = 7;
    grp.add(gm);
  }

  // 2. 夜赛环赛道球场灯带光晕（仅在夜赛模式下显示，无任何裸露高杆立柱干扰视野）
  const haloPos: number[] = [];
  const haloCol: number[] = [];
  for (let i = 0; i < n; i++) {
    const fA = track.frames[i], fB = track.frames[(i + 1) % n];
    // 极克制的冷白球场散射微晕（告别浑浊大黄带，主照明由赛道与亚斯蓝聚光光池 Shader 精准承担）
    const wLA = tr.width_left_m[i] + 10, wRA = tr.width_right_m[i] + 10;
    const wLB = tr.width_left_m[(i + 1) % n] + 10, wRB = tr.width_right_m[(i + 1) % n] + 10;
    // S-08：光晕贴在赛道/缓冲区之上 2 cm（旧版为地形 +0.56 m）；外缘只随地形，不再被赛道中心高度托起
    const liftY = (x: number, z: number, baseY: number) => Math.max(baseY + 0.02, meshZ(x, -z) + LAYER.track + 0.02);
    const cA = fA.p.clone(); cA.y = liftY(cA.x, cA.z, fA.p.y);
    const cB = fB.p.clone(); cB.y = liftY(cB.x, cB.z, fB.p.y);
    const lA = fA.p.clone().addScaledVector(fA.left, wLA); lA.y = liftY(lA.x, lA.z, -Infinity);
    const rA = fA.p.clone().addScaledVector(fA.left, -wRA); rA.y = liftY(rA.x, rA.z, -Infinity);
    const lB = fB.p.clone().addScaledVector(fB.left, wLB); lB.y = liftY(lB.x, lB.z, -Infinity);
    const rB = fB.p.clone().addScaledVector(fB.left, -wRB); rB.y = liftY(rB.x, rB.z, -Infinity);
    const pushTri = (v0: THREE.Vector3, i0: number, v1: THREE.Vector3, i1: number, v2: THREE.Vector3, i2: number) => {
      for (const [v, w] of [[v0, i0], [v1, i1], [v2, i2]] as [THREE.Vector3, number][]) {
        haloPos.push(v.x, v.y, v.z);
        haloCol.push(0.72 * w, 0.86 * w, 1.0 * w);
      }
    };
    pushTri(cA, 0.09, lA, 0, cB, 0.09);
    pushTri(lA, 0, lB, 0, cB, 0.09);
    pushTri(cA, 0.09, cB, 0.09, rA, 0);
    pushTri(cB, 0.09, rB, 0, rA, 0);
  }
  const haloGeo = new THREE.BufferGeometry();
  haloGeo.setAttribute("position", new THREE.Float32BufferAttribute(haloPos, 3));
  haloGeo.setAttribute("color", new THREE.Float32BufferAttribute(haloCol, 3));
  const nightHalo = new THREE.Mesh(haloGeo, new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  }));
  nightHalo.visible = false;
  nightHalo.name = "nightHalo";
  nightHalo.renderOrder = 4;
  grp.add(nightHalo);

  // 3. 风格化低多边形绿植树群（沿林地与外围绿地散点实例化，单次 Draw Call）
  const trunk = new THREE.CylinderGeometry(0.28, 0.4, 2.2, 5);
  trunk.translate(0, 1.1, 0);
  const crown = ds.venue?.id === "ymc"
    ? new THREE.DodecahedronGeometry(2.2, 0) // 棕榈/绿洲圆冠
    : new THREE.ConeGeometry(2.3, 5.2, 6);
  crown.translate(0, ds.venue?.id === "ymc" ? 3.8 : 4.4, 0);
  // 树木布置与视野遮挡共用 layout.ts（含第二轮新增的离建筑 ≥3.5 m、离水岸 ≥3 m 净距判定）
  const treeCoords = treeLayout(ds);
  if (treeCoords.length) {
    const palmG = modelGeo("palm_lo", { ty: 0.5, s: [8, 9, 8] });
    if (palmG) {
      const palms = new THREE.InstancedMesh(palmG, litMat("palm_lo", 0.9), treeCoords.length);
      palms.castShadow = true;
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sv = new THREE.Vector3();
      treeCoords.forEach(([tx, ty, sc], idx) => {
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), hash01(idx * 19) * Math.PI * 2);
        sv.setScalar(treeScale(sc));
        m.compose(toThree(tx, ty, meshZ(tx, ty)), q, sv);
        palms.setMatrixAt(idx, m);
      });
      palms.instanceMatrix.needsUpdate = true;
      grp.add(palms);
    }
  }

  // 4. 亚斯游艇码头与上海水景白色超级游艇点缀（仅落在大型水体内部）
  const yachtCoords: [number, number, number][] = [];
  // 亚斯码头改由 landmarks.ts 依据真实 712 顶点 OSM 码头泊位精准平行停靠，不再随机散放
  for (const wPoly of ds.venue?.id === "ymc" ? [] : (ds.features?.water ?? [])) {
    if (wPoly.length < 4) continue;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [wx, wy] of wPoly) {
      if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
    }
    if ((maxX - minX) * (maxY - minY) < 12000) continue;
    for (let k = 0; k < 60 && yachtCoords.length < (ds.venue?.id === "ymc" ? 22 : 6); k++) {
      const ux = minX + 25 + hash01(k * 53 + minX) * (maxX - minX - 50);
      const uy = minY + 25 + hash01(k * 71 + minY) * (maxY - minY - 50);
      // 确保船体四周 14 m 均在水面内
      if (
        pointInPoly(ux, uy, wPoly) &&
        pointInPoly(ux + 12, uy, wPoly) && pointInPoly(ux - 12, uy, wPoly) &&
        pointInPoly(ux, uy + 12, wPoly) && pointInPoly(ux, uy - 12, wPoly)
      ) {
        if (yachtCoords.some(([ox, oy]) => Math.hypot(ox - ux, oy - uy) < 34)) continue;
        yachtCoords.push([ux, uy, hash01(k * 97) * Math.PI * 2]);
      }
    }
  }
  if (yachtCoords.length) {
    const yachtGeo = modelGeo("yacht_lo", { ty: 0.17, s: 30, ry: Math.PI / 2 }) ?? new THREE.BufferGeometry();
    const yachtMat = litMat("yacht_lo", 0.35);
    const yachts = new THREE.InstancedMesh(yachtGeo, yachtMat, yachtCoords.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sv = new THREE.Vector3();
    yachtCoords.forEach(([yx, yy, yaw], idx) => {
      const wz = meshZ(yx, yy) + 0.38;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      const sc = 0.8 + (idx % 3) * 0.25;
      sv.set(sc, sc, sc);
      m.compose(toThree(yx, yy, wz), q, sv);
      yachts.setMatrixAt(idx, m);
    });
    yachts.instanceMatrix.needsUpdate = true;
    grp.add(yachts);
    grp.userData.yachtMat = yachtMat;
  }

  // 5. 光影模式控制（晴日 / 赛时日照 / 夜赛灯光）
  const updateSkyColors = (topHex: number, midHex: number, horHex: number) => {
    const pos = skyMesh.geometry.getAttribute("position");
    const col = skyMesh.geometry.getAttribute("color") as THREE.BufferAttribute | undefined;
    if (!col) return;
    const cTop = new THREE.Color(topHex), cMid = new THREE.Color(midHex), cHor = new THREE.Color(horHex), c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const t = Math.max(0, pos.getY(i) / 30000);
      if (t < 0.22) c.copy(cHor).lerp(cMid, t / 0.22);
      else c.copy(cMid).lerp(cTop, Math.pow((t - 0.22) / 0.78, 0.7));
      col.setXYZ(i, c.r, c.g, c.b);
    }
    col.needsUpdate = true;
  };

  // 天空太阳圆盘（在赛时日照模式下直观标示太阳方位）
  const sunDisc = new THREE.Mesh(
    new THREE.SphereGeometry(420, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0xffe49e, fog: false }),
  );
  sunDisc.visible = false;
  sunDisc.name = "sunDisc";
  grp.add(sunDisc);

  const raceSun = venueRaceSun(ds.venue?.id);
  const rig: AtmosphereRig = {
    group: grp,
    mode: "day",
    sunDirENU: sunVectorENU(raceSun.azDeg, raceSun.altDeg),
    setTime(t: number) {
      const st = computeTimeline(t);
      applyTimeline(st, scene, skyMesh, hemiLight, sunLight, sceneFog);
      rig.mode = t > 0.45 ? "night" : t > 0.1 ? "sun" : "day";
      rig.timeState = st;
      const yachtMat = grp.userData.yachtMat as THREE.MeshLambertMaterial | undefined;
      if (yachtMat) yachtMat.emissive.setHex(st.yachtEmissive);
      const hot = grp.userData.hotelLedMat as THREE.MeshBasicMaterial | undefined;
      if (hot) hot.color.setHex(st.hotelLed || 0x1a2430);
      grp.userData.hotelLed = st.hotelLed;
    },
    setMode(mode: LightMode) {
      rig.mode = mode;
      const yachtMat = grp.userData.yachtMat as THREE.MeshLambertMaterial | undefined;
      const waterMesh = scene.getObjectByName("water") as THREE.Mesh | undefined;
      const roadMesh = scene.getObjectByName("roads") as THREE.Mesh | undefined;
      const landmarkMesh = scene.getObjectByName("landmarks") as THREE.Mesh | undefined;
      const buildingMesh = scene.getObjectByName("buildings") as THREE.Mesh | undefined;
      const waterMat = waterMesh?.material as THREE.MeshBasicMaterial | undefined;
      const roadMat = roadMesh?.material as THREE.MeshBasicMaterial | undefined;
      const landmarkMat = landmarkMesh?.material as THREE.MeshLambertMaterial | undefined;
      const buildingMat = buildingMesh?.material as THREE.MeshLambertMaterial | undefined;
      if (mode === "day") {
        updateSkyColors(PALETTE.skyTop, 0xd8e2e6, PALETTE.skyHorizon);
        scene.background = new THREE.Color(PALETTE.paper);
        sceneFog.color.setHex(PALETTE.skyHorizon);
        hemiLight.color.setHex(0xffffff);
        hemiLight.groundColor.setHex(0xb3ab95);
        hemiLight.intensity = 1.6;
        sunLight.color.setHex(0xfff4e0);
        sunLight.intensity = 1.9;
        sunLight.position.set(-0.5, 1.0, 0.35);
        sunDisc.visible = false;
        nightHalo.visible = false;
        if (waterMat) waterMat.color.setHex(PALETTE.water);
        if (roadMat) roadMat.color.setHex(0xe4ddcc);
        if (yachtMat) yachtMat.emissive.setHex(0x000000);
        if (landmarkMat) landmarkMat.emissive.setHex(0x000000);
        if (buildingMat) buildingMat.emissive.setHex(0x000000);
      } else if (mode === "sun") {
        const sv = rig.sunDirENU;
        const lowSun = raceSun.altDeg < 22;
        updateSkyColors(lowSun ? 0x4f78a4 : 0x9ec0d6, lowSun ? 0xd99b6c : 0xe8dec8, lowSun ? 0xf5ae67 : 0xf5ead6);
        scene.background = new THREE.Color(lowSun ? 0xe6cbb0 : PALETTE.paper);
        sceneFog.color.setHex(lowSun ? 0xebcaa8 : 0xf2e8d5);
        hemiLight.color.setHex(lowSun ? 0xffe2bd : 0xfff8eb);
        hemiLight.groundColor.setHex(0x9f927c);
        hemiLight.intensity = lowSun ? 1.1 : 1.45;
        sunLight.color.setHex(lowSun ? 0xffb169 : 0xffe9c4);
        sunLight.intensity = lowSun ? 2.4 : 2.2;
        sunLight.position.copy(toThree(sv[0] * 100, sv[1] * 100, sv[2] * 100));
        sunDisc.position.copy(toThree(sv[0] * 14000, sv[1] * 14000, sv[2] * 14000));
        sunDisc.visible = true;
        nightHalo.visible = false;
        if (waterMat) waterMat.color.setHex(lowSun ? 0x6e9db2 : PALETTE.water);
        if (roadMat) roadMat.color.setHex(lowSun ? 0xd8c6ad : 0xe4ddcc);
        if (yachtMat) yachtMat.emissive.setHex(0x000000);
        if (landmarkMat) landmarkMat.emissive.setHex(0x000000);
        if (buildingMat) buildingMat.emissive.setHex(0x000000);
      } else {
        // 真实夜赛灯光氛围：深邃海湾与暗夜岛屿衬托环赛道聚光灯带、酒店 LED 外壳与游艇暖光
        updateSkyColors(0x070d1a, 0x13203b, 0x262645);
        scene.background = new THREE.Color(0x0c1424);
        sceneFog.color.setHex(0x121d33);
        hemiLight.color.setHex(0x5274ad);
        hemiLight.groundColor.setHex(0x151b28);
        hemiLight.intensity = 0.42;
        sunLight.color.setHex(0xffdfba);
        sunLight.intensity = 0.38;
        sunLight.position.set(0.2, 0.95, 0.25);
        sunDisc.visible = false;
        nightHalo.visible = true;
        if (waterMat) waterMat.color.setHex(0x142a42);
        if (roadMat) roadMat.color.setHex(0x2e3748);
        if (yachtMat) yachtMat.emissive.setHex(0x59462a);
        if (landmarkMat) landmarkMat.emissive.setHex(ds.venue?.id === "ymc" ? 0x165a78 : 0x4a3524);
        if (buildingMat) buildingMat.emissive.setHex(0x101622);
      }
    },
  };
  return rig;
}
