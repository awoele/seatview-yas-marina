/** 座位台账：以官方选座数据的“区-排”为单位，逐排计算视野、可见弯道、大屏与各场次日照。
 *  主办方用来做票档划分、受限视野标注与大屏补位；观众端用同一套口径显示单个座位的信息。 */
import type { Dataset, Grandstand, Section } from "./types";
import { rowLabel, rowSeatCount, seatExists, seatPosition, sectionFrame } from "./seats";
import { castRay, evaluateScreenView, loopLength, type Occluders } from "./visibility";
import { seatSunState, type SunState } from "./scene/atmosphere";
import { SESSIONS, TZ_HOURS, solarPosition } from "./sessions";

export interface LedgerRow {
  stand: Grandstand;
  sec: Section;
  row: number;
  label: string;
  seats: number;
  /** 票面座位号区间，如 "1–20, 21–34" 合并后的 "1–34" */
  seatNos: string;
  /** 本排中间那个座位的列（0 起），用于飞到该排查看 */
  midSeat: number;
  /** 三个采样座位可见赛道长度的平均值与最小值（米） */
  visLen: number;
  visMin: number;
  /** 视野长度在全场座位中的百分位（0–100，按座位数加权） */
  percentile: number;
  corners: string[];
  /** 有没有视线能看到任意一块大屏 */
  screen: boolean;
  /** 看得清：距离不超过 165 m 且偏角不超过 55°（与观众端“可看清”同一阈值，为本工具的经验设定） */
  screenClear: boolean;
  screenDist: number;
  screenAngle: number;
  /** 各官方场次开始时刻的日照状态，顺序同 SESSIONS */
  sun: SunState[];
  official: boolean;
}
export interface LedgerAgg {
  seats: number;
  rows: number;
  medianLen: number;
  minLen: number;
  maxLen: number;
  /** 能看清至少一块大屏的座位占比 */
  screenShare: number;
  /** 各场次开始时刻被太阳直射（含迎光）的座位占比 */
  sunShare: number[];
  /** 各场次开始时刻正面迎光的座位占比 */
  glareShare: number[];
}
export interface Ledger {
  rows: LedgerRow[];
  lapLength: number;
  officialSeats: number;
  all: LedgerAgg;
  byStand: Map<string, LedgerAgg & { stand: Grandstand; official: boolean }>;
}

function weightedMedian(items: { v: number; w: number }[]): number {
  if (!items.length) return 0;
  const s = items.slice().sort((a, b) => a.v - b.v);
  const total = s.reduce((x, y) => x + y.w, 0);
  let acc = 0;
  for (const it of s) {
    acc += it.w;
    if (acc >= total / 2) return it.v;
  }
  return s[s.length - 1].v;
}

function aggregate(rows: LedgerRow[]): LedgerAgg {
  const seats = rows.reduce((s, r) => s + r.seats, 0) || 1;
  const share = (f: (r: LedgerRow) => boolean) => rows.reduce((s, r) => s + (f(r) ? r.seats : 0), 0) / seats;
  return {
    seats: rows.reduce((s, r) => s + r.seats, 0),
    rows: rows.length,
    medianLen: weightedMedian(rows.map((r) => ({ v: r.visLen, w: r.seats }))),
    minLen: rows.reduce((m, r) => Math.min(m, r.visLen), Infinity),
    maxLen: rows.reduce((m, r) => Math.max(m, r.visLen), 0),
    screenShare: share((r) => r.screenClear),
    sunShare: SESSIONS.map((_, k) => share((r) => r.sun[k] === "sun" || r.sun[k] === "glare")),
    glareShare: SESSIONS.map((_, k) => share((r) => r.sun[k] === "glare")),
  };
}

/** 一排的票面座位号区间文字。 */
export function seatNumberRanges(sec: Section, r: number): string {
  const rr = sec.row_ranges?.[r];
  if (!rr || !rr.length) return `1–${sec.seats_per_row}`;
  const runs: [number, number][] = [];
  for (const [a, b, f] of rr) {
    const first = f ?? a, last = first + (b - a);
    const prev = runs[runs.length - 1];
    if (prev && first === prev[1] + 1) prev[1] = last;
    else runs.push([first, last]);
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(", ");
}

export async function computeLedger(
  ds: Dataset, occ: Occluders, targets: Float64Array, weights: Float64Array,
  onProgress: (done: number, total: number) => void, isCancelled: () => boolean,
): Promise<Ledger | null> {
  const lapLen = loopLength(ds.track);
  const nTrack = ds.track.centerline.length;
  const step = 6; // 约 30 m 一个赛道采样点，与视野热力图同一口径
  let wsum = 0;
  for (let i = 0; i < nTrack; i += step) wsum += weights[i];
  const wScale = wsum > 0 ? lapLen / wsum : 1;
  // 每个弯道编号对应的赛道采样点
  const cornerIdx = ds.track.corners.map((c) => {
    let best = 0, bd = Infinity;
    for (let i = 0; i < nTrack; i++) {
      const d = Math.abs(ds.track.s_m[i] - c.s_m);
      if (d < bd) { bd = d; best = i; }
    }
    return { id: c.id, idx: best };
  });
  const { lat, lon } = ds.meta.origin;
  const suns = SESSIONS.map((s) => solarPosition(s.date, s.start, TZ_HOURS, lat, lon));

  const tasks: { stand: Grandstand; sec: Section; row: number }[] = [];
  for (const stand of ds.stands.grandstands) for (const sec of stand.sections) for (let r = 0; r < sec.rows; r++) tasks.push({ stand, sec, row: r });
  const rows: LedgerRow[] = [];
  const q: [number, number, number] = [0, 0, 0];
  let frameStart = performance.now();
  onProgress(0, tasks.length);
  for (let k = 0; k < tasks.length; k++) {
    if (isCancelled()) return null;
    const { stand, sec, row } = tasks[k];
    const cols: number[] = [];
    for (let i = 0; i < sec.seats_per_row; i++) if (seatExists(sec, row, i)) cols.push(i);
    if (!cols.length) continue;
    const picks = cols.length <= 2 ? [cols[0]] : [cols[Math.floor(cols.length * 0.15)], cols[Math.floor(cols.length * 0.5)], cols[Math.floor(cols.length * 0.85)]];
    const mid = picks[Math.floor(picks.length / 2)];
    let sum = 0, mn = Infinity;
    const cornerHits = new Map<string, number>();
    for (const seat of picks) {
      const eye = seatPosition(stand, sec, row, seat).eye;
      const ref = { stand, sec, row, seat };
      let visW = 0;
      for (let t = 0; t < nTrack; t += step) {
        q[0] = targets[t * 3]; q[1] = targets[t * 3 + 1]; q[2] = targets[t * 3 + 2];
        if (castRay(occ, eye, q, ref, false).state > 0) visW += weights[t];
      }
      const len = Math.min(lapLen, visW * wScale);
      sum += len;
      if (len < mn) mn = len;
      for (const c of cornerIdx) {
        q[0] = targets[c.idx * 3]; q[1] = targets[c.idx * 3 + 1]; q[2] = targets[c.idx * 3 + 2];
        if (castRay(occ, eye, q, ref, false).state > 0) cornerHits.set(c.id, (cornerHits.get(c.id) ?? 0) + 1);
      }
    }
    const need = picks.length >= 3 ? 2 : 1; // 三个采样座位中至少两个能看到，才记为本排可见
    const midRef = { stand, sec, row, seat: mid };
    const midEye = seatPosition(stand, sec, row, mid).eye;
    const scr = evaluateScreenView(ds, occ, midRef, midEye);
    const f = sectionFrame(stand, sec);
    const face: [number, number] = [-f.back[0], -f.back[1]];
    rows.push({
      stand, sec, row, label: rowLabel(sec, row),
      seats: rowSeatCount(sec, row), seatNos: seatNumberRanges(sec, row), midSeat: mid,
      visLen: sum / picks.length, visMin: mn, percentile: 0,
      corners: cornerIdx.filter((c) => (cornerHits.get(c.id) ?? 0) >= need).map((c) => c.id),
      screen: scr.visible, screenClear: scr.visible && scr.distM <= 165 && scr.angleDeg <= 55, screenDist: scr.distM, screenAngle: scr.angleDeg,
      sun: suns.map((s) => seatSunState(ds, occ, stand, sec, row, mid, face, s.azDeg, s.altDeg)),
      official: !!sec.row_ranges,
    });
    if (performance.now() - frameStart > 14) {
      onProgress(k + 1, tasks.length);
      await new Promise<void>((res) => setTimeout(res, 0));
      frameStart = performance.now();
    }
  }
  // 百分位：全场视野长度短于本排的座位占比
  const sorted = rows.slice().sort((a, b) => a.visLen - b.visLen);
  const total = sorted.reduce((s, r) => s + r.seats, 0) || 1;
  let acc = 0;
  for (const r of sorted) { r.percentile = (acc / total) * 100; acc += r.seats; }
  const byStand = new Map<string, LedgerAgg & { stand: Grandstand; official: boolean }>();
  for (const stand of ds.stands.grandstands) {
    const rs = rows.filter((r) => r.stand === stand);
    if (rs.length) byStand.set(stand.id, { ...aggregate(rs), stand, official: rs.every((r) => r.official) });
  }
  onProgress(tasks.length, tasks.length);
  return {
    rows, lapLength: lapLen,
    officialSeats: rows.reduce((s, r) => s + (r.official ? r.seats : 0), 0),
    all: aggregate(rows), byStand,
  };
}

export const SUN_TEXT: Record<SunState, string> = { sun: "日晒", glare: "迎光", shade: "遮荫", night: "日落后" };

export function ledgerCSV(l: Ledger): string {
  const esc = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["看台", "分区", "排", "票面座位号", "座位数", "座位数据来源", "可见赛道长度_米(均值)", "可见赛道长度_米(最小)", "占全圈_%", "全场百分位", "可见弯道", "能看清大屏", "最近可见大屏距离_米", "大屏偏角_度",
    ...SESSIONS.map((s) => `${s.day}${s.name}开始时日照`)];
  const lines = [head.map(esc).join(",")];
  for (const r of l.rows) {
    lines.push([
      r.stand.name, r.sec.id, r.label, r.seatNos, r.seats, r.official ? "官方选座数据" : "估算",
      Math.round(r.visLen), Math.round(r.visMin), ((r.visLen / l.lapLength) * 100).toFixed(1), r.percentile.toFixed(0),
      r.corners.join(" "), r.screenClear ? "是" : r.screen ? "偏远或斜角" : "看不到", r.screen ? Math.round(r.screenDist) : "", r.screen ? r.screenAngle : "",
      ...r.sun.map((s) => SUN_TEXT[s]),
    ].map(esc).join(","));
  }
  return "\ufeff" + lines.join("\r\n");
}

/** 观众端：某个可见长度在台账里的百分位。 */
export function ledgerPercentile(l: Ledger, len: number): number {
  let below = 0, total = 0;
  for (const r of l.rows) { total += r.seats; if (r.visLen < len) below += r.seats; }
  return total ? (below / total) * 100 : 0;
}

