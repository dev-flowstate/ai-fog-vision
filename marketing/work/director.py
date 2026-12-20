"""Compose the AI Fog Vision promo ad: title cards, logo reveal, hero wipe, product montage, end card."""

import json
import subprocess
import sys
from collections import deque
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

W, H, FPS, XF = 1920, 1080, 30, 10
WORK = Path(r"E:\Smog sceener\marketing\work")
OUT = Path(r"E:\Smog sceener\marketing\ai-fog-vision-ad.mp4")
POSTER = Path(r"E:\Smog sceener\marketing\ai-fog-vision-poster.jpg")
F = r"C:\Windows\Fonts"
SEMI, LIGHT, TECH, BOLD = f"{F}\\seguisb.ttf", f"{F}\\segoeuil.ttf", f"{F}\\bahnschrift.ttf", f"{F}\\segoeuib.ttf"
BG = (8, 6, 5)  # BGR near-black
WHITE, BLUE, LIME, MUTED = (250, 246, 244), (255, 64, 35), (60, 255, 216), (163, 147, 138)


def ease(x):
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 3


def text_layer(text, font, size, color, tracking=0):
    f = ImageFont.truetype(font, size)
    widths = [f.getbbox(c)[2] - f.getbbox(c)[0] if c != " " else size * 0.28 for c in text]
    asc, desc = f.getmetrics()
    tw = int(sum(f.getlength(c) for c in text) + tracking * (len(text) - 1)) + 8
    img = Image.new("RGBA", (max(tw, 1), asc + desc + 8), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    x = 4
    for c in text:
        d.text((x, 2), c, font=f, fill=(color[2], color[1], color[0], 255))
        x += f.getlength(c) + tracking
    arr = np.array(img)
    return arr[..., [2, 1, 0]].astype(np.float32), arr[..., 3].astype(np.float32) / 255.0


def paste(frame, layer, x, y, alpha=1.0):
    rgb, a = layer
    h, w = a.shape
    x, y = int(x), int(y)
    x0, y0, x1, y1 = max(0, x), max(0, y), min(W, x + w), min(H, y + h)
    if x1 <= x0 or y1 <= y0 or alpha <= 0:
        return
    sa = a[y0 - y:y1 - y, x0 - x:x1 - x, None] * alpha
    roi = frame[y0:y1, x0:x1].astype(np.float32)
    frame[y0:y1, x0:x1] = (roi * (1 - sa) + rgb[y0 - y:y1 - y, x0 - x:x1 - x] * sa).astype(np.uint8)


def centered(layer, y, alpha, frame, dy=0):
    paste(frame, layer, (W - layer[1].shape[1]) / 2, y + dy, alpha)


# drifting fog texture for title cards
rng = np.random.default_rng(7)
fog_tex = cv2.resize(rng.random((60, 220)).astype(np.float32), (W * 2, H), interpolation=cv2.INTER_CUBIC)
fog_tex = cv2.GaussianBlur(fog_tex, (0, 0), 60)
fog_tex = (fog_tex - fog_tex.min()) / (fog_tex.max() - fog_tex.min())
vign = np.clip(1.15 - np.hypot(*np.meshgrid(np.linspace(-1, 1, W), np.linspace(-1, 1, H))) * 0.55, 0.5, 1.0)[..., None].astype(np.float32)


def dark_bg(i, fog=0.14):
    f = np.empty((H, W, 3), np.float32)
    f[:] = BG
    if fog:
        off = int(i * 2.2) % W
        a = fog_tex[:, off:off + W, None] * fog
        f = f * (1 - a) + 205 * a
    return (f * vign).astype(np.uint8)


def logo_mark(frame, cx, cy, size, t):
    """2x2 square mark (ink, blue, lime, ink) appearing square by square."""
    gap = max(3, size // 14)
    s = (size - gap) // 2
    cols = [(240, 240, 240), BLUE, LIME, (240, 240, 240)]
    for k, (dx, dy) in enumerate(((0, 0), (1, 0), (0, 1), (1, 1))):
        p = ease((t - k * 0.08) / 0.3)
        if p <= 0:
            continue
        ss = int(s * (0.6 + 0.4 * p))
        x = int(cx - size / 2 + dx * (s + gap) + (s - ss) / 2)
        y = int(cy - size / 2 + dy * (s + gap) + (s - ss) / 2)
        layer = frame[y:y + ss, x:x + ss].astype(np.float32)
        frame[y:y + ss, x:x + ss] = (layer * (1 - p) + np.array(cols[k], np.float32) * p).astype(np.uint8)


# ---------------- segments ----------------
def card(lines, dur, fog=0.14, hold_fade=True):
    """lines: list of (text, font, size, color, y, delay, tracking)."""
    layers = [(text_layer(t, f, s, c, tr), y, d) for t, f, s, c, y, d, tr in lines]
    n = int(dur * FPS)

    def gen():
        for i in range(n):
            fr = dark_bg(i, fog)
            tsec = i / FPS
            for layer, y, d in layers:
                p = ease((tsec - d) / 0.7)
                centered(layer, y, p, fr, dy=(1 - p) * 26)
            yield fr
    return n, gen


def logo_segment(dur):
    title = text_layer("AI FOG VISION", SEMI, 150, WHITE, tracking=14)
    tag = text_layer("See through fog.", LIGHT, 58, LIME)
    n = int(dur * FPS)

    def gen():
        for i in range(n):
            t = i / FPS
            fr = dark_bg(i, 0.10)
            logo_mark(fr, W // 2, 330, 150, t)
            p = ease((t - 0.45) / 0.8)
            centered(title, 450, p, fr, dy=(1 - p) * 30)
            q = ease((t - 1.1) / 0.8)
            centered(tag, 650, q, fr)
            yield fr
    return n, gen


def caption_layers(label, headline):
    return text_layer(label, TECH, 30, LIME, tracking=6), text_layer(headline, SEMI, 64, WHITE)


def hero_segment(dur):
    fog = cv2.imread(str(WORK / "hero_foggy.png"))
    enh = cv2.imread(str(WORK / "hero_enh.png"))
    caps = [(0.3, 3.0, caption_layers("01 — HAZE REMOVAL", "Physics-based fog removal.")),
            (3.2, dur, caption_layers("02 — LANE CONFIDENCE", "Lanes drawn only where they are."))]
    shade = np.zeros((H, W, 1), np.float32)
    shade[:420] = np.linspace(0.75, 0, 420)[:, None, None]
    n = int(dur * FPS)

    def gen():
        for i in range(n):
            t = i / FPS
            z = 1.0 + 0.05 * t / dur
            M = cv2.getRotationMatrix2D((W / 2, H * 0.62), 0, z)
            a = cv2.warpAffine(fog, M, (W, H))
            b = cv2.warpAffine(enh, M, (W, H))
            edge = int(W * ease((t - 0.9) / 2.4))
            fr = a.copy()
            fr[:, :edge] = b[:, :edge]
            if 0 < edge < W:
                cv2.line(fr, (edge, 0), (edge, H), (60, 255, 216), 4, cv2.LINE_AA)
            fr = (fr.astype(np.float32) * (1 - shade)).astype(np.uint8)
            for t0, t1, (lab, head) in caps:
                p = ease((t - t0) / 0.6) * (1 - ease((t - (t1 - 0.4)) / 0.4) if t1 < dur else 1)
                paste(fr, lab, 110, 96 + (1 - p) * 16, p)
                paste(fr, head, 106, 140 + (1 - p) * 16, p)
            yield fr
    return n, gen


WIN_W, WIN_H = 1520, 855
WIN_X, WIN_Y = (W - WIN_W) // 2, 190
mask = np.zeros((WIN_H, WIN_W), np.uint8)
cv2.rectangle(mask, (18, 0), (WIN_W - 18, WIN_H), 255, -1)
cv2.rectangle(mask, (0, 18), (WIN_W, WIN_H - 18), 255, -1)
for cx, cy in ((18, 18), (WIN_W - 18, 18), (18, WIN_H - 18), (WIN_W - 18, WIN_H - 18)):
    cv2.circle(mask, (cx, cy), 18, 255, -1, cv2.LINE_AA)
mask_f = (mask.astype(np.float32) / 255)[..., None]
glow = np.zeros((H, W), np.float32)
cv2.rectangle(glow, (WIN_X, WIN_Y), (WIN_X + WIN_W, WIN_Y + WIN_H), 1.0, -1)
glow = cv2.GaussianBlur(glow, (0, 0), 40)[..., None] * 0.35


def clip_segment(name, start, dur, label, headline):
    cap = cv2.VideoCapture(str(WORK / "clips" / f"{name}.mp4"))
    cap.set(cv2.CAP_PROP_POS_FRAMES, int(start * FPS))
    lab, head = caption_layers(label, headline)
    n = int(dur * FPS)

    def gen():
        last = None
        for i in range(n):
            ok, src = cap.read()
            if ok:
                last = src
            src = last if last is not None else np.full((H, W, 3), 240, np.uint8)
            t = i / FPS
            z = 1.0 + 0.045 * t / dur
            cw, ch = int(W / z), int(H / z)
            x0, y0 = (W - cw) // 2, (H - ch) // 2
            win = cv2.resize(src[y0:y0 + ch, x0:x0 + cw], (WIN_W, WIN_H), interpolation=cv2.INTER_AREA).astype(np.float32)
            fr = dark_bg(i, 0.06).astype(np.float32)
            fr = fr * (1 - glow) + np.array(BLUE, np.float32) * glow
            roi = fr[WIN_Y:WIN_Y + WIN_H, WIN_X:WIN_X + WIN_W]
            fr[WIN_Y:WIN_Y + WIN_H, WIN_X:WIN_X + WIN_W] = roi * (1 - mask_f) + win * mask_f
            fr = fr.astype(np.uint8)
            p = ease(t / 0.6)
            paste(fr, lab, WIN_X + 4, 62 + (1 - p) * 14, p)
            paste(fr, head, WIN_X, 96 + (1 - p) * 14, p)
            yield fr
    return n, gen


def features_segment(dur):
    items = ["Haze removal", "Lane confidence", "Object detection", "Fog monitoring"]
    rows = [(text_layer(f"0{k + 1}", TECH, 44, LIME, tracking=4), text_layer(s, SEMI, 96, WHITE)) for k, s in enumerate(items)]
    sub = text_layer("Runs on any CPU. Scales to GPU.", LIGHT, 50, MUTED)
    n = int(dur * FPS)

    def gen():
        for i in range(n):
            t = i / FPS
            fr = dark_bg(i, 0.08)
            for k, (num, txt) in enumerate(rows):
                p = ease((t - 0.18 * k) / 0.55)
                y = 190 + k * 150
                paste(fr, num, 470 - (1 - p) * 40, y + 32, p)
                paste(fr, txt, 580 - (1 - p) * 40, y, p)
            q = ease((t - 1.1) / 0.7)
            paste(fr, sub, 584, 830, q)
            yield fr
    return n, gen


def end_segment(dur):
    title = text_layer("AI Fog Vision", SEMI, 120, WHITE)
    tag = text_layer("See through fog.", LIGHT, 60, LIME)
    url = text_layer("github.com/dev-flowstate/ai-fog-vision", TECH, 34, MUTED, tracking=2)
    safe = text_layer("Driving-awareness aid. Not a certified ADAS. Always drive to the conditions.", LIGHT, 28, MUTED)
    n = int(dur * FPS)

    def gen():
        for i in range(n):
            t = i / FPS
            fr = dark_bg(i, 0.12)
            logo_mark(fr, W // 2, 330, 120, t)
            p = ease((t - 0.3) / 0.7)
            centered(title, 430, p, fr, dy=(1 - p) * 24)
            centered(tag, 600, ease((t - 0.7) / 0.7), fr)
            centered(url, 760, ease((t - 1.1) / 0.7), fr)
            centered(safe, 960, ease((t - 1.3) / 0.7) * 0.9, fr)
            yield fr
    return n, gen


def build():
    marks = {r["name"]: r["marks"] for r in json.loads((WORK / "clips" / "marks.json").read_text())}

    def m(name, key, default=0.0):
        return marks.get(name, {}).get(key, default)

    segs = [
        card([("Fog hides the road.", SEMI, 110, WHITE, 470, 0.2, 0)], 3.0),
        card([("What if you could", LIGHT, 92, WHITE, 400, 0.1, 0), ("see through it?", SEMI, 110, LIME, 520, 0.45, 0)], 2.8),
        logo_segment(3.6),
        hero_segment(6.2),
        clip_segment("overview", m("overview", "start"), 4.2, "ONE PLATFORM", "Image. Video. Live camera."),
        clip_segment("live", m("live", "start"), 4.5, "LIVE CAMERA", "Real inference. Measured latency."),
        clip_segment("image", m("image", "start"), 4.2, "IMAGE ANALYSIS", "Before and after, pixel for pixel."),
        clip_segment("lanes", m("lanes", "start"), 3.6, "LANE ASSISTANCE", "Confidence you can see."),
        clip_segment("live", m("live", "split_end") + 2.0, 3.3, "VISIBILITY MONITOR", "Fog severity at a glance."),
        clip_segment("lab", m("lab", "start"), 3.6, "VISION LAB", "Every metric, measured."),
        features_segment(3.6),
        end_segment(4.6),
    ]
    total = sum(n for n, _ in segs) - XF * (len(segs) - 1)
    hit = (segs[0][0] + segs[1][0] - 2 * XF) / FPS + 0.45
    subprocess.run([sys.executable, str(WORK / "music.py"), str(WORK / "music.wav"), f"{total / FPS + 0.5:.2f}", f"{hit:.2f}"], check=True)

    ff = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H}", "-r", str(FPS),
                           "-i", "-", "-i", str(WORK / "music.wav"), "-map", "0:v", "-map", "1:a", "-c:v", "libx264",
                           "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
                           "-shortest", "-movflags", "+faststart", str(OUT)], stdin=subprocess.PIPE)
    tail: deque = deque()
    written = 0
    poster_at = segs[0][0] + segs[1][0] + segs[2][0] + int(4.6 * FPS) - 3 * XF
    for si, (n, gen) in enumerate(segs):
        for i, fr in enumerate(gen()):
            if si > 0 and i < XF and tail:
                a = (i + 1) / (XF + 1)
                fr = cv2.addWeighted(tail.popleft(), 1 - a, fr, a, 0)
            if si < len(segs) - 1 and i >= n - XF:
                tail.append(fr)
                continue
            if written == poster_at:
                cv2.imwrite(str(POSTER), fr, [cv2.IMWRITE_JPEG_QUALITY, 92])
            ff.stdin.write(fr.tobytes())
            written += 1
        print(f"segment {si} done, frames written {written}", flush=True)
    ff.stdin.close()
    ff.wait()
    print("wrote", OUT, written, "frames", written / FPS, "s")


if __name__ == "__main__":
    build()
