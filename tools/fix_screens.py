"""立柱式大屏落位校核：屏幅投影（宽 × 1.5 m）与两根立柱不得压在真实车行路/服务路、涂装缓冲区、赛道（含 3 m 护栏带）、
水体、建筑或看台/顶棚足迹上。若冲突，在屏幕法向 ±30 m、切向 ±20 m 内搜索位移最小的合规位置，并记录原位置。"""
import json, math
import numpy as np
from shapely.geometry import LineString, Polygon, Point
from shapely.ops import unary_union
ROOT = __file__.rsplit('/', 2)[0]
D = f'{ROOT}/public/data/ymc'
F = json.load(open(f'{D}/features.json')); T = json.load(open(f'{D}/track.json')); GJ = json.load(open(f'{D}/grandstands.json'))
rn = F['road_network']
roads = unary_union([LineString(r['line']).buffer(r['half_w'] + 1.0, cap_style=2) for k in ('major', 'minor', 'bridges') for r in rn[k] if len(r['line']) >= 2])
run = unary_union([Polygon(p['outer'], p.get('holes') or []).buffer(0) for p in T.get('runoff_polygons', [])])
CL = np.array(T['centerline'])[:, :2]
track = LineString(np.vstack([CL, CL[:1]])).buffer(11.0)
pit = LineString(np.array(T['pit_lane'])[:, :2]).buffer(8.0)
water = unary_union([Polygon(w).buffer(0) for w in F['water'] if len(w) >= 3])
blds = unary_union([Polygon(b['footprint']).buffer(0) for b in F['buildings'] if len(b.get('footprint', [])) >= 3])
stands = unary_union([Polygon(g['footprint']).buffer(2) for g in GJ['grandstands']] + [Polygon(g['roof']['footprint']).buffer(2) for g in GJ['grandstands'] if g.get('roof', {}).get('footprint')])
BAD = {'road': roads, 'runoff': run, 'track': track, 'pit': pit, 'water': water, 'building': blds, 'stand': stands}
def foot(c, az, w):
    fx, fy = math.sin(math.radians(az)), math.cos(math.radians(az)); px, py = -fy, fx
    a = (c[0] - px * w / 2, c[1] - py * w / 2); b = (c[0] + px * w / 2, c[1] + py * w / 2)
    return LineString([a, b]).buffer(0.9, cap_style=2), (fx, fy), (px, py)
def hits(c, az, w):
    g, _, _ = foot(c, az, w)
    return {k: round(g.intersection(v).area, 1) for k, v in BAD.items() if g.intersects(v) and g.intersection(v).area > 0.05}
log = []
for st in GJ['grandstands']:
    for sc in st.get('screens', []):
        if sc.get('mount') != 'pole': continue
        c = sc['center']; az = sc['facing_azimuth_deg']; w = sc['width_m']
        h0 = hits(c, az, w)
        if not h0: log.append((st['id'], c[:2], 'ok', {})); continue
        _, (fx, fy), (px, py) = foot(c, az, w)
        best = None
        for dn in range(-30, 31):
            for dt in range(-20, 21, 2):
                cost = abs(dn) + 1.5 * abs(dt)
                if best and cost >= best[0]: continue
                cc = (c[0] + fx * dn + px * dt, c[1] + fy * dn + py * dt)
                if not hits(cc, az, w): best = (cost, cc, dn, dt)
        if best:
            sc.setdefault('relocated_from', [round(c[0], 2), round(c[1], 2)])
            sc['center'] = [round(best[1][0], 2), round(best[1][1], 2), c[2]]
            sc['relocation_note'] = f'原位置压到 {",".join(h0)}；沿屏幕法向 {best[2]} m、切向 {best[3]} m 平移到可施工位置（tools/fix_screens.py）'
            log.append((st['id'], c[:2], 'moved', h0, best[2], best[3]))
        else:
            log.append((st['id'], c[:2], 'NO_FIX', h0))
json.dump(GJ, open(f'{D}/grandstands.json', 'w'), ensure_ascii=False, indent=1)
for l in log: print(l)
