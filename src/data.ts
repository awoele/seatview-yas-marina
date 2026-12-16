import * as THREE from "three";
import { unzlibSync } from "fflate";
import type { Dataset, Features, Grandstands, LapSample, Meta, TerrainMeta, Track, ValidationPhotos, VenueCatalog, VenueEntry } from "./types";

const DATA_DIR = "./data/";

/** 规范 1：Three X = 东，Y = 上（z），Z = -北（-y）。转换只在这里做。 */
export function toThree(x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(x, z, -y);
}

export function fromThree(v: THREE.Vector3): [number, number, number] {
  return [v.x, -v.z, v.y];
}

async function getJSON<T>(url: string, optional = false): Promise<T | null> {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) {
    if (optional) return null;
    throw new Error(`无法加载 ${url}（HTTP ${res.status}）`);
  }
  return (await res.json()) as T;
}

/** 解码灰度 PNG（支持 8/16 位，色彩类型 0/2/4/6 取第一通道），返回 0..1 归一化值。 */
export function decodePNGGray(buf: ArrayBuffer): { width: number; height: number; data: Float32Array } {
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  let pos = 8;
  let width = 0, height = 0, bitDepth = 8, colorType = 0, interlace = 0;
  const idat: Uint8Array[] = [];
  while (pos < bytes.length) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const body = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      bitDepth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (interlace) throw new Error("terrain.png 不支持隔行扫描");
  const total = idat.reduce((a, b) => a + b.length, 0);
  const z = new Uint8Array(total);
  let o = 0;
  for (const c of idat) { z.set(c, o); o += c.length; }
  const raw = unzlibSync(z);
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[colorType] ?? 1;
  const bpp = Math.max(1, (channels * bitDepth) / 8);
  const stride = Math.ceil((width * channels * bitDepth) / 8);
  const out = new Uint8Array(stride * height);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 255;
    }
    prev = cur;
  }
  const data = new Float32Array(width * height);
  const maxV = bitDepth === 16 ? 65535 : (1 << bitDepth) - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * stride + (x * channels * bitDepth) / 8;
      const v = bitDepth === 16 ? (out[i] << 8) | out[i + 1] : out[i];
      data[y * width + x] = v / maxV;
    }
  }
  return { width, height, data };
}

export async function loadVenueCatalog(): Promise<VenueCatalog> {
  const cat = await getJSON<VenueCatalog>(DATA_DIR + "venues.json", true);
  if (cat?.venues?.length) return cat;
  return {
    version: "0.1",
    default_venue: "ymc",
    venues: [{ id: "ymc", name: "亚斯码头赛道", short_name: "亚斯码头赛道", location: "阿联酋 · 阿布扎比亚斯岛", data_dir: DATA_DIR }],
  };
}

export async function loadDataset(dataDir = DATA_DIR, venue?: VenueEntry): Promise<Dataset> {
  const base = dataDir.endsWith("/") ? dataDir : dataDir + "/";
  const [meta, track, terrainMeta, features, lap, stands, photos, pngBuf] = await Promise.all([
    getJSON<Meta>(base + "meta.json"),
    getJSON<Track>(base + "track.json"),
    getJSON<TerrainMeta>(base + "terrain.json"),
    getJSON<Features>(base + "features.json", true),
    getJSON<LapSample>(base + "lap_sample.json", true),
    getJSON<Grandstands>(base + "grandstands.json"),
    getJSON<ValidationPhotos>(base + "validation_photos.json", true),
    fetch(base + "terrain.png", { cache: "no-cache" }).then((r) => {
      if (!r.ok) throw new Error("无法加载 terrain.png");
      return r.arrayBuffer();
    }),
  ]);
  const png = decodePNGGray(pngBuf);
  const tm = terrainMeta!;
  const heights = new Float32Array(png.data.length);
  for (let i = 0; i < heights.length; i++) heights[i] = tm.z_min_m + png.data[i] * (tm.z_max_m - tm.z_min_m);
  tm.width_px = png.width;
  tm.height_px = png.height;
  return { venue, meta: meta!, track: track!, terrainMeta: tm, heights, features, lap, stands: stands!, photos };
}

/** 地形高程双线性采样（本地 ENU x/y），超出范围取边缘值。 */
export class TerrainSampler {
  constructor(private tm: TerrainMeta, private h: Float32Array) {}
  z(x: number, y: number): number {
    const { xmin, xmax, ymin, ymax } = this.tm.bounds;
    const W = this.tm.width_px, H = this.tm.height_px;
    let u = ((x - xmin) / (xmax - xmin)) * (W - 1);
    let v = ((ymax - y) / (ymax - ymin)) * (H - 1);
    u = Math.min(W - 1, Math.max(0, u));
    v = Math.min(H - 1, Math.max(0, v));
    const x0 = Math.floor(u), y0 = Math.floor(v);
    const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
    const fx = u - x0, fy = v - y0;
    const h = this.h;
    const a = h[y0 * W + x0], b = h[y0 * W + x1], c = h[y1 * W + x0], d = h[y1 * W + x1];
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }
}

/**
 * 用作体块和遮挡物的建筑。features.buildings 里包含 building=grandstand 的 OSM 看台，
 * 看台几何以 grandstands.json 为准，因此这里排除，避免重复以及跨赛道的“A看台”桥式轮廓误挡视线。
 */
export function solidBuildings(fe: Features | null | undefined): Features["buildings"] {
  return (fe?.buildings ?? []).filter((b) => b.building !== "grandstand" && Number.isFinite(b.height_m as number) && b.footprint.length >= 3);
}

/**
 * 地形底面临时校正（前端运行时，不改数据文件）。
 * 任务 2 的 grandstands.json 按“场地平坦”给出 base_z_m=0，并注明“地形到位后再校正”。
 * 真实地形在部分看台下方高出数米（B 看台下 0.1～5.3 m），直接使用会把座位埋进地形。
 * 条件：地形不是示例、看台不是示例、所有看台 base_z_m 都为 0。满足时：
 *  - 分区底面 = 该分区前沿线中点的地形高度（同一前沿线上的排带一致）；
 *  - 看台 base_z_m（用于顶棚等）= 各分区底面中位数；
 *  - 遮挡物按线段拆开，每段底面加上该段中点的地形高度；大屏中心加上所在位置地形高度。
 * 任务 2 给出非零 base_z_m 后自动停用。
 */
export function applyTerrainBaseFallback(ds: Dataset, ts: TerrainSampler): boolean {
  const gs = ds.stands.grandstands;
  if (ds.terrainMeta.sample || ds.stands.sample || !gs.length || !gs.every((g) => g.base_z_m === 0)) return false;
  for (const st of gs) {
    const bases: number[] = [];
    for (const sec of st.sections) {
      const [fx, fy] = sec.front_edge.from, [tx, ty] = sec.front_edge.to;
      sec._base_z = Math.round(ts.z((fx + tx) / 2, (fy + ty) / 2) * 100) / 100;
      bases.push(sec._base_z);
    }
    bases.sort((a, b) => a - b);
    const med = bases.length ? bases[Math.floor(bases.length / 2)] : 0;
    st.base_z_m = med;
    const obs: typeof st.obstructions = [];
    for (const ob of st.obstructions ?? []) {
      for (let i = 0; i + 1 < ob.polyline.length; i++) {
        const a = ob.polyline[i], b = ob.polyline[i + 1];
        obs.push({ ...ob, polyline: [a, b], base_z_m: ob.base_z_m + ts.z((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) });
      }
    }
    st.obstructions = obs;
    for (const sc of st.screens ?? []) sc.center = [sc.center[0], sc.center[1], sc.center[2] + ts.z(sc.center[0], sc.center[1])];
  }
  ds.stands._terrainBaseFallback = true;
  return true;
}
