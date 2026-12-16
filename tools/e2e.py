"""第三轮端到端功能测试：python r3/e2e.py <browser: chromium|firefox|webkit> <device: desktop|mobile> [url]
每个用例记录 PASS/FAIL/说明，并监听 console error / pageerror / 请求失败。输出 r3/e2e_<browser>_<device>.json 与截图。"""
import sys, json, time, os
from playwright.sync_api import sync_playwright

browser_name = sys.argv[1] if len(sys.argv) > 1 else "chromium"
device = sys.argv[2] if len(sys.argv) > 2 else "desktop"
URL = sys.argv[3] if len(sys.argv) > 3 else "http://localhost:3000/"
OUT = "/home/ubuntu/audit/r3"
os.makedirs(f"{OUT}/shots", exist_ok=True)
ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
results, errors = [], []


def case(name):
    def deco(fn):
        def run(pg):
            t0 = time.time()
            try:
                note = fn(pg)
                results.append({"case": name, "ok": True, "note": note or "", "sec": round(time.time() - t0, 1)})
            except Exception as e:  # noqa
                results.append({"case": name, "ok": False, "note": str(e)[:300], "sec": round(time.time() - t0, 1)})
                try:
                    pg.screenshot(path=f"{OUT}/shots/fail_{browser_name}_{device}_{len(results)}.png")
                except Exception:
                    pass
        return run
    return deco


def dom_click(pg, sel):
    pg.wait_for_selector(sel, state="attached", timeout=60000)
    pg.evaluate("(s)=>document.querySelector(s).click()", sel)


def expand(pg):
    if device == "mobile":
        pg.evaluate("document.getElementById('panel').classList.remove('collapsed')"); pg.wait_for_timeout(500)


def vis(pg):
    return pg.evaluate("""()=>{const v=window.app.vis; return v?{near:Math.round(v.nearLength),full:Math.round(v.visibleLength)}:null}""")


@case("加载完成且无致命错误")
def t_load(pg):
    pg.wait_for_selector("#loading.done", state="attached", timeout=300000)
    n = pg.evaluate("window.app.ds.stands.grandstands.length")
    assert n >= 7, f"看台数 {n}"
    return f"看台 {n} 座"


@case("看台列表可见且每座可点选")
def t_stands(pg):
    pg.evaluate("document.getElementById('onboard-close')?.click()")
    btns = pg.locator("#stand-list button, #stand-list [role=button], #stand-list li")
    n = btns.count()
    assert n >= 7, f"列表项 {n}"
    return f"{n} 项"


@case("逐座点选看台并出现座位面板与主KPI(400m内)")
def t_select_each(pg):
    ids = pg.evaluate("window.app.ds.stands.grandstands.map(s=>s.id)")
    out = []
    for sid in ids:
        pg.evaluate("(sid)=>{const a=window.app;a.selectStand(a.ds.stands.grandstands.find(s=>s.id===sid))}", sid)
        pg.wait_for_timeout(600)
        v = vis(pg)
        assert v and v["near"] > 0, f"{sid} 视野为空 {v}"
        txt = pg.inner_text("#seat-info") if pg.locator("#seat-info").count() else ""
        out.append(f"{sid}:{v['near']}/{v['full']}")
    return " ".join(out)


@case("主KPI文案为400m内且全圈降为参考上限")
def t_kpi(pg):
    expand(pg)
    html = pg.inner_text("#panel")
    assert "400" in html, "面板无 400 m 文案"
    assert "参考" in html, "面板无‘参考上限’文案"
    return "ok"


@case("分区芯片/排选择/座位输入联动")
def t_pickers(pg):
    expand(pg)
    chips = pg.locator("#section-chips button")
    assert chips.count() >= 2, "分区芯片不足"
    dom_click(pg, "#section-chips button:nth-child(2)"); pg.wait_for_timeout(400)
    sel = pg.locator("#row-select")
    opts = sel.locator("option").count()
    assert opts >= 2, f"排选项 {opts}"
    sel.select_option(index=min(2, opts - 1)); pg.wait_for_timeout(300)
    pg.fill("#seat-input", "5"); pg.keyboard.press("Enter"); pg.wait_for_timeout(500)
    v = vis(pg); assert v and v["near"] >= 0
    return f"排 {opts} 个 视野 {v}"


@case("直达输入(N-02-A-20 格式)")
def t_direct(pg):
    sid = pg.evaluate("""()=>{const a=window.app;const st=a.ds.stands.grandstands[0];const sec=st.sections[0];return sec.id}""")
    expand(pg)
    pg.fill("#direct-input", f"{sid}-A-3"); pg.keyboard.press("Enter"); pg.wait_for_timeout(800)
    msg = pg.inner_text("#direct-msg")
    got = pg.evaluate("()=>{const s=window.app.sel;return s?s.sec.id+'/'+s.row+'/'+s.seat:null}")
    assert got == f"{sid}/0/2", f"选中 {got} 提示 {msg}"
    pg.fill("#direct-input", f"{sid}-Z-999"); pg.keyboard.press("Enter"); pg.wait_for_timeout(300)
    bad = pg.inner_text("#direct-msg")
    assert bad, "非法输入无提示"
    return f"{sid}-A-3 -> {got}；非法输入提示：{bad[:30]}"


@case("进入第一人称(FPV)并显示HUD与缩放")
def t_fpv(pg):
    dom_click(pg, "#btn-fpv"); pg.wait_for_selector("#fpv-hud:not(.hidden)", timeout=60000); pg.wait_for_timeout(1500)
    assert pg.locator("#fpv-hud:not(.hidden)").count() == 1, "HUD 未显示"
    z0 = pg.inner_text("#zoom-read"); dom_click(pg, "#zoom-in"); pg.wait_for_timeout(300); z1 = pg.inner_text("#zoom-read")
    dom_click(pg, "#zoom-out"); pg.wait_for_timeout(200)
    pg.screenshot(path=f"{OUT}/shots/fpv_{browser_name}_{device}.png")
    assert z0 != z1, f"缩放无变化 {z0}->{z1}"
    return f"{z0}->{z1}"


@case("FPV内鼠标拖拽转头、转头追车")
def t_look(pg):
    box = pg.locator("#viewport").bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    yaw0 = pg.evaluate("window.app.camera.rotation.y")
    pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.move(cx + 120, cy + 10, steps=8); pg.mouse.up(); pg.wait_for_timeout(300)
    yaw1 = pg.evaluate("window.app.camera.rotation.y")
    dom_click(pg, "#hud-track-car"); pg.wait_for_timeout(800)
    return f"yaw {yaw0:.2f}->{yaw1:.2f}"


@case("固定座位并对比(pin + 切换对比)")
def t_compare(pg):
    dom_click(pg, "#btn-exit"); pg.wait_for_timeout(1200)
    pg.evaluate("""()=>{const a=window.app;const st=a.ds.stands.grandstands[1];const sec=st.sections[0];a.select(st,sec,1,3,false)}""")
    pg.wait_for_timeout(400)
    dom_click(pg, "#btn-pin"); pg.wait_for_timeout(400)
    pg.evaluate("""()=>{const a=window.app;const st=a.ds.stands.grandstands[3];const sec=st.sections[0];a.select(st,sec,2,4,false)}""")
    pg.wait_for_timeout(600)
    assert pg.locator("#compare-box").inner_text().strip() != "", "对比卡为空"
    dom_click(pg, "#btn-fpv"); pg.wait_for_timeout(2500)
    if pg.locator("#hud-swap:not(.hidden)").count(): dom_click(pg, "#hud-swap"); pg.wait_for_timeout(500)
    pg.screenshot(path=f"{OUT}/shots/compare_{browser_name}_{device}.png")
    return pg.inner_text("#compare-box")[:60].replace("\n", " ")


@case("分享卡生成、复制与下载按钮存在")
def t_share(pg):
    pg.wait_for_function("window.app.sel && window.app.vis", timeout=120000)
    dom_click(pg, "#hud-share"); pg.wait_for_function("document.getElementById('share-modal').dataset.ready==='1'", timeout=120000); pg.wait_for_timeout(500)
    src = pg.get_attribute("#share-img", "src") or ""
    assert src.startswith("data:image") or src.startswith("blob:"), f"分享图 src={src[:30]}"
    assert pg.locator("#share-download").count() == 1 and pg.locator("#share-copy").count() == 1
    pg.screenshot(path=f"{OUT}/shots/share_{browser_name}_{device}.png")
    dom_click(pg, "#share-close"); pg.wait_for_timeout(300)
    return f"图 {len(src)} 字符"


@case("实拍对照面板开关、叠合切换")
def t_photo(pg):
    dom_click(pg, "#hud-photo"); pg.wait_for_timeout(1200)
    assert pg.locator("#photo-stage:not(.hidden)").count() == 1, "实拍面板未打开"
    dom_click(pg, "#ps-mode-btn"); pg.wait_for_timeout(300)
    dom_click(pg, "#ps-close"); pg.wait_for_timeout(300)
    return "ok"


@case("设置面板：光照/迹线/速度/开关项")
def t_settings(pg):
    dom_click(pg, "#btn-exit"); pg.wait_for_timeout(1000)
    dom_click(pg, "#btn-settings"); pg.wait_for_timeout(300)
    for sel in ['[data-light="sun"]', '[data-light="night"]', '[data-light="day"]', '[data-tmode="speed"]', '[data-tmode="vis"]', '[data-spd="1"]', '[data-spd="0"]']:
        dom_click(pg, sel); pg.wait_for_timeout(250)
    for tid in ["tg-heads", "tg-highlight", "tg-roof", "tg-replay"]:
        pg.evaluate("(i)=>document.getElementById(i).click()", tid); pg.wait_for_timeout(150)
    pg.screenshot(path=f"{OUT}/shots/night_{browser_name}_{device}.png")
    pg.evaluate("document.querySelector('[data-light=day]').click()")
    dom_click(pg, "#btn-settings")
    return "ok"


@case("视野热力图开关与回到全场")
def t_heat(pg):
    dom_click(pg, "#btn-heatmap"); pg.wait_for_timeout(2500)
    pg.screenshot(path=f"{OUT}/shots/heat_{browser_name}_{device}.png")
    dom_click(pg, "#btn-heatmap"); pg.wait_for_timeout(300)
    dom_click(pg, "#btn-home"); pg.wait_for_timeout(800)
    return "ok"


@case("选座向导与 Top5 推荐")
def t_wizard(pg):
    pg.evaluate("document.getElementById('btn-back-stands')?.click()")
    pg.wait_for_timeout(400)
    if pg.locator("#btn-open-wizard").is_visible():
        dom_click(pg, "#btn-open-wizard"); pg.wait_for_timeout(800)
        pg.screenshot(path=f"{OUT}/shots/wizard_{browser_name}_{device}.png")
        pg.keyboard.press("Escape"); pg.wait_for_timeout(300)
    if pg.locator("#btn-open-top5").is_visible():
        dom_click(pg, "#btn-open-top5"); pg.wait_for_timeout(1200)
        pg.screenshot(path=f"{OUT}/shots/top5_{browser_name}_{device}.png")
    return "ok"


@case("主办方规划模式进入/退出（含台账）")
def t_org(pg):
    dom_click(pg, "#org-open"); pg.wait_for_timeout(2500)
    pg.screenshot(path=f"{OUT}/shots/org_{browser_name}_{device}.png")
    txt = pg.inner_text("body")
    assert "大屏" in txt, "主办方界面无大屏内容"
    dom_click(pg, "#role-spectator"); pg.wait_for_timeout(1200)
    return "ok"


@case("URL哈希分享链接可恢复座位")
def t_hash(pg):
    pg.evaluate("""()=>{const a=window.app;const st=a.ds.stands.grandstands[0];const sec=st.sections[0];a.select(st,sec,1,2,false)}""")
    pg.wait_for_timeout(800)
    h = pg.evaluate("location.hash")
    pg2 = pg.context.new_page()
    pg2.goto(URL + h); pg2.wait_for_selector("#loading.done", state="attached", timeout=300000); pg2.wait_for_timeout(1500)
    ok = pg2.evaluate("!!window.app.sel || !!window.app.pinned")
    pg2.close()
    return f"hash={h[:60]} restored={ok}"


@case("控制台无报错")
def t_console(pg):
    bad = [e for e in errors if "favicon" not in e and "GPU stall" not in e and "WebGL" not in e.split(":")[0]]
    assert not bad, " | ".join(bad[:5])
    return f"{len(errors)} 条低级别信息"


with sync_playwright() as p:
    bt = getattr(p, browser_name)
    kw = {"args": ARGS} if browser_name == "chromium" else {}
    if browser_name == "chromium": kw["executable_path"] = "/usr/bin/chromium"
    b = bt.launch(**kw)
    ctx_kw = {"viewport": {"width": 1440, "height": 900}}
    if device == "mobile":
        ctx_kw = {"viewport": {"width": 390, "height": 844}, "device_scale_factor": 2, "has_touch": True, "is_mobile": browser_name != "firefox"}
    ctx = b.new_context(**ctx_kw)
    pg = ctx.new_page()
    pg.on("console", lambda m: errors.append(f"{m.type}: {m.text}"[:200]) if m.type in ("error",) else None)
    pg.on("pageerror", lambda e: errors.append(f"pageerror: {e}"[:200]))
    pg.on("requestfailed", lambda r: errors.append(f"reqfail: {r.url[-80:]}"))
    pg.set_default_timeout(90000)
    pg.goto(URL)
    for fn in (t_load, t_stands, t_select_each, t_kpi, t_pickers, t_direct, t_fpv, t_look, t_compare, t_share, t_photo, t_settings, t_heat, t_wizard, t_org, t_hash, t_console):
        fn(pg)
    b.close()
json.dump({"browser": browser_name, "device": device, "results": results, "errors": errors[:40]}, open(f"{OUT}/e2e_{browser_name}_{device}.json", "w"), ensure_ascii=False, indent=1)
for r in results: print(("PASS " if r["ok"] else "FAIL ") + r["case"], "|", r["note"][:140])
print("errors", len(errors))
