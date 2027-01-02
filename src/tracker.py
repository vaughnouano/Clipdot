"""
Lightweight, zero-bloat keyframed shape interpolation, NumPy ZNCC object tracking,
and cached RGBA shape overlay rendering for Clipdot Studio.

Uses only NumPy + Pillow + FFmpeg (no OpenCV / PyTorch / extra runtime bloat).
"""

from __future__ import annotations

import logging
import math
import subprocess
import threading
import time
from dataclasses import dataclass, field
from functools import lru_cache
import os
import textwrap
from pathlib import Path
from typing import Sequence

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from src.config import OUTPUT_HEIGHT, OUTPUT_WIDTH, SUBPROCESS_FLAGS, detect_hardware

logger = logging.getLogger(__name__)

VALID_SHAPE_KINDS: frozenset[str] = frozenset({"rect", "rounded", "ellipse"})

# Compact 9:16 analysis frame (1/4 of 1080x1920) for sub-second tracking
TRACK_W = 270
TRACK_H = 480

# Half-res RGBA overlay (1/2 of 1080x1920) upscaled smoothly in FFmpeg for 4x faster export
OVERLAY_W = 540
OVERLAY_H = 960


@dataclass(frozen=True)
class ShapeKeyframe:
    """A single timed keyframe in normalized 9:16 canvas coordinates (0..1)."""

    t: float
    x: float  # center X (0..1)
    y: float  # center Y (0..1)
    width: float  # fraction of canvas width (0.02..1.0)
    height: float  # fraction of canvas height (0.02..1.0)


@dataclass(frozen=True)
class ShapeTrackSpec:
    """A timed, customizable shape with optional keyframed motion path."""

    id: str
    label: str = "Shape"
    shape: str = "rect"  # "rect" | "rounded" | "ellipse"
    start_seconds: float = 0.0
    end_seconds: float = 5.0
    x: float = 0.5
    y: float = 0.5
    width: float = 0.28
    height: float = 0.14
    color: str = "#181715"
    opacity: float = 0.92
    border_color: str = "#FFFFFF"
    border_width: float = 0.0
    corner_radius: float = 0.22
    keyframes: tuple[ShapeKeyframe, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class OverlayKeyframe:
    """A single timed keyframe for text overlays (Hook Banners & Captions) in 9:16 normalized coords."""

    t: float
    x: float  # center X (0..1)
    y: float  # center Y (0..1)
    scale: float = 1.0


@dataclass(frozen=True)
class HookOverlaySpec:
    """A timed, optionally keyframed Hook Banner rendered in the unified RGBA overlay pass."""

    text: str
    start_seconds: float
    end_seconds: float
    style: str = "pill"  # "pill" | "dark" | "highlight" | "bold"
    x: float = 0.5
    y: float = 0.14
    scale: float = 1.0
    keyframes: tuple[OverlayKeyframe, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class CaptionWordCueSpec:
    """Single word timing inside a CaptionOverlaySpec."""

    word: str
    start: float
    end: float


@dataclass(frozen=True)
class CaptionRenderStyle:
    """Full visual styling for richly styled & keyframed RGBA captions."""

    font_name: str = "Arial Black"
    font_size: int = 76
    primary_color_hex: str = "#FFFFFF"
    highlight_color_hex: str = "#FFFF00"
    outline_color_hex: str = "#000000"
    shadow_color_hex: str = "#000000"
    outline_width: float = 7.0
    shadow_depth: float = 3.0
    bold: bool = True
    italic: bool = False
    text_case: str = "upper"  # "upper" | "normal" | "lower"
    active_word_highlight: bool = True
    box_enabled: bool = False
    box_color_hex: str = "#111111"
    box_opacity: float = 0.0
    box_radius: int = 18
    letter_spacing: float = 0.0


@dataclass(frozen=True)
class CaptionOverlaySpec:
    """A timed, optionally keyframed Caption phrase block rendered in the unified RGBA overlay pass."""

    text: str
    start_seconds: float
    end_seconds: float
    words: tuple[CaptionWordCueSpec, ...] = field(default_factory=tuple)
    x: float = 0.5
    y: float = 0.78
    scale: float = 1.0
    keyframes: tuple[OverlayKeyframe, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class TrackResult:
    """Result of lightweight ZNCC region or head tracking."""

    keyframes: list[ShapeKeyframe]
    sampled_frames: int
    confidence: float
    elapsed_ms: int
    detected_box: tuple[float, float, float, float] | None = None


def parse_hex_rgba(hex_color: str, opacity: float = 1.0) -> tuple[int, int, int, int]:
    """Convert `#RRGGBB` + `0..1` opacity into an `(R, G, B, A)` tuple."""
    raw = (hex_color or "#181715").strip().lstrip("#")
    if len(raw) == 3:
        raw = "".join(ch * 2 for ch in raw)
    if len(raw) != 6:
        raw = "181715"
    try:
        r = int(raw[0:2], 16)
        g = int(raw[2:4], 16)
        b = int(raw[4:6], 16)
    except ValueError:
        r, g, b = 24, 23, 21
    a = int(round(max(0.0, min(1.0, float(opacity))) * 255))
    return (r, g, b, a)


def interpolate_shape_at_time(
    spec: ShapeTrackSpec,
    t: float,
) -> tuple[float, float, float, float] | None:
    """Return `(x, y, width, height)` for `spec` at timeline second `t`, or None if inactive."""
    if t < spec.start_seconds - 1e-4 or t > spec.end_seconds + 1e-4:
        return None
    kfs = spec.keyframes
    if not kfs:
        return (spec.x, spec.y, spec.width, spec.height)
    if len(kfs) == 1 or t <= kfs[0].t:
        k = kfs[0]
        return (k.x, k.y, k.width, k.height)
    if t >= kfs[-1].t:
        k = kfs[-1]
        return (k.x, k.y, k.width, k.height)

    # Binary search for bracket [lo, hi]
    lo = 0
    hi = len(kfs) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if kfs[mid].t <= t:
            lo = mid
        else:
            hi = mid

    a = kfs[lo]
    b = kfs[hi]
    span = max(1e-6, b.t - a.t)
    u = max(0.0, min(1.0, (t - a.t) / span))
    return (
        a.x + (b.x - a.x) * u,
        a.y + (b.y - a.y) * u,
        a.width + (b.width - a.width) * u,
        a.height + (b.height - a.height) * u,
    )


def interpolate_overlay_at_time(
    *,
    start_seconds: float,
    end_seconds: float,
    default_x: float,
    default_y: float,
    default_scale: float,
    keyframes: Sequence[OverlayKeyframe],
    t: float,
) -> tuple[float, float, float] | None:
    """Return `(x, y, scale)` for a timed hook banner or caption at second `t`, or None if inactive."""
    if t < start_seconds - 1e-4 or t > end_seconds + 1e-4:
        return None
    if not keyframes:
        return (default_x, default_y, default_scale)
    if len(keyframes) == 1 or t <= keyframes[0].t:
        k = keyframes[0]
        return (k.x, k.y, k.scale)
    if t >= keyframes[-1].t:
        k = keyframes[-1]
        return (k.x, k.y, k.scale)

    lo = 0
    hi = len(keyframes) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if keyframes[mid].t <= t:
            lo = mid
        else:
            hi = mid
    a = keyframes[lo]
    b = keyframes[hi]
    span = max(1e-6, b.t - a.t)
    u = max(0.0, min(1.0, (t - a.t) / span))
    return (
        a.x + (b.x - a.x) * u,
        a.y + (b.y - a.y) * u,
        a.scale + (b.scale - a.scale) * u,
    )


def _compute_skin_probability_map(rgb_frame: np.ndarray) -> np.ndarray:
    """
    Compute a smooth [0..1] human skin/face probability map from an RGB uint8 frame
    using BT.601 YCbCr chromaticity (covers light, olive, tan, and deep skin tones).
    """
    r = rgb_frame[:, :, 0].astype(np.float32)
    g = rgb_frame[:, :, 1].astype(np.float32)
    b = rgb_frame[:, :, 2].astype(np.float32)

    y = 0.299 * r + 0.587 * g + 0.114 * b
    cb = 128.0 - 0.168736 * r - 0.331264 * g + 0.5 * b
    cr = 128.0 + 0.5 * r - 0.418688 * g - 0.081312 * b

    # Soft elliptical Gaussian in YCbCr skin cluster (Chai & Ngan broad skin range)
    d_cb = (cb - 103.0) / 19.0
    d_cr = (cr - 153.0) / 19.0
    prob = np.exp(-0.5 * (d_cb * d_cb + d_cr * d_cr))

    # Luminance + warm-channel validity gate (rejects pitch black, pure white, or blue/green backgrounds)
    valid = (y > 32.0) & (y < 245.0) & (r > b - 6.0) & (cr > 130.0) & (cb < 132.0)
    return (prob * valid.astype(np.float32)).astype(np.float32)


def detect_head_in_frame(rgb_frame: np.ndarray) -> tuple[float, float, float, float]:
    """
    Lightweight pure-NumPy head/face detector on a `9:16` RGB frame (`H, W, 3`).

    Combines YCbCr skin-tone likelihood + local facial feature edge contrast (eyes/brows/mouth)
    + natural upper-frame portrait prior via O(H*W) integral images.
    Returns normalized `(cx, cy, width, height)`.
    """
    fh, fw, _ = rgb_frame.shape
    if fh < 24 or fw < 24:
        return (0.5, 0.28, 0.28, 0.18)

    skin = _compute_skin_probability_map(rgb_frame)
    gray = (
        0.299 * rgb_frame[:, :, 0].astype(np.float32)
        + 0.587 * rgb_frame[:, :, 1].astype(np.float32)
        + 0.114 * rgb_frame[:, :, 2].astype(np.float32)
    ) / 255.0

    # Local gradient magnitude highlights facial features (eyes, nose, lips, hairline) vs flat beige walls
    gx = np.abs(np.diff(gray, axis=1, prepend=gray[:, :1]))
    gy = np.abs(np.diff(gray, axis=0, prepend=gray[:1, :]))
    edge = np.clip((gx + gy) * 4.0, 0.0, 1.0)

    # Integral images for O(1) multi-scale box sums
    skin_ii = np.pad(skin, ((1, 0), (1, 0)), mode="constant").cumsum(axis=0).cumsum(axis=1)
    edge_ii = np.pad(edge, ((1, 0), (1, 0)), mode="constant").cumsum(axis=0).cumsum(axis=1)

    best_score = 0.06  # minimum skin+feature evidence before overriding default portrait zone
    best_box = (0.5, 0.28, 0.28, 0.18)

    for w_frac in (0.20, 0.28, 0.38):
        bw = max(18, int(round(fw * w_frac)))
        bh = max(20, int(round(bw * 1.18)))
        if bw >= fw - 2 or bh >= fh - 2:
            continue
        out_h = fh - bh + 1
        out_w = fw - bw + 1
        area = float(bw * bh)

        skin_mean = (
            skin_ii[bh:, bw:] - skin_ii[:-bh, bw:] - skin_ii[bh:, :-bw] + skin_ii[:-bh, :-bw]
        ) / area
        edge_mean = (
            edge_ii[bh:, bw:] - edge_ii[:-bh, bw:] - edge_ii[bh:, :-bw] + edge_ii[:-bh, :-bw]
        ) / area

        # Soft upper-center head prior (heads typically sit in the top 10%..65% of 9:16 frames)
        cy_norm = (np.arange(out_h, dtype=np.float32)[:, None] + bh * 0.5) / float(fh)
        cx_norm = (np.arange(out_w, dtype=np.float32)[None, :] + bw * 0.5) / float(fw)
        y_prior = np.exp(-0.5 * ((cy_norm - 0.30) / 0.26) ** 2)
        x_prior = np.exp(-0.5 * ((cx_norm - 0.50) / 0.38) ** 2)
        prior = 0.45 + 0.55 * (y_prior * x_prior)

        score_map = skin_mean * (0.55 + 0.45 * np.minimum(1.0, edge_mean * 3.0)) * prior
        flat_idx = int(np.argmax(score_map))
        by, bx = divmod(flat_idx, out_w)
        sc = float(score_map[by, bx])
        if sc > best_score:
            best_score = sc
            best_box = (
                round(max(0.08, min(0.92, (bx + bw * 0.5) / fw)), 4),
                round(max(0.08, min(0.88, (by + bh * 0.5) / fh)), 4),
                round(bw / float(fw), 4),
                round(bh / float(fh), 4),
            )

    return best_box


def build_head_tracking_features(rgb_frames: np.ndarray) -> np.ndarray:
    """
    Build a hybrid `(N, H, W)` uint8 feature stack combining luminance structure (68%)
    with YCbCr skin-tone likelihood (32%) so head tracking stays locked through head turns & speech.
    """
    n_frames, fh, fw, _ = rgb_frames.shape
    out = np.empty((n_frames, fh, fw), dtype=np.uint8)
    for i in range(n_frames):
        rgb = rgb_frames[i]
        gray = (
            0.299 * rgb[:, :, 0].astype(np.float32)
            + 0.587 * rgb[:, :, 1].astype(np.float32)
            + 0.114 * rgb[:, :, 2].astype(np.float32)
        )
        skin = _compute_skin_probability_map(rgb) * 255.0
        out[i] = np.clip(0.68 * gray + 0.32 * skin, 0.0, 255.0).astype(np.uint8)
    return out


def _apply_anchor_offset_to_keyframes(
    kfs: Sequence[ShapeKeyframe],
    *,
    anchor: str,
    head_box: tuple[float, float, float, float],
    elem_x: float,
    elem_y: float,
) -> list[ShapeKeyframe]:
    """Shift tracked head/object center keyframes by the chosen attachment offset (`center|above|below|keep`)."""
    a = (anchor or "center").strip().lower()
    hx, hy, _hw, hh = head_box
    if a == "above":
        dx, dy = 0.0, -max(0.08, hh * 0.72)
    elif a == "below":
        dx, dy = 0.0, max(0.08, hh * 0.78)
    elif a == "keep":
        dx, dy = elem_x - hx, elem_y - hy
    else:
        return list(kfs)

    return [
        ShapeKeyframe(
            t=k.t,
            x=round(max(0.04, min(0.96, k.x + dx)), 4),
            y=round(max(0.04, min(0.96, k.y + dy)), 4),
            width=k.width,
            height=k.height,
        )
        for k in kfs
    ]


def _zncc_match_in_window(
    search: np.ndarray,
    template: np.ndarray,
    prior_cy: float,
    prior_cx: float,
) -> tuple[float, float, float]:
    """
    Fast FFT-accelerated Zero-Mean Normalized Cross-Correlation (ZNCC) in pure NumPy.

    Returns `(best_y, best_x, score)` where `(best_y, best_x)` is the top-left coordinate
    of the best template match inside `search` (with parabolic sub-pixel refinement).
    """
    sh, sw = search.shape
    th, tw = template.shape
    out_h = sh - th + 1
    out_w = sw - tw + 1
    if out_h <= 0 or out_w <= 0:
        return 0.0, 0.0, 0.0

    t_float = template.astype(np.float32, copy=False)
    t_zm = t_float - float(t_float.mean())
    t_norm = float(np.sqrt(np.sum(t_zm * t_zm)))
    if t_norm < 1e-3:
        return max(0.0, min(float(out_h - 1), prior_cy - th * 0.5)), max(
            0.0, min(float(out_w - 1), prior_cx - tw * 0.5)
        ), 0.0

    s_float = search.astype(np.float32, copy=False)

    # 2D cross-correlation via FFT (flip template instead of conjugate-shift bookkeeping)
    fft_h = 1 << (sh + th - 2).bit_length()
    fft_w = 1 << (sw + tw - 2).bit_length()
    corr_full = np.fft.irfft2(
        np.fft.rfft2(s_float, (fft_h, fft_w))
        * np.fft.rfft2(t_zm[::-1, ::-1], (fft_h, fft_w)),
        (fft_h, fft_w),
    )
    num = corr_full[th - 1 : th - 1 + out_h, tw - 1 : tw - 1 + out_w]

    # Exact local sum & sum-of-squares via padded 2D integral images (O(sh*sw))
    s_pad = np.pad(s_float, ((1, 0), (1, 0)), mode="constant")
    s2_pad = np.pad(s_float * s_float, ((1, 0), (1, 0)), mode="constant")
    ii = s_pad.cumsum(axis=0).cumsum(axis=1)
    ii2 = s2_pad.cumsum(axis=0).cumsum(axis=1)

    win_sum = ii[th:, tw:] - ii[:-th, tw:] - ii[th:, :-tw] + ii[:-th, :-tw]
    win_sq = ii2[th:, tw:] - ii2[:-th, tw:] - ii2[th:, :-tw] + ii2[:-th, :-tw]
    n_pix = float(th * tw)
    win_var = np.maximum(win_sq - (win_sum * win_sum) / n_pix, 1e-4)
    zncc = num / (np.sqrt(win_var) * t_norm + 1e-6)
    zncc = np.clip(zncc, -1.0, 1.0)

    # Mild spatial prior prevents jumping onto identical background patterns far away
    ys = np.arange(out_h, dtype=np.float32)[:, None] + th * 0.5
    xs = np.arange(out_w, dtype=np.float32)[None, :] + tw * 0.5
    diag = float(math.hypot(out_h, out_w)) + 1e-4
    dist = np.hypot(ys - prior_cy, xs - prior_cx) / diag
    score_map = zncc - 0.08 * dist

    flat_idx = int(np.argmax(score_map))
    by, bx = divmod(flat_idx, out_w)
    best_score = float(zncc[by, bx])

    # Parabolic sub-pixel refinement
    sub_y = float(by)
    sub_x = float(bx)
    if 0 < by < out_h - 1:
        y0, y1, y2 = float(score_map[by - 1, bx]), float(score_map[by, bx]), float(score_map[by + 1, bx])
        denom = y0 - 2.0 * y1 + y2
        if abs(denom) > 1e-6:
            sub_y += max(-0.5, min(0.5, 0.5 * (y0 - y2) / denom))
    if 0 < bx < out_w - 1:
        x0, x1, x2 = float(score_map[by, bx - 1]), float(score_map[by, bx]), float(score_map[by, bx + 1])
        denom = x0 - 2.0 * x1 + x2
        if abs(denom) > 1e-6:
            sub_x += max(-0.5, min(0.5, 0.5 * (x0 - x2) / denom))

    return sub_y, sub_x, best_score


def _rdp_simplify_keyframes(
    points: Sequence[ShapeKeyframe],
    epsilon: float = 0.0045,
    max_points: int = 48,
) -> list[ShapeKeyframe]:
    """Simplify dense tracked keyframes using Ramer-Douglas-Peucker while keeping endpoints."""
    if len(points) <= 2:
        return list(points)

    def _perp_dist(p: ShapeKeyframe, a: ShapeKeyframe, b: ShapeKeyframe) -> float:
        span = b.t - a.t
        if span <= 1e-6:
            return math.hypot(p.x - a.x, p.y - a.y)
        u = (p.t - a.t) / span
        ix = a.x + (b.x - a.x) * u
        iy = a.y + (b.y - a.y) * u
        return math.hypot(p.x - ix, p.y - iy)

    def _rdp(seq: Sequence[ShapeKeyframe], eps: float) -> list[ShapeKeyframe]:
        if len(seq) <= 2:
            return list(seq)
        a, b = seq[0], seq[-1]
        best_i = 0
        best_d = -1.0
        for i in range(1, len(seq) - 1):
            d = _perp_dist(seq[i], a, b)
            if d > best_d:
                best_d = d
                best_i = i
        if best_d > eps:
            left = _rdp(seq[: best_i + 1], eps)
            right = _rdp(seq[best_i:], eps)
            return left[:-1] + right
        return [a, b]

    eps = epsilon
    simplified = _rdp(points, eps)
    while len(simplified) > max_points and eps < 0.05:
        eps *= 1.35
        simplified = _rdp(points, eps)
    return simplified


def track_region_in_frames(
    frames: np.ndarray,
    timestamps: Sequence[float],
    anchor_index: int,
    init_x: float,
    init_y: float,
    init_w: float,
    init_h: float,
) -> tuple[list[ShapeKeyframe], float]:
    """
    Track a normalized 9:16 region `(init_x, init_y, init_w, init_h)` bidirectionally
    across grayscale `frames` of shape `(N, H, W)`.
    """
    n_frames, fh, fw = frames.shape
    if n_frames == 0:
        return [], 0.0

    anchor_idx = max(0, min(n_frames - 1, int(anchor_index)))
    w_clamped = max(0.03, min(0.95, float(init_w)))
    h_clamped = max(0.02, min(0.95, float(init_h)))
    x_clamped = max(0.02, min(0.98, float(init_x)))
    y_clamped = max(0.02, min(0.98, float(init_y)))

    if n_frames == 1:
        return [
            ShapeKeyframe(
                t=round(float(timestamps[0]), 3),
                x=round(x_clamped, 4),
                y=round(y_clamped, 4),
                width=round(w_clamped, 4),
                height=round(h_clamped, 4),
            )
        ], 1.0

    # Template size in analysis pixels (clamped for both signal and speed)
    tw = max(14, min(int(fw * 0.48), int(round(w_clamped * fw))))
    th = max(14, min(int(fh * 0.48), int(round(h_clamped * fh))))
    # Slightly enlarge tiny templates so they contain enough texture/corners to lock onto
    pad_tw = max(tw, 22)
    pad_th = max(th, 22)

    def _extract_patch(frame: np.ndarray, cx: float, cy: float) -> tuple[np.ndarray, float, float]:
        x0 = int(round(cx - pad_tw * 0.5))
        y0 = int(round(cy - pad_th * 0.5))
        x0 = max(0, min(fw - pad_tw, x0))
        y0 = max(0, min(fh - pad_th, y0))
        return frame[y0 : y0 + pad_th, x0 : x0 + pad_tw].astype(np.float32), x0 + pad_tw * 0.5, y0 + pad_th * 0.5

    anchor_cx = x_clamped * fw
    anchor_cy = y_clamped * fh
    init_template, _, _ = _extract_patch(frames[anchor_idx], anchor_cx, anchor_cy)

    xs = np.zeros(n_frames, dtype=np.float32)
    ys = np.zeros(n_frames, dtype=np.float32)
    confs: list[float] = []
    xs[anchor_idx] = anchor_cx
    ys[anchor_idx] = anchor_cy

    search_rx = max(28, min(90, int(pad_tw * 1.15)))
    search_ry = max(28, min(110, int(pad_th * 1.15)))

    def _walk(indices: Sequence[int]) -> None:
        cur_cx = anchor_cx
        cur_cy = anchor_cy
        vel_x = 0.0
        vel_y = 0.0
        tpl = init_template.copy()
        for idx in indices:
            pred_cx = max(pad_tw * 0.5, min(fw - pad_tw * 0.5, cur_cx + vel_x * 0.4))
            pred_cy = max(pad_th * 0.5, min(fh - pad_th * 0.5, cur_cy + vel_y * 0.4))

            sx0 = max(0, int(round(pred_cx - pad_tw * 0.5)) - search_rx)
            sy0 = max(0, int(round(pred_cy - pad_th * 0.5)) - search_ry)
            sx1 = min(fw, int(round(pred_cx + pad_tw * 0.5)) + search_rx)
            sy1 = min(fh, int(round(pred_cy + pad_th * 0.5)) + search_ry)

            win = frames[idx, sy0:sy1, sx0:sx1]
            by, bx, score = _zncc_match_in_window(
                win,
                tpl,
                prior_cy=pred_cy - sy0,
                prior_cx=pred_cx - sx0,
            )
            confs.append(max(0.0, score))

            if score >= 0.34:
                new_cx = sx0 + bx + pad_tw * 0.5
                new_cy = sy0 + by + pad_th * 0.5
                vel_x = 0.65 * (new_cx - cur_cx) + 0.35 * vel_x
                vel_y = 0.65 * (new_cy - cur_cy) + 0.35 * vel_y
                cur_cx = new_cx
                cur_cy = new_cy
                if score >= 0.55:
                    fresh, _, _ = _extract_patch(frames[idx], cur_cx, cur_cy)
                    # Blend gently toward fresh appearance while keeping strong anchor memory
                    tpl = 0.72 * tpl + 0.18 * init_template + 0.10 * fresh
            else:
                # Occluded or cut frame: damp velocity instead of jumping wildly
                vel_x *= 0.25
                vel_y *= 0.25
                cur_cx = max(2.0, min(fw - 2.0, cur_cx + vel_x))
                cur_cy = max(2.0, min(fh - 2.0, cur_cy + vel_y))

            xs[idx] = cur_cx
            ys[idx] = cur_cy

    if anchor_idx < n_frames - 1:
        _walk(range(anchor_idx + 1, n_frames))
    if anchor_idx > 0:
        _walk(range(anchor_idx - 1, -1, -1))

    # Mild 3-tap temporal smoothing (preserving exact anchor point) to eliminate 1px jitter
    if n_frames >= 3:
        sm_x = xs.copy()
        sm_y = ys.copy()
        for i in range(1, n_frames - 1):
            if i == anchor_idx:
                continue
            sm_x[i] = 0.25 * xs[i - 1] + 0.5 * xs[i] + 0.25 * xs[i + 1]
            sm_y[i] = 0.25 * ys[i - 1] + 0.5 * ys[i] + 0.25 * ys[i + 1]
        xs, ys = sm_x, sm_y

    raw_kfs = [
        ShapeKeyframe(
            t=round(float(timestamps[i]), 3),
            x=round(max(0.01, min(0.99, float(xs[i]) / fw)), 4),
            y=round(max(0.01, min(0.99, float(ys[i]) / fh)), 4),
            width=round(w_clamped, 4),
            height=round(h_clamped, 4),
        )
        for i in range(n_frames)
    ]

    # Simplify both halves around anchor so the user's anchor point is ALWAYS preserved
    left_part = _rdp_simplify_keyframes(raw_kfs[: anchor_idx + 1], epsilon=0.0045, max_points=26)
    right_part = _rdp_simplify_keyframes(raw_kfs[anchor_idx:], epsilon=0.0045, max_points=26)
    merged = left_part[:-1] + right_part
    avg_conf = float(np.mean(confs)) if confs else 1.0
    return merged, round(avg_conf, 3)


def _build_tracking_vf_filter(
    *,
    seg_kind: str,
    seg_fit_mode: str,
    layout_mode: str,
    crop_zoom: float,
    crop_x: float,
    crop_y: float,
    split_ratio: float,
    face_x: float,
    face_y: float,
    face_zoom: float,
    game_x: float,
    game_y: float,
    game_zoom: float,
    sample_fps: float,
    pix_fmt: str = "gray",
) -> tuple[str | None, str | None]:
    """
    Build an FFmpeg filter producing the exact 9:16 preview view downscaled to `TRACK_W x TRACK_H`
    so normalized `(x, y)` tracked coordinates match the 9:16 studio preview 1:1.
    Returns `(vf_filter, filter_complex)`.
    """
    from src.renderer import FULL_16_9_FIT_ZOOM, _pane_crop_expr

    def _wide_fg_track(zoom: float, x_factor: float) -> str:
        z = max(0.15, min(0.995, float(zoom)))
        if z <= FULL_16_9_FIT_ZOOM + 1e-4:
            rel = max(0.25, min(1.0, z / FULL_16_9_FIT_ZOOM))
            target_w = max(32, int(round((TRACK_W * rel) / 2.0)) * 2)
            return f"scale={target_w}:-2:flags=fast_bilinear"
        t = (z - FULL_16_9_FIT_ZOOM) / (1.0 - FULL_16_9_FIT_ZOOM)
        src_ar = 16.0 / 9.0
        dst_ar = 9.0 / 16.0
        target_ar = src_ar + (dst_ar - src_ar) * t
        fg_w = f"min(iw,ih*{target_ar:.4f})"
        fg_h = f"min(ih,iw/{target_ar:.4f})"
        return (
            f"crop='{fg_w}':'{fg_h}':"
            f"'max(0,min(iw-out_w,(iw-out_w)*{x_factor:.4f}))':"
            f"'(ih-out_h)/2',scale={TRACK_W}:-2:flags=fast_bilinear"
        )

    mode = (layout_mode or "fill").strip().lower()
    if seg_kind == "main":
        if mode == "split":
            ratio = max(0.24, min(0.56, float(split_ratio)))
            top_h = max(80, int(round((TRACK_H * ratio) / 2.0)) * 2)
            bot_h = TRACK_H - top_h
            top_chain = _pane_crop_expr(TRACK_W, top_h, face_zoom, face_x, face_y)
            bot_chain = _pane_crop_expr(TRACK_W, bot_h, game_zoom, game_x, game_y)
            fc = (
                f"[0:v]fps={sample_fps:.3f},split=2[tf][tg];"
                f"[tf]{top_chain}[tt];"
                f"[tg]{bot_chain}[tb];"
                f"[tt][tb]vstack=inputs=2,format={pix_fmt}[outv]"
            )
            return None, fc
        if mode in ("wide", "uncropped") or float(crop_zoom) < 0.995:
            z = max(0.15, min(0.995, float(crop_zoom)))
            if mode in ("wide", "uncropped") and float(crop_zoom) >= 0.995:
                z = 0.58
            x_f = 0.5 + 0.5 * max(-1.0, min(1.0, float(crop_x)))
            y_f = 0.5 + 0.5 * max(-1.0, min(1.0, float(crop_y)))
            fg = _wide_fg_track(z, x_f)
            ov_y = f"max(0,min(H-h,(H-h)*{y_f:.4f}))"
            fc = (
                f"[0:v]fps={sample_fps:.3f},split=2[bg][fg];"
                f"[bg]scale={TRACK_W}:{TRACK_H}:force_original_aspect_ratio=increase,crop={TRACK_W}:{TRACK_H}[bgo];"
                f"[fg]{fg}[fgo];"
                f"[bgo][fgo]overlay=(W-w)/2:'{ov_y}',format={pix_fmt}[outv]"
            )
            return None, fc
        z = max(1.0, min(2.2, float(crop_zoom)))
        x_f = 0.5 + 0.5 * max(-1.0, min(1.0, float(crop_x)))
        y_f = 0.5 + 0.5 * max(-1.0, min(1.0, float(crop_y)))
        cw = f"min(iw,ih*9/16)/{z:.4f}"
        ch = f"min(ih,iw*16/9)/{z:.4f}"
        vf = (
            f"fps={sample_fps:.3f},"
            f"crop='{cw}':'{ch}':'max(0,min(iw-out_w,(iw-out_w)*{x_f:.4f}))':"
            f"'max(0,min(ih-out_h,(ih-out_h)*{y_f:.4f}))',"
            f"scale={TRACK_W}:{TRACK_H}:flags=fast_bilinear,format={pix_fmt}"
        )
        return vf, None

    # Inserted / Full Video segment
    ins_z = max(0.15, min(2.2, float(crop_zoom)))
    x_f = 0.5 + 0.5 * max(-1.0, min(1.0, float(crop_x)))
    y_f = 0.5 + 0.5 * max(-1.0, min(1.0, float(crop_y)))
    use_blur = (seg_fit_mode or "cover").lower() == "contain" or ins_z < 0.995
    if use_blur:
        eff_z = FULL_16_9_FIT_ZOOM if ins_z >= 0.995 else ins_z
        fg = _wide_fg_track(eff_z, x_f)
        ov_y = f"max(0,min(H-h,(H-h)*{y_f:.4f}))"
        fc = (
            f"[0:v]fps={sample_fps:.3f},split=2[bg][fg];"
            f"[bg]scale={TRACK_W}:{TRACK_H}:force_original_aspect_ratio=increase,crop={TRACK_W}:{TRACK_H}[bgo];"
            f"[fg]{fg}[fgo];"
            f"[bgo][fgo]overlay=(W-w)/2:'{ov_y}',format={pix_fmt}[outv]"
        )
        return None, fc
    cw = f"min(iw,ih*9/16)/{ins_z:.4f}"
    ch = f"min(ih,iw*16/9)/{ins_z:.4f}"
    vf = (
        f"fps={sample_fps:.3f},"
        f"crop='{cw}':'{ch}':'max(0,min(iw-out_w,(iw-out_w)*{x_f:.4f}))':"
        f"'max(0,min(ih-out_h,(ih-out_h)*{y_f:.4f}))',"
        f"scale={TRACK_W}:{TRACK_H}:flags=fast_bilinear,format={pix_fmt}"
    )
    return vf, None


def track_region_in_video(
    *,
    video_path: Path,
    local_start: float,
    local_end: float,
    timeline_offset: float,
    anchor_time_timeline: float,
    init_x: float,
    init_y: float,
    init_w: float,
    init_h: float,
    seg_kind: str = "main",
    seg_fit_mode: str = "cover",
    layout_mode: str = "fill",
    crop_zoom: float = 1.0,
    crop_x: float = 0.0,
    crop_y: float = 0.0,
    split_ratio: float = 0.36,
    face_x: float = 0.78,
    face_y: float = -0.75,
    face_zoom: float = 2.4,
    game_x: float = 0.0,
    game_y: float = 0.0,
    game_zoom: float = 1.1,
    max_frames: int = 150,
    track_mode: str = "object",
    auto_detect_head: bool = False,
    anchor_offset: str = "center",
) -> TrackResult:
    """
    Decode a lightweight `270x480` frame strip from `video_path` matching the exact 9:16
    studio preview framing and run bidirectional object tracking (`track_mode="object"`)
    or hybrid skin+ZNCC head tracking (`track_mode="head"`).
    """
    t0 = time.monotonic()
    hw = detect_hardware()
    if not hw.ffmpeg_path:
        raise RuntimeError("FFmpeg not found for object tracking.")

    vid_abs = video_path.resolve()
    if not vid_abs.exists():
        raise FileNotFoundError(f"Video file not found for tracking: {vid_abs}")

    use_head = (track_mode or "object").strip().lower() == "head"
    pix_fmt = "rgb24" if use_head else "gray"
    span_dur = max(0.2, float(local_end) - float(local_start))
    sample_fps = min(6.0, max(2.0, max_frames / max(1.0, span_dur)))

    vf, fc = _build_tracking_vf_filter(
        seg_kind=seg_kind,
        seg_fit_mode=seg_fit_mode,
        layout_mode=layout_mode,
        crop_zoom=crop_zoom,
        crop_x=crop_x,
        crop_y=crop_y,
        split_ratio=split_ratio,
        face_x=face_x,
        face_y=face_y,
        face_zoom=face_zoom,
        game_x=game_x,
        game_y=game_y,
        game_zoom=game_zoom,
        sample_fps=sample_fps,
        pix_fmt=pix_fmt,
    )

    cmd = [
        hw.ffmpeg_path,
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{max(0.0, float(local_start)):.3f}",
        "-t",
        f"{span_dur:.3f}",
        "-i",
        str(vid_abs),
    ]
    if fc:
        cmd.extend(["-filter_complex", fc, "-map", "[outv]"])
    elif vf:
        cmd.extend(["-vf", vf])
    cmd.extend(["-f", "rawvideo", "-pix_fmt", pix_fmt, "pipe:1"])

    proc = subprocess.run(
        cmd,
        capture_output=True,
        timeout=45,
        check=False,
        creationflags=SUBPROCESS_FLAGS,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg tracking decode failed: {err[:300]}")

    channels = 3 if use_head else 1
    frame_bytes = TRACK_W * TRACK_H * channels
    raw = proc.stdout
    n_frames = len(raw) // frame_bytes
    if n_frames <= 0:
        raise RuntimeError("No video frames could be decoded in the selected range.")

    dt = span_dur / max(1, n_frames - 1) if n_frames > 1 else 0.0
    timestamps = [timeline_offset + i * dt for i in range(n_frames)]
    anchor_idx = int(
        np.argmin([abs(ts - float(anchor_time_timeline)) for ts in timestamps])
    )

    detected_box: tuple[float, float, float, float] | None = None
    track_x, track_y, track_w, track_h = init_x, init_y, init_w, init_h

    if use_head:
        rgb_frames = np.frombuffer(
            raw[: n_frames * frame_bytes], dtype=np.uint8
        ).reshape((n_frames, TRACK_H, TRACK_W, 3))
        if auto_detect_head:
            detected_box = detect_head_in_frame(rgb_frames[anchor_idx])
            track_x, track_y, track_w, track_h = detected_box
        else:
            detected_box = (init_x, init_y, init_w, init_h)
        frames = build_head_tracking_features(rgb_frames)
    else:
        frames = np.frombuffer(raw[: n_frames * frame_bytes], dtype=np.uint8).reshape(
            (n_frames, TRACK_H, TRACK_W)
        )

    keyframes, conf = track_region_in_frames(
        frames=frames,
        timestamps=timestamps,
        anchor_index=anchor_idx,
        init_x=track_x,
        init_y=track_y,
        init_w=track_w,
        init_h=track_h,
    )

    if use_head and detected_box is not None and anchor_offset != "center":
        keyframes = _apply_anchor_offset_to_keyframes(
            keyframes,
            anchor=anchor_offset,
            head_box=detected_box,
            elem_x=init_x,
            elem_y=init_y,
        )

    elapsed_ms = int(round((time.monotonic() - t0) * 1000))
    logger.info(
        "Tracked %s across %d frames -> %d keyframes (conf=%.2f) in %dms",
        "head" if use_head else "object",
        n_frames,
        len(keyframes),
        conf,
        elapsed_ms,
    )
    return TrackResult(
        keyframes=keyframes,
        sampled_frames=n_frames,
        confidence=conf,
        elapsed_ms=elapsed_ms,
        detected_box=detected_box,
    )


def render_shapes_overlay_video(
    shapes: Sequence[ShapeTrackSpec],
    total_duration: float,
    output_mov: Path,
    *,
    fps: int = 30,
    width: int = OVERLAY_W,
    height: int = OVERLAY_H,
    cancel_event: threading.Event | None = None,
) -> Path | None:
    """
    Render all keyframed shapes into a compact transparent RGBA `.mov` (PNG codec) using
    Pillow with smart frame deduplication. Returns `None` if `shapes` is empty.
    """
    if not shapes or total_duration <= 0.05:
        return None

    hw = detect_hardware()
    if not hw.ffmpeg_path:
        raise RuntimeError("FFmpeg not found for shape overlay rendering.")

    output_mov = output_mov.resolve()
    output_mov.parent.mkdir(parents=True, exist_ok=True)
    n_frames = max(1, int(math.ceil(float(total_duration) * fps)))
    scale_factor = width / 360.0  # matches 9:16 preview border pixel proportions

    cmd = [
        hw.ffmpeg_path,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        f"{width}x{height}",
        "-r",
        str(fps),
        "-i",
        "pipe:0",
        "-c:v",
        "png",
        "-pix_fmt",
        "rgba",
        str(output_mov),
    ]

    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        creationflags=SUBPROCESS_FLAGS,
    )
    assert proc.stdin is not None

    empty_bytes = bytes(width * height * 4)
    last_sig: tuple | None = None
    last_bytes: bytes = empty_bytes

    try:
        for frame_idx in range(n_frames):
            if cancel_event is not None and cancel_event.is_set():
                proc.terminate()
                raise RuntimeError("Shape overlay render cancelled.")

            t = frame_idx / float(fps)
            active_draws: list[tuple] = []
            for sp in shapes:
                geom = interpolate_shape_at_time(sp, t)
                if geom is None:
                    continue
                cx, cy, sw, sh = geom
                px_w = max(2, int(round(sw * width)))
                px_h = max(2, int(round(sh * height)))
                x0 = int(round(cx * width - px_w * 0.5))
                y0 = int(round(cy * height - px_h * 0.5))
                x1 = x0 + px_w
                y1 = y0 + px_h
                bw = max(0, int(round(sp.border_width * scale_factor)))
                active_draws.append(
                    (
                        sp.shape,
                        x0,
                        y0,
                        x1,
                        y1,
                        sp.color,
                        round(sp.opacity, 3),
                        sp.border_color,
                        bw,
                        round(sp.corner_radius, 3),
                    )
                )

            sig = tuple(active_draws)
            if not sig:
                frame_buf = empty_bytes
            elif sig == last_sig:
                frame_buf = last_bytes
            else:
                img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
                draw = ImageDraw.Draw(img, "RGBA")
                for (
                    shape_kind,
                    x0,
                    y0,
                    x1,
                    y1,
                    color_hex,
                    opacity,
                    border_hex,
                    bw,
                    corner_r,
                ) in active_draws:
                    fill_rgba = parse_hex_rgba(color_hex, opacity)
                    outline_rgba = parse_hex_rgba(border_hex, min(1.0, opacity + 0.1)) if bw > 0 else None
                    box = [x0, y0, x1, y1]
                    if shape_kind == "ellipse":
                        draw.ellipse(box, fill=fill_rgba, outline=outline_rgba, width=bw)
                    elif shape_kind == "rounded":
                        rad = max(2, int(round(min(x1 - x0, y1 - y0) * max(0.0, min(0.5, corner_r)))))
                        draw.rounded_rectangle(
                            box,
                            radius=rad,
                            fill=fill_rgba,
                            outline=outline_rgba,
                            width=bw,
                        )
                    else:
                        draw.rectangle(box, fill=fill_rgba, outline=outline_rgba, width=bw)
                frame_buf = img.tobytes()
                last_sig = sig
                last_bytes = frame_buf

            proc.stdin.write(frame_buf)
    finally:
        try:
            proc.stdin.close()
        except OSError:
            pass

    stderr_bytes = proc.stderr.read() if proc.stderr else b""
    proc.wait(timeout=60)
    if proc.returncode != 0:
        err = stderr_bytes.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg shape overlay encoding failed: {err[:300]}")

    return output_mov


@lru_cache(maxsize=64)
def _load_overlay_font(
    font_name: str,
    size_px: int,
    bold: bool = True,
    italic: bool = False,
) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Resolve a crisp TrueType font on Windows (cached) with safe fallback."""
    size_px = max(14, min(260, int(size_px)))
    win_fonts = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
    user_fonts = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "Windows" / "Fonts"
    fn = (font_name or "Arial Black").strip().lower()

    candidates: list[str] = []
    if "impact" in fn:
        candidates.extend(["impact.ttf", "ariblk.ttf"])
    elif "montserrat" in fn:
        candidates.extend(["Montserrat-ExtraBold.ttf", "Montserrat-Bold.ttf", "ariblk.ttf"])
    elif "georgia" in fn or "serif" in fn:
        if bold and italic:
            candidates.extend(["georgiaz.ttf", "georgiab.ttf", "georgiai.ttf", "georgia.ttf"])
        elif italic:
            candidates.extend(["georgiai.ttf", "georgia.ttf"])
        elif bold:
            candidates.extend(["georgiab.ttf", "georgia.ttf"])
        else:
            candidates.extend(["georgia.ttf"])
    elif "consolas" in fn or "mono" in fn or "jetbrains" in fn:
        if bold and italic:
            candidates.extend(["consolaz.ttf", "consolab.ttf", "consola.ttf"])
        elif bold:
            candidates.extend(["consolab.ttf", "consola.ttf"])
        elif italic:
            candidates.extend(["consolai.ttf", "consola.ttf"])
        else:
            candidates.extend(["consola.ttf"])
    elif "trebuchet" in fn:
        if bold and italic:
            candidates.extend(["trebucbi.ttf", "trebucbd.ttf", "trebuc.ttf"])
        elif bold:
            candidates.extend(["trebucbd.ttf", "trebuc.ttf"])
        elif italic:
            candidates.extend(["trebucit.ttf", "trebuc.ttf"])
        else:
            candidates.extend(["trebuc.ttf"])
    elif "arial black" in fn:
        candidates.extend(["ariblk.ttf", "arialbd.ttf"])
    else:
        if bold and italic:
            candidates.extend(["arialbi.ttf", "arialbd.ttf", "segoeuib.ttf"])
        elif bold:
            candidates.extend(["arialbd.ttf", "segoeuib.ttf", "ariblk.ttf"])
        elif italic:
            candidates.extend(["ariali.ttf", "segoeuii.ttf", "arial.ttf"])
        else:
            candidates.extend(["arial.ttf", "segoeui.ttf"])

    candidates.extend(["ariblk.ttf", "arialbd.ttf", "arial.ttf"])
    for fname in candidates:
        for folder in (user_fonts, win_fonts):
            path = folder / fname
            if path.is_file():
                try:
                    return ImageFont.truetype(str(path), size=size_px)
                except OSError:
                    continue
    return ImageFont.load_default()


def _apply_text_case(text: str, text_case: str) -> str:
    tc = (text_case or "upper").strip().lower()
    if tc == "upper":
        return text.upper()
    if tc == "lower":
        return text.lower()
    return text


def _draw_spaced_word(
    draw: ImageDraw.ImageDraw,
    x: float,
    y: float,
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    fill: tuple[int, int, int, int],
    stroke_width: int,
    stroke_fill: tuple[int, int, int, int] | None,
    shadow_depth: int,
    shadow_fill: tuple[int, int, int, int] | None,
    letter_spacing: float,
) -> float:
    """Draw a single word with optional letter spacing, shadow, and stroke; return drawn width."""
    if letter_spacing <= 0.4:
        if shadow_depth > 0 and shadow_fill is not None:
            draw.text(
                (x + shadow_depth, y + shadow_depth),
                text,
                font=font,
                fill=shadow_fill,
                stroke_width=stroke_width,
                stroke_fill=shadow_fill if stroke_width > 0 else None,
            )
        draw.text(
            (x, y),
            text,
            font=font,
            fill=fill,
            stroke_width=stroke_width,
            stroke_fill=stroke_fill if stroke_width > 0 else None,
        )
        return float(draw.textlength(text, font=font))

    cursor = x
    for idx, ch in enumerate(text):
        if shadow_depth > 0 and shadow_fill is not None:
            draw.text(
                (cursor + shadow_depth, y + shadow_depth),
                ch,
                font=font,
                fill=shadow_fill,
                stroke_width=stroke_width,
                stroke_fill=shadow_fill if stroke_width > 0 else None,
            )
        draw.text(
            (cursor, y),
            ch,
            font=font,
            fill=fill,
            stroke_width=stroke_width,
            stroke_fill=stroke_fill if stroke_width > 0 else None,
        )
        cursor += float(draw.textlength(ch, font=font))
        if idx < len(text) - 1:
            cursor += letter_spacing
    return cursor - x


def _measure_spaced_word(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    letter_spacing: float,
) -> float:
    if letter_spacing <= 0.4:
        return float(draw.textlength(text, font=font))
    total = 0.0
    for idx, ch in enumerate(text):
        total += float(draw.textlength(ch, font=font))
        if idx < len(text) - 1:
            total += letter_spacing
    return total


def render_overlays_video(
    *,
    shapes: Sequence[ShapeTrackSpec] = (),
    hooks: Sequence[HookOverlaySpec] = (),
    captions: Sequence[CaptionOverlaySpec] = (),
    caption_style: CaptionRenderStyle | None = None,
    total_duration: float,
    output_mov: Path,
    fps: int = 30,
    cancel_event: threading.Event | None = None,
) -> Path | None:
    """
    Render Shapes + keyframed/styled Hook Banners + keyframed/styled Captions into a single
    transparent RGBA `.mov` (PNG codec) with aggressive frame deduplication.

    Uses full `1080x1920` when text overlays are present (razor-sharp typography) and
    `540x960` when rendering shapes only.
    """
    if (not shapes and not hooks and not captions) or total_duration <= 0.05:
        return None

    has_text = bool(hooks or captions)
    if not has_text:
        return render_shapes_overlay_video(
            shapes=shapes,
            total_duration=total_duration,
            output_mov=output_mov,
            fps=fps,
            cancel_event=cancel_event,
        )

    hw = detect_hardware()
    if not hw.ffmpeg_path:
        raise RuntimeError("FFmpeg not found for overlay rendering.")

    width, height = OUTPUT_WIDTH, OUTPUT_HEIGHT
    output_mov = output_mov.resolve()
    output_mov.parent.mkdir(parents=True, exist_ok=True)
    n_frames = max(1, int(math.ceil(float(total_duration) * fps)))
    cstyle = caption_style or CaptionRenderStyle()

    cmd = [
        hw.ffmpeg_path,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        f"{width}x{height}",
        "-r",
        str(fps),
        "-i",
        "pipe:0",
        "-c:v",
        "png",
        "-pix_fmt",
        "rgba",
        str(output_mov),
    ]

    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        creationflags=SUBPROCESS_FLAGS,
    )
    assert proc.stdin is not None

    empty_bytes = bytes(width * height * 4)
    last_sig: tuple | None = None
    last_bytes: bytes = empty_bytes
    shape_border_scale = width / 360.0

    try:
        for frame_idx in range(n_frames):
            if cancel_event is not None and cancel_event.is_set():
                proc.terminate()
                raise RuntimeError("Overlay render cancelled.")

            t = frame_idx / float(fps)

            # 1. Active shapes signature
            shape_draws: list[tuple] = []
            for sp in shapes:
                geom = interpolate_shape_at_time(sp, t)
                if geom is None:
                    continue
                cx, cy, sw, sh = geom
                px_w = max(2, int(round(sw * width)))
                px_h = max(2, int(round(sh * height)))
                x0 = int(round(cx * width - px_w * 0.5))
                y0 = int(round(cy * height - px_h * 0.5))
                bw = max(0, int(round(sp.border_width * shape_border_scale)))
                shape_draws.append(
                    (
                        sp.shape,
                        x0,
                        y0,
                        x0 + px_w,
                        y0 + px_h,
                        sp.color,
                        round(sp.opacity, 3),
                        sp.border_color,
                        bw,
                        round(sp.corner_radius, 3),
                    )
                )

            # 2. Active hook banners signature
            hook_draws: list[tuple] = []
            for hk in hooks:
                if not hk.text.strip():
                    continue
                pos = interpolate_overlay_at_time(
                    start_seconds=hk.start_seconds,
                    end_seconds=hk.end_seconds,
                    default_x=hk.x,
                    default_y=hk.y,
                    default_scale=hk.scale,
                    keyframes=hk.keyframes,
                    t=t,
                )
                if pos is None:
                    continue
                hx, hy, hsc = pos
                hook_draws.append(
                    (
                        hk.text.strip(),
                        hk.style,
                        int(round(hx * width)),
                        int(round(hy * height)),
                        round(max(0.5, min(2.0, hsc)), 3),
                    )
                )

            # 3. Active captions signature
            cap_draws: list[tuple] = []
            for cp in captions:
                if not cp.text.strip():
                    continue
                pos = interpolate_overlay_at_time(
                    start_seconds=cp.start_seconds,
                    end_seconds=cp.end_seconds,
                    default_x=cp.x,
                    default_y=cp.y,
                    default_scale=cp.scale,
                    keyframes=cp.keyframes,
                    t=t,
                )
                if pos is None:
                    continue
                cx, cy, csc = pos
                # Resolve active spoken word index at timestamp t
                active_wi = -1
                if cp.words:
                    for wi, w in enumerate(cp.words):
                        if w.start - 0.02 <= t <= w.end + 0.04:
                            active_wi = wi
                            break
                    if active_wi < 0:
                        for wi, w in enumerate(cp.words):
                            if t >= w.start - 0.02:
                                active_wi = wi
                    word_texts = tuple(w.word for w in cp.words)
                else:
                    toks = tuple(cp.text.strip().split())
                    if toks:
                        span_len = max(0.05, cp.end_seconds - cp.start_seconds)
                        frac = max(0.0, min(0.999, (t - cp.start_seconds) / span_len))
                        active_wi = min(len(toks) - 1, int(frac * len(toks)))
                    word_texts = toks
                if not word_texts:
                    continue
                cap_draws.append(
                    (
                        word_texts,
                        active_wi if cstyle.active_word_highlight else -1,
                        int(round(cx * width)),
                        int(round(cy * height)),
                        round(max(0.5, min(2.0, csc)), 3),
                    )
                )

            sig = (tuple(shape_draws), tuple(hook_draws), tuple(cap_draws))
            if not shape_draws and not hook_draws and not cap_draws:
                frame_buf = empty_bytes
            elif sig == last_sig:
                frame_buf = last_bytes
            else:
                img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
                draw = ImageDraw.Draw(img, "RGBA")

                # Draw Shapes
                for (
                    shape_kind,
                    x0,
                    y0,
                    x1,
                    y1,
                    color_hex,
                    opacity,
                    border_hex,
                    bw,
                    corner_r,
                ) in shape_draws:
                    fill_rgba = parse_hex_rgba(color_hex, opacity)
                    outline_rgba = (
                        parse_hex_rgba(border_hex, min(1.0, opacity + 0.1)) if bw > 0 else None
                    )
                    box = [x0, y0, x1, y1]
                    if shape_kind == "ellipse":
                        draw.ellipse(box, fill=fill_rgba, outline=outline_rgba, width=bw)
                    elif shape_kind == "rounded":
                        rad = max(2, int(round(min(x1 - x0, y1 - y0) * max(0.0, min(0.5, corner_r)))))
                        draw.rounded_rectangle(box, radius=rad, fill=fill_rgba, outline=outline_rgba, width=bw)
                    else:
                        draw.rectangle(box, fill=fill_rgba, outline=outline_rgba, width=bw)

                # Draw Hook Banners
                for text_val, style_name, px_x, px_y, hsc in hook_draws:
                    st = (style_name or "pill").strip().lower()
                    fsize = max(28, int(round(52 * hsc)))
                    hfont = _load_overlay_font("Arial Black", fsize, bold=True, italic=False)
                    wrapped = textwrap.wrap(text_val, width=22, break_long_words=False)[:3]
                    if not wrapped:
                        continue
                    line_h = int(round(fsize * 1.24))
                    line_ws = [float(draw.textlength(ln, font=hfont)) for ln in wrapped]
                    block_w = max(line_ws)
                    block_h = line_h * len(wrapped)
                    pad_x = int(round(36 * hsc))
                    pad_y = int(round(20 * hsc))

                    if st in ("pill", "dark", "highlight"):
                        bg_hex = "#FFFFFF" if st == "pill" else ("#161513" if st == "dark" else "#FDE047")
                        bg_op = 0.96 if st != "dark" else 0.90
                        fg_hex = "#FFFFFF" if st == "dark" else "#111111"
                        bx0 = int(round(px_x - block_w * 0.5 - pad_x))
                        by0 = int(round(px_y - block_h * 0.5 - pad_y))
                        bx1 = int(round(px_x + block_w * 0.5 + pad_x))
                        by1 = int(round(px_y + block_h * 0.5 + pad_y))
                        rad = max(14, int(round(28 * hsc)))
                        # Subtle drop shadow behind pill
                        draw.rounded_rectangle(
                            [bx0, by0 + 6, bx1, by1 + 6],
                            radius=rad,
                            fill=(0, 0, 0, 95),
                        )
                        draw.rounded_rectangle(
                            [bx0, by0, bx1, by1],
                            radius=rad,
                            fill=parse_hex_rgba(bg_hex, bg_op),
                        )
                        fg_rgba = parse_hex_rgba(fg_hex, 1.0)
                        for li, ln in enumerate(wrapped):
                            lx = px_x - line_ws[li] * 0.5
                            ly = px_y - block_h * 0.5 + li * line_h
                            draw.text((lx, ly), ln, font=hfont, fill=fg_rgba)
                    else:
                        # "bold" outlined white hook text
                        fg_rgba = (255, 255, 255, 255)
                        out_rgba = (0, 0, 0, 255)
                        sw = max(3, int(round(6 * hsc)))
                        for li, ln in enumerate(wrapped):
                            lx = px_x - line_ws[li] * 0.5
                            ly = px_y - block_h * 0.5 + li * line_h
                            draw.text(
                                (lx + 3, ly + 4),
                                ln,
                                font=hfont,
                                fill=(0, 0, 0, 175),
                                stroke_width=sw,
                                stroke_fill=(0, 0, 0, 175),
                            )
                            draw.text(
                                (lx, ly),
                                ln,
                                font=hfont,
                                fill=fg_rgba,
                                stroke_width=sw,
                                stroke_fill=out_rgba,
                            )

                # Draw Captions (word-by-word karaoke highlight + full custom style + keyframes!)
                for word_texts, active_wi, px_x, px_y, csc in cap_draws:
                    base_sz = max(24, int(round(cstyle.font_size * csc)))
                    pop_sz = max(base_sz + 2, int(round(base_sz * 1.08)))
                    base_font = _load_overlay_font(cstyle.font_name, base_sz, cstyle.bold, cstyle.italic)
                    pop_font = _load_overlay_font(cstyle.font_name, pop_sz, cstyle.bold, cstyle.italic)
                    l_space = max(0.0, float(cstyle.letter_spacing) * csc * 1.8)
                    word_gap = max(14.0, base_sz * 0.28)
                    max_line_w = width * 0.86

                    cased_words = [_apply_text_case(w, cstyle.text_case) for w in word_texts]
                    # Wrap into balanced lines respecting max_line_w
                    lines: list[list[tuple[int, str, float, bool]]] = []
                    cur_line: list[tuple[int, str, float, bool]] = []
                    cur_w = 0.0
                    for wi, cw in enumerate(cased_words):
                        is_act = wi == active_wi
                        f_use = pop_font if is_act else base_font
                        w_len = _measure_spaced_word(draw, cw, f_use, l_space)
                        next_w = cur_w + (word_gap if cur_line else 0.0) + w_len
                        if cur_line and next_w > max_line_w:
                            lines.append(cur_line)
                            cur_line = [(wi, cw, w_len, is_act)]
                            cur_w = w_len
                        else:
                            cur_line.append((wi, cw, w_len, is_act))
                            cur_w = next_w
                    if cur_line:
                        lines.append(cur_line)

                    line_h = int(round(base_sz * 1.26))
                    line_widths = [
                        sum(item[2] for item in ln) + word_gap * max(0, len(ln) - 1)
                        for ln in lines
                    ]
                    total_w = max(line_widths) if line_widths else 0.0
                    total_h = line_h * len(lines)

                    # Optional rounded pill / box backdrop
                    if cstyle.box_enabled and cstyle.box_opacity > 0.01:
                        pad_x = int(round(30 * csc))
                        pad_y = int(round(16 * csc))
                        bx0 = int(round(px_x - total_w * 0.5 - pad_x))
                        by0 = int(round(px_y - total_h * 0.5 - pad_y))
                        bx1 = int(round(px_x + total_w * 0.5 + pad_x))
                        by1 = int(round(px_y + total_h * 0.5 + pad_y))
                        rad = max(0, int(round(cstyle.box_radius * csc)))
                        draw.rounded_rectangle(
                            [bx0, by0, bx1, by1],
                            radius=rad,
                            fill=parse_hex_rgba(cstyle.box_color_hex, cstyle.box_opacity),
                        )

                    prim_rgba = parse_hex_rgba(cstyle.primary_color_hex, 1.0)
                    high_rgba = parse_hex_rgba(cstyle.highlight_color_hex, 1.0)
                    out_rgba = parse_hex_rgba(cstyle.outline_color_hex, 1.0)
                    sh_rgba = parse_hex_rgba(cstyle.shadow_color_hex, 0.85)
                    sw = max(0, int(round(cstyle.outline_width * csc)))
                    sh_d = max(0, int(round(cstyle.shadow_depth * csc * 1.5)))

                    start_y = px_y - total_h * 0.5
                    for li, ln in enumerate(lines):
                        cursor_x = px_x - line_widths[li] * 0.5
                        line_y = start_y + li * line_h
                        for _wi, cw, w_len, is_act in ln:
                            f_use = pop_font if is_act else base_font
                            y_adj = line_y - (pop_sz - base_sz) * 0.5 if is_act else line_y
                            _draw_spaced_word(
                                draw=draw,
                                x=cursor_x,
                                y=y_adj,
                                text=cw,
                                font=f_use,
                                fill=high_rgba if is_act else prim_rgba,
                                stroke_width=sw,
                                stroke_fill=out_rgba if sw > 0 else None,
                                shadow_depth=sh_d,
                                shadow_fill=sh_rgba if sh_d > 0 else None,
                                letter_spacing=l_space,
                            )
                            cursor_x += w_len + word_gap

                frame_buf = img.tobytes()
                last_sig = sig
                last_bytes = frame_buf

            proc.stdin.write(frame_buf)
    finally:
        try:
            proc.stdin.close()
        except OSError:
            pass

    stderr_bytes = proc.stderr.read() if proc.stderr else b""
    proc.wait(timeout=60)
    if proc.returncode != 0:
        err = stderr_bytes.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg overlay encoding failed: {err[:300]}")

    return output_mov
