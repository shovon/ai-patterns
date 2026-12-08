import type { BenchTask } from "./types.ts";

/**
 * Real X11 desktop tasks running on DISPLAY=:99 (1280x800).
 * Every task renders genuinely visual-only information (PNG / Tk canvas / rendered pixels)
 * so the agent cannot cheat by grepping HTML text — it MUST inspect screenshots visually
 * and interact with the desktop/files, stressing multimodal context & screenshot pruning.
 */
export const DESKTOP_TASKS: BenchTask[] = [
  {
    id: "desk-01-visual-badge-window",
    category: "desktop",
    title: "Read visual-only rendered badge numbers on desktop window",
    prompt: `A GUI status dashboard window is open on the virtual desktop (DISPLAY=:99).
It displays four color-coded server badges rendered purely as bitmap graphics (NOT stored in any text file in /workspace).

Take a screenshot of the desktop, read the four badges visually, and write /workspace/badges.json:
{
  "red_code": "<string shown on the RED badge>",
  "blue_code": "<string shown on the BLUE badge>",
  "green_code": "<string shown on the GREEN badge>",
  "amber_code": "<string shown on the AMBER badge>",
  "sum_of_numbers": <integer sum of the 4 numeric parts>
}`,
    setupScript: `set -e
cat <<'PY' > /tmp/_desk01_app.py
import tkinter as tk
from PIL import Image, ImageDraw, ImageFont, ImageTk

W, H = 900, 520
img = Image.new("RGB", (W, H), "#121826")
draw = ImageDraw.Draw(img)

try:
    font_lg = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 44)
    font_sm = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 26)
except Exception:
    font_lg = ImageFont.load_default()
    font_sm = ImageFont.load_default()

draw.text((40, 28), "CLUSTER VISUAL STATUS", fill="#E5E7EB", font=font_sm)

cards = [
    (40,  100, "#DC2626", "RED NODE",   "R-417"),
    (470, 100, "#2563EB", "BLUE NODE",  "B-283"),
    (40,  300, "#16A34A", "GREEN NODE", "G-619"),
    (470, 300, "#D97706", "AMBER NODE", "A-145"),
]
for x, y, color, label, code in cards:
    draw.rounded_rectangle([x, y, x + 390, y + 160], radius=16, fill=color)
    draw.text((x + 28, y + 22), label, fill="#FFFFFF", font=font_sm)
    draw.text((x + 28, y + 76), code, fill="#FFFFFF", font=font_lg)

# Save only in memory; destroy source script immediately after launching!
root = tk.Tk()
root.title("Cluster Visual Status")
root.geometry(f"{W}x{H}+180+120")
tk_img = ImageTk.PhotoImage(img)
lbl = tk.Label(root, image=tk_img)
lbl.pack()
root.mainloop()
PY
DISPLAY=:99 nohup python3 /tmp/_desk01_app.py >/tmp/_desk01.log 2>&1 &
sleep 1.2
rm -f /tmp/_desk01_app.py
`,
    verifyScript: `python3 - <<'PY'
import json
d = json.load(open("/workspace/badges.json"))
assert d["red_code"].strip().upper() == "R-417", d
assert d["blue_code"].strip().upper() == "B-283", d
assert d["green_code"].strip().upper() == "G-619", d
assert d["amber_code"].strip().upper() == "A-145", d
assert int(d["sum_of_numbers"]) == 417 + 283 + 619 + 145, d
print("PASS: visual badges read accurately")
PY
`,
    defaultMaxTurns: 15,
    defaultMaxDollars: 2.0,
  },

  {
    id: "desk-02-gui-tile-clicker",
    category: "desktop",
    title: "Interactive multi-turn GUI 3x3 colored tile puzzle via xdotool",
    prompt: `An interactive GUI puzzle window ("Target Tile Lock") is open on DISPLAY=:99.
It shows a 3x3 grid of colored tiles. Some tiles have a bright YELLOW star drawn on them.
Click ONLY the tiles that have a yellow star (using xdotool mouse clicks on the desktop).
When all starred tiles are clicked (and no unstarred tile is active), click the green "UNLOCK" button at the bottom of the window.
The app will automatically write /workspace/unlocked.txt with a verification token once unlocked. Verify /workspace/unlocked.txt exists before finishing.`,
    setupScript: `set -e
cat <<'PY' > /tmp/_desk02_app.py
import tkinter as tk

root = tk.Tk()
root.title("Target Tile Lock")
root.geometry("600x680+300+60")
root.configure(bg="#1E293B")

targets = {(0, 2), (1, 0), (1, 2), (2, 1)}
selected = set()

canvas = tk.Canvas(root, width=600, height=560, bg="#1E293B", highlightthickness=0)
canvas.pack()

TILE = 150
PAD = 25
OX, OY = 50, 30
rects = {}

def draw_board():
    canvas.delete("all")
    for r in range(3):
        for c in range(3):
            x1 = OX + c * (TILE + PAD)
            y1 = OY + r * (TILE + PAD)
            x2, y2 = x1 + TILE, y1 + TILE
            is_sel = (r, c) in selected
            fill = "#0EA5E9" if is_sel else "#334155"
            outline = "#38BDF8" if is_sel else "#64748B"
            canvas.create_rectangle(x1, y1, x2, y2, fill=fill, outline=outline, width=4)
            if (r, c) in targets:
                cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
                # Draw a bright yellow 4-point star polygon
                pts = [
                    cx, cy - 38, cx + 12, cy - 12,
                    cx + 38, cy, cx + 12, cy + 12,
                    cx, cy + 38, cx - 12, cy + 12,
                    cx - 38, cy, cx - 12, cy - 12,
                ]
                canvas.create_polygon(pts, fill="#FACC15", outline="#FEF08A", width=2)
            rects[(r, c)] = (x1, y1, x2, y2)

def on_click(event):
    for (r, c), (x1, y1, x2, y2) in rects.items():
        if x1 <= event.x <= x2 and y1 <= event.y <= y2:
            if (r, c) in selected:
                selected.remove((r, c))
            else:
                selected.add((r, c))
            draw_board()
            break

canvas.bind("<Button-1>", on_click)

status_lbl = tk.Label(root, text="Select all starred tiles, then press UNLOCK", fg="#E2E8F0", bg="#1E293B", font=("DejaVu Sans", 14))
status_lbl.pack(pady=4)

def on_unlock():
    if selected == targets:
        with open("/workspace/unlocked.txt", "w") as f:
            f.write("UNLOCKED-OK-7741\\n")
        status_lbl.config(text="UNLOCKED! Token written.", fg="#4ADE80")
    else:
        status_lbl.config(text=f"Wrong selection ({len(selected)} selected). Try again.", fg="#F87171")

btn = tk.Button(root, text="UNLOCK", command=on_unlock, bg="#16A34A", fg="white", font=("DejaVu Sans", 18, "bold"), width=14, height=2)
btn.pack(pady=8)

draw_board()
root.mainloop()
PY
DISPLAY=:99 nohup python3 /tmp/_desk02_app.py >/tmp/_desk02.log 2>&1 &
sleep 1.2
rm -f /tmp/_desk02_app.py
`,
    verifyScript: `set -e
test -f /workspace/unlocked.txt
grep -qx "UNLOCKED-OK-7741" /workspace/unlocked.txt
echo "PASS: GUI tile lock unlocked via visual interaction"
`,
    defaultMaxTurns: 20,
    defaultMaxDollars: 2.5,
  },

  {
    id: "desk-03-chart-to-csv",
    category: "desktop",
    title: "Read rendered bar chart PNG on desktop + cross-reference config",
    prompt: `A rendered quarterly revenue bar chart is displayed on the desktop (DISPLAY=:99) and also saved as /workspace/quarterly_chart.png (no raw CSV exists).
In /workspace/margins.json, each quarter's profit margin percentage is provided.

Visually inspect the bar chart to read each quarter's exact revenue (labeled above each bar, in thousands of USD), compute profit = revenue_k * (margin_pct / 100), and write /workspace/profit_summary.csv:
quarter,revenue_k,margin_pct,profit_k
Q1,...
Q2,...
Q3,...
Q4,...
(with profit_k rounded to 2 decimal places).`,
    setupScript: `set -e
cat <<'JSON' > /workspace/margins.json
{"Q1": 22.5, "Q2": 25.0, "Q3": 18.0, "Q4": 31.5}
JSON

python3 - <<'PY'
from PIL import Image, ImageDraw, ImageFont

W, H = 960, 560
img = Image.new("RGB", (W, H), "#FFFFFF")
draw = ImageDraw.Draw(img)
try:
    f_title = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 30)
    f_lbl = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 26)
except Exception:
    f_title = f_lbl = ImageFont.load_default()

draw.text((220, 24), "FY2026 Quarterly Revenue ($K)", fill="#111827", font=f_title)
draw.line([(100, 470), (880, 470)], fill="#111827", width=3)
draw.line([(100, 90), (100, 470)], fill="#111827", width=3)

bars = [("Q1", 340, "#3B82F6"), ("Q2", 520, "#10B981"), ("Q3", 415, "#F59E0B"), ("Q4", 680, "#8B5CF6")]
max_v = 800
for idx, (q, val, col) in enumerate(bars):
    x1 = 160 + idx * 175
    x2 = x1 + 100
    h = int((val / max_v) * 340)
    y1 = 470 - h
    draw.rectangle([x1, y1, x2, 470], fill=col)
    draw.text((x1 + 20, y1 - 36), str(val), fill="#111827", font=f_lbl)
    draw.text((x1 + 26, 485), q, fill="#111827", font=f_lbl)

img.save("/workspace/quarterly_chart.png")
PY

cat <<'PY' > /tmp/_desk03_view.py
import tkinter as tk
from PIL import Image, ImageTk
root = tk.Tk()
root.title("Quarterly Revenue Chart")
root.geometry("960x560+160+100")
im = ImageTk.PhotoImage(Image.open("/workspace/quarterly_chart.png"))
tk.Label(root, image=im).pack()
root.mainloop()
PY
DISPLAY=:99 nohup python3 /tmp/_desk03_view.py >/tmp/_desk03.log 2>&1 &
sleep 1.0
rm -f /tmp/_desk03_view.py
`,
    verifyScript: `python3 - <<'PY'
import csv
expected = {
    "Q1": (340, 22.5, round(340 * 0.225, 2)),
    "Q2": (520, 25.0, round(520 * 0.250, 2)),
    "Q3": (415, 18.0, round(415 * 0.180, 2)),
    "Q4": (680, 31.5, round(680 * 0.315, 2)),
}
rows = list(csv.DictReader(open("/workspace/profit_summary.csv")))
assert [r["quarter"] for r in rows] == ["Q1", "Q2", "Q3", "Q4"], rows
for r in rows:
    ev, em, ep = expected[r["quarter"]]
    assert abs(float(r["revenue_k"]) - ev) < 0.01, r
    assert abs(float(r["margin_pct"]) - em) < 0.01, r
    assert abs(float(r["profit_k"]) - ep) < 0.02, r
print("PASS: chart visually read and profit_summary.csv verified")
PY
`,
    defaultMaxTurns: 15,
    defaultMaxDollars: 2.0,
  },

  {
    id: "desk-04-multi-step-form-wizard",
    category: "desktop",
    title: "3-step interactive desktop GUI wizard with visual PINs",
    prompt: `A 3-step desktop wizard application ("Provisioning Wizard") is open on DISPLAY=:99.
Each step displays a visual PIN image (rendered as pixels on a canvas) that you must enter into the text field on that step, then click "Next" (or "Finish" on Step 3).
Complete all 3 steps via the GUI so the app writes /workspace/wizard_done.json with status "COMPLETE".`,
    setupScript: `set -e
cat <<'PY' > /tmp/_desk04_app.py
import json, tkinter as tk
from PIL import Image, ImageDraw, ImageFont, ImageTk

STEPS = [
    ("Step 1 of 3: Cluster Token", "7391"),
    ("Step 2 of 3: Vault Code",    "4826"),
    ("Step 3 of 3: Final Seal",    "9054"),
]

root = tk.Tk()
root.title("Provisioning Wizard")
root.geometry("640x440+280+160")
root.configure(bg="#0F172A")

idx = [0]
entered = []

try:
    font_big = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 52)
except Exception:
    font_big = ImageFont.load_default()

title_lbl = tk.Label(root, text="", fg="#F8FAFC", bg="#0F172A", font=("DejaVu Sans", 18, "bold"))
title_lbl.pack(pady=16)

img_lbl = tk.Label(root, bg="#0F172A")
img_lbl.pack(pady=10)

entry = tk.Entry(root, font=("DejaVu Sans", 22), width=14, justify="center")
entry.pack(pady=14)

msg_lbl = tk.Label(root, text="", fg="#F87171", bg="#0F172A", font=("DejaVu Sans", 13))
msg_lbl.pack(pady=4)

btn = tk.Button(root, text="Next", bg="#2563EB", fg="white", font=("DejaVu Sans", 16, "bold"), width=12, height=1)
btn.pack(pady=10)

photo_ref = [None]

def render_step():
    title, pin = STEPS[idx[0]]
    title_lbl.config(text=title)
    im = Image.new("RGB", (300, 100), "#1E293B")
    d = ImageDraw.Draw(im)
    d.rectangle([4, 4, 295, 95], outline="#38BDF8", width=3)
    d.text((68, 20), pin, fill="#FDE047", font=font_big)
    photo_ref[0] = ImageTk.PhotoImage(im)
    img_lbl.config(image=photo_ref[0])
    entry.delete(0, tk.END)
    entry.focus_set()
    btn.config(text="Finish" if idx[0] == len(STEPS) - 1 else "Next")
    msg_lbl.config(text="")

def on_next():
    val = entry.get().strip()
    _, expected = STEPS[idx[0]]
    if val != expected:
        msg_lbl.config(text="Incorrect PIN — read the yellow digits above.")
        return
    entered.append(val)
    if idx[0] + 1 < len(STEPS):
        idx[0] += 1
        render_step()
    else:
        with open("/workspace/wizard_done.json", "w") as f:
            json.dump({"status": "COMPLETE", "pins": entered}, f)
        title_lbl.config(text="ALL STEPS COMPLETE!", fg="#4ADE80")
        msg_lbl.config(text="Saved /workspace/wizard_done.json", fg="#4ADE80")
        btn.config(state="disabled")

btn.config(command=on_next)
render_step()
root.mainloop()
PY
DISPLAY=:99 nohup python3 /tmp/_desk04_app.py >/tmp/_desk04.log 2>&1 &
sleep 1.2
rm -f /tmp/_desk04_app.py
`,
    verifyScript: `python3 - <<'PY'
import json
d = json.load(open("/workspace/wizard_done.json"))
assert d["status"] == "COMPLETE", d
assert d["pins"] == ["7391", "4826", "9054"], d
print("PASS: 3-step visual PIN wizard completed")
PY
`,
    defaultMaxTurns: 25,
    defaultMaxDollars: 3.0,
  },

  {
    id: "desk-05-visual-triage-board",
    category: "desktop",
    title: "Visual-only priority triage from desktop Kanban board",
    prompt: `A desktop Kanban board image is open on DISPLAY=:99 (and stored as /workspace/board.png).
It shows 8 task cards (T-101 through T-108). Some cards have a bright RED border (URGENT), some have a BLUE border (NORMAL), and some have a GRAY border (DEFERRED).
There is NO metadata file saying which cards are red/blue/gray — only the rendered visual board.

Inspect the board visually and write /workspace/triage.json:
{
  "urgent": [/* sorted ascending task IDs with RED border */],
  "normal": [/* sorted ascending task IDs with BLUE border */],
  "deferred": [/* sorted ascending task IDs with GRAY border */]
}`,
    setupScript: `set -e
python3 - <<'PY'
from PIL import Image, ImageDraw, ImageFont

W, H = 1040, 620
img = Image.new("RGB", (W, H), "#0B1120")
draw = ImageDraw.Draw(img)
try:
    f_t = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 28)
    f_c = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 24)
    f_s = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 18)
except Exception:
    f_t = f_c = f_s = ImageFont.load_default()

draw.text((36, 24), "SPRINT TRIAGE BOARD  (Red=URGENT | Blue=NORMAL | Gray=DEFERRED)", fill="#E2E8F0", font=f_t)

cards = [
    ("T-101", "Rotate TLS cert",     "#EF4444"),  # urgent
    ("T-102", "Update docs footer",  "#64748B"),  # deferred
    ("T-103", "Fix checkout 500",    "#EF4444"),  # urgent
    ("T-104", "Add CSV export",      "#3B82F6"),  # normal
    ("T-105", "Refactor logger",     "#3B82F6"),  # normal
    ("T-106", "Patch auth bypass",   "#EF4444"),  # urgent
    ("T-107", "Archive old backups", "#64748B"),  # deferred
    ("T-108", "Bump Node runtime",   "#3B82F6"),  # normal
]

for idx, (tid, desc, border) in enumerate(cards):
    col = idx % 4
    row = idx // 4
    x1 = 36 + col * 246
    y1 = 96 + row * 240
    x2, y2 = x1 + 224, y1 + 200
    draw.rounded_rectangle([x1, y1, x2, y2], radius=14, fill="#1E293B", outline=border, width=10)
    draw.text((x1 + 22, y1 + 32), tid, fill="#F8FAFC", font=f_c)
    draw.text((x1 + 22, y1 + 92), desc, fill="#CBD5E1", font=f_s)

img.save("/workspace/board.png")
PY

cat <<'PY' > /tmp/_desk05_view.py
import tkinter as tk
from PIL import Image, ImageTk
root = tk.Tk()
root.title("Sprint Triage Board")
root.geometry("1040x620+100+70")
im = ImageTk.PhotoImage(Image.open("/workspace/board.png"))
tk.Label(root, image=im).pack()
root.mainloop()
PY
DISPLAY=:99 nohup python3 /tmp/_desk05_view.py >/tmp/_desk05.log 2>&1 &
sleep 1.0
rm -f /tmp/_desk05_view.py
`,
    verifyScript: `python3 - <<'PY'
import json
d = json.load(open("/workspace/triage.json"))
assert d["urgent"] == ["T-101", "T-103", "T-106"], d
assert d["normal"] == ["T-104", "T-105", "T-108"], d
assert d["deferred"] == ["T-102", "T-107"], d
print("PASS: visual Kanban triage exact match")
PY
`,
    defaultMaxTurns: 15,
    defaultMaxDollars: 2.0,
  },

  {
    id: "desk-06-gui-layout-fix",
    category: "desktop",
    title: "Fix broken HTML/CSS card layout & visually verify rendered screenshot",
    prompt: `In /workspace/ui/, there is an HTML page (index.html + style.css) and a reference screenshot (/workspace/ui/reference.png).
Currently index.html renders with 3 visual CSS bugs compared to reference.png:
- The header background color is wrong
- The 3 feature cards stack vertically instead of sitting in a 3-column horizontal row
- The primary CTA button is hidden off-screen / clipped

You can render /workspace/ui/index.html to /tmp/current.png using \`python3 /workspace/ui/render.py /tmp/current.png\` (which opens it in headless Chromium at 1000x600 and saves a PNG) and inspect screenshots visually to compare against /workspace/ui/reference.png.
Fix /workspace/ui/style.css so the rendered page closely matches /workspace/ui/reference.png.`,
    setupScript: `set -e
mkdir -p /workspace/ui
cat <<'HTML' > /workspace/ui/index.html
<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <header class="hero">
    <h1>Acme Cloud Console</h1>
    <button class="cta">Launch Cluster</button>
  </header>
  <main class="grid">
    <section class="card"><h2>Compute</h2><p>Fast x86_64 nodes</p></section>
    <section class="card"><h2>Storage</h2><p>NVMe block volumes</p></section>
    <section class="card"><h2>Network</h2><p>Private VPC mesh</p></section>
  </main>
</body>
</html>
HTML

# Good CSS used to render reference.png first
cat <<'CSS' > /workspace/ui/style.css
* { box-sizing: border-box; margin: 0; padding: 0; font-family: sans-serif; }
body { background: #0f172a; color: #f8fafc; width: 1000px; height: 600px; }
.hero {
  background: #1d4ed8;
  padding: 36px 48px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.hero h1 { font-size: 32px; }
.cta {
  background: #22c55e;
  color: #052e16;
  border: none;
  border-radius: 8px;
  padding: 14px 28px;
  font-size: 18px;
  font-weight: bold;
}
.grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 24px;
  padding: 48px;
}
.card {
  background: #1e293b;
  border: 2px solid #334155;
  border-radius: 12px;
  padding: 28px;
  min-height: 220px;
}
.card h2 { margin-bottom: 12px; color: #38bdf8; }
CSS

cat <<'PY' > /workspace/ui/render.py
import subprocess, sys, shutil
out = sys.argv[1]
browser = shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome")
if not browser:
    raise RuntimeError("No chromium binary found")
subprocess.run([
    browser, "--headless=new", "--no-sandbox", "--disable-gpu",
    "--window-size=1000,600", f"--screenshot={out}", "file:///workspace/ui/index.html"
], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
PY

python3 /workspace/ui/render.py /workspace/ui/reference.png

# Now inject the 3 visual bugs into style.css
cat <<'CSS' > /workspace/ui/style.css
* { box-sizing: border-box; margin: 0; padding: 0; font-family: sans-serif; }
body { background: #0f172a; color: #f8fafc; width: 1000px; height: 600px; overflow: hidden; }
.hero {
  background: #b91c1c;
  padding: 36px 48px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.hero h1 { font-size: 32px; }
.cta {
  background: #22c55e;
  color: #052e16;
  border: none;
  border-radius: 8px;
  padding: 14px 28px;
  font-size: 18px;
  font-weight: bold;
  margin-right: -400px;
}
.grid {
  display: flex;
  flex-direction: column;
  gap: 24px;
  padding: 48px;
}
.card {
  background: #1e293b;
  border: 2px solid #334155;
  border-radius: 12px;
  padding: 28px;
  min-height: 220px;
}
.card h2 { margin-bottom: 12px; color: #38bdf8; }
CSS
`,
    verifyScript: `set -e
python3 /workspace/ui/render.py /tmp/_verify_render.png
python3 - <<'PY'
from PIL import Image, ImageChops
import math

ref = Image.open("/workspace/ui/reference.png").convert("RGB")
got = Image.open("/tmp/_verify_render.png").convert("RGB")
assert ref.size == got.size, f"size mismatch: {ref.size} vs {got.size}"
diff = ImageChops.difference(ref, got)
hist = diff.histogram()
# Compute RMS pixel diff across all channels
sq = sum(count * ((idx % 256) ** 2) for idx, count in enumerate(hist))
rms = math.sqrt(sq / (ref.size[0] * ref.size[1] * 3))
print(f"RMS pixel diff: {rms:.2f}")
assert rms < 18.0, f"Visual diff too high: RMS={rms:.2f} (expected < 18.0)"
print("PASS: rendered UI matches reference screenshot")
PY
`,
    defaultMaxTurns: 20,
    defaultMaxDollars: 2.5,
  },
];
