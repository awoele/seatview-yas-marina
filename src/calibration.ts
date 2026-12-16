import type { Dataset, Grandstand, Section, ValidationPhotos } from "./types";
import { nearestSeat, rowIndexFromLabel, seatIndexFromNumber } from "./seats";

export type PhotoRef = ValidationPhotos["photos"][number];

export interface ResolvedCalibration {
  photo: PhotoRef;
  stand: Grandstand;
  sec: Section;
  row: number;
  seat: number;
  azDeg: number;
  pitchDeg: number;
  fovDeg?: number;
  timeOfDay?: number;
  localImage?: string;
  title: string;
  refsClean: string;
  deviationNote: string;
}

interface PresetOverride {
  standId: string;
  secId: string;
  row: number; // 0-indexed
  seat?: number; // 0-indexed
  azDeg: number;
  pitchDeg: number;
  fovDeg?: number;
  timeOfDay?: number;
  deviationNote: string;
}

/**
 * 亚斯码头赛道实拍对照机位（优先使用带 CC 授权的站内实拍图；具体排座未公开的标注为参考机位）。
 */
const PRESETS: Record<string, PresetOverride> = {
  YCC01: {
    standId: "YMC-NORTH",
    secId: "N-07",
    row: 1, // B 排
    azDeg: 187.5,
    pitchDeg: -2.5,
    fovDeg: 52,
    timeOfDay: 0.08,
    deviationNote: "2012 年 CC 实拍（2021 改建前 T5 入弯较窄）；可直观核对北看台两翼夹角、内场双大屏与远景 W 酒店方位",
  },
  YCC02: {
    standId: "YMC-SOUTH",
    secId: "S-02",
    row: 11, // M 排（下层后排，视线不被上层屋檐压顶）
    azDeg: 344.0,
    pitchDeg: 1.5,
    fovDeg: 50,
    timeOfDay: 0.06,
    deviationNote: "2010 年 CC 实拍（近处弯道在 2021 年已改建为高速弯）；可核对前方大屏、游艇码头、W 酒店与太阳塔相对方位",
  },
  YCC03: {
    standId: "YMC-SOUTH",
    secId: "S-08",
    row: 0, // A 排西端（靠近码头一侧，避免斜望被同层座椅遮挡）
    seat: 120,
    azDeg: 312.0,
    pitchDeg: -3.0,
    fovDeg: 48,
    timeOfDay: 0.85,
    deviationNote: "2010 年夜赛 CC 实拍；可核对左侧码头看台轮廓、弯道内场与夜赛灯光氛围",
  },
  YCC04: {
    standId: "YMC-MAIN",
    secId: "M-09",
    row: 0, // A 排前缘（避免被主看台同排座椅挡住起跑直道）
    seat: 55,
    azDeg: 251.5,
    pitchDeg: -2.0,
    fovDeg: 24,
    timeOfDay: 0.06,
    deviationNote: "2011 年长焦 CC 实拍；可核对起终点发车格、五红灯龙门架与直道纵深透视",
  },
};

/** 清洗界面展示的参照物文本，避免在产品 UI 中出现外部商业或赛事注册商标字样。 */
export function cleanPhotoRefs(raw: string | undefined): string {
  if (!raw) return "赛道与看台前方参照物";
  return raw
    .replace(/\bF1\b/gi, "大奖赛")
    .replace(/Moto\s?GP|WSBK|World\s?SBK|Superbike/gi, "大奖赛级公路摩托赛")
    .replace(/Heineken\s*标识/gi, "跨赛道连廊标识")
    .replace(/DHL\s*护墙/gi, "赛道外侧护墙")
    .replace(/DHL\s*广告/gi, "赛道侧广告牌")
    .replace(/法拉利|梅赛德斯/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSecId(id: string): string {
  return id.replace(/[-_\s.]+/g, "").toUpperCase();
}

/** 判断某条实拍记录是否可解析到明确看台与分区以启用「一键对照」。 */
export function resolvePhotoCalibration(ds: Dataset, photo: PhotoRef): ResolvedCalibration | null {
  if (!photo.local_image && (!photo.page_url || !/^https?:\/\//.test(photo.page_url))) return null;
  const preset = PRESETS[photo.id];
  if (preset) {
    const stand = ds.stands.grandstands.find((g) => g.id === preset.standId);
    const sec = stand?.sections.find((s) => s.id === preset.secId);
    if (!stand || !sec) return null;
    const row = Math.max(0, Math.min(sec.rows - 1, preset.row));
    const seat = nearestSeat(sec, row, preset.seat ?? Math.floor(sec.seats_per_row / 2));
    const rowStr = sec.row_labels?.[row] ?? String(row + 1);
    return {
      photo,
      stand,
      sec,
      row,
      seat,
      azDeg: preset.azDeg,
      pitchDeg: preset.pitchDeg,
      fovDeg: preset.fovDeg,
      timeOfDay: photo.time_of_day ?? preset.timeOfDay,
      localImage: photo.local_image,
      title: `${stand.name.replace(/（.*）/, "")} ${sec.id} 区 ${rowStr} 排${photo.year ? `（${photo.year} 实拍）` : ""}`,
      refsClean: cleanPhotoRefs(photo.visible_refs),
      deviationNote: preset.deviationNote,
    };
  }

  // 对其余带有明确 section 字段的照片（如亚斯码头 YVP01、YVP03..YVP10），自动匹配对应分区与代表排
  if (!photo.section) return null;
  const stand = ds.stands.grandstands.find((g) => g.id === photo.grandstand_id);
  if (!stand) return null;
  const targetNorm = normalizeSecId(photo.section);
  const sec =
    stand.sections.find((s) => s.id.toUpperCase() === photo.section!.toUpperCase()) ??
    stand.sections.find((s) => normalizeSecId(s.id) === targetNorm) ??
    stand.sections.find((s) => normalizeSecId(s.id).startsWith(targetNorm));
  if (!sec) return null;

  let row = Math.floor(sec.rows * 0.55);
  if (photo.row) {
    const parsed = rowIndexFromLabel(sec, photo.row);
    if (parsed >= 0 && parsed < sec.rows) row = parsed;
  }
  const parsedSeat = photo.seat ? parseInt(String(photo.seat), 10) : NaN;
  const byNumber = Number.isFinite(parsedSeat) ? seatIndexFromNumber(sec, row, parsedSeat) : -1;
  const seat = nearestSeat(sec, row, byNumber >= 0 ? byNumber : Number.isFinite(parsedSeat) ? parsedSeat - 1 : Math.floor(sec.seats_per_row / 2));
  const azDeg = Number.isFinite(sec.facing_azimuth_deg as number) ? (sec.facing_azimuth_deg as number) : stand.facing_azimuth_deg;
  const rowStr = sec.row_labels?.[row] ?? String(row + 1);
  return {
    photo,
    stand,
    sec,
    row,
    seat,
    azDeg,
    pitchDeg: -2.2,
    timeOfDay: photo.time_of_day,
    localImage: photo.local_image,
    title: `${stand.name.replace(/（.*）/, "")} ${sec.id} 区 ${rowStr} 排${photo.year ? `（${photo.year} 实拍）` : ""}`,
    refsClean: cleanPhotoRefs(photo.visible_refs),
    deviationNote: "按公开实拍披露分区居中排位与法向视线配准",
  };
}

/** 获取当前场馆全部支持一键对照的实拍条目。 */
export function listCalibratedPhotos(ds: Dataset): ResolvedCalibration[] {
  const out: ResolvedCalibration[] = [];
  const seenKey = new Set<string>();
  for (const p of ds.photos?.photos ?? []) {
    const r = resolvePhotoCalibration(ds, p);
    if (!r) continue;
    const key = `${r.photo.id}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    out.push(r);
  }
  out.sort((a, b) => Number(!!b.localImage) - Number(!!a.localImage));
  return out;
}

/** 判断某个分区是否已有实拍核对记录（用于 P1-2 低调展示“已对照实拍”标记）。 */
export function hasPhotoVerification(ds: Dataset, standId: string, secId: string): boolean {
  const norm = normalizeSecId(secId);
  for (const p of ds.photos?.photos ?? []) {
    const r = resolvePhotoCalibration(ds, p);
    if (r && r.stand.id === standId && normalizeSecId(r.sec.id) === norm) return true;
  }
  return false;
}
