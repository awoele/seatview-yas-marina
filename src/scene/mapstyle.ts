import * as THREE from "three";
/**
 * 总览用“插画地图”风格（对齐原版「看台视界」的观感）：
 *  - 低饱和统一配色：鼠尾草绿的草地、奶油沙色的陆地、灰蓝的水、米黄的建筑、奶油色的道路、炭色的赛道；
 *  - 全部哑光：粗糙度 1、无金属、无法线细节、无自发光，只靠柔和的光影表现体积；
 *  - 总览里隐藏树、路灯、路缘、标线、屋顶设备等细碎杂物；
 *  - 看台、W 酒店、法拉利世界等地标保持原有材质与颜色；
 *  - 第一人称座位视角关闭，仍使用写实材质。
 * 通过在已有材质的着色器里注入一个全局开关实现，不替换材质对象，因此昼夜时间轴对材质颜色的更新不受影响。
 */
export const MAP_MODE = { value: 0 };
export const MAP_TIME = { value: 0 };

interface Spec { col?: number; matte?: boolean; terrain?: boolean; water?: boolean; roof?: boolean }

const C = {
  sand: 0xe3c38a, grass: 0x6f9a48, woods: 0x58853f, turf: 0x74a24d,
  road: 0xeeeadc, minor: 0xe2dccb, paved: 0xe6dfcc, parking: 0xc9c4b6, beach: 0xf0e2b8,
  court: 0x4d9aa4, runoff: 0x62b5a8, seawall: 0xcfc8b4, bldg: 0xe3cb9d,
  track: 0x2b2c33,
};

const SPECS: Record<string, Spec> = {
  terrain: { terrain: true, matte: true },
  farGround: { terrain: true, matte: true },
  water: { water: true, matte: true },
  waterExtend: { water: true, matte: true },
  woods: { col: C.woods, matte: true },
  realOsmGrass: { col: C.grass, matte: true },
  realOsmTurf: { col: C.turf, matte: true },
  realOsmParking: { col: C.parking, matte: true },
  realOsmPaved: { col: C.paved, matte: true },
  realOsmCourts: { col: C.court, matte: true },
  realOsmBeach: { col: C.beach, matte: true },
  yasRunoff: { col: C.runoff, matte: true },
  roads: { col: C.road, matte: true },
  minorRoads: { col: C.minor, matte: true },
  waterfrontSeawalls: { col: C.seawall, matte: true },
  waterfrontPromenade: { col: C.paved, matte: true },
  bridgeDeckRoad: { col: C.road, matte: true },
  bridgeDeckFoot: { col: C.paved, matte: true },
  bridgeStructure: { col: C.seawall, matte: true },
  track: { col: C.track, matte: true },
  trackCurbs: { matte: true },
  trackBarrierCaps: { matte: true },
  trackBarriers: { col: 0xe4e6e8, matte: true },
};

/** 总览里隐藏的细碎杂物（按名称） */
const HIDE_NAMES = new Set([
  "roadMarkings", "roadKerbs", "roadStreetLights", "marinaDockGlows",
  "yachtUnderGlow", "skySearchlights", "floodlightBeams", "floodlightGlows", "wHotelRoomLights",
]);

export interface MapStyle {
  set(on: boolean): void;
}

const BG_DAY = new THREE.Color(C.sand), BG_GOLD = new THREE.Color(0xd8cfa6), BG_NIGHT = new THREE.Color(0x1a2233);
export function mapBackground(t: number, out: THREE.Color): THREE.Color {
  const k = (a: number, b: number, x: number) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
  return out.copy(BG_DAY).lerp(BG_GOLD, k(0, 0.28, t)).lerp(BG_NIGHT, k(0.32, 0.66, t));
}

export function buildMapStyle(root: THREE.Object3D): MapStyle {
  const waterTex: THREE.Texture | null = null;
  const waterScale = 1;
  const box = { xmin: 0, ymin: 0, xmax: 1, ymax: 1 };
  const done = new Set<THREE.Material>();
  const hidden: { o: THREE.Object3D; was: boolean }[] = [];
  const hideTargets: THREE.Object3D[] = [];

  const inject = (mat: THREE.Material, spec: Spec) => {
    if (done.has(mat) || !(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
    done.add(mat);
    const prev = mat.onBeforeCompile;
    const col = new THREE.Color(spec.col ?? 0xffffff);
    mat.onBeforeCompile = (sh, r) => {
      prev.call(mat, sh, r);
      if (!sh.fragmentShader.includes("#include <lights_physical_fragment>")) return;
      sh.uniforms.uMapMode = MAP_MODE;
      sh.uniforms.uMapTime = MAP_TIME;
      sh.uniforms.uMapCol = { value: col };
      sh.uniforms.uMSand = { value: new THREE.Color(C.sand) };
      sh.uniforms.uMGrass = { value: new THREE.Color(C.grass) };
      sh.uniforms.uMWShallow = { value: new THREE.Color(0x2c82b4) };
      sh.uniforms.uMWDeep = { value: new THREE.Color(0x2c82b4) };
      sh.uniforms.uMWTex = { value: waterTex };
      sh.uniforms.uMWBox = { value: new THREE.Vector4(box.xmin, box.ymin, box.xmax - box.xmin, box.ymax - box.ymin) };
      sh.uniforms.uMWScale = { value: waterScale };
      const needW = !!spec.water && !!waterTex;
      if (!sh.vertexShader.includes("varying vec3 vMapW;")) {
        sh.vertexShader = sh.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vMapW;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvMapW = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      }
      const body = [
        spec.terrain ? `
  #ifdef USE_COLOR
  float gk = smoothstep(0.0, 0.07, vColor.g - vColor.r * 0.95);
  #else
  float gk = 0.0;
  #endif
  float n1 = sin(vMapW.x * 0.0061 + 1.3) * sin(vMapW.z * 0.0057) + 0.6 * sin(vMapW.x * 0.019 + vMapW.z * 0.013);
  float tone = 1.0 + 0.07 * n1;
  vec3 sandC = mix(uMSand, vec3(0.84, 0.66, 0.40), 0.5 + 0.5 * n1 * 0.6);
  vec3 grassC = mix(uMGrass, vec3(0.30, 0.50, 0.22), 0.35 + 0.35 * n1);
  diffuseColor.rgb = mix(sandC, grassC, gk) * tone;
  // 地面按水平面打光：数据范围边缘有一圈斜坡，按真实法线会被阳光照出明暗条带，总览里统一取向上法线
  normal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);` : "",
        spec.water ? (needW ? `
  vec2 wuv = (vec2(vMapW.x, -vMapW.z) - uMWBox.xy) / uMWBox.zw;
  float wd = texture2D(uMWTex, wuv).r * 255.0 * uMWScale;
  float dk = smoothstep(4.0, 170.0, wd);
  vec3 wc = mix(uMWShallow, uMWDeep, dk);
  float rim = 1.0 - smoothstep(0.5, 3.2, wd);
  diffuseColor.rgb = mix(wc, vec3(0.93, 0.96, 0.95), rim * 0.55);` : `// 世界坐标下的统一动态波光：主水面与延伸水面用同一公式，所以颜色一致、没有接缝
  vec2 wp = vMapW.xz;
  float w1 = sin(wp.x * 0.043 + wp.y * 0.029 + uMapTime * 0.85);
  float w2 = sin(wp.x * -0.031 + wp.y * 0.051 + uMapTime * 0.62);
  float w3 = sin((wp.x + wp.y) * 0.017 - uMapTime * 0.4);
  float rip = 0.5 + 0.22 * (w1 + w2) + 0.12 * w3;
  vec3 wcol = uMWDeep * (0.88 + 0.26 * rip);
  vec2 cc = floor(wp / 24.0); vec2 ff = fract(wp / 24.0) - 0.5;
  float hh = fract(sin(dot(cc, vec2(12.9898, 78.233))) * 43758.5453);
  float tw = step(0.87, hh) * (0.5 + 0.5 * sin(uMapTime * (1.1 + hh * 2.2) + hh * 40.0));
  float spk = tw * smoothstep(0.34, 0.0, length(ff));
  wcol = mix(wcol, vec3(0.9, 0.96, 1.0), spk * 0.5);
  diffuseColor.rgb = wcol;`) : "",
        (!spec.terrain && !spec.water && spec.col !== undefined) ? `diffuseColor.rgb = uMapCol;` : "",
      ].join("\n");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vMapW; uniform float uMapMode; uniform float uMapTime; uniform vec3 uMapCol; uniform vec3 uMSand; uniform vec3 uMGrass; uniform vec3 uMWShallow; uniform vec3 uMWDeep; uniform sampler2D uMWTex; uniform vec4 uMWBox; uniform float uMWScale;")
        .replace("#include <lights_physical_fragment>", `
if (uMapMode > 0.5) {
${body}
  ${spec.matte ? "roughnessFactor = 1.0; metalnessFactor = 0.0; totalEmissiveRadiance = vec3(0.0);" + (spec.terrain ? "" : " normal = nonPerturbedNormal;") : ""}
}
#include <lights_physical_fragment>`);
    };
    const pk = mat.customProgramCacheKey.bind(mat);
    mat.customProgramCacheKey = () => pk() + "|map" + (spec.terrain ? "T" : spec.water ? "W" : spec.col !== undefined ? "C" : "M") + (spec.roof ? "R" : "");
    mat.needsUpdate = true;
  };

  root.traverse((o) => {
    const m = o as THREE.Mesh;
    const isDraw = m.isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine;
    if (!isDraw) return;
    if (HIDE_NAMES.has(o.name) || (o.parent && HIDE_NAMES.has(o.parent.name))) { hideTargets.push(o); return; }
    // 树木 / 人群等实例化小物件：atmosphere 与 ymcLandmarks 下的实例化网格
    if ((m as THREE.InstancedMesh).isInstancedMesh && o.parent && (o.parent.name === "atmosphere" || o.parent.name === "ymcLandmarks") && o.name === "") { hideTargets.push(o); return; }
    const spec = SPECS[o.name];
    if (!spec) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mt of mats) if (mt) inject(mt, spec);
  });

  return {
    set(on) {
      MAP_MODE.value = on ? 1 : 0;
      MAP_TIME.value = (performance.now() / 1000) % 3600;
      if (on && hidden.length === 0) for (const o of hideTargets) { hidden.push({ o, was: o.visible }); o.visible = false; }
      if (!on && hidden.length) { for (const h of hidden) h.o.visible = h.was; hidden.length = 0; }
    },
  };
}
