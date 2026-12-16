/**
 * 树木与夜赛灯塔的布置（纯函数，无 three.js 依赖）。
 * 渲染（atmosphere.ts / landmarks.ts）与视野遮挡（visibility.ts 的 buildOccluders）共用同一份结果，
 * 保证“画面里看到的树和灯塔”与“视野计算计入的树和灯塔”逐棵一致。
 */
import type { Dataset } from "../types";
import type { TerrainSampler } from "../data";
import { pointInPoly } from "../visibility";
import { makeRoadClearance } from "./roadClear";
import { hash01 } from "./style";

/** [x, y, sc]：sc 为布置缩放系数，渲染实例缩放 = 0.8 + (sc − 0.75) × 0.9 */
export type TreeSpot = [number, number, number];
/** [x, y, yaw]：yaw 为灯塔朝向赛道的方位角（弧度） */
export type MastSpot = [number, number, number];

/** 树木实例缩放（与 atmosphere.ts 中 palm_lo 实例矩阵一致） */
export const treeScale = (sc: number): number => 0.8 + (sc - 0.75) * 0.9;

type Ring = [number, number][];
interface RingIdx { ring: Ring; minx: number; maxx: number; miny: number; maxy: number; }
const indexRings = (rings: Ring[]): RingIdx[] => rings.filter((r) => r && r.length >= 3).map((ring) => {
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (const [x, y] of ring) { if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; }
  return { ring, minx, maxx, miny, maxy };
});
/** 点到闭合多边形边界的最近距离是否 < d（含点在多边形内部） */
function nearRing(x: number, y: number, r: RingIdx, d: number): boolean {
  if (x < r.minx - d || x > r.maxx + d || y < r.miny - d || y > r.maxy + d) return false;
  if (pointInPoly(x, y, r.ring)) return true;
  const fp = r.ring, d2 = d * d;
  for (let k = 0; k < fp.length; k++) {
    const [ax, ay] = fp[k], [bx, by] = fp[(k + 1) % fp.length];
    const ex = bx - ax, ey = by - ay;
    const q = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
    if ((x - ax - ex * q) ** 2 + (y - ay - ey * q) ** 2 < d2) return true;
  }
  return false;
}

/** 树干离建筑外墙的最小净距（m）：棕榈树冠半径约 2.5–3.5 m（实测 palm_lo 冠宽 5–7 m），取 3.5 m 使树冠不插入墙体 */
export const TREE_BUILDING_CLEAR_M = 3.5;
/** 树干离 OSM 水体岸线的最小净距（m）：防止树根立在水中或岸线护坡上 */
export const TREE_WATER_CLEAR_M = 3.0;

export function computeTreeLayout(ds: Dataset): TreeSpot[] {
  const tr = ds.track;
  const n = tr.centerline.length;
  const treeCoords: TreeSpot[] = [];
  const bnd = ds.terrainMeta.bounds;
  const onRoad = makeRoadClearance(ds);
  const waterIdx = indexRings((ds.features?.water ?? []) as Ring[]);
  const bldIdx = indexRings((ds.features?.buildings ?? []).map((b) => b.footprint as Ring));
  const canPlaceTree = (rx: number, ry: number, minTrack = 28): boolean => {
    if (rx < bnd.xmin + 40 || rx > bnd.xmax - 40 || ry < bnd.ymin + 40 || ry > bnd.ymax - 40) return false;
    // 树冠半径约 2.5 m：树干须离开任何真实路面（含服务路、桥面、隧道洞口挡墙）≥ 2.5 m
    if (onRoad(rx, ry, 2.5)) return false;
    for (let i = 0; i < n; i += 4) {
      const p = tr.centerline[i];
      if ((p[0] - rx) ** 2 + (p[1] - ry) ** 2 < minTrack * minTrack) return false;
    }
    // 避开看台内部，并与看台轮廓的每条边保持 >= 20 m 净距：
    // 顶棚膜面会落到背墙外约 11 m 的地面锚墩，这一圈尖拱范围内不能长树
    for (const st of ds.stands.grandstands) {
      if (pointInPoly(rx, ry, st.footprint)) return false;
      const fp = st.footprint;
      for (let k = 0; k < fp.length; k++) {
        const [ax, ay] = fp[k], [bx, by] = fp[(k + 1) % fp.length];
        const ex = bx - ax, ey = by - ay;
        const q = Math.max(0, Math.min(1, ((rx - ax) * ex + (ry - ay) * ey) / (ex * ex + ey * ey || 1)));
        if ((rx - ax - ex * q) ** 2 + (ry - ay - ey * q) ** 2 < 20 * 20) return false;
      }
      for (const sec of st.sections) {
        const [ax, ay] = sec.front_edge.from, [bx, by] = sec.front_edge.to;
        const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;
        if ((mx - rx) ** 2 + (my - ry) ** 2 < 24 * 24) return false;
      }
    }
    // 第二轮：避水、避建筑改为“离边界净距”判定（原先只判质心是否落在多边形内，岸边/墙边仍会贴住）
    if (waterIdx.some((w) => nearRing(rx, ry, w, TREE_WATER_CLEAR_M))) return false;
    if (bldIdx.some((b) => nearRing(rx, ry, b, TREE_BUILDING_CLEAR_M))) return false;
    // 严格避让真实 OSM 停车场、步行广场与运动场，绝不在停车场/球场中间种树
    const rs = ds.features?.real_surface;
    if (rs?.parking?.some((p) => pointInPoly(rx, ry, p))) return false;
    if (rs?.paved?.some((p) => pointInPoly(rx, ry, p))) return false;
    if (rs?.pitches?.some((p) => pointInPoly(rx, ry, p.poly))) return false;
    if (treeCoords.some(([ox, oy]) => (ox - rx) ** 2 + (oy - ry) ** 2 < 11 * 11)) return false;
    return true;
  };
  // A. 沿主干大道两侧成列栽种标志性阿布扎比海枣棕榈林荫大道
  for (const rd of ds.features?.road_network?.major ?? []) {
    let acc = 12;
    for (let i = 0; i + 1 < rd.line.length && treeCoords.length < 240; i++) {
      const [x0, y0] = rd.line[i], [x1, y1] = rd.line[i + 1];
      const segL = Math.hypot(x1 - x0, y1 - y0);
      if (segL < 1) continue;
      const ux = (x1 - x0) / segL, uy = (y1 - y0) / segL;
      const nx = -uy, ny = ux;
      let d = 0;
      while (acc + (segL - d) >= 34 && treeCoords.length < 240) {
        d += 34 - acc; acc = 0;
        const side = (treeCoords.length % 2 === 0 ? 1 : -1) * (rd.half_w + 4.8);
        const rx = x0 + ux * d + nx * side, ry = y0 + uy * d + ny * side;
        if (canPlaceTree(rx, ry, 24)) treeCoords.push([rx, ry, 0.85 + hash01(treeCoords.length * 17) * 0.35]);
      }
      acc += segL - d;
    }
  }
  // B. 沿看台后侧观众集散广场外缘栽种整齐迎宾棕榈带
  for (const st of ds.stands.grandstands) {
    const fp = st.footprint;
    if (!fp || fp.length < 3) continue;
    let cx = 0, cy = 0;
    for (const [x, y] of fp) { cx += x; cy += y; }
    cx /= fp.length; cy /= fp.length;
    const fa = (st.facing_azimuth_deg * Math.PI) / 180;
    const bx = -Math.sin(fa), by = -Math.cos(fa);
    const tx = Math.cos(fa), ty = -Math.sin(fa);
    for (let u = -120; u <= 120 && treeCoords.length < 360; u += 22) {
      const rx = cx + tx * u + bx * 58;
      const ry = cy + ty * u + by * 58;
      if (canPlaceTree(rx, ry, 22)) treeCoords.push([rx, ry, 0.90 + hash01(treeCoords.length * 23) * 0.32]);
    }
  }
  // C. 外围绿洲与园区自然点缀棕榈群
  for (let k = 0; k < 560 && treeCoords.length < 520; k++) {
    const rx = bnd.xmin + 140 + hash01(k * 13 + 7) * (bnd.xmax - bnd.xmin - 280);
    const ry = bnd.ymin + 140 + hash01(k * 29 + 11) * (bnd.ymax - bnd.ymin - 280);
    if (canPlaceTree(rx, ry, 34)) treeCoords.push([rx, ry, 0.78 + hash01(k * 41) * 0.50]);
  }
  return treeCoords;
}

/** W 酒店网壳外扩 6 m 的椭圆（与 landmarks.ts shellSpecs 一致） */
const HOTEL_SHELLS: [number, number, number, number, number][] = [[10, -287, 82, 28, 0.13], [137, -272, 77, 28, Math.PI / 2 + 0.14]];

export function computeFloodlightLayout(ds: Dataset, ts: TerrainSampler): MastSpot[] {
  if (ds.venue?.id !== "ymc") return [];
  const blds = ds.features?.buildings ?? [];
  const onRoad = makeRoadClearance(ds);
  const cl = ds.track.centerline, n = cl.length;
  const pts: MastSpot[] = [];
  let acc = 0;
  // 看台顶棚的膜面会一直落到背墙外约 11 m 的地面锚墩，灯塔须整体避开这一圈
  const nearStand = (x: number, y: number): boolean => ds.stands.grandstands.some((st) => {
    const fp = st.footprint as [number, number][];
    if (!fp || fp.length < 3) return false;
    if (pointInPoly(x, y, fp)) return true;
    for (let k = 0; k < fp.length; k++) {
      const [ax, ay] = fp[k], [bx, by] = fp[(k + 1) % fp.length];
      const ex = bx - ax, ey = by - ay;
      const q = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
      if (Math.hypot(x - ax - ex * q, y - ay - ey * q) < 22) return true;
    }
    return false;
  });
  // 灯塔不得与大屏挤在一起（立柱中心距大屏中心 ≥ 22 m，约为最大屏宽 + 余量）
  const screenPts: [number, number][] = [];
  for (const st of ds.stands.grandstands) for (const sc of st.screens ?? []) screenPts.push([sc.center[0], sc.center[1]]);
  const nearScreen = (x: number, y: number): boolean => screenPts.some(([sx, sy]) => Math.hypot(x - sx, y - sy) < 22);
  const searchMast = (i: number, side0: number, avoidScreens: boolean): [number, number] | null => {
    const a = cl[(i - 1 + n) % n], b = cl[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    // 候选：两侧 × 多个离赛距离；须不落水、不压建筑/看台、不压真实路面，且离整圈赛道任一处中线 ≥ 18 m
    for (const side of [side0, -side0]) {
      for (const off of [44, 52, 36, 60]) {
        const x = cl[i][0] - (dy / l) * off * side;
        const y = cl[i][1] + (dx / l) * off * side;
        if ((ds.features?.water ?? []).some((w) => pointInPoly(x, y, w as [number, number][]))) continue;
        // 地形低于 -1 m 即为港池/海面（features.water 未必覆盖全部港池）
        if (ts.z(x, y) < -1.0) continue;
        if (HOTEL_SHELLS.some(([cx, cy, ea, eb, ang]) => {
          const u = (x - cx) * Math.cos(ang) + (y - cy) * Math.sin(ang), v = -(x - cx) * Math.sin(ang) + (y - cy) * Math.cos(ang);
          return (u / ea) ** 2 + (v / eb) ** 2 < 1;
        })) continue;
        // 不得立在卫星提取的蓝色缓冲区内（含 3 m 余量）
        if ((ds.track.runoff_polygons ?? []).some((p) =>
          [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]].some(([ox, oy]) => pointInPoly(x + ox, y + oy, p.outer as [number, number][])))) continue;
        if (blds.some((b2) => b2.footprint.length >= 3 && pointInPoly(x, y, b2.footprint as [number, number][]))) continue;
        if (nearStand(x, y)) continue;
        if (avoidScreens && nearScreen(x, y)) continue;
        if (onRoad(x, y, 2.0)) continue;
        let nearTrack = false;
        for (let j = 0; j < n; j++) if ((cl[j][0] - x) ** 2 + (cl[j][1] - y) ** 2 < 18 * 18) { nearTrack = true; break; }
        if (nearTrack) continue;
        return [x, y];
      }
    }
    return null;
  };
  for (let i = 1; i < n; i += 2) {
    acc += Math.hypot(cl[i][0] - cl[i - 2 < 0 ? 0 : i - 2][0], cl[i][1] - cl[i - 2 < 0 ? 0 : i - 2][1]);
    if (acc < 210) continue;
    acc = 0;
    const side0 = pts.length % 2 ? 1 : -1;
    // 仅当原位候选全部只因“离大屏 < 22 m”被否时，才沿赛道前后挪位（约 ±18/37/55 m）；
    // 其余灯塔的位置与左右交替顺序保持不变
    let k = i;
    let hit = searchMast(i, side0, true);
    if (!hit && searchMast(i, side0, false)) {
      for (const dk of [4, -4, 8, -8, 12, -12]) {
        const kk = (i + dk + n) % n;
        hit = searchMast(kk, side0, true);
        if (hit) { k = kk; break; }
      }
    }
    if (!hit) continue;
    const [x, y] = hit;
    // 灯塔朝向赛道
    const yaw = Math.atan2(cl[k][0] - x, cl[k][1] - y);
    pts.push([x, y, yaw]);
  }
  return pts;
}

/** 由 dataset 一次性算出（渲染与视野共用的缓存） */
const cache = new WeakMap<Dataset, { trees?: TreeSpot[]; masts?: MastSpot[] }>();
export function treeLayout(ds: Dataset): TreeSpot[] {
  const c = cache.get(ds) ?? {};
  if (!c.trees) { c.trees = computeTreeLayout(ds); cache.set(ds, c); }
  return c.trees;
}
export function floodlightLayout(ds: Dataset, ts: TerrainSampler): MastSpot[] {
  const c = cache.get(ds) ?? {};
  if (!c.masts) { c.masts = computeFloodlightLayout(ds, ts); cache.set(ds, c); }
  return c.masts;
}
