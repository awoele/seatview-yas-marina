import math, numpy as np
A = 6378137.0; E2 = 6.69437999014e-3
LON0, LAT0, H0 = 54.605463, 24.46997, 3.327

def ecef(lon, lat, alt=0.0):
    lon = np.radians(lon); lat = np.radians(lat)
    sl = np.sin(lat); N = A / np.sqrt(1 - E2 * sl * sl)
    return ((N + alt) * np.cos(lat) * np.cos(lon), (N + alt) * np.cos(lat) * np.sin(lon), (N * (1 - E2) + alt) * sl)

class ENU:
    def __init__(self, lon0=LON0, lat0=LAT0, h0=H0):
        self.o = ecef(lon0, lat0, h0)
        lo, la = math.radians(lon0), math.radians(lat0)
        self.R = np.array([[-math.sin(lo), math.cos(lo), 0],
                           [-math.sin(la) * math.cos(lo), -math.sin(la) * math.sin(lo), math.cos(la)],
                           [math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)]])
    def to_local(self, lon, lat, alt=0.0):
        x, y, z = ecef(lon, lat, alt)
        d = np.array([x - self.o[0], y - self.o[1], z - self.o[2]], dtype=float)
        R = self.R
        return R[0, 0] * d[0] + R[0, 1] * d[1] + R[0, 2] * d[2], R[1, 0] * d[0] + R[1, 1] * d[1] + R[1, 2] * d[2]
    def to_lonlat(self, e, n, u=0.0):
        R = self.R
        x = self.o[0] + R[0, 0] * e + R[1, 0] * n + R[2, 0] * u
        y = self.o[1] + R[0, 1] * e + R[1, 1] * n + R[2, 1] * u
        z = self.o[2] + R[0, 2] * e + R[1, 2] * n + R[2, 2] * u
        lon = np.degrees(np.arctan2(y, x)); p = np.hypot(x, y)
        lat = np.arctan2(z, p * (1 - E2))
        for _ in range(5):
            sl = np.sin(lat); N = A / np.sqrt(1 - E2 * sl * sl)
            lat = np.arctan2(z + E2 * N * sl, p)
        return lon, np.degrees(lat)
