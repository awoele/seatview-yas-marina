import "./style.css";
import { App } from "./app";
import { loadDataset, loadVenueCatalog } from "./data";
import { loadModels } from "./scene/models";
import { UI } from "./ui";
import { Extras } from "./extras";
import { OrganizerView } from "./organizer";
import { nearestSeatByNumber, seatNumber } from "./seats";

async function main() {
  const loading = document.getElementById("loading")!;
  const text = document.getElementById("loading-text")!;
  try {
    const catalog = await loadVenueCatalog();
    const initParams = new URLSearchParams(location.hash.slice(1));
    const reqVenueId = initParams.get("venue");
    const initVenue = catalog.venues.find((v) => v.id === reqVenueId)
      ?? catalog.venues.find((v) => v.id === catalog.default_venue)
      ?? catalog.venues[0];
    text.textContent = `正在加载 ${initVenue.name}…`;
    await loadModels();
    const ds = await loadDataset(initVenue.data_dir, initVenue);
    text.textContent = "正在生成场景…";
    await new Promise((r) => requestAnimationFrame(r));
    const app = new App(document.getElementById("viewport")!);
    app.catalog = catalog;
    app.load(ds);
    const ui = new UI(app);
    ui.init();
    new Extras(app).init();
    const orgView = new OrganizerView(app);
    void orgView.init();
    if (matchMedia("(max-width: 760px)").matches) document.getElementById("panel")!.classList.add("collapsed");
    applyHash(app);
    app.listeners.push(() => writeHash(app));
    let hashTimer = 0;
    const prevOnChange = app.fpv.onChange;
    app.fpv.onChange = () => {
      prevOnChange?.();
      if (app.mode === "fpv") {
        window.clearTimeout(hashTimer);
        hashTimer = window.setTimeout(() => writeHash(app), 180);
      }
    };
    loading.classList.add("done");
    (window as unknown as { app: App }).app = app;
  } catch (e) {
    console.error(e);
    text.textContent = "加载失败：" + (e instanceof Error ? e.message : String(e));
  }
}

main();

/** 座位链接：#venue=<场馆ID>&seat=<看台ID>/<分区ID>/<排号>/<座位号>&view=fpv&heads=1 */
function applyHash(app: App) {
  const h = new URLSearchParams(location.hash.slice(1));
  const seat = h.get("seat");
  if (!seat) return;
  const [sid, secId, rowS, seatS] = seat.split("/");
  const st = app.ds.stands.grandstands.find((g) => g.id === sid);
  const sec = st?.sections.find((s) => s.id === secId);
  if (!st || !sec) return;
  if (h.get("heads") === "1") app.setOption("heads", true);
  if (h.get("replay") === "1") app.setOption("replay", true);
  const r = Math.max(0, (sec.row_labels?.indexOf(rowS) ?? -1) >= 0 ? sec.row_labels!.indexOf(rowS) : parseInt(rowS, 10) - 1);
  app.select(st, sec, r, nearestSeatByNumber(sec, r, parseInt(seatS, 10) || 1), h.get("view") !== "fpv");
  if (h.get("view") === "fpv") app.enterFPV(false);
  const fov = parseFloat(h.get("fov") ?? "");
  if (Number.isFinite(fov) && fov > 0) {
    app.fpv.fov = fov;
    if (app.mode === "fpv") app.fpv.setFov(fov);
  }
  const az = parseFloat(h.get("az") ?? "");
  if (Number.isFinite(az)) {
    app.fpv.az = (az * Math.PI) / 180;
    if (app.mode === "fpv") app.fpv.apply();
  }
}

function writeHash(app: App) {
  if (document.body.classList.contains("organizer")) return;
  const s = app.sel;
  const defId = app.catalog?.default_venue ?? "sic";
  const curVenueId = app.ds?.venue?.id ?? defId;
  const p = new URLSearchParams();
  if (curVenueId !== defId) p.set("venue", curVenueId);
  if (s) {
    const row = s.sec.row_labels?.[s.row] ?? String(s.row + 1);
    p.set("seat", `${s.stand.id}/${s.sec.id}/${row}/${seatNumber(s.sec, s.row, s.seat)}`);
    if (app.mode === "fpv") {
      p.set("view", "fpv");
      const azDeg = ((((app.fpv.az * 180) / Math.PI) % 360) + 360) % 360;
      p.set("az", azDeg.toFixed(1));
      p.set("fov", app.fpv.fov.toFixed(1));
    }
    if (app.opts.heads) p.set("heads", "1");
  }
  const qs = p.toString().replace(/%2F/g, "/");
  history.replaceState(null, "", qs ? "#" + qs : location.pathname + location.search);
}
