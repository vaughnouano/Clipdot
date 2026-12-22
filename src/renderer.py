"""Stage 3 (cut) & Stage 6 (9:16 crop + .ass burn + NVENC/libx264 encode) via native FFmpeg."""

from __future__ import annotations

import json
import logging
import subprocess
from dataclasses import dataclass
from pathlib import Path

from src.config import (
    FFMPEG_INSTALL_HINT,
    OUTPUT_HEIGHT,
    OUTPUT_WIDTH,
    detect_hardware,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class MediaProbeInfo:
    """Basic video stream geometry and duration probed via ffprobe."""

    width: int
    height: int
    duration: float
    codec_name: str | None = None


def _require_ffmpeg() -> str:
    hw = detect_hardware()
    if not hw.ffmpeg_available or not hw.ffmpeg_path:
        raise RuntimeError(FFMPEG_INSTALL_HINT)
    return hw.ffmpeg_path


def probe_video(video_path: Path) -> MediaProbeInfo:
    """Inspect video resolution, duration, and codec with ffprobe."""
    hw = detect_hardware()
    ffprobe = hw.ffprobe_path
    if not ffprobe:
        raise RuntimeError(FFMPEG_INSTALL_HINT)

    cmd = [
        ffprobe,
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,codec_name:format=duration",
        "-of",
        "json",
        str(video_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe failed on {video_path.name}: {proc.stderr.strip()}")

    data = json.loads(proc.stdout or "{}")
    streams = data.get("streams") or []
    vstream = streams[0] if streams else {}
    fmt = data.get("format") or {}
    return MediaProbeInfo(
        width=int(vstream.get("width") or 0),
        height=int(vstream.get("height") or 0),
        duration=float(fmt.get("duration") or 0.0),
        codec_name=vstream.get("codec_name"),
    )


def _run_ffmpeg(cmd: list[str], cwd: Path | None = None) -> None:
    """Run an FFmpeg subprocess and raise a clean RuntimeError with stderr on failure."""
    logger.debug("Running FFmpeg (cwd=%s): %s", cwd, " ".join(cmd))
    proc = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        tail = "\n".join((proc.stderr or "").strip().splitlines()[-12:])
        raise RuntimeError(f"FFmpeg failed (exit {proc.returncode}):\n{tail}")


def cut_raw_clip(
    source_video: Path,
    output_path: Path,
    start_seconds: float,
    end_seconds: float,
    use_nvenc: bool | None = None,
) -> Path:
    """
    Stage 3: Cut a frame-accurate raw clip `[start_seconds, end_seconds]` from source_video.

    Uses fast hybrid seeking so long videos seek instantaneously while keeping frame-exact
    timestamps starting at 0.00s for Stage 4 Whisper word alignment.
    """
    ffmpeg = _require_ffmpeg()
    if not source_video.exists():
        raise FileNotFoundError(f"Source video not found: {source_video}")

    duration = max(0.5, float(end_seconds) - float(start_seconds))
    output_path.parent.mkdir(parents=True, exist_ok=True)

    # Fast seek to 2s before target, then frame-accurate seek across the small delta
    fast_seek = max(0.0, float(start_seconds) - 2.0)
    accurate_delta = max(0.0, float(start_seconds) - fast_seek)

    hw = detect_hardware()
    try_nvenc = hw.nvenc_available if use_nvenc is None else use_nvenc

    def _build_cut_cmd(encoder: str) -> list[str]:
        cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{fast_seek:.3f}",
            "-i",
            str(source_video),
            "-ss",
            f"{accurate_delta:.3f}",
            "-t",
            f"{duration:.3f}",
        ]
        if encoder == "h264_nvenc":
            cmd.extend(["-c:v", "h264_nvenc", "-preset", "p1", "-cq", "20", "-pix_fmt", "yuv420p"])
        else:
            cmd.extend(["-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p"])

        cmd.extend(
            [
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-avoid_negative_ts",
                "make_zero",
                str(output_path),
            ]
        )
        return cmd

    if try_nvenc:
        try:
            _run_ffmpeg(_build_cut_cmd("h264_nvenc"))
            return output_path
        except RuntimeError as exc:
            logger.warning("NVENC raw clip cut failed (%s); falling back to libx264.", exc)

    _run_ffmpeg(_build_cut_cmd("libx264"))
    return output_path


def render_vertical_clip(
    raw_clip_path: Path,
    output_path: Path,
    ass_path: Path | None = None,
    use_nvenc: bool | None = None,
) -> tuple[Path, str]:
    """
    Stage 6: Single-pass 9:16 center-crop (1080x1920) + .ass subtitle burn + NVENC/libx264 encode.

    Uses the bulletproof Windows guardrail: runs FFmpeg with `cwd` set to the `.ass`
    clip temp folder and references the subtitle by relative filename (`ass=captions.ass`)
    to avoid drive-letter colon and backslash filter escaping errors.

    Returns (output_path, actual_encoder_used).
    """
    ffmpeg = _require_ffmpeg()
    if not raw_clip_path.exists():
        raise FileNotFoundError(f"Raw clip not found: {raw_clip_path}")

    output_path = output_path.resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    raw_clip_abs = raw_clip_path.resolve()

    # Center-crop any aspect ratio cleanly to 9:16 and scale to 1080x1920
    vf_parts: list[str] = [
        "crop='min(iw,ih*9/16)':'min(ih,iw*16/9)'",
        f"scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=lanczos",
        "setsar=1",
    ]

    work_dir: Path | None = None
    if ass_path and ass_path.exists() and ass_path.stat().st_size > 0:
        ass_abs = ass_path.resolve()
        work_dir = ass_abs.parent
        # Relative filename with cwd=work_dir avoids Windows `C:\...` colon escaping bugs
        vf_parts.append(f"ass={ass_abs.name}")

    vf_filter = ",".join(vf_parts)

    hw = detect_hardware()
    try_nvenc = hw.nvenc_available if use_nvenc is None else use_nvenc

    def _build_render_cmd(encoder: str) -> list[str]:
        cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(raw_clip_abs),
            "-vf",
            vf_filter,
        ]
        if encoder == "h264_nvenc":
            cmd.extend(
                [
                    "-c:v",
                    "h264_nvenc",
                    "-preset",
                    "p4",
                    "-rc",
                    "vbr",
                    "-cq",
                    "23",
                    "-b:v",
                    "0",
                    "-pix_fmt",
                    "yuv420p",
                ]
            )
        else:
            cmd.extend(
                [
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "21",
                    "-pix_fmt",
                    "yuv420p",
                ]
            )

        cmd.extend(
            [
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-ar",
                "48000",
                "-movflags",
                "+faststart",
                str(output_path),
            ]
        )
        return cmd

    if try_nvenc:
        try:
            _run_ffmpeg(_build_render_cmd("h264_nvenc"), cwd=work_dir)
            logger.info("Rendered 9:16 clip with h264_nvenc: %s", output_path.name)
            return output_path, "h264_nvenc"
        except RuntimeError as exc:
            logger.warning("NVENC render failed (%s); falling back to libx264.", exc)

    _run_ffmpeg(_build_render_cmd("libx264"), cwd=work_dir)
    logger.info("Rendered 9:16 clip with libx264: %s", output_path.name)
    return output_path, "libx264"
