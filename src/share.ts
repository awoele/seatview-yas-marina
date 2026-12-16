import type { App } from "./app";
import { PALETTE } from "./scene/style";
import { rowLabel, seatNumber } from "./seats";
import { summarizeVisibility } from "./visibility";

export interface ShareCardResult {
  blob: Blob;
  objectUrl: string;
  shareUrl: string;
  filename: string;
  title: string;
  summary: string;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 中文自然断行绘制，返回最终下一行基线 y。 */
function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = 3,
): number {
  const chars = [...text];
  let line = "";
  let curY = y;
  let linesDrawn = 0;
  for (let i = 0; i < chars.length; i++) {
    const test = line + chars[i];
    if (ctx.measureText(test).width > maxWidth && line.length > 0) {
      // 中文避头标点：若当前字符是句读标点，直接附在本行末尾再换行
      if (/^[，。；：、！？）》%]/.test(chars[i])) {
        ctx.fillText(test, x, curY);
        line = "";
        linesDrawn++;
        curY += lineHeight;
        continue;
      }
      linesDrawn++;
      if (linesDrawn >= maxLines) {
        ctx.fillText(line.slice(0, Math.max(1, line.length - 1)) + "…", x, curY);
        return curY + lineHeight;
      }
      ctx.fillText(line, x, curY);
      line = chars[i];
      curY += lineHeight;
    } else {
      line = test;
    }
  }
  if (line) {
    ctx.fillText(line, x, curY);
    curY += lineHeight;
  }
  return curY;
}

/** 构造带座位、视角、焦段与朝向的完整直达链接。 */
export function buildShareUrl(app: App, forceFpv = true): string {
  const s = app.sel;
  const defId = app.catalog?.default_venue ?? "sic";
  const curVenueId = app.ds?.venue?.id ?? defId;
  const p = new URLSearchParams();
  if (curVenueId !== defId) p.set("venue", curVenueId);
  if (s) {
    const row = s.sec.row_labels?.[s.row] ?? String(s.row + 1);
    p.set("seat", `${s.stand.id}/${s.sec.id}/${row}/${seatNumber(s.sec, s.row, s.seat)}`);
    if (forceFpv || app.mode === "fpv") {
      p.set("view", "fpv");
      const azDeg = ((((app.fpv.az * 180) / Math.PI) % 360) + 360) % 360;
      p.set("az", azDeg.toFixed(1));
      p.set("fov", app.fpv.fov.toFixed(1));
    }
    if (app.opts.heads) p.set("heads", "1");
  }
  const qs = p.toString().replace(/%2F/g, "/");
  const base = location.origin + location.pathname;
  return qs ? `${base}#${qs}` : base;
}

/** 生成 1080×1350 竖版手机分享卡片 PNG。 */
export async function generateShareCard(app: App): Promise<ShareCardResult | null> {
  if (!app.sel || !app.vis) return null;
  const { stand, sec, row, seat } = app.sel;
  const vis = app.vis;
  const venueName = app.ds.venue?.name ?? app.ds.track.name;
  const rowStr = rowLabel(sec, row);
  const seatTitle = `${stand.name} · ${sec.id} 区 ${rowStr} 排 ${seatNumber(sec, row, seat)} 座`;
  const summary = summarizeVisibility(app.ds, vis, app.lapVisibleTime);

  // 1. 截取该座位第一人称 3D 渲染帧（若当前在总览下点击分享，则无感瞬切渲染一帧再原样恢复，零闪烁）
  const shotCanvas = app.captureSeatFPVCanvas(1080, 650);
  const shareUrl = buildShareUrl(app, true);
  const focalMm = Math.round(app.fpv.focalMm());

  // 2. 合成 1080×1350 竖版分享海报卡
  const W = 1080, H = 1350;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;

  // 暖米色纸感背景
  ctx.fillStyle = "#f4efe6";
  ctx.fillRect(0, 0, W, H);

  // 上半部：第一人称视角实景图（带圆角裁切框 1016 × 608）
  const imgX = 32, imgY = 32, imgW = W - 64, imgH = 608;
  ctx.save();
  roundRectPath(ctx, imgX, imgY, imgW, imgH, 28);
  ctx.clip();
  ctx.drawImage(shotCanvas, imgX, imgY, imgW, imgH);
  // 顶部与底部轻柔暗角衬托角标
  const topGrad = ctx.createLinearGradient(0, imgY, 0, imgY + 120);
  topGrad.addColorStop(0, "rgba(18, 25, 36, 0.52)");
  topGrad.addColorStop(1, "rgba(18, 25, 36, 0)");
  ctx.fillStyle = topGrad;
  ctx.fillRect(imgX, imgY, imgW, 120);
  ctx.restore();

  // 实景图左上角与右上角精致胶囊角标
  ctx.save();
  roundRectPath(ctx, imgX + 24, imgY + 22, 232, 46, 23);
  ctx.fillStyle = "rgba(27, 36, 48, 0.86)";
  ctx.fill();
  ctx.fillStyle = "#ff5a1f";
  ctx.beginPath();
  ctx.arc(imgX + 48, imgY + 45, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 22px 'PingFang SC', 'Noto Sans SC', sans-serif";
  ctx.fillText("座位第一人称实景", imgX + 66, imgY + 53);

  const focalBadge = `等效 ${focalMm}mm 视角`;
  ctx.font = "700 21px ui-monospace, 'SF Mono', Menlo, monospace";
  const fbW = ctx.measureText(focalBadge).width + 38;
  roundRectPath(ctx, imgX + imgW - fbW - 24, imgY + 22, fbW, 46, 23);
  ctx.fillStyle = "rgba(248, 245, 239, 0.92)";
  ctx.fill();
  ctx.fillStyle = "#1b2430";
  ctx.fillText(focalBadge, imgX + imgW - fbW - 5, imgY + 52);
  ctx.restore();

  // 中部标题区：场馆与具体座位
  ctx.fillStyle = "#ff5a1f";
  roundRectPath(ctx, 40, 668, 12, 56, 6);
  ctx.fill();

  ctx.fillStyle = "#5b6472";
  ctx.font = "700 26px 'PingFang SC', 'Noto Sans SC', sans-serif";
  ctx.fillText(venueName, 68, 694);

  ctx.fillStyle = "#1b2430";
  ctx.font = "800 40px 'PingFang SC', 'Noto Sans SC', sans-serif";
  ctx.fillText(`${stand.name} · ${sec.id} 区 ${rowStr} 排 ${seatNumber(sec, row, seat)} 座`, 68, 744);

  // 核心量化大数字卡片（左侧） + 可见赛道轨迹图卡片（右侧）
  const cardY = 776, cardH = 296;
  // 左卡：量化指标（536 × 296）
  roundRectPath(ctx, 36, cardY, 536, cardH, 24);
  ctx.fillStyle = "#1b2430";
  ctx.fill();

  ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
  ctx.font = "600 23px 'PingFang SC', 'Noto Sans SC', sans-serif";
  ctx.fillText("近景可见赛道（400 m 内）", 68, cardY + 52);

  // 第二轮：主指标为 400 m 内可见长度；全圈长度含远处细线，降为参考上限
  const isKm = vis.nearLength >= 1000;
  const mainNum = isKm ? (vis.nearLength / 1000).toFixed(2) : String(Math.round(vis.nearLength));
  const mainUnit = isKm ? "km" : "m";
  ctx.fillStyle = "#ff5a1f";
  ctx.font = "800 84px ui-monospace, 'SF Mono', Menlo, monospace";
  ctx.fillText(mainNum, 64, cardY + 144);
  const numW = ctx.measureText(mainNum).width;
  ctx.fillStyle = "#f8f5ef";
  ctx.font = "700 34px ui-monospace, 'SF Mono', Menlo, monospace";
  ctx.fillText(mainUnit, 64 + numW + 12, cardY + 142);

  // 占全圈比例与单圈看车时长分隔栏
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(68, cardY + 176);
  ctx.lineTo(540, cardY + 176);
  ctx.stroke();

  const pct = ((vis.visibleLength / vis.lapLength) * 100).toFixed(1);
  ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
  ctx.font = "600 21px 'PingFang SC', 'Noto Sans SC', sans-serif";
  ctx.fillText("全圈可见（参考上限）", 68, cardY + 214);
  ctx.fillStyle = "#ffffff";
  // 第三轮：数值与百分比分开绘制并按实测宽度排版，避免与右侧“单圈看车时长”重叠
  ctx.font = "800 38px ui-monospace, 'SF Mono', Menlo, monospace";
  const fullTxt = vis.visibleLength >= 1000 ? (vis.visibleLength / 1000).toFixed(2) + " km" : Math.round(vis.visibleLength) + " m";
  ctx.fillText(fullTxt, 68, cardY + 264);
  const fullW = ctx.measureText(fullTxt).width;
  ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
  ctx.font = "700 22px ui-monospace, 'SF Mono', Menlo, monospace";
  ctx.fillText(`${pct}%`, 68 + fullW + 10, cardY + 264);
  const leftEnd = 68 + fullW + 10 + ctx.measureText(`${pct}%`).width;

  if (app.lapVisibleTime > 0.5) {
    const lx = Math.max(340, leftEnd + 28);
    ctx.fillStyle = "rgba(255, 255, 255, 0.68)";
    ctx.font = "600 21px 'PingFang SC', 'Noto Sans SC', sans-serif";
    ctx.fillText("单圈看车时长", lx, cardY + 214);
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 38px ui-monospace, 'SF Mono', Menlo, monospace";
    ctx.fillText(`≈ ${Math.round(app.lapVisibleTime)} s`, lx, cardY + 264);
  }

  // 右卡：全圈赛道可见段轨迹图（456 × 296）
  const mapX = 588, mapW = 456;
  roundRectPath(ctx, mapX, cardY, mapW, cardH, 24);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.strokeStyle = "#ded7c8";
  ctx.lineWidth = 2;
  ctx.stroke();

  drawMiniTrackMap(ctx, app, mapX, cardY, mapW, cardH);

  // 一句话视野总结卡片（1008 × 132）
  const sumY = 1092, sumH = 142;
  roundRectPath(ctx, 36, sumY, W - 72, sumH, 22);
  ctx.fillStyle = "#fcfaf6";
  ctx.fill();
  ctx.strokeStyle = "#dcd4c4";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#1b2430";
  ctx.font = "600 26px 'PingFang SC', 'Noto Sans SC', sans-serif";
  let nextLineY = drawWrappedText(ctx, summary, 64, sumY + 50, W - 128, 40, 2);
  // 若开启了双座位对比，顺带附一行对比结论
  if (
    app.pinned &&
    !(app.pinned.stand === stand && app.pinned.sec === sec && app.pinned.row === row && app.pinned.seat === seat) &&
    nextLineY <= sumY + 102
  ) {
    const dLen = Math.round(vis.nearLength - app.pinned.nearLength);
    const sign = dLen > 0 ? "+" : "";
    ctx.fillStyle = "#5b6472";
    ctx.font = "600 21px 'PingFang SC', 'Noto Sans SC', sans-serif";
    ctx.fillText(`对比 ${app.pinned.standName} ${app.pinned.title}：近景可见 ${sign}${dLen} m`, 64, sumY + 122);
  }

  // 页脚：品牌口号 + 合规声明、数据署名与网址
  ctx.fillStyle = "#1b2430";
  ctx.font = "800 26px 'PingFang SC', 'Noto Sans SC', sans-serif";
  ctx.fillText("看台视界 SeatView", 40, 1282);
  ctx.fillStyle = "#ff5a1f";
  ctx.font = "700 22px 'PingFang SC', 'Noto Sans SC', sans-serif";
  ctx.fillText("· 买票前，先坐上去看看", 278, 1281);

  ctx.fillStyle = "#7a828f";
  ctx.font = "500 20px 'PingFang SC', 'Noto Sans SC', sans-serif";
  ctx.fillText("模拟结果，仅供参考 · 地图与轮廓数据 © OpenStreetMap contributors", 40, 1318);

  // 右下角展示简洁访问路径（过滤掉过长内部临时开发隧道主机名，保持正式整洁）
  const host = location.host;
  const isInternalPreview = host.includes("manus.computer") || host.startsWith("localhost") || host.startsWith("127.");
  const displaySite = isInternalPreview ? `座位编码 ${sec.id}-${rowStr}-${seatNumber(sec, row, seat)}` : `${host}${location.pathname}`;
  ctx.textAlign = "right";
  ctx.fillStyle = "#4d5663";
  ctx.font = "700 21px ui-monospace, 'SF Mono', Menlo, monospace";
  ctx.fillText(displaySite, W - 40, 1300);
  ctx.textAlign = "left";

  const blob = await new Promise<Blob | null>((resolve) => cv.toBlob((b) => resolve(b), "image/png", 0.95));
  if (!blob) return null;
  const safeVenue = venueName.replace(/[^\u4e00-\u9fa5A-Za-z0-9_-]+/g, "");
  return {
    blob,
    objectUrl: URL.createObjectURL(blob),
    shareUrl,
    filename: `看台视界-${safeVenue}-${sec.id}区${rowStr}排${seatNumber(sec, row, seat)}座.png`,
    title: `${venueName} ${seatTitle} 视野模拟`,
    summary,
  };
}

function drawMiniTrackMap(
  ctx: CanvasRenderingContext2D,
  app: App,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
): void {
  const tr = app.ds.track;
  const cl = tr.centerline;
  const vis = app.vis!;
  if (cl.length < 3) return;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of cl) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const padL = 34, padR = 34, padT = 50, padB = 30;
  const availW = boxW - padL - padR;
  const availH = boxH - padT - padB;
  const scale = Math.min(availW / Math.max(1, maxX - minX), availH / Math.max(1, maxY - minY));
  const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5;
  const midX = boxX + padL + availW * 0.5;
  const midY = boxY + padT + availH * 0.5;
  const toPt = (x: number, y: number): [number, number] => [midX + (x - cx) * scale, midY - (y - cy) * scale];

  // 小地图顶栏图例
  ctx.fillStyle = "#5b6472";
  ctx.font = "700 20px 'PingFang SC', 'Noto Sans SC', sans-serif";
  ctx.fillText("可见路段分布", boxX + 24, boxY + 36);

  ctx.fillStyle = "#" + PALETTE.signal.toString(16).padStart(6, "0");
  ctx.fillRect(boxX + boxW - 188, boxY + 21, 18, 10);
  ctx.fillStyle = "#4d5663";
  ctx.font = "600 18px 'PingFang SC', 'Noto Sans SC', sans-serif";
  ctx.fillText("可见", boxX + boxW - 164, boxY + 33);

  ctx.fillStyle = "#d5cec0";
  ctx.fillRect(boxX + boxW - 110, boxY + 21, 18, 10);
  ctx.fillStyle = "#4d5663";
  ctx.fillText("遮挡", boxX + boxW - 86, boxY + 33);

  // 1. 全圈底色轨迹
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  cl.forEach(([x, y], idx) => {
    const [px, py] = toPt(x, y);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.strokeStyle = "#dbd4c6";
  ctx.lineWidth = 12;
  ctx.stroke();

  // 2. 隔网可见段（琥珀色）与无遮挡可见段（信号橙）
  for (const [targetState, color, width] of [
    [2, "#f2b01e", 13],
    [1, "#ff5a1f", 13],
  ] as [number, string, number][]) {
    ctx.beginPath();
    for (let i = 0; i < cl.length; i++) {
      if (vis.state[i] === targetState) {
        const [ax, ay] = toPt(cl[i][0], cl[i][1]);
        const [bx, by] = toPt(cl[(i + 1) % cl.length][0], cl[(i + 1) % cl.length][1]);
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  // 3. 当前座位所在位置标记点（墨黑圆点 + 白环）
  const [sx, sy] = toPt(vis.eye[0], vis.eye[1]);
  ctx.beginPath();
  ctx.arc(sx, sy, 9, 0, Math.PI * 2);
  ctx.fillStyle = "#1b2430";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();

  // 4. 关键弯道号标注（防重叠）
  const placed: [number, number][] = [[sx, sy]];
  ctx.font = "800 16px ui-monospace, 'SF Mono', Menlo, monospace";
  for (const c of tr.corners) {
    const [mx, my] = toPt(c.x, c.y);
    if (placed.some(([ox, oy]) => Math.hypot(ox - mx, oy - my) < 48)) continue;
    placed.push([mx, my]);
    ctx.fillStyle = "#1b2430";
    ctx.fillText(c.id, mx + 7, my + 5);
  }
  ctx.restore();
}
