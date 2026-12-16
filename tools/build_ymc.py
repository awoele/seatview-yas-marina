#!/usr/bin/env python3
"""生成阿布扎比亚斯码头赛道（Yas Marina Circuit）全套《数据接口规范 v0.1》数据文件（public/data/ymc/）与场馆目录（public/data/venues.json）。

数据源与许可：
1) 赛道中心线：bacinger/f1-circuits circuits/ae-2009.geojson（已更新为 2021 改建后的 5,281 m 逆时针 16 弯现行布局，MIT 许可）。
2) 赛道宽度：TUMFTM/racetrack-database tracks/YasMarina.csv（LGPL-3.0），刚体配准后取总宽度平滑并左右平分（下限 12 m）。
3) 弯道编号 T1–T16：MultiViewer 公开 API circuits/70/2021（与 OpenF1 同系坐标，经同一相似变换投影至中心线）。
4) 地形高程：Copernicus GLO-30 DSM 瓦片 N24 E054（© DLR e.V. 2010–2014、© Airbus Defence and Space GmbH 2014–2018，经欧盟与 ESA Copernicus 提供），
   按建筑与赛道掩膜做调和（Laplace）插值、灰度开运算与高斯平滑，输出 513×513 的 16 位高度图。
5) 场馆与周边要素：OpenStreetMap（© OpenStreetMap contributors，ODbL 1.0），含亚斯游艇码头水面、道路、维修楼、控制塔、
   跨赛道酒店（W Abu Dhabi - Yas Island，跨赛道连桥设 min_height_m=9.5 m）及 5 座永久固定看台轮廓。
6) 参考圈轨迹：OpenF1 2025 阿布扎比站排位赛（session 9835）#1 车手最快圈（82.207 s），对称 ICP 相似变换对齐。
7) 5 座永久固定看台（Main / North / West / Marina / South）：平面轮廓来自 OSM，分区编号、层数、字母排号（跳过易混字母 I/O）与大屏位置
   依据 Oversteer48（2026-10 更新）与 GPDestinations（2026-07/10 更新）公开座位指南建模；踏步高、排深与每排座位数按标准看台参数估算并标注“参数估算/待核实”。
"""
import datetime as dt, json, math, os, sys
import numpy as np
import rasterio
import rasterio.features
from PIL import Image
from matplotlib.path import Path as MPath
from scipy.interpolate import CubicSpline
from scipy.ndimage import distance_transform_edt, gaussian_filter, gaussian_filter1d, grey_opening, map_coordinates
from scipy.spatial import cKDTree
from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.ops import unary_union

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
RAW = '/tmp/ymc_raw'
OSM_FILE = '/tmp/osm_YasMarina.json'
OUT = os.path.join(ROOT, 'public', 'data', 'ymc')
os.makedirs(OUT, exist_ok=True)

# 复用 WGS84 ENU 换算公式（规范第 1 节）
WGS84_A = 6378137.0
WGS84_E2 = 6.69437999014e-3

def geodetic_to_ecef(lon, lat, alt):
    lon = np.radians(lon); lat = np.radians(lat)
    sl, cl = np.sin(lat), np.cos(lat); slo, clo = np.sin(lon), np.cos(lon)
    N = WGS84_A / np.sqrt(1.0 - WGS84_E2 * sl * sl)
    x = (N + alt) * cl * clo
    y = (N + alt) * cl * slo
    z = (N * (1.0 - WGS84_E2) + alt) * sl
    return x, y, z

class LocalENU:
    def __init__(self, lon0, lat0, elev0=0.0):
        self.lon0 = float(lon0); self.lat0 = float(lat0); self.elev0 = float(elev0)
        self._update()
    def _update(self):
        self.x0, self.y0, self.z0 = geodetic_to_ecef(self.lon0, self.lat0, self.elev0)
        lo = math.radians(self.lon0); la = math.radians(self.lat0)
        slo, clo = math.sin(lo), math.cos(lo); sla, cla = math.sin(la), math.cos(la)
        self.R = np.array([
            [-slo,            clo,           0.0],
            [-sla * clo, -sla * slo,         cla],
            [ cla * clo,  cla * slo,         sla],
        ])
    def set_elev(self, elev0):
        self.elev0 = float(elev0); self._update()
    def to_local(self, lon, lat, alt=0.0):
        x, y, z = geodetic_to_ecef(lon, lat, alt)
        dx, dy, dz = x - self.x0, y - self.y0, z - self.z0
        R = self.R
        return (R[0,0]*dx + R[0,1]*dy + R[0,2]*dz,
                R[1,0]*dx + R[1,1]*dy + R[1,2]*dz,
                R[2,0]*dx + R[2,1]*dy + R[2,2]*dz)
    def to_lonlat(self, e, n, u=0.0):
        R = self.R
        x = self.x0 + R[0,0]*e + R[1,0]*n + R[2,0]*u
        y = self.y0 + R[0,1]*e + R[1,1]*n + R[2,1]*u
        z = self.z0 + R[0,2]*e + R[1,2]*n + R[2,2]*u
        lon = np.degrees(np.arctan2(y, x))
        p = np.hypot(x, y)
        lat = np.arctan2(z, p * (1.0 - WGS84_E2))
        for _ in range(5):
            sl = np.sin(lat)
            N = WGS84_A / np.sqrt(1.0 - WGS84_E2 * sl * sl)
            lat = np.arctan2(z + WGS84_E2 * N * sl, p)
        sl = np.sin(lat); N = WGS84_A / np.sqrt(1.0 - WGS84_E2 * sl * sl)
        alt = p / np.cos(lat) - N
        return lon, np.degrees(lat), alt


# ---------------- ICP / 几何辅助 ----------------
def closed_cum(P):
    Q = np.vstack([P, P[:1]])
    return np.r_[0, np.cumsum(np.hypot(*np.diff(Q, axis=0).T))]

def project_to_line(pts, C, s):
    Q = np.vstack([C, C[:1]]); L = s[-1] + np.hypot(*(C[0] - C[-1]))
    seg_a = Q[:-1]; seg_b = Q[1:]; v = seg_b - seg_a; vl2 = (v ** 2).sum(1)
    res_s, res_d, res_p = [], [], []
    tree = cKDTree(C)
    for p in np.atleast_2d(pts):
        _, idx = tree.query(p, k=8)
        best = None
        for i in np.unique(np.r_[idx, (idx - 1) % len(C)]):
            u = np.clip(((p - seg_a[i]) @ v[i]) / vl2[i], 0, 1); q = seg_a[i] + u * v[i]; d = np.hypot(*(p - q))
            if best is None or d < best[0]:
                cross = v[i][0] * (p - seg_a[i])[1] - v[i][1] * (p - seg_a[i])[0]
                best = (d, s[i] + u * np.sqrt(vl2[i]), np.sign(cross) * d, q)
        res_s.append(best[1] % L); res_d.append(best[2]); res_p.append(best[3])
    return np.array(res_s), np.array(res_d), np.array(res_p)

def fit_similarity(X, Y, allow_scale=True, proper_only=False):
    mx, my = X.mean(0), Y.mean(0)
    Xc, Yc = X - mx, Y - my
    H = Xc.T @ Yc / len(X)
    U, S, Vt = np.linalg.svd(H)
    Rm = Vt.T @ U.T
    if proper_only and np.linalg.det(Rm) < 0:
        Vt[-1] *= -1; S[-1] *= -1
        Rm = Vt.T @ U.T
    sc = float(S.sum() / ((Xc ** 2).sum() / len(X))) if allow_scale else 1.0
    t = my - sc * (Rm @ mx)
    return sc, Rm, t

def sym_icp_align(A, B_curve, s0=0.1, proper_only=False):
    treeB = cKDTree(B_curve)
    best = None
    for ang in np.arange(0, 360, 4):
        for refl in ([1] if proper_only else [1, -1]):
            a = math.radians(ang)
            Rm = np.array([[math.cos(a), -math.sin(a)], [math.sin(a), math.cos(a)]]) @ np.diag([1, refl])
            t = B_curve.mean(0) - s0 * (Rm @ A.T).T.mean(0)
            for _ in range(10):
                P = (s0 * (Rm @ A.T)).T + t
                d, idx = treeB.query(P)
                _, dR, dt_ = fit_similarity(P, B_curve[idx], allow_scale=False, proper_only=proper_only)
                Rm = dR @ Rm; t = dR @ t + dt_
            rmse = float(np.sqrt((d ** 2).mean()))
            if best is None or rmse < best[0]:
                best = (rmse, s0, Rm, t)
    _, sc, Rm, t = best
    for _ in range(180):
        P = (sc * (Rm @ A.T)).T + t
        d1, i1 = treeB.query(P)
        treeP = cKDTree(P); d2, i2 = treeP.query(B_curve)
        q1 = np.quantile(d1, 0.98); m1 = d1 <= q1
        q2 = np.quantile(d2, 0.98); m2 = d2 <= q2
        X = np.vstack([A[m1], A[i2[m2]]])
        Y = np.vstack([B_curve[i1[m1]], B_curve[m2]])
        sc, Rm, t = fit_similarity(X, Y, allow_scale=True, proper_only=proper_only)
    P = (sc * (Rm @ A.T)).T + t
    d_final, _ = treeB.query(P)
    return sc, Rm, t, d_final

def raster_mask(geom, X, Y):
    m = np.zeros(X.shape, bool); pts = np.c_[X.ravel(), Y.ravel()]
    geoms = getattr(geom, 'geoms', [geom])
    for g in geoms:
        if g.is_empty: continue
        path = MPath(np.asarray(g.exterior.coords))
        bb = g.bounds
        sel = (pts[:, 0] >= bb[0]) & (pts[:, 0] <= bb[2]) & (pts[:, 1] >= bb[1]) & (pts[:, 1] <= bb[3])
        idx = np.where(sel)[0]
        if len(idx): m.ravel()[idx[path.contains_points(pts[idx])]] = True
        for hole in g.interiors:
            path = MPath(np.asarray(hole.coords)); idx = np.where(m.ravel())[0]
            m.ravel()[idx[path.contains_points(pts[idx])]] = False
    return m

def harmonic_inpaint(Z, mask, iters=3000):
    Z = Z.copy(); _, (ii, jj) = distance_transform_edt(mask, return_indices=True)
    Z[mask] = Z[ii[mask], jj[mask]]
    for _ in range(iters):
        P = np.pad(Z, 1, mode='edge')
        avg = 0.25 * (P[:-2, 1:-1] + P[2:, 1:-1] + P[1:-1, :-2] + P[1:-1, 2:])
        Z[mask] = avg[mask]
    return Z

def r2(p):
    return [round(float(p[0]), 2), round(float(p[1]), 2)]

def poly_r(P):
    return [r2(p) for p in P]

def unit(v):
    v = np.asarray(v, float); return v / (np.linalg.norm(v) or 1.0)

def az_of(v):
    return math.degrees(math.atan2(v[0], v[1])) % 360

def resample_chords(P, k):
    P = np.asarray(P, float); seg = np.linalg.norm(np.diff(P, axis=0), axis=1); s = np.r_[0, np.cumsum(seg)]
    tgt = np.linspace(0, s[-1], k + 1)
    return np.array([np.interp(tgt, s, P[:, 0]), np.interp(tgt, s, P[:, 1])]).T

def offset_polyline(P, d):
    """沿折线左手法向偏移 d 米。"""
    P = np.asarray(P, float); n = len(P)
    normals = [np.array([-(P[i+1]-P[i])[1], (P[i+1]-P[i])[0]]) / np.linalg.norm(P[i+1]-P[i]) for i in range(n-1)]
    out = [P[0] + normals[0]*d]
    for i in range(1, n-1):
        nm = unit(normals[i-1] + normals[i]); c = max(0.35, float(nm @ normals[i]))
        out.append(P[i] + nm * d / c)
    out.append(P[-1] + normals[-1]*d)
    return np.array(out)


def main():
    ae = json.load(open(os.path.join(RAW, 'ae-2009.geojson')))
    feat = ae['features'][0]
    coords = feat['geometry']['coordinates']
    lon0, lat0 = float(coords[0][0]), float(coords[0][1])
    enu = LocalENU(lon0, lat0, 0.0)

    # 1. 2D 样条中心线
    B = np.array([enu.to_local(c[0], c[1], 0)[:2] for c in coords[:-1]])
    Q = np.vstack([B, B[:1]]); ch = np.hypot(*np.diff(Q, axis=0).T)
    u = np.r_[0, np.cumsum(np.sqrt(ch))]
    cs = CubicSpline(u, Q, bc_type='periodic')
    Pd = cs(np.linspace(0, u[-1], 50000, endpoint=False))
    area = 0.5 * np.sum(Pd[:, 0] * np.roll(Pd[:, 1], -1) - np.roll(Pd[:, 0], -1) * Pd[:, 1])
    direction = 'clockwise' if area < 0 else 'counterclockwise'
    Ltot = float(closed_cum(Pd)[-1])
    Pd_coarse = Pd[::35]

    # 2. OpenF1 最快圈对齐
    best_lap = json.load(open(os.path.join(RAW, 'best_lap.json')))
    t0 = dt.datetime.fromisoformat(best_lap['date_start']).timestamp()
    t1 = t0 + best_lap['lap_duration']
    drv = best_lap['driver_number']
    loc = json.load(open(os.path.join(RAW, f'location_9835_{drv}.json')))
    car = json.load(open(os.path.join(RAW, f'car_data_9835_{drv}.json')))
    lt = np.array([dt.datetime.fromisoformat(l['date']).timestamp() for l in loc])
    L_of = np.array([[l['x'], l['y'], l['z']] for l in loc], float)
    ct = np.array([dt.datetime.fromisoformat(c['date']).timestamp() for c in car])
    C_of = np.array([[c['speed'], c['brake'], c['n_gear'], c['throttle']] for c in car], float)
    m_lap = (lt >= t0) & (lt <= t1)
    s_of, Rm_of, t_of, d_of = sym_icp_align(L_of[m_lap, :2], Pd_coarse, s0=0.1, proper_only=True)
    # 检验沿程时间方向，若反向则允许镜像重配
    tf = lambda XY: (s_of * (Rm_of @ np.atleast_2d(XY).T)).T + t_of
    _, idx_chk = cKDTree(Pd_coarse).query(tf(L_of[m_lap, :2]))
    if (np.diff(np.unwrap(idx_chk / len(Pd_coarse) * 2 * np.pi)) > 0).mean() < 0.8:
        s_of, Rm_of, t_of, d_of = sym_icp_align(L_of[m_lap, :2], Pd_coarse, s0=0.1, proper_only=False)
        tf = lambda XY: (s_of * (Rm_of @ np.atleast_2d(XY).T)).T + t_of

    # 起终点线（计时线）重采样 5 m
    sf_raw = np.array([np.interp(t0, lt, L_of[:, 0]), np.interp(t0, lt, L_of[:, 1])])
    sf_xy = tf(sf_raw)[0]
    sd = closed_cum(Pd)
    sf_s, _, _ = project_to_line(sf_xy, Pd, sd[:-1])
    DS = 5.0
    n_cl = int(round(Ltot / DS)); ds = Ltot / n_cl
    Qd = np.vstack([Pd, Pd[:1]])
    si = (sf_s[0] + np.arange(n_cl) * ds) % Ltot
    CL = np.c_[np.interp(si, sd, Qd[:, 0]), np.interp(si, sd, Qd[:, 1])]
    s_m = np.arange(n_cl) * ds

    # 3. TUMFTM 赛道宽度刚体配准并提取总宽（注：YasMarina.csv 为 2009 旧布局，局部改建段总宽按平滑 + 12 m 下限兜底）
    tu_lines = [l for l in open(os.path.join(RAW, 'YasMarina.csv')).read().splitlines() if not l.startswith('#') and l.strip()]
    TU = np.array([[float(x) for x in l.split(',')] for l in tu_lines])
    _, R_tu, t_tu, _ = sym_icp_align(TU[:, :2], Pd_coarse, s0=1.0, proper_only=False)
    # 保持尺度 1.0
    for _ in range(40):
        P_tu = (R_tu @ TU[:, :2].T).T + t_tu
        _, idx_tu = cKDTree(Pd_coarse).query(P_tu)
        _, dR, dt_ = fit_similarity(P_tu, Pd_coarse[idx_tu], allow_scale=False)
        R_tu = dR @ R_tu; t_tu = dR @ t_tu + dt_
    tc = (R_tu @ TU[:, :2].T).T + t_tu
    d_tu, idx_tu = cKDTree(tc).query(CL)
    wtot_raw = TU[idx_tu, 2] + TU[idx_tu, 3]
    # 2021 改建段（T5、T9、T12–15 局部偏离 >25 m 处）采用标准 14.0 m 赛道宽过渡
    wtot_raw = np.where(d_tu > 25.0, 14.0, wtot_raw)
    wtot = np.clip(gaussian_filter1d(wtot_raw, 5, mode='wrap'), 12.0, 16.5)
    wl = wtot / 2.0; wr = wtot / 2.0

    # 4. MultiViewer 弯道 T1–T16
    mv = json.load(open(os.path.join(RAW, 'mv_70_2021.json')))
    corners = []
    for c in mv['corners']:
        xy = tf([c['trackPosition']['x'], c['trackPosition']['y']])[0]
        cs_, _, q = project_to_line(xy, CL, s_m)
        corners.append(dict(id=f"T{c['number']}{c.get('letter') or ''}", s_m=round(float(cs_[0]), 1),
                            x=round(float(q[0][0]), 2), y=round(float(q[0][1]), 2)))
    corners.sort(key=lambda c: c['s_m'])

    # 5. OSM 解析（维修通道、看台、建筑、水面、道路）
    osm = json.load(open(OSM_FILE))
    els = osm['elements']
    raw_nodes_ll = {e['id']: (e['lon'], e['lat']) for e in els if e['type'] == 'node'}
    nodes_xy = {nid: enu.to_local(lo, la, 0)[:2] for nid, (lo, la) in raw_nodes_ll.items()}
    ways = {e['id']: e for e in els if e['type'] == 'way'}

    def way_pts(wid):
        return np.array([nodes_xy[n] for n in ways[wid]['nodes'] if n in nodes_xy], float)

    # 维修通道：way/176695254（维修区直道）+ way/176695255（T1 下穿隧道）+ way/176695253（T2 汇入段）
    p_a, p_tun, p_b = way_pts(176695254), way_pts(176695255)[1:], way_pts(176695253)[1:]
    pit_raw = np.vstack([p_a, p_tun, p_b])
    s_pit_raw = np.r_[0, np.cumsum(np.hypot(*np.diff(pit_raw, axis=0).T))]
    s_tun_start = float(np.sum(np.hypot(*np.diff(p_a, axis=0).T)))
    s_tun_end = s_tun_start + float(np.sum(np.hypot(*np.diff(way_pts(176695255), axis=0).T)))
    n_pit = int(round(s_pit_raw[-1] / DS))
    spi = np.linspace(0, s_pit_raw[-1], n_pit + 1)
    PIT = np.c_[np.interp(spi, s_pit_raw, pit_raw[:, 0]), np.interp(spi, s_pit_raw, pit_raw[:, 1])]
    # 隧道下沉包络（T1 下穿隧道处下沉 4.5 m，避免维修道在 T1 路面之上穿模）
    tun_dip = np.zeros(len(spi))
    for i, sv in enumerate(spi):
        if s_tun_start - 15 < sv < s_tun_end + 15:
            u_t = (sv - (s_tun_start - 15)) / ((s_tun_end + 15) - (s_tun_start - 15))
            tun_dip[i] = -4.5 * math.sin(math.pi * max(0.0, min(1.0, u_t))) ** 1.2

    # 6. 地形高程（赛道包围盒 x[-395,415] y[-755,961]，取外扩 >=500 m 的正方形 2800×2800 m）
    TB = dict(xmin=-1400.0, xmax=1400.0, ymin=-1300.0, ymax=1500.0)
    NPX = 513
    px = (TB['xmax'] - TB['xmin']) / (NPX - 1)
    xs = np.linspace(TB['xmin'], TB['xmax'], NPX)
    ys = np.linspace(TB['ymax'], TB['ymin'], NPX)
    X, Y = np.meshgrid(xs, ys)
    lo_g, la_g, _ = enu.to_lonlat(X, Y, 0)
    with rasterio.open(os.path.join(RAW, 'glo30_N24_E054.tif')) as r:
        A_dsm = r.read(1).astype(float); T_r = r.transform
    col = (lo_g - T_r.c) / T_r.a - 0.5
    row = (la_g - T_r.f) / T_r.e - 0.5
    DSM = map_coordinates(A_dsm, [row, col], order=1, mode='nearest')

    # 建筑与赛道掩膜，去除看台/酒店在 DSM 中的表面凸起
    mask_polys = []
    for e in els:
        if e['type'] == 'way' and 'building' in e.get('tags', {}) and e['nodes'][0] == e['nodes'][-1]:
            P = way_pts(e['id'])
            if len(P) >= 4:
                mask_polys.append(Polygon(P).buffer(0).buffer(30))
    cl_ls = LineString(np.vstack([CL, CL[:1]]))
    mask_polys.append(cl_ls.buffer(28))
    mask_polys.append(LineString(PIT).buffer(22))
    MASK = raster_mask(unary_union(mask_polys), X, Y)
    G = harmonic_inpaint(DSM, MASK, iters=2500)
    k_op = int(round(85 / px)) | 1
    G = grey_opening(G, size=(k_op, k_op))
    G = gaussian_filter(G, sigma=14 / px)

    def samp_grid(Z, xy):
        c_ = (xy[:, 0] - TB['xmin']) / px; r_ = (TB['ymax'] - xy[:, 1]) / px
        return map_coordinates(Z, [r_, c_], order=1, mode='nearest')

    zt = gaussian_filter1d(samp_grid(G, CL), 55 / ds, mode='wrap')
    zp = gaussian_filter1d(samp_grid(G, PIT), 55 / DS, mode='nearest')
    tree_rd = cKDTree(np.r_[CL, PIT])
    z_rd_all = np.r_[zt, zp]
    dgrid, igrid = tree_rd.query(np.c_[X.ravel(), Y.ravel()])
    dgrid = dgrid.reshape(X.shape); zroad = z_rd_all[igrid].reshape(X.shape)
    wgt = np.clip((dgrid - 11.0) / 28.0, 0, 1)
    G2 = zroad * (1 - wgt) + G * wgt

    c0 = (0 - TB['xmin']) / px; r0 = (TB['ymax'] - 0) / px
    elev0 = float(map_coordinates(G2, [[r0], [c0]], order=1)[0])
    enu.set_elev(elev0)
    # 重新按带原点高程的 ENU 计算网格与中心线 z
    _, _, ZG = enu.to_local(lo_g, la_g, G2)
    cl_lon, cl_lat, _ = enu.to_lonlat(CL[:, 0], CL[:, 1], 0)
    _, _, zt_enu = enu.to_local(cl_lon, cl_lat, zt)
    pit_lon, pit_lat, _ = enu.to_lonlat(PIT[:, 0], PIT[:, 1], 0)
    _, _, zp_enu = enu.to_local(pit_lon, pit_lat, zp + tun_dip)

    zmin = float(np.floor(ZG.min() * 10) / 10); zmax = float(np.ceil(ZG.max() * 10) / 10)
    if zmax - zmin < 1.0: zmax = zmin + 1.0
    img16 = np.round((ZG - zmin) / (zmax - zmin) * 65535).astype(np.uint16)
    Image.fromarray(img16).save(os.path.join(OUT, 'terrain.png'))

    def terrain_z(x, y):
        u_ = float(np.clip((x - TB['xmin']) / (TB['xmax'] - TB['xmin']) * (NPX - 1), 0, NPX - 1))
        v_ = float(np.clip((TB['ymax'] - y) / (TB['ymax'] - TB['ymin']) * (NPX - 1), 0, NPX - 1))
        x0, y0 = int(math.floor(u_)), int(math.floor(v_))
        x1, y1 = min(NPX - 1, x0 + 1), min(NPX - 1, y0 + 1)
        fx, fy = u_ - x0, v_ - y0
        return float((ZG[y0, x0]*(1-fx) + ZG[y0, x1]*fx)*(1-fy) + (ZG[y1, x0]*(1-fx) + ZG[y1, x1]*fx)*fy)

    now = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
    meta = {
        "version": "0.1",
        "origin": {
            "lon": lon0, "lat": lat0, "elev_m": round(elev0, 3),
            "source": "lon/lat：bacinger/f1-circuits circuits/ae-2009.geojson LineString 第一个坐标点（MIT）；elev_m：Copernicus GLO-30 DSM 经建筑/赛道掩膜调和插值与平滑后在该点的正高（EGM2008，米）",
        },
        "crs": "local ENU meters, x=east y=north z=up",
        "generated_at": now,
    }
    json.dump(meta, open(os.path.join(OUT, 'meta.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    track = {
        "name": "阿布扎比亚斯码头赛道",
        "name_en": "Yas Marina Circuit",
        "layout": "2021 改建至今现行大奖赛布局（16 弯）",
        "length_m": round(Ltot, 1),
        "length_official_m": 5281.0,
        "direction": direction,
        "centerline": [[round(float(x), 3), round(float(y), 3), round(float(z), 3)] for (x, y), z in zip(CL, zt_enu)],
        "width_left_m": [round(float(v), 2) for v in wl],
        "width_right_m": [round(float(v), 2) for v in wr],
        "s_m": [round(float(v), 2) for v in s_m],
        "corners": corners,
        "start_finish": {"s_m": 0.0, "x": round(float(CL[0, 0]), 2), "y": round(float(CL[0, 1]), 2)},
        "pit_lane": [[round(float(x), 3), round(float(y), 3), round(float(z), 3)] for (x, y), z in zip(PIT, zp_enu)],
        "sources": [
            {"field": "centerline(x,y)", "source": "bacinger/f1-circuits circuits/ae-2009.geojson（MIT，2021 改建后 5.281 km 布局），向心参数化周期三次样条插值后按约 5 m 重采样", "confidence": "参数估算"},
            {"field": "width_left_m/width_right_m", "source": "TUMFTM/racetrack-database tracks/YasMarina.csv（LGPL-3.0）刚体配准后取总宽度平滑、左右对称平分（2021 局部改建段按 14 m 过渡）", "confidence": "参数估算"},
            {"field": "corners", "source": "MultiViewer 公开 API circuits/70/2021 弯道标记（T1–T16），经 OpenF1 相似变换投影至中心线", "confidence": "参数估算"},
            {"field": "pit_lane", "source": "OpenStreetMap way/176695254 + 176695255（T1 下穿维修出口隧道）+ 176695253（ODbL，© OpenStreetMap contributors）", "confidence": "参数估算"},
            {"field": "centerline(z)", "source": "Copernicus GLO-30 DSM 经建筑掩膜修补与沿程平滑后的本地 ENU 高程", "confidence": "参数估算"},
        ],
    }
    json.dump(track, open(os.path.join(OUT, 'track.json'), 'w', encoding='utf-8'), ensure_ascii=False)

    terrain_meta = {
        "bounds": TB, "width_px": NPX, "height_px": NPX,
        "z_min_m": zmin, "z_max_m": zmax, "pixel_spacing_m": px,
        "source": "Copernicus GLO-30 DSM N24E054（© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA）",
        "note": "像素值 0..65535 线性映射到 z_min..z_max；第一行对应 ymax（北）；像素中心落在 bounds 上",
        "confidence": "参数估算",
    }
    json.dump(terrain_meta, open(os.path.join(OUT, 'terrain.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    # 7. features.json（建筑、跨赛道 W 酒店拆分、游艇码头水面、道路）
    buildings, grandstands_ref, water, waterways, roads, woods = [], [], [], [], [], []
    default_h = {'grandstand': 20.0, 'roof': 9.0, 'hotel': 32.0, 'commercial': 14.0, 'industrial': 12.0, 'garages': 12.0}
    modeled_gs_ways = {188731381, 168411369, 133907352, 133907079, 133907081}

    def parse_h(tg_):
        if 'height' in tg_:
            try: return float(str(tg_['height']).replace('m', '').strip()), 'osm'
            except Exception: pass
        if 'building:levels' in tg_:
            try: return float(tg_['building:levels']) * 3.8, '估算'
            except Exception: pass
        return None, '估算'

    for e in els:
        tg_ = e.get('tags', {})
        if e['type'] != 'way' or not all(n in nodes_xy for n in e['nodes']): continue
        P = way_pts(e['id'])
        closed = e['nodes'][0] == e['nodes'][-1] and len(P) >= 4
        P2 = P[:-1] if closed else P
        if 'building' in tg_ and closed:
            wid = e['id']
            # 跳过 W 酒店关系成员（后面单独精确拆分跨赛道连桥与两翼塔楼）及紧贴赛道的顶棚碎片
            if wid in (188466596, 188852406, 188852410, 188852411, 133904803): continue
            h, hs = parse_h(tg_)
            if wid == 133907082:  # 主看台对面维修大楼（Pit Garages + Paddock Club）
                h, hs, role = 14.5, '估算', 'tower'
            elif wid == 1473728616:  # 1 号弯控制塔
                h, hs, role = 32.0, '估算', 'glass_tower'
            elif tg_['building'] == 'roof':
                # 光伏停车棚/连廊顶棚：若靠近赛道则悬空，否则按矮棚处理
                if Polygon(P2).buffer(0).distance(cl_ls) < 12.0: continue
                h, hs, role = h or 6.5, hs, ''
            else:
                h = h or default_h.get(tg_['building'], 10.0)
                role = ''
            # 保护：普通落地建筑不得侵入赛道路面（7 m 净空）
            if tg_['building'] != 'grandstand' and Polygon(P2).buffer(0).distance(cl_ls) < 7.5:
                continue
            item = {"footprint": poly_r(P2), "height_m": round(float(h), 1), "height_source": hs,
                    "osm_id": f"way/{wid}", "building": tg_['building']}
            if role: item["role"] = role
            if 'name' in tg_: item["name"] = tg_['name']
            buildings.append(item)
            if tg_['building'] == 'grandstand':
                grandstands_ref.append({
                    "osm_id": f"way/{wid}", "name": tg_.get('name', '（OSM 无名称）'),
                    "name_en": tg_.get('name:en'), "height_m": h if hs == 'osm' else None,
                    "footprint": item['footprint'],
                })
        elif (tg_.get('natural') == 'water' or tg_.get('landuse') in ('basin', 'reservoir')) and closed:
            water.append(poly_r(P2))
        elif 'waterway' in tg_:
            waterways.append({"type": tg_['waterway'], "line": poly_r(P)})
        elif tg_.get('highway') in ('motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'unclassified', 'residential', 'service'):
            # 过滤过多细碎停车通道，保留长度 >= 35 m 的道路
            if float(np.sum(np.hypot(*np.diff(P, axis=0).T))) >= 35.0:
                roads.append(poly_r(P))
        elif (tg_.get('natural') == 'wood' or tg_.get('landuse') in ('forest', 'grass')) and closed:
            if Polygon(P2).area > 800:
                woods.append(poly_r(P2))

    # relation 水面（亚斯游艇码头海湾）
    for e in els:
        if e['type'] == 'relation' and (e.get('tags', {}).get('natural') == 'water' or e.get('tags', {}).get('water') or 'marina' in str(e.get('tags', '')).lower()):
            for mbr in e.get('members', []):
                if mbr['type'] == 'way' and mbr['role'] == 'outer' and mbr['ref'] in ways:
                    w = ways[mbr['ref']]
                    if w['nodes'][0] == w['nodes'][-1] and all(n in nodes_xy for n in w['nodes']):
                        water.append(poly_r(way_pts(mbr['ref'])[:-1]))

    # 从 GLO-30 水面零值区（DSM <= 0.25 m）补充提取亚斯游艇码头海湾与周边水道轮廓（避开赛道与看台 15 m）
    sea_smooth = gaussian_filter((DSM <= 0.85).astype(float), sigma=1.6)
    sea_mask = (sea_smooth >= 0.45).astype(np.uint8)
    from rasterio.transform import from_origin
    local_tf = from_origin(TB['xmin'] - px / 2.0, TB['ymax'] + px / 2.0, px, px)
    from shapely.geometry import shape as shp_shape
    blds_keepout = [Polygon(b['footprint']).buffer(4.0) for b in buildings if b.get('building') != 'grandstand']
    land_keepout = unary_union([cl_ls.buffer(18.0)] + [Polygon(way_pts(wid)[:-1]).buffer(12.0) for wid in modeled_gs_ways] + blds_keepout)
    for geom_dict, val in rasterio.features.shapes(sea_mask, mask=sea_mask == 1, transform=local_tf):
        if val != 1: continue
        pg = shp_shape(geom_dict).buffer(14.0).buffer(-14.0).difference(land_keepout)
        for sub_g in (pg.geoms if isinstance(pg, MultiPolygon) else [pg]):
            if sub_g.area > 3500:
                pts_s = np.asarray(sub_g.simplify(4.0).exterior.coords)[:-1]
                if len(pts_s) >= 3:
                    water.append(poly_r(pts_s))

    # 精确拆分跨赛道地标建筑：亚斯岛 W 酒店（W Abu Dhabi - Yas Island，OSM relation/2541470，9 层约 34 m + 跨赛道网壳连桥）
    track_corridor = cl_ls.buffer(16.0)
    hotel_polys = [Polygon(way_pts(wid)[:-1]).buffer(0) for wid in (188466596, 188852406, 188852410) if wid in ways]
    hotel_union = unary_union(hotel_polys)
    # 落地两翼塔楼（陆侧翼 + 码头水上翼，避开赛道 16 m 走廊）
    wings_geom = hotel_union.difference(track_corridor)
    for g in (wings_geom.geoms if isinstance(wings_geom, MultiPolygon) else [wings_geom]):
        if g.area > 120:
            pts_w = np.asarray(g.simplify(0.4).exterior.coords)[:-1]
            buildings.append({
                "footprint": poly_r(pts_w), "height_m": 34.0, "height_source": "估算",
                "confidence": "参数估算", "role": "glass_tower", "building": "hotel",
                "osm_id": "ymc-landmark/w-hotel-wing", "name": "亚斯酒店塔楼（W Abu Dhabi）",
                "source": "OSM relation/2541470（building:levels=9，© OpenStreetMap contributors, ODbL），避让赛道净空走廊后按 9 层约 34 m 估算",
            })
    # 跨赛道悬空连桥与网壳（严格裁去两侧塔楼并内缩 0.35 m，彻底杜绝与塔楼外墙共面闪烁）
    bridge_geom = hotel_union.buffer(-0.35, join_style=2).intersection(cl_ls.buffer(15.75))
    for g in (bridge_geom.geoms if isinstance(bridge_geom, MultiPolygon) else [bridge_geom]):
        if g.area > 60:
            pts_b = np.asarray(g.simplify(0.4).exterior.coords)[:-1]
            buildings.append({
                "footprint": poly_r(pts_b), "min_height_m": 9.5, "height_m": 28.0, "height_source": "估算",
                "confidence": "参数估算", "role": "wing_bridge", "building": "bridge",
                "osm_id": "ymc-landmark/w-hotel-bridge", "name": "亚斯酒店跨赛道连桥",
                "source": "OSM relation/2541470 跨越 way/1255169704（covered=yes）段；下弦净空取 9.5 m、顶高取 28.0 m（参数估算）",
            })

    features = {
        "buildings": buildings, "water": water, "roads": roads,
        "waterways": waterways, "woods": woods,
        "grandstands_osm_reference": grandstands_ref,
        "attribution": "© OpenStreetMap contributors",
        "license": "ODbL 1.0（https://opendatacommons.org/licenses/odbl/）",
    }
    json.dump(features, open(os.path.join(OUT, 'features.json'), 'w', encoding='utf-8'), ensure_ascii=False)

    # 8. lap_sample.json
    ltm = lt[m_lap]; Lm = L_of[m_lap]
    XY_lap = tf(Lm[:, :2])
    rmse = float(np.sqrt((d_of ** 2).mean()))
    s_p, lat_p, _ = project_to_line(XY_lap, CL, s_m)
    zc_at = np.interp(s_p, np.r_[s_m, Ltot], np.r_[zt_enu, zt_enu[0]])
    z_of = Lm[:, 2] * s_of
    z_off = float(np.mean(zc_at - z_of))
    Z_lap = z_of + z_off
    idx_c = np.clip(np.searchsorted(ct, ltm), 1, len(ct) - 1)
    idx_c = np.where(np.abs(ct[idx_c - 1] - ltm) < np.abs(ct[idx_c] - ltm), idx_c - 1, idx_c)
    CS = C_of[idx_c]
    samples = [{
        "t_s": round(float(tq - t0), 3), "x": round(float(x), 2), "y": round(float(y), 2), "z": round(float(z), 2),
        "s_m": round(float(sp_), 1), "lateral_m": round(float(lp), 2),
        "speed_kmh": int(c[0]), "brake": int(c[1]), "gear": int(c[2]), "throttle": int(c[3]),
    } for tq, (x, y), z, sp_, lp, c in zip(ltm, XY_lap, Z_lap, s_p, lat_p, CS)]
    lap_json = {
        "source": "OpenF1 (https://openf1.org, 非官方开放数据) /v1/location + /v1/car_data + /v1/laps",
        "session_key": 9835, "meeting_key": 1276,
        "session_name": "2025 阿布扎比站 排位赛 Qualifying",
        "driver_number": int(drv), "lap_number": int(best_lap['lap_number']),
        "lap_duration_s": float(best_lap['lap_duration']),
        "alignment": {
            "method": "2D 对称 ICP 相似变换对齐至 bacinger 样条中心线",
            "rmse_m": round(rmse, 2),
            "transform": {"scale": round(float(s_of), 7)},
        },
        "samples": samples,
    }
    json.dump(lap_json, open(os.path.join(OUT, 'lap_sample.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

    # =========================================================================
    # 9. grandstands.json（5 座永久固定看台：Main / North / West / Marina / South）
    # =========================================================================
    PE, PC = '参数估算', '照片校正'
    SEAT_W = 0.5
    S_O48 = 'Oversteer48 2026-10 座位平面与实拍指南 https://oversteer48.com/'
    S_GPD = 'GPDestinations 2026 看台分区评测 https://gpdestinations.com/tickets-abu-dhabi-f1-grand-prix/'
    S_OSM = 'OpenStreetMap building=grandstand way/{}（© OpenStreetMap contributors, ODbL）'
    S_DEM = 'Copernicus GLO-30 处理后本地地形（terrain.png）采样'
    S_FIA = 'FIA Standard 3502-2018 防碎片围网最低 3.5 m（1.0 m 护墙 + 2.5 m 围网，孔隙率 0.7）'

    def row_letters(n, skip=('I', 'O')):
        out = []; ch_code = ord('A')
        while len(out) < n:
            c = chr(ch_code); ch_code += 1
            if c not in skip: out.append(c)
        return out

    def src(field, s, c):
        return {'field': field, 'source': s, 'confidence': c}

    def make_sec(sid, p_from, p_to, face_vec, rows, row_labs, z0, setback, depth, rise, tier, srcs, occ=0.88):
        p_from = np.asarray(p_from, float); p_to = np.asarray(p_to, float)
        L = float(np.linalg.norm(p_to - p_from))
        t = unit(p_to - p_from)
        seats = max(12, int(round((L * occ) / SEAT_W)))
        w = seats * SEAT_W
        mid = (p_from + p_to) / 2.0
        fa, fb = mid - t * (w / 2.0), mid + t * (w / 2.0)
        return {
            'id': sid,
            'front_edge': {'from': r2(fa), 'to': r2(fb)},
            'rows': rows,
            'row_labels': row_labs,
            'seats_per_row': seats,
            'seat_width_m': SEAT_W,
            'first_row_z_m': round(float(z0), 3),
            'first_row_setback_m': round(float(setback), 3),
            'row_depth_m': depth,
            'row_rise_m': rise,
            'aisles_after_seat': [seats // 2] if seats >= 46 else [],
            'seat_numbering': '从赛道看向看台自左向右（面向赛道时 1 号座在右侧）',
            'facing_azimuth_deg': round(az_of(face_vec), 1),
            'tier': tier,
            'sources': srcs,
        }

    def finalize_stand(st):
        gzs = []
        for s in st['sections']:
            f, t = s['front_edge']['from'], s['front_edge']['to']
            gz = terrain_z((f[0] + t[0]) / 2, (f[1] + t[1]) / 2)
            s['ground_z_m'] = round(gz, 3)
            gzs.append(gz)
        med = round(float(np.median(gzs)), 3)
        st['base_z_m'] = med
        for s in st['sections']:
            s['first_row_z_m'] = round(s['first_row_z_m'] + (s['ground_z_m'] - med), 3)
        # 切分遮挡物并加地形高度
        sub_ob = []
        for ob in st.get('obstructions', []):
            pts = np.asarray(ob['polyline'], float); rz = float(ob['base_z_m'])
            for i in range(len(pts) - 1):
                a, b = pts[i], pts[i + 1]; L = float(np.linalg.norm(b - a))
                ns = max(1, int(math.ceil(L / 24.0)))
                for k in range(ns):
                    p0 = a + (b - a) * (k / ns); p1 = a + (b - a) * ((k + 1) / ns)
                    gz = terrain_z((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2)
                    item = dict(ob); item['polyline'] = [r2(p0), r2(p1)]; item['base_z_m'] = round(rz + gz, 3)
                    sub_ob.append(item)
        st['obstructions'] = sub_ob
        for sc in st.get('screens', []):
            gx, gy, rcz = sc['center']
            sc['center'] = [gx, gy, round(rcz + terrain_z(gx, gy), 3)]
        return st

    def fence_along(p_from, p_to, face_vec, dist_m, ext_m=4.0, note_prefix=''):
        t = unit(p_to - p_from); fv = unit(face_vec)
        a = np.asarray(p_from) - t * ext_m + fv * dist_m
        b = np.asarray(p_to) + t * ext_m + fv * dist_m
        return [
            {'type': 'wall', 'polyline': [r2(a), r2(b)], 'base_z_m': 0.0, 'height_m': 1.0, 'porosity': 0.0, 'confidence': PE, 'yearly': False, 'note': note_prefix + '护墙（估算）'},
            {'type': 'fence', 'polyline': [r2(a), r2(b)], 'base_z_m': 1.0, 'height_m': 2.5, 'porosity': 0.7, 'confidence': PE, 'yearly': False, 'note': note_prefix + '防碎片网（' + S_FIA + '）'},
        ]

    # ---- 9.1 主看台 Main Grandstand (way/188731381) ----
    P_main = way_pts(188731381)[:-1]
    A_m, B_m = P_main[5], P_main[4]  # 西端(-148.99,-3.31)=M-01 终点线侧 -> 东端(197.93,46.60)=M-09 T1侧
    t_m = unit(B_m - A_m)
    face_m = np.array([t_m[1], -t_m[0]])  # 指向南偏东（赛道侧）
    srcs_main = [
        src('id/rows', S_O48 + 'main-grandstand-abu-dhabi-yas-marina/：L1 为 M-01..M-09（8 排 A–H），L2 为 M-10..M-16（4 排 A–D），L3 为 M-17..M-23（4 排 A–D）', PC),
        src('first_row_z_m/row_rise_m', '看台高度与坡度无公开图纸，按三层包厢看台常规标高估算（L1 3.2 m、L2 9.8 m、L3 14.8 m，待核实）', PE),
        src('seats_per_row', '按 OSM 前沿长度扣除楼梯间隙 ÷ 0.5 m 估算（M-03 约 68 座与指南一致）', PE),
    ]
    secs_main = []
    ch1 = resample_chords([A_m, B_m], 9)
    for k in range(9):
        secs_main.append(make_sec(f'M-0{k+1}', ch1[k], ch1[k+1], face_m, 8, row_letters(8), 3.2, 1.2, 0.85, 0.45, '一层看台', srcs_main, occ=0.88))
    ch2 = resample_chords([A_m, B_m], 7)
    for k in range(7):
        secs_main.append(make_sec(f'M-{10+k}', ch2[k], ch2[k+1], face_m, 4, row_letters(4), 9.8, 9.5, 0.90, 0.48, '二层看台（Yas Suite）', srcs_main, occ=0.82))
    for k in range(7):
        secs_main.append(make_sec(f'M-{17+k}', ch2[k], ch2[k+1], face_m, 4, row_letters(4), 14.8, 15.0, 0.90, 0.48, '三层看台（Premium/T1 Suite）', srcs_main, occ=0.82))
    # 对面维修区墙与 3 块大屏（正对 M-03、M-06、M-08）
    obst_main = fence_along(A_m, B_m, face_m, 3.0, note_prefix='主直道观众侧')
    obst_main += fence_along(A_m + t_m * 10, B_m - t_m * 10, face_m, 28.5, note_prefix='维修区墙')
    # 3 块 24×13.5m 一体式巨幕底缘无缝齐平立于对面主维修区大楼屋顶（底缘 = 14.5m 屋面，无立柱）
    scr_main = [
        {'center': [-85.0, -40.5, 21.25], 'width_m': 24.0, 'height_m': 13.5,
         'facing_azimuth_deg': round(az_of(-face_m), 1), 'yearly': True, 'confidence': PC,
         'source': S_O48 + 'main-grandstand-abu-dhabi-yas-marina/：安装于对面维修区大楼屋顶女儿墙上方'},
        {'center': [5.0, -27.5, 21.25], 'width_m': 24.0, 'height_m': 13.5,
         'facing_azimuth_deg': round(az_of(-face_m), 1), 'yearly': True, 'confidence': PC,
         'source': S_O48 + 'main-grandstand-abu-dhabi-yas-marina/'},
        {'center': [95.0, -15.0, 21.25], 'width_m': 24.0, 'height_m': 13.5,
         'facing_azimuth_deg': round(az_of(-face_m), 1), 'yearly': True, 'confidence': PC,
         'source': S_O48 + 'main-grandstand-abu-dhabi-yas-marina/'},
    ]
    roof_main = [A_m + face_m * 5.0, B_m + face_m * 5.0, B_m - face_m * 25.0, A_m - face_m * 25.0]
    gs_main = finalize_stand({
        'id': 'YMC-MAIN', 'name': '主看台（Main）', 'name_en': 'Main Grandstand', 'status': PC,
        'footprint': poly_r(P_main), 'front_edge': {'from': r2(A_m), 'to': r2(B_m)},
        'facing_azimuth_deg': round(az_of(face_m), 1), 'base_z_m': 0,
        'roof': {'exists': True, 'height_m': 28.0, 'covers_rows_from_back': 16, 'footprint': poly_r(roof_main)},
        'sections': secs_main, 'obstructions': obst_main, 'screens': scr_main,
        'sources': [src('footprint', S_OSM.format(188731381), PC), src('sections', S_O48 + '；' + S_GPD, PC),
                    src('roof.height_m', '高悬挑膜结构顶棚，高度按三层看台之上约 28 m 估算（待核实）', PE),
                    src('base_z_m', S_DEM, PE)],
    })

    # ---- 9.2 北看台 North Grandstand (way/168411369, OSM height=27m) ----
    P_north = way_pts(168411369)[:-1]
    # 内沿曲线：v29（T5 出弯侧 = N-00）-> v75（T5 入弯侧 = N-13）
    inner_n = P_north[29:76]
    srcs_north = [
        src('id/rows', S_GPD + ' & ' + S_O48 + 'north-grandstand-abu-dhabi-yas-marina/：L1 为 N-00..N-13（8 排 A–H），L2 为 N-14..N-23（4 排 A–D），L3 为 N-24..N-33（4 排 A–D）', PC),
        src('roof.height_m', S_OSM.format(168411369) + ' 标签 building:levels=4, height=27（27 m）', PC),
        src('first_row_z_m/row_rise_m', 'GPDestinations 指出首排标高较高可越过大部分围网，取 L1 3.4 m、L2 9.6 m、L3 14.4 m（参数估算）', PE),
    ]
    secs_north = []
    ch_n1 = resample_chords(inner_n, 14)
    for k in range(14):
        a, b = ch_n1[k], ch_n1[k + 1]
        seg_t = unit(b - a)
        # 从左(N-00, 西翼)沿碗形内沿顺时针走到右(N-13, 东翼)，赛道位于右手侧（南/弯心侧）
        fv = np.array([seg_t[1], -seg_t[0]])
        secs_north.append(make_sec(f'N-{k:02d}', a, b, fv, 8, row_letters(8), 3.4, 1.0, 0.85, 0.45, '一层看台', srcs_north, occ=0.86))
    ch_n2 = resample_chords(inner_n, 10)
    for k in range(10):
        a, b = ch_n2[k], ch_n2[k + 1]; seg_t = unit(b - a); fv = np.array([seg_t[1], -seg_t[0]])
        secs_north.append(make_sec(f'N-{14+k}', a, b, fv, 4, row_letters(4), 9.6, 9.2, 0.90, 0.48, '二层看台（Yas Suite）', srcs_north, occ=0.82))
    for k in range(10):
        a, b = ch_n2[k], ch_n2[k + 1]; seg_t = unit(b - a); fv = np.array([seg_t[1], -seg_t[0]])
        secs_north.append(make_sec(f'N-{24+k}', a, b, fv, 4, row_letters(4), 14.4, 14.2, 0.90, 0.48, '三层看台（Premium Suite）', srcs_north, occ=0.82))
    # 北看台前方围网（沿内沿向赛道侧偏移 3.5 m）
    fl_n = offset_polyline(ch_n1, -3.5)
    obst_north = [
        {'type': 'wall', 'polyline': poly_r(fl_n), 'base_z_m': 0.0, 'height_m': 1.0, 'porosity': 0.0, 'confidence': PE, 'yearly': False, 'note': 'T5 外侧护墙'},
        {'type': 'fence', 'polyline': poly_r(fl_n), 'base_z_m': 1.0, 'height_m': 2.5, 'porosity': 0.7, 'confidence': PE, 'yearly': False, 'note': 'T5 防碎片网（' + S_FIA + '）'},
    ]
    # T5 弯心内侧开阔草坪直接整块落地立起 30×16.8m 一体式巨幕墙（无立柱、完全避开赛道与服务道路）
    scr_north = [
        {'center': [-14.0, 876.0, 8.8], 'width_m': 30.0, 'height_m': 16.8, 'facing_azimuth_deg': 5.0, 'yearly': True, 'confidence': PE,
         'source': S_O48 + 'north-grandstand-abu-dhabi-yas-marina/：T5 内场一体式落地巨幕墙'},
    ]
    gs_north = finalize_stand({
        'id': 'YMC-NORTH', 'name': '北看台（North）', 'name_en': 'North Grandstand', 'status': PC,
        'footprint': poly_r(P_north), 'front_edge': {'from': r2(inner_n[0]), 'to': r2(inner_n[-1])},
        'facing_azimuth_deg': 185.0, 'base_z_m': 0,
        'roof': {'exists': True, 'height_m': 27.0, 'covers_rows_from_back': 16, 'footprint': poly_r(P_north)},
        'sections': secs_north, 'obstructions': obst_north, 'screens': scr_north,
        'sources': [src('footprint/roof', S_OSM.format(168411369) + '（height=27 m）', PC), src('sections', S_GPD, PC), src('base_z_m', S_DEM, PE)],
    })

    # ---- 9.3 西看台 West Grandstand (way/133907352) ----
    P_west = way_pts(133907352)[:-1]
    # L 形两翼：南翼朝东北（v4 -> v0，W-00..W-02），西翼朝东南偏东（v38 -> v37，W-03..W-08），中间留出 T6 缓冲区缺口
    arm_s = np.array([P_west[4], P_west[2], P_west[0]])
    arm_e = np.array([P_west[38], P_west[37]])
    srcs_west = [
        src('id/rows', S_GPD + 'abu-dhabi-grand-prix-west-grandstand-review/：L1 为 W-00..W-08（8 排 A–H；W-00..02 朝北，W-03..08 朝东，W-02 与 W-03 间为 T6 缓冲区通道），L2 为 W-09..W-15（4 排 A–D），L3 为 W-16..W-22（4 排 A–D）', PC),
        src('first_row_z_m/row_rise_m', '三层永久看台，L2/L3 跨越 T6 缓冲区上方；标高按 L1 3.2 m、L2 10.0 m、L3 14.8 m 估算（待核实）', PE),
    ]
    secs_west = []
    ch_ws = resample_chords(arm_s, 3)
    for k in range(3):
        a, b = ch_ws[k], ch_ws[k + 1]; seg_t = unit(b - a); fv = np.array([seg_t[1], -seg_t[0]])
        secs_west.append(make_sec(f'W-0{k}', a, b, fv, 8, row_letters(8), 3.2, 1.0, 0.85, 0.45, '一层南翼（朝向长直道）', srcs_west, occ=0.86))
    ch_we = resample_chords(arm_e, 6)
    for k in range(6):
        a, b = ch_we[k], ch_we[k + 1]; seg_t = unit(b - a); fv = np.array([seg_t[1], -seg_t[0]])
        secs_west.append(make_sec(f'W-0{3+k}', a, b, fv, 8, row_letters(8), 3.2, 1.0, 0.85, 0.45, '一层东向翼（T6 重刹区）', srcs_west, occ=0.88))
    # L2 (W-09..W-15: 2 区在南翼 + 5 区在东翼) & L3 (W-16..W-22)
    ch_ws2 = resample_chords(arm_s, 2); ch_we2 = resample_chords(arm_e, 5)
    for lvl, base_id, z0, sb, tier_nm in ((2, 9, 10.0, 9.0, '二层看台（Yas Suite）'), (3, 16, 14.8, 14.0, '三层看台（Premium Suite）')):
        for k in range(2):
            a, b = ch_ws2[k], ch_ws2[k + 1]; seg_t = unit(b - a); fv = np.array([seg_t[1], -seg_t[0]])
            secs_west.append(make_sec(f'W-{base_id+k:02d}', a, b, fv, 4, row_letters(4), z0, sb, 0.90, 0.48, tier_nm, srcs_west, occ=0.82))
        for k in range(5):
            a, b = ch_we2[k], ch_we2[k + 1]; seg_t = unit(b - a); fv = np.array([seg_t[1], -seg_t[0]])
            secs_west.append(make_sec(f'W-{base_id+2+k:02d}', a, b, fv, 4, row_letters(4), z0, sb, 0.90, 0.48, tier_nm, srcs_west, occ=0.82))
    fv_ws = np.array([unit(arm_s[-1] - arm_s[0])[1], -unit(arm_s[-1] - arm_s[0])[0]])
    fv_we = np.array([unit(arm_e[-1] - arm_e[0])[1], -unit(arm_e[-1] - arm_e[0])[0]])
    obst_west = fence_along(arm_s[0], arm_s[-1], fv_ws, 3.0, ext_m=2.0, note_prefix='西看台南翼') + fence_along(arm_e[0], arm_e[-1], fv_we, 3.5, ext_m=2.0, note_prefix='西看台东翼')
    # 西看台正对内场开阔区直接整块落地立起两座 38×21m 一体式巨幕墙（无立柱、彻底避开道路与赛道）
    scr_west = [
        {'center': [-182.0, -192.0, 10.9], 'width_m': 38.0, 'height_m': 21.0, 'facing_azimuth_deg': 282.0, 'yearly': True, 'confidence': PE,
         'source': S_GPD + 'abu-dhabi-grand-prix-west-grandstand-review/：内场一体式落地巨幕墙'},
        {'center': [-167.0, -77.0, 10.9], 'width_m': 38.0, 'height_m': 21.0, 'facing_azimuth_deg': 248.0, 'yearly': True, 'confidence': PE,
         'source': S_GPD + 'abu-dhabi-grand-prix-west-grandstand-review/：内场一体式落地巨幕墙'},
    ]
    gs_west = finalize_stand({
        'id': 'YMC-WEST', 'name': '西看台（West）', 'name_en': 'West Grandstand', 'status': PC,
        'footprint': poly_r(P_west), 'front_edge': {'from': r2(arm_s[0]), 'to': r2(arm_e[-1])},
        'facing_azimuth_deg': round(az_of(fv_we), 1), 'base_z_m': 0,
        'roof': {'exists': True, 'height_m': 26.0, 'covers_rows_from_back': 16, 'footprint': poly_r(P_west)},
        'sections': secs_west, 'obstructions': obst_west, 'screens': scr_west,
        'sources': [src('footprint', S_OSM.format(133907352), PC), src('sections', S_GPD, PC),
                    src('roof.height_m', '高悬挑顶棚约 26 m（参数估算）', PE), src('base_z_m', S_DEM, PE)],
    })

    # ---- 9.4 码头看台 Marina Grandstand (way/133907079) ----
    P_mar = way_pts(133907079)[:-1]
    A_mr, B_mr = P_mar[20], P_mar[19]  # 东南端(-8.72,-602.58)=MR-01 -> 西北端(-209.04,-441.12)=MR-07
    t_mr = unit(B_mr - A_mr)
    face_mr = np.array([t_mr[1], -t_mr[0]])  # 指向东北（游艇码头与 T10–T13 侧）
    srcs_mar = [
        src('id/rows', S_O48 + 'marina-grandstand-abu-dhabi/：公众座席位于三层（底层为 F2/F4 支援赛事维修库，二层为包厢），共 7 区 MR-01..MR-07，每区 15 排（A–Q，无 I、O）', PC),
        src('first_row_z_m', '座席始于三层（支援维修库与二层包厢之上），首排标高取 9.2 m（参数估算，待核实）', PE),
    ]
    ch_mr = resample_chords([A_mr, B_mr], 7)
    secs_mar = [make_sec(f'MR-0{k+1}', ch_mr[k], ch_mr[k + 1], face_mr, 15, row_letters(15), 9.2, 1.5, 0.85, 0.45, '三层公众看台', srcs_mar, occ=0.88) for k in range(7)]
    obst_mar = fence_along(A_mr, B_mr, face_mr, 4.0, note_prefix='码头直道外侧')
    # 码头直道对侧开阔区直接整块落地立起 30×16.8m 一体式巨幕墙（无立柱、避开道路与水面）
    scr_mar = [
        {'center': [-82.0, -462.0, 8.8], 'width_m': 30.0, 'height_m': 16.8,
         'facing_azimuth_deg': 212.0, 'yearly': True, 'confidence': PE,
         'source': S_O48 + 'marina-grandstand-abu-dhabi/：码头岸线一体式落地巨幕墙'},
    ]
    roof_mar = [A_mr + face_mr * 3.0, B_mr + face_mr * 3.0, B_mr - face_mr * 23.0, A_mr - face_mr * 23.0]
    gs_mar = finalize_stand({
        'id': 'YMC-MARINA', 'name': '码头看台（Marina）', 'name_en': 'Marina Grandstand', 'status': PC,
        'footprint': poly_r(P_mar), 'front_edge': {'from': r2(A_mr), 'to': r2(B_mr)},
        'facing_azimuth_deg': round(az_of(face_mr), 1), 'base_z_m': 0,
        'roof': {'exists': True, 'height_m': 25.0, 'covers_rows_from_back': 15, 'footprint': poly_r(roof_mar)},
        'sections': secs_mar, 'obstructions': obst_mar, 'screens': scr_mar,
        'sources': [src('footprint', S_OSM.format(133907079), PC), src('sections', S_O48, PC),
                    src('roof.height_m', '顶棚约 25 m（参数估算）', PE), src('base_z_m', S_DEM, PE)],
    })

    # ---- 9.5 南看台 South Grandstand (way/133907081) ----
    P_sou = way_pts(133907081)[:-1]
    A_so, B_so = P_sou[11], P_sou[12]  # 东南端(382.09,-807.28)=S-01/05 -> 西北端(183.17,-719.00)=S-04/08
    t_so = unit(B_so - A_so)
    face_so = np.array([t_so[1], -t_so[0]])  # 指向北偏东（T9 Marsa 弯与游艇码头侧）
    srcs_sou = [
        src('id/rows', S_O48 + 'south-grandstand-abu-dhabi-yas-marina/：共 8 区，下层（Level 2）为 S-01..S-04（13 排 A–N，无 I），上层（Level 4，悬挑覆盖下层后几排）为 S-05..S-08（9 排 A–J，无 I）', PC),
        src('first_row_z_m/setback', '下层首排取 3.5 m；上层悬挑于下层第 10 排上方，首排取 12.2 m、退距 9.0 m（参数估算）', PE),
    ]
    ch_so = resample_chords([A_so, B_so], 4)
    secs_sou = []
    for k in range(4):
        secs_sou.append(make_sec(f'S-0{k+1}', ch_so[k], ch_so[k + 1], face_so, 13, row_letters(13), 3.5, 1.2, 0.85, 0.45, '下层看台（Level 2）', srcs_sou, occ=0.88))
    for k in range(4):
        secs_sou.append(make_sec(f'S-0{5+k}', ch_so[k], ch_so[k + 1], face_so, 9, row_letters(9), 12.2, 9.0, 0.85, 0.48, '上层看台（Level 4）', srcs_sou, occ=0.88))
    obst_sou = fence_along(A_so, B_so, face_so, 4.0, note_prefix='南看台 T9 外侧')
    # 南看台正对 T9 内侧开阔区直接整块落地立起 34×19m 一体式巨幕墙（无立柱、完全避开道路）
    scr_sou = [
        {'center': [322.0, -675.0, 9.9], 'width_m': 34.0, 'height_m': 19.0,
         'facing_azimuth_deg': 204.0, 'yearly': True, 'confidence': PE,
         'source': S_O48 + 'south-grandstand-abu-dhabi-yas-marina/：T9 对侧一体式落地巨幕墙'},
    ]
    roof_sou = [A_so + face_so * 3.0, B_so + face_so * 3.0, B_so - face_so * 22.0, A_so - face_so * 22.0]
    gs_sou = finalize_stand({
        'id': 'YMC-SOUTH', 'name': '南看台（South）', 'name_en': 'South Grandstand', 'status': PC,
        'footprint': poly_r(P_sou), 'front_edge': {'from': r2(A_so), 'to': r2(B_so)},
        'facing_azimuth_deg': round(az_of(face_so), 1), 'base_z_m': 0,
        'roof': {'exists': True, 'height_m': 26.0, 'covers_rows_from_back': 22, 'footprint': poly_r(roof_sou)},
        'sections': secs_sou, 'obstructions': obst_sou, 'screens': scr_sou,
        'sources': [src('footprint', S_OSM.format(133907081), PC), src('sections', S_O48, PC),
                    src('roof.height_m', '顶棚约 26 m（参数估算）', PE), src('base_z_m', S_DEM, PE)],
    })

    grandstands = {
        "version": "0.1",
        "generated_by": "tools/build_ymc.py",
        "attribution": "看台轮廓 © OpenStreetMap contributors（ODbL）；分区与排号依据 Oversteer48 / GPDestinations 公开指南；底面高程采样自 Copernicus GLO-30 处理后地形",
        "grandstands": [gs_main, gs_north, gs_west, gs_mar, gs_sou],
    }
    json.dump(grandstands, open(os.path.join(OUT, 'grandstands.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

    # 10. validation_photos.json（公开实拍照片与分区实拍视频外链）
    photos = {
        "version": "0.1",
        "note": "仅记录公开实拍网页或视频链接，不存储图片。版权归原作者。",
        "collected_at": "2026-11-22",
        "photos": [
            {"id": "YVP01", "grandstand_id": "YMC-MAIN", "section": "M-03", "row": null_or(None), "year": 2024,
             "page_url": "https://www.youtube.com/watch?v=AP7Orl7oUgo", "visible_refs": "发车格前排、维修区车库、对面大屏与起终点直道"},
            {"id": "YVP02", "grandstand_id": "YMC-MAIN", "section": None, "row": None, "year": 2025,
             "page_url": "https://oversteer48.com/main-grandstand-abu-dhabi-yas-marina/", "visible_refs": "M-01 至 M-09 各区实拍视角与座位图对照"},
            {"id": "YVP03", "grandstand_id": "YMC-NORTH", "section": "N-04", "row": None, "year": 2025,
             "page_url": "https://youtu.be/zodEb_MW3Dc", "visible_refs": "T5 发夹弯弯心与出弯加速段"},
            {"id": "YVP04", "grandstand_id": "YMC-NORTH", "section": "N-07", "row": None, "year": 2025,
             "page_url": "https://youtu.be/Gsg7MKYYZ20", "visible_refs": "正对 T5 发夹弯入弯、弯心与出弯全景"},
            {"id": "YVP05", "grandstand_id": "YMC-NORTH", "section": "N-10", "row": None, "year": 2025,
             "page_url": "https://youtu.be/LrZxFTD1KnA", "visible_refs": "T5 重刹入弯区与内场双大屏"},
            {"id": "YVP06", "grandstand_id": "YMC-WEST", "section": "W-02", "row": None, "year": 2025,
             "page_url": "https://youtu.be/ifwjyBglOXA", "visible_refs": "1.2 km 长直道正面驶来、T6/T7 减速弯与远端 T16"},
            {"id": "YVP07", "grandstand_id": "YMC-WEST", "section": "W-06", "row": None, "year": 2025,
             "page_url": "https://youtu.be/AYFu2MsgZYo", "visible_refs": "T6 刹车区，并直望 T16 出弯与整条起终点直道"},
            {"id": "YVP08", "grandstand_id": "YMC-WEST", "section": "W-07", "row": None, "year": 2025,
             "page_url": "https://youtu.be/0wxFoJlcXa0", "visible_refs": "T6 外侧及正对起跑直道纵深视野"},
            {"id": "YVP09", "grandstand_id": "YMC-MARINA", "section": "MR-04", "row": None, "year": 2025,
             "page_url": "https://youtu.be/ygdg9PR81XQ", "visible_refs": "T8–T9 直道、对面游艇码头、T10–T13 连续弯与跨赛道酒店"},
            {"id": "YVP10", "grandstand_id": "YMC-SOUTH", "section": "S-06", "row": None, "year": 2024,
             "page_url": "https://gpdestinations.com/tickets-abu-dhabi-f1-grand-prix/", "visible_refs": "T9 Marsa 高速弯、亚斯游艇码头与跨赛道 W 酒店全景"},
            {"id": "YVP11", "grandstand_id": "YMC-SOUTH", "section": None, "row": None, "year": 2025,
             "page_url": "https://youtu.be/tdCnw5e4dHI", "visible_refs": "南看台俯瞰 T9 入弯与码头区实拍视频"},
        ],
    }
    json.dump(photos, open(os.path.join(OUT, 'validation_photos.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

    # 11. 写入多场馆目录 public/data/venues.json
    venues = {
        "version": "0.1",
        "default_venue": "sic",
        "venues": [
            {
                "id": "sic",
                "name": "上海国际赛车场",
                "short_name": "上海国际赛车场",
                "location": "中国 · 上海",
                "data_dir": "./data/",
                "event_badge": "上海",
                "event_info": "5.45 km · 16 弯 · 4 座看台",
                "modeled_osm_ids": ["way/107371135", "way/156341844", "way/156341848", "way/156341851", "way/1372223261", "way/1372223262"],
            },
            {
                "id": "ymc",
                "name": "阿布扎比亚斯码头赛道",
                "short_name": "亚斯码头赛道",
                "location": "阿联酋 · 阿布扎比",
                "data_dir": "./data/ymc/",
                "event_badge": "12月4–6日",
                "event_info": "5.28 km · 16 弯 · 5 座看台",
                "modeled_osm_ids": ["way/188731381", "way/168411369", "way/133907352", "way/133907079", "way/133907081"],
            },
        ],
    }
    json.dump(venues, open(os.path.join(ROOT, 'public', 'data', 'venues.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)

    print(f"Built YMC track: {n_cl} pts, len={Ltot:.1f} m ({direction}), OpenF1 RMSE={rmse:.2f} m, buildings={len(buildings)}, water={len(water)}")
    for g in grandstands['grandstands']:
        ns = sum(s['rows'] * s['seats_per_row'] for s in g['sections'])
        print(f"  {g['id']:11s} {g['name']:18s}: {len(g['sections']):2d} sections, {ns:5d} seats, base_z={g['base_z_m']} m")

def null_or(v): return v

if __name__ == '__main__':
    main()
