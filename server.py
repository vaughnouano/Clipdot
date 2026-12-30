"""FastAPI backend server wrapping Clipdot's 6-stage pipeline and serving the React + shadcn/ui app."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import queue
import shutil
import sys
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote

import requests
import uvicorn
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from src.config import (
    AI_PROVIDERS,
    BASE_DIR,
    BUNDLE_DIR,
    CAPTION_FONT_OPTIONS,
    CAPTION_PRESETS,
    COOKIES_FILE,
    DEFAULT_AI_PROVIDER,
    DEFAULT_BG_BLUR,
    DEFAULT_BG_COLOR,
    DEFAULT_BG_MODE,
    DEFAULT_CAPTION_POSITION_Y,
    DEFAULT_CAPTION_PRESET,
    DEFAULT_CAPTION_SCALE,
    DEFAULT_CLIP_COUNT,
    DEFAULT_GEMINI_MODEL,
    DEFAULT_HOOK_SCALE,
    DEFAULT_HOOK_STYLE,
    DEFAULT_HOOK_Y,
    DEFAULT_LAYOUT_MODE,
    DEFAULT_MAX_DURATION,
    DEFAULT_MIN_DURATION,
    DEFAULT_OLLAMA_MODEL,
    DEFAULT_PROMPT_PRESET,
    DEFAULT_WHISPER_MODEL,
    FFMPEG_INSTALL_HINT,
    GEMINI_MODELS,
    HOOK_STYLES,
    LAYOUT_MODES,
    MAX_CLIP_COUNT,
    MAX_CUSTOM_PROMPT_LENGTH,
    MIN_CLIP_COUNT,
    OUTPUT_DIR,
    PROMPT_PRESETS,
    RECOMMENDED_OLLAMA_MODELS,
    TEMP_DIR,
    WHISPER_MODELS,
    HardwareCapabilities,
    JobCancelledError,
    detect_hardware,
    get_cookies_path,
    load_api_key,
    load_ollama_url,
    probe_ollama_status,
    refresh_hardware_cache,
    save_api_key,
    save_ollama_url,
)
from src.entitlements import get_entitlements_payload, has_feature
from src.downloader import (
    download_audio_only,
    download_source_video,
    fetch_metadata_and_transcript,
    format_mmss,
    load_local_video_metadata,
    slugify,
)
from src.renderer import (
    VALID_XFADE_TRANSITIONS,
    AudioTrackSpec,
    TimelineSegmentSpec,
    cut_raw_clip,
    extract_preview_frame,
    probe_audio_duration,
    probe_video,
    render_clip_thumbnail,
    render_stitched_clip,
    render_vertical_clip,
)
from src.subtitles import (
    TimedCaptionBlock,
    TimedHookBanner,
    generate_ass_file,
    group_words_into_chunks,
    remap_words_for_timeline,
)
from src.tracker import (
    CaptionOverlaySpec,
    CaptionRenderStyle,
    CaptionWordCueSpec,
    HookOverlaySpec,
    OverlayKeyframe,
    ShapeKeyframe,
    ShapeTrackSpec,
    render_overlays_video,
    render_shapes_overlay_video,
    track_region_in_video,
)
from src.transcriber import WordTimestamp, transcribe_audio_fallback, transcribe_clip_words
from src.viral_finder import (
    GeminiUsageMetadata,
    find_viral_clips,
    find_viral_clips_offline,
    find_viral_clips_ollama,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("clipdot.server")

FRONTEND_DIST = BUNDLE_DIR / "frontend" / "dist"
USAGE_FILE = BASE_DIR / ".clipdot_usage.json"

app = FastAPI(title="Clipdot API", version="0.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:8501",
        "http://127.0.0.1:8501",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Real Gemini Token & Request Tracking (from response.usage_metadata)
# ---------------------------------------------------------------------------
def _load_usage() -> dict[str, Any]:
    today = date.today().isoformat()
    existing_clip_total = sum(len(job.get("clips", [])) for job in _load_recent_jobs())
    default_data = {
        "date": today,
        "requests_today": 0,
        "prompt_tokens_today": 0,
        "output_tokens_today": 0,
        "total_tokens_today": 0,
        "total_tokens_all_time": 0,
        "clips_generated_today": 0,
        "total_clips_generated": existing_clip_total,
        "last_model_used": DEFAULT_GEMINI_MODEL,
    }
    if not USAGE_FILE.exists():
        return default_data
    try:
        data = json.loads(USAGE_FILE.read_text(encoding="utf-8"))
        if data.get("date") != today:
            data["date"] = today
            data["requests_today"] = 0
            data["prompt_tokens_today"] = 0
            data["output_tokens_today"] = 0
            data["total_tokens_today"] = 0
            data["clips_generated_today"] = 0
        data.pop("daily_limit", None)
        data.setdefault("requests_today", 0)
        data.setdefault("prompt_tokens_today", 0)
        data.setdefault("output_tokens_today", 0)
        data.setdefault("total_tokens_today", 0)
        data.setdefault("total_tokens_all_time", int(data.get("total_tokens_today", 0)))
        data.setdefault("clips_generated_today", 0)
        data["total_clips_generated"] = max(int(data.get("total_clips_generated", 0)), existing_clip_total)
        data.setdefault("last_model_used", DEFAULT_GEMINI_MODEL)
        return data
    except Exception:
        return default_data


def _record_usage(
    model_used: str,
    clips_count: int = 0,
    increment_request: bool = True,
    token_usage: GeminiUsageMetadata | None = None,
) -> dict[str, Any]:
    data = _load_usage()
    if increment_request:
        data["requests_today"] = int(data.get("requests_today", 0)) + 1
    if token_usage is not None:
        data["prompt_tokens_today"] = int(data.get("prompt_tokens_today", 0)) + token_usage.prompt_tokens
        data["output_tokens_today"] = int(data.get("output_tokens_today", 0)) + token_usage.output_tokens
        data["total_tokens_today"] = int(data.get("total_tokens_today", 0)) + token_usage.total_tokens
        data["total_tokens_all_time"] = int(data.get("total_tokens_all_time", 0)) + token_usage.total_tokens
        model_used = token_usage.model
    if clips_count > 0:
        data["clips_generated_today"] = int(data.get("clips_generated_today", 0)) + clips_count
        data["total_clips_generated"] = int(data.get("total_clips_generated", 0)) + clips_count
    data["last_model_used"] = model_used
    try:
        USAGE_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")
    except Exception as exc:
        logger.warning("Could not persist usage stats: %s", exc)
    return data


# ---------------------------------------------------------------------------
# Serializers & Helpers
# ---------------------------------------------------------------------------
def _mask_api_key(key: str) -> str:
    cleaned = key.strip()
    if not cleaned:
        return ""
    if len(cleaned) <= 8:
        return "•" * len(cleaned)
    return f"{cleaned[:4]}••••••{cleaned[-4:]}"


def _serialize_hardware(hw: HardwareCapabilities) -> dict[str, Any]:
    return {
        "ffmpeg_available": hw.ffmpeg_available,
        "ffmpeg_path": hw.ffmpeg_path,
        "ffmpeg_version": hw.ffmpeg_version,
        "nvenc_available": hw.nvenc_available,
        "video_encoder": hw.video_encoder,
        "encoder_badge": hw.encoder_badge,
        "whisper_device": hw.whisper_device,
        "whisper_compute_type": hw.whisper_compute_type,
        "whisper_badge": hw.whisper_badge,
        "gpu_name": hw.gpu_name,
        "diagnostics": hw.diagnostics,
        "ffmpeg_install_hint": FFMPEG_INSTALL_HINT,
    }


def _clip_workspace_dir(folder: Path, clip_index: int) -> Path:
    return folder / ".workspace" / f"clip_{clip_index:02d}"


def _clip_attachments_dir(folder: Path, clip_index: int) -> Path:
    return _clip_workspace_dir(folder, clip_index) / "attachments"


def _clip_audio_dir(folder: Path, clip_index: int) -> Path:
    return _clip_workspace_dir(folder, clip_index) / "audio"


def _enrich_audio_items(
    clip: dict[str, Any], folder_name: str, clip_idx: int
) -> list[dict[str, Any]]:
    raw_items = clip.get("audio_items")
    if not isinstance(raw_items, list) or not raw_items:
        return []
    audio_dir = _clip_audio_dir(OUTPUT_DIR / folder_name, clip_idx)
    enriched: list[dict[str, Any]] = []
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        fn = str(item.get("source_filename") or "").strip()
        if not fn or not (audio_dir / fn).is_file():
            continue
        dur = max(0.2, float(item.get("duration", 10.0)))
        start_s = max(0.0, float(item.get("start_seconds", 0.0)))
        end_s = max(start_s + 0.2, float(item.get("end_seconds", start_s + dur)))
        trim_s = max(0.0, min(dur - 0.1, float(item.get("trim_start", 0.0))))
        enriched.append(
            {
                "id": str(item.get("id") or uuid.uuid4().hex[:8]),
                "label": str(item.get("label") or Path(fn).stem),
                "source_filename": fn,
                "duration": round(dur, 2),
                "start_seconds": round(start_s, 2),
                "end_seconds": round(end_s, 2),
                "trim_start": round(trim_s, 2),
                "volume": round(max(0.0, min(1.5, float(item.get("volume", 0.28)))), 2),
                "fade_in": round(max(0.0, min(3.0, float(item.get("fade_in", 0.4)))), 2),
                "fade_out": round(max(0.0, min(3.0, float(item.get("fade_out", 0.6)))), 2),
                "muted": bool(item.get("muted", False)),
                "beats": sorted(
                    {
                        round(max(0.0, min(dur, float(b))), 3)
                        for b in (item.get("beats") or [])
                        if isinstance(b, (int, float))
                    }
                ),
                "media_url": f"/api/clips/{quote(folder_name)}/{clip_idx}/audio/{quote(fn)}",
            }
        )
    return enriched


def _resolve_cached_source_video(video_slug: str) -> Path | None:
    """Look up the full original source video locally without triggering a network download."""
    try:
        folder, _manifest_path, data = _load_manifest_or_404(video_slug)
    except HTTPException:
        return None

    source_type = str(data.get("source_type") or "youtube")
    video_url = str(data.get("video_url") or "")
    if source_type in ("local_file", "manual_studio") and video_url:
        local_p = Path(video_url)
        if local_p.is_file() and local_p.stat().st_size > 0:
            return local_p

    cache_dir = TEMP_DIR / "_source_cache" / folder.name
    if cache_dir.is_dir():
        cached_mp4 = cache_dir / "source_video.mp4"
        if cached_mp4.is_file() and cached_mp4.stat().st_size > 0:
            return cached_mp4
        for candidate in sorted(cache_dir.glob("source_video.*"), key=lambda p: p.stat().st_size, reverse=True):
            if not candidate.name.endswith(".part") and candidate.stat().st_size > 0:
                return candidate
    return None


def _resolve_library_clip_path(source_video_slug: str, source_clip_index: int) -> Path | None:
    try:
        src_folder = _resolve_output_folder(source_video_slug)
    except HTTPException:
        return None
    src_ws_raw = _clip_workspace_dir(src_folder, source_clip_index) / "raw_clip.mp4"
    if src_ws_raw.is_file() and src_ws_raw.stat().st_size > 0:
        return src_ws_raw
    manifest = src_folder / "clips_metadata.json"
    if manifest.is_file():
        try:
            mdata = json.loads(manifest.read_text(encoding="utf-8"))
            for c in mdata.get("clips", []):
                if int(c.get("index", -1)) == int(source_clip_index):
                    p = Path(str(c.get("file_path") or ""))
                    if p.is_file():
                        return p
        except Exception:
            return None
    return None


def _enrich_timeline_segments(
    clip: dict[str, Any],
    folder_name: str,
    clip_idx: int,
    main_media_url: str,
    main_thumb_url: str,
) -> tuple[list[dict[str, Any]], float, int]:
    """Return (enriched_segments, total_duration_seconds, inserted_clip_count)."""
    main_dur = max(0.5, round(float(clip.get("end_seconds", 30.0)) - float(clip.get("start_seconds", 0.0)), 2))
    raw_list = clip.get("timeline_segments")

    if not isinstance(raw_list, list) or not raw_list:
        default_seg = {
            "id": "main",
            "kind": "main",
            "label": str(clip.get("clip_title") or f"Clip #{clip_idx:02d}"),
            "duration": main_dur,
            "trim_start": 0.0,
            "trim_end": main_dur,
            "fit_mode": "cover",
            "muted": False,
            "volume": 1.0,
            "gap_before": 0.0,
            "transition_type": "none",
            "transition_duration": 0.4,
            "media_url": main_media_url,
            "thumb_url": main_thumb_url,
        }
        return [default_seg], main_dur, 0

    enriched: list[dict[str, Any]] = []
    inserted_count = 0

    for raw_seg in raw_list:
        if not isinstance(raw_seg, dict):
            continue
        kind = str(raw_seg.get("kind") or "main")
        t_type = str(raw_seg.get("transition_type") or "none").strip().lower()
        if t_type != "none" and t_type not in VALID_XFADE_TRANSITIONS:
            t_type = "none"
        t_dur = round(max(0.1, min(1.5, float(raw_seg.get("transition_duration", 0.4)))), 2)

        if kind == "main":
            t_start = max(0.0, min(main_dur - 0.1, float(raw_seg.get("trim_start", 0.0))))
            raw_te = raw_seg.get("trim_end")
            t_end = main_dur if raw_te is None else max(t_start + 0.1, min(main_dur, float(raw_te)))
            seg_thumb = (
                f"/api/clips/{quote(folder_name)}/{clip_idx}/frame?t={round(t_start + 0.2, 1)}&thumb_w=180"
                if t_start > 0.2
                else main_thumb_url
            )
            seg_obj = {
                "id": str(raw_seg.get("id") or f"main_{len(enriched)}"),
                "kind": "main",
                "label": str(raw_seg.get("label") or clip.get("clip_title") or f"Clip #{clip_idx:02d}"),
                "duration": main_dur,
                "trim_start": round(t_start, 2),
                "trim_end": round(t_end, 2),
                "fit_mode": "cover",
                "muted": bool(raw_seg.get("muted", False)),
                "volume": round(max(0.0, min(2.0, float(raw_seg.get("volume", 1.0)))), 2),
                "gap_before": round(max(0.0, min(300.0, float(raw_seg.get("gap_before", 0.0)))), 2),
                "transition_type": t_type,
                "transition_duration": t_dur,
                "media_url": main_media_url,
                "thumb_url": seg_thumb,
            }
            enriched.append(seg_obj)
            continue

        dur = max(0.2, float(raw_seg.get("duration", 3.0)))
        t_start = max(0.0, min(dur - 0.1, float(raw_seg.get("trim_start", 0.0))))
        raw_te = raw_seg.get("trim_end")
        t_end = dur if raw_te is None else max(t_start + 0.1, min(dur, float(raw_te)))

        media_url = ""
        thumb_url = ""
        if kind == "attachment":
            src_fn = str(raw_seg.get("source_filename") or "")
            if not src_fn:
                continue
            att_dir = _clip_attachments_dir(OUTPUT_DIR / folder_name, clip_idx)
            att_path = att_dir / src_fn
            if not att_path.is_file():
                continue
            media_url = f"/api/clips/{quote(folder_name)}/{clip_idx}/attachments/{quote(src_fn)}"
            thumb_name = f"{att_path.stem}_thumb.jpg"
            if (att_dir / thumb_name).is_file():
                thumb_url = f"/api/clips/{quote(folder_name)}/{clip_idx}/attachments/{quote(thumb_name)}"
        elif kind == "library_clip":
            src_slug = str(raw_seg.get("source_video_slug") or "")
            src_idx = int(raw_seg.get("source_clip_index") or 0)
            if not src_slug or src_idx <= 0:
                continue
            src_path = _resolve_library_clip_path(src_slug, src_idx)
            if src_path is None:
                continue
            if src_path.name == "raw_clip.mp4":
                media_url = f"/api/clips/{quote(src_slug)}/{src_idx}/raw"
            else:
                media_url = f"/api/media/{quote(src_slug)}/{quote(src_path.name)}"
            thumb_url = f"/api/clips/{quote(src_slug)}/{src_idx}/frame?t=1.0&thumb_w=180"
        elif kind == "source_range":
            src_slug = str(raw_seg.get("source_video_slug") or folder_name)
            media_url = f"/api/jobs/{quote(src_slug)}/source-video"
            thumb_url = f"/api/jobs/{quote(src_slug)}/source-frame?t={round(t_start, 1)}&thumb_w=180"
        else:
            continue

        inserted_count += 1
        enriched.append(
            {
                "id": str(raw_seg.get("id") or uuid.uuid4().hex[:8]),
                "kind": kind,
                "label": str(raw_seg.get("label") or "Inserted Clip"),
                "source_filename": raw_seg.get("source_filename"),
                "source_video_slug": raw_seg.get("source_video_slug"),
                "source_clip_index": raw_seg.get("source_clip_index"),
                "duration": round(dur, 2),
                "trim_start": round(t_start, 2),
                "trim_end": round(t_end, 2),
                "fit_mode": "contain" if str(raw_seg.get("fit_mode")) == "contain" else "cover",
                "muted": bool(raw_seg.get("muted", False)),
                "volume": round(max(0.0, min(2.0, float(raw_seg.get("volume", 1.0)))), 2),
                "crop_zoom": round(max(0.15, min(2.2, float(raw_seg.get("crop_zoom", 0.32 if str(raw_seg.get("fit_mode")) == "contain" else 1.0)))), 3),
                "crop_x": round(max(-1.0, min(1.0, float(raw_seg.get("crop_x", 0.0)))), 3),
                "crop_y": round(max(-1.0, min(1.0, float(raw_seg.get("crop_y", 0.0)))), 3),
                "transition_type": t_type,
                "transition_duration": t_dur,
                "gap_before": round(max(0.0, min(300.0, float(raw_seg.get("gap_before", 0.0)))), 2),
                "media_url": media_url,
                "thumb_url": thumb_url,
            }
        )

    if not enriched:
        enriched.append(
            {
                "id": "main",
                "kind": "main",
                "label": str(clip.get("clip_title") or f"Clip #{clip_idx:02d}"),
                "duration": main_dur,
                "trim_start": 0.0,
                "trim_end": main_dur,
                "fit_mode": "cover",
                "muted": False,
                "transition_type": "none",
                "transition_duration": 0.4,
                "gap_before": 0.0,
                "media_url": main_media_url,
                "thumb_url": main_thumb_url,
            }
        )

    # Compute accurate combined duration accounting for dead-air gaps & transition overlaps
    total_dur = 0.0
    for i, seg in enumerate(enriched):
        seg_len = max(0.1, float(seg["trim_end"]) - float(seg["trim_start"]))
        gap_s = max(0.0, float(seg.get("gap_before") or 0.0))
        if i == 0:
            total_dur = gap_s + seg_len
        else:
            prev = enriched[i - 1]
            prev_t = str(prev.get("transition_type") or "none")
            prev_d = float(prev.get("transition_duration") or 0.4)
            overlap = (
                min(prev_d, total_dur * 0.45, seg_len * 0.45)
                if gap_s <= 0.04 and prev_t in VALID_XFADE_TRANSITIONS and total_dur > 0.25 and seg_len > 0.25
                else 0.0
            )
            total_dur = max(0.1, total_dur + gap_s + seg_len - overlap)

    return enriched, round(total_dur, 2), inserted_count


def _save_workspace_words(ws_dir: Path, words: list[WordTimestamp]) -> None:
    ws_dir.mkdir(parents=True, exist_ok=True)
    payload = [
        {"word": w.word, "start": w.start, "end": w.end, "probability": w.probability}
        for w in words
    ]
    (ws_dir / "words.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def _load_workspace_words(ws_dir: Path) -> list[WordTimestamp] | None:
    words_file = ws_dir / "words.json"
    if not words_file.is_file():
        return None
    try:
        raw = json.loads(words_file.read_text(encoding="utf-8"))
        return [
            WordTimestamp(
                word=str(item["word"]),
                start=float(item["start"]),
                end=float(item["end"]),
                probability=float(item.get("probability", 1.0)),
            )
            for item in raw
        ]
    except Exception:
        return None


def _enrich_clip_dict(clip: dict[str, Any], folder_name: str) -> dict[str, Any]:
    file_path = Path(clip.get("file_path", ""))
    filename = file_path.name
    stat = file_path.stat() if file_path.exists() else None
    size_bytes = stat.st_size if stat else 0
    mtime_tag = int(stat.st_mtime) if stat else 0
    clip_idx = int(clip.get("index", 0))
    ws_dir = _clip_workspace_dir(OUTPUT_DIR / folder_name, clip_idx)
    ws_raw = ws_dir / "raw_clip.mp4"
    ws_words = ws_dir / "words.json"
    has_raw_workspace = ws_raw.is_file()
    has_words = ws_words.is_file()
    ws_mtime = int(ws_raw.stat().st_mtime) if has_raw_workspace else 0
    default_hook_text = str(clip.get("hook_text") if clip.get("hook_text") is not None else clip.get("clip_title") or "")
    thumb_path_str = str(clip.get("thumbnail_path") or "")
    thumb_file = Path(thumb_path_str) if thumb_path_str else None
    thumb_exists = bool(thumb_file and thumb_file.is_file())
    thumb_mtime = int(thumb_file.stat().st_mtime) if thumb_exists and thumb_file else 0
    thumb_name = thumb_file.name if thumb_exists and thumb_file else None
    raw_video_url = (
        f"/api/clips/{quote(folder_name)}/{clip_idx}/raw?v={ws_mtime}"
        if has_raw_workspace
        else None
    )
    media_url = f"/api/media/{quote(folder_name)}/{quote(filename)}?v={mtime_tag}"
    main_thumb_preview = f"/api/clips/{quote(folder_name)}/{clip_idx}/frame?t=1.0&thumb_w=180"
    timeline_segments, total_timeline_duration, inserted_clip_count = _enrich_timeline_segments(
        clip=clip,
        folder_name=folder_name,
        clip_idx=clip_idx,
        main_media_url=raw_video_url or media_url,
        main_thumb_url=main_thumb_preview,
    )
    return {
        **clip,
        "layout_mode": str(clip.get("layout_mode") or DEFAULT_LAYOUT_MODE),
        "crop_zoom": float(clip.get("crop_zoom", 1.0)),
        "crop_x": float(clip.get("crop_x", 0.0)),
        "crop_y": float(clip.get("crop_y", 0.0)),
        "bg_mode": str(clip.get("bg_mode") or DEFAULT_BG_MODE),
        "bg_color": str(clip.get("bg_color") or DEFAULT_BG_COLOR),
        "bg_blur": float(clip.get("bg_blur", DEFAULT_BG_BLUR)),
        "split_ratio": float(clip.get("split_ratio", 0.36)),
        "face_x": float(clip.get("face_x", 0.78)),
        "face_y": float(clip.get("face_y", -0.75)),
        "face_zoom": float(clip.get("face_zoom", 2.4)),
        "game_x": float(clip.get("game_x", 0.0)),
        "game_y": float(clip.get("game_y", 0.0)),
        "game_zoom": float(clip.get("game_zoom", 1.1)),
        "hook_enabled": bool(clip.get("hook_enabled", True)),
        "hook_text": default_hook_text,
        "hook_style": str(clip.get("hook_style") or DEFAULT_HOOK_STYLE),
        "hook_y": float(clip.get("hook_y", DEFAULT_HOOK_Y)),
        "hook_scale": float(clip.get("hook_scale", DEFAULT_HOOK_SCALE)),
        "caption_enabled": bool(clip.get("caption_enabled", True)),
        "caption_preset": str(clip.get("caption_preset") or DEFAULT_CAPTION_PRESET),
        "caption_position_y": float(clip.get("caption_position_y", DEFAULT_CAPTION_POSITION_Y)),
        "caption_scale": float(clip.get("caption_scale", DEFAULT_CAPTION_SCALE)),
        "caption_style": clip.get("caption_style"),
        "thumbnail_url": (
            f"/api/thumbnail/{quote(folder_name)}/{quote(thumb_name)}?v={thumb_mtime}"
            if thumb_name
            else None
        ),
        "thumbnail_download_url": (
            f"/api/download-thumbnail/{quote(folder_name)}/{quote(thumb_name)}"
            if thumb_name
            else None
        ),
        "thumbnail_filename": thumb_name,
        "thumbnail_time": float(clip.get("thumbnail_time", 1.2)),
        "thumbnail_text_enabled": bool(clip.get("thumbnail_text_enabled", True)),
        "thumbnail_text": str(
            clip.get("thumbnail_text") if clip.get("thumbnail_text") is not None else default_hook_text
        ),
        "thumbnail_style": str(clip.get("thumbnail_style") or DEFAULT_HOOK_STYLE),
        "thumbnail_y": float(clip.get("thumbnail_y", 0.2)),
        "thumbnail_scale": float(clip.get("thumbnail_scale", 1.15)),
        "thumbnail_vibrancy": bool(clip.get("thumbnail_vibrancy", True)),
        "thumbnail_zoom": (
            float(clip["thumbnail_zoom"])
            if clip.get("thumbnail_zoom") is not None
            else float(clip.get("crop_zoom", 1.0))
        ),
        "thumbnail_crop_x": (
            float(clip["thumbnail_crop_x"])
            if clip.get("thumbnail_crop_x") is not None
            else float(clip.get("crop_x", 0.0))
        ),
        "thumbnail_crop_y": (
            float(clip["thumbnail_crop_y"])
            if clip.get("thumbnail_crop_y") is not None
            else float(clip.get("crop_y", 0.0))
        ),
        "timeline_segments": timeline_segments,
        "hook_items": clip.get("hook_items"),
        "caption_items": clip.get("caption_items"),
        "audio_items": _enrich_audio_items(clip, folder_name, clip_idx),
        "shape_items": clip.get("shape_items") or [],
        "total_timeline_duration": total_timeline_duration,
        "inserted_clip_count": inserted_clip_count,
        "has_raw_workspace": has_raw_workspace,
        "render_dirty": bool(clip.get("render_dirty", False)),
        "raw_video_url": raw_video_url,
        "words_url": (
            f"/api/clips/{quote(folder_name)}/{clip_idx}/words?v={ws_mtime}"
            if has_words
            else None
        ),
        "filename": filename,
        "video_slug": folder_name,
        "size_mb": round(size_bytes / (1024 * 1024), 2),
        "media_url": media_url,
        "download_url": f"/api/download/{quote(folder_name)}/{quote(filename)}",
        "start_label": format_mmss(float(clip.get("start_seconds", 0))),
        "end_label": format_mmss(float(clip.get("end_seconds", 0))),
    }


def _load_recent_jobs() -> list[dict[str, Any]]:
    jobs: list[dict[str, Any]] = []
    if not OUTPUT_DIR.exists():
        return jobs

    for manifest_path in sorted(
        OUTPUT_DIR.glob("*/clips_metadata.json"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    ):
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            folder = manifest_path.parent
            clips = [
                _enrich_clip_dict(c, folder.name)
                for c in data.get("clips", [])
                if Path(c.get("file_path", "")).exists()
            ]
            if clips:
                max_clip_end = max(float(c.get("end_seconds", 0)) for c in clips)
                video_duration = float(data.get("video_duration") or max_clip_end)
                jobs.append(
                    {
                        "video_slug": folder.name,
                        "output_folder": str(folder),
                        "video_title": data.get("video_title", folder.name),
                        "video_url": data.get("video_url", ""),
                        "video_duration": video_duration,
                        "caption_preset": data.get("caption_preset", DEFAULT_CAPTION_PRESET),
                        "whisper_model": data.get("whisper_model", DEFAULT_WHISPER_MODEL),
                        "created_at": int(manifest_path.stat().st_mtime),
                        "clips": clips,
                    }
                )
        except Exception:
            continue
    return jobs


def _resolve_output_folder(video_slug: str) -> Path:
    base = OUTPUT_DIR.resolve()
    folder = (base / video_slug).resolve()
    if folder == base or not str(folder).startswith(str(base)) or not folder.is_dir():
        raise HTTPException(status_code=404, detail="Clip folder not found.")
    return folder


def _load_manifest_or_404(video_slug: str) -> tuple[Path, Path, dict[str, Any]]:
    folder = _resolve_output_folder(video_slug)
    manifest_path = folder / "clips_metadata.json"
    if not manifest_path.is_file():
        raise HTTPException(status_code=404, detail="Clip metadata manifest not found.")
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    return folder, manifest_path, data


def _ensure_source_video_cached(video_slug: str, video_url: str) -> Path:
    """Return cached 16:9 source video for re-trimming/re-cropping, downloading once if missing."""
    cache_dir = TEMP_DIR / "_source_cache" / video_slug
    cache_dir.mkdir(parents=True, exist_ok=True)
    cached_mp4 = cache_dir / "source_video.mp4"
    if cached_mp4.is_file() and cached_mp4.stat().st_size > 0:
        return cached_mp4
    existing = sorted(cache_dir.glob("source_video.*"), key=lambda p: p.stat().st_size, reverse=True)
    for candidate in existing:
        if not candidate.name.endswith(".part") and candidate.stat().st_size > 0:
            return candidate
    if not video_url:
        raise HTTPException(
            status_code=400,
            detail="Original YouTube URL is missing for this clip; cannot re-download source video.",
        )
    return download_source_video(url=video_url, job_dir=cache_dir, cookies_path=get_cookies_path())


def _count_temp_items() -> int:
    if not TEMP_DIR.exists():
        return 0
    return sum(1 for _ in TEMP_DIR.iterdir())


# ---------------------------------------------------------------------------
# Request Models
# ---------------------------------------------------------------------------
class ApiKeyPayload(BaseModel):
    api_key: str = ""


class LocalVideoInspectRequest(BaseModel):
    path: str = Field(..., min_length=1, max_length=2000)


class ManualStudioImportRequest(BaseModel):
    local_file_path: str = Field(..., min_length=1, max_length=2000)
    clip_title: str | None = Field(default=None, max_length=160)
    layout_mode: Literal["fill", "split", "wide", "uncropped"] = DEFAULT_LAYOUT_MODE
    transcribe_captions: bool = False
    whisper_model: str = DEFAULT_WHISPER_MODEL
    caption_preset: str = DEFAULT_CAPTION_PRESET


class OllamaUrlPayload(BaseModel):
    base_url: str = ""


class OllamaPullPayload(BaseModel):
    model: str = Field(..., min_length=1, max_length=120)


class OpenFolderPayload(BaseModel):
    video_slug: str | None = None


class StartJobRequest(BaseModel):
    source_type: Literal["youtube", "local_file"] = "youtube"
    url: str = Field(default="")
    local_file_path: str | None = None
    ai_provider: Literal["ollama", "offline", "gemini"] = DEFAULT_AI_PROVIDER
    ollama_model: str = DEFAULT_OLLAMA_MODEL
    gemini_model: str = DEFAULT_GEMINI_MODEL
    layout_mode: Literal["fill", "split", "wide", "uncropped"] = DEFAULT_LAYOUT_MODE
    split_ratio: float = Field(default=0.36, ge=0.24, le=0.56)
    face_x: float = Field(default=0.78, ge=-1.0, le=1.0)
    face_y: float = Field(default=-0.75, ge=-1.0, le=1.0)
    face_zoom: float = Field(default=2.4, ge=1.2, le=4.5)
    game_x: float = Field(default=0.0, ge=-1.0, le=1.0)
    game_y: float = Field(default=0.0, ge=-1.0, le=1.0)
    game_zoom: float = Field(default=1.1, ge=1.0, le=2.5)
    clip_count: int = Field(default=DEFAULT_CLIP_COUNT, ge=MIN_CLIP_COUNT, le=MAX_CLIP_COUNT)
    min_duration: int = Field(default=DEFAULT_MIN_DURATION, ge=10, le=120)
    max_duration: int = Field(default=DEFAULT_MAX_DURATION, ge=15, le=180)
    whisper_model: str = DEFAULT_WHISPER_MODEL
    caption_preset: str = DEFAULT_CAPTION_PRESET
    prompt_preset: str = DEFAULT_PROMPT_PRESET
    custom_prompt: str = Field(default="", max_length=MAX_CUSTOM_PROMPT_LENGTH)
    auto_clean_temp: bool = True


class TimelineSegmentPayload(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    kind: Literal["main", "attachment", "library_clip", "source_range"] = "main"
    label: str = Field(default="Clip", max_length=160)
    source_filename: str | None = None
    source_video_slug: str | None = None
    source_clip_index: int | None = None
    duration: float = Field(default=3.0, ge=0.1)
    trim_start: float = Field(default=0.0, ge=0.0)
    trim_end: float | None = Field(default=None, ge=0.1)
    fit_mode: Literal["cover", "contain"] = "cover"
    muted: bool = False
    volume: float = Field(default=1.0, ge=0.0, le=2.0)
    crop_zoom: float = Field(default=1.0, ge=0.15, le=2.2)
    crop_x: float = Field(default=0.0, ge=-1.0, le=1.0)
    crop_y: float = Field(default=0.0, ge=-1.0, le=1.0)
    transition_type: Literal[
        "none", "fade", "fadeblack", "fadewhite", "slideleft", "slideright", "wipeleft", "smoothleft"
    ] = "none"
    transition_duration: float = Field(default=0.4, ge=0.1, le=1.5)
    gap_before: float = Field(default=0.0, ge=0.0, le=300.0)


class OverlayKeyframePayload(BaseModel):
    t: float = Field(..., ge=0.0)
    x: float = Field(..., ge=0.0, le=1.0)
    y: float = Field(..., ge=0.0, le=1.0)
    scale: float = Field(default=1.0, ge=0.5, le=2.0)


class CaptionStyleOverridePayload(BaseModel):
    font_name: str | None = Field(default=None, max_length=64)
    primary_color_hex: str | None = Field(default=None, max_length=16)
    highlight_color_hex: str | None = Field(default=None, max_length=16)
    outline_color_hex: str | None = Field(default=None, max_length=16)
    shadow_color_hex: str | None = Field(default=None, max_length=16)
    outline_width: float | None = Field(default=None, ge=0.0, le=14.0)
    shadow_depth: float | None = Field(default=None, ge=0.0, le=10.0)
    bold: bool | None = None
    italic: bool | None = None
    text_case: Literal["upper", "normal", "lower"] | None = None
    active_word_highlight: bool | None = None
    box_enabled: bool | None = None
    box_color_hex: str | None = Field(default=None, max_length=16)
    box_opacity: float | None = Field(default=None, ge=0.0, le=1.0)
    box_radius: int | None = Field(default=None, ge=0, le=48)
    letter_spacing: float | None = Field(default=None, ge=-2.0, le=10.0)
    position_x: float | None = Field(default=None, ge=0.08, le=0.92)


class HookTrackItemPayload(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    text: str = Field(default="", max_length=160)
    start_seconds: float = Field(default=0.0, ge=0.0)
    end_seconds: float = Field(default=4.0, gt=0.0)
    style: Literal["pill", "dark", "highlight", "bold"] = DEFAULT_HOOK_STYLE
    x: float = Field(default=0.5, ge=0.05, le=0.95)
    y: float = Field(default=DEFAULT_HOOK_Y, ge=0.06, le=0.88)
    scale: float = Field(default=DEFAULT_HOOK_SCALE, ge=0.65, le=1.55)
    keyframes: list[OverlayKeyframePayload] = Field(default_factory=list)


class WordCuePayload(BaseModel):
    word: str = Field(default="", max_length=80)
    start: float = Field(default=0.0, ge=0.0)
    end: float = Field(default=0.2, ge=0.0)


class CaptionTrackItemPayload(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    text: str = Field(default="", max_length=240)
    start_seconds: float = Field(default=0.0, ge=0.0)
    end_seconds: float = Field(default=2.0, gt=0.0)
    words: list[WordCuePayload] | None = None
    x: float | None = Field(default=None, ge=0.05, le=0.95)
    y: float | None = Field(default=None, ge=0.08, le=0.92)
    scale: float | None = Field(default=None, ge=0.65, le=1.55)
    segment_id: str | None = Field(default=None, max_length=64)
    keyframes: list[OverlayKeyframePayload] = Field(default_factory=list)


class AudioTrackItemPayload(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    label: str = Field(default="Music", max_length=160)
    source_filename: str = Field(..., min_length=1, max_length=240)
    duration: float = Field(default=10.0, ge=0.2)
    start_seconds: float = Field(default=0.0, ge=0.0)
    end_seconds: float = Field(default=10.0, gt=0.0)
    trim_start: float = Field(default=0.0, ge=0.0)
    volume: float = Field(default=0.28, ge=0.0, le=1.5)
    fade_in: float = Field(default=0.4, ge=0.0, le=3.0)
    fade_out: float = Field(default=0.6, ge=0.0, le=3.0)
    muted: bool = False
    beats: list[float] = Field(default_factory=list)


class ShapeKeyframePayload(BaseModel):
    t: float = Field(..., ge=0.0)
    x: float = Field(..., ge=0.0, le=1.0)
    y: float = Field(..., ge=0.0, le=1.0)
    width: float = Field(..., ge=0.02, le=1.0)
    height: float = Field(..., ge=0.02, le=1.0)


class ShapeTrackItemPayload(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    label: str = Field(default="Shape", max_length=120)
    shape: Literal["rect", "rounded", "ellipse"] = "rounded"
    start_seconds: float = Field(default=0.0, ge=0.0)
    end_seconds: float = Field(default=4.0, gt=0.0)
    x: float = Field(default=0.5, ge=0.0, le=1.0)
    y: float = Field(default=0.5, ge=0.0, le=1.0)
    width: float = Field(default=0.28, ge=0.02, le=1.0)
    height: float = Field(default=0.14, ge=0.02, le=1.0)
    color: str = Field(default="#181715", max_length=16)
    opacity: float = Field(default=0.92, ge=0.05, le=1.0)
    border_color: str = Field(default="#FFFFFF", max_length=16)
    border_width: float = Field(default=0.0, ge=0.0, le=12.0)
    corner_radius: float = Field(default=0.22, ge=0.0, le=0.5)
    keyframes: list[ShapeKeyframePayload] = Field(default_factory=list)


class TrackShapeRequest(BaseModel):
    anchor_time: float = Field(..., ge=0.0)
    start_seconds: float = Field(..., ge=0.0)
    end_seconds: float = Field(..., gt=0.0)
    x: float = Field(..., ge=0.0, le=1.0)
    y: float = Field(..., ge=0.0, le=1.0)
    width: float = Field(..., ge=0.02, le=1.0)
    height: float = Field(..., ge=0.02, le=1.0)
    segment_kind: Literal["main", "attachment", "library_clip", "source_range"] = "main"
    segment_source_filename: str | None = None
    segment_source_video_slug: str | None = None
    segment_source_clip_index: int | None = None
    segment_trim_start: float = Field(default=0.0, ge=0.0)
    segment_trim_end: float | None = Field(default=None, ge=0.1)
    segment_timeline_start: float = Field(default=0.0, ge=0.0)
    segment_timeline_end: float = Field(default=10.0, gt=0.0)
    segment_fit_mode: Literal["cover", "contain"] = "cover"
    layout_mode: Literal["fill", "split", "wide", "uncropped"] = DEFAULT_LAYOUT_MODE
    crop_zoom: float = Field(default=1.0, ge=0.15, le=2.2)
    crop_x: float = Field(default=0.0, ge=-1.0, le=1.0)
    crop_y: float = Field(default=0.0, ge=-1.0, le=1.0)
    bg_mode: Literal["blur", "color"] | None = None
    bg_color: str | None = Field(default=None, max_length=16)
    bg_blur: float | None = Field(default=None, ge=0.0, le=40.0)
    split_ratio: float = Field(default=0.36, ge=0.24, le=0.56)
    face_x: float = Field(default=0.78, ge=-1.0, le=1.0)
    face_y: float = Field(default=-0.75, ge=-1.0, le=1.0)
    face_zoom: float = Field(default=2.4, ge=1.2, le=4.5)
    game_x: float = Field(default=0.0, ge=-1.0, le=1.0)
    game_y: float = Field(default=0.0, ge=-1.0, le=1.0)
    game_zoom: float = Field(default=1.1, ge=1.0, le=2.5)
    track_mode: Literal["object", "head"] = "object"
    auto_detect_head: bool = False
    anchor_offset: Literal["center", "above", "below", "keep"] = "center"


class TranscribeSegmentRequest(BaseModel):
    segment_id: str = Field(..., min_length=1, max_length=64)
    segment_kind: Literal["main", "attachment", "library_clip", "source_range"] = "main"
    segment_source_filename: str | None = None
    segment_source_video_slug: str | None = None
    segment_source_clip_index: int | None = None
    trim_start: float = Field(default=0.0, ge=0.0)
    trim_end: float | None = Field(default=None, ge=0.1)
    whisper_model: str | None = None
    language: str = Field(default="en", max_length=16)


class UpdateClipRequest(BaseModel):
    clip_title: str = Field(..., min_length=1, max_length=160)
    reason: str = Field(default="", max_length=500)
    start_seconds: float = Field(..., ge=0.0)
    end_seconds: float = Field(..., gt=0.0)
    layout_mode: Literal["fill", "split", "wide", "uncropped"] = DEFAULT_LAYOUT_MODE
    crop_zoom: float = Field(default=1.0, ge=0.15, le=2.2)
    crop_x: float = Field(default=0.0, ge=-1.0, le=1.0)
    crop_y: float = Field(default=0.0, ge=-1.0, le=1.0)
    bg_mode: Literal["blur", "color"] | None = None
    bg_color: str | None = Field(default=None, max_length=16)
    bg_blur: float | None = Field(default=None, ge=0.0, le=40.0)
    split_ratio: float = Field(default=0.36, ge=0.24, le=0.56)
    face_x: float = Field(default=0.78, ge=-1.0, le=1.0)
    face_y: float = Field(default=-0.75, ge=-1.0, le=1.0)
    face_zoom: float = Field(default=2.4, ge=1.2, le=4.5)
    game_x: float = Field(default=0.0, ge=-1.0, le=1.0)
    game_y: float = Field(default=0.0, ge=-1.0, le=1.0)
    game_zoom: float = Field(default=1.1, ge=1.0, le=2.5)
    hook_enabled: bool | None = None
    hook_text: str | None = Field(default=None, max_length=140)
    hook_style: Literal["pill", "dark", "highlight", "bold"] | None = None
    hook_y: float | None = Field(default=None, ge=0.06, le=0.88)
    hook_scale: float | None = Field(default=None, ge=0.65, le=1.55)
    caption_enabled: bool | None = None
    caption_preset: str | None = None
    caption_position_y: float | None = Field(default=None, ge=0.08, le=0.92)
    caption_scale: float | None = Field(default=None, ge=0.65, le=1.55)
    caption_style: CaptionStyleOverridePayload | None = None
    clear_caption_style: bool = False
    timeline_segments: list[TimelineSegmentPayload] | None = None
    hook_items: list[HookTrackItemPayload] | None = None
    caption_items: list[CaptionTrackItemPayload] | None = None
    audio_items: list[AudioTrackItemPayload] | None = None
    shape_items: list[ShapeTrackItemPayload] | None = None
    clear_caption_items: bool = False
    bake_now: bool = False


class GenerateThumbnailRequest(BaseModel):
    timestamp_seconds: float = Field(default=1.2, ge=0.0)
    text_enabled: bool = True
    text: str = Field(default="", max_length=140)
    style: Literal["pill", "dark", "highlight", "bold"] = DEFAULT_HOOK_STYLE
    text_y: float = Field(default=0.2, ge=0.06, le=0.88)
    text_scale: float = Field(default=1.15, ge=0.65, le=1.6)
    enhance_vibrancy: bool = True
    layout_mode: Literal["fill", "split", "wide", "uncropped"] | None = None
    crop_zoom: float | None = Field(default=None, ge=0.15, le=2.2)
    crop_x: float | None = Field(default=None, ge=-1.0, le=1.0)
    crop_y: float | None = Field(default=None, ge=-1.0, le=1.0)
    bg_mode: Literal["blur", "color"] | None = None
    bg_color: str | None = Field(default=None, max_length=16)
    bg_blur: float | None = Field(default=None, ge=0.0, le=40.0)
    split_ratio: float | None = Field(default=None, ge=0.24, le=0.56)
    face_x: float | None = Field(default=None, ge=-1.0, le=1.0)
    face_y: float | None = Field(default=None, ge=-1.0, le=1.0)
    face_zoom: float | None = Field(default=None, ge=1.2, le=4.5)
    game_x: float | None = Field(default=None, ge=-1.0, le=1.0)
    game_y: float | None = Field(default=None, ge=-1.0, le=1.0)
    game_zoom: float | None = Field(default=None, ge=1.0, le=2.5)


# ---------------------------------------------------------------------------
# Job State & Pipeline Worker (Cancelable)
# ---------------------------------------------------------------------------
@dataclass
class PipelineJob:
    job_id: str
    status: str = "running"  # "running" | "complete" | "cancelled" | "error"
    stage: int = 0
    stage_label: str = "Initializing..."
    logs: list[str] = field(default_factory=list)
    events: queue.Queue[dict[str, Any]] = field(default_factory=queue.Queue)
    cancel_event: threading.Event = field(default_factory=threading.Event)
    started_at: float = field(default_factory=time.monotonic)
    result: dict[str, Any] | None = None
    error: str | None = None

    def emit(self, event_type: str, payload: dict[str, Any]) -> None:
        self.events.put({"type": event_type, "data": payload})


_JOBS: dict[str, PipelineJob] = {}
_EDIT_CANCEL_EVENTS: dict[str, threading.Event] = {}


def _run_pipeline_worker(job: PipelineJob, req: StartJobRequest, api_key: str) -> None:
    job_dir = TEMP_DIR / job.job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    cookies_path = get_cookies_path()
    rendered_clips: list[dict[str, Any]] = []
    cancel_ev = job.cancel_event
    stage_t0 = time.monotonic()

    def push_stage(stage_num: int, label: str, detail: str | None = None) -> None:
        nonlocal stage_t0
        if cancel_ev.is_set():
            raise JobCancelledError("Cancelled by user.")
        stage_t0 = time.monotonic()
        job.stage = stage_num
        job.stage_label = label
        if detail:
            job.logs.append(detail)
        job.emit("stage", {"stage": stage_num, "label": label, "detail": detail})

    def push_log(message: str) -> None:
        job.logs.append(message)
        job.emit("log", {"message": message})

    try:
        # Stage 1: Unified MediaSource (YouTube URL or Local Video File Prep)
        if req.source_type == "local_file" and req.local_file_path:
            local_video_path = Path(req.local_file_path).resolve()
            push_stage(1, "Inspecting local video file...", f"Stage 1: Probing local video {local_video_path.name}...")
            meta = load_local_video_metadata(local_video_path, job_dir)
            if not meta.transcript_text.strip():
                push_log("Transcribing local video audio with faster-whisper (base, int8)...")
                segments, transcript_text, fb_device = transcribe_audio_fallback(
                    audio_path=local_video_path,
                    model_size="base",
                    cancel_event=cancel_ev,
                )
                meta.transcript_segments = segments
                meta.transcript_text = transcript_text
                meta.transcript_source = f"whisper_local ({fb_device})"
        else:
            push_stage(1, "Fetching metadata, transcript & heatmap...", "Stage 1: Pulling YouTube metadata and captions...")
            meta = fetch_metadata_and_transcript(
                url=req.url,
                job_dir=job_dir,
                cookies_path=cookies_path,
                cancel_event=cancel_ev,
            )

            if not meta.transcript_text.strip():
                push_log("No YouTube captions found — downloading audio-only track for faster-whisper fallback...")
                audio_path = download_audio_only(
                    url=meta.webpage_url,
                    job_dir=job_dir,
                    cookies_path=cookies_path,
                    cancel_event=cancel_ev,
                )
                segments, transcript_text, fb_device = transcribe_audio_fallback(
                    audio_path=audio_path,
                    model_size="base",
                    cancel_event=cancel_ev,
                )
                meta.transcript_segments = segments
                meta.transcript_text = transcript_text
                meta.transcript_source = f"whisper_fallback ({fb_device})"
                push_log(f"Fallback transcription complete ({len(segments)} blocks on {fb_device.upper()}).")
            else:
                push_log(
                    f"Loaded {len(meta.transcript_segments)} transcript blocks ({meta.transcript_source}) "
                    f"and {len(meta.heatmap_peaks)} heatmap peaks ({time.monotonic() - stage_t0:.1f}s)."
                )

        job.emit(
            "meta",
            {
                "title": meta.title,
                "duration": meta.duration,
                "duration_label": format_mmss(meta.duration),
                "thumbnail_url": meta.thumbnail_url,
                "transcript_blocks": len(meta.transcript_segments),
                "transcript_source": meta.transcript_source,
                "heatmap_peaks": len(meta.heatmap_peaks),
            },
        )

        if not meta.transcript_text.strip():
            raise RuntimeError("Could not extract any spoken transcript from this video.")

        # Stage 2: Viral Highlight Selection (Local Ollama / Offline Heatmap / Optional Gemini)
        captured_usage: list[GeminiUsageMetadata] = []
        active_model_label = req.gemini_model
        s2_start = time.monotonic()
        preset_obj = PROMPT_PRESETS.get(req.prompt_preset, PROMPT_PRESETS[DEFAULT_PROMPT_PRESET])
        prompt_note = f"{preset_obj.label}" + (" + custom prompt" if req.custom_prompt.strip() else "")

        if req.ai_provider == "ollama":
            active_model_label = f"ollama/{req.ollama_model}"
            push_stage(
                2,
                f"Finding top {req.clip_count} moments ({req.ollama_model} · {preset_obj.label})...",
                f"Stage 2: Analyzing transcript locally with Ollama ({req.ollama_model}, {prompt_note})...",
            )
            clips = find_viral_clips_ollama(
                title=meta.title,
                duration_seconds=meta.duration,
                transcript_text=meta.transcript_text,
                heatmap_peaks=meta.heatmap_peaks,
                model=req.ollama_model,
                base_url=load_ollama_url(),
                clip_count=req.clip_count,
                min_duration=req.min_duration,
                max_duration=req.max_duration,
                prompt_preset=req.prompt_preset,
                custom_prompt=req.custom_prompt,
                transcript_segments=meta.transcript_segments,
                status_callback=push_log,
                usage_callback=captured_usage.append,
                cancel_event=cancel_ev,
            )
        elif req.ai_provider == "offline":
            active_model_label = "offline/heatmap"
            push_stage(
                2,
                f"Finding top {req.clip_count} moments offline ({preset_obj.label})...",
                f"Stage 2: Scoring YouTube Most Replayed heatmap & spoken hooks offline ({prompt_note})...",
            )
            clips = find_viral_clips_offline(
                title=meta.title,
                duration_seconds=meta.duration,
                transcript_segments=meta.transcript_segments,
                heatmap_peaks=meta.heatmap_peaks,
                clip_count=req.clip_count,
                min_duration=req.min_duration,
                max_duration=req.max_duration,
                prompt_preset=req.prompt_preset,
                custom_prompt=req.custom_prompt,
                status_callback=push_log,
            )
        else:
            push_stage(
                2,
                f"Finding top {req.clip_count} moments ({req.gemini_model} · {preset_obj.label})...",
                f"Stage 2: Analyzing transcript with {req.gemini_model} ({prompt_note})...",
            )
            clips = find_viral_clips(
                api_key=api_key,
                title=meta.title,
                duration_seconds=meta.duration,
                transcript_text=meta.transcript_text,
                heatmap_peaks=meta.heatmap_peaks,
                model=req.gemini_model,
                clip_count=req.clip_count,
                min_duration=req.min_duration,
                max_duration=req.max_duration,
                prompt_preset=req.prompt_preset,
                custom_prompt=req.custom_prompt,
                transcript_segments=meta.transcript_segments,
                status_callback=push_log,
                usage_callback=captured_usage.append,
                cancel_event=cancel_ev,
            )

        s2_elapsed = time.monotonic() - s2_start
        token_meta = captured_usage[-1] if captured_usage else None
        usage_after_ai = _record_usage(
            active_model_label,
            clips_count=0,
            increment_request=(req.ai_provider != "offline"),
            token_usage=token_meta,
        )
        job.emit("usage", usage_after_ai)
        if token_meta and token_meta.total_tokens > 0:
            push_log(
                f"Selected {len(clips)} viral clips in {s2_elapsed:.1f}s "
                f"({token_meta.total_tokens:,} tokens on {token_meta.model})."
            )
        else:
            push_log(f"Selected {len(clips)} viral highlight clips in {s2_elapsed:.1f}s ({active_model_label}).")

        # Stage 3: Source Video Acquisition (stored in _source_cache so Full Video Editor needs zero re-download)
        if req.source_type == "local_file" and req.local_file_path:
            source_video = Path(req.local_file_path).resolve()
            push_stage(3, "Using local source video...", f"Stage 3: Reading local source {source_video.name}")
        else:
            source_cache_dir = TEMP_DIR / "_source_cache" / meta.video_slug
            source_cache_dir.mkdir(parents=True, exist_ok=True)
            existing_cached = _resolve_cached_source_video(meta.video_slug)
            if existing_cached and existing_cached.is_file():
                source_video = existing_cached
                push_stage(3, "Using cached source video...", f"Stage 3: Reusing cached {source_video.name}")
            else:
                push_stage(3, "Downloading source video (up to 1080p MP4)...", "Stage 3: Downloading H.264/AAC source video...")
                source_video = download_source_video(
                    url=meta.webpage_url,
                    job_dir=source_cache_dir,
                    cookies_path=cookies_path,
                    progress_callback=push_log,
                    cancel_event=cancel_ev,
                )
                push_log(f"Downloaded source video: {source_video.name}")

        output_folder = OUTPUT_DIR / meta.video_slug
        output_folder.mkdir(parents=True, exist_ok=True)

        total = len(clips)
        for idx, clip in enumerate(clips, start=1):
            if cancel_ev.is_set():
                raise JobCancelledError("Cancelled by user.")

            clip_dir = job_dir / f"clip_{idx:02d}"
            clip_dir.mkdir(parents=True, exist_ok=True)
            ws_dir = _clip_workspace_dir(output_folder, idx)
            ws_dir.mkdir(parents=True, exist_ok=True)
            ws_raw_clip = ws_dir / "raw_clip.mp4"

            push_stage(3, f"Cutting raw clip {idx}/{total}...", f"Cutting clip {idx}/{total}: {clip.clip_title}")
            cut_raw_clip(
                source_video=source_video,
                output_path=ws_raw_clip,
                start_seconds=clip.start_seconds,
                end_seconds=clip.end_seconds,
                cancel_event=cancel_ev,
            )

            push_stage(4, f"Transcribing clip {idx}/{total} word timing ({req.whisper_model})...")
            words, whisper_device = transcribe_clip_words(
                clip_path=ws_raw_clip,
                model_size=req.whisper_model,
                cancel_event=cancel_ev,
            )
            _save_workspace_words(ws_dir, words)

            push_stage(5, f"Generating styled .ass captions & top hook for clip {idx}/{total}...")
            ass_path: Path | None = None
            clip_hook_text = (clip.hook_text or clip.clip_title or "").strip()
            clip_hook_enabled = has_feature("pro_hook_and_caption_studio") and bool(clip_hook_text)
            clip_dur = max(1.0, clip.end_seconds - clip.start_seconds)
            if (words or clip_hook_enabled) and req.layout_mode != "uncropped":
                ass_path = generate_ass_file(
                    words=words,
                    output_path=clip_dir / "captions.ass",
                    preset_name=req.caption_preset,
                    caption_enabled=True,
                    caption_position_y=DEFAULT_CAPTION_POSITION_Y,
                    caption_scale=DEFAULT_CAPTION_SCALE,
                    hook_enabled=clip_hook_enabled,
                    hook_text=clip_hook_text,
                    hook_style=DEFAULT_HOOK_STYLE,
                    hook_y=DEFAULT_HOOK_Y,
                    hook_scale=DEFAULT_HOOK_SCALE,
                    clip_duration=clip_dur,
                )

            render_label = (
                "Saving uncropped 16:9 draft"
                if req.layout_mode == "uncropped"
                else f"Rendering {req.layout_mode} 1080x1920 MP4"
            )
            push_stage(6, f"{render_label} ({idx}/{total})...")
            clip_filename = f"{idx:02d}_{slugify(clip.clip_title, max_len=40)}.mp4"
            final_output_path = output_folder / clip_filename
            rendered_path, encoder_used = render_vertical_clip(
                raw_clip_path=ws_raw_clip,
                output_path=final_output_path,
                ass_path=ass_path,
                layout_mode=req.layout_mode,
                crop_zoom=0.58 if req.layout_mode == "wide" else 1.0,
                split_ratio=req.split_ratio,
                face_x=req.face_x,
                face_y=req.face_y,
                face_zoom=req.face_zoom,
                game_x=req.game_x,
                game_y=req.game_y,
                game_zoom=req.game_zoom,
                cancel_event=cancel_ev,
            )

            raw_clip_meta = {
                "index": idx,
                "clip_title": clip.clip_title,
                "hook_text": clip_hook_text,
                "hook_enabled": clip_hook_enabled,
                "hook_style": DEFAULT_HOOK_STYLE,
                "hook_y": DEFAULT_HOOK_Y,
                "hook_scale": DEFAULT_HOOK_SCALE,
                "caption_enabled": True,
                "caption_preset": req.caption_preset,
                "caption_position_y": DEFAULT_CAPTION_POSITION_Y,
                "caption_scale": DEFAULT_CAPTION_SCALE,
                "start_seconds": clip.start_seconds,
                "end_seconds": clip.end_seconds,
                "virality_score": clip.virality_score,
                "reason": clip.reason,
                "file_path": str(rendered_path),
                "word_count": len(words),
                "encoder_used": encoder_used,
                "whisper_device_used": whisper_device,
                "layout_mode": req.layout_mode,
                "crop_zoom": 0.58 if req.layout_mode == "wide" else 1.0,
                "crop_x": 0.0,
                "crop_y": 0.0,
                "split_ratio": req.split_ratio,
                "face_x": req.face_x,
                "face_y": req.face_y,
                "face_zoom": req.face_zoom,
                "game_x": req.game_x,
                "game_y": req.game_y,
                "game_zoom": req.game_zoom,
                "render_dirty": False,
            }
            rendered_clips.append(raw_clip_meta)
            enriched = _enrich_clip_dict(raw_clip_meta, meta.video_slug)
            push_log(
                f"Clip {idx}/{total} ready: {clip.clip_title} "
                f"({len(words)} words, {req.layout_mode}, {encoder_used})"
            )
            job.emit("clip_done", {"clip": enriched})

        manifest = {
            "video_title": meta.title,
            "video_url": meta.webpage_url,
            "source_type": req.source_type,
            "video_duration": meta.duration,
            "caption_preset": req.caption_preset,
            "whisper_model": req.whisper_model,
            "prompt_preset": req.prompt_preset,
            "custom_prompt": req.custom_prompt.strip(),
            "clips": rendered_clips,
        }
        (output_folder / "clips_metadata.json").write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )

        total_elapsed = round(time.monotonic() - job.started_at, 1)
        final_usage = _record_usage(active_model_label, clips_count=len(rendered_clips), increment_request=False)
        job_result = {
            "video_slug": meta.video_slug,
            "output_folder": str(output_folder),
            "video_title": meta.title,
            "video_url": meta.webpage_url,
            "video_duration": meta.duration,
            "caption_preset": req.caption_preset,
            "whisper_model": req.whisper_model,
            "prompt_preset": req.prompt_preset,
            "custom_prompt": req.custom_prompt.strip(),
            "created_at": int(time.time()),
            "clips": [_enrich_clip_dict(c, meta.video_slug) for c in rendered_clips],
        }
        job.status = "complete"
        job.result = job_result
        job.emit(
            "complete",
            {
                "job": job_result,
                "usage": final_usage,
                "temp_items_count": _count_temp_items(),
                "elapsed_seconds": total_elapsed,
            },
        )
    except JobCancelledError:
        logger.info("Pipeline job %s cancelled by user.", job.job_id)
        job.status = "cancelled"
        job.emit(
            "cancelled",
            {
                "message": "Generation cancelled.",
                "elapsed_seconds": round(time.monotonic() - job.started_at, 1),
            },
        )
    except Exception as exc:
        logger.exception("Pipeline job %s failed", job.job_id)
        job.status = "error"
        job.error = str(exc)
        job.emit("error", {"message": str(exc)})
    finally:
        if (req.auto_clean_temp or job.status == "cancelled") and job_dir.exists():
            shutil.rmtree(job_dir, ignore_errors=True)
        job.emit("eof", {})


# ---------------------------------------------------------------------------
# API Endpoints
# ---------------------------------------------------------------------------
@app.get("/api/health")
def api_health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/bootstrap")
def api_bootstrap() -> dict[str, Any]:
    hw = detect_hardware()
    api_key = load_api_key()
    ollama = probe_ollama_status()
    ollama_models = list(ollama.get("models") or [])

    # Smart zero-friction default provider: Ollama if running with models -> Offline Smart -> Gemini
    if ollama.get("available") and ollama_models:
        recommended_provider = "ollama"
    elif ollama.get("available"):
        recommended_provider = "ollama"
    else:
        recommended_provider = "offline"

    default_ollama = ollama_models[0] if ollama_models else DEFAULT_OLLAMA_MODEL

    return {
        "hardware": _serialize_hardware(hw),
        "ollama": ollama,
        "config": {
            "ai_providers": list(AI_PROVIDERS),
            "default_ai_provider": recommended_provider,
            "layout_modes": list(LAYOUT_MODES),
            "default_layout_mode": DEFAULT_LAYOUT_MODE,
            "default_ollama_model": default_ollama,
            "recommended_ollama_models": list(RECOMMENDED_OLLAMA_MODELS),
            "gemini_models": list(GEMINI_MODELS),
            "default_gemini_model": DEFAULT_GEMINI_MODEL,
            "whisper_models": list(WHISPER_MODELS),
            "default_whisper_model": DEFAULT_WHISPER_MODEL,
            "caption_presets": [
                {
                    "name": p.name,
                    "description": p.description,
                    "font_name": p.font_name,
                    "primary_color_hex": p.primary_color_hex,
                    "highlight_color_hex": p.highlight_color_hex,
                    "outline_color_hex": p.outline_color_hex,
                    "shadow_color_hex": p.shadow_color_hex,
                    "outline_width": p.outline_width,
                    "shadow_depth": p.shadow_depth,
                    "uppercase": p.uppercase,
                    "active_word_highlight": p.active_word_highlight,
                    "bold": p.bold,
                    "italic": p.italic,
                    "box_enabled": p.box_enabled,
                    "box_color_hex": p.box_color_hex,
                    "box_opacity": p.box_opacity,
                    "box_radius": p.box_radius,
                    "letter_spacing": p.letter_spacing,
                    "text_case": p.text_case,
                }
                for p in CAPTION_PRESETS.values()
            ],
            "caption_fonts": list(CAPTION_FONT_OPTIONS),
            "default_caption_preset": DEFAULT_CAPTION_PRESET,
            "hook_styles": list(HOOK_STYLES),
            "default_hook_style": DEFAULT_HOOK_STYLE,
            "prompt_presets": [
                {
                    "id": p.id,
                    "label": p.label,
                    "short_description": p.short_description,
                    "tier": p.tier,
                    "placeholder_example": p.placeholder_example,
                }
                for p in PROMPT_PRESETS.values()
            ],
            "default_prompt_preset": DEFAULT_PROMPT_PRESET,
            "max_custom_prompt_length": MAX_CUSTOM_PROMPT_LENGTH,
            "min_clip_count": MIN_CLIP_COUNT,
            "max_clip_count": MAX_CLIP_COUNT,
            "default_clip_count": DEFAULT_CLIP_COUNT,
            "default_min_duration": DEFAULT_MIN_DURATION,
            "default_max_duration": DEFAULT_MAX_DURATION,
        },
        "entitlements": get_entitlements_payload(),
        "api_key_configured": bool(api_key),
        "api_key_masked": _mask_api_key(api_key),
        "cookies_active": get_cookies_path() is not None,
        "temp_items_count": _count_temp_items(),
        "usage": _load_usage(),
        "recent_jobs": _load_recent_jobs(),
        "output_root": str(OUTPUT_DIR),
    }


@app.get("/api/ollama/status")
def api_ollama_status() -> dict[str, Any]:
    return {"ollama": probe_ollama_status()}


@app.post("/api/ollama/url")
def api_save_ollama_url(payload: OllamaUrlPayload) -> dict[str, Any]:
    saved = save_ollama_url(payload.base_url)
    return {"ollama": probe_ollama_status(saved)}


@app.post("/api/ollama/pull")
def api_pull_ollama_model(payload: OllamaPullPayload) -> dict[str, Any]:
    """Pull a local Ollama model cleanly via Ollama's HTTP /api/pull endpoint."""
    base_url = load_ollama_url()
    model_name = payload.model.strip()
    try:
        resp = requests.post(
            f"{base_url}/api/pull",
            json={"name": model_name, "stream": False},
            timeout=600,
        )
        if resp.status_code != 200:
            raise HTTPException(
                status_code=502,
                detail=f"Ollama failed to pull '{model_name}': {resp.text[:250]}",
            )
    except requests.ConnectionError as exc:
        raise HTTPException(
            status_code=503,
            detail=f"Ollama server is not reachable at {base_url}. Start Ollama first.",
        ) from exc
    return {"pulled": model_name, "ollama": probe_ollama_status(base_url)}


@app.post("/api/system/open-folder")
def api_open_output_folder(payload: OpenFolderPayload) -> dict[str, str]:
    """Open the local output/ directory (or a specific video clip folder) in Windows Explorer."""
    target = OUTPUT_DIR.resolve()
    if payload.video_slug:
        target = _resolve_output_folder(payload.video_slug)
    target.mkdir(parents=True, exist_ok=True)
    if sys.platform == "win32":
        os.startfile(str(target))
    return {"opened": str(target)}


@app.post("/api/hardware/refresh")
def api_refresh_hardware() -> dict[str, Any]:
    hw = refresh_hardware_cache()
    return {"hardware": _serialize_hardware(hw)}


@app.post("/api/config/api-key")
def api_save_key(payload: ApiKeyPayload) -> dict[str, Any]:
    save_api_key(payload.api_key)
    current = load_api_key()
    return {
        "api_key_configured": bool(current),
        "api_key_masked": _mask_api_key(current),
    }


@app.post("/api/config/cookies")
async def api_upload_cookies(file: UploadFile = File(...)) -> dict[str, Any]:
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded cookies.txt file is empty.")
    COOKIES_FILE.write_bytes(content)
    return {"cookies_active": True}


@app.delete("/api/config/cookies")
def api_delete_cookies() -> dict[str, Any]:
    COOKIES_FILE.unlink(missing_ok=True)
    return {"cookies_active": False}


@app.post("/api/cache/clear")
def api_clear_cache() -> dict[str, Any]:
    removed = 0
    if TEMP_DIR.exists():
        for child in TEMP_DIR.iterdir():
            try:
                if child.is_dir():
                    shutil.rmtree(child, ignore_errors=True)
                else:
                    child.unlink(missing_ok=True)
                removed += 1
            except Exception:
                continue
    return {"removed": removed, "temp_items_count": _count_temp_items()}


ALLOWED_LOCAL_VIDEO_EXTS: frozenset[str] = frozenset(
    {".mp4", ".mkv", ".mov", ".webm", ".avi", ".m4v", ".ts", ".flv"}
)


def _build_local_video_info(video_path: Path, display_filename: str | None = None, uploaded: bool = False) -> dict[str, Any]:
    resolved = video_path.resolve()
    if not resolved.is_file():
        raise HTTPException(status_code=404, detail="Selected local video file was not found.")
    if resolved.suffix.lower() not in ALLOWED_LOCAL_VIDEO_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported video format '{resolved.suffix}'. Supported: MP4, MKV, MOV, WebM, AVI, M4V.",
        )

    info = probe_video(resolved)
    if info.duration <= 0.5:
        raise HTTPException(
            status_code=400,
            detail="Could not read video duration. Ensure this is a valid playable video file.",
        )

    has_sidecar = any(resolved.with_suffix(ext).is_file() for ext in (".srt", ".vtt"))
    size_mb = round(resolved.stat().st_size / (1024 * 1024), 2)
    fname = display_filename or resolved.name
    title_clean = Path(fname).stem.replace("_", " ").replace("-", " ").strip() or "Local Video"
    return {
        "path": str(resolved),
        "filename": fname,
        "title": title_clean,
        "duration": round(info.duration, 2),
        "duration_label": format_mmss(info.duration),
        "width": info.width,
        "height": info.height,
        "size_mb": size_mb,
        "has_sidecar_captions": has_sidecar,
        "uploaded": uploaded,
    }


@app.post("/api/local-videos/inspect")
def api_inspect_local_video(payload: LocalVideoInspectRequest) -> dict[str, Any]:
    """Zero-copy inspection of a local video picked via native desktop file dialog."""
    if not has_feature("pro_local_video_upload"):
        raise HTTPException(status_code=403, detail="Local Video Upload requires Clipdot Pro.")
    hw = detect_hardware()
    if not hw.ffmpeg_available:
        raise HTTPException(status_code=400, detail=FFMPEG_INSTALL_HINT)
    return {"video": _build_local_video_info(Path(payload.path), uploaded=False)}


@app.post("/api/local-videos/upload")
async def api_upload_local_video(file: UploadFile = File(...)) -> dict[str, Any]:
    """Stream-upload a local video file (drag-and-drop or browser picker) without loading it into RAM."""
    if not has_feature("pro_local_video_upload"):
        raise HTTPException(status_code=403, detail="Local Video Upload requires Clipdot Pro.")
    hw = detect_hardware()
    if not hw.ffmpeg_available:
        raise HTTPException(status_code=400, detail=FFMPEG_INSTALL_HINT)

    orig_name = Path(file.filename or "local_video.mp4").name
    ext = Path(orig_name).suffix.lower() or ".mp4"
    if ext not in ALLOWED_LOCAL_VIDEO_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported video format '{ext}'. Supported: MP4, MKV, MOV, WebM, AVI, M4V.",
        )

    uploads_dir = TEMP_DIR / "_source_cache" / "_uploads"
    uploads_dir.mkdir(parents=True, exist_ok=True)
    safe_stem = slugify(Path(orig_name).stem, max_len=48) or "local_video"
    dest_path = uploads_dir / f"{uuid.uuid4().hex[:8]}_{safe_stem}{ext}"

    total_written = 0
    try:
        with dest_path.open("wb") as out_f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                out_f.write(chunk)
                total_written += len(chunk)
    except Exception as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=f"Failed to save uploaded video: {exc}") from exc
    finally:
        await file.close()

    if total_written == 0:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Uploaded video file is empty.")

    try:
        video_info = _build_local_video_info(dest_path, display_filename=orig_name, uploaded=True)
    except HTTPException:
        dest_path.unlink(missing_ok=True)
        raise
    return {"video": video_info}


@app.post("/api/manual-studio/import")
def api_manual_studio_import(payload: ManualStudioImportRequest) -> dict[str, Any]:
    """
    Instantly import a local video directly into the Manual Studio editor without running AI clipping.

    Ideal for short clips, B-roll, or direct manual edits: copies/remuxes into `.workspace/clip_01/raw_clip.mp4`,
    optionally runs Whisper word transcription (or loads sidecar .srt/.vtt), and opens immediately with 0s render.
    """
    if not has_feature("pro_local_video_upload"):
        raise HTTPException(status_code=403, detail="Manual Studio local import requires Clipdot Pro.")
    hw = detect_hardware()
    if not hw.ffmpeg_available:
        raise HTTPException(status_code=400, detail=FFMPEG_INSTALL_HINT)

    src_path = Path(payload.local_file_path).resolve()
    vid_info = _build_local_video_info(src_path, uploaded=False)

    clip_title = (payload.clip_title or "").strip() or str(vid_info["title"])
    duration = max(0.5, float(vid_info["duration"]))

    # Create a clean unique manual project folder in output/
    slug_base = slugify(clip_title, max_len=36) or "manual_edit"
    video_slug = f"{slug_base}_manual_{uuid.uuid4().hex[:6]}"
    output_folder = OUTPUT_DIR / video_slug
    ws_dir = _clip_workspace_dir(output_folder, 1)
    ws_dir.mkdir(parents=True, exist_ok=True)
    ws_raw_clip = ws_dir / "raw_clip.mp4"

    # Instant copy for .mp4; fast stream-remux for .mkv/.mov/.webm/.avi so WebView2 plays smoothly
    if src_path.suffix.lower() == ".mp4":
        shutil.copy2(src_path, ws_raw_clip)
    else:
        import subprocess as _sp

        from src.config import SUBPROCESS_FLAGS as _SFLAGS

        remux_cmd = [
            hw.ffmpeg_path or "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(src_path),
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
            str(ws_raw_clip),
        ]
        proc = _sp.run(remux_cmd, capture_output=True, check=False, creationflags=_SFLAGS)
        if proc.returncode != 0 or not ws_raw_clip.is_file() or ws_raw_clip.stat().st_size == 0:
            fallback_cmd = [
                hw.ffmpeg_path or "ffmpeg",
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(src_path),
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-crf",
                "21",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
                str(ws_raw_clip),
            ]
            proc2 = _sp.run(fallback_cmd, capture_output=True, check=False, creationflags=_SFLAGS)
            if proc2.returncode != 0 or not ws_raw_clip.is_file():
                err = proc2.stderr.decode("utf-8", errors="replace").strip()
                raise HTTPException(status_code=400, detail=f"Could not import video: {err[:240]}")

    # Lightweight preview MP4 (zero re-render — Export MP4 bakes 1080x1920 + edits on demand)
    clip_filename = f"01_{slugify(clip_title, max_len=40)}.mp4"
    initial_mp4 = output_folder / clip_filename
    shutil.copy2(ws_raw_clip, initial_mp4)

    words: list[WordTimestamp] = []
    whisper_device = "skipped"
    if payload.transcribe_captions:
        words, whisper_device = transcribe_clip_words(
            clip_path=ws_raw_clip,
            model_size=payload.whisper_model,
        )
    else:
        # Auto-load matching sidecar .srt/.vtt word cues if present
        for ext in (".srt", ".vtt"):
            sidecar = src_path.with_suffix(ext)
            if sidecar.is_file():
                from src.downloader import parse_subtitle_file

                segs = parse_subtitle_file(sidecar)
                for seg in segs:
                    toks = seg.text.strip().split()
                    if not toks:
                        continue
                    step = max(0.05, (seg.end - seg.start) / len(toks))
                    for ti, tok in enumerate(toks):
                        words.append(
                            WordTimestamp(
                                word=tok,
                                start=round(seg.start + ti * step, 3),
                                end=round(seg.start + (ti + 1) * step, 3),
                                probability=1.0,
                            )
                        )
                if words:
                    whisper_device = "sidecar"
                break

    _save_workspace_words(ws_dir, words)

    # Smart default framing: widescreen videos default to wide blur so the whole frame is visible immediately
    is_landscape = int(vid_info["width"]) > int(vid_info["height"])
    init_layout = payload.layout_mode
    init_zoom = 0.58 if init_layout == "wide" else (0.58 if is_landscape and init_layout == "fill" else 1.0)
    if is_landscape and init_layout == "fill":
        init_layout = "wide"

    raw_clip_meta: dict[str, Any] = {
        "index": 1,
        "clip_title": clip_title,
        "hook_text": "",
        "hook_enabled": False,
        "hook_style": DEFAULT_HOOK_STYLE,
        "hook_y": DEFAULT_HOOK_Y,
        "hook_scale": DEFAULT_HOOK_SCALE,
        "caption_enabled": bool(words),
        "caption_preset": payload.caption_preset,
        "caption_position_y": DEFAULT_CAPTION_POSITION_Y,
        "caption_scale": DEFAULT_CAPTION_SCALE,
        "start_seconds": 0.0,
        "end_seconds": round(duration, 2),
        "virality_score": 10,
        "reason": "Direct Manual Studio edit",
        "file_path": str(initial_mp4),
        "word_count": len(words),
        "encoder_used": "manual",
        "whisper_device_used": whisper_device,
        "layout_mode": init_layout,
        "crop_zoom": init_zoom,
        "crop_x": 0.0,
        "crop_y": 0.0,
        "split_ratio": 0.36,
        "face_x": 0.78,
        "face_y": -0.75,
        "face_zoom": 2.4,
        "game_x": 0.0,
        "game_y": 0.0,
        "game_zoom": 1.1,
        "render_dirty": True,
    }

    manifest = {
        "video_title": clip_title,
        "video_url": str(src_path),
        "source_type": "manual_studio",
        "video_duration": round(duration, 2),
        "caption_preset": payload.caption_preset,
        "whisper_model": payload.whisper_model,
        "clips": [raw_clip_meta],
    }
    (output_folder / "clips_metadata.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    enriched_clip = _enrich_clip_dict(raw_clip_meta, video_slug)
    return {
        "clip": enriched_clip,
        "video_slug": video_slug,
        "recent_jobs": _load_recent_jobs(),
    }


@app.post("/api/jobs")
def api_start_job(req: StartJobRequest) -> dict[str, Any]:
    hw = detect_hardware()
    if not hw.ffmpeg_available:
        raise HTTPException(status_code=400, detail=FFMPEG_INSTALL_HINT)

    if req.source_type == "local_file":
        if not has_feature("pro_local_video_upload"):
            raise HTTPException(status_code=403, detail="Local Video Upload requires Clipdot Pro.")
        if not req.local_file_path or not Path(req.local_file_path).is_file():
            raise HTTPException(status_code=400, detail="Selected local video file was not found.")
    else:
        cleaned_url = req.url.strip()
        if not (cleaned_url.startswith("http://") or cleaned_url.startswith("https://")):
            raise HTTPException(status_code=400, detail="Please enter a valid YouTube URL starting with https://")

    api_key = load_api_key()
    if req.ai_provider == "gemini" and not api_key:
        raise HTTPException(
            status_code=400,
            detail="Gemini API key is missing. Add your key in the sidebar or switch AI Engine to Local (Ollama) or Offline.",
        )

    if req.ai_provider == "ollama":
        ollama_status = probe_ollama_status()
        if not ollama_status.get("available"):
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Ollama is not running at {ollama_status.get('base_url')}. "
                    "Start Ollama, or switch AI Engine to Offline (No LLM) in the sidebar."
                ),
            )
        if not req.ollama_model.strip():
            raise HTTPException(status_code=400, detail="Select or pull an Ollama model first.")

    if req.min_duration >= req.max_duration:
        raise HTTPException(status_code=400, detail="Minimum duration must be less than maximum duration.")

    if req.prompt_preset not in PROMPT_PRESETS:
        raise HTTPException(status_code=400, detail=f"Unknown prompt preset: {req.prompt_preset}")

    uses_pro_prompting = req.prompt_preset != DEFAULT_PROMPT_PRESET or bool(req.custom_prompt.strip())
    if uses_pro_prompting and not has_feature("pro_custom_prompts"):
        raise HTTPException(
            status_code=403,
            detail="Custom Prompts & Scenario Presets require Clipdot Pro.",
        )

    job_id = uuid.uuid4().hex[:10]
    job = PipelineJob(job_id=job_id)
    _JOBS[job_id] = job

    worker = threading.Thread(
        target=_run_pipeline_worker,
        args=(job, req, api_key),
        daemon=True,
    )
    worker.start()
    return {"job_id": job_id}


@app.post("/api/jobs/{job_id}/cancel")
def api_cancel_job(job_id: str) -> dict[str, Any]:
    """Cancel an active generation job immediately (terminates FFmpeg/yt-dlp/Whisper cleanly)."""
    job = _JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    job.cancel_event.set()
    return {"job_id": job_id, "cancelling": True}


@app.get("/api/jobs/{job_id}/events")
async def api_job_events(job_id: str) -> StreamingResponse:
    job = _JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")

    async def event_stream():
        while True:
            try:
                item = await asyncio.to_thread(job.events.get, True, 15.0)
            except queue.Empty:
                yield ": keepalive\n\n"
                if job.status in ("complete", "cancelled", "error"):
                    break
                continue

            ev_type = item.get("type", "message")
            if ev_type == "eof":
                break
            data_json = json.dumps(item.get("data", {}), ensure_ascii=False)
            yield f"event: {ev_type}\ndata: {data_json}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
    )


def _resolve_output_media(video_slug: str, filename: str) -> Path:
    base = OUTPUT_DIR.resolve()
    target = (base / video_slug / filename).resolve()
    if not str(target).startswith(str(base)) or not target.is_file():
        raise HTTPException(status_code=404, detail="Clip file not found.")
    return target


@app.get("/api/media/{video_slug}/{filename}")
def api_serve_media(video_slug: str, filename: str) -> FileResponse:
    path = _resolve_output_media(video_slug, filename)
    return FileResponse(path, media_type="video/mp4")


@app.get("/api/download/{video_slug}/{filename}")
def api_download_media(video_slug: str, filename: str) -> FileResponse:
    path = _resolve_output_media(video_slug, filename)
    return FileResponse(path, media_type="video/mp4", filename=path.name)


@app.get("/api/thumbnail/{video_slug}/{filename}")
def api_serve_thumbnail(video_slug: str, filename: str) -> FileResponse:
    path = _resolve_output_media(video_slug, filename)
    return FileResponse(path, media_type="image/jpeg")


@app.get("/api/download-thumbnail/{video_slug}/{filename}")
def api_download_thumbnail(video_slug: str, filename: str) -> FileResponse:
    path = _resolve_output_media(video_slug, filename)
    return FileResponse(path, media_type="image/jpeg", filename=path.name)


@app.delete("/api/clips/{video_slug}/{clip_index}")
def api_delete_clip(video_slug: str, clip_index: int) -> dict[str, Any]:
    """Delete a single rendered clip MP4 and update its manifest (removes folder if empty)."""
    folder, manifest_path, data = _load_manifest_or_404(video_slug)
    clips: list[dict[str, Any]] = data.get("clips", [])
    target = next((c for c in clips if int(c.get("index", -1)) == clip_index), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Clip #{clip_index} not found.")

    clip_file = Path(target.get("file_path", ""))
    if clip_file.exists() and str(clip_file.resolve()).startswith(str(folder.resolve())):
        clip_file.unlink(missing_ok=True)
    thumb_str = str(target.get("thumbnail_path") or "")
    if thumb_str:
        thumb_file = Path(thumb_str)
        if thumb_file.exists() and str(thumb_file.resolve()).startswith(str(folder.resolve())):
            thumb_file.unlink(missing_ok=True)
    ws_dir = _clip_workspace_dir(folder, clip_index)
    if ws_dir.exists():
        shutil.rmtree(ws_dir, ignore_errors=True)

    remaining = [c for c in clips if int(c.get("index", -1)) != clip_index]
    if remaining:
        data["clips"] = remaining
        manifest_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    else:
        shutil.rmtree(folder, ignore_errors=True)

    return {
        "deleted_index": clip_index,
        "recent_jobs": _load_recent_jobs(),
        "usage": _load_usage(),
    }


@app.delete("/api/jobs/{video_slug}")
def api_delete_job_group(video_slug: str) -> dict[str, Any]:
    """Delete an entire generated clip folder for a video."""
    folder = _resolve_output_folder(video_slug)
    shutil.rmtree(folder, ignore_errors=True)
    source_cache = TEMP_DIR / "_source_cache" / video_slug
    if source_cache.exists():
        shutil.rmtree(source_cache, ignore_errors=True)
    return {
        "deleted_slug": video_slug,
        "recent_jobs": _load_recent_jobs(),
        "usage": _load_usage(),
    }


@app.get("/api/clips/{video_slug}/{clip_index}/frame")
def api_clip_preview_frame(
    video_slug: str,
    clip_index: int,
    load_source: bool = False,
    t: float | None = None,
    thumb_w: int | None = None,
) -> FileResponse:
    """Return a JPEG preview frame at timestamp `t` inside the clip (prefers uncropped raw_clip.mp4)."""
    folder, _manifest_path, data = _load_manifest_or_404(video_slug)
    clips: list[dict[str, Any]] = data.get("clips", [])
    target = next((c for c in clips if int(c.get("index", -1)) == clip_index), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Clip #{clip_index} not found.")

    preview_dir = TEMP_DIR / "_previews" / video_slug
    preview_dir.mkdir(parents=True, exist_ok=True)

    ws_raw = _clip_workspace_dir(folder, clip_index) / "raw_clip.mp4"
    source_cache_dir = TEMP_DIR / "_source_cache" / video_slug
    cached_source = source_cache_dir / "source_video.mp4"
    video_url = str(data.get("video_url") or "")
    start_s = float(target.get("start_seconds", 0.0))
    end_s = float(target.get("end_seconds", start_s + 5.0))
    clip_dur = max(0.5, end_s - start_s)
    rel_ts = max(0.0, min(clip_dur - 0.1, float(t))) if t is not None else min(1.2, clip_dur * 0.25)

    source_to_probe: Path
    sample_ts = rel_ts
    tag = "out"
    if ws_raw.is_file() and ws_raw.stat().st_size > 0:
        source_to_probe = ws_raw
        sample_ts = rel_ts
        tag = "raw"
    elif cached_source.is_file() and cached_source.stat().st_size > 0:
        source_to_probe = cached_source
        sample_ts = start_s + rel_ts
        tag = "src"
    elif load_source and video_url:
        source_to_probe = _ensure_source_video_cached(video_slug, video_url)
        sample_ts = start_s + rel_ts
        tag = "src"
    else:
        clip_path = Path(target.get("file_path", ""))
        if not clip_path.is_file():
            raise HTTPException(status_code=404, detail="Clip file not found.")
        source_to_probe = clip_path
        sample_ts = rel_ts

    ts_slug = f"{int(round(rel_ts * 10)):04d}"
    w_slug = f"_w{int(thumb_w)}" if thumb_w and thumb_w > 0 else ""
    jpg_path = preview_dir / f"clip_{clip_index}_{tag}_{ts_slug}{w_slug}.jpg"
    if not jpg_path.is_file() or jpg_path.stat().st_size == 0:
        extract_preview_frame(source_to_probe, sample_ts, jpg_path, scale_width=thumb_w)
    return FileResponse(jpg_path, media_type="image/jpeg")


@app.post("/api/clips/{video_slug}/{clip_index}/thumbnail")
def api_generate_clip_thumbnail(
    video_slug: str,
    clip_index: int,
    payload: GenerateThumbnailRequest,
) -> dict[str, Any]:
    """
    Generate a crisp 1080x1920 (or 16:9 draft) JPEG cover thumbnail from any exact frame
    of the clip with optional styled headline text & vibrancy pop (~0.25s, zero AI re-run).
    """
    if not has_feature("pro_thumbnail_studio"):
        raise HTTPException(status_code=403, detail="Thumbnail Studio requires Clipdot Pro.")

    hw = detect_hardware()
    if not hw.ffmpeg_available:
        raise HTTPException(status_code=400, detail=FFMPEG_INSTALL_HINT)

    folder, manifest_path, data = _load_manifest_or_404(video_slug)
    clips: list[dict[str, Any]] = data.get("clips", [])
    target = next((c for c in clips if int(c.get("index", -1)) == clip_index), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Clip #{clip_index} not found.")

    ws_raw = _clip_workspace_dir(folder, clip_index) / "raw_clip.mp4"
    clip_path = Path(target.get("file_path", ""))
    if ws_raw.is_file() and ws_raw.stat().st_size > 0:
        source_video = ws_raw
        is_raw = True
    elif clip_path.is_file():
        source_video = clip_path
        is_raw = False
    else:
        raise HTTPException(status_code=404, detail="Clip video file not found for thumbnail.")

    clip_dur = max(0.5, float(target.get("end_seconds", 30.0)) - float(target.get("start_seconds", 0.0)))
    ts = max(0.0, min(clip_dur - 0.05, float(payload.timestamp_seconds)))

    layout_mode = payload.layout_mode or str(target.get("layout_mode") or DEFAULT_LAYOUT_MODE)
    crop_zoom = payload.crop_zoom if payload.crop_zoom is not None else float(target.get("crop_zoom", 1.0))
    crop_x = payload.crop_x if payload.crop_x is not None else float(target.get("crop_x", 0.0))
    crop_y = payload.crop_y if payload.crop_y is not None else float(target.get("crop_y", 0.0))
    bg_mode = payload.bg_mode or str(target.get("bg_mode") or DEFAULT_BG_MODE)
    bg_color = payload.bg_color or str(target.get("bg_color") or DEFAULT_BG_COLOR)
    bg_blur = payload.bg_blur if payload.bg_blur is not None else float(target.get("bg_blur", DEFAULT_BG_BLUR))
    split_ratio = payload.split_ratio if payload.split_ratio is not None else float(target.get("split_ratio", 0.36))
    face_x = payload.face_x if payload.face_x is not None else float(target.get("face_x", 0.78))
    face_y = payload.face_y if payload.face_y is not None else float(target.get("face_y", -0.75))
    face_zoom = payload.face_zoom if payload.face_zoom is not None else float(target.get("face_zoom", 2.4))
    game_x = payload.game_x if payload.game_x is not None else float(target.get("game_x", 0.0))
    game_y = payload.game_y if payload.game_y is not None else float(target.get("game_y", 0.0))
    game_zoom = payload.game_zoom if payload.game_zoom is not None else float(target.get("game_zoom", 1.1))

    thumb_work_dir = TEMP_DIR / f"thumb_{uuid.uuid4().hex[:8]}"
    thumb_work_dir.mkdir(parents=True, exist_ok=True)

    try:
        ass_path: Path | None = None
        cleaned_text = payload.text.strip()
        if payload.text_enabled and cleaned_text:
            ass_path = generate_ass_file(
                words=[],
                output_path=thumb_work_dir / "thumb.ass",
                preset_name=str(target.get("caption_preset") or DEFAULT_CAPTION_PRESET),
                caption_enabled=False,
                hook_enabled=True,
                hook_text=cleaned_text,
                hook_style=payload.style,
                hook_y=payload.text_y,
                hook_scale=payload.text_scale,
                clip_duration=max(10.0, ts + 5.0),
            )

        thumb_filename = f"{clip_index:02d}_{slugify(str(target.get('clip_title', 'clip')), max_len=36)}_thumb.jpg"
        final_thumb = folder / thumb_filename
        # If falling back to an already-cropped MP4, avoid double-cropping
        effective_mode = layout_mode if is_raw else "uncropped"

        render_clip_thumbnail(
            source_video=source_video,
            timestamp_seconds=ts,
            output_jpg=final_thumb,
            ass_path=ass_path,
            layout_mode=effective_mode,
            crop_zoom=crop_zoom,
            crop_x=crop_x,
            crop_y=crop_y,
            bg_mode=bg_mode,
            bg_color=bg_color,
            bg_blur=bg_blur,
            split_ratio=split_ratio,
            face_x=face_x,
            face_y=face_y,
            face_zoom=face_zoom,
            game_x=game_x,
            game_y=game_y,
            game_zoom=game_zoom,
            enhance_vibrancy=payload.enhance_vibrancy,
        )

        old_thumb = str(target.get("thumbnail_path") or "")
        if old_thumb:
            old_p = Path(old_thumb)
            if old_p.exists() and old_p.resolve() != final_thumb.resolve():
                old_p.unlink(missing_ok=True)

        target["thumbnail_path"] = str(final_thumb)
        target["thumbnail_time"] = round(ts, 2)
        target["thumbnail_text_enabled"] = bool(payload.text_enabled)
        target["thumbnail_text"] = cleaned_text
        target["thumbnail_style"] = payload.style
        target["thumbnail_y"] = round(payload.text_y, 3)
        target["thumbnail_scale"] = round(payload.text_scale, 3)
        target["thumbnail_vibrancy"] = bool(payload.enhance_vibrancy)
        target["thumbnail_zoom"] = round(crop_zoom, 3)
        target["thumbnail_crop_x"] = round(crop_x, 3)
        target["thumbnail_crop_y"] = round(crop_y, 3)

        manifest_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        enriched = _enrich_clip_dict(target, video_slug)
        return {
            "clip": enriched,
            "thumbnail_url": enriched["thumbnail_url"],
            "thumbnail_download_url": enriched["thumbnail_download_url"],
            "thumbnail_filename": enriched["thumbnail_filename"],
            "recent_jobs": _load_recent_jobs(),
        }
    finally:
        shutil.rmtree(thumb_work_dir, ignore_errors=True)


@app.get("/api/clips/{video_slug}/{clip_index}/raw")
def api_serve_raw_workspace_clip(video_slug: str, clip_index: int) -> FileResponse:
    """Stream the uncropped raw_clip.mp4 for instant real-time non-destructive preview."""
    folder = _resolve_output_folder(video_slug)
    ws_raw = _clip_workspace_dir(folder, clip_index) / "raw_clip.mp4"
    if not ws_raw.is_file():
        raise HTTPException(status_code=404, detail="Uncropped workspace clip not found.")
    return FileResponse(ws_raw, media_type="video/mp4")


@app.get("/api/clips/{video_slug}/{clip_index}/words")
def api_serve_clip_words(video_slug: str, clip_index: int) -> dict[str, Any]:
    """Return saved Whisper word-level timestamps for live synced caption preview on ClipCard."""
    folder = _resolve_output_folder(video_slug)
    ws_dir = _clip_workspace_dir(folder, clip_index)
    words = _load_workspace_words(ws_dir)
    if words is None:
        return {"words": []}
    return {
        "words": [
            {"word": w.word, "start": round(w.start, 3), "end": round(w.end, 3)}
            for w in words
        ]
    }


_ALLOWED_ATTACHMENT_EXTS = {".mp4", ".mov", ".webm", ".mkv", ".m4v"}


@app.post("/api/clips/{video_slug}/{clip_index}/attachments")
async def api_upload_timeline_attachment(
    video_slug: str,
    clip_index: int,
    file: UploadFile = File(...),
) -> dict[str, Any]:
    """
    Upload a local video clip to insert before/after this generated clip on the timeline.

    Stores the file directly inside `.workspace/clip_XX/attachments/` and extracts a tiny
    timeline thumbnail in <100ms (ZERO FFmpeg re-render of the main clip!).
    """
    if not has_feature("pro_timeline_stitch_editor"):
        raise HTTPException(status_code=403, detail="CapCut-style Timeline Insertion requires Clipdot Pro.")

    folder, _manifest_path, data = _load_manifest_or_404(video_slug)
    clips: list[dict[str, Any]] = data.get("clips", [])
    target = next((c for c in clips if int(c.get("index", -1)) == clip_index), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Clip #{clip_index} not found.")

    orig_name = file.filename or "inserted_clip.mp4"
    ext = Path(orig_name).suffix.lower() or ".mp4"
    if ext not in _ALLOWED_ATTACHMENT_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported video format '{ext}'. Upload MP4, MOV, WebM, MKV, or M4V.",
        )

    att_dir = _clip_attachments_dir(folder, clip_index)
    att_dir.mkdir(parents=True, exist_ok=True)
    seg_id = f"att_{uuid.uuid4().hex[:8]}"
    safe_stem = slugify(Path(orig_name).stem, max_len=36)
    saved_filename = f"{seg_id}_{safe_stem}{ext}"
    dest_path = att_dir / saved_filename

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded clip file is empty.")
    dest_path.write_bytes(content)

    try:
        info = probe_video(dest_path)
    except Exception as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"Could not read uploaded video file: {exc}") from exc

    dur = max(0.3, round(float(info.duration or 3.0), 2))
    thumb_name = f"{dest_path.stem}_thumb.jpg"
    thumb_url = ""
    try:
        extract_preview_frame(dest_path, min(0.6, dur * 0.25), att_dir / thumb_name, scale_width=180)
        thumb_url = f"/api/clips/{quote(video_slug)}/{clip_index}/attachments/{quote(thumb_name)}"
    except Exception:
        thumb_url = ""

    return {
        "segment": {
            "id": seg_id,
            "kind": "attachment",
            "label": Path(orig_name).stem.replace("_", " ").replace("-", " ").strip() or "Inserted Clip",
            "source_filename": saved_filename,
            "duration": dur,
            "trim_start": 0.0,
            "trim_end": dur,
            "fit_mode": "cover",
            "muted": False,
            "media_url": f"/api/clips/{quote(video_slug)}/{clip_index}/attachments/{quote(saved_filename)}",
            "thumb_url": thumb_url,
        }
    }


@app.get("/api/jobs/{video_slug}/source-status")
def api_source_video_status(video_slug: str) -> dict[str, Any]:
    """Check whether the full original source video is ready locally for instant range clipping."""
    _folder, _manifest_path, data = _load_manifest_or_404(video_slug)
    cached = _resolve_cached_source_video(video_slug)
    duration = float(data.get("video_duration") or 0.0)
    if cached and cached.is_file():
        if duration <= 0:
            try:
                duration = probe_video(cached).duration
            except Exception:
                pass
        return {
            "available": True,
            "duration": round(duration, 2),
            "source_url": f"/api/jobs/{quote(video_slug)}/source-video",
            "video_title": str(data.get("video_title") or video_slug),
        }
    return {
        "available": False,
        "duration": round(duration, 2),
        "source_url": None,
        "video_title": str(data.get("video_title") or video_slug),
        "can_download": bool(data.get("video_url")),
    }


@app.post("/api/jobs/{video_slug}/source-video/prepare")
def api_prepare_source_video(video_slug: str) -> dict[str, Any]:
    """Cache the full original source video once so any range can be inserted with ZERO re-rendering."""
    if not has_feature("pro_timeline_stitch_editor"):
        raise HTTPException(status_code=403, detail="Full Video Timeline Clipping requires Clipdot Pro.")

    _folder, manifest_path, data = _load_manifest_or_404(video_slug)
    cached = _resolve_cached_source_video(video_slug)
    if cached is None:
        video_url = str(data.get("video_url") or "")
        cached = _ensure_source_video_cached(video_slug, video_url)

    info = probe_video(cached)
    duration = float(info.duration or data.get("video_duration") or 0.0)
    if duration > 0 and abs(duration - float(data.get("video_duration") or 0.0)) > 0.5:
        data["video_duration"] = round(duration, 2)
        manifest_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")

    return {
        "available": True,
        "duration": round(duration, 2),
        "source_url": f"/api/jobs/{quote(video_slug)}/source-video",
        "video_title": str(data.get("video_title") or video_slug),
    }


@app.get("/api/jobs/{video_slug}/source-video")
def api_serve_source_video(video_slug: str) -> FileResponse:
    """Stream the full original source MP4 with native HTTP Range seeking for instant preview."""
    cached = _resolve_cached_source_video(video_slug)
    if cached is None or not cached.is_file():
        raise HTTPException(
            status_code=404,
            detail="Full source video is not cached yet. Click 'Load Full Video' first.",
        )
    return FileResponse(cached, media_type="video/mp4")


@app.get("/api/jobs/{video_slug}/source-frame")
def api_serve_source_frame(video_slug: str, t: float = 0.0, thumb_w: int = 180) -> FileResponse:
    """Return a cached JPEG frame at timestamp `t` of the full source video for timeline blocks."""
    cached = _resolve_cached_source_video(video_slug)
    if cached is None or not cached.is_file():
        raise HTTPException(status_code=404, detail="Full source video is not cached yet.")
    preview_dir = TEMP_DIR / "_previews" / video_slug
    preview_dir.mkdir(parents=True, exist_ok=True)
    ts = max(0.0, float(t))
    ts_slug = f"{int(round(ts * 10)):05d}"
    jpg_path = preview_dir / f"source_{ts_slug}_w{int(thumb_w)}.jpg"
    if not jpg_path.is_file() or jpg_path.stat().st_size == 0:
        extract_preview_frame(cached, ts, jpg_path, scale_width=thumb_w)
    return FileResponse(jpg_path, media_type="image/jpeg")


@app.get("/api/clips/{video_slug}/{clip_index}/attachments/{filename}")
def api_serve_timeline_attachment(video_slug: str, clip_index: int, filename: str) -> FileResponse:
    """Stream an uploaded timeline attachment video (or its JPEG thumbnail) safely."""
    folder = _resolve_output_folder(video_slug)
    att_dir = _clip_attachments_dir(folder, clip_index).resolve()
    target = (att_dir / filename).resolve()
    if not str(target).startswith(str(att_dir)) or not target.is_file():
        raise HTTPException(status_code=404, detail="Attachment not found.")
    media_type = "image/jpeg" if target.suffix.lower() in (".jpg", ".jpeg") else "video/mp4"
    return FileResponse(target, media_type=media_type)


@app.post("/api/clips/{video_slug}/{clip_index}/audio")
async def api_upload_timeline_audio(
    video_slug: str,
    clip_index: int,
    file: UploadFile = File(...),
) -> dict[str, Any]:
    """Upload an external music/audio track for instant zero-render timeline placement & mixing."""
    if not has_feature("pro_timeline_stitch_editor"):
        raise HTTPException(status_code=403, detail="External Music Tracks require Clipdot Pro.")

    folder, _manifest_path, data = _load_manifest_or_404(video_slug)
    clips: list[dict[str, Any]] = data.get("clips", [])
    target = next((c for c in clips if int(c.get("index", -1)) == clip_index), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Clip #{clip_index} not found.")

    orig_name = file.filename or "music.mp3"
    ext = Path(orig_name).suffix.lower()
    if ext not in (".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".webm", ".opus"):
        raise HTTPException(
            status_code=400,
            detail="Unsupported audio format. Please upload MP3, WAV, M4A, AAC, OGG, FLAC, or WebM.",
        )

    audio_dir = _clip_audio_dir(folder, clip_index)
    audio_dir.mkdir(parents=True, exist_ok=True)
    track_id = f"aud_{uuid.uuid4().hex[:8]}"
    safe_stem = slugify(Path(orig_name).stem, max_len=32) or "music"
    saved_filename = f"{track_id}_{safe_stem}{ext}"
    dest_path = audio_dir / saved_filename

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")
    dest_path.write_bytes(content)

    try:
        dur = round(probe_audio_duration(dest_path), 2)
    except Exception as exc:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"Could not read audio file: {exc}") from exc

    return {
        "audio": {
            "id": track_id,
            "label": Path(orig_name).stem.replace("_", " ").replace("-", " ").strip() or "Music Track",
            "source_filename": saved_filename,
            "duration": dur,
            "start_seconds": 0.0,
            "end_seconds": dur,
            "trim_start": 0.0,
            "volume": 0.28,
            "fade_in": 0.4,
            "fade_out": 0.6,
            "muted": False,
            "media_url": f"/api/clips/{quote(video_slug)}/{clip_index}/audio/{quote(saved_filename)}",
        }
    }


@app.get("/api/clips/{video_slug}/{clip_index}/audio/{filename}")
def api_serve_timeline_audio(video_slug: str, clip_index: int, filename: str) -> FileResponse:
    """Stream an uploaded external music track safely with HTTP Range support."""
    folder = _resolve_output_folder(video_slug)
    audio_dir = _clip_audio_dir(folder, clip_index).resolve()
    target = (audio_dir / filename).resolve()
    if not str(target).startswith(str(audio_dir)) or not target.is_file():
        raise HTTPException(status_code=404, detail="Audio track not found.")
    ext = target.suffix.lower()
    mime_map = {
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".m4a": "audio/mp4",
        ".aac": "audio/aac",
        ".ogg": "audio/ogg",
        ".flac": "audio/flac",
        ".webm": "audio/webm",
        ".opus": "audio/opus",
    }
    return FileResponse(target, media_type=mime_map.get(ext, "audio/mpeg"))


@app.post("/api/clips/{video_slug}/{clip_index}/cancel-edit")
def api_cancel_clip_edit(video_slug: str, clip_index: int) -> dict[str, Any]:
    """Cancel an in-flight clip re-render or export inside Edit Clip / Clip Card."""
    key = f"{video_slug}:{clip_index}"
    ev = _EDIT_CANCEL_EVENTS.get(key)
    if ev is not None:
        ev.set()
    return {"cancelled": ev is not None}


def _bake_clip_from_workspace(
    folder: Path,
    video_slug: str,
    clip_index: int,
    data: dict[str, Any],
    target: dict[str, Any],
    cancel_ev: threading.Event,
) -> tuple[Path, str, int, str]:
    """Compose the final MP4 from saved .workspace/clip_XX/raw_clip.mp4 + words.json + optional stitched segments (zero AI)."""
    ws_dir = _clip_workspace_dir(folder, clip_index)
    ws_raw_clip = ws_dir / "raw_clip.mp4"
    existing_clip_file = Path(str(target.get("file_path") or ""))
    main_source_clip = ws_raw_clip if ws_raw_clip.is_file() else existing_clip_file
    if not main_source_clip.is_file():
        raise HTTPException(status_code=404, detail="Clip video file not found for export.")

    saved_words = _load_workspace_words(ws_dir)
    caption_preset = str(data.get("caption_preset") or DEFAULT_CAPTION_PRESET)
    whisper_model = str(data.get("whisper_model") or DEFAULT_WHISPER_MODEL)
    whisper_device = str(target.get("whisper_device_used") or "cached")
    if saved_words is None and ws_raw_clip.is_file():
        words, whisper_device = transcribe_clip_words(
            clip_path=ws_raw_clip,
            model_size=whisper_model,
            cancel_event=cancel_ev,
        )
        _save_workspace_words(ws_dir, words)
    else:
        words = saved_words or []

    edit_work_dir = TEMP_DIR / f"export_{uuid.uuid4().hex[:8]}"
    edit_work_dir.mkdir(parents=True, exist_ok=True)
    temp_render: Path | None = None
    layout_mode = str(target.get("layout_mode") or DEFAULT_LAYOUT_MODE)
    clip_caption_preset = str(target.get("caption_preset") or caption_preset)
    clip_caption_enabled = bool(target.get("caption_enabled", True))
    clip_caption_y = float(target.get("caption_position_y", DEFAULT_CAPTION_POSITION_Y))
    clip_caption_scale = float(target.get("caption_scale", DEFAULT_CAPTION_SCALE))
    clip_hook_enabled = bool(target.get("hook_enabled", True))
    clip_hook_text = str(target.get("hook_text") if target.get("hook_text") is not None else target.get("clip_title") or "")
    clip_hook_style = str(target.get("hook_style") or DEFAULT_HOOK_STYLE)
    clip_hook_y = float(target.get("hook_y", DEFAULT_HOOK_Y))
    clip_hook_scale = float(target.get("hook_scale", DEFAULT_HOOK_SCALE))
    clip_dur = max(1.0, float(target.get("end_seconds", 30.0)) - float(target.get("start_seconds", 0.0)))

    # Resolve multi-segment / split / transitioned timeline (Before / Split Main slices / After)
    raw_timeline = target.get("timeline_segments")
    resolved_specs: list[TimelineSegmentSpec] = []
    if isinstance(raw_timeline, list) and len(raw_timeline) >= 1:
        att_dir = _clip_attachments_dir(folder, clip_index)
        for seg in raw_timeline:
            if not isinstance(seg, dict):
                continue
            kind = str(seg.get("kind") or "main")
            t_type = str(seg.get("transition_type") or "none").strip().lower()
            if t_type not in VALID_XFADE_TRANSITIONS:
                t_type = "none"
            t_dur = max(0.1, min(1.5, float(seg.get("transition_duration", 0.4))))
            gap_b = max(0.0, min(300.0, float(seg.get("gap_before", 0.0))))

            if kind == "main":
                ts = max(0.0, min(clip_dur - 0.1, float(seg.get("trim_start", 0.0))))
                raw_te = seg.get("trim_end")
                te = clip_dur if raw_te is None else max(ts + 0.1, min(clip_dur, float(raw_te)))
                resolved_specs.append(
                    TimelineSegmentSpec(
                        path=main_source_clip,
                        kind="main",
                        trim_start=ts,
                        trim_end=te,
                        fit_mode="cover",
                        muted=bool(seg.get("muted", False)),
                        volume=max(0.0, min(2.0, float(seg.get("volume", 1.0)))),
                        transition_type=t_type,
                        transition_duration=t_dur,
                        gap_before=gap_b,
                    )
                )
            elif kind == "attachment":
                src_fn = str(seg.get("source_filename") or "")
                att_path = (att_dir / src_fn).resolve() if src_fn else None
                if att_path and str(att_path).startswith(str(att_dir.resolve())) and att_path.is_file():
                    dur = max(0.2, float(seg.get("duration", 3.0)))
                    ts = max(0.0, min(dur - 0.1, float(seg.get("trim_start", 0.0))))
                    te = dur if seg.get("trim_end") is None else max(ts + 0.1, min(dur, float(seg.get("trim_end"))))
                    ins_fit = "contain" if str(seg.get("fit_mode")) == "contain" else "cover"
                    resolved_specs.append(
                        TimelineSegmentSpec(
                            path=att_path,
                            kind="inserted",
                            trim_start=ts,
                            trim_end=te,
                            fit_mode=ins_fit,
                            muted=bool(seg.get("muted", False)),
                            volume=max(0.0, min(2.0, float(seg.get("volume", 1.0)))),
                            crop_zoom=float(seg.get("crop_zoom", 0.32 if ins_fit == "contain" else 1.0)),
                            crop_x=float(seg.get("crop_x", 0.0)),
                            crop_y=float(seg.get("crop_y", 0.0)),
                            transition_type=t_type,
                            transition_duration=t_dur,
                            gap_before=gap_b,
                        )
                    )
            elif kind == "library_clip":
                src_slug = str(seg.get("source_video_slug") or "")
                src_idx = int(seg.get("source_clip_index") or 0)
                lib_path = _resolve_library_clip_path(src_slug, src_idx) if src_slug and src_idx > 0 else None
                if lib_path and lib_path.is_file():
                    dur = max(0.2, float(seg.get("duration", 3.0)))
                    ts = max(0.0, min(dur - 0.1, float(seg.get("trim_start", 0.0))))
                    te = dur if seg.get("trim_end") is None else max(ts + 0.1, min(dur, float(seg.get("trim_end"))))
                    ins_fit = "contain" if str(seg.get("fit_mode")) == "contain" else "cover"
                    resolved_specs.append(
                        TimelineSegmentSpec(
                            path=lib_path,
                            kind="inserted",
                            trim_start=ts,
                            trim_end=te,
                            fit_mode=ins_fit,
                            muted=bool(seg.get("muted", False)),
                            volume=max(0.0, min(2.0, float(seg.get("volume", 1.0)))),
                            crop_zoom=float(seg.get("crop_zoom", 0.32 if ins_fit == "contain" else 1.0)),
                            crop_x=float(seg.get("crop_x", 0.0)),
                            crop_y=float(seg.get("crop_y", 0.0)),
                            transition_type=t_type,
                            transition_duration=t_dur,
                            gap_before=gap_b,
                        )
                    )
            elif kind == "source_range":
                src_slug = str(seg.get("source_video_slug") or video_slug)
                src_path = _resolve_cached_source_video(src_slug)
                if src_path is None:
                    try:
                        _sf, _smp, sdata = _load_manifest_or_404(src_slug)
                        src_path = _ensure_source_video_cached(src_slug, str(sdata.get("video_url") or ""))
                    except Exception:
                        src_path = None
                if src_path and src_path.is_file():
                    src_dur = max(0.2, float(seg.get("duration") or probe_video(src_path).duration or 10.0))
                    ts = max(0.0, min(src_dur - 0.1, float(seg.get("trim_start", 0.0))))
                    te = src_dur if seg.get("trim_end") is None else max(ts + 0.1, min(src_dur, float(seg.get("trim_end"))))
                    ins_fit = "contain" if str(seg.get("fit_mode")) == "contain" else "cover"
                    resolved_specs.append(
                        TimelineSegmentSpec(
                            path=src_path,
                            kind="inserted",
                            trim_start=ts,
                            trim_end=te,
                            fit_mode=ins_fit,
                            muted=bool(seg.get("muted", False)),
                            volume=max(0.0, min(2.0, float(seg.get("volume", 1.0)))),
                            crop_zoom=float(seg.get("crop_zoom", 0.32 if ins_fit == "contain" else 1.0)),
                            crop_x=float(seg.get("crop_x", 0.0)),
                            crop_y=float(seg.get("crop_y", 0.0)),
                            transition_type=t_type,
                            transition_duration=t_dur,
                            gap_before=gap_b,
                        )
                    )

    single_main_modified = (
        len(resolved_specs) == 1
        and resolved_specs[0].kind == "main"
        and (
            resolved_specs[0].trim_start > 0.05
            or (resolved_specs[0].trim_end is not None and resolved_specs[0].trim_end < clip_dur - 0.05)
            or resolved_specs[0].muted
            or abs(resolved_specs[0].volume - 1.0) > 0.01
            or resolved_specs[0].gap_before > 0.04
        )
    )
    use_stitched = len(resolved_specs) > 1 or single_main_modified

    # Compute exact output timeline coordinates for every kept Main slice (accounting for gaps & xfade overlaps!)
    effective_words = words
    hook_spans: list[tuple[float, float]] | None = None
    if use_stitched and resolved_specs:
        main_slices: list[tuple[float, float, float]] = []
        hook_spans = []
        acc_dur = 0.0
        for i, spec in enumerate(resolved_specs):
            s_start = float(spec.trim_start)
            s_end = float(spec.trim_end) if spec.trim_end is not None else clip_dur
            s_len = max(0.1, s_end - s_start)
            gap_s = max(0.0, float(spec.gap_before or 0.0))
            if i == 0:
                seg_out_start = gap_s
                acc_dur = gap_s + s_len
            else:
                prev_spec = resolved_specs[i - 1]
                prev_t = (prev_spec.transition_type or "none").strip().lower()
                prev_d = max(0.1, min(1.5, float(prev_spec.transition_duration or 0.4)))
                overlap = (
                    min(prev_d, acc_dur * 0.45, s_len * 0.45)
                    if gap_s <= 0.04 and prev_t in VALID_XFADE_TRANSITIONS and acc_dur > 0.25 and s_len > 0.25
                    else 0.0
                )
                seg_out_start = max(0.0, acc_dur + gap_s - overlap)
                acc_dur = max(0.1, acc_dur + gap_s + s_len - overlap)
            if spec.kind == "main":
                main_slices.append((s_start, s_end, seg_out_start))
                hook_spans.append((seg_out_start, seg_out_start + s_len))

        effective_words = remap_words_for_timeline(words, main_slices)

    # Parse optional multi-item timeline Hook Banners and custom/edited Caption Blocks
    raw_hook_items = target.get("hook_items")
    parsed_hook_items: list[TimedHookBanner] | None = None
    if isinstance(raw_hook_items, list):
        parsed_hook_items = [
            TimedHookBanner(
                text=str(h.get("text") or "").strip(),
                start_seconds=max(0.0, float(h.get("start_seconds", 0.0))),
                end_seconds=max(0.1, float(h.get("end_seconds", 4.0))),
                style=str(h.get("style") or DEFAULT_HOOK_STYLE),
                y=float(h.get("y", DEFAULT_HOOK_Y)),
                scale=float(h.get("scale", DEFAULT_HOOK_SCALE)),
            )
            for h in raw_hook_items
            if isinstance(h, dict) and str(h.get("text") or "").strip()
        ]

    raw_caption_items = target.get("caption_items")
    parsed_caption_items: list[TimedCaptionBlock] | None = None
    if isinstance(raw_caption_items, list):
        parsed_caption_items = []
        for c_item in raw_caption_items:
            if not isinstance(c_item, dict):
                continue
            c_text = str(c_item.get("text") or "").strip()
            if not c_text:
                continue
            c_words_raw = c_item.get("words")
            c_words: list[WordTimestamp] | None = None
            if isinstance(c_words_raw, list) and c_words_raw:
                c_words = [
                    WordTimestamp(
                        word=str(w.get("word") or ""),
                        start=float(w.get("start", 0.0)),
                        end=float(w.get("end", 0.2)),
                        probability=1.0,
                    )
                    for w in c_words_raw
                    if isinstance(w, dict) and str(w.get("word") or "").strip()
                ]
            parsed_caption_items.append(
                TimedCaptionBlock(
                    text=c_text,
                    start_seconds=max(0.0, float(c_item.get("start_seconds", 0.0))),
                    end_seconds=max(0.1, float(c_item.get("end_seconds", 2.0))),
                    words=c_words,
                    y=float(c_item["y"]) if c_item.get("y") is not None else None,
                    scale=float(c_item["scale"]) if c_item.get("scale") is not None else None,
                )
            )

    has_any_captions = (
        clip_caption_enabled
        and (
            (parsed_caption_items is not None and len(parsed_caption_items) > 0)
            or (parsed_caption_items is None and len(effective_words) > 0)
        )
    )
    has_any_hooks = (
        (parsed_hook_items is not None and len(parsed_hook_items) > 0)
        or (parsed_hook_items is None and clip_hook_enabled and bool(clip_hook_text.strip()))
    )

    # Determine whether Hooks/Captions need rich RGBA overlay rendering (keyframes, 2D X positioning, or custom pill/font styling)
    base_preset_obj = CAPTION_PRESETS.get(clip_caption_preset) or CAPTION_PRESETS[DEFAULT_CAPTION_PRESET]
    raw_cap_style = target.get("caption_style") if isinstance(target.get("caption_style"), dict) else None
    has_custom_cap_style = bool(
        raw_cap_style
        or base_preset_obj.box_enabled
        or base_preset_obj.italic
        or abs(base_preset_obj.letter_spacing) > 0.05
    )
    has_keyframed_hooks = isinstance(raw_hook_items, list) and any(
        isinstance(h, dict)
        and (
            bool(h.get("keyframes"))
            or abs(float(h.get("x", 0.5)) - 0.5) > 0.005
        )
        for h in raw_hook_items
    )
    has_keyframed_caps = isinstance(raw_caption_items, list) and any(
        isinstance(c, dict)
        and (
            bool(c.get("keyframes"))
            or (c.get("x") is not None and abs(float(c.get("x", 0.5)) - 0.5) > 0.005)
        )
        for c in raw_caption_items
    )
    use_rgba_text_overlay = (layout_mode != "uncropped" or use_stitched) and (
        (has_any_captions and (has_custom_cap_style or has_keyframed_caps))
        or (has_any_hooks and has_keyframed_hooks)
    )

    try:
        ass_path: Path | None = None
        if not use_rgba_text_overlay and (layout_mode != "uncropped" or use_stitched) and (has_any_captions or has_any_hooks):
            ass_path = generate_ass_file(
                words=effective_words,
                output_path=edit_work_dir / "captions.ass",
                preset_name=clip_caption_preset,
                caption_enabled=clip_caption_enabled,
                caption_position_y=clip_caption_y,
                caption_scale=clip_caption_scale,
                hook_enabled=clip_hook_enabled,
                hook_text=clip_hook_text,
                hook_style=clip_hook_style,
                hook_y=clip_hook_y,
                hook_scale=clip_hook_scale,
                clip_duration=clip_dur,
                hook_spans=hook_spans if use_stitched else None,
                hook_items=parsed_hook_items,
                caption_items=parsed_caption_items,
            )

        existing_file = Path(target.get("file_path", ""))
        new_filename = f"{clip_index:02d}_{slugify(str(target.get('clip_title', 'clip')), max_len=40)}.mp4"
        final_output = folder / new_filename
        temp_render = folder / f".tmp_{uuid.uuid4().hex[:6]}_{new_filename}"

        # Resolve external music tracks stored in .workspace/clip_XX/audio/
        resolved_audio: list[AudioTrackSpec] = []
        raw_audio = target.get("audio_items")
        if isinstance(raw_audio, list) and raw_audio:
            aud_dir = _clip_audio_dir(folder, clip_index).resolve()
            for a_item in raw_audio:
                if not isinstance(a_item, dict):
                    continue
                fn = str(a_item.get("source_filename") or "").strip()
                if not fn:
                    continue
                a_path = (aud_dir / fn).resolve()
                if not str(a_path).startswith(str(aud_dir)) or not a_path.is_file():
                    continue
                resolved_audio.append(
                    AudioTrackSpec(
                        path=a_path,
                        start_seconds=max(0.0, float(a_item.get("start_seconds", 0.0))),
                        end_seconds=(
                            float(a_item["end_seconds"])
                            if a_item.get("end_seconds") is not None
                            else None
                        ),
                        trim_start=max(0.0, float(a_item.get("trim_start", 0.0))),
                        volume=max(0.0, min(1.5, float(a_item.get("volume", 0.28)))),
                        fade_in=max(0.0, min(3.0, float(a_item.get("fade_in", 0.4)))),
                        fade_out=max(0.0, min(3.0, float(a_item.get("fade_out", 0.6)))),
                        muted=bool(a_item.get("muted", False)),
                    )
                )

        # Render Shapes + optional keyframed/richly-styled Hook Banners & Captions in ONE cached RGBA overlay pass
        shape_overlay_path: Path | None = None
        shape_specs: list[ShapeTrackSpec] = []
        raw_shapes = target.get("shape_items")
        if isinstance(raw_shapes, list) and raw_shapes and (layout_mode != "uncropped" or use_stitched):
            for s_item in raw_shapes:
                if not isinstance(s_item, dict):
                    continue
                raw_kfs = s_item.get("keyframes") or []
                parsed_kfs = tuple(
                    sorted(
                        (
                            ShapeKeyframe(
                                t=max(0.0, float(k.get("t", 0.0))),
                                x=max(0.0, min(1.0, float(k.get("x", 0.5)))),
                                y=max(0.0, min(1.0, float(k.get("y", 0.5)))),
                                width=max(0.02, min(1.0, float(k.get("width", 0.25)))),
                                height=max(0.02, min(1.0, float(k.get("height", 0.14)))),
                            )
                            for k in raw_kfs
                            if isinstance(k, dict)
                        ),
                        key=lambda kf: kf.t,
                    )
                )
                shape_specs.append(
                    ShapeTrackSpec(
                        id=str(s_item.get("id") or "shape"),
                        label=str(s_item.get("label") or "Shape"),
                        shape=str(s_item.get("shape") or "rounded"),
                        start_seconds=max(0.0, float(s_item.get("start_seconds", 0.0))),
                        end_seconds=max(0.1, float(s_item.get("end_seconds", clip_dur))),
                        x=max(0.0, min(1.0, float(s_item.get("x", 0.5)))),
                        y=max(0.0, min(1.0, float(s_item.get("y", 0.5)))),
                        width=max(0.02, min(1.0, float(s_item.get("width", 0.28)))),
                        height=max(0.02, min(1.0, float(s_item.get("height", 0.14)))),
                        color=str(s_item.get("color") or "#181715"),
                        opacity=max(0.05, min(1.0, float(s_item.get("opacity", 0.92)))),
                        border_color=str(s_item.get("border_color") or "#FFFFFF"),
                        border_width=max(0.0, min(12.0, float(s_item.get("border_width", 0.0)))),
                        corner_radius=max(0.0, min(0.5, float(s_item.get("corner_radius", 0.22)))),
                        keyframes=parsed_kfs,
                    )
                )

        hook_overlay_specs: list[HookOverlaySpec] = []
        cap_overlay_specs: list[CaptionOverlaySpec] = []
        resolved_cap_style: CaptionRenderStyle | None = None
        total_overlay_dur = acc_dur if (use_stitched and resolved_specs) else clip_dur

        if use_rgba_text_overlay:
            cs = raw_cap_style or {}
            default_cap_x = float(cs.get("position_x") if cs.get("position_x") is not None else 0.5)
            resolved_cap_style = CaptionRenderStyle(
                font_name=str(cs.get("font_name") or base_preset_obj.font_name),
                font_size=base_preset_obj.font_size,
                primary_color_hex=str(cs.get("primary_color_hex") or base_preset_obj.primary_color_hex),
                highlight_color_hex=str(cs.get("highlight_color_hex") or base_preset_obj.highlight_color_hex),
                outline_color_hex=str(cs.get("outline_color_hex") or base_preset_obj.outline_color_hex),
                shadow_color_hex=str(cs.get("shadow_color_hex") or base_preset_obj.shadow_color_hex),
                outline_width=float(cs["outline_width"]) if cs.get("outline_width") is not None else base_preset_obj.outline_width,
                shadow_depth=float(cs["shadow_depth"]) if cs.get("shadow_depth") is not None else base_preset_obj.shadow_depth,
                bold=bool(cs["bold"]) if cs.get("bold") is not None else base_preset_obj.bold,
                italic=bool(cs["italic"]) if cs.get("italic") is not None else base_preset_obj.italic,
                text_case=str(cs.get("text_case") or base_preset_obj.text_case),
                active_word_highlight=(
                    bool(cs["active_word_highlight"])
                    if cs.get("active_word_highlight") is not None
                    else base_preset_obj.active_word_highlight
                ),
                box_enabled=bool(cs["box_enabled"]) if cs.get("box_enabled") is not None else base_preset_obj.box_enabled,
                box_color_hex=str(cs.get("box_color_hex") or base_preset_obj.box_color_hex),
                box_opacity=float(cs["box_opacity"]) if cs.get("box_opacity") is not None else base_preset_obj.box_opacity,
                box_radius=int(cs["box_radius"]) if cs.get("box_radius") is not None else base_preset_obj.box_radius,
                letter_spacing=float(cs["letter_spacing"]) if cs.get("letter_spacing") is not None else base_preset_obj.letter_spacing,
            )

            # Build Hook overlay specs
            if isinstance(raw_hook_items, list):
                for h in raw_hook_items:
                    if not isinstance(h, dict) or not str(h.get("text") or "").strip():
                        continue
                    hkfs = tuple(
                        sorted(
                            (
                                OverlayKeyframe(
                                    t=max(0.0, float(k.get("t", 0.0))),
                                    x=max(0.04, min(0.96, float(k.get("x", 0.5)))),
                                    y=max(0.04, min(0.96, float(k.get("y", DEFAULT_HOOK_Y)))),
                                    scale=max(0.5, min(2.0, float(k.get("scale", h.get("scale", DEFAULT_HOOK_SCALE))))),
                                )
                                for k in (h.get("keyframes") or [])
                                if isinstance(k, dict)
                            ),
                            key=lambda kf: kf.t,
                        )
                    )
                    hook_overlay_specs.append(
                        HookOverlaySpec(
                            text=str(h.get("text") or "").strip(),
                            start_seconds=max(0.0, float(h.get("start_seconds", 0.0))),
                            end_seconds=max(0.1, float(h.get("end_seconds", 4.0))),
                            style=str(h.get("style") or DEFAULT_HOOK_STYLE),
                            x=max(0.05, min(0.95, float(h.get("x", 0.5)))),
                            y=max(0.06, min(0.88, float(h.get("y", DEFAULT_HOOK_Y)))),
                            scale=max(0.65, min(1.55, float(h.get("scale", DEFAULT_HOOK_SCALE)))),
                            keyframes=hkfs,
                        )
                    )
            elif clip_hook_enabled and clip_hook_text.strip():
                spans_use = hook_spans if (use_stitched and hook_spans) else [(0.0, total_overlay_dur)]
                for hs, he in spans_use:
                    hook_overlay_specs.append(
                        HookOverlaySpec(
                            text=clip_hook_text.strip(),
                            start_seconds=hs,
                            end_seconds=he,
                            style=clip_hook_style,
                            x=0.5,
                            y=clip_hook_y,
                            scale=clip_hook_scale,
                        )
                    )

            # Build Caption overlay specs
            if clip_caption_enabled:
                if isinstance(raw_caption_items, list):
                    for c in raw_caption_items:
                        if not isinstance(c, dict) or not str(c.get("text") or "").strip():
                            continue
                        ckfs = tuple(
                            sorted(
                                (
                                    OverlayKeyframe(
                                        t=max(0.0, float(k.get("t", 0.0))),
                                        x=max(0.04, min(0.96, float(k.get("x", default_cap_x)))),
                                        y=max(0.04, min(0.96, float(k.get("y", clip_caption_y)))),
                                        scale=max(0.5, min(2.0, float(k.get("scale", c.get("scale") or clip_caption_scale)))),
                                    )
                                    for k in (c.get("keyframes") or [])
                                    if isinstance(k, dict)
                                ),
                                key=lambda kf: kf.t,
                            )
                        )
                        cw_raw = c.get("words")
                        cw_specs = tuple(
                            CaptionWordCueSpec(
                                word=str(w.get("word") or ""),
                                start=float(w.get("start", 0.0)),
                                end=float(w.get("end", 0.2)),
                            )
                            for w in (cw_raw or [])
                            if isinstance(w, dict) and str(w.get("word") or "").strip()
                        )
                        cap_overlay_specs.append(
                            CaptionOverlaySpec(
                                text=str(c.get("text") or "").strip(),
                                start_seconds=max(0.0, float(c.get("start_seconds", 0.0))),
                                end_seconds=max(0.1, float(c.get("end_seconds", 2.0))),
                                words=cw_specs,
                                x=max(0.05, min(0.95, float(c["x"]))) if c.get("x") is not None else default_cap_x,
                                y=max(0.08, min(0.92, float(c["y"]))) if c.get("y") is not None else clip_caption_y,
                                scale=max(0.65, min(1.55, float(c["scale"]))) if c.get("scale") is not None else clip_caption_scale,
                                keyframes=ckfs,
                            )
                        )
                elif effective_words:
                    chunks = group_words_into_chunks(
                        effective_words,
                        max_words=base_preset_obj.max_words_per_chunk,
                        max_chars=base_preset_obj.max_chars_per_chunk,
                    )
                    for ch in chunks:
                        cap_overlay_specs.append(
                            CaptionOverlaySpec(
                                text=" ".join(w.word for w in ch.words),
                                start_seconds=ch.start,
                                end_seconds=ch.end,
                                words=tuple(CaptionWordCueSpec(w.word, w.start, w.end) for w in ch.words),
                                x=default_cap_x,
                                y=clip_caption_y,
                                scale=clip_caption_scale,
                            )
                        )

        if shape_specs or hook_overlay_specs or cap_overlay_specs:
            shape_overlay_path = render_overlays_video(
                shapes=shape_specs,
                hooks=hook_overlay_specs,
                captions=cap_overlay_specs,
                caption_style=resolved_cap_style,
                total_duration=max(0.5, total_overlay_dur),
                output_mov=edit_work_dir / "overlays.mov",
                cancel_event=cancel_ev,
            )

        bg_mode_val = str(target.get("bg_mode") or DEFAULT_BG_MODE)
        bg_color_val = str(target.get("bg_color") or DEFAULT_BG_COLOR)
        bg_blur_val = float(target.get("bg_blur", DEFAULT_BG_BLUR))

        if use_stitched:
            _rendered_path, encoder_used = render_stitched_clip(
                segments=resolved_specs,
                output_path=temp_render,
                ass_path=ass_path,
                layout_mode=layout_mode,
                crop_zoom=float(target.get("crop_zoom", 1.0)),
                crop_x=float(target.get("crop_x", 0.0)),
                crop_y=float(target.get("crop_y", 0.0)),
                bg_mode=bg_mode_val,
                bg_color=bg_color_val,
                bg_blur=bg_blur_val,
                split_ratio=float(target.get("split_ratio", 0.36)),
                face_x=float(target.get("face_x", 0.78)),
                face_y=float(target.get("face_y", -0.75)),
                face_zoom=float(target.get("face_zoom", 2.4)),
                game_x=float(target.get("game_x", 0.0)),
                game_y=float(target.get("game_y", 0.0)),
                game_zoom=float(target.get("game_zoom", 1.1)),
                audio_tracks=resolved_audio or None,
                shape_overlay_path=shape_overlay_path,
                cancel_event=cancel_ev,
            )
        else:
            _rendered_path, encoder_used = render_vertical_clip(
                raw_clip_path=main_source_clip,
                output_path=temp_render,
                ass_path=ass_path,
                layout_mode=layout_mode,
                crop_zoom=float(target.get("crop_zoom", 1.0)),
                crop_x=float(target.get("crop_x", 0.0)),
                crop_y=float(target.get("crop_y", 0.0)),
                bg_mode=bg_mode_val,
                bg_color=bg_color_val,
                bg_blur=bg_blur_val,
                split_ratio=float(target.get("split_ratio", 0.36)),
                face_x=float(target.get("face_x", 0.78)),
                face_y=float(target.get("face_y", -0.75)),
                face_zoom=float(target.get("face_zoom", 2.4)),
                game_x=float(target.get("game_x", 0.0)),
                game_y=float(target.get("game_y", 0.0)),
                game_zoom=float(target.get("game_zoom", 1.1)),
                audio_tracks=resolved_audio or None,
                shape_overlay_path=shape_overlay_path,
                cancel_event=cancel_ev,
            )

        temp_render.replace(final_output)
        if existing_file.exists() and existing_file.resolve() != final_output.resolve():
            existing_file.unlink(missing_ok=True)

        return final_output, encoder_used, len(words), whisper_device
    except JobCancelledError:
        if temp_render and temp_render.exists():
            temp_render.unlink(missing_ok=True)
        raise
    finally:
        shutil.rmtree(edit_work_dir, ignore_errors=True)


@app.post("/api/clips/{video_slug}/{clip_index}/track-shape")
def api_track_shape_region(
    video_slug: str, clip_index: int, payload: TrackShapeRequest
) -> dict[str, Any]:
    """Run lightweight bidirectional NumPy ZNCC object tracking on the selected shape area."""
    if not has_feature("pro_shape_tracking"):
        raise HTTPException(status_code=403, detail="Shape object tracking requires Clipdot Pro.")

    folder, _manifest_path, data = _load_manifest_or_404(video_slug)
    clips: list[dict[str, Any]] = data.get("clips", [])
    target = next((c for c in clips if int(c.get("index", -1)) == clip_index), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Clip #{clip_index} not found.")

    ws_dir = _clip_workspace_dir(folder, clip_index)
    ws_raw_clip = ws_dir / "raw_clip.mp4"
    existing_clip_file = Path(str(target.get("file_path") or ""))

    video_path: Path | None = None
    if payload.segment_kind == "main":
        video_path = ws_raw_clip if ws_raw_clip.is_file() else existing_clip_file
    elif payload.segment_kind == "attachment" and payload.segment_source_filename:
        att_dir = _clip_attachments_dir(folder, clip_index).resolve()
        cand = (att_dir / payload.segment_source_filename).resolve()
        if str(cand).startswith(str(att_dir)) and cand.is_file():
            video_path = cand
    elif payload.segment_kind == "library_clip" and payload.segment_source_video_slug and payload.segment_source_clip_index:
        video_path = _resolve_library_clip_path(
            payload.segment_source_video_slug, int(payload.segment_source_clip_index)
        )
    elif payload.segment_kind == "source_range":
        src_slug = payload.segment_source_video_slug or video_slug
        video_path = _resolve_cached_source_video(src_slug)

    if not video_path or not video_path.is_file():
        raise HTTPException(status_code=404, detail="Source video segment not found for tracking.")

    seg_tl_start = max(0.0, float(payload.segment_timeline_start))
    seg_tl_end = max(seg_tl_start + 0.2, float(payload.segment_timeline_end))
    track_tl_start = max(seg_tl_start, float(payload.start_seconds))
    track_tl_end = min(seg_tl_end, float(payload.end_seconds))
    if track_tl_end <= track_tl_start + 0.15:
        track_tl_start = seg_tl_start
        track_tl_end = seg_tl_end

    # Cap single tracking run at 25s around anchor for instant <1s responsiveness
    if track_tl_end - track_tl_start > 25.0:
        half = 12.5
        track_tl_start = max(seg_tl_start, min(track_tl_end - 25.0, payload.anchor_time - half))
        track_tl_end = min(seg_tl_end, track_tl_start + 25.0)

    local_start = max(0.0, float(payload.segment_trim_start) + (track_tl_start - seg_tl_start))
    local_end = local_start + max(0.2, track_tl_end - track_tl_start)
    if payload.segment_trim_end is not None:
        local_end = min(float(payload.segment_trim_end), local_end)
    if local_end <= local_start + 0.1:
        local_end = local_start + 0.25

    try:
        res = track_region_in_video(
            video_path=video_path,
            local_start=local_start,
            local_end=local_end,
            timeline_offset=track_tl_start,
            anchor_time_timeline=max(track_tl_start, min(track_tl_end, float(payload.anchor_time))),
            init_x=payload.x,
            init_y=payload.y,
            init_w=payload.width,
            init_h=payload.height,
            seg_kind=payload.segment_kind,
            seg_fit_mode=payload.segment_fit_mode,
            layout_mode=payload.layout_mode,
            crop_zoom=payload.crop_zoom,
            crop_x=payload.crop_x,
            crop_y=payload.crop_y,
            split_ratio=payload.split_ratio,
            face_x=payload.face_x,
            face_y=payload.face_y,
            face_zoom=payload.face_zoom,
            game_x=payload.game_x,
            game_y=payload.game_y,
            game_zoom=payload.game_zoom,
            track_mode=payload.track_mode,
            auto_detect_head=payload.auto_detect_head,
            anchor_offset=payload.anchor_offset,
        )
    except Exception as exc:
        logger.exception("Object tracking failed for %s #%d", video_slug, clip_index)
        raise HTTPException(status_code=500, detail=f"Object tracking failed: {exc}") from exc

    return {
        "keyframes": [
            {"t": kf.t, "x": kf.x, "y": kf.y, "width": kf.width, "height": kf.height}
            for kf in res.keyframes
        ],
        "sampled_frames": res.sampled_frames,
        "confidence": res.confidence,
        "elapsed_ms": res.elapsed_ms,
        "detected_box": (
            {
                "x": res.detected_box[0],
                "y": res.detected_box[1],
                "width": res.detected_box[2],
                "height": res.detected_box[3],
            }
            if res.detected_box is not None
            else None
        ),
    }


@app.post("/api/clips/{video_slug}/{clip_index}/transcribe-segment")
def api_transcribe_timeline_segment(
    video_slug: str, clip_index: int, payload: TranscribeSegmentRequest
) -> dict[str, Any]:
    """
    Transcribe word-level auto-captions for ANY timeline clip (main, full-video range,
    uploaded attachment, or library clip) so every added clip behaves identically to generated clips.
    """
    hw = detect_hardware()
    if not hw.ffmpeg_available:
        raise HTTPException(status_code=400, detail=FFMPEG_INSTALL_HINT)

    folder, _manifest_path, data = _load_manifest_or_404(video_slug)
    clips: list[dict[str, Any]] = data.get("clips", [])
    target = next((c for c in clips if int(c.get("index", -1)) == clip_index), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Clip #{clip_index} not found.")

    ws_dir = _clip_workspace_dir(folder, clip_index)
    ws_raw_clip = ws_dir / "raw_clip.mp4"
    existing_clip_file = Path(str(target.get("file_path") or ""))

    t0 = time.monotonic()
    trim_s = max(0.0, float(payload.trim_start))
    trim_e = float(payload.trim_end) if payload.trim_end is not None else None
    slice_dur = max(0.2, trim_e - trim_s) if (trim_e is not None and trim_e > trim_s + 0.1) else None

    # Fast cache hit for library clips that already have Whisper words.json on disk!
    if (
        payload.segment_kind == "library_clip"
        and payload.segment_source_video_slug
        and payload.segment_source_clip_index
    ):
        try:
            lib_folder = _resolve_output_folder(payload.segment_source_video_slug)
            lib_ws = _clip_workspace_dir(lib_folder, int(payload.segment_source_clip_index))
            cached_lib_words = _load_workspace_words(lib_ws)
            if cached_lib_words:
                end_bound = trim_e if trim_e is not None else 1e9
                sliced: list[dict[str, Any]] = []
                for w in cached_lib_words:
                    mid = 0.5 * (w.start + w.end)
                    if mid >= trim_s - 0.03 and mid <= end_bound + 0.03:
                        rel_s = max(0.0, w.start - trim_s)
                        rel_e = max(rel_s + 0.04, w.end - trim_s)
                        if slice_dur is not None:
                            rel_e = min(slice_dur, rel_e)
                        sliced.append(
                            {
                                "word": w.word,
                                "start": round(rel_s, 3),
                                "end": round(rel_e, 3),
                            }
                        )
                return {
                    "segment_id": payload.segment_id,
                    "words": sliced,
                    "device": "cached",
                    "elapsed_ms": int(round((time.monotonic() - t0) * 1000)),
                }
        except HTTPException:
            pass

    video_path: Path | None = None
    if payload.segment_kind == "main":
        video_path = ws_raw_clip if ws_raw_clip.is_file() else existing_clip_file
    elif payload.segment_kind == "attachment" and payload.segment_source_filename:
        att_dir = _clip_attachments_dir(folder, clip_index).resolve()
        cand = (att_dir / payload.segment_source_filename).resolve()
        if str(cand).startswith(str(att_dir)) and cand.is_file():
            video_path = cand
    elif (
        payload.segment_kind == "library_clip"
        and payload.segment_source_video_slug
        and payload.segment_source_clip_index
    ):
        video_path = _resolve_library_clip_path(
            payload.segment_source_video_slug, int(payload.segment_source_clip_index)
        )
    elif payload.segment_kind == "source_range":
        src_slug = payload.segment_source_video_slug or video_slug
        video_path = _resolve_cached_source_video(src_slug)

    if not video_path or not video_path.is_file():
        raise HTTPException(status_code=404, detail="Video segment source not found for auto-captions.")

    w_model = (payload.whisper_model or str(data.get("whisper_model") or DEFAULT_WHISPER_MODEL)).strip()
    if w_model not in WHISPER_MODELS:
        w_model = DEFAULT_WHISPER_MODEL

    try:
        tr_kwargs: dict[str, Any] = {
            "clip_path": video_path,
            "model_size": w_model,
            "start_seconds": trim_s if trim_s > 0.02 else None,
            "duration_seconds": slice_dur,
        }
        if payload.language and payload.language.strip().lower() != "en":
            tr_kwargs["language"] = payload.language.strip().lower()
        words, device_used = transcribe_clip_words(**tr_kwargs)
    except Exception as exc:
        logger.exception("Segment auto-caption failed for %s #%d (%s)", video_slug, clip_index, payload.segment_id)
        raise HTTPException(status_code=500, detail=f"Auto-captions failed: {exc}") from exc

    # If transcribing an uncaptioned main clip from start (e.g. Manual Studio), persist words.json too
    if payload.segment_kind == "main" and trim_s <= 0.05 and words:
        existing_ws_words = _load_workspace_words(ws_dir)
        if not existing_ws_words:
            _save_workspace_words(ws_dir, words)

    return {
        "segment_id": payload.segment_id,
        "words": [
            {"word": w.word, "start": round(w.start, 3), "end": round(w.end, 3)}
            for w in words
        ],
        "device": device_used,
        "elapsed_ms": int(round((time.monotonic() - t0) * 1000)),
    }


@app.post("/api/clips/{video_slug}/{clip_index}/export")
def api_export_clip(video_slug: str, clip_index: int) -> dict[str, Any]:
    """Bake a clip's live non-destructive framing + captions into its final MP4 for download."""
    folder, manifest_path, data = _load_manifest_or_404(video_slug)
    clips: list[dict[str, Any]] = data.get("clips", [])
    target = next((c for c in clips if int(c.get("index", -1)) == clip_index), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Clip #{clip_index} not found.")

    if not target.get("render_dirty", False) and Path(target.get("file_path", "")).is_file():
        return {
            "clip": _enrich_clip_dict(target, video_slug),
            "baked": False,
            "recent_jobs": _load_recent_jobs(),
        }

    hw = detect_hardware()
    if not hw.ffmpeg_available:
        raise HTTPException(status_code=400, detail=FFMPEG_INSTALL_HINT)

    edit_key = f"{video_slug}:{clip_index}"
    cancel_ev = threading.Event()
    _EDIT_CANCEL_EVENTS[edit_key] = cancel_ev
    try:
        final_output, encoder_used, word_count, whisper_device = _bake_clip_from_workspace(
            folder=folder,
            video_slug=video_slug,
            clip_index=clip_index,
            data=data,
            target=target,
            cancel_ev=cancel_ev,
        )
        target["file_path"] = str(final_output)
        target["encoder_used"] = encoder_used
        target["word_count"] = word_count
        target["whisper_device_used"] = whisper_device
        target["render_dirty"] = False
        manifest_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        return {
            "clip": _enrich_clip_dict(target, video_slug),
            "baked": True,
            "recent_jobs": _load_recent_jobs(),
        }
    except JobCancelledError as exc:
        raise HTTPException(status_code=499, detail="Clip export cancelled.") from exc
    except RuntimeError as exc:
        logger.exception("Clip export failed for %s #%d", video_slug, clip_index)
        raise HTTPException(status_code=500, detail=f"Export render failed: {exc}") from exc
    finally:
        _EDIT_CANCEL_EVENTS.pop(edit_key, None)


@app.patch("/api/clips/{video_slug}/{clip_index}")
def api_update_clip(video_slug: str, clip_index: int, payload: UpdateClipRequest) -> dict[str, Any]:
    """
    Edit a clip's title, description, duration, layout mode (fill/split/wide/uncropped), and crop/layer framing.

    - Metadata-only edits save instantaneously.
    - Layout/crop/split edits WITHOUT duration changes save INSTANTLY (<10ms, ZERO FFmpeg re-render!)
      when `.workspace/clip_XX/raw_clip.mp4` exists; the UI previews the live framing in real time
      and FFmpeg only bakes the final MP4 when exported/downloaded (unless `bake_now=True`).
    - Duration changes re-cut & re-transcribe the clip and refresh `.workspace/clip_XX/`.
    """
    folder, manifest_path, data = _load_manifest_or_404(video_slug)
    clips: list[dict[str, Any]] = data.get("clips", [])
    target = next((c for c in clips if int(c.get("index", -1)) == clip_index), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Clip #{clip_index} not found.")

    if payload.end_seconds <= payload.start_seconds + 0.4:
        raise HTTPException(status_code=400, detail="End time must be at least 0.4 seconds after start time.")

    old_start = float(target.get("start_seconds", 0.0))
    old_end = float(target.get("end_seconds", 0.0))
    old_mode = str(target.get("layout_mode") or DEFAULT_LAYOUT_MODE)
    old_zoom = float(target.get("crop_zoom", 1.0))
    old_x = float(target.get("crop_x", 0.0))
    old_y = float(target.get("crop_y", 0.0))
    old_bg_mode = str(target.get("bg_mode") or DEFAULT_BG_MODE)
    old_bg_color = str(target.get("bg_color") or DEFAULT_BG_COLOR)
    old_bg_blur = float(target.get("bg_blur", DEFAULT_BG_BLUR))
    old_ratio = float(target.get("split_ratio", 0.36))
    old_fx = float(target.get("face_x", 0.78))
    old_fy = float(target.get("face_y", -0.75))
    old_fz = float(target.get("face_zoom", 2.4))
    old_gx = float(target.get("game_x", 0.0))
    old_gy = float(target.get("game_y", 0.0))
    old_gz = float(target.get("game_zoom", 1.1))
    old_hook_enabled = bool(target.get("hook_enabled", True))
    old_hook_text = str(target.get("hook_text") if target.get("hook_text") is not None else target.get("clip_title") or "")
    old_hook_style = str(target.get("hook_style") or DEFAULT_HOOK_STYLE)
    old_hook_y = float(target.get("hook_y", DEFAULT_HOOK_Y))
    old_hook_scale = float(target.get("hook_scale", DEFAULT_HOOK_SCALE))
    old_cap_enabled = bool(target.get("caption_enabled", True))
    old_cap_preset = str(target.get("caption_preset") or data.get("caption_preset") or DEFAULT_CAPTION_PRESET)
    old_cap_y = float(target.get("caption_position_y", DEFAULT_CAPTION_POSITION_Y))
    old_cap_scale = float(target.get("caption_scale", DEFAULT_CAPTION_SCALE))

    new_hook_enabled = old_hook_enabled if payload.hook_enabled is None else bool(payload.hook_enabled)
    new_hook_text = old_hook_text if payload.hook_text is None else payload.hook_text.strip()
    new_hook_style = old_hook_style if payload.hook_style is None else payload.hook_style
    new_hook_y = old_hook_y if payload.hook_y is None else float(payload.hook_y)
    new_hook_scale = old_hook_scale if payload.hook_scale is None else float(payload.hook_scale)
    new_cap_enabled = old_cap_enabled if payload.caption_enabled is None else bool(payload.caption_enabled)
    new_cap_preset = old_cap_preset if payload.caption_preset is None else payload.caption_preset
    new_cap_y = old_cap_y if payload.caption_position_y is None else float(payload.caption_position_y)
    new_cap_scale = old_cap_scale if payload.caption_scale is None else float(payload.caption_scale)
    new_bg_mode = old_bg_mode if payload.bg_mode is None else payload.bg_mode
    new_bg_color = old_bg_color if payload.bg_color is None else payload.bg_color.strip()
    new_bg_blur = old_bg_blur if payload.bg_blur is None else float(payload.bg_blur)
    old_cap_style = target.get("caption_style")
    if payload.clear_caption_style:
        new_cap_style_dict = None
        cap_style_changed = old_cap_style is not None
    elif payload.caption_style is not None:
        new_cap_style_dict = payload.caption_style.model_dump(exclude_none=True) or None
        cap_style_changed = new_cap_style_dict != old_cap_style
    else:
        new_cap_style_dict = old_cap_style
        cap_style_changed = False
    old_timeline = target.get("timeline_segments") or []
    new_timeline_dicts = (
        [seg.model_dump() for seg in payload.timeline_segments]
        if payload.timeline_segments is not None
        else old_timeline
    )
    timeline_changed = payload.timeline_segments is not None and new_timeline_dicts != old_timeline

    old_hook_items = target.get("hook_items")
    new_hook_items_dicts = (
        [item.model_dump() for item in payload.hook_items]
        if payload.hook_items is not None
        else old_hook_items
    )
    hook_items_changed = payload.hook_items is not None and new_hook_items_dicts != old_hook_items

    old_caption_items = target.get("caption_items")
    if payload.clear_caption_items:
        new_caption_items_dicts = None
        caption_items_changed = old_caption_items is not None
    elif payload.caption_items is not None:
        new_caption_items_dicts = [item.model_dump() for item in payload.caption_items]
        caption_items_changed = new_caption_items_dicts != old_caption_items
    else:
        new_caption_items_dicts = old_caption_items
        caption_items_changed = False

    old_audio_items = target.get("audio_items") or []
    new_audio_items_dicts = (
        [item.model_dump() for item in payload.audio_items]
        if payload.audio_items is not None
        else old_audio_items
    )
    audio_items_changed = payload.audio_items is not None and new_audio_items_dicts != old_audio_items

    old_shape_items = target.get("shape_items") or []
    new_shape_items_dicts = (
        [item.model_dump() for item in payload.shape_items]
        if payload.shape_items is not None
        else old_shape_items
    )
    shape_items_changed = payload.shape_items is not None and new_shape_items_dicts != old_shape_items

    timing_changed = abs(payload.start_seconds - old_start) > 0.1 or abs(payload.end_seconds - old_end) > 0.1
    visual_changed = (
        payload.layout_mode != old_mode
        or abs(payload.crop_zoom - old_zoom) > 0.005
        or abs(payload.crop_x - old_x) > 0.005
        or abs(payload.crop_y - old_y) > 0.005
        or new_bg_mode != old_bg_mode
        or new_bg_color.lower() != old_bg_color.lower()
        or abs(new_bg_blur - old_bg_blur) > 0.2
        or abs(payload.split_ratio - old_ratio) > 0.005
        or abs(payload.face_x - old_fx) > 0.005
        or abs(payload.face_y - old_fy) > 0.005
        or abs(payload.face_zoom - old_fz) > 0.005
        or abs(payload.game_x - old_gx) > 0.005
        or abs(payload.game_y - old_gy) > 0.005
        or abs(payload.game_zoom - old_gz) > 0.005
        or new_hook_enabled != old_hook_enabled
        or new_hook_text != old_hook_text
        or new_hook_style != old_hook_style
        or abs(new_hook_y - old_hook_y) > 0.005
        or abs(new_hook_scale - old_hook_scale) > 0.005
        or new_cap_enabled != old_cap_enabled
        or new_cap_preset != old_cap_preset
        or abs(new_cap_y - old_cap_y) > 0.005
        or abs(new_cap_scale - old_cap_scale) > 0.005
        or cap_style_changed
        or timeline_changed
        or hook_items_changed
        or caption_items_changed
        or audio_items_changed
        or shape_items_changed
    )

    old_title = str(target.get("clip_title") or "").strip()
    new_title = payload.clip_title.strip()
    target["clip_title"] = new_title
    target["reason"] = payload.reason.strip()
    # If the clip title changed without needing a re-render, keep the on-disk filename synced so Save As uses the new title
    if new_title != old_title and not timing_changed and not visual_changed:
        existing_fp = Path(str(target.get("file_path") or ""))
        desired_fp = folder / f"{clip_index:02d}_{slugify(new_title, max_len=40)}.mp4"
        if existing_fp.is_file() and existing_fp.resolve() != desired_fp.resolve():
            try:
                existing_fp.replace(desired_fp)
                target["file_path"] = str(desired_fp)
            except OSError:
                pass
    rerendered = False
    reused_workspace = False
    instant_saved = False

    ws_dir = _clip_workspace_dir(folder, clip_index)
    ws_raw_clip = ws_dir / "raw_clip.mp4"
    can_instant_save = ws_raw_clip.is_file() or Path(str(target.get("file_path") or "")).is_file()

    # INSTANT ZERO-RENDER PATH: framing, hook banner, captions, OR timeline before/after clips -> save metadata only!
    if not timing_changed and visual_changed and not payload.bake_now and can_instant_save:
        target["layout_mode"] = payload.layout_mode
        target["crop_zoom"] = round(payload.crop_zoom, 3)
        target["crop_x"] = round(payload.crop_x, 3)
        target["crop_y"] = round(payload.crop_y, 3)
        target["bg_mode"] = new_bg_mode
        target["bg_color"] = new_bg_color
        target["bg_blur"] = round(new_bg_blur, 1)
        target["split_ratio"] = round(payload.split_ratio, 3)
        target["face_x"] = round(payload.face_x, 3)
        target["face_y"] = round(payload.face_y, 3)
        target["face_zoom"] = round(payload.face_zoom, 3)
        target["game_x"] = round(payload.game_x, 3)
        target["game_y"] = round(payload.game_y, 3)
        target["game_zoom"] = round(payload.game_zoom, 3)
        target["hook_enabled"] = new_hook_enabled
        target["hook_text"] = new_hook_text
        target["hook_style"] = new_hook_style
        target["hook_y"] = round(new_hook_y, 3)
        target["hook_scale"] = round(new_hook_scale, 3)
        target["caption_enabled"] = new_cap_enabled
        target["caption_preset"] = new_cap_preset
        target["caption_position_y"] = round(new_cap_y, 3)
        target["caption_scale"] = round(new_cap_scale, 3)
        if payload.clear_caption_style:
            target.pop("caption_style", None)
        elif payload.caption_style is not None:
            if new_cap_style_dict:
                target["caption_style"] = new_cap_style_dict
            else:
                target.pop("caption_style", None)
        if payload.timeline_segments is not None:
            target["timeline_segments"] = new_timeline_dicts
        if payload.hook_items is not None:
            target["hook_items"] = new_hook_items_dicts
            target["hook_enabled"] = len(new_hook_items_dicts or []) > 0
            if new_hook_items_dicts:
                target["hook_text"] = str(new_hook_items_dicts[0].get("text") or new_hook_text)
        if payload.clear_caption_items:
            target.pop("caption_items", None)
        elif payload.caption_items is not None:
            target["caption_items"] = new_caption_items_dicts
        if payload.audio_items is not None:
            target["audio_items"] = new_audio_items_dicts
        if payload.shape_items is not None:
            target["shape_items"] = new_shape_items_dicts
        target["render_dirty"] = True
        reused_workspace = True
        instant_saved = True
        manifest_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        return {
            "clip": _enrich_clip_dict(target, video_slug),
            "rerendered": False,
            "reused_workspace": True,
            "instant_saved": True,
            "recent_jobs": _load_recent_jobs(),
        }

    if timing_changed or visual_changed:
        hw = detect_hardware()
        if not hw.ffmpeg_available:
            raise HTTPException(status_code=400, detail=FFMPEG_INSTALL_HINT)

        edit_key = f"{video_slug}:{clip_index}"
        cancel_ev = threading.Event()
        _EDIT_CANCEL_EVENTS[edit_key] = cancel_ev

        ws_dir.mkdir(parents=True, exist_ok=True)
        saved_words = _load_workspace_words(ws_dir)

        edit_work_dir = TEMP_DIR / f"edit_{uuid.uuid4().hex[:8]}"
        edit_work_dir.mkdir(parents=True, exist_ok=True)
        temp_render: Path | None = None

        try:
            whisper_model = str(data.get("whisper_model") or DEFAULT_WHISPER_MODEL)
            caption_preset = str(data.get("caption_preset") or DEFAULT_CAPTION_PRESET)
            clamped_start = old_start
            clamped_end = old_end

            if not timing_changed and ws_raw_clip.is_file() and saved_words is not None:
                # FAST PATH: Reuse uncropped raw_clip.mp4 + saved Whisper words (zero AI re-run!)
                raw_clip = ws_raw_clip
                words = saved_words
                whisper_device = str(target.get("whisper_device_used") or "cached")
                reused_workspace = True
            else:
                video_url = str(data.get("video_url") or "")
                source_type = str(data.get("source_type") or "youtube")
                if source_type in ("local_file", "manual_studio") and video_url and Path(video_url).is_file():
                    source_video = Path(video_url)
                else:
                    source_video = _ensure_source_video_cached(video_slug, video_url)
                src_info = probe_video(source_video)
                if src_info.duration > 0:
                    data["video_duration"] = src_info.duration

                clamped_start = max(0.0, payload.start_seconds)
                clamped_end = payload.end_seconds
                if src_info.duration > 0:
                    clamped_end = min(clamped_end, src_info.duration)
                    if clamped_end <= clamped_start + 2.0:
                        raise HTTPException(
                            status_code=400,
                            detail=f"Selected time range exceeds video duration ({src_info.duration:.1f}s).",
                        )

                raw_clip = cut_raw_clip(
                    source_video=source_video,
                    output_path=ws_raw_clip,
                    start_seconds=clamped_start,
                    end_seconds=clamped_end,
                    cancel_event=cancel_ev,
                )
                words, whisper_device = transcribe_clip_words(
                    clip_path=raw_clip,
                    model_size=whisper_model,
                    cancel_event=cancel_ev,
                )
                _save_workspace_words(ws_dir, words)

            ass_path: Path | None = None
            clip_dur = max(1.0, clamped_end - clamped_start)
            if payload.layout_mode != "uncropped" and (
                (new_cap_enabled and words) or (new_hook_enabled and new_hook_text.strip())
            ):
                ass_path = generate_ass_file(
                    words=words,
                    output_path=edit_work_dir / "captions.ass",
                    preset_name=new_cap_preset,
                    caption_enabled=new_cap_enabled,
                    caption_position_y=new_cap_y,
                    caption_scale=new_cap_scale,
                    hook_enabled=new_hook_enabled,
                    hook_text=new_hook_text,
                    hook_style=new_hook_style,
                    hook_y=new_hook_y,
                    hook_scale=new_hook_scale,
                    clip_duration=clip_dur,
                )

            existing_file = Path(target.get("file_path", ""))
            new_filename = f"{clip_index:02d}_{slugify(target['clip_title'], max_len=40)}.mp4"
            final_output = folder / new_filename
            temp_render = folder / f".tmp_{uuid.uuid4().hex[:6]}_{new_filename}"

            _rendered_path, encoder_used = render_vertical_clip(
                raw_clip_path=raw_clip,
                output_path=temp_render,
                ass_path=ass_path,
                layout_mode=payload.layout_mode,
                crop_zoom=payload.crop_zoom,
                crop_x=payload.crop_x,
                crop_y=payload.crop_y,
                bg_mode=new_bg_mode,
                bg_color=new_bg_color,
                bg_blur=new_bg_blur,
                split_ratio=payload.split_ratio,
                face_x=payload.face_x,
                face_y=payload.face_y,
                face_zoom=payload.face_zoom,
                game_x=payload.game_x,
                game_y=payload.game_y,
                game_zoom=payload.game_zoom,
                cancel_event=cancel_ev,
            )

            temp_render.replace(final_output)
            if existing_file.exists() and existing_file.resolve() != final_output.resolve():
                existing_file.unlink(missing_ok=True)

            target["start_seconds"] = round(clamped_start, 2)
            target["end_seconds"] = round(clamped_end, 2)
            target["layout_mode"] = payload.layout_mode
            target["crop_zoom"] = round(payload.crop_zoom, 3)
            target["crop_x"] = round(payload.crop_x, 3)
            target["crop_y"] = round(payload.crop_y, 3)
            target["bg_mode"] = new_bg_mode
            target["bg_color"] = new_bg_color
            target["bg_blur"] = round(new_bg_blur, 1)
            target["split_ratio"] = round(payload.split_ratio, 3)
            target["face_x"] = round(payload.face_x, 3)
            target["face_y"] = round(payload.face_y, 3)
            target["face_zoom"] = round(payload.face_zoom, 3)
            target["game_x"] = round(payload.game_x, 3)
            target["game_y"] = round(payload.game_y, 3)
            target["game_zoom"] = round(payload.game_zoom, 3)
            target["hook_enabled"] = new_hook_enabled
            target["hook_text"] = new_hook_text
            target["hook_style"] = new_hook_style
            target["hook_y"] = round(new_hook_y, 3)
            target["hook_scale"] = round(new_hook_scale, 3)
            target["caption_enabled"] = new_cap_enabled
            target["caption_preset"] = new_cap_preset
            target["caption_position_y"] = round(new_cap_y, 3)
            target["caption_scale"] = round(new_cap_scale, 3)
            target["file_path"] = str(final_output)
            target["word_count"] = len(words)
            target["encoder_used"] = encoder_used
            target["whisper_device_used"] = whisper_device
            target["render_dirty"] = False
            rerendered = True
        except JobCancelledError as exc:
            if temp_render and temp_render.exists():
                temp_render.unlink(missing_ok=True)
            raise HTTPException(status_code=499, detail="Clip re-render cancelled.") from exc
        finally:
            _EDIT_CANCEL_EVENTS.pop(edit_key, None)
            shutil.rmtree(edit_work_dir, ignore_errors=True)

    manifest_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    return {
        "clip": _enrich_clip_dict(target, video_slug),
        "rerendered": rerendered,
        "reused_workspace": reused_workspace,
        "instant_saved": instant_saved,
        "recent_jobs": _load_recent_jobs(),
    }


# ---------------------------------------------------------------------------
# Static Frontend SPA Serving (Production Build)
# ---------------------------------------------------------------------------
if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")


@app.get("/{full_path:path}")
def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="API endpoint not found.")
    index_file = FRONTEND_DIST / "index.html"
    if not index_file.exists():
        raise HTTPException(
            status_code=503,
            detail="Frontend build not found. Run `npm install && npm run build` inside `frontend/`.",
        )
    candidate = (FRONTEND_DIST / full_path).resolve()
    if full_path and str(candidate).startswith(str(FRONTEND_DIST.resolve())) and candidate.is_file():
        return FileResponse(candidate)
    return FileResponse(index_file)


if __name__ == "__main__":
    uvicorn.run("server:app", host="127.0.0.1", port=8501, reload=False)
