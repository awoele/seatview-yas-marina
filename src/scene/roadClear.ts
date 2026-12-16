import type { Dataset } from "../types";

/**
 * 道路净空判定：把 road_network 的所有车行路、服务路、桥梁与隧道洞口段离散为线段并做 20 m 网格索引。
 * onRoad(x, y, extra) 在点落入任一道路半宽 + extra 范围内时返回 true，用于树木、灯塔、大屏立柱避让真实路面。
 */
export function makeRoadClearance(ds: Dataset): (x: number, y: number, extra?: number) => boolean {
  const rn = ds.features?.road_network;
  const segs: number[] = []; // ax, ay, bx, by, halfW
  const add = (line: [number, number][], hw: number): void => {
    for (let i = 0; i + 1 < line.length; i++) segs.push(line[i][0], line[i][1], line[i + 1][0], line[i + 1][1], hw);
  };
  for (const r of rn?.major ?? []) add(r.line, r.half_w);
  for (const r of rn?.minor ?? []) add(r.line, r.half_w);
  for (const r of rn?.bridges ?? []) add(r.line, r.half_w);
  // 第三轮：未入模的 OSM 车行道（停车场通道、沙土便道）虽不渲染，真实存在，树木也不该长在上面
  for (const r of rn?.excluded ?? []) add(r.line, r.half_w);
  for (const t of rn?.tunnels ?? []) {
    // 洞口外 20 m 范围为挡墙与坡道
    for (const end of t.portals) {
      const p = end === 0 ? t.line[0] : t.line[t.line.length - 1];
      const q = end === 0 ? t.line[1] : t.line[t.line.length - 2];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      segs.push(p[0] - ((q[0] - p[0]) / l) * 20, p[1] - ((q[1] - p[1]) / l) * 20, p[0] + ((q[0] - p[0]) / l) * 4, p[1] + ((q[1] - p[1]) / l) * 4, t.half_w + 1.5);
    }
  }
  const C = 20;
  const grid = new Map<number, number[]>();
  const key = (cx: number, cy: number): number => (cx + 4000) * 10000 + (cy + 4000);
  const nSeg = segs.length / 5;
  for (let s = 0; s < nSeg; s++) {
    const o = s * 5, pad = segs[o + 4] + 8;
    const x0 = Math.floor((Math.min(segs[o], segs[o + 2]) - pad) / C), x1 = Math.floor((Math.max(segs[o], segs[o + 2]) + pad) / C);
    const y0 = Math.floor((Math.min(segs[o + 1], segs[o + 3]) - pad) / C), y1 = Math.floor((Math.max(segs[o + 1], segs[o + 3]) + pad) / C);
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) {
      const k = key(cx, cy);
      let arr = grid.get(k);
      if (!arr) { arr = []; grid.set(k, arr); }
      arr.push(s);
    }
  }
  return (x: number, y: number, extra = 0): boolean => {
    const arr = grid.get(key(Math.floor(x / C), Math.floor(y / C)));
    if (!arr) return false;
    for (const s of arr) {
      const o = s * 5;
      const ax = segs[o], ay = segs[o + 1], ex = segs[o + 2] - ax, ey = segs[o + 3] - ay;
      const q = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
      const r = segs[o + 4] + extra;
      if ((x - ax - ex * q) ** 2 + (y - ay - ey * q) ** 2 < r * r) return true;
    }
    return false;
  };
}
