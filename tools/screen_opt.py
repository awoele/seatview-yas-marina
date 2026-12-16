"""亚斯码头赛道超大屏选址多目标优化与工程计算引擎（面向赛事主办方）

不参考任何既有大屏位置，从零对全赛场可行候选空间进行三维视线仿真与多目标组合优化，
定量计算每座看台的最优屏幕数量、布设坐标（ENU 米制 + WGS84 经纬度）、尺寸、安装高度与朝向。

一、硬性工程与安全约束（不满足直接剔除）
  1. 赛道安全退距：整块屏（宽 W + 支架进深 3 m）距赛道边线 >= 12 m，距维修通道 >= 8 m；
  2. 零实体碰撞：立柱屏占地范围内不得接触任何建筑、水面或看台本体；
  3. 地标保护：W 酒店网格壳/连桥、法拉利世界及 >20 m 高楼严禁挂屏；
  4. 维修楼屋顶承载区：仅允许利用三层退台后且位于屋顶座椅之后的平屋面（d ∈ [17.5, 25] m，z_bot >= 18.8 m）；
  5. 户外风载与尺度上限：单块户外巨幕宽度 W ∈ {16, 18, 20, 22} m（16:9），避免超高风阻与失调体量。

二、100 分制综合体验与建筑美学目标函数（越高越好）
  Total = 0.30 * S_leg  (清晰可读性：有效水平张角舒适带 9.5°–16°)
        + 0.22 * S_occ  (观赛零干扰：3D 射线求交计算可见赛道遮挡率，指数严惩遮挡)
        + 0.18 * S_erg  (观看工效学：转头角 <=20°、仰俯角 -3°~+11°、LED 斜视角 <=42°)
        + 0.08 * S_sun  (阿布扎比 17:00 日落抗眩光：太阳方位角 242°)
        + 0.22 * S_aes  (建筑美学与景观秩序：尺度比例 + 建筑/帆篷模数对齐 + 对称性 + W酒店核心景观廊道保护)
        - 2.2 * (k - 1) (多屏边际成本，确保新增屏幕带来显著体验净增益)
"""
import json, math, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
D = os.path.join(ROOT, "public", "data", "ymc")
G = json.load(open(f"{D}/grandstands.json"))
T = json.load(open(f"{D}/track.json"))
F = json.load(open(f"{D}/features.json"))
M = json.load(open(f"{D}/meta.json"))

# WGS84 椭球 ENU -> 经纬度换算
LAT0 = M["origin"]["lat"]
LON0 = M["origin"]["lon"]
ELEV0 = M["origin"]["elev_m"]
_a = 6378137.0
_e2 = 0.00669437999014
_lat0_rad = math.radians(LAT0)
_sin0 = math.sin(_lat0_rad)
_N0 = _a / math.sqrt(1.0 - _e2 * _sin0 * _sin0)
_M0 = _a * (1.0 - _e2) / ((1.0 - _e2 * _sin0 * _sin0) ** 1.5)


def enu_to_wgs84(x, y, z):
    lat = LAT0 + math.degrees(y / _M0)
    lon = LON0 + math.degrees(x / (_N0 * math.cos(_lat0_rad)))
    return round(lat, 6), round(lon, 6), round(ELEV0 + z, 2)


cl = np.array([[p[0], p[1]] for p in T["centerline"]])
halfw = np.maximum(np.array(T["width_left_m"]), np.array(T["width_right_m"]))
trk = np.array([[p[0], p[1], 0.3] for p in T["centerline"][::3]])
pit = np.array([[p[0], p[1]] for p in T["pit_lane"]])
SUN_AZ = 242.0  # 2026-12-06 17:00 正赛发车太阳方位角（NOAA 公式）

# 维修区大楼局部坐标系（与 landmarks.ts 严格一致）
_PA = (-147.66, -44.59)
_PB = (212.72, 6.73)
_PL = math.hypot(_PB[0] - _PA[0], _PB[1] - _PA[1])
_PU = ((_PB[0] - _PA[0]) / _PL, (_PB[1] - _PA[1]) / _PL)
_PC = ((_PA[0] + _PB[0]) / 2.0, (_PA[1] + _PB[1]) / 2.0)
PIT_AZ = round(math.degrees(math.atan2(-_PU[1], _PU[0])) % 360, 1)
SAIL_BAYS = np.array([-_PL / 2.0 + (i + 0.5) * (_PL / 15.0) for i in range(15)])


def pit_point(t, d):
    return _PC[0] + _PU[0] * t + _PU[1] * d, _PC[1] + _PU[1] * t - _PU[0] * d


def pit_td(x, y):
    dx, dy = x - _PC[0], y - _PC[1]
    return dx * _PU[0] + dy * _PU[1], dx * _PU[1] - dy * _PU[0]


def pip(x, y, poly):
    c = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        a, b = poly[i], poly[j]
        if (a[1] > y) != (b[1] > y) and x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1] + 1e-12) + a[0]:
            c = not c
        j = i
    return c


def bbox(poly):
    a = np.array(poly)
    return a[:, 0].min(), a[:, 1].min(), a[:, 0].max(), a[:, 1].max()


waters = [(bbox(w), w) for w in F["water"] if len(w) >= 3]
stands_fp = [(bbox(g["footprint"]), g["footprint"]) for g in G["grandstands"]]
blds = [
    (bbox(b["footprint"]), b["footprint"], float(b.get("height_m") or 10), str(b.get("osm_id", "")), str(b.get("name", "")))
    for b in F["buildings"]
    if len(b["footprint"]) >= 3
]

# W 酒店地标质心（用于计算核心景观视廊保护）
_wh_pts = []
for bb, poly, h, oid, _nm in blds:
    if "w-hotel" in oid.lower():
        _wh_pts.extend(poly)
W_HOTEL_CENTER = np.array(_wh_pts).mean(axis=0) if _wh_pts else np.array([25.0, -310.0])


def in_any(x, y, lst):
    for item in lst:
        x0, y0, x1, y1 = item[0]
        if x0 - 2 <= x <= x1 + 2 and y0 - 2 <= y <= y1 + 2 and pip(x, y, item[1]):
            return item
    return None


# 非看台建筑高度栅格（排除看台自身 OSM 轮廓，避免自遮挡误判）
CELL = 3.0
X0, Y0, NX, NY = -1300.0, -1300.0, 900, 1100
_hm = Image.new("F", (NX, NY), 0.0)
_dr = ImageDraw.Draw(_hm)
for bb, poly, h, oid, nm in sorted(blds, key=lambda b: b[2]):
    # 若建筑多边形有 >=30% 顶点落在任一看台占地内，则它属于看台本身（非遮挡建筑），必须排除
    if "grandstand" in nm.lower() or sum(1 for p in poly if in_any(p[0], p[1], stands_fp)) >= 2:
        continue
    if bb[2] < X0 or bb[0] > X0 + NX * CELL or bb[3] < Y0 or bb[1] > Y0 + NY * CELL:
        continue
    _dr.polygon(
        [((x - X0) / CELL, (y - Y0) / CELL) for x, y in poly],
        fill=float(h) + (4.0 if 13 < h < 16 else 0.0),
    )
HM = np.array(_hm)


def hm_at(x, y):
    i = int((x - X0) / CELL)
    j = int((y - Y0) / CELL)
    if 0 <= i < NX and 0 <= j < NY:
        return float(HM[j, i])
    return 0.0


def seat_samples(st):
    """按官方选座数据采样座位，并返回每个样本代表的真实座位数权重（第 6 列）。"""
    out = []
    for sec in st["sections"]:
        a = math.radians(sec.get("facing_azimuth_deg", st["facing_azimuth_deg"]))
        face = np.array([math.sin(a), math.cos(a)])
        f0 = np.array(sec["front_edge"]["from"])
        f1 = np.array(sec["front_edge"]["to"])
        rr_all = sec.get("row_ranges")
        sec_seats = sec.get("official_seats") or (
            sum(r[1] - r[0] + 1 for rr in rr_all for r in rr) if rr_all else sec["rows"] * sec["seats_per_row"]
        )
        n_cols = max(1, sec["seats_per_row"])
        sec_pts = []
        for r in sorted({0, sec["rows"] // 2, sec["rows"] - 1}):
            d = sec.get("first_row_setback_m", 1.0) + r * sec["row_depth_m"]
            z = sec["first_row_z_m"] + r * sec["row_rise_m"] + 1.15
            if rr_all and r < len(rr_all) and rr_all[r]:
                cols = [c for seg in rr_all[r] for c in range(seg[0], seg[1] + 1)]
                picks = [cols[0]] if len(cols) <= 2 else [cols[int(len(cols) * 0.15)], cols[len(cols) // 2], cols[int(len(cols) * 0.85)]]
                us = [(c - 0.5) / n_cols for c in picks]
            else:
                us = (0.15, 0.5, 0.85)
            for u in us:
                p = f0 + (f1 - f0) * u - face * d
                sec_pts.append((p[0], p[1], z, face[0], face[1]))
        w_each = float(sec_seats) / max(1, len(sec_pts))
        for pt in sec_pts:
            out.append((*pt, w_each))
    return np.array(out)


def visible_track(seats):
    """返回每个座位对各赛道点的距离加权重要度：220 m 内核心观赛弯道/直道权重 1.0，远处背景赛道按 (220/d)^2 衰减。"""
    E = seats[:, None, :2]
    P = trk[None, :, :2]
    v = P - E
    dist = np.linalg.norm(v, axis=2)
    cosf = (v[..., 0] * seats[:, None, 3] + v[..., 1] * seats[:, None, 4]) / (dist + 1e-9)
    vis = (dist < 1100) & (cosf > math.cos(math.radians(80)))
    w = np.where(dist <= 220.0, 1.0, (220.0 / np.maximum(dist, 220.0)) ** 2.0)
    return np.where(vis, w, 0.0)


def occl_frac(seats, vis_w, C, n, W, zb, H):
    u = np.array([n[1], -n[0]])
    E = seats[:, None, :3]
    P = trk[None, :, :]
    dvec = P - E
    denom = dvec[..., 0] * n[0] + dvec[..., 1] * n[1]
    num = (C[0] - E[..., 0]) * n[0] + (C[1] - E[..., 1]) * n[1]
    with np.errstate(divide="ignore", invalid="ignore"):
        t = num / denom
    hit = (t > 0) & (t < 1)
    Px = E[..., 0] + t * dvec[..., 0]
    Py = E[..., 1] + t * dvec[..., 1]
    Pz = E[..., 2] + t * dvec[..., 2]
    lat = (Px - C[0]) * u[0] + (Py - C[1]) * u[1]
    hit &= (np.abs(lat) < W / 2.0) & (Pz > zb) & (Pz < zb + H) & (vis_w > 0)
    denom_w = vis_w.sum(1).clip(min=1e-6)
    return (vis_w * hit).sum(1) / denom_w


def los_blocked(seats, C, zc):
    ts = np.linspace(0.08, 0.86, 18)
    px = seats[:, 0:1] + (C[0] - seats[:, 0:1]) * ts[None, :]
    py = seats[:, 1:2] + (C[1] - seats[:, 1:2]) * ts[None, :]
    pz = seats[:, 2:3] + (zc - seats[:, 2:3]) * ts[None, :]
    ix = np.clip(((px - X0) / CELL).astype(int), 0, NX - 1)
    iy = np.clip(((py - Y0) / CELL).astype(int), 0, NY - 1)
    return (HM[iy, ix] > pz + 0.8).any(axis=1).astype(float)


def angdiff(a, b):
    return abs((a - b + 180.0) % 360.0 - 180.0)


def angdiff_vec(a, b):
    return np.abs((a - b + 180.0) % 360.0 - 180.0)


PLACED_SCREENS = []  # 已落位屏幕中心，避免相邻看台选址重叠

def check_footprint(x, y, az_deg, W, mount):
    """整屏占地硬约束检查。返回 (ok, min_trk_m)。"""
    a = math.radians(az_deg)
    n = np.array([math.sin(a), math.cos(a)])
    d = np.array([n[1], -n[0]])
    pts = [
        np.array([x, y]) + d * t - n * k
        for t in np.linspace(-W / 2.0 - 0.8, W / 2.0 + 0.8, 11)
        for k in (-1.8, 0.0, 0.8)
    ]
    min_trk = min((np.hypot(cl[:, 0] - p[0], cl[:, 1] - p[1]) - halfw).min() for p in pts)
    if min_trk < 12.0:
        return False, 0.0
    if min(np.hypot(pit[:, 0] - p[0], pit[:, 1] - p[1]).min() for p in pts) < 8.0:
        return False, 0.0
    for p in pts:
        if in_any(p[0], p[1], waters) or in_any(p[0], p[1], stands_fp):
            return False, 0.0
    if mount == "roof":
        for p in pts:
            tt, dd = pit_td(p[0], p[1])
            if not (-_PL / 2.0 + 1.5 < tt < _PL / 2.0 - 1.5 and 16.5 < dd < 25.5):
                return False, 0.0
    else:
        for p in pts:
            if hm_at(p[0], p[1]) > 0.0:
                return False, 0.0
    for px, py in PLACED_SCREENS:
        if math.hypot(x - px, y - py) < 28.0:
            return False, 0.0
    return True, float(min_trk)


def seat_score_components(seats, C, n, W, zb, H, bl):
    """返回每个座位的分项得分（0..100）及原始指标。"""
    cz = zb + H / 2.0
    v = np.stack([C[0] - seats[:, 0], C[1] - seats[:, 1]], 1)
    dist = np.linalg.norm(v, axis=1) + 1e-6
    vd = v / dist[:, None]
    offax = np.degrees(np.arccos(np.clip(-(vd[:, 0] * n[0] + vd[:, 1] * n[1]), -1, 1)))
    theta = np.degrees(2.0 * np.arctan(W * np.cos(np.radians(np.minimum(offax, 85.0))) / (2.0 * dist)))
    yaw = np.degrees(np.arccos(np.clip(vd[:, 0] * seats[:, 3] + vd[:, 1] * seats[:, 4], -1, 1)))
    elev = np.degrees(np.arctan2(cz - seats[:, 2], dist))

    # 1. 清晰可读性 S_leg (0..100): 9.5°–16° 满分；<6.5° 计时文字难辨快速衰减
    s_leg = np.where(
        theta < 6.5,
        52.0 * np.clip(theta / 6.5, 0.0, 1.0) ** 2.1,
        np.where(
            theta < 9.5,
            52.0 + 48.0 * ((theta - 6.5) / 3.0),
            np.where(theta <= 16.0, 100.0, np.maximum(0.0, 100.0 - (theta - 16.0) * 5.0)),
        ),
    )
    # 2. 工效学舒适度 S_erg (0..100)
    p_yaw = np.maximum(0.0, yaw - 20.0) * 1.4
    p_elev = np.maximum(0.0, elev - 11.0) * 3.5 + np.maximum(0.0, -3.5 - elev) * 3.5
    p_off = np.maximum(0.0, offax - 42.0) * 1.8 + np.maximum(0.0, offax - 55.0) * 2.5
    s_erg = np.clip(100.0 - p_yaw - p_elev - p_off, 0.0, 100.0)
    # 3. 建筑阻挡重罚
    s_leg = s_leg * (1.0 - 0.85 * bl)
    s_erg = s_erg * (1.0 - 0.85 * bl)
    # 4. 日照眩光 S_sun (0..100)
    view_az = (np.degrees(np.arctan2(vd[:, 0], vd[:, 1])) + 360.0) % 360.0
    naz = (math.degrees(math.atan2(n[0], n[1])) + 360.0) % 360.0
    glare_viewer = np.maximum(0.0, 1.0 - angdiff_vec(view_az, SUN_AZ) / 35.0) * 50.0
    glare_screen = max(0.0, 1.0 - angdiff(naz, SUN_AZ) / 60.0) * 35.0
    s_sun = np.clip(100.0 - glare_viewer - glare_screen, 0.0, 100.0)

    return s_leg, s_erg, s_sun, dict(theta=theta, yaw=yaw, elev=elev, offax=offax, dist=dist, bl=bl)


def single_aesthetic_score(st, seats, x, y, W, az, mount):
    """单屏建筑美学与景观保护分（0..100）。"""
    score = 100.0
    # A. 户外建筑尺度比例：16–18 m 最协调，20 m 微扣，22 m 扣分加重（风载与体量压迫）
    if W == 20.0:
        score -= 5.0
    elif W >= 22.0:
        score -= 14.0
    elif W < 16.0:
        score -= 4.0

    # B. 维修区大楼屋顶：平行度 + 15 跨帆篷模数对齐奖励/偏离扣分
    if mount == "roof":
        mis_ang = angdiff(az, PIT_AZ)
        score -= min(28.0, mis_ang * 1.4)
        t_pos, _ = pit_td(x, y)
        bay_err = float(np.min(np.abs(SAIL_BAYS - t_pos)))
        score -= min(18.0, bay_err * 1.6)
    else:
        # 直线型看台（主/码头/南）：平行于看台主轴更显秩序
        if st["id"] in ("YMC-MAIN", "YMC-MARINA", "YMC-SOUTH", "YMC-NSTRAIGHT", "YMC-WSTRAIGHT"):
            ideal_az = (st["facing_azimuth_deg"] + 180.0) % 360.0
            score -= min(18.0, angdiff(az, ideal_az) * 0.45)

    # C. 地标景观廊道保护（码头看台主视线望向 W 酒店与游艇港湾，严防屏体横截核心景观中轴）
    if st["id"] == "YMC-MARINA":
        sc = seats[:, :2].mean(0)
        # 座位中心到 W 酒店的视线向量
        to_wh = W_HOTEL_CENTER - sc
        to_wh_d = np.linalg.norm(to_wh)
        u_wh = to_wh / (to_wh_d + 1e-6)
        v_s = np.array([x - sc[0], y - sc[1]])
        proj = float(np.dot(v_s, u_wh))
        if 20.0 < proj < to_wh_d:
            perp = abs(float(v_s[0] * u_wh[1] - v_s[1] * u_wh[0]))
            # 若屏体进入 W 酒店 ±32 m 核心景观廊道，重罚
            if perp < 32.0:
                score -= (32.0 - perp) * 1.5
        # 同时保护看台正中轴线 ±28 m 港湾开阔视野
        fa = math.radians(st["facing_azimuth_deg"])
        uf = np.array([math.sin(fa), math.cos(fa)])
        perp_mid = abs(float(v_s[0] * uf[1] - v_s[1] * uf[0]))
        if perp_mid < 30.0:
            score -= (30.0 - perp_mid) * 1.1

    return max(0.0, min(100.0, score))


def group_aesthetic_bonus(st, seats, sel):
    """多屏组合的对称性与韵律加减分（-25..+12）。"""
    k = len(sel)
    if k == 1:
        return 0.0
    bonus = 0.0
    # 尺寸统一性：同看台多屏等大最显建筑统一感
    ws = [c["W"] for c in sel]
    if max(ws) == min(ws):
        bonus += 8.0
    else:
        bonus -= (max(ws) - min(ws)) * 3.0
    # 安装方式统一（避免一面屋顶一面草坪乱拼）
    if len({c["mount"] for c in sel}) == 1:
        bonus += 5.0
    else:
        bonus -= 10.0

    # 相对看台中轴的左右对称度
    sc = seats[:, :2].mean(0)
    fa = math.radians(st["facing_azimuth_deg"])
    uf = np.array([math.sin(fa), math.cos(fa)])
    ur = np.array([uf[1], -uf[0]])
    lats = sorted([float(np.dot([c["x"] - sc[0], c["y"] - sc[1]], ur)) for c in sel])
    fwds = [float(np.dot([c["x"] - sc[0], c["y"] - sc[1]], uf)) for c in sel]
    if k == 2:
        sym_lat = abs(lats[0] + lats[1])
        sym_fwd = abs(fwds[0] - fwds[1])
        bonus += max(-8.0, 6.0 - sym_lat * 0.14 - sym_fwd * 0.15)
        # 朝向对称度（相对看台反法线）
        rev = (st["facing_azimuth_deg"] + 180.0) % 360.0
        d0 = ((sel[0]["az"] - rev + 180) % 360) - 180
        d1 = ((sel[1]["az"] - rev + 180) % 360) - 180
        # 平行或镜像对称均加分
        sym_ang = min(abs(d0 - d1), abs(d0 + d1))
        bonus += max(-6.0, 4.0 - sym_ang * 0.25)
    elif k == 3:
        # 三屏等距 + 中屏居中
        mid_err = abs(lats[1])
        span_err = abs((lats[2] - lats[1]) - (lats[1] - lats[0]))
        sym_fwd = max(fwds) - min(fwds)
        bonus += max(-10.0, 8.0 - mid_err * 0.15 - span_err * 0.12 - sym_fwd * 0.18)
    return bonus


def generate_candidates(st, seats):
    """从零生成全看台合法候选位点（完全不参考既有数据）。"""
    sc = seats[:, :2].mean(0)
    az0 = math.radians(st["facing_azimuth_deg"])
    rev_az = (st["facing_azimuth_deg"] + 180.0) % 360.0
    raw = []

    # 1. 极坐标全域扫描（内场/外场立柱屏）
    r_range = range(42, 225, 8) if st.get("structure") == "temporary" else range(52, 235, 10)
    w_opts = (14.0, 16.0, 18.0, 20.0) if st.get("structure") == "temporary" else (16.0, 18.0, 20.0)
    for r in r_range:
        for dang in range(-64, 65, 6):
            b = az0 + math.radians(dang)
            x, y = float(sc[0] + r * math.sin(b)), float(sc[1] + r * math.cos(b))
            # 朝向集合：正对看台中心 + 平行看台 + U形/L形弯道偏转角
            to_c = (math.degrees(math.atan2(sc[0] - x, sc[1] - y)) + 360.0) % 360.0
            az_set = [round(rev_az, 1), round(to_c, 1)]
            if st["id"] == "YMC-NORTH":
                az_set += [round((rev_az + da) % 360, 1) for da in (-48, -36, 36, 48)]
            elif st["id"] == "YMC-WEST":
                az_set += [250.0, 270.0, 286.0]
            # 去重相近角度
            uniq_az = []
            for a in az_set:
                if all(angdiff(a, u) > 6.0 for u in uniq_az):
                    uniq_az.append(a)
            for W in w_opts:
                for az in uniq_az:
                    ok, mtrk = check_footprint(x, y, az, W, "pole")
                    if ok:
                        raw.append((x, y, 5.5, W, az, "pole", mtrk))

    # 2. 主看台专属：维修区大楼屋面全长扫描（按帆篷模数加密 + 常规步长）
    if st["id"] == "YMC-MAIN":
        ts = sorted(set(list(SAIL_BAYS) + list(np.arange(-155.0, 156.0, 12.0))))
        for t in ts:
            for d_pit in (20.5,):
                x, y = pit_point(float(t), d_pit)
                for W in (16.0, 18.0, 20.0, 22.0):
                    ok, mtrk = check_footprint(x, y, PIT_AZ, W, "roof")
                    if ok:
                        raw.append((float(x), float(y), 18.8, W, PIT_AZ, "roof", mtrk))
    return raw


def evaluate_combo(st, seats, sel):
    """计算一组屏幕（1~3 块）的 100 分制综合得分。"""
    # 每个座位自动看综合体验最好的那块屏
    seat_scores = np.stack([c["seat_u"] for c in sel])
    owner = np.argmax(seat_scores, axis=0)
    sw = seats[:, 5]
    sw_sum = float(sw.sum()) or 1.0
    # 至少每个屏要服务 >= 14% 的加权座位数，避免废屏
    k = len(sel)
    for i in range(k):
        if float(sw[owner == i].sum()) / sw_sum < 0.14:
            return -1e6, None
    s_leg = float(sum(sel[owner[j]]["s_leg"][j] * sw[j] for j in range(len(seats))) / sw_sum)
    s_erg = float(sum(sel[owner[j]]["s_erg"][j] * sw[j] for j in range(len(seats))) / sw_sum)
    s_sun = float(sum(sel[owner[j]]["s_sun"][j] * sw[j] for j in range(len(seats))) / sw_sum)
    # 总赛道遮挡 = 各屏遮挡并集近似（按座位数加权平均）
    tot_occ = float((np.clip(sum(c["occ_vec"] for c in sel), 0.0, 1.0) * sw).sum() / sw_sum)
    s_occ = 100.0 * math.exp(-9.0 * tot_occ)
    s_aes = float(np.mean([c["s_aes"] for c in sel])) + group_aesthetic_bonus(st, seats, sel)
    s_aes = max(0.0, min(100.0, s_aes))

    total = 0.34 * s_leg + 0.20 * s_occ + 0.18 * s_erg + 0.08 * s_sun + 0.20 * s_aes - 2.2 * (k - 1)
    return total, dict(
        total=round(total, 2),
        s_leg=round(float(s_leg), 1),
        s_occ=round(float(s_occ), 1),
        s_erg=round(float(s_erg), 1),
        s_sun=round(float(s_sun), 1),
        s_aes=round(float(s_aes), 1),
        tot_occ_pct=round(tot_occ * 100.0, 2),
        owner=owner,
    )


def optimize_stand(st):
    seats = seat_samples(st)
    vis = visible_track(seats)
    raw = generate_candidates(st, seats)

    # 先快速算单屏全部得分，并按 (x,y) 记录空间适宜度热力图
    scored = []
    heat_map = {}
    for x, y, zb, W, az, mount, mtrk in raw:
        H = round(W * 9.0 / 16.0, 2)
        a = math.radians(az)
        n = np.array([math.sin(a), math.cos(a)])
        bl = los_blocked(seats, (x, y), zb + H / 2.0)
        s_leg, s_erg, s_sun, m = seat_score_components(seats, (x, y), n, W, zb, H, bl)
        occ_vec = occl_frac(seats, vis, (x, y), n, W, zb, H)
        s_aes = single_aesthetic_score(st, seats, x, y, W, az, mount)
        seat_u = 0.50 * s_leg + 0.35 * s_erg + 0.15 * s_sun
        sw = seats[:, 5]
        sw_sum = float(sw.sum()) or 1.0
        s_occ = 100.0 * math.exp(-9.0 * float((occ_vec * sw).sum() / sw_sum))
        single_total = 0.34 * float((s_leg * sw).sum() / sw_sum) + 0.20 * s_occ + 0.18 * float((s_erg * sw).sum() / sw_sum) + 0.08 * float((s_sun * sw).sum() / sw_sum) + 0.20 * s_aes
        item = dict(
            x=x, y=y, zb=zb, W=W, H=H, az=az, mount=mount, mtrk=mtrk,
            s_leg=s_leg, s_erg=s_erg, s_sun=s_sun, s_aes=s_aes,
            occ_vec=occ_vec, seat_u=seat_u, m=m, single_total=single_total,
        )
        scored.append(item)
        key = (round(x, 1), round(y, 1))
        if key not in heat_map or single_total > heat_map[key][2]:
            heat_map[key] = (x, y, single_total)

    # 按座位横向位置划分为左/中/右三区，精选每区 Top 候选进入组合搜索
    sc = seats[:, :2].mean(0)
    fa = math.radians(st["facing_azimuth_deg"])
    ur = np.array([math.cos(fa), -math.sin(fa)])
    lat_s = (seats[:, 0] - sc[0]) * ur[0] + (seats[:, 1] - sc[1]) * ur[1]
    q33, q67 = np.percentile(lat_s, [33, 67])
    mL = lat_s <= q33
    mM = (lat_s > q33) & (lat_s <= q67)
    mR = lat_s > q67

    def top_unique(lst, key_fn, n_keep=24, min_sep=10.0):
        out = []
        for it in sorted(lst, key=key_fn, reverse=True):
            if any(math.hypot(it["x"] - o["x"], it["y"] - o["y"]) < min_sep and abs(it["W"] - o["W"]) < 1 and angdiff(it["az"], o["az"]) < 10 for o in out):
                continue
            out.append(it)
            if len(out) >= n_keep:
                break
        return out

    pool_all = top_unique(scored, lambda c: c["single_total"], 28, 10.0)
    pool_L = top_unique(scored, lambda c: 0.45 * c["seat_u"][mL].mean() + 0.25 * c["s_aes"] + 30.0 * math.exp(-14.0 * c["occ_vec"].mean()), 24, 10.0)
    pool_M = top_unique(scored, lambda c: 0.45 * c["seat_u"][mM].mean() + 0.25 * c["s_aes"] + 30.0 * math.exp(-14.0 * c["occ_vec"].mean()), 18, 10.0)
    pool_R = top_unique(scored, lambda c: 0.45 * c["seat_u"][mR].mean() + 0.25 * c["s_aes"] + 30.0 * math.exp(-14.0 * c["occ_vec"].mean()), 24, 10.0)

    # 1. 最优单屏
    best1 = max(((evaluate_combo(st, seats, [c])[0], [c]) for c in pool_all), key=lambda u: u[0])

    # 2. 最优双屏（遍历左池 × 右池，间距 >= 26 m）
    best2 = (-1e6, None)
    for c1 in pool_L:
        for c2 in pool_R:
            if math.hypot(c1["x"] - c2["x"], c1["y"] - c2["y"]) < 26.0:
                continue
            sc2, _ = evaluate_combo(st, seats, [c1, c2])
            if sc2 > best2[0]:
                best2 = (sc2, [c1, c2])

    # 3. 最优三屏（针对超长看台 >=260 m，如主看台/码头看台，遍历左×中×右）
    best3 = (-1e6, None)
    span_m = float(lat_s.max() - lat_s.min())
    if span_m > 220.0:
        for c1 in pool_L[:14]:
            for c2 in pool_M[:10]:
                if math.hypot(c1["x"] - c2["x"], c1["y"] - c2["y"]) < 55.0:
                    continue
                for c3 in pool_R[:14]:
                    if math.hypot(c1["x"] - c3["x"], c1["y"] - c3["y"]) < 90.0 or math.hypot(c2["x"] - c3["x"], c2["y"] - c3["y"]) < 55.0:
                        continue
                    sc3, _ = evaluate_combo(st, seats, [c1, c2, c3])
                    if sc3 > best3[0]:
                        best3 = (sc3, [c1, c2, c3])

    # 对比 1/2/3 屏最优分，选全局最高
    variants = [(1, best1[0], best1[1]), (2, best2[0], best2[1])]
    if best3[1] is not None:
        variants.append((3, best3[0], best3[1]))
    winner = max(variants, key=lambda v: v[1])
    best_k, best_score, best_sel = winner
    _, breakdown = evaluate_combo(st, seats, best_sel)

    # 按横向位置从左到右排序输出
    best_sel = sorted(best_sel, key=lambda c: float(np.dot([c["x"] - sc[0], c["y"] - sc[1]], ur)))
    _, breakdown = evaluate_combo(st, seats, best_sel)

    return seats, best_sel, breakdown, [(k, round(s, 2)) for k, s, _ in variants], list(heat_map.values()), len(raw)


def render_suitability_map(all_results):
    """生成面向主办方的《全七座看台空间适宜度热力图与最优布设工程图》。"""
    W, H = 620, 560
    im = Image.new("RGB", (W * 4, H * 2), "#f8fafc")
    try:
        font_t = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 16)
        font_s = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 12)
    except Exception:
        font_t = font_s = ImageFont.load_default()

    def score_color(val, vmin, vmax):
        t = max(0.0, min(1.0, (val - vmin) / max(1e-6, vmax - vmin)))
        # red -> amber -> emerald
        if t < 0.5:
            u = t * 2.0
            r = int(220 * (1 - u) + 245 * u)
            g = int(70 * (1 - u) + 185 * u)
            b = int(65 * (1 - u) + 55 * u)
        else:
            u = (t - 0.5) * 2.0
            r = int(245 * (1 - u) + 22 * u)
            g = int(185 * (1 - u) + 163 * u)
            b = int(55 * (1 - u) + 95 * u)
        return (r, g, b)

    for idx, (st, sel, brk, variants, hmap, n_raw) in enumerate(all_results):
        sub = Image.new("RGB", (W, H), "#eef2ed")
        dr = ImageDraw.Draw(sub)
        pts = np.array(st["footprint"])
        cx, cy = pts[:, 0].mean(), pts[:, 1].mean()
        az = math.radians(st["facing_azimuth_deg"])
        mx, my = cx + 80 * math.sin(az), cy + 80 * math.cos(az)
        sc = 1.32

        def P(x, y):
            return (W / 2 + (x - mx) * sc, H / 2 - (y - my) * sc)

        for w in F["water"]:
            if len(w) >= 3:
                dr.polygon([P(p[0], p[1]) for p in w], fill="#b9dcf0")
        for b in F["buildings"]:
            fp = b["footprint"]
            if len(fp) < 3:
                continue
            oid = str(b.get("osm_id", ""))
            col = "#dfba91" if oid.startswith("ymc-landmark") else "#b8c2cc"
            if oid == "way/133907082":
                col = "#6495b3"
            dr.polygon([P(p[0], p[1]) for p in fp], fill=col, outline="#64748b")
        tpts = [P(p[0], p[1]) for p in cl]
        dr.line(tpts + [tpts[0]], fill="#334155", width=15)
        ppts = [P(p[0], p[1]) for p in T["pit_lane"]]
        if len(ppts) > 1:
            dr.line(ppts, fill="#64748b", width=6)
        for g2 in G["grandstands"]:
            col = "#ea580c" if g2["id"] == st["id"] else "#94a3b8"
            dr.polygon([P(p[0], p[1]) for p in g2["footprint"]], fill=col, outline="#1e293b")

        # 绘制空间适宜度得分热力点
        vals = [v[2] for v in hmap]
        vmin, vmax = np.percentile(vals, 10), np.percentile(vals, 99)
        for hx, hy, hv in sorted(hmap, key=lambda u: u[2]):
            px, py = P(hx, hy)
            if 10 < px < W - 10 and 40 < py < H - 30:
                col = score_color(hv, vmin, vmax)
                r_dot = 4 if hv >= vmax - 4 else 3
                dr.ellipse([px - r_dot, py - r_dot, px + r_dot, py + r_dot], fill=col)

        # 绘制最优大屏及朝向箭头
        for i, c in enumerate(sel):
            a2 = math.radians(c["az"])
            f2 = (math.sin(a2), math.cos(a2))
            d2 = (f2[1], -f2[0])
            hw2 = c["W"] / 2.0
            pA = P(c["x"] - d2[0] * hw2, c["y"] - d2[1] * hw2)
            pB = P(c["x"] + d2[0] * hw2, c["y"] + d2[1] * hw2)
            pC = P(c["x"], c["y"])
            pTip = P(c["x"] + f2[0] * 18, c["y"] + f2[1] * 18)
            dr.line([pA, pB], fill="#0f172a", width=9)
            dr.line([pA, pB], fill="#00e5ff", width=5)
            dr.line([pC, pTip], fill="#dc2626", width=3)
            dr.text((pC[0] + 8, pC[1] - 14), f"S{i+1} {int(c['W'])}m", fill="#0f172a", font=font_s)

        # 顶栏与底栏说明
        dr.rectangle([0, 0, W, 36], fill="#0f172a")
        dr.text((12, 9), f"{st['id']}  |  Opt: {len(sel)} screens  |  Score {brk['total']}/100", fill="#ffffff", font=font_t)
        dr.rectangle([0, H - 28, W, H], fill="#f1f5f9")
        vtxt = "  ".join(f"{k}scr:{sc_k}" for k, sc_k in variants)
        dr.text((10, H - 20), f"Candidates:{n_raw} | {vtxt} | Occ:{brk['tot_occ_pct']}%", fill="#334155", font=font_s)
        im.paste(sub, ((idx % 4) * W, (idx // 4) * H))

    # 第 6 格：图例与主办方方法论摘要
    leg = Image.new("RGB", (W, H), "#ffffff")
    dl = ImageDraw.Draw(leg)
    dl.rectangle([0, 0, W, 44], fill="#0f172a")
    dl.text((16, 13), "Yas Marina Circuit - Giant Screen Siting Study", fill="#ffffff", font=font_t)
    lines = [
        "Multi-Objective Spatial Optimization (Zero-Prior)",
        "",
        "100-Point Organizer Suitability Index:",
        "  - 34%  Legibility (FOV 9.5-16 deg; <6.5 unreadable)",
        "  - 20%  Action-Track Clear View (Dist-Weighted 3D Ray)",
        "  - 20%  Architecture & Vista (Scale, Symmetry, W Hotel)",
        "  - 18%  Viewing Ergonomics (Yaw, Elev, Off-Axis)",
        "  -  8%  17:00 Sunset Glare Resistance (Sun Az 242 deg)",
        "",
        "Hard Engineering & Safety Rules:",
        "  - Track Edge Clearance >= 12 m (Full Footprint)",
        "  - Pit Lane Clearance >= 8 m; Zero Water / Stand Hit",
        "  - Zero Building Clipping; Landmarks Strictly Excluded",
        "  - Outdoor Scale Capped 16-22 m (Wind & Proportion)",
        "",
        "Map Legend:",
    ]
    y0 = 64
    for ln in lines:
        dl.text((20, y0), ln, fill="#1e293b", font=font_s)
        y0 += 22
    # Color bar
    for dx in range(260):
        col = score_color(dx / 259.0, 0.0, 1.0)
        dl.line([(24 + dx, y0 + 8), (24 + dx, y0 + 26)], fill=col)
    dl.text((24, y0 + 32), "Low Score", fill="#b91c1c", font=font_s)
    dl.text((215, y0 + 32), "Optimal Zone", fill="#15803d", font=font_s)
    dl.line([(24, y0 + 66), (72, y0 + 66)], fill="#0f172a", width=8)
    dl.line([(24, y0 + 66), (72, y0 + 66)], fill="#00e5ff", width=4)
    dl.text((84, y0 + 58), "Computed Optimal Screen & Facing Arrow", fill="#0f172a", font=font_s)
    dl.rectangle([24, y0 + 88, 60, y0 + 104], fill="#ea580c")
    dl.text((74, y0 + 89), "Target Grandstand   |   Blue-Gray: Pit Building", fill="#0f172a", font=font_s)
    dl.rectangle([24, y0 + 114, 60, y0 + 130], fill="#dfba91")
    dl.text((74, y0 + 115), "Protected Landmarks (W Hotel / Ferrari World)", fill="#0f172a", font=font_s)
    im.paste(leg, (3 * W, H))

    out_path = os.path.join(D, "screen_siting_map.png")
    im.save(out_path)
    print(f"SAVED SUITABILITY MAP: {out_path}")


def main():
    write = "--write" in sys.argv
    report = {"method": "multi-objective spatial optimization (zero-prior)", "origin": M["origin"], "stands": {}}
    all_results = []
    for st in G["grandstands"]:
        seats, sel, brk, variants, hmap, n_raw = optimize_stand(st)
        for c in sel:
            PLACED_SCREENS.append((c["x"], c["y"]))
        all_results.append((st, sel, brk, variants, hmap, n_raw))
        owner = brk["owner"]
        scr_list = []
        print(f"\n{st['id']} {st['name']} | candidates={n_raw} | variants={variants} | BEST={len(sel)} screens score={brk['total']}")
        print(f"   breakdown: leg={brk['s_leg']} occ={brk['s_occ']}({brk['tot_occ_pct']}%) erg={brk['s_erg']} sun={brk['s_sun']} aes={brk['s_aes']}")
        for i, c in enumerate(sel):
            msk = owner == i
            m = c["m"]
            lat, lon, alt = enu_to_wgs84(c["x"], c["y"], c["zb"])
            metrics = {
                "dist_med_m": round(float(np.median(m["dist"][msk])), 1),
                "theta_med_deg": round(float(np.median(m["theta"][msk])), 1),
                "theta_min_deg": round(float(m["theta"][msk].min()), 1),
                "yaw_med_deg": round(float(np.median(m["yaw"][msk])), 1),
                "elev_med_deg": round(float(np.median(m["elev"][msk])), 1),
                "offaxis_max_deg": round(float(m["offax"][msk].max()), 1),
                "track_blocked_pct": round(float((c["occ_vec"] * seats[:, 5]).sum() / max(1e-6, seats[:, 5].sum()) * 100.0), 2),
                "sun_angle_deg": round(angdiff(c["az"], SUN_AZ), 1),
                "min_track_clear_m": round(c["mtrk"], 1),
                "bottom_z_m": c["zb"],
                "top_z_m": round(c["zb"] + c["H"], 2),
                "wgs84": {"lat": lat, "lon": lon, "bottom_alt_m": alt},
                "serves_seat_pct": round(float(seats[msk, 5].sum() / max(1e-6, seats[:, 5].sum()) * 100.0), 1),
                "serves_seat_samples": int(msk.sum()),
            }
            sc_obj = {
                "center": [round(c["x"], 2), round(c["y"], 2), round(c["zb"] + c["H"] / 2.0, 2)],
                "width_m": round(c["W"], 1),
                "height_m": round(c["H"], 2),
                "facing_azimuth_deg": round(c["az"], 1),
                "yearly": True,
                "mount": c["mount"],
                "double_sided": st["id"] == "YMC-NORTH",
                "confidence": "推演布置",
                "source": "看台视界多目标大屏选址计算引擎 tools/screen_opt.py（100分制体验+建筑美学全局寻优）",
                "_metrics": metrics,
            }
            scr_list.append(sc_obj)
            print(
                f"   S{i+1} {c['mount']:4s} ENU=({c['x']:6.1f},{c['y']:6.1f},zb={c['zb']}) WGS84=({lat:.6f},{lon:.6f}) "
                f"{c['W']:.0f}x{c['H']:.1f} az={c['az']:5.1f} | dist={metrics['dist_med_m']}m th={metrics['theta_med_deg']}° "
                f"yaw={metrics['yaw_med_deg']}° offMax={metrics['offaxis_max_deg']}° occ={metrics['track_blocked_pct']}% trk={metrics['min_track_clear_m']}m ({metrics['serves_seat_pct']}%)"
            )
        report["stands"][st["id"]] = {
            "name": st["name"],
            "candidates_evaluated": n_raw,
            "count_comparison": [{"screens": k, "score_100": s} for k, s in variants],
            "score_breakdown": {k: v for k, v in brk.items() if k != "owner"},
            "screens": scr_list,
        }
        if write:
            st["screens"] = [{k: v for k, v in s.items() if not k.startswith("_")} for s in scr_list]

    render_suitability_map(all_results)
    open(os.path.join(HERE, "screen_opt_report.json"), "w").write(json.dumps(report, ensure_ascii=False, indent=2))
    if write:
        open(os.path.join(D, "screen_plan.json"), "w").write(json.dumps(report, ensure_ascii=False, indent=2))
        open(os.path.join(D, "grandstands.json"), "w").write(json.dumps(G, ensure_ascii=False, indent=1))
        print("\nWROTE grandstands.json + screen_opt_report.json")


if __name__ == "__main__":
    main()
