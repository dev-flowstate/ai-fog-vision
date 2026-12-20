"""1600x1000 cover image: brand panel + real night-fog before/after processed by the current pipeline."""

import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from app.config import Settings  # noqa: E402
from app.inference.pipeline import PipelineOptions, VisionPipeline, render_overlays  # noqa: E402

W, H = 1600, 1000
INK, BLUE, LIME, WHITE, MUTED = (11, 11, 11), (35, 64, 255), (216, 255, 60), (245, 245, 240), (150, 155, 165)
FONTS = Path("C:/Windows/Fonts")
bold = lambda s: ImageFont.truetype(str(FONTS / "bahnschrift.ttf"), s)  # noqa: E731
semi = lambda s: ImageFont.truetype(str(FONTS / "seguisb.ttf"), s)  # noqa: E731
reg = lambda s: ImageFont.truetype(str(FONTS / "segoeui.ttf"), s)  # noqa: E731

# Real frame (windshield crop of the night-fog clip), processed with temporal smoothing.
cap = cv2.VideoCapture(str(ROOT / "testdata/real-fog/cropped/fog_car_02_windshield.mp4"))
p = VisionPipeline(Settings(_env_file=None))
opts = PipelineOptions(smog=False, calibration={"horizon": 0.72, "bottom": 0.98, "top_width": 0.25, "bottom_width": 1.1})
session = p.new_session()
frame = enhanced = result = None
for i in range(int(3.2 * 30)):
    ok, f = cap.read()
    if not ok:
        break
    if i >= 60:  # warm up temporal state on the 2 s before the chosen frame
        frame = f
        enhanced, result = p.process(f, opts, session)
annotated = render_overlays(enhanced, {**result, "visibility": None, "lanes": None})  # cover: objects only


def to_pil(bgr, w, h):
    return Image.fromarray(cv2.cvtColor(cv2.resize(bgr, (w, h), interpolation=cv2.INTER_CUBIC), cv2.COLOR_BGR2RGB))


canvas = Image.new("RGB", (W, H), INK)
# Soft blurred backdrop from the real footage
bg = to_pil(enhanced, W, H).filter(ImageFilter.GaussianBlur(40))
canvas = Image.blend(canvas, bg, 0.35)
d = ImageDraw.Draw(canvas)

# Before / after panel (right)
pw, ph = 860, 772
px, py = W - pw - 70, 110
half = pw // 2
after = to_pil(annotated, pw, ph).crop((0, 0, half, ph))
before = to_pil(frame, pw, ph).crop((half, 0, pw, ph))
canvas.paste(after, (px, py))
canvas.paste(before, (px + half, py))
d.rectangle((px - 2, py - 2, px + pw + 1, py + ph + 1), outline=WHITE, width=2)
d.rectangle((px + half - 2, py, px + half + 2, py + ph), fill=LIME)
for text, x in (("AI FOG VISION", px + 16), ("REAL NIGHT FOG", px + half + 16)):
    tw = d.textlength(text, font=semi(20))
    d.rectangle((x - 8, py + 14, x + tw + 8, py + 48), fill=INK)
    d.text((x, py + 16), text, font=semi(20), fill=WHITE if "REAL" in text else LIME)
cap_text = "Real dashcam footage, processed by AI Fog Vision"
d.text((px, py + ph + 14), cap_text, font=reg(20), fill=MUTED)

# Brand panel (left)
x0 = 70
for (dx, dy), c in zip(((0, 0), (34, 0), (0, 34), (34, 34)), (WHITE, BLUE, LIME, WHITE)):
    d.rectangle((x0 + dx, 110 + dy, x0 + dx + 28, 110 + dy + 28), fill=c)
d.text((x0, 190), "AI FOG", font=bold(104), fill=WHITE)
d.text((x0, 300), "VISION", font=bold(104), fill=WHITE)
d.rectangle((x0 + 392, 388, x0 + 452, 400), fill=BLUE)
d.text((x0, 440), "See the road", font=semi(46), fill=LIME)
d.text((x0, 496), "through fog.", font=semi(46), fill=LIME)
features = ["Haze removal for day and night", "Lane boundaries with confidence", "Vehicle & pedestrian detection",
            "Live camera, image and video"]
for i, feat in enumerate(features):
    y = 600 + i * 52
    d.rectangle((x0, y + 12, x0 + 12, y + 24), fill=BLUE)
    d.text((x0 + 28, y), feat, font=reg(30), fill=WHITE)
d.text((x0, 880), "ai-fog-vision.vercel.app", font=semi(26), fill=WHITE)
d.text((x0, 920), "Driving-awareness aid. Not a certified ADAS.", font=reg(19), fill=MUTED)

out = ROOT / "marketing/ai-fog-vision-cover.png"
canvas.save(out, optimize=True)
print("saved", out, canvas.size, "objects:", result["object_counts"], "fog:", result["visibility"]["label"])
