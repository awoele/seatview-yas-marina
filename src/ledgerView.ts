/** 主办方视图中的「座位台账」页：全场与分看台指标、视野最短的排、CSV 导出。 */
import type { App } from "./app";
import { computeLedger, ledgerCSV, SUN_TEXT, type Ledger, type LedgerRow } from "./ledger";
import { SESSIONS, SESSIONS_SOURCE, clockLabel } from "./sessions";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const pct = (v: number) => `${Math.round(v * 100)}%`;
const km = (m: number) => `${(m / 1000).toFixed(2)} km`;

export class LedgerView {
  ledger: Ledger | null = null;
  private computing = false;
  private done = 0;
  private total = 0;
  private token = 0;
  private filter = "ALL";

  constructor(private app: App) {}

  /** 场馆数据变化（例如切换前排人头遮挡）后需要重算时调用。 */
  invalidate(): void {
    this.token++;
    this.ledger = null;
    this.computing = false;
  }

  ensure(rerender: () => void): void {
    if (this.ledger || this.computing) return;
    this.computing = true;
    const my = ++this.token;
    let lastPaint = 0;
    void computeLedger(
      this.app.ds, this.app.occ, this.app.targets, this.app.weights,
      (d, t) => {
        this.done = d; this.total = t;
        const now = performance.now();
        if (now - lastPaint > 250) { lastPaint = now; if (my === this.token) rerender(); }
      },
      () => my !== this.token,
    ).then((res) => {
      if (my !== this.token) return;
      this.computing = false;
      this.ledger = res;
      rerender();
    });
  }

  html(): string {
    const l = this.ledger;
    if (!l) {
      const p = this.total ? Math.round((this.done / this.total) * 100) : 0;
      return `<div class="org-empty">正在逐排计算全场座位的视野、大屏与日照…<div class="led-bar"><i style="width:${p}%"></i></div><small>${this.done} / ${this.total || "…"} 排</small></div>`;
    }
    const a = l.all;
    const raceK = SESSIONS.findIndex((s) => s.id === "race");
    const fp1K = SESSIONS.findIndex((s) => s.id === "fp1");
    const stands = [...l.byStand.values()];
    const tabs = [`<button type="button" class="org-tab ${this.filter === "ALL" ? "on" : ""}" data-led-f="ALL">全场</button>`]
      .concat(stands.map((s) => `<button type="button" class="org-tab ${this.filter === s.stand.id ? "on" : ""}" data-led-f="${s.stand.id}">${esc(s.stand.name.replace(/（.*）/, ""))}</button>`)).join("");
    const sessHead = SESSIONS.map((s) => `<th title="${s.day} ${s.name} ${clockLabel(s.start)} 开始时被太阳直射的座位占比">${s.name}</th>`).join("");
    const standRows = stands.map((s) => `
      <tr>
        <td>${esc(s.stand.name.replace(/（.*）/, ""))}${s.official ? "" : `<sup title="主看台没有官方选座数据，座位数为估算">估</sup>`}</td>
        <td>${s.seats.toLocaleString("en-US")}</td>
        <td>${km(s.medianLen)}</td>
        <td>${pct(s.screenShare)}</td>
        ${s.sunShare.map((v) => `<td class="${v > 0.5 ? "hot" : v > 0.15 ? "warm" : ""}">${pct(v)}</td>`).join("")}
      </tr>`).join("");
    const scope = this.filter === "ALL" ? l.rows : l.rows.filter((r) => r.stand.id === this.filter);
    const worst = scope.slice().sort((x, y) => x.visLen - y.visLen).slice(0, 12);
    const noScreen = scope.filter((r) => !r.screenClear);
    const noScreenSeats = noScreen.reduce((s, r) => s + r.seats, 0);
    const rowCard = (r: LedgerRow, i: number) => `
      <button type="button" class="led-row" data-led-row="${l.rows.indexOf(r)}">
        <span class="rk">${i + 1}</span>
        <span class="info"><b>${esc(r.sec.id)} 区 ${esc(r.label)} 排${r.official ? "" : `<sup>估</sup>`}</b><small>${esc(r.stand.name.replace(/（.*）/, ""))} · 座位号 ${esc(r.seatNos)} · ${r.seats} 座</small>
          <small>可见弯道：${r.corners.length ? esc(r.corners.join(" ")) : "无"} · 大屏：${r.screenClear ? `${Math.round(r.screenDist)} m` : r.screen ? `${Math.round(r.screenDist)} m 偏远或斜角` : "看不到"} · 正赛发车：${SUN_TEXT[r.sun[raceK]]}</small></span>
        <span class="val">${km(r.visLen)}<small>全场后 ${Math.max(1, Math.round(r.percentile))}%</small></span>
      </button>`;
    return `
      <div class="org-kpis">
        <div><b>${a.seats.toLocaleString("en-US")}</b><span>座位（${l.officialSeats.toLocaleString("en-US")} 为官方数据）</span></div>
        <div><b>${km(a.medianLen)}</b><span>可见赛道中位数</span></div>
        <div><b>${pct(a.screenShare)}</b><span>能看清大屏</span></div>
        <div><b>${pct(a.glareShare[raceK])}</b><span>正赛发车时迎光</span></div>
      </div>
      <div class="org-tools">
        <button type="button" class="org-tool" id="led-csv">导出台账 CSV（${l.rows.length} 排）</button>
        <button type="button" class="org-tool" id="led-recalc">重新计算</button>
        <span class="led-hint">一练开始时日晒 ${pct(a.sunShare[fp1K])}</span>
      </div>
      <div class="org-scroll">
        <table class="led-table">
          <thead><tr><th>看台</th><th>座位</th><th>可见中位</th><th>大屏</th>${sessHead}</tr></thead>
          <tbody>${standRows}</tbody>
        </table>
        <small class="led-cap">后五列为各场次开始时被太阳直射的座位占比（${SESSIONS.map((s) => `${s.name} ${clockLabel(s.start)}`).join("、")}）。</small>
        <div class="org-tabs led-tabs">${tabs}</div>
        <div class="led-sec-title">看不清大屏（看不到，或距离超过 165 m、偏角超过 55°）：${noScreen.length} 排、${noScreenSeats.toLocaleString("en-US")} 座</div>
        <div class="led-sec-title">可见赛道最短的 ${worst.length} 排（点击飞到该排）</div>
        <div class="led-list">${worst.map(rowCard).join("")}</div>
        <details class="org-notes">
          <summary>数据口径（点击展开）</summary>
          <ul>
            <li><b>座位与座位号</b>：北、西、码头、南、北直道、西直道六座看台来自官方选座数据，逐排与官方一致；主看台官方不在售，座位数为估算。</li>
            <li><b>可见赛道长度</b>：每排取三个座位，按几何视线计算后取平均。看台的首排高度、排高和顶棚高度是估算值，围网和前排观众的遮挡没有计入，数值偏乐观，适合做排与排之间的相对比较。</li>
            <li><b>可见弯道</b>：三个采样座位中至少两个能看到弯道顶点，才记为可见。</li>
            <li><b>大屏</b>：按已基于官方选座布局重算的全七座看台大屏选址方案判断，“看清”指有视线、距离不超过 165 m 且偏角不超过 55°，这两个阈值是本工具的经验设定。</li>
            <li><b>日照</b>：太阳位置按${esc(SESSIONS_SOURCE)}各场次的开始时刻用天文公式计算；顶棚按一个平面近似；五座永久看台背面有背墙，太阳在看台背后时记为遮荫，两座临时看台背面按敞开的钢架处理（没有实拍核对）；“迎光”指太阳在正前方 57° 以内且没有遮挡。</li>
          </ul>
        </details>
      </div>`;
  }

  bind(root: HTMLElement, rerender: () => void): void {
    root.querySelector("#led-csv")?.addEventListener("click", () => this.exportCSV());
    root.querySelector("#led-recalc")?.addEventListener("click", () => { this.invalidate(); this.ensure(rerender); rerender(); });
    root.querySelectorAll<HTMLButtonElement>("[data-led-f]").forEach((b) => b.addEventListener("click", () => { this.filter = b.dataset.ledF!; rerender(); }));
    root.querySelectorAll<HTMLButtonElement>("[data-led-row]").forEach((b) => b.addEventListener("click", () => {
      const r = this.ledger?.rows[parseInt(b.dataset.ledRow!, 10)];
      if (r) this.app.select(r.stand, r.sec, r.row, r.midSeat, true);
    }));
  }

  private exportCSV(): void {
    if (!this.ledger) return;
    const blob = new Blob([ledgerCSV(this.ledger)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "亚斯码头赛道_座位台账.csv";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
