import * as THREE from "three";

/**
 * 卫星影像地面：
 *  - 近景：Esri World Imagery z18（0.5 m/px）在场馆矩形 x∈[-1400,1400]、y∈[-1300,1500] 内重采样到 4096²（约 0.68 m/px）；
 *  - 远景：Esri World Imagery z15 覆盖 x∈[-9000,9000]、y∈[-8900,9100]（约 4.4 m/px），补齐矩形以外的亚斯岛、红树林、
 *    机场与阿布扎比城区，消除“矩形之外一片空白沙地”的割裂；
 *  - 水体掩膜由远景影像按色相/饱和度分类得到（估算，仅用于给水面加反光，颜色仍取影像本身）。
 * 影像版权：Esri, Maxar, Earthstar Geographics。
 */
export const SAT_NEAR = { xmin: -1400, xmax: 1400, ymin: -1300, ymax: 1500 };
export const SAT_FAR = { xmin: -9000, xmax: 9000, ymin: -8900, ymax: 9100 };

let shared: { near: THREE.Texture; far: THREE.Texture; water: THREE.Texture } | null = null;
function textures() {
  if (shared) return shared;
  const loader = new THREE.TextureLoader();
  const ld = (url: string, srgb: boolean) => {
    const t = loader.load(url);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    return t;
  };
  shared = {
    near: ld("./textures/sat_near.jpg", true),
    far: ld("./textures/sat_far.jpg", true),
    water: ld("./textures/sat_far_water.png", false),
  };
  return shared;
}

export const SAT_UNIFORMS = {
  uSatMix: { value: 0.86 },
  uSatGain: { value: 1.08 },
};

const DECL = `
uniform sampler2D uSatNear; uniform sampler2D uSatFar; uniform sampler2D uSatWater;
uniform float uSatMix; uniform float uSatGain; float satWater = 0.0;
vec2 satUv(vec2 en, vec4 b){ return vec2((en.x - b.x) / (b.y - b.x), (en.y - b.z) / (b.w - b.z)); }
`;

/**
 * 在已有地表材质（地形 / 远景地面）上叠加卫星影像颜色。
 * mode = "terrain"：近景影像为主，矩形边缘 280 m 内平滑过渡到远景影像；
 * mode = "far"：只用远景影像，影像范围外淡出到沙色。
 */
export function addSatGround(mat: THREE.MeshStandardMaterial, mode: "terrain" | "far" | "tint", strength = 1): void {
  const tx = textures();
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.customProgramCacheKey = () => `${prevKey.call(mat)}_sat_${mode}_${strength}`;
  const nb = SAT_NEAR, fb = SAT_FAR;
  const v4 = (b: typeof nb) => `vec4(${b.xmin.toFixed(1)}, ${b.xmax.toFixed(1)}, ${b.ymin.toFixed(1)}, ${b.ymax.toFixed(1)})`;
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    sh.uniforms.uSatNear = { value: tx.near };
    sh.uniforms.uSatFar = { value: tx.far };
    sh.uniforms.uSatWater = { value: tx.water };
    sh.uniforms.uSatMix = SAT_UNIFORMS.uSatMix;
    sh.uniforms.uSatGain = SAT_UNIFORMS.uSatGain;
    if (!sh.vertexShader.includes("varying vec3 vWp;")) {
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vWp;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vWp;");
    }
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\n${DECL}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{ vec2 en = vec2(vWp.x, -vWp.z);
  vec2 uf = satUv(en, ${v4(fb)});
  vec3 cFar = texture2D(uSatFar, uf).rgb;
  float wFar = texture2D(uSatWater, uf).r;
  float inFar = step(0.0, uf.x) * step(uf.x, 1.0) * step(0.0, uf.y) * step(uf.y, 1.0);
  vec2 fe = min(uf, 1.0 - uf); float farFade = smoothstep(0.0, 0.06, min(fe.x, fe.y)) * inFar;
  vec3 sat = cFar; float wm = wFar; float nearKk = 0.0;
  ${mode !== "far" ? `
  vec2 un = satUv(en, ${v4(nb)});
  vec2 ne = min(un, 1.0 - un) * vec2(${(nb.xmax - nb.xmin).toFixed(1)}, ${(nb.ymax - nb.ymin).toFixed(1)});
  float nearK = smoothstep(20.0, 260.0, min(ne.x, ne.y));
  sat = mix(cFar, texture2D(uSatNear, clamp(un, 0.0, 1.0)).rgb, nearK);
  wm = wFar * (1.0 - nearK); nearKk = nearK;` : ""}
  // 影像本身已包含太阳光照，这里只取反照率：轻度去饱和、提亮，再叠回程序细节的明暗
  float lum0 = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  float sl0 = dot(sat, vec3(0.299, 0.587, 0.114));
  vec3 satA = mix(vec3(sl0), sat, 0.85) * uSatGain;
  satA *= mix(1.0, 0.62 / max(sl0, 0.12), 0.45 * nearKk);
  vec3 detail = clamp(diffuseColor.rgb / max(vec3(0.02), vec3(lum0)), 0.6, 1.6);
  float detailK = 1.0 - smoothstep(60.0, 420.0, length(cameraPosition - vWp));
  vec3 satC = satA * mix(vec3(1.0), mix(vec3(1.0), detail * 0.5 + 0.5, 0.35), detailK);
  float k = ${mode === "tint" ? `${strength.toFixed(2)} * nearK` : mode === "terrain" ? `farFade * mix(uSatMix, 0.18, nearK)` : `uSatMix * farFade * ${strength.toFixed(2)}`};
  // 水面：影像颜色压暗、偏海湾青，配合下方粗糙度降低获得天空反光
  // 卫星影像里深水几乎是黑绿色，与场馆内水面颜色差异很大；用影像明暗调制统一的海湾青色，浅滩仍保留影像中的青绿
  float wl = dot(sat, vec3(0.299, 0.587, 0.114));
  vec3 gulf = mix(vec3(0.05, 0.25, 0.36), vec3(0.16, 0.42, 0.46), smoothstep(0.08, 0.35, wl));
  satC = mix(satC, mix(gulf, sat * 1.1, 0.18), wm);
  diffuseColor.rgb = mix(diffuseColor.rgb, satC, k);
  satWater = wm * k;
}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.1, satWater);`);
  };
  mat.needsUpdate = true;
}
