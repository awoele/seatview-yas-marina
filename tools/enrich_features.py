"""补充 public/data/features.json 中主看台东西两翼建筑群（严格保持规范 2.4 节文件格式）。

依据：
1) OSM way/107371135（A看台总轮廓，© OpenStreetMap contributors, ODbL）：该多边形除主看台本体外，
   本身包含横跨主直道与维修通道的东西两翼连廊及北端塔楼轮廓（任务 1 交付说明第 6.7 条建议拆分）。
2) 上海市建设工程咨询行业协会（SCCA）工程资料：横跨 94 m 的空中单层钢结构建筑物——空中餐厅（西翼）和新闻中心（东翼），
   二层比赛工作楼及两侧六层塔楼——比赛控制塔（东）和行政管理楼（西）。
3) 新浪体育 2004-02-24、上海建工 2003-09-10 钢组合桁架 40 m 高空对接报道、可名/一猫百科（架设在 38.4 m 高空，顶标高 40.42 m）：
   跨赛道连廊取下缘 min_height_m = 32.0 m、顶面 height_m = 40.4 m（单层大跨钢桁架厚约 8.4 m，下方净空供赛道、维修区通行及看台低俯角视线穿过）。
4) 任务 1 卫星影像放大核对图（main_SF / s=400 main，仅目视核对相对位置，不描摹 Google 3D Tiles）及上海旅游局公开介绍：
   南北两端可见北侧东向凸出的圆形玻璃电梯/楼梯塔（半径约 8.0 m，高约 34.0 m，对应实拍 VP01/VP04 中的玻璃圆塔）
   与南侧“中国红”圆形主柱（半径约 6.5 m，承托跨赛道连廊南端至 32.0 m）。
"""
import json, math, os
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, '..', 'public', 'data')
FE_PATH = os.path.join(DATA, 'features.json')

SRC_COMPLEX = (
    '平面轮廓拆分自 OpenStreetMap way/107371135（© OpenStreetMap contributors, ODbL）及卫星核对图相对位置；'
    '跨度与层数据上海市建设工程咨询行业协会（94 m 单层钢结构空中餐厅/新闻中心、两侧六层比赛控制塔/行政管理楼）；'
    '标高据新浪体育 2004-02-24（顶标高 40.42 m）与上海建工 40 m 高空对接报道估算（参数估算）'
)

def r2(p):
    return [round(float(p[0]), 2), round(float(p[1]), 2)]

def circle_poly(center, radius, n=16):
    cx, cy = float(center[0]), float(center[1])
    return [[round(cx + radius * math.cos(2 * math.pi * k / n), 2),
             round(cy + radius * math.sin(2 * math.pi * k / n), 2)] for k in range(n)]

def main():
    fe = json.load(open(FE_PATH, encoding='utf-8'))
    # 幂等：先移除此前脚本添加的 sic-a-wing-* 条目
    fe['buildings'] = [b for b in fe['buildings'] if not str(b.get('osm_id', '')).startswith('sic-a-complex/')]

    ref = [g for g in fe.get('grandstands_osm_reference', []) if g.get('osm_id') == 'way/107371135'][0]
    V = np.array(ref['footprint'], float)
    # way/107371135 顶点索引（已核对）：
    # v2=(71.47,4.35)=W, v3=(392.60,78.41)=E
    # 西翼总轮廓：v14 -> v15 -> v16 -> v17 -> v18 -> v19 -> v0 -> v1 -> v2 -> v13
    # 西侧北端六层塔楼：v17 -> v18 -> v19 -> v0 -> v1
    # 东翼总轮廓：v3 -> v4 -> v5 -> v6 -> v7 -> v8 -> v9 -> v10 -> v11 -> v12
    # 东侧北端六层塔楼：v4 -> v5 -> v6 -> v7 -> v8
    W, E = V[2], V[3]
    t = (E - W) / np.linalg.norm(E - W)
    trk = np.array([-t[1], t[0]])

    west_bridge = [V[i] for i in (14, 15, 16, 17, 18, 19, 0, 1, 2, 13)]
    east_bridge = [V[i] for i in (3, 4, 5, 6, 7, 8, 9, 10, 11, 12)]
    west_tower_n = [V[i] for i in (17, 18, 19, 0, 1)]
    east_tower_n = [V[i] for i in (4, 5, 6, 7, 8)]

    # 北侧塔楼与二层比赛工作楼（way/156328694）之间的连廊段
    pb = [b for b in fe['buildings'] if b.get('osm_id') == 'way/156328694'][0]
    P = np.array(pb['footprint'], float)
    west_link = [V[1], V[0], P[1], P[2]]
    east_link = [P[5], P[6], V[5], V[4]]

    # 东西玻璃圆塔（各自位于北端塔楼东侧立面 n≈69 m 处，半径 8.0 m）与南端“中国红”圆形主柱（n≈-44 m，半径 6.5 m）
    west_glass = circle_poly(W + t * 0.5 + trk * 69.0, 8.0, 16)
    east_glass = circle_poly(W + t * 360.3 + trk * 69.0, 8.0, 16)
    west_pillar = circle_poly(W + t * (-7.5) + trk * (-44.0), 6.5, 16)
    east_pillar = circle_poly(W + t * 353.0 + trk * (-44.0), 6.5, 16)

    added = [
        {
            'footprint': [r2(p) for p in west_bridge],
            'min_height_m': 32.0,
            'height_m': 40.4,
            'height_source': '估算',
            'confidence': '参数估算',
            'osm_id': 'sic-a-complex/west-wing-bridge',
            'building': 'bridge',
            'role': 'wing_bridge',
            'name': '西翼跨赛道建筑（空中餐厅）',
            'source': SRC_COMPLEX,
        },
        {
            'footprint': [r2(p) for p in east_bridge],
            'min_height_m': 32.0,
            'height_m': 40.4,
            'height_source': '估算',
            'confidence': '参数估算',
            'osm_id': 'sic-a-complex/east-wing-bridge',
            'building': 'bridge',
            'role': 'wing_bridge',
            'name': '东翼跨赛道建筑（新闻中心）',
            'source': SRC_COMPLEX,
        },
        {
            'footprint': [r2(p) for p in west_tower_n],
            'height_m': 32.0,
            'height_source': '估算',
            'confidence': '参数估算',
            'osm_id': 'sic-a-complex/west-admin-tower',
            'building': 'commercial',
            'role': 'tower',
            'name': '行政管理楼（西侧六层塔楼）',
            'source': SRC_COMPLEX,
        },
        {
            'footprint': [r2(p) for p in east_tower_n],
            'height_m': 32.0,
            'height_source': '估算',
            'confidence': '参数估算',
            'osm_id': 'sic-a-complex/east-control-tower',
            'building': 'commercial',
            'role': 'tower',
            'name': '比赛控制塔（东侧六层塔楼）',
            'source': SRC_COMPLEX,
        },
        {
            'footprint': west_glass,
            'height_m': 34.0,
            'height_source': '估算',
            'confidence': '参数估算',
            'osm_id': 'sic-a-complex/west-glass-tower',
            'building': 'tower',
            'role': 'glass_tower',
            'name': '西端玻璃圆塔',
            'source': SRC_COMPLEX + '；与实拍 VP01（17C 第 9 排）可见西端玻璃圆塔位置一致',
        },
        {
            'footprint': east_glass,
            'height_m': 34.0,
            'height_source': '估算',
            'confidence': '参数估算',
            'osm_id': 'sic-a-complex/east-glass-tower',
            'building': 'tower',
            'role': 'glass_tower',
            'name': '东端玻璃圆塔',
            'source': SRC_COMPLEX + '；与实拍 VP04 可见远端玻璃圆塔对称',
        },
        {
            'footprint': west_pillar,
            'height_m': 32.0,
            'height_source': '估算',
            'confidence': '参数估算',
            'osm_id': 'sic-a-complex/west-red-column',
            'building': 'column',
            'role': 'red_column',
            'name': '主看台西侧圆形主柱',
            'source': SRC_COMPLEX,
        },
        {
            'footprint': east_pillar,
            'height_m': 32.0,
            'height_source': '估算',
            'confidence': '参数估算',
            'osm_id': 'sic-a-complex/east-red-column',
            'building': 'column',
            'role': 'red_column',
            'name': '主看台东侧圆形主柱',
            'source': SRC_COMPLEX,
        },
        {
            'footprint': [r2(p) for p in west_link],
            'height_m': 16.0,
            'height_source': 'osm',
            'confidence': '参数估算',
            'osm_id': 'sic-a-complex/west-pit-link',
            'building': 'garages',
            'name': '比赛工作楼西连廊',
            'source': SRC_COMPLEX,
        },
        {
            'footprint': [r2(p) for p in east_link],
            'height_m': 16.0,
            'height_source': 'osm',
            'confidence': '参数估算',
            'osm_id': 'sic-a-complex/east-pit-link',
            'building': 'garages',
            'name': '比赛工作楼东连廊',
            'source': SRC_COMPLEX,
        },
    ]
    fe['buildings'].extend(added)
    notes = [n for n in fe.get('notes', []) if 'sic-a-complex' not in n]
    notes.append('sic-a-complex/* 为从 OSM way/107371135 拆分并据公开工程资料估算高度的主看台东西两翼跨赛道建筑（min_height_m=32, height_m=40.4）、北侧六层塔楼、玻璃圆塔与南侧圆形主柱（参数估算）')
    fe['notes'] = notes
    json.dump(fe, open(FE_PATH, 'w', encoding='utf-8'), ensure_ascii=False)
    print(f"Updated features.json: total buildings = {len(fe['buildings'])} (+{len(added)} sic-a-complex parts)")

if __name__ == '__main__':
    main()
