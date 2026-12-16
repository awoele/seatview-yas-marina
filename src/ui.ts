import type { App } from "./app";
import type { LightMode } from "./scene/atmosphere";
import type { Grandstand, Section } from "./types";
import { aisleInfo, nearestSeatByNumber, rowIndexFromLabel, rowLabel, rowNumberRange, seatExists, seatIndexFromNumber, seatNumber, sectionSeatCount, sectionStatus, stepSeat } from "./seats";
import { SESSIONS_SOURCE, clockLabel } from "./sessions";
import { REASON_LABEL, summarizeVisibility, type BlockReason } from "./visibility";
import { sectionHeatKey, topSectionsFromHeatmap } from "./heatmap";
import { generateShareCard, type ShareCardResult } from "./share";
import { cleanPhotoRefs, hasPhotoVerification, listCalibratedPhotos, resolvePhotoCalibration } from "./calibration";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const fmtM = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)}<small>km</small>` : `${Math.round(m)}<small>m</small>`);
const hex = (n: number) => "#" + n.toString(16).padStart(6, "0");

const STAND_BRIEF: Record<string, { hl: string; price: string }> = {
  "YMC-MAIN": { hl: "正对发车格、五红灯龙门架与维修区出口", price: "官网当前未售" },
  "YMC-NORTH": { hl: "180° 环抱 T5 发夹弯 · 全场重刹超车核心", price: "AED 2,595 起" },
  "YMC-WEST": { hl: "1.2 km 长直道末端 · T6/T7 组合重刹弯", price: "AED 3,695 起" },
  "YMC-MARINA": { hl: "俯瞰亚斯游艇港湾与跨赛道 W 酒店", price: "AED 1,995 起" },
  "YMC-SOUTH": { hl: "环抱 T9 高速弯 · 望向游艇码头与 W 酒店", price: "AED 2,095 起" },
  "YMC-NSTRAIGHT": { hl: "T5 出弯长直道起点 · 单层临时看台", price: "AED 2,595 起" },
  "YMC-WSTRAIGHT": { hl: "长直道末端、T6 刹车前 · 单层临时看台", price: "AED 2,395 起" },
};

export class UI {
  private activeShare: ShareCardResult | null = null;
  private renderedCalibKey = "__init__";
  private renderedResultsKey = "";
  private photoStageMode: "off" | "split" | "overlay" = "off";
  private customPhotoUrl: string | null = null;
  private customPhotoName = "";
  private activeSeatTab: "overview" | "segments" | "photos" = "overview";
  private browsingStands = true;
  private lastSelRef: unknown = null;
  constructor(private app: App) {}

  init(): void {
    const app = this.app;
    this.refreshVenueUI();

    $("btn-fpv").addEventListener("click", () => { app.enterFPV(); });
    $("btn-pin").addEventListener("click", () => { app.togglePinCurrent(); });
    $("hud-swap").addEventListener("click", () => { app.swapWithPinned(); });
    $("hud-share").addEventListener("click", () => { void this.openShareModal(); });
    $("hud-photo").addEventListener("click", () => this.togglePhotoCompare());
    $("ps-close").addEventListener("click", () => this.closePhotoStage(true));
    $("ps-mode-btn").addEventListener("click", () => {
      if (this.photoStageMode === "off") return;
      this.setPhotoStageMode(this.photoStageMode === "split" ? "overlay" : "split");
    });
    $<HTMLInputElement>("ps-opacity").addEventListener("input", (e) => {
      const v = parseInt((e.target as HTMLInputElement).value, 10) || 48;
      $("photo-stage").style.setProperty("--ps-op", String(v / 100));
    });
    $<HTMLInputElement>("ps-file").addEventListener("change", (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      if (this.customPhotoUrl) URL.revokeObjectURL(this.customPhotoUrl);
      this.customPhotoUrl = URL.createObjectURL(file);
      this.customPhotoName = file.name;
      this.openCustomPhotoStage();
      (e.target as HTMLInputElement).value = "";
    });
    $("photo-stage").addEventListener("pointerdown", (e) => e.stopPropagation());
    const setBtn = document.getElementById("btn-settings");
    const setPop = document.getElementById("settings-popover");
    setBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = setPop?.classList.toggle("hidden") === false;
      setBtn.classList.toggle("active", open);
      setBtn.setAttribute("aria-expanded", open ? "true" : "false");
    });
    setPop?.addEventListener("pointerdown", (e) => e.stopPropagation());
    document.addEventListener("click", (e) => {
      if (!setPop || setPop.classList.contains("hidden")) return;
      if (!setPop.contains(e.target as Node) && e.target !== setBtn) {
        setPop.classList.add("hidden");
        setBtn?.classList.remove("active");
        setBtn?.setAttribute("aria-expanded", "false");
      }
    });
    document.getElementById("btn-back-stands")?.addEventListener("click", () => {
      this.browsingStands = true;
      this.render();
    });
    document.querySelectorAll<HTMLButtonElement>(".stab").forEach((b) => {
      b.addEventListener("click", () => {
        this.activeSeatTab = b.dataset.stab as "overview" | "segments" | "photos";
        this.renderedResultsKey = "";
        this.renderResults();
      });
    });
    $("btn-open-top5").addEventListener("click", () => {
      if (!app.opts.heatmap) app.setOption("heatmap", true);
      else app.setOption("heatmap", false);
    });
    $("share-close").addEventListener("click", () => this.closeShareModal());
    $("share-backdrop").addEventListener("click", () => this.closeShareModal());
    $("share-copy").addEventListener("click", () => { void this.copyShareUrl(); });
    $("share-download").addEventListener("click", () => this.downloadShareCard());
    $("share-native").addEventListener("click", () => { void this.nativeShare(); });
    $("photo-submit-close").addEventListener("click", () => this.closePhotoSubmitModal());
    $("photo-submit-backdrop").addEventListener("click", () => this.closePhotoSubmitModal());
    $("sub-copy-btn").addEventListener("click", () => { void this.copyPhotoSubmission(); });
    $("photo-submit-form").addEventListener("submit", (e) => { e.preventDefault(); this.mailPhotoSubmission(); });
    $("onboard-close").addEventListener("click", () => this.dismissOnboarding());
    $("calib-banner").addEventListener("pointerdown", (e) => e.stopPropagation());
    $("btn-home").addEventListener("click", () => { if (app.mode === "fpv") app.exitFPV(); else app.goHome(); });
    $("btn-exit").addEventListener("click", () => app.exitFPV());
    $("zoom-in").addEventListener("click", () => app.fpv.setFov(app.fpv.fov / 1.35));
    $("zoom-out").addEventListener("click", () => app.fpv.setFov(app.fpv.fov * 1.35));

    // 右上角光影、赛道着色与看台热力控制栏
    document.querySelectorAll<HTMLButtonElement>("[data-light]").forEach((b) => {
      b.addEventListener("click", () => app.setOption("lightMode", b.dataset.light as LightMode));
    });
    document.querySelectorAll<HTMLButtonElement>("[data-tmode]").forEach((b) => {
      b.addEventListener("click", () => app.setOption("trackMode", b.dataset.tmode as "vis" | "speed"));
    });
    document.querySelectorAll<HTMLButtonElement>("[data-spd]").forEach((b) => {
      b.addEventListener("click", () => {
        if (!app.opts.replay) app.setOption("replay", true);
        app.setOption("speedScale", parseFloat(b.dataset.spd!));
      });
    });
    $("btn-follow-car").addEventListener("click", () => app.setOption("followCar", !app.opts.followCar));
    $("hud-track-car").addEventListener("click", () => app.setOption("trackCar", !app.opts.trackCar));
    $("btn-heatmap").addEventListener("click", () => app.setOption("heatmap", !app.opts.heatmap));
    $("btn-sound").addEventListener("click", () => {
      app.sound.toggle();
      this.render();
    });

    for (const id of ["heads", "highlight", "roof", "replay"] as const) {
      const el = $<HTMLInputElement>("tg-" + id);
      el.checked = app.opts[id];
      el.addEventListener("change", () => app.setOption(id, el.checked));
    }
    $<HTMLSelectElement>("row-select").addEventListener("change", (e) => {
      const s = app.sel; if (!s) return;
      app.select(s.stand, s.sec, parseInt((e.target as HTMLSelectElement).value, 10), s.seat);
    });
    $<HTMLInputElement>("seat-input").addEventListener("change", (e) => {
      const s = app.sel; if (!s) return;
      const v = parseInt((e.target as HTMLInputElement).value, 10);
      if (Number.isFinite(v)) app.select(s.stand, s.sec, s.row, nearestSeatByNumber(s.sec, s.row, v));
    });
    document.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((b) => b.addEventListener("click", () => {
      const s = app.sel; if (!s) return;
      const [k, d] = b.dataset.step!.split(":");
      const dv = parseInt(d, 10);
      if (k === "row") app.select(s.stand, s.sec, s.row + dv, s.seat);
      else app.select(s.stand, s.sec, s.row, stepSeat(s.sec, s.row, s.seat, dv));
    }));
    $("direct-form").addEventListener("submit", (e) => { e.preventDefault(); this.directInput(); });
    $("panel-handle").addEventListener("click", () => $("panel").classList.toggle("collapsed"));
    $("peek").addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      if (t.classList.contains("go")) { app.enterFPV(); return; }
      if (t.classList.contains("sh")) { void this.openShareModal(); return; }
      $("panel").classList.toggle("collapsed");
    });
    app.listeners.push(() => this.render());
    app.hudListeners.push(() => this.renderHUD());
    app.venueListeners.push(() => this.refreshVenueUI());
    this.render();
  }

  refreshVenueUI(): void {
    const app = this.app;
    document.title = "看台视界 SeatView · 亚斯码头赛道高还原 3D 选座与大屏规划";

    $<HTMLInputElement>("direct-input").value = "";
    $("direct-msg").textContent = "";
    $<HTMLInputElement>("direct-input").placeholder = `输入座位号，如 ${this.exampleSeatCode()}`;
    $("tg-replay-wrap").classList.toggle("hidden", !app.player);
    this.renderVenueList();
    this.renderStandList();
    this.renderCredits();
  }

  private renderVenueList(): void {
    const app = this.app;
    const wrap = document.getElementById("venue-block");
    const list = document.getElementById("venue-list");
    const cnt = document.getElementById("venue-count");
    const venues = app.catalog?.venues ?? [];
    if (cnt) cnt.textContent = venues.length > 0 ? `已接入 ${venues.length} 座` : "";
    if (!wrap || !list) return;
    if (venues.length <= 1) { wrap.classList.add("hidden"); return; }
    wrap.classList.remove("hidden");
    list.innerHTML = "";
    const curId = app.ds.venue?.id ?? app.catalog?.default_venue;
    for (const v of venues) {
      const b = document.createElement("button");
      b.className = "venue-card" + (v.id === curId ? " active" : "");
      b.dataset.venue = v.id;
      b.innerHTML = `<span class="v-nm">${esc(v.short_name)}</span>${v.event_badge ? `<span class="v-tag${v.id !== "sic" ? " hot" : ""}">${esc(v.event_badge)}</span>` : ""}<span class="v-sub">${esc(v.event_info ?? v.location)}</span>`;
      b.addEventListener("click", () => { void app.switchVenue(v); });
      list.appendChild(b);
    }
  }

  exampleSeatCode(): string {
    const st = this.app.ds.stands.grandstands[0];
    const sec = st?.sections[Math.min(1, (st?.sections.length ?? 1) - 1)];
    if (!sec) return "9C-5-12";
    return `${sec.id}-${rowLabel(sec, Math.min(4, sec.rows - 1))}-${Math.min(12, sec.seats_per_row)}`;
  }

  private directInput(): void {
    const app = this.app;
    const raw = $<HTMLInputElement>("direct-input").value.trim().toUpperCase();
    const msg = $("direct-msg");
    const parts = raw.split(/[\s\-—_/,，·区排座号]+/).filter(Boolean);
    const eg = this.exampleSeatCode();
    if (parts.length < 3) { msg.textContent = `格式：区-排-座，例如 ${eg}`; return; }
    const seatS = parts[parts.length - 1];
    const rowS = parts[parts.length - 2];
    const secId = parts.slice(0, -2).join("-");
    const norm = (x: string) => x.replace(/-/g, "").toUpperCase();
    let found: { st: Grandstand; sec: Section } | null = null;
    const scope = app.sel ? [app.sel.stand, ...app.ds.stands.grandstands.filter((g) => g !== app.sel!.stand)] : app.ds.stands.grandstands;
    for (const st of scope) {
      const sec = st.sections.find((s) => s.id.toUpperCase() === secId || norm(s.id) === norm(secId));
      if (sec) { found = { st, sec }; break; }
    }
    if (!found) { msg.textContent = `找不到分区“${secId}”`; return; }
    const r = rowIndexFromLabel(found.sec, rowS);
    const seat = parseInt(seatS, 10);
    if (r < 0 || r >= found.sec.rows) { msg.textContent = `${found.sec.id} 区共 ${found.sec.rows} 排`; return; }
    const idx = Number.isFinite(seat) ? seatIndexFromNumber(found.sec, r, seat) : -1;
    if (idx < 0 || !seatExists(found.sec, r, idx)) {
      const [lo, hi] = rowNumberRange(found.sec, r);
      msg.textContent = `${found.sec.id} 区 ${rowLabel(found.sec, r)} 排没有 ${seatS} 号座（本排座位号 ${lo}–${hi}）`;
      return;
    }
    msg.textContent = "";
    app.select(found.st, found.sec, r, idx, app.sel?.stand !== found.st);
  }

  private renderStandList(): void {
    const app = this.app;
    const list = $("stand-list");
    list.innerHTML = "";
    const seatTotals = app.ds.stands.grandstands.map((g) => g.sections.reduce((a, s) => a + sectionSeatCount(s), 0));
    const maxSeats = Math.max(...seatTotals, 1);
    let cardNo = 0;
    for (const st of app.ds.stands.grandstands) {
      const seats = st.sections.reduce((a, s) => a + sectionSeatCount(s), 0);
      const exact = st.sections.every((s) => !!s.row_ranges);
      const brief = STAND_BRIEF[st.id];
      const b = document.createElement("button");
      b.className = "stand-card";
      b.dataset.id = st.id;
      b.style.setProperty("--i", String(cardNo++));
      b.style.setProperty("--cap", String(Math.round((seats / maxSeats) * 100)) + "%");
      b.innerHTML = `
        <div class="sc-top">
          <span class="sc-nm">${esc(st.name.replace(/（.*）/, ""))}</span>
          <span class="sc-badge ${exact ? "off" : "est"}">${exact ? "官方座位" : "估算"}</span>
        </div>
        ${brief ? `<div class="sc-hl">${esc(brief.hl)}</div>` : ""}
        <div class="sc-meta">
          <span class="sc-price">${esc(brief?.price ?? "")}</span>
          <span>${st.sections.length} 区 · ${exact ? "" : "约 "}${seats.toLocaleString()} 座</span>
        </div>
        <div class="sc-cap" title="容量占比（相对最大看台）"><i></i></div>`;
      b.addEventListener("click", () => {
        this.browsingStands = false;
        app.selectStand(st);
        if (app.mode === "fpv") app.enterFPV(false);
      });
      list.appendChild(b);
    }
  }

  private renderCredits(): void {
    $("credits").innerHTML = `<span>模拟结果，仅供参考 · © OpenStreetMap contributors · <button id="footer-submit-photo" type="button" class="credit-link">提交我的座位照片</button></span>`;
    document.getElementById("footer-submit-photo")?.addEventListener("click", () => this.openPhotoSubmitModal());
  }

  render(): void {
    const app = this.app;
    if (app.sel) this.dismissOnboarding();
    document.body.classList.toggle("fpv", app.mode === "fpv" || app.flyingToFPV);
    document.body.classList.toggle("night", app.opts.lightMode === "night");
    $("fpv-hud").classList.toggle("hidden", app.mode !== "fpv");
    this.syncCalibBanner();

    // 同步右上角工具栏激活状态
    document.querySelectorAll<HTMLButtonElement>("[data-light]").forEach((b) => {
      b.classList.toggle("active", b.dataset.light === app.opts.lightMode);
    });
    document.querySelectorAll<HTMLButtonElement>("[data-tmode]").forEach((b) => {
      b.classList.toggle("active", b.dataset.tmode === app.opts.trackMode);
    });
    document.querySelectorAll<HTMLButtonElement>("[data-spd]").forEach((b) => {
      b.classList.toggle("active", Math.abs(parseFloat(b.dataset.spd!) - app.opts.speedScale) < 0.01);
    });
    const followBtn = $("btn-follow-car");
    followBtn.classList.toggle("active", app.opts.followCar);
    followBtn.classList.toggle("hidden", app.mode === "fpv" || app.flyingToFPV);
    const trackCarBtn = $("hud-track-car");
    trackCarBtn.classList.toggle("active", app.opts.trackCar);
    trackCarBtn.textContent = app.opts.trackCar ? "转头追车：开" : "转头追车";
    const heatBtn = $("btn-heatmap");
    heatBtn.classList.toggle("active", app.opts.heatmap);
    heatBtn.classList.toggle("hidden", app.mode === "fpv" || app.flyingToFPV);
    const soundBtn = $("btn-sound");
    soundBtn.classList.toggle("active", app.sound.enabled);
    soundBtn.setAttribute("aria-pressed", app.sound.enabled ? "true" : "false");
    soundBtn.textContent = app.sound.enabled ? "现场音效" : "音效：关";
    $("btn-home").classList.toggle("hidden", app.mode === "fpv" || app.flyingToFPV);
    $("btn-exit").classList.toggle("hidden", app.mode !== "fpv");
    const mapLegend = $("map-legend");
    const legParts: string[] = [];
    if (app.opts.heatmap && app.mode === "overview") {
      if (app.heatmapProgress) {
        const pct = Math.round((app.heatmapProgress.done / Math.max(1, app.heatmapProgress.total)) * 100);
        legParts.push(`<span>正在按排计算视野热力 <b>${pct}%</b>…</span>`);
      } else if (app.heatmapData) {
        const hm = app.heatmapData;
        const minKm = (hm.venueMinLen / 1000).toFixed(2);
        const maxKm = (hm.venueMaxLen / 1000).toFixed(2);
        const minPct = Math.round((hm.venueMinLen / hm.lapLength) * 100);
        const maxPct = Math.round((hm.venueMaxLen / hm.lapLength) * 100);
        let secRangeTag = "";
        if (app.sel) {
          const st = hm.byKey.get(sectionHeatKey(app.sel.stand.id, app.sel.sec.id));
          if (st) {
            secRangeTag = ` · <b>${esc(app.sel.sec.id)} 区 ${(st.minLen / 1000).toFixed(2)}～${(st.maxLen / 1000).toFixed(2)} km</b>`;
          }
        }
        legParts.push(`<span>看台热力 <b>${minKm} km (${minPct}%)</b> <i class="grad-heat"></i> <b>${maxKm} km (${maxPct}%)</b>${secRangeTag}</span>`);
      } else {
        legParts.push(`<span>看台视野热力准备中…</span>`);
      }
    }
    if (app.opts.trackMode === "speed") {
      legParts.push(`<span><i class="sw" style="background:#e02828"></i>重刹超车区 <i class="sw" style="background:#22a67a"></i>慢弯 <i class="sw" style="background:#ff8c1a"></i>全油门高速段</span>`);
    }
    mapLegend.innerHTML = legParts.join(`<span class="sep">·</span>`);
    mapLegend.classList.toggle("hidden", legParts.length === 0);
    this.renderHeatmapTop5();
    $<HTMLInputElement>("tg-replay").checked = app.opts.replay;

    const canSwap = !!(
      app.pinned &&
      app.sel &&
      !(app.pinned.stand === app.sel.stand && app.pinned.sec === app.sel.sec && app.pinned.row === app.sel.row && app.pinned.seat === app.sel.seat)
    );
    $("hud-swap").classList.toggle("hidden", app.mode !== "fpv" || !canSwap);
    if (canSwap && app.pinned) $("hud-swap").textContent = `⇄ ${app.pinned.title}`;

    document.querySelectorAll<HTMLElement>(".stand-card").forEach((b) => b.classList.toggle("active", b.dataset.id === app.sel?.stand.id));
    const sel = app.sel;
    if (sel && sel !== this.lastSelRef) {
      this.browsingStands = false;
      this.lastSelRef = sel;
    }
    if (!sel) {
      this.browsingStands = true;
      this.lastSelRef = null;
    }
    const showSeat = !!sel && !this.browsingStands;
    document.getElementById("stands-view")?.classList.toggle("hidden", showSeat);
    document.getElementById("seat-block")?.classList.toggle("hidden", !showSeat);
    if (sel) this.renderPicker();
    this.renderResults();
    this.renderHUD();
    const v = app.vis;
    const curVenueShort = app.ds.venue?.short_name ?? app.ds.track.name;
    $("peek").innerHTML = sel && v
      ? `<span>${esc(sel.sec.id)} 区 ${esc(rowLabel(sel.sec, sel.row))} 排 ${seatNumber(sel.sec, sel.row, sel.seat)} 座 · 近景 <b>${Math.round(v.nearLength)} m</b></span><button class="sh" type="button">分享</button><button class="go" type="button">座位视角</button>`
      : `<span>${esc(curVenueShort)} · 点击看台或上拉选座 ↑</span>`;
  }

  private renderHeatmapTop5(): void {
    const app = this.app;
    const box = $("heatmap-panel");
    const topBtn = $("btn-open-top5");
    topBtn.classList.toggle("active", app.opts.heatmap);
    topBtn.textContent = app.opts.heatmap ? "收起热力 Top 5" : "视野最佳 Top 5";
    if (!app.opts.heatmap) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    if (app.heatmapProgress || !app.heatmapData) {
      const done = app.heatmapProgress?.done ?? 0;
      const tot = app.heatmapProgress?.total ?? 1;
      const pct = Math.round((done / Math.max(1, tot)) * 100);
      box.innerHTML = `
        <div class="hm-prog-txt">正在按前/中/后排细化计算全场看台视野… <b>${pct}%</b></div>
        <div class="hm-prog-bar"><i style="width:${pct}%"></i></div>`;
      return;
    }
    const hm = app.heatmapData;
    const canStandScope = !!app.sel;
    const effScope = canStandScope ? app.heatmapScope : "venue";
    const topList = topSectionsFromHeatmap(hm, effScope === "stand" && app.sel ? app.sel.stand : null, 5);
    const minKm = (hm.venueMinLen / 1000).toFixed(2);
    const maxKm = (hm.venueMaxLen / 1000).toFixed(2);
    box.innerHTML = `
      <div class="hm-hd">
        <span>视野最佳 Top 5</span>
        <div class="hm-tabs">
          <button type="button" data-hmscope="venue" class="${effScope === "venue" ? "active" : ""}">全场</button>
          <button type="button" data-hmscope="stand" class="${effScope === "stand" ? "active" : ""}" ${canStandScope ? "" : "disabled"}>${canStandScope ? esc(app.sel!.stand.name.replace(/（.*）/, "")) : "当前看台"}</button>
        </div>
      </div>
      <div class="hm-scale"><span>${minKm} km</span><i class="grad-heat"></i><span>${maxKm} km（按排着色）</span></div>
      <div class="hm-list">
        ${topList.map((it, idx) => {
          const rStr = rowLabel(it.sec, it.bestRow);
          const isCur = app.sel?.stand === it.stand && app.sel?.sec === it.sec;
          return `<button type="button" class="hm-item${isCur ? " active" : ""}" data-topidx="${idx}">
            <span class="rk">${idx + 1}</span>
            <span class="info">
              <b>${esc(it.stand.name.replace(/（.*）/, ""))} · ${esc(it.sec.id)} 区</b>
              <small>推荐 ${esc(rStr)} 排 ${seatNumber(it.sec, it.bestRow, it.bestSeat)} 座 · 本区 ${(it.minLen / 1000).toFixed(2)}～${(it.maxLen / 1000).toFixed(2)} km</small>
            </span>
            <span class="val">${(it.bestLen / 1000).toFixed(2)} km<small>${it.bestPct.toFixed(1)}%</small></span>
          </button>`;
        }).join("")}
      </div>`;
    box.querySelectorAll<HTMLButtonElement>("[data-hmscope]").forEach((b) => {
      b.addEventListener("click", () => {
        app.heatmapScope = b.dataset.hmscope as "venue" | "stand";
        this.renderHeatmapTop5();
      });
    });
    box.querySelectorAll<HTMLButtonElement>("[data-topidx]").forEach((b) => {
      b.addEventListener("click", () => {
        const it = topList[parseInt(b.dataset.topidx!, 10)];
        if (it) app.select(it.stand, it.sec, it.bestRow, it.bestSeat, true);
      });
    });
  }

  private renderPicker(): void {
    const app = this.app;
    const { stand, sec, row, seat } = app.sel!;
    const chips = $("section-chips");
    chips.innerHTML = "";
    chips.classList.toggle("has-active", !!sec);
    for (const s of stand.sections) {
      const b = document.createElement("button");
      b.className = "chip" + (s === sec ? " active" : "");
      const col = app.stands.find((m) => m.stand === stand)?.sectionColor.get(s.id) ?? 0x888888;
      b.innerHTML = `<i style="background:${hex(col)}"></i>${esc(s.id)}`;
      b.addEventListener("click", () => app.select(stand, s, Math.min(row, s.rows - 1), Math.min(seat, s.seats_per_row - 1)));
      chips.appendChild(b);
    }
    const rs = $<HTMLSelectElement>("row-select");
    if (rs.dataset.sec !== stand.id + "/" + sec.id) {
      rs.innerHTML = Array.from({ length: sec.rows }, (_, r) => `<option value="${r}">${esc(rowLabel(sec, r))}</option>`).join("");
      rs.dataset.sec = stand.id + "/" + sec.id;
    }
    rs.value = String(row);
    const si = $<HTMLInputElement>("seat-input");
    const [noLo, noHi] = rowNumberRange(sec, row);
    si.min = String(noLo);
    si.max = String(noHi);
    si.value = String(seatNumber(sec, row, seat));
    const eye = app.vis?.eye;
    const tierTxt = sec.tier ? `<span class="tier-tag">${esc(sec.tier)}</span>` : "";
    const standBadge = document.getElementById("seat-stand-badge");
    if (standBadge) standBadge.textContent = stand.name.replace(/（.*）/, "");
    const ai = aisleInfo(stand, sec, row, seat);
    const stairParts: string[] = [];
    if (ai) {
      stairParts.push(`<span>本排 <b>${ai.rowSeats}</b> 座</span>`);
      const side = (n: number | null, name: string) => (n === null ? "" : n === 0 ? `${name}紧邻楼梯` : `${name}隔 ${n} 座到楼梯`);
      const opts = [side(ai.right, "右手边"), side(ai.left, "左手边")].filter(Boolean);
      if (opts.length) {
        const nearest = ai.right !== null && (ai.left === null || ai.right <= ai.left) ? opts[0] : opts[opts.length - 1];
        stairParts.push(`<span title="面向赛道时的左右；按官方选座图上的过道位置数出">最近楼梯：<b>${nearest}</b></span>`);
      }
    }
    $("seat-info").innerHTML = `
      <div class="row"><span class="code">${esc(sec.id)} 区 · ${esc(rowLabel(sec, row))} 排 · ${seatNumber(sec, row, seat)} 座</span>${tierTxt}</div>
      <div>${sec.row_ranges ? `共 ${sec.rows} 排 · ${sectionSeatCount(sec)} 座（官方选座数据）` : `共 ${sec.rows} 排 × ${sec.seats_per_row} 座（估算）`}${eye ? ` · 视线高 <b>${eye[2].toFixed(1)} m</b>` : ""}</div>
      ${stairParts.length ? `<div class="seat-facts">${stairParts.join("")}</div>` : ""}`;

    const isPinnedSame = !!(
      app.pinned &&
      app.pinned.stand === stand &&
      app.pinned.sec === sec &&
      app.pinned.row === row &&
      app.pinned.seat === seat
    );
    ($("btn-fpv") as HTMLButtonElement).textContent = app.mode === "fpv" ? "已在座位实景" : "进入 360° 座位实景";
    ($("btn-pin") as HTMLButtonElement).textContent = isPinnedSame ? "取消对比" : app.pinned ? "替换对比基准" : "加入对比";

    const cbox = $("compare-box");
    if (!app.pinned) {
      cbox.classList.add("hidden");
    } else if (isPinnedSame) {
      cbox.classList.remove("hidden");
      cbox.innerHTML = `<div class="cmp-tip">已固定 <b>${esc(app.pinned.title)}</b> 为对比基准，再点选任意其他看台或座位即可对比视野差值并一键并排看实景。</div>`;
    } else {
      cbox.classList.remove("hidden");
      const p = app.pinned;
      // 第二轮：对比以 400 m 内可见长度为准（全圈长度含远处细线，仅作参考）
      const curLen = app.vis ? app.vis.nearLength : 0;
      const dLen = Math.round(curLen - p.nearLength);
      const dTime = +(app.lapVisibleTime - p.lapVisibleTime).toFixed(1);
      const fmtDelta = (n: number, unit: string) =>
        `<b class="${n > 0 ? "pos" : n < 0 ? "neg" : ""}">${n > 0 ? "+" : ""}${n} ${unit}</b>`;
      cbox.innerHTML = `
        <div class="cmp-hd"><span>对比基准：<b>${esc(p.standName)} ${esc(p.title)}</b></span><button id="cmp-clear" type="button" aria-label="关闭对比">×</button></div>
        <div class="cmp-grid">
          <div><span>近景可见差（400 m 内）</span>${fmtDelta(dLen, "m")}</div>
          <div><span>单圈看车差</span>${fmtDelta(dTime, "s")}</div>
        </div>
        <div class="cmp-actions">
          <button id="cmp-split" type="button" class="cmp-split-btn">双座并排 3D 对比</button>
          <button id="cmp-swap" type="button" class="cmp-swap-btn">切到 ${esc(p.title)}</button>
        </div>`;
      document.getElementById("cmp-clear")?.addEventListener("click", () => app.clearPinned());
      document.getElementById("cmp-split")?.addEventListener("click", () => app.enterCompareFPV());
      document.getElementById("cmp-swap")?.addEventListener("click", () => app.swapWithPinned());
    }
  }

  private renderResults(): void {
    const app = this.app;
    const v = app.vis;
    const box = $("results");
    document.querySelectorAll<HTMLButtonElement>(".stab").forEach((b) => {
      b.classList.toggle("active", b.dataset.stab === this.activeSeatTab);
    });
    if (!v || !app.sel) {
      this.renderedResultsKey = "";
      box.innerHTML = `<div class="hint">选好座位后，这里显示可见赛道总长、大屏清晰度、日照遮荫与路段分布。</div>`;
      return;
    }
    const rKey = [
      this.activeSeatTab,
      app.ds.venue?.id ?? "",
      app.sel.stand.id,
      app.sel.sec.id,
      app.sel.row,
      app.sel.seat,
      Math.round(v.visibleLength),
      Math.round(v.nearLength),
      app.opts.heads ? 1 : 0,
      app.opts.roof ? 1 : 0,
      app.opts.trackMode,
      app.activeCalib?.photo.id ?? "",
    ].join("|");
    if (rKey === this.renderedResultsKey) return;
    this.renderedResultsKey = rKey;
    const pct = (v.visibleLength / v.lapLength) * 100;
    const summaryTxt = summarizeVisibility(app.ds, v, app.lapVisibleTime);
    this.syncSocialMeta(summaryTxt);
    const segs = v.segments.slice(0, 8).map((s) => `
      <div class="seg vis"><span class="rng">${esc(s.startLabel)} → ${esc(s.endLabel)}</span><span class="len">${Math.round(s.length)} m</span>
      <span class="cs">${s.corners.length ? "经过 " + s.corners.join("、") : "直道段"}${s.fenceLength > 0 ? ` · 含围网 ${Math.round(s.fenceLength)} m` : ""}</span></div>`).join("");
    const more = v.segments.length > 8 ? `<div class="hint">另有 ${v.segments.length - 8} 段较短可见片段</div>` : "";
    const fenceBlock = v.fenceSegments.length ? `<div class="subh">隔网可见（${Math.round(v.fenceLength)} m）</div>` + v.fenceSegments.slice(0, 6).map((s) => `
      <div class="seg fence"><span class="rng">${esc(s.startLabel)} → ${esc(s.endLabel)}</span><span class="len">${Math.round(s.length)} m</span></div>`).join("") : "";
    const reasons = (Object.entries(v.reasonLength) as [BlockReason, number][]).sort((a, b) => b[1] - a[1])
      .map(([k, m]) => `<div class="kv"><span>${REASON_LABEL[k]}</span><b>${Math.round(m)} m</b></div>`).join("");
    const corners = app.ds.track.corners.map((c) => `<span class="${v.cornersSeen.includes(c.id) ? "on" : ""}">${esc(c.id)}</span>`).join("");
    const lapLine = app.player ? `<div class="kv"><span>单圈看车时长</span><b>${app.lapVisibleTime.toFixed(1)} s / ${app.player.duration.toFixed(1)} s</b></div>` : "";

    // P1-1：现场实拍视角与一键实拍对照（原图仅通过外链查看，不嵌入、不转存）
    const { stand, sec } = app.sel;
    const minConf = sectionStatus(stand, sec);
    const verifiedPhoto = hasPhotoVerification(app.ds, stand.id, sec.id);
    const confPlain = this.describeDataConfidence(stand, sec, minConf, verifiedPhoto);
    const dataNoteBlock = `
      <details class="data-note">
        <summary class="data-note-sum">
          <span>数据来源与估算说明</span>
          ${verifiedPhoto ? `<em class="calib-verified">已对照实拍</em>` : ""}
        </summary>
        <div class="data-note-body">
          <p>${esc(confPlain)}</p>
          <button id="btn-submit-photo" type="button" class="submit-photo-btn">提交我的座位实拍照片</button>
        </div>
      </details>`;

    const speedLegend = app.opts.trackMode === "speed"
      ? `<div class="legend"><span><i style="background:#e02828"></i>重刹超车区</span><span><i style="background:#22a67a"></i>中低速弯</span><span><i style="background:#ff9f1a"></i>全速直道</span></div>`
      : `<div class="legend"><span><i style="background:#ff5a1f"></i>可见</span><span><i style="background:#f2b01e"></i>隔网可见</span><span><i style="background:#3a3f48"></i>遮挡</span><span style="margin-left:auto;font-family:var(--mono)">共 ${v.segments.length} 段</span></div>`;

    if (this.activeSeatTab === "overview") {
      const scrMain = app.screenInfo?.visible ? `${app.screenInfo.distM} m` : "无正对";
      const scrSub = app.screenInfo?.visible ? `偏角 ${app.screenInfo.angleDeg}°` : "可看其他屏";
      const sunMain = app.sunInfo?.shadedByRoof ? "遮荫" : app.sunInfo?.sunInEyes ? "迎光" : "日晒";
      const sunSub = app.sunInfo?.label.replace(/（.*）/, "") ?? "17:00 发车";
      const ss = this.app.sessionSun;
      const txtMap: Record<string, string> = { sun: "日晒", glare: "迎光", shade: "遮荫", night: "日落后" };
      const sessHtml = ss
        ? `<div class="sess-sun" title="${SESSIONS_SOURCE}；太阳位置按天文公式计算，顶棚按平面近似"><span class="lb">5 个官方场次日照变化（${SESSIONS_SOURCE}）</span>${ss.map((x) =>
            `<i class="s-${x.start}"><span>${x.session.day}${x.session.name} ${clockLabel(x.session.start)}</span><b>${txtMap[x.start]}${x.end !== x.start ? `→${txtMap[x.end]}` : ""}</b></i>`).join("")}</div>`
        : "";
      box.innerHTML = `
        <div class="kpi-3">
          <div class="kpi-tile"><span class="k" title="视线 400 m 以内、未被看台/建筑/树木/灯塔等遮挡的赛道长度">近景可见（400 m 内）</span><span class="v accent">${fmtM(v.nearLength)}</span><span class="s" title="全圈可见长度含 400 m 以外的远处细线，只作参考上限">全圈参考上限 ${fmtM(v.visibleLength)} · ${pct.toFixed(1)}%</span></div>
          <div class="kpi-tile"><span class="k">正对大屏</span><span class="v">${esc(scrMain)}</span><span class="s">${esc(scrSub)}</span></div>
          <div class="kpi-tile"><span class="k">正赛发车</span><span class="v sm">${esc(sunMain)}</span><span class="s">${esc(sunSub)}</span></div>
        </div>
        <div class="lap-wrap"><canvas id="lap-canvas"></canvas>${speedLegend}</div>
        <div class="subh">可见弯道（亮色为该座位可见）</div>
        <div class="corners">${corners}</div>
        ${sessHtml}
        <div class="summary-card">
          <p class="summary-text">${esc(summaryTxt)}</p>
          <button id="btn-share-panel" type="button" class="share-inline-btn">生成分享卡片与直达链接</button>
        </div>
        ${dataNoteBlock}`;
      document.getElementById("btn-share-panel")?.addEventListener("click", () => { void this.openShareModal(); });
      document.getElementById("btn-submit-photo")?.addEventListener("click", () => this.openPhotoSubmitModal());
      this.syncCalibBanner();
      this.drawLap();
      return;
    }

    if (this.activeSeatTab === "segments") {
      box.innerHTML = `
        <div class="subh">视距与看车时长</div>
        <div class="kv"><span>最近 / 最远可见点</span><b>${Math.round(v.nearestDist)} m / ${Math.round(v.farthestDist)} m</b></div>
        ${lapLine}
        <div class="subh">可见赛道分段</div>
        ${segs || `<div class="hint">当前位置视线受阻</div>`}${more}
        ${fenceBlock}
        <div class="subh">遮挡来源分布</div>
        ${reasons || `<div class="hint">无显著遮挡</div>`}`;
      this.syncCalibBanner();
      return;
    }

    // photos tab：站内 CC 并排实拍（带缩略图）+ 上传本地照片 + 外链实拍
    const ccCalibs = listCalibratedPhotos(app.ds).filter((c) => !!c.localImage);
    const extPhotos = (app.ds.photos?.photos ?? []).filter((p) => p.grandstand_id === app.sel!.stand.id && !p.local_image && /^https?:\/\//.test(p.page_url));
    const ccCards = ccCalibs.map((c) => {
      const sameStand = c.stand.id === stand.id;
      return `<div class="photo-card">
        <div class="photo-thumb" data-calibid="${esc(c.photo.id)}">
          <img src="${esc(c.localImage)}" alt="${esc(c.title)}" />
          <span class="pt-tag">${sameStand ? "当前看台 · " : ""}左实拍右 3D 并排</span>
        </div>
        <div class="photo-card-body">
          <div class="photo-top">
            <span class="rng">${esc(c.title)}</span>
            <button type="button" class="calib-go-btn pri" data-calibid="${esc(c.photo.id)}">并排对照</button>
          </div>
          <span class="cs">${esc(c.refsClean)}</span>
        </div>
      </div>`;
    }).join("");
    const extItems = extPhotos.map((p) => {
      const calib = resolvePhotoCalibration(app.ds, p);
      const locLabel = calib ? `${calib.sec.id} 区 ${rowLabel(calib.sec, calib.row)} 排` : p.section ? `${p.section} 区` : stand.name.replace(/（.*）/, "");
      return `<div class="seg photo-item">
        <div class="photo-top">
          <span class="rng">${esc(locLabel)}</span>
          <span class="photo-btns">
            ${calib ? `<button type="button" class="calib-go-btn" data-calibid="${esc(p.id)}">定位同机位</button>` : ""}
            <a class="photo-ext-link" data-photoid="${esc(p.id)}" href="${esc(p.page_url)}" target="_blank" rel="noopener noreferrer">${p.year ?? "原帖"} ↗</a>
          </span>
        </div>
        <span class="cs">${esc(cleanPhotoRefs(p.visible_refs))}</span>
        <div class="photo-ext-fallback hidden" data-fallback-for="${esc(p.id)}"></div>
      </div>`;
    }).join("");
    box.innerHTML = `
      <button type="button" id="btn-tab-upload" class="upload-inline">上传我的现场照片，与当前座位并排对照</button>
      <div class="subh">内置 CC 授权实拍（点击直接左右分屏检验模型）</div>
      <div class="photo-grid">${ccCards}</div>
      ${extItems ? `<div class="subh">当前看台公开实拍外链</div>${extItems}` : ""}
      ${dataNoteBlock}`;
    document.getElementById("btn-tab-upload")?.addEventListener("click", () => {
      if (app.mode !== "fpv") app.enterFPV(false);
      document.getElementById("ps-file")?.click();
    });
    document.getElementById("btn-submit-photo")?.addEventListener("click", () => this.openPhotoSubmitModal());
    box.querySelectorAll<HTMLElement>("[data-calibid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.dataset.calibid!;
        const ph = (app.ds.photos?.photos ?? []).find((x) => x.id === pid);
        if (!ph) return;
        const calib = resolvePhotoCalibration(app.ds, ph);
        if (calib) app.enterPhotoCalibration(calib);
      });
    });
    box.querySelectorAll<HTMLAnchorElement>(".photo-ext-link[data-photoid]").forEach((link) => {
      link.addEventListener("click", () => {
        const pid = link.dataset.photoid!;
        const ph = (app.ds.photos?.photos ?? []).find((x) => x.id === pid);
        if (!ph) return;
        void this.copyPlainText(ph.page_url);
        const fb = box.querySelector<HTMLElement>(`[data-fallback-for="${CSS.escape(pid)}"]`);
        if (fb) {
          fb.classList.remove("hidden");
          fb.innerHTML = `<span>${esc(this.extLinkHint(ph.page_url))}</span><input readonly value="${esc(ph.page_url)}" aria-label="原帖链接" />`;
          fb.querySelector("input")?.addEventListener("click", (ev) => (ev.currentTarget as HTMLInputElement).select());
        }
      });
    });
    this.syncCalibBanner();
  }

  private syncSocialMeta(summary: string): void {
    const app = this.app;
    if (!app.sel) return;
    const vName = app.ds.venue?.name ?? app.ds.track.name;
    const { stand, sec, row, seat } = app.sel;
    const title = `${vName} ${stand.name} ${sec.id}区${rowLabel(sec, row)}排${seatNumber(sec, row, seat)}座 · 看台视界`;
    document.querySelector('meta[property="og:title"]')?.setAttribute("content", title);
    document.querySelector('meta[name="twitter:title"]')?.setAttribute("content", title);
    document.querySelector('meta[property="og:description"]')?.setAttribute("content", summary);
    document.querySelector('meta[name="twitter:description"]')?.setAttribute("content", summary);
    document.querySelector('meta[name="description"]')?.setAttribute("content", summary);
  }

  async openShareModal(): Promise<void> {
    if (!this.app.sel || !this.app.vis) return;
    this.app.sound.playShutter();
    const modal = $("share-modal");
    modal.dataset.ready = "0";
    $("share-toast").textContent = "正在渲染 1080×1350 高清分享卡片…";
    modal.classList.remove("hidden");
    await new Promise((r) => setTimeout(r, 16));
    if (this.activeShare) {
      URL.revokeObjectURL(this.activeShare.objectUrl);
      this.activeShare = null;
    }
    const card = await generateShareCard(this.app);
    if (!card) return;
    this.activeShare = card;
    const img = $<HTMLImageElement>("share-img");
    img.src = card.objectUrl;
    $("share-toast").textContent = "链接已包含当前座位、朝向与焦段，贴入聊天即可直达同视角";
    $("share-copy").textContent = "复制链接";
    const canNative = typeof navigator.share === "function";
    $("share-native").classList.toggle("hidden", !canNative);
    modal.dataset.ready = "1";
  }

  closeShareModal(): void {
    const modal = $("share-modal");
    modal.dataset.ready = "0";
    modal.classList.add("hidden");
  }

  private async copyShareUrl(): Promise<void> {
    if (!this.activeShare) return;
    try {
      await navigator.clipboard.writeText(this.activeShare.shareUrl);
      $("share-copy").textContent = "已复制 ✓";
      $("share-toast").textContent = "直达链接已复制，打开即可还原同一座位、朝向与焦段";
    } catch {
      $("share-toast").textContent = this.activeShare.shareUrl;
    }
  }

  private downloadShareCard(): void {
    if (!this.activeShare) return;
    const a = document.createElement("a");
    a.href = this.activeShare.objectUrl;
    a.download = this.activeShare.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    $("share-toast").textContent = `已保存分享图：${this.activeShare.filename}`;
  }

  private async nativeShare(): Promise<void> {
    if (!this.activeShare || typeof navigator.share !== "function") return;
    const file = new File([this.activeShare.blob], this.activeShare.filename, { type: "image/png" });
    try {
      if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: this.activeShare.title, text: this.activeShare.summary, url: this.activeShare.shareUrl, files: [file] });
      } else {
        await navigator.share({ title: this.activeShare.title, text: this.activeShare.summary, url: this.activeShare.shareUrl });
      }
    } catch {
      // 用户取消系统分享面板无需报错
    }
  }

  private describeDataConfidence(stand: Grandstand, sec: Section, _minConf: string, verifiedPhoto: boolean): string {
    const isTemp = stand.structure === "temporary";
    const basePart = sec.row_ranges
      ? isTemp
        ? "本看台的分区、排数、票面座位号与过道来自官方选座数据；建筑平面轮廓量自 2025-11-14 卫星影像；首排高度、排高与顶棚高度暂无公开资料，仍为参数估算。"
        : "本看台的分区、排数、票面座位号与过道来自官方选座数据；建筑轮廓来自 OpenStreetMap；首排高度、排高、排深与顶棚高度暂无公开图纸，仍为参数估算。"
      : "本看台（主看台）官方售票页当前未开放选座，分区排数与每排座位数仍为依据公开指南的参数估算；建筑轮廓来自 OpenStreetMap，高度参数仍为估算。";
    const photoPart = verifiedPhoto
      ? "可点上方「并排实拍 / 对照」直接比对真实照片与模型画面；模拟结果受围挡与现场布置影响，仅供选座参考。"
      : "也可进入座位视角点击「实拍对照」上传自己的现场照片直接并排比对；模拟结果仅供选座参考。";
    return `${basePart}${photoPart}`;
  }

  private drawLap(): void {
    const app = this.app;
    const v = app.vis;
    const cv = document.getElementById("lap-canvas") as HTMLCanvasElement | null;
    if (!cv || !v) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = cv.clientWidth || 340, H = 56;
    cv.width = W * dpr; cv.height = H * dpr;
    const ctx = cv.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);
    const L = v.lapLength;
    const s = app.ds.track.s_m;
    const y0 = 13, h = 13;
    ctx.fillStyle = "#3a3f48";
    ctx.fillRect(0, y0, W, h);
    for (let i = 0; i < v.state.length; i++) {
      if (!v.state[i]) continue;
      ctx.fillStyle = v.state[i] === 2 ? "#f2b01e" : "#ff5a1f";
      const x = ((s[i] - v.weights[i] / 2) / L) * W;
      ctx.fillRect(x, y0, Math.max(1, (v.weights[i] / L) * W + 0.5), h);
    }

    // 全量保留弯道刻度短竖线；文字采用双层轨道（y=39 与 y=52）+ 真实像素宽度避让，彻底消除密集弯道堆叠
    ctx.font = "700 9.5px ui-monospace, Menlo, monospace";
    const corners = [...app.ds.track.corners].sort((a, b) => a.s_m - b.s_m);
    for (const c of corners) {
      const x = Math.max(1, Math.min(W - 1, (c.s_m / L) * W));
      const seen = v.cornersSeen.includes(c.id);
      ctx.fillStyle = seen ? "#ff5a1f" : "#a39b8c";
      ctx.fillRect(x - 0.6, y0 + h, 1.2, 4);
    }

    const laneRight = [-999, -999];
    const laneY = [40, 52];
    ctx.textAlign = "center";
    for (let i = 0; i < corners.length; i++) {
      const c = corners[i];
      const rawX = (c.s_m / L) * W;
      const tw = ctx.measureText(c.id).width;
      const cx = Math.max(tw / 2 + 1, Math.min(W - tw / 2 - 1, rawX));
      const left = cx - tw / 2;
      const right = cx + tw / 2;
      let chosenLane = -1;
      if (left >= laneRight[0] + 5) chosenLane = 0;
      else if (left >= laneRight[1] + 5) chosenLane = 1;
      if (chosenLane < 0) continue;
      laneRight[chosenLane] = right;
      const seen = v.cornersSeen.includes(c.id);
      ctx.fillStyle = seen ? "#d2420e" : "#8a9099";
      ctx.fillText(c.id, cx, laneY[chosenLane]);
    }

    ctx.fillStyle = "#4d5663";
    ctx.font = "600 9.5px ui-monospace, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillText("起终点", 0, 9.5);
    ctx.textAlign = "right";
    ctx.fillText(`全圈 ${(L / 1000).toFixed(2)} km`, W, 9.5);
  }

  renderHUD(): void {
    const app = this.app;
    if (app.mode !== "fpv") return;
    this.syncCalibBanner();
    const f = app.fpv;
    $("zoom-read").innerHTML = `${f.zoomFactor().toFixed(1)}×<small>${Math.round(f.focalMm())}mm</small>`;
    const az = (((f.az * 180) / Math.PI) % 360 + 360) % 360;
    const dirs = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];
    const s = app.sel;
    $("hud-info").innerHTML = s && app.vis
      ? `${esc(s.sec.id)} 区 ${esc(rowLabel(s.sec, s.row))} 排 ${seatNumber(s.sec, s.row, s.seat)} 座 · 近景可见 <b>${Math.round(app.vis.nearLength)} m</b> · ${dirs[Math.round(az / 45) % 8]} ${Math.round(az)}°`
      : "";
    const car = $("hud-car");
    if (app.opts.replay && app.carState) {
      car.classList.remove("hidden");
      const cs = app.carState;
      const vis = cs.visible;
      car.innerHTML = `${esc(cs.carName)} · ${Math.round(cs.speed)} km/h · ${cs.gear}挡${cs.brake ? ' · <b style="color:#e02828">重刹</b>' : ""} · ${vis === 1 ? '<b style="color:#ff5a1f">视野内</b>' : vis === 2 ? '<b style="color:#c98a12">隔网可见</b>' : "被遮挡"}`;
    } else car.classList.add("hidden");
  }

  private syncCalibBanner(): void {
    const app = this.app;
    const cb = $("calib-banner");
    const c = app.mode === "fpv" ? app.activeCalib : null;
    if (app.mode !== "fpv" || app.compare) {
      if (this.photoStageMode !== "off") this.closePhotoStage(false);
    }
    const key = c ? `${app.ds.venue?.id ?? ""}:${c.photo.id}` : "";
    if (key === this.renderedCalibKey) return;
    this.renderedCalibKey = key;
    if (!c) {
      cb.classList.add("hidden");
      cb.innerHTML = "";
      if (this.photoStageMode !== "off" && !this.customPhotoUrl) this.closePhotoStage(false);
      return;
    }
    if (c.localImage) {
      this.openCalibPhotoStage(c);
      cb.classList.add("hidden");
      cb.innerHTML = "";
      return;
    }
    cb.classList.remove("hidden");
    const rawImgLink = c.photo.image_url && /^https?:\/\//.test(c.photo.image_url)
      ? `<a href="${esc(c.photo.image_url)}" target="_blank" rel="noopener noreferrer" class="cb-sublink">原图直链 ↗</a>`
      : "";
    cb.innerHTML = `
      <div class="cb-top">
        <strong>对照实拍：${esc(c.title)}</strong>
        <a id="cb-open-link" href="${esc(c.photo.page_url)}" target="_blank" rel="noopener noreferrer" class="cb-link">查看原帖实拍 ↗</a>
        <button id="cb-copy-link" type="button" class="cb-copy">复制链接</button>
        <button id="cb-close" type="button" aria-label="退出实拍对照">退出</button>
      </div>
      <div class="cb-refs">参照核对：${esc(c.refsClean)}</div>
      <div id="cb-url-drawer" class="cb-url-drawer hidden">
        <div class="cb-url-msg" id="cb-url-msg"></div>
        <div class="cb-url-row">
          <input id="cb-url-input" readonly value="${esc(c.photo.page_url)}" aria-label="实拍原帖网址" />
          ${rawImgLink}
        </div>
      </div>`;
    const revealUrlDrawer = (msg: string) => {
      const drawer = document.getElementById("cb-url-drawer");
      const msgEl = document.getElementById("cb-url-msg");
      if (drawer) drawer.classList.remove("hidden");
      if (msgEl) msgEl.textContent = msg;
    };
    document.getElementById("cb-open-link")?.addEventListener("click", () => {
      void this.copyPlainText(c.photo.page_url);
      revealUrlDrawer(this.extLinkHint(c.photo.page_url));
    });
    document.getElementById("cb-copy-link")?.addEventListener("click", async () => {
      const ok = await this.copyPlainText(c.photo.page_url);
      revealUrlDrawer(ok ? "原帖网址已复制到剪贴板，可粘贴到系统浏览器打开" : "请选中下方原帖网址复制后在浏览器打开");
      (document.getElementById("cb-url-input") as HTMLInputElement | null)?.select();
    });
    document.getElementById("cb-url-input")?.addEventListener("click", (ev) => {
      (ev.currentTarget as HTMLInputElement).select();
    });
    document.getElementById("cb-close")?.addEventListener("click", () => app.clearPhotoCalibration());
  }

  private togglePhotoCompare(): void {
    if (this.photoStageMode !== "off") {
      this.closePhotoStage(true);
      return;
    }
    const app = this.app;
    const calibs = listCalibratedPhotos(app.ds).filter((c) => !!c.localImage);
    const match = app.sel ? calibs.find((c) => c.stand.id === app.sel!.stand.id) : null;
    if (match) {
      app.enterPhotoCalibration(match);
    } else if (this.customPhotoUrl) {
      this.openCustomPhotoStage();
    } else {
      this.openEmptyPhotoStage(calibs);
    }
  }

  private openCalibPhotoStage(c: ReturnType<typeof resolvePhotoCalibration> & {}): void {
    const img = $<HTMLImageElement>("ps-img");
    img.src = c.localImage!;
    img.classList.remove("hidden");
    $("ps-title").textContent = `实拍：${c.title}`;
    const lic = c.photo.license
      ? `作者 ${c.photo.author ?? "佚名"} · ${c.photo.license}`
      : "";
    $("ps-meta").textContent = lic;
    const srcLink = /^https?:\/\//.test(c.photo.page_url)
      ? ` <a href="${esc(c.photo.page_url)}" target="_blank" rel="noopener noreferrer">原图来源 ↗</a>`
      : "";
    const noteTxt = c.photo.note ?? c.deviationNote;
    const otherBtns = listCalibratedPhotos(this.app.ds)
      .filter((x) => !!x.localImage)
      .map((x) => `<button type="button" class="ps-pick${x.photo.id === c.photo.id ? " on" : ""}" data-ps-calib="${esc(x.photo.id)}">${esc(x.sec.id)}${x.timeOfDay && x.timeOfDay > 0.5 ? "·夜" : ""}</button>`)
      .join("");
    $("ps-foot").innerHTML = `
      <div class="ps-picks"><span>切换实拍：</span>${otherBtns}</div>
      <div class="ps-note">${esc(noteTxt)}${srcLink}</div>`;
    $("ps-foot").querySelectorAll<HTMLButtonElement>("[data-ps-calib]").forEach((b) => {
      b.addEventListener("click", () => {
        const ph = (this.app.ds.photos?.photos ?? []).find((x) => x.id === b.dataset.psCalib);
        const cal = ph ? resolvePhotoCalibration(this.app.ds, ph) : null;
        if (cal) this.app.enterPhotoCalibration(cal);
      });
    });
    this.setPhotoStageMode(this.photoStageMode === "overlay" ? "overlay" : "split");
  }

  private openCustomPhotoStage(): void {
    if (!this.customPhotoUrl) return;
    const img = $<HTMLImageElement>("ps-img");
    img.src = this.customPhotoUrl;
    img.classList.remove("hidden");
    $("ps-title").textContent = `本地实拍：${this.customPhotoName || "用户照片"}`;
    $("ps-meta").textContent = "仅在本地浏览器预览，不上传服务器";
    $("ps-foot").innerHTML = `<div class="ps-note">右侧 3D 画面可拖动转头、滚轮调焦，与左侧实拍对齐参照物；点「叠合对比」可半透明叠在 3D 上直接核对轮廓。</div>`;
    this.setPhotoStageMode(this.photoStageMode === "overlay" ? "overlay" : "split");
  }

  private openEmptyPhotoStage(calibs: ReturnType<typeof listCalibratedPhotos>): void {
    const img = $<HTMLImageElement>("ps-img");
    img.removeAttribute("src");
    img.classList.add("hidden");
    $("ps-title").textContent = "实拍与模型并排对照";
    $("ps-meta").textContent = "当前看台暂无内置 CC 实拍图";
    const btns = calibs.map((c) => `<button type="button" class="ps-pick" data-ps-calib="${esc(c.photo.id)}">${esc(c.title)}</button>`).join("");
    $("ps-foot").innerHTML = `
      <div class="ps-note">点右上「上传照片」可选你自己的现场照片与当前座位并排或叠合比对；也可先看已内置的 CC 授权实拍对照点：</div>
      <div class="ps-picks">${btns}</div>`;
    $("ps-foot").querySelectorAll<HTMLButtonElement>("[data-ps-calib]").forEach((b) => {
      b.addEventListener("click", () => {
        const ph = (this.app.ds.photos?.photos ?? []).find((x) => x.id === b.dataset.psCalib);
        const cal = ph ? resolvePhotoCalibration(this.app.ds, ph) : null;
        if (cal) this.app.enterPhotoCalibration(cal);
      });
    });
    this.setPhotoStageMode("split");
  }

  private setPhotoStageMode(mode: "split" | "overlay"): void {
    this.photoStageMode = mode;
    const stage = $("photo-stage");
    stage.classList.remove("hidden");
    document.body.classList.toggle("photo-split", mode === "split");
    document.body.classList.toggle("photo-overlay", mode === "overlay");
    $("ps-mode-btn").textContent = mode === "split" ? "叠合对比" : "并排对比";
    $("ps-op-wrap").classList.toggle("hidden", mode !== "overlay");
    $("hud-photo").classList.add("on");
    this.app.resize();
  }

  private closePhotoStage(clearCalib: boolean): void {
    this.photoStageMode = "off";
    $("photo-stage").classList.add("hidden");
    document.body.classList.remove("photo-split", "photo-overlay");
    $("hud-photo").classList.remove("on");
    if (clearCalib && this.app.activeCalib) this.app.clearPhotoCalibration();
    this.app.resize();
  }

  private extLinkHint(url: string): string {
    const inFrame = (() => { try { return window.self !== window.top; } catch { return true; } })();
    const overseas = /reddit\.com|redd\.it|instagram\.com|youtu\.be|youtube\.com/i.test(url);
    const netNote = overseas ? "（海外站点需对应网络环境）" : "";
    return inFrame
      ? `已尝试新窗口打开并自动复制网址；若右侧预览拦截外部弹窗，直接粘贴到浏览器即可查看${netNote}`
      : `已在新标签打开原帖，并已复制网址备用${netNote}`;
  }

  private async copyPlainText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return ok;
      } catch {
        return false;
      }
    }
  }

  private dismissOnboarding(): void {
    $("onboard-tip").classList.add("hidden");
    try { localStorage.setItem("seatview_onboard_v1", "1"); } catch { /* ignore */ }
  }

  openPhotoSubmitModal(): void {
    const app = this.app;
    const vName = app.ds.venue?.name ?? app.ds.track.name;
    if (app.sel) {
      $<HTMLInputElement>("sub-stand").value = `${vName} · ${app.sel.stand.name}`;
      $<HTMLInputElement>("sub-seat").value = `${app.sel.sec.id}-${rowLabel(app.sel.sec, app.sel.row)}-${seatNumber(app.sel.sec, app.sel.row, app.sel.seat)}`;
    } else {
      $<HTMLInputElement>("sub-stand").value = vName;
      $<HTMLInputElement>("sub-seat").value = "";
    }
    $("photo-submit-msg").textContent = "填好后可复制投稿信息，或直接唤起邮件附上实拍原图";
    $("photo-submit-modal").classList.remove("hidden");
  }

  closePhotoSubmitModal(): void {
    $("photo-submit-modal").classList.add("hidden");
  }

  private buildPhotoSubmissionText(): { subject: string; body: string } | null {
    const stand = $<HTMLInputElement>("sub-stand").value.trim();
    const seat = $<HTMLInputElement>("sub-seat").value.trim();
    const year = $<HTMLInputElement>("sub-year").value.trim();
    const url = $<HTMLInputElement>("sub-url").value.trim();
    const refs = $<HTMLInputElement>("sub-refs").value.trim();
    const auth = $<HTMLInputElement>("sub-auth").checked;
    if (!stand || !seat) {
      $("photo-submit-msg").textContent = "请先填写看台与区·排·座信息";
      return null;
    }
    if (!auth) {
      $("photo-submit-msg").textContent = "请勾选拍摄与展示授权确认";
      return null;
    }
    const subject = `【看台视界实拍投稿】${stand} ${seat}（${year}）`;
    const body = [
      `场馆与看台：${stand}`,
      `分区/排/座：${seat}`,
      `拍摄年份：${year}`,
      `原帖或相册链接：${url || "（随信附原图文件）"}`,
      `可见参照物说明：${refs || "—"}`,
      `授权声明：本人确认照片为亲自拍摄，授权在本选座模拟工具中用于视野核对与展示。`,
    ].join("\n");
    return { subject, body };
  }

  private async copyPhotoSubmission(): Promise<void> {
    const sub = this.buildPhotoSubmissionText();
    if (!sub) return;
    try {
      await navigator.clipboard.writeText(`${sub.subject}\n${sub.body}`);
      $("photo-submit-msg").textContent = "投稿信息已复制 ✓ 可直接粘贴到社群或反馈表单并附上原图";
    } catch {
      $("photo-submit-msg").textContent = "已生成投稿文本";
    }
  }

  private mailPhotoSubmission(): void {
    const sub = this.buildPhotoSubmissionText();
    if (!sub) return;
    const mailto = `mailto:seatview-photos@example.com?subject=${encodeURIComponent(sub.subject)}&body=${encodeURIComponent(sub.body + "\n\n（请在邮件附件中添加座位实拍照片）")}`;
    window.location.href = mailto;
    $("photo-submit-msg").textContent = "已唤起邮件客户端，请在邮件中附上实拍原图发送";
  }
}
