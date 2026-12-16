"""用 3D Digital Venue 数字座位图（第三方专业选座模型）替换主看台 23 个区的排数、排号和每排座位数。

用法：python tools/apply_dv_main.py <digitalvenue_row_seat_counts.json> [grandstands.json]

规则（第三轮）：
- 排数、排号、每排座位数、每排最小/最大座位号：直接取数字座位图（已核实，第三方专业数据）。
- 一层 M-01..M-09：保持原 OSM 前沿总跨度和区间缝不变，各区前沿长度按该区最大座位号（列数）比例重新分配，
  座宽 = 一层九区前沿总长 / 列数总和（约 0.53 m，反算值，与北看台“按官方选座图比例排布”同一方法）。
- 二、三层 M-10..M-23：前沿沿用原值（估算），座宽取 0.55 m（估算），座位块在前沿线上居中，两侧余量为楼梯/结构。
- 某排座位数小于 (最大号-最小号+1) 时，原始文件只给出数量和首尾号，缺号位置无公开数据，
  按“中间纵向过道”处理（左右两段各占一半，估算），座位号仍按列号连续计数。
- 高度、排距、排高等剖面参数没有公开数据，保持原估算值。
"""
import json
import math
import sys

DV = sys.argv[1]
GS = sys.argv[2] if len(sys.argv) > 2 else "public/data/ymc/grandstands.json"
UPPER_W = 0.55
SRC = "3D Digital Venue 数字座位图 https://preview.3ddigitalvenue.com/yas-marina-circuit（阿布扎比大奖赛选座使用的第三方专业数字座位模型，2026-11-25 读取）"

dv = {s["id"]: s for s in json.load(open(DV))["sections"]}
doc = json.load(open(GS))
main = next(g for g in doc["grandstands"] if g["id"] == "YMC-MAIN")
secs = {s["id"]: s for s in main["sections"]}


def ranges_for(row, cols):
    lo, hi, n = row["min"], row["max"], row["count"]
    if n == hi - lo + 1:
        return [[lo, hi]], False
    left = (n + 1) // 2
    right = n - left
    return [[lo, lo + left - 1], [hi - right + 1, hi]], True


changes = []
# 一层：重新分配前沿
l1 = [secs[f"M-{i:02d}"] for i in range(1, 10)]
cols1 = [max(r["max"] for r in dv[f"S_M{i:02d}"]["rows"]) for i in range(1, 10)]
p0 = l1[0]["front_edge"]["from"]
p1 = l1[-1]["front_edge"]["to"]
span = math.dist(p0, p1)
ux, uy = (p1[0] - p0[0]) / span, (p1[1] - p0[1]) / span
lens = [math.dist(s["front_edge"]["from"], s["front_edge"]["to"]) for s in l1]
gaps = [math.dist(l1[k]["front_edge"]["to"], l1[k + 1]["front_edge"]["from"]) for k in range(8)]
total = sum(lens)
w1 = total / sum(cols1)
t = 0.0
for k, s in enumerate(l1):
    L = cols1[k] * w1
    a = [round(p0[0] + ux * t, 2), round(p0[1] + uy * t, 2)]
    b = [round(p0[0] + ux * (t + L), 2), round(p0[1] + uy * (t + L), 2)]
    s["front_edge"] = {"from": a, "to": b}
    s["seat_width_m"] = round(w1, 4)
    t += L + (gaps[k] if k < 8 else 0)

for sid, s in secs.items():
    d = dv[f"S_M{sid[2:]}"]
    rows = d["rows"]
    cols = max(r["max"] for r in rows)
    old = (s["rows"], s["seats_per_row"], s["rows"] * s["seats_per_row"])
    rr, guessed = [], False
    for r in rows:
        x, g = ranges_for(r, cols)
        rr.append(x)
        guessed |= g
    s["rows"] = len(rows)
    s["row_labels"] = [r["row"] for r in rows]
    s["seats_per_row"] = cols
    s["row_ranges"] = rr
    s["official_seats"] = d["seats"]
    s["aisles_after_seat"] = []
    if int(sid[2:]) >= 10:
        s["seat_width_m"] = UPPER_W
    s["seat_numbering"] = "从赛道看向看台自左向右（面向赛道时 1 号座在右侧）；座位号为数字座位图票面号"
    srcs = [x for x in s.get("sources", []) if x["field"] not in ("id/rows", "seats_per_row")]
    srcs.insert(0, {"field": "rows/row_labels/row_ranges/seats_per_row", "source": f"{SRC}：{sid.replace('-', '')} 区 {len(rows)} 排、{d['seats']} 座，座位号最大 {cols}", "confidence": "照片校正"})
    if guessed:
        srcs.insert(1, {"field": "row_ranges(缺号位置)", "source": "原始数据只有每排座位数与首尾号，缺号位置无公开数据，按中间纵向过道估算", "confidence": "参数估算"})
    if int(sid[2:]) <= 9:
        srcs.insert(1, {"field": "front_edge/seat_width_m", "source": f"一层九区保持 OSM 前沿总跨度与区间缝，各区长度按数字座位图列数比例分配，反算座宽 {w1:.3f} m", "confidence": "参数估算"})
    else:
        srcs.insert(1, {"field": "seat_width_m", "source": f"二、三层座宽无公开数据，取 {UPPER_W} m 估算，座位块在 OSM 前沿上居中", "confidence": "参数估算"})
    s["sources"] = srcs
    changes.append((sid, old, (s["rows"], cols, d["seats"])))

for x in main.get("sources", []):
    if x["field"] == "sections":
        x["source"] = SRC + "（排数/排号/每排座位）；Oversteer48 2026-10 座位平面与实拍指南（分层与区号）"
json.dump(doc, open(GS, "w"), ensure_ascii=False, indent=1)
print(f"L1 座宽 {w1:.4f} m")
for c in changes:
    print(c[0], "排×列×座", c[1], "->", c[2])
print("主看台合计", sum(c[1][2] for c in changes), "->", sum(c[2][2] for c in changes))
