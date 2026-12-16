"""按公开指南校正观众视角场景中各看台比赛大屏的数量（第三轮）。

用法：python tools/apply_public_screens.py [grandstands.json]

公开数据（oversteer48 各看台指南，2026 读取；见 audit/r3/official_data.md“大屏：数量与相对位置”）：
- Main 3 块（对面维修区大楼，分别面对第 3、6、8 区）；North 2 块（T5 发夹内侧）；West 2 块；
- Marina 1 块、South 1 块（均在赛道对侧、看台中央前方）；North Straight 1 块（直道内侧）；
- West Straight：未找到公开数据，保留原推演布置。
指南没有米级坐标和尺寸，位置与尺寸仍是 tools/screen_opt.py 的推演结果；本脚本只按公开数量保留
离看台中央最近的那几块（“看台中央前方”），其余移入 screens_removed 备查。
主办方规划模式读取的 screen_plan.json 是“推荐加装方案”，不受影响。
"""
import json
import math
import sys

GS = sys.argv[1] if len(sys.argv) > 1 else "public/data/ymc/grandstands.json"
PUBLIC = {"YMC-MAIN": 3, "YMC-NORTH": 2, "YMC-WEST": 2, "YMC-MARINA": 1, "YMC-SOUTH": 1, "YMC-NSTRAIGHT": 1}
NOTE = "数量依公开指南（oversteer48 看台指南）核实；位置/尺寸无公开数据，为 tools/screen_opt.py 推演"

doc = json.load(open(GS))
for g in doc["grandstands"]:
    scr = g.get("screens", []) + g.pop("screens_removed", [])
    want = PUBLIC.get(g["id"])
    if want is None:
        for s in scr:
            s["count_note"] = "该看台大屏数量与位置未找到公开数据，保留推演布置"
        g["screens"] = scr
        print(g["id"], len(scr), "-> 保留（无公开数据）")
        continue
    fe = g["front_edge"]
    mx, my = (fe["from"][0] + fe["to"][0]) / 2, (fe["from"][1] + fe["to"][1]) / 2
    order = sorted(range(len(scr)), key=lambda k: math.hypot(scr[k]["center"][0] - mx, scr[k]["center"][1] - my))
    keep_idx = sorted(order[:want])
    keep = [scr[k] for k in keep_idx]
    drop = [scr[k] for k in order[want:]]
    for s in keep:
        s["count_note"] = NOTE
    if drop:
        g["screens_removed"] = drop
    g["screens"] = keep
    print(g["id"], len(scr), "->", len(keep), "（公开数量", want, "）")
json.dump(doc, open(GS, "w"), ensure_ascii=False, indent=1)
