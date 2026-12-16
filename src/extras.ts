/**
 * 亚斯码头独立版交互扩展：
 * 时间光条（含官方场次快捷点）、双座分屏对比按钮、智能选座向导、首次手势提示。
 */
import type { App } from "./app";
import { computeTimeline, timeLabel } from "./timeline";
import {
  WIZARD_STEPS, computeRecommendations, createWizardAnswers,
  type Budget, type Crowd, type Pref, type WizardResult,
} from "./wizard";
import { rowLabel, seatNumber } from "./seats";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", html = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

const SVG_SUN = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`;
const SVG_SUNSET = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 18a5 5 0 0 0-10 0"/><line x1="12" y1="9" x2="12" y2="2"/><line x1="4.22" y1="10.22" x2="5.64" y2="11.64"/><line x1="1" y1="18" x2="3" y2="18"/><line x1="21" y1="18" x2="23" y2="18"/><line x1="18.36" y1="11.64" x2="19.78" y2="10.22"/><line x1="23" y1="22" x2="1" y2="22"/></svg>`;
const SVG_MOON = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

const TIME_PRESETS = [
  { t: 0, label: "16:00" },
  { t: 0.25, label: "17:00 发车" },
  { t: 0.39, label: "17:34 日落" },
  { t: 0.75, label: "19:00 夜赛" },
];

export class Extras {
  private slider!: HTMLInputElement;
  private timeText!: HTMLElement;
  private timeBar!: HTMLElement;
  private btnCompare!: HTMLButtonElement;
  private wizard!: HTMLElement;
  private hint!: HTMLElement;
  private step = 0;
  private answers = createWizardAnswers();
  private hintShown = false;

  constructor(private app: App) {}

  init(): void {
    this.hideLegacy();
    this.buildTimeBar();
    this.buildActions();
    this.buildWizard();
    this.buildHint();
    this.app.listeners.push(() => this.sync());
    this.sync();
  }

  private hideLegacy(): void {
    document.querySelector('[aria-label="光影时段"]')?.classList.add("hidden");
    document.getElementById("venue-block")?.classList.add("hidden");
    document.title = "看台视界 SeatView · 亚斯码头赛道 3D 选座与场馆规划";
    const sub = document.getElementById("brand-sub");
    if (sub) sub.textContent = "亚斯码头赛道";
    this.app.venueListeners.push(() => { document.title = "看台视界 SeatView · 亚斯码头赛道 3D 选座与场馆规划"; });
  }

  private buildTimeBar(): void {
    const bar = el("div", "timebar");
    bar.id = "timebar";
    const presetsHtml = TIME_PRESETS.map((p) => `<button type="button" data-tp="${p.t}">${p.label}</button>`).join("");
    bar.innerHTML = `
      <div class="tb-head">
        <span class="tb-now"><span class="tb-ic">${SVG_SUN}</span><b id="tb-label">16:00 下午日照</b></span>
        <div class="tb-presets">${presetsHtml}</div>
      </div>
      <div class="tb-track">
        <input id="tb-range" type="range" min="0" max="1000" value="0" aria-label="时间：16:00 至 20:00" />
      </div>`;
    document.body.appendChild(bar);
    this.timeBar = bar;
    this.slider = bar.querySelector("#tb-range") as HTMLInputElement;
    this.timeText = bar.querySelector("#tb-label") as HTMLElement;
    this.slider.addEventListener("input", () => {
      this.app.setOption("timeOfDay", Number(this.slider.value) / 1000);
    });
    bar.querySelectorAll<HTMLButtonElement>("[data-tp]").forEach((b) => {
      b.addEventListener("click", () => {
        this.app.setOption("timeOfDay", parseFloat(b.dataset.tp!));
      });
    });
    bar.addEventListener("pointerdown", (e) => e.stopPropagation());
  }

  private buildActions(): void {
    const sub = document.querySelector(".hud-subrow");
    if (sub) {
      this.btnCompare = el("button", "hud-act hidden", "并排对比") as HTMLButtonElement;
      this.btnCompare.id = "hud-compare";
      this.btnCompare.addEventListener("click", () => this.app.setCompare(!this.app.compare));
      sub.appendChild(this.btnCompare);
    }
    document.getElementById("btn-open-wizard")?.addEventListener("click", () => this.openWizard());
  }

  private buildWizard(): void {
    this.wizard = el("div", "wiz hidden");
    this.wizard.setAttribute("role", "dialog");
    this.wizard.setAttribute("aria-modal", "true");
    this.wizard.innerHTML = `<div class="wiz-bd"></div><div class="wiz-card" id="wiz-card"></div>`;
    document.body.appendChild(this.wizard);
    this.wizard.querySelector(".wiz-bd")!.addEventListener("click", () => this.closeWizard());
    this.wizard.addEventListener("pointerdown", (e) => e.stopPropagation());
  }

  openWizard(): void {
    this.step = 0;
    this.answers = createWizardAnswers();
    this.wizard.classList.remove("hidden");
    this.renderStep();
    if (!this.app.heatmapData) this.app.setOption("heatmap", true);
  }

  closeWizard(): void {
    this.wizard.classList.add("hidden");
  }

  private renderStep(): void {
    const card = this.wizard.querySelector("#wiz-card") as HTMLElement;
    if (this.step >= WIZARD_STEPS.length) return this.renderResult(card);
    const st = WIZARD_STEPS[this.step];
    const multi = st.id === "prefs";
    const chosen = (v: string): boolean =>
      st.id === "budget" ? this.answers.budget === v
        : st.id === "crowd" ? this.answers.crowd === v
          : this.answers.prefs.has(v as Pref);
    card.innerHTML = `
      <div class="wiz-top"><span class="wiz-step">智能选座向导 · 第 ${this.step + 1} / ${WIZARD_STEPS.length} 步</span><button class="wiz-x" aria-label="关闭">×</button></div>
      <h3>${st.title}</h3><p class="wiz-sub">${st.subtitle}</p>
      <div class="wiz-opts ${multi ? "multi" : ""}">
        ${st.options.map((o) => `
          <button type="button" class="wiz-opt ${chosen(o.value) ? "on" : ""}" data-v="${o.value}">
            <span class="wiz-ic">${o.icon}</span><b>${o.label}</b>${"desc" in o ? `<i>${(o as { desc: string }).desc}</i>` : ""}
          </button>`).join("")}
      </div>
      <div class="wiz-nav">
        <button type="button" class="ghost wiz-back" ${this.step === 0 ? "disabled" : ""}>上一步</button>
        <button type="button" class="cta wiz-next">${this.step === WIZARD_STEPS.length - 1 ? "生成推荐" : "下一步"}</button>
      </div>`;
    card.querySelector(".wiz-x")!.addEventListener("click", () => this.closeWizard());
    card.querySelector(".wiz-back")!.addEventListener("click", () => { this.step--; this.renderStep(); });
    card.querySelector(".wiz-next")!.addEventListener("click", () => { this.step++; this.renderStep(); });
    card.querySelectorAll<HTMLButtonElement>(".wiz-opt").forEach((b) => {
      b.addEventListener("click", () => {
        const v = b.dataset.v!;
        if (st.id === "budget") this.answers.budget = v as Budget;
        else if (st.id === "crowd") this.answers.crowd = v as Crowd;
        else if (this.answers.prefs.has(v as Pref)) this.answers.prefs.delete(v as Pref);
        else this.answers.prefs.add(v as Pref);
        this.renderStep();
        this.previewStep();
      });
    });
  }

  private previewStep(): void {
    const top = computeRecommendations(this.answers, this.app.ds, this.app.heatmapData, 1)[0];
    if (top && this.app.mode === "overview") this.app.focusStand(top.stand);
  }

  private renderResult(card: HTMLElement): void {
    const list = computeRecommendations(this.answers, this.app.ds, this.app.heatmapData, 3);
    card.innerHTML = `
      <div class="wiz-top"><span class="wiz-step">推荐结果</span><button class="wiz-x" aria-label="关闭">×</button></div>
      <h3>Top ${list.length} 匹配看台与代表座位</h3><p class="wiz-sub">点击「进入座位视角」直接体验 50mm 第一人称实景。</p>
      <div class="wiz-res">
        ${list.map((r: WizardResult, i) => `
          <div class="wiz-r">
            <div class="wiz-rk">${i + 1}</div>
            <div class="wiz-rb">
              <b>${r.stand.name.replace(/（.*）/, "")} · ${r.sec.id} 区 ${rowLabel(r.sec, r.row)} 排 ${seatNumber(r.sec, r.row, r.seat)} 座</b>
              <span>可见赛道约 ${Math.round(r.pct)}% · ${r.priceRange}</span>
              <em>${r.tagline}</em>
              <div class="wiz-ra">
                <button type="button" class="cta" data-i="${i}" data-act="sit">进入座位视角</button>
              </div>
            </div>
          </div>`).join("")}
      </div>
      <div class="wiz-nav"><button type="button" class="ghost wiz-back">重新选择</button><button type="button" class="ghost wiz-close">关闭</button></div>
      <p class="wiz-note">价格为 2026 官方购票页参考起步价，实际票价以购票时为准。</p>`;
    card.querySelector(".wiz-x")!.addEventListener("click", () => this.closeWizard());
    card.querySelector(".wiz-close")!.addEventListener("click", () => this.closeWizard());
    card.querySelector(".wiz-back")!.addEventListener("click", () => { this.step = 0; this.renderStep(); });
    card.querySelectorAll<HTMLButtonElement>("button[data-act]").forEach((b) => {
      b.addEventListener("click", () => {
        const r = list[Number(b.dataset.i)];
        this.closeWizard();
        this.app.select(r.stand, r.sec, r.row, r.seat, false);
        this.app.enterFPV(true);
      });
    });
  }

  private buildHint(): void {
    this.hint = el("div", "gesture-hint hidden", `<span>拖动 360° 转头 · 滚轮或双指缩放焦段</span>`);
    document.body.appendChild(this.hint);
  }

  private sync(): void {
    const app = this.app;
    const t = app.opts.timeOfDay;
    if (document.activeElement !== this.slider) this.slider.value = String(Math.round(t * 1000));
    this.timeText.textContent = timeLabel(t);
    const st = computeTimeline(t);
    const ic = document.querySelector("#timebar .tb-ic");
    if (ic) ic.innerHTML = st.sunAlt > 8 ? SVG_SUN : st.sunAlt > -2 ? SVG_SUNSET : SVG_MOON;
    this.timeBar.querySelectorAll<HTMLButtonElement>("[data-tp]").forEach((b) => {
      b.classList.toggle("on", Math.abs(parseFloat(b.dataset.tp!) - t) < 0.04);
    });
    document.body.classList.toggle("night", t > 0.45);
    const canCompare = app.mode === "fpv" && !!app.pinned && !!app.sel;
    this.btnCompare?.classList.toggle("hidden", !canCompare);
    if (this.btnCompare) {
      this.btnCompare.textContent = app.compare ? "退出双座对比" : "双座并排对比";
      this.btnCompare.classList.toggle("on", app.compare);
    }
    document.body.classList.toggle("comparing", app.compare);
    if (app.mode === "fpv" && !this.hintShown) {
      this.hintShown = true;
      this.hint.classList.remove("hidden");
      window.setTimeout(() => this.hint.classList.add("hidden"), 4200);
    }
  }
}
