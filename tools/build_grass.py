"""从 Esri World Imagery 影像提取真实植被（草坪/绿化带/高尔夫球场）轮廓，追加到 features.real_surface.grass。
用法：python tools/build_grass.py <sat.png>   （sat.png.json 给出 ENU 范围与分辨率）
判定：G > R + 6 且 G >= B + 9（排除青色浅水）且 G > 38（含高尔夫深绿）（Esri 影像中的草坪、绿化带与棕榈树冠）；
扣除赛道、维修通道、蓝色缓冲区、模型道路、建筑、看台、水体、已有 OSM 草坪；
形态学闭/开运算去噪，剔除 < 150 m² 的碎斑；按 60 m 网格切块（渲染端只接受无洞简单多边形），1.2 m 简化。
重复运行安全：先去掉上一次追加的 sat 草坪（real_surface.grass_sat_count 记录条数）。
"""
import json, sys
import numpy as np
from PIL import Image
from scipy import ndimage
import contourpy
from shapely.geometry import Polygon, LineString, box
from shapely.ops import unary_union
Image.MAX_IMAGE_PIXELS = None
ROOT = __file__.rsplit('/', 2)[0]
FP = f'{ROOT}/public/data/ymc/features.json'
TP = f'{ROOT}/public/data/ymc/track.json'
GP = f'{ROOT}/public/data/ymc/grandstands.json'
F = json.load(open(FP)); T = json.load(open(TP)); G = json.load(open(GP))['grandstands']
rs = F['real_surface']
n_prev = rs.get('grass_sat_count', 0)
if n_prev:
    rs['grass'] = rs['grass'][:-n_prev]
osm_grass = rs['grass']

sat = np.asarray(Image.open(sys.argv[1]).convert('RGB')).astype(np.int16)
SM = json.load(open(sys.argv[1] + '.json')); res = SM['res']
# 降采样到 1 m 像元，减少多边形顶点
step = 2
S = sat[::step, ::step]; r = res * step
R, Gc, B = S[..., 0], S[..., 1], S[..., 2]
veg = (Gc > R + 6) & (Gc >= B + 9) & (Gc > 38) & (R + Gc + B < 520)
veg = ndimage.binary_closing(veg, iterations=2)
veg = ndimage.binary_opening(veg, iterations=1)
lab, k = ndimage.label(veg)
sizes = ndimage.sum(veg, lab, range(1, k + 1)) * r * r
veg = np.isin(lab, 1 + np.nonzero(sizes >= 150)[0])
H, W = veg.shape
xs = SM['xmin'] + (np.arange(W) + 0.5) * r
ys = SM['ymax'] - (np.arange(H) + 0.5) * r
cg = contourpy.contour_generator(xs, ys, veg.astype(np.float32), fill_type=contourpy.FillType.OuterOffset)
polys = []
pts_list, offs_list = cg.filled(0.5, 1.5)
for pts, offs in zip(pts_list, offs_list):
    rings = [pts[offs[i]:offs[i + 1]] for i in range(len(offs) - 1)]
    if len(rings[0]) < 4: continue
    polys.append(Polygon(rings[0], [q for q in rings[1:] if len(q) >= 4]).buffer(0))
V = unary_union(polys)

# 扣除层
CL = np.array(T['centerline'])[:, :2]
n = len(CL); Lp, Rp = [], []
for i in range(n):
    a, b = CL[i - 1], CL[(i + 1) % n]
    t = (b - a) / np.linalg.norm(b - a); nr = np.array([-t[1], t[0]])
    Lp.append(CL[i] + nr * T['width_left_m'][i]); Rp.append(CL[i] - nr * T['width_right_m'][i])
track = LineString(np.vstack([CL, CL[:1]])).buffer(8.0)
pit = LineString(np.array(T['pit_lane'])[:, :2]).buffer(6.0)
runoff = unary_union([Polygon(p['outer']).buffer(0) for p in T.get('runoff_polygons', [])])
rn = F['road_network']
roads = unary_union([LineString(x['line']).buffer(x['half_w'] + 0.5) for c in ('major', 'minor') for x in rn[c] if len(x['line']) >= 2])
blds = unary_union([Polygon(b['footprint']).buffer(0.5) for b in F['buildings'] if len(b.get('footprint', [])) >= 3 and not (b.get('min_height_m') or 0) > 0])
stands = unary_union([Polygon(g['footprint']).buffer(1.0) for g in G])
water = unary_union([Polygon(w).buffer(4.0) for w in F.get('water', []) if len(w) >= 3])
og = unary_union([Polygon(p).buffer(0) for p in osm_grass if len(p) >= 3])
park = unary_union([Polygon(p).buffer(0) for p in rs.get('parking', []) if len(p) >= 3])
cut = unary_union([track, pit, runoff, roads, blds, stands, water, og, park])
V = V.difference(cut).buffer(0.6).buffer(-0.6)

# 60 m 网格切块 → 无洞简单多边形
out = []
x0, y0, x1, y1 = V.bounds
for gx in np.arange(np.floor(x0 / 60) * 60, x1, 60):
    for gy in np.arange(np.floor(y0 / 60) * 60, y1, 60):
        cell = V.intersection(box(gx, gy, gx + 60, gy + 60))
        for g in getattr(cell, 'geoms', [cell]):
            if g.geom_type != 'Polygon' or g.area < 40: continue
            g = g.simplify(1.2)
            if g.is_empty or g.geom_type != 'Polygon': continue
            ring = np.round(np.asarray(g.exterior.coords)[:-1], 2)
            if len(ring) >= 3: out.append(ring.tolist())
rs['grass'] = osm_grass + out
rs['grass_sat_count'] = len(out)
rs['grass_sat_source'] = 'Esri World Imagery 影像植被像元提取（tools/build_grass.py），扣除赛道/道路/建筑/看台/水体/缓冲区/已有 OSM 草坪'
json.dump(F, open(FP, 'w'), ensure_ascii=False, separators=(',', ':'))
print('osm grass', len(osm_grass), 'sat grass pieces', len(out), 'area m2', round(sum(Polygon(p).area for p in out)), 'verts', sum(len(p) for p in out))
