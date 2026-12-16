// 可见性计算（规范第 3 节）。全部在本地 ENU 坐标（米）中进行。
import type { Dataset, Grandstand, Section, Track } from "./types";
import { TerrainSampler, solidBuildings } from "./data";
import { EYE_HEIGHT_M, SEAT_HEIGHT_M, SLAB_THICKNESS_M, rowInFront, rowSeatZ, rowSetback, sectionFrame, stackInfo } from "./seats";
import { CAR_BODY_M, LAYER, TERRAIN_SINK, TRACK_SURFACE_FROM_CL } from "./scene/layers";

/** 视线目标点相对中心线高程 p[2] 的高度 = 渲染赛道路面（p[2] − 0.10）+ 0.5 m 车身 = +0.40（S-08 前为 +0.5，比旧渲染路面低 0.33 m） */
export const TARGET_HEIGHT_M = TRACK_SURFACE_FROM_CL + CAR_BODY_M;
export const POROUS_THRESHOLD = 0.5;

export type BlockReason = "terrain" | "stand" | "roof" | "building" | "obstruction" | "heads" | "tree" | "mast";
export const REASON_LABEL: Record<BlockReason, string> = {
  terrain: "地形",
  stand: "看台结构",
  roof: "顶棚",
  building: "建筑",
  obstruction: "墙 / 广告牌 / 大屏",
  heads: "前排观众",
  tree: "树木",
  mast: "泛光灯塔",
};

interface Wall {
  ax: number; ay: number; bx: number; by: number;
  z0: number; z1: number;
  /** >0 表示竖直圆柱（圆心 ax, ay，半径 r）：树干、树冠实体核心、灯塔立柱 */
  r: number;
  porous: boolean;
  reason: BlockReason;
  minx: number; maxx: number; miny: number; maxy: number;
}

interface Wedge {
  stand: Grandstand;
  sec: Section;
  fx: number; fy: number; dx: number; dy: number; bx: number; by: number;
  len: number; dmax: number;
  dStart: number; // 实体起点（叠放排带）
  slab: boolean; // 悬挑楼板：只在台阶面以下 SLAB_THICKNESS_M 范围内为实体
  minx: number; maxx: number; miny: number; maxy: number;
  minz: number; maxz: number;
}

interface StandWedgeGroup {
  minx: number; maxx: number; miny: number; maxy: number;
  minz: number; maxz: number;
  wedges: Wedge[];
}

interface HorizontalSlab {
  poly: [number, number][];
  z: number;
  reason: BlockReason;
  minx: number; maxx: number; miny: number; maxy: number;
}

interface WallGrid {
  xmin: number; ymin: number;
  cw: number; ch: number;
  nx: number; ny: number;
  cells: Int32Array[];
  seen: Uint32Array;
  stamp: number;
}

export interface Occluders {
  walls: Wall[];
  wallGrid: WallGrid;
  standGroups: StandWedgeGroup[];
  wedges: Wedge[];
  roofs: HorizontalSlab[];
  terrain: TerrainSampler;
  terrainMaxZ: number;
}

export function pointInPoly(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi) inside = !inside;
  }
  return inside;
}

function mkWall(ax: number, ay: number, bx: number, by: number, z0: number, z1: number, porous: boolean, reason: BlockReason): Wall {
  return { ax, ay, bx, by, z0, z1, r: 0, porous, reason, minx: Math.min(ax, bx), maxx: Math.max(ax, bx), miny: Math.min(ay, by), maxy: Math.max(ay, by) };
}

function mkPost(cx: number, cy: number, r: number, z0: number, z1: number, reason: BlockReason): Wall {
  return { ax: cx, ay: cy, bx: cx, by: cy, z0, z1, r, porous: false, reason, minx: cx - r, maxx: cx + r, miny: cy - r, maxy: cy + r };
}

/**
 * 视野计算默认计入的树木与泛光灯塔（与渲染共用 scene/layout.ts 的布置结果）。
 * trees: [x, y, sc]，masts: [x, y, yaw]；scale(sc) 为渲染实例缩放。
 */
export interface OccluderExtras {
  trees: [number, number, number][];
  masts: [number, number, number][];
  treeScale: (sc: number) => number;
}
/**
 * 遮挡尺寸（依据浏览器内实测的 palm_lo / floodlight 模型包围盒，乘以实例缩放）：
 *  - 棕榈：树干 0–2 m、直径约 0.5 m（实体）；树冠 2–9 m、冠幅 5–7 m。树冠外圈叶片稀疏，按“半透”处理为可透视，
 *    只把直径 3.3 m 的叶簇实体核心计为遮挡（核心比例为估算）。
 *  - 灯塔：立柱 0–27 m、直径约 1.6 m（实测 1.3–2.2 m，实体）；灯头 27–34 m、宽 10 m × 厚 4 m（实体）。
 */
export const TREE_TRUNK_R_M = 0.25, TREE_TRUNK_TOP_M = 2.0, TREE_CORE_R_M = 1.65, TREE_CROWN_TOP_M = 9.0;
export const MAST_POLE_R_M = 0.8, MAST_HEAD_Z0_M = 27, MAST_HEAD_Z1_M = 34, MAST_HEAD_W_M = 10;

function mkSlab(poly: [number, number][], z: number, reason: BlockReason): HorizontalSlab {
  let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (const [x, y] of poly) {
    if (x < minx) minx = x;
    if (x > maxx) maxx = x;
    if (y < miny) miny = y;
    if (y > maxy) maxy = y;
  }
  return { poly, z, reason, minx, maxx, miny, maxy };
}

export function roofZ(stand: Grandstand): number {
  // 规范未写明 roof.height_m 的基准，前端按“相对 base_z_m”处理（见交付说明）
  return stand.base_z_m + (stand.roof?.height_m ?? 0);
}

export function sectionDepthMax(sec: Section): number {
  return rowSetback(sec, sec.rows - 1) + 0.4 * sec.row_depth_m + 0.3;
}

/** 楔形看台在后退距离 d 处的顶面高度（含座椅）。 */
export function wedgeHeight(stand: Grandstand, sec: Section, d: number): number {
  const d0 = rowSetback(sec, 0) - 0.6 * sec.row_depth_m;
  if (d < d0) return rowSeatZ(stand, sec, 0) - SEAT_HEIGHT_M;
  const last = sec.rows - 1;
  if (d > rowSetback(sec, last) + 0.4 * sec.row_depth_m) return rowSeatZ(stand, sec, last) + 1.5; // 后墙
  const k = Math.min(last, Math.max(0, Math.floor((d - d0) / sec.row_depth_m)));
  return rowSeatZ(stand, sec, k);
}

/** 悬挑楼板底面高度（仅 slab 排带）。 */
export function wedgeBottom(stand: Grandstand, sec: Section, d: number): number {
  const k = Math.min(sec.rows - 1, Math.max(0, Math.floor((d - (rowSetback(sec, 0) - 0.6 * sec.row_depth_m)) / sec.row_depth_m)));
  return rowSeatZ(stand, sec, k) - SEAT_HEIGHT_M - SLAB_THICKNESS_M;
}

function buildWallGrid(walls: Wall[], bounds: { xmin: number; xmax: number; ymin: number; ymax: number }): WallGrid {
  let xmin = bounds.xmin - 20, xmax = bounds.xmax + 20, ymin = bounds.ymin - 20, ymax = bounds.ymax + 20;
  for (const w of walls) {
    if (w.minx - 5 < xmin) xmin = w.minx - 5;
    if (w.maxx + 5 > xmax) xmax = w.maxx + 5;
    if (w.miny - 5 < ymin) ymin = w.miny - 5;
    if (w.maxy + 5 > ymax) ymax = w.maxy + 5;
  }
  const nx = 56, ny = 56;
  const cw = (xmax - xmin) / nx, ch = (ymax - ymin) / ny;
  const buckets: number[][] = Array.from({ length: nx * ny }, () => []);
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const x0 = Math.max(0, Math.min(nx - 1, Math.floor((w.minx - 1e-3 - xmin) / cw)));
    const x1 = Math.max(0, Math.min(nx - 1, Math.floor((w.maxx + 1e-3 - xmin) / cw)));
    const y0 = Math.max(0, Math.min(ny - 1, Math.floor((w.miny - 1e-3 - ymin) / ch)));
    const y1 = Math.max(0, Math.min(ny - 1, Math.floor((w.maxy + 1e-3 - ymin) / ch)));
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) buckets[gy * nx + gx].push(i);
    }
  }
  return {
    xmin, ymin, cw, ch, nx, ny,
    cells: buckets.map((b) => Int32Array.from(b)),
    seen: new Uint32Array(walls.length),
    stamp: 1,
  };
}

export function buildOccluders(ds: Dataset, terrain: TerrainSampler, extras?: OccluderExtras): Occluders {
  const walls: Wall[] = [];
  const wedges: Wedge[] = [];
  const standGroups: StandWedgeGroup[] = [];
  const roofs: HorizontalSlab[] = [];
  for (const st of ds.stands.grandstands) {
    const grpWedges: Wedge[] = [];
    let gminx = Infinity, gmaxx = -Infinity, gminy = Infinity, gmaxy = -Infinity, gminz = Infinity, gmaxz = -Infinity;
    for (const sec of st.sections) {
      const f = sectionFrame(st, sec);
      const si = stackInfo(st, sec);
      const dmax = sectionDepthMax(sec);
      const d0 = si.dStart;
      const xs = [
        f.from[0] + f.back[0] * d0,
        f.from[0] + f.dir[0] * f.len + f.back[0] * d0,
        f.from[0] + f.back[0] * dmax,
        f.from[0] + f.dir[0] * f.len + f.back[0] * dmax,
      ];
      const ys = [
        f.from[1] + f.back[1] * d0,
        f.from[1] + f.dir[1] * f.len + f.back[1] * d0,
        f.from[1] + f.back[1] * dmax,
        f.from[1] + f.dir[1] * f.len + f.back[1] * dmax,
      ];
      const minx = Math.min(...xs), maxx = Math.max(...xs), miny = Math.min(...ys), maxy = Math.max(...ys);
      const maxz = rowSeatZ(st, sec, sec.rows - 1) + 1.5;
      const minz = si.slab ? wedgeBottom(st, sec, 0) : -1e6;
      const wd: Wedge = {
        stand: st, sec, fx: f.from[0], fy: f.from[1], dx: f.dir[0], dy: f.dir[1], bx: f.back[0], by: f.back[1],
        len: f.len, dmax, dStart: d0, slab: si.slab, minx, maxx, miny, maxy, minz, maxz,
      };
      wedges.push(wd);
      grpWedges.push(wd);
      if (minx < gminx) gminx = minx;
      if (maxx > gmaxx) gmaxx = maxx;
      if (miny < gminy) gminy = miny;
      if (maxy > gmaxy) gmaxy = maxy;
      if (minz < gminz) gminz = minz;
      if (maxz > gmaxz) gmaxz = maxz;
    }
    if (grpWedges.length) standGroups.push({ minx: gminx, maxx: gmaxx, miny: gminy, maxy: gmaxy, minz: gminz, maxz: gmaxz, wedges: grpWedges });
    if (st.roof?.exists && st.roof.footprint?.length >= 3) roofs.push(mkSlab(st.roof.footprint, roofZ(st) - 0.4, "roof"));
    for (const ob of st.obstructions ?? []) {
      const porous = ob.porosity >= POROUS_THRESHOLD;
      for (let i = 0; i + 1 < ob.polyline.length; i++) {
        const [ax, ay] = ob.polyline[i], [bx, by] = ob.polyline[i + 1];
        walls.push(mkWall(ax, ay, bx, by, ob.base_z_m, ob.base_z_m + ob.height_m, porous, ob.type === "building" ? "building" : "obstruction"));
      }
    }
    for (const sc of st.screens ?? []) {
      const [cx, cy, cz] = sc.center;
      const fv = [Math.sin((sc.facing_azimuth_deg * Math.PI) / 180), Math.cos((sc.facing_azimuth_deg * Math.PI) / 180)];
      const px = -fv[1], py = fv[0];
      const hw = sc.width_m / 2;
      walls.push(mkWall(cx - px * hw, cy - py * hw, cx + px * hw, cy + py * hw, cz - sc.height_m / 2, cz + sc.height_m / 2, false, "obstruction"));
    }
  }
  for (const b of solidBuildings(ds.features)) {
    const fp = b.footprint;
    if (fp.length < 3) continue;
    let sx = 0, sy = 0;
    for (const p of fp) { sx += p[0]; sy += p[1]; }
    const base = terrain.z(sx / fp.length, sy / fp.length);
    const minH = Number.isFinite(b.min_height_m as number) ? Math.max(0, b.min_height_m as number) : 0;
    // B-06：墙脚取足迹顶点处最低地形（与渲染底面一致的思路），再下沉 3 m
    let zLow = base;
    if (minH <= 0) for (const p of fp) zLow = Math.min(zLow, terrain.z(p[0], p[1]));
    const z0 = minH > 0 ? base + minH : zLow - 3;
    const z1 = base + b.height_m;
    for (let i = 0; i < fp.length; i++) {
      const a = fp[i], c = fp[(i + 1) % fp.length];
      walls.push(mkWall(a[0], a[1], c[0], c[1], z0, z1, false, "building"));
    }
    // 悬空建筑（如跨赛道连廊）的底面与顶面同样构成水平遮挡面
    if (minH > 0) {
      roofs.push(mkSlab(fp, z0, "building"));
      roofs.push(mkSlab(fp, z1, "building"));
    }
  }
  // 缓冲区外缘混凝土护墙（与 3D 场景 world.ts 中渲染的护墙同一条线）+ 其上碎片防护网
  // 依据：卫星提取的蓝色缓冲区多边形 track.runoff_polygons；护墙高 1.02 m（与渲染一致），围网至 3.5 m（估算，按“隔网可见”处理）
  const cl = ds.track.centerline;
  const farFromTrack = (x: number, y: number): boolean => {
    for (let k = 0; k < cl.length; k++) if ((cl[k][0] - x) ** 2 + (cl[k][1] - y) ** 2 < 144) return false;
    return true;
  };
  for (const poly of ds.track.runoff_polygons ?? []) {
    const ring = poly.outer;
    for (let k = 0; k < ring.length; k++) {
      const [ax, ay] = ring[k], [bx, by] = ring[(k + 1) % ring.length];
      if (!farFromTrack((ax + bx) / 2, (ay + by) / 2)) continue;
      // S-08：护墙墙脚 = 地形网格 + 0.02（缓冲区面 +0.12 之下 0.10 m），与 world.ts 渲染一致
      const z0 = Math.min(terrain.z(ax, ay), terrain.z(bx, by)) - TERRAIN_SINK + LAYER.runoffWallBase;
      walls.push(mkWall(ax, ay, bx, by, z0 - 1.0, z0 + 1.02, false, "obstruction"));
      walls.push(mkWall(ax, ay, bx, by, z0 + 1.02, z0 + 3.5, true, "obstruction"));
    }
  }
  // 第二轮：树木与泛光灯塔默认计入（树干/树冠核心/灯塔立柱为竖直圆柱，灯塔灯头为竖直面板）
  if (extras) {
    for (const [x, y, sc] of extras.trees) {
      const k = extras.treeScale(sc);
      const zg = terrain.z(x, y) - TERRAIN_SINK;
      walls.push(mkPost(x, y, TREE_TRUNK_R_M * k, zg - 0.5, zg + TREE_TRUNK_TOP_M * k, "tree"));
      walls.push(mkPost(x, y, TREE_CORE_R_M * k, zg + TREE_TRUNK_TOP_M * k, zg + TREE_CROWN_TOP_M * k, "tree"));
    }
    for (const [x, y, yaw] of extras.masts) {
      const zg = terrain.z(x, y) - TERRAIN_SINK;
      walls.push(mkPost(x, y, MAST_POLE_R_M, zg - 0.5, zg + MAST_HEAD_Z0_M, "mast"));
      // 灯头面板垂直于朝向（yaw 为指向赛道的方位角），宽 10 m；厚 4 m 用前后两块面板近似
      const tx = Math.cos(yaw), ty = -Math.sin(yaw), fx = Math.sin(yaw), fy = Math.cos(yaw);
      const hw = MAST_HEAD_W_M / 2;
      for (const off of [-2, 2]) {
        const cx = x + fx * off, cy = y + fy * off;
        walls.push(mkWall(cx - tx * hw, cy - ty * hw, cx + tx * hw, cy + ty * hw, zg + MAST_HEAD_Z0_M, zg + MAST_HEAD_Z1_M, false, "mast"));
      }
    }
  }
  const wallGrid = buildWallGrid(walls, ds.terrainMeta.bounds);
  return { walls, wallGrid, standGroups, wedges, roofs, terrain, terrainMaxZ: ds.terrainMeta.z_max_m };
}

export interface SeatRef { stand: Grandstand; sec: Section; row: number; seat: number; }

export interface VisResult {
  eye: [number, number, number];
  state: Uint8Array; // 0 不可见，1 可见，2 隔网可见
  reason: (BlockReason | null)[];
  weights: Float64Array; // 每个采样点代表的赛道长度
  segments: Segment[];
  fenceSegments: Segment[];
  visibleLength: number;
  fenceLength: number;
  /** 400 m 以内的可见长度：超过 400 m 的赛道在实地只是远处的细线，单列以免高估 */
  nearLength: number;
  lapLength: number;
  reasonLength: Partial<Record<BlockReason, number>>;
  nearestDist: number;
  farthestDist: number;
  cornersSeen: string[];
  ms: number;
}

export interface Segment {
  i0: number; i1: number; // 含端点，可跨越首尾
  sStart: number; sEnd: number;
  length: number;
  fenceLength: number;
  startLabel: string; endLabel: string;
  corners: string[];
}

export function trackTargets(track: Track): Float64Array {
  const n = track.centerline.length;
  const t = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const p = track.centerline[i];
    t[i * 3] = p[0]; t[i * 3 + 1] = p[1]; t[i * 3 + 2] = p[2] + TARGET_HEIGHT_M;
  }
  return t;
}

export function trackWeights(track: Track): Float64Array {
  const n = track.s_m.length;
  const w = new Float64Array(n);
  const total = loopLength(track);
  for (let i = 0; i < n; i++) {
    const sPrev = i === 0 ? track.s_m[n - 1] - total : track.s_m[i - 1];
    const sNext = i === n - 1 ? total : track.s_m[i + 1];
    w[i] = (sNext - sPrev) / 2;
  }
  return w;
}

export function loopLength(track: Track): number {
  const n = track.centerline.length;
  const a = track.centerline[n - 1], b = track.centerline[0];
  return track.s_m[n - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** 射线 P→Q 与竖直墙的相交：返回 t（0..1）或 -1。 */
function hitWall(px: number, py: number, qx: number, qy: number, w: Wall): number {
  const rx = qx - px, ry = qy - py;
  if (w.r > 0) {
    // 射线与竖直圆柱：取最近点，水平距离 < r 即视为穿过（返回进入点 t）
    const L2 = rx * rx + ry * ry;
    if (L2 < 1e-9) return -1;
    const tc = ((w.ax - px) * rx + (w.ay - py) * ry) / L2;
    const ex = px + rx * tc - w.ax, ey = py + ry * tc - w.ay;
    const d2 = ex * ex + ey * ey;
    if (d2 >= w.r * w.r) return -1;
    const t = tc - Math.sqrt((w.r * w.r - d2) / L2);
    if (t <= 1e-4 || t >= 1 - 1e-4) return -1;
    return t;
  }
  const sx = w.bx - w.ax, sy = w.by - w.ay;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return -1;
  const ox = w.ax - px, oy = w.ay - py;
  const t = (ox * sy - oy * sx) / den;
  const u = (ox * ry - oy * rx) / den;
  if (t <= 1e-4 || t >= 1 - 1e-4 || u < 0 || u > 1) return -1;
  return t;
}

export function castRay(
  occ: Occluders, eye: [number, number, number], q: [number, number, number],
  own: SeatRef | null, frontRow: boolean,
): { state: 0 | 1 | 2; reason: BlockReason | null } {
  const [px, py, pz] = eye;
  const [qx, qy, qz] = q;
  const dz = qz - pz;
  const minx = Math.min(px, qx), maxx = Math.max(px, qx), miny = Math.min(py, qy), maxy = Math.max(py, qy);
  const minRayZ = Math.min(pz, qz), maxRayZ = Math.max(pz, qz);
  let fenced = false;

  // 1. 前排观众头部高度线（前一排：本分区上一排，或前一排带的最后一排）
  const fr = frontRow && own ? rowInFront(own.stand, own.sec, own.row) : null;
  if (fr && own) {
    const f = sectionFrame(own.stand, own.sec);
    const dP = (px - f.from[0]) * f.back[0] + (py - f.from[1]) * f.back[1];
    const dQ = (qx - f.from[0]) * f.back[0] + (qy - f.from[1]) * f.back[1];
    const ff = sectionFrame(own.stand, fr.sec);
    const dHead = rowSetback(fr.sec, fr.row) + (ff.from[0] - f.from[0]) * f.back[0] + (ff.from[1] - f.from[1]) * f.back[1];
    if (dP !== dQ) {
      const t = (dHead - dP) / (dQ - dP);
      if (t > 0 && t < 1) {
        const x = px + (qx - px) * t, y = py + (qy - py) * t;
        const u = (x - f.from[0]) * f.dir[0] + (y - f.from[1]) * f.dir[1];
        const inStand = (u >= 0 && u <= f.len) || pointInPoly(x, y, own.stand.footprint);
        const zHead = rowSeatZ(own.stand, fr.sec, fr.row) + EYE_HEIGHT_M + 0.1;
        if (inStand && pz + dz * t < zHead) return { state: 0, reason: "heads" };
      }
    }
  }

  // 2. 墙、遮挡物、建筑立面（2D 网格 DDA 前后向遍历，命中首个不透明遮挡即刻返回）
  const g = occ.wallGrid;
  if (++g.stamp >= 0x7fffffff) { g.seen.fill(0); g.stamp = 1; }
  const stamp = g.stamp;
  const seen = g.seen;
  const walls = occ.walls;
  const dx = qx - px, dy = qy - py;
  let gx = Math.max(0, Math.min(g.nx - 1, Math.floor((px - g.xmin) / g.cw)));
  let gy = Math.max(0, Math.min(g.ny - 1, Math.floor((py - g.ymin) / g.ch)));
  const endX = Math.max(0, Math.min(g.nx - 1, Math.floor((qx - g.xmin) / g.cw)));
  const endY = Math.max(0, Math.min(g.ny - 1, Math.floor((qy - g.ymin) / g.ch)));
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const tDeltaX = stepX !== 0 ? Math.abs(g.cw / dx) : Infinity;
  const tDeltaY = stepY !== 0 ? Math.abs(g.ch / dy) : Infinity;
  let tMaxX = stepX > 0 ? (g.xmin + (gx + 1) * g.cw - px) / dx : stepX < 0 ? (g.xmin + gx * g.cw - px) / dx : Infinity;
  let tMaxY = stepY > 0 ? (g.ymin + (gy + 1) * g.ch - py) / dy : stepY < 0 ? (g.ymin + gy * g.ch - py) / dy : Infinity;

  let bestOpaqueT = Infinity;
  let bestOpaqueReason: BlockReason | null = null;
  const maxSteps = g.nx + g.ny + 2;
  for (let s = 0; s < maxSteps; s++) {
    const cell = g.cells[gy * g.nx + gx];
    for (let k = 0; k < cell.length; k++) {
      const wi = cell[k];
      if (seen[wi] === stamp) continue;
      seen[wi] = stamp;
      const w = walls[wi];
      if (w.z1 < minRayZ || w.z0 > maxRayZ || w.maxx < minx || w.minx > maxx || w.maxy < miny || w.miny > maxy) continue;
      const t = hitWall(px, py, qx, qy, w);
      if (t < 0) continue;
      const z = pz + dz * t;
      if (z >= w.z0 && z <= w.z1) {
        if (w.porous) fenced = true;
        else if (t < bestOpaqueT) { bestOpaqueT = t; bestOpaqueReason = w.reason; }
      }
    }
    const tNext = tMaxX < tMaxY ? tMaxX : tMaxY;
    if (bestOpaqueReason && bestOpaqueT <= tNext + 1e-6) return { state: 0, reason: bestOpaqueReason };
    if (gx === endX && gy === endY) break;
    if (tNext > 1.0001) break;
    if (tMaxX < tMaxY) {
      tMaxX += tDeltaX; gx += stepX;
      if (gx < 0 || gx >= g.nx) break;
    } else {
      tMaxY += tDeltaY; gy += stepY;
      if (gy < 0 || gy >= g.ny) break;
    }
  }
  if (bestOpaqueReason) return { state: 0, reason: bestOpaqueReason };

  // 3. 看台楔形体（先按看台总包围盒剔除，再逐分区检测）
  for (const sg of occ.standGroups) {
    if (sg.maxx < minx || sg.minx > maxx || sg.maxy < miny || sg.miny > maxy || minRayZ > sg.maxz || maxRayZ < sg.minz) continue;
    for (const wd of sg.wedges) {
      if (wd.maxx < minx || wd.minx > maxx || wd.maxy < miny || wd.miny > maxy || minRayZ > wd.maxz || maxRayZ < wd.minz) continue;
      const uP = (px - wd.fx) * wd.dx + (py - wd.fy) * wd.dy;
      const dP = (px - wd.fx) * wd.bx + (py - wd.fy) * wd.by;
      const uQ = (qx - wd.fx) * wd.dx + (qy - wd.fy) * wd.dy;
      const dQ = (qx - wd.fx) * wd.bx + (qy - wd.fy) * wd.by;
      let t0 = 0, t1 = 1;
      const du = uQ - uP, dd = dQ - dP;
      const clip = (p: number, qv: number) => {
        if (p === 0) return qv >= 0;
        const r = qv / p;
        if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
        else { if (r < t0) return false; if (r < t1) t1 = r; }
        return true;
      };
      if (!(clip(-du, uP) && clip(du, wd.len - uP) && clip(-dd, dP - wd.dStart) && clip(dd, wd.dmax - dP))) continue;
      if (t1 <= t0) continue;
      const steps = Math.max(4, Math.min(40, Math.ceil(Math.abs(dd * (t1 - t0)) / (wd.sec.row_depth_m * 0.5))));
      for (let k = 0; k <= steps; k++) {
        const t = t0 + ((t1 - t0) * k) / steps;
        if (t < 0.002) continue;
        const d = dP + dd * t;
        const zr = pz + dz * t;
        const top = wedgeHeight(wd.stand, wd.sec, d);
        if (zr < top - 0.02 && (!wd.slab || zr > wedgeBottom(wd.stand, wd.sec, d))) return { state: 0, reason: "stand" };
      }
    }
  }

  // 4. 顶棚与悬空跨赛道连廊水平板
  for (const rf of occ.roofs) {
    if (dz === 0 || rf.z < minRayZ || rf.z > maxRayZ) continue;
    const t = (rf.z - pz) / dz;
    if (t <= 1e-4 || t >= 1 - 1e-4) continue;
    const x = px + dx * t, y = py + dy * t;
    if (x < rf.minx || x > rf.maxx || y < rf.miny || y > rf.maxy) continue;
    if (pointInPoly(x, y, rf.poly)) return { state: 0, reason: rf.reason };
  }

  // 5. 地形（仅在射线高度低于全场最高地形处步进采样，数学上无损跳过高空段）
  if (minRayZ < occ.terrainMaxZ) {
    const dist = Math.hypot(dx, dy);
    const step = 6;
    const n = Math.floor(dist / step);
    if (n > 1) {
      let kStart = 1, kEnd = n - 1;
      if (pz >= occ.terrainMaxZ && dz < 0) {
        const tEnter = (occ.terrainMaxZ - pz) / dz;
        kStart = Math.max(1, Math.floor((tEnter * dist) / step));
      } else if (qz >= occ.terrainMaxZ && dz > 0) {
        const tExit = (occ.terrainMaxZ - pz) / dz;
        kEnd = Math.min(n - 1, Math.ceil((tExit * dist) / step));
      }
      for (let k = kStart; k <= kEnd; k++) {
        const dAlong = k * step;
        if (dAlong < 3 || dist - dAlong < 3) continue;
        const t = dAlong / dist;
        const z = pz + dz * t;
        if (z < occ.terrain.z(px + dx * t, py + dy * t) - 0.05) return { state: 0, reason: "terrain" };
      }
    }
  }
  return { state: fenced ? 2 : 1, reason: null };
}

function circDelta(a: number, b: number, L: number): number {
  let d = a - b;
  while (d > L / 2) d -= L;
  while (d < -L / 2) d += L;
  return d;
}

export function describeS(track: Track, s: number, L: number): string {
  const marks = [{ id: "起终点线", s_m: track.start_finish?.s_m ?? 0 }, ...track.corners];
  let best = marks[0], bd = Infinity;
  for (const m of marks) {
    const d = circDelta(s, m.s_m, L);
    if (Math.abs(d) < Math.abs(bd)) { bd = d; best = m; }
  }
  if (Math.abs(bd) < 25) return `${best.id} 处`;
  return `${best.id}${bd > 0 ? " 后 " : " 前 "}${Math.round(Math.abs(bd))} m`;
}

function cornersIn(track: Track, sStart: number, sEnd: number, L: number): string[] {
  const span = ((sEnd - sStart) % L + L) % L;
  return track.corners
    .map((c) => ({ id: c.id, off: ((c.s_m - sStart) % L + L) % L }))
    .filter((x) => x.off <= span)
    .sort((a, b) => a.off - b.off)
    .map((x) => x.id);
}

function runs(state: Uint8Array, pred: (v: number) => boolean): [number, number][] {
  const n = state.length;
  const out: [number, number][] = [];
  let all = true;
  for (let i = 0; i < n; i++) if (!pred(state[i])) { all = false; break; }
  if (all) return [[0, n - 1]];
  let start = 0;
  while (pred(state[start])) start++;
  let cur = -1;
  for (let k = 1; k <= n; k++) {
    const i = (start + k) % n;
    const ok = k < n && pred(state[i]);
    if (ok && cur < 0) cur = i;
    if (!ok && cur >= 0) { out.push([cur, (i - 1 + n) % n]); cur = -1; }
  }
  return out;
}

export function computeVisibility(ds: Dataset, occ: Occluders, targets: Float64Array, weights: Float64Array, ref: SeatRef, eye: [number, number, number], frontRow: boolean): VisResult {
  const t0 = performance.now();
  const track = ds.track;
  const n = track.centerline.length;
  const L = loopLength(track);
  const state = new Uint8Array(n);
  const reason: (BlockReason | null)[] = new Array(n).fill(null);
  const reasonLength: Partial<Record<BlockReason, number>> = {};
  let visibleLength = 0, fenceLength = 0, nearLength = 0, nearest = Infinity, farthest = 0;
  const q: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    q[0] = targets[i * 3]; q[1] = targets[i * 3 + 1]; q[2] = targets[i * 3 + 2];
    const r = castRay(occ, eye, q, ref, frontRow);
    state[i] = r.state;
    reason[i] = r.reason;
    if (r.state > 0) {
      visibleLength += weights[i];
      if (r.state === 2) fenceLength += weights[i];
      const d = Math.hypot(q[0] - eye[0], q[1] - eye[1], q[2] - eye[2]);
      if (d <= 400) nearLength += weights[i];
      nearest = Math.min(nearest, d); farthest = Math.max(farthest, d);
    } else if (r.reason) reasonLength[r.reason] = (reasonLength[r.reason] ?? 0) + weights[i];
  }
  const mkSeg = ([i0, i1]: [number, number]): Segment => {
    let len = 0, fl = 0;
    for (let k = i0; ; k = (k + 1) % n) {
      len += weights[k];
      if (state[k] === 2) fl += weights[k];
      if (k === i1) break;
    }
    const sStart = track.s_m[i0], sEnd = track.s_m[i1];
    return { i0, i1, sStart, sEnd, length: len, fenceLength: fl, startLabel: describeS(track, sStart, L), endLabel: describeS(track, sEnd, L), corners: cornersIn(track, sStart, sEnd, L) };
  };
  const segments = runs(state, (v) => v > 0).map(mkSeg).sort((a, b) => b.length - a.length);
  const fenceSegments = runs(state, (v) => v === 2).map(mkSeg).sort((a, b) => b.length - a.length);
  const seen = new Set<string>();
  for (const s of segments) for (const c of s.corners) seen.add(c);
  const cornersSeen = track.corners.map((c) => c.id).filter((id) => seen.has(id));
  return {
    eye, state, reason, weights, segments, fenceSegments, visibleLength, fenceLength, nearLength, lapLength: L, reasonLength,
    nearestDist: Number.isFinite(nearest) ? nearest : 0, farthestDist: farthest, cornersSeen, ms: performance.now() - t0,
  };
}

/** 将弯道 ID（如 "T1"）转为纯数字编号或原名。 */
function cornerNum(id: string): number | null {
  const m = /^T(\d+)$/i.exec(id.trim());
  return m ? parseInt(m[1], 10) : null;
}

/** 用自然中文描述单个可见路段（如“1～3 号组合弯”“起终点主直道”“13～14 号弯间长直道”）。 */
function describeSegmentBrief(track: Track, seg: Segment, L: number): string {
  const cs = seg.corners;
  const wrapsSf = seg.sStart > seg.sEnd + 1;
  if (cs.length >= 2) {
    const nums = cs.map(cornerNum);
    if (nums.every((n): n is number => n !== null)) {
      // 检查是否跨起终点线（例如 [16, 1] 或 [16, 1, 2, 3, 4]）
      let wrapIdx = -1;
      for (let i = 1; i < nums.length; i++) {
        if (nums[i] < nums[i - 1]) { wrapIdx = i; break; }
      }
      if (wrapIdx > 0) {
        const pre = nums.slice(0, wrapIdx);
        const post = nums.slice(wrapIdx);
        const preTxt = pre.length === 1 ? `${pre[0]} 号弯` : `${pre[0]}～${pre[pre.length - 1]} 号弯`;
        const postTxt = post.length === 1
          ? `${post[0]} 号弯`
          : post.length >= 3
            ? `${post[0]}～${post[post.length - 1]} 号组合弯`
            : `${post[0]}～${post[post.length - 1]} 号弯`;
        return `${preTxt}经主直道至 ${postTxt}`;
      }
      const first = nums[0], last = nums[nums.length - 1];
      const contiguous = nums.every((v, idx) => idx === 0 || v - nums[idx - 1] === 1);
      if (contiguous && first !== last) {
        return ` ${first}～${last} 号${cs.length >= 3 ? "组合弯" : "弯"}`.trim();
      }
      if (cs.length <= 3) return nums.map((n) => `${n} 号弯`).join("、");
      return `${first}～${last} 号弯一带`;
    }
    return `${cs[0]}～${cs[cs.length - 1]} 弯道段`;
  }
  if (cs.length === 1) {
    const n = cornerNum(cs[0]);
    const cname = n !== null ? `${n} 号弯` : cs[0];
    if (wrapsSf && seg.length >= 260) {
      return n === 1 ? `起终点主直道与 1 号弯` : `${cname}与起终点主直道`;
    }
    return seg.length >= 280 ? `${cname}及相邻直道` : cname;
  }
  // 无弯道编号经过：判断是否为起终点主直道或两弯之间的直道
  const sf = track.start_finish?.s_m ?? 0;
  const midS = ((seg.sStart + (((seg.sEnd - seg.sStart) % L + L) % L) * 0.5) % L + L) % L;
  const dSfStart = circDelta(seg.sStart, sf, L);
  const dSfEnd = circDelta(seg.sEnd, sf, L);
  const dSfMid = circDelta(midS, sf, L);
  if ((dSfStart <= 40 && dSfEnd >= -40) || Math.abs(dSfMid) < 150) return "起终点主直道";
  if (dSfMid >= -480 && dSfMid < -80) return "主直道后半段";
  if (dSfMid > 80 && dSfMid <= 420) return "主直道前半段";

  if (track.corners.length >= 2) {
    const sorted = [...track.corners].sort((a, b) => a.s_m - b.s_m);
    let prev = sorted[sorted.length - 1], next = sorted[0];
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].s_m <= midS) {
        prev = sorted[i];
        next = sorted[(i + 1) % sorted.length];
      }
    }
    const pn = cornerNum(prev.id), nn = cornerNum(next.id);
    if (pn !== null && nn !== null) {
      return seg.length >= 380 ? `${pn}～${nn} 号弯间长直道` : `${pn}～${nn} 号弯间直道`;
    }
    return `${prev.id}～${next.id} 间直道`;
  }
  return "前方直道段";
}

/** P0-3：根据可见性结果与单圈看车时长生成客观直白的一句话视野总结（供结果面板、分享卡片与社交摘要共用）。 */
export function summarizeVisibility(ds: Dataset, vis: VisResult, lapVisibleTimeSec = 0): string {
  if (vis.visibleLength < 5 || !vis.segments.length) {
    return "当前座位视线受阻，几乎看不到赛道路面。";
  }
  const L = vis.lapLength;
  const major = vis.segments.filter((s) => s.length >= 85);
  const picked = (major.length ? major : vis.segments).slice(0, 3);
  const phrases: string[] = [];
  for (const s of picked) {
    const p = describeSegmentBrief(ds.track, s, L);
    if (!phrases.includes(p)) phrases.push(p);
  }
  const joinPhrases =
    phrases.length === 1
      ? phrases[0]
      : phrases.length === 2
        ? `${phrases[0]}和 ${phrases[1]}`
        : `${phrases.slice(0, -1).join("、")}和 ${phrases[phrases.length - 1]}`;

  const pct = ((vis.visibleLength / L) * 100).toFixed(1);
  const fmtLen = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} 公里` : `${Math.round(m)} 米`);
  // 第二轮：以 400 m 内可见长度为主，全圈长度作为参考上限
  const lenTxt = `400 m 内 ${fmtLen(vis.nearLength)}（全圈参考上限 ${fmtLen(vis.visibleLength)}，${pct}%）`;
  const timeClause = lapVisibleTimeSec >= 0.5 ? `，单圈约 ${Math.round(lapVisibleTimeSec)} 秒能看到赛车` : "";
  let fenceClause = "";
  if (vis.fenceLength >= 20) {
    if (vis.fenceLength >= vis.visibleLength * 0.85) {
      fenceClause = `（主要隔着围网可见）`;
    } else {
      fenceClause = `；另有约 ${Math.round(vis.fenceLength)} 米隔着围网可见`;
    }
  }
  return `能看到 ${joinPhrases}，近景 ${lenTxt}${timeClause}${fenceClause}。`;
}

export interface ScreenViewInfo {
  visible: boolean;
  distM: number;
  angleDeg: number;
  label: string;
}

/** 评估当前座位能否无遮挡看到正对的大屏，并按距离与斜视角给出清晰度提示。 */
export function evaluateScreenView(ds: Dataset, occ: Occluders, ref: SeatRef, eye: [number, number, number]): ScreenViewInfo {
  const allScreens = [
    ...(ref.stand.screens ?? []),
    ...ds.stands.grandstands.filter((g) => g !== ref.stand).flatMap((g) => g.screens ?? []),
  ];
  let best: { dist: number; angleDeg: number; score: number } | null = null;
  for (const sc of allScreens) {
    const [cx, cy, cz] = sc.center;
    const vx = eye[0] - cx, vy = eye[1] - cy, vz = eye[2] - cz;
    const dist = Math.hypot(vx, vy, vz);
    if (dist < 5 || dist > 380) continue;
    const rad = (sc.facing_azimuth_deg * Math.PI) / 180;
    const nx = Math.sin(rad), ny = Math.cos(rad);
    const hDist = Math.hypot(vx, vy) || 1;
    const cosA = (vx * nx + vy * ny) / hDist;
    if (cosA < 0.22) continue; // 背对屏幕或角度过斜（>77°）不可读
    // 视线检测（目标点略向座位侧偏移 0.8 m，避免命中大屏自身的遮挡墙面）
    const target: [number, number, number] = [cx + nx * 0.8, cy + ny * 0.8, cz];
    const r = castRay(occ, eye, target, ref, false);
    if (r.state === 0) continue;
    const angleDeg = Math.round((Math.acos(Math.min(1, cosA)) * 180) / Math.PI);
    const score = dist / Math.max(0.3, cosA);
    if (!best || score < best.score) best = { dist, angleDeg, score };
  }
  if (!best) return { visible: false, distM: 0, angleDeg: 0, label: "无正对大屏" };
  const d = Math.round(best.dist);
  const quality = d <= 95 && best.angleDeg <= 35 ? "画面清晰" : d <= 165 && best.angleDeg <= 55 ? "可看清" : "偏远/斜角";
  return { visible: true, distM: d, angleDeg: best.angleDeg, label: `${d} m · 偏角 ${best.angleDeg}°（${quality}）` };
}
