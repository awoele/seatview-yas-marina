"""第四轮：把界面改为参考版（高还原独立版）的浅色纸质 + 橘色主题。可重复执行（幂等于 bd6c66f 的深色橘主题输入）。"""
import re
from pathlib import Path
P = Path(__file__).resolve().parents[1] / "src/style.css"
s = P.read_text()
root = """:root {
  --bg: #ece7dc;           /* 纸色底（参考版 --paper） */
  --glass: rgba(248, 245, 239, 0.95);
  --glass-hi: rgba(250, 248, 243, 0.98);
  --surface: #fffdf8;
  --surface-hi: #f1ebe0;
  --line: #d8d1c3;
  --line-hi: #c4baa7;
  --ink: #1b2430;
  --ink-2: #4d5663;
  --ink-3: #7c838d;
  --accent: #ff5a1f;       /* 明亮橘：核心主色（参考版 --signal） */
  --accent-ink: #d2420e;   /* 橘色文字（白底上对比度更高） */
  --accent-dim: rgba(255, 90, 31, 0.12);
  --signal: #d93a1a;       /* 眩光/警示 */
  --amber: #f2b01e;        /* 隔网可见（参考版 --fence） */
  --hidden: #3a3f48;
  --ok: #1f9d55;
  --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  --sans: "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", "Inter", system-ui, -apple-system, sans-serif;
  --shadow: 0 12px 40px rgba(27, 36, 48, 0.14);
  --r-lg: 18px;
  --r-md: 12px;
  --r-sm: 8px;
}"""
s = re.sub(r":root \{.*?\n\}", root, s, count=1, flags=re.S)
# 主色系
s = s.replace("rgba(255, 122, 26,", "rgba(255, 90, 31,").replace("#ff7a1a", "#ff5a1f").replace("#d9560a", "#e2470f")
s = s.replace("#1c0e03", "#ffffff")              # 橘色底上的文字改白
s = s.replace("#ffb877", "var(--accent-ink)")    # 深色底时代的浅橘文字 → 深橘
# 深色底上用的浅色语义文字 → 白底可读的深色版本
for a, b in {"#f87171": "#c62828", "#4ade80": "#1f9d55", "#f7c97e": "#9a6400", "#fcd38d": "#8a5a00", "#fca5a5": "#b42318",
             "#e2e8f0": "var(--ink)", "#f1f5f9": "var(--ink)"}.items():
    s = s.replace(a, b)
# 白色半透明叠层（深底时代）→ 墨色半透明叠层
s = re.sub(r"rgba\(255,\s*255,\s*255,\s*([\d.]+)\)", lambda m: f"rgba(27, 36, 48, {min(0.12, float(m.group(1)) * 0.55):.3f})", s)
# 黑色内嵌底（输入框/小格）→ 浅墨叠层；阴影里的黑色保留但减弱
def blk(m):
    a = float(m.group(1))
    return f"rgba(27, 36, 48, {0.05 if a <= 0.35 else a * 0.4:.3f})"
s = re.sub(r"(background(?:-color)?:\s*)rgba\(0,\s*0,\s*0,\s*([\d.]+)\)", lambda m: m.group(1) + blk(type("M", (), {"group": lambda self, i: m.group(2)})()), s)
s = re.sub(r"rgba\(0,\s*0,\s*0,\s*(0\.[3-9]\d*)\)", lambda m: f"rgba(27, 36, 48, {float(m.group(1)) * 0.4:.2f})", s)
# 深色实底/半透明深底
for a, b in {"rgba(11, 16, 24, 0.84)": "rgba(250, 248, 243, 0.96)", "rgba(11, 16, 24, 0.82)": "rgba(250, 248, 243, 0.94)",
             "rgba(12, 17, 26, 0.96)": "rgba(248, 245, 239, 0.97)", "rgba(5, 9, 15, 0.78)": "rgba(27, 36, 48, 0.45)",
             "rgba(5, 9, 15, 0.72)": "rgba(27, 36, 48, 0.42)", "#141c28": "#ffffff", "#0a0f18": "#efe9dd",
             "background: #0b1018;": "background: #ece7dc;", ".share-preview-wrap { background: #070b12;": ".share-preview-wrap { background: #e6dfd1;",
             "background: #080c13; color: var(--ink);": "background: #ece7dc; color: var(--ink);",
             "rgba(241, 245, 249, 0.55)": "rgba(27, 36, 48, 0.72)"}.items():
    s = s.replace(a, b)
s = re.sub(r"text-shadow: 0 1px \d px rgba\(27, 36, 48, [\d.]+\);", "text-shadow: 0 1px 2px rgba(255, 255, 255, 0.85);", s)
s = re.sub(r"text-shadow: 0 1px (\d)px rgba\(27, 36, 48, [\d.]+\);", "text-shadow: 0 1px 2px rgba(255, 255, 255, 0.85);", s)
# 隔网可见回到参考版琥珀色
s = s.replace(".seg.fence { border-left: 2px solid #38bdf8; }", ".seg.fence { border-left: 2px solid var(--amber); }")
P.write_text(s)

U = Path(__file__).resolve().parents[1] / "src/ui.ts"
t = U.read_text()
for a, b in {"background:#ff7a1a": "background:#ff5a1f", "background:#38bdf8": "background:#f2b01e", "background:#283548": "background:#3a3f48",
             'v.state[i] === 2 ? "#38bdf8" : "#ff7a1a"': 'v.state[i] === 2 ? "#f2b01e" : "#ff5a1f"',
             'seen ? "#ff7a1a" : "#64748b"': 'seen ? "#ff5a1f" : "#a39b8c"', 'seen ? "#ffb877" : "#8da0b8"': 'seen ? "#d2420e" : "#8a9099"',
             'ctx.fillStyle = "#b6c4d6";': 'ctx.fillStyle = "#4d5663";', 'ctx.fillStyle = "#2e3d52";': 'ctx.fillStyle = "#3a3f48";'}.items():
    t = t.replace(a, b)
U.write_text(t)
print("ok")
