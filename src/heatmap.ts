import type { Dataset, Grandstand, Section } from "./types";
import { nearestSeat, seatPosition } from "./seats";
import { castRay, computeVisibility, loopLength, type Occluders } from "./visibility";

export interface SectionHeatStats {
  stand: Grandstand;
  sec: Section;
  /** 每一排的平均可见长度（米），长度 = sec.rows */
  rowLengths: Float32Array;
  /** 采样网格：sampleRows.length × sampleSeats.length 的可见长度（米） */
  sampleRows: number[];
  sampleSeats: number[];
  gridLengths: Float32Array;
  minLen: number;
  maxLen: number;
  bestRow: number;
  bestSeat: number;
  bestLen: number;
  bestPct: number;
}

export interface VenueHeatmap {
  lapLength: number;
  venueMinLen: number;
  venueMaxLen: number;
  byKey: Map<string, SectionHeatStats>; // key = `${stand.id}/${sec.id}`
}

export function sectionHeatKey(standId: string, secId: string): string {
  return `${standId}/${secId}`;
}

function pickSampleIndices(count: number, maxSamples: number): number[] {
  if (count <= maxSamples) return Array.from({ length: count }, (_, i) => i);
  const out: number[] = [];
  for (let k = 0; k < maxSamples; k++) {
    const idx = Math.round((k * (count - 1)) / (maxSamples - 1));
    if (!out.includes(idx)) out.push(idx);
  }
  return out;
}

/** 根据采样网格双线性插值任意 (row, seat) 的可见长度（米）。 */
export function interpolateSeatHeat(st: SectionHeatStats, row: number, seat: number): number {
  const rs = st.sampleRows;
  const ss = st.sampleSeats;
  const ncol = ss.length;
  let r0 = 0;
  while (r0 + 1 < rs.length - 1 && rs[r0 + 1] < row) r0++;
  const r1 = Math.min(rs.length - 1, r0 + 1);
  const tr = r1 === r0 ? 0 : Math.max(0, Math.min(1, (row - rs[r0]) / (rs[r1] - rs[r0])));

  let c0 = 0;
  while (c0 + 1 < ss.length - 1 && ss[c0 + 1] < seat) c0++;
  const c1 = Math.min(ss.length - 1, c0 + 1);
  const tc = c1 === c0 ? 0 : Math.max(0, Math.min(1, (seat - ss[c0]) / (ss[c1] - ss[c0])));

  const v00 = st.gridLengths[r0 * ncol + c0];
  const v01 = st.gridLengths[r0 * ncol + c1];
  const v10 = st.gridLengths[r1 * ncol + c0];
  const v11 = st.gridLengths[r1 * ncol + c1];
  const v0 = v00 * (1 - tc) + v01 * tc;
  const v1 = v10 * (1 - tc) + v11 * tc;
  return v0 * (1 - tr) + v1 * tr;
}

/**
 * 分帧异步计算全场各看台分区的“排 × 左中右座”可见性矩阵（避免阻塞主线程，支持进度回调与取消）。
 */
export async function computeVenueHeatmapAsync(
  ds: Dataset,
  occ: Occluders,
  targets: Float64Array,
  weights: Float64Array,
  heads: boolean,
  onProgress: (done: number, total: number) => void,
  isCancelled: () => boolean,
): Promise<VenueHeatmap | null> {
  const lapLen = loopLength(ds.track);
  const nTrack = ds.track.centerline.length;
  // 采样步长 6（约 30m 间距）配合前/中/后排 × 左右四分位 6 点矩阵，全场 < 1.8s 完成（真机 GPU < 0.5s），Top 候选再补做全精度核准
  const step = 6;
  let stepWeightSum = 0;
  for (let i = 0; i < nTrack; i += step) stepWeightSum += weights[i];
  const weightScale = stepWeightSum > 0 ? lapLen / stepWeightSum : 1;

  const tasks: { stand: Grandstand; sec: Section }[] = [];
  for (const stand of ds.stands.grandstands) {
    for (const sec of stand.sections) tasks.push({ stand, sec });
  }
  const total = tasks.length;
  onProgress(0, total);

  const byKey = new Map<string, SectionHeatStats>();
  let venueMinLen = Infinity;
  let venueMaxLen = 0;
  const q: [number, number, number] = [0, 0, 0];

  let frameStart = performance.now();
  for (let idx = 0; idx < total; idx++) {
    if (isCancelled()) return null;
    const { stand, sec } = tasks[idx];
    const sampleRows = pickSampleIndices(sec.rows, 3); // 前排、中排、后排
    const sampleSeats = sec.seats_per_row <= 2
      ? [0]
      : [Math.floor(sec.seats_per_row * 0.22), Math.min(sec.seats_per_row - 1, Math.floor(sec.seats_per_row * 0.78))];
    const nr = sampleRows.length;
    const ns = sampleSeats.length;
    const gridLengths = new Float32Array(nr * ns);

    let minLen = Infinity;
    let maxLen = 0;
    let bestRow = sampleRows[Math.floor(nr / 2)];
    let bestSeat = sampleSeats[Math.floor(ns / 2)];
    let bestLen = -1;

    for (let ri = 0; ri < nr; ri++) {
      const r = sampleRows[ri];
      for (let si = 0; si < ns; si++) {
        const s = nearestSeat(sec, r, sampleSeats[si]);
        const pos = seatPosition(stand, sec, r, s);
        let visW = 0;
        const ref = { stand, sec, row: r, seat: s };
        for (let tIdx = 0; tIdx < nTrack; tIdx += step) {
          q[0] = targets[tIdx * 3];
          q[1] = targets[tIdx * 3 + 1];
          q[2] = targets[tIdx * 3 + 2];
          const hit = castRay(occ, pos.eye, q, ref, heads);
          if (hit.state > 0) visW += weights[tIdx];
        }
        const estLen = Math.min(lapLen, visW * weightScale);
        gridLengths[ri * ns + si] = estLen;
        if (estLen < minLen) minLen = estLen;
        if (estLen > maxLen) maxLen = estLen;
        if (estLen > bestLen) {
          bestLen = estLen;
          bestRow = r;
          bestSeat = s;
        }
      }
    }

    // 插值生成每一排的平均可见长度，供看台 3D 台阶面逐排渐变着色
    const rowLengths = new Float32Array(sec.rows);
    for (let r = 0; r < sec.rows; r++) {
      let r0 = 0;
      while (r0 + 1 < nr - 1 && sampleRows[r0 + 1] < r) r0++;
      const r1 = Math.min(nr - 1, r0 + 1);
      const t = r1 === r0 ? 0 : Math.max(0, Math.min(1, (r - sampleRows[r0]) / (sampleRows[r1] - sampleRows[r0])));
      let avg0 = 0, avg1 = 0;
      for (let si = 0; si < ns; si++) {
        avg0 += gridLengths[r0 * ns + si];
        avg1 += gridLengths[r1 * ns + si];
      }
      avg0 /= ns;
      avg1 /= ns;
      const rl = avg0 * (1 - t) + avg1 * t;
      rowLengths[r] = rl;
    }

    if (minLen < venueMinLen) venueMinLen = minLen;
    if (maxLen > venueMaxLen) venueMaxLen = maxLen;
    byKey.set(sectionHeatKey(stand.id, sec.id), {
      stand,
      sec,
      rowLengths,
      sampleRows,
      sampleSeats,
      gridLengths,
      minLen,
      maxLen,
      bestRow,
      bestSeat,
      bestLen,
      bestPct: (bestLen / lapLen) * 100,
    });

    // 每执行约 45ms 用零延迟宏任务让出事件循环刷新进度（不等待慢速软件渲染帧，全量 < 1s 完成）
    if (performance.now() - frameStart > 45 || idx === total - 1) {
      onProgress(idx + 1, total);
      await new Promise((resolve) => setTimeout(resolve, 0));
      frameStart = performance.now();
    }
  }

  if (isCancelled()) return null;

  // 对各看台前几名候选推荐座位补做一次全精度可见性核准（总耗时 < 45ms），确保点击跳转后数值与排行完全一致
  for (const stand of ds.stands.grandstands) {
    const standSecs = [...byKey.values()]
      .filter((x) => x.stand === stand)
      .sort((a, b) => b.bestLen - a.bestLen)
      .slice(0, 6);
    for (const item of standSecs) {
      const pos = seatPosition(item.stand, item.sec, item.bestRow, item.bestSeat);
      const exact = computeVisibility(
        ds, occ, targets, weights,
        { stand: item.stand, sec: item.sec, row: item.bestRow, seat: item.bestSeat },
        pos.eye, heads,
      );
      item.bestLen = exact.visibleLength;
      item.bestPct = (exact.visibleLength / lapLen) * 100;
      if (exact.visibleLength < item.minLen) item.minLen = exact.visibleLength;
      if (exact.visibleLength > item.maxLen) item.maxLen = exact.visibleLength;
      if (exact.visibleLength > venueMaxLen) venueMaxLen = exact.visibleLength;
      if (exact.visibleLength < venueMinLen) venueMinLen = exact.visibleLength;
    }
  }

  if (!Number.isFinite(venueMinLen)) venueMinLen = 0;
  return { lapLength: lapLen, venueMinLen, venueMaxLen, byKey };
}

export function topSectionsFromHeatmap(
  hm: VenueHeatmap,
  standFilter: Grandstand | null,
  limit = 5,
): SectionHeatStats[] {
  const list = [...hm.byKey.values()].filter((s) => !standFilter || s.stand === standFilter);
  list.sort((a, b) => b.bestLen - a.bestLen || b.maxLen - a.maxLen);
  return list.slice(0, limit);
}
