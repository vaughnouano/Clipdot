"""FastAPI backend server wrapping Clipdot's 6-stage pipeline and serving the React + shadcn/ui app."""

from __future__ import annotations

import asyncio
import json
import logging
import queue
import shutil
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path
from typing import Any
from urllib.parse import quote

import uvicorn
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from src.config import (
    BASE_DIR,
    CAPTION_PRESETS,
    COOKIES_FILE,
    DEFAULT_CAPTION_PRESET,
    DEFAULT_CLIP_COUNT,
    DEFAULT_GEMINI_MODEL,
    DEFAULT_MAX_DURATION,
    DEFAULT_MIN_DURATION,
    DEFAULT_WHISPER_MODEL,
    FFMPEG_INSTALL_HINT,
    GEMINI_MODELS,
    MAX_CLIP_COUNT,
    MIN_CLIP_COUNT,
    OUTPUT_DIR,
    TEMP_DIR,
    WHISPER_MODELS,
    HardwareCapabilities,
    detect_hardware,
    get_cookies_path,
    load_api_key,
    refresh_hardware_cache,
    save_api_key,
)
from src.downloader import (
    download_audio_only,
    download_source_video,
    fetch_metadata_and_transcript,
    format_mmss,
    slugify,
)
from src.renderer import cut_raw_clip, render_vertical_clip
from src.subtitles import generate_ass_file
from src.transcriber import transcribe_audio_fallback, transcribe_clip_words
from src.viral_finder import GeminiUsageMetadata, find_viral_clips

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("clipdot.server")

FRONTEND_DIST = BASE_DIR / "frontend" / "dist"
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


def _enrich_clip_dict(clip: dict[str, Any], folder_name: str) -> dict[str, Any]:
    file_path = Path(clip.get("file_path", ""))
    filename = file_path.name
    size_bytes = file_path.stat().st_size if file_path.exists() else 0
    return {
        **clip,
        "filename": filename,
        "video_slug": folder_name,
        "size_mb": round(size_bytes / (1024 * 1024), 2),
        "media_url": f"/api/media/{quote(folder_name)}/{quote(filename)}",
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
                jobs.append(
                    {
                        "video_slug": folder.name,
                        "output_folder": str(folder),
                        "video_title": data.get("video_title", folder.name),
                        "video_url": data.get("video_url", ""),
                        "created_at": int(manifest_path.stat().st_mtime),
                        "clips": clips,
                    }
                )
        except Exception:
            continue
    return jobs


def _count_temp_items() -> int:
    if not TEMP_DIR.exists():
        return 0
    return sum(1 for _ in TEMP_DIR.iterdir())


# ---------------------------------------------------------------------------
# Request Models
# ---------------------------------------------------------------------------
class ApiKeyPayload(BaseModel):
    api_key: str = ""


class StartJobRequest(BaseModel):
    url: str = Field(..., min_length=5)
    gemini_model: str = DEFAULT_GEMINI_MODEL
    clip_count: int = Field(default=DEFAULT_CLIP_COUNT, ge=MIN_CLIP_COUNT, le=MAX_CLIP_COUNT)
    min_duration: int = Field(default=DEFAULT_MIN_DURATION, ge=10, le=120)
    max_duration: int = Field(default=DEFAULT_MAX_DURATION, ge=15, le=180)
    whisper_model: str = DEFAULT_WHISPER_MODEL
    caption_preset: str = DEFAULT_CAPTION_PRESET
    auto_clean_temp: bool = True


# ---------------------------------------------------------------------------
# Job State & Pipeline Worker
# ---------------------------------------------------------------------------
@dataclass
class PipelineJob:
    job_id: str
    status: str = "running"  # "running" | "complete" | "error"
    stage: int = 0
    stage_label: str = "Initializing..."
    logs: list[str] = field(default_factory=list)
    events: queue.Queue[dict[str, Any]] = field(default_factory=queue.Queue)
    result: dict[str, Any] | None = None
    error: str | None = None

    def emit(self, event_type: str, payload: dict[str, Any]) -> None:
        self.events.put({"type": event_type, "data": payload})


_JOBS: dict[str, PipelineJob] = {}


def _run_pipeline_worker(job: PipelineJob, req: StartJobRequest, api_key: str) -> None:
    job_dir = TEMP_DIR / job.job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    cookies_path = get_cookies_path()
    rendered_clips: list[dict[str, Any]] = []

    def push_stage(stage_num: int, label: str, detail: str | None = None) -> None:
        job.stage = stage_num
        job.stage_label = label
        if detail:
            job.logs.append(detail)
        job.emit("stage", {"stage": stage_num, "label": label, "detail": detail})

    def push_log(message: str) -> None:
        job.logs.append(message)
        job.emit("log", {"message": message})

    try:
        # Stage 1: Metadata & Transcript Pull
        push_stage(1, "Fetching metadata, transcript & heatmap...", "Stage 1: Pulling YouTube metadata and captions...")
        meta = fetch_metadata_and_transcript(url=req.url, job_dir=job_dir, cookies_path=cookies_path)

        if not meta.transcript_text.strip():
            push_log("No YouTube captions found — downloading audio-only track for faster-whisper fallback...")
            audio_path = download_audio_only(
                url=meta.webpage_url,
                job_dir=job_dir,
                cookies_path=cookies_path,
            )
            segments, transcript_text, fb_device = transcribe_audio_fallback(
                audio_path=audio_path,
                model_size="base",
            )
            meta.transcript_segments = segments
            meta.transcript_text = transcript_text
            meta.transcript_source = f"whisper_fallback ({fb_device})"
            push_log(f"Fallback transcription complete ({len(segments)} blocks on {fb_device.upper()}).")
        else:
            push_log(
                f"Loaded {len(meta.transcript_segments)} transcript blocks ({meta.transcript_source}) "
                f"and {len(meta.heatmap_peaks)} heatmap peaks."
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

        # Stage 2: Viral Highlight Selection (Gemini)
        push_stage(
            2,
            f"Finding top {req.clip_count} viral moments with {req.gemini_model}...",
            f"Stage 2: Analyzing transcript with {req.gemini_model}...",
        )
        captured_usage: list[GeminiUsageMetadata] = []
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
            status_callback=push_log,
            usage_callback=captured_usage.append,
        )
        token_meta = captured_usage[-1] if captured_usage else None
        usage_after_gemini = _record_usage(
            req.gemini_model,
            clips_count=0,
            increment_request=True,
            token_usage=token_meta,
        )
        job.emit("usage", usage_after_gemini)
        if token_meta and token_meta.total_tokens > 0:
            push_log(
                f"Selected {len(clips)} viral clips ({token_meta.total_tokens:,} tokens on {token_meta.model})."
            )
        else:
            push_log(f"Selected {len(clips)} viral highlight clips.")

        # Stage 3: Download Source Video
        push_stage(3, "Downloading source video (up to 1080p MP4)...", "Stage 3: Downloading H.264/AAC source video...")
        source_video = download_source_video(
            url=meta.webpage_url,
            job_dir=job_dir,
            cookies_path=cookies_path,
            progress_callback=push_log,
        )
        push_log(f"Downloaded source video: {source_video.name}")

        output_folder = OUTPUT_DIR / meta.video_slug
        output_folder.mkdir(parents=True, exist_ok=True)

        total = len(clips)
        for idx, clip in enumerate(clips, start=1):
            clip_dir = job_dir / f"clip_{idx:02d}"
            clip_dir.mkdir(parents=True, exist_ok=True)

            push_stage(3, f"Cutting raw clip {idx}/{total}...", f"Cutting clip {idx}/{total}: {clip.clip_title}")
            raw_clip_path = cut_raw_clip(
                source_video=source_video,
                output_path=clip_dir / "raw_clip.mp4",
                start_seconds=clip.start_seconds,
                end_seconds=clip.end_seconds,
            )

            push_stage(4, f"Transcribing clip {idx}/{total} word timing ({req.whisper_model})...")
            words, whisper_device = transcribe_clip_words(
                clip_path=raw_clip_path,
                model_size=req.whisper_model,
            )

            push_stage(5, f"Generating styled .ass captions for clip {idx}/{total}...")
            ass_path: Path | None = None
            if words:
                ass_path = generate_ass_file(
                    words=words,
                    output_path=clip_dir / "captions.ass",
                    preset_name=req.caption_preset,
                )

            push_stage(6, f"Rendering 1080x1920 vertical MP4 ({idx}/{total})...")
            clip_filename = f"{idx:02d}_{slugify(clip.clip_title, max_len=40)}.mp4"
            final_output_path = output_folder / clip_filename
            rendered_path, encoder_used = render_vertical_clip(
                raw_clip_path=raw_clip_path,
                output_path=final_output_path,
                ass_path=ass_path,
            )

            raw_clip_meta = {
                "index": idx,
                "clip_title": clip.clip_title,
                "start_seconds": clip.start_seconds,
                "end_seconds": clip.end_seconds,
                "virality_score": clip.virality_score,
                "reason": clip.reason,
                "file_path": str(rendered_path),
                "word_count": len(words),
                "encoder_used": encoder_used,
                "whisper_device_used": whisper_device,
            }
            rendered_clips.append(raw_clip_meta)
            enriched = _enrich_clip_dict(raw_clip_meta, meta.video_slug)
            push_log(
                f"Clip {idx}/{total} ready: {clip.clip_title} "
                f"({len(words)} words, {encoder_used}, whisper:{whisper_device})"
            )
            job.emit("clip_done", {"clip": enriched})

        manifest = {
            "video_title": meta.title,
            "video_url": meta.webpage_url,
            "clips": rendered_clips,
        }
        (output_folder / "clips_metadata.json").write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )

        final_usage = _record_usage(req.gemini_model, clips_count=len(rendered_clips), increment_request=False)
        job_result = {
            "video_slug": meta.video_slug,
            "output_folder": str(output_folder),
            "video_title": meta.title,
            "video_url": meta.webpage_url,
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
            },
        )
    except Exception as exc:
        logger.exception("Pipeline job %s failed", job.job_id)
        job.status = "error"
        job.error = str(exc)
        job.emit("error", {"message": str(exc)})
    finally:
        if req.auto_clean_temp and job_dir.exists():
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
    return {
        "hardware": _serialize_hardware(hw),
        "config": {
            "gemini_models": list(GEMINI_MODELS),
            "default_gemini_model": DEFAULT_GEMINI_MODEL,
            "whisper_models": list(WHISPER_MODELS),
            "default_whisper_model": DEFAULT_WHISPER_MODEL,
            "caption_presets": [
                {
                    "name": p.name,
                    "description": p.description,
                    "primary_color_hex": p.primary_color_hex,
                    "highlight_color_hex": p.highlight_color_hex,
                    "uppercase": p.uppercase,
                    "active_word_highlight": p.active_word_highlight,
                }
                for p in CAPTION_PRESETS.values()
            ],
            "default_caption_preset": DEFAULT_CAPTION_PRESET,
            "min_clip_count": MIN_CLIP_COUNT,
            "max_clip_count": MAX_CLIP_COUNT,
            "default_clip_count": DEFAULT_CLIP_COUNT,
            "default_min_duration": DEFAULT_MIN_DURATION,
            "default_max_duration": DEFAULT_MAX_DURATION,
        },
        "api_key_configured": bool(api_key),
        "api_key_masked": _mask_api_key(api_key),
        "cookies_active": get_cookies_path() is not None,
        "temp_items_count": _count_temp_items(),
        "usage": _load_usage(),
        "recent_jobs": _load_recent_jobs(),
    }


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


@app.post("/api/jobs")
def api_start_job(req: StartJobRequest) -> dict[str, Any]:
    hw = detect_hardware()
    if not hw.ffmpeg_available:
        raise HTTPException(status_code=400, detail=FFMPEG_INSTALL_HINT)

    cleaned_url = req.url.strip()
    if not (cleaned_url.startswith("http://") or cleaned_url.startswith("https://")):
        raise HTTPException(status_code=400, detail="Please enter a valid YouTube URL starting with https://")

    api_key = load_api_key()
    if not api_key:
        raise HTTPException(
            status_code=400,
            detail="Gemini API key is missing. Add your free Google AI Studio key in the sidebar first.",
        )

    if req.min_duration >= req.max_duration:
        raise HTTPException(status_code=400, detail="Minimum duration must be less than maximum duration.")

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
                if job.status in ("complete", "error"):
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
