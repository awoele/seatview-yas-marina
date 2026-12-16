#!/usr/bin/env python3
"""把 Ticketmaster 阿联酋站（阿布扎比大奖赛官方售票合作方）的选座几何数据整理成建模用的摘要。

用法：python3 tools/official/extract_ticketmaster.py <原始 JSON 所在目录>
原始 JSON 的取得方式（每座看台一个文件 geo_<key>.json）：
  curl -H 'Origin: https://www.ticketmaster.ae' -H 'Referer: https://www.ticketmaster.ae/' \
    'https://mapsapi.tmol.co/maps/geometry/3/event/<eventId>/placeDetailNoKeys?systemId=MFX&useHostGrids=true&domain=UnitedArabEmirates&app=PRD1741_ICCP-FE'
eventId 见下方 EVENTS。

官方图给出每个座位的区、排、座位号和图上坐标。图上坐标不是按米画的，但同一区内座位等距排列、
楼梯过道画成空档，因此可以换算成“列”：
  - 每个区是一张网格，一列 = 一个座位宽。座位落在第几列由图上位置决定；
    同一排相邻两座在图上隔开 n 个座位宽，就算中间空了 n-1 列（过道或出入口）。
  - 座位号不一定等于列号：北、西、南看台的座位号在楼梯过道处连续不跳号，码头和两座直道看台则按列编号。
  - 相邻两区之间的缝宽（以座位宽计）取自两区第一排相邻端座位在图上的距离。
  - 上层分区在图上被拉宽（座位画得更大），因此只取它的中心位置，投影到一层前沿线上。
输出 tools/official/ticketmaster_seating_2026.json：
  stands.<key>.chains            每条前沿线上按顺序排列的分区
  stands.<key>.sections.<区>     seats 座位数；positions 网格列数；width 图上实际宽度（座位宽的倍数，楼梯常为 2.5 个座位宽，
                                 网格里记 2 列，所以 width 略大于 positions）；start 在所属前沿线上的起点（含区间缝）；
                                 center 上层分区中心投影到参考前沿线上的列坐标；
                                 rows.<排> = [[起始列, 结束列, 起始座位号], ...]（座位号等于列号时省略第三项）
"""
import collections, json, math, os, sys

import numpy as np

EVENTS = {"north": 1455250491, "west": 154188758, "marina": 1025564839, "south": 684229226,
          "nstraight": 1522751593, "wstraight": 1520826774}
FILES = {"west": "westclub"}


def ids(prefix, a, b):
    return [f"{prefix}{k:02d}" for k in range(a, b + 1)]


# 每条前沿线（chain）上的分区顺序；ref = 上层分区中心要投影到哪条一层前沿线上
CHAINS = {
    "north": {"L1": ids("N", 0, 13), "L2": ids("N", 14, 23), "L3": ids("N", 24, 33)},
    "west": {"S1": ids("W", 0, 2), "E1": ids("W", 3, 8), "S2": ids("W", 9, 10), "E2": ids("W", 11, 15),
             "S3": ids("W", 16, 17), "E3": ids("W", 18, 22)},
    "marina": {"M": ids("MR", 1, 7)},
    "south": {"LOW": ids("S", 1, 4), "UP": ids("S", 5, 8)},
    "nstraight": {"NS": ids("NS", 0, 11)},
    "wstraight": {"WS": ids("WS", 1, 6)},
}
REFS = {"north": {"L2": "L1", "L3": "L1"}, "west": {"E2": "E1", "E3": "E1", "S1": "S2", "S3": "S2"}}


def load(raw_dir, key):
    g = json.load(open(os.path.join(raw_dir, f"geo_{FILES.get(key, key)}.json")))
    secs = collections.OrderedDict()

    def walk(segs, path):
        for s in segs or []:
            p = path + [(s.get("name") or s.get("id") or "").strip()]
            pl = s.get("placesNoKeys") or s.get("places")
            if pl:
                secs.setdefault(p[0].split(" ")[0], {})[p[-1]] = sorted((int(a[1]), a[2], a[3]) for a in pl)
            walk(s.get("segments"), p)

    walk(g["pages"][0]["segments"], [])
    # 排号按字母顺序：A 排最靠近赛道
    return g, collections.OrderedDict((k, collections.OrderedDict(sorted(v.items()))) for k, v in sorted(secs.items()))


def step_cols(delta):
    """图上相邻两座的间隔（以座位宽计）→ 列数差。2.5 个空位的楼梯记 2 列，避免各排取整不一致。"""
    return max(1, int(math.floor(delta + 0.3)))


def grid(rows):
    """一个区的座位网格。返回 cols、每排每座的列号，以及定位用的几何量。"""
    ref_lab = max(rows, key=lambda l: (rows[l][-1][0] - rows[l][0][0], len(rows[l])))
    ref = rows[ref_lab]
    P0 = np.array([[x, y] for _, x, y in ref], float)
    d = P0[-1] - P0[0]
    d /= np.linalg.norm(d)
    med = float(np.median(np.linalg.norm(np.diff(P0, axis=0), axis=1)))
    O = P0[0]

    def row_pitch(v):
        P = np.array([[x, y] for _, x, y in v], float)
        dd = np.linalg.norm(np.diff(P, axis=0), axis=1) if len(P) > 1 else np.array([])
        m = float(np.median(dd)) if len(dd) >= 2 else med
        return (m if 0.8 * med < m < 1.25 * med else med), dd

    def row_cols(v, anchor_col=None, anchor_idx=0):
        m, dd = row_pitch(v)
        steps = [step_cols(x / m) for x in dd]
        cols = [0] * len(v)
        cols[anchor_idx] = anchor_col if anchor_col is not None else 1
        for k in range(anchor_idx + 1, len(v)):
            cols[k] = cols[k - 1] + steps[k - 1]
        for k in range(anchor_idx - 1, -1, -1):
            cols[k] = cols[k + 1] - steps[k]
        return cols

    def ref_col_at(tv):
        j = int(np.argmin(np.abs(ref_t - tv)))
        off = (tv - ref_t[j]) / med
        return ref_cols[j] + (0 if abs(off) <= 0.5 else int(round(off)))

    ref_cols = row_cols(ref)
    ref_t = (P0 - O) @ d
    out = {}
    for lab, v in rows.items():
        if lab == ref_lab:
            out[lab] = ref_cols
            continue
        t = (np.array([[x, y] for _, x, y in v], float) - O) @ d
        m, _ = row_pitch(v)
        if abs(m / med - 1) > 0.03:
            # 弯道处的扇形分区：这一排在图上的座位间距与参考排不同，整排以中间座位对齐参考排
            mi = len(v) // 2
            out[lab] = row_cols(v, ref_col_at(t[mi]), mi)
            continue
        # 其余分区：先按本排自身的间隔切成若干段（段与段之间是过道），每段以中间座位对齐参考排，
        # 落在参考排哪个座位的正前（后）方就取它的列号，这样各排的过道上下对齐。
        own = row_cols(v)
        cols, a = [0] * len(v), 0
        for k in range(1, len(v) + 1):
            if k == len(v) or own[k] != own[k - 1] + 1:
                mi = (a + k - 1) // 2
                c = ref_col_at(t[mi]) - (mi - a)
                if a and c <= cols[a - 1]:
                    c = cols[a - 1] + 1
                for q in range(a, k):
                    cols[q] = c + (q - a)
                a = k
        out[lab] = cols
    lo = min(min(c) for c in out.values())
    for lab in out:
        out[lab] = [c - lo + 1 for c in out[lab]]
    cols = max(max(c) for c in out.values())

    # 宽度以“座位宽”计，每排用自己的座位间距换算（扇形分区后排画得更疏，不能混用）
    def span(v):
        t = (np.array([[x, y] for _, x, y in v], float) - O) @ d
        return float(t.min()), float(t.max()), row_pitch(v)[0]

    spans = {lab: span(v) for lab, v in rows.items()}
    width = max((b - a) / m + 1 for a, b, m in spans.values())
    tmin = min(a for a, _, _ in spans.values())
    tmax = max(b for _, b, _ in spans.values())
    first = next(iter(rows))
    fa_t, fb_t, fm = spans[first]
    wf = (fb_t - fa_t) / fm + 1
    f0 = (width - wf) / 2 + ((fa_t + fb_t) / 2 - (tmin + tmax) / 2) / med     # 第一排左端在本区宽度坐标里的位置
    nrm = np.array([-d[1], d[0]])
    perp = float((np.array([rows[first][0][1], rows[first][0][2]], float) - O) @ nrm)
    g0 = O + d * (tmin - med / 2) + nrm * perp        # 本区在图上的两端（落在第一排所在直线上），供上层分区投影用
    g1 = O + d * (tmax + med / 2) + nrm * perp
    fa = np.array([rows[first][0][1], rows[first][0][2]], float)
    fb = np.array([rows[first][-1][1], rows[first][-1][2]], float)
    return {"cols": cols, "width": width, "row_cols": out, "d": d, "med": med, "g0": g0, "g1": g1, "ref_lab": ref_lab,
            "f0": f0, "wf": wf, "fm": fm, "fa": fa, "fb": fb}


def runs(v, cols):
    """一排座位 → [[起始列, 结束列, 起始座位号], ...]；列连续且座位号连续的座位合成一段。"""
    out = []
    a = 0
    for k in range(1, len(v) + 1):
        if k == len(v) or cols[k] != cols[k - 1] + 1 or v[k][0] != v[k - 1][0] + 1:
            r = [cols[a], cols[k - 1]]
            if v[a][0] != cols[a]:
                r.append(v[a][0])
            out.append(r)
            a = k
    return out


def project(chain_geo, p):
    """点投影到一条前沿线上，返回列坐标。chain_geo: [(g0, g1, start, cols, med)]，首尾线段可外延。"""
    segs = []
    for k, (g0, g1, start, cols, med) in enumerate(chain_geo):
        segs.append((g0, g1, start, start + cols, k == 0, k == len(chain_geo) - 1))
        if k + 1 < len(chain_geo):
            n = chain_geo[k + 1]
            segs.append((g1, n[0], start + cols, n[2], False, False))
    best = (1e18, 0.0)
    for a, b, ca, cb, ext0, ext1 in segs:
        e = b - a
        L2 = float(e @ e)
        if L2 < 1e-9:
            continue
        t = float((p - a) @ e) / L2
        t = max(t, 0.0) if not ext0 else t
        t = min(t, 1.0) if not ext1 else t
        q = a + e * t
        dist = float(np.linalg.norm(p - q))
        if dist < best[0]:
            best = (dist, ca + (cb - ca) * t)
    return best[1]


def main(raw_dir):
    out = {
        "source": "Ticketmaster 阿联酋站（官方售票合作方）2026 年赛事座位几何数据 mapsapi.tmol.co，2026-11-24 读取",
        "note": "positions = 网格列数（含过道空列）；width = 图上实际宽度；rows 每段 = [起始列, 结束列, 起始座位号]，第三项省略表示座位号等于列号；start / center 以座位宽为单位",
        "stands": {},
    }
    for key, ev in EVENTS.items():
        g, secs = load(raw_dir, key)
        grids = {name: grid(rows) for name, rows in secs.items()}
        st = {"event_id": ev, "total": g["totalPlaces"], "chains": CHAINS[key], "sections": {}}
        chain_geo = {}
        for cname, members in CHAINS[key].items():
            start = 0.0
            geo = []
            for k, name in enumerate(members):
                G = grids[name]
                gap = 0.0
                if k:
                    prev = grids[members[k - 1]]
                    # 缝宽 = 两区第一排相邻端座位的中心距 − 1 个座位宽；本区起点由第一排的位置倒推
                    gap = max(0.0, float(np.linalg.norm(G["fa"] - prev["fb"])) / ((G["fm"] + prev["fm"]) / 2) - 1)
                    start = prev_front_end + gap - G["f0"]
                prev_front_end = start + G["f0"] + G["wf"]
                rows = secs[name]
                st["sections"][name] = {
                    "chain": cname, "seats": sum(len(v) for v in rows.values()), "positions": G["cols"], "width": round(G["width"], 2),
                    "max_seat_no": max(v[-1][0] for v in rows.values()),
                    "start": round(start, 2), "gap_before": round(gap, 2),
                    "rows": {lab: runs(v, G["row_cols"][lab]) for lab, v in rows.items()},
                }
                geo.append((G["g0"], G["g1"], start, G["width"], G["med"]))
            chain_geo[cname] = geo
            st.setdefault("chain_total", {})[cname] = round(max(a[2] + a[3] for a in geo), 2)
        for cname, rname in REFS.get(key, {}).items():
            for name in CHAINS[key][cname]:
                G = grids[name]
                c = project(chain_geo[rname], (G["g0"] + G["g1"]) / 2)
                st["sections"][name]["center"] = round(c, 2)
                st["sections"][name]["center_ref"] = rname
        assert sum(x["seats"] for x in st["sections"].values()) == st["total"], key
        assert len(st["sections"]) == len(secs), key
        for name, x in st["sections"].items():      # 每排列号严格递增、座位数守恒
            for lab, rr in x["rows"].items():
                assert all(b >= a for a, b, *_ in rr) and all(rr[i + 1][0] > rr[i][1] for i in range(len(rr) - 1)), (name, lab)
                assert sum(b - a + 1 for a, b, *_ in rr) == len(secs[name][lab]), (name, lab)
        out["stands"][key] = st
        print(key, "seats", st["total"], "chains", {c: (st["chain_total"][c], sum(st["sections"][n]["seats"] for n in m)) for c, m in CHAINS[key].items()})
    dst = os.path.join(os.path.dirname(__file__), "ticketmaster_seating_2026.json")
    json.dump(out, open(dst, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print("written", dst, os.path.getsize(dst), "bytes")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/home/ubuntu/yas_verify/tm")
