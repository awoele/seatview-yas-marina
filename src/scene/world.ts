import { LAYER, TERRAIN_SINK, TRACK_SURFACE_FROM_CL, DRAPE_MAX_EDGE_M } from "./layers";
import { addAsphaltShader, addSurfaceTex, addFacade, addRunoffShader, addTerrainShader, addWaterShader, createCinemaSkyMaterial, groundPoolTexture, starGlowTexture } from "./realism";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Dataset } from "../types";
import { TerrainSampler, toThree, solidBuildings } from "../data";
import { ni, PALETTE, hash01 } from "./style";
import { buildBridges, buildTunnelPortals, type RoadBridge, type RoadTunnel } from "./roadStructures";

export interface TerrainBuilt {
  group: THREE.Group;
  /** 返回渲染地形三角网在本地 ENU (x, y) 处的精确高度，供水系、林地、道路与赛道严密贴合而不穿插。 */
  meshZ: (x: number, y: number) => number;
}

export function buildSky(): THREE.Mesh {
  const g = new THREE.SphereGeometry(19000, 40, 24);
  const m = createCinemaSkyMaterial();
  const mesh = new THREE.Mesh(g, m);
  mesh.renderOrder = -10;
  return mesh;
}

export function buildTerrain(ds: Dataset, ts: TerrainSampler, segments = 210): TerrainBuilt {
  const grp = new THREE.Group();
  const { xmin, xmax, ymin, ymax } = ds.terrainMeta.bounds;
  const nx = segments, ny = segments;
  const stride = nx + 1;
  const gridZ = new Float32Array(stride * (ny + 1));
  const pts: THREE.Vector3[][] = [];
  // 计算四边平均基准高程，使内圈地形在距边界 280 m 内平滑过渡至外围远景大地的统一高程，彻底消除矩形折边与垂裙
  const farY = ds.terrainMeta.z_min_m - 0.35;
  const edgeBlend = (x: number, y: number): number => {
    const dx = Math.min(x - xmin, xmax - x);
    const dy = Math.min(y - ymin, ymax - y);
    const d = Math.min(dx, dy);
    const t = Math.max(0, Math.min(1, d / 280));
    return t * t * (3 - 2 * t);
  };
  for (let j = 0; j <= ny; j++) {
    const row: THREE.Vector3[] = [];
    for (let i = 0; i <= nx; i++) {
      const x = xmin + ((xmax - xmin) * i) / nx;
      const y = ymax - ((ymax - ymin) * j) / ny;
      const rawZ = ts.z(x, y) - 0.25;
      const eb = edgeBlend(x, y);
      const z = farY + (rawZ - farY) * eb;
      gridZ[j * stride + i] = z;
      row.push(toThree(x, y, z));
    }
    pts.push(row);
  }

  const meshZ = (x: number, y: number): number => {
    const u = Math.min(nx, Math.max(0, ((x - xmin) / (xmax - xmin)) * nx));
    const v = Math.min(ny, Math.max(0, ((ymax - y) / (ymax - ymin)) * ny));
    const i = Math.min(nx - 1, Math.floor(u));
    const j = Math.min(ny - 1, Math.floor(v));
    const fx = u - i, fy = v - j;
    const za = gridZ[j * stride + i], zb = gridZ[j * stride + i + 1];
    const zd = gridZ[(j + 1) * stride + i], ze = gridZ[(j + 1) * stride + i + 1];
    if ((i + j) % 2 === 0) {
      return fx + fy <= 1
        ? za + fx * (zb - za) + fy * (zd - za)
        : ze + (1 - fx) * (zd - ze) + (1 - fy) * (zb - ze);
    }
    return fx <= fy
      ? za + fy * (zd - za) + fx * (ze - zd)
      : za + fx * (zb - za) + fy * (ze - zb);
  };

  // 构建赛道距离查询网格，用于平滑过渡亚斯岛灌溉绿草坪与暖金沙地
  const cl = ds.track.centerline;
  const cell = 40, grid = new Map<string, [number, number][]>();
  for (let k = 0; k < cl.length; k += 2) {
    const key = `${Math.floor(cl[k][0] / cell)},${Math.floor(cl[k][1] / cell)}`;
    (grid.get(key) ?? grid.set(key, []).get(key)!).push([cl[k][0], cl[k][1]]);
  }
  const trackDist = (x: number, y: number): number => {
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
    let best = 1e9;
    for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) {
      const arr = grid.get(`${gx + a},${gy + b}`); if (!arr) continue;
      for (const p of arr) { const d = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d < best) best = d; }
    }
    return Math.sqrt(best);
  };

  // 索引平滑地形网格：按顶点平滑计算颜色与法线，彻底消除锯齿状三角形拼色马赛克
  const vCount = stride * (ny + 1);
  const positions = new Float32Array(vCount * 3);
  const colors = new Float32Array(vCount * 3);
  const sandHi = new THREE.Color(0xd5c19a);
  const sandLo = new THREE.Color(0xc2ad87);
  const farSand = new THREE.Color(0xcbb791);
  const grassRich = new THREE.Color(0x56743a);
  const grassSun = new THREE.Color(0x73864a);
  const paveCol = new THREE.Color(0xb3a591);
  // 看台背后是铺装集散广场而不是草坪（西看台背面航拍 rWHYLR3WbY5o.jpg）：沿每个分区的后向划出一条带，带内不铺草
  const standSecs = ds.stands.grandstands.flatMap((st) => st.sections.map((sec) => {
    const [ax, ay] = sec.front_edge.from, [bx, by] = sec.front_edge.to;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const az = (((sec.facing_azimuth_deg ?? st.facing_azimuth_deg ?? 0) as number) * Math.PI) / 180;
    // 临时看台与赛道之间是铺装的服务通道（西直道看台 2023 年现场视频），这一条也不铺草
    const front = st.structure === "temporary" ? 22 : 1;
    return { ax, ay, dx: (bx - ax) / len, dy: (by - ay) / len, kx: -Math.sin(az), ky: -Math.cos(az), len, front, dEnd: sec.first_row_setback_m + sec.rows * sec.row_depth_m };
  }));
  const behindStand = (x: number, y: number): number => {
    let m = 0;
    for (const s of standSecs) {
      const rx = x - s.ax, ry = y - s.ay;
      const u = rx * s.dx + ry * s.dy;
      if (u < -14 || u > s.len + 14) continue;
      const d = rx * s.kx + ry * s.ky;
      if (d < -s.front || d > s.dEnd + 75) continue;
      const k = d < s.dEnd + 45 ? 1 : 1 - (d - s.dEnd - 45) / 30;
      if (k > m) m = k;
    }
    return m;
  };
  const c = new THREE.Color();
  const zr = Math.max(1, ds.terrainMeta.z_max_m - ds.terrainMeta.z_min_m);

  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      const idx = j * stride + i;
      const p = pts[j][i];
      positions[idx * 3] = p.x;
      positions[idx * 3 + 1] = p.y;
      positions[idx * 3 + 2] = p.z;
      const wx = p.x, wy = -p.z;
      const td = trackDist(wx, wy);
      const tn = Math.max(0, Math.min(1, (p.y - ds.terrainMeta.z_min_m) / zr));
      // 平滑连续低频起伏色温（绝不按三角形哈希跳色）
      const wave = 0.5 + 0.5 * Math.sin(wx * 0.0085 + wy * 0.006) * Math.cos(wx * 0.005 - wy * 0.009);
      c.copy(sandLo).lerp(sandHi, 0.35 + 0.45 * wave + 0.2 * tn);
      const eb = edgeBlend(wx, wy);
      // 赛道周围 0–82 m 平滑过渡为阿布扎比高质量灌溉草坪
      const gk = td < 24 ? 1 : td < 88 ? 1 - ((td - 24) / 64) : 0;
      const bh = behindStand(wx, wy);
      const smoothG = gk * gk * (3 - 2 * gk) * eb * (1 - bh);
      if (smoothG > 0.001) {
        const gc = grassRich.clone().lerp(grassSun, 0.3 + 0.5 * wave);
        c.lerp(gc, smoothG);
      }
      if (bh > 0) c.lerp(paveCol, 0.55 * bh);
      // 距边界 280 m 内平滑收敛到与远景大地完全一致的沙色，肉眼零矩形接缝
      c.lerp(farSand, 1 - eb);
      colors[idx * 3] = c.r;
      colors[idx * 3 + 1] = c.g;
      colors[idx * 3 + 2] = c.b;
    }
  }

  const indices: number[] = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * stride + i;
      const b = a + 1;
      const d = (j + 1) * stride + i;
      const e = d + 1;
      if ((i + j) % 2 === 0) {
        indices.push(a, d, b, b, d, e);
      } else {
        indices.push(a, d, e, a, e, b);
      }
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  const tmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.02 });
  addTerrainShader(tmat);
  // 已停用卫星影像叠加（用户要求不叠地图）: addSatGround(tmat, "terrain");
  const mesh = new THREE.Mesh(g, tmat);
  mesh.receiveShadow = true;
  mesh.name = "terrain";
  mesh.renderOrder = 0;
  grp.add(mesh);

  // 远景地面：与内圈边界完全齐平、共享同一套 addTerrainShader 沙漠风纹着色器，彻底告别矩形断层与垂裙
  const R = 26000;
  const outer = new THREE.Shape([
    new THREE.Vector2(-R, -R), new THREE.Vector2(R, -R), new THREE.Vector2(R, R), new THREE.Vector2(-R, R),
  ]);
  const hole = new THREE.Path([
    new THREE.Vector2(xmin, ymin), new THREE.Vector2(xmax, ymin), new THREE.Vector2(xmax, ymax), new THREE.Vector2(xmin, ymax),
  ]);
  outer.holes.push(hole);
  const farGeo = new THREE.ShapeGeometry(outer);
  farGeo.rotateX(-Math.PI / 2);
  farGeo.translate(0, farY, 0);
  const farMat = new THREE.MeshStandardMaterial({ color: 0xcbb791, roughness: 0.92, metalness: 0.02 });
  addTerrainShader(farMat);
  // 已停用卫星影像叠加（用户要求不叠地图）: addSatGround(farMat, "far");
  const farMesh = new THREE.Mesh(farGeo, farMat);
  farMesh.receiveShadow = true;
  farMesh.name = "farGround";
  farMesh.renderOrder = 0;
  grp.add(farMesh);

  return { group: grp, meshZ };
}

/** 将平面多边形细分到边长 <= maxEdge 米并严密披覆在地形表面之上，避免大跨度平面切穿起伏地形导致闪烁。 */
function appendDrapedPolygon(outPos: number[], poly: [number, number][], meshZ: (x: number, y: number) => number, lift: number, maxEdge = 13): void {
  if (poly.length < 3) return;
  const contour: THREE.Vector2[] = [];
  for (const [x, y] of poly) {
    if (!contour.length || Math.hypot(x - contour[contour.length - 1].x, y - contour[contour.length - 1].y) > 0.05) {
      contour.push(new THREE.Vector2(x, y));
    }
  }
  if (contour.length >= 3 && contour[0].distanceTo(contour[contour.length - 1]) < 0.05) contour.pop();
  if (contour.length < 3) return;
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  const maxE2 = maxEdge * maxEdge;
  const stack: [number, number, number, number, number, number][] = [];
  for (const [ia, ib, ic] of tris) {
    const a = contour[ia], b = contour[ib], c = contour[ic];
    stack.push([a.x, a.y, b.x, b.y, c.x, c.y]);
  }
  while (stack.length) {
    const [ax, ay, bx, by, cx, cy] = stack.pop()!;
    const dab = (bx - ax) ** 2 + (by - ay) ** 2;
    const dbc = (cx - bx) ** 2 + (cy - by) ** 2;
    const dca = (ax - cx) ** 2 + (ay - cy) ** 2;
    if (dab <= maxE2 && dbc <= maxE2 && dca <= maxE2) {
      const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const pts2: [number, number][] = cross >= 0 ? [[ax, ay], [bx, by], [cx, cy]] : [[ax, ay], [cx, cy], [bx, by]];
      for (const [px, py] of pts2) {
        const v = toThree(px, py, meshZ(px, py) + lift);
        outPos.push(v.x, v.y, v.z);
      }
      continue;
    }
    if (dab >= dbc && dab >= dca) {
      const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;
      stack.push([ax, ay, mx, my, cx, cy], [mx, my, bx, by, cx, cy]);
    } else if (dbc >= dca) {
      const mx = (bx + cx) * 0.5, my = (by + cy) * 0.5;
      stack.push([ax, ay, bx, by, mx, my], [ax, ay, mx, my, cx, cy]);
    } else {
      const mx = (cx + ax) * 0.5, my = (cy + ay) * 0.5;
      stack.push([ax, ay, bx, by, mx, my], [mx, my, bx, by, cx, cy]);
    }
  }
}

/**
 * 专业无缝公路带状网格生成器：
 *  1. 去除冗余过近点并在生硬折角处做自然二次圆弧倒角（Corner Filleting）；
 *  2. 按 <= stepM 加密贴地采样点；
 *  3. 在每个顶点处计算连续角平分线斜接（Smooth Miter Join），相邻路段 100% 共享左右边点，
 *     彻底消灭弯道外侧三角形裂口锯齿与内侧重叠闪烁，并附柔和半圆端头。
 */
/** 单个三角形按最大边长递归细分后逐点贴地（用于带孔的缓冲区多边形） */
function appendDrapedTri(outPos: number[], ax0: number, ay0: number, bx0: number, by0: number, cx0: number, cy0: number,
  meshZ: (x: number, y: number) => number, lift: number, maxEdge: number): void {
  const maxE2 = maxEdge * maxEdge;
  const stack: [number, number, number, number, number, number][] = [[ax0, ay0, bx0, by0, cx0, cy0]];
  while (stack.length) {
    const [ax, ay, bx, by, cx, cy] = stack.pop()!;
    const dab = (bx - ax) ** 2 + (by - ay) ** 2, dbc = (cx - bx) ** 2 + (cy - by) ** 2, dca = (ax - cx) ** 2 + (ay - cy) ** 2;
    if (dab <= maxE2 && dbc <= maxE2 && dca <= maxE2) {
      for (const [px, py] of [[ax, ay], [bx, by], [cx, cy]] as [number, number][]) {
        const v = toThree(px, py, meshZ(px, py) + lift);
        outPos.push(v.x, v.y, v.z);
      }
      continue;
    }
    if (dab >= dbc && dab >= dca) { const mx = (ax + bx) / 2, my = (ay + by) / 2; stack.push([ax, ay, mx, my, cx, cy], [mx, my, bx, by, cx, cy]); }
    else if (dbc >= dca) { const mx = (bx + cx) / 2, my = (by + cy) / 2; stack.push([ax, ay, bx, by, mx, my], [ax, ay, mx, my, cx, cy]); }
    else { const mx = (cx + ax) / 2, my = (cy + ay) / 2; stack.push([ax, ay, bx, by, mx, my], [mx, my, bx, by, cx, cy]); }
  }
}

/** 足迹内最低地形：所有顶点 + 包围盒内 5 m 网格中落在足迹内的采样点 */
export function footprintMinZ(fp: [number, number][], zf: (x: number, y: number) => number): number {
  let zmin = Infinity, minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
  for (const [x, y] of fp) {
    zmin = Math.min(zmin, zf(x, y));
    if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
  }
  const step = Math.max(2.5, Math.min(5, Math.max(maxx - minx, maxy - miny) / 6));
  for (let x = minx + step / 2; x < maxx; x += step) for (let y = miny + step / 2; y < maxy; y += step) {
    if (pointInPoly2D(x, y, fp)) zmin = Math.min(zmin, zf(x, y));
  }
  return zmin;
}

/** 路灯灯头离路面高度（m） */
const LAMP_HEAD_M = 6.24;

function appendDrapedRibbon(outPos: number[], rawLine: [number, number][], halfW: number, meshZ: (x: number, y: number) => number, lift: number, stepM = 7): void {
  if (rawLine.length < 2) return;
  // 1. 去重（过滤 < 0.8 m 的重叠噪点）
  const clean: [number, number][] = [rawLine[0]];
  for (let i = 1; i < rawLine.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(rawLine[i][0] - prev[0], rawLine[i][1] - prev[1]) >= 0.8) {
      clean.push(rawLine[i]);
    }
  }
  if (clean.length < 2) return;
  const isClosed = clean.length >= 4 && Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) < 2.5;

  // 2. 折角圆弧倒角（Fillet）：将急弯折点替换为 5 段光滑二次贝塞尔圆弧
  const filleted: [number, number][] = [];
  if (!isClosed) filleted.push(clean[0]);
  const nC = clean.length;
  const startI = isClosed ? 0 : 1;
  const endI = isClosed ? nC - 1 : nC - 1;
  for (let i = startI; i < endI; i++) {
    const pPrev = clean[(i - 1 + (nC - (isClosed ? 1 : 0))) % (nC - (isClosed ? 1 : 0))];
    const pCur = clean[i];
    const pNext = clean[(i + 1) % (nC - (isClosed ? 1 : 0))];
    const dx1 = pCur[0] - pPrev[0], dy1 = pCur[1] - pPrev[1];
    const dx2 = pNext[0] - pCur[0], dy2 = pNext[1] - pCur[1];
    const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
    if (l1 < 0.5 || l2 < 0.5) continue;
    const dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
    // 仅在转角 > ~14° 时做自然圆弧倒角
    if (dot < 0.97 && dot > -0.95) {
      const rCut = Math.min(halfW * 2.2, l1 * 0.36, l2 * 0.36);
      const aX = pCur[0] - (dx1 / l1) * rCut, aY = pCur[1] - (dy1 / l1) * rCut;
      const bX = pCur[0] + (dx2 / l2) * rCut, bY = pCur[1] + (dy2 / l2) * rCut;
      const arcSteps = 5;
      for (let s = 0; s <= arcSteps; s++) {
        const t = s / arcSteps, mt = 1 - t;
        const qx = mt * mt * aX + 2 * mt * t * pCur[0] + t * t * bX;
        const qy = mt * mt * aY + 2 * mt * t * pCur[1] + t * t * bY;
        filleted.push([qx, qy]);
      }
    } else {
      filleted.push(pCur);
    }
  }
  if (!isClosed) filleted.push(clean[nC - 1]);
  else if (filleted.length >= 2) filleted.push(filleted[0]);

  // 3. 沿平滑折线按 <= stepM 加密贴地采样点
  const pts: [number, number][] = [filleted[0]];
  for (let i = 0; i + 1 < filleted.length; i++) {
    const [x0, y0] = filleted[i], [x1, y1] = filleted[i + 1];
    const segL = Math.hypot(x1 - x0, y1 - y0);
    if (segL < 0.2) continue;
    const nSub = Math.max(1, Math.ceil(segL / stepM));
    for (let k = 1; k <= nSub; k++) {
      const t = k / nSub;
      pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
    }
  }
  const m = pts.length;
  if (m < 2) return;

  // 4. 逐点计算连续斜接左右边点（100% 共享顶点，彻底零裂口、零锯齿、零重叠）
  const leftV: THREE.Vector3[] = new Array(m);
  const rightV: THREE.Vector3[] = new Array(m);
  const segNorm = (idxA: number, idxB: number): [number, number] => {
    const dx = pts[idxB][0] - pts[idxA][0], dy = pts[idxB][1] - pts[idxA][1];
    const l = Math.hypot(dx, dy) || 1;
    return [-dy / l, dx / l];
  };
  for (let i = 0; i < m; i++) {
    let nx: number, ny: number, scale = 1.0;
    if (i === 0) {
      [nx, ny] = isClosed ? segNorm(m - 2, 0) : segNorm(0, 1);
      if (isClosed) {
        const [nx2, ny2] = segNorm(0, 1);
        const mx = nx + nx2, my = ny + ny2, ml = Math.hypot(mx, my);
        if (ml > 1e-4) {
          nx = mx / ml; ny = my / ml;
          scale = Math.min(1.45, 1 / Math.max(0.65, nx * nx2 + ny * ny2));
        }
      }
    } else if (i === m - 1) {
      if (isClosed) {
        leftV[i] = leftV[0];
        rightV[i] = rightV[0];
        continue;
      }
      [nx, ny] = segNorm(m - 2, m - 1);
    } else {
      const [n1x, n1y] = segNorm(i - 1, i);
      const [n2x, n2y] = segNorm(i, i + 1);
      const mx = n1x + n2x, my = n1y + n2y, ml = Math.hypot(mx, my);
      if (ml > 1e-4) {
        nx = mx / ml; ny = my / ml;
        scale = Math.min(1.45, 1 / Math.max(0.65, nx * n2x + ny * n2y));
      } else {
        nx = n2x; ny = n2y;
      }
    }
    const hw = halfW * scale;
    const lx = pts[i][0] + nx * hw, ly = pts[i][1] + ny * hw;
    const rx = pts[i][0] - nx * hw, ry = pts[i][1] - ny * hw;
    leftV[i] = toThree(lx, ly, meshZ(lx, ly) + lift);
    rightV[i] = toThree(rx, ry, meshZ(rx, ry) + lift);
  }

  for (let i = 0; i + 1 < m; i++) {
    const A = leftV[i], B = rightV[i], C = leftV[i + 1], D = rightV[i + 1];
    for (const v of [A, B, C, B, D, C]) outPos.push(v.x, v.y, v.z);
  }

  // 5. 非闭合道路两端补柔和半圆端头，彻底消除生硬刀切感
  if (!isClosed) {
    const emitCap = (idx: number, dirSign: 1 | -1) => {
      const [cx, cy] = pts[idx];
      const [px, py] = idx === 0 ? pts[1] : pts[m - 2];
      const dx = (cx - px) * dirSign, dy = (cy - py) * dirSign;
      const l = Math.hypot(dx, dy) || 1;
      const tx = dx / l, ty = dy / l;
      const nx = -ty, ny = tx;
      const centerV = toThree(cx, cy, meshZ(cx, cy) + lift);
      const capSegs = 6;
      let prevV: THREE.Vector3 | null = null;
      for (let s = 0; s <= capSegs; s++) {
        const ang = -Math.PI * 0.5 + (s / capSegs) * Math.PI;
        const wx = cx + (tx * Math.cos(ang) + nx * Math.sin(ang)) * halfW;
        const wy = cy + (ty * Math.cos(ang) + ny * Math.sin(ang)) * halfW;
        const curV = toThree(wx, wy, meshZ(wx, wy) + lift);
        if (prevV) {
          for (const v of [centerV, prevV, curV]) outPos.push(v.x, v.y, v.z);
        }
        prevV = curV;
      }
    };
    emitCap(0, 1);
    emitCap(m - 1, 1);
  }
}

function pointInPoly2D(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1] + 1e-12) + a[0]) inside = !inside;
  }
  return inside;
}

export interface TrackMeshes {
  group: THREE.Group;
  surface: THREE.Mesh;
  setStates(state: Uint8Array | null, colorMode?: "vis" | "speed", dynamics?: { speedNorm: Float32Array; braking: Uint8Array } | null): void;
  frames: { p: THREE.Vector3; left: THREE.Vector3; t: THREE.Vector3 }[];
}

/** 沿中心线生成路面、标志性亚斯蓝缓冲区、立体路肩、连续安全护墙与清晰标线。 */
export function buildTrack(ds: Dataset, meshZ: (x: number, y: number) => number): TrackMeshes {
  const tr = ds.track;
  const n = tr.centerline.length;
  const grp = new THREE.Group();
  const frames: TrackMeshes["frames"] = [];
  for (let i = 0; i < n; i++) {
    const a = tr.centerline[(i - 1 + n) % n], b = tr.centerline[(i + 1) % n];
    const tx = b[0] - a[0], ty = b[1] - a[1];
    const l = Math.hypot(tx, ty) || 1;
    const p = tr.centerline[i];
    // S-08：赛道路面 = 中心线高程 − 0.10（即地形网格 +0.15），不再整体抬高 1.08 m
    const baseY = Math.max(p[2] + TRACK_SURFACE_FROM_CL, meshZ(p[0], p[1]) + LAYER.track);
    frames.push({ p: toThree(p[0], p[1], baseY), left: toThree(-ty / l, tx / l, 0), t: toThree(tx / l, ty / l, 0) });
  }
  const edge = (i: number, side: 1 | -1, extra = 0, lift = 0) => {
    const f = frames[i % n];
    const w = side > 0 ? tr.width_left_m[i % n] : tr.width_right_m[i % n];
    const pt = f.p.clone().addScaledVector(f.left, side * (w + extra));
    const groundAtEdge = meshZ(pt.x, -pt.z) + LAYER.track;
    pt.y = Math.max(pt.y, groundAtEdge) + lift;
    return pt;
  };

  // ---- 0. 亚斯码头灵魂视觉：全圈标志性「亚斯蓝（Yas Blue）」缓冲沥青区 + 外缘混凝土防撞护墙 ----
  if (ds.venue?.id === "ymc") {
    const waterPolys = (ds.features?.water ?? []).filter((w) => w.length >= 3);
    const standPolys = ds.stands.grandstands.map((s) => s.footprint).filter((fp) => fp.length >= 3);
    const bldPolys = solidBuildings(ds.features).map((b) => b.footprint).filter((fp) => fp.length >= 3);
    const blocked = (x: number, y: number): boolean => {
      for (const w of waterPolys) if (pointInPoly2D(x, y, w)) return true;
      for (const s of standPolys) if (pointInPoly2D(x, y, s)) return true;
      for (const b of bldPolys) if (pointInPoly2D(x, y, b)) return true;
      // 避开 W 酒店双椭圆塔楼范围
      if (x > -104 && x < 72 && y > -340 && y < -275) return true;
      if (x > 113 && x < 152 && y > -354 && y < -226) return true;
      return false;
    };

    // 平滑计算每一段的弯道转向方向与弯外侧加宽幅度
    const curv = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const fPrev = frames[(i - 4 + n) % n];
      const fNext = frames[(i + 4) % n];
      // cross.y > 0 表示向左弯（右侧 -1 为弯外侧）；< 0 表示向右弯（左侧 +1 为弯外侧）
      curv[i] = fPrev.t.x * fNext.t.z - fPrev.t.z * fNext.t.x;
    }
    const northFp = ds.stands.grandstands.find((s) => s.id === "YMC-NORTH")?.footprint;
    const northPoly = northFp && northFp.length >= 3 ? northFp : null;
    const smoothWidth = (side: 1 | -1): Float32Array => {
      const raw = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        // 判断当前侧是否为弯道外侧
        const isOutside = (side === -1 && curv[i] > 0.04) || (side === 1 && curv[i] < -0.04);
        const turnMag = Math.min(1, Math.abs(curv[i]) * 2.8);
        // 实拍里弯外侧的涂装缓冲区很宽（coTCMDwd7nD5.webp、Q4cOSY6z22X5.jpg），宽度为照片估算
        let targetW = isOutside ? 8 + 26 * turnMag : 3.2 + 2.8 * turnMag;
        // 北看台正前方整片都是涂装缓冲区，一直到看台前沿（v9V3Xn50QBQp.jpg、BFoBiuq5ctuP.jpg）
        if (northPoly) {
          for (let step = 4; step <= 90; step += 2) {
            const pt = edge(i, side, step + 1.4, 0);
            if (pointInPoly2D(pt.x, -pt.z, northPoly)) { targetW = Math.max(targetW, step - 4); break; }
            if (blocked(pt.x, -pt.z)) break;
          }
        }
        // 逐步探测允许扩展的安全宽度（绝不伸进水体、看台或建筑）
        let okW = 0;
        for (let step = 2.0; step <= targetW; step += 2.0) {
          const pt = edge(i, side, step + 1.4, 0);
          if (blocked(pt.x, -pt.z)) break;
          okW = step;
        }
        raw[i] = okW;
      }
      // 沿赛道平滑滤波，使蓝色缓冲区边缘如真实航拍般优雅流畅
      const sm = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let k = -4; k <= 4; k++) sum += raw[(i + k + n) % n];
        sm[i] = Math.min(raw[i], sum / 9);
      }
      return sm;
    };

    const runoffPos: number[] = [];
    const wallPos: number[] = [];
    const wallTopPos: number[] = [];
    const wallCol: number[] = [];
    const cWallBlue = new THREE.Color(0x0f8ec4);
    const cWallWhite = new THREE.Color(0xf2f5f8);
    const cWallRed = new THREE.Color(0xd93829);

    for (const side of [1, -1] as const) {
      const widths = smoothWidth(side);
      for (let i = 0; i < n; i++) {
        const w0 = widths[i];
        const w1 = widths[(i + 1) % n];
        if (w0 < 1.6 || w1 < 1.6) continue;
        // 亚斯蓝缓冲沥青带（层级 3.5，略低于主赛道 -0.06 m，与主路面零共面闪烁）
        // 宽缓冲区按约 9 m 一条细分，逐条贴合地形起伏
        const segs = Math.max(1, Math.ceil(Math.max(w0, w1) / 9));
        for (let sIdx = 0; sIdx < segs; sIdx++) {
          const q0 = sIdx / segs, q1 = (sIdx + 1) / segs;
          const dl = LAYER.runoff - LAYER.track;
          const a0 = edge(i, side, 0.4 + w0 * q0, dl);
          const a1 = edge(i + 1, side, 0.4 + w1 * q0, dl);
          const c0 = edge(i, side, 0.4 + w0 * q1, dl);
          const c1 = edge(i + 1, side, 0.4 + w1 * q1, dl);
          const triA = side > 0 ? [a0, a1, c0, a1, c1, c0] : [a0, c0, a1, c0, c1, a1];
          for (const v of triA) runoffPos.push(v.x, v.y, v.z);
        }
        const b0 = edge(i, side, 0.4 + w0, LAYER.runoffWallBase - LAYER.track);
        const b1 = edge(i + 1, side, 0.4 + w1, LAYER.runoffWallBase - LAYER.track);

        // 外缘低矮混凝土安全防撞护墙（高 1.02 m，零遮挡看台视线，顶部配亚斯蓝/红白相间安全饰带）
        if (w0 >= 3.0 && w1 >= 3.0) {
          const hWall = 1.02;
          const hCap = 0.24;
          const t0 = b0.clone().add(new THREE.Vector3(0, hWall, 0));
          const t1 = b1.clone().add(new THREE.Vector3(0, hWall, 0));
          const m0 = b0.clone().add(new THREE.Vector3(0, hWall - hCap, 0));
          const m1 = b1.clone().add(new THREE.Vector3(0, hWall - hCap, 0));
          // 墙体主面（双面确保内外侧均清晰）
          for (const v of [b0, b1, m0, b1, m1, m0]) wallPos.push(v.x, v.y, v.z);
          // 顶部安全色带（弯道处红白 Tecpro 警示，直道处亚斯蓝白相间）
          const isTurn = Math.abs(curv[i]) > 0.08;
          const bandCol = isTurn ? (i % 2 === 0 ? cWallRed : cWallWhite) : (i % 3 === 0 ? cWallWhite : cWallBlue);
          for (const v of [m0, m1, t0, m1, t1, t0]) {
            wallTopPos.push(v.x, v.y, v.z);
            wallCol.push(bandCol.r, bandCol.g, bandCol.b);
          }
        }
      }
    }

    // 若 track.json 带有卫星影像提取的真实涂装轮廓（tools/build_runoff.py），以其替代按弯道曲率估算的缓冲区宽度；
    // 护墙改沿真实涂装区外缘（离赛道中线 > 12 m 的边）布置
    const satRunoff = ds.track.runoff_polygons;
    if (satRunoff?.length) {
      runoffPos.length = 0; wallPos.length = 0; wallTopPos.length = 0; wallCol.length = 0;
      const cl2 = ds.track.centerline;
      const farFromTrack = (x: number, y: number): boolean => {
        for (let k = 0; k < cl2.length; k++) if ((cl2[k][0] - x) ** 2 + (cl2[k][1] - y) ** 2 < 12 * 12) return false;
        return true;
      };
      for (const poly of satRunoff) {
        const outer = poly.outer.map(([x, y]) => new THREE.Vector2(x, y));
        const holes = (poly.holes ?? []).map((h) => h.map(([x, y]) => new THREE.Vector2(x, y)));
        if (THREE.ShapeUtils.isClockWise(outer)) outer.reverse();
        for (const h of holes) if (!THREE.ShapeUtils.isClockWise(h)) h.reverse();
        const all = outer.concat(...holes);
        const tris = THREE.ShapeUtils.triangulateShape(outer, holes);
        // S-08：缓冲区三角形细分到 ≤7 m 再逐点贴地（旧版大三角形只在顶点贴地，靠 +1.0 m 抬高掩盖起伏）
        for (const t of tris) {
          const a = all[t[0]], b = all[t[1]], c = all[t[2]];
          appendDrapedTri(runoffPos, a.x, a.y, b.x, b.y, c.x, c.y, meshZ, LAYER.runoff, DRAPE_MAX_EDGE_M);
        }
        const ring = poly.outer;
        for (let k = 0; k < ring.length; k++) {
          const [ax, ay] = ring[k], [bx, by] = ring[(k + 1) % ring.length];
          if (!farFromTrack((ax + bx) / 2, (ay + by) / 2)) continue;
          const b0 = toThree(ax, ay, meshZ(ax, ay) + LAYER.runoffWallBase), b1 = toThree(bx, by, meshZ(bx, by) + LAYER.runoffWallBase);
          const hWall = 1.02, hCap = 0.24;
          const t0 = b0.clone().add(new THREE.Vector3(0, hWall, 0)), t1 = b1.clone().add(new THREE.Vector3(0, hWall, 0));
          const m0 = b0.clone().add(new THREE.Vector3(0, hWall - hCap, 0)), m1 = b1.clone().add(new THREE.Vector3(0, hWall - hCap, 0));
          for (const v of [b0, b1, m0, b1, m1, m0]) wallPos.push(v.x, v.y, v.z);
          const bandCol = k % 3 === 0 ? cWallWhite : cWallBlue;
          for (const v of [m0, m1, t0, m1, t1, t0]) { wallTopPos.push(v.x, v.y, v.z); wallCol.push(bandCol.r, bandCol.g, bandCol.b); }
        }
      }
    }
    if (runoffPos.length) {
      const rg = new THREE.BufferGeometry();
      rg.setAttribute("position", new THREE.Float32BufferAttribute(runoffPos, 3));
      rg.computeVertexNormals();
      const rMat = new THREE.MeshStandardMaterial({
        color: 0x0f9ca1, // 实拍量色：涂装缓冲区为青绿色（BFoBiuq5ctuP.jpg 中约 #28b0b4）
        roughness: 0.78,
        metalness: 0.04,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      });
      addRunoffShader(rMat);
      const rMesh = new THREE.Mesh(rg, rMat);
      rMesh.receiveShadow = true;
      rMesh.name = "yasRunoff";
      rMesh.renderOrder = 3;
      grp.add(rMesh);
    }
    if (wallPos.length) {
      const wg = new THREE.BufferGeometry();
      wg.setAttribute("position", new THREE.Float32BufferAttribute(wallPos, 3));
      wg.computeVertexNormals();
      const wm = new THREE.Mesh(wg, new THREE.MeshStandardMaterial({ color: 0xd4d8dd, roughness: 0.82, metalness: 0.05, side: THREE.DoubleSide }));
      wm.castShadow = true;
      wm.receiveShadow = true;
      wm.name = "trackBarriers";
      grp.add(wm);
    }
    if (wallTopPos.length) {
      const tg = new THREE.BufferGeometry();
      tg.setAttribute("position", new THREE.Float32BufferAttribute(wallTopPos, 3));
      tg.setAttribute("color", new THREE.Float32BufferAttribute(wallCol, 3));
      tg.computeVertexNormals();
      const tm = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.08, side: THREE.DoubleSide }));
      tm.name = "trackBarrierCaps";
      grp.add(tm);
    }
  }

  // 维修通道（层级 4，比主赛道低 0.22 m，且汇入主赛道路面内的首尾重叠段自动裁剪，下穿隧道段自动隐藏）
  if (tr.pit_lane?.length > 1) {
    const pl = tr.pit_lane;
    const ps: number[] = [];
    const half = 5.5;
    for (let i = 0; i + 1 < pl.length; i++) {
      const a = pl[i], b = pl[i + 1];
      const ga = meshZ(a[0], a[1]), gb = meshZ(b[0], b[1]);
      if (a[2] < ga - 0.6 && b[2] < gb - 0.6) continue;
      const mx = (a[0] + b[0]) * 0.5, my = (a[1] + b[1]) * 0.5;
      let insideTrack = false;
      for (let k = 0; k < n; k += 2) {
        const cp = tr.centerline[k];
        const hw = Math.max(tr.width_left_m[k], tr.width_right_m[k]) + 2.5;
        if ((cp[0] - mx) ** 2 + (cp[1] - my) ** 2 < hw * hw) { insideTrack = true; break; }
      }
      if (insideTrack) continue;
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      const nx = -dy / l, ny = dx / l;
      const ya = Math.max(a[2] - TERRAIN_SINK, ga) + LAYER.pitLane;
      const yb = Math.max(b[2] - TERRAIN_SINK, gb) + LAYER.pitLane;
      const A = toThree(a[0] + nx * half, a[1] + ny * half, ya), B = toThree(a[0] - nx * half, a[1] - ny * half, ya);
      const C = toThree(b[0] + nx * half, b[1] + ny * half, yb), D = toThree(b[0] - nx * half, b[1] - ny * half, yb);
      for (const v of [A, B, C, B, D, C]) ps.push(v.x, v.y, v.z);
    }
    if (ps.length) {
      const pg = new THREE.BufferGeometry();
      pg.setAttribute("position", new THREE.Float32BufferAttribute(ps, 3));
      pg.computeVertexNormals();
      const pitMat = new THREE.MeshStandardMaterial({ color: 0x454950, roughness: 0.78, metalness: 0.06, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
      addAsphaltShader(pitMat);
      const pitMesh = new THREE.Mesh(pg, pitMat);
      pitMesh.receiveShadow = true;
      pitMesh.renderOrder = 4;
      grp.add(pitMesh);
    }
  }

  // 主赛道路面（层级 5，升级为 PBR 真实沥青材质）
  const pos = new Float32Array(n * 6 * 3);
  const col = new Float32Array(n * 6 * 3);
  for (let i = 0; i < n; i++) {
    const l0 = edge(i, 1), r0 = edge(i, -1), l1 = edge(i + 1, 1), r1 = edge(i + 1, -1);
    const quad = [l0, r0, l1, r0, r1, l1];
    quad.forEach((v, k) => pos.set([v.x, v.y, v.z], (i * 6 + k) * 3));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  const smat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.68,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5,
  });
  addAsphaltShader(smat);
  const surface = new THREE.Mesh(g, smat);
  surface.receiveShadow = true;
  surface.name = "track";
  surface.renderOrder = 5;
  grp.add(surface);

  const cHidden = new THREE.Color(0x272a30), cAlt = new THREE.Color(0x2b2e35);
  const cVis = new THREE.Color(PALETTE.signal), cFence = new THREE.Color(PALETTE.fence);
  const cBrake = new THREE.Color(0xe02828), cMidSpd = new THREE.Color(0x22a67a), cTopSpd = new THREE.Color(0xff9f1a);
  const tmpC = new THREE.Color();
  const setStates = (
    state: Uint8Array | null,
    colorMode: "vis" | "speed" = "vis",
    dynamics: { speedNorm: Float32Array; braking: Uint8Array } | null = null,
  ) => {
    for (let i = 0; i < n; i++) {
      const s = state ? state[i] : 0;
      let c: THREE.Color;
      if (colorMode === "speed" && dynamics) {
        const vn = dynamics.speedNorm[i];
        if (dynamics.braking[i]) tmpC.copy(cBrake);
        else if (vn < 0.55) tmpC.copy(cMidSpd).lerp(cTopSpd, vn / 0.55);
        else tmpC.copy(cTopSpd).lerp(cVis, (vn - 0.55) / 0.45);
        if (state && s === 0) tmpC.lerp(cHidden, 0.76);
        c = tmpC;
      } else {
        c = s === 1 ? cVis : s === 2 ? cFence : state ? cHidden : i % 2 ? cHidden : cAlt;
      }
      for (let k = 0; k < 6; k++) col.set([c.r, c.g, c.b], (i * 6 + k) * 3);
    }
    g.getAttribute("color").needsUpdate = true;
  };
  setStates(null);

  // 立体红白路肩（外扩 0.04..1.55 m，微拱坡面，层级 6）
  const curb: number[] = [], curbCol: number[] = [];
  const red = new THREE.Color(0xd93526), white = new THREE.Color(0xf6f3ec);
  for (let i = 0; i < n; i++) {
    const f0 = frames[i];
    const turn = Math.abs(f0.t.angleTo(frames[(i + 3) % n].t));
    if (turn < 0.055) continue;
    for (const side of [1, -1] as const) {
      for (let h = 0; h < 2; h++) {
        const a0 = edge(i, side, 0.04, 0.04).lerp(edge(i + 1, side, 0.04, 0.04), h / 2);
        const a1 = edge(i, side, 0.04, 0.04).lerp(edge(i + 1, side, 0.04, 0.04), (h + 1) / 2);
        const b0 = edge(i, side, 1.55, 0.12).lerp(edge(i + 1, side, 1.55, 0.12), h / 2);
        const b1 = edge(i, side, 1.55, 0.12).lerp(edge(i + 1, side, 1.55, 0.12), (h + 1) / 2);
        const c = h % 2 ? red : white;
        for (const v of [a0, b0, a1, b0, b1, a1]) { curb.push(v.x, v.y, v.z); curbCol.push(c.r, c.g, c.b); }
      }
    }
  }
  if (curb.length) {
    const cg = new THREE.BufferGeometry();
    cg.setAttribute("position", new THREE.Float32BufferAttribute(curb, 3));
    cg.setAttribute("color", new THREE.Float32BufferAttribute(curbCol, 3));
    cg.computeVertexNormals();
    const curbMesh = new THREE.Mesh(cg, new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.62, metalness: 0.05, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
    }));
    curbMesh.receiveShadow = true;
    curbMesh.name = "trackCurbs";
    curbMesh.renderOrder = 6;
    grp.add(curbMesh);
  }

  // 白色边线（层级 7）
  const lineGeo: THREE.BufferGeometry[] = [];
  for (const side of [1, -1] as const) {
    const ps: number[] = [];
    for (let i = 0; i < n; i++) {
      const a0 = edge(i, side, -0.36, 0.06), a1 = edge(i + 1, side, -0.36, 0.06), b0 = edge(i, side, -0.08, 0.06), b1 = edge(i + 1, side, -0.08, 0.06);
      for (const v of [a0, b0, a1, b0, b1, a1]) ps.push(v.x, v.y, v.z);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.Float32BufferAttribute(ps, 3));
    lineGeo.push(lg);
  }
  const lines = new THREE.Mesh(mergeGeometries(lineGeo), new THREE.MeshBasicMaterial({ color: 0xf7f5ef, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -7, polygonOffsetUnits: -7 }));
  lines.renderOrder = 7;
  grp.add(lines);

  // 起终点线：黑白格（层级 8）
  const sf = tr.start_finish?.s_m ?? 0;
  let k0 = 0, best = Infinity;
  tr.s_m.forEach((s, i) => { if (Math.abs(s - sf) < best) { best = Math.abs(s - sf); k0 = i; } });
  const lsf = edge(k0, 1, 0, 0.1), rsf = edge(k0, -1, 0, 0.1);
  const f = frames[k0];
  const cols = 12, rows = 2;
  const spanVec = new THREE.Vector3().subVectors(rsf, lsf);
  const cell = spanVec.length() / cols;
  const stepAcross = spanVec.clone().divideScalar(cols);
  const chk: number[] = [], chkC: number[] = [];
  for (let a = 0; a < cols; a++) for (let b = 0; b < rows; b++) {
    const o = lsf.clone().addScaledVector(stepAcross, a).addScaledVector(f.t, b * cell - cell);
    const p1 = o.clone().add(stepAcross), p2 = o.clone().addScaledVector(f.t, cell), p3 = p1.clone().addScaledVector(f.t, cell);
    const c = (a + b) % 2 ? new THREE.Color(0x111111) : new THREE.Color(0xffffff);
    for (const v of [o, p1, p2, p1, p3, p2]) { chk.push(v.x, v.y, v.z); chkC.push(c.r, c.g, c.b); }
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute("position", new THREE.Float32BufferAttribute(chk, 3));
  sg.setAttribute("color", new THREE.Float32BufferAttribute(chkC, 3));
  const sfMesh = new THREE.Mesh(sg, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 }));
  sfMesh.renderOrder = 8;
  grp.add(sfMesh);

  return { group: grp, surface, setStates, frames };
}

let cachedParkingTex: THREE.CanvasTexture | null = null;
/** 真实大型沥青停车场车位标线微纹理（用于 28 块真实 OSM amenity=parking 多边形）。 */
function parkingLotTexture(): THREE.CanvasTexture {
  if (cachedParkingTex) return cachedParkingTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#4d525a";
  ctx.fillRect(0, 0, 128, 128);
  // 细微沥青颗粒
  for (let i = 0; i < 420; i++) {
    const x = (i * 53) % 128, y = (i * 97) % 128;
    ctx.fillStyle = i % 2 ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.05)";
    ctx.fillRect(x, y, 2, 2);
  }
  // 规整车位白线与中间通道
  ctx.fillStyle = "rgba(232,235,240,0.52)";
  ctx.fillRect(0, 62, 128, 2); // 中央分界线
  for (let x = 0; x < 128; x += 16) {
    ctx.fillRect(x, 22, 1.5, 40);
    ctx.fillRect(x, 64, 1.5, 40);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  cachedParkingTex = t;
  return t;
}

let cachedPlazaTex: THREE.CanvasTexture | null = null;
/** 观众集散广场现代浅米灰石材拼缝纹理（用于看台后广场与滨海长廊）。 */
function plazaPaverTexture(): THREE.CanvasTexture {
  if (cachedPlazaTex) return cachedPlazaTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#dfd9cd";
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 16) {
    for (let x = 0; x < 128; x += 32) {
      const off = (y / 16) % 2 ? 16 : 0;
      const sx = (x + off) % 128;
      const v = 216 + ((x * 7 + y * 13) % 14);
      ctx.fillStyle = `rgb(${v},${v - 5},${v - 14})`;
      ctx.fillRect(sx + 1, y + 1, 30, 14);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(6, 6);
  t.colorSpace = THREE.SRGBColorSpace;
  cachedPlazaTex = t;
  return t;
}

export function buildFeatures(ds: Dataset, ts: TerrainSampler, meshZ: (x: number, y: number) => number): THREE.Group {
  const grp = new THREE.Group();
  const fe = ds.features;
  if (!fe) return grp;

  // 1. 林地绿化（升级柔和 PBR 材质，层级 1）
  const woodPos: number[] = [];
  for (const poly of fe.woods ?? []) appendDrapedPolygon(woodPos, poly, meshZ, LAYER.woods, DRAPE_MAX_EDGE_M);
  if (woodPos.length) {
    const wg = new THREE.BufferGeometry();
    wg.setAttribute("position", new THREE.Float32BufferAttribute(woodPos, 3));
    wg.computeVertexNormals();
    const wm = new THREE.Mesh(wg, new THREE.MeshStandardMaterial({ color: 0xa3ad84, roughness: 0.95, metalness: 0.0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
    wm.receiveShadow = true;
    wm.name = "woods";
    wm.renderOrder = 1;
    grp.add(wm);
  }

  // 2. 波斯湾游艇港湾动态波光水面（层级 2）
  const waterPos: number[] = [];
  for (const poly of fe.water ?? []) appendDrapedPolygon(waterPos, poly, meshZ, 0.52, 9);
  for (const ww of fe.waterways ?? []) {
    const hw = ww.type === "river" || ww.type === "canal" ? 4 : 2;
    appendDrapedRibbon(waterPos, ww.line, hw, meshZ, 0.48, 8);
  }
  // 2.1 真实波斯湾海域自然向外扩散延展（顺着 Water #11/#12/#13 在矩形边界处的真实海湾出口，平滑延伸至远方海天一色，彻底消除“大海被方框刀切”）
  // 2.1 矩形外的海域不再手绘多边形：改由 satground.ts 的远景卫星影像（Esri z15）及其水体掩膜呈现，海岸线与实景一致
  if (waterPos.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(waterPos, 3));
    { const nn = new Float32Array(waterPos.length); for (let q = 1; q < nn.length; q += 3) nn[q] = 1; g.setAttribute("normal", new THREE.BufferAttribute(nn, 3)); }
    const wMat = new THREE.MeshStandardMaterial({
      color: 0x16748f,
      roughness: 0.12,
      metalness: 0.14,
      envMapIntensity: 1.65,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    addWaterShader(wMat);
    const m = new THREE.Mesh(g, wMat);
    m.receiveShadow = true;
    m.name = "water";
    m.renderOrder = 2;
    grp.add(m);
    // 数据边界处的水域继续向外扇形展开：OSM 水体在数据矩形边缘被直线截断，这里把贴边的水域边缘朝外延伸 5 km 并逐渐展开，
    // 像海湾自然铺开，消除“水被一条直线切断”。延伸出去的是示意性的水面（真实岸线在边界外未建模）。
    {
      // OSM 水体多边形在数据矩形（ENU x∈[-1402.7,1402.7]，y∈[-1302.7,1502.7]）边缘被裁切；three 坐标 z = -y
      const x0 = -1402.72, x1 = 1402.72, z0 = -1502.72, z1 = 1302.72;
      const TOL = 2.0, D = 3000, K = 1.25;
      type E = { a: number; b: number; ya: number; yb: number };
      const sides: Record<string, E[]> = { xmin: [], xmax: [], zmin: [], zmax: [] };
      for (let i = 0; i + 8 < waterPos.length; i += 9) {
        for (let e = 0; e < 3; e++) {
          const p0 = i + e * 3, p1 = i + ((e + 1) % 3) * 3;
          const ax = waterPos[p0], ay = waterPos[p0 + 1], az = waterPos[p0 + 2], bx = waterPos[p1], by = waterPos[p1 + 1], bz = waterPos[p1 + 2];
          if (Math.abs(ax - x0) <= TOL && Math.abs(bx - x0) <= TOL) sides.xmin.push({ a: az, b: bz, ya: ay, yb: by });
          if (Math.abs(ax - x1) <= TOL && Math.abs(bx - x1) <= TOL) sides.xmax.push({ a: az, b: bz, ya: ay, yb: by });
          if (Math.abs(az - z0) <= TOL && Math.abs(bz - z0) <= TOL) sides.zmin.push({ a: ax, b: bx, ya: ay, yb: by });
          if (Math.abs(az - z1) <= TOL && Math.abs(bz - z1) <= TOL) sides.zmax.push({ a: ax, b: bx, ya: ay, yb: by });
        }
      }
      const ext: number[] = [];
      const put = (side: string, lat: number, depth: number, y: number) => {
        // 返回世界坐标 [x, y, z]
        if (side === "xmin") return [x0 - depth, y, lat];
        if (side === "xmax") return [x1 + depth, y, lat];
        if (side === "zmin") return [lat, y, z0 - depth];
        return [lat, y, z1 + depth];
      };
      for (const [side, list] of Object.entries(sides)) {
        const ed = list.filter((e) => Math.abs(e.a - e.b) > 1e-3);
        if (!ed.length) continue;
        // 按横向区间合并成若干簇（一个湖 / 一条河各自一簇）
        const spans = ed.map((e) => [Math.min(e.a, e.b), Math.max(e.a, e.b)]).sort((p, q) => p[0] - q[0]);
        const clusters: [number, number][] = [];
        for (const [lo, hi] of spans) {
          const last = clusters[clusters.length - 1];
          if (last && lo <= last[1] + 4) last[1] = Math.max(last[1], hi); else clusters.push([lo, hi]);
        }
        // 每片连续水域用一整块梯形向外铺开（不逐边拼接，避免缝隙条纹），高度取该片水域贴边处的平均值
        for (const cl of clusters) {
          if (cl[1] - cl[0] < 30) continue;
          const ys = ed.filter((e) => (e.a + e.b) / 2 >= cl[0] - 1 && (e.a + e.b) / 2 <= cl[1] + 1).map((e) => (e.ya + e.yb) / 2);
          const yy = ys.reduce((a, b) => a + b, 0) / Math.max(1, ys.length) + 0.5;
          const c = (cl[0] + cl[1]) / 2;
          const A = put(side, cl[0], 0, yy), B = put(side, cl[1], 0, yy);
          const A2 = put(side, c + (cl[0] - c) * K, D, yy), B2 = put(side, c + (cl[1] - c) * K, D, yy);
          ext.push(...A, ...B, ...B2, ...A, ...B2, ...A2);
        }
      }
      // 三角形绕序统一朝上：材质是双面的，背面会把法线翻成朝下，整块水面光照就比原水面暗一截（色差根因）
      for (let i = 0; i + 8 < ext.length; i += 9) {
        const cy = (ext[i + 5] - ext[i + 2]) * (ext[i + 6] - ext[i]) - (ext[i + 3] - ext[i]) * (ext[i + 8] - ext[i + 2]);
        if (cy < 0) for (let k = 0; k < 3; k++) { const t = ext[i + 3 + k]; ext[i + 3 + k] = ext[i + 6 + k]; ext[i + 6 + k] = t; }
      }
      if (ext.length) {
        const eg = new THREE.BufferGeometry();
        eg.setAttribute("position", new THREE.Float32BufferAttribute(ext, 3));
        { const nn = new Float32Array(ext.length); for (let q = 1; q < nn.length; q += 3) nn[q] = 1; eg.setAttribute("normal", new THREE.BufferAttribute(nn, 3)); }
        const em = new THREE.Mesh(eg, wMat);
        em.name = "waterExtend"; em.renderOrder = 3; em.frustumCulled = false; em.receiveShadow = true;
        grp.add(em);
      }
    }
  }

  // 2.5 滨海白色石灰岩护岸防波堤与海滨步道（沿大型水体岸线，彻底消除沙地锯齿硬插水面的廉价感）
  if (ds.venue?.id === "ymc" && (fe.water ?? []).length) {
    const wallGeos: THREE.BufferGeometry[] = [];
    const promGeos: THREE.BufferGeometry[] = [];
    for (const poly of fe.water ?? []) {
      if (poly.length < 4) continue;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [x, y] of poly) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
      if ((maxX - minX) * (maxY - minY) < 6000) continue;
      // 计算多边形定向以确定外法向（指向陆地侧）
      let area2 = 0;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        area2 += a[0] * b[1] - b[0] * a[1];
      }
      const ccw = area2 > 0 ? 1 : -1;
      for (let i = 0; i < poly.length; i++) {
        const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
        const segL = Math.hypot(x1 - x0, y1 - y0);
        if (segL < 3.0 || segL > 180) continue;
        // 避开地形外边界直边
        const mx = (x0 + x1) * 0.5, my = (y0 + y1) * 0.5;
        if (Math.abs(mx) > 1320 || my < -1220 || my > 1420) continue;
        // 避开 W 酒店东塔楼码头平台范围
        if (mx > 110 && mx < 160 && my > -360 && my < -220) continue;
        const ux = (x1 - x0) / segL, uy = (y1 - y0) / segL;
        // 陆地方向外法向
        const outX = uy * ccw, outY = -ux * ccw;
        const zW = meshZ(mx, my) + 0.45;
        const yaw = Math.atan2(ux, uy);
        const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
        // 深灰石材防波护岸立墙
        const wg = new THREE.BoxGeometry(1.1, 1.8, segL + 0.4);
        wg.applyMatrix4(new THREE.Matrix4().compose(toThree(mx + outX * 0.4, my + outY * 0.4, zW + 0.15), q, new THREE.Vector3(1, 1, 1)));
        wallGeos.push(ni(wg));
        // 浅米白滨海石材步道压顶（宽 3.4 m）
        const pg = new THREE.BoxGeometry(3.4, 0.28, segL + 0.4);
        pg.applyMatrix4(new THREE.Matrix4().compose(toThree(mx + outX * 1.65, my + outY * 1.65, zW + 0.96), q, new THREE.Vector3(1, 1, 1)));
        promGeos.push(ni(pg));
      }
    }
    if (wallGeos.length) {
      const wm = new THREE.Mesh(mergeGeometries(wallGeos), new THREE.MeshStandardMaterial({ color: 0x67727e, roughness: 0.85, metalness: 0.05 }));
      wm.receiveShadow = true;
      wm.name = "waterfrontSeawalls";
      grp.add(wm);
    }
    if (promGeos.length) {
      const pm = new THREE.Mesh(mergeGeometries(promGeos), new THREE.MeshStandardMaterial({ color: 0xe6e0d4, roughness: 0.72, metalness: 0.04 }));
      pm.receiveShadow = true;
      pm.name = "waterfrontPromenade";
      grp.add(pm);
    }
  }

  // 2.8 100% 真实 OSM 地表分区图层（481 块真实草坪/绿岛、28 块真实大型停车场、真实石材步行广场、11 块运动场、真实沙滩）
  const rs = fe.real_surface;
  if (rs) {
    const makeDrapedMesh = (
      polys: [number, number][][],
      lift: number,
      uvScale: number,
      mat: THREE.Material,
      name: string,
      order: number,
    ) => {
      const pArr: number[] = [];
      for (const poly of polys) appendDrapedPolygon(pArr, poly, meshZ, lift, DRAPE_MAX_EDGE_M);
      if (!pArr.length) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pArr, 3));
      if (uvScale > 0) {
        const uvs = new Float32Array((pArr.length / 3) * 2);
        for (let i = 0; i < pArr.length / 3; i++) {
          uvs[i * 2] = pArr[i * 3] * uvScale;
          uvs[i * 2 + 1] = pArr[i * 3 + 2] * uvScale;
        }
        geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
      }
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      mesh.name = name;
      mesh.renderOrder = order;
      grp.add(mesh);
    };
    // 真实 481 块 OSM 城市绿化草坪带与道路隔离绿岛
    // 2.5D 风格：不再使用卫星影像提取的植被碎斑（grass_sat_count 块，追加在数组末尾），只保留 OSM 标注草坪
    const osmGrass = rs.grass.slice(0, Math.max(0, rs.grass.length - ((rs as { grass_sat_count?: number }).grass_sat_count ?? 0)));
    makeDrapedMesh(
      osmGrass,
      LAYER.grass,
      0,
      (() => {
        const gm = new THREE.MeshStandardMaterial({ color: 0x60743f, roughness: 0.90, metalness: 0.0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
        addSurfaceTex(gm, "grass", 2.5, 0.8, 0.7);
        return gm;
      })(),
      "realOsmGrass",
      1,
    );
    // 真实 28 块 OSM 大型沥青停车场（含精细车位标线纹理）
    makeDrapedMesh(
      rs.parking,
      LAYER.parking,
      0.045,
      new THREE.MeshStandardMaterial({ map: parkingLotTexture(), color: 0xb8bec6, roughness: 0.86, metalness: 0.04, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      "realOsmParking",
      2,
    );
    // 真实 OSM 步行石材广场
    makeDrapedMesh(
      rs.paved,
      LAYER.paved,
      0.08,
      new THREE.MeshStandardMaterial({ map: plazaPaverTexture(), color: 0xe6dfd2, roughness: 0.78, metalness: 0.04, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      "realOsmPaved",
      2,
    );
    // 真实 OSM 运动场（网球场蓝绿 / 足球场翠绿）
    const courtPolys = rs.pitches.filter((p) => p.sport === "tennis" || p.sport === "basketball").map((p) => p.poly);
    const turfPolys = rs.pitches.filter((p) => p.sport !== "tennis" && p.sport !== "basketball").map((p) => p.poly);
    makeDrapedMesh(
      courtPolys,
      LAYER.pitch,
      0,
      new THREE.MeshStandardMaterial({ color: 0x2e6e8e, roughness: 0.75, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      "realOsmCourts",
      2,
    );
    makeDrapedMesh(
      turfPolys,
      LAYER.pitch,
      0,
      new THREE.MeshStandardMaterial({ color: 0x3b8c42, roughness: 0.85, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      "realOsmTurf",
      2,
    );
    // 真实 OSM 海滨沙滩
    makeDrapedMesh(
      rs.beach,
      LAYER.beach,
      0,
      (() => { const bm = new THREE.MeshStandardMaterial({ color: 0xe6d8b8, roughness: 0.94, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }); return bm; })(),
      "realOsmBeach",
      1,
    );
  }

  // 3. 分级公路网（road_network v2，由 tools/build_road_network.py 从 OSM 原始道路生成）：
  //    车行主路按 OSM lanes 定宽并绘制车道分隔线；服务路；路口补块；隧道洞口；桥梁
  const rn = fe.road_network;
  type RoadRec = { line: [number, number][]; half_w: number; lanes?: number; oneway?: boolean; cls?: string };
  const majorList: RoadRec[] = rn?.major ?? (fe.roads ?? []).map((line) => ({ line, half_w: 3.4 }));
  // 服务路清理：
  //  1) OSM 188608415 是 W 酒店西翼网壳檐下的落客车道（卫星图上被网壳遮住），单独画出来会变成草地上一条孤立的掉头弯，删除；
  //  2) 其余服务路凡穿进建筑 / 看台足迹的部分裁掉（OSM 把场内通道画进了建筑内部）。
  const MINOR_EXCLUDE = new Set([188608415]);
  const bldBoxes = solidBuildings(fe).filter((b) => b.footprint.length >= 3).map((b) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of b.footprint) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return { fp: b.footprint, x0, x1, y0, y1 };
  });
  const inBld = (x: number, y: number): boolean => {
    for (const b of bldBoxes) if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1 && pointInPoly2D(x, y, b.fp)) return true;
    return false;
  };
  const minorList: RoadRec[] = [];
  for (const rd of (rn?.minor ?? []) as (RoadRec & { osm?: number })[]) {
    if (rd.osm && MINOR_EXCLUDE.has(rd.osm)) continue;
    // 以 2 m 步长重采样，按“是否在建筑内”切成若干段
    let run: [number, number][] = [];
    const flush = () => { if (run.length >= 2) { let L = 0; for (let k = 1; k < run.length; k++) L += Math.hypot(run[k][0] - run[k - 1][0], run[k][1] - run[k - 1][1]); if (L > 8) minorList.push({ ...rd, line: run }); } run = []; };
    for (let i = 0; i + 1 < rd.line.length; i++) {
      const [ax, ay] = rd.line[i], [bx, by] = rd.line[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2));
      for (let k = 0; k < n; k++) {
        const x = ax + ((bx - ax) * k) / n, y = ay + ((by - ay) * k) / n;
        if (inBld(x, y)) flush(); else run.push([x, y]);
      }
    }
    const last = rd.line[rd.line.length - 1];
    if (!inBld(last[0], last[1])) run.push(last);
    flush();
  }
  const majorPos: number[] = [];
  const dashPos: number[] = [];
  const lampPts: THREE.Vector3[] = [];
  /** 沿折线在横向 offset 处铺一条标线（dash=true 为 3 m 实 / 9 m 空 的车道虚线，否则为实线） */
  const pushMarking = (line: [number, number][], offset: number, width: number, dash: boolean): void => {
    let acc = 0;
    for (let i = 0; i + 1 < line.length; i++) {
      const [x0, y0] = line[i], [x1, y1] = line[i + 1];
      const segL = Math.hypot(x1 - x0, y1 - y0);
      if (segL < 0.8) { acc += segL; continue; }
      const ux = (x1 - x0) / segL, uy = (y1 - y0) / segL;
      const ox = -uy * offset, oy = ux * offset;
      const nx = -uy * width / 2, ny = ux * width / 2;
      let d = 0;
      while (d < segL) {
        let step: number;
        let on = true;
        if (dash) {
          const phase = (acc + d) % 12;
          on = phase < 3;
          step = Math.min(segL - d, on ? 3 - phase : 12 - phase);
        } else step = Math.min(segL - d, 6);
        if (on && step > 0.3) {
          const ax = x0 + ux * d + ox, ay = y0 + uy * d + oy;
          const bx = x0 + ux * (d + step) + ox, by = y0 + uy * (d + step) + oy;
          const A = toThree(ax + nx, ay + ny, meshZ(ax, ay) + LAYER.roadMarking);
          const B = toThree(ax - nx, ay - ny, meshZ(ax, ay) + LAYER.roadMarking);
          const C = toThree(bx + nx, by + ny, meshZ(bx, by) + LAYER.roadMarking);
          const D = toThree(bx - nx, by - ny, meshZ(bx, by) + LAYER.roadMarking);
          for (const v of [A, B, C, B, D, C]) dashPos.push(v.x, v.y, v.z);
        }
        d += Math.max(0.3, step);
      }
      acc += segL;
    }
  };
  const kerbPos: number[] = [];
  for (const rd of majorList) {
    appendDrapedRibbon(majorPos, rd.line, rd.half_w, meshZ, LAYER.majorRoad, 6);
    // 路缘石 + 人行道：主路两侧各外扩约 1.8 m 的浅色混凝土带（阿联酋城市道路常见做法，宽度为估算），
    // 让主干道 / 支路 / 服务路在俯视下有清晰的等级与边界
    const cls = rd.cls ?? "";
    if (cls.startsWith("secondary") || cls === "unclassified" || cls === "residential" || cls === "tertiary") {
      appendDrapedRibbon(kerbPos, rd.line, rd.half_w + (cls.startsWith("secondary") && !cls.endsWith("link") ? 2.2 : 1.4), meshZ, LAYER.majorRoad - 0.02, 6);
      if ((rd.lanes ?? 1) >= 2) { pushMarking(rd.line, rd.half_w - 0.35, 0.14, false); pushMarking(rd.line, -(rd.half_w - 0.35), 0.14, false); }
    }
    // 车道线：单行 n 车道画 n-1 条虚线；双向道路画中心线（4 车道及以上为实线）及同向分隔虚线；单车道不画
    const lanes = rd.lanes ?? 2;
    const oneway = rd.oneway ?? false;
    const lw = (rd.half_w - 0.5) * 2 / Math.max(1, lanes);
    if (rn?.version === 2) {
      if (oneway) {
        for (let k = 1; k < lanes; k++) pushMarking(rd.line, -lanes * lw / 2 + k * lw, 0.15, true);
      } else if (lanes >= 2) {
        pushMarking(rd.line, 0, lanes >= 4 ? 0.2 : 0.15, lanes < 4);
        for (let k = 1; k < lanes / 2; k++) { pushMarking(rd.line, k * lw, 0.15, true); pushMarking(rd.line, -k * lw, 0.15, true); }
      }
      if ((rd.cls ?? "").startsWith("secondary")) {
        pushMarking(rd.line, rd.half_w - 0.45, 0.15, false);
        pushMarking(rd.line, -(rd.half_w - 0.45), 0.15, false);
      }
    } else {
      pushMarking(rd.line, 0, 0.28, true);
    }
    // 路灯：仅 secondary 级主干道，右侧路缘外 1.2 m，每 45 m 一盏（间距为估算）
    if (rn?.version === 2 && !(rd.cls ?? "").startsWith("secondary")) continue;
    let accLamp = 22;
    for (let i = 0; i + 1 < rd.line.length; i++) {
      const [x0, y0] = rd.line[i], [x1, y1] = rd.line[i + 1];
      const segL = Math.hypot(x1 - x0, y1 - y0);
      if (segL < 1.0) continue;
      const ux = (x1 - x0) / segL, uy = (y1 - y0) / segL;
      let dl = 0;
      while (accLamp + (segL - dl) >= 45 && lampPts.length < 420) {
        dl += 45 - accLamp;
        accLamp = 0;
        const lx = x0 + ux * dl + uy * (rd.half_w + 1.2);
        const ly = y0 + uy * dl - ux * (rd.half_w + 1.2);
        lampPts.push(toThree(lx, ly, meshZ(lx, ly) + LAYER.majorRoad + LAMP_HEAD_M));
      }
      accLamp += segL - dl;
    }
  }
  // 路口补块：多条道路共用端点处补一个圆盘，消除路段拼接缝
  for (const [jx, jy, jr] of rn?.joints ?? []) {
    const nSeg = 14;
    for (let k = 0; k < nSeg; k++) {
      const a0 = (k / nSeg) * Math.PI * 2, a1 = ((k + 1) / nSeg) * Math.PI * 2;
      const P0 = toThree(jx, jy, meshZ(jx, jy) + LAYER.majorRoad - 0.005);
      const x1 = jx + Math.cos(a0) * jr, y1 = jy + Math.sin(a0) * jr;
      const x2 = jx + Math.cos(a1) * jr, y2 = jy + Math.sin(a1) * jr;
      const P1 = toThree(x1, y1, meshZ(x1, y1) + LAYER.majorRoad - 0.005), P2 = toThree(x2, y2, meshZ(x2, y2) + LAYER.majorRoad - 0.005);
      for (const v of [P0, P1, P2]) majorPos.push(v.x, v.y, v.z);
    }
  }
  if (kerbPos.length) {
    const kg = new THREE.BufferGeometry();
    kg.setAttribute("position", new THREE.Float32BufferAttribute(kerbPos, 3));
    kg.computeVertexNormals();
    const km = new THREE.MeshStandardMaterial({ color: 0xcfc8ba, roughness: 0.86, metalness: 0.02, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    addSurfaceTex(km, "concrete", 2.0, 0.5, 0.3);
    const kMesh = new THREE.Mesh(kg, km);
    kMesh.receiveShadow = true;
    kMesh.name = "roadKerbs";
    kMesh.renderOrder = 2;
    grp.add(kMesh);
  }
  if (rn?.tunnels?.length) grp.add(buildTunnelPortals(rn.tunnels as RoadTunnel[], meshZ));
  if (rn?.bridges?.length) grp.add(buildBridges(rn.bridges as RoadBridge[], meshZ));
  if (majorPos.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(majorPos, 3));
    g.computeVertexNormals();
    const rMat = new THREE.MeshStandardMaterial({
      color: 0x41454c,
      roughness: 0.82,
      metalness: 0.05,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    addSurfaceTex(rMat, "asphalt", 2.0, 0.6, 0.45);
    const m = new THREE.Mesh(g, rMat);
    m.receiveShadow = true;
    m.name = "roads";
    m.renderOrder = 3;
    grp.add(m);
  }
  if (dashPos.length) {
    const dg = new THREE.BufferGeometry();
    dg.setAttribute("position", new THREE.Float32BufferAttribute(dashPos, 3));
    const dm = new THREE.Mesh(dg, new THREE.MeshBasicMaterial({ color: 0xeae6dc, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    dm.name = "roadMarkings";
    dm.renderOrder = 3;
    grp.add(dm);
  }
  const minorPos: number[] = [];
  for (const rd of minorList) appendDrapedRibbon(minorPos, rd.line, rd.half_w, meshZ, LAYER.minorRoad, 6);
  if (minorPos.length) {
    const mg = new THREE.BufferGeometry();
    mg.setAttribute("position", new THREE.Float32BufferAttribute(minorPos, 3));
    mg.computeVertexNormals();
    const mm = new THREE.Mesh(mg, new THREE.MeshStandardMaterial({
      color: 0x8b867c,
      roughness: 0.90,
      metalness: 0.02,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }));
    mm.receiveShadow = true;
    mm.name = "minorRoads";
    mm.renderOrder = 2;
    grp.add(mm);
  }
  if (lampPts.length) {
    const lampGrp = new THREE.Group();
    lampGrp.name = "roadStreetLights";
    lampGrp.visible = false;
    const spMat = new THREE.SpriteMaterial({
      map: starGlowTexture(),
      color: new THREE.Color(1.45, 1.15, 0.72),
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const poolGeo = new THREE.PlaneGeometry(24, 24);
    poolGeo.rotateX(-Math.PI / 2);
    const poolMat = new THREE.MeshBasicMaterial({
      map: groundPoolTexture(),
      color: 0xffbf6b,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    });
    for (const lp of lampPts) {
      const sp = new THREE.Sprite(spMat);
      sp.position.copy(lp);
      sp.scale.set(8.5, 8.5, 1);
      lampGrp.add(sp);
      // 真实投射在柏油路面上的圆形暖金路灯光池（光落地，告别悬空光点感）
      const pm = new THREE.Mesh(poolGeo, poolMat);
      pm.position.set(lp.x, lp.y - LAMP_HEAD_M + 0.03, lp.z); // 光池贴在路面上方 3 cm
      pm.renderOrder = 4;
      lampGrp.add(pm);
    }
    grp.add(lampGrp);
  }

  // 4. 现代中东建筑群（升级为 PBR + 精致屋顶女儿墙压顶 + 多色系建筑立面）
  const geos: THREE.BufferGeometry[] = [];
  const parapetGeos: THREE.BufferGeometry[] = [];
  const landmarkGeos: THREE.BufferGeometry[] = [];
  const roofUnitGeos: THREE.BufferGeometry[] = [];
  const namedGeos: THREE.BufferGeometry[] = [];
  const waterPolys = (fe.water ?? []).filter((w) => w.length >= 3);
  const ptInWater = (x: number, y: number): boolean => {
    for (const poly of waterPolys) if (pointInPoly2D(x, y, poly)) return true;
    return false;
  };
  const modernPalette = [0xe8e3d9, 0xded9cf, 0xd8dfe6, 0xeae5db, 0xcfd6de, 0xe2d8c8];
  solidBuildings(fe).forEach((b, bIdx) => {
    // 维修区大楼、W 酒店、法拉利世界均由 landmarks.ts 精细雕塑级建筑模型取代
    if (
      ds.venue?.id === "ymc" &&
      (b.osm_id === "way/133907082" ||
        b.osm_id === "way/139010069" ||
        String(b.osm_id ?? "").startsWith("ymc-landmark/w-hotel"))
    ) return;
    if (ds.venue?.id === "ymc" && waterPolys.length && b.footprint.every(([x, y]) => ptInWater(x, y))) return;
    const shape = new THREE.Shape(b.footprint.map(([x, y]) => new THREE.Vector2(x, y)));
    const jitter = (bIdx % 9) * 0.018;
    const minH = Number.isFinite(b.min_height_m as number) ? Math.max(0, (b.min_height_m as number) + jitter * 0.5) : 0;
    const sink = minH > 0 ? 0 : 4;
    const spanH = Math.max(0.5, b.height_m + jitter - minH) + sink;
    const g = new THREE.ExtrudeGeometry(shape, { depth: spanH, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    let sx = 0, sy = 0;
    for (const p of b.footprint) { sx += p[0]; sy += p[1]; }
    const baseElev = ts.z(sx / b.footprint.length, sy / b.footprint.length);
    // B-06：底面下沉到足迹内最低的渲染地形高度（顶点 + 内部 5 m 网格采样），而不是质心地形；
    // 地图边缘的地形网格有 edgeBlend 下坠，按质心取底会悬空 0.9–2.3 m。屋顶高度仍以质心地形为基准，不变。
    let bottom = baseElev + minH - sink;
    if (minH <= 0) {
      bottom = Math.min(baseElev, footprintMinZ(b.footprint, meshZ)) - sink;
    }
    const topAbs = baseElev + minH - sink + spanH;
    g.scale(1, (topAbs - bottom) / spanH, 1);
    g.translate(0, bottom, 0);
    const ng = ni(g);
    ng.computeVertexNormals();
    const role = b.role ?? "";
    // 立面类型：0 玻璃幕墙（具名酒店 / 高层 / 写字楼）；1 米色外墙方窗（住宅、低层商业，亚斯岛最常见）；2 金属板（车棚、仓库、在建、设备房）
    const bt = String(b.building ?? "yes");
    const nm = String(b.name ?? "");
    const isPlain = bt === "carport" || bt === "roof" || bt === "service" || bt === "construction" || bt === "warehouse" || bt === "industrial";
    const isGlass = !isPlain && (bt === "hotel" || bt === "office" || /Hotel|Radisson|Crowne|Park Inn|Staybridge|Hilton|Centro|Rotana|Tower|Media|Arena/i.test(nm) || b.height_m >= 22);
    const facadeType = isPlain ? 2 : isGlass ? 0 : 1;
    const stuccoPalette = [0xe9dcc4, 0xe2d2b6, 0xf0e8d8, 0xdccbaa, 0xece4d6, 0xd8c9ad];
    const plainPalette = [0xc9ccd0, 0xd6d6d2, 0xbfc4c8];
    const baseHex = role === "wing_bridge" ? PALETTE.wingBridge
      : role === "glass_tower" ? PALETTE.glassTower
      : role === "red_column" ? PALETTE.redColumn
      : role === "tower" ? 0xd9e1e8
      : facadeType === 1 ? stuccoPalette[Math.floor(hash01(bIdx * 17 + 5) * stuccoPalette.length)]
      : facadeType === 2 ? plainPalette[Math.floor(hash01(bIdx * 13 + 3) * plainPalette.length)]
      : modernPalette[Math.floor(hash01(bIdx * 17 + 5) * modernPalette.length)];
    const nrm = ng.getAttribute("normal");
    const cols = new Float32Array(nrm.count * 3);
    const cMain = new THREE.Color(baseHex);
    const cUnder = new THREE.Color(role === "wing_bridge" ? PALETTE.wingUnderside : baseHex);
    const cRoof = cMain.clone().multiplyScalar(0.86);
    for (let i = 0; i < nrm.count; i++) {
      const ny = nrm.getY(i);
      const c = ny < -0.5 ? cUnder : ny > 0.5 ? cRoof : cMain;
      cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
    }
    ng.setAttribute("color", new THREE.BufferAttribute(cols, 3));
    ng.setAttribute("aFacade", new THREE.BufferAttribute(new Float32Array(nrm.count).fill(facadeType), 1));
    // 屋顶设备：面积 > 250 m² 的平屋顶放 1–4 台空调机组 / 水箱（位置按哈希取足迹内点，尺寸为常见规格估算）
    if (facadeType !== 2 && b.height_m >= 6 && b.footprint.length >= 3) {
      let area = 0, cx2 = 0, cy2 = 0;
      for (let k = 0; k < b.footprint.length; k++) { const [x0, y0] = b.footprint[k], [x1, y1] = b.footprint[(k + 1) % b.footprint.length]; area += x0 * y1 - x1 * y0; }
      area = Math.abs(area) / 2;
      for (const [x, y] of b.footprint) { cx2 += x; cy2 += y; }
      cx2 /= b.footprint.length; cy2 /= b.footprint.length;
      if (area > 250) {
        const nUnits = Math.min(4, 1 + Math.floor(area / 900));
        const r0 = Math.sqrt(area) * 0.22;
        for (let k = 0; k < nUnits; k++) {
          const a = hash01(bIdx * 31 + k * 7) * Math.PI * 2, rr = r0 * hash01(bIdx * 11 + k * 3);
          const ux = cx2 + Math.cos(a) * rr, uy = cy2 + Math.sin(a) * rr;
          if (!pointInPoly2D(ux, uy, b.footprint)) continue;
          const w = 2.4 + hash01(bIdx + k) * 2.6, d = 1.8 + hash01(bIdx * 3 + k) * 1.8, h = 1.4 + hash01(bIdx * 5 + k) * 1.0;
          const box = new THREE.BoxGeometry(w, h, d);
          box.translate(ux, topAbs + h / 2, -uy);
          roofUnitGeos.push(box);
        }
      }
    }
    const isLandmark = minH > 0 || role === "wing_bridge" || role === "glass_tower";
    if (isLandmark) landmarkGeos.push(ng);
    else if (nm) namedGeos.push(ng); // 具名建筑（酒店、场馆等）在 2.5D 风格下保留原色
    else geos.push(ng);

    // 给 6 m 以上现代建筑屋顶增加一圈 0.55 m 白色女儿墙压顶（轮廓瞬间变锐利高级）
    if (b.height_m >= 6.0 && b.footprint.length >= 3 && b.footprint.length <= 28) {
      const topY = baseElev + b.height_m + jitter;
      const fp = b.footprint;
      const pPos: number[] = [];
      for (let i = 0; i < fp.length; i++) {
        const [x0, y0] = fp[i];
        const [x1, y1] = fp[(i + 1) % fp.length];
        const v0 = toThree(x0, y0, topY - 0.05);
        const v1 = toThree(x1, y1, topY - 0.05);
        const v2 = toThree(x0, y0, topY + 0.52);
        const v3 = toThree(x1, y1, topY + 0.52);
        for (const v of [v0, v1, v2, v1, v3, v2]) pPos.push(v.x, v.y, v.z);
      }
      if (pPos.length) {
        const pg = new THREE.BufferGeometry();
        pg.setAttribute("position", new THREE.Float32BufferAttribute(pPos, 3));
        pg.computeVertexNormals();
        parapetGeos.push(pg);
      }
    }
  });
  if (geos.length) {
    const merged = mergeGeometries(geos);
    merged.computeVertexNormals();
    const bmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.56, metalness: 0.16 });
    addFacade(bmat, 0x3b6785);
    const mesh = new THREE.Mesh(merged, bmat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = "buildings";
    grp.add(mesh);
  }
  if (namedGeos.length) {
    const mergedN = mergeGeometries(namedGeos);
    mergedN.computeVertexNormals();
    const nmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.2 });
    addFacade(nmat, 0x3b6785);
    const meshN = new THREE.Mesh(mergedN, nmat);
    meshN.castShadow = true;
    meshN.receiveShadow = true;
    meshN.name = "buildingsNamed";
    grp.add(meshN);
  }
  if (roofUnitGeos.length) {
    const ru = new THREE.Mesh(mergeGeometries(roofUnitGeos), new THREE.MeshStandardMaterial({ color: 0xb9bdc0, roughness: 0.55, metalness: 0.35 }));
    ru.castShadow = true; ru.receiveShadow = true; ru.name = "roofUnits";
    grp.add(ru);
  }
  if (parapetGeos.length) {
    const mergedP = mergeGeometries(parapetGeos);
    const pm = new THREE.Mesh(mergedP, new THREE.MeshStandardMaterial({ color: 0xf1f4f8, roughness: 0.45, metalness: 0.1, side: THREE.DoubleSide }));
    pm.name = "buildingParapets";
    grp.add(pm);
  }
  if (landmarkGeos.length) {
    const mergedL = mergeGeometries(landmarkGeos);
    mergedL.computeVertexNormals();
    const lmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.25 });
    addFacade(lmat, 0x4d7d99);
    const meshL = new THREE.Mesh(mergedL, lmat);
    meshL.castShadow = true;
    meshL.receiveShadow = true;
    meshL.name = "landmarks";
    grp.add(meshL);
  }

  return grp;
}
