"""Render the hero before/after frames with the current backend pipeline (synthetic scene only)."""

import sys

import cv2

sys.path.insert(0, r"E:\Smog sceener\backend")
from app.config import Settings  # noqa: E402
from app.inference.pipeline import PipelineOptions, VisionPipeline, render_overlays  # noqa: E402
from app.lab.synthetic import add_fog, ground_plane_depth, road_scene  # noqa: E402

W, H = 1920, 1080
clear, _ = road_scene(W, H, seed=21, curve=0.22)
foggy = add_fog(clear, ground_plane_depth(H, W), 60.0)
p = VisionPipeline(Settings(_env_file=None))
enh, res = p.process(foggy, PipelineOptions(smog=False))
res["visibility"] = None  # no burned-in HUD; the ad has its own captions
out = render_overlays(enh, res)
cv2.imwrite(r"E:\Smog sceener\marketing\work\hero_foggy.png", foggy)
cv2.imwrite(r"E:\Smog sceener\marketing\work\hero_enh.png", out)
print("hero", res["lanes"]["status"], res["dehaze"])
