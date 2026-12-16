import * as THREE from "three";

export interface CarAudioSample {
  x: number;
  y: number;
  z: number;
  speedKmh: number;
  gear: number;
  brake: boolean;
  visState: number; // 1=直接可见, 2=隔网可见, 0=被遮挡, -1=未选座
}

export interface SpatialSceneAudioInput {
  active: boolean;
  mode: "overview" | "flying" | "fpv";
  followCar: boolean;
  speedScale: number;
  camPos: THREE.Vector3;
  camRight: THREE.Vector3;
  cars: readonly CarAudioSample[];
  carCount: number;
}

interface ActiveFlyby {
  carIdx: number;
  pan: StereoPannerNode;
  gain: GainNode;
  endAt: number;
}

const SOUND_STORAGE_KEY = "seatview_sound_v1";
const SPEED_OF_SOUND = 343;
const CAR_PITCH_TINTS = [1.0, 0.965, 1.035, 0.945, 1.02, 0.98];
/** 公路赛摩托 6 挡各挡极速（km/h），用于映射发动机转速 */
const MOTO_GEAR_TOP = [118, 150, 185, 228, 275, 345];
/** 发动机音色（摩托编队中奇数号为直列四缸、偶数号为 90° V4，两者点火间隔不同、谐波结构不同） */
const MOTO_ENGINE_KIND: ("i4" | "v4")[] = ["i4", "v4", "i4", "v4", "i4", "v4"];

/** 排气失真曲线：模拟高转速排气管中的非线性压缩，产生尖锐的高次谐波 */
function exhaustCurve(amount: number): Float32Array {
  const n = 1024;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
  }
  return c;
}

/** 裁掉 MP3 编解码器首尾微秒级静音填充并施加等功率微交叉淡化，确保 loop=true 绝对零接缝咔哒声。 */
function seamlessLoopBuffer(ctx: AudioContext, src: AudioBuffer, trimSec = 0.032, fadeSec = 0.08): AudioBuffer {
  const sr = src.sampleRate;
  const trim = Math.min(Math.floor(trimSec * sr), Math.floor(src.length * 0.08));
  const fade = Math.min(Math.floor(fadeSec * sr), Math.floor((src.length - trim * 2) * 0.2));
  const usable = src.length - trim * 2 - fade;
  if (usable <= sr * 0.5) return src;

  const out = ctx.createBuffer(src.numberOfChannels, usable, sr);
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    const s = src.getChannelData(ch);
    const d = out.getChannelData(ch);
    for (let i = 0; i < usable; i++) {
      d[i] = s[trim + i];
    }
    for (let i = 0; i < fade; i++) {
      const t = i / fade;
      const tailSample = s[trim + usable + i];
      d[i] = tailSample * Math.cos(t * Math.PI * 0.5) + d[i] * Math.sin(t * Math.PI * 0.5);
    }
  }
  return out;
}

/** 构造露天混凝土看台 + 对面维修大楼反射声场脉冲响应（早期离散反射 + 开阔山谷混响尾音）。 */
function createStadiumImpulse(ctx: AudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const dur = 1.25;
  const len = Math.floor(sr * dur);
  const ir = ctx.createBuffer(2, len, sr);
  const L = ir.getChannelData(0);
  const R = ir.getChannelData(1);

  // 早期反射：看台顶棚反射(22ms)、后墙反射(44ms)、对面维修楼回声(86ms & 128ms)
  const taps: [number, number, number][] = [
    [0.022, 0.36, 0.24],
    [0.044, 0.22, 0.34],
    [0.086, 0.19, 0.17],
    [0.128, 0.12, 0.14],
  ];
  for (const [sec, gl, gr] of taps) {
    const idx = Math.floor(sec * sr);
    if (idx < len) {
      L[idx] += gl;
      R[idx] += gr;
    }
  }

  // 露天赛场扩散混响尾音（一阶低通柔化，模拟空气吸收高频后的远方回荡）
  let lpL = 0, lpR = 0;
  for (let i = Math.floor(0.018 * sr); i < len; i++) {
    const t = i / sr;
    const env = Math.exp(-t * 3.6) * 0.16;
    const nL = (Math.random() * 2 - 1) * env;
    const nR = (Math.random() * 2 - 1) * env;
    lpL = lpL * 0.72 + nL * 0.28;
    lpR = lpR * 0.72 + nR * 0.28;
    L[i] += lpL;
    R[i] += lpR;
  }
  return ir;
}

function makeVelvetClickBuffer(ctx: AudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.06);
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  let lp = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    lp = lp * 0.65 + w * 0.35;
    d[i] = lp * Math.exp(-i / (sr * 0.008));
  }
  return buf;
}

interface EngineVoice {
  src: AudioBufferSourceNode | null;
  occl: BiquadFilterNode;
  dryGain: GainNode;
  wetGain: GainNode;
  pan: StereoPannerNode;
  /** 摩托合成排气层（仅 moto 场馆发声） */
  oscA?: OscillatorNode;
  oscB?: OscillatorNode;
  oscC?: OscillatorNode;
  gC?: GainNode;
  band?: BiquadFilterNode;
  synthGain?: GainNode;
}

export class SoundEngine {
  enabled = true;
  samplesReady = false;
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private reverbBus: ConvolverNode | null = null;
  private clickBuf: AudioBuffer | null = null;

  private bufAmbience: AudioBuffer | null = null;
  private bufEngine: AudioBuffer | null = null;
  private bufFlyby: AudioBuffer | null = null;
  private bufDownshift: AudioBuffer | null = null;
  private loadingSamples = false;

  private ambGain: GainNode | null = null;
  private ambFilter: BiquadFilterNode | null = null;
  private voices: EngineVoice[] = [];
  private activeFlybys: ActiveFlyby[] = [];

  private prevDist = new Float32Array(8).fill(-1);
  private prevPos = new Float32Array(24);
  private hasPrevPos = new Uint8Array(8);
  private prevBrake = new Uint8Array(8);
  private lastFlybyAt = new Float64Array(8);
  private lastDownshiftAt = 0;
  private lastLensAt = 0;
  /** 当前场馆车型：car = 开轮赛车采样，moto = 高转速四缸 / V4 摩托（采样升频 + 实时合成排气层） */
  private vehicle: "car" | "moto" = "car";

  setVehicle(v: "car" | "moto"): void {
    this.vehicle = v;
    if (this.ctx) {
      const now = this.ctx.currentTime;
      for (const voice of this.voices) if (voice.synthGain) voice.synthGain.gain.setTargetAtTime(0, now, 0.05);
    }
  }

  constructor() {
    try {
      if (localStorage.getItem(SOUND_STORAGE_KEY) === "0") this.enabled = false;
    } catch { /* ignore */ }

    const unlock = () => {
      if (this.enabled) this.ensureContext();
    };
    window.addEventListener("pointerdown", unlock, { passive: true, capture: true });
    window.addEventListener("keydown", unlock, { passive: true, capture: true });
    document.addEventListener("visibilitychange", () => this.syncVisibility());
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    try { localStorage.setItem(SOUND_STORAGE_KEY, on ? "1" : "0"); } catch { /* ignore */ }
    if (on) {
      const ctx = this.ensureContext();
      if (ctx && this.masterGain) {
        this.masterGain.gain.setTargetAtTime(0.92, ctx.currentTime, 0.05);
        this.playSelect();
      }
    } else if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    }
  }

  toggle(): boolean {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }

  private syncVisibility(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    if (document.hidden || !this.enabled) {
      this.masterGain.gain.setTargetAtTime(0, now, 0.04);
    } else if (this.ctx.state === "running") {
      this.masterGain.gain.setTargetAtTime(0.92, now, 0.06);
    }
  }

  private outNode: AudioNode | null = null;
  /**
   * 调试/验收用：从压缩器输出端（= 扬声器实际收到的信号）无损抓取 PCM。
   * 返回 stop()，结束后得到 16-bit 立体声 WAV 的 base64。仅供自动化测试调用，界面不暴露。
   */
  debugCapture(): { stop: () => string; sampleRate: number } | null {
    const ctx = this.ensureContext();
    if (!ctx || !this.outNode) return null;
    const sp = ctx.createScriptProcessor(4096, 2, 2);
    const chunks: [Float32Array, Float32Array][] = [];
    sp.onaudioprocess = (e) => {
      chunks.push([new Float32Array(e.inputBuffer.getChannelData(0)), new Float32Array(e.inputBuffer.getChannelData(1))]);
      e.outputBuffer.getChannelData(0).fill(0);
      e.outputBuffer.getChannelData(1).fill(0);
    };
    this.outNode.connect(sp);
    sp.connect(ctx.destination);
    return {
      sampleRate: ctx.sampleRate,
      stop: () => {
        this.outNode?.disconnect(sp);
        sp.disconnect();
        const n = chunks.reduce((a, c) => a + c[0].length, 0);
        const buf = new ArrayBuffer(44 + n * 4);
        const dv = new DataView(buf);
        const w = (o: number, t: string) => { for (let i = 0; i < t.length; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
        w(0, "RIFF"); dv.setUint32(4, 36 + n * 4, true); w(8, "WAVE"); w(12, "fmt ");
        dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
        dv.setUint32(24, ctx.sampleRate, true); dv.setUint32(28, ctx.sampleRate * 4, true);
        dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); w(36, "data"); dv.setUint32(40, n * 4, true);
        let o = 44;
        for (const [l, r] of chunks) {
          for (let i = 0; i < l.length; i++) {
            dv.setInt16(o, Math.max(-1, Math.min(1, l[i])) * 32767, true);
            dv.setInt16(o + 2, Math.max(-1, Math.min(1, r[i])) * 32767, true);
            o += 4;
          }
        }
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(bin);
      },
    };
  }

  private ensureContext(): AudioContext | null {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      const ctx = new Ctor();
      this.ctx = ctx;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -8;
      comp.knee.value = 14;
      comp.ratio.value = 5;
      comp.attack.value = 0.004;
      comp.release.value = 0.18;
      comp.connect(ctx.destination);
      this.outNode = comp;

      const master = ctx.createGain();
      master.gain.value = 0.92;
      master.connect(comp);
      this.masterGain = master;

      const conv = ctx.createConvolver();
      conv.buffer = createStadiumImpulse(ctx);
      const revReturn = ctx.createGain();
      revReturn.gain.value = 0.72;
      conv.connect(revReturn);
      revReturn.connect(master);
      this.reverbBus = conv;

      this.clickBuf = makeVelvetClickBuffer(ctx);
      this.setupGraph(ctx, master, conv);
      void this.loadSamples(ctx);
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private setupGraph(ctx: AudioContext, master: GainNode, reverb: ConvolverNode): void {
    // 露天看台真实环境声总线
    const ambFilter = ctx.createBiquadFilter();
    ambFilter.type = "lowpass";
    ambFilter.frequency.value = 4600;
    const ambGain = ctx.createGain();
    ambGain.gain.value = 0;
    ambFilter.connect(ambGain);
    ambGain.connect(master);
    this.ambFilter = ambFilter;
    this.ambGain = ambGain;

    // 双声部赛车编队引擎（分别追踪离当前座位最近的第 1、第 2 辆车，呈现真实前后追逐层次）
    for (let i = 0; i < 2; i++) {
      const occl = ctx.createBiquadFilter();
      occl.type = "lowpass";
      occl.frequency.value = 3200;
      occl.Q.value = 0.7;

      const dryGain = ctx.createGain();
      dryGain.gain.value = 0;
      const wetGain = ctx.createGain();
      wetGain.gain.value = 0;
      const pan = ctx.createStereoPanner();

      occl.connect(dryGain);
      dryGain.connect(pan);
      pan.connect(master);

      occl.connect(wetGain);
      wetGain.connect(reverb);

      // 摩托合成排气层：基频锯齿波（点火频率）+ 二倍频方波 + 半频“V4 突突”分量 → 排气失真 → 带通共振
      const oscA = ctx.createOscillator();
      oscA.type = "sawtooth";
      const oscB = ctx.createOscillator();
      oscB.type = "square";
      const oscC = ctx.createOscillator();
      oscC.type = "triangle";
      const gA = ctx.createGain(); gA.gain.value = 0.55;
      const gB = ctx.createGain(); gB.gain.value = 0.22;
      const gC = ctx.createGain(); gC.gain.value = 0.0;
      const shaper = ctx.createWaveShaper();
      shaper.curve = exhaustCurve(6);
      shaper.oversample = "2x";
      const band = ctx.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.value = 1400;
      band.Q.value = 0.55;
      const synthGain = ctx.createGain();
      synthGain.gain.value = 0;
      oscA.connect(gA); oscB.connect(gB); oscC.connect(gC);
      gA.connect(shaper); gB.connect(shaper); gC.connect(shaper);
      shaper.connect(band);
      band.connect(synthGain);
      synthGain.connect(occl);
      oscA.start(); oscB.start(); oscC.start();
      this.voices.push({ src: null, occl, dryGain, wetGain, pan, oscA, oscB, oscC, gC, band, synthGain });
    }
  }

  private async loadSamples(ctx: AudioContext): Promise<void> {
    if (this.loadingSamples || this.samplesReady) return;
    this.loadingSamples = true;
    const fetchBuf = async (url: string): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const arr = await res.arrayBuffer();
        return await ctx.decodeAudioData(arr);
      } catch {
        return null;
      }
    };
    const [amb, eng, fly, dwn] = await Promise.all([
      fetchBuf("./audio/ambience.mp3"),
      fetchBuf("./audio/engine_loop.mp3"),
      fetchBuf("./audio/flyby.mp3"),
      fetchBuf("./audio/downshift.mp3"),
    ]);
    if (amb) {
      this.bufAmbience = seamlessLoopBuffer(ctx, amb, 0.03, 0.12);
      const src = ctx.createBufferSource();
      src.buffer = this.bufAmbience;
      src.loop = true;
      src.connect(this.ambFilter!);
      src.start();
    }
    if (eng) {
      this.bufEngine = seamlessLoopBuffer(ctx, eng, 0.03, 0.09);
      this.voices.forEach((v, idx) => {
        const src = ctx.createBufferSource();
        src.buffer = this.bufEngine;
        src.loop = true;
        src.connect(v.occl);
        // 错开两辆车的采样起始相位，避免双车叠加产生梳状滤波相位抵消
        src.start(0, idx * (this.bufEngine!.duration * 0.47));
        v.src = src;
      });
    }
    this.bufFlyby = fly;
    this.bufDownshift = dwn;
    this.samplesReady = !!(this.bufAmbience && this.bufEngine);
    this.loadingSamples = false;
  }

  /** 每帧由 App 驱动：更新露天看台环境声、双车多普勒空间声像、建筑遮挡混响与近距掠过/重刹降挡采样触发。 */
  updateSpatial(dt: number, inp: SpatialSceneAudioInput): void {
    if (!this.ctx || this.ctx.state !== "running" || !this.ambGain) return;
    const now = this.ctx.currentTime;
    const nowMs = performance.now();

    if (!this.enabled || document.hidden) {
      this.ambGain.gain.setTargetAtTime(0, now, 0.05);
      for (const v of this.voices) {
        v.dryGain.gain.setTargetAtTime(0, now, 0.05);
        v.wetGain.gain.setTargetAtTime(0, now, 0.05);
      }
      return;
    }

    // 1. 露天看台真实环境声：座位第一人称下自然铺底，拉近看台时微弱可闻，高空总览安静不打扰
    const inSeatOrClose = inp.mode === "fpv" || inp.followCar;
    const targetAmb = inp.mode === "fpv" ? 0.34 : inp.followCar ? 0.18 : 0.04;
    this.ambGain.gain.setTargetAtTime(targetAmb, now, 0.18);
    this.ambFilter!.frequency.setTargetAtTime(inp.mode === "fpv" ? 5200 : 2400, now, 0.2);

    if (!inp.active || inp.speedScale <= 0.001 || inp.carCount === 0 || !this.samplesReady) {
      for (const v of this.voices) {
        v.dryGain.gain.setTargetAtTime(0, now, 0.07);
        v.wetGain.gain.setTargetAtTime(0, now, 0.07);
      }
      this.prevDist.fill(-1);
      this.hasPrevPos.fill(0);
      return;
    }

    // 2. 逐车更新相对当前座位人眼的距离、立体声左右角与径向速度，并触发近距掠过与弯前重刹降挡
    let best0 = -1, best1 = -1;
    let score0 = Infinity, score1 = Infinity;
    const dists = new Float32Array(inp.carCount);
    const pans = new Float32Array(inp.carCount);
    const vrs = new Float32Array(inp.carCount);

    for (let i = 0; i < inp.carCount; i++) {
      const c = inp.cars[i];
      const dx = c.x - inp.camPos.x;
      const dy = c.y - inp.camPos.y;
      const dz = c.z - inp.camPos.z;
      const dist = Math.max(4.5, Math.hypot(dx, dy, dz));
      dists[i] = dist;

      const pan = Math.max(-0.94, Math.min(0.94, ((dx * inp.camRight.x + dz * inp.camRight.z) / dist) * 0.94));
      pans[i] = pan;

      let vr = 0;
      let tCpa = Infinity;
      let dCpa = Infinity;
      const prevD = this.prevDist[i];
      const pOff = i * 3;
      if (this.hasPrevPos[i] && prevD > 0 && dt > 0.0005 && dt < 0.2) {
        const vx = (c.x - this.prevPos[pOff]) / dt;
        const vy = (c.y - this.prevPos[pOff + 1]) / dt;
        const vz = (c.z - this.prevPos[pOff + 2]) / dt;
        const v2 = vx * vx + vy * vy + vz * vz;
        if (v2 > 4 && v2 < 25000) {
          // 解析计算三维最近接近时刻 t_cpa 与最小掠过距离 d_cpa，高层后排座位也能毫秒级对齐掠过峰值
          tCpa = -(dx * vx + dy * vy + dz * vz) / v2;
          if (tCpa > 0 && tCpa < 4) {
            const cx = dx + vx * tCpa;
            const cy = dy + vy * tCpa;
            const cz = dz + vz * tCpa;
            dCpa = Math.hypot(cx, cy, cz);
          }
        }
        const rawVr = (prevD - dist) / dt;
        // 慢放模式下适度还原物理多普勒特征，但不过度夸张
        const comp = inp.speedScale < 0.9 ? (1 / Math.max(0.35, inp.speedScale)) * 0.62 : 1.0;
        vr = Math.abs(rawVr) < 120 ? rawVr * comp : 0;
      }
      this.prevPos[pOff] = c.x;
      this.prevPos[pOff + 1] = c.y;
      this.prevPos[pOff + 2] = c.z;
      this.hasPrevPos[i] = 1;
      this.prevDist[i] = dist;
      vrs[i] = Math.max(-86, Math.min(86, vr));

      // 按声学可闻度排序前两辆车（被看台/维修楼遮挡的车折算更远等效距离）
      const occlPenalty = inp.mode === "fpv" && c.visState === 0 ? 2.1 : 1.0;
      const sc = dist * occlPenalty;
      if (sc < score0) {
        score1 = score0; best1 = best0;
        score0 = sc; best0 = i;
      } else if (sc < score1) {
        score1 = sc; best1 = i;
      }

      // 触发 A：近距直道高速掠过呼啸（车正在快速逼近当前看台且视线未被完全阻挡）
      const visOk = inp.mode !== "fpv" || c.visState !== 0;
      const flybyLeadSec = inp.speedScale < 0.8 ? 0.78 : 0.68;
      if (
        inSeatOrClose &&
        visOk &&
        this.bufFlyby &&
        dCpa < 135 &&
        tCpa >= 0 &&
        tCpa <= flybyLeadSec &&
        c.speedKmh > 155 &&
        nowMs - this.lastFlybyAt[i] > (inp.speedScale < 0.8 ? 9500 : 5500)
      ) {
        this.lastFlybyAt[i] = nowMs;
        this.triggerFlyby(i, dCpa, pan, c.visState === 2, inp.speedScale);
      }

      // 触发 B：入弯重刹连续降挡补油声（从全油门刚切入重刹区，如上海 T1/T6/T14 或亚斯 T5/T6/T9）
      const wasBraking = this.prevBrake[i] === 1;
      this.prevBrake[i] = c.brake ? 1 : 0;
      if (
        inSeatOrClose &&
        visOk &&
        this.bufDownshift &&
        !wasBraking &&
        c.brake &&
        c.speedKmh > (this.vehicle === "moto" ? 125 : 145) &&
        dist < 240 &&
        nowMs - this.lastDownshiftAt > 2300
      ) {
        this.lastDownshiftAt = nowMs;
        this.triggerDownshift(dist, pan, c.visState === 2, inp.speedScale, i);
      }
    }

    // 实时更新仍在掠过过程中的飞驰声像，使呼啸声随车辆真实从左耳扫到右耳
    for (let k = this.activeFlybys.length - 1; k >= 0; k--) {
      const fb = this.activeFlybys[k];
      if (now >= fb.endAt) {
        this.activeFlybys.splice(k, 1);
        continue;
      }
      if (fb.carIdx < inp.carCount) {
        fb.pan.pan.setTargetAtTime(pans[fb.carIdx], now, 0.03);
      }
    }

    // 3. 驱动两路连续引擎采样声部（距离空气吸收 + 视线遮挡闷化 + 赛场混凝土混响回声）
    const picks = [best0, best1];
    for (let vIdx = 0; vIdx < this.voices.length; vIdx++) {
      const voice = this.voices[vIdx];
      const ci = picks[vIdx];
      if (!voice.src || ci < 0) {
        voice.dryGain.gain.setTargetAtTime(0, now, 0.06);
        voice.wetGain.gain.setTargetAtTime(0, now, 0.06);
        continue;
      }
      const c = inp.cars[ci];
      const dist = dists[ci];
      const vr = vrs[ci];
      const doppler = SPEED_OF_SOUND / (SPEED_OF_SOUND - vr);

      // 将真实挡位与车速映射为采样播放倍率（围绕 10500 RPM 基准采样自然浮动 0.78× ~ 1.24×）
      const tint = CAR_PITCH_TINTS[ci % CAR_PITCH_TINTS.length];
      if (this.vehicle === "moto") {
        // 公路赛摩托：6 挡、红线约 16500 RPM；采样整体升频 ~1.4× 并叠加按转速实时变频的合成排气层
        const gear = Math.max(1, Math.min(6, c.gear || 4));
        const gearTop = MOTO_GEAR_TOP[gear - 1];
        const rpm = Math.max(7200, Math.min(16800, 6800 + (c.speedKmh / gearTop) * 9800));
        const rpmRatio = rpm / 13000;
        const rate = Math.max(0.72, Math.min(1.95, 1.32 * rpmRatio * doppler * tint));
        voice.src.playbackRate.setTargetAtTime(rate, now, 0.035);
        const kind = MOTO_ENGINE_KIND[ci % MOTO_ENGINE_KIND.length];
        // 四冲程四缸：每转点火 2 次 → 点火频率 = rpm / 30
        const fire = (rpm / 30) * doppler * tint;
        if (voice.oscA && voice.oscB && voice.oscC && voice.gC && voice.band) {
          voice.oscA.frequency.setTargetAtTime(fire, now, 0.03);
          voice.oscB.frequency.setTargetAtTime(fire * 2.01, now, 0.03);
          voice.oscC.frequency.setTargetAtTime(fire * 0.5, now, 0.03);
          voice.gC.gain.setTargetAtTime(kind === "v4" ? 0.42 : 0.08, now, 0.1);
          voice.band.frequency.setTargetAtTime(Math.min(4200, fire * 2.6), now, 0.05);
        }
      } else {
        const gear = Math.max(1, Math.min(8, c.gear || 5));
        const gearTop = [108, 145, 180, 214, 248, 280, 310, 344][gear - 1];
        const rpmRatio = Math.max(0.76, Math.min(1.12, 0.72 + (c.speedKmh / gearTop) * 0.38));
        const rate = Math.max(0.58, Math.min(1.48, rpmRatio * doppler * tint));
        voice.src.playbackRate.setTargetAtTime(rate, now, 0.05);
      }
      voice.pan.pan.setTargetAtTime(pans[ci], now, 0.045);

      const occluded = inp.mode === "fpv" && c.visState === 0;
      const fence = inp.mode === "fpv" && c.visState === 2;
      const airLowpass = Math.max(0.26, Math.min(1.0, 290 / (dist + 110)));
      const baseCut = occluded ? 520 : fence ? 3400 : 5600;
      voice.occl.frequency.setTargetAtTime(baseCut * airLowpass, now, 0.07);

      // 高空鸟瞰总览静音，拉近赛道 < 320m 时轻柔渐入，座位第一人称完整还原远近声场
      let modeScale = 1.0;
      if (!inSeatOrClose) {
        modeScale = dist < 320 ? Math.pow(1 - dist / 320, 1.5) * 0.38 : 0;
      } else if (inp.speedScale < 0.8 && !inp.followCar) {
        modeScale = 0.78;
      }
      const voiceWeight = vIdx === 0 ? 1.0 : 0.62;
      const distAtten = Math.min(1.0, 38 / (dist + 22));
      const dryMul = occluded ? 0.18 : fence ? 0.82 : 1.0;
      // 远处或被维修楼挡住时，直达声衰减更快而赛场山谷混响占比更高，符合真实露天赛场声学
      const wetDistAtten = Math.min(1.0, 68 / (dist + 45));
      const wetMul = occluded ? 0.52 : 0.36;

      voice.dryGain.gain.setTargetAtTime(0.32 * distAtten * dryMul * modeScale * voiceWeight, now, 0.055);
      if (voice.synthGain) {
        // 合成层只在摩托赛场出现，且仅随距离/遮挡衰减，避免远处产生电子感
        const synthOn = this.vehicle === "moto" ? 0.085 * Math.min(1, 30 / (dist + 10)) * (occluded ? 0.4 : 1) : 0;
        voice.synthGain.gain.setTargetAtTime(synthOn, now, 0.06);
      }
      voice.wetGain.gain.setTargetAtTime(0.24 * wetDistAtten * wetMul * modeScale * voiceWeight, now, 0.075);
    }
  }

  private triggerFlyby(carIdx: number, dist: number, panVal: number, fence: boolean, speedScale: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.bufFlyby || !this.masterGain || !this.reverbBus) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.bufFlyby;
    const moto = this.vehicle === "moto";
    // 摩托掠过：更尖、更短促的高转速呼啸（采样升频 1.3×，并放开高频）
    const rate = (speedScale < 0.8 ? 0.86 : 1.0) * (moto ? 1.3 : 1.0) * CAR_PITCH_TINTS[carIdx % CAR_PITCH_TINTS.length];
    src.playbackRate.value = rate;

    const flt = ctx.createBiquadFilter();
    flt.type = "lowpass";
    flt.frequency.value = fence ? 3800 : moto ? 8200 : 6200;

    const prox = Math.min(1.0, 52 / (dist + 24)) * (speedScale < 0.8 ? 0.68 : 1.0);
    const gain = ctx.createGain();
    gain.gain.value = 0.46 * prox;

    const wet = ctx.createGain();
    wet.gain.value = 0.22 * prox;

    const pan = ctx.createStereoPanner();
    pan.pan.value = panVal;

    src.connect(flt);
    flt.connect(gain);
    gain.connect(pan);
    pan.connect(this.masterGain);

    flt.connect(wet);
    wet.connect(this.reverbBus);

    const dur = this.bufFlyby.duration / rate;
    src.start(now);
    src.stop(now + dur + 0.05);
    this.activeFlybys.push({ carIdx, pan, gain, endAt: now + dur });
  }

  private triggerDownshift(dist: number, panVal: number, fence: boolean, speedScale: number, carIdx: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.bufDownshift || !this.masterGain || !this.reverbBus) return;
    const now = ctx.currentTime;
    if (this.vehicle === "moto") {
      this.triggerMotoDownshift(dist, panVal, fence, speedScale, carIdx);
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.bufDownshift;
    const rate = (speedScale < 0.8 ? 0.88 : 1.0) * CAR_PITCH_TINTS[carIdx % CAR_PITCH_TINTS.length];
    src.playbackRate.value = rate;

    const flt = ctx.createBiquadFilter();
    flt.type = "lowpass";
    flt.frequency.value = fence ? 3400 : 5200;

    const prox = Math.min(1.0, 64 / (dist + 30)) * (speedScale < 0.8 ? 0.65 : 0.95);
    const gain = ctx.createGain();
    gain.gain.value = 0.34 * prox;

    const wet = ctx.createGain();
    wet.gain.value = 0.24 * prox;

    const pan = ctx.createStereoPanner();
    pan.pan.value = panVal;

    src.connect(flt);
    flt.connect(gain);
    gain.connect(pan);
    pan.connect(this.masterGain);

    flt.connect(wet);
    wet.connect(this.reverbBus);

    const dur = this.bufDownshift.duration / rate;
    src.start(now);
    src.stop(now + dur + 0.05);
  }

  /**
   * 摩托入弯降挡：快排连降 3 挡，每挡一次“补油轰”（采样片段逐级升频）叠加合成转速上冲 blip，
   * 并带少量排气回火噼啪声，最后接入看台混凝土混响。
   */
  private triggerMotoDownshift(dist: number, panVal: number, fence: boolean, speedScale: number, carIdx: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.bufDownshift || !this.masterGain || !this.reverbBus) return;
    const now = ctx.currentTime;
    const slow = speedScale < 0.8;
    const tint = CAR_PITCH_TINTS[carIdx % CAR_PITCH_TINTS.length];
    const prox = Math.min(1.0, 64 / (dist + 30)) * (slow ? 0.65 : 0.95);
    const flt = ctx.createBiquadFilter();
    flt.type = "lowpass";
    flt.frequency.value = fence ? 3600 : 7200;
    const pan = ctx.createStereoPanner();
    pan.pan.value = panVal;
    const out = ctx.createGain();
    out.gain.value = 1;
    const wet = ctx.createGain();
    wet.gain.value = 0.7;
    flt.connect(out); out.connect(pan); pan.connect(this.masterGain);
    flt.connect(wet); wet.connect(this.reverbBus);
    const gap = slow ? 0.32 : 0.17;
    const segDur = 0.2;
    const bufDur = this.bufDownshift.duration;
    for (let k = 0; k < 3; k++) {
      const t0 = now + k * gap;
      // a) 采样片段：从降挡采样中依次截取一段，逐级升频
      const src = ctx.createBufferSource();
      src.buffer = this.bufDownshift;
      src.playbackRate.value = (slow ? 0.92 : 1.0) * (1.25 + k * 0.12) * tint;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.3 * prox, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + segDur);
      src.connect(g); g.connect(flt);
      const off = Math.min(Math.max(0, bufDur - segDur * 1.6), bufDur * (0.12 + k * 0.18));
      src.start(t0, off);
      src.stop(t0 + segDur + 0.02);
      // b) 合成补油 blip：转速从约 9000 冲到 14000 RPM 再回落
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      const f0 = (9000 + k * 600) / 30;
      osc.frequency.setValueAtTime(f0, t0);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.55, t0 + 0.06);
      osc.frequency.exponentialRampToValueAtTime(f0 * 1.15, t0 + segDur * 0.9);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0, t0);
      og.gain.linearRampToValueAtTime(0.06 * prox, t0 + 0.012);
      og.gain.exponentialRampToValueAtTime(0.0008, t0 + segDur * 0.9);
      osc.connect(og); og.connect(flt);
      osc.start(t0);
      osc.stop(t0 + segDur);
    }
    // c) 回火噼啪：2~3 个极短噪声脉冲
    if (this.clickBuf) {
      for (let k = 0; k < 3; k++) {
        const t0 = now + 3 * gap + 0.04 + k * (0.06 + Math.random() * 0.05);
        const n = ctx.createBufferSource();
        n.buffer = this.clickBuf;
        n.playbackRate.value = 0.55 + Math.random() * 0.3;
        const ng = ctx.createGain();
        ng.gain.value = 0.16 * prox * (1 - k * 0.25);
        n.connect(ng); ng.connect(flt);
        n.start(t0);
      }
    }
  }

  /** 选排/选座/开关：极短促柔和相机拨盘机械微阻尼声（无任何电子音高蜂鸣）。 */
  playTick(pitchScale = 1.0): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || !this.clickBuf || ctx.state !== "running") return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.clickBuf;
    src.playbackRate.value = Math.max(0.8, Math.min(1.35, pitchScale));
    const flt = ctx.createBiquadFilter();
    flt.type = "bandpass";
    flt.frequency.value = 1050 * Math.max(0.85, Math.min(1.25, pitchScale));
    flt.Q.value = 1.4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.016);
    src.connect(flt);
    flt.connect(g);
    g.connect(this.masterGain);
    src.start(now, 0, 0.02);
  }

  /** 点选看台/切换场馆/开启热力：柔和双程机械轻触声。 */
  playSelect(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || !this.clickBuf || ctx.state !== "running") return;
    [0, 0.032].forEach((dtOff, idx) => {
      const t0 = ctx.currentTime + dtOff;
      const src = ctx.createBufferSource();
      src.buffer = this.clickBuf;
      src.playbackRate.value = idx === 0 ? 0.92 : 1.18;
      const flt = ctx.createBiquadFilter();
      flt.type = "bandpass";
      flt.frequency.value = idx === 0 ? 820 : 1280;
      flt.Q.value = 1.2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.16, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.022);
      src.connect(flt);
      flt.connect(g);
      g.connect(this.masterGain!);
      src.start(t0, 0, 0.026);
    });
  }

  /** 镜头飞入座位 / 返回总览：极轻柔自然空气掠过声。 */
  playFlight(enteringFpv: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || !this.bufAmbience || ctx.state !== "running") return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.bufAmbience;
    src.playbackRate.setValueAtTime(enteringFpv ? 0.85 : 1.15, now);
    src.playbackRate.linearRampToValueAtTime(enteringFpv ? 1.18 : 0.85, now + 0.42);
    const flt = ctx.createBiquadFilter();
    flt.type = "lowpass";
    flt.frequency.setValueAtTime(enteringFpv ? 380 : 950, now);
    flt.frequency.exponentialRampToValueAtTime(enteringFpv ? 1100 : 340, now + 0.42);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.22, now + 0.14);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
    src.connect(flt);
    flt.connect(g);
    g.connect(this.masterGain);
    src.start(now, 0.5, 0.5);
  }

  /** 第一人称调焦段：镜头对焦环细微机械阻尼刻度声。 */
  playLensClick(focalMm: number): void {
    const nowMs = performance.now();
    if (nowMs - this.lastLensAt < 55) return;
    this.lastLensAt = nowMs;
    const norm = Math.max(0, Math.min(1, (focalMm - 20) / 160));
    this.playTick(0.88 + norm * 0.38);
  }

  /** 生成分享卡片：微单相机双帘机械快门声。 */
  playShutter(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || !this.clickBuf || ctx.state !== "running") return;
    [0, 0.036].forEach((offset, idx) => {
      const t0 = ctx.currentTime + offset;
      const src = ctx.createBufferSource();
      src.buffer = this.clickBuf;
      src.playbackRate.value = idx === 0 ? 1.25 : 1.45;
      const flt = ctx.createBiquadFilter();
      flt.type = "highpass";
      flt.frequency.value = idx === 0 ? 1100 : 1600;
      const g = ctx.createGain();
      g.gain.setValueAtTime(idx === 0 ? 0.24 : 0.18, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.022);
      src.connect(flt);
      flt.connect(g);
      g.connect(this.masterGain!);
      src.start(t0, 0, 0.026);
    });
  }
}
