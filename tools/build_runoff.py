"""从 Esri World Imagery 影像提取亚斯码头赛道的蓝色/青绿色涂装缓冲区真实轮廓，写入 track.json 的 runoff_polygons。

用法：python tools/build_runoff.py <sat.png>   （sat.png.json 给出 ENU 范围与分辨率）
判定：B > R+45 且 B > G+10 且 B > 90 且 R < 120，仅保留赛道 80 m 走廊内、去掉赛道本体与维修通道；
形态学闭/开运算去噪，剔除 < 60 m² 的碎斑，0.8 m 简化。
"""
import json, sys
import numpy as np
from PIL import Image
from scipy import ndimage
import contourpy
from shapely.geometry import Polygon, LineString, MultiPolygon
from shapely.ops import unary_union
from shapely import contains_xy
Image.MAX_IMAGE_PIXELS = None
ROOT = __file__.rsplit('/', 2)[0]
TP = f'{ROOT}/public/data/ymc/track.json'
T = json.load(open(TP))
sat = np.asarray(Image.open(sys.argv[1]).convert('RGB')).astype(np.int16)
SM = json.load(open(sys.argv[1] + '.json')); res = SM['res']
X0, X1, Y0, Y1 = -700, 700, -1100, 1300
c0 = int((X0 - SM['xmin']) / res); c1 = int((X1 - SM['xmin']) / res)
r0 = int((SM['ymax'] - Y1) / res); r1 = int((SM['ymax'] - Y0) / res)
S = sat[r0:r1, c0:c1]
R, G, B = S[..., 0], S[..., 1], S[..., 2]
blue = (B > R + 45) & (B > G + 10) & (B > 90) & (R < 120)
CL = np.array(T['centerline'])[:, :2]
n = len(CL); Lp, Rp = [], []
for i in range(n):
    a, b = CL[i - 1], CL[(i + 1) % n]
    t = (b - a) / np.linalg.norm(b - a); nr = np.array([-t[1], t[0]])
    Lp.append(CL[i] + nr * T['width_left_m'][i]); Rp.append(CL[i] - nr * T['width_right_m'][i])
track = Polygon(Lp).buffer(0).symmetric_difference(Polygon(Rp).buffer(0)).buffer(0)
if track.area < 30000: track = LineString(np.vstack([CL, CL[:1]])).buffer(7.0)
pit = LineString(np.array(T['pit_lane'])[:, :2]).buffer(6.0)
corr = LineString(np.vstack([CL, CL[:1]])).buffer(80)
H, W = blue.shape
xs = X0 + (np.arange(W) + 0.5) * res; ys = Y1 - (np.arange(H) + 0.5) * res
XX, YY = np.meshgrid(xs, ys)
inC = contains_xy(corr, XX, YY)
m = blue & inC
m = ndimage.binary_closing(m, iterations=3)
m = ndimage.binary_opening(m, iterations=2)
m = ndimage.binary_fill_holes(m)
lab, k = ndimage.label(m)
sizes = ndimage.sum(m, lab, range(1, k + 1)) * res * res
keep = np.isin(lab, 1 + np.nonzero(sizes >= 60)[0])
cg = contourpy.contour_generator(xs, ys, keep.astype(np.float32), fill_type=contourpy.FillType.OuterOffset)
polys = []
pts_list, offs_list = cg.filled(0.5, 1.5)
for pts, offs in zip(pts_list, offs_list):
    rings = [pts[offs[i]:offs[i + 1]] for i in range(len(offs) - 1)]
    if len(rings[0]) < 4: continue
    p = Polygon(rings[0], [r for r in rings[1:] if len(r) >= 4]).buffer(0)
    polys.append(p)
FE = json.load(open(f'{ROOT}/public/data/ymc/features.json'))
blds = unary_union([Polygon(b['footprint']).buffer(1.0) for b in FE['buildings'] if len(b.get('footprint', [])) >= 3])
U = unary_union(polys).difference(track).difference(pit).difference(blds).buffer(0.4).buffer(-0.4).simplify(0.8)
# W 酒店玻璃网壳在影像上同为蓝色，按 landmarks/world 中 W 酒店塔楼范围剔除
def in_w(g):
    c = g.representative_point(); return (-104 < c.x < 72 and -350 < c.y < -265) or (113 < c.x < 152 and -354 < c.y < -226)
geoms = [g for g in getattr(U, 'geoms', [U]) if g.area >= 40 and not in_w(g)]
out = []
for g in geoms:
    out.append({'outer': np.round(np.asarray(g.exterior.coords)[:-1], 2).tolist(),
                'holes': [np.round(np.asarray(h.coords)[:-1], 2).tolist() for h in g.interiors if Polygon(h).area > 20]})
T['runoff_polygons'] = out
T['runoff_source'] = 'Esri World Imagery 影像蓝色涂装像元提取（tools/build_runoff.py），赛道 80 m 走廊内'
json.dump(T, open(TP, 'w'), ensure_ascii=False, separators=(',', ':'))
print('polygons', len(out), 'area m2', round(sum(g.area for g in geoms)), 'verts', sum(len(o['outer']) for o in out))
