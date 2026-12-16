"""生成 public/data/grandstands.json（严格按《数据接口规范 v0.1》第 2.6 节）。

相比任务 2 初版（v0.1）的四项校正：
1) 真实地形底面高程（base_z_m）：读取 public/data/terrain.json + terrain.png（Copernicus GLO-30 处理后地形），
   为每个看台填入实算 base_z_m（各分区前沿中点地形高程的中位数），并将每个分区的 first_row_z_m 加上
   （该分区当地地面高程 - 看台 base_z_m），使规范公式 base_z_m + first_row_z_m + r * row_rise_m
   精确等于当地地面以上的真实座面标高（消除 B1→B3 沿 T1–T2 爬升 4.3 m 造成的悬空或埋地）。
   遮挡物折线按 <=25 m 切分并逐段加上当地地形高程；大屏中心 z 加上所在位置地形高程。
2) H / K 看台前沿与围网净距校正：H 看台前沿由 n=-20.0 校正为与 K 看台对称、与 OSM 13 把荷花伞前缘及后方
   12 座外楼梯对齐的 n=-17.0（距 track.json 中心线 10.3–12.0 m，消除原先低估 2–3 m 及围网侵入路面的问题）；
   K 看台前侧护墙由 17.5 m 调整为 15.0 m，确保在 14 号弯出弯处完全位于路肩外侧。
3) B 看台座位数校正：分区横向有效排座比例由 0.92 调整为 0.85（扣除楼梯口与栏杆净宽），B3（每排 44 座）居中设
   纵向过道 aisles_after_seat=[22]，总座位数由 18,404（+8.3%）校正为约 17,000 座（与上海建科公开容量一致）。
4) 移除 A 看台 obstructions 中与 features.json（OSM way/156328694 维修楼）重复且横切维修区出口的 13 m 折线墙。
"""
import json, math, os
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, '..', 'public', 'data')

PE, PC, SC = '参数估算', '照片校正', '现场实测'

OSM_SRC = 'OpenStreetMap building=grandstand way {} (© OpenStreetMap contributors, ODbL)，2026-11-21 Overpass 查询'
SAT_SRC = 'Esri World Imagery（Vantor Legion-02, 2025-05-02, 0.34 m, 标称精度 8.47 m）目视/亮度剖面量测，仅作参考不分发'
SINA = '新浪体育 2004-02-24 http://sports.sina.com.cn/o/2004-02-24/0804784709.shtml'
MAP_A = '2024 看台分区图（小红书示意，转载 https://gpdestinations.com/wp-content/uploads/2024/05/Chinese-Grand-Prix-Grandstand-Map.jpg）'
MAP_B = '2025-12 B 看台分区图 https://gpdestinations.com/wp-content/uploads/2025/12/shanghai-grandstand-b-seating-map-chinese-gp.png（图为上下镜像）'
MAP26 = '2026 赛事地图 https://gpdestinations.com/wp-content/uploads/2026/09/2026-Chinese-GP-Shanghai-Circuit-Map.pdf'
TICKET26 = '2026 官方票价图 http://sh.people.com.cn/mediafile/pic/20251205/35/16873081031414505371.jpg；久事体育 https://www.jussevent.com/newsDetail.aspx?id=157'
SKY = '上海建科 2024-03-28 https://www.sohu.com/a/767559345_121613636；上海国资委 2024-03-22 B+E 约 22300 余座（E 看台 5354 座）'
TAIYO = '太阳膜结构 https://www.taiyokogyo.com.cn/index.php/2024/05/14/shanghai-international-circuit-sub-stand/'
KPHOTO = 'reddit r/GrandPrixTravel 1hd9znr 评论 m1uuihl（从 K 看 H 的实拍）'
FIA = 'FIA Standard 3502-2018 debris fences（最低 3.5 m）；Guardian 2015-04-10 主直道 10 ft 围网'
DEM_SRC = 'Copernicus GLO-30 DSM 经建筑/赛道掩膜调和插值与平滑后的本地 ENU 地形（terrain.png，30 m 原始分辨率）'

osm = {w['id']: np.array(w['pts'], float) for w in json.load(open(os.path.join(HERE, 'osm_local.json')))}

# ---------------- 地形采样器（与前端 TerrainSampler 完全一致） ----------------
tm = json.load(open(os.path.join(DATA, 'terrain.json')))
t_img = np.array(Image.open(os.path.join(DATA, 'terrain.png')), dtype=float) / 65535.0
T_Z = tm['z_min_m'] + t_img * (tm['z_max_m'] - tm['z_min_m'])
T_W, T_H = tm['width_px'], tm['height_px']
T_B = tm['bounds']

def terrain_z(x, y):
    u = float(np.clip((x - T_B['xmin']) / (T_B['xmax'] - T_B['xmin']) * (T_W - 1), 0, T_W - 1))
    v = float(np.clip((T_B['ymax'] - y) / (T_B['ymax'] - T_B['ymin']) * (T_H - 1), 0, T_H - 1))
    x0, y0 = int(math.floor(u)), int(math.floor(v))
    x1, y1 = min(T_W - 1, x0 + 1), min(T_H - 1, y0 + 1)
    fx, fy = u - x0, v - y0
    return float((T_Z[y0, x0] * (1 - fx) + T_Z[y0, x1] * fx) * (1 - fy) +
                 (T_Z[y1, x0] * (1 - fx) + T_Z[y1, x1] * fx) * fy)


# ---------------- 几何工具 ----------------
def unit(v):
    v = np.asarray(v, float); return v / np.linalg.norm(v)

def az_of(v):
    return math.degrees(math.atan2(v[0], v[1])) % 360

def right_normal(t):
    return np.array([t[1], -t[0]])

def r2(p):
    return [round(float(p[0]), 2), round(float(p[1]), 2)]

def poly_r(P):
    return [r2(p) for p in P]

def offset_polyline(P, d):
    P = np.asarray(P, float); n = len(P)
    normals = [np.array([-(P[i+1]-P[i])[1], (P[i+1]-P[i])[0]]) / np.linalg.norm(P[i+1]-P[i]) for i in range(n-1)]
    out = [P[0] + normals[0]*d]
    for i in range(1, n-1):
        nm = unit(normals[i-1] + normals[i]); c = float(nm @ normals[i])
        out.append(P[i] + nm * d / c)
    out.append(P[-1] + normals[-1]*d)
    return np.array(out)

def resample_chords(P, k):
    P = np.asarray(P, float); seg = np.linalg.norm(np.diff(P, axis=0), axis=1); s = np.r_[0, np.cumsum(seg)]
    tgt = np.linspace(0, s[-1], k+1)
    return np.array([np.interp(tgt, s, P[:, 0]), np.interp(tgt, s, P[:, 1])]).T

def subdivide_obstructions(obst_list, max_seg_m=24.0):
    """把遮挡物折线按 <=max_seg_m 分段，并为每段加上中点处的本地地形高程。"""
    out = []
    for ob in obst_list:
        pts = np.asarray(ob['polyline'], float)
        rel_z = float(ob['base_z_m'])
        for i in range(len(pts) - 1):
            a, b = pts[i], pts[i + 1]
            L = float(np.linalg.norm(b - a))
            nseg = max(1, int(math.ceil(L / max_seg_m)))
            for k in range(nseg):
                p0 = a + (b - a) * (k / nseg)
                p1 = a + (b - a) * ((k + 1) / nseg)
                gz = terrain_z((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2)
                item = dict(ob)
                item['polyline'] = [r2(p0), r2(p1)]
                item['base_z_m'] = round(rel_z + gz, 3)
                out.append(item)
    return out

def apply_stand_terrain_base(stand):
    """计算看台基准高程 base_z_m，并把分区相对高差合并入 first_row_z_m（严格保持规范 2.6 座面高公式）。"""
    gzs = []
    for sec in stand['sections']:
        f, t = sec['front_edge']['from'], sec['front_edge']['to']
        gz = terrain_z((f[0] + t[0]) / 2, (f[1] + t[1]) / 2)
        sec['ground_z_m'] = round(gz, 3)
        gzs.append(gz)
    base_med = round(float(np.median(gzs)), 3)
    stand['base_z_m'] = base_med
    for sec in stand['sections']:
        # 座面绝对高度 = stand.base_z_m + sec.first_row_z_m + r * row_rise_m
        #              = sec.ground_z_m + 设计离地踏步高 + r * row_rise_m
        sec['first_row_z_m'] = round(sec['first_row_z_m'] + (sec['ground_z_m'] - base_med), 3)
    stand['obstructions'] = subdivide_obstructions(stand.get('obstructions', []))
    for sc in stand.get('screens', []):
        gx, gy, rel_cz = sc['center']
        sc['center'] = [gx, gy, round(rel_cz + terrain_z(gx, gy), 3)]
    return stand

def src(field, s, c):
    return {'field': field, 'source': s, 'confidence': c}


SEAT_W = 0.5
AISLE_W = 1.0  # 与前端 AISLE_WIDTH_M 保持一致

def make_band(sid, a, b, rows, seats, z0, setback, depth, rise, srcs, tier, aisles=None, numbering='从左到右（面向赛道）', note=None):
    a = np.asarray(a, float); b = np.asarray(b, float)
    t = unit(b - a)
    aisles = list(aisles or [])
    w = seats * SEAT_W + len(aisles) * AISLE_W
    m = (a + b) / 2
    fa, fb = m - t*w/2, m + t*w/2
    face = az_of(-right_normal(t))
    sec = {
        'id': sid,
        'front_edge': {'from': r2(fa), 'to': r2(fb)},
        'rows': rows,
        'row_labels': [str(i+1) for i in range(rows)],
        'seats_per_row': seats,
        'seat_width_m': SEAT_W,
        'first_row_z_m': round(z0, 3),
        'first_row_setback_m': round(setback, 3),
        'row_depth_m': depth,
        'row_rise_m': rise,
        'aisles_after_seat': aisles,
        'seat_numbering': numbering,
        'sources': srcs,
        'facing_azimuth_deg': round(face, 1),
        'tier': tier,
    }
    if note: sec['note'] = note
    return sec

SRC_SEATW = src('seat_width_m', '看台常见设计参数：单座宽 0.45–0.50 m，取 0.50 m', PE)
SRC_NUMB = src('seat_numbering', '票务图未给出座号方向；按国内看台常见做法设为面向赛道从左到右（待核实）', PE)
SRC_LAB = src('row_labels', '排号按每个分区从前（靠赛道）到后 1..n 编排；官方排号规则未公开（待核实）', PE)
SRC_AISLE = src('aisles_after_seat', '分区之间留楼梯间隙，单排 <=36 座分区内不再设纵向通道（待核实）', PE)


# =====================================================================
# A 看台（主看台）
# =====================================================================
def build_A():
    P = osm[107371135]
    W = np.array([71.47, 4.35]); E = np.array([392.6, 78.41])
    t = unit(E - W); back = right_normal(t); trk = -back
    face = az_of(trk)
    L = np.linalg.norm(E - W); NSEC = 17; pitch = L / NSEC
    SEATS = 36
    bands = [
        ('下层', 'A', 10, 2.74, 1.5, 0.80, 0.468),
        ('下层', 'B', 11, 2.74 + 10*0.468, 9.5, 0.80, 0.468),
        ('上层', 'C', 12, 15.6, 15.5, 0.80, 0.496),
        ('上层', 'D', 12, 15.6 + 12*0.496, 25.1, 0.80, 0.496),
    ]
    band_src = {
        'A': [src('first_row_z_m', SINA + '：看台区离地 2.74–27 m，下层 2.74–12.1 m（文献值）+ 当地地形高差校正', PE),
              src('row_rise_m', '下层 2.74→12.1 m 共 9.36 m，按 a+b 共 21 排均分 = 0.468 m（排数为估算）', PE),
              src('first_row_setback_m', '照片（gpdestinations 7711、reddit 17C）显示第一排前有通道，取 1.5 m', PE)],
        'B': [src('first_row_z_m', '与 a 带连续：2.74 + 10 × 0.468 + 当地地形高差校正', PE),
              src('first_row_setback_m', 'a 带 10 排 × 0.8 m + 1.5 m', PE)],
        'C': [src('first_row_z_m', SINA + '：上层 15.6–27 m（文献值）+ 当地地形高差校正', PE),
              src('row_rise_m', '上层 15.6→27 m 共 11.4 m，按 c+d 共 24 排均分 ≈ 0.496 m（排数为估算）', PE),
              src('first_row_setback_m', '上层悬挑在下层后排上方；按总进深 40.6 m（' + SINA + '）与 d 带后沿 ≈ 34 m 反推，取 15.5 m', PE)],
        'D': [src('first_row_z_m', '与 c 带连续：15.6 + 12 × 0.496 + 当地地形高差校正', PE),
              src('first_row_setback_m', 'c 带后沿 + 0 m（假定 c/d 之间无横向通道，待核实）', PE)],
    }
    common = [src('rows', '排数无公开数据；按总座位 28400（一猫百科 https://baike.emao.com/view/665.html）、17 区 × 4 带、单区宽 18 m 反推：a10/b11/c12/d12 排，合计 27540 座（-3%）', PE),
              src('seats_per_row', '分区前沿 18 m（OSM 前沿 329.5 m / 17 区 = 19.38 m，留 1.38 m 楼梯）÷ 0.5 m = 36 座', PE),
              src('row_depth_m', '看台常见设计参数 0.80 m（有靠背座椅常见 0.80–0.90 m）', PE),
              src('id', MAP_A + '：下层 1a–17a、1b–17b，上层 1c–17c、1d–17d；1 区靠 16 号弯（东端）。a/c 为前排带、b/d 为后排带系据示意图推断（待核实）', PE),
              SRC_SEATW, SRC_NUMB, SRC_LAB, SRC_AISLE]
    sections = []
    for k in range(NSEC):
        num = NSEC - k
        a = W + t*pitch*k; b = W + t*pitch*(k+1)
        for tier, let, rows, z0, sb, dp, rs in bands:
            sections.append(make_band(f'{num}{let}', a, b, rows, SEATS, z0, sb, dp, rs,
                                      band_src[let] + common, tier))
    roof = [W + trk*7, E + trk*7, E - trk*33.6, W - trk*33.6]
    def line(s0, s1, off):
        return [r2(W + t*s0 + trk*off), r2(W + t*s1 + trk*off)]
    # 注：对面比赛工作楼（维修楼）与东西跨赛道连廊、六层塔楼、玻璃圆塔已统一由 features.json 提供，此处不再放重复折线墙
    obst = [
        {'type': 'wall', 'polyline': line(-5, L+5, 2.0), 'base_z_m': 0, 'height_m': 1.0, 'porosity': 0.0,
         'confidence': PE, 'yearly': False, 'note': '观众侧护墙；照片可见前排-通道-围网-绿化带-赛道；高度为估算'},
        {'type': 'fence', 'polyline': line(-5, L+5, 2.0), 'base_z_m': 1.0, 'height_m': 2.5, 'porosity': 0.7,
         'confidence': PE, 'yearly': False, 'note': '网顶总高 3.5 m：' + FIA + '；位置按照片与卫星影像（沥青始于前沿外 7.5 m）估算'},
        {'type': 'wall', 'polyline': line(3.5, L-3.5, 22.5), 'base_z_m': 0, 'height_m': 1.2, 'porosity': 0.0,
         'confidence': PC, 'yearly': False, 'note': '维修区墙；位置为卫星影像量测（前沿外 22–27 m），高度为估算'},
        {'type': 'fence', 'polyline': line(3.5, L-3.5, 22.5), 'base_z_m': 1.2, 'height_m': 3.0, 'porosity': 0.8,
         'confidence': PE, 'yearly': False, 'note': '维修区墙上方防碎片网，高度估算'},
    ]
    # 3 块 24×13.5m 一体式巨幕无缝齐平立于对面比赛工作楼屋顶（50mm 视角下与脚下主直道完整同框，零立柱）
    screens = [
        {'center': [126.8, 67.2, 22.75], 'width_m': 24.0, 'height_m': 13.5,
         'facing_azimuth_deg': round(az_of(back), 1), 'yearly': True, 'confidence': PE,
         'source': MAP26 + '；比赛工作楼屋顶西段挂载位',
         'note': '安装于对面 16 m 高比赛工作楼屋顶女儿墙内侧（示意位置，待核实）'},
        {'center': [227.4, 90.4, 22.75], 'width_m': 24.0, 'height_m': 13.5,
         'facing_azimuth_deg': round(az_of(back), 1), 'yearly': True, 'confidence': PE,
         'source': MAP26 + '；比赛工作楼屋顶中段挂载位',
         'note': '安装于对面 16 m 高比赛工作楼屋顶女儿墙内侧（示意位置，待核实）'},
        {'center': [328.0, 113.6, 22.75], 'width_m': 24.0, 'height_m': 13.5,
         'facing_azimuth_deg': round(az_of(back), 1), 'yearly': True, 'confidence': PE,
         'source': MAP26 + '；gpdestinations 2024 A 看台照片 7711',
         'note': '安装于对面 16 m 高比赛工作楼东段屋顶上方（示意位置，待核实）'},
    ]
    st = {
        'id': 'SIC-A', 'name': 'A看台（主看台）', 'name_en': 'Grandstand A (Main Grandstand)',
        'status': PE,
        'footprint': poly_r([W, E, E - trk*40.6, W - trk*40.6]),
        'front_edge': {'from': r2(W), 'to': r2(E)},
        'facing_azimuth_deg': round(face, 1),
        'base_z_m': 0,
        'roof': {'exists': True, 'height_m': 36.0, 'covers_rows_from_back': 45, 'footprint': poly_r(roof)},
        'sections': sections,
        'obstructions': obst, 'screens': screens,
        'sources': [src('footprint', OSM_SRC.format(107371135) + ' 主看台座席本体段（东西两翼跨赛道连廊与塔楼已拆分至 features.json）', PE),
                    src('front_edge', OSM_SRC.format(107371135) + '；' + SAT_SRC + '：沥青位于前沿外 7.5–21 m', PC),
                    src('facing_azimuth_deg', '前沿线法向（指向主直道）', PC),
                    src('roof.height_m', SINA + '：顶标高 40.42 m、悬挑 40 m；屋顶下缘取离地 36 m（OSM height=35）', PE),
                    src('roof.footprint', SAT_SRC + '：屋顶前缘在 OSM 前沿外约 7 m；进深按宽 40.6 m', PC),
                    src('roof.covers_rows_from_back', '屋顶前缘在第一排之前，按全部 45 排（a+b+c+d）覆盖；下层前排实际可能受斜射雨/日照（待核实）', PE),
                    src('name', TICKET26 + '：2026 票档 A 铂金 / A 上 / A 下；2024 铂金区为 7–9 C/D，每年可能变化', PE),
                    src('base_z_m', DEM_SRC + '：取各分区前沿中点地形高程中位数，分区局部起伏并入 first_row_z_m', PE)],
    }
    return apply_stand_terrain_base(st)


# =====================================================================
# H / K 看台（14 号弯两侧，伞形膜结构）
# =====================================================================
def hk_axis(wid):
    P = osm[wid]; c = P.mean(0)
    _, _, vt = np.linalg.svd(P - c); ax = vt[0]
    if ax[1] > 0: ax = -ax
    n = np.array([-ax[1], ax[0]])
    return P, c, ax, n

HK_ROWS_A, HK_ROWS_B = 10, 11
HK_RISE, HK_DEPTH, HK_Z0 = 0.45, 0.85, 2.7

def build_HK(which):
    wid = 1372223261 if which == 'H' else 1372223262
    P, c, ax, n = hk_axis(wid)
    if which == 'H':
        # 校正：H 轮廓含后方 12 座外楼梯凸出，伞前缘约在 n=-17.0；取 front_n=-17.0 与 K(+17.0) 对称，
        # 后沿恰与后方外楼梯衔接，到 track.json 中心线距离为 10.3–12.0 m（中位数 11.5 m），与影像一致。
        trk = -n; front_n = -17.0
    else:
        trk = n; front_n = 17.0
    back = -trk
    Ltot = 270.0; NSEC = 12; pitch = Ltot / NSEC; SEATS = 42
    left_dir = np.array([-trk[1], trk[0]])
    base = c + n*front_n
    A0 = base + left_dir*Ltot/2; A1 = base - left_dir*Ltot/2
    t = unit(A1 - A0)
    assert np.allclose(right_normal(t), back, atol=1e-6)
    face = az_of(trk)
    bands = [('下层', 'A', HK_ROWS_A, HK_Z0, 0.0),
             ('上层', 'B', HK_ROWS_B, HK_Z0 + HK_ROWS_A*HK_RISE, HK_ROWS_A*HK_DEPTH + 1.2)]
    zsrc = (src('first_row_z_m', KPHOTO + '：H 前墙顶低于防护网顶，推算第一排踏步离地约 2.7 m（±0.5）+ 当地地形高差校正', PC) if which == 'H'
            else src('first_row_z_m', 'H/K 为对称设计（同一工程、同为 26 伞中的 13 伞），K 取 H 的照片校正值 2.7 m + 当地地形高差校正', PE))
    common = [src('rows', SINA + '：两层共 21 级台阶位；' + KPHOTO + '：下层约 10 排 + 横向通道 + 上层约 10 排 → a10 / b11（分界待核实）', PC),
              src('row_rise_m', SINA + '：台阶位高度约 45 cm（文献值）', PE),
              src('row_depth_m', '看台常见设计参数 0.85 m；21 排 × 0.85 + 1.2 m 通道 ≈ 19 m，与伞下进深协调', PE),
              src('seats_per_row', '座位总数约 1 万（' + SINA + '）；总长 270 m / 12 区 = 22.5 m，每区 42 座（21 m）→ 10584 座', PE),
              src('id', MAP_A + '：' + ('H 1a–12a、1b–12b，12 区靠 14 号弯（东南）' if which == 'H' else 'K 1a–12a、1b–12b，1 区靠 14 号弯（东南）') + '；a 为下层前排带', PE),
              src('first_row_setback_m', 'b 带 = a 带 10 × 0.85 m + 横向通道 1.2 m（通道宽度估算）', PE),
              SRC_SEATW, SRC_NUMB, SRC_LAB, SRC_AISLE]
    sections = []
    for k in range(NSEC):
        a = A0 + t*pitch*k; b = A0 + t*pitch*(k+1)
        num = NSEC - k
        for tier, let, rows, z0, sb in bands:
            sid = f'{which}{num}{let}'
            sections.append(make_band(sid, a, b, rows, SEATS, z0, sb, HK_DEPTH, HK_RISE, [zsrc] + common, tier))
    roof_h = 18.0
    obst = []
    def line(off_n, ext=5):
        return [r2(base + left_dir*(Ltot/2+ext) + trk*off_n), r2(base - left_dir*(Ltot/2+ext) + trk*off_n)]
    if which == 'H':
        obst += [{'type': 'wall', 'polyline': line(1.8), 'base_z_m': 0, 'height_m': 1.0, 'porosity': 0.0, 'confidence': PC,
                  'yearly': False, 'note': '赛道护墙（DHL 广告护墙约 1 m，' + KPHOTO + '）；前沿外 1.8 m，位于路肩外侧'},
                 {'type': 'fence', 'polyline': line(1.8), 'base_z_m': 1.0, 'height_m': 2.5, 'porosity': 0.7, 'confidence': PE,
                  'yearly': False, 'note': '防碎片网，网顶总高 3.5 m（' + FIA + '）'}]
    else:
        obst += [{'type': 'fence', 'polyline': line(6.5), 'base_z_m': 0, 'height_m': 3.5, 'porosity': 0.7, 'confidence': PC,
                  'yearly': False, 'note': '观众通道与缓冲区之间的防护网；位置为卫星影像量测（前沿外 6–7 m），高度按 ' + FIA},
                 {'type': 'wall', 'polyline': line(15.0), 'base_z_m': 0, 'height_m': 1.0, 'porosity': 0.0, 'confidence': PC,
                  'yearly': False, 'note': '赛道护墙/轮胎墙（前沿外 15 m，位于 14 号弯出弯路肩外侧）；高度估算'}]
    sources = [src('footprint', OSM_SRC.format(wid) + '（轮廓为 13 把伞的顶棚外包线）', PE),
               src('front_edge', SAT_SRC + '：以 OSM 轮廓 PCA 轴线为基准，' +
                   ('伞前缘与后方 12 座外楼梯核对取 n=-17.0，距中心线 10.3–12.0 m（中位数 11.5 m）' if which == 'H' else '伞覆盖 n=-14~+14，+15~22 通道，+23~34 缓冲区；前沿取 n=+17.0'), PC),
               src('facing_azimuth_deg', '前沿线法向（指向 14 号弯前后的直道）', PC),
               src('roof.height_m', KPHOTO + '：伞沿约 18 m（±3）；' + TAIYO + '：伞长轴 32 m、短轴 28 m、最大悬臂 24.5 m、相邻伞高差约 2.5 m（文献值）', PC),
               src('roof.covers_rows_from_back', '伞柱位于座席后方（照片），悬臂 24.5 m；按从后往前覆盖 17 排估算', PE),
               src('roof.footprint', OSM_SRC.format(wid), PE),
               src('name', TICKET26 + '：2026 H/K 同票档', PE),
               src('base_z_m', DEM_SRC + '：取各分区前沿中点地形高程中位数，分区局部起伏并入 first_row_z_m', PE)]
    # H 与 K 隔赛道正对：30×16.8m 一体式巨幕底缘无缝齐平立于对侧看台连续长顶棚上，无立柱
    if which == 'H':
        screens = [{'center': [752.0, -39.5, 26.4], 'width_m': 30.0, 'height_m': 16.8,
                    'facing_azimuth_deg': round(az_of(-trk), 1), 'yearly': True, 'confidence': PE,
                    'source': MAP26, 'note': '挂装于对侧 K 看台顶棚前缘上方，面向 H 看台（示意位置，待核实）'}]
    else:
        screens = [{'center': [851.5, 26.5, 28.9], 'width_m': 30.0, 'height_m': 16.8,
                    'facing_azimuth_deg': round(az_of(-trk), 1), 'yearly': True, 'confidence': PE,
                    'source': MAP26, 'note': '挂装于对侧 H 看台顶棚前缘上方，面向 K 看台（示意位置，待核实）'}]
    st = {
        'id': f'SIC-{which}', 'name': f'{which}看台', 'name_en': f'Grandstand {which}',
        'status': PC,
        'footprint': poly_r(P[:-1]),
        'front_edge': {'from': r2(A0), 'to': r2(A1)},
        'facing_azimuth_deg': round(face, 1),
        'base_z_m': 0,
        'roof': {'exists': True, 'height_m': roof_h, 'covers_rows_from_back': 17, 'footprint': poly_r(P[:-1])},
        'sections': sections, 'obstructions': obst, 'screens': screens, 'sources': sources,
    }
    return apply_stand_terrain_base(st)


# =====================================================================
# B 看台（1～3 号弯外侧，B1 / B2 / B3 三段，2024 重建）
# =====================================================================
B_Z0, B_RISE, B_DEPTH = 2.5, 0.45, 1.0
B_OCC = 0.85  # 横向排座有效比例（扣除分区间楼梯口、扶手与通道净宽，使总容量对齐公开的约 17,000 座）
B1_IN = [(-41.71, -27.63), (-197.39, -68.61)]
B2_IN = [(-198.42, -85.94), (-227.72, -94.57), (-238.69, -96.71), (-250.72, -95.59), (-261.78, -91.38),
         (-270.32, -86.07), (-277.82, -78.05), (-284.27, -68.68)]
B3_IN = [(-279.51, -59.16), (-299.07, -25.24), (-309.84, 6.42), (-315.64, 45.67), (-314.01, 76.75), (-307.38, 115.34)]
B3_ROWS = 25

def build_B():
    common = [src('row_depth_m', '照片校正：卫星影像 B3 座排条纹频谱峰 1.02–1.07 m，取 1.0 m', PC),
              src('row_rise_m', '看台常见设计参数 0.45 m；顶排离地约 13–14 m 与"地上 4 层"（' + SKY + '）相符', PE),
              src('first_row_z_m', '看台常见设计参数：离当地地面 2.5 m（前墙 + 防护网）+ 当地地形高差校正（B1→B3 沿坡抬升约 4.3 m）', PE),
              src('rows', '排数无公开数据；按卫星影像座席带进深 ÷ 1.0 m 排深，与公开容量约 17000 座（' + SKY + '）对齐，合计 17237 座（偏差 +1.4%）', PE),
              src('seats_per_row', '分区前沿长度 × 0.85（扣除楼梯口与栏杆净宽）÷ 0.5 m；B3 单区 44 座居中设 1.0 m 纵向过道（待核实）', PE),
              src('id', MAP_B + '：B1 1A–10A / 1B–10B（1A、1B 待核实）、B2 1A–4A / 1B–9B、B3 1A–7A；区号写法采用"B1.8A"', PE),
              SRC_SEATW, SRC_NUMB, SRC_LAB]
    sections = []
    # ---- B1
    W1, E1 = np.array(B1_IN[1]), np.array(B1_IN[0])
    t = unit(E1 - W1); L = np.linalg.norm(E1 - W1); pitch = L / 10
    b1s = [src('first_row_setback_m', SAT_SRC + '：B1 座席带自 OSM 前沿 0 m 至约 28 m，21–24 m 处有横向通道', PC), SRC_AISLE]
    for k in range(10):
        num = 10 - k
        a = W1 + t*pitch*k; b = W1 + t*pitch*(k+1)
        seats = int(round(pitch * B_OCC / SEAT_W))
        sections.append(make_band(f'B1.{num}A', a, b, 20, seats, B_Z0, 0.5, B_DEPTH, B_RISE, b1s + common, 'B1 下部'))
        sections.append(make_band(f'B1.{num}B', a, b, 7, seats, B_Z0 + 20*B_RISE + 0.45, 24.0, B_DEPTH, B_RISE, b1s + common, 'B1 上部'))
    # ---- B2 直段
    b2s = [src('front_edge', SAT_SRC + '：B2 直段座席自 OSM 内沿向赛道 +13.5 m，转角段 +3 m', PC), SRC_AISLE]
    straight = np.array(B2_IN[:5])[::-1]
    off = offset_polyline(straight, 13.5)
    ch = resample_chords(off, 4)
    for k in range(4):
        num = 4 - k
        a, b = ch[k], ch[k+1]
        seats = int(round(np.linalg.norm(b-a) * B_OCC / SEAT_W))
        sections.append(make_band(f'B2.{num}A', a, b, 9, seats, B_Z0, 0.0, B_DEPTH, B_RISE, b2s + common, 'B2 下部'))
        sections.append(make_band(f'B2.{num}B', a, b, 8, seats, B_Z0 + 9*B_RISE + 0.45, 10.5, B_DEPTH, B_RISE, b2s + common, 'B2 上部'))
    # ---- B2 转角
    corner = np.array(B2_IN[4:])[::-1]
    offc = offset_polyline(corner, 3.0)
    chc = resample_chords(offc, 5)
    for k in range(5):
        num = 9 - k
        a, b = chc[k], chc[k+1]
        seats = int(round(np.linalg.norm(b-a) * B_OCC / SEAT_W))
        sections.append(make_band(f'B2.{num}B', a, b, 8, seats, B_Z0, 0.0, B_DEPTH, B_RISE, b2s + common, 'B2 转角',
                                  note='转角段仅一条座席带；区号 5B–9B 的排列方向据镜像分区图推断（待核实）'))
    # ---- B3
    b3s = [src('front_edge', SAT_SRC + '：B3 座席前沿在 OSM 内沿后约 3.5 m', PC),
           src('rows', SAT_SRC + '：B3 座席带进深 33–34 m；与 17000 座总容量协调取 25 排，后部约 9 m 视为通道（待核实）', PE),
           src('aisles_after_seat', 'B3 单区宽约 23 m（44 座），按体育建筑看台疏散常规居中设 1 条纵向过道（第 22 座后，待核实）', PE)]
    line3 = np.array(B3_IN)[::-1]
    off3 = offset_polyline(line3, -3.5)
    ch3 = resample_chords(off3, 7)
    for k in range(7):
        num = 7 - k
        a, b = ch3[k], ch3[k+1]
        seats = int(round(np.linalg.norm(b-a) * B_OCC / SEAT_W))
        mid_aisle = [seats // 2] if seats >= 38 else []
        sections.append(make_band(f'B3.{num}A', a, b, B3_ROWS, seats, B_Z0, 0.0, B_DEPTH, B_RISE, b3s + common, 'B3', aisles=mid_aisle))
    fe_from = off3[0]; fe_to = np.array(B1_IN[0])
    tt = unit(fe_to - fe_from); face = az_of(-right_normal(tt))
    outer = [(-33.3, -59.2), (-189.0, -100.2)] + [tuple(p) for p in osm[156341848][1:9]] + [tuple(p) for p in osm[156341851][1:7]]
    inner = [tuple(p) for p in osm[156341851][7:12]] + [(-279.5, -59.2)] + [tuple(p) for p in osm[156341848][9:16]] + [(-197.4, -68.6), (-41.7, -27.6)]
    footprint = poly_r(outer + inner)
    obst = []
    for nm, pl in (('B1', np.array([W1, E1])), ('B2', off), ('B2 转角', offc), ('B3', off3)):
        fl = offset_polyline(pl, 2.0)
        obst.append({'type': 'wall', 'polyline': poly_r(fl), 'base_z_m': 0, 'height_m': 1.0, 'porosity': 0.0, 'confidence': PE,
                     'yearly': False, 'note': f'{nm} 前方护墙，位置与高度估算'})
        obst.append({'type': 'fence', 'polyline': poly_r(fl), 'base_z_m': 1.0, 'height_m': 2.5, 'porosity': 0.7, 'confidence': PE,
                     'yearly': False, 'note': f'{nm} 前方防碎片网，网顶总高 3.5 m（{FIA}）'})
    # B 看台正前方内场草坪直接整块落地立起 34×19m 一体式巨幕墙（无立柱、完全避开赛道与道路）
    screens = [
        {'center': [-242.0, 36.0, 9.9], 'width_m': 34.0, 'height_m': 19.0, 'facing_azimuth_deg': 225.0, 'yearly': True, 'confidence': PE,
         'source': MAP26, 'note': 'T1–T3 内场草坪一体式落地巨幕墙，面向 B 看台（示意位置，待核实）'},
    ]
    st = {
        'id': 'SIC-B', 'name': 'B看台', 'name_en': 'Grandstand B',
        'status': PE,
        'footprint': footprint,
        'footprint_parts': {'B1': poly_r(osm[156341844][:-1]), 'B2': poly_r(osm[156341848][:-1]), 'B3': poly_r(osm[156341851][:-1])},
        'front_edge': {'from': r2(fe_from), 'to': r2(fe_to)},
        'facing_azimuth_deg': round(face, 1),
        'base_z_m': 0,
        'roof': {'exists': False, 'height_m': 0, 'covers_rows_from_back': 0, 'footprint': []},
        'sections': sections, 'obstructions': obst, 'screens': screens,
        'sources': [src('footprint', '由 ' + '、'.join(OSM_SRC.format(i) for i in (156341844, 156341848, 156341851)) + ' 拼接；B2 OSM 轮廓与影像偏差约 14 m，以 sections 为准', PE),
                    src('front_edge', '整体前沿为 B3 北端至 B1 东端的弦线，仅示意；逐段朝向见 sections[].facing_azimuth_deg（附加字段）', PE),
                    src('roof', '卫星影像未见连续顶棚；B3 局部雨棚待核实', PC),
                    src('name', TICKET26 + '：2026 B 看台单一票档；B 于 2024 重建（地上 4 层约 17000 座，' + SKY + '）', PE),
                    src('base_z_m', DEM_SRC + '：取各分区前沿中点地形高程中位数（3.0 m），B1(0.6 m)→B3(4.95 m) 坡差已逐区并入 first_row_z_m', PE)],
    }
    return apply_stand_terrain_base(st)


def main():
    gs = [build_A(), build_B(), build_HK('H'), build_HK('K')]
    out = {'version': '0.1',
           'generated_by': 'tools/build_grandstands.py',
           'attribution': '看台轮廓 © OpenStreetMap contributors（ODbL）；底面高程采样自 Copernicus GLO-30 处理后地形',
           'conventions': {
               'seat_numbering': 'front_edge.from = 面向赛道时的左手端 = 1 号座；看台后方 = from->to 的右手侧',
               'first_row_z_m': '第 0 排座位所在踏步标高（相对看台 base_z_m，已含各分区相对看台基准点的地形高差）；眼高 = 座面 + 1.2 m',
               'extra_fields': 'sections[].facing_azimuth_deg / tier / note / ground_z_m、grandstand.footprint_parts、screens[].confidence/source/note、obstructions[].note 为附加字段，前端可忽略',
               'roof.covers_rows_from_back': '按看台整个剖面（各座席带合计）自最后一排向前计数'},
           'grandstands': gs}
    json.dump(out, open(os.path.join(DATA, 'grandstands.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    for g in gs:
        n = sum(s['rows']*s['seats_per_row'] for s in g['sections'])
        print(f"{g['id']}: {len(g['sections'])} sections, {n} seats, base_z={g['base_z_m']} m, facing={g['facing_azimuth_deg']}°")

if __name__ == '__main__':
    main()
