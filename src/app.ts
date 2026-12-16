import { floodlightLayout, treeLayout, treeScale } from "./scene/layout";
import * as THREE from "three";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { MapControls } from "three/examples/jsm/controls/MapControls.js";
import { CSS2DObject, CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { FXAAShader } from "three/examples/jsm/shaders/FXAAShader.js";
import { N8AOPass } from "n8ao";
import type { Dataset, Grandstand, Section, VenueCatalog, VenueEntry } from "./types";
import { TerrainSampler, fromThree, toThree, applyTerrainBaseFallback, loadDataset } from "./data";
import { buildFeatures, buildSky, buildTerrain, buildTrack, type TrackMeshes } from "./scene/world";
import { buildLandmarks } from "./scene/landmarks";
import { buildMapStyle, mapBackground, type MapStyle } from "./scene/mapstyle";
import { buildStands, pickSeatAt, type StandMeshes } from "./scene/stands";
import {
  buildCarPack, buildTrackDynamics, LiveScreenDisplay, makeLapPlayer, placeCar, liveriesFor, type Livery,
  type CarPack, type LapPlayer, type ScreenCarDot,
} from "./scene/car";
import { buildCircuitAtmosphere, evaluateSeatSun, type AtmosphereRig, type LightMode, type SunCheck, seatSunState, type SunState } from "./scene/atmosphere";
import { BASE_FOCAL_MM, FirstPersonLook, fovForFocalMm, stepFlight, type Flight } from "./scene/fpv";
import { PALETTE } from "./scene/style";
import { SKY_UNIFORMS, WATER_UNIFORMS } from "./scene/realism";
import { SpectatorCrowd, seatedPersonGeometry, type PeopleGeometry } from "./scene/people";
import { nearestSeat, rowLabel, rowSeatZ, rowSetback, seatExists, seatNumber, seatPosition, sectionFrame, stackInfo } from "./seats";
import {
  type OccluderExtras, buildOccluders, computeVisibility, evaluateScreenView, roofZ, sectionDepthMax, trackTargets, trackWeights,
  type Occluders, type ScreenViewInfo, type VisResult,
} from "./visibility";
import { computeVenueHeatmapAsync, type VenueHeatmap } from "./heatmap";
import { SESSIONS, TZ_HOURS, clockLabel, solarPosition, type RaceSession } from "./sessions";
import type { ResolvedCalibration } from "./calibration";
import { SoundEngine, type CarAudioSample } from "./audio";
/** 总览（2.5D）镜头视场角：长焦压缩透视，接近等轴测地图观感 */
const OVERVIEW_FOV = 30;

export type Mode = "overview" | "flying" | "fpv";

export interface Selection { stand: Grandstand; sec: Section; row: number; seat: number; }

export interface PinnedSeat {
  venueId: string;
  stand: Grandstand;
  sec: Section;
  row: number;
  seat: number;
  title: string;
  standName: string;
  visibleLength: number;
  /** 400 m 内可见长度（第二轮起为主指标） */
  nearLength: number;
  pct: number;
  lapVisibleTime: number;
  screenLabel: string;
  sunLabel: string;
}

export interface Options {
  heads: boolean;
  highlight: boolean;
  replay: boolean;
  roof: boolean;
  trackMode: "vis" | "speed";
  heatmap: boolean;
  lightMode: LightMode;
  speedScale: number; // 1 = 真实车速, 0.4 = 慢放看车, 0 = 定格观察
  trackCar: boolean;  // 第一人称下模拟人眼/转头自动追焦可见赛车
  followCar: boolean; // 总览模式下贴近领航赛车跟拍观察造型细节
  timeOfDay: number; // 0–1, maps 16:00–20:00
}

export class App {
  renderer: THREE.WebGLRenderer;
  private mapStyle: MapStyle | null = null;
  private tileWasOn: boolean | null = null;
  private panBox: { minX: number; maxX: number; minZ: number; maxZ: number } | null = null;
  private homeTarget = new THREE.Vector3();
  private fogBase = { near: 0, far: 0 };
  private fogSet = { near: -1, far: -1 };
  private composer: EffectComposer;
  private fxaaPass!: ShaderPass;
  private shadowC = new THREE.Vector3();
  private bloomPass: UnrealBloomPass;
  labels: CSS2DRenderer;
  scene = new THREE.Scene();
  worldRoot = new THREE.Group();
  camera: THREE.PerspectiveCamera;
  controls: MapControls;
  fpv: FirstPersonLook;
  catalog: VenueCatalog | null = null;
  ds!: Dataset;
  ts!: TerrainSampler;
  occ!: Occluders;
  /** 视野默认计入的树木与灯塔（与渲染同源） */
  occExtras: OccluderExtras | null = null;
  targets!: Float64Array;
  weights!: Float64Array;
  track!: TrackMeshes;
  dynamics: { speedNorm: Float32Array; braking: Uint8Array } | null = null;
  stands: StandMeshes[] = [];
  atmos: AtmosphereRig | null = null;
  liveScreen = new LiveScreenDisplay();
  /** 当前场馆车型：car = 开轮赛车编队，moto = 公路赛车摩托 + 骑手编队 */
  vehicle: "car" | "moto" = "car";
  private liveries: Livery[] = liveriesFor("car");
  marker = new THREE.Group();
  spectators: SpectatorCrowd | null = null;
  private personGeo: PeopleGeometry | null = null;
  carPack: CarPack | null = null;
  /** 保持领航车引用以兼容既有测试脚本 */
  car: THREE.Group | null = null;
  player: LapPlayer | null = null;
  carT = 0;
  carState: { speed: number; visible: number; brake: number; gear: number; carName: string } | null = null;
  lapVisibleTime = 0;
  sel: Selection | null = null;
  vis: VisResult | null = null;
  sunInfo: SunCheck | null = null;
  /** 各官方场次开始与结束时刻的日照状态 */
  sessionSun: { session: RaceSession; start: SunState; end: SunState }[] | null = null;
  screenInfo: ScreenViewInfo | null = null;
  pinned: PinnedSeat | null = null;
  activeCalib: ResolvedCalibration | null = null;
  mode: Mode = "overview";
  flyingToFPV = false;
  opts: Options = {
    heads: false,
    highlight: false,
    replay: true,
    roof: true,
    trackMode: "vis",
    heatmap: false,
    lightMode: "day",
    speedScale: 0.4,
    trackCar: false,
    followCar: false,
    timeOfDay: 0,
  };
  listeners: (() => void)[] = [];
  hudListeners: (() => void)[] = [];
  venueListeners: (() => void)[] = [];
  switchingVenue = false;

  private skyMesh: THREE.Mesh;
  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  heatmapData: VenueHeatmap | null = null;
  heatmapProgress: { done: number; total: number } | null = null;
  heatmapScope: "venue" | "stand" = "venue";
  readonly sound = new SoundEngine();
  private heatmapHeadsKey: boolean | null = null;
  private heatmapRunId = 0;
  private flight: Flight | null = null;
  private savedView: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
  private standLabels: CSS2DObject[] = [];
  private standMarks: THREE.Group | null = null;
  private standCallouts: {
    stand: Grandstand;
    obj: CSS2DObject;
    wrap: HTMLDivElement;
    btn: HTMLButtonElement;
    leader: THREE.Group;
    pRootWorld: THREE.Vector3;
    pTipWorld: THREE.Vector3;
    padPt: THREE.Vector3;
    pTipFpv: THREE.Vector3;
    pTipMap: THREE.Vector3;
    padFpv: THREE.Vector3;
    padMap: THREE.Vector3;
    center: THREE.Vector3;
    radius: number;
  }[] = [];
  private cornerLabels: CSS2DObject[] = [];
  private cornerTrackIdx: number[] = [];
  private clock = new THREE.Clock();
  private down: { x: number; y: number; t: number } | null = null;
  private home!: { pos: THREE.Vector3; target: THREE.Vector3 };
  private loopStarted = false;
  private lastFollowTarget: THREE.Vector3 | null = null;
  private camRightTmp = new THREE.Vector3();
  private audioCars: CarAudioSample[] = Array.from({ length: 8 }, () => ({
    x: 0, y: 0, z: 0, speedKmh: 0, gear: 4, brake: false, visState: -1,
  }));

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", logarithmicDepthBuffer: true });
    const mobile = matchMedia("(pointer: coarse)").matches;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.75 : 2));
    this.liveScreen.texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(this.renderer.domElement);
    this.labels = new CSS2DRenderer();
    this.labels.setSize(container.clientWidth, container.clientHeight);
    this.labels.domElement.className = "label-layer";
    container.appendChild(this.labels.domElement);
    this.camera = new THREE.PerspectiveCamera(OVERVIEW_FOV, container.clientWidth / container.clientHeight, 4, 28000);
    // 跨平台安全 HDR 后处理管线：避免 macOS Metal 下 HalfFloatType + MSAA + logarithmicDepthBuffer 驱动黑块，
    // 并在 Bloom 前置 NaN/Inf 硬件防火墙，从根源阻断任何单像素 NaN 被 Bloom 扩散成黑屏方块
    const pr = this.renderer.getPixelRatio();
    const rt = new THREE.WebGLRenderTarget(
      Math.max(2, Math.floor(container.clientWidth * pr)),
      Math.max(2, Math.floor(container.clientHeight * pr)),
      { type: THREE.HalfFloatType },
    );
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(container.clientWidth, container.clientHeight);
    // 环境光遮蔽（参考 GTA V 管线里的半分辨率 SSAO + 深度感知模糊）：让看台、建筑、车辆与地面的交接处自然变暗。
    // 手机上不开；网址加 ?ao=0 可关闭，便于在个别显卡上排查问题。
    const aoOn = !mobile && new URLSearchParams(location.search).get("ao") !== "0";
    if (aoOn) {
      const ao = new N8AOPass(this.scene, this.camera, container.clientWidth, container.clientHeight);
      ao.configuration.aoRadius = 7;
      ao.configuration.distanceFalloff = 1;
      ao.configuration.intensity = 2.4;
      ao.configuration.color = new THREE.Color(0x0a1018);
      ao.configuration.halfRes = true;
      ao.configuration.gammaCorrection = false;
      ao.setQualityMode("Medium");
      this.composer.addPass(ao);
    } else {
      this.composer.addPass(new RenderPass(this.scene, this.camera));
    }
    const sanitizePass = new ShaderPass({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        varying vec2 vUv;
        void main() {
          vec4 c = texture2D(tDiffuse, vUv);
          // GLSL 跨平台 NaN/Inf 检测（!(x == x) 兼容所有 WebGL1/2 后端）
          bvec3 bad = bvec3(!(c.r == c.r) || c.r > 60000.0 || c.r < -1.0, !(c.g == c.g) || c.g > 60000.0 || c.g < -1.0, !(c.b == c.b) || c.b > 60000.0 || c.b < -1.0);
          vec3 safe = vec3(bad.x ? 0.0 : c.r, bad.y ? 0.0 : c.g, bad.z ? 0.0 : c.b);
          gl_FragColor = vec4(clamp(safe, 0.0, 6.0), 1.0);
        }
      `,
    });
    this.composer.addPass(sanitizePass);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(container.clientWidth, container.clientHeight),
      0.08, // 白天极克制，夜赛自动渐进增强至 0.44
      0.52,
      0.86,
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());
    // FXAA：后期管线的离屏缓冲没有多重采样，这里补上边缘抗锯齿（GTA V 同样在色调映射之后做 FXAA）
    this.fxaaPass = new ShaderPass(FXAAShader);
    this.fxaaPass.material.uniforms.resolution.value.set(1 / (container.clientWidth * pr), 1 / (container.clientHeight * pr));
    this.composer.addPass(this.fxaaPass);
    // 镜头收尾：很轻的暗角、画面边缘色差与对比/饱和度微调
    this.composer.addPass(new ShaderPass({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        varying vec2 vUv;
        void main() {
          vec2 d = vUv - 0.5;
          float r2 = dot(d, d);
          vec2 off = d * r2 * 0.004;
          vec3 c = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
          float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
          c = mix(vec3(l), c, 1.08);
          c = mix(vec3(0.5), c, 1.05);
          c *= 1.0 - r2 * 0.34;
          gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
        }
      `,
    }));
    this.controls = new MapControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI * 0.40;
    this.controls.minDistance = 15;
    this.controls.maxDistance = 6000;
    this.controls.zoomToCursor = true;
    this.fpv = new FirstPersonLook(this.camera, this.renderer.domElement);
    this.fpv.onChange = () => this.hudListeners.forEach((f) => f());
    this.fpv.onZoom = (mm) => this.sound.playLensClick(mm);
    this.scene.background = new THREE.Color(PALETTE.paper);
    this.scene.fog = new THREE.Fog(PALETTE.skyHorizon, 4000, 16000);
    this.skyMesh = buildSky();
    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0xb3ab95, 1.0);
    this.sunLight = new THREE.DirectionalLight(0xfff4e0, 1.9);
    this.sunLight.position.set(-0.5, 1.0, 0.35);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(4096, 4096);
    const sc2 = this.sunLight.shadow.camera; sc2.left = -700; sc2.right = 700; sc2.top = 700; sc2.bottom = -700; sc2.near = 1; sc2.far = 4000;
    this.sunLight.shadow.bias = -0.0004; this.sunLight.shadow.normalBias = 0.6;
    this.scene.add(this.sunLight.target);
    // Sky 默认是立方体，在对数深度缓冲下远角会被裁出直角缺口；换成球体几何（着色只依赖视线方向，不受影响）
    this.sky.geometry.dispose();
    this.sky.geometry = new THREE.SphereGeometry(1, 48, 24) as unknown as THREE.BoxGeometry;
    this.sky.scale.setScalar(17000);
    {
      const sm = this.sky.material as THREE.ShaderMaterial;
      sm.uniforms.uSkyGain = { value: 0.55 };
      sm.uniforms.uHazeCol = { value: new THREE.Color(PALETTE.skyHorizon) };
      // 地平线附近（仰角 < 约 7°）天空渐变到雾色：远景大地在雾中消隐处与天空无缝衔接，不再出现一条硬边
      sm.fragmentShader = sm.fragmentShader
        .replace("uniform vec3 up;", "uniform vec3 up;\nuniform float uSkyGain;\nuniform vec3 uHazeCol;")
        .replace("gl_FragColor = vec4( retColor, 1.0 );", "float hzK = 1.0 - smoothstep(-0.01, 0.12, direction.y);\n\tgl_FragColor = vec4( mix(retColor * uSkyGain, uHazeCol, hzK * 0.92), 1.0 );");
      sm.fog = false;
    }
    this.sky.renderOrder = -11;
    this.scene.add(this.sky, this.skyMesh, this.hemiLight, this.sunLight, this.worldRoot);
    this.buildMarker();
    window.addEventListener("resize", () => this.resize());
    this.renderer.domElement.addEventListener("pointerdown", (e) => { this.down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
    this.renderer.domElement.addEventListener("pointerup", (e) => this.onTap(e));
  }

  emit(): void { this.listeners.forEach((f) => f()); }

  private clearVenueScene(): void {
    if (this.spectators) { this.scene.remove(this.spectators.group); this.spectators.dispose(); this.spectators = null; }
    for (const o of [...this.standLabels, ...this.cornerLabels]) {
      o.removeFromParent();
      o.element.remove();
    }
    this.standLabels = [];
    this.standCallouts = [];
    this.cornerLabels = [];
    this.cornerTrackIdx = [];
    this.worldRoot.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      if (m.material) {
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mt of mats) {
          // 保留共享的实时大屏纹理，不随看台销毁
          mt.dispose();
        }
      }
    });
    this.worldRoot.clear();
    this.stands = [];
    this.atmos = null;
    this.carPack = null;
    this.car = null;
    this.player = null;
    this.dynamics = null;
    this.heatmapRunId++;
    this.heatmapData = null;
    this.heatmapProgress = null;
    this.heatmapHeadsKey = null;
    this.carT = 0;
    this.carState = null;
    this.lapVisibleTime = 0;
    this.sel = null;
    this.vis = null;
    this.sunInfo = null;
    this.sessionSun = null;
    this.screenInfo = null;
    this.pinned = null;
    this.activeCalib = null;
    this.flight = null;
    this.savedView = null;
    this.flyingToFPV = false;
    this.mode = "overview";
    this.fpv.enabled = false;
    this.controls.enabled = true;
    this.marker.visible = false;
    this.setFPVLook(false);
    this.lastIdx = 0;
  }

  async switchVenue(venue: VenueEntry): Promise<void> {
    if (this.switchingVenue || this.ds?.venue?.id === venue.id) return;
    this.switchingVenue = true;
    const loading = document.getElementById("loading");
    const text = document.getElementById("loading-text");
    if (text) text.textContent = `正在加载 ${venue.name}…`;
    loading?.classList.remove("done");
    try {
      const ds = await loadDataset(venue.data_dir, venue);
      await new Promise((r) => requestAnimationFrame(r));
      this.load(ds);
      this.venueListeners.forEach((f) => f());
      this.emit();
    } finally {
      loading?.classList.add("done");
      this.switchingVenue = false;
    }
  }

  load(ds: Dataset): void {
    this.clearVenueScene();
    this.ds = ds;
    this.ts = new TerrainSampler(ds.terrainMeta, ds.heights);
    applyTerrainBaseFallback(ds, this.ts);
    // 第二轮：视野默认计入树木与泛光灯塔（布置与渲染共用 scene/layout.ts）
    this.occExtras = { trees: treeLayout(ds), masts: floodlightLayout(ds, this.ts), treeScale };
    this.occ = buildOccluders(ds, this.ts, this.occExtras);
    this.targets = trackTargets(ds.track);
    this.weights = trackWeights(ds.track);
    this.dynamics = buildTrackDynamics(ds.lap, ds.track);
    this.liveScreen.setTrack(ds.track);

    const sc = this.worldRoot;
    const terrainBuilt = buildTerrain(ds, this.ts, matchMedia("(pointer: coarse)").matches ? 140 : 180);
    sc.add(terrainBuilt.group);
    this.track = buildTrack(ds, terrainBuilt.meshZ);
    sc.add(this.track.group);
    sc.add(buildFeatures(ds, this.ts, terrainBuilt.meshZ));
    sc.add(buildLandmarks(ds, this.ts));
    this.stands = buildStands(ds, undefined, this.liveScreen.texture);
    for (const s of this.stands) {
      if (s.roof) s.roof.visible = this.opts.roof;
      sc.add(s.group);
    }
    this.atmos = buildCircuitAtmosphere(
      ds, this.track, terrainBuilt.meshZ,
      this.skyMesh, this.hemiLight, this.sunLight, this.scene.fog as THREE.Fog, this.scene,
    );
    sc.add(this.atmos.group);
    // 插画地图风格（仅总览；第一人称座位视角保持写实）
    this.mapStyle = buildMapStyle(sc);
    this.atmos.setTime(this.opts.timeOfDay || 0.06);
    this.updateSky(this.opts.timeOfDay || 0.06);

    this.buildLabels();
    if (ds.lap?.samples?.length) {
      this.vehicle = ds.venue?.vehicle_type === "moto" ? "moto" : "car";
      this.liveries = liveriesFor(this.vehicle);
      this.liveScreen.setLiveries(this.liveries);
      this.sound.setVehicle(this.vehicle);
      this.player = makeLapPlayer(ds.lap, ds.track);
      this.carPack = buildCarPack(this.vehicle);
      this.carPack.group.visible = this.opts.replay;
      this.carPack.setNight(this.opts.lightMode === "night");
      this.car = this.carPack.leadCar;
      sc.add(this.carPack.group);
    }
    this.applyTrackColors();
    if (this.opts.heatmap) this.applyHeatmap(true);

    this.home = this.computeHomeView();
    this.camera.position.copy(this.home.pos);
    this.controls.target.copy(this.home.target);
    this.controls.update();
    this.frame();
    if (!this.loopStarted) {
      this.loopStarted = true;
      this.renderer.setAnimationLoop(() => this.frame());
    }
  }

  private computeHomeView(): { pos: THREE.Vector3; target: THREE.Vector3 } {
    const pts: THREE.Vector3[] = [];
    const cl = this.ds.track.centerline;
    for (let i = 0; i < cl.length; i += 3) {
      const p = cl[i];
      pts.push(toThree(p[0], p[1], p[2]), toThree(p[0], p[1], p[2] + 12));
    }
    for (const st of this.ds.stands.grandstands) {
      for (const [x, y] of st.footprint) {
        pts.push(toThree(x, y, st.base_z_m), toThree(x, y, st.base_z_m + 38));
      }
      for (const sec of st.sections) {
        const [fx, fy] = sec.front_edge.from, [tx, ty] = sec.front_edge.to;
        pts.push(toThree(fx, fy, st.base_z_m), toThree(tx, ty, st.base_z_m + 30));
      }
    }
    for (const c of this.standCallouts) {
      pts.push(c.obj.position.clone(), c.padPt.clone());
    }
    const fwObj = this.worldRoot.getObjectByName("ferrariWorld");
    if (fwObj) {
      const fb = new THREE.Box3().setFromObject(fwObj);
      for (const x of [fb.min.x, fb.max.x]) for (const z of [fb.min.z, fb.max.z]) pts.push(new THREE.Vector3(x, 0, z));
    }
    const box = new THREE.Box3().setFromPoints(pts);
    const target = box.getCenter(new THREE.Vector3());
    target.y = 2;
    const w = Math.max(320, this.container.clientWidth || window.innerWidth);
    const h = Math.max(320, this.container.clientHeight || window.innerHeight);
    const mobile = w <= 760;
    // 看台标签以锚点为中心绘制（半宽约 40 px），两侧额外留出标签半宽，避免最外侧标签被左侧面板压住
    const pxLeft = mobile ? 56 : Math.min(384, w * 0.36) + 34 + 44;
    const pxRight = w - (mobile ? 56 : 34 + 44);
    const pyTop = mobile ? 92 : 86;
    const pyBot = h - (mobile ? Math.min(185, h * 0.24) : 120);
    const nx0 = (pxLeft / w) * 2 - 1, nx1 = (pxRight / w) * 2 - 1;
    const ny1 = 1 - (pyTop / h) * 2, ny0 = 1 - (pyBot / h) * 2;
    const wantW = Math.max(0.4, nx1 - nx0), wantH = Math.max(0.4, ny1 - ny0);
    const wantMidX = (nx0 + nx1) / 2, wantMidY = (ny0 + ny1) / 2;

    // 2.5D 斜俯视：仰角约 48°，配合 28° 长焦，透视压缩接近等轴测
    const viewDir = new THREE.Vector3(0.22, 0.62, 0.75).normalize();
    const fwd = viewDir.clone().negate();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const camUp = new THREE.Vector3().crossVectors(right, fwd).normalize();
    const horizFwd = new THREE.Vector3(fwd.x, 0, fwd.z).normalize();
    const upDotHoriz = camUp.dot(horizFwd) || 1;
    const tanV = Math.tan((this.camera.fov * Math.PI) / 360);
    const tanH = tanV * (w / h);

    let dist = 1900;
    const rel = new THREE.Vector3();
    for (let iter = 0; iter < 6; iter++) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of pts) {
        rel.subVectors(p, target);
        const depth = Math.max(50, dist + rel.dot(fwd));
        const nx = rel.dot(right) / (depth * tanH);
        const ny = rel.dot(camUp) / (depth * tanV);
        if (nx < minX) minX = nx;
        if (nx > maxX) maxX = nx;
        if (ny < minY) minY = ny;
        if (ny > maxY) maxY = ny;
      }
      const curMidX = (minX + maxX) / 2, curMidY = (minY + maxY) / 2;
      target.addScaledVector(right, (curMidX - wantMidX) * dist * tanH);
      target.addScaledVector(horizFwd, ((curMidY - wantMidY) * dist * tanV) / upDotHoriz);
      const scale = Math.max((maxX - minX) / wantW, (maxY - minY) / wantH);
      dist = Math.max(400, Math.min(9000, dist * scale * 1.015));
    }
    // 总览限制：缩放不能比首页视角更远，平移范围随缩放收紧（缩得越远越动不了），因此展示范围之外的区域永远看不到
    this.panBox = { minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z };
    this.homeTarget.copy(target);
    this.controls.maxDistance = Math.max(this.controls.minDistance + 50, dist * 1.04);
    return { target, pos: target.clone().addScaledVector(viewDir, dist) };
  }

  private buildMarker(): void {
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 40, 8, 1, true), new THREE.MeshBasicMaterial({ color: PALETTE.signal, transparent: true, opacity: 0.45, depthWrite: false }));
    beam.position.y = 20;
    beam.name = "beam";
    const cone = new THREE.Mesh(new THREE.ConeGeometry(2.2, 5, 4), new THREE.MeshBasicMaterial({ color: PALETTE.signal }));
    cone.rotation.x = Math.PI;
    cone.position.y = 42;
    cone.name = "cone";
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.4, 0.6), new THREE.MeshBasicMaterial({ color: PALETTE.signal }));
    box.position.y = 0.3;
    box.name = "seatbox";
    this.marker.add(beam, cone, box);
    this.marker.visible = false;
    this.scene.add(this.marker);
  }

  private buildLabels(): void {
    this.standMarks = new THREE.Group(); this.standMarks.name = "standMarks"; this.worldRoot.add(this.standMarks);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x263140, transparent: true, opacity: 0.82 });
    const dotGeo = new THREE.SphereGeometry(2.0, 8, 8);
    const dotMat = new THREE.MeshBasicMaterial({ color: PALETTE.signal });
    for (const s of this.stands) {
      const st = s.stand;
      // 计算看台整体朝赛道外侧（看台后背方向）的单位向量与中心后沿锚点，使标签彻底移出座席与顶棚投影区
      let bxSum = 0, bySum = 0, wSum = 0, cxSum = 0, cySum = 0;
      const secMeta = st.sections.map((sec) => {
        const f = sectionFrame(st, sec);
        const dB = sectionDepthMax(sec);
        const bx = f.from[0] + f.dir[0] * (f.len * 0.5) + f.back[0] * dB;
        const by = f.from[1] + f.dir[1] * (f.len * 0.5) + f.back[1] * dB;
        const rfZ = st.roof ? roofZ(st) : -Infinity;
        const topZ = Math.max(rowSeatZ(st, sec, sec.rows - 1) + 1.5, rfZ);
        bxSum += f.back[0] * f.len;
        bySum += f.back[1] * f.len;
        cxSum += bx * f.len;
        cySum += by * f.len;
        wSum += f.len;
        return { bx, by, topZ, back: f.back };
      });
      const bNorm = Math.hypot(bxSum, bySum) || 1;
      const ub: [number, number] = [bxSum / bNorm, bySum / bNorm];
      const ut: [number, number] = [-ub[1], ub[0]];
      const cx = cxSum / Math.max(1, wSum);
      const cy = cySum / Math.max(1, wSum);
      const tVals = secMeta.map((m) => (m.bx - cx) * ut[0] + (m.by - cy) * ut[1]);
      const tHalfSpan = Math.max(16, (Math.max(...tVals) - Math.min(...tVals)) * 0.2);
      const midCands = secMeta.filter((_, idx) => Math.abs(tVals[idx]) <= tHalfSpan);
      const pool = midCands.length ? midCands : secMeta;
      let anchor = pool[0];
      let bestOut = -Infinity;
      for (const m of pool) {
        const proj = (m.bx - cx) * ub[0] + (m.by - cy) * ub[1] + m.topZ * 0.25;
        if (proj > bestOut) { bestOut = proj; anchor = m; }
      }
      const dxRaw = ub[0] * 0.65 + anchor.back[0] * 0.35;
      const dyRaw = ub[1] * 0.65 + anchor.back[1] * 0.35;
      const dLen = Math.hypot(dxRaw, dyRaw) || 1;
      const dirOut: [number, number] = [dxRaw / dLen, dyRaw / dLen];

      const outDist = 35;
      const liftZ = 14;
      const pRoot = toThree(anchor.bx, anchor.by, anchor.topZ);
      const pKnee = toThree(anchor.bx + dirOut[0] * 13, anchor.by + dirOut[1] * 13, anchor.topZ + liftZ);
      const pTip = toThree(anchor.bx + dirOut[0] * outDist, anchor.by + dirOut[1] * outDist, anchor.topZ + liftZ);
      const pPad = toThree(anchor.bx + dirOut[0] * (outDist + 36), anchor.by + dirOut[1] * (outDist + 36), anchor.topZ + liftZ);

      const leader = new THREE.Group();
      const lineGeo = new THREE.BufferGeometry().setFromPoints([pRoot, pKnee, pTip]);
      leader.add(new THREE.Line(lineGeo, lineMat));
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.position.copy(pRoot);
      leader.add(dot);
      s.group.add(leader);

      const side = dirOut[0] >= 0.35 ? "right" : dirOut[0] <= -0.35 ? "left" : dirOut[1] >= 0 ? "up" : "down";
      const wrap = document.createElement("div");
      wrap.className = "stand-label-anchor";
      wrap.dataset.side = side;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "stand-label";
      // 3D 图面精简掉括号内的英文或副标注释以减小占地，完整名称保留在左侧列表与悬停提示
      const shortName = st.name.replace(/\s*[（(][^）)]*[）)]/g, "").trim() || st.name;
      btn.textContent = shortName;
      btn.title = st.name;
      btn.addEventListener("pointerdown", (e) => e.stopPropagation());
      btn.addEventListener("click", (e) => { e.stopPropagation(); this.selectStand(st); });
      wrap.appendChild(btn);

      // 地图总览：标签离开看台 95 m，用 3 m 宽的深色地面粗引线连回看台后沿，看台本身有橘色底板
      const gz = st.base_z_m + 1.4;
      const mapOut = 26;
      const aX = anchor.bx, aY = anchor.by;
      const tX = aX + dirOut[0] * mapOut, tY = aY + dirOut[1] * mapOut;
      const pTipMap = toThree(tX, tY, gz + 2);
      const padMap = toThree(aX + dirOut[0] * (mapOut + 40), aY + dirOut[1] * (mapOut + 40), gz + 2);
      {
        const nx = -dirOut[1] * 4.2, ny = dirOut[0] * 4.2;
        const quad = [[aX + nx, aY + ny], [aX - nx, aY - ny], [tX - nx, tY - ny], [tX + nx, tY + ny]];
        const idx = [0, 1, 2, 0, 2, 3];
        const arr: number[] = [];
        for (const q of idx) { const v = toThree(quad[q][0], quad[q][1], gz + 0.3); arr.push(v.x, v.y, v.z); }
        const rg = new THREE.BufferGeometry();
        rg.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
        const rib = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ color: 0x1b2430, side: THREE.DoubleSide, fog: false }));
        rib.renderOrder = 6;
        const ring = new THREE.Mesh(new THREE.CircleGeometry(5, 20).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x1b2430, fog: false }));
        const rp = toThree(aX, aY, gz + 0.5); ring.position.copy(rp); ring.renderOrder = 7;
        this.standMarks!.add(rib, ring);
      }
      const o = new CSS2DObject(wrap);
      o.position.copy(pTipMap);
      s.group.add(o);
      this.standLabels.push(o);
      this.standCallouts.push({
        stand: st, obj: o, wrap, btn, leader,
        pRootWorld: toThree(aX, aY, gz), pTipWorld: pTipMap.clone(),
        padPt: padMap.clone(), pTipFpv: pTip.clone(), pTipMap: pTipMap.clone(), padFpv: pPad.clone(), padMap,
        center: s.center, radius: s.radius,
      });

    }
    for (const c of this.ds.track.corners) {
      const el = document.createElement("div");
      el.className = "corner-label";
      el.textContent = c.id;
      const o = new CSS2DObject(el);
      const i = this.nearestTrackIndex(c.x, c.y);
      const z = this.ds.track.centerline[i][2];
      toThree(c.x, c.y, z + 6.5, o.position);
      this.worldRoot.add(o);
      this.cornerLabels.push(o);
      this.cornerTrackIdx.push(i);
    }
  }

  nearestTrackIndex(x: number, y: number): number {
    let best = 0, bd = Infinity;
    this.ds.track.centerline.forEach((p, i) => {
      const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }

  private nearestTrackIndexInFront(x: number, y: number, fx: number, fy: number): number {
    let best = -1, bd = Infinity;
    this.ds.track.centerline.forEach((p, i) => {
      const dx = p[0] - x, dy = p[1] - y;
      const d2 = dx * dx + dy * dy;
      if (d2 > 1 && (dx * fx + dy * fy) / Math.sqrt(d2) > 0.35 && d2 < bd) { bd = d2; best = i; }
    });
    return best >= 0 ? best : this.nearestTrackIndex(x, y);
  }

  resize(): void {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    this.camera.aspect = this.compare ? w / 2 / h : w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(w, h);
    {
      const pr2 = this.renderer.getPixelRatio();
      this.fxaaPass.material.uniforms.resolution.value.set(1 / (w * pr2), 1 / (h * pr2));
    }
    this.labels.setSize(w, h);
    if (this.ds) this.home = this.computeHomeView();
  }

  // ---------- 选座与对比 ----------
  selectStand(st: Grandstand): void {
    this.sound.playSelect();
    const sec = st.sections[Math.floor(st.sections.length / 2)] ?? st.sections[0];
    this.select(st, sec, Math.floor(sec.rows / 2), Math.floor(sec.seats_per_row / 2), true);
  }

  select(stand: Grandstand, sec: Section, row: number, seat: number, focus = false): void {
    row = Math.max(0, Math.min(sec.rows - 1, row));
    seat = nearestSeat(sec, row, seat);
    if (!focus) {
      this.sound.playTick(0.86 + (row / Math.max(1, sec.rows - 1)) * 0.36);
    }
    if (
      this.activeCalib &&
      (this.activeCalib.stand !== stand || this.activeCalib.sec !== sec || this.activeCalib.row !== row)
    ) {
      this.activeCalib = null;
    }
    this.sel = { stand, sec, row, seat };
    const p = seatPosition(stand, sec, row, seat);
    toThree(p.x, p.y, p.z, this.marker.position);
    this.marker.visible = this.mode !== "fpv";
    this.updateSpectators();
    this.recompute();
    this.applyStandFocus();
    if (focus && this.mode === "overview") this.focusStand(stand);
    if (this.mode === "fpv") this.enterFPV(false);
  }

  clearSelection(): void {
    this.sel = null;
    this.vis = null;
    this.sunInfo = null;
    this.sessionSun = null;
    this.screenInfo = null;
    this.marker.visible = false;
    this.updateSpectators();
    this.applyTrackColors();
    this.applyStandFocus();
    this.emit();
  }

  /** 总览选区聚光聚焦：选中哪个分区就高亮哪个分区，其他分区与其他看台柔和压暗；FPV/热力图/主办方模式下自动还原。 */
  applyStandFocus(): void {
    if (this.opts.heatmap) return;
    const orgMode = document.body.classList.contains("organizer");
    const active = !orgMode && this.mode !== "fpv" && !!this.sel;
    for (const s of this.stands) {
      if (!active) {
        s.setSectionFocus(null, false);
      } else if (s.stand === this.sel!.stand) {
        s.setSectionFocus(this.sel!.sec.id, false);
      } else {
        s.setSectionFocus(null, true);
      }
    }
  }

  private snapshotCurrent(): PinnedSeat | null {
    if (!this.sel || !this.vis) return null;
    const { stand, sec, row, seat } = this.sel;
    return {
      venueId: this.ds.venue?.id ?? "sic",
      stand, sec, row, seat,
      title: `${sec.id} 区 ${rowLabel(sec, row)} 排 ${seatNumber(sec, row, seat)} 座`,
      standName: stand.name,
      visibleLength: this.vis.visibleLength,
      nearLength: this.vis.nearLength,
      pct: (this.vis.visibleLength / this.vis.lapLength) * 100,
      lapVisibleTime: this.lapVisibleTime,
      screenLabel: this.screenInfo?.label ?? "—",
      sunLabel: this.sunInfo?.label ?? "—",
    };
  }

  togglePinCurrent(): void {
    const cur = this.snapshotCurrent();
    if (!cur) return;
    if (
      this.pinned &&
      this.pinned.stand === cur.stand &&
      this.pinned.sec === cur.sec &&
      this.pinned.row === cur.row &&
      this.pinned.seat === cur.seat
    ) {
      this.pinned = null;
    } else {
      this.pinned = cur;
    }
    this.emit();
  }

  clearPinned(): void {
    this.pinned = null;
    this.emit();
  }

  /** 在当前座位与已固定的对比座位之间一键互换视角（总览与第一人称均支持）。 */
  swapWithPinned(): void {
    if (!this.pinned || !this.sel) return;
    const prevPinned = this.pinned;
    const nextPinned = this.snapshotCurrent();
    this.pinned = nextPinned;
    this.select(prevPinned.stand, prevPinned.sec, prevPinned.row, prevPinned.seat, this.mode === "overview");
  }

  private applyTrackColors(): void {
    const state = this.opts.highlight && this.vis ? this.vis.state : null;
    this.track.setStates(state, this.opts.trackMode, this.dynamics);
  }

  private applyHeatmap(on: boolean): void {
    if (!on) {
      this.heatmapRunId++;
      this.heatmapProgress = null;
      for (const s of this.stands) s.setHeatColors(null);
      this.applyStandFocus();
      return;
    }
    if (this.heatmapData && this.heatmapHeadsKey === this.opts.heads) {
      for (const s of this.stands) s.setHeatColors(this.heatmapData);
      return;
    }
    const runId = ++this.heatmapRunId;
    const headsSnap = this.opts.heads;
    void computeVenueHeatmapAsync(
      this.ds,
      this.occ,
      this.targets,
      this.weights,
      headsSnap,
      (done, total) => {
        if (runId !== this.heatmapRunId) return;
        this.heatmapProgress = done < total ? { done, total } : null;
        this.emit();
      },
      () => runId !== this.heatmapRunId,
    ).then((res) => {
      if (!res || runId !== this.heatmapRunId) return;
      this.heatmapData = res;
      this.heatmapHeadsKey = headsSnap;
      this.heatmapProgress = null;
      if (this.opts.heatmap) {
        for (const s of this.stands) s.setHeatColors(res);
      }
      this.emit();
    });
  }

  /** 截取所选座位的第一人称高清实景画布（用于生成 1080×1350 分享卡片，支持在总览或第一人称下直接调用）。 */
  captureSeatFPVCanvas(targetW: number, targetH: number): HTMLCanvasElement {
    const out = document.createElement("canvas");
    out.width = targetW;
    out.height = targetH;
    const ctx = out.getContext("2d")!;
    if (!this.sel) return out;

    const prevPos = this.camera.position.clone();
    const prevQuat = this.camera.quaternion.clone();
    const prevFov = this.camera.fov;
    const prevNear = this.camera.near;
    const prevFar = this.camera.far;
    const prevMarker = this.marker.visible;
    const wasFpv = this.mode === "fpv";

    if (!wasFpv) {
      const { stand, sec, row, seat } = this.sel;
      const p = seatPosition(stand, sec, row, seat);
      const eyeVec = toThree(...p.eye);
      const f = sectionFrame(stand, sec);
      const fx = -f.back[0], fy = -f.back[1];
      const az = Math.atan2(fx, fy);
      const i = this.nearestTrackIndexInFront(p.x, p.y, fx, fy);
      const tp = this.ds.track.centerline[i];
      const pitch = Math.max(-0.14, Math.atan2(tp[2] - p.eye[2], Math.hypot(tp[0] - p.x, tp[1] - p.y)) * 0.34);
      const srcAspect = this.camera.aspect || 1.6;
      const dstAspect = targetW / targetH;
      // 若当前画布为手机竖屏（srcAspect < dstAspect），上下裁切后水平视场不变，按目标横幅反算 vFOV 以保持一致 50mm 横向构图
      const baseFov = fovForFocalMm(BASE_FOCAL_MM, dstAspect);
      const fov = srcAspect < dstAspect
        ? (Math.atan((Math.tan((baseFov * Math.PI) / 360) * dstAspect) / srcAspect) * 360) / Math.PI
        : baseFov;
      this.fpv.eye = p.eye;
      this.fpv.az = az;
      this.fpv.pitch = pitch;
      this.fpv.fov = fovForFocalMm(BASE_FOCAL_MM, srcAspect);
      this.setFPVLook(true);
      this.camera.position.copy(eyeVec);
      this.camera.quaternion.copy(this.fpv.quaternionFor(eyeVec, az, pitch));
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.marker.visible = false;
    const prevSeatsVis = this.stands.map((s) => s.seats.visible);
    for (const s of this.stands) {
      s.seats.visible = this.camera.position.distanceTo(s.center) < 900;
    }

    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const srcRatio = src.width / Math.max(1, src.height);
    const dstRatio = targetW / targetH;
    let sx = 0, sy = 0, sw = src.width, sh = src.height;
    if (srcRatio > dstRatio) {
      sw = Math.round(src.height * dstRatio);
      sx = Math.round((src.width - sw) * 0.5);
    } else {
      sh = Math.round(src.width / dstRatio);
      sy = Math.round((src.height - sh) * 0.5);
    }
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, targetW, targetH);

    if (!wasFpv) {
      this.setFPVLook(false);
      if (this.opts.heatmap && this.heatmapData) {
        for (const s of this.stands) s.setHeatColors(this.heatmapData);
      } else {
        this.applyStandFocus();
      }
    }
    this.stands.forEach((s, idx) => { s.seats.visible = prevSeatsVis[idx]; });
    this.marker.visible = prevMarker;
    this.camera.position.copy(prevPos);
    this.camera.quaternion.copy(prevQuat);
    this.camera.fov = prevFov;
    this.camera.near = prevNear;
    this.camera.far = prevFar;
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.camera);
    return out;
  }

  recompute(): void {
    if (!this.sel) return;
    const { stand, sec, row, seat } = this.sel;
    const p = seatPosition(stand, sec, row, seat);
    const ref = { stand, sec, row, seat };
    this.vis = computeVisibility(this.ds, this.occ, this.targets, this.weights, ref, p.eye, this.opts.heads);
    const f = sectionFrame(stand, sec);
    const face: [number, number] = [-f.back[0], -f.back[1]];
    const { lat, lon } = this.ds.meta.origin;
    // 日照按官方赛程计算：面板上的“日照”取正赛发车时刻，另给出五个场次开始与结束时的状态
    const race = SESSIONS[SESSIONS.length - 1];
    const raceSun = solarPosition(race.date, race.start, TZ_HOURS, lat, lon);
    this.sunInfo = evaluateSeatSun(this.ds, this.occ, stand, sec, row, seat, face, { ...raceSun, timeLabel: `${clockLabel(race.start)} 正赛发车` });
    this.sessionSun = SESSIONS.map((ss) => {
      const a = solarPosition(ss.date, ss.start, TZ_HOURS, lat, lon);
      const b = solarPosition(ss.date, ss.end, TZ_HOURS, lat, lon);
      return {
        session: ss,
        start: seatSunState(this.ds, this.occ, stand, sec, row, seat, face, a.azDeg, a.altDeg),
        end: seatSunState(this.ds, this.occ, stand, sec, row, seat, face, b.azDeg, b.altDeg),
      };
    });
    this.screenInfo = evaluateScreenView(this.ds, this.occ, ref, p.eye);
    this.applyTrackColors();
    this.lapVisibleTime = 0;
    if (this.player && this.ds.lap) {
      const S = this.ds.lap.samples;
      for (let k = 0; k < S.length; k++) {
        const dt = this.player.sampleDt[k];
        if (this.vis.state[this.player.sampleTrackIndex[k]] > 0) this.lapVisibleTime += dt;
      }
    }
    this.emit();
  }

  setOption<K extends keyof Options>(k: K, v: Options[K]): void {
    this.opts[k] = v;
    if (k === "heads") { this.updateSpectators(); this.recompute(); if (this.opts.heatmap) this.applyHeatmap(true); }
    if (k === "highlight" || k === "trackMode") this.applyTrackColors();
    if (k === "replay" && this.carPack) { this.carPack.group.visible = !!v; if (!v) this.carState = null; }
    if (k === "roof") for (const s of this.stands) if (s.roof) s.roof.visible = !!v;
    if (k === "heatmap") this.applyHeatmap(!!v);
    if (k === "lightMode") {
      const t = v === "night" ? 0.8 : v === "sun" ? 0.15 : 0;
      this.opts.timeOfDay = t;
      this.atmos?.setTime(t);
      this.updateSky(t);
      this.carPack?.setNight(v === "night");
    }
    if (k === "timeOfDay") {
      const t = v as number;
      this.atmos?.setTime(t);
      this.updateSky(t);
      this.carPack?.setNight(t > 0.45);
      // Update lightMode to match
      this.opts.lightMode = t > 0.45 ? "night" : t > 0.1 ? "sun" : "day";
    }
    if (k === "followCar") {
      if (v) this.startFollowCar();
      else this.lastFollowTarget = null;
    }
    if (k === "trackCar" && v && this.mode === "fpv" && this.fpv.focalMm() < 55) {
      this.fpv.setFov(this.fpv.defaultFov() * 0.85);
    }
    if (k === "heatmap" || k === "followCar" || k === "lightMode") this.sound.playSelect();
    else this.sound.playTick(1.0);
    this.emit();
  }


  // ================= 物理天空 + 环境反射 =================
  private sky = new Sky();
  private pmrem: THREE.PMREMGenerator | null = null;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private envT = -1;
  updateSky(t: number): void {
    const st = this.atmos?.timeState;
    if (!st) return;
    const u = this.sky.material.uniforms;
    const alt = (st.sunAlt * Math.PI) / 180, az = (st.sunAz * Math.PI) / 180;
    const sun = toThree(Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt));
    u.sunPosition.value.copy(sun);
    u.turbidity.value = 5.5; u.rayleigh.value = 1.6 + Math.min(1.5, Math.max(0, 1 - st.sunAlt / 20)) * 1.2;
    u.mieCoefficient.value = 0.006; u.mieDirectionalG.value = 0.86;
    const night = st.sunAlt < -5;
    this.sky.visible = !night;
    this.skyMesh.visible = night;
    this.renderer.toneMappingExposure = night ? 1.05 : 1.0;
    (this.sky.material as THREE.ShaderMaterial).uniforms.uSkyGain.value = st.sunAlt < 3 ? 0.8 : 0.55;
    if (Math.abs(t - this.envT) > 0.04 || this.envT < 0) {
      this.envT = t;
      if (!this.pmrem) this.pmrem = new THREE.PMREMGenerator(this.renderer);
      const es = new THREE.Scene();
      if (night) { es.background = new THREE.Color(0x0b1424); } else { const sk = new THREE.Mesh(this.sky.geometry, this.sky.material); sk.scale.setScalar(1000); es.add(sk); }
      this.envRT?.dispose();
      this.envRT = this.pmrem.fromScene(es, 0, 0.1, 2000);
      this.scene.environment = this.envRT.texture;
    }
  }
  // ================= E1 自动转头 / E2 分屏对比 =================
  private pan: { t0: number; dur: number; from: number; to: number } | null = null;
  compare = false;
  private cmpCam = new THREE.PerspectiveCamera(50, 1, 0.45, 12000);
  private cmpBase = 0;

  defaultLook(stand: Grandstand, sec: Section, row: number, seat: number): { az: number; pitch: number } {
    const p = seatPosition(stand, sec, row, seat);
    const f = sectionFrame(stand, sec);
    const fx = -f.back[0], fy = -f.back[1];
    const i = this.nearestTrackIndexInFront(p.x, p.y, fx, fy);
    const tp = this.ds.track.centerline[i];
    const pitch = Math.max(-0.14, Math.atan2(tp[2] - p.eye[2], Math.hypot(tp[0] - p.x, tp[1] - p.y)) * 0.34);
    return { az: Math.atan2(fx, fy), pitch };
  }

  startAutoPan(): void {
    const to = this.fpv.az;
    this.pan = { t0: performance.now(), dur: 2600, from: to + 2.3, to };
    this.fpv.lastManualDragMs = 0;
  }

  setCompare(on: boolean): void {
    if (on && (!this.pinned || !this.sel || this.mode !== "fpv")) return;
    this.compare = on;
    if (on) {
      const L = this.defaultLook(this.sel!.stand, this.sel!.sec, this.sel!.row, this.sel!.seat);
      this.cmpBase = L.az;
    }
    this.labels.domElement.style.display = on ? "none" : "";
    this.resize();
    this.fpv.apply();
    this.emit();
  }

  /** 从总览或当前座位一键进入双座位并排 3D 对比视图。 */
  enterCompareFPV(): void {
    if (!this.pinned || !this.sel) return;
    this.enterFPV(false);
    this.setCompare(true);
  }
  private renderCompare(): void {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    const pn = this.pinned!;
    const pp = seatPosition(pn.stand, pn.sec, pn.row, pn.seat);
    const look = this.defaultLook(pn.stand, pn.sec, pn.row, pn.seat);
    const delta = this.fpv.az - this.cmpBase;
    const c = this.cmpCam;
    const e = toThree(pp.eye[0], pp.eye[1], pp.eye[2]);
    c.position.copy(e);
    c.quaternion.copy(this.fpv.quaternionFor(e, look.az + delta, this.fpv.pitch));
    c.fov = this.camera.fov; c.aspect = this.camera.aspect; c.near = this.camera.near; c.far = this.camera.far;
    c.updateProjectionMatrix();
    const half = Math.floor(w / 2);
    const mv = this.marker.visible;
    this.marker.visible = false;
    this.renderer.setScissorTest(true);
    this.renderer.setViewport(0, 0, half, h); this.renderer.setScissor(0, 0, half, h);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setViewport(half, 0, w - half, h); this.renderer.setScissor(half, 0, w - half, h);
    this.renderer.render(this.scene, c);
    this.marker.visible = mv;
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, w, h);
  }

  /** 一键飞到赛道上领航赛车旁约 7.5 m 处跟随观察（支持鼠标/触屏 360° 绕车旋转查看造型细节）。 */
  startFollowCar(): void {
    if (!this.carPack || !this.player) return;
    if (!this.opts.replay) this.opts.replay = true;
    if (this.mode === "fpv") {
      this.fpv.enabled = false;
      this.setFPVLook(false);
      this.marker.visible = !!this.sel;
    }
    this.opts.followCar = true;
    const st = this.player.at(this.carT, 0);
    const surfY = this.interpTrackSurfaceY(st.s);
    placeCar(this.carPack.leadCar, st, surfY, 0, 1);
    const moto = this.vehicle === "moto";
    const carPos = this.carPack.leadCar.position.clone().add(new THREE.Vector3(0, moto ? 0.75 : 0.55, 0));
    // 相机置于赛道沥青内侧右前方低机位（距车约 6 m、横向仅偏 2.5 m 绝不越出赛道护网），完整展示三车追逐与车身细节
    const fwd = toThree(Math.cos(st.heading), Math.sin(st.heading), 0).normalize();
    const side = new THREE.Vector3(-fwd.z, 0, fwd.x).normalize();
    const camPos = moto
      ? carPos.clone().addScaledVector(fwd, 3.6).addScaledVector(side, -2.1).add(new THREE.Vector3(0, 0.75, 0))
      : carPos.clone().addScaledVector(fwd, 5.4).addScaledVector(side, -2.5).add(new THREE.Vector3(0, 1.55, 0));
    this.lastFollowTarget = carPos.clone();
    this.animateOverview(camPos, carPos);
  }

  private updateSpectators(): void {
    if (this.spectators) { this.scene.remove(this.spectators.group); this.spectators.dispose(); this.spectators = null; }
    if (!this.sel || !this.opts.heads) return;
    const { stand, sec, row, seat } = this.sel;
    this.personGeo ??= seatedPersonGeometry();
    const frontBand = stackInfo(stand, sec).frontSec;
    const frontExtra = frontBand ? Math.min(3, frontBand.rows) * frontBand.seats_per_row : 0;
    const count = (row + 1) * sec.seats_per_row + frontExtra;
    const inst = new SpectatorCrowd(this.personGeo, count);
    const f = sectionFrame(stand, sec);
    const yaw = Math.atan2(f.back[0], f.back[1]);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -yaw + Math.PI);
    const m = new THREE.Matrix4(), s = new THREE.Vector3(1, 1, 1);
    // 每人略有身高/体宽差异与轻微转身，避免克隆感
    const vary = (h: number) => {
      const sc = 0.94 + ((h >>> 3) % 9) * 0.012;
      s.set(sc * (0.95 + ((h >>> 6) % 5) * 0.025), sc, sc);
      return new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (((h >>> 9) % 7) - 3) * 0.05).premultiply(q);
    };
    let k = 0;
    for (let r = 0; r <= row; r++) {
      for (let i = 0; i < sec.seats_per_row; i++) {
        if (!seatExists(sec, r, i)) continue;
        if (r === row && Math.abs(i - seat) <= 1) continue;
        if ((r * 31 + i * 17) % 5 === 0) continue;
        const p = seatPosition(stand, sec, r, i);
        const h = ((r * 7919 + i * 104729) ^ (r * 31 + i * 17)) >>> 0;
        m.compose(toThree(p.x, p.y, p.z), vary(h), s);
        inst.add(m, h);
        k++;
      }
    }
    if (frontBand) {
      const r0 = Math.max(0, frontBand.rows - 3);
      for (let r = r0; r < frontBand.rows; r++) {
        for (let i = 0; i < frontBand.seats_per_row; i++) {
          if (!seatExists(frontBand, r, i)) continue;
          if ((r * 29 + i * 13) % 5 === 0) continue;
          const p = seatPosition(stand, frontBand, r, i);
          const h = ((r * 6007 + i * 92821) ^ (r * 29 + i * 13)) >>> 0;
          m.compose(toThree(p.x, p.y, p.z), vary(h), s);
          inst.add(m, h);
          k++;
        }
      }
    }
    inst.finish();
    this.spectators = inst;
    this.scene.add(inst.group);
  }

  private onTap(e: PointerEvent): void {
    if (!this.down || this.mode !== "overview") return;
    const moved = Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y);
    if (moved > 7 || performance.now() - this.down.t > 600) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const hits = rc.intersectObjects(this.stands.map((s) => s.body), false);
    if (!hits.length) return;
    const sm = this.stands.find((s) => s.body === hits[0].object)!;
    const [x, y, z] = fromThree(hits[0].point);
    const pick = pickSeatAt(sm.stand, x, y, z);
    if (pick) this.select(sm.stand, pick.sec, pick.row, pick.seat, false);
  }

  focusStand(st: Grandstand): void {
    this.opts.followCar = false;
    this.lastFollowTarget = null;
    const sm = this.stands.find((s) => s.stand === st);
    if (!sm) return;
    const face = st.facing_azimuth_deg * (Math.PI / 180);
    const dist = Math.max(140, sm.radius * 2.6);
    const off = toThree(Math.sin(face) * dist, Math.cos(face) * dist, dist * 0.55);
    const target = sm.center.clone();
    if (window.innerWidth <= 760) target.addScaledVector(toThree(Math.sin(face), Math.cos(face), 0), dist * 0.45);
    else target.addScaledVector(new THREE.Vector3().crossVectors(off, new THREE.Vector3(0, 1, 0)).normalize(), dist * 0.3);
    this.animateOverview(target.clone().add(off), target);
  }

  goHome(): void {
    this.opts.followCar = false;
    this.lastFollowTarget = null;
    this.animateOverview(this.home.pos.clone(), this.home.target.clone());
  }

  /** 供主办方大屏规划视图平滑飞往任意俯瞰或实座观屏视角 */
  flyOverview(pos: THREE.Vector3, target: THREE.Vector3, fov = OVERVIEW_FOV): void {
    if (this.compare) this.setCompare(false);
    if (this.mode === "fpv") {
      this.fpv.enabled = false;
      this.setFPVLook(false);
    }
    this.opts.followCar = false;
    this.lastFollowTarget = null;
    this.animateOverview(pos, target, fov);
  }

  private animateOverview(pos: THREE.Vector3, target: THREE.Vector3, fov = OVERVIEW_FOV): void {
    const m = new THREE.Matrix4().lookAt(pos, target, new THREE.Vector3(0, 1, 0));
    this.controls.enabled = false;
    this.mode = "flying";
    this.flight = {
      from: { pos: this.camera.position.clone(), quat: this.camera.quaternion.clone(), fov: this.camera.fov },
      to: { pos, quat: new THREE.Quaternion().setFromRotationMatrix(m), fov },
      arc: 0, t0: performance.now(), dur: 1100,
      done: () => { this.mode = "overview"; this.controls.target.copy(target); this.controls.enabled = true; this.controls.update(); this.emit(); },
    };
    this.emit();
  }

  enterFPV(animate = true): void {
    if (!this.sel) return;
    this.pan = null;
    this.opts.followCar = false;
    this.lastFollowTarget = null;
    const { stand, sec, row, seat } = this.sel;
    const p = seatPosition(stand, sec, row, seat);
    const eye = toThree(...p.eye);
    const f = sectionFrame(stand, sec);
    const fx = -f.back[0], fy = -f.back[1];
    const az = Math.atan2(fx, fy);
    const i = this.nearestTrackIndexInFront(p.x, p.y, fx, fy);
    const tp = this.ds.track.centerline[i];
    // 50mm 标准人眼平视略微下倾，使近处赛道与对面一体式巨幕同时自然落入画面黄金区
    const pitch = Math.max(-0.14, Math.atan2(tp[2] - p.eye[2], Math.hypot(tp[0] - p.x, tp[1] - p.y)) * 0.34);
    const keepLook = this.mode === "fpv";
    if (!keepLook) {
      this.fpv.az = az; this.fpv.pitch = pitch; this.fpv.fov = this.fpv.defaultFov();
    }
    this.fpv.eye = p.eye;
    if (this.mode === "overview") this.savedView = { pos: this.camera.position.clone(), target: this.controls.target.clone() };
    this.controls.enabled = false;
    this.marker.visible = false;
    this.setFPVLook(true);
    if (!animate || keepLook) {
      this.flight = null;
      this.flyingToFPV = false;
      this.mode = "fpv"; this.fpv.enabled = true; this.fpv.apply(); this.emit();
      return;
    }
    this.mode = "flying";
    this.flyingToFPV = true;
    this.sound.playFlight(true);
    this.flight = {
      from: { pos: this.camera.position.clone(), quat: this.camera.quaternion.clone(), fov: this.camera.fov },
      to: { pos: eye, quat: this.fpv.quaternionFor(eye, this.fpv.az, this.fpv.pitch), fov: this.fpv.fov },
      arc: Math.min(75, this.camera.position.distanceTo(eye) * 0.08), t0: performance.now(), dur: 1350,
      done: () => { this.mode = "fpv"; this.flyingToFPV = false; this.pan = null; this.fpv.enabled = true; this.fpv.apply(); this.emit(); },
    };
    this.emit();
  }

  /** P1-1：一键进入实拍对照座位与校准朝向（默认 1.0× / 50mm 焦段）。 */
  enterPhotoCalibration(calib: ResolvedCalibration): void {
    this.sound.playSelect();
    this.opts.trackCar = false;
    if (this.compare) this.setCompare(false);
    this.activeCalib = calib;
    if (calib.timeOfDay !== undefined) this.setOption("timeOfDay", calib.timeOfDay);
    this.select(calib.stand, calib.sec, calib.row, calib.seat, false);
    this.enterFPV(false);
    this.fpv.az = (calib.azDeg * Math.PI) / 180;
    this.fpv.pitch = (calib.pitchDeg * Math.PI) / 180;
    this.fpv.fov = calib.fovDeg ?? this.fpv.defaultFov();
    this.fpv.apply();
    this.emit();
  }

  clearPhotoCalibration(): void {
    this.activeCalib = null;
    this.emit();
  }

  exitFPV(): void {
    if (this.mode !== "fpv") return;
    if (this.compare) this.setCompare(false);
    this.pan = null;
    this.sound.playFlight(false);
    this.activeCalib = null;
    this.fpv.enabled = false;
    this.setFPVLook(false);
    this.marker.visible = !!this.sel;
    const v = this.savedView ?? this.home;
    this.animateOverview(v.pos.clone(), v.target.clone());
  }

  /** 地图总览 / 其他视角下切换标签位置与看台底板 */
  private setMapLabels(on: boolean): void {
    if (this.standMarks) this.standMarks.visible = on;
    for (const c of this.standCallouts) {
      c.obj.position.copy(on ? c.pTipMap : c.pTipFpv);
      c.pTipWorld.copy(on ? c.pTipMap : c.pTipFpv);
      c.padPt.copy(on ? c.padMap : c.padFpv);
      c.leader.visible = !on && this.mode !== "fpv";
    }
  }
  private setFPVLook(on: boolean): void {
    (this.scene.fog as THREE.Fog).near = on ? 1500 : 4000;
    (this.scene.fog as THREE.Fog).far = on ? 9000 : 16000;
    for (const o of this.standLabels) o.visible = !on;
    for (const c of this.standCallouts) c.leader.visible = !on;
    for (const s of this.stands) if (s.roof) {
      const mat = s.roof.material as THREE.MeshStandardMaterial;
      mat.opacity = on ? 0.96 : 0.86;
      mat.transparent = true;
      mat.depthWrite = on;
      mat.side = THREE.DoubleSide;
      mat.needsUpdate = true;
    }
    if (on && !this.opts.heatmap) {
      for (const s of this.stands) s.setSectionFocus(null, false);
    } else if (!on) {
      this.applyStandFocus();
    }
    this.camera.near = on ? 0.45 : 6;
    this.camera.far = on ? 12000 : 28000;
    this.camera.updateProjectionMatrix();
  }

  private frame(): void {
    const dt = Math.min(0.1, this.clock.getDelta());
    const now = performance.now();
    if (this.flight && !stepFlight(this.flight, this.camera, now)) this.flight = null;
    this.sky.position.copy(this.camera.position);
    {
      const d = this.sunLight.userData.dir as THREE.Vector3 | undefined;
      if (d) {
        const fp = this.mode !== "overview";
        let c = this.controls.target;
        if (fp) {
          // 座席视角：阴影范围放到视线前方，眼前的座席和对面的赛道、看台都落在阴影贴图内；
          // 中心按 40 m 网格取整，转头时阴影边缘不会跟着游动
          this.camera.getWorldDirection(this.shadowC);
          this.shadowC.y = 0;
          if (this.shadowC.lengthSq() > 1e-6) this.shadowC.normalize();
          this.shadowC.multiplyScalar(120).add(this.camera.position);
          this.shadowC.x = Math.round(this.shadowC.x / 40) * 40;
          this.shadowC.z = Math.round(this.shadowC.z / 40) * 40;
          c = this.shadowC;
        }
        // 阴影贴图只覆盖镜头附近：近景每个纹素约 8–12 cm，拉远后再逐步放大覆盖范围
        const half = fp ? 240 : Math.min(1400, Math.max(170, this.camera.position.distanceTo(this.controls.target) * 0.8));
        const sc = this.sunLight.shadow.camera;
        if (Math.abs(sc.right - half) > 5) {
          sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.updateProjectionMatrix();
          this.sunLight.shadow.normalBias = Math.max(0.1, ((2 * half) / 4096) * 1.6);
        }
        this.sunLight.target.position.copy(c);
        this.sunLight.position.copy(c).addScaledVector(d, 2000);
      }
    }
    if (this.pan && this.mode === "fpv") {
      const u = Math.min(1, (now - this.pan.t0) / this.pan.dur);
      if (this.fpv.lastManualDragMs > this.pan.t0 || u >= 1) {
        if (u >= 1) { this.fpv.az = this.pan.to; this.fpv.apply(); }
        this.pan = null;
      } else {
        const e2 = 1 - Math.pow(1 - u, 3);
        this.fpv.az = this.pan.from + (this.pan.to - this.pan.from) * e2;
        this.fpv.apply();
      }
    }
    if (this.mode === "overview") {
      this.controls.update();
      if (this.panBox) {
        // 观察目标点永远被限制在展示范围的包围盒内；缩得越远（接近首页视角），允许偏离首页中心越少，所以总览里拖不出范围
        const t = this.controls.target;
        const d = this.camera.position.distanceTo(t);
        const k = Math.min(1, Math.max(0, (this.controls.maxDistance - d) / (this.controls.maxDistance * 0.45)));
        const h = this.homeTarget, b = this.panBox;
        const lo = (a: "x" | "z", c: number) => h[a] + (c - h[a]) * k;
        const nx = Math.min(lo("x", b.maxX), Math.max(lo("x", b.minX), t.x));
        const nz = Math.min(lo("z", b.maxZ), Math.max(lo("z", b.minZ), t.z));
        if (nx !== t.x || nz !== t.z) {
          const dx = nx - t.x, dz = nz - t.z;
          t.x = nx; t.z = nz;
          this.camera.position.x += dx; this.camera.position.z += dz;
        }
      }
      const dist = this.camera.position.distanceTo(this.controls.target);
      const wantNear = Math.max(0.25, Math.min(32, dist * 0.016));
      if (Math.abs(wantNear - this.camera.near) / this.camera.near > 0.08) {
        this.camera.near = wantNear;
        this.camera.far = Math.max(16000, dist * 12);
        this.camera.updateProjectionMatrix();
      }
    }
    for (const s of this.stands) {
      const d = this.camera.position.distanceTo(s.center);
      s.seats.visible = this.mode !== "overview" ? d < 900 : d < 420;
    }
    if (this.marker.visible) {
      const d = this.camera.position.distanceTo(this.marker.position);
      const k = Math.max(0.4, Math.min(8, d / 300));
      this.marker.getObjectByName("cone")!.scale.setScalar(k);
      this.marker.getObjectByName("cone")!.position.y = 40 + 4 * k;
    }
    const inFpv = this.mode === "fpv" || this.flyingToFPV;
    this.cornerLabels.forEach((o, idx) => {
      o.visible = !inFpv || !this.vis || this.vis.state[this.cornerTrackIdx[idx]] > 0;
      o.element.style.opacity = inFpv ? "0.88" : "1";
    });
    if (!inFpv) {
      const vRoot = new THREE.Vector3();
      const vTip = new THREE.Vector3();
      for (const c of this.standCallouts) {
        const active = this.sel?.stand === c.stand;
        c.btn.classList.toggle("active", active);
        const d = this.camera.position.distanceTo(c.center);
        const nearFade = d < Math.max(140, c.radius * 1.8) ? "0.75" : "1";
        c.btn.style.opacity = nearFade;
        // 按当前相机屏幕投影方向动态更新标签向引线外侧延伸，旋转 360° 均不反压看台
        vRoot.copy(c.pRootWorld).project(this.camera);
        vTip.copy(c.pTipWorld).project(this.camera);
        const sx = vTip.x - vRoot.x;
        const sy = vTip.y - vRoot.y;
        const side = Math.abs(sx) > Math.abs(sy) * 1.15 ? (sx >= 0 ? "right" : "left") : (sy >= 0 ? "up" : "down");
        if (c.wrap.dataset.side !== side) c.wrap.dataset.side = side;
      }
    }

    let audioCarCount = 0;
    if (this.carPack && this.player && this.opts.replay) {
      this.carT += dt * this.opts.speedScale;
      let chosenHud: App["carState"] = null;
      let bestDist = Infinity;
      let bestTargetCarPos: THREE.Vector3 | null = null;
      const screenDots: ScreenCarDot[] = [];

      for (let cIdx = 0; cIdx < this.carPack.cars.length; cIdx++) {
        const lv = this.liveries[cIdx];
        const carObj = this.carPack.cars[cIdx];
        // 横向编队错位已直接在样条内融合赛车线并严格夹紧在跑道左右白线之内
        const st = this.player.at(this.carT + lv.offsetS, lv.latM);
        const ti = cIdx === 0 ? this.nearestTrackIndexFast(st.x, st.y) : this.nearestTrackIndexHint(st.x, st.y, cIdx);
        const surfY = this.interpTrackSurfaceY(st.s);
        // 近景保持 1:1 真实 5.65m 尺寸，看台与高空俯瞰按视距平滑补偿广角透视缩小，兼顾真实比例与清晰辨识
        const rawDist = this.camera.position.distanceTo(this.track.frames[ti].p);
        // 摩托仅约 2 m 长，远景补偿系数略高（最大 2.6×）以保证看台视角仍可辨识车手压弯姿态
        const farK = this.vehicle === "moto" ? 1.3 : 1.0;
        const visScale = this.opts.followCar || rawDist < 28 ? 1.0
          : rawDist < 260 ? 1.0 + ((rawDist - 28) / 232) * 0.28 * farK
          : Math.min(2.0 * farK, 1.0 + 0.28 * farK + ((rawDist - 260) / 1400) * 0.72 * farK);
        placeCar(carObj, st, surfY, 0, visScale);
        const pin = carObj.getObjectByName("pin");
        if (pin) {
          const d = this.camera.position.distanceTo(carObj.position);
          // 第一人称与分屏对比模式下彻底隐藏游戏风倒三角，仅在高空远距总览时保留定位标
          pin.visible = this.mode === "overview" && d > 280 && !this.opts.followCar;
          const k = Math.max(0.22, (d / 180) * (this.camera.fov / 45)) * (this.mode === "fpv" ? 0.48 : 0.9);
          pin.scale.setScalar(k / visScale);
          pin.position.y = (2.2 + 2.8 * k) / visScale;
        }
        const visState = this.vis ? this.vis.state[ti] : -1;
        screenDots.push({
          x: st.x, y: st.y, s: st.s, heading: st.heading, speed: st.speed, gear: st.gear, brake: st.brake,
          visible: visState > 0,
          colorHex: lv.body === 0x192338 ? lv.accent : lv.body,
          tireHex: lv.tireRing,
          code: lv.name,
        });
        const camD = this.camera.position.distanceTo(carObj.position);
        const prefer = (visState > 0 ? 0 : 10000) + camD;
        if (prefer < bestDist) {
          bestDist = prefer;
          chosenHud = { speed: st.speed, brake: st.brake, gear: st.gear, visible: visState, carName: lv.name };
          if (visState > 0 || !this.vis) bestTargetCarPos = carObj.position.clone();
        }
        if (cIdx < this.audioCars.length) {
          const ac = this.audioCars[cIdx];
          ac.x = carObj.position.x;
          ac.y = carObj.position.y;
          ac.z = carObj.position.z;
          ac.speedKmh = st.speed;
          ac.gear = st.gear;
          ac.brake = st.brake > 0.5;
          ac.visState = visState;
          audioCarCount = cIdx + 1;
        }
      }

      // 总览“近看赛车”模式：保持用户环绕偏移角，实时跟随领航车移动
      if (this.opts.followCar && this.mode === "overview") {
        const targetNow = this.carPack.leadCar.position.clone().add(new THREE.Vector3(0, this.vehicle === "moto" ? 0.75 : 0.55, 0));
        if (this.lastFollowTarget) {
          const delta = targetNow.clone().sub(this.lastFollowTarget);
          this.camera.position.add(delta);
          this.controls.target.copy(targetNow);
        }
        this.lastFollowTarget = targetNow;
      }

      // 座位第一人称“自动转头追车”：模拟真实观众脖子与视线平滑追踪视野内最近来车
      if (this.opts.trackCar && this.mode === "fpv" && bestTargetCarPos && now - this.fpv.lastManualDragMs > 1800) {
        const [cx, cy, cz] = fromThree(bestTargetCarPos);
        const dx = cx - this.fpv.eye[0], dy = cy - this.fpv.eye[1], dz = cz + 0.5 - this.fpv.eye[2];
        const wantAz = Math.atan2(dx, dy);
        const wantPitch = Math.atan2(dz, Math.hypot(dx, dy));
        let dAz = wantAz - this.fpv.az;
        while (dAz > Math.PI) dAz -= Math.PI * 2;
        while (dAz < -Math.PI) dAz += Math.PI * 2;
        const alpha = 1 - Math.exp(-dt * 6.5);
        this.fpv.az += dAz * alpha;
        this.fpv.pitch += (wantPitch - this.fpv.pitch) * alpha;
        this.fpv.apply();
      }

      this.carState = chosenHud;
      // 计算领航车距离进入当前座位可见赛道段还需多少秒（按真实圈速时间预估）
      let etaSec: number | null = null;
      if (this.vis && !screenDots.some((d) => d.visible)) {
        for (let probe = 1; probe <= 45; probe++) {
          const fst = this.player.at(this.carT + probe * 2);
          const fti = this.nearestTrackIndexHint(fst.x, fst.y, 7);
          if (this.vis.state[fti] > 0) {
            etaSec = probe * 2;
            break;
          }
        }
      }
      this.liveScreen.update(now, screenDots, this.vis ? this.vis.state : null, etaSec);
      this.hudListeners.forEach((f) => f());
    }
    // 驱动动态海面波光与夜赛 W 酒店双曲穹壳实时霓虹流动
    const tSec = now * 0.001;
    WATER_UNIFORMS.uTime.value = tSec;
    SKY_UNIFORMS.uTime.value = tSec;
    // 驱动夜赛天空动态体积探照光柱缓慢交叉摇曳
    const searchlights = this.scene.getObjectByName("skySearchlights");
    if (searchlights && searchlights.visible) {
      for (const ch of searchlights.children) {
        const ph = (ch.userData.phase as number | undefined) ?? 0;
        const tb = (ch.userData.tiltBase as number | undefined) ?? 0.2;
        ch.rotation.x = Math.sin(tSec * 0.38 + ph) * tb;
        ch.rotation.z = Math.cos(tSec * 0.29 + ph * 1.3) * tb;
      }
    }
    // 驱动亚斯海湾巡航豪华游艇缓缓滑行与 V 形尾波
    const cruisers = this.scene.getObjectByName("cruisingYachts");
    if (cruisers) {
      for (const boat of cruisers.children) {
        const ob = boat.userData.orbit as { cx: number; cy: number; rx: number; ry: number; speed: number; phase: number; wz: number } | undefined;
        if (!ob) continue;
        const ang = ob.phase + tSec * ob.speed;
        const ex = ob.cx + Math.cos(ang) * ob.rx;
        const ey = ob.cy + Math.sin(ang) * ob.ry;
        const vx = -Math.sin(ang) * ob.rx * ob.speed;
        const vy = Math.cos(ang) * ob.ry * ob.speed;
        boat.position.copy(toThree(ex, ey, ob.wz));
        boat.rotation.y = Math.atan2(vy, vx);
      }
    }
    if (this.opts.timeOfDay > 0.35) {
      const wLed = this.scene.getObjectByName("wLed") as THREE.LineSegments | undefined;
      const wGlass = this.scene.getObjectByName("wGlass") as THREE.Mesh | undefined;
      if (wLed || wGlass) {
        const phase = (now * 0.00018) % 1;
        // 冰晶青(0.53) -> 电光紫(0.73) -> 霓虹品红(0.91) 平滑循环
        const hue = 0.52 + 0.40 * (0.5 - 0.5 * Math.cos(phase * Math.PI * 2));
        const dynCol = new THREE.Color().setHSL(hue, 0.92, 0.56);
        const nk = Math.min(1, (this.opts.timeOfDay - 0.35) / 0.25);
        if (wLed) (wLed.material as THREE.LineBasicMaterial).color.copy(dynCol);
        if (wGlass) {
          const gm = wGlass.material as THREE.MeshStandardMaterial;
          gm.emissive.copy(dynCol);
          gm.emissiveIntensity = nk * 0.78;
        }
      }
    }
    // 天空球/天空盒随相机平移：半径小于相机远裁剪面，任何机位都不会被裁出直角缺口
    {
      const fog = this.scene.fog as THREE.Fog;
      const mapOn = !!this.mapStyle && this.mode !== "fpv" && !this.flyingToFPV;
      this.mapStyle?.set(mapOn);
      if (this.tileWasOn !== mapOn) {
        this.tileWasOn = mapOn;
        this.setMapLabels(mapOn);
        for (const st of this.stands) if (st.roof) st.roof.visible = mapOn ? false : this.opts.roof;
        if (!mapOn) { this.updateSky(this.opts.timeOfDay || 0.06); const st = this.atmos?.timeState; if (st) this.scene.background = new THREE.Color(st.bg); }
      }
      if (fog.near !== this.fogSet.near || fog.far !== this.fogSet.far) { this.fogBase.near = fog.near; this.fogBase.far = fog.far; }
      if (mapOn) {
        // 地图：不要天���、不要大气雾，背景色与远景陆地一致，地图铺满屏幕
        this.sky.visible = false; this.skyMesh.visible = false;
        const st = this.atmos?.timeState;
        this.scene.background = mapBackground(st?.t ?? 0.06, this.scene.background instanceof THREE.Color ? this.scene.background : new THREE.Color());
        fog.near = 1e6; fog.far = 2e6;
      } else {
        fog.near = this.fogBase.near; fog.far = this.fogBase.far;
      }
      this.fogSet.near = fog.near; this.fogSet.far = fog.far;
    }
    this.skyMesh.position.copy(this.camera.position);
    this.sky.position.copy(this.camera.position);
    ((this.sky.material as THREE.ShaderMaterial).uniforms.uHazeCol.value as THREE.Color).copy((this.scene.fog as THREE.Fog).color);
    this.camera.updateMatrixWorld();
    this.camRightTmp.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    this.sound.updateSpatial(dt, {
      active: !!(this.carPack && this.player && this.opts.replay && audioCarCount > 0),
      mode: this.mode,
      followCar: this.opts.followCar,
      speedScale: this.opts.speedScale,
      camPos: this.camera.position,
      camRight: this.camRightTmp,
      cars: this.audioCars,
      carCount: audioCarCount,
    });
    if (this.compare && this.pinned && this.mode === "fpv") {
      this.renderCompare();
    } else {
      // 按日照 -> 黄金日落 -> 璀璨夜赛动态平滑调校电影级 Bloom 强度与阈值
      const td = this.opts.timeOfDay;
      const sunsetW = Math.max(0, 1 - Math.abs(td - 0.35) / 0.22);
      const nightW = Math.max(0, Math.min(1, (td - 0.34) / 0.28));
      this.bloomPass.strength = 0.06 + sunsetW * 0.16 + nightW * 0.38;
      this.bloomPass.threshold = 0.94 - sunsetW * 0.10 - nightW * 0.22;
      this.composer.render();
      this.labels.render(this.scene, this.camera);
    }
  }

  private lastIdx = 0;
  private packHints = new Int32Array(8);

  /** 按连续里程 s 线性插值主赛道路面高度，消除上下坡 5m 采样点间的阶梯跳动。 */
  private interpTrackSurfaceY(sIn: number): number {
    const tr = this.ds.track;
    const L = tr.length_m;
    const sArr = tr.s_m;
    const n = sArr.length;
    const s = ((sIn % L) + L) % L;
    let lo = 0, hi = n - 1;
    if (s >= sArr[n - 1]) {
      const u = Math.min(1, Math.max(0, (s - sArr[n - 1]) / Math.max(1e-6, L - sArr[n - 1])));
      return this.track.frames[n - 1].p.y * (1 - u) + this.track.frames[0].p.y * u;
    }
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (sArr[m] <= s) lo = m;
      else hi = m;
    }
    const u = Math.min(1, Math.max(0, (s - sArr[lo]) / Math.max(1e-6, sArr[hi] - sArr[lo])));
    return this.track.frames[lo].p.y * (1 - u) + this.track.frames[hi].p.y * u;
  }

  private nearestTrackIndexFast(x: number, y: number): number {
    const cl = this.ds.track.centerline;
    let best = this.lastIdx, bd = Infinity;
    for (let w = -30; w <= 60; w++) {
      const i = (this.lastIdx + w + cl.length) % cl.length;
      const d = (cl[i][0] - x) ** 2 + (cl[i][1] - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (bd > 2500) best = this.nearestTrackIndex(x, y);
    this.lastIdx = best;
    return best;
  }

  private nearestTrackIndexHint(x: number, y: number, slot: number): number {
    const cl = this.ds.track.centerline;
    const h0 = this.packHints[slot];
    let best = h0, bd = Infinity;
    for (let w = -30; w <= 60; w++) {
      const i = (h0 + w + cl.length) % cl.length;
      const d = (cl[i][0] - x) ** 2 + (cl[i][1] - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (bd > 2500) best = this.nearestTrackIndex(x, y);
    this.packHints[slot] = best;
    return best;
  }

  seatSetback(): number { return this.sel ? rowSetback(this.sel.sec, this.sel.row) : 0; }
}
