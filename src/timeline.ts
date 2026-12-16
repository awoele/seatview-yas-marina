/**
 * E3: 日落到夜赛灯光的连续时间滑块
 * timeOfDay: 0 → 16:00（下午日照），1 → 20:00（全夜赛）
 * 关键节点：0.0=16:00, 0.25=17:00发车, 0.375=17:30日落, 0.625=18:30全暗, 1.0=20:00
 */
import * as THREE from "three";
import { toThree } from "./data";
import { NIGHT_LIGHT_UNIFORMS, SKY_UNIFORMS, WATER_UNIFORMS } from "./scene/realism";

export interface TimelineState {
  t: number;
  label: string;
  sunAlt: number;
  sunAz: number;
  skyTop: number;
  skyMid: number;
  skyHor: number;
  bg: number;
  fog: number;
  hemiColor: number;
  hemiGround: number;
  hemiInt: number;
  sunColor: number;
  sunInt: number;
  hotelLed: number;
  water: number;
  road: number;
  haloVisible: boolean;
  buildingEmissive: number;
  landmarkEmissive: number;
  yachtEmissive: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpColor(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 0xff, ag = (a >> 8) & 0xff, ab = a & 0xff;
  const br = (b >> 16) & 0xff, bg = (b >> 8) & 0xff, bb = b & 0xff;
  const r = Math.round(lerp(ar, br, t));
  const g = Math.round(lerp(ag, bg, t));
  const bv = Math.round(lerp(ab, bb, t));
  return (r << 16) | (g << 8) | bv;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function timeLabel(t: number): string {
  const hour = 16 + t * 4;
  const h = Math.floor(hour);
  const m = Math.round((hour - h) * 60);
  const pad = m < 10 ? "0" : "";
  if (t <= 0.01) return "16:00 下午日照";
  if (Math.abs(t - 0.25) < 0.02) return "17:00 发车";
  if (Math.abs(t - 0.375) < 0.02) return "17:30 日落";
  if (Math.abs(t - 0.5) < 0.02) return "18:00 暮光";
  if (Math.abs(t - 0.625) < 0.02) return "18:30 全夜赛";
  return `${h}:${pad}${m}`;
}

export function computeTimeline(t: number): TimelineState {
  const sunAlt = lerp(30, -15, smoothstep(0, 0.625, t));
  const sunAz = lerp(230, 255, t);

  const dayToGolden = smoothstep(0, 0.28, t);
  const nightness = smoothstep(0.32, 0.66, t);

  // 电影级阿布扎比三段天空：碧空晴日 -> 熔金紫粉日落 -> 深邃宝蓝夜赛
  const skyTop = lerpColor(lerpColor(0x3a78c2, 0x2d4e8a, dayToGolden), 0x060b18, nightness);
  const skyMid = lerpColor(lerpColor(0x90bce4, 0xd9875c, dayToGolden), 0x101d38, nightness);
  const skyHor = lerpColor(lerpColor(0xe2eaee, 0xf7a257, dayToGolden), 0x232548, nightness);
  const bg = lerpColor(lerpColor(0xd9e1e8, 0xd9b392, dayToGolden), 0x091120, nightness);
  const fog = lerpColor(lerpColor(0xdfe8ee, 0xe8b484, dayToGolden), 0x0f1a30, nightness);

  const hemiColor = lerpColor(lerpColor(0xdceafa, 0xffdcb3, dayToGolden), 0x5c7ec2, nightness);
  const hemiGround = lerpColor(0xb8ab94, 0x0b101d, nightness);
  const hemiInt = lerp(lerp(0.72, 0.95, dayToGolden), 0.40, nightness);

  const sunColor = lerpColor(lerpColor(0xfff5e4, 0xffa654, dayToGolden), 0xffe4c2, nightness);
  const sunInt = lerp(lerp(3.7, 4.0, dayToGolden), 0.24, nightness);

  // W 酒店标志性高亮流动霓虹（冰晶青 -> 电光紫 -> 霓虹品红）
  const ledIntensity = smoothstep(0.32, 0.52, t);
  const stops = [0x00e5ff, 0x7c4dff, 0xff2e93, 0x00d4ff];
  const u = (t * 2.4) % (stops.length - 1);
  const i0 = Math.floor(u);
  const baseLed = lerpColor(stops[i0], stops[i0 + 1], u - i0);
  const hotelLed = ledIntensity < 0.02 ? 0x000000 : lerpColor(0x14334a, baseLed, ledIntensity);

  const water = lerpColor(0x16748f, 0x0d2238, nightness);
  const road = lerpColor(lerpColor(0x676b70, 0x5f5954, dayToGolden), 0x262c36, nightness);

  const haloVisible = t > 0.38;
  const buildingEmissive = nightness > 0.45 ? lerpColor(0x000000, 0x101828, (nightness - 0.45) / 0.55) : 0;
  const landmarkEmissive = nightness > 0.3 ? lerpColor(0x000000, 0x144f6e, (nightness - 0.3) / 0.7) : 0;
  const yachtEmissive = nightness > 0.38 ? lerpColor(0x000000, 0x3b352c, (nightness - 0.38) / 0.62) : 0;

  return {
    t, label: timeLabel(t),
    sunAlt, sunAz,
    skyTop, skyMid, skyHor, bg, fog,
    hemiColor, hemiGround, hemiInt,
    sunColor, sunInt,
    hotelLed, water, road,
    haloVisible, buildingEmissive, landmarkEmissive, yachtEmissive,
  };
}

export function applyTimeline(
  state: TimelineState,
  scene: THREE.Scene,
  skyMesh: THREE.Mesh,
  hemiLight: THREE.HemisphereLight,
  sunLight: THREE.DirectionalLight,
  fog: THREE.Fog,
): void {
  const cTop = new THREE.Color(state.skyTop);
  const cMid = new THREE.Color(state.skyMid);
  const cHor = new THREE.Color(state.skyHor);
  void skyMesh;
  const nightK = smoothstep(0.32, 0.62, state.t);
  const sunsetK = smoothstep(0.14, 0.34, state.t) * (1 - smoothstep(0.42, 0.62, state.t));
  SKY_UNIFORMS.uTop.value.copy(cTop);
  SKY_UNIFORMS.uMid.value.copy(cMid);
  SKY_UNIFORMS.uHor.value.copy(cHor);
  SKY_UNIFORMS.uSunCol.value.setHex(state.sunColor);
  SKY_UNIFORMS.uSunset.value = sunsetK;
  SKY_UNIFORMS.uNight.value = nightK;

  scene.background = new THREE.Color(state.bg);
  fog.color.setHex(state.fog);
  // 全时段柔和径向大气透视雾：让岛屿与无垠波斯湾自然扩散融入海天一色
  fog.near = lerp(2600, 1050, nightK);
  fog.far = lerp(12500, 4400, nightK);

  hemiLight.color.setHex(state.hemiColor);
  hemiLight.groundColor.setHex(state.hemiGround);
  hemiLight.intensity = state.hemiInt;

  sunLight.color.setHex(state.sunColor);
  sunLight.intensity = state.sunInt;
  if (state.sunAlt > 0) {
    const az = (state.sunAz * Math.PI) / 180;
    const alt = (state.sunAlt * Math.PI) / 180;
    const sv = [Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt)];
    sunLight.userData.dir = toThree(sv[0], sv[1], Math.max(0.05, sv[2])).normalize();
  } else {
    sunLight.userData.dir = new THREE.Vector3(0.2, 0.95, 0.25).normalize();
  }

  // 同步驱动动态海面着色器 Uniform
  WATER_UNIFORMS.uNight.value = nightK;
  NIGHT_LIGHT_UNIFORMS.uNight.value = nightK;
  WATER_UNIFORMS.uSunColor.value.setHex(state.sunColor);
  WATER_UNIFORMS.uSkyColor.value.setHex(state.skyHor).lerp(cMid, 0.45);
  if (sunLight.userData.dir instanceof THREE.Vector3) {
    WATER_UNIFORMS.uSunDir.value.copy(sunLight.userData.dir);
    SKY_UNIFORMS.uSunDir.value.copy(sunLight.userData.dir);
  }

  const waterMesh = scene.getObjectByName("water") as THREE.Mesh | undefined;
  const roadMesh = scene.getObjectByName("roads") as THREE.Mesh | undefined;
  const landmarkMesh = scene.getObjectByName("landmarks") as THREE.Mesh | undefined;
  const buildingMesh = scene.getObjectByName("buildings") as THREE.Mesh | undefined;
  const farGround = scene.getObjectByName("farGround") as THREE.Mesh | undefined;
  const farSkirt = scene.getObjectByName("farSkirt") as THREE.Mesh | undefined;
  const marinaYachts = scene.getObjectByName("marinaYachts") as THREE.Mesh | undefined;

  if (waterMesh) (waterMesh.material as THREE.MeshStandardMaterial).color.setHex(state.water);
  const waterExt = scene.getObjectByName("waterExtend") as THREE.Mesh | undefined;
  if (waterExt) (waterExt.material as THREE.MeshStandardMaterial).color.setHex(state.water);
  if (roadMesh) (roadMesh.material as THREE.MeshStandardMaterial).color.setHex(state.road);
  if (landmarkMesh) (landmarkMesh.material as THREE.MeshStandardMaterial).emissive.setHex(state.landmarkEmissive);
  if (buildingMesh) (buildingMesh.material as THREE.MeshStandardMaterial).emissive.setHex(state.buildingEmissive);
  const namedMesh = scene.getObjectByName("buildingsNamed") as THREE.Mesh | undefined;
  if (namedMesh) (namedMesh.material as THREE.MeshStandardMaterial).emissive.setHex(state.buildingEmissive);
  const farCol = lerpColor(0xcbb791, 0x111a2c, nightK);
  if (farGround) (farGround.material as THREE.MeshStandardMaterial).color.setHex(farCol);
  if (farSkirt) (farSkirt.material as THREE.MeshStandardMaterial).color.setHex(farCol);
  if (marinaYachts) (marinaYachts.material as THREE.MeshStandardMaterial).emissive.setHex(state.yachtEmissive);

  // 更新全部建筑幕墙夜间亮窗强度
  const standEm = lerpColor(0x000000, 0x202b3a, nightK);
  scene.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (m.isMesh && m.material) {
      const mat = m.material as THREE.Material;
      const u = mat.userData?.facade as { value: number } | undefined;
      if (u) u.value = nightK;
    }
    if (obj.name === "standNightLight") obj.visible = state.t > 0.36;
    if (obj.name === "standCanopySteel") {
      // 夜间檐下投光灯把白色钢结构照亮，避免变成纯黑剪影
      const cm = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
      cm.emissive.setHex(lerpColor(0x000000, 0x7f93a6, nightK));
    }
    if (obj.name === "standPanelRoof") {
      // 夜间临时看台的布顶被檐下灯具照亮（没有找到这两座看台的夜景实拍，亮度为保守估计）
      const pm = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
      pm.emissive.setHex(lerpColor(0x000000, 0x5a5d60, nightK));
    }
    if (obj.name === "standRearWall") {
      // 夜间给背墙一点环境受光，避免尖拱内一片死黑（没有找到背面夜景实拍，只做保守处理）
      const wm = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
      wm.emissive.setHex(lerpColor(0x000000, 0x352f24, nightK));
    }
    if (obj.name === "standBody") {
      const sm = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial;
      sm.emissive.setHex(standEm);
      sm.emissiveIntensity = 0.85;
    }
  });

  // W 酒店 LED 网格壳 + 玻璃自发光 + 客房暖光
  const wLed = scene.getObjectByName("wLed") as THREE.LineSegments | undefined;
  if (wLed) (wLed.material as THREE.LineBasicMaterial).color.setHex(state.hotelLed || 0xaad4ec);
  const wGlass = scene.getObjectByName("wGlass") as THREE.Mesh | undefined;
  if (wGlass) {
    const gm = wGlass.material as THREE.MeshStandardMaterial;
    gm.emissive.setHex(state.hotelLed || 0x000000);
    gm.emissiveIntensity = nightK * 0.72;
    gm.opacity = lerp(0.52, 0.6, nightK);
  }
  const wRooms = scene.getObjectByName("wHotelRoomLights");
  if (wRooms) wRooms.visible = state.t > 0.34;

  // 法拉利世界中央玻璃漏斗中庭夜间暖光
  const fFunnel = scene.getObjectByName("ferrariFunnel") as THREE.Mesh | undefined;
  if (fFunnel) (fFunnel.material as THREE.MeshStandardMaterial).emissiveIntensity = lerp(0.08, 1.65, nightK);
  const fRoof = scene.getObjectByName("ferrariRoof") as THREE.Mesh | undefined;
  if (fRoof) {
    const frm = fRoof.material as THREE.MeshStandardMaterial;
    frm.emissive.setHex(lerpColor(0x000000, 0x6b100b, nightK));
    frm.emissiveIntensity = 0.78;
  }
  // 维修区大楼屋顶 15 跨白色帆篷夜间珍珠青白洗墙光 + 车库环氧地坪倒影 + VIP 包厢香槟金暖光
  const pitSails = scene.getObjectByName("pitSails") as THREE.Mesh | undefined;
  if (pitSails) {
    const psm = pitSails.material as THREE.MeshStandardMaterial;
    psm.emissive.setHex(lerpColor(0x000000, 0x8cc9e8, nightK));
    psm.emissiveIntensity = 0.65;
  }
  const pitApron = scene.getObjectByName("pitApronGlow");
  if (pitApron) pitApron.visible = state.t > 0.34;
  const pitVip = scene.getObjectByName("pitVipGlow");
  if (pitVip) pitVip.visible = state.t > 0.34;
  // 游艇港湾水下冰蓝氛围灯 + 立体红白路肩夜赛强光反光
  const yachtUnder = scene.getObjectByName("yachtUnderGlow");
  if (yachtUnder) yachtUnder.visible = state.t > 0.36;
  const curbs = scene.getObjectByName("trackCurbs") as THREE.Mesh | undefined;
  if (curbs) {
    const cm = curbs.material as THREE.MeshStandardMaterial;
    cm.emissive.setHex(lerpColor(0x000000, 0x383838, nightK));
    cm.emissiveIntensity = 0.75;
  }

  // 夜赛赛道环光带、泛光灯塔灯头璀璨光晕、游艇码头柱灯光晕
  const halo = scene.getObjectByName("nightHalo");
  if (halo) halo.visible = state.haloVisible;
  const flGlows = scene.getObjectByName("floodlightGlows");
  if (flGlows) flGlows.visible = state.t > 0.35;
  const flBeams = scene.getObjectByName("floodlightBeams");
  if (flBeams) flBeams.visible = state.t > 0.42;
  const dockGlows = scene.getObjectByName("marinaDockGlows");
  if (dockGlows) dockGlows.visible = state.t > 0.35;
  const streetLamps = scene.getObjectByName("roadStreetLights");
  if (streetLamps) streetLamps.visible = state.t > 0.36;
  const searchlights = scene.getObjectByName("skySearchlights");
  if (searchlights) searchlights.visible = state.t > 0.44;
  const paddockGlow = scene.getObjectByName("paddockNightGlow");
  if (paddockGlow) paddockGlow.visible = state.t > 0.35;
  const minorRoad = scene.getObjectByName("minorRoads") as THREE.Mesh | undefined;
  if (minorRoad) (minorRoad.material as THREE.MeshStandardMaterial).color.setHex(lerpColor(0x8b867c, 0x262d38, nightK));

  // 太阳圆盘
  const disc = scene.getObjectByName("sunDisc");
  if (disc) {
    disc.visible = state.sunAlt > 2;
    if (state.sunAlt > 0) {
      const az = (state.sunAz * Math.PI) / 180;
      const alt = (state.sunAlt * Math.PI) / 180;
      disc.position.copy(toThree(
        Math.sin(az) * Math.cos(alt) * 14000,
        Math.cos(az) * Math.cos(alt) * 14000,
        Math.sin(alt) * 14000,
      ));
    }
  }
}
