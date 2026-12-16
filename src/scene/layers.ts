/**
 * 地表分层贴地偏移（第二轮修复 S-08 / G-04）。
 *
 * 所有数值都是“相对渲染地形网格 meshZ”的抬高量（米）。meshZ = ts.z − TERRAIN_SINK（地形网格整体下沉 0.25 m，见 world.ts buildTerrain）。
 * 旧版各层各自取值：赛道 +1.08、缓冲区 +1.0、护墙基 +0.9、维修通道 +0.82、主路 +0.56、支路 +0.52、草坪 +0.24……
 * 相邻层之间出现 0.5–0.8 m 的“台阶”。现统一为 0.03–0.15 m 的薄层，层序（低→高）：
 *   林地 < 草坪/沙滩 < 停车场/广场/球场 < 支路 < 主路/路口 < 道路标线 < 缓冲区 < 维修通道 < 赛道
 * 说明：渲染器开启 logarithmicDepthBuffer（写 gl_FragDepth），polygonOffset 实际不生效；
 * 对数深度在 1 km 处的分辨率约 0.5 mm，厘米级几何分层即可避免 Z-fighting，renderOrder 仅用于同层透明物体排序。
 * 水面（+0.52）不在本表内：水体多边形本身位于低洼处，其抬高决定岸线位置，保持不变。
 */
export const TERRAIN_SINK = 0.25;

export const LAYER = {
  woods: 0.03,
  grass: 0.04,
  beach: 0.04,
  parking: 0.06,
  paved: 0.06,
  pitch: 0.06,
  minorRoad: 0.08,
  majorRoad: 0.09,
  roadMarking: 0.11,
  runoff: 0.12,
  /** 缓冲区外缘护墙墙脚：比缓冲区面低 0.10 m（与旧版 1.0/0.9 的关系一致），保证墙脚埋入路面 */
  runoffWallBase: 0.02,
  pitLane: 0.13,
  track: 0.15,
} as const;

/** 细分贴地三角形的最大边长（m）：地形网格约 15.6 m 一格，薄层需更细的细分才能贴合起伏 */
export const DRAPE_MAX_EDGE_M = 7;

/** 赛道路面相对中心线高程 p[2] 的高度：p[2] − 0.25 + 0.15 = p[2] − 0.10 */
export const TRACK_SURFACE_FROM_CL = LAYER.track - TERRAIN_SINK;
/** 视野计算的车身目标点：赛道路面 + 0.5 m 车身高度（与渲染路面一致） */
export const CAR_BODY_M = 0.5;
