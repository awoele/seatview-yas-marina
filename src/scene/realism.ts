import * as THREE from "three";

/** 全局动态海面与大气共享 Uniform，由 app.ts 渲染循环与 timeline.ts 实时驱动。 */
export const WATER_UNIFORMS = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(-0.5, 0.45, 0.65).normalize() },
  uSunColor: { value: new THREE.Color(0xfff1d6) },
  uSkyColor: { value: new THREE.Color(0x7eb8e0) },
  uNight: { value: 0 },
};

/** 全局夜赛球场级建筑照明 Uniform（驱动赛道周期性 LED 聚光光池、亚斯蓝夜光反光、张拉膜内透光等）。 */
export const NIGHT_LIGHT_UNIFORMS = {
  uNight: { value: 0 },
};

/** 电影级动态天穹共享 Uniform：驱动丝状卷云、日落绯金晚霞、太阳散射光晕、夜空繁星与城市地平线暖辉。 */
export const SKY_UNIFORMS = {
  uTime: { value: 0 },
  uTop: { value: new THREE.Color(0x3a78c2) },
  uMid: { value: new THREE.Color(0x90bce4) },
  uHor: { value: new THREE.Color(0xe2eaee) },
  uSunDir: { value: new THREE.Vector3(-0.5, 0.45, 0.65).normalize() },
  uSunCol: { value: new THREE.Color(0xfff3db) },
  uSunset: { value: 0 },
  uNight: { value: 0 },
};

/** 创建程序化电影天穹 ShaderMaterial（卷云 + 晚霞 + 太阳 Mie 散射 + 繁星 + 夜间地平线赛场暖辉）。 */
export function createCinemaSkyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
    uniforms: SKY_UNIFORMS,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      uniform float uTime;
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uHor;
      uniform vec3 uSunDir;
      uniform vec3 uSunCol;
      uniform float uSunset;
      uniform float uNight;

      float sh21(vec2 p){ p=fract(p*vec2(127.1,311.7)); p+=dot(p,p+34.23); return fract(p.x*p.y); }
      float svn(vec2 p){
        vec2 i=floor(p), f=fract(p);
        f = f*f*(3.0 - 2.0*f);
        return mix(mix(sh21(i), sh21(i+vec2(1,0)), f.x), mix(sh21(i+vec2(0,1)), sh21(i+vec2(1,1)), f.x), f.y);
      }
      float sfbm(vec2 p){
        float v = 0.0, a = 0.52;
        mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
        for(int i=0;i<4;i++){ v += a * svn(p); p = m * p * 2.07 + 7.1; a *= 0.5; }
        return v;
      }
      void main() {
        vec3 d = normalize(vDir + vec3(1e-5));
        float h = clamp(d.y, 0.0, 1.0);
        // 三段平滑天穹渐变
        vec3 sky = h < 0.22
          ? mix(uHor, uMid, smoothstep(0.0, 0.22, h))
          : mix(uMid, uTop, pow(max(1e-4, clamp((h - 0.22) / 0.78, 0.0, 1.0)), 0.68));

        // 太阳 Mie 散射辉光（日落黄金时刻极具电影冲击力）
        vec3 sd = normalize(uSunDir + vec3(1e-5));
        float sunCos = max(dot(d, sd), 1e-4);
        float sunHalo = pow(sunCos, 8.0) * (0.28 + 0.55 * uSunset) + pow(sunCos, 64.0) * 0.65 + pow(sunCos, 240.0) * 1.25;
        sky += uSunCol * sunHalo * (1.0 - uNight * 0.92);

        // 高空柔美丝状卷云（投影至高空云层平面）
        if (d.y > 0.015) {
          vec2 cuv = d.xz / (d.y + 0.16) * 1.35 + vec2(uTime * 0.0045, uTime * 0.0018);
          float c1 = sfbm(cuv);
          float c2 = sfbm(cuv * 2.3 + vec2(3.7, -2.1));
          float cloud = smoothstep(0.46, 0.82, c1 * 0.72 + c2 * 0.28) * smoothstep(0.02, 0.22, d.y) * (1.0 - smoothstep(0.68, 0.98, d.y) * 0.45);
          // 白天洁白、日落染熔金绯红、夜间柔蓝微亮
          vec3 dayCloud = vec3(0.98, 0.99, 1.0);
          vec3 sunsetCloud = mix(vec3(0.98, 0.52, 0.34), vec3(1.0, 0.84, 0.56), sunCos * sunCos);
          vec3 nightCloud = vec3(0.14, 0.21, 0.36);
          vec3 cCol = mix(mix(dayCloud, sunsetCloud, uSunset), nightCloud, uNight);
          sky = mix(sky, cCol, cloud * mix(0.68, 0.26, uNight));
        }

        // 夜空清澈繁星（仅夜赛模式高空柔和显现）
        if (uNight > 0.15 && d.y > 0.06) {
          vec2 suv = floor(vec2(atan(d.x, d.z) * 145.0, asin(clamp(d.y, -1.0, 1.0)) * 145.0));
          float st = sh21(suv);
          float star = step(0.9945, st) * smoothstep(0.08, 0.35, d.y);
          float twinkle = 0.65 + 0.35 * sin(uTime * 2.4 + st * 90.0);
          sky += vec3(0.86, 0.92, 1.0) * star * twinkle * smoothstep(0.15, 0.75, uNight) * 0.95;
        }

        // 夜间赛场与阿布扎比城市地平线暖辉（消除地平线死黑断层）
        float horGlow = exp(-abs(d.y) * 14.0) * uNight;
        sky += vec3(0.24, 0.20, 0.32) * horGlow * 0.65;

        gl_FragColor = vec4(clamp(sky, 0.0, 4.0), 1.0);
      }
    `,
  });
}

/** 边缘丝滑羽化的电影级体积光柱材质（消除普通圆锥的硬切边，底部汇聚高亮、高空柔和淡出）。 */
export function createVolumetricBeamMaterial(hex: number, opacity = 0.26): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(hex) },
      uOpacity: { value: opacity },
    },
    vertexShader: `
      varying vec3 vN;
      varying vec3 vV;
      varying float vH;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal + vec3(1e-5));
        vV = normalize(-mv.xyz + vec3(1e-5));
        vH = clamp(uv.y, 0.0, 1.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec3 vN;
      varying vec3 vV;
      varying float vH;
      void main() {
        // 严格正底数保护，杜绝 macOS Metal pow(0.0, p) 产生 NaN
        float ndv = max(1e-4, abs(dot(normalize(vN + vec3(1e-5)), normalize(vV + vec3(1e-5)))));
        float edge = pow(ndv, 2.4);
        float vert = smoothstep(0.0, 0.08, vH) * pow(max(1e-4, 1.0 - vH), 1.85);
        float a = clamp(edge * vert * uOpacity, 0.0, 1.0);
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });
}

/* ───────────── 真实材质贴图（Poly Haven，CC0；见 public/textures/CREDITS.txt） ───────────── */

export type SurfKey = "asphalt" | "sand" | "grass" | "concrete";

/** 每张颜色贴图在线性空间的平均色。着色器里用「贴图 ÷ 平均色」取出明暗与色相起伏，再乘到原有底色上，
 *  这样场景原来的配色、时间线调色和选区高亮都保持不变，只多出真实照片的细节。 */
const SURF_AVG: Record<SurfKey, [number, number, number]> = {
  asphalt: [0.0561, 0.0455, 0.0368],
  sand: [0.3815, 0.3058, 0.1619],
  grass: [0.3176, 0.2337, 0.1044],
  concrete: [0.1964, 0.1648, 0.111],
};

interface SurfSet { d: THREE.Texture; n: THREE.Texture; ready: { value: number } }
const surfCache = new Map<SurfKey, SurfSet>();

function surfSet(key: SurfKey): SurfSet {
  const hit = surfCache.get(key);
  if (hit) return hit;
  const ready = { value: 0 };
  const loader = new THREE.TextureLoader();
  let pending = 2;
  const done = () => { if (--pending === 0) ready.value = 1; }; // 两张都到齐才启用，避免加载中途出现黑块
  const mk = (suffix: string, srgb: boolean): THREE.Texture => {
    const t = loader.load(`./textures/${key}_${suffix}.jpg`, done);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 8;
    return t;
  };
  const set: SurfSet = { d: mk("d", true), n: mk("n", false), ready };
  surfCache.set(key, set);
  return set;
}

/** 给着色器挂上一套贴图 uniform（前缀 p）。 */
function bindSurf(sh: { uniforms: Record<string, THREE.IUniform> }, key: SurfKey, p: string): void {
  const st = surfSet(key);
  sh.uniforms[`u${p}D`] = { value: st.d };
  sh.uniforms[`u${p}N`] = { value: st.n };
  sh.uniforms[`u${p}A`] = { value: new THREE.Vector3(...SURF_AVG[key]) };
  sh.uniforms[`u${p}R`] = st.ready;
}
const surfDecl = (p: string): string => `uniform sampler2D u${p}D; uniform sampler2D u${p}N; uniform vec3 u${p}A; uniform float u${p}R;`;

/** 公共采样函数：近景细节 × 大尺度起伏（打散平铺重复）；法线贴图换算成世界水平方向的扰动。 */
const SURF_GLSL = `
vec3 sfDetail(sampler2D d, vec3 avg, vec2 q, float tile, float farTile) {
  vec3 a = texture2D(d, q / tile).rgb / avg;
  vec3 b = texture2D(d, q / farTile).rgb / avg;
  return clamp(a * mix(vec3(1.0), b, 0.55), 0.3, 2.2);
}
vec3 sfNormal(sampler2D n, vec2 q, float tile) {
  vec3 t = texture2D(n, q / tile).xyz * 2.0 - 1.0;
  return vec3(t.x, 0.0, -t.y);
}`;

/** 给没有自定义着色器的平铺地表材质（道路、绿化草坪）加上真实贴图细节与法线起伏。 */
export function addSurfaceTex(mat: THREE.Material, key: SurfKey, tile: number, colorStr = 0.8, normalStr = 0.5): void {
  mat.customProgramCacheKey = () => `surf_${key}_${tile}_${colorStr}_${normalStr}`;
  mat.onBeforeCompile = (sh) => {
    bindSurf(sh, key, "Sf");
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWp;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vWp; ${surfDecl("Sf")}${SURF_GLSL}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
diffuseColor.rgb *= mix(vec3(1.0), sfDetail(uSfD, uSfA, vWp.xz, ${tile.toFixed(2)}, ${(tile * 9.3).toFixed(2)}), uSfR * ${colorStr.toFixed(2)});`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
{ float nf = uSfR * ${normalStr.toFixed(2)} * (1.0 - smoothstep(120.0, 500.0, length(cameraPosition - vWp)));
  normal = normalize(normal + (viewMatrix * vec4(sfNormal(uSfN, vWp.xz, ${tile.toFixed(2)}), 0.0)).xyz * nf); }`);
  };
  mat.needsUpdate = true;
}

/** 顶棚下的座席只能从前方开口看到一小片天空：把这类材质接收到的天光按系数压低（直射日光仍由阴影贴图决定）。 */
export function dimIndirect(mat: THREE.Material, k: number): void {
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.customProgramCacheKey = () => `${prevKey.call(mat)}_dim${k}`;
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace(
      "#include <lights_fragment_end>",
      `#include <lights_fragment_end>\nreflectedLight.indirectDiffuse *= ${k.toFixed(2)}; reflectedLight.indirectSpecular *= ${k.toFixed(2)};`,
    );
  };
  mat.needsUpdate = true;
}

/** 通用世界空间多尺度微纹理，打破大面积纯色塑料感。 */
export function addDetail(mat: THREE.Material, scale = 0.35, strength = 0.16, macro = 0.018, surf?: SurfKey, tile = 2.4, texStr = 0.35): void {
  if (surf) mat.customProgramCacheKey = () => `detail_${surf}_${tile}_${texStr}`;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uDS = { value: new THREE.Vector3(scale, strength, macro) };
    if (surf) bindSurf(sh, surf, "Dt");
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWp;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vWp; uniform vec3 uDS;
${surf ? surfDecl("Dt") : ""}
float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{ vec2 q = vWp.xz;
  float fine = vn(q/uDS.x*3.0)*0.55 + vn(q/uDS.x*11.0)*0.45;
  float mac = vn(q*uDS.z)*0.6 + vn(q*uDS.z*4.7)*0.4;
  diffuseColor.rgb *= 1.0 + (fine - 0.5)*uDS.y*1.6 + (mac - 0.5)*0.22; }
${surf ? `{ // 三向投影：水平面、两个方向的竖直面各取一次，墙面不再出现拉伸条纹
  vec3 gN = abs(normalize(cross(dFdx(vWp), dFdy(vWp)) + vec3(1e-6)));
  vec3 w = gN * gN; w /= max(1e-4, w.x + w.y + w.z);
  float tl = ${tile.toFixed(2)};
  vec3 c = texture2D(uDtD, vWp.zy / tl).rgb * w.x + texture2D(uDtD, vWp.xz / tl).rgb * w.y + texture2D(uDtD, vWp.xy / tl).rgb * w.z;
  diffuseColor.rgb *= mix(vec3(1.0), clamp(c / uDtA, 0.5, 1.6), uDtR * ${texStr.toFixed(2)}); }` : ""}`);
  };
  mat.needsUpdate = true;
}

/** 亚斯岛高精度地表着色器：平滑草坪球场割草条纹 + 细腻草粒 + 阿拉伯细沙丘波纹，彻底消除低模三角马赛克。 */
export function addTerrainShader(mat: THREE.Material): void {
  mat.customProgramCacheKey = () => "yas_terrain_tex_v2";
  mat.onBeforeCompile = (sh) => {
    bindSurf(sh, "sand", "Sa");
    bindSurf(sh, "grass", "Gr");
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWp;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vWp; float tGrassMask = 0.0;
${surfDecl("Sa")} ${surfDecl("Gr")}${SURF_GLSL}
float th21(vec2 p){ p=fract(p*vec2(127.1,311.7)); p+=dot(p,p+34.5); return fract(p.x*p.y); }
float tvn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(th21(i),th21(i+vec2(1,0)),f.x),mix(th21(i+vec2(0,1)),th21(i+vec2(1,1)),f.x),f.y); }
float tfbm(vec2 p){ return tvn(p)*0.55 + tvn(p*2.17 + 13.7)*0.30 + tvn(p*4.83 - 7.3)*0.15; }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{ vec2 q = vWp.xz;
  // 由顶点绿度自然识别草坪区域 vs 沙漠区域
  float grassMask = smoothstep(0.01, 0.07, diffuseColor.g - diffuseColor.r * 0.88);
  // 灌溉草坪：高尔夫球场级交叉双向割草格纹 + 细腻草粒肌理 + 柔和色彩层次
  float stripeA = sin((q.x * 0.78 + q.y * 0.62) * 0.48) * 0.5 + 0.5;
  float stripeB = sin((q.x * -0.62 + q.y * 0.78) * 0.48) * 0.5 + 0.5;
  float checker = stripeA * 0.65 + stripeB * 0.35;
  float grassFine = tvn(q * 0.95) * 0.55 + tvn(q * 3.6) * 0.45;
  float grassMac = tfbm(q * 0.015);
  vec3 grassBase = mix(diffuseColor.rgb * vec3(0.92, 1.02, 0.90), diffuseColor.rgb * vec3(1.06, 1.05, 0.92), grassMac);
  vec3 grassMod = grassBase * (0.90 + 0.11 * checker + (grassFine - 0.5) * 0.13);
  // 阿布扎比亚斯岛暖沙地：自然风蚀沙丘微光影坡面 + 砾石砂纹 + 园区景观铺装色调变化
  float dunePhase = q.x * 0.042 + q.y * 0.028 + tfbm(q * 0.012) * 5.2;
  float duneLit = cos(dunePhase) * 0.5 + 0.5; // 模拟低角度太阳照在缓坡沙脊上的柔和明暗立体感
  float fineRipple = sin(q.x * 0.32 - q.y * 0.18 + tfbm(q * 0.04) * 3.2) * 0.5 + 0.5;
  float sandFine = tvn(q * 0.75) * 0.55 + tvn(q * 3.2) * 0.45;
  float sandMac = tfbm(q * 0.0065);
  vec3 sandWarm = diffuseColor.rgb * vec3(1.03, 0.99, 0.94);
  vec3 sandCool = diffuseColor.rgb * vec3(0.92, 0.91, 0.89);
  vec3 sandMod = mix(sandCool, sandWarm, sandMac) * (0.87 + 0.11 * duneLit + 0.04 * fineRipple + (sandFine - 0.5) * 0.11);
  sandMod *= mix(vec3(1.0), sfDetail(uSaD, uSaA, q, 3.0, 37.0), uSaR * 0.8);
  grassMod *= mix(vec3(1.0), sfDetail(uGrD, uGrA, q, 2.5, 29.0), uGrR * 0.8);
  tGrassMask = grassMask;
  diffuseColor.rgb = mix(sandMod, grassMod, grassMask);
}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
{ float nf = 1.0 - smoothstep(120.0, 500.0, length(cameraPosition - vWp));
  vec3 pn = mix(sfNormal(uSaN, vWp.xz, 3.0) * uSaR * 0.5, sfNormal(uGrN, vWp.xz, 2.5) * uGrR * 0.7, tGrassMask);
  normal = normalize(normal + (viewMatrix * vec4(pn, 0.0)).xyz * nf); }`);
  };
  mat.needsUpdate = true;
}

/** 大奖赛级赛道沥青着色器：细密骨料微粒 + 夜赛球场级 LED 周期性聚光光池与低角度丝绸掠射反光。 */
export function addAsphaltShader(mat: THREE.Material): void {
  mat.customProgramCacheKey = () => "yas_asphalt_tex_v1";
  mat.onBeforeCompile = (sh) => {
    bindSurf(sh, "asphalt", "As");
    sh.uniforms.uNight = NIGHT_LIGHT_UNIFORMS.uNight;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWp;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vWp; uniform float uNight;
${surfDecl("As")}${SURF_GLSL}
float ah21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float avn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(ah21(i),ah21(i+vec2(1,0)),f.x),mix(ah21(i+vec2(0,1)),ah21(i+vec2(1,1)),f.x),f.y); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{ vec2 q = vWp.xz;
  float grain = avn(q * 4.8) * 0.55 + avn(q * 14.5) * 0.45;
  float patchN = avn(q * 0.065) * 0.65 + avn(q * 0.24) * 0.35;
  // 高亮橙/红/黄/绿状态保持清晰辨识，普通沥青加强骨料与橡胶胎痕层次
  float sat = max(max(diffuseColor.r, diffuseColor.g), diffuseColor.b) - min(min(diffuseColor.r, diffuseColor.g), diffuseColor.b);
  float k = mix(1.0, 0.32, smoothstep(0.08, 0.28, sat));
  diffuseColor.rgb *= 1.0 + ((grain - 0.5) * 0.22 + (patchN - 0.5) * 0.16) * k;
  diffuseColor.rgb *= mix(vec3(1.0), sfDetail(uAsD, uAsA, q, 2.0, 17.0), uAsR * (0.3 + 0.45 * k));
}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
{ float nf = uAsR * 0.55 * (1.0 - smoothstep(120.0, 500.0, length(cameraPosition - vWp)));
  normal = normalize(normal + (viewMatrix * vec4(sfNormal(uAsN, vWp.xz, 2.0), 0.0)).xyz * nf); }`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
if (uNight > 0.01) {
  vec2 q = vWp.xz;
  // 真实阿布扎比 4,700 盏球场 LED 顶灯：周期性明亮冷白聚光池 + 低角度沥青丝绸光泽
  float p1 = 0.5 + 0.5 * sin(q.x * 0.145 + q.y * 0.085);
  float p2 = 0.5 + 0.5 * cos(q.x * 0.075 - q.y * 0.155);
  float pool = pow(max(1e-4, clamp(p1 * 0.58 + p2 * 0.42, 0.0, 1.0)), 1.6);
  vec3 V = normalize(cameraPosition - vWp + vec3(1e-5));
  float graze = pow(max(1e-4, 1.0 - clamp(abs(V.y), 0.0, 1.0)), 2.8);
  float microSpark = 0.85 + 0.3 * avn(q * 3.8);
  vec3 stadiumLight = vec3(0.74, 0.84, 0.98) * (0.14 + 0.22 * pool + 0.18 * graze) * microSpark;
  totalEmissiveRadiance += clamp((diffuseColor.rgb * (0.45 + 0.65 * pool) + stadiumLight * 0.42) * uNight, 0.0, 3.0);
}`);
  };
  mat.needsUpdate = true;
}

/** 亚斯蓝缓冲区着色器：标志性 Yas Blue 细粒沥青 + 斜向防滑纹理 + 夜赛球场冷光宝石蓝提亮。 */
export function addRunoffShader(mat: THREE.Material): void {
  mat.customProgramCacheKey = () => "yas_runoff_tex_v1";
  mat.onBeforeCompile = (sh) => {
    bindSurf(sh, "asphalt", "As");
    sh.uniforms.uNight = NIGHT_LIGHT_UNIFORMS.uNight;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWp;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vWp; uniform float uNight;
${surfDecl("As")}${SURF_GLSL}
float rh21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float rvn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(rh21(i),rh21(i+vec2(1,0)),f.x),mix(rh21(i+vec2(0,1)),rh21(i+vec2(1,1)),f.x),f.y); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{ vec2 q = vWp.xz;
  float grain = rvn(q * 3.8) * 0.6 + rvn(q * 11.2) * 0.4;
  float mac = rvn(q * 0.045);
  // 细微阿布扎比标志性防滑条纹肌理（克制不刺眼）
  float band = smoothstep(0.76, 0.86, sin((q.x * 0.72 - q.y * 0.69) * 0.65) * 0.5 + 0.5);
  vec3 c = diffuseColor.rgb * (0.92 + (grain - 0.5) * 0.14 + (mac - 0.5) * 0.12);
  diffuseColor.rgb = mix(c, c * 1.18 + vec3(0.05, 0.08, 0.10), band * 0.35);
  diffuseColor.rgb *= mix(1.0, dot(sfDetail(uAsD, uAsA, q, 2.0, 17.0), vec3(0.3333)), uAsR * 0.45);
}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
{ float nf = uAsR * 0.4 * (1.0 - smoothstep(120.0, 500.0, length(cameraPosition - vWp)));
  normal = normalize(normal + (viewMatrix * vec4(sfNormal(uAsN, vWp.xz, 2.0), 0.0)).xyz * nf); }`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
if (uNight > 0.01) {
  vec2 q = vWp.xz;
  float pool = 0.55 + 0.45 * (0.5 + 0.5 * sin(q.x * 0.14 + q.y * 0.09));
  // 夜赛球场强灯照射下的标志性阿布扎比电光宝石蓝
  totalEmissiveRadiance += diffuseColor.rgb * (0.38 + 0.44 * pool) * uNight;
}`);
  };
  mat.needsUpdate = true;
}

/**
 * 波斯湾真实定向流动海浪着色器：
 *  - 顶点级 3 组海浪行波动态起伏（物理波形流动）；
 *  - 片元级 6 组非正交定向 Gerstner/摆线微浪解析法线，彻底消除块状迷彩斑；
 *  - 清晰锐利的随波推进液态高光条纹、菲涅尔镜面天空反射、波峰细腻白光与流动霓虹水波倒影。
 */
export function addWaterShader(mat: THREE.Material): void {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = WATER_UNIFORMS.uTime;
    sh.uniforms.uSunDir = WATER_UNIFORMS.uSunDir;
    sh.uniforms.uSunColor = WATER_UNIFORMS.uSunColor;
    sh.uniforms.uSkyColor = WATER_UNIFORMS.uSkyColor;
    sh.uniforms.uNight = WATER_UNIFORMS.uNight;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>
varying vec3 vWp;
uniform float uTime;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
{
  vec3 wp0 = (modelMatrix * vec4(transformed, 1.0)).xyz;
  // 三组真实海风行波实时推动水面顶点轻柔起伏（幅度 ±0.12 m，零穿帮）
  float vWave = sin(dot(wp0.xz, vec2(0.11, 0.06)) - uTime * 1.45) * 0.065
              + sin(dot(wp0.xz, vec2(-0.07, 0.14)) - uTime * 1.85) * 0.040
              + sin(dot(wp0.xz, vec2(0.19, -0.09)) - uTime * 2.25) * 0.022;
  transformed.y += vWave;
  vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;
}`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vWp;
uniform float uTime; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSkyColor; uniform float uNight;

// 6 组定向叠加海浪：返回 vec4(normal.xyz, crestFactor) —— 清晰的流体波纹推进感，彻底告别静态迷彩斑
vec4 evalFlowWater(vec2 p, float t) {
  vec2 grad = vec2(0.0);
  float crest = 0.0;
  // 主海风涌浪（沿东南 -> 西北稳步推进，波长 ~38 m）
  vec2 d1 = vec2(0.84, 0.54);
  float ph1 = dot(p, d1) * 0.165 - t * 1.65;
  float s1 = sin(ph1);
  grad += d1 * cos(ph1) * 0.11;
  crest += max(0.0, s1) * 0.22;
  // 副交叉涌浪（波长 ~24 m）
  vec2 d2 = vec2(0.62, -0.78);
  float ph2 = dot(p, d2) * 0.26 - t * 2.05;
  grad += d2 * cos(ph2) * 0.095;
  crest += max(0.0, sin(ph2)) * 0.18;
  // 中尺度流动波纹（波长 ~12 m，带轻微相位弯曲，模拟真实水面流线）
  vec2 d3 = vec2(0.95, 0.31);
  float bend = sin(p.y * 0.05 - t * 0.6) * 1.4;
  float ph3 = dot(p, d3) * 0.52 + bend - t * 2.75;
  grad += d3 * cos(ph3) * 0.085;
  crest += pow(max(1e-4, sin(ph3)), 2.5) * 0.28;
  // 细风浪条纹（波长 ~6.5 m）
  vec2 d4 = vec2(0.42, 0.91);
  float ph4 = dot(p, d4) * 0.96 - t * 3.45;
  grad += d4 * cos(ph4) * 0.07;
  float s4 = max(0.0, sin(ph4));
  crest += s4 * s4 * s4 * 0.22;
  // 高频闪烁涟漪（波长 ~3.2 m & ~1.9 m）
  vec2 d5 = vec2(-0.88, 0.47);
  float ph5 = dot(p, d5) * 1.92 - t * 4.35;
  grad += d5 * cos(ph5) * 0.055;
  vec2 d6 = vec2(0.76, -0.65);
  float ph6 = dot(p, d6) * 3.15 - t * 5.20;
  grad += d6 * cos(ph6) * 0.04;
  vec3 N = normalize(vec3(-grad.x * 1.75, 1.0, -grad.y * 1.75));
  return vec4(N, clamp(crest, 0.0, 1.0));
}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
{ vec2 p = vWp.xz;
  vec4 wf = evalFlowWater(p, uTime);
  // 远处波纹频率高于像素采样率会形成规则“格纹”：按视距把法线拉平、波峰淡出（250 m 起，1.2 km 基本平滑）
  float wDistK = 1.0 - smoothstep(250.0, 1200.0, length(cameraPosition - vWp));
  vec3 N = normalize(mix(vec3(0.0, 1.0, 0.0), wf.xyz, 0.25 + 0.75 * wDistK));
  float crest = wf.w * wDistK;
  vec3 V = normalize(cameraPosition - vWp + vec3(1e-5));
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(max(1e-4, 1.0 - ndv), 3.6);
  // 清澈平滑的波斯湾深浅海色（随海浪波峰透出丝绸碧绿次表面散射，零迷彩斑块）
  vec3 deepCol = mix(vec3(0.03, 0.23, 0.37), vec3(0.015, 0.065, 0.14), uNight);
  vec3 crestCol = mix(vec3(0.09, 0.52, 0.62), vec3(0.04, 0.18, 0.29), uNight);
  vec3 baseWater = mix(deepCol, crestCol, smoothstep(0.18, 0.85, crest));
  // 菲涅尔镜面反射天空与晚霞，加一丝清晰流动的细波脊亮线
  vec3 col = mix(baseWater, uSkyColor * mix(1.08, 0.55, uNight), clamp(fresnel * 0.78 + 0.04, 0.0, 0.86));
  col += vec3(0.82, 0.94, 1.0) * smoothstep(0.68, 0.98, crest) * mix(0.20, 0.06, uNight);
  diffuseColor.rgb = col;
}`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
{ vec2 p = vWp.xz;
  vec4 wf = evalFlowWater(p, uTime);
  float wDistK2 = 1.0 - smoothstep(250.0, 1200.0, length(cameraPosition - vWp));
  vec3 N = normalize(mix(vec3(0.0, 1.0, 0.0), wf.xyz, 0.25 + 0.75 * wDistK2));
  float crest = wf.w * wDistK2;
  vec3 V = normalize(cameraPosition - vWp + vec3(1e-5));
  vec3 L = normalize(uSunDir + vec3(1e-5));
  vec3 H = normalize(L + V + vec3(1e-5));
  // 锐利闪烁的太阳/月光流动波光（沿流动波峰高光闪烁）
  float ndh = max(dot(N, H), 1e-4);
  float spec = pow(ndh, 120.0) * (1.0 - uNight * 0.75);
  float broad = pow(ndh, 22.0) * 0.24 * (1.0 - uNight * 0.82);
  // 夜间丝绸流动波光：完全由真实 6 波法线倾角与波峰自然调制，柔顺推进、绝无高频碎锯齿
  vec3 R = reflect(-V, N);
  float slope = clamp(length(N.xz) * 2.6, 0.0, 1.0);
  float swellFlow = smoothstep(0.15, 0.92, crest);
  float glisten = mix(0.22, 0.95, swellFlow * 0.65 + slope * 0.35);
  // W 酒店柔美霓虹流动水波倒影
  float dHotel = length(p - vec2(125.0, 290.0));
  float hotelGlow = exp(-dHotel * dHotel / 16500.0) * uNight;
  vec3 wCol = mix(vec3(0.05, 0.78, 1.0), vec3(0.88, 0.28, 0.92), 0.5 + 0.5 * sin(uTime * 0.35 + R.x * 1.4));
  // 游艇码头柔和暖金水波倒影 + 月光流动碎银
  float dMarina = length(p - vec2(225.0, 285.0));
  float marinaGlow = exp(-dMarina * dMarina / 15000.0) * uNight;
  float mndh = max(dot(N, normalize(vec3(-0.32, 0.52, 0.79) + V + vec3(1e-5))), 1e-4);
  float moonSpec = pow(mndh, 72.0) * uNight * 0.48;
  vec3 waterEm = uSunColor * (spec * 1.65 + broad)
                         + vec3(0.54, 0.80, 1.0) * (moonSpec + swellFlow * 0.08 * uNight)
                         + wCol * hotelGlow * glisten * 0.46
                         + vec3(1.0, 0.76, 0.44) * marinaGlow * glisten * 0.24;
  totalEmissiveRadiance += clamp(waterEm, 0.0, 4.0);
}`);
  };
  mat.needsUpdate = true;
}

export function enableShadows(root: THREE.Object3D, cast: string[], receive: string[]): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    if (cast.includes(o.name)) m.castShadow = true;
    if (receive.includes(o.name)) m.receiveShadow = true;
  });
}

/** 建筑现代玻璃幕墙着色器：精细层间腰线、铝板立梃、天空镜面反射与层次分明的夜间室内暖/白混光。 */
export function addFacade(mat: THREE.Material, glassHex = 0x3b637d): { value: number } {
  const uNight = { value: 0 };
  mat.userData.facade = uNight;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = uNight;
    sh.uniforms.uGlass = { value: new THREE.Color(glassHex) };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWp; varying vec3 vWn; attribute float aFacade; varying float vFac;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz; vWn = normalize(mat3(modelMatrix) * objectNormal + vec3(1e-5)); vFac = aFacade;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vWp; varying vec3 vWn; varying float vFac; uniform float uNight; uniform vec3 uGlass;
float fh(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float vn2(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(fh(i),fh(i+vec2(1,0)),f.x),mix(fh(i+vec2(0,1)),fh(i+vec2(1,1)),f.x),f.y); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
float winLit = 0.0; float winWarm = 0.5; float winRef = 0.0;
{ vec3 n = normalize(vWn + vec3(1e-5));
  float stone = vn2(vWp.xz * 0.45) * 0.06 + vn2(vWp.xz * 2.1) * 0.04;
  diffuseColor.rgb *= 0.95 + stone;
  if (abs(n.y) < 0.35 && vFac > 1.5) {
    // 金属压型板：竖向 0.9 m 波纹 + 底部 0.3 m 混凝土勒脚
    float u = abs(n.x) > abs(n.z) ? vWp.z : vWp.x;
    float rib = 0.5 + 0.5 * sin(u * 6.98);
    diffuseColor.rgb *= 0.9 + 0.12 * rib;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.6, 0.56), 1.0 - step(0.6, vWp.y - floor(vWp.y / 1000.0) * 1000.0 - 0.0) * 0.0);
  } else if (abs(n.y) < 0.35 && vFac > 0.5) {
    // 米色外墙方窗：层高 3.3 m，窗宽 1.5 m、间距 3.6 m，窗洞内凹（深色玻璃 + 上沿遮阳线条），首层 4.2 m 为店面/大堂通透玻璃
    float u = abs(n.x) > abs(n.z) ? vWp.z : vWp.x;
    float yb = vWp.y;
    float fl = (yb - 4.2) / 3.3; float fy = fract(fl); float flo = floor(fl);
    float cx = fract(u / 3.6);
    float winX = smoothstep(0.28, 0.30, cx) * (1.0 - smoothstep(0.70, 0.72, cx));
    float winY = smoothstep(0.30, 0.33, fy) * (1.0 - smoothstep(0.86, 0.89, fy));
    float upper = step(4.2, yb);
    float win = winX * winY * upper;
    float lintel = winX * (smoothstep(0.88, 0.89, fy) * (1.0 - smoothstep(0.93, 0.94, fy))) * upper;
    float shade = (1.0 - smoothstep(0.86, 0.95, fy)) * smoothstep(0.80, 0.86, fy) * winX * upper;
    float ref = vn2(vec2(u * 0.05 + flo * 0.3, yb * 0.04));
    vec3 glassC = vec3(0.16, 0.22, 0.28) * (0.8 + 0.5 * ref);
    diffuseColor.rgb = mix(diffuseColor.rgb, glassC, win * 0.95);
    diffuseColor.rgb *= 1.0 - shade * 0.25;
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.08, lintel);
    // 首层店面
    float gnd = (1.0 - upper) * step(0.4, yb);
    float sf = step(0.08, fract(u / 5.0));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.25, 0.3) * (0.9 + 0.4 * ref), gnd * sf * 0.85);
    // 楼层分隔线 + 顶部檐口阴影
    float band = 1.0 - smoothstep(0.0, 0.04, abs(fy - 0.02));
    diffuseColor.rgb *= 1.0 - band * 0.08 * upper;
    float roomId = fh(vec2(floor(u / 3.6), flo));
    winWarm = fh(vec2(floor(u / 3.6) + 3.1, flo * 1.7));
    winLit = win * step(0.5, roomId) * uNight;
    winRef = win * 0.15 * ref;
  } else if (abs(n.y) < 0.35) {
    float u = abs(n.x) > abs(n.z) ? vWp.z : vWp.x;
    float fl = vWp.y / 3.8; float fy = fract(fl); float flo = floor(fl);
    // 连续带状落地玻璃 + 1.6 m 纤细铝框竖梃 + 洁净窗间铝板
    float band = smoothstep(0.26, 0.29, fy) * (1.0 - smoothstep(0.92, 0.95, fy));
    float mx = fract(u / 1.6);
    float mull = smoothstep(0.0, 0.045, mx) * (1.0 - smoothstep(0.955, 1.0, mx));
    float win = band * mix(0.45, 1.0, mull) * step(1.6, vWp.y);
    float gnd = 1.0 - step(1.6, vWp.y);
    float sky = clamp(vWp.y / 48.0, 0.0, 1.0);
    float ref = vn2(vec2(u * 0.022 + flo * 0.07, vWp.y * 0.022));
    vec3 glass = uGlass * (0.68 + 0.52 * sky + 0.42 * ref);
    diffuseColor.rgb = mix(diffuseColor.rgb, glass, win * 0.92);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.27, 0.31), gnd * step(0.14, fract(u / 6.0)) * 0.78);
    // 夜间现代建筑暖白/琥珀室内灯光
    float roomId = fh(vec2(floor(u / 4.8), flo));
    winWarm = fh(vec2(floor(u / 4.8) + 7.3, flo * 1.9));
    winLit = band * mull * step(1.6, vWp.y) * step(0.58, roomId) * (0.45 + 0.55 * fh(vec2(floor(u / 1.6), flo))) * uNight;
    winRef = win * (0.28 + 0.52 * ref);
  } else {
    // 屋面微砾石与设备影调
    float roofTex = vn2(vWp.xz * 0.25) * 0.08;
    diffuseColor.rgb *= 0.88 + roofTex;
  }
}`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
vec3 litCol = mix(vec3(1.0, 0.76, 0.44), vec3(0.86, 0.93, 1.0), step(0.72, winWarm));
totalEmissiveRadiance += litCol * winLit * 0.36 + uGlass * winRef * (1.0 - uNight) * 0.48;`);
  };
  mat.needsUpdate = true;
  return uNight;
}

let cachedGlowTex: THREE.CanvasTexture | null = null;
/** 丝滑径向发光光晕贴图（用于夜赛泛光灯塔、码头灯柱与豪华游艇点光）。 */
export function glowSpriteTexture(): THREE.CanvasTexture {
  if (cachedGlowTex) return cachedGlowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0.0, "rgba(255,255,255,1.0)");
  g.addColorStop(0.18, "rgba(255,248,232,0.88)");
  g.addColorStop(0.45, "rgba(255,232,190,0.28)");
  g.addColorStop(0.78, "rgba(255,220,170,0.05)");
  g.addColorStop(1.0, "rgba(255,220,170,0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  cachedGlowTex = new THREE.CanvasTexture(c);
  cachedGlowTex.colorSpace = THREE.SRGBColorSpace;
  return cachedGlowTex;
}

let cachedStarTex: THREE.CanvasTexture | null = null;
/** 精致光学十字星芒贴图（替代生硬圆球贴纸，模拟长焦镜头看高杆 LED 球场泛光灯的真实星芒）。 */
export function starGlowTexture(): THREE.CanvasTexture {
  if (cachedStarTex) return cachedStarTex;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d")!;
  // 柔和核心光晕
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 118);
  g.addColorStop(0.0, "rgba(255,255,255,1.0)");
  g.addColorStop(0.09, "rgba(255,252,244,0.92)");
  g.addColorStop(0.26, "rgba(255,238,205,0.28)");
  g.addColorStop(0.62, "rgba(210,232,255,0.05)");
  g.addColorStop(1.0, "rgba(210,232,255,0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  // 纤细光学六芒星芒（主水平 + 主竖直 + 弱对角）
  const drawRay = (angle: number, len: number, width: number, alpha: number) => {
    ctx.save();
    ctx.translate(128, 128);
    ctx.rotate(angle);
    const rg = ctx.createLinearGradient(-len, 0, len, 0);
    rg.addColorStop(0.0, "rgba(255,250,240,0)");
    rg.addColorStop(0.35, `rgba(255,248,235,${alpha * 0.3})`);
    rg.addColorStop(0.5, `rgba(255,255,255,${alpha})`);
    rg.addColorStop(0.65, `rgba(255,248,235,${alpha * 0.3})`);
    rg.addColorStop(1.0, "rgba(255,250,240,0)");
    ctx.fillStyle = rg;
    ctx.fillRect(-len, -width * 0.5, len * 2, width);
    ctx.restore();
  };
  drawRay(0, 122, 4.5, 0.85);
  drawRay(Math.PI * 0.5, 110, 4.0, 0.72);
  drawRay(Math.PI * 0.25, 76, 2.6, 0.34);
  drawRay(-Math.PI * 0.25, 76, 2.6, 0.34);
  cachedStarTex = new THREE.CanvasTexture(c);
  cachedStarTex.colorSpace = THREE.SRGBColorSpace;
  return cachedStarTex;
}

let cachedPoolTex: THREE.CanvasTexture | null = null;
/** 真实地面接地聚光光斑贴图（用于灯柱/泛光灯塔/游艇水下灯投射在地面或水面的柔和光池）。 */
export function groundPoolTexture(): THREE.CanvasTexture {
  if (cachedPoolTex) return cachedPoolTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0.0, "rgba(255,255,255,0.95)");
  g.addColorStop(0.32, "rgba(255,250,240,0.52)");
  g.addColorStop(0.68, "rgba(255,244,220,0.14)");
  g.addColorStop(1.0, "rgba(255,244,220,0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  cachedPoolTex = new THREE.CanvasTexture(c);
  cachedPoolTex.colorSpace = THREE.SRGBColorSpace;
  return cachedPoolTex;
}

/** 真实复刻亚斯码头 PTFE 尖峰张拉膜顶棚着色器：白天呈现洁净织物张力质感，夜赛透出标志性亚斯冰青蓝 × 珍珠玉白洗墙光影。 */
export function addTensileGlowShader(mat: THREE.Material): void {
  mat.customProgramCacheKey = () => "yas_tensile_ptfe_v4";
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = NIGHT_LIGHT_UNIFORMS.uNight;
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWp; varying vec3 vWn; attribute float aFacade; varying float vFac;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz; vWn = normalize(mat3(modelMatrix) * objectNormal + vec3(1e-5)); vFac = aFacade;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWp; varying vec3 vWn; uniform float uNight;")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
float peakBlend = smoothstep(18.0, 29.0, vWp.y);
float rib = 0.5 + 0.5 * sin(vWp.x * 0.14 + vWp.z * 0.14);
if (uNight < 0.99) {
  vec3 dayTrans = mix(vec3(0.42, 0.45, 0.49), vec3(0.58, 0.58, 0.56), clamp(peakBlend * 0.5 + rib * 0.35 + 0.15, 0.0, 1.0));
  float daySide = gl_FrontFacing ? 0.04 : 0.3;
  totalEmissiveRadiance += dayTrans * daySide * (1.0 - uNight);
}
if (uNight > 0.01) {
  vec3 yasCyan = vec3(0.14, 0.72, 0.96);
  vec3 pearlWhite = vec3(0.92, 0.95, 0.98);
  vec3 glow = mix(yasCyan, pearlWhite, clamp(peakBlend * 0.55 + rib * 0.35 + 0.18, 0.0, 1.0));
  float sideBoost = gl_FrontFacing ? 0.62 : 0.92;
  totalEmissiveRadiance += clamp(glow * sideBoost * uNight, 0.0, 2.2);
}`);
  };
  mat.needsUpdate = true;
}
