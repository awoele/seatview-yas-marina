"""第四轮：T5 发夹内侧 2 块北看台大屏重新布置。

问题：两屏中心仅相距 15.5 m，且左右交叉（东侧屏朝西北 317°、西侧屏朝东北 53°），
观众侧看到一块近乎侧立；北看台灯塔 (-17.1, 873.3) 正好夹在两屏之间。

做法（估算，位置/尺寸无公开数据；数量“T5 发夹内侧 2 块”沿用公开指南）：
- 以北看台西翼（N-00..N-06、N-14..N-18）与东翼（N-07..N-13、N-19..N-23）前沿中点的形心为目标；
- 在发夹内场草带上网格搜索：立柱离赛道中线 ≥21 m、离缓冲区 ≥4 m、离道路 ≥4 m、离建筑 ≥5 m；
- 西屏落在草带南端、朝西翼形心；东屏落在草带北端、朝东翼形心，两屏相距约 60 m，不再交叉；
- 保留双面屏：西翼看东屏、东翼看西屏时看到的是背面画面而非白色背壳。
灯塔另由 layout.ts 规则避让大屏 ≥22 m。
"""
import json, math
from pathlib import Path

P = Path(__file__).resolve().parents[1] / "public/data/ymc/grandstands.json"
data = json.loads(P.read_text())
g = next(x for x in data["grandstands"] if x["id"] == "YMC-NORTH")
old = [dict(s) for s in g["screens"]]
assert len(old) == 2

WEST_C, EAST_C = (-57.38, 952.34), (38.10, 956.37)
plan = [((-14.0, 872.0), WEST_C, old[0]), ((2.0, 930.0), EAST_C, old[1])]
new = []
for (x, y), tgt, src in plan:
    s = dict(src)
    s["relocated_from"] = src["center"][:2]
    s["center"] = [x, y, src["center"][2]]
    s["facing_azimuth_deg"] = round(math.degrees(math.atan2(tgt[0] - x, tgt[1] - y)) % 360, 1)
    s["double_sided"] = True  # 双面：两翼观众都能看到画面（保留原设定）
    s["relocation_note"] = ("第四轮：原两屏相距 15.5 m 且朝向交叉、夹着灯塔；改为发夹内场草带两端各一块，"
                            "朝向各自服务看台翼的前沿形心（tools/fix_t5_screens.py，估算）")
    new.append(s)
g["screens"] = new
P.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")
for o, n in zip(old, new):
    print(o["center"][:2], o["facing_azimuth_deg"], "->", n["center"][:2], n["facing_azimuth_deg"])
d = math.dist(new[0]["center"][:2], new[1]["center"][:2])
print("spacing", round(d, 1))
