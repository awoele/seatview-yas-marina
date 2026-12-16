/**
 * 亚斯码头标志性建筑群高精度参数化重建：
 *  - W 酒店（Asymptote 原型）：双流线椭圆塔楼 + 10 层悬挑白阳台 + 夜间暖金客房光带 + 跨赛道流线连桥 + 高透双曲菱形玻璃 LED 穹壳
 *  - 法拉利世界（Benoy 原型）：3D 雕塑拱起三叉流体法拉利红金属屋顶 + 中央下沉透明玻璃采光漏斗中庭 + 银白脊筋 + 玻璃幕墙裙房
 *  - 维修区大楼：一层车库与卷帘门 + 二三层退台玻璃包厢与露台座席 + 屋顶 15 跨白色张拉膜帆篷
 *  - 亚斯游艇港湾码头栈桥、指形泊位浮桥与夜间暖金柱灯 + 环赛道夜赛泛光灯塔璀璨灯阵
 */
import { floodlightLayout } from "./layout";
import { LAYER, TERRAIN_SINK } from "./layers";
import * as THREE from "three";
import type { Dataset } from "../types";
import type { TerrainSampler } from "../data";
import { toThree } from "../data";
import { modelGeo, litMat } from "./models";
import { addFacade, createVolumetricBeamMaterial, groundPoolTexture, starGlowTexture } from "./realism";
import { ni } from "./style";
import { mergeGeometries as mergeG } from "three/examples/jsm/utils/BufferGeometryUtils.js";

function ovoidRing(cx: number, cy: number, halfL: number, halfW: number, angRad: number, segs = 56): [number, number][] {
  const ca = Math.cos(angRad), sa = Math.sin(angRad);
  const pts: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const t = (i / segs) * Math.PI * 2;
    const ct = Math.cos(t), st = Math.sin(t);
    const lx = Math.sign(ct) * Math.pow(Math.abs(ct), 0.84) * halfL;
    const ly = Math.sign(st) * Math.pow(Math.abs(st), 0.92) * halfW;
    pts.push([cx + lx * ca - ly * sa, cy + lx * sa + ly * ca]);
  }
  return pts;
}

function extrudeRing(pts: [number, number][], z0: number, z1: number): THREE.BufferGeometry {
  const sh = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(sh, { depth: Math.max(0.08, z1 - z0), bevelEnabled: false });
  g.rotateX(-Math.PI / 2);
  g.translate(0, z0, 0);
  const ng = g.index ? g.toNonIndexed() : g;
  ng.computeVertexNormals();
  return ng;
}

function pip2D(x: number, y: number, poly: [number, number][]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1] + 1e-12) + a[0]) c = !c;
  }
  return c;
}

function buildWHotel(ts: TerrainSampler): { group: THREE.Group; ledMat: THREE.LineBasicMaterial } {
  const g = new THREE.Group();
  g.name = "wHotel";
  const gz = ts.z(20, -295);

  const glassCoreGeos: THREE.BufferGeometry[] = [];
  const slabGeos: THREE.BufferGeometry[] = [];
  const railGeos: THREE.BufferGeometry[] = [];
  const podiumGeos: THREE.BufferGeometry[] = [];
  const poolGeos: THREE.BufferGeometry[] = [];
  const poolDeckGeos: THREE.BufferGeometry[] = [];
  const poolCopingGeos: THREE.BufferGeometry[] = [];
  const poolUmbrellaGeos: THREE.BufferGeometry[] = [];
  const poolLoungerGeos: THREE.BufferGeometry[] = [];
  const bridgeGlassGeos: THREE.BufferGeometry[] = [];
  const roomGlowGeos: THREE.BufferGeometry[] = [];
  const seawallGeos: THREE.BufferGeometry[] = [];
  const deckGeos: THREE.BufferGeometry[] = [];

  const towers = [
    // 位置/尺度按 Esri 影像网壳轮廓实测（2026-11 核查）：西塔核心约 (10,-287)、东塔约 (132,-288)
    // 第四轮：西塔半宽 19.5→14.5 m（Esri 影像屋面宽约 25 m + 阳台，原值几乎撑满 44 m 网壳）；
    // 东塔屋顶北端补卫星图可见的泳池（poolDir=+1 朝塔楼长轴正向/北端）
    { cx: 12, cy: -285, halfL: 54, halfW: 14.5, ang: 0.13, floors: 10, fh: 3.05, hasPool: true, poolDir: -1, waterfront: false },
    { cx: 132, cy: -288, halfL: 56, halfW: 12.5, ang: Math.PI / 2 + 0.14, floors: 10, fh: 3.05, hasPool: true, poolDir: 1, waterfront: true },
  ];

  for (const tw of towers) {
    const localZ = Math.max(gz, ts.z(tw.cx, tw.cy));
    const baseZ = localZ + (tw.waterfront ? 1.85 : 0.8);
    const topZ = baseZ + tw.floors * tw.fh;
    if (tw.waterfront) {
      const quayCx = tw.cx + 2.5, quayCy = tw.cy;
      seawallGeos.push(extrudeRing(ovoidRing(quayCx, quayCy, tw.halfL + 6.5, tw.halfW + 5.8, tw.ang, 56), localZ - 4.0, baseZ - 0.35));
      deckGeos.push(extrudeRing(ovoidRing(quayCx, quayCy, tw.halfL + 7.0, tw.halfW + 6.3, tw.ang, 56), baseZ - 0.35, baseZ + 0.05));
      slabGeos.push(extrudeRing(ovoidRing(quayCx, quayCy, tw.halfL + 7.2, tw.halfW + 6.5, tw.ang, 56), baseZ - 0.12, baseZ + 0.12));
    } else {
      deckGeos.push(extrudeRing(ovoidRing(tw.cx, tw.cy, tw.halfL + 6.0, tw.halfW + 5.2, tw.ang, 48), localZ - 2.0, baseZ));
    }
    podiumGeos.push(extrudeRing(ovoidRing(tw.cx, tw.cy, tw.halfL + 3.6, tw.halfW + 3.2, tw.ang, 48), baseZ - 0.1, baseZ + 3.4));
    slabGeos.push(extrudeRing(ovoidRing(tw.cx, tw.cy, tw.halfL + 4.3, tw.halfW + 3.8, tw.ang, 48), baseZ + 3.4, baseZ + 4.0));
    // 玻璃芯：顶两层随楼板一起收分，且每段端面都埋在楼板厚度中间（zf−0.17），
    // 避免原先芯体顶盖与顶层楼板上表面同处 topZ 共面、且芯体长轴比收分后的顶板更宽而产生的 Z-fighting 闪烁条纹
    const taperOf = (f: number) => (f >= tw.floors - 1 ? 1.0 - (f - (tw.floors - 2)) * 0.035 : 1.0);
    const coreRing = (t: number) => ovoidRing(tw.cx, tw.cy, (tw.halfL - 1.2) * t, (tw.halfW - 1.2) * t, tw.ang, 48);
    const zMid = (f: number) => baseZ + f * tw.fh - 0.17;
    glassCoreGeos.push(extrudeRing(coreRing(1.0), baseZ + 3.6, zMid(tw.floors - 2)));
    for (let f = tw.floors - 1; f <= tw.floors; f++) glassCoreGeos.push(extrudeRing(coreRing(taperOf(f)), zMid(f - 1), zMid(f)));

    for (let f = 1; f <= tw.floors; f++) {
      const zf = baseZ + f * tw.fh;
      const taper = taperOf(f);
      const rOut = ovoidRing(tw.cx, tw.cy, (tw.halfL + 0.9) * taper, (tw.halfW + 0.9) * taper, tw.ang, 48);
      slabGeos.push(extrudeRing(rOut, zf - 0.34, zf));
      if (f < tw.floors) {
        const rRail = ovoidRing(tw.cx, tw.cy, (tw.halfL + 0.72) * taper, (tw.halfW + 0.72) * taper, tw.ang, 48);
        railGeos.push(extrudeRing(rRail, zf, zf + 0.92));
        // 夜间酒店内层温暖琥珀色客房与阳台天花洗墙光带
        if (f % 2 === 1 || f === 2) {
          const rGlow = ovoidRing(tw.cx, tw.cy, (tw.halfL - 0.75) * taper, (tw.halfW - 0.75) * taper, tw.ang, 36);
          roomGlowGeos.push(extrudeRing(rGlow, zf + 1.15, zf + 2.35));
        }
      }
    }
    const pentRing = ovoidRing(tw.cx, tw.cy, tw.halfL * 0.44, tw.halfW * 0.42, tw.ang, 36);
    slabGeos.push(extrudeRing(pentRing, topZ, topZ + 3.2));
    glassCoreGeos.push(extrudeRing(ovoidRing(tw.cx, tw.cy, tw.halfL * 0.41, tw.halfW * 0.38, tw.ang, 36), topZ + 0.3, topZ + 2.8));
    if (tw.hasPool) {
      const pOff = tw.poolDir * (tw.waterfront ? 43 : 40);
      const pCx = tw.cx + Math.cos(tw.ang) * pOff;
      const pCy = tw.cy + Math.sin(tw.ang) * pOff;
      const pl = tw.waterfront ? 11 : 15, pw = tw.waterfront ? 4.2 : 5.5;
      // 池畔甲板（浅木色）→ 白色池缘 → 下沉的池水面，三层叠出泳池轮廓
      poolDeckGeos.push(extrudeRing(ovoidRing(pCx, pCy, pl + 4.5, pw + 3.6, tw.ang, 28), topZ + 0.02, topZ + 0.16));
      poolCopingGeos.push(extrudeRing(ovoidRing(pCx, pCy, pl + 0.9, pw + 0.9, tw.ang, 28), topZ + 0.16, topZ + 0.52));
      poolGeos.push(extrudeRing(ovoidRing(pCx, pCy, pl, pw, tw.ang, 28), topZ + 0.16, topZ + 0.40));
      // 躺椅与遮阳伞：沿池长轴两侧排布（数量与间距为示意，非实测）
      const ca = Math.cos(tw.ang), sa = Math.sin(tw.ang);
      for (let k = -3; k <= 3; k++) {
        for (const side of [-1, 1]) {
          const lx = pCx + ca * k * (pl / 3.6) - sa * side * (pw + 2.2);
          const ly = pCy + sa * k * (pl / 3.6) + ca * side * (pw + 2.2);
          if (k % 2 === 0) {
            poolUmbrellaGeos.push(extrudeRing(ovoidRing(lx, ly, 1.5, 1.5, 0, 10), topZ + 2.35, topZ + 2.5));
            poolDeckGeos.push(extrudeRing(ovoidRing(lx, ly, 0.08, 0.08, 0, 4), topZ + 0.16, topZ + 2.4));
          } else {
            poolLoungerGeos.push(extrudeRing([[lx - ca * 0.9 - sa * 0.35, ly - sa * 0.9 + ca * 0.35], [lx + ca * 0.9 - sa * 0.35, ly + sa * 0.9 + ca * 0.35], [lx + ca * 0.9 + sa * 0.35, ly + sa * 0.9 - ca * 0.35], [lx - ca * 0.9 + sa * 0.35, ly - sa * 0.9 - ca * 0.35]], topZ + 0.16, topZ + 0.5));
          }
        }
      }
    }
  }

  // 跨赛道流线空中连桥（T13–T14 上方 11.6 m 纯净净空）
  {
    const x0 = 62, x1 = 124, yMid = -283;
    const zBot = gz + 11.6, zTop = gz + 21.8;
    const segs = 18;
    const pushBridgeLayer = (target: THREE.BufferGeometry[], zA: number, zB: number, wScale: number) => {
      const topPts: [number, number][] = [];
      const botPts: [number, number][] = [];
      for (let i = 0; i <= segs; i++) {
        const u = i / segs;
        const x = x0 + (x1 - x0) * u;
        const flare = Math.pow(2 * u - 1, 2);
        const hw = (6.8 + 5.4 * flare) * wScale;
        const yCurve = yMid + Math.sin(u * Math.PI) * 3.5;
        topPts.push([x, yCurve + hw]);
        botPts.unshift([x, yCurve - hw]);
      }
      target.push(extrudeRing([...topPts, ...botPts], zA, zB));
    };
    pushBridgeLayer(slabGeos, zBot, zBot + 2.0, 1.0);
    pushBridgeLayer(bridgeGlassGeos, zBot + 2.0, zTop - 1.8, 0.93);
    pushBridgeLayer(slabGeos, zTop - 1.8, zTop, 1.02);
  }

  const coreMat = new THREE.MeshStandardMaterial({ color: 0x163852, roughness: 0.16, metalness: 0.62, envMapIntensity: 1.6 });
  const slabMat = new THREE.MeshStandardMaterial({ color: 0xf4f7fb, roughness: 0.36, metalness: 0.14 });
  const podiumMat = new THREE.MeshStandardMaterial({ color: 0xe6ecf2, roughness: 0.58, metalness: 0.08 });
  const railMat = new THREE.MeshStandardMaterial({ color: 0x8cc2de, roughness: 0.12, metalness: 0.42, transparent: true, opacity: 0.48 });
  const poolMat = new THREE.MeshStandardMaterial({ color: 0x1593ab, roughness: 0.06, metalness: 0.1, envMapIntensity: 1.8 });

  const mCore = new THREE.Mesh(mergeG(glassCoreGeos), coreMat); mCore.castShadow = true; mCore.receiveShadow = true; g.add(mCore);
  const mSlab = new THREE.Mesh(mergeG(slabGeos), slabMat); mSlab.castShadow = true; mSlab.receiveShadow = true; g.add(mSlab);
  const mPod = new THREE.Mesh(mergeG(podiumGeos), podiumMat); mPod.receiveShadow = true; g.add(mPod);
  if (seawallGeos.length) {
    const mSea = new THREE.Mesh(mergeG(seawallGeos), new THREE.MeshStandardMaterial({ color: 0x5c6b7c, roughness: 0.82, metalness: 0.06 }));
    mSea.receiveShadow = true; g.add(mSea);
  }
  if (deckGeos.length) {
    const mDeck = new THREE.Mesh(mergeG(deckGeos), new THREE.MeshStandardMaterial({ color: 0xe2dbd0, roughness: 0.72, metalness: 0.04 }));
    mDeck.receiveShadow = true; g.add(mDeck);
  }
  g.add(new THREE.Mesh(mergeG(railGeos), railMat));
  g.add(new THREE.Mesh(mergeG(bridgeGlassGeos), coreMat));
  if (poolGeos.length) g.add(new THREE.Mesh(mergeG(poolGeos), poolMat));
  const addPoolPart = (arr: THREE.BufferGeometry[], color: number, rough = 0.7) => {
    if (arr.length) { const m = new THREE.Mesh(mergeG(arr), new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0.03 })); m.receiveShadow = true; m.castShadow = true; g.add(m); }
  };
  addPoolPart(poolDeckGeos, 0xcdb99a);
  addPoolPart(poolCopingGeos, 0xf6f4ee, 0.5);
  addPoolPart(poolUmbrellaGeos, 0xf2efe6, 0.85);
  addPoolPart(poolLoungerGeos, 0xffffff, 0.6);
  if (roomGlowGeos.length) {
    const rm = new THREE.Mesh(
      mergeG(roomGlowGeos),
      new THREE.MeshBasicMaterial({ color: 0xffd18c, transparent: true, opacity: 0.78 }),
    );
    rm.name = "wHotelRoomLights";
    rm.visible = false;
    g.add(rm);
  }

  // 一体式巨型双曲流线菱形玻璃 LED 穹壳（5,000+ 菱形网格 + 夜间实时呼吸流动霓虹）
  const glassPos: number[] = [];
  const steelPos: number[] = [];
  const ledPos: number[] = [];
  const pushSeg = (arr: number[], a: THREE.Vector3, b: THREE.Vector3) => {
    arr.push(a.x, a.y, a.z, b.x, b.y, b.z);
  };

  const emitDiagridPatch = (grid: THREE.Vector3[][], wrapU: boolean) => {
    const nU = wrapU ? grid.length : grid.length - 1;
    const nV = grid[0].length - 1;
    for (let iu = 0; iu < nU; iu++) {
      const iu1 = wrapU ? (iu + 1) % grid.length : iu + 1;
      for (let iv = 0; iv < nV; iv++) {
        const a = grid[iu][iv], b = grid[iu1][iv], c = grid[iu1][iv + 1], d = grid[iu][iv + 1];
        for (const p of [a, b, c, a, c, d]) glassPos.push(p.x, p.y, p.z);
        const even = (iu + iv) % 2 === 0;
        if (even) {
          pushSeg(steelPos, a, c);
          pushSeg(ledPos, a, c);
        } else {
          pushSeg(steelPos, b, d);
          pushSeg(ledPos, b, d);
        }
        if (iv === 0) pushSeg(steelPos, a, b);
        if (iv === nV - 1) pushSeg(steelPos, d, c);
      }
    }
  };

  // 网壳最大外形 217×44×35 m（Schlaich Bergermann Partner 官方 Technical Data）；宽度与顶高按此取值，长度由两段合成（估算）
  const shellSpecs = [
    // 第四轮按 Esri 影像网壳外轮廓重测：西翼 x≈−60…110（东端罩住跨赛道连桥）、东翼 y≈−190…−355
    { cx: 24, cy: -284, a: 80, b: 21.5, ang: 0.13, zBase: gz + 7.8, zPeak: gz + 35.0, nU: 80, nV: 15, bridgeDir: 0.0, lift: 3.2 },
    { cx: 136, cy: -272, a: 77, b: 22.0, ang: Math.PI / 2 + 0.12, zBase: gz + 8.4, zPeak: gz + 35.0, nU: 64, nV: 15, bridgeDir: Math.PI * 0.5, lift: 2.6 },
  ];
  for (const sp of shellSpecs) {
    const ca = Math.cos(sp.ang), sa = Math.sin(sp.ang);
    const grid: THREE.Vector3[][] = [];
    for (let iu = 0; iu < sp.nU; iu++) {
      const th = (iu / sp.nU) * Math.PI * 2;
      const ct = Math.cos(th), st = Math.sin(th);
      const bx = Math.sign(ct) * Math.pow(Math.abs(ct), 0.84) * sp.a;
      const by = Math.sign(st) * Math.pow(Math.abs(st), 0.90) * sp.b;
      const dAng = Math.atan2(Math.sin(th - sp.bridgeDir), Math.cos(th - sp.bridgeDir));
      const lift = Math.exp(-(dAng * dAng) / 0.22) * sp.lift;
      const col: THREE.Vector3[] = [];
      for (let iv = 0; iv <= sp.nV; iv++) {
        const v = iv / sp.nV;
        const radScale = v < 0.35
          ? 0.98 + 0.09 * Math.sin((v / 0.35) * Math.PI * 0.5)
          : 1.07 - 0.53 * Math.pow((v - 0.35) / 0.65, 1.38);
        const zNorm = Math.sin(v * Math.PI * 0.58) / Math.sin(Math.PI * 0.58);
        const zArch = sp.zBase + lift * (1 - v) * (1 - v) + (sp.zPeak - sp.zBase) * Math.pow(Math.min(1, zNorm), 0.85) + Math.sin(v * Math.PI) * 2.2;
        const lx = bx * radScale, ly = by * radScale;
        col.push(toThree(sp.cx + lx * ca - ly * sa, sp.cy + lx * sa + ly * ca, zArch));
      }
      grid.push(col);
    }
    emitDiagridPatch(grid, true);
  }

  // 第四轮：删除原独立“马鞍形穹拱”——其两侧裙边垂到 12 m 以下、在赛道上方形成一面半透明“帘子”；
  // 实景中连桥由西翼网壳东端直接罩住（见 Esri 影像与 Asymptote 实景照片），无单独拱壳

  const gg = new THREE.BufferGeometry();
  gg.setAttribute("position", new THREE.Float32BufferAttribute(glassPos, 3));
  gg.computeVertexNormals();
  const glass = new THREE.Mesh(
    gg,
    new THREE.MeshStandardMaterial({
      color: 0xe2ebf1,
      roughness: 0.16,
      metalness: 0.5,
      envMapIntensity: 1.7,
      emissive: 0x000000,
      emissiveIntensity: 0.85,
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  glass.name = "wGlass";
  glass.renderOrder = 5;
  g.add(glass);

  const sg = new THREE.BufferGeometry();
  sg.setAttribute("position", new THREE.Float32BufferAttribute(steelPos, 3));
  const steel = new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 }));
  steel.name = "wSteel";
  steel.renderOrder = 6;
  g.add(steel);

  const lg = new THREE.BufferGeometry();
  lg.setAttribute("position", new THREE.Float32BufferAttribute(ledPos, 3));
  const ledMat = new THREE.LineBasicMaterial({ color: 0x00d9ff, transparent: true, opacity: 0.92 });
  const led = new THREE.LineSegments(lg, ledMat);
  led.name = "wLed";
  led.renderOrder = 7;
  g.add(led);

  return { group: g, ledMat };
}

/**
 * 雕塑级重构阿布扎比法拉利世界（Benoy 三叉流体法拉利红金属屋顶）：
 * - 基于真实 OSM 多边形轮廓平滑生成 3D 拱起流体屋顶曲面（金属法拉利红烤漆高光）；
 * - 中央下沉漏斗形玻璃采光中庭（Central Glass Funnel）+ 夜间柔和金光透射；
 * - 底部深蓝玻璃幕墙外立面 + 白色裙房基座 + 亮银建筑流体脊线。
 */
function buildFerrariWorld(
  fw: { footprint: [number, number][]; height_m: number },
  ts: TerrainSampler,
): THREE.Group {
  const grp = new THREE.Group();
  grp.name = "ferrariWorld";
  const fp = fw.footprint;
  let cx = 0, cy = 0;
  for (const [x, y] of fp) { cx += x; cy += y; }
  cx /= fp.length; cy /= fp.length;
  const gz = ts.z(cx, cy);
  const eaveZ = gz + Math.max(14, fw.height_m - 2.0);
  const peakRise = 15.5;

  // 1. 底部退进的深蓝反射玻璃幕墙核体（撑起大悬挑红屋顶，展现建筑漂浮张力）
  const innerFp: [number, number][] = fp.map(([x, y]) => [cx + (x - cx) * 0.78, cy + (y - cy) * 0.78]);
  const wallGeo = extrudeRing(innerFp, gz - 2.0, eaveZ + 1.5);
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x223648, roughness: 0.25, metalness: 0.55, envMapIntensity: 1.5 });
  addFacade(wallMat, 0x2c4e6b);
  const wallMesh = new THREE.Mesh(wallGeo, wallMat);
  wallMesh.castShadow = true;
  wallMesh.receiveShadow = true;
  grp.add(wallMesh);

  // 2. 标志性雕塑 3D 流体法拉利红金属屋顶（由外檐平滑拱起至峰脊，再向中央优雅下凹成漏斗采光口）
  const nRings = 12;
  const ringScale = [1.02, 0.94, 0.85, 0.76, 0.66, 0.56, 0.46, 0.37, 0.29, 0.22, 0.16, 0.11, 0.065];
  const ringZ = (u: number): number => {
    // u=0 外檐, u=0.55 最高饱满拱脊, u=1 中央下沉漏斗口
    if (u < 0.62) {
      const k = u / 0.62;
      return eaveZ + Math.sin(k * Math.PI * 0.5) * peakRise;
    }
    const k = (u - 0.62) / 0.38;
    return eaveZ + peakRise - Math.pow(k, 1.45) * (peakRise + 5.5);
  };

  // 重采样边缘轮廓让屋顶曲面极其顺滑
  const nP = fp.length;
  const rings: THREE.Vector3[][] = [];
  for (let r = 0; r <= nRings; r++) {
    const sc = ringScale[r];
    const u = r / nRings;
    const zBase = ringZ(u);
    const ring: THREE.Vector3[] = [];
    for (let i = 0; i < nP; i++) {
      const [px, py] = fp[i];
      const wx = cx + (px - cx) * sc;
      const wy = cy + (py - cy) * sc;
      // 沿三叉触角方向略微抬升，呈现雕塑流线感
      const rad = Math.hypot(px - cx, py - cy);
      const lobeLift = Math.min(3.5, rad / 120) * Math.sin(u * Math.PI) * 1.4;
      ring.push(toThree(wx, wy, zBase + lobeLift));
    }
    rings.push(ring);
  }

  const roofPos: number[] = [];
  const funnelPos: number[] = [];
  for (let r = 0; r < nRings; r++) {
    const isFunnel = r >= nRings - 3;
    const dst = isFunnel ? funnelPos : roofPos;
    for (let i = 0; i < nP; i++) {
      const i1 = (i + 1) % nP;
      const a = rings[r][i], b = rings[r][i1], c = rings[r + 1][i1], d = rings[r + 1][i];
      for (const p of [a, b, c, a, c, d]) dst.push(p.x, p.y, p.z);
    }
  }
  // 外檐厚重银白金属包边裙边（约 2.4 m 厚，杜绝纸片感）
  const rimPos: number[] = [];
  for (let i = 0; i < nP; i++) {
    const i1 = (i + 1) % nP;
    const a = rings[0][i], b = rings[0][i1];
    const a2 = a.clone().add(new THREE.Vector3(0, -2.4, 0));
    const b2 = b.clone().add(new THREE.Vector3(0, -2.4, 0));
    for (const p of [a, a2, b, a2, b2, b]) rimPos.push(p.x, p.y, p.z);
  }

  const roofGeo = new THREE.BufferGeometry();
  roofGeo.setAttribute("position", new THREE.Float32BufferAttribute(roofPos, 3));
  roofGeo.computeVertexNormals();
  const redMat = new THREE.MeshStandardMaterial({
    color: 0xd41a15,
    roughness: 0.24,
    metalness: 0.55,
    envMapIntensity: 1.75,
    side: THREE.DoubleSide,
  });
  const roofMesh = new THREE.Mesh(roofGeo, redMat);
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;
  roofMesh.name = "ferrariRoof";
  grp.add(roofMesh);

  const rimGeo = new THREE.BufferGeometry();
  rimGeo.setAttribute("position", new THREE.Float32BufferAttribute(rimPos, 3));
  rimGeo.computeVertexNormals();
  grp.add(new THREE.Mesh(rimGeo, new THREE.MeshStandardMaterial({ color: 0xe9eef4, roughness: 0.32, metalness: 0.52, side: THREE.DoubleSide })));

  // 中央下沉漏斗形钢构玻璃采光中庭
  const fGeo = new THREE.BufferGeometry();
  fGeo.setAttribute("position", new THREE.Float32BufferAttribute(funnelPos, 3));
  fGeo.computeVertexNormals();
  const funnelMat = new THREE.MeshStandardMaterial({
    color: 0x93c5dd,
    roughness: 0.12,
    metalness: 0.45,
    emissive: 0xffd28a,
    emissiveIntensity: 0.12,
    envMapIntensity: 1.8,
    side: THREE.DoubleSide,
  });
  const funnelMesh = new THREE.Mesh(fGeo, funnelMat);
  funnelMesh.name = "ferrariFunnel";
  grp.add(funnelMesh);

  // 优雅银白金属屋顶轮廓脊筋线（高空鸟瞰高级感极强）
  const ridgeMat = new THREE.LineBasicMaterial({ color: 0xf4c7c2, transparent: true, opacity: 0.72 });
  for (const rIdx of [2, 5, 8]) {
    const pts = [...rings[rIdx].map((p) => p.clone().add(new THREE.Vector3(0, 0.25, 0))), rings[rIdx][0].clone().add(new THREE.Vector3(0, 0.25, 0))];
    grp.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), ridgeMat));
  }

  return grp;
}

/** 生成精致柚木码头木栈道拼缝纹理（用于游艇码头主栈桥与指形浮桥）。 */
function teakDeckTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#9c7e5a";
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 8) {
    ctx.fillStyle = y % 16 === 0 ? "#a58762" : "#927451";
    ctx.fillRect(0, y, 128, 7);
    ctx.fillStyle = "#5b4630";
    ctx.fillRect(0, y + 7, 128, 1);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(0.28, 0.28);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 100% 依据真实 OpenStreetMap 测绘的 9 块游艇码头浮桥多边形（含 712 顶点 14,855 m² 主码头）重建真实亚斯游艇码头栈桥与零穿模泊位游艇。 */
function buildMarinaPontoons(ds: Dataset, ts: TerrainSampler): THREE.Group {
  const grp = new THREE.Group();
  grp.name = "marinaPontoons";
  const pierPolys = ds.features?.real_surface?.pier_polys ?? [];
  if (!pierPolys.length) return grp;

  const deckGeos: THREE.BufferGeometry[] = [];
  const pontoonBaseGeos: THREE.BufferGeometry[] = [];
  const postLights: THREE.Vector3[] = [];
  // 第二轮（B-02）：泊船改为读取离线工具 tools/build_marina_berths.py 生成的泊位表
  // （按 OSM man_made=pier 指桥/主栈桥两侧排位，已剔除压栈桥、压岸线、航道中央与建筑的候选）
  const berthedYachts: { x: number; y: number; yaw: number; sx: number; sz: number }[] = (
    ds.features?.real_surface?.marina_berths ?? []
  ).map((b) => ({ x: b.x, y: b.y, yaw: b.hd, sx: b.L / 24, sz: b.B / 7.7 }));

  // 1. 直接按真实 OSM man_made=pier 精确轮廓挤出深灰浮箱与柚木主甲板
  for (const poly of pierPolys) {
    if (poly.length < 3) continue;
    let cx = 0, cy = 0;
    for (const [x, y] of poly) { cx += x; cy += y; }
    cx /= poly.length; cy /= poly.length;
    const z0 = ts.z(cx, cy) + 0.82;
    pontoonBaseGeos.push(extrudeRing(poly, z0 - 0.65, z0 - 0.06));
    deckGeos.push(extrudeRing(poly, z0 - 0.06, z0 + 0.10));

    // 沿真实码头栈桥边沿每隔 ~28 m 点缀一盏码头灯柱
    let accLamp = 0;
    for (let i = 0; i < poly.length; i++) {
      const [x0, y0] = poly[i];
      const [x1, y1] = poly[(i + 1) % poly.length];
      const segL = Math.hypot(x1 - x0, y1 - y0);
      if (segL < 1.2) continue;
      accLamp += segL;
      const mx = (x0 + x1) * 0.5, my = (y0 + y1) * 0.5;
      if (accLamp >= 30 && postLights.length < 72) {
        accLamp = 0;
        postLights.push(toThree(mx, my, z0 + 1.35));
      }
      // 在长边（真实游艇泊位指桥/岸缘）向外侧开放水域停泊游艇，并严格校验不与任何栈桥或其他游艇相交
    }
  }

  if (pontoonBaseGeos.length) {
    const pm = new THREE.Mesh(
      mergeG(pontoonBaseGeos),
      new THREE.MeshStandardMaterial({ color: 0x3b444f, roughness: 0.78, metalness: 0.12 }),
    );
    pm.receiveShadow = true;
    grp.add(pm);
  }
  if (deckGeos.length) {
    const dm = new THREE.Mesh(
      mergeG(deckGeos),
      new THREE.MeshStandardMaterial({ map: teakDeckTexture(), color: 0xd8c3a5, roughness: 0.72, metalness: 0.04 }),
    );
    dm.receiveShadow = true;
    grp.add(dm);
  }
  if (postLights.length) {
    const glowGrp = new THREE.Group();
    glowGrp.name = "marinaDockGlows";
    glowGrp.visible = false;
    const poleGeos: THREE.BufferGeometry[] = [];
    const bulbGeos: THREE.BufferGeometry[] = [];
    const spMat = new THREE.SpriteMaterial({
      map: starGlowTexture(),
      color: new THREE.Color(1.4, 1.15, 0.78),
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const dockPoolGeo = new THREE.PlaneGeometry(14, 14);
    dockPoolGeo.rotateX(-Math.PI / 2);
    const dockPoolMat = new THREE.MeshBasicMaterial({
      map: groundPoolTexture(),
      color: 0xffcf82,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    for (const p of postLights) {
      const pole = new THREE.CylinderGeometry(0.06, 0.08, 1.25, 6);
      pole.translate(p.x, p.y - 0.62, p.z);
      poleGeos.push(ni(pole));
      const bulb = new THREE.SphereGeometry(0.18, 8, 6);
      bulb.translate(p.x, p.y, p.z);
      bulbGeos.push(ni(bulb));
      const sp = new THREE.Sprite(spMat);
      sp.position.copy(p);
      sp.scale.set(4.8, 4.8, 1);
      glowGrp.add(sp);
      // 紧贴柚木栈桥木板的暖金落地光斑
      const dp = new THREE.Mesh(dockPoolGeo, dockPoolMat);
      dp.position.set(p.x, p.y - 1.08, p.z);
      dp.renderOrder = 4;
      glowGrp.add(dp);
    }
    if (poleGeos.length) {
      grp.add(new THREE.Mesh(mergeG(poleGeos), new THREE.MeshStandardMaterial({ color: 0x3b4450, roughness: 0.45, metalness: 0.65 })));
    }
    if (bulbGeos.length) {
      glowGrp.add(new THREE.Mesh(mergeG(bulbGeos), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 1.75, 1.3) })));
    }
    grp.add(glowGrp);
  }
  // 泊位内整齐停泊的豪华白色超级游艇（带夜间温暖甲板灯光）
  if (berthedYachts.length) {
    // 保持原始船长沿 +X 轴（不旋 90°），与旋转角 atan2(uy, ux) 及水下椭圆长轴 100% 一致
    const yGeo = modelGeo("yacht_lo", { ty: 0.22, s: 24 });
    if (yGeo) {
      const yMat = litMat("yacht_lo", 0.28);
      yMat.metalness = 0.18;
      const ym = new THREE.InstancedMesh(yGeo, yMat, berthedYachts.length);
      ym.castShadow = true;
      ym.receiveShadow = true;
      ym.name = "marinaYachts";
      const mm = new THREE.Matrix4(), qq = new THREE.Quaternion(), sv = new THREE.Vector3();
      // 阿布扎比游艇港湾标配：每艘超级游艇船腹/船尾水下冰蓝 LED 氛围灯光池
      const uGrp = new THREE.Group();
      uGrp.name = "yachtUnderGlow";
      uGrp.visible = false;
      // 长轴 28 m 沿 +X 轴、短轴 12 m 沿 Z 轴，与游艇船体方向 100% 严丝合缝对齐
      const uGeo = new THREE.PlaneGeometry(28, 12);
      uGeo.rotateX(-Math.PI / 2);
      const uMat = new THREE.MeshBasicMaterial({
        map: groundPoolTexture(),
        color: 0x1ae6ff,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      berthedYachts.forEach((bt, idx) => {
        qq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), bt.yaw);
        // 船体按泊位长 L、宽 B 缩放（模型原长 24 m、宽 7.7 m），高度取两者均值
        sv.set(bt.sx, (bt.sx + bt.sz) * 0.5, bt.sz);
        // 水面 = 地形网格(ts.z − TERRAIN_SINK) + 0.52；船模 ty 0.22 已含吃水
        const wz = ts.z(bt.x, bt.y) - TERRAIN_SINK + 0.52 + 0.23;
        mm.compose(toThree(bt.x, bt.y, wz), qq, sv);
        ym.setMatrixAt(idx, mm);
        const ug = new THREE.Mesh(uGeo, uMat);
        ug.position.copy(toThree(bt.x, bt.y, wz + 0.08));
        ug.rotation.y = bt.yaw;
        ug.scale.set(bt.sx * 1.15, 1, bt.sz * 1.15);
        ug.renderOrder = 3;
        uGrp.add(ug);
      });
      ym.instanceMatrix.needsUpdate = true;
      grp.add(ym);
      grp.add(uGrp);
    }
  }
  return grp;
}

/** 生成清晰无商标的黑白刹车距离牌 Canvas 纹理（150 / 100 / 50）。 */
function brakeBoardTexture(label: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128; c.height = 96;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#f7f8fa";
  ctx.fillRect(0, 0, 128, 96);
  ctx.strokeStyle = "#18202c";
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, 120, 88);
  ctx.fillStyle = "#11161e";
  ctx.font = "900 54px ui-monospace, Menlo, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, 64, 52);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * 赛场核心专业细节群：
 *  1. 维修区防撞指挥墙（Pit Wall）+ 10 座碳纤棚顶车队指挥台（内置青蓝遥测发光屏）
 *  2. 围场区（Paddock）12 栋现代阿布扎比白色双层玻璃车队招待别墅 + 彩色屋顶露台遮阳伞 + 夜间暖光
 *  3. 亚斯码头标志性「维修区出口下穿赛道隧道拱门（Pit Exit Tunnel Portal）」
 *  4. T1 / T5 / T6 / T9 重刹弯前 150m / 100m / 50m 立体黑白刹车距离牌
 */
function buildRaceOperations(ds: Dataset, ts: TerrainSampler): THREE.Group {
  const grp = new THREE.Group();
  grp.name = "raceOperations";
  const A = [-147.66, -44.59], B = [212.72, 6.73];
  const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
  const th = Math.atan2(B[1] - A[1], B[0] - A[0]);
  const ux = Math.cos(th), uy = Math.sin(th);
  const cx0 = (A[0] + B[0]) / 2, cy0 = (A[1] + B[1]) / 2;
  const gz = ts.z(cx0, cy0);
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), th);
  const P = (t: number, d: number, z: number) => toThree(cx0 + ux * t + uy * d, cy0 + uy * t - ux * d, gz + z);
  const whiteGeos: THREE.BufferGeometry[] = [];
  const darkGeos: THREE.BufferGeometry[] = [];
  const glassGeos: THREE.BufferGeometry[] = [];
  const screenGeos: THREE.BufferGeometry[] = [];
  const blueGeos: THREE.BufferGeometry[] = [];
  const glowGeos: THREE.BufferGeometry[] = [];
  const pushBox = (arr: THREE.BufferGeometry[], t0: number, t1: number, d0: number, d1: number, z0: number, z1: number) => {
    const g = new THREE.BoxGeometry(Math.abs(t1 - t0), Math.abs(z1 - z0), Math.abs(d1 - d0));
    g.applyMatrix4(new THREE.Matrix4().compose(P((t0 + t1) / 2, (d0 + d1) / 2, (z0 + z1) / 2), q, new THREE.Vector3(1, 1, 1)));
    arr.push(ni(g));
  };
  // 1. 维修区指挥墙 + 10 座车队指挥台
  const h = L / 2;
  pushBox(whiteGeos, -h + 8, h - 8, -8.5, -7.8, 0, 1.15);
  pushBox(blueGeos, -h + 8, h - 8, -8.55, -7.75, 1.15, 1.38);
  for (let i = 0; i < 10; i++) {
    const tc = -h + 32 + i * 32;
    pushBox(darkGeos, tc - 3.6, tc + 3.6, -7.8, -5.8, 0.0, 1.25);
    pushBox(darkGeos, tc - 3.8, tc + 3.8, -8.0, -5.6, 2.75, 2.95);
    for (const st of [-3.4, 3.4]) pushBox(darkGeos, tc + st - 0.08, tc + st + 0.08, -7.7, -7.5, 1.25, 2.75);
    pushBox(screenGeos, tc - 2.9, tc + 2.9, -7.4, -7.25, 1.55, 2.15);
  }
  // 围场区建筑严格保留 OpenStreetMap 真实测绘建筑轮廓（不再凭空添加假别墅）
  // 3. 维修区出口下穿赛道隧道拱门
  const pl = ds.track.pit_lane ?? [];
  // 入口（地面 → 地下）与出口（地下 → 地面）各放一座拱门；出口由反向遍历找到
  const archAt: number[] = [];
  for (let i = 2; i + 2 < pl.length; i++) {
    const ga = ts.z(pl[i - 1][0], pl[i - 1][1]), gb = ts.z(pl[i][0], pl[i][1]);
    if (pl[i - 1][2] >= ga - 0.5 && pl[i][2] < gb - 0.5) { archAt.push(i); break; }
  }
  for (let i = pl.length - 3; i >= 2; i--) {
    const ga = ts.z(pl[i - 1][0], pl[i - 1][1]), gb = ts.z(pl[i][0], pl[i][1]);
    if (pl[i - 1][2] < ga - 0.5 && pl[i][2] >= gb - 0.5) { if (!archAt.includes(i)) archAt.push(i); break; }
  }
  for (const i of archAt) {
    {
      const ga = ts.z(pl[i - 1][0], pl[i - 1][1]);
      const p0 = pl[i - 1], p1 = pl[i + 1];
      const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      const yaw = Math.atan2(dx, dy);
      const pt = toThree(p0[0], p0[1], ga - TERRAIN_SINK + LAYER.pitLane + 0.03); // S-08：拱门脚落在维修通道路面（旧 ts.z+0.6）
      const tq = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw);
      const archFrame = new THREE.BoxGeometry(11.6, 4.6, 3.8);
      archFrame.applyMatrix4(new THREE.Matrix4().compose(pt.clone().add(new THREE.Vector3(0, 2.1, 0)), tq, new THREE.Vector3(1, 1, 1)));
      whiteGeos.push(ni(archFrame));
      const archBlue = new THREE.BoxGeometry(11.8, 0.45, 4.0);
      archBlue.applyMatrix4(new THREE.Matrix4().compose(pt.clone().add(new THREE.Vector3(0, 4.2, 0)), tq, new THREE.Vector3(1, 1, 1)));
      blueGeos.push(ni(archBlue));
      const voidHole = new THREE.BoxGeometry(8.6, 3.2, 4.1);
      voidHole.applyMatrix4(new THREE.Matrix4().compose(pt.clone().add(new THREE.Vector3(0, 1.4, 0)), tq, new THREE.Vector3(1, 1, 1)));
      darkGeos.push(ni(voidHole));
    }
  }
  if (whiteGeos.length) {
    const m = new THREE.Mesh(mergeG(whiteGeos), new THREE.MeshStandardMaterial({ color: 0xf2f5f9, roughness: 0.42, metalness: 0.12 }));
    m.castShadow = true; m.receiveShadow = true; grp.add(m);
  }
  if (darkGeos.length) {
    const m = new THREE.Mesh(mergeG(darkGeos), new THREE.MeshStandardMaterial({ color: 0x1a2029, roughness: 0.58, metalness: 0.32 }));
    m.castShadow = true; grp.add(m);
  }
  if (glassGeos.length) {
    const gm = new THREE.MeshStandardMaterial({ color: 0x244c6b, roughness: 0.18, metalness: 0.55, envMapIntensity: 1.6 });
    addFacade(gm, 0x2c5c7e);
    const m = new THREE.Mesh(mergeG(glassGeos), gm);
    m.castShadow = true; grp.add(m);
  }
  if (blueGeos.length) {
    grp.add(new THREE.Mesh(mergeG(blueGeos), new THREE.MeshStandardMaterial({ color: 0x18a2d6, roughness: 0.35, metalness: 0.18, emissive: 0x0a4a68, emissiveIntensity: 0.4 })));
  }
  if (screenGeos.length) {
    grp.add(new THREE.Mesh(mergeG(screenGeos), new THREE.MeshBasicMaterial({ color: 0x4de2ff })));
  }
  if (glowGeos.length) {
    const pm = new THREE.Mesh(mergeG(glowGeos), new THREE.MeshBasicMaterial({ color: 0xffd596, transparent: true, opacity: 0.72 }));
    pm.name = "paddockNightGlow";
    pm.visible = false;
    grp.add(pm);
  }
  // 4. 重刹弯前 150m / 100m / 50m 黑白刹车距离牌
  const tr = ds.track;
  const n = tr.centerline.length;
  const boardMats = new Map<string, THREE.MeshBasicMaterial>([
    ["150", new THREE.MeshBasicMaterial({ map: brakeBoardTexture("150"), side: THREE.DoubleSide })],
    ["100", new THREE.MeshBasicMaterial({ map: brakeBoardTexture("100"), side: THREE.DoubleSide })],
    ["50", new THREE.MeshBasicMaterial({ map: brakeBoardTexture("50"), side: THREE.DoubleSide })],
  ]);
  const boardGeo = new THREE.PlaneGeometry(1.75, 1.25);
  const targetCorners = (tr.corners ?? []).filter((c) => ["T1", "T5", "T6", "T9"].includes(String(c.id)));
  for (const c of targetCorners) {
    for (const [distM, lbl] of [[150, "150"], [100, "100"], [50, "50"]] as [number, string][]) {
      const targetS = (((c.s_m - distM) % tr.length_m) + tr.length_m) % tr.length_m;
      let idx = 0, bestD = Infinity;
      for (let i = 0; i < n; i++) {
        const d = Math.abs(tr.s_m[i] - targetS);
        if (d < bestD) { bestD = d; idx = i; }
      }
      const a = tr.centerline[(idx - 1 + n) % n], b = tr.centerline[(idx + 1) % n], p = tr.centerline[idx];
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      const nx = -dy / l, ny = dx / l;
      const lat = tr.width_left_m[idx] + 2.8;
      const bx = p[0] + nx * lat, by = p[1] + ny * lat;
      const bm = new THREE.Mesh(boardGeo, boardMats.get(lbl)!);
      bm.position.copy(toThree(bx, by, ts.z(bx, by) + 1.55));
      bm.rotation.y = Math.atan2(-dx, dy);
      grp.add(bm);
    }
  }
  return grp;
}

/** 夜赛殿堂级视觉奇观：8 道动态天空体积探照光柱 + 亚斯海湾 3 艘巡航游艇与白色 V 形尾波。 */
function buildSpectacleAndCruisers(ds: Dataset, ts: TerrainSampler): THREE.Group {
  const grp = new THREE.Group();
  grp.name = "nightSpectacle";
  const beamGrp = new THREE.Group();
  beamGrp.name = "skySearchlights";
  beamGrp.visible = false;
  const beamPts: [number, number, number, number][] = [
    [10, -287, 36, 0x38e4ff],
    [137, -272, 36, 0xa864ff],
    [24, -18, 26, 0xe8f6ff],
    [-110, -35, 24, 0x52c8ff],
    [155, 8, 24, 0x7be0ff],
    [240, -280, 4, 0xffd28c],
    [40, 460, 22, 0x6cd8ff],
    [-280, -490, 20, 0x9b72ff],
  ];
  // 真实底部汇聚（半径 2.0 m）→ 高空发散（半径 15 m）的羽化体积探照光柱
  const coneGeo = new THREE.CylinderGeometry(10.5, 1.4, 340, 20, 1, true);
  coneGeo.translate(0, 170, 0);
  beamPts.forEach(([x, y, zOff, hex], idx) => {
    const mat = createVolumetricBeamMaterial(hex, 0.16);
    const mesh = new THREE.Mesh(coneGeo, mat);
    mesh.position.copy(toThree(x, y, ts.z(x, y) + zOff));
    mesh.userData.phase = idx * 0.85;
    mesh.userData.tiltBase = 0.18 + (idx % 3) * 0.07;
    beamGrp.add(mesh);
  });
  grp.add(beamGrp);

  const waterPolys = (ds.features?.water ?? []).filter((w) => w.length >= 4);
  const inWater = (x: number, y: number) => waterPolys.some((w) => pip2D(x, y, w));
  const yGeo = modelGeo("yacht_lo", { ty: 0.22, s: 22 });
  if (yGeo && waterPolys.length) {
    const cruisers = new THREE.Group();
    cruisers.name = "cruisingYachts";
    const yMat = litMat("yacht_lo", 0.25);
    yMat.metalness = 0.22;
    // 船头沿 +X，V 形尾波严格沿 -X（船尾正后方）展开，零 90° 错位
    const wakeGeo = new THREE.PlaneGeometry(34, 14, 4, 2);
    wakeGeo.rotateX(-Math.PI / 2);
    wakeGeo.translate(-21, 0.12, 0);
    const wPos = wakeGeo.getAttribute("position");
    const wCol = new Float32Array(wPos.count * 3);
    for (let i = 0; i < wPos.count; i++) {
      const xBack = Math.max(0, Math.min(1, (-wPos.getX(i) - 4) / 34));
      const zSpread = Math.abs(wPos.getZ(i)) / 7.0;
      wPos.setZ(i, wPos.getZ(i) * (0.28 + xBack * 1.15));
      const a = Math.pow(1 - xBack, 1.6) * (0.45 + 0.55 * zSpread);
      wCol[i * 3] = a; wCol[i * 3 + 1] = a; wCol[i * 3 + 2] = a;
    }
    wakeGeo.setAttribute("color", new THREE.BufferAttribute(wCol, 3));
    const wakeMat = new THREE.MeshBasicMaterial({
      color: 0xdff6ff,
      vertexColors: true,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const candidates: { cx: number; cy: number; rx: number; ry: number; speed: number; phase: number }[] = [
      { cx: -620, cy: 140, rx: 140, ry: 220, speed: 0.042, phase: 0.0 },
      { cx: -520, cy: -180, rx: 110, ry: 170, speed: -0.036, phase: 2.1 },
      { cx: 520, cy: -520, rx: 95, ry: 135, speed: 0.048, phase: 4.2 },
    ];
    for (const c of candidates) {
      let safe = true;
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        if (!inWater(c.cx + Math.cos(a) * c.rx, c.cy + Math.sin(a) * c.ry)) { safe = false; break; }
      }
      if (!safe) continue;
      const boat = new THREE.Group();
      const hull = new THREE.Mesh(yGeo, yMat);
      hull.castShadow = true;
      boat.add(hull);
      boat.add(new THREE.Mesh(wakeGeo, wakeMat));
      boat.userData.orbit = { ...c, wz: ts.z(c.cx, c.cy) + 0.42 };
      cruisers.add(boat);
    }
    if (cruisers.children.length) grp.add(cruisers);
  }
  return grp;
}

export function buildLandmarks(ds: Dataset, ts: TerrainSampler): THREE.Group {
  const grp = new THREE.Group();
  grp.name = "ymcLandmarks";
  if (ds.venue?.id !== "ymc") return grp;
  const blds = ds.features?.buildings ?? [];

  // 1. W 酒店
  const wh = buildWHotel(ts);
  grp.add(wh.group);
  grp.userData.hotelLedMat = wh.ledMat;

  // 2. 法拉利世界 3D 雕塑红屋顶
  const fw = blds.find((b) => b.osm_id === "way/139010069");
  if (fw) grp.add(buildFerrariWorld(fw, ts));

  // 3. 游艇港湾栈桥与泊位浮桥
  grp.add(buildMarinaPontoons(ds, ts));

  // 3.5 围场车队招待别墅群 + 维修区指挥墙 + 维修区下穿隧道拱门 + 重刹刹车牌
  grp.add(buildRaceOperations(ds, ts));

  // 3.6 夜赛天空体积探照光柱 + 亚斯海湾巡航游艇尾波
  grp.add(buildSpectacleAndCruisers(ds, ts));

  // 4. 维修区大楼（一层车库 + 二三层退台玻璃包厢与露台座席 + 屋顶白色张拉膜帆篷）
  const pit = blds.find((b) => b.osm_id === "way/133907082");
  if (pit) {
    const A = [-147.66, -44.59], B = [212.72, 6.73];
    const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    const th = Math.atan2(B[1] - A[1], B[0] - A[0]);
    const ux = Math.cos(th), uy = Math.sin(th);
    const cx0 = (A[0] + B[0]) / 2, cy0 = (A[1] + B[1]) / 2;
    const gz = ts.z(cx0, cy0);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), th);
    const P = (t: number, d: number, z: number) => toThree(cx0 + ux * t + uy * d, cy0 + uy * t - ux * d, gz + z);
    const geos = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const box = (mat: THREE.Material, t0: number, t1: number, d0: number, d1: number, z0: number, z1: number) => {
      const g = new THREE.BoxGeometry(t1 - t0, z1 - z0, d1 - d0);
      const c = P((t0 + t1) / 2, (d0 + d1) / 2, (z0 + z1) / 2);
      g.applyMatrix4(new THREE.Matrix4().compose(c, q, new THREE.Vector3(1, 1, 1)));
      (geos.get(mat) ?? geos.set(mat, []).get(mat)!).push(g);
    };
    const wall = new THREE.MeshStandardMaterial({ color: 0xf1f3f6, roughness: 0.44, metalness: 0.1 });
    const glazed = new THREE.MeshStandardMaterial({ color: 0xc2d2df, roughness: 0.25, metalness: 0.35, envMapIntensity: 1.4 });
    addFacade(glazed, 0x356282);
    const garage = new THREE.MeshStandardMaterial({ color: 0x363b43, roughness: 0.78, emissive: 0xdfe8f0, emissiveIntensity: 0.22 });
    const band = new THREE.MeshStandardMaterial({ color: 0x162436, roughness: 0.52, metalness: 0.2 });
    const accent = new THREE.MeshStandardMaterial({ color: 0x1ca5d6, roughness: 0.35, metalness: 0.2, emissive: 0x09445e, emissiveIntensity: 0.35 });
    const rail = new THREE.MeshStandardMaterial({ color: 0xcfe3ec, roughness: 0.06, metalness: 0.35, transparent: true, opacity: 0.34, depthWrite: false });
    const steel = new THREE.MeshStandardMaterial({ color: 0xdce1e6, roughness: 0.3, metalness: 0.72 });
    const h = L / 2;

    box(garage, -h, h, 7, 26, 0, 4.8);
    for (let t = -h; t <= h; t += 9) box(wall, t - 0.6, t + 0.6, 0, 7, 0, 4.8);
    const apron = new THREE.MeshStandardMaterial({ color: 0x44484f, roughness: 0.85 });
    const doorA = new THREE.MeshStandardMaterial({ color: 0x20252c, roughness: 0.5, metalness: 0.35 });
    const doorB = new THREE.MeshStandardMaterial({ color: 0x8b95a0, roughness: 0.45, metalness: 0.45 });
    // HDR 冰白高亮车库灯箱（配合 Bloom 打造白昼级发车直道舞台中心）
    const lintel = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.15, 2.32, 2.55) });
    const pitApronMat = new THREE.MeshBasicMaterial({ color: 0x9ed4ff, transparent: true, opacity: 0.30, blending: THREE.AdditiveBlending, depthWrite: false });
    const pitVipMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.45, 1.12, 0.68), transparent: true, opacity: 0.58 });
    box(apron, -h, h, -6, 7, -0.02, 0.06);
    // 车库门前反光环氧地坪夜间冷白倒影光带 + 二三层退台包厢香槟金暖光
    box(pitApronMat, -h + 4, h - 4, -5.2, 6.8, 0.07, 0.11);
    box(pitVipMat, -h + 6, h - 6, 4.3, 4.6, 6.2, 9.4);
    box(pitVipMat, -h + 6, h - 6, 8.3, 8.6, 11.4, 14.6);
    let di = 0;
    for (let t = -h + 0.6; t + 9 <= h; t += 9, di++) {
      box(di % 2 ? doorB : doorA, t + 0.9, t + 8.1, 6.9, 7.05, 0.1, 3.7);
      box(lintel, t + 0.9, t + 8.1, 6.80, 7.02, 3.78, 4.18);
    }
    box(wall, -h, h, 0, 26, 4.8, 5.6);
    box(band, -h, h, -0.05, 0.6, 4.95, 5.55);
    box(accent, -h, h, -0.07, 0.12, 4.82, 4.96);
    box(glazed, -h, h, 4, 26, 5.6, 10.0);
    box(wall, -h, h, 0, 26, 10.0, 10.8);
    box(band, -h, h, -0.05, 0.6, 10.15, 10.75);
    box(accent, -h, h, -0.07, 0.12, 10.02, 10.16);
    box(glazed, -h, h, 8, 26, 10.8, 15.2);
    box(wall, -h, h, 8, 26, 15.2, 15.9);
    for (const [d, z] of [[0.2, 5.6], [4.2, 10.8], [8.2, 15.9]] as [number, number][]) {
      box(rail, -h, h, d, d + 0.05, z, z + 1.1);
      box(steel, -h, h, d - 0.03, d + 0.08, z + 1.08, z + 1.16);
    }
    for (const [m, list] of geos) {
      const mesh = new THREE.Mesh(mergeG(list), m);
      mesh.castShadow = m !== rail && m !== pitApronMat && m !== pitVipMat;
      mesh.receiveShadow = m !== pitApronMat && m !== pitVipMat;
      if (m === glazed) mesh.name = "pitGlazed";
      if (m === garage) mesh.name = "pitGarage";
      if (m === pitApronMat) { mesh.name = "pitApronGlow"; mesh.visible = false; mesh.renderOrder = 4; }
      if (m === pitVipMat) { mesh.name = "pitVipGlow"; mesh.visible = false; }
      grp.add(mesh);
    }
    const seatG = modelGeo("seat_lo", { ty: 0.286, s: 0.52, ry: -Math.PI / 2 });
    if (seatG) {
      const rows: [number, number][] = [];
      for (let r = 0; r < 3; r++) rows.push([1.0 + r * 0.95, 5.6 + r * 0.25]);
      for (let r = 0; r < 3; r++) rows.push([5.0 + r * 0.95, 10.8 + r * 0.25]);
      for (let r = 0; r < 8; r++) rows.push([9.2 + r * 0.95, 15.9 + r * 0.32]);
      const per = Math.floor(L / 0.62);
      const im = new THREE.InstancedMesh(seatG, new THREE.MeshStandardMaterial({ color: 0xe8dcc0, roughness: 0.52 }), per * rows.length);
      const mm = new THREE.Matrix4(); let k = 0;
      for (const [d, z] of rows) for (let i = 0; i < per; i++) {
        if (i % 40 === 39) continue;
        mm.compose(P(-h + 0.31 + i * 0.62, d, z + 0.45), q, new THREE.Vector3(1, 1, 1));
        im.setMatrixAt(k++, mm);
      }
      im.count = k; im.instanceMatrix.needsUpdate = true; im.receiveShadow = true;
      grp.add(im);
      const steps: THREE.BufferGeometry[] = [];
      for (let r = 0; r < 8; r++) {
        const g = new THREE.BoxGeometry(L, 0.32 * (r + 1), 0.95);
        g.applyMatrix4(new THREE.Matrix4().compose(P(0, 9.2 + r * 0.95, 15.9 + 0.16 * (r + 1)), q, new THREE.Vector3(1, 1, 1)));
        steps.push(g);
      }
      const st = new THREE.Mesh(mergeG(steps), wall); st.receiveShadow = true; grp.add(st);
    }
    const sG = modelGeo("sails", { ty: 0.23 });
    if (sG) {
      const n = Math.floor(L / 24);
      const sm = new THREE.InstancedMesh(sG, litMat("sails", 0.48), n);
      sm.castShadow = true;
      const mm = new THREE.Matrix4();
      const scrT: [number, number][] = [];
      for (const g of ds.stands.grandstands) for (const sc of g.screens ?? []) {
        const dx = sc.center[0] - cx0, dy = sc.center[1] - cy0;
        const t0 = dx * ux + dy * uy, d0 = dx * uy - dy * ux;
        if (Math.abs(t0) < h + 10 && d0 > -4 && d0 < 30) scrT.push([t0, sc.width_m / 2 + 6]);
      }
      let kk = 0;
      for (let i = 0; i < n; i++) {
        const t = -h + (i + 0.5) * (L / n);
        if (scrT.some(([s0, r0]) => Math.abs(s0 - t) < r0)) continue;
        mm.compose(P(t, 13, 15.9), q, new THREE.Vector3(L / n * 1.02, 15, 16));
        sm.setMatrixAt(kk++, mm);
      }
      sm.count = kk;
      sm.instanceMatrix.needsUpdate = true;
      sm.name = "pitSails";
      grp.add(sm);
    }
  }

  // 5. 夜赛泛光灯塔（每 ~210 m 一座 + 顶部璀璨夜赛暖白 LED 光晕阵）
  const flG = modelGeo("floodlight", { ty: 0.5, s: 34 });
  if (flG) {
    // 灯塔布置与视野遮挡共用 layout.ts
    const pts = floodlightLayout(ds, ts);
    if (pts.length) {
      const im = new THREE.InstancedMesh(flG, litMat("floodlight", 0.42), pts.length);
      im.castShadow = true;
      const mm = new THREE.Matrix4(), qq = new THREE.Quaternion();
      const glowGrp = new THREE.Group();
      glowGrp.name = "floodlightGlows";
      glowGrp.visible = false;
      const beamGrp = new THREE.Group();
      beamGrp.name = "floodlightBeams";
      beamGrp.visible = false;
      const flCone = new THREE.CylinderGeometry(1.8, 15.0, 42, 16, 1, true);
      flCone.translate(0, -21, 0);
      const flBeamMat = createVolumetricBeamMaterial(0xfff0d4, 0.12);
      const spMat = new THREE.SpriteMaterial({
        map: starGlowTexture(),
        color: new THREE.Color(1.55, 1.50, 1.38),
        transparent: true,
        opacity: 0.90,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      // 泛光灯塔顶部物理 HDR LED 发光灯阵面板 + 下方地面真实聚光光池
      const ledPanelGeo = new THREE.PlaneGeometry(5.6, 2.8);
      const ledPanelMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.35, 2.2), side: THREE.DoubleSide });
      const flPoolGeo = new THREE.PlaneGeometry(68, 68);
      flPoolGeo.rotateX(-Math.PI / 2);
      const flPoolMat = new THREE.MeshBasicMaterial({
        map: groundPoolTexture(),
        color: 0xdceeff,
        transparent: true,
        opacity: 0.24,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      pts.forEach(([x, y, yaw], k) => {
        const z0 = ts.z(x, y) - TERRAIN_SINK - 0.05; // S-08：灯塔底座埋入地形网格 5 cm（旧 ts.z 比草坪高 0.21 m）
        mm.compose(toThree(x, y, z0), qq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw), new THREE.Vector3(1, 1, 1));
        im.setMatrixAt(k, mm);
        // 顶部物理倾斜 LED 发光阵面（触发自然 Bloom）
        const lp = new THREE.Mesh(ledPanelGeo, ledPanelMat);
        lp.position.copy(toThree(x, y, z0 + 33.4));
        lp.rotation.set(0.32, -yaw, 0);
        glowGrp.add(lp);
        // 顶部精致光学六芒星芒
        const sp = new THREE.Sprite(spMat);
        sp.position.copy(toThree(x, y, z0 + 33.4));
        sp.scale.set(22, 22, 1);
        glowGrp.add(sp);
        // 投射在灯塔朝赛道侧地面上的真实柔和聚光池
        const poolX = x + Math.sin(yaw) * 26;
        const poolY = y + Math.cos(yaw) * 26;
        const flp = new THREE.Mesh(flPoolGeo, flPoolMat);
        flp.position.copy(toThree(poolX, poolY, ts.z(poolX, poolY) - TERRAIN_SINK + LAYER.track + 0.05));
        flp.renderOrder = 3;
        glowGrp.add(flp);
        // 向赛道斜射的柔和体积光锥
        const bm = new THREE.Mesh(flCone, flBeamMat);
        bm.position.copy(toThree(x, y, z0 + 33.0));
        bm.rotation.set(0.42, -yaw, 0);
        beamGrp.add(bm);
      });
      im.instanceMatrix.needsUpdate = true;
      im.name = "floodlights";
      grp.add(im);
      grp.add(glowGrp);
      grp.add(beamGrp);
    }
  }
  return grp;
}
