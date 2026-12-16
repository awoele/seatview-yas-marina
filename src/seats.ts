// 座位生成规则（规范 2.6）：
// 每个分区沿 front_edge 从 from 到 to 排座，from 端为 1 号座；
// 第 r 排（从 0 开始）座面位置 = 前沿线向看台后方退 first_row_setback_m + r × row_depth_m，
// 高度 = base_z_m + first_row_z_m + r × row_rise_m；人眼 = 座面 + 1.2 m。
import type { Grandstand, Section } from "./types";

export const EYE_HEIGHT_M = 1.2;
/** 规范未定义过道宽度，前端取 1.0 m（见交付说明）。 */
export const AISLE_WIDTH_M = 1.0;
/** 座面以下的台阶面（前端视觉用）。 */
export const SEAT_HEIGHT_M = 0.45;

export interface SectionFrame {
  from: [number, number];
  dir: [number, number]; // 沿前沿线（from → to）单位向量
  back: [number, number]; // 远离赛道的单位向量
  len: number;
  seatU: number[]; // 每个座位（0 起）沿前沿线的距离
}

export function facingVector(azDeg: number): [number, number] {
  const a = (azDeg * Math.PI) / 180;
  return [Math.sin(a), Math.cos(a)]; // 东、北分量
}

const frameCache = new WeakMap<Section, SectionFrame>();

export function sectionFrame(stand: Grandstand, sec: Section): SectionFrame {
  const c = frameCache.get(sec);
  if (c) return c;
  const [fx, fy] = sec.front_edge.from;
  const [tx, ty] = sec.front_edge.to;
  const len = Math.hypot(tx - fx, ty - fy) || 1;
  const dir: [number, number] = [(tx - fx) / len, (ty - fy) / len];
  // 后方 = from→to 的右手侧（from 为面向赛道时的左手端，规范 2.6 / 任务 2 约定）。
  // 若数据给了朝向（分区级 facing_azimuth_deg 优先，U 形看台各分区朝向不同），且与右手侧矛盾，则以朝向为准。
  let back: [number, number] = [dir[1], -dir[0]];
  const az = Number.isFinite(sec.facing_azimuth_deg as number) ? (sec.facing_azimuth_deg as number) : stand.facing_azimuth_deg;
  if (Number.isFinite(az)) {
    const face = facingVector(az);
    if (back[0] * face[0] + back[1] * face[1] > 0) back = [-dir[1], dir[0]];
  }
  // 官方选座数据（row_ranges）下，过道就是座位号的空缺，不再额外插入过道宽度
  const aisles = sec.row_ranges ? [] : (sec.aisles_after_seat ?? []).slice().sort((a, b) => a - b);
  const n = sec.seats_per_row;
  const w = sec.seat_width_m;
  const blockW = n * w + aisles.length * AISLE_WIDTH_M;
  const off0 = (len - blockW) / 2; // 座位块在前沿线上居中
  const seatU: number[] = [];
  for (let i = 0; i < n; i++) {
    const nA = aisles.filter((a) => a <= i).length; // 座位号 i+1 之前的过道数
    seatU.push(off0 + nA * AISLE_WIDTH_M + (i + 0.5) * w);
  }
  const f: SectionFrame = { from: [fx, fy], dir, back, len, seatU };
  frameCache.set(sec, f);
  return f;
}

export function rowSetback(sec: Section, r: number): number {
  return sec.first_row_setback_m + r * sec.row_depth_m;
}

/** 分区底面高程：默认 = 看台 base_z_m；启用“地形底面临时校正”时为该分区前沿线中点的地形高度。 */
export function secBase(stand: Grandstand, sec: Section): number {
  return sec._base_z ?? stand.base_z_m;
}

/** 分区混凝土地座贴地参考高程（优先用数据记录的当地地面高程，避免坡地看台底座悬空）。 */
export function secGround(stand: Grandstand, sec: Section): number {
  return sec.ground_z_m ?? sec._base_z ?? stand.base_z_m;
}

export function rowSeatZ(stand: Grandstand, sec: Section, r: number): number {
  return secBase(stand, sec) + sec.first_row_z_m + r * sec.row_rise_m;
}

export interface SeatPos {
  x: number;
  y: number;
  z: number; // 座面
  eye: [number, number, number];
}

/** 第 r 排第 i 列（0 起）是否有座位。没有 row_ranges 的分区每一列都有座位。 */
export function seatExists(sec: Section, r: number, i: number): boolean {
  if (i < 0 || i >= sec.seats_per_row) return false;
  const rr = sec.row_ranges?.[r];
  if (!rr) return true;
  const n = i + 1;
  for (const [a, b] of rr) if (n >= a && n <= b) return true;
  return false;
}
/** 第 r 排的座位数。 */
export function rowSeatCount(sec: Section, r: number): number {
  const rr = sec.row_ranges?.[r];
  if (!rr) return sec.seats_per_row;
  let n = 0;
  for (const [a, b] of rr) n += b - a + 1;
  return n;
}
/** 分区座位总数。 */
export function sectionSeatCount(sec: Section): number {
  if (!sec.row_ranges) return sec.rows * sec.seats_per_row;
  let n = 0;
  for (let r = 0; r < sec.rows; r++) n += rowSeatCount(sec, r);
  return n;
}
/** 第 r 排里离位置 i 最近的真实座位索引。 */
/** 第 r 排第 i 列（0 起）座位的票面座位号。 */
export function seatNumber(sec: Section, r: number, i: number): number {
  const n = i + 1;
  const rr = sec.row_ranges?.[r];
  if (rr) for (const [a, b, no] of rr) if (n >= a && n <= b) return (no ?? a) + (n - a);
  return n;
}
/** 票面座位号 → 列（0 起）；这一排没有这个座位号时返回 -1。 */
export function seatIndexFromNumber(sec: Section, r: number, no: number): number {
  const rr = sec.row_ranges?.[r];
  if (!rr) return no >= 1 && no <= sec.seats_per_row ? no - 1 : -1;
  for (const [a, b, f] of rr) {
    const first = f ?? a;
    if (no >= first && no <= first + (b - a)) return a - 1 + (no - first);
  }
  return -1;
}
/** 第 r 排票面座位号的最小值与最大值。 */
export function rowNumberRange(sec: Section, r: number): [number, number] {
  const rr = sec.row_ranges?.[r];
  if (!rr || !rr.length) return [1, sec.seats_per_row];
  let lo = Infinity, hi = -Infinity;
  for (const [a, b, f] of rr) { const first = f ?? a; lo = Math.min(lo, first); hi = Math.max(hi, first + (b - a)); }
  return [lo, hi];
}
/** 票面座位号最接近 no 的座位所在列（0 起）。 */
export function nearestSeatByNumber(sec: Section, r: number, no: number): number {
  const exact = seatIndexFromNumber(sec, r, no);
  if (exact >= 0) return exact;
  const rr = sec.row_ranges?.[r];
  if (!rr || !rr.length) return Math.max(0, Math.min(sec.seats_per_row - 1, no - 1));
  let best = rr[0][0] - 1, bd = Infinity;
  for (const [a, b, f] of rr) {
    const first = f ?? a, last = first + (b - a);
    const c = Math.max(first, Math.min(last, no));
    if (Math.abs(c - no) < bd) { bd = Math.abs(c - no); best = a - 1 + (c - first); }
  }
  return best;
}
/** 从第 i 列向左（dv<0）或向右（dv>0）走 |dv| 个座位，跨过过道空列；到头则停在最后一个座位。 */
export function stepSeat(sec: Section, r: number, i: number, dv: number): number {
  const dir = dv < 0 ? -1 : 1;
  let cur = i;
  for (let n = Math.abs(dv); n > 0; n--) {
    let j = cur + dir;
    while (j >= 0 && j < sec.seats_per_row && !seatExists(sec, r, j)) j += dir;
    if (j < 0 || j >= sec.seats_per_row) break;
    cur = j;
  }
  return cur;
}
export function nearestSeat(sec: Section, r: number, i: number): number {
  i = Math.max(0, Math.min(sec.seats_per_row - 1, i));
  const rr = sec.row_ranges?.[r];
  if (!rr || !rr.length) return i;
  const n = i + 1;
  let best = rr[0][0], bd = Infinity;
  for (const [a, b] of rr) {
    const c = Math.max(a, Math.min(b, n));
    if (Math.abs(c - n) < bd) { bd = Math.abs(c - n); best = c; }
  }
  return best - 1;
}
/** r：排索引（0 起）；i：座位索引（0 起，= 座位号 - 1）。 */
export function seatPosition(stand: Grandstand, sec: Section, r: number, i: number): SeatPos {
  const f = sectionFrame(stand, sec);
  const d = rowSetback(sec, r);
  const u = f.seatU[Math.max(0, Math.min(f.seatU.length - 1, i))];
  const x = f.from[0] + f.dir[0] * u + f.back[0] * d;
  const y = f.from[1] + f.dir[1] * u + f.back[1] * d;
  const z = rowSeatZ(stand, sec, r);
  return { x, y, z, eye: [x, y, z + EYE_HEIGHT_M] };
}

export function rowLabel(sec: Section, r: number): string {
  return sec.row_labels?.[r] ?? String(r + 1);
}

export function rowIndexFromLabel(sec: Section, label: string): number {
  const t = label.trim();
  if (sec.row_labels) {
    const k = sec.row_labels.indexOf(t);
    if (k >= 0) return k;
  }
  const n = parseInt(t, 10);
  return Number.isFinite(n) ? n - 1 : -1;
}

export function sectionStatus(stand: Grandstand, sec: Section): string {
  if (sec.status) return sec.status;
  const order = ["参数估算", "照片校正", "现场实测"];
  const cs = (sec.sources ?? []).map((s) => s.confidence).filter((c) => order.includes(c));
  if (!cs.length) return stand.status;
  // 分区可信度取其各字段中最低的一档
  return cs.reduce((a, b) => (order.indexOf(a) <= order.indexOf(b) ? a : b));
}

// ---------------------------------------------------------------------------
// 排带叠放（同一号区的不同排带是不同 section，例如 17A/17B/17C/17D）
// 规范只定义了单个分区的座位规则。多个分区共用同一条前沿线、前后上下叠放时，
// 前端按以下约定处理（见交付说明）：
//  1) 实体起点：同一前沿线上最靠前的排带从前沿线（d=0）起算；其余排带从自己第 0 排前缘起算，
//     不再把前方空间当成实体。
//  2) 悬挑楼板：若某排带正下方（平面重叠）有更低的排带，则把它当作厚 SLAB_THICKNESS_M 的楼板
//     （台阶面以下 1.5 m 为楼板底），否则从地面起实心。
//  3) 前排：第 0 排前面一排 = 同一前沿线上紧挨在前面的排带的最后一排。
// ---------------------------------------------------------------------------
export const SLAB_THICKNESS_M = 1.5;

export interface StackInfo {
  dStart: number; // 实体起点（后退距离）
  slab: boolean; // 是否为悬挑楼板
  frontSec: Section | null; // 紧挨在前面的排带
}

export function rowFrontLip(sec: Section, r: number): number {
  return rowSetback(sec, r) - 0.6 * sec.row_depth_m;
}
export function sectionBackD(sec: Section): number {
  return rowSetback(sec, sec.rows - 1) + 0.4 * sec.row_depth_m + 0.3;
}

const stackCache = new WeakMap<Section, StackInfo>();

/** a、b 是否在同一条前沿线上（方向一致、前沿线重合、沿线方向重叠）。 */
function sameFrame(st: Grandstand, a: Section, b: Section): boolean {
  const fa = sectionFrame(st, a), fb = sectionFrame(st, b);
  // 弯道处上下层分区各自取弦，方向与前沿线位置会有几度、几米的差别；容差过严会把上层当成落地实心体，埋住下层座位
  if (fa.dir[0] * fb.dir[0] + fa.dir[1] * fb.dir[1] < 0.9) return false;
  const off = (fb.from[0] - fa.from[0]) * fa.back[0] + (fb.from[1] - fa.from[1]) * fa.back[1];
  if (Math.abs(off) > 6.0) return false;
  const u0 = (fb.from[0] - fa.from[0]) * fa.dir[0] + (fb.from[1] - fa.from[1]) * fa.dir[1];
  const u1 = u0 + fb.len;
  const ov = Math.min(fa.len, u1) - Math.max(0, u0);
  return ov > 0.3 * Math.min(fa.len, fb.len);
}

export function stackInfo(st: Grandstand, sec: Section): StackInfo {
  const c = stackCache.get(sec);
  if (c) return c;
  const peers = st.sections.filter((o) => o !== sec && sameFrame(st, sec, o));
  const isFront = !peers.some((o) => o.first_row_setback_m < sec.first_row_setback_m - 1e-6);
  const dStart = isFront ? 0 : rowFrontLip(sec, 0);
  const d0 = rowFrontLip(sec, 0), d1 = sectionBackD(sec);
  const z0 = rowSeatZ(st, sec, 0);
  const slab = peers.some((o) => {
    const od0 = rowFrontLip(o, 0), od1 = sectionBackD(o);
    const overlap = Math.min(d1, od1) - Math.max(d0, od0) > 0.5;
    return overlap && rowSeatZ(st, o, o.rows - 1) + EYE_HEIGHT_M < z0;
  });
  let frontSec: Section | null = null;
  let best = -Infinity;
  for (const o of peers) {
    const dl = rowSetback(o, o.rows - 1);
    if (dl < sec.first_row_setback_m - 0.1 && rowSeatZ(st, o, o.rows - 1) <= z0 && dl > best) { best = dl; frontSec = o; }
  }
  const info = { dStart, slab, frontSec };
  stackCache.set(sec, info);
  return info;
}

/** 座位 (sec, r) 前面一排：同分区上一排，或前一排带的最后一排；没有则为 null。 */
export function rowInFront(st: Grandstand, sec: Section, r: number): { sec: Section; row: number } | null {
  if (r > 0) return { sec, row: r - 1 };
  const f = stackInfo(st, sec).frontSec;
  return f ? { sec: f, row: f.rows - 1 } : null;
}

export interface AisleInfo {
  /** 本排座位数 */
  rowSeats: number;
  /** 面向赛道时，右手边 / 左手边到最近楼梯过道之间隔着几个座位；null 表示官方图上这一侧没有画出过道 */
  right: number | null;
  left: number | null;
}
/** 同一层、端点相距不到 0.8 m 的相邻分区（两区的座位连在一起）。side: "from" = 列号小的一端。 */
function abuttingSection(stand: Grandstand, sec: Section, side: "from" | "to"): { next: Section | null; open: boolean } {
  const p = sec.front_edge[side];
  const other = side === "from" ? "to" : "from";
  let near = Infinity;
  for (const t of stand.sections) {
    if (t === sec || t.tier !== sec.tier) continue;
    const q = t.front_edge[other];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < 0.8) return { next: t, open: false };
    if (d < near) near = d;
  }
  // 12 m 以内还有同层分区：两区之间是楼梯或出入口空档；否则是看台尽头，官方图没有给出信息
  return { next: null, open: near < 12 };
}
/** 从官方座位网格数出座位到两侧最近楼梯过道隔着几个座位。座位号 1 在面向赛道时的右手边，所以列号减小的方向是右。 */
export function aisleInfo(stand: Grandstand, sec: Section, r: number, i: number): AisleInfo | null {
  if (!sec.row_ranges) return null;
  const label = rowLabel(sec, r);
  const walk = (dir: -1 | 1): number | null => {
    let cur = sec, row = r, j = i, count = 0;
    for (let guard = 0; guard < 400; guard++) {
      j += dir;
      if (j >= 0 && j < cur.seats_per_row) {
        if (seatExists(cur, row, j)) { count++; continue; }
        let k = j;
        while (k >= 0 && k < cur.seats_per_row && !seatExists(cur, row, k)) k += dir;
        const inside = k >= 0 && k < cur.seats_per_row;
        if (Math.abs(k - j) >= 2 || !inside) {
          if (inside || Math.abs(k - j) >= 2) return count;      // 两列以上的空档就是楼梯过道
        }
        j = k - dir;                                              // 只空一列：不算过道，继续往前数
        if (inside) continue;
      }
      const nb = abuttingSection(stand, cur, dir < 0 ? "from" : "to");
      if (!nb.next) return nb.open ? count : null;
      const nr = (nb.next.row_labels ?? []).indexOf(label);
      if (nr < 0 || !nb.next.row_ranges) return null;
      cur = nb.next; row = nr; j = dir > 0 ? -1 : cur.seats_per_row;
    }
    return null;
  };
  return { rowSeats: rowSeatCount(sec, r), right: walk(-1), left: walk(1) };
}
