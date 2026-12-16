"""维修区出口下穿赛道隧道纵断面校正。
OSM way/176695255（Pit Lane, tunnel=yes, layer=-1）洞口约在维修通道里程 592 m 与 720 m；赛道在里程 ≈700 m 处从上方跨过。
原数据在交叉点仅低于赛道 2.67 m，容不下车辆净空 + 顶板。这里把交叉点路面压到赛道面以下 6.0 m（净空约 4.8 m + 顶板 1.2 m，估算），
入口段 8% 下坡、出口段 9% 上坡（坡度为估算），两端以 smoothstep 衔接原高程。"""
import json, numpy as np
from shapely.geometry import LineString, Point
ROOT = __file__.rsplit('/', 2)[0]
TP = f'{ROOT}/public/data/ymc/track.json'
T = json.load(open(TP))
P = np.array(T['pit_lane'], dtype=float); C = np.array(T['centerline'])
if T.get('pit_tunnel_profile_fixed'): raise SystemExit('already fixed')
pl = LineString(P[:, :2]); cl = LineString(np.vstack([C[:, :2], C[:1, :2]]))
s = np.r_[0, np.cumsum(np.hypot(*np.diff(P[:, :2], axis=0).T))]
X = pl.intersection(cl); pts = [X] if X.geom_type == 'Point' else list(X.geoms)
sc = max(pl.project(p) for p in pts)
pc = pl.interpolate(sc); i = np.argmin(np.hypot(C[:, 0] - pc.x, C[:, 1] - pc.y)); zt = C[i, 2]
z_floor = zt - 6.0
s0, s1 = 560.0, 800.0
z0 = np.interp(s0, s, P[:, 2]); z1 = np.interp(s1, s, P[:, 2])
sa = s0 + (z0 - z_floor) / 0.08          # 下到底
sb = sc + 8.0                             # 交叉点后 8 m 开始上坡（赛道半宽）
s1 = sb + (z1 - z_floor) / 0.09
def prof(x):
    if x <= s0 or x >= s1: return None
    if x < sa: a = (x - s0) / (sa - s0); return z0 + (z_floor - z0) * (a * a * (3 - 2 * a))
    if x <= sb: return z_floor
    a = (x - sb) / (s1 - sb); return z_floor + (z1 - z_floor) * (a * a * (3 - 2 * a))
for k in range(len(P)):
    z = prof(s[k])
    if z is not None: P[k, 2] = round(z, 3)
T['pit_lane'] = P.tolist()
T['pit_tunnel_profile_fixed'] = {'crossing_s_m': round(sc, 1), 'track_z_m': round(float(zt), 3), 'pit_floor_z_m': round(float(z_floor), 3),
                                 'down_from_s': s0, 'floor_from_s': round(sa, 1), 'up_from_s': round(sb, 1), 'grade_in': 0.08, 'grade_out': 0.09,
                                 'note': '竖向净距 6.0 m（含顶板）与坡度均为估算；洞口里程依据 OSM way/176695255'}
json.dump(T, open(TP, 'w'), ensure_ascii=False, separators=(',', ':'))
print(T['pit_tunnel_profile_fixed'], 'up_to_s', round(s1, 1))
