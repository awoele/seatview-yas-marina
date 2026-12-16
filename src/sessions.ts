/** 官方赛程场次与太阳位置计算。
 *  场次时间来自 F1 官方发布的 2026 阿布扎比站时间表（当地时间，UTC+4）：
 *  https://www.formula1.com/en/latest/article/formula-1-etihad-airways-abu-dhabi-grand-prix-2026.5mmDojxBdiltjPgeIxAKOq
 *  官方注明时间表可能调整。 */
export interface RaceSession {
  id: string;
  day: string;
  name: string;
  /** 年、月、日（当地日期） */
  date: [number, number, number];
  /** 当地时间，小数小时 */
  start: number;
  end: number;
}
export const TZ_HOURS = 4;
export const SESSIONS: RaceSession[] = [
  { id: "fp1", day: "周五", name: "一练", date: [2026, 12, 4], start: 13.5, end: 14.5 },
  { id: "fp2", day: "周五", name: "二练", date: [2026, 12, 4], start: 17, end: 18 },
  { id: "fp3", day: "周六", name: "三练", date: [2026, 12, 5], start: 14.5, end: 15.5 },
  { id: "q", day: "周六", name: "排位", date: [2026, 12, 5], start: 18, end: 19 },
  { id: "race", day: "周日", name: "正赛", date: [2026, 12, 6], start: 17, end: 19 },
];
export const SESSIONS_SOURCE = "F1 官方 2026 阿布扎比站时间表（当地时间）";

export function clockLabel(h: number): string {
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function dayOfYear(y: number, m: number, d: number): number {
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86400000) + 1;
}

/** 太阳方位角（自正北顺时针，度）与高度角（度）。
 *  采用 NOAA 太阳位置简化公式（赤纬与时差的傅里叶展开），未做大气折射修正，
 *  高度角误差约 0.1°–0.3°，接近地平线时折射会使太阳看起来再高约 0.5°。 */
export function solarPosition(
  date: [number, number, number], hourLocal: number, tzHours: number, latDeg: number, lonDeg: number,
): { azDeg: number; altDeg: number } {
  const n = dayOfYear(date[0], date[1], date[2]);
  const hourUTC = hourLocal - tzHours;
  const g = ((2 * Math.PI) / 365) * (n - 1 + (hourUTC - 12) / 24);
  const eqTime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
    + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const trueSolarMin = hourLocal * 60 + eqTime + 4 * lonDeg - 60 * tzHours;
  const ha = ((trueSolarMin / 4 - 180) * Math.PI) / 180;
  const lat = (latDeg * Math.PI) / 180;
  const sinAlt = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat)) + Math.PI;
  return { azDeg: (((az * 180) / Math.PI) % 360 + 360) % 360, altDeg: (alt * 180) / Math.PI };
}
