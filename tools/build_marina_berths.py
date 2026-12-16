#!/usr/bin/env python3
"""码头泊位生成（B-02 第二轮修复）：OSM man_made=pier 栈桥几何 + Esri z18 卫星图约束。

- 栈桥/码头步道：features.json real_surface.pier_polys（OSM man_made=pier，已核实）。
- 水域掩膜：卫星暗色水面像素与栈桥一起做 3.5 m 闭运算（贴栈桥的白色船体并入水域），
  扣除建筑足迹、栈桥本体、赛道/维修通道缓冲，仅保留与 OSM natural=water 连通的部分。
- 泊位（估算）：
  * 指形浮桥（宽 < 4 m、边长 ≥ 5 m）两侧平行靠泊，船长 ≈ 浮桥边长（8–45 m，>26 m 分段）；
  * 其余栈桥/岸壁边按 7 m 中心距（6–8 m 估算）船首垂直靠泊，船长 14 m，
    且只保留卫星图上该位置可见船体（亮色像素占比 ≥ 25%）的泊位。
- 约束：船体（内缩 0.3 m 容差）与栈桥相交 ≤ 2%；≥ 92% 落在水域（不上岸）；
  所有泊位不得进入航道中央（补全水面内缩 22 m 且离栈桥 >12 m，估算）；离建筑 ≥ 4 m；船与船不重叠（0.5 m 间隙）。
- 输出：features.json real_surface.marina_berths = [{x, y, hd, L, B, mode, occ, src}]，
  hd 为船长轴方位角（弧度，ENU），occ 为卫星亮色占比（仅供参考）。

用法：python3 tools/build_marina_berths.py <sat_z18.png> <sat_z18.png.json>
"""
import json
import sys
from pathlib import Path as FPath

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from matplotlib.path import Path
from shapely.geometry import Polygon
from shapely.ops import unary_union

ROOT = FPath(__file__).resolve().parents[1]
FEAT = ROOT / "public/data/ymc/features.json"
TRACKF = ROOT / "public/data/ymc/track.json"

X0, X1, Y0, Y1 = -120.0, 460.0, -620.0, -40.0  # 码头范围（ENU m）
FAIRWAY_INSET = 22.0  # 航道中央保留区：OSM 水体内缩 22 m（估算）


def disk(k):
    a = np.arange(-k, k + 1) ** 2
    return np.add.outer(a, a) <= k * k


MERGE_REACH_M = 40.0  # 只补与 OSM 水体相距 40 m 内的港池像素（估算，防止误并入远处深色屋顶/阴影）
# 只在码头岸壁框内补全（卫星目视核定）：框外 W 酒店车道阴影、东侧网球场等暗色像素不属于港池
MERGE_BOXES = [(-60.0, -225.0, 360.0, -80.0), (0.0, -560.0, 360.0, -225.0)]  # 北池含西北角；南池从 x=0 起（避开 W 酒店车道）


def merge_basin_water(F, mask, xs, ys, water_osm_u):
    """把卫星港池掩膜（已与 OSM 水体连通、扣除建筑/赛道）矢量化后并入相交的 OSM 水面多边形，写回 F["water"]。"""
    import contourpy
    from shapely.geometry import Polygon as _Poly
    z = np.pad(mask.astype(float), 1)
    dx = xs[1] - xs[0]; dy = ys[1] - ys[0]
    gx = np.r_[xs[0] - dx, xs, xs[-1] + dx]; gy = np.r_[ys[0] - dy, ys, ys[-1] + dy]
    pts, offs = contourpy.contour_generator(x=gx, y=gy, z=z, fill_type="OuterOffset").filled(0.5, 2.0)
    polys = []
    for P, o in zip(pts, offs):
        rings = [P[o[i]:o[i + 1]] for i in range(len(o) - 1)]
        pg = _Poly(rings[0], [r_ for r_ in rings[1:] if len(r_) >= 4]).buffer(0)
        if pg.area > 50:
            polys.append(pg)
    sat_u = unary_union(polys).simplify(0.6)
    from shapely.geometry import box as _box
    add = sat_u.intersection(water_osm_u.buffer(MERGE_REACH_M)).intersection(unary_union([_box(*b_) for b_ in MERGE_BOXES])).difference(water_osm_u)
    add = unary_union([g for g in getattr(add, "geoms", [add]) if g.area > 50])
    new_water, merged_idx = [], []
    hit = add.buffer(0.6)
    for i, w in enumerate(F["water"]):
        pw = _Poly(w).buffer(0) if len(w) >= 3 else None
        if pw is not None and pw.intersects(hit):
            merged_idx.append(i)
    if not merged_idx:
        return water_osm_u
    base = unary_union([_Poly(F["water"][i]).buffer(0) for i in merged_idx] + [add])
    base = base.buffer(0.6, join_style=2).buffer(-0.6, join_style=2)
    holes = []
    for g in getattr(base, "geoms", [base]):
        if g.area < 500:  # 与 OSM 水体不连通的零碎暗斑（如 W 酒店颈部下方 106 m² 阴影）不作水面
            continue
        holes += [round(_Poly(h).area) for h in g.interiors]
        new_water.append([[round(float(x), 2), round(float(y), 2)] for x, y in np.asarray(g.exterior.coords)[:-1]])
    F["water"] = [w for i, w in enumerate(F["water"]) if i not in merged_idx] + new_water
    F["water_marina_merge"] = {
        "note": "码头港池：OSM natural=water 并上 Esri z18 卫星暗色港池（与 OSM 水体连通、距其 ≤40 m、扣建筑/赛道），用于渲染、护岸与泊位",
        "osm_index_merged": merged_idx, "added_m2": round(add.area), "filled_holes_m2": holes,
    }
    print(f"water merge: OSM idx {merged_idx} + {add.area:.0f} m² (holes filled {holes})")
    return unary_union([_Poly(w).buffer(0) for w in F["water"] if len(w) >= 3])


def main(sat_png, sat_json):
    Image.MAX_IMAGE_PIXELS = None
    SM = json.load(open(sat_json))
    r = SM["res"]
    sat = Image.open(sat_png).convert("RGB")
    c0 = int((X0 - SM["xmin"]) / r); c1 = int((X1 - SM["xmin"]) / r)
    r0 = int((SM["ymax"] - Y1) / r); r1 = int((SM["ymax"] - Y0) / r)
    lum = np.asarray(sat.crop((c0, r0, c1, r1))).astype(float).mean(2)
    H, W = lum.shape
    xs = X0 + (np.arange(W) + 0.5) * r
    ys = Y1 - (np.arange(H) + 0.5) * r
    XX, YY = np.meshgrid(xs, ys)
    pts = np.c_[XX.ravel(), YY.ravel()]

    F = json.load(open(FEAT))
    T = json.load(open(TRACKF))
    # 港池水面补全（第二轮 B-02 附带修复）：OSM natural=water 在码头东、南侧明显小于卫星图可见港池，
    # 导致部分 OSM 栈桥与靠泊位落在渲染的“沙地”上。原始 OSM 水面保存在 water_osm（幂等：每次都从它重建）。
    if "water_osm" in F:
        F["water"] = [list(map(list, w)) for w in F["water_osm"]]
    else:
        F["water_osm"] = [list(map(list, w)) for w in F["water"]]

    def mask_of(polys):
        m = np.zeros(H * W, bool)
        for p in polys:
            if len(p) >= 3:
                m |= Path(p).contains_points(pts)
        return m.reshape(H, W)

    piers = F["real_surface"]["pier_polys"]
    pier = mask_of(piers)
    wosm = mask_of(F["water"])
    bld = mask_of([b["footprint"] for b in F["buildings"]])
    from shapely.geometry import LineString
    from shapely import contains_xy
    cl = np.array(T["centerline"])[:, :2]
    trk_poly = LineString(np.vstack([cl, cl[:1]])).buffer(18.0)
    if T.get("pit_lane"):
        trk_poly = trk_poly.union(LineString(np.array(T["pit_lane"])[:, :2]).buffer(14.0))
    trk = contains_xy(trk_poly, pts[:, 0], pts[:, 1]).reshape(H, W)

    dark = lum < 55
    # 水域 = 暗色水面像素与栈桥一起做 3.5 m 闭运算（把贴着栈桥的白色船体并入水域），再扣掉栈桥/建筑/赛道
    basin = ndi.binary_closing(dark | pier, structure=disk(7)) & ~pier & ~bld & ~trk
    lab, _ = ndi.label(basin)
    keep = np.unique(lab[wosm & basin]); keep = keep[keep > 0]
    basin = np.isin(lab, keep)

    bright = (lum > 140) & basin
    pier_u = unary_union([Polygon(p).buffer(0) for p in piers if len(p) >= 3])
    water_osm_u = unary_union([Polygon(p).buffer(0) for p in F["water"] if len(p) >= 3])
    water_u = merge_basin_water(F, basin | (pier & ndi.binary_dilation(basin, structure=disk(3))), xs, ys, water_osm_u)
    # 航道中央（估算）：离岸 > 22 m 且离任何栈桥 > 12 m 的水面；所有泊位都不得进入
    fairway = water_u.buffer(-FAIRWAY_INSET).difference(pier_u.buffer(12.0))
    bld_u = unary_union([Polygon(b["footprint"]).buffer(4.0) for b in F["buildings"]
                         if len(b["footprint"]) >= 3 and Polygon(b["footprint"]).buffer(0).intersects(Polygon([(X0,Y0),(X1,Y0),(X1,Y1),(X0,Y1)]))])

    def rect_stats(cc, ax, L, B):
        """返回矩形内 (水域占比, 亮色船体占比)。用像素网格直接采样（0.5 m）。"""
        nx = np.array([-ax[1], ax[0]])
        u = np.arange(-L / 2 + 0.25, L / 2, 0.5); v = np.arange(-B / 2 + 0.25, B / 2, 0.5)
        U, V = np.meshgrid(u, v)
        Px = cc[0] + U * ax[0] + V * nx[0]; Py = cc[1] + U * ax[1] + V * nx[1]
        ci = ((Px - X0) / r).astype(int); ri = ((Y1 - Py) / r).astype(int)
        ok = (ci >= 0) & (ci < W) & (ri >= 0) & (ri < H)
        if not ok.all():
            return 0.0, 0.0
        return float(basin[ri, ci].mean()), float(bright[ri, ci].mean())

    # 几何泊位（估算）：
    #  指形浮桥（宽 ≤ 4 m、长 ≥ 7 m 的窄条边）→ 两侧平行靠泊，船长 = min(边长 + 2, 45) 按 26 m 一段切分；
    #  其余栈桥/主浮桥边 → 船首垂直靠泊，泊位中心间距 SPACING（6–8 m 估算取 7 m），船长 14 m。
    SPACING = 7.0
    from shapely.geometry import Point as _P
    fingers, mains = [], []
    for poly in ([pier_u] if pier_u.geom_type == "Polygon" else list(pier_u.geoms)):
        for ring in [poly.exterior] + list(poly.interiors):
            C = np.array(ring.coords)
            for k in range(len(C) - 1):
                a0, a1 = C[k], C[k + 1]
                seg = a1 - a0; sl = float(np.linalg.norm(seg))
                if sl < 3.0:
                    continue
                t = seg / sl; mid = (a0 + a1) / 2
                nin = None
                for sg in (1, -1):
                    nn = np.array([-t[1], t[0]]) * sg
                    if poly.contains(_P(*(mid + nn * 0.4))):
                        nin = nn
                if nin is None:
                    continue
                nout = -nin
                if sl >= 5.0 and not poly.contains(_P(*(mid + nin * 4.0))):
                    fingers.append((a0, t, sl, nout))
                else:
                    mains.append((a0, t, sl, nout))
    cands = []
    for a0, t, sl, n in fingers:
        nseg = max(1, int(np.ceil(sl / 26.0)))
        Ls = sl / nseg
        for j in range(nseg):
            L = float(min(max(Ls + (1.0 if nseg == 1 else -1.0), 8.0), 45.0))
            p = a0 + t * (Ls * (j + 0.5))
            B0 = float(np.clip(L / 3.3, 3.4, 9.0))
            for B in sorted({B0, min(B0, 4.2), min(B0, 3.4)}, reverse=True):  # 指形浮桥间距窄时回退船宽
                cands.append((0, p + n * (0.6 + B / 2), t, L if B == B0 else min(L, B * 3.6), B, "finger"))
    for a0, t, sl, n in mains:
        for s0 in np.arange(SPACING / 2, sl - SPACING / 2 + 1e-6, SPACING):
            L, B = 14.0, 4.6
            p = a0 + t * s0
            cands.append((1, p + n * (0.7 + L / 2), n, L, B, "stern_to"))
    out, rej = [], {"land": 0, "pier": 0, "fairway": 0, "building": 0, "overlap": 0, "sat_empty": 0}
    for pri, cc, ax, L, B, mode in sorted(cands, key=lambda c: c[0]):
        fw, fb = rect_stats(cc, ax, L, B)
        if fw < 0.92:
            rej["land"] += 1; continue
        if mode == "stern_to" and fb < 0.25:
            rej["sat_empty"] += 1; continue  # 无指形浮桥的岸壁/主浮桥：仅保留卫星图可见有船的位置
        nx = np.array([-ax[1], ax[0]]); hx, hy = ax * L / 2, nx * B / 2
        rect = Polygon([cc + hx + hy, cc - hx + hy, cc - hx - hy, cc + hx - hy])
        # OSM 栈桥描绘误差约 0.5 m：船体矩形内缩 0.3 m 后与栈桥相交面积须 ≤ 2%
        if rect.buffer(-0.3, join_style=2).intersection(pier_u).area > 0.019 * rect.area:  # 输出坐标四舍五入到 cm，留 0.1% 余量；核查口径为 2%
            rej["pier"] += 1; continue
        # 船体须 ≥ 92% 落在渲染水面（补全后的 features.water）内，不压岸线
        if rect.difference(water_u).area > 0.08 * rect.area:
            rej["land"] += 1; continue
        # 所有泊位不得进入航道中央
        if rect.intersection(fairway).area > 1.0:
            rej["fairway"] += 1; continue
        if rect.intersects(bld_u):
            rej["building"] += 1; continue
        if any(rect.intersects(o["_rect"]) for o in out):
            rej["overlap"] += 1; continue
        out.append({"x": round(float(cc[0]), 2), "y": round(float(cc[1]), 2),
                    "hd": round(float(np.arctan2(ax[1], ax[0])), 4), "L": round(L, 2), "B": round(B, 2),
                    "mode": mode, "occ": round(fb, 2), "src": "osm_pier_geometry", "_rect": rect.buffer(0.5)})
    print("candidates", len(cands), "fingers", len(fingers), "main_edges", len(mains))

    # 统计相邻泊位间距（同一栈桥边、平行靠泊）
    cs = np.array([[o["x"], o["y"]] for o in out])
    from scipy.spatial import cKDTree
    d, _ = cKDTree(cs).query(cs, k=2)
    spacing = d[:, 1]
    berths = [{k: v for k, v in o.items() if k != "_rect"} for o in out]
    F["real_surface"]["marina_berths"] = berths
    F["real_surface"]["marina_berths_source"] = (
        "OSM man_made=pier 栈桥几何生成泊位（指形浮桥两侧平行靠/岸壁 7 m 间距垂直靠，估算），"
        f"Esri World Imagery z18 水域掩膜与船体可见性约束；航道中央=OSM 水体内缩 {FAIRWAY_INSET} m（估算）"
    )
    json.dump(F, open(FEAT, "w"), ensure_ascii=False, separators=(",", ":"))
    Ls = np.array([b["L"] for b in berths]); Bs = np.array([b["B"] for b in berths])
    print(f"berths={len(berths)} rejected={rej}")
    print(f"L p10/p50/p90={np.percentile(Ls,[10,50,90]).round(1)} B p50={np.median(Bs):.1f}")
    print(f"nearest-neighbour spacing p10/p50/p90={np.percentile(spacing,[10,50,90]).round(1)}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
