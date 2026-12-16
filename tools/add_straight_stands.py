#!/usr/bin/env python3
"""把官方 2026 在售、但 OpenStreetMap 中没有看台建筑的两座直道看台写入 public/data/ymc/grandstands.json。

依据（详见每座看台的 sources）：
- 位置关系：官方 2025 场地图；Oversteer48 北/西看台指南；Koobit 航拍；Esri World Imagery（改建前影像，仅用于量测场地）。
- 北直道看台：Oversteer48 座位图为 1–11 共 11 个分区、单层、全覆盖低顶棚。
- 西直道看台：Oversteer48 称 2022 年新增的小型临时看台；2023 年现场视频可见白色单坡布顶、前排立柱、约 10–12 排深色座椅。
没有公开资料的量（排数、分区宽度、首排高度、座椅颜色、西直道分区编号）均为估算，confidence 标为“参数估算”。
可重复运行：先删除同 id 的旧条目再写入。
"""
import json, math, os

ROOT = os.path.join(os.path.dirname(__file__), "..", "public", "data", "ymc")
gs_path = os.path.join(ROOT, "grandstands.json")
gs = json.load(open(gs_path, encoding="utf-8"))
tr = json.load(open(os.path.join(ROOT, "track.json"), encoding="utf-8"))
cl, S = tr["centerline"], tr["s_m"]

def at_s(s):
    i = min(range(len(S)), key=lambda k: abs(S[k] - s))
    return cl[i]

ROWS_ALL = list("ABCDEFGHJKLMNPQRSTUVWXYZ")  # 无 I、O
ROWS_STRAIGHT = list("ABCDEFGHIJKLMNPQ")       # 官方选座图：两座直道看台的排号含 I、不含 O，共 16 排
OFFICIAL = json.load(open(os.path.join(os.path.dirname(__file__), "official", "ticketmaster_seating_2026.json"), encoding="utf-8"))["stands"]
TM_SRC = "Ticketmaster 阿联酋站（官方售票合作方）2026 年赛事选座数据，mapsapi.tmol.co 座位几何接口，2026-11-24 读取"

feat = json.load(open(os.path.join(ROOT, "features.json"), encoding="utf-8"))
BLD = [b["footprint"] for b in feat.get("buildings", []) if len(b.get("footprint", [])) >= 3]

def bld_dist(x, y):
    """点到最近建筑轮廓的距离（落在建筑内返回 0）。"""
    best = 1e9
    for poly in BLD:
        inside = False
        n = len(poly)
        for i in range(n):
            x1, y1 = poly[i][:2]; x2, y2 = poly[(i + 1) % n][:2]
            if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
                inside = not inside
            ex, ey = x2 - x1, y2 - y1
            q = max(0.0, min(1.0, ((x - x1) * ex + (y - y1) * ey) / (ex * ex + ey * ey or 1)))
            best = min(best, math.hypot(x - x1 - ex * q, y - y1 - ey * q))
        if inside:
            return 0.0
    return best

def s_near(x, y):
    i = min(range(len(cl)), key=lambda k: (cl[k][0] - x) ** 2 + (cl[k][1] - y) ** 2)
    return S[i]

def build(cfg):
    if "front" in cfg:
        # 前沿线直接取自实测轮廓：front = (北端点, 南端点)
        pN, pS = cfg["front"]
        cfg["s0"], cfg["s1"] = s_near(*pN), s_near(*pS)
        a, b = at_s(cfg["s0"]), at_s(cfg["s1"])
        L = math.hypot(pS[0] - pN[0], pS[1] - pN[1])
        d = ((pS[0] - pN[0]) / L, (pS[1] - pN[1]) / L)
        west = (d[1], -d[0])
    else:
        a, b = at_s(cfg["s0"]), at_s(cfg["s1"])          # a = 靠北端（先经过），b = 靠南端（后经过）
        L = math.hypot(b[0] - a[0], b[1] - a[1])
        d = ((b[0] - a[0]) / L, (b[1] - a[1]) / L)        # 行车方向
        west = (d[1], -d[0])                              # 行车方向右侧 = 赛道外侧（西）
        off = cfg["offset"]
        pN = (a[0] + west[0] * off, a[1] + west[1] * off)
        pS = (b[0] + west[0] * off, b[1] + west[1] * off)
    face = (-west[0], -west[1])                       # 朝向赛道
    az = (math.degrees(math.atan2(face[0], face[1])) + 360) % 360
    ground = round(min(a[2], b[2]) + 0.2, 3)
    rows = cfg["rows"]
    row_labels = cfg.get("row_labels") or ROWS_ALL[:rows]
    depth_end = cfg["setback"] + rows * cfg["row_depth"]
    secs = []
    if "official" in cfg:
        # 官方选座数据：每区的座位网格（哪一排哪一列有座位、票面座位号）。座位从赛道看向看台自左向右编号，区号从南到北递增。
        spec = cfg["official"]                          # {区号: {positions, seats, rows: {排: [[起, 止], ...]}}}
        names = sorted(n for n in spec if n.startswith(cfg["prefix"]))   # 区号从南到北递增
        total_pos = sum(spec[n]["positions"] for n in names)
        pitch = cfg.get("seat_pitch") or L / total_pos
        cum = 0
        for name in names:
            x = spec[name]
            u0, u1 = cum * pitch, (cum + x["positions"]) * pitch      # 距南端的距离
            fr = (pS[0] - d[0] * u0, pS[1] - d[1] * u0)
            to = (pS[0] - d[0] * u1, pS[1] - d[1] * u1)
            labels = list(x["rows"])
            secs.append({
                "id": f"{cfg['prefix']}-{name[-2:]}",
                "front_edge": {"from": [round(fr[0], 2), round(fr[1], 2)], "to": [round(to[0], 2), round(to[1], 2)]},
                "rows": len(labels), "row_labels": labels, "seats_per_row": x["positions"], "seat_width_m": round(pitch, 4),
                "first_row_z_m": cfg["first_row_z"], "first_row_setback_m": cfg["setback"],
                "row_depth_m": cfg["row_depth"], "row_rise_m": cfg["row_rise"],
                "aisles_after_seat": [], "row_ranges": [x["rows"][l] for l in labels], "official_seats": x["seats"],
                "seat_numbering": "从赛道看向看台自左向右（面向赛道时 1 号座在右侧）；座位号取自官方选座数据，过道处跳号",
                "facing_azimuth_deg": round(az, 1), "tier": cfg["tier"], "sources": cfg["sec_sources"], "ground_z_m": ground,
            })
            cum += x["positions"]
    else:
      n = cfg["blocks"]
      blockL = L / n
      gap = 0.6
      for k in range(n):
        t0, t1 = (n - 1 - k) / n, (n - k) / n
        to = (pN[0] + (pS[0] - pN[0]) * t0 + d[0] * gap / 2, pN[1] + (pS[1] - pN[1]) * t0 + d[1] * gap / 2)
        fr = (pN[0] + (pS[0] - pN[0]) * t1 - d[0] * gap / 2, pN[1] + (pS[1] - pN[1]) * t1 - d[1] * gap / 2)
        seats = int((blockL - gap) / 0.5)
        secs.append({
            "id": f"{cfg['prefix']}-{k + 1:02d}",
            "front_edge": {"from": [round(fr[0], 2), round(fr[1], 2)], "to": [round(to[0], 2), round(to[1], 2)]},
            "rows": rows, "row_labels": row_labels, "seats_per_row": seats, "seat_width_m": 0.5,
            "first_row_z_m": cfg["first_row_z"], "first_row_setback_m": cfg["setback"],
            "row_depth_m": cfg["row_depth"], "row_rise_m": cfg["row_rise"], "aisles_after_seat": [],
            "seat_numbering": "从赛道看向看台自左向右（面向赛道时 1 号座在右侧）",
            "facing_azimuth_deg": round(az, 1), "tier": cfg["tier"], "sources": cfg["sec_sources"], "ground_z_m": ground,
        })
    def P(t, back):
        return [round(pN[0] + (pS[0] - pN[0]) * t + west[0] * back, 2), round(pN[1] + (pS[1] - pN[1]) * t + west[1] * back, 2)]
    footprint = cfg.get("footprint") or [P(0, -0.5), P(1, -0.5), P(1, depth_end + 1.2), P(0, depth_end + 1.2)]
    roof_fp = [P(0, -1.5), P(1, -1.5), P(1, depth_end + 0.8), P(0, depth_end + 0.8)]
    top_seat = cfg["first_row_z"] + (rows - 1) * cfg["row_rise"]
    # 赛道外沿的护墙与防护网（位置按其余看台的做法估算）
    hw = 7.0
    fence_off = hw + 3.0
    fA = [round(a[0] + west[0] * fence_off, 2), round(a[1] + west[1] * fence_off, 2)]
    fB = [round(b[0] + west[0] * fence_off, 2), round(b[1] + west[1] * fence_off, 2)]
    obstructions = [
        {"type": "wall", "polyline": [fA, fB], "base_z_m": ground, "height_m": 1.0, "porosity": 0.0, "confidence": "参数估算", "yearly": False, "note": f"{cfg['name']}前方赛道外侧护墙（估算）"},
        {"type": "fence", "polyline": [fA, fB], "base_z_m": round(ground + 1.0, 3), "height_m": 2.5, "porosity": 0.7, "confidence": "参数估算", "yearly": False, "note": f"{cfg['name']}前方防护网（现场视频可见，尺寸估算）"},
    ]
    # 大屏放在赛道内侧、看台正对面；若该处已有建筑，沿赛道前后挪到离建筑 ≥ 14 m 的位置
    sc = None
    for ds_ in (0, -20, 20, -40, 40, -60, 60):
        mid = at_s((cfg["s0"] + cfg["s1"]) / 2 + ds_)
        cand = (mid[0] - west[0] * 24, mid[1] - west[1] * 24)
        if bld_dist(cand[0], cand[1]) >= 14:
            sc = [round(cand[0], 2), round(cand[1], 2), round(ground + 7.5, 2)]
            break
    if sc is None:
        mid = at_s((cfg["s0"] + cfg["s1"]) / 2)
        sc = [round(mid[0] - west[0] * 24, 2), round(mid[1] - west[1] * 24, 2), round(ground + 7.5, 2)]
    screen_az = (math.degrees(math.atan2(west[0], west[1])) + 360) % 360
    screens = [{
        "center": sc, "width_m": 12.0, "height_m": 6.75, "facing_azimuth_deg": round(screen_az, 1), "yearly": True, "mount": "pole",
        "confidence": "参数估算", "source": cfg["screen_source"], "double_sided": False,
    }]
    return {
        "id": cfg["id"], "name": cfg["name"], "name_en": cfg["name_en"], "status": "参数估算", "structure": "temporary",
        "footprint": footprint,
        "front_edge": {"from": [round(pS[0], 2), round(pS[1], 2)], "to": [round(pN[0], 2), round(pN[1], 2)]},
        "facing_azimuth_deg": round(az, 1), "base_z_m": ground,
        "roof": {"exists": True, "style": "panel", "continuous": bool(cfg.get("continuous_roof")), "height_m": round(top_seat + 3.4, 2), "covers_rows_from_back": rows, "footprint": cfg.get("footprint") or roof_fp},
        "sections": secs, "obstructions": obstructions, "screens": screens,
        "sources": cfg["sources"], "seat_colors": [cfg["seat_color"]], "seat_color_note": cfg["seat_note"],
    }

# 北直道看台：轮廓量自用户提供的 Google Earth 截图（影像日期 2025-11-14）。
# 截图用 SIFT 特征匹配配准到 Esri World Imagery（162 个内点，残差中位数 0.7 m、90 分位 1.4 m），
# 再沿长轴逐米找白色顶棚的两侧边缘拟合直线；北段约 56 m 被截图里的坐标文字挡住，按两侧边线延长到顶棚北端。
NS_FOOTPRINT = [[-101.9, 851.6], [-174.2, 638.5], [-188.6, 643.1], [-116.3, 856.2]]   # 东北、东南、西南、西北
NS = build({
    "id": "YMC-NSTRAIGHT", "name": "北直道看台（North Straight）", "name_en": "North Straight Grandstand", "prefix": "NS",
    "front": (tuple(NS_FOOTPRINT[0]), tuple(NS_FOOTPRINT[1])), "footprint": NS_FOOTPRINT, "continuous_roof": True,
    "official": OFFICIAL["nstraight"]["sections"], "rows": 16, "row_labels": ROWS_STRAIGHT,
    "first_row_z": 2.2, "setback": 0.9, "row_depth": 0.85, "row_rise": 0.40, "tier": "单层临时看台",
    "seat_color": "#3c3f45",
    "seat_note": "座椅颜色未找到实拍，暂按西直道看台现场视频的判读结果（深灰色）处理，未核实",
    "screen_source": "Oversteer48：赛道内侧有一块北直道看台可见的大屏（位置与尺寸为估算）",
    "sec_sources": [
        {"field": "id/rows/row_labels/seats_per_row/aisles", "source": TM_SRC + "：12 个分区 NS00–NS11，每区 16 排 A–Q（含 I、不含 O），共 6,117 个座位；NS00 每排 81 个座位位置、NS01 48、NS11 45、NS06 33、其余 30；每 30 个位置留 3 个位置宽的楼梯过道。官方图中赛道行车方向指向 NS00 一端，即 NS00 在南端、NS11 紧邻北看台。模型逐排采用官方座位号，座位总数与官方一致", "confidence": "照片校正"},
        {"field": "seat_width_m", "source": "实测顶棚长 225 m ÷ 官方 447 个座位位置 ≈ 0.503 m/座，两个独立来源吻合", "confidence": "照片校正"},
        {"field": "first_row_z_m/row_rise_m/row_depth_m", "source": "未找到官方剖面或高度数据。16 排须容纳在 15 m 进深的顶棚下，排距取 0.85 m；首排高度与排高取临时看台常见值，未核实", "confidence": "参数估算"},
    ],
    "sources": [
        {"field": "存在与位置", "source": "官方 2026 购票页（T5–T6 之间最长直道旁）https://www.abudhabigp.com/en/formula1/tickets-2026/north-straight-grandstand-club-4day ；亚斯码头赛道官网 2022-06-21 公告：为 2022 年新建、位于 5 号弯与 6 号弯之间 https://www.yasmarinacircuit.com/en/w/new-grandstand-at-adgp-2022-2", "confidence": "照片校正"},
        {"field": "footprint", "source": "Google Earth 影像（日期 2025-11-14，用户截图）：紧接北看台西翼南端的一条连续白色顶棚，长约 225 m、宽 15 m，靠赛道一侧距赛道中线约 38–39 m。OpenStreetMap 中没有该看台。Sentinel-2 显示 2026-11-18 的顶棚与 2025 年赛季处在同一横向位置（约 ±5 m）", "confidence": "照片校正"},
        {"field": "roof", "source": "Google Earth 2025-11-14 影像：连续白色顶棚，中间有一条纵向屋脊线；Trackside Seats、Oversteer48 均称全部座位有顶棚覆盖。高度为估算", "confidence": "参数估算"},
    ],
})

# 西直道看台：轮廓量自用户提供的 Google Earth 截图（影像日期 2025-11-14），方法同北直道看台
#（配准内点 124 个，残差中位数 0.7 m）。南段约 31 m 被截图里的地点标签挡住，按两侧边线延长，南端位置有约 ±4 m 的不确定。
# OpenStreetMap way/1575292260 是同一座构筑物，但轮廓比这期影像里的顶棚离赛道远约 10 m，故不采用，并从建筑列表中移除以免重复。
WS_OSM_ID = "way/1575292260"
WS_FOOTPRINT = [[-336.1, 122.5], [-371.7, 15.8], [-387.1, 20.5], [-350.2, 126.8]]   # 东北、东南、西南、西北
WS = build({
    "id": "YMC-WSTRAIGHT", "name": "西直道看台（West Straight）", "name_en": "West Straight Grandstand", "prefix": "WS",
    "front": (tuple(WS_FOOTPRINT[0]), tuple(WS_FOOTPRINT[1])), "footprint": WS_FOOTPRINT, "continuous_roof": True,
    "official": OFFICIAL["wstraight"]["sections"], "rows": 16, "row_labels": ROWS_STRAIGHT, "seat_pitch": 0.5,
    "first_row_z": 2.5, "setback": 0.9, "row_depth": 0.85, "row_rise": 0.40, "tier": "单层临时看台",
    "seat_color": "#3c3f45",
    "seat_note": "2023 年现场视频（YouTube LsQwkb2tjVw）经视频分析工具判读为深灰/黑色塑料桶形座椅",
    "screen_source": "2023 年现场视频：看台正对面、赛道另一侧有一块大屏（位置与尺寸为估算）",
    "sec_sources": [
        {"field": "id/rows/row_labels/seats_per_row/aisles", "source": TM_SRC + "：6 个分区 WS01–WS06，每区 16 排 A–Q（含 I、不含 O），共 3,048 个座位；每排座位位置数依次为 45、30、30、48、30、42。官方图中赛道行车方向指向 WS01 一端，即 WS01 在南端（靠西看台）。模型逐排采用官方座位号，座位总数与官方一致", "confidence": "照片校正"},
        {"field": "first_row_z_m/row_rise_m/row_depth_m", "source": "未找到官方剖面或高度数据，取值同北直道看台，未核实", "confidence": "参数估算"},
    ],
    "sources": [
        {"field": "存在与位置", "source": "官方 2026 购票页 https://www.abudhabigp.com/en/formula1/tickets-2026/west-straight-grandstand-4day ；官方 2025 场地图（紧邻西看台北侧、赛道外侧）；Oversteer48：2022 年新增的小型临时看台", "confidence": "照片校正"},
        {"field": "footprint", "source": "Google Earth 影像（日期 2025-11-14，用户截图）：紧邻西看台北端的一条连续白色顶棚，宽约 15 m，靠赛道一侧距赛道中线约 30–32 m，北端清晰可见；南段约 31 m 被截图里的地点标签挡住。长度取官方 225 个座位位置 × 0.5 m = 112.5 m，自北端量起（截图中能看到白色顶棚的最远处约 114 m，两者吻合）。Sentinel-2 显示 2026 年 10–11 月顶棚的亮度峰值比 2024、2025 年向外移动约 5–8 m，今年搭建的位置可能比本轮廓离赛道远几米。OpenStreetMap way/1575292260 是同一座构筑物，轮廓比 2025 年影像离赛道远约 10 m，未采用", "confidence": "照片校正"},
        {"field": "roof", "source": "Google Earth 2025-11-14 与 Esri 2025-10-18 影像：连续的白色顶棚；2023 年现场视频：白色布面单坡顶、前排有立柱。高度为估算", "confidence": "参数估算"},
    ],
})

# 这条 OSM 轮廓原先被当作普通建筑画成方盒，与看台重复，从建筑列表中移除
feat_path = os.path.join(ROOT, "features.json")
n_before = len(feat["buildings"])
feat["buildings"] = [b for b in feat["buildings"] if b.get("osm_id") != WS_OSM_ID]
if len(feat["buildings"]) != n_before:
    json.dump(feat, open(feat_path, "w", encoding="utf-8"), ensure_ascii=False)
    print("removed duplicate generic building", WS_OSM_ID)

gs["grandstands"] = [g for g in gs["grandstands"] if g["id"] not in ("YMC-NSTRAIGHT", "YMC-WSTRAIGHT")] + [NS, WS]
json.dump(gs, open(gs_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

for g in (NS, WS):
    seats = sum(s.get("official_seats") or s["rows"] * s["seats_per_row"] for s in g["sections"])
    print(g["id"], "front", g["front_edge"], "facing", g["facing_azimuth_deg"], "base", g["base_z_m"], "roof h", g["roof"]["height_m"], "sections", len(g["sections"]), "seats", seats)
    print("   footprint", g["footprint"], "screen", g["screens"][0]["center"])
