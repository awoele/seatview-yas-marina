#!/usr/bin/env python3
"""按官方选座数据重建北、西、码头、南四座永久看台的分区。

输入：
  tools/official/ticketmaster_seating_2026.json   官方数据摘要（extract_ticketmaster.py 生成）：每区的座位网格
        （哪一排哪一列有座位、座位号是多少）、图上宽度、相邻区之间的缝宽、上层分区相对一层的位置
  tools/official/model_reference_geometry.json    重建前各分区的前沿线端点与高度类参数
规则：
  - 建筑位置不动：每座看台的前沿线仍是由 OpenStreetMap 建筑轮廓推得的那条线（长度见运行输出）。
  - 沿前沿线的排布全部来自官方选座图：各区宽度、区内楼梯过道、区与区之间的缝，按图上比例整体缩放到前沿线全长。
    由此反算出的座位宽度：北 0.49 m、西 0.48 m、码头 0.50 m、南 0.46 m（官方没有公布座位宽度）。
  - 上层分区在官方图上被拉宽，只取其中心位置（投影到一层前沿线），宽度按一层的座位宽度计算，
    所以上层各区之间留有 2–6 m 的空档（实拍可见上层区块之间有出入口空档，但宽度没有实测）。
    北看台弯顶的上层三个区（N18–N20、N28–N30）在官方图上有透视变形，改为在两侧邻区之间等距排开。
    西看台三层在官方图上是透视画法，位置取二层对应分区。
  - 西看台南翼：二层按图上顺序排满全长；一层三个区从东端排起（图上与二层东端对齐），其后是 T6 缓冲区通道。
  - 弯道处每个分区仍是一段直线（弦），与真实弧线最大相差约 2–5 m。北看台二、三层沿各自后退后的弧线排布
    （比一层的弧线长），弦的中点落在弧线上。
  - 高度类参数（首排高度、排高、排深、后退距离）官方没有数据，沿用重建前的估算值。
可重复运行。
"""
import json, math, os

HERE = os.path.dirname(__file__)
GS_PATH = os.path.join(HERE, "..", "public", "data", "ymc", "grandstands.json")
OFF = json.load(open(os.path.join(HERE, "official", "ticketmaster_seating_2026.json"), encoding="utf-8"))
REF = json.load(open(os.path.join(HERE, "official", "model_reference_geometry.json"), encoding="utf-8"))
PITCH = 0.5
TM_SRC = OFF["source"]

# ---------- 折线工具 ----------
def cum_len(poly):
    c = [0.0]
    for a, b in zip(poly, poly[1:]):
        c.append(c[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
    return c

def point_at(poly, s):
    c = cum_len(poly)
    if s <= 0:
        a, b = poly[0], poly[1]; L = c[1] or 1
        return (a[0] + (b[0] - a[0]) * s / L, a[1] + (b[1] - a[1]) * s / L)
    if s >= c[-1]:
        a, b = poly[-2], poly[-1]; L = (c[-1] - c[-2]) or 1; t = (s - c[-2]) / L
        return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
    for k in range(len(poly) - 1):
        if c[k + 1] >= s:
            L = (c[k + 1] - c[k]) or 1; t = (s - c[k]) / L; a, b = poly[k], poly[k + 1]
            return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)

def project(poly, p):
    """点到折线的最近点对应的弧长。"""
    c = cum_len(poly); best = (1e18, 0.0)
    for k in range(len(poly) - 1):
        a, b = poly[k], poly[k + 1]; ex, ey = b[0] - a[0], b[1] - a[1]; L2 = ex * ex + ey * ey or 1
        t = max(0.0, min(1.0, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / L2))
        d = math.hypot(p[0] - a[0] - ex * t, p[1] - a[1] - ey * t)
        if d < best[0]: best = (d, c[k] + t * math.sqrt(L2))
    return best[1]

def offset_poly(poly, sb):
    """把前沿折线向看台后方（背离折线所围内侧）平移 sb 米，顶点处按角平分线外推。"""
    cx = sum(p[0] for p in poly) / len(poly); cy = sum(p[1] for p in poly) / len(poly)
    nrm = []
    for a, b in zip(poly, poly[1:]):
        L = math.hypot(b[0] - a[0], b[1] - a[1]) or 1; n = (-(b[1] - a[1]) / L, (b[0] - a[0]) / L)
        m = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        if n[0] * (cx - m[0]) + n[1] * (cy - m[1]) < 0: n = (-n[0], -n[1])     # n 指向内侧（赛道一侧）
        nrm.append(n)
    out = []
    for k, p in enumerate(poly):
        n0 = nrm[max(0, k - 1)]; n1 = nrm[min(len(nrm) - 1, k)]
        bx, by = n0[0] + n1[0], n0[1] + n1[1]; bl = math.hypot(bx, by) or 1; bx, by = bx / bl, by / bl
        c = max(0.5, bx * n0[0] + by * n0[1])
        out.append((p[0] - bx * sb / c, p[1] - by * sb / c))
    return out

def map_arc(poly_a, poly_b, s):
    """poly_a 上弧长 s 处的点，对应到顶点一一对应的 poly_b 上的弧长。"""
    ca, cb = cum_len(poly_a), cum_len(poly_b)
    if s <= 0: return s
    if s >= ca[-1]: return cb[-1] + (s - ca[-1])
    for k in range(len(ca) - 1):
        if ca[k + 1] >= s:
            t = (s - ca[k]) / ((ca[k + 1] - ca[k]) or 1)
            return cb[k] + (cb[k + 1] - cb[k]) * t

def chain(secs):
    pts = []
    for s in secs:
        pts += [tuple(s["front_edge"]["from"]), tuple(s["front_edge"]["to"])]
    return pts

def merged(base_secs, extra_secs):
    """把上层分区的端点按弧长插进下层的端点链，弯道处得到更细的前沿折线。"""
    base = chain(base_secs)
    items = [(project(base, p), p) for p in base] + [(project(base, p), p) for p in chain(extra_secs)]
    items.sort(key=lambda x: x[0])
    out = []
    for s, p in items:
        if not out or math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) > 0.8: out.append(p)
    return out

# ---------- 放置 ----------
def chain_fill(key, chain, real_len, m0=0.0, pitch=None):
    """一条前沿线上的分区按官方图上的宽度和缝依次排开。pitch 不给时按全长反算。"""
    st = OFF["stands"][key]; total = st["chain_total"][chain]
    if pitch is None: pitch = (real_len - m0) / total
    sp = {i: (m0 + st["sections"][i]["start"] * pitch, m0 + (st["sections"][i]["start"] + st["sections"][i]["width"]) * pitch) for i in st["chains"][chain]}
    order = st["chains"][chain]
    for a, b in zip(order, order[1:]):      # 弯道处的扇形分区后排比前排宽，按最宽一排算会与邻区略有重叠：在重叠的中点相接
        if sp[a][1] > sp[b][0]:
            m = (sp[a][1] + sp[b][0]) / 2; sp[a] = (sp[a][0], m); sp[b] = (m, sp[b][1])
    return sp, pitch

def chain_centered(key, chain, pitch, centers_from=None):
    """上层分区：中心取官方图上投影到一层前沿线的位置，宽度按一层座位宽度。centers_from 给出时借用另一条线上对应分区的中心。"""
    st = OFF["stands"][key]; out = {}
    src = st["chains"][centers_from] if centers_from else st["chains"][chain]
    for i, j in zip(st["chains"][chain], src):
        c = st["sections"][j]["center"] * pitch; w = st["sections"][i]["width"] * pitch
        out[i] = (c - w / 2, c + w / 2)
    ordered = st["chains"][chain]
    for a, b in zip(ordered, ordered[1:]):          # 相邻两区不允许重叠：重叠时各让一半并留 1 m
        ov = out[a][1] + 1.0 - out[b][0]
        if ov > 0:
            out[a] = (out[a][0] - ov / 2, out[a][1] - ov / 2); out[b] = (out[b][0] + ov / 2, out[b][1] + ov / 2)
    return out

def build_sections(stand_id, key, groups, geom_note):
    """groups: [(poly, {official_id: (s0, s1)}, [参考分区 id])]"""
    off = OFF["stands"][key]["sections"]; ref = {s["id"]: s for s in REF[stand_id]}
    out = []
    for grp in groups:
        poly, spans, ref_ids = grp[:3]; off_sb = grp[3] if len(grp) > 3 else 0.0
        refs = [ref[i] for i in ref_ids]
        ref_s = [project(poly, ((r["front_edge"]["from"][0] + r["front_edge"]["to"][0]) / 2, (r["front_edge"]["from"][1] + r["front_edge"]["to"][1]) / 2)) for r in refs]
        def interp(field, s):
            pts = sorted(zip(ref_s, [r[field] for r in refs]))
            if s <= pts[0][0]: return pts[0][1]
            if s >= pts[-1][0]: return pts[-1][1]
            for (s0, v0), (s1, v1) in zip(pts, pts[1:]):
                if s0 <= s <= s1: return v0 + (v1 - v0) * (s - s0) / ((s1 - s0) or 1)
        for oid, (s0, s1) in spans.items():
            o = off[oid]; sc = (s0 + s1) / 2
            near = refs[min(range(len(refs)), key=lambda k: abs(ref_s[k] - sc))]
            a, b = point_at(poly, s0), point_at(poly, s1)
            L = math.hypot(b[0] - a[0], b[1] - a[1]); d = ((b[0] - a[0]) / L, (b[1] - a[1]) / L)
            az0 = math.radians(near["facing_azimuth_deg"]); f0 = (math.sin(az0), math.cos(az0))
            n = (-d[1], d[0])
            if n[0] * f0[0] + n[1] * f0[1] < 0: n = (d[1], -d[0])
            if off_sb:
                # 上层分区沿自己那一层的弧线排布：弦取足长、中点落在弧线上，再沿朝向前移 sb 得到与一层共用的前沿基准线
                pm = point_at(poly, sc); w = s1 - s0
                a = (pm[0] - d[0] * w / 2 + n[0] * off_sb, pm[1] - d[1] * w / 2 + n[1] * off_sb)
                b = (pm[0] + d[0] * w / 2 + n[0] * off_sb, pm[1] + d[1] * w / 2 + n[1] * off_sb)
                L = w
            labels = list(o["rows"])
            out.append({
                "id": f"{oid[:-2]}-{oid[-2:]}",
                "front_edge": {"from": [round(a[0], 2), round(a[1], 2)], "to": [round(b[0], 2), round(b[1], 2)]},
                "rows": len(labels), "row_labels": labels,
                "seats_per_row": o["positions"], "seat_width_m": round(L / o["positions"], 4),
                "first_row_z_m": round(interp("first_row_z_m", sc), 3), "first_row_setback_m": near["first_row_setback_m"],
                "row_depth_m": near["row_depth_m"], "row_rise_m": near["row_rise_m"],
                "aisles_after_seat": [], "row_ranges": [o["rows"][l] for l in labels], "official_seats": o["seats"],
                "seat_numbering": "从赛道看向看台自左向右（面向赛道时 1 号座在右侧）；座位号为官方票面号",
                "facing_azimuth_deg": round((math.degrees(math.atan2(n[0], n[1])) + 360) % 360, 1),
                "tier": near["tier"],
                "sources": [
                    {"field": "rows/row_labels/row_ranges/seats_per_row", "source": TM_SRC + f"：{oid} 区 {len(labels)} 排、{o['seats']} 座，座位号最大 {o['max_seat_no']}；含楼梯过道共 {o['positions']} 列", "confidence": "照片校正"},
                    {"field": "front_edge", "source": geom_note, "confidence": "参数估算"},
                    {"field": "first_row_z_m/row_rise_m/row_depth_m/first_row_setback_m", "source": "官方没有公布高度与剖面数据，沿用重建前的估算值（按位置插值）", "confidence": "参数估算"},
                ],
                "ground_z_m": round(interp("ground_z_m", sc), 3),
            })
    out.sort(key=lambda s: s["id"])
    return out

def mid(i):
    return f"{i[:-2]}-{i[-2:]}"

def refs_of(key, chain):
    return [mid(i) for i in OFF["stands"][key]["chains"][chain]]

def gaps_of(spans):
    v = sorted(spans.values()); return [round(b[0] - a[1], 2) for a, b in zip(v, v[1:])]

report = {}
new = {}

def spread_evenly(spans, before, group, after):
    """弯顶的上层分区：官方图在弯道处带透视变形，投影位置不可靠，改为在两侧邻区之间等距排开。"""
    lo, hi = spans[before][1], spans[after][0]
    w = [spans[i][1] - spans[i][0] for i in group]
    g = (hi - lo - sum(w)) / (len(group) + 1); s = lo + g
    for i, wi in zip(group, w):
        spans[i] = (s, s + wi); s += wi + g
    return g

# ---------- 北看台（U 形，三层共用一条前沿线） ----------
R = {s["id"]: s for s in REF["YMC-NORTH"]}
polyN = merged([R[i] for i in refs_of("north", "L1")], [R[i] for i in refs_of("north", "L2")])
LN = cum_len(polyN)[-1]
l1, pN = chain_fill("north", "L1", LN)
SB2, SB3 = R["N-14"]["first_row_setback_m"], R["N-24"]["first_row_setback_m"]
polyN2, polyN3 = offset_poly(polyN, SB2), offset_poly(polyN, SB3)       # 二、三层各自的前沿弧线（比一层靠后、弯道处更长）
def upper_north(chain, poly_off, before, group, after):
    sp = chain_centered("north", chain, pN)
    for i, (a, b) in sp.items():
        c = map_arc(polyN, poly_off, (a + b) / 2); sp[i] = (c - (b - a) / 2, c + (b - a) / 2)
    g = spread_evenly(sp, before, group, after)
    return sp, g
l2, gA2 = upper_north("L2", polyN2, "N17", ["N18", "N19", "N20"], "N21")
l3, gA3 = upper_north("L3", polyN3, "N27", ["N28", "N29", "N30"], "N31")
note = f"建筑前沿线来自 OpenStreetMap 轮廓（长 {LN:.0f} m）；各区宽度、区内过道和区间缝按官方选座图的比例排布，反算座位宽 {pN:.3f} m；二、三层取官方图上的中心位置、宽度按同一座位宽计算，弯顶三个区在两侧邻区之间等距排开；弯道处每区为一段弦"
new["YMC-NORTH"] = build_sections("YMC-NORTH", "north", [(polyN, l1, refs_of("north", "L1")), (polyN2, l2, refs_of("north", "L2"), SB2), (polyN3, l3, refs_of("north", "L3"), SB3)], note)
report["YMC-NORTH"] = f"front {LN:.1f} m (L2 line {cum_len(polyN2)[-1]:.1f}, L3 line {cum_len(polyN3)[-1]:.1f}) pitch {pN:.3f}; L1 gaps {gaps_of(l1)}; L2 gaps {gaps_of(l2)}; L3 gaps {gaps_of(l3)}"

# ---------- 西看台（L 形：南翼 + 东向翼） ----------
R = {s["id"]: s for s in REF["YMC-WEST"]}
polyS = [tuple(R["W-00"]["front_edge"]["from"]), tuple(R["W-02"]["front_edge"]["to"])]
polyE = [tuple(R["W-03"]["front_edge"]["from"]), tuple(R["W-08"]["front_edge"]["to"])]
LS, LE = cum_len(polyS)[-1], cum_len(polyE)[-1]
e1, pW = chain_fill("west", "E1", LE)
e2 = chain_centered("west", "E2", pW); e3 = chain_centered("west", "E3", pW, centers_from="E2")
mS = max(0.0, (LS - OFF["stands"]["west"]["chain_total"]["S2"] * pW) / 2)
s2, pS2 = chain_fill("west", "S2", LS, mS, pW if mS > 0 else None)
s3 = {b: ((s2[a][0] + s2[a][1]) / 2 - OFF["stands"]["west"]["sections"][b]["width"] * pS2 / 2, (s2[a][0] + s2[a][1]) / 2 + OFF["stands"]["west"]["sections"][b]["width"] * pS2 / 2)
      for a, b in zip(OFF["stands"]["west"]["chains"]["S2"], OFF["stands"]["west"]["chains"]["S3"])}
s1, _ = chain_fill("west", "S1", LS, mS, pS2)
note = f"建筑前沿线来自 OpenStreetMap 轮廓（南翼 {LS:.0f} m、东向翼 {LE:.0f} m）；各区宽度、区内过道和区间缝按官方选座图的比例排布，反算座位宽 {pW:.3f} m；二层取官方图上的位置、三层与二层对齐；南翼一层自东端排起，其后为 T6 缓冲区通道"
new["YMC-WEST"] = build_sections("YMC-WEST", "west", [
    (polyS, s1, refs_of("west", "S1")), (polyE, e1, refs_of("west", "E1")),
    (polyS, s2, refs_of("west", "S2")), (polyE, e2, refs_of("west", "E2")),
    (polyS, s3, refs_of("west", "S3")), (polyE, e3, refs_of("west", "E3"))], note)
report["YMC-WEST"] = f"east wing {LE:.1f} m pitch {pW:.3f}; E1 gaps {gaps_of(e1)}; E2 {[(round(a,1),round(b,1)) for a,b in e2.values()]}; south wing {LS:.1f} m: S1 {[(round(a,1),round(b,1)) for a,b in s1.values()]} S2 {[(round(a,1),round(b,1)) for a,b in s2.values()]}"

# ---------- 码头看台 ----------
R = {s["id"]: s for s in REF["YMC-MARINA"]}
polyM = [tuple(R["MR-01"]["front_edge"]["from"]), tuple(R["MR-07"]["front_edge"]["to"])]
m1, pM = chain_fill("marina", "M", cum_len(polyM)[-1])
note = f"建筑前沿线来自 OpenStreetMap 轮廓（长 {cum_len(polyM)[-1]:.0f} m）；官方图中七个区首尾相接，过道即座位号空缺，反算座位宽 {pM:.3f} m"
new["YMC-MARINA"] = build_sections("YMC-MARINA", "marina", [(polyM, m1, refs_of("marina", "M"))], note)
report["YMC-MARINA"] = f"front {cum_len(polyM)[-1]:.1f} m pitch {pM:.4f} gaps {gaps_of(m1)}"

# ---------- 南看台 ----------
R = {s["id"]: s for s in REF["YMC-SOUTH"]}
polySo = [tuple(R["S-01"]["front_edge"]["from"]), tuple(R["S-04"]["front_edge"]["to"])]
a1, pSo = chain_fill("south", "LOW", cum_len(polySo)[-1])
a2, _ = chain_fill("south", "UP", cum_len(polySo)[-1])
note = f"建筑前沿线来自 OpenStreetMap 轮廓（长 {cum_len(polySo)[-1]:.0f} m）；各区宽度、区内过道和区间缝按官方选座图的比例排布，反算座位宽 {pSo:.3f} m；上层与下层各区对齐"
new["YMC-SOUTH"] = build_sections("YMC-SOUTH", "south", [(polySo, a1, refs_of("south", "LOW")), (polySo, a2, refs_of("south", "UP"))], note)
report["YMC-SOUTH"] = f"front {cum_len(polySo)[-1]:.1f} m pitch {pSo:.3f} gaps {gaps_of(a1)}"

gs = json.load(open(GS_PATH, encoding="utf-8"))
keymap = {"YMC-NORTH": "north", "YMC-WEST": "west", "YMC-MARINA": "marina", "YMC-SOUTH": "south"}
for g in gs["grandstands"]:
    if g["id"] in new:
        before = sum(s.get("official_seats") or s["rows"] * s["seats_per_row"] for s in g["sections"])
        g["sections"] = new[g["id"]]
        tot = sum(sum(r[1] - r[0] + 1 for rr in s["row_ranges"] for r in rr) for s in g["sections"])
        assert tot == OFF["stands"][keymap[g["id"]]]["total"], (g["id"], tot)
        g["sources"] = [n for n in g.get("sources", []) if n.get("field") != "sections"] + [{"field": "sections", "source": TM_SRC + f"：共 {tot:,} 座", "confidence": "照片校正"}]
        if g["id"] == "YMC-MARINA": g["roof"]["covers_rows_from_back"] = 16
        print(g["id"], "sections", len(g["sections"]), "seats", tot, "(before:", before, ")\n   ", report[g["id"]])
json.dump(gs, open(GS_PATH, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
