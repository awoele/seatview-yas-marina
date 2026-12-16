import { LAYER } from "./layers";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { toThree } from "../data";

/** road_network v2 中的隧道与桥梁记录（坐标为项目 ENU，x=东、y=北） */
export interface RoadTunnel {
  line: [number, number][];
  half_w: number;
  kind: "road" | "foot";
  portals: number[];
  osm?: number;
  name?: string | null;
}
export interface RoadBridge {
  line: [number, number][];
  half_w: number;
  kind: "road" | "foot";
  over: "track" | "water" | "road";
  clearance_m: number;
  osm?: number;
  name?: string | null;
}

type ZFn = (x: number, y: number) => number;

/** 在 ENU 中放置一个盒子：中心 (cx,cy,cz)，沿 (ux,uy) 方向长 len，横向宽 wid，高 h */
function boxENU(cx: number, cy: number, cz: number, ux: number, uy: number, len: number, wid: number, h: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(len, h, wid);
  // BoxGeometry 的 x 轴对齐道路方向；three 坐标中 ENU(ux,uy) → (ux, 0, -uy)
  g.rotateY(Math.atan2(uy, ux));
  const p = toThree(cx, cy, cz);
  g.translate(p.x, p.y, p.z);
  return g;
}

/**
 * 隧道洞口（示意）：OSM 只给出隧道走向与 layer=-1，不含洞口埋深与坡道长度，
 * 因此在洞口位置以“洞门框 + 黑色洞口 + 两侧挡墙”表达道路在此转入地下，而不是断在沙地上。
 */
export function buildTunnelPortals(tunnels: RoadTunnel[], meshZ: ZFn): THREE.Group {
  const grp = new THREE.Group();
  grp.name = "roadTunnelPortals";
  const concrete: THREE.BufferGeometry[] = [];
  const mouth: THREE.BufferGeometry[] = [];
  for (const tn of tunnels) {
    const L = tn.line;
    if (L.length < 2) continue;
    for (const end of tn.portals) {
      const p = end === 0 ? L[0] : L[L.length - 1];
      const q = end === 0 ? L[1] : L[L.length - 2];
      let ux = q[0] - p[0], uy = q[1] - p[1];
      const l = Math.hypot(ux, uy) || 1;
      ux /= l; uy /= l; // 指向隧道内部
      const nx = -uy, ny = ux;
      const z0 = meshZ(p[0], p[1]) + LAYER.majorRoad; // S-08：洞门立在路面上（旧 +0.5）
      const road = tn.kind === "road";
      const W = 2 * tn.half_w + (road ? 1.0 : 0.6);
      const H = road ? 5.6 : 3.0;
      const T = road ? 1.2 : 0.6;
      // 两侧立柱 + 顶梁
      for (const s of [-1, 1]) {
        concrete.push(boxENU(p[0] + nx * s * (W / 2 + 0.4), p[1] + ny * s * (W / 2 + 0.4), z0 + (H + T) / 2, ux, uy, 1.2, 0.8, H + T));
      }
      concrete.push(boxENU(p[0], p[1], z0 + H + T / 2, ux, uy, 1.2, W + 1.6, T));
      // 洞口内部黑色空腔
      mouth.push(boxENU(p[0] + ux * 1.2, p[1] + uy * 1.2, z0 + H / 2, ux, uy, 1.4, W, H));
      // 洞口外侧挡墙：沿道路向外 18 m，高度由洞门高度渐降至 0.8 m
      if (road) {
        const segs = 6, len = 18;
        for (let k = 0; k < segs; k++) {
          const a = (k + 0.5) / segs;
          const hh = (H + T) * (1 - a) + 0.8 * a;
          const cx = p[0] - ux * len * a, cy = p[1] - uy * len * a;
          for (const s of [-1, 1]) {
            const wx = cx + nx * s * (W / 2 + 0.4), wy = cy + ny * s * (W / 2 + 0.4);
            concrete.push(boxENU(wx, wy, meshZ(wx, wy) + hh / 2 + 0.05, ux, uy, len / segs + 0.05, 0.5, hh));
          }
        }
      }
    }
  }
  if (concrete.length) {
    const m = new THREE.Mesh(mergeGeometries(concrete), new THREE.MeshStandardMaterial({ color: 0xc9c3b6, roughness: 0.85 }));
    m.name = "tunnelPortalStructure";
    m.castShadow = true; m.receiveShadow = true;
    grp.add(m);
  }
  if (mouth.length) {
    const m = new THREE.Mesh(mergeGeometries(mouth), new THREE.MeshBasicMaterial({ color: 0x07080a }));
    m.name = "tunnelPortalMouth";
    grp.add(m);
  }
  return grp;
}

/** 桥梁：桥面按“两端接地、中段抬升到跨越物之上净空 clearance_m”生成，含桥面板、栏杆与桥墩。净空为估算值。 */
export function buildBridges(bridges: RoadBridge[], meshZ: ZFn): THREE.Group {
  const grp = new THREE.Group();
  grp.name = "roadBridges";
  const deckTop: number[] = [];
  const footTop: number[] = [];
  const struct: THREE.BufferGeometry[] = [];
  for (const br of bridges) {
    // 1. 加密为 2 m 间距
    const pts: [number, number][] = [];
    for (let i = 0; i + 1 < br.line.length; i++) {
      const [x0, y0] = br.line[i], [x1, y1] = br.line[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 2));
      for (let k = 0; k < n; k++) pts.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]);
    }
    pts.push(br.line[br.line.length - 1]);
    if (pts.length < 2) continue;
    const s: number[] = [0];
    for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const Ltot = s[s.length - 1];
    const g = pts.map(([x, y]) => meshZ(x, y));
    const za = g[0] + LAYER.majorRoad, zb = g[g.length - 1] + LAYER.majorRoad; // S-08：桥头与路面同高（旧 +0.56）
    let gmax = -Infinity;
    for (let i = 0; i < g.length; i++) if (s[i] > Ltot * 0.2 && s[i] < Ltot * 0.8) gmax = Math.max(gmax, g[i]);
    if (!Number.isFinite(gmax)) gmax = Math.max(...g);
    const thick = br.kind === "road" ? 1.1 : 0.6;
    const zTop = Math.max(za, zb, gmax + br.clearance_m + thick);
    const Lr = Math.min(Ltot / 2.4, br.kind === "road" ? 40 : 14);
    const zAt = (i: number): number => {
      const d = Math.min(s[i], Ltot - s[i]);
      const a = Math.min(1, d / Lr);
      const sm = a * a * (3 - 2 * a);
      const base = za + ((zb - za) * s[i]) / Ltot;
      return base + (zTop - base) * sm;
    };
    const hw = br.half_w;
    const top = br.kind === "road" ? deckTop : footTop;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
      const l = Math.hypot(x1 - x0, y1 - y0);
      if (l < 0.05) continue;
      const ux = (x1 - x0) / l, uy = (y1 - y0) / l, nx = -uy, ny = ux;
      const z0 = zAt(i), z1 = zAt(i + 1);
      const A = toThree(x0 + nx * hw, y0 + ny * hw, z0), B = toThree(x0 - nx * hw, y0 - ny * hw, z0);
      const C = toThree(x1 + nx * hw, y1 + ny * hw, z1), D = toThree(x1 - nx * hw, y1 - ny * hw, z1);
      for (const v of [A, B, C, B, D, C]) top.push(v.x, v.y, v.z);
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
      // 桥面板侧面（厚度）与两侧栏杆
      if (cz - meshZ(cx, cy) > 0.9) struct.push(boxENU(cx, cy, cz - thick / 2, ux, uy, l + 0.05, 2 * hw, thick));
      for (const sd of [-1, 1]) struct.push(boxENU(cx + nx * sd * (hw - 0.15), cy + ny * sd * (hw - 0.15), cz + 0.55, ux, uy, l + 0.05, 0.25, 1.1));
    }
    // 桥墩：平台段两端各一组
    for (const frac of [Lr / Ltot, 1 - Lr / Ltot]) {
      let k = 0;
      while (k < s.length - 1 && s[k] < Ltot * frac) k++;
      const [px, py] = pts[k];
      const zg = meshZ(px, py);
      const h = zAt(k) - thick - zg;
      if (h < 1.5) continue;
      const k2 = Math.min(pts.length - 1, k + 1);
      let ux = pts[k2][0] - pts[Math.max(0, k2 - 1)][0], uy = pts[k2][1] - pts[Math.max(0, k2 - 1)][1];
      const l = Math.hypot(ux, uy) || 1; ux /= l; uy /= l;
      struct.push(boxENU(px, py, zg + h / 2, ux, uy, 1.2, Math.max(1.2, 2 * hw - 1.0), h));
    }
  }
  const mk = (arr: number[], color: number, name: string): void => {
    if (!arr.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.85, side: THREE.DoubleSide }));
    m.name = name; m.receiveShadow = true;
    grp.add(m);
  };
  mk(deckTop, 0x50555e, "bridgeDeckRoad");
  mk(footTop, 0xd9d2c4, "bridgeDeckFoot");
  if (struct.length) {
    const m = new THREE.Mesh(mergeGeometries(struct), new THREE.MeshStandardMaterial({ color: 0xd3cdc0, roughness: 0.8 }));
    m.name = "bridgeStructure";
    m.castShadow = true; m.receiveShadow = true;
    grp.add(m);
  }
  return grp;
}
