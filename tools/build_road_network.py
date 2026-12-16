"""从 OSM 原始道路重建 features.json 的 road_network（v2）。

用法：python tools/build_road_network.py <osm_overpass.json> [esri_sat.png]
- major：secondary / secondary_link / unclassified / residential（地面段）
- minor：service（剔除 parking_aisle；若给出卫星底图，剔除影像上呈沙土色的未铺装便道；
  路面带与 OSM 水体重叠 > 5% 的段（第三轮；原 30%）按水体差集裁剪，仅保留岸上 ≥ 6 m 部分，见 service_water_clips）
- tunnels：车行隧道（tunnel=yes / building_passage，layer<0），给出洞口位置供渲染洞口结构
- bridges：bridge=yes 的车行桥与人行桥，按跨越对象给出估算桥面净空
- joints：多条道路共用端点处的路口补块
车道宽：secondary 3.65 m/车道，其余 3.5 m/车道（阿布扎比城市道路常用值，估算）；
lanes 缺省：secondary 单行 2、link 1、unclassified/residential 单行 1 双向 2。
"""
import json, sys, math
from collections import defaultdict
import numpy as np
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from enu import ENU
from shapely.geometry import LineString, Polygon, Point
from shapely.ops import unary_union

ROOT = __file__.rsplit('/', 2)[0]
FEAT = f'{ROOT}/public/data/ymc/features.json'
TRK = json.load(open(f'{ROOT}/public/data/ymc/track.json'))
enu = ENU()
osm = json.load(open(sys.argv[1]))['elements']
sat = None
if len(sys.argv) > 2:
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    sat = np.asarray(Image.open(sys.argv[2]).convert('RGB')).astype(np.float32)
    SM = json.load(open(sys.argv[2] + '.json'))
BX = (-1400, 1400, -1300, 1500)
WATER_CLIP_RATIO = 0.05  # 第三轮：由 0.30 降到 0.05；0.30 时 minor 153（压水 7.6%）不触发
VEH = {'secondary', 'secondary_link', 'unclassified', 'residential', 'tertiary', 'tertiary_link', 'service'}
FOOT = {'footway', 'pedestrian', 'path', 'steps', 'cycleway'}

def proj(geom):
    lo = np.array([g['lon'] for g in geom]); la = np.array([g['lat'] for g in geom])
    x, y = enu.to_local(lo, la)
    return np.round(np.c_[x, y], 2)

CL = np.array(TRK['centerline'])[:, :2]
TRACK = LineString(np.vstack([CL, CL[:1]])).buffer(7.5)
PIT = LineString(np.array(TRK['pit_lane'])[:, :2]).buffer(6.5)
water = unary_union([Polygon(w['polygon'] if isinstance(w, dict) else w).buffer(0) for w in json.load(open(FEAT))['water'] if len(w['polygon'] if isinstance(w, dict) else w) >= 3])

def sat_paved(P):
    """沿线采样卫星像元：沥青为低饱和灰色，沙土为高亮暖色。返回 (是否铺装, 平均亮度, 暖色度)。"""
    if sat is None: return True, 0, 0
    L = LineString(P); n = max(4, int(L.length / 2))
    vals = []
    for k in range(n):
        p = L.interpolate(k / (n - 1), normalized=True)
        c = int((p.x - SM['xmin']) / SM['res']); r = int((SM['ymax'] - p.y) / SM['res'])
        if 0 <= r < sat.shape[0] and 0 <= c < sat.shape[1]: vals.append(sat[r, c])
    if not vals: return True, 0, 0
    v = np.median(np.array(vals), axis=0); lum = v.mean(); warm = v[0] - v[2]
    return not (warm > 28 and lum > 135), float(lum), float(warm)

def lanes_of(t):
    h = t['highway']; one = t.get('oneway') == 'yes' or t.get('junction') == 'roundabout'
    if t.get('lanes', '').isdigit(): return int(t['lanes']), one
    if h == 'secondary': return (2 if one else 4), one
    if h.endswith('_link'): return 1, one
    if h == 'service': return (1 if one else 2), one
    return (1 if one else 2), one

def half_w(t, lanes):
    h = t['highway']
    if h == 'service': return 2.0 if lanes == 1 else 3.0
    lw = 3.65 if h.startswith('secondary') or h.startswith('tertiary') else 3.5
    return round(lanes * lw / 2 + 0.5, 2)

major, minor, tunnels, bridges, dropped = [], [], [], [], defaultdict(float)
excluded = []
water_clips = []
ends = defaultdict(list)
for e in osm:
    if e['type'] != 'way' or 'geometry' not in e: continue
    t = e.get('tags', {}); h = t.get('highway')
    if h not in VEH and h not in FOOT: continue
    P = proj(e['geometry'])
    if P[:, 0].max() < BX[0] or P[:, 0].min() > BX[1] or P[:, 1].max() < BX[2] or P[:, 1].min() > BX[3]: continue
    L = LineString(P).length
    lanes, one = lanes_of(t) if h in VEH else (1, False)
    rec = {'line': P.tolist(), 'osm': e['id'], 'cls': h}
    tunnel = t.get('tunnel') in ('yes', 'building_passage') or (t.get('layer', '0').startswith('-') and t.get('covered') != 'yes')
    if h in FOOT:
        if t.get('bridge') == 'yes':
            ln = LineString(P)
            over = 'water' if ln.intersection(water).length > 0.3 * L else ('track' if ln.intersects(TRACK) or ln.intersects(PIT) else 'road')
            bridges.append({**rec, 'kind': 'foot', 'half_w': 1.6 if over == 'water' else 2.0, 'over': over,
                            'clearance_m': 1.2 if over == 'water' else 5.5, 'name': t.get('name:en') or t.get('name')})
        elif tunnel and t.get('tunnel') == 'yes':
            tunnels.append({**rec, 'kind': 'foot', 'half_w': 2.0, 'name': t.get('name:en') or t.get('name')})
        continue
    hw = half_w(t, lanes)
    rec.update({'half_w': hw, 'lanes': lanes, 'oneway': one})
    if tunnel:
        tunnels.append({**rec, 'kind': 'road', 'name': t.get('name:en') or t.get('name')}); continue
    if t.get('bridge') == 'yes':
        ln = LineString(P)
        over = 'track' if ln.intersects(TRACK) or ln.intersects(PIT) else ('water' if ln.intersects(water) else 'road')
        bridges.append({**rec, 'kind': 'road', 'over': over, 'clearance_m': 5.5 if over != 'water' else 3.0, 'name': t.get('name:en') or t.get('name')}); continue
    if h == 'service':
        if t.get('service') == 'parking_aisle': dropped['parking_aisle'] += L; excluded.append({'line': np.round(P, 2).tolist(), 'half_w': hw, 'why': 'parking_aisle'}); continue
        ok, lum, warm = sat_paved(P)
        if not ok: dropped['unpaved_by_sat'] += L; excluded.append({'line': np.round(P, 2).tolist(), 'half_w': hw, 'why': 'unpaved_by_sat'}); continue
        # R-13：路面带（中线 ± half_w）与 OSM 水体重叠 > 30% 的 service 段，按水体做差集裁剪，
        # 只保留岸上 ≥ 6 m 的部分（多为码头/栈桥上的 OSM 服务道，或描绘偏差伸进水面的末端）
        ln = LineString(P)
        band = ln.buffer(hw, cap_style=2)
        wr = band.intersection(water).area / band.area if band.area > 0 else 0.0
        if wr > WATER_CLIP_RATIO:
            land = ln.difference(water.buffer(hw))
            parts = [g for g in getattr(land, 'geoms', [land]) if g.geom_type == 'LineString' and g.length >= 6.0]
            kept = sum(g.length for g in parts)
            dropped['service_water_clip'] += L - kept
            water_clips.append({'osm': e['id'], 'len_m': round(L, 1), 'water_ratio': round(wr, 3), 'kept_m': round(kept, 1)})
            for g in parts:
                Q = np.round(np.array(g.coords), 2)
                minor.append({**rec, 'line': Q.tolist(), 'clipped': 'water'})
                for p in (Q[0], Q[-1]): ends[(round(p[0], 1), round(p[1], 1))].append(hw)
            continue
        minor.append(rec)
    else:
        major.append(rec)
    for p in (P[0], P[-1]): ends[(round(p[0], 1), round(p[1], 1))].append(hw)

joints = [[k[0], k[1], round(max(v), 2)] for k, v in ends.items() if len(v) >= 2]
# 隧道洞口：隧道链的外端点（不与另一段隧道共用）
tend = defaultdict(int)
for tn in tunnels:
    for p in (tn['line'][0], tn['line'][-1]): tend[(round(p[0], 1), round(p[1], 1))] += 1
for tn in tunnels:
    tn['portals'] = [i for i, p in ((0, tn['line'][0]), (1, tn['line'][-1])) if tend[(round(p[0], 1), round(p[1], 1))] == 1]

F = json.load(open(FEAT))
F['road_network'] = {
    'version': 2,
    'source': 'OpenStreetMap Overpass 原始道路（© OpenStreetMap contributors, ODbL）；未铺装便道按 Esri World Imagery 影像色彩剔除',
    'lane_width_note': 'secondary 3.65 m/车道，其余 3.5 m/车道；lanes 缺省值为估算',
    'major': major, 'minor': minor, 'tunnels': tunnels, 'bridges': bridges, 'joints': joints,
    'service_water_clips': water_clips,
    'excluded': excluded,  # 未入模的 OSM 车行道（停车场通道/沙土便道），仅供树木等植被避让
}
F['roads'] = [r['line'] for r in major]
json.dump(F, open(FEAT, 'w'), ensure_ascii=False, separators=(',', ':'))
km = lambda arr: sum(LineString(r['line']).length for r in arr) / 1000
print(f"major {len(major)} 条 {km(major):.1f} km | minor {len(minor)} 条 {km(minor):.1f} km | tunnels {len(tunnels)} | bridges {len(bridges)} | joints {len(joints)}")
print('dropped', {k: round(v / 1000, 3) for k, v in dropped.items()})
print('service water clips', water_clips)
