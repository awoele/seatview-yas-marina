// 《数据接口规范 v0.1》对应的数据类型。坐标均为本地 ENU（米）：x 东、y 北、z 上。

export type Confidence = "参数估算" | "照片校正" | "现场实测" | string;

export interface SourceNote {
  field: string;
  source: string;
  confidence: Confidence;
}

export interface Meta {
  version: string;
  origin: { lon: number; lat: number; elev_m: number; source: string };
  crs: string;
  generated_at: string;
  sample?: boolean;
}

export interface Corner {
  id: string;
  s_m: number;
  x: number;
  y: number;
  [k: string]: unknown;
}

export interface Track {
  name: string;
  length_m: number;
  direction: string;
  centerline: [number, number, number][];
  width_left_m: number[];
  /** 卫星影像提取的涂装缓冲区真实轮廓（tools/build_runoff.py） */
  runoff_polygons?: { outer: [number, number][]; holes?: [number, number][][] }[];
  width_right_m: number[];
  s_m: number[];
  corners: Corner[];
  start_finish: { s_m: number; x: number; y: number };
  pit_lane: [number, number, number][];
  sources: SourceNote[];
  sample?: boolean;
}

export interface TerrainMeta {
  bounds: { xmin: number; xmax: number; ymin: number; ymax: number };
  width_px: number;
  height_px: number;
  z_min_m: number;
  z_max_m: number;
  source: string;
  note?: string;
  sample?: boolean;
}

export interface Features {
  buildings: {
    footprint: [number, number][];
    height_m: number;
    min_height_m?: number;
    height_source: string;
    building?: string;
    role?: string;
    name?: string;
    source?: string;
    confidence?: Confidence;
    [k: string]: unknown;
  }[];
  water: [number, number][][];
  roads: [number, number][][];
  road_network?: {
    major: { line: [number, number][]; half_w: number; lanes?: number; oneway?: boolean; cls?: string }[];
    minor: { line: [number, number][]; half_w: number; lanes?: number; oneway?: boolean; cls?: string }[];
    bridges?: { line: [number, number][]; half_w: number; kind?: "road" | "foot"; over?: "track" | "water" | "road"; clearance_m?: number; major?: boolean }[];
    /** v2：由 tools/build_road_network.py 从 OSM 原始道路生成 */
    version?: number;
    tunnels?: { line: [number, number][]; half_w: number; kind: "road" | "foot"; portals: number[] }[];
    joints?: [number, number, number][];
    /** 第三轮：未入模的 OSM 车行道，仅用于植被避让 */
    excluded?: { line: [number, number][]; half_w: number; why: string }[];
  };
  real_surface?: {
    pier_polys: [number, number][][];
    pier_lines: [number, number][][];
    grass: [number, number][][];
    parking: [number, number][][];
    paved: [number, number][][];
    pitches: { poly: [number, number][]; sport: string }[];
    beach: [number, number][][];
    marina_berths?: { x: number; y: number; hd: number; L: number; B: number; mode: string; occ: number; src: string }[];
    marina_berths_source?: unknown;
  };
  attribution: string;
  license?: string;
  waterways?: { type: string; line: [number, number][] }[];
  woods?: [number, number][][];
  grandstands_osm_reference?: { osm_id: string; name: string; name_en?: string | null; height_m: number | null; footprint: [number, number][]; [k: string]: unknown }[];
  sample?: boolean;
}

export interface LapSample {
  source: string;
  session_key: number;
  driver_number: number;
  lap_number: number;
  alignment: { method: string; rmse_m: number; transform: unknown };
  lap_duration_s?: number;
  session_name?: string;
  samples: { t_s: number; x: number; y: number; z: number; s_m?: number; lateral_m?: number; speed_kmh: number; brake: number; gear: number; throttle?: number; lean_deg?: number }[];
  vehicle?: "car" | "moto";
  sample?: boolean;
}

export interface Edge {
  from: [number, number];
  to: [number, number];
}

export interface Section {
  id: string;
  front_edge: Edge;
  rows: number;
  row_labels?: string[];
  seats_per_row: number;
  seat_width_m: number;
  first_row_z_m: number;
  first_row_setback_m: number;
  row_depth_m: number;
  row_rise_m: number;
  aisles_after_seat?: number[];
  /** 官方选座数据：每排的座位段 [起始列, 结束列, 起始座位号?]（列从 1 起、闭区间）。
   *  给出后 seats_per_row 表示网格列数（含楼梯过道的空列），aisles_after_seat 不再使用。
   *  第三项是该段第一个座位的票面座位号，省略时座位号 = 列号。 */
  row_ranges?: number[][][];
  /** 官方选座数据中本区的座位总数 */
  official_seats?: number;
  seat_numbering?: string;
  sources?: SourceNote[];
  status?: Confidence;
  /** 附加字段（任务 2）：分区级朝向，U 形看台用 */
  facing_azimuth_deg?: number;
  tier?: string;
  note?: string;
  /** 附加字段：分区前沿中点处的当地地形高程（用于底座贴地） */
  ground_z_m?: number;
  /** 前端运行时字段（不来自数据文件）：地形底面临时校正后的分区底面高程 */
  _base_z?: number;
}

export interface Obstruction {
  type: string;
  polyline: [number, number][];
  base_z_m: number;
  height_m: number;
  porosity: number;
  confidence?: Confidence;
  yearly?: boolean;
}

export interface Screen {
  center: [number, number, number];
  width_m: number;
  height_m: number;
  facing_azimuth_deg: number;
  yearly?: boolean;
  /** 安装方式：ground = 整块落地箱体（含底座）；roof = 齐平贴合屋顶。缺省按底缘高度 < 6 m 判断。 */
  mount?: "ground" | "roof" | "pole";
  /** 是否双面显示（如 U 形发夹弯北看台内场屏，两侧看台均可见画面） */
  double_sided?: boolean;
}

/** 叶形顶棚单片：center 为叶片平面中心，azimuth 为叶尖（朝赛道）方位角 */
export interface RoofLeaf {
  center: [number, number];
  length_m: number;
  width_m: number;
  azimuth_deg: number;
}

export interface Grandstand {
  id: string;
  name: string;
  name_en?: string;
  status: Confidence;
  footprint: [number, number][];
  front_edge: Edge;
  facing_azimuth_deg: number;
  base_z_m: number;
  /** temporary = 赛事期间搭建的钢架临时看台（按钢架围挡渲染，不套用永久看台的张拉膜与砂岩背墙） */
  structure?: "permanent" | "temporary";
  roof?: {
    exists: boolean;
    height_m: number;
    covers_rows_from_back: number;
    footprint: [number, number][];
    /** 造型：flat（缺省）平板；leaf = 叶形悬挑顶棚（如雪邦主看台），遮挡计算仍按 footprint 平板近似 */
    /** panel = 临时看台的分段白色单坡布顶（前排立柱） */
    style?: "flat" | "leaf" | "panel";
    /** panel 顶棚是否为一整条连续布顶（否则为互相分开的顶棚板） */
    continuous?: boolean;
    leaves?: RoofLeaf[];
  };
  sections: Section[];
  obstructions?: Obstruction[];
  screens?: Screen[];
  sources?: SourceNote[];
  sample?: boolean;
  /** 扩展字段：实拍座椅颜色（1 色 = 纯色；多色 = 逐座混排） */
  seat_colors?: string[];
  seat_color_note?: string;
  /** 混排方式：mixed = 逐座随机（缺省）；blocks = 按块交替 */
  seat_color_mode?: "mixed" | "blocks";
}

export interface Grandstands {
  version: string;
  grandstands: Grandstand[];
  sample?: boolean;
  /** 前端运行时字段：是否启用了地形底面临时校正 */
  _terrainBaseFallback?: boolean;
}

export interface VenueEntry {
  id: string;
  name: string;
  short_name: string;
  location: string;
  data_dir: string;
  event_badge?: string;
  event_info?: string;
  modeled_osm_ids?: string[];
  /** 车型：car = 开轮赛车（默认），moto = 公路赛车摩托（含骑手压弯） */
  vehicle_type?: "car" | "moto";
}

export interface VenueCatalog {
  version: string;
  default_venue: string;
  venues: VenueEntry[];
}

export interface Dataset {
  venue?: VenueEntry;
  meta: Meta;
  track: Track;
  terrainMeta: TerrainMeta;
  heights: Float32Array; // 行优先，第 0 行 = 北（ymax）
  features: Features | null;
  lap: LapSample | null;
  stands: Grandstands;
  /** 规范之外的可选文件（任务 2 附带）：实拍照片链接，只用于展示“实拍参考”。 */
  photos: ValidationPhotos | null;
}

export interface ValidationPhotos {
  photos: {
    id: string;
    grandstand_id: string;
    section?: string | null;
    row?: string | null;
    seat?: string | null;
    year?: number | null;
    page_url: string;
    image_url?: string;
    local_image?: string;
    author?: string;
    license?: string;
    license_url?: string;
    time_of_day?: number;
    visible_refs?: string;
    note?: string;
    usable_for?: string;
  }[];
}
