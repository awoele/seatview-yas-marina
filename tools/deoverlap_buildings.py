#!/usr/bin/env python3
"""对各场馆 features.json 中的非看台建筑执行三维高度区间布尔裁剪与微缩退界，根除共面墙体 Z-fighting。"""
import math
import os
import json
from shapely.geometry import Polygon, MultiPolygon, GeometryCollection
from shapely.ops import unary_union


def iter_polys(geom):
    if geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, (MultiPolygon, GeometryCollection)):
        out = []
        for g in geom.geoms:
            out.extend(iter_polys(g))
        return out
    return []


def clean_venue_buildings(path: str) -> None:
    fe = json.load(open(path, encoding="utf-8"))
    base_dir = os.path.dirname(path)
    gs_path = os.path.join(base_dir, "grandstands.json")
    tr_path = os.path.join(base_dir, "track.json")
    from shapely.geometry import LineString
    cl_ls = None
    if os.path.exists(tr_path):
        tr = json.load(open(tr_path, encoding="utf-8"))
        cl_ls = LineString([(p[0], p[1]) for p in tr["centerline"]])

    screen_keepout = Polygon()
    if os.path.exists(gs_path):
        gs = json.load(open(gs_path, encoding="utf-8"))
        sboxes = []
        for g in gs.get("grandstands", []):
            fe_from = g["front_edge"]["from"]
            fe_to = g["front_edge"]["to"]
            for sc in g.get("screens", []):
                cx, cy, cz = sc["center"]
                w, h = sc["width_m"], sc["height_m"]
                if sc.get("mount") == "ground" or cz - h / 2.0 < 6.0:
                    rad = math.radians(sc["facing_azimuth_deg"])
                    fx, fy = math.sin(rad), math.cos(rad)
                    dx, dy = fy, -fx
                    hw, hd = w / 2.0 + 6.0, 8.0
                    pL = (cx - dx*hw, cy - dy*hw)
                    pR = (cx + dx*hw, cy + dy*hw)
                    sboxes.append(Polygon([
                        (cx - dx*hw - fx*hd, cy - dy*hw - fy*hd),
                        (cx + dx*hw - fx*hd, cy + dy*hw - fy*hd),
                        (cx + dx*hw + fx*hd, cy + dy*hw + fy*hd),
                        (cx - dx*hw + fx*hd, cy - dy*hw + fy*hd),
                    ]))
                    # 同时清空从看台前沿到落地巨幕整条视线走廊内的零散小建筑，绝不允许小方墩挡在屏幕正前方
                    wedge = Polygon([fe_from, fe_to, pR, pL]).convex_hull.buffer(4.0)
                    sboxes.append(wedge)
        if sboxes:
            screen_keepout = unary_union(sboxes)
    raw = fe.get("buildings", [])
    gs_blds = []
    work = []
    for b in raw:
        if b.get("type") == "grandstand" or b.get("building") == "grandstand" or len(b.get("footprint", [])) < 3:
            gs_blds.append(b)
            continue
        p = Polygon(b["footprint"]).buffer(0)
        if p.is_empty or p.area < 4.0:
            continue
        # 过滤赛道旁无名称、无真实高度标签的零散小附属方墩（如岗亭、配电箱、移动厕所被默认成 10m 水泥块）
        is_unnamed_est = (not b.get("name")) and (not b.get("role")) and (b.get("height_source") != "osm")
        if is_unnamed_est and cl_ls is not None:
            d_trk = p.distance(cl_ls)
            if p.area < 180.0 and d_trk < 95.0:
                continue
            if p.area < 360.0 and d_trk < 65.0:
                b = dict(b)
                b["height_m"] = min(float(b.get("height_m") or 4.0), 3.6)
        work.append((b, p))

    def prio(b):
        r = b.get("role")
        if r in ("glass_tower", "red_column"):
            return 0
        if r == "tower":
            return 1
        if (b.get("min_height_m") or 0) > 0 or r == "wing_bridge":
            return 3
        return 2

    order = sorted(range(len(work)), key=lambda idx: (prio(work[idx][0]), -(work[idx][0].get("height_m") or 10)))
    accepted = []

    for idx in order:
        b, poly = work[idx]
        z0 = float(b.get("min_height_m") or 0.0)
        z1 = float(b.get("height_m") or 10.0)
        r = b.get("role")
        if r == "wing_bridge" or z0 > 0:
            shrunk = poly.buffer(-0.45, join_style=2)
            if not shrunk.is_empty and shrunk.area > 20:
                poly = shrunk
        elif r not in ("glass_tower", "red_column", "tower"):
            shrunk = poly.buffer(-0.12, join_style=2)
            if not shrunk.is_empty and shrunk.area > 6.0:
                poly = shrunk

        cur = poly
        if not screen_keepout.is_empty and z0 == 0 and r not in ("glass_tower", "red_column", "tower") and poly.area < 1800.0:
            cur = cur.difference(screen_keepout)
            if cur.is_empty:
                continue
        for _, opoly, oz0, oz1 in accepted:
            if min(z1, oz1) > max(z0, oz0) - 0.15:
                if (
                    cur.bounds[0] <= opoly.bounds[2] + 0.4
                    and opoly.bounds[0] <= cur.bounds[2] + 0.4
                    and cur.bounds[1] <= opoly.bounds[3] + 0.4
                    and opoly.bounds[1] <= cur.bounds[3] + 0.4
                ):
                    cur = cur.difference(opoly.buffer(0.28, join_style=2))
                    if cur.is_empty:
                        break

        for sub in iter_polys(cur):
            sub_s = sub.simplify(0.06, preserve_topology=True)
            if sub_s.is_empty or sub_s.area < 8.0:
                continue
            coords = [[round(float(x), 2), round(float(y), 2)] for x, y in list(sub_s.exterior.coords)[:-1]]
            if len(coords) < 3:
                continue
            rp = Polygon(coords).buffer(0)
            if rp.is_empty or rp.area < 8.0:
                continue
            conflict = False
            for _, opoly, oz0, oz1 in accepted:
                if min(z1, oz1) > max(z0, oz0) - 0.15 and (
                    rp.intersection(opoly).area > 0.005 or rp.boundary.intersection(opoly.boundary).length > 0.05
                ):
                    rp = rp.difference(opoly.buffer(0.15, join_style=2))
                    conflict = True
            for final_p in iter_polys(rp) if conflict else [rp]:
                if final_p.is_empty or final_p.area < 8.0:
                    continue
                fc = [[round(float(x), 2), round(float(y), 2)] for x, y in list(final_p.exterior.coords)[:-1]]
                if len(fc) < 3:
                    continue
                fp2 = Polygon(fc).buffer(0)
                if fp2.is_empty or fp2.area < 8.0:
                    continue
                nb = dict(b)
                nb["footprint"] = fc
                accepted.append((nb, fp2, z0, z1))

    fe["buildings"] = gs_blds + [item[0] for item in accepted]
    json.dump(fe, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    overlaps = 0
    shared = 0
    for i in range(len(accepted)):
        _, pa, za0, za1 = accepted[i]
        for j in range(i + 1, len(accepted)):
            _, pb, zb0, zb1 = accepted[j]
            if min(za1, zb1) <= max(za0, zb0) + 0.05:
                continue
            if pa.intersection(pb).area > 0.01:
                overlaps += 1
            elif pa.boundary.intersection(pb.boundary).length > 0.1:
                shared += 1
    if overlaps > 0 or shared > 0:
        clean_venue_buildings(path)
        return
    print(f"{path}: kept={len(accepted)} buildings, overlaps={overlaps}, shared_walls={shared}")
    assert overlaps == 0 and shared == 0


if __name__ == "__main__":
    import sys as _sys
    _root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    _paths = _sys.argv[1:] or [os.path.join(_root, "public/data/features.json"),
                               os.path.join(_root, "public/data/ymc/features.json"),
                               os.path.join(_root, "public/data/crt/features.json")]
    for _p in _paths:
        clean_venue_buildings(_p)
