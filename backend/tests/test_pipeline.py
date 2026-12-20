"""Unit tests for the vision modules, using synthetic fog with known ground truth."""

from pathlib import Path

import cv2
import numpy as np
import pytest
from skimage.metrics import structural_similarity

from app.inference import visibility
from app.inference.dehaze import Dehazer
from app.inference.detector import ObjectDetector
from app.inference.lanes import LaneCalibration, LaneDetector
from app.lab import metrics
from app.lab.synthetic import FOG_VISIBILITY_M, add_fog, ground_plane_depth, road_scene, synthetic_set

ASSETS = Path(__file__).parent / "assets"
MODEL = Path(__file__).parents[1] / "models" / "yolo11n.onnx"


@pytest.fixture(scope="module")
def scene():
    clear, mask = road_scene(seed=11)
    return clear, mask, ground_plane_depth(540, 960)


def test_dehaze_preserves_shape_and_type(scene):
    clear, _, depth = scene
    out, info = Dehazer()(add_fog(clear, depth, 90.0))
    assert out.shape == clear.shape and out.dtype == np.uint8
    assert 0 < info["mean_transmission"] < 1


@pytest.mark.parametrize("cat", ["dense", "very_dense"])
def test_dehaze_improves_psnr_in_dense_fog(cat):
    gains = []
    for s in synthetic_set(n_scenes=4, seed=321):
        if s["category"] != cat:
            continue
        hi = visibility.assess(s["image"])["haze_index"]
        out, _ = Dehazer()(s["image"], haze_index=hi)
        gains.append(metrics.psnr(s["reference"], out) - metrics.psnr(s["reference"], s["image"]))
    assert np.mean(gains) > 0.5, gains


def test_auto_strength_leaves_clear_images_mostly_untouched(scene):
    clear, _, _ = scene
    hi = visibility.assess(clear)["haze_index"]
    out, info = Dehazer()(clear, haze_index=hi)
    assert info["strength"] < 0.5
    assert metrics.psnr(clear, out) > 22


def test_haze_index_increases_with_fog_density(scene):
    clear, _, depth = scene
    indices = [visibility.assess(add_fog(clear, depth, v))["haze_index"] for v in FOG_VISIBILITY_M.values()]
    assert indices == sorted(indices), indices
    assert indices[-1] - indices[0] > 40


def test_fog_classifier_held_out_accuracy():
    """Held-out synthetic seed (thresholds were fitted on other seeds). Reported, with a floor."""
    samples = list(synthetic_set(n_scenes=6, seed=555))
    correct = sum(visibility.assess(s["image"])["category"] == s["category"] for s in samples)
    assert correct / len(samples) >= 0.7


def test_low_light_flagged():
    dark = np.full((360, 640, 3), 15, np.uint8)
    v = visibility.assess(dark)
    assert v["low_light"] and v["confidence"] <= 0.5


def test_lanes_detected_on_clear_straight_road():
    img, mask = road_scene(seed=2, curve=0.0)
    res = LaneDetector().detect(img)
    assert res["status"] == "TRACKING"
    assert res["left"]["level"] == "high" and res["right"]["level"] == "high"
    assert res["corridor"] is not None
    m = metrics.lane_metrics(res, mask)
    # Both boundaries found, nothing spurious, and what is drawn lies on the true lines.
    assert (m["lane_tp"], m["lane_fp"], m["lane_fn"]) == (2, 0, 0)
    assert m["precision"] > 0.8
    # Recall is bounded by the road region (default horizon 0.60): far-field lane is not searched.
    assert m["recall"] > 0.5


def test_lanes_not_invented_on_featureless_road():
    road = np.full((540, 960, 3), 80, np.uint8)
    road[:240] = (200, 170, 140)
    res = LaneDetector().detect(road)
    assert res["status"] == "NOT_DETECTED"
    assert res["left"] is None and res["right"] is None and res["corridor"] is None


def test_lane_departure_requires_calibration():
    img, _ = road_scene(seed=2)
    assert LaneDetector().detect(img)["position"]["departure"] is None
    calibrated = LaneDetector(LaneCalibration(camera_centered=True)).detect(img)
    assert calibrated["position"]["departure"] in {"centered", "drifting_left", "drifting_right"}


def test_metric_curvature_only_with_calibration():
    img, _ = road_scene(seed=4, curve=0.5)
    assert LaneDetector().detect(img)["curvature"]["radius_m"] is None
    res = LaneDetector(LaneCalibration(bev_depth_m=30.0)).detect(img)
    if res["sanity"]["checked"] and res["sanity"]["ok"]:  # metric scale needs both boundaries
        assert res["curvature"]["calibrated"]


def _dim_night_fog(scene):
    clear, _, depth = scene
    fog = add_fog(clear, depth, 60.0).astype(np.float32)
    return np.clip(fog * 0.22, 0, 255).astype(np.uint8)  # night: same fog, a fraction of the light


def test_dehaze_does_not_darken_night_scenes(scene):
    night = _dim_night_fog(scene)
    out, info = Dehazer()(night, haze_index=visibility.assess(night)["haze_index"])
    assert out.mean() >= 0.9 * night.mean()  # real night clips lost 48-84% brightness before the fix
    assert info["strength"] < 0.5  # dim scenes get gentle dehazing (limits noise amplification)


def test_daytime_dehaze_keeps_physical_darkening(scene):
    clear, _, depth = scene
    fog = add_fog(clear, depth, 90.0)
    _, info = Dehazer()(fog, haze_index=visibility.assess(fog)["haze_index"])
    assert info["exposure_gain"] == 1.0


def test_auto_lane_source_switches_to_original_at_night(scene, tmp_path):
    from app.config import Settings
    from app.inference.pipeline import PipelineOptions, VisionPipeline

    p = VisionPipeline(Settings(_env_file=None, storage_dir=tmp_path))
    opts = PipelineOptions(objects=False, smog=False)
    clear, _, depth = scene
    _, day = p.process(add_fog(clear, depth, 90.0), opts)
    _, night = p.process(_dim_night_fog(scene), opts)
    assert day["lanes"]["source"] == "enhanced"
    assert night["lanes"]["source"] == "original"


def test_stream_lanes_need_confirmation():
    img, _ = road_scene(seed=2)
    det = LaneDetector()
    drawn = [bool(det.detect(img, temporal=True)["left"]) for _ in range(4)]
    assert drawn == [False, False, True, True]  # seen in 3 of the last 5 frames before drawing
    assert LaneDetector().detect(img)["left"] is not None  # single images are not delayed


def test_light_blobs_are_not_lanes():
    road = np.full((540, 960, 3), 40, np.uint8)
    for cx in (300, 650):  # two headlight-like glare blobs inside the road region
        cv2.circle(road, (cx, 440), 28, (250, 250, 250), -1)
    assert LaneDetector().detect(road)["status"] == "NOT_DETECTED"


def test_detector_finds_bus_and_people():
    det = ObjectDetector(MODEL, ["CPUExecutionProvider"])
    found, ms = det.detect(cv2.imread(str(ASSETS / "bus.jpg")))
    labels = [d["label"] for d in found]
    assert "bus" in labels and labels.count("person") >= 3
    assert all(0 <= v <= 1 for d in found for v in d["box"])
    assert ms > 0


def test_ssim_matches_reference_implementation(scene):
    clear, _, depth = scene
    fog = add_fog(clear, depth, 120.0)
    ours = metrics.ssim(clear, fog)
    ref = structural_similarity(cv2.cvtColor(clear, cv2.COLOR_BGR2GRAY), cv2.cvtColor(fog, cv2.COLOR_BGR2GRAY),
                                gaussian_weights=True, sigma=1.5, use_sample_covariance=False, data_range=255)
    assert abs(ours - ref) < 0.01


def test_average_precision_simple_cases():
    perfect = [{"confidence": 0.9, "tp": True}, {"confidence": 0.8, "tp": True}]
    assert metrics.average_precision(perfect, 2) == pytest.approx(1.0)
    half = [{"confidence": 0.9, "tp": True}]
    assert metrics.average_precision(half, 2) == pytest.approx(0.5)
    assert metrics.average_precision([], 0) is None


def test_yolo_label_parsing_rejects_bad_lines():
    assert metrics.parse_yolo_labels("2 0.5 0.5 0.2 0.2")[0]["label"] == "car"
    with pytest.raises(ValueError):
        metrics.parse_yolo_labels("2 0.5 0.5")
    with pytest.raises(ValueError):
        metrics.parse_yolo_labels("99 0.5 0.5 0.1 0.1")
