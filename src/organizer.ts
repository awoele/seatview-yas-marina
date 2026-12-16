/**
 * 主办方专属 · 超大屏选址与搭建方案视图（简洁直观、支持 3D 实时联动与施工表导出）
 */
import * as THREE from "three";
import type { App } from "./app";
import { toThree } from "./data";
import type { Grandstand } from "./types";
import { LedgerView } from "./ledgerView";

interface ScreenPlanMetrics {
  dist_med_m: number;
  theta_med_deg: number;
  theta_min_deg: number;
  yaw_med_deg: number;
  elev_med_deg: number;
  offaxis_max_deg: number;
  track_blocked_pct: number;
  sun_angle_deg: number;
  min_track_clear_m: number;
  bottom_z_m: number;
  top_z_m: number;
  wgs84: { lat: number; lon: number; bottom_alt_m: number };
  serves_seat_pct: number;
}

interface ScreenPlanEntry {
  center: [number, number, number];
  width_m: number;
  height_m: number;
  facing_azimuth_deg: number;
  mount: "roof" | "pole" | "ground";
  double_sided?: boolean;
  _metrics: ScreenPlanMetrics;
}

interface StandPlan {
  name: string;
  candidates_evaluated: number;
  count_comparison: { screens: number; score_100: number }[];
  score_breakdown: {
    total: number;
    s_leg: number;
    s_occ: number;
    s_erg: number;
    s_sun: number;
    s_aes: number;
    tot_occ_pct: number;
  };
  screens: ScreenPlanEntry[];
}

interface ScreenPlanReport {
  stands: Record<string, StandPlan>;
}

interface FlatScreen {
  code: string;
  standId: string;
  standShort: string;
  idx: number;
  entry: ScreenPlanEntry;
}

const STAND_SHORT: Record<string, string> = {
  "YMC-MAIN": "主看台",
  "YMC-NORTH": "北看台",
  "YMC-WEST": "西看台",
  "YMC-MARINA": "码头",
  "YMC-SOUTH": "南看台",
  "YMC-NSTRAIGHT": "北直道",
  "YMC-WSTRAIGHT": "西直道",
};

const STAND_PREFIX: Record<string, string> = {
  "YMC-MAIN": "M",
  "YMC-NORTH": "N",
  "YMC-WEST": "W",
  "YMC-MARINA": "MR",
  "YMC-SOUTH": "S",
  "YMC-NSTRAIGHT": "NS",
  "YMC-WSTRAIGHT": "WS",
};

const STAND_ORDER = ["YMC-MAIN", "YMC-NORTH", "YMC-WEST", "YMC-MARINA", "YMC-SOUTH", "YMC-NSTRAIGHT", "YMC-WSTRAIGHT"];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", html = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

export class OrganizerView {
  private btnOpen!: HTMLButtonElement;
  private panel!: HTMLElement;
  private lightbox!: HTMLElement;
  private plan: ScreenPlanReport | null = null;
  private flat: FlatScreen[] = [];
  private active = false;
  private filterStand = "ALL";
  private selectedCode: string | null = null;
  private showOverlay = true;
    private overlayGrp = new THREE.Group();
  private mode: "screens" | "ledger" = "screens";
  private ledgerView: LedgerView;
  constructor(private app: App) {
    this.ledgerView = new LedgerView(app);
    this.overlayGrp.name = "organizerScreenGuides";
    this.overlayGrp.visible = false;
  }

  async init(): Promise<void> {
    this.buildEntryButton();
    this.buildPanel();
    this.buildLightbox();
    this.app.scene.add(this.overlayGrp);

    try {
      const res = await fetch("/data/ymc/screen_plan.json");
      if (res.ok) {
        this.plan = (await res.json()) as ScreenPlanReport;
        this.indexPlan();
        this.updateLightboxCopy();
        this.build3DGuides();
        this.renderPanel();
      }
    } catch (e) {
      console.warn("screen_plan.json load failed", e);
    }

    // 支持 URL 直达：#organizer 或 #screens
    const h = location.hash.slice(1).toLowerCase();
        if (h === "organizer" || h === "screens" || h.includes("view=organizer")) {
      this.open();
    } else if (h === "ledger") {
      this.mode = "ledger";
      this.open();
    }
  }

  private indexPlan(): void {
    if (!this.plan) return;
    this.flat = [];
    for (const sid of STAND_ORDER) {
      const sp = this.plan.stands[sid];
      if (!sp) continue;
      sp.screens.forEach((entry, i) => {
        this.flat.push({
          code: `${STAND_PREFIX[sid] ?? "X"}-S${i + 1}`,
          standId: sid,
          standShort: STAND_SHORT[sid] ?? sp.name,
          idx: i,
          entry,
        });
      });
    }
  }

  private buildEntryButton(): void {
    const existing = document.getElementById("org-open") as HTMLButtonElement | null;
    if (existing) {
      this.btnOpen = existing;
    } else {
      this.btnOpen = el("button", "role-btn", "主办方规划") as HTMLButtonElement;
      this.btnOpen.id = "org-open";
      document.body.appendChild(this.btnOpen);
    }
    this.btnOpen.addEventListener("click", () => this.open());
    document.getElementById("role-spectator")?.addEventListener("click", () => this.close());
  }

  private buildPanel(): void {
    this.panel = el("aside", "org-panel hidden");
    this.panel.id = "org-panel";
    this.panel.addEventListener("pointerdown", (e) => e.stopPropagation());
    document.body.appendChild(this.panel);
  }

  private buildLightbox(): void {
    this.lightbox = el("div", "org-lb hidden");
    this.lightbox.setAttribute("role", "dialog");
    this.lightbox.setAttribute("aria-modal", "true");
    this.lightbox.innerHTML = `
      <div class="org-lb-bd"></div>
      <div class="org-lb-card">
        <div class="org-lb-hd">
          <b>全七座看台空间适宜度热力图与全局最优布点</b>
          <button type="button" class="org-lb-x" aria-label="关闭">×</button>
        </div>
        <div class="org-lb-body">
          <img src="/data/ymc/screen_siting_map.png" alt="全七座看台空间适宜度热力图" />
        </div>
        <div class="org-lb-ft" id="org-lb-ft">基于全七座看台三维候选点计算；绿色为黄金适宜带，青色线段与红箭头为全局最优大屏落位与朝向。</div>
      </div>`;
    document.body.appendChild(this.lightbox);
    this.lightbox.querySelector(".org-lb-bd")!.addEventListener("click", () => this.lightbox.classList.add("hidden"));
    this.lightbox.querySelector(".org-lb-x")!.addEventListener("click", () => this.lightbox.classList.add("hidden"));
  }

  private updateLightboxCopy(): void {
    if (!this.plan) return;
    const totalCand = Object.values(this.plan.stands).reduce((s, x) => s + (x.candidates_evaluated || 0), 0);
    const ft = this.lightbox.querySelector("#org-lb-ft");
    if (ft) ft.textContent = `基于 ${totalCand.toLocaleString("en-US")} 个合法三维候选点按官方座位数加权计算；绿色为黄金适宜带，青色线段与红箭头为全局最优大屏落位与朝向。`;
  }

  open(): void {
    if (this.active) return;
    this.active = true;
    if (this.app.mode === "fpv") this.app.exitFPV();
    if (this.app.opts.heatmap) this.app.setOption("heatmap", false);
    document.body.classList.add("organizer");
    this.panel.classList.remove("hidden");
    this.btnOpen.classList.add("active");
    document.getElementById("role-spectator")?.classList.remove("active");
    this.overlayGrp.visible = this.showOverlay && this.mode === "screens";
    this.app.applyStandFocus();
    this.renderPanel();
    if (this.filterStand === "ALL") this.app.goHome();
    else this.focusStandScreens(this.filterStand);
        history.replaceState(null, "", this.mode === "ledger" ? "#ledger" : "#organizer");
  }

  close(): void {
    if (!this.active) return;
    this.active = false;
    document.body.classList.remove("organizer");
    this.panel.classList.add("hidden");
    this.btnOpen.classList.remove("active");
    document.getElementById("role-spectator")?.classList.add("active");
    this.overlayGrp.visible = false;
    this.app.applyStandFocus();
    history.replaceState(null, "", location.pathname + location.search);
  }

  /** 在 3D 场景中构建清晰的 12m 安全退距环与服务看台视线扇区 */
  private build3DGuides(): void {
    while (this.overlayGrp.children.length) this.overlayGrp.remove(this.overlayGrp.children[0]);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false });
    const coneMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.11, side: THREE.DoubleSide, depthWrite: false });
    const lineMat = new THREE.LineBasicMaterial({ color: 0x0284c7, transparent: true, opacity: 0.55 });
    const hiMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false });

    const byId = new Map<string, Grandstand>();
    for (const g of this.app.ds.stands.grandstands) byId.set(g.id, g);

    for (const item of this.flat) {
      const { entry, standId, code } = item;
      const g = new THREE.Group();
      g.userData = { standId, code };
      const [sx, sy] = entry.center;

      // 1. 地面 12 m 赛道安全退距参考环（独立立柱屏）
      if (entry.mount !== "roof") {
        const ring = new THREE.Mesh(new THREE.RingGeometry(11.3, 12.1, 40), ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.copy(toThree(sx, sy, 0.35));
        g.add(ring);
      }

      // 2. 选中高亮环（默认隐藏，点选卡片时点亮）
      const hiRing = new THREE.Mesh(new THREE.RingGeometry(13.0, 14.8, 40), hiMat);
      hiRing.rotation.x = -Math.PI / 2;
      hiRing.position.copy(toThree(sx, sy, entry.mount === "roof" ? 16.2 : 0.45));
      hiRing.name = "hiRing";
      hiRing.visible = false;
      g.add(hiRing);

      // 3. 视线服务扇区（大屏朝向看台方向展开 ±32° 的柔和半透明扇面，直观标示覆盖方向）
      const az = (entry.facing_azimuth_deg * Math.PI) / 180;
      const dMed = entry._metrics.dist_med_m;
      const spread = (28 * Math.PI) / 180;
      const zRay = entry.mount === "roof" ? 18.0 : 2.2;
      const p0 = toThree(sx, sy, zRay);
      const pL = toThree(sx + Math.sin(az - spread) * dMed, sy + Math.cos(az - spread) * dMed, zRay);
      const pR = toThree(sx + Math.sin(az + spread) * dMed, sy + Math.cos(az + spread) * dMed, zRay);
      const triGeo = new THREE.BufferGeometry().setFromPoints([p0, pL, pR]);
      triGeo.computeVertexNormals();
      g.add(new THREE.Mesh(triGeo, coneMat));
      g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([pL, p0, pR]), lineMat));

      this.overlayGrp.add(g);
    }
    this.syncGuideVisibility();
  }

  private syncGuideVisibility(): void {
    this.overlayGrp.visible = this.active && this.showOverlay && this.mode === "screens";
    for (const child of this.overlayGrp.children) {
      const { standId, code } = child.userData as { standId: string; code: string };
      child.visible = this.filterStand === "ALL" || this.filterStand === standId;
      const hi = child.getObjectByName("hiRing");
      if (hi) hi.visible = this.selectedCode === code;
    }
  }

  /** 俯瞰某看台全部屏幕 */
  private focusStandScreens(standId: string): void {
    const items = this.flat.filter((f) => f.standId === standId);
    const st = this.app.ds.stands.grandstands.find((g) => g.id === standId);
    if (!items.length || !st) return;
    const cx = items.reduce((a, b) => a + b.entry.center[0], 0) / items.length;
    const cy = items.reduce((a, b) => a + b.entry.center[1], 0) / items.length;
    // 从看台后上方斜俯瞰看台 + 大屏 + 赛道
    const fa = (st.facing_azimuth_deg * Math.PI) / 180;
    const fx = Math.sin(fa), fy = Math.cos(fa);
    const dist = standId === "YMC-MAIN" ? 260 : 220;
    const pos = toThree(cx - fx * dist, cy - fy * dist, standId === "YMC-MAIN" ? 135 : 115);
    const target = toThree(cx, cy, 12);
    this.app.flyOverview(pos, target, 45);
  }

  /** 俯瞰单块屏的建筑结构、立柱落位与周边退距 */
  private flyToScreenInspect(item: FlatScreen): void {
    this.selectedCode = item.code;
    this.syncGuideVisibility();
    this.renderPanel();
    const { center, facing_azimuth_deg, mount } = item.entry;
    const a = (facing_azimuth_deg * Math.PI) / 180;
    const fx = Math.sin(a), fy = Math.cos(a);
    const rx = fy, ry = -fx;
    // 稍微斜侧 28° 俯视，同时看清正面屏幕、白色外壳、双立柱/屋顶门架和赛道退距
    const pos = toThree(
      center[0] + fx * 54 + rx * 28,
      center[1] + fy * 54 + ry * 28,
      mount === "roof" ? center[2] + 22 : center[2] + 24,
    );
    const target = toThree(center[0], center[1], center[2] - 2);
    this.app.flyOverview(pos, target, 45);
  }

  /** 飞到该屏对应看台的真实观众中位眼位，让主办方直观验证观屏体验 */
  private flyToAudienceView(item: FlatScreen): void {
    this.selectedCode = item.code;
    this.syncGuideVisibility();
    this.renderPanel();
    const { center, facing_azimuth_deg, _metrics } = item.entry;
    const a = (facing_azimuth_deg * Math.PI) / 180;
    const fx = Math.sin(a), fy = Math.cos(a);
    // 沿屏幕法线方向往看台方向退至中位视距，高度取看台中排眼高
    const st = this.app.ds.stands.grandstands.find((g) => g.id === item.standId);
    const eyeZ = st ? Math.max(8, st.base_z_m + 9.5) : 11.0;
    const pos = toThree(center[0] + fx * _metrics.dist_med_m, center[1] + fy * _metrics.dist_med_m, eyeZ);
    const target = toThree(center[0], center[1], center[2] - 2.2);
    this.app.flyOverview(pos, target, 50);
  }

  private exportCSV(): void {
    if (!this.flat.length) return;
    const header = [
      "编号", "服务看台", "安装方式", "显示面数", "宽(m)", "高(m)", "朝向方位角(°)",
      "底边离地(m)", "顶高(m)", "ENU_X(m)", "ENU_Y(m)", "WGS84纬度", "WGS84经度",
      "最小赛道退距(m)", "中位视距(m)", "有效水平张角(°)", "核心赛道遮挡(%)", "服务座位占比(%)",
    ];
    const rows = this.flat.map(({ code, standShort, entry }) => {
      const m = entry._metrics;
      return [
        code,
        standShort,
        entry.mount === "roof" ? "维修楼屋顶门架" : "内场双白钢立柱",
        entry.double_sided ? "双面显示" : "单面显示",
        entry.width_m,
        entry.height_m,
        entry.facing_azimuth_deg,
        m.bottom_z_m,
        m.top_z_m,
        entry.center[0],
        entry.center[1],
        m.wgs84.lat,
        m.wgs84.lon,
        m.min_track_clear_m,
        m.dist_med_m,
        m.theta_med_deg,
        m.track_blocked_pct,
        m.serves_seat_pct,
      ].join(",");
    });
    const csv = "\uFEFF" + [header.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "亚斯码头赛道_超大屏选址施工坐标表.csv";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

    private modeSwitchHtml(): string {
    return `<div class="org-modes">
        <button type="button" class="${this.mode === "screens" ? "on" : ""}" data-org-mode="screens">大屏搭建方案</button>
        <button type="button" class="${this.mode === "ledger" ? "on" : ""}" data-org-mode="ledger">座位台账</button>
      </div>`;
  }
  private bindModeSwitch(): void {
    this.panel.querySelectorAll<HTMLButtonElement>("[data-org-mode]").forEach((b) => b.addEventListener("click", () => {
      const m = b.dataset.orgMode as "screens" | "ledger";
      if (m === this.mode) return;
      this.mode = m;
      this.overlayGrp.visible = this.active && this.showOverlay && m === "screens";
      if (this.active) history.replaceState(null, "", m === "ledger" ? "#ledger" : "#organizer");
      this.renderPanel();
    }));
  }
  private renderLedger(): void {
    const rerender = () => { if (this.mode === "ledger") this.renderLedger(); };
    if (this.active) this.ledgerView.ensure(rerender);
    const scroll = this.panel.querySelector(".org-scroll")?.scrollTop ?? 0;
    this.panel.innerHTML = `
      <div class="org-hd">
        <div>
          <h3>主办方场馆规划台</h3>
          <p>按官方选座布局逐排核验视野、大屏覆盖与 5 场次日照</p>
        </div>
        <button type="button" class="org-x" id="org-close" title="切换到观众选座">×</button>
      </div>
      ${this.modeSwitchHtml()}
      ${this.ledgerView.html()}`;
    const sc = this.panel.querySelector(".org-scroll");
    if (sc) sc.scrollTop = scroll;
    this.panel.querySelector("#org-close")!.addEventListener("click", () => this.close());
    this.bindModeSwitch();
    this.ledgerView.bind(this.panel, rerender);
  }
  private renderPanel(): void {
    if (this.mode === "ledger") { this.renderLedger(); return; }
    if (!this.plan) {
      this.panel.innerHTML = `<div class="org-hd"><b>主办方 · 大屏搭建方案</b></div><div class="org-empty">正在加载选址计算数据…</div>`;
      return;
    }
    const totalArea = this.flat.reduce((s, x) => s + x.entry.width_m * x.entry.height_m, 0);
    const standPlans = Object.values(this.plan.stands);
    const totalCand = standPlans.reduce((s, x) => s + (x.candidates_evaluated || 0), 0);
    const scores = standPlans.map((x) => x.score_breakdown.total);
    const minScore = scores.length ? Math.min(...scores).toFixed(1) : "—";
    const maxScore = scores.length ? Math.max(...scores).toFixed(1) : "—";
    const minClear = this.flat.length ? Math.min(...this.flat.map((x) => x.entry._metrics.min_track_clear_m)).toFixed(1) : "—";
    const sunWarnCnt = this.flat.filter((x) => x.entry._metrics.sun_angle_deg < 40).length;
    const list = this.filterStand === "ALL" ? this.flat : this.flat.filter((f) => f.standId === this.filterStand);
    const standPlan = this.filterStand !== "ALL" ? this.plan.stands[this.filterStand] : null;

    const tabsHtml = [
      `<button class="org-tab ${this.filterStand === "ALL" ? "on" : ""}" data-st="ALL">全部 (${this.flat.length})</button>`,
      ...STAND_ORDER.map((sid) => {
        const cnt = this.plan!.stands[sid]?.screens.length ?? 0;
        return `<button class="org-tab ${this.filterStand === sid ? "on" : ""}" data-st="${sid}">${STAND_SHORT[sid]} (${cnt})</button>`;
      }),
    ].join("");

    const standSummaryHtml = standPlan
      ? `<div class="org-st-sum">
          <div class="org-st-top">
            <b>${standPlan.name}</b>
            <span class="org-score">综合 ${standPlan.score_breakdown.total} / 100</span>
          </div>
          <div class="org-st-bars">
            <span>清晰度 ${standPlan.score_breakdown.s_leg}</span>
            <span>零遮挡 ${standPlan.score_breakdown.s_occ}</span>
            <span>美学 ${standPlan.score_breakdown.s_aes}</span>
            <span>工效 ${standPlan.score_breakdown.s_erg}</span>
          </div>
          <div class="org-st-cmp">
            数量对比：${standPlan.count_comparison.map((c) => `<em class="${c.screens === standPlan.screens.length ? "best" : ""}">${c.screens}屏 ${c.score_100}分</em>`).join(" · ")}
          </div>
        </div>`
      : "";

    const cardsHtml = list.map((item) => {
      const { code, standShort, entry } = item;
      const m = entry._metrics;
      const mountTag = entry.mount === "roof" ? "屋顶门架" : "双白钢立柱";
      const sideTag = entry.double_sided ? `<span class="org-pill dbl">双面</span>` : `<span class="org-pill">单面</span>`;
      const sunWarn = m.sun_angle_deg < 40 ? `<span class="org-pill warn" title="17:00 夕阳斜射，建议 ≥6500 nit + 遮阳檐">防眩光</span>` : "";
      const coordTxt = `${m.wgs84.lat.toFixed(6)}, ${m.wgs84.lon.toFixed(6)}`;
      return `
        <div class="org-card ${this.selectedCode === code ? "sel" : ""}" data-code="${code}">
          <div class="org-c-hd">
            <div class="org-c-title"><b>${code}</b><span>${standShort} · ${mountTag}</span>${sideTag}${sunWarn}</div>
            <span class="org-size">${entry.width_m}×${entry.height_m.toFixed(1)}m</span>
          </div>
          <div class="org-c-kpi">
            <div><label>中位视距</label><b>${m.dist_med_m}m</b></div>
            <div><label>水平张角</label><b>${m.theta_med_deg}°</b></div>
            <div><label>赛道遮挡</label><b>${m.track_blocked_pct}%</b></div>
            <div><label>赛道退距</label><b>${m.min_track_clear_m}m</b></div>
          </div>
          <div class="org-c-ft">
            <button type="button" class="org-copy" data-copy="${coordTxt}" title="点击复制 WGS84 施工经纬度">WGS84 ${coordTxt}</button>
            <div class="org-c-acts">
              <button type="button" class="org-act" data-fly="inspect" data-code="${code}">俯瞰落位</button>
              <button type="button" class="org-act pri" data-fly="seat" data-code="${code}">座位实看</button>
            </div>
          </div>
        </div>`;
    }).join("");

    this.panel.innerHTML = `
      <div class="org-hd">
        <div>
          <h3>主办方场馆规划台</h3>
          <p>${totalCand.toLocaleString("en-US")} 候选点寻优 · 全 7 座看台 · 官方座位数加权</p>
        </div>
        <button type="button" class="org-x" id="org-close" title="切换到观众选座">×</button>
      </div>
      ${this.modeSwitchHtml()}
      <div class="org-kpis">
        <div><b>${this.flat.length} 块</b><span>推荐总量</span></div>
        <div><b>${Math.round(totalArea)} m²</b><span>总显示面积</span></div>
        <div><b>${minScore}–${maxScore}</b><span>综合评分</span></div>
        <div><b>≥${minClear} m</b><span>最小退距</span></div>
      </div>
      <div class="org-tools">
        <button type="button" class="org-tool ${this.showOverlay ? "on" : ""}" id="org-tg-guides">视线扇区</button>
        <button type="button" class="org-tool" id="org-show-map">适宜度热力图</button>
        <button type="button" class="org-tool" id="org-csv">导出施工 CSV</button>
      </div>
      <div class="org-tabs">${tabsHtml}</div>
      <div class="org-scroll">
        ${standSummaryHtml}
        <div class="org-list">${cardsHtml}</div>
        <details class="org-notes">
          <summary>计算口径与施工要点（点击展开）</summary>
          <ul>
            <li><b>100 分制权重</b>：清晰可读性 34% · 核心赛道零遮挡 20% · 建筑美学与 W 酒店景观留白 20% · 工效学 18% · 17:00 正赛发车日落抗眩光 8%（太阳方位 242°）。</li>
            <li><b>单面 vs 双面</b>：主/西/码头/南/北直道/西直道看台背面无座席，采用<b>单面屏</b>（控风载与功耗）；<b>北看台</b>为 180° U 形环抱看台，内场 2 块屏升级为<b>双面显示</b>。</li>
            <li><b>日落防眩光</b>：标注「防眩光」的 ${sunWarnCnt} 块屏在 17:00 面向西南夕阳，建议选配 ≥6,500 nit 高亮屏并保留顶部防眩光遮阳檐。</li>
            <li><b>数据基准</b>：已基于全部 7 座看台最新官方选座布局按真实座位数加权重新寻优（其中主看台官方不在售，座位数仍为估算；各看台首排与排高参数为估算）。</li>
            <li><b>数量权衡</b>：各看台 1/2/3 屏得分可在上方按看台筛选查看（例如码头看台 2 屏 83.6 分与 3 屏 83.7 分接近，可按预算取舍）。</li>
          </ul>
        </details>
      </div>`;

        this.panel.querySelector("#org-close")!.addEventListener("click", () => this.close());
    this.bindModeSwitch();
    this.panel.querySelector("#org-tg-guides")!.addEventListener("click", () => {
      this.showOverlay = !this.showOverlay;
      this.syncGuideVisibility();
      this.renderPanel();
    });
    this.panel.querySelector("#org-show-map")!.addEventListener("click", () => this.lightbox.classList.remove("hidden"));
    this.panel.querySelector("#org-csv")!.addEventListener("click", () => this.exportCSV());

    this.panel.querySelectorAll<HTMLButtonElement>(".org-tab").forEach((b) => {
      b.addEventListener("click", () => {
        this.filterStand = b.dataset.st!;
        this.selectedCode = null;
        this.syncGuideVisibility();
        this.renderPanel();
        if (this.filterStand === "ALL") this.app.goHome();
        else this.focusStandScreens(this.filterStand);
      });
    });

    this.panel.querySelectorAll<HTMLButtonElement>("button[data-fly]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const item = this.flat.find((x) => x.code === b.dataset.code);
        if (!item) return;
        if (b.dataset.fly === "inspect") this.flyToScreenInspect(item);
        else this.flyToAudienceView(item);
      });
    });

    this.panel.querySelectorAll<HTMLButtonElement>(".org-copy").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const txt = b.dataset.copy!;
        navigator.clipboard?.writeText(txt).catch(() => {});
        const orig = b.textContent;
        b.textContent = "已复制 WGS84 坐标";
        window.setTimeout(() => { b.textContent = orig; }, 1400);
      });
    });
  }
}
