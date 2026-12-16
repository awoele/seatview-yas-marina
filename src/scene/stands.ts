import { addDetail, addFacade, addTensileGlowShader, dimIndirect } from "./realism";
import * as THREE from "three";
import { modelGeo } from "./models";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Dataset, Grandstand, RoofLeaf, Section } from "../types";
import { toThree } from "../data";
import { SEAT_HEIGHT_M, SLAB_THICKNESS_M, nearestSeat, rowSeatZ, rowSetback, seatExists, secGround, sectionFrame, sectionSeatCount, stackInfo } from "../seats";
import { roofZ, sectionDepthMax } from "../visibility";
import { interpolateSeatHeat, sectionHeatKey, type VenueHeatmap } from "../heatmap";
import { ni, PALETTE, SECTION_COLORS, colorizeByNormal, fenceTexture, orientedBox } from "./style";

export interface StandMeshes {
  stand: Grandstand;
  group: THREE.Group;
  body: THREE.Mesh; // 可点击
  seats: THREE.InstancedMesh;
  roof: THREE.Mesh | null;
  center: THREE.Vector3;
  radius: number;
  sectionColor: Map<string, number>;
  setHeatColors(heatmap: VenueHeatmap | null): void;
  /** 总览选区聚焦：高亮当前选中分区（配 3D 亮橙边框 + 顶棚智能半透），压暗同台未选分区及其他看台；传 (null, false) 恢复原色。 */
  setSectionFocus(activeSecId: string | null, dimAll: boolean): void;
}

/** 构造线段圆柱钢构件并推入集合。 */
function pushCylinder(arr: THREE.BufferGeometry[], a: THREE.Vector3, b: THREE.Vector3, rTop: number, rBot: number, segs = 8): void {
  const v = new THREE.Vector3().subVectors(b, a);
  const len = v.length();
  if (len < 0.05) return;
  const cyl = new THREE.CylinderGeometry(rTop, rBot, len, segs);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.clone().divideScalar(len));
  cyl.applyMatrix4(new THREE.Matrix4().compose(a.clone().lerp(b, 0.5), q, new THREE.Vector3(1, 1, 1)));
  arr.push(ni(cyl));
}

function sectionGeometry(st: Grandstand, sec: Section, color: number, secIdx: number, rowColors?: number[]): THREE.BufferGeometry[] {
  const temp = st.structure === "temporary";
  const f = sectionFrame(st, sec);
  const out: THREE.BufferGeometry[] = [];
  const ground = secGround(st, sec) - 0.8;
  const si = stackInfo(st, sec);
  // 极微高差防止弧形/转角相邻分区共面闪烁，同时保持台阶连贯无缝（外扩 +0.04 m 消除背面透光黑缝）
  const zBias = (secIdx % 5) * 0.012;
  const boxLen = Math.max(0.4, f.len + 0.08);
  const bottomAt = (r: number) => (si.slab ? rowSeatZ(st, sec, r) - SEAT_HEIGHT_M - SLAB_THICKNESS_M + zBias : ground);

  for (let r = 0; r < sec.rows; r++) {
    const d0 = r === 0 ? si.dStart : rowSetback(sec, r) - 0.6 * sec.row_depth_m;
    const d1 = rowSetback(sec, r) + 0.395 * sec.row_depth_m;
    const top = rowSeatZ(st, sec, r) - SEAT_HEIGHT_M + zBias;
    const base = bottomAt(r);
    const h = top - base;
    const dm = (d0 + d1) / 2, um = f.len / 2;
    const cx = f.from[0] + f.dir[0] * um + f.back[0] * dm;
    const cy = f.from[1] + f.dir[1] * um + f.back[1] * dm;
    const g = orientedBox(toThree(cx, cy, base + h / 2), f.dir, f.back, boxLen, d1 - d0, h);
    const rc = rowColors ? rowColors[r % rowColors.length] : r % 2 ? color : new THREE.Color(color).offsetHSL(0, -0.04, 0.04).getHex();
    // 实拍暖沙灰清水混凝土立面 (#c8bfb0)
    colorizeByNormal(g, rc, temp ? 0x3d4249 : 0xc8bfb0);
    out.push(g);
  }

  // 后墙：微微加宽 +0.36 m 以彻底闭合相邻分区间的竖向透光黑缝，色调取真实亚斯暖沙清水混凝土
  const dB = sectionDepthMax(sec);
  const topB = rowSeatZ(st, sec, sec.rows - 1) + 1.55 + zBias;
  const cx = f.from[0] + f.dir[0] * (f.len / 2) + f.back[0] * (dB - 0.14);
  const cy = f.from[1] + f.dir[1] * (f.len / 2) + f.back[1] * (dB - 0.14);
  const baseB = si.slab ? bottomAt(sec.rows - 1) : ground;
  const gb = orientedBox(toThree(cx, cy, (baseB + topB) / 2), f.dir, f.back, f.len + 0.38, 0.38, topB - baseB);
  colorizeByNormal(gb, temp ? 0x4a4f57 : 0xd8d0c3, temp ? 0x3d4249 : 0xd4ccbe);
  out.push(gb);
  return out;
}

function seatGeometry(): THREE.BufferGeometry {
  const glb = modelGeo("seat_lo", { ty: 0.286, s: 0.52, ry: Math.PI / 2 });
  if (glb) return glb;
  const seat = new THREE.BoxGeometry(0.44, 0.1, 0.4);
  seat.translate(0, -0.05, 0);
  const backrest = new THREE.BoxGeometry(0.44, 0.38, 0.06);
  backrest.translate(0, 0.14, 0.2);
  const leg = new THREE.BoxGeometry(0.3, SEAT_HEIGHT_M - 0.1, 0.25);
  leg.translate(0, -0.1 - (SEAT_HEIGHT_M - 0.1) / 2, 0.05);
  return mergeGeometries([seat, backrest, leg]);
}

function leafRoofGeometry(leaves: RoofLeaf[], zr: number): THREE.BufferGeometry {
  const NU = 18, NV = 8;
  const pos: number[] = [];
  const idx: number[] = [];
  for (const lf of leaves) {
    const az = (lf.azimuth_deg * Math.PI) / 180;
    const f: [number, number] = [Math.sin(az), Math.cos(az)];
    const t: [number, number] = [f[1], -f[0]];
    const L = lf.length_m, W = lf.width_m;
    const base = pos.length / 3;
    for (let a = 0; a <= NU; a++) {
      const u = a / NU;
      const half = (W / 2) * Math.pow(Math.sin(Math.PI * Math.min(1, u * 0.92 + 0.04)), 0.75) * (0.75 + 0.25 * u);
      const along = -L / 2 + u * L;
      const lift = 2.6 * u * u - 0.4;
      for (let b = 0; b <= NV; b++) {
        const v = (b / NV) * 2 - 1;
        const x = lf.center[0] + f[0] * along + t[0] * v * half;
        const y = lf.center[1] + f[1] * along + t[1] * v * half;
        const z = zr + lift - 0.9 * v * v * (half / Math.max(1, W / 2));
        const p = toThree(x, y, z);
        pos.push(p.x, p.y, p.z);
      }
    }
    for (let a = 0; a < NU; a++) {
      for (let b = 0; b < NV; b++) {
        const i0 = base + a * (NV + 1) + b, i1 = i0 + 1, i2 = i0 + NV + 1, i3 = i2 + 1;
        idx.push(i0, i2, i1, i1, i2, i3);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/* ───────────────────────── 亚斯码头张拉膜顶棚：模块布局 ───────────────────────── */

interface CanopyNode {
  p: [number, number]; // 看台前沿线上的模块分界点
  back: [number, number]; // 该点指向看台后方的单位向量
  gz: number; // 当地地面高程
}
interface CanopyChain {
  nodes: CanopyNode[];
  bayW: number; // 单个膜模块沿前沿线的宽度
}
interface CanopyLayout {
  chains: CanopyChain[];
  depth: number; // 前沿线到背面外墙的进深
  wallTop: number; // 背面外墙顶标高
}

const canopyLayoutCache = new WeakMap<Grandstand, CanopyLayout>();

/**
 * 把看台各分区串成连续骨架链，再按固定模块宽度重新等分。
 * 模块宽度取自实拍估算：背面航拍（rWHYLR3WbY5o.jpg）按人和车的尺度量得主体看台每跨约 18–22 m，
 * 码头看台侧拍（ZYR3R3npqRYh.jpg）按座席排高量得每跨约 11–12 m。没有公开图纸，属照片估算值。
 */
function canopyLayout(st: Grandstand): CanopyLayout {
  const hit = canopyLayoutCache.get(st);
  if (hit) return hit;

  interface RawSpan { p0: [number, number]; p1: [number, number]; back: [number, number]; len: number; mid: [number, number]; groundZ: number }
  const rawSpans: RawSpan[] = [];
  let maxD = 0, wallTop = -Infinity;
  for (const sec of st.sections) {
    const f = sectionFrame(st, sec);
    const dMax = sectionDepthMax(sec);
    maxD = Math.max(maxD, dMax);
    wallTop = Math.max(wallTop, rowSeatZ(st, sec, sec.rows - 1) + 1.55);
    const mid: [number, number] = [
      f.from[0] + f.dir[0] * (f.len * 0.5) + f.back[0] * (dMax * 0.5),
      f.from[1] + f.dir[1] * (f.len * 0.5) + f.back[1] * (dMax * 0.5),
    ];
    // 多层叠放的分区在平面上重合，只保留最靠前的一跨
    if (rawSpans.some((sp) => Math.hypot(sp.mid[0] - mid[0], sp.mid[1] - mid[1]) < Math.min(sp.len, f.len) * 0.65)) continue;
    rawSpans.push({
      p0: [f.from[0], f.from[1]],
      p1: [f.from[0] + f.dir[0] * f.len, f.from[1] + f.dir[1] * f.len],
      back: f.back,
      len: f.len,
      mid,
      groundZ: secGround(st, sec),
    });
  }

  // 按端点邻接关系排成有序链（兼容直线、U 形、L 形看台）
  const ordered: RawSpan[] = [];
  const used = new Array(rawSpans.length).fill(false);
  if (rawSpans.length) {
    let startIdx = 0, maxGap = -1;
    for (let i = 0; i < rawSpans.length; i++) {
      let minD = Infinity;
      for (let j = 0; j < rawSpans.length; j++) {
        if (i === j) continue;
        minD = Math.min(minD, Math.hypot(rawSpans[i].p0[0] - rawSpans[j].p1[0], rawSpans[i].p0[1] - rawSpans[j].p1[1]));
      }
      if (minD > maxGap) { maxGap = minD; startIdx = i; }
    }
    ordered.push(rawSpans[startIdx]);
    used[startIdx] = true;
    while (ordered.length < rawSpans.length) {
      const last = ordered[ordered.length - 1];
      let bestJ = -1, bestD = Infinity, flip = false;
      for (let j = 0; j < rawSpans.length; j++) {
        if (used[j]) continue;
        const d0 = Math.hypot(last.p1[0] - rawSpans[j].p0[0], last.p1[1] - rawSpans[j].p0[1]);
        const d1 = Math.hypot(last.p1[0] - rawSpans[j].p1[0], last.p1[1] - rawSpans[j].p1[1]);
        if (d0 < bestD) { bestD = d0; bestJ = j; flip = false; }
        if (d1 < bestD) { bestD = d1; bestJ = j; flip = true; }
      }
      if (bestJ < 0) break;
      used[bestJ] = true;
      const sp = rawSpans[bestJ];
      ordered.push(flip ? { ...sp, p0: sp.p1, p1: sp.p0 } : sp);
    }
  }

  // 相邻两跨端点距离 < 28 m 视为同一条连续顶棚
  const groups: RawSpan[][] = [];
  for (const sp of ordered) {
    const cur = groups[groups.length - 1];
    if (cur && Math.hypot(cur[cur.length - 1].p1[0] - sp.p0[0], cur[cur.length - 1].p1[1] - sp.p0[1]) < 28) cur.push(sp);
    else groups.push([sp]);
  }

  const target = /MARINA/i.test(st.id) ? 12 : 18;
  const chains: CanopyChain[] = [];
  for (const grp of groups) {
    // 接缝节点：相邻两跨取中点与平均后向，转角处自然闭合
    const seams: CanopyNode[] = [];
    for (let k = 0; k <= grp.length; k++) {
      if (k === 0) seams.push({ p: grp[0].p0, back: grp[0].back, gz: grp[0].groundZ });
      else if (k === grp.length) seams.push({ p: grp[k - 1].p1, back: grp[k - 1].back, gz: grp[k - 1].groundZ });
      else {
        const a = grp[k - 1], b = grp[k];
        const bx = a.back[0] + b.back[0], by = a.back[1] + b.back[1];
        const bl = Math.hypot(bx, by) || 1;
        seams.push({
          p: [(a.p1[0] + b.p0[0]) * 0.5, (a.p1[1] + b.p0[1]) * 0.5],
          back: [bx / bl, by / bl],
          gz: (a.groundZ + b.groundZ) * 0.5,
        });
      }
    }
    const cum = [0];
    for (let k = 1; k < seams.length; k++) cum.push(cum[k - 1] + Math.hypot(seams[k].p[0] - seams[k - 1].p[0], seams[k].p[1] - seams[k - 1].p[1]));
    const total = cum[cum.length - 1];
    if (total < 6) continue;
    const n = Math.max(1, Math.round(total / target));
    const nodes: CanopyNode[] = [];
    let seg = 0;
    for (let j = 0; j <= n; j++) {
      const s = (j / n) * total;
      while (seg < seams.length - 2 && cum[seg + 1] < s) seg++;
      const a = seams[seg], b = seams[seg + 1];
      const q = Math.min(1, Math.max(0, (s - cum[seg]) / Math.max(1e-6, cum[seg + 1] - cum[seg])));
      const bx = a.back[0] + (b.back[0] - a.back[0]) * q, by = a.back[1] + (b.back[1] - a.back[1]) * q;
      const bl = Math.hypot(bx, by) || 1;
      nodes.push({
        p: [a.p[0] + (b.p[0] - a.p[0]) * q, a.p[1] + (b.p[1] - a.p[1]) * q],
        back: [bx / bl, by / bl],
        gz: a.gz + (b.gz - a.gz) * q,
      });
    }
    chains.push({ nodes, bayW: total / n });
  }

  const lay: CanopyLayout = { chains, depth: Math.max(19, maxD + 2.4), wallTop };
  canopyLayoutCache.set(st, lay);
  return lay;
}

/** 哥特式尖拱轮廓：t=0 为拱顶，t=1 为拱脚，返回 0..1 的相对高度。 */
function ogiveArch(t: number): number {
  return Math.sqrt(Math.max(0, 4 - (t + 1) * (t + 1))) / Math.sqrt(3);
}

/**
 * 按实拍重建的亚斯码头张拉膜顶棚。对照照片逐项落实：
 *  - 每个模块一座锥形尖峰，峰顶带金属顶帽，峰下由藏在膜内的白色桅杆顶起（ZYR3R3npqRYh.jpg）；
 *    膜面外侧不再有任何外露高桅杆与斜拉索。
 *  - 相邻模块之间是一条深色谷索，膜面沿谷索一路向背面俯冲，落到地面混凝土锚墩上，
 *    背面因此形成一排连续的落地尖拱（rWHYLR3WbY5o.jpg、JSRtBfgqX7gL.jpg）。
 *  - 檐口是一根通长白色钢梁，由桅杆处伸出的 V 形斜撑托住，灯具挂在檐梁下（ZYR3R3npqRYh.jpg、BFoBiuq5ctuP.jpg）。
 * 峰高与落地距离没有公开图纸，按照片比例估算；data 中的 roof.height_m 作为峰顶标高使用。
 */
function buildRealYasCanopy(st: Grandstand, zr: number): THREE.Mesh {
  const lay = canopyLayout(st);
  const D = lay.depth;
  const OVERHANG = 3.0;
  const NU = 12, NF = 10, NR = 8, NV = NF + NR;

  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const steelGeos: THREE.BufferGeometry[] = [];
  const cableGeos: THREE.BufferGeometry[] = [];
  const capGeos: THREE.BufferGeometry[] = [];
  const fixtureBodyGeos: THREE.BufferGeometry[] = [];
  const lightGeos: THREE.BufferGeometry[] = [];
  const plinthGeos: THREE.BufferGeometry[] = [];
  const up = (p: THREE.Vector3, dy: number) => new THREE.Vector3(p.x, p.y + dy, p.z);

  for (const ch of lay.chains) {
    const peakH = Math.min(8.5, Math.max(4.5, ch.bayW * 0.42));
    const zEave = Math.max(zr - peakH, lay.wallTop + 1.6);
    const zPeak = zEave + peakH;
    const frontLen = D - 1 + OVERHANG;
    const coneReach = Math.min(frontLen, ch.bayW * 1.05);
    const apexOut = ch.bayW * 0.28;
    const anchorOut = ch.bayW * 0.6;
    let prevHub: THREE.Vector3 | null = null;

    for (let b = 0; b + 1 < ch.nodes.length; b++) {
      const A = ch.nodes[b], B = ch.nodes[b + 1];
      const fA: [number, number] = [A.p[0] - A.back[0] * OVERHANG, A.p[1] - A.back[1] * OVERHANG];
      const fB: [number, number] = [B.p[0] - B.back[0] * OVERHANG, B.p[1] - B.back[1] * OVERHANG];
      const kA: [number, number] = [A.p[0] + A.back[0] * (D - 1), A.p[1] + A.back[1] * (D - 1)];
      const kB: [number, number] = [B.p[0] + B.back[0] * (D - 1), B.p[1] + B.back[1] * (D - 1)];
      const bayLen = Math.hypot(B.p[0] - A.p[0], B.p[1] - A.p[1]) || 1;
      const bayDir: [number, number] = [(B.p[0] - A.p[0]) / bayLen, (B.p[1] - A.p[1]) / bayLen];
      const base = pos.length / 3;
      const grid: THREE.Vector3[][] = [];

      for (let iu = 0; iu <= NU; iu++) {
        const u = iu / NU;
        const t = Math.abs(u * 2 - 1); // 0 = 模块中线，1 = 谷索
        const fx = fA[0] + (fB[0] - fA[0]) * u, fy = fA[1] + (fB[1] - fA[1]) * u;
        const kx = kA[0] + (kB[0] - kA[0]) * u, ky = kA[1] + (kB[1] - kA[1]) * u;
        let bx = A.back[0] + (B.back[0] - A.back[0]) * u, by = A.back[1] + (B.back[1] - A.back[1]) * u;
        const bl = Math.hypot(bx, by) || 1;
        bx /= bl; by /= bl;
        const gz = A.gz + (B.gz - A.gz) * u;
        const shade = 0.8 + 0.2 * (1 - Math.pow(t, 4)); // 谷索附近略暗，突出双曲折面
        const colPts: THREE.Vector3[] = [];

        // 前坡：檐口 → 峰顶所在的后排线。锥面只向前伸出约一个模块宽度，再往前是平缓的檐口前沿
        //（ZYR3R3npqRYh.jpg 里锥体近似等宽等深，檐梁之外另有一段较平的前挑膜）
        for (let iv = 0; iv <= NF; iv++) {
          const w = iv / NF;
          const r = Math.hypot(t, ((1 - w) * frontLen) / coneReach);
          const z = zEave + 0.6 * w + peakH * Math.pow(Math.max(0, 1 - r), 1.75);
          colPts.push(toThree(fx + (kx - fx) * w, fy + (ky - fy) * w, z));
        }
        // 后坡：从峰线俯冲到背面尖拱边缘，谷索处一直落到地面锚墩
        const zTop = zEave + 0.6 + peakH * Math.pow(1 - t, 1.75);
        const zAnchor = gz + 1.4;
        const zApex = gz + 0.56 * (zPeak - gz);
        const zEdge = zAnchor + (zApex - zAnchor) * ogiveArch(t);
        const dOut = apexOut + (anchorOut - apexOut) * Math.pow(t, 1.3);
        const e = 1.2 + 0.5 * (1 - t);
        for (let ir = 1; ir <= NR; ir++) {
          const x = ir / NR;
          const z = zTop + (zEdge - zTop) * (1 - Math.pow(1 - x, e));
          colPts.push(toThree(kx + bx * x * dOut, ky + by * x * dOut, z));
        }
        for (const p of colPts) {
          pos.push(p.x, p.y, p.z);
          col.push(shade, shade, shade);
        }
        grid.push(colPts);
      }

      // 统一绕序，让膜的上表面始终是正面
      const n0 = new THREE.Vector3().subVectors(grid[1][0], grid[0][0]).cross(new THREE.Vector3().subVectors(grid[0][1], grid[0][0]));
      const topIsFront = n0.y > 0;
      for (let iu = 0; iu < NU; iu++) {
        for (let iv = 0; iv < NV; iv++) {
          const i0 = base + iu * (NV + 1) + iv, i1 = i0 + 1, i2 = i0 + NV + 1, i3 = i2 + 1;
          if (topIsFront) idx.push(i0, i2, i1, i1, i2, i3);
          else idx.push(i0, i1, i2, i1, i3, i2);
        }
      }

      const mid = NU / 2;
      const peak = grid[mid][NF];
      const kcx = (kA[0] + kB[0]) * 0.5, kcy = (kA[1] + kB[1]) * 0.5;
      const eaveL = grid[0][0], eaveR = grid[NU][0];

      // 峰下内藏白色桅杆 + 峰顶金属顶帽与细避雷针
      pushCylinder(steelGeos, toThree(kcx, kcy, lay.wallTop - 1.5), up(peak, -0.25), 0.2, 0.3, 10);
      const capGeo = new THREE.CylinderGeometry(0.14, 0.55, 0.9, 12);
      capGeo.translate(peak.x, peak.y + 0.25, peak.z);
      capGeos.push(ni(capGeo));
      pushCylinder(capGeos, up(peak, 0.65), up(peak, 2.2), 0.025, 0.05, 6);

      // 檐口通长钢梁 + 自桅杆伸向两侧檐口端点的 V 形斜撑 + 桅杆之间的纵向联系梁
      const hub = toThree(kcx, kcy, zEave - 1.2);
      pushCylinder(steelGeos, eaveL, eaveR, 0.17, 0.17, 8);
      pushCylinder(steelGeos, hub, up(eaveL, -0.2), 0.16, 0.24, 8);
      pushCylinder(steelGeos, hub, up(eaveR, -0.2), 0.16, 0.24, 8);
      if (prevHub) pushCylinder(steelGeos, prevHub, hub, 0.14, 0.14, 8);
      prevHub = hub;

      // 深色谷索（从檐口端点翻过屋面一直落到地面锚墩）与背面尖拱边索
      for (const c of b === 0 ? [0, NU] : [NU]) {
        for (let iv = 0; iv < NV; iv++) pushCylinder(cableGeos, up(grid[c][iv], 0.04), up(grid[c][iv + 1], 0.04), 0.055, 0.055, 5);
      }
      for (let iu = 0; iu < NU; iu++) pushCylinder(steelGeos, grid[iu][NV], grid[iu + 1][NV], 0.07, 0.07, 5);

      // 檐梁下吊挂的投光灯
      const nFix = Math.max(2, Math.round(bayLen / 5.5));
      const mbx = A.back[0] + B.back[0], mby = A.back[1] + B.back[1];
      const mbl = Math.hypot(mbx, mby) || 1;
      const bayBack: [number, number] = [mbx / mbl, mby / mbl];
      for (let k = 0; k < nFix; k++) {
        const uu = (k + 0.5) / nFix;
        const lx = fA[0] + (fB[0] - fA[0]) * uu + bayBack[0] * 0.7;
        const ly = fA[1] + (fB[1] - fA[1]) * uu + bayBack[1] * 0.7;
        fixtureBodyGeos.push(ni(orientedBox(toThree(lx, ly, zEave - 0.42), bayDir, bayBack, 0.62, 0.38, 0.24)));
        lightGeos.push(ni(orientedBox(toThree(lx, ly, zEave - 0.58), bayDir, bayBack, 0.54, 0.3, 0.08)));
      }

      // 谷索落地处的混凝土锚墩
      for (const nd of b === 0 ? [A, B] : [B]) {
        const ax = nd.p[0] + nd.back[0] * (D - 1 + anchorOut), ay = nd.p[1] + nd.back[1] * (D - 1 + anchorOut);
        plinthGeos.push(ni(orientedBox(toThree(ax, ay, nd.gz + 0.15), [nd.back[1], -nd.back[0]], nd.back, 2.4, 2.4, 2.7)));
      }
    }
  }

  const memGeo = new THREE.BufferGeometry();
  memGeo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  memGeo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  memGeo.setIndex(idx);
  memGeo.computeVertexNormals();
  const roofMat = new THREE.MeshStandardMaterial({
    color: 0xfbfaf5,
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.0,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
  });
  addTensileGlowShader(roofMat);
  const roofMesh = new THREE.Mesh(memGeo, roofMat);
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = false;
  roofMesh.name = `tensileRoof_${st.id}`;

  const addPart = (geos: THREE.BufferGeometry[], mat: THREE.Material, name?: string, shadow = false): THREE.Mesh | null => {
    if (!geos.length) return null;
    const m = new THREE.Mesh(mergeGeometries(geos), mat);
    if (name) m.name = name;
    m.castShadow = shadow;
    roofMesh.add(m);
    return m;
  };
  addPart(steelGeos, new THREE.MeshStandardMaterial({ color: 0xf1f3f5, roughness: 0.4, metalness: 0.25 }), "standCanopySteel", true);
  addPart(cableGeos, new THREE.MeshStandardMaterial({ color: 0x9aa2aa, roughness: 0.5, metalness: 0.4 }));
  addPart(capGeos, new THREE.MeshStandardMaterial({ color: 0xb4bcc5, roughness: 0.35, metalness: 0.7 }));
  addPart(fixtureBodyGeos, new THREE.MeshStandardMaterial({ color: 0x6a737e, roughness: 0.48, metalness: 0.55 }));
  addPart(plinthGeos, new THREE.MeshStandardMaterial({ color: 0xcfc3ab, roughness: 0.85, metalness: 0.02 }), undefined, true);
  const lm = addPart(lightGeos, new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 1.88, 1.62) }), "standNightLight");
  if (lm) lm.visible = false;

  return roofMesh;
}

/**
 * 临时看台的顶棚：一排互相分开的白色单坡布面板，向赛道一侧下斜，前排立柱落地。
 * 依据：西直道看台 2023 年现场视频（白色布顶、向赛道下斜、前排有立柱）；北直道看台 Koobit 航拍（一排分段的白色顶棚板）。
 * 模块宽度、檐口高度没有公开资料，为估算值。
 */
function buildPanelRoof(st: Grandstand, zr: number): THREE.Mesh {
  const secs = st.sections;
  let maxD = 0, gz = Infinity;
  for (const sec of secs) {
    maxD = Math.max(maxD, sectionDepthMax(sec));
    gz = Math.min(gz, secGround(st, sec));
  }
  const fA = sectionFrame(st, secs[0]), fB = sectionFrame(st, secs[secs.length - 1]);
  // 整座看台的两端：取所有分区前沿端点在首个分区方向上的最小 / 最大投影
  const dir = fA.dir, back = fA.back;
  let uMin = Infinity, uMax = -Infinity;
  for (const f of [fA, fB]) {
    for (const p of [f.from, [f.from[0] + f.dir[0] * f.len, f.from[1] + f.dir[1] * f.len] as [number, number]]) {
      const u = (p[0] - fA.from[0]) * dir[0] + (p[1] - fA.from[1]) * dir[1];
      uMin = Math.min(uMin, u); uMax = Math.max(uMax, u);
    }
  }
  const L = uMax - uMin;
  const nMod = Math.max(1, Math.round(L / 6.8)); // 航拍中北直道看台约 13 条顶棚板 / 约 88 m
  const modW = L / nMod;
  const dFront = -1.6, dBack = maxD + 0.9;
  const zBack = zr, zFront = zr - 1.8;
  const at = (u: number, d: number, z: number) => toThree(fA.from[0] + dir[0] * u + back[0] * d, fA.from[1] + dir[1] * u + back[1] * d, z);

  const pos: number[] = [];
  const steelGeos: THREE.BufferGeometry[] = [];
  const fixtureBodyGeos: THREE.BufferGeometry[] = [];
  const lightGeos: THREE.BufferGeometry[] = [];
  for (let m = 0; m < nMod; m++) {
    const inset = st.roof?.continuous ? 0 : modW * 0.07;
    const u0 = uMin + m * modW + inset, u1 = uMin + (m + 1) * modW - inset;
    const a = at(u0, dFront, zFront), b = at(u1, dFront, zFront), c = at(u1, dBack, zBack), d = at(u0, dBack, zBack);
    // 布面中部略微下垂
    const midF = at((u0 + u1) / 2, dFront, zFront - 0.18), midB = at((u0 + u1) / 2, dBack, zBack - 0.18);
    for (const p of [a, midF, midB, a, midB, d, midF, b, c, midF, c, midB]) pos.push(p.x, p.y, p.z);
    // 面板两侧的钢桁梁
    pushCylinder(steelGeos, a, d, 0.09, 0.09, 6);
    pushCylinder(steelGeos, b, c, 0.09, 0.09, 6);
    const lu = (u0 + u1) / 2;
    fixtureBodyGeos.push(ni(orientedBox(at(lu, dFront + 1.2, zFront - 0.3), dir, back, 0.6, 0.36, 0.22)));
    lightGeos.push(ni(orientedBox(at(lu, dFront + 1.2, zFront - 0.44), dir, back, 0.52, 0.28, 0.08)));
  }
  for (let m = 0; m <= nMod; m++) {
    const u = uMin + m * modW;
    // 前排细立柱与后排立柱
    pushCylinder(steelGeos, at(u, dFront + 0.4, gz - 0.6), at(u, dFront + 0.4, zFront), 0.09, 0.09, 8);
    pushCylinder(steelGeos, at(u, dBack - 0.3, gz - 0.6), at(u, dBack - 0.3, zBack), 0.11, 0.11, 8);
  }
  pushCylinder(steelGeos, at(uMin, dFront + 0.4, zFront - 0.05), at(uMax, dFront + 0.4, zFront - 0.05), 0.1, 0.1, 6);
  pushCylinder(steelGeos, at(uMin, dBack - 0.3, zBack - 0.05), at(uMax, dBack - 0.3, zBack - 0.05), 0.1, 0.1, 6);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  const roofMesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    color: 0xf4f3ee, roughness: 0.7, metalness: 0.0, transparent: true, opacity: 0.92, side: THREE.DoubleSide,
  }));
  roofMesh.castShadow = true;
  roofMesh.name = "standPanelRoof";
  const sm = new THREE.Mesh(mergeGeometries(steelGeos), new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.45, metalness: 0.6 }));
  sm.castShadow = true;
  sm.name = "standCanopySteel";
  roofMesh.add(sm);
  roofMesh.add(new THREE.Mesh(mergeGeometries(fixtureBodyGeos), new THREE.MeshStandardMaterial({ color: 0x6a737e, roughness: 0.48, metalness: 0.55 })));
  const lm = new THREE.Mesh(mergeGeometries(lightGeos), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 1.88, 1.62) }));
  lm.name = "standNightLight";
  lm.visible = false;
  roofMesh.add(lm);
  return roofMesh;
}

/**
 * 依据真实实拍照片补全看台全部建筑精装细节：
 *  1. 每层最前排外侧银灰多横杆金属防坠护栏 + 深炭灰楼板前沿裙板（实拍 Bp5S2qHLrO2q.jpg / ll0NKkv80BtV.jpg）
 *  2. 纵向上下过道两侧标志性浅金黄色防滑警示纵条（实拍 v9V3Xn50QBQp.jpg / ll0NKkv80BtV.jpg）
 *  3. 多层看台上下层之间的内退深蓝反射玻璃贵宾包厢带（Yas Suites，夜间透出暖金灯光）
 *  4. 看台背面暖砂岩色实墙与每个尖拱下的入口门厅（实拍 rWHYLR3WbY5o.jpg）
 */
function buildStandArchDetails(st: Grandstand): THREE.Group {
  const grp = new THREE.Group();
  grp.name = `standArch_${st.id}`;

  const railMetalGeos: THREE.BufferGeometry[] = [];
  const fasciaDarkGeos: THREE.BufferGeometry[] = [];
  const aisleStripeGeos: THREE.BufferGeometry[] = [];
  const rearWallGeos: THREE.BufferGeometry[] = [];
  const entranceGeos: THREE.BufferGeometry[] = [];
  const doorGeos: THREE.BufferGeometry[] = [];
  const signGeos: THREE.BufferGeometry[] = [];
  const suiteGlassGeos: THREE.BufferGeometry[] = [];

  for (const sec of st.sections) {
    const f = sectionFrame(st, sec);
    const si = stackInfo(st, sec);
    const d0 = si.dStart;
    const zFirst = rowSeatZ(st, sec, 0) - SEAT_HEIGHT_M;
    const gZ = secGround(st, sec);

    // 1. 每层最前排外侧真实银灰多横杆防坠栏杆（3 道水平细杆 + 每 2.4 m 一根竖柱，高 0.92 m，不挡视野）
    const rLen = f.len;
    const railD = d0 + 0.08;
    for (const hOff of [0.32, 0.62, 0.92]) {
      const c = toThree(
        f.from[0] + f.dir[0] * (rLen * 0.5) + f.back[0] * railD,
        f.from[1] + f.dir[1] * (rLen * 0.5) + f.back[1] * railD,
        zFirst + hOff,
      );
      railMetalGeos.push(ni(orientedBox(c, f.dir, f.back, rLen, 0.045, 0.045)));
    }
    const nPosts = Math.max(2, Math.round(rLen / 2.6));
    for (let p = 0; p <= nPosts; p++) {
      const u = (p / nPosts) * rLen;
      const pc = toThree(
        f.from[0] + f.dir[0] * u + f.back[0] * railD,
        f.from[1] + f.dir[1] * u + f.back[1] * railD,
        zFirst + 0.46,
      );
      railMetalGeos.push(ni(orientedBox(pc, f.dir, f.back, 0.045, 0.045, 0.92)));
    }

    // 楼层前沿深炭灰建筑装饰裙板（悬挑楼层尤为醒目，复刻实拍 Bp5S2qHLrO2q.jpg 右侧）
    const fasciaH = si.slab ? SLAB_THICKNESS_M + 0.16 : 0.45;
    const fc = toThree(
      f.from[0] + f.dir[0] * (rLen * 0.5) + f.back[0] * (d0 - 0.03),
      f.from[1] + f.dir[1] * (rLen * 0.5) + f.back[1] * (d0 - 0.03),
      zFirst - fasciaH * 0.5 + 0.05,
    );
    fasciaDarkGeos.push(ni(orientedBox(fc, f.dir, f.back, rLen + 0.12, 0.09, fasciaH)));

    // 2. 纵向上下过道两侧标志性淡金黄色防滑警示条（复刻实拍 v9V3Xn50QBQp.jpg & ll0NKkv80BtV.jpg）
    // 官方选座数据：座位号空缺 ≥ 2 个位置处是楼梯过道，逐排在空缺两侧画警示条
    if (sec.row_ranges) {
      for (let r = 0; r < sec.rows; r++) {
        const rr = sec.row_ranges[r] ?? [];
        const rd = rowSetback(sec, r);
        const rz = rowSeatZ(st, sec, r) - SEAT_HEIGHT_M + 0.025;
        for (let k = 0; k + 1 < rr.length; k++) {
          if (rr[k + 1][0] - rr[k][1] - 1 < 2) continue;
          const uL = f.seatU[rr[k][1] - 1] + sec.seat_width_m * 0.5 + 0.1;
          const uR = f.seatU[rr[k + 1][0] - 1] - sec.seat_width_m * 0.5 - 0.1;
          for (const uS of [uL, uR]) {
            const sc = toThree(f.from[0] + f.dir[0] * uS + f.back[0] * rd, f.from[1] + f.dir[1] * uS + f.back[1] * rd, rz);
            aisleStripeGeos.push(ni(orientedBox(sc, f.dir, f.back, 0.11, sec.row_depth_m * 0.92, 0.02)));
          }
        }
      }
    }
    const aisles = sec.row_ranges ? [] : sec.aisles_after_seat?.length ? sec.aisles_after_seat : [Math.floor(sec.seats_per_row / 2)];
    for (const aIdx of aisles) {
      if (aIdx <= 0 || aIdx >= sec.seats_per_row) continue;
      const uCenter = (f.seatU[aIdx - 1] + f.seatU[aIdx]) * 0.5;
      for (const sgn of [-1, 1]) {
        const uS = uCenter + sgn * 0.48;
        for (let r = 0; r < sec.rows; r++) {
          const rd = rowSetback(sec, r);
          const rz = rowSeatZ(st, sec, r) - SEAT_HEIGHT_M + 0.025;
          const sc = toThree(
            f.from[0] + f.dir[0] * uS + f.back[0] * rd,
            f.from[1] + f.dir[1] * uS + f.back[1] * rd,
            rz,
          );
          aisleStripeGeos.push(ni(orientedBox(sc, f.dir, f.back, 0.11, sec.row_depth_m * 0.92, 0.02)));
        }
      }
    }

    // 3. 悬挑上层下方内退的 Yas Suites 深蓝反射玻璃贵宾包厢幕墙（复刻实拍 ll0NKkv80BtV.jpg & 4yo3xPZGe0ft.jpg）
    if (si.slab) {
      const suiteH = 3.2;
      const suiteTop = zFirst - SLAB_THICKNESS_M;
      const suiteBot = Math.max(gZ + 0.5, suiteTop - suiteH);
      if (suiteTop - suiteBot >= 1.6) {
        const suiteD = d0 + 3.4;
        const sc = toThree(
          f.from[0] + f.dir[0] * (rLen * 0.5) + f.back[0] * suiteD,
          f.from[1] + f.dir[1] * (rLen * 0.5) + f.back[1] * suiteD,
          (suiteBot + suiteTop) * 0.5,
        );
        suiteGlassGeos.push(ni(orientedBox(sc, f.dir, f.back, rLen + 0.15, 0.35, suiteTop - suiteBot)));
      }
    }

  }

  // 4. 看台背面：暖砂岩色实墙 + 每个尖拱下一座凸出的入口门厅（实拍 rWHYLR3WbY5o.jpg）
  //    照片里门厅上方是青绿色横幅标识，文字看不清，这里只还原色块，不编造文字。
  // 临时钢架看台没有砂岩背墙和入口门厅，跳过
  const lay = canopyLayout(st);
  const D = lay.depth;
  for (const ch of st.structure === "temporary" ? [] : lay.chains) {
    for (let b = 0; b + 1 < ch.nodes.length; b++) {
      const A = ch.nodes[b], B = ch.nodes[b + 1];
      const wA: [number, number] = [A.p[0] + A.back[0] * (D - 1.05), A.p[1] + A.back[1] * (D - 1.05)];
      const wB: [number, number] = [B.p[0] + B.back[0] * (D - 1.05), B.p[1] + B.back[1] * (D - 1.05)];
      const wLen = Math.hypot(wB[0] - wA[0], wB[1] - wA[1]) || 1;
      const wDir: [number, number] = [(wB[0] - wA[0]) / wLen, (wB[1] - wA[1]) / wLen];
      let wOut: [number, number] = [wDir[1], -wDir[0]];
      if (wOut[0] * (A.back[0] + B.back[0]) + wOut[1] * (A.back[1] + B.back[1]) < 0) wOut = [-wOut[0], -wOut[1]];
      const mx = (wA[0] + wB[0]) * 0.5, my = (wA[1] + wB[1]) * 0.5;
      const gz = (A.gz + B.gz) * 0.5;
      const zBot = gz - 0.8, zTopWall = lay.wallTop + 0.25;
      const at = (along: number, out: number, z: number) => toThree(mx + wDir[0] * along + wOut[0] * out, my + wDir[1] * along + wOut[1] * out, z);

      // 背墙实体（厚 2.1 m，紧贴最后一排座席背后，从地面到墙顶）
      rearWallGeos.push(ni(orientedBox(at(0, 0, (zBot + zTopWall) * 0.5), wDir, wOut, wLen + 0.6, 2.1, zTopWall - zBot)));

      // 入口门厅：凸出 4 m 的方盒 + 深色门洞 + 青绿色标识横幅
      const eW = Math.min(8, ch.bayW * 0.45), eD = 4, eH = 6.5;
      entranceGeos.push(ni(orientedBox(at(0, 1.05 + eD * 0.5, gz + eH * 0.5 - 0.4), wDir, wOut, eW, eD, eH + 0.8)));
      entranceGeos.push(ni(orientedBox(at(0, 1.05 + eD * 0.5, gz + eH + 0.12), wDir, wOut, eW + 0.5, eD + 0.5, 0.24)));
      doorGeos.push(ni(orientedBox(at(0, 1.05 + eD + 0.03, gz + 1.8), wDir, wOut, eW * 0.44, 0.12, 3.6)));
      signGeos.push(ni(orientedBox(at(0, 1.05 + eD + 0.08, gz + 5.15), wDir, wOut, eW * 0.72, 0.14, 1.1)));

      // 背墙上的少量小方窗
      if (zTopWall - gz > 12) {
        for (const sgn of [-1, 1]) {
          doorGeos.push(ni(orientedBox(at(sgn * wLen * 0.33, 1.06, gz + 9.6), wDir, wOut, 1.5, 0.1, 1.5)));
        }
      }
    }
  }

  if (railMetalGeos.length) {
    grp.add(new THREE.Mesh(
      mergeGeometries(railMetalGeos),
      new THREE.MeshStandardMaterial({ color: 0xb8c2cc, roughness: 0.35, metalness: 0.72 }),
    ));
  }
  if (fasciaDarkGeos.length) {
    grp.add(new THREE.Mesh(
      mergeGeometries(fasciaDarkGeos),
      new THREE.MeshStandardMaterial({ color: 0x3b4452, roughness: 0.62, metalness: 0.22 }),
    ));
  }
  if (aisleStripeGeos.length) {
    grp.add(new THREE.Mesh(
      mergeGeometries(aisleStripeGeos),
      new THREE.MeshStandardMaterial({ color: 0xd0ba72, roughness: 0.75, metalness: 0.04 }),
    ));
  }
  if (rearWallGeos.length) {
    const wm = new THREE.MeshStandardMaterial({ color: 0xc9b185, roughness: 0.82, metalness: 0.02 });
    addDetail(wm, 0.6, 0.08, 0.02, "concrete", 1.5, 0.22);
    const m = new THREE.Mesh(mergeGeometries(rearWallGeos), wm);
    m.name = "standRearWall";
    m.castShadow = true; m.receiveShadow = true;
    grp.add(m);
  }
  if (entranceGeos.length) {
    const m = new THREE.Mesh(
      mergeGeometries(entranceGeos),
      new THREE.MeshStandardMaterial({ color: 0xbda676, roughness: 0.8, metalness: 0.02 }),
    );
    m.name = "standRearWall";
    m.castShadow = true; m.receiveShadow = true;
    grp.add(m);
  }
  if (doorGeos.length) {
    grp.add(new THREE.Mesh(
      mergeGeometries(doorGeos),
      new THREE.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.4, metalness: 0.3 }),
    ));
  }
  if (signGeos.length) {
    grp.add(new THREE.Mesh(
      mergeGeometries(signGeos),
      new THREE.MeshStandardMaterial({ color: 0x18a3b4, roughness: 0.55, metalness: 0.05 }),
    ));
  }
  if (suiteGlassGeos.length) {
    const gm = new THREE.MeshStandardMaterial({ color: 0x244862, roughness: 0.18, metalness: 0.55, envMapIntensity: 1.5 });
    addFacade(gm, 0x2d5c7c);
    const m = new THREE.Mesh(mergeGeometries(suiteGlassGeos), gm);
    m.name = "standSuitesGlass";
    grp.add(m);
  }

  return grp;
}

export function buildStands(ds: Dataset, fenceTex: THREE.Texture = fenceTexture(), screenTex?: THREE.Texture): StandMeshes[] {
  const out: StandMeshes[] = [];
  const seatGeo = seatGeometry();
  // 真实亚斯码头哑光磨砂注塑座椅材质（高级暖奶油象牙白基调）
  const seatMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.46, metalness: 0.06 });
  dimIndirect(seatMat, 0.7);
  let colorIdx = 0;

  for (const st of ds.stands.grandstands) {
    const grp = new THREE.Group();
    grp.name = st.id;
    const geos: THREE.BufferGeometry[] = [];
    const sectionColor = new Map<string, number>();

    // UI 分区标签色块：克制高级的建筑识别色（用于面板芯片与选区高亮基础色）
    const uiZoneHex = (sec: Section, k: number): number => {
      const t = (sec as any).tier ?? "";
      const base = /公众/.test(t) ? 0x6b6a9a
        : /三层|Premium|上层|Level 4/.test(t) ? 0x3b6399
        : /二层|Suite/.test(t) ? 0xb57c42
        : /下层|Level 2/.test(t) ? 0x2f8772
        : /南翼|长直道/.test(t) ? 0x2a7ea3
        : 0x1e848a;
      return new THREE.Color(base).offsetHSL(0, 0, k % 2 ? 0.04 : -0.02).getHex();
    };

    // 实拍 3D 座椅真实色彩：全赛场 5 座看台统一高级「暖奶油象牙白（#dfd7c2）」配极微自然分块色差，彻底摆脱荧光积木感
    const realSeatHex = (sec: Section, k: number): number => {
      const t = (sec as any).tier ?? "";
      const base = /三层|Premium|上层|Level 4/.test(t) ? 0xe4decb
        : /二层|Suite/.test(t) ? 0xdcd2b8
        : 0xdfd7c2;
      return new THREE.Color(base).offsetHSL(0, 0, k % 2 ? 0.015 : -0.012).getHex();
    };

    const secVertRanges: {
      sec: Section;
      start: number;
      count: number;
      rowSpans: [number, number][];
      seatStart: number;
      seatCount: number;
      realSeatCol: number;
    }[] = [];
    let vertCursor = 0;
    let totalSeats = 0;

    st.sections.forEach((sec, secIdx) => {
      const uiC = uiZoneHex(sec, secIdx); colorIdx++; void SECTION_COLORS;
      sectionColor.set(sec.id, uiC);
      const rSeatC = st.structure === "temporary" && st.seat_colors?.[0]
        ? new THREE.Color(st.seat_colors[0]).offsetHSL(0, 0, secIdx % 2 ? 0.012 : -0.01).getHex()
        : realSeatHex(sec, secIdx);
      // 真实暖沙灰清水混凝土踏步阶梯（实拍 v9V3Xn50QBQp.jpg & ll0NKkv80BtV.jpg）
      // 临时看台的台面是灰色钢/木踏板
      const treadA = st.structure === "temporary" ? 0x8d9299 : 0xbfb7a8;
      const treadB = st.structure === "temporary" ? 0x858a91 : 0xb6ae9f;
      const partGeos = sectionGeometry(st, sec, treadA, secIdx, [treadA, treadB]).map((g) => ni(g));
      const rowSpans: [number, number][] = [];
      let localCur = vertCursor;
      partGeos.forEach((g, pIdx) => {
        const cnt = g.getAttribute("position").count;
        if (pIdx < sec.rows) rowSpans.push([localCur, cnt]);
        localCur += cnt;
      });
      const vCount = localCur - vertCursor;
      const sCount = sectionSeatCount(sec);
      secVertRanges.push({ sec, start: vertCursor, count: vCount, rowSpans, seatStart: totalSeats, seatCount: sCount, realSeatCol: rSeatC });
      vertCursor += vCount;
      geos.push(...partGeos);
      totalSeats += sCount;
    });

    const bodyGeo = mergeGeometries(geos);
    const origColors = new Float32Array((bodyGeo.getAttribute("color") as THREE.BufferAttribute).array);
    const bdmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.80, metalness: 0.04 });
    addDetail(bdmat, 0.55, 0.10, 0.03, "concrete", 1.3, 0.32);
    dimIndirect(bdmat, 0.7);
    const body = new THREE.Mesh(bodyGeo, bdmat);
    body.castShadow = true;
    body.receiveShadow = true;
    body.name = "standBody";
    body.userData.standId = st.id;
    grp.add(body);

    // 建筑级精装细节（每层防坠栏杆、过道金黄防滑线、Yas Suites 夹层玻璃包厢、背面柱廊玻璃立面）
    grp.add(buildStandArchDetails(st));

    // 座椅（实例化，真实暖奶油象牙白）
    const seats = new THREE.InstancedMesh(seatGeo, seatMat, totalSeats);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1);
    let k = 0;
    const col = new THREE.Color();
    for (const rg of secVertRanges) {
      const sec = rg.sec;
      const f = sectionFrame(st, sec);
      const yaw = Math.atan2(f.back[0], f.back[1]);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw + Math.PI);
      col.setHex(rg.realSeatCol);
      for (let r = 0; r < sec.rows; r++) {
        const d = rowSetback(sec, r);
        const z = rowSeatZ(st, sec, r);
        for (let i = 0; i < sec.seats_per_row; i++) {
          if (!seatExists(sec, r, i)) continue;
          const u = f.seatU[i];
          const x = f.from[0] + f.dir[0] * u + f.back[0] * d;
          const y = f.from[1] + f.dir[1] * u + f.back[1] * d;
          m.compose(toThree(x, y, z), q, s);
          seats.setMatrixAt(k, m);
          seats.setColorAt(k, col);
          k++;
        }
      }
    }
    seats.instanceMatrix.needsUpdate = true;
    if (seats.instanceColor) seats.instanceColor.needsUpdate = true;
    seats.visible = false;
    grp.add(seats);

    // 按实拍重建的张拉膜顶棚（落地尖拱、内藏桅杆、谷索、檐口钢梁）
    let roof: THREE.Mesh | null = null;
    if (st.roof?.exists && st.roof.footprint?.length >= 3) {
      const zr = roofZ(st);
      if (st.roof.style === "leaf" && st.roof.leaves?.length) {
        roof = new THREE.Mesh(
          leafRoofGeometry(st.roof.leaves, zr),
          new THREE.MeshStandardMaterial({ color: 0xf4f5f7, roughness: 0.45, metalness: 0.08, transparent: true, opacity: 0.85, side: THREE.DoubleSide }),
        );
      } else if (st.roof.style === "panel") {
        roof = buildPanelRoof(st, zr);
      } else {
        roof = buildRealYasCanopy(st, zr);
      }
      roof.renderOrder = 2;
      grp.add(roof);
    }

    // 遮挡物（金属防护网、广告牌与护墙）
    for (const ob of st.obstructions ?? []) {
      for (let i = 0; i + 1 < ob.polyline.length; i++) {
        const [ax, ay] = ob.polyline[i], [bx, by] = ob.polyline[i + 1];
        const len = Math.hypot(bx - ax, by - ay);
        if (len < 0.01) continue;
        const dir: [number, number] = [(bx - ax) / len, (by - ay) / len];
        const nrm: [number, number] = [-dir[1], dir[0]];
        const c = toThree((ax + bx) / 2, (ay + by) / 2, ob.base_z_m + ob.height_m / 2);
        if (ob.porosity >= 0.5) {
          const t = fenceTex.clone();
          t.needsUpdate = true;
          t.repeat.set(len / 1.2, ob.height_m / 1.2);
          const g = orientedBox(c, dir, nrm, len, 0.02, ob.height_m);
          const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: t, transparent: true, side: THREE.DoubleSide, depthWrite: false, alphaTest: 0.05 }));
          grp.add(mesh);
          const posts: THREE.BufferGeometry[] = [];
          const np = Math.max(2, Math.ceil(len / 4));
          for (let p = 0; p <= np; p++) {
            const px = ax + (bx - ax) * (p / np), py = ay + (by - ay) * (p / np);
            const cg = new THREE.CylinderGeometry(0.055, 0.055, ob.height_m, 6);
            cg.translate(px, ob.base_z_m + ob.height_m / 2, -py);
            posts.push(cg);
          }
          posts.push(orientedBox(toThree((ax + bx) / 2, (ay + by) / 2, ob.base_z_m + ob.height_m), dir, nrm, len, 0.075, 0.075));
          grp.add(new THREE.Mesh(mergeGeometries(posts.map((g2) => ni(g2))), new THREE.MeshStandardMaterial({ color: 0x5c6672, roughness: 0.42, metalness: 0.55 })));
        } else {
          const thick = ob.type === "billboard" ? 0.25 : 0.35;
          const g = orientedBox(c, dir, nrm, len, thick, ob.height_m);
          const color = ob.type === "billboard" ? PALETTE.billboard : ob.type === "screen" ? PALETTE.screen : PALETTE.wall;
          grp.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.12 })));
          if (ob.type === "billboard") {
            const stripe = orientedBox(toThree((ax + bx) / 2, (ay + by) / 2, ob.base_z_m + ob.height_m * 0.8), dir, nrm, len * 0.98, thick + 0.02, ob.height_m * 0.12);
            grp.add(new THREE.Mesh(stripe, new THREE.MeshBasicMaterial({ color: PALETTE.signal })));
          }
        }
      }
    }

    // 现代建筑化赛道巨幕
    const shellMat = new THREE.MeshStandardMaterial({ color: 0xf0f4f8, roughness: 0.42, metalness: 0.18, emissive: 0x1a2636, emissiveIntensity: 0.42 });
    const bezelMat = new THREE.MeshStandardMaterial({ color: 0x1a212b, roughness: 0.52, metalness: 0.28 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0xe2e9f0, roughness: 0.34, metalness: 0.46 });
    const footMat = new THREE.MeshStandardMaterial({ color: 0xbcc5cf, roughness: 0.78, metalness: 0.06 });
    const accentMat = new THREE.MeshBasicMaterial({ color: 0x24bce0 });

    for (const sc of st.screens ?? []) {
      const a = (sc.facing_azimuth_deg * Math.PI) / 180;
      const face: [number, number] = [Math.sin(a), Math.cos(a)];
      const dir: [number, number] = [face[1], -face[0]];
      const c = toThree(sc.center[0], sc.center[1], sc.center[2]);
      const botZ = sc.center[2] - sc.height_m / 2;
      const topZ = sc.center[2] + sc.height_m / 2;
      const mount = sc.mount ?? (botZ < 3.5 ? "ground" : "pole");
      const dbl = !!sc.double_sided;

      const bezelC = toThree(sc.center[0] - face[0] * 0.16, sc.center[1] - face[1] * 0.16, sc.center[2]);
      grp.add(new THREE.Mesh(orientedBox(bezelC, dir, face, sc.width_m + 0.72, 0.42, sc.height_m + 0.72), bezelMat));
      if (dbl) {
        const shellC = toThree(sc.center[0] - face[0] * 0.52, sc.center[1] - face[1] * 0.52, sc.center[2]);
        const shellMesh = new THREE.Mesh(orientedBox(shellC, dir, face, sc.width_m + 0.92, 0.56, sc.height_m + 0.92), shellMat);
        shellMesh.castShadow = true;
        shellMesh.receiveShadow = true;
        grp.add(shellMesh);
        const backBezelC = toThree(sc.center[0] - face[0] * 0.88, sc.center[1] - face[1] * 0.88, sc.center[2]);
        grp.add(new THREE.Mesh(orientedBox(backBezelC, dir, face, sc.width_m + 0.72, 0.36, sc.height_m + 0.72), bezelMat));
        const visorC = toThree(sc.center[0] - face[0] * 0.52, sc.center[1] - face[1] * 0.52, topZ + 0.46);
        grp.add(new THREE.Mesh(orientedBox(visorC, dir, face, sc.width_m + 0.92, 1.85, 0.18), bezelMat));
      } else {
        const shellC = toThree(sc.center[0] - face[0] * 0.68, sc.center[1] - face[1] * 0.68, sc.center[2]);
        const shellMesh = new THREE.Mesh(orientedBox(shellC, dir, face, sc.width_m + 0.92, 0.72, sc.height_m + 0.92), shellMat);
        shellMesh.castShadow = true;
        shellMesh.receiveShadow = true;
        grp.add(shellMesh);
        const visorC = toThree(sc.center[0] + face[0] * 0.18, sc.center[1] + face[1] * 0.18, topZ + 0.44);
        grp.add(new THREE.Mesh(orientedBox(visorC, dir, face, sc.width_m + 0.92, 0.95, 0.18), bezelMat));
      }

      for (const sgn of [-1, 1]) {
        const ax = sc.center[0] + dir[0] * sgn * (sc.width_m / 2 + 0.48) - face[0] * 0.46;
        const ay = sc.center[1] + dir[1] * sgn * (sc.width_m / 2 + 0.48) - face[1] * 0.46;
        grp.add(new THREE.Mesh(orientedBox(toThree(ax, ay, sc.center[2]), dir, face, 0.12, 0.5, sc.height_m + 0.5), accentMat));
      }

      const legSpan = sc.width_m * 0.28;
      const legTop = botZ - 0.42;
      if (mount === "pole") {
        const groundZ = -1.0;
        const legH = Math.max(1.0, legTop - groundZ);
        for (const sgn of [-1, 1]) {
          const lx = sc.center[0] + dir[0] * sgn * legSpan - face[0] * 0.64;
          const ly = sc.center[1] + dir[1] * sgn * legSpan - face[1] * 0.64;
          const leg = new THREE.Mesh(orientedBox(toThree(lx, ly, (legTop + groundZ) * 0.5), dir, face, 0.78, 0.85, legH), steelMat);
          leg.castShadow = true;
          grp.add(leg);
          grp.add(new THREE.Mesh(orientedBox(toThree(lx, ly, 0.1), dir, face, 1.45, 1.5, 1.4), footMat));
        }
        if (legTop > 2.8) {
          const braceC = toThree(sc.center[0] - face[0] * 0.64, sc.center[1] - face[1] * 0.64, legTop * 0.48);
          grp.add(new THREE.Mesh(orientedBox(braceC, dir, face, legSpan * 2 - 0.6, 0.34, 0.36), steelMat));
        }
        const beamC = toThree(sc.center[0] - face[0] * 0.64, sc.center[1] - face[1] * 0.64, legTop - 0.22);
        grp.add(new THREE.Mesh(orientedBox(beamC, dir, face, legSpan * 2 + 1.2, 0.78, 0.46), steelMat));
      } else if (mount === "roof") {
        const deckZ = Math.max(0, botZ - 3.2);
        const legH = Math.max(0.8, legTop - deckZ);
        for (const sgn of [-1, 1]) {
          const lx = sc.center[0] + dir[0] * sgn * legSpan - face[0] * 0.64;
          const ly = sc.center[1] + dir[1] * sgn * legSpan - face[1] * 0.64;
          grp.add(new THREE.Mesh(orientedBox(toThree(lx, ly, (legTop + deckZ) * 0.5), dir, face, 0.62, 0.72, legH), steelMat));
        }
        const beamC = toThree(sc.center[0] - face[0] * 0.64, sc.center[1] - face[1] * 0.64, legTop - 0.2);
        grp.add(new THREE.Mesh(orientedBox(beamC, dir, face, sc.width_m * 0.75, 0.68, 0.42), steelMat));
      } else {
        const plinthC = toThree(sc.center[0] - face[0] * 0.5, sc.center[1] - face[1] * 0.5, botZ - 0.8);
        grp.add(new THREE.Mesh(orientedBox(plinthC, dir, face, sc.width_m + 1.2, 1.5, 1.8), footMat));
      }

      const panel = orientedBox(c.clone().add(toThree(face[0] * 0.08, face[1] * 0.08, 0)), dir, face, sc.width_m, 0.06, sc.height_m);
      const panelMat = screenTex
        ? new THREE.MeshBasicMaterial({ map: screenTex })
        : new THREE.MeshBasicMaterial({ color: 0x2a5d8a });
      grp.add(new THREE.Mesh(panel, panelMat));
      if (dbl) {
        const bFace: [number, number] = [-face[0], -face[1]];
        const bDir: [number, number] = [-dir[0], -dir[1]];
        const backPanel = orientedBox(
          c.clone().add(toThree(-face[0] * 1.1, -face[1] * 1.1, 0)),
          bDir,
          bFace,
          sc.width_m,
          0.06,
          sc.height_m,
        );
        grp.add(new THREE.Mesh(backPanel, panelMat));
      }
    }

    bodyGeo.computeBoundingSphere();

    // 3D 分区高亮发光围框
    const focusOutlineGeo = new THREE.BufferGeometry();
    focusOutlineGeo.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(15), 3));
    const focusOutline = new THREE.Line(
      focusOutlineGeo,
      new THREE.LineBasicMaterial({ color: new THREE.Color(2.0, 0.72, 0.25) }),
    );
    focusOutline.visible = false;
    focusOutline.renderOrder = 10;
    grp.add(focusOutline);

    const updateFocusOutline = (sec: Section | null) => {
      if (!sec) {
        focusOutline.visible = false;
        return;
      }
      const f = sectionFrame(st, sec);
      const d0 = Math.max(0, sec.first_row_setback_m - 0.5 * sec.row_depth_m);
      const d1 = sectionDepthMax(sec);
      const z0 = rowSeatZ(st, sec, 0) + 0.35;
      const z1 = rowSeatZ(st, sec, sec.rows - 1) + 0.85;
      const pFL = toThree(f.from[0] + f.back[0] * d0, f.from[1] + f.back[1] * d0, z0);
      const pFR = toThree(f.from[0] + f.dir[0] * f.len + f.back[0] * d0, f.from[1] + f.dir[1] * f.len + f.back[1] * d0, z0);
      const pBR = toThree(f.from[0] + f.dir[0] * f.len + f.back[0] * d1, f.from[1] + f.dir[1] * f.len + f.back[1] * d1, z1);
      const pBL = toThree(f.from[0] + f.back[0] * d1, f.from[1] + f.back[1] * d1, z1);
      const arr = focusOutlineGeo.getAttribute("position") as THREE.BufferAttribute;
      const ring = [pFL, pFR, pBR, pBL, pFL];
      ring.forEach((p, idx) => arr.setXYZ(idx, p.x, p.y, p.z));
      arr.needsUpdate = true;
      focusOutlineGeo.computeBoundingSphere();
      focusOutline.visible = true;
    };

    const restoreRealSeatColors = () => {
      const sc2 = new THREE.Color();
      for (const rg of secVertRanges) {
        sc2.setHex(rg.realSeatCol);
        for (let sIdx = rg.seatStart; sIdx < rg.seatStart + rg.seatCount; sIdx++) {
          seats.setColorAt(sIdx, sc2);
        }
      }
      if (seats.instanceColor) seats.instanceColor.needsUpdate = true;
    };

    const heatColorForLen = (len: number, minL: number, maxL: number, outC: THREE.Color): THREE.Color => {
      const span = Math.max(120, maxL - minL);
      const t = Math.max(0, Math.min(1, (len - minL) / span));
      if (t < 0.5) return outC.setHex(0x356496).lerp(new THREE.Color(0xf0b429), t * 2);
      return outC.setHex(0xf0b429).lerp(new THREE.Color(0xff4814), (t - 0.5) * 2);
    };

    const setHeatColors = (heatmap: VenueHeatmap | null) => {
      const colAttr = bodyGeo.getAttribute("color") as THREE.BufferAttribute;
      const nrmAttr = bodyGeo.getAttribute("normal") as THREE.BufferAttribute;
      const arr = colAttr.array as Float32Array;
      focusOutline.visible = false;
      if (roof) (roof.material as THREE.MeshStandardMaterial).opacity = heatmap ? 0.16 : 0.92;
      if (!heatmap) {
        arr.set(origColors);
        colAttr.needsUpdate = true;
        restoreRealSeatColors();
        return;
      }
      const hc = new THREE.Color(), hcAlt = new THREE.Color(), seatC = new THREE.Color();
      const { venueMinLen, venueMaxLen } = heatmap;
      for (const rg of secVertRanges) {
        const stats = heatmap.byKey.get(sectionHeatKey(st.id, rg.sec.id));
        if (!stats) continue;
        for (let r = 0; r < rg.rowSpans.length; r++) {
          const [vStart, vCnt] = rg.rowSpans[r];
          heatColorForLen(stats.rowLengths[r], venueMinLen, venueMaxLen, hc);
          hcAlt.copy(hc).offsetHSL(0, -0.03, 0.05);
          const src = r % 2 === 0 ? hc : hcAlt;
          for (let v = vStart; v < vStart + vCnt; v++) {
            if (nrmAttr.getY(v) > 0.5) {
              arr[v * 3] = src.r; arr[v * 3 + 1] = src.g; arr[v * 3 + 2] = src.b;
            }
          }
        }
        let kSeat = rg.seatStart;
        for (let r = 0; r < rg.sec.rows; r++) {
          for (let i = 0; i < rg.sec.seats_per_row; i++) {
            if (!seatExists(rg.sec, r, i)) continue;
            const sl = interpolateSeatHeat(stats, r, i);
            heatColorForLen(sl, venueMinLen, venueMaxLen, seatC).offsetHSL(0, 0.04, 0.08);
            seats.setColorAt(kSeat++, seatC);
          }
        }
      }
      colAttr.needsUpdate = true;
      if (seats.instanceColor) seats.instanceColor.needsUpdate = true;
    };

    const setSectionFocus = (activeSecId: string | null, dimAll: boolean) => {
      const colAttr = bodyGeo.getAttribute("color") as THREE.BufferAttribute;
      const nrmAttr = bodyGeo.getAttribute("normal") as THREE.BufferAttribute;
      const arr = colAttr.array as Float32Array;
      const dimBg = new THREE.Color(0x232933);
      const tmp = new THREE.Color();
      const hiCol = new THREE.Color(0xff7230);

      if (!activeSecId && !dimAll) {
        arr.set(origColors);
        colAttr.needsUpdate = true;
        updateFocusOutline(null);
        if (roof) (roof.material as THREE.MeshStandardMaterial).opacity = 0.92;
        restoreRealSeatColors();
        return;
      }

      let matchedSec: Section | null = null;
      for (const rg of secVertRanges) {
        const isActive = !dimAll && rg.sec.id === activeSecId;
        if (isActive) matchedSec = rg.sec;
        for (let v = rg.start; v < rg.start + rg.count; v++) {
          tmp.setRGB(origColors[v * 3], origColors[v * 3 + 1], origColors[v * 3 + 2]);
          if (isActive) {
            if (nrmAttr.getY(v) > 0.5) tmp.lerp(hiCol, 0.62);
            else tmp.lerp(hiCol, 0.25);
          } else {
            tmp.lerp(dimBg, dimAll ? 0.66 : 0.72);
          }
          arr[v * 3] = tmp.r;
          arr[v * 3 + 1] = tmp.g;
          arr[v * 3 + 2] = tmp.b;
        }
        for (let sIdx = rg.seatStart; sIdx < rg.seatStart + rg.seatCount; sIdx++) {
          tmp.setHex(rg.realSeatCol);
          if (isActive) {
            tmp.lerp(hiCol, 0.55);
          } else {
            tmp.lerp(dimBg, 0.74);
          }
          seats.setColorAt(sIdx, tmp);
        }
      }
      colAttr.needsUpdate = true;
      if (seats.instanceColor) seats.instanceColor.needsUpdate = true;
      updateFocusOutline(matchedSec);
      if (roof) {
        (roof.material as THREE.MeshStandardMaterial).opacity = matchedSec ? 0.20 : 0.52;
      }
    };

    out.push({ stand: st, group: grp, body, seats, roof, center: bodyGeo.boundingSphere!.center.clone(), radius: bodyGeo.boundingSphere!.radius, sectionColor, setHeatColors, setSectionFocus });
  }
  return out;
}

/** 由点击点（本地 ENU）反推最近的分区/排/座。 */
export function pickSeatAt(st: Grandstand, x: number, y: number, z?: number): { sec: Section; row: number; seat: number } | null {
  let best: { sec: Section; row: number; seat: number; score: number } | null = null;
  for (const sec of st.sections) {
    const f = sectionFrame(st, sec);
    const u = (x - f.from[0]) * f.dir[0] + (y - f.from[1]) * f.dir[1];
    const d = (x - f.from[0]) * f.back[0] + (y - f.from[1]) * f.back[1];
    const du = u < 0 ? -u : u > f.len ? u - f.len : 0;
    const dmax = sectionDepthMax(sec);
    const dd = d < 0 ? -d : d > dmax ? d - dmax : 0;
    let row = Math.round((d - sec.first_row_setback_m) / sec.row_depth_m);
    row = Math.max(0, Math.min(sec.rows - 1, row));
    const dzv = z === undefined ? 0 : Math.max(0, Math.abs(z - (rowSeatZ(st, sec, row) - SEAT_HEIGHT_M)) - 0.8);
    const score = du + dd + dzv;
    let seat = 0, bd = Infinity;
    f.seatU.forEach((su, i) => { if (Math.abs(su - u) < bd) { bd = Math.abs(su - u); seat = i; } });
    if (!best || score < best.score) best = { sec, row, seat: nearestSeat(sec, row, seat), score };
  }
  return best ? { sec: best.sec, row: best.row, seat: best.seat } : null;
}
