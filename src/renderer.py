"""Stage 3 (cut) & Stage 6 (9:16 fill / split-screen / wide-blur / uncropped draft + .ass burn) via native FFmpeg."""

from __future__ import annotations

import json
import logging
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from src.config import (
    FFMPEG_INSTALL_HINT,
    OUTPUT_HEIGHT,
    OUTPUT_WIDTH,
    SUBPROCESS_FLAGS,
    JobCancelledError,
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
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
        creationflags=SUBPROCESS_FLAGS,
    )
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


def probe_audio_duration(audio_path: Path) -> float:
    """Inspect an audio file (MP3, WAV, M4A, AAC, OGG, FLAC, WebM) and return its duration in seconds."""
    hw = detect_hardware()
    ffprobe = hw.ffprobe_path
    if not ffprobe:
        raise RuntimeError(FFMPEG_INSTALL_HINT)
    cmd = [
        ffprobe,
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(audio_path),
    ]
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
        creationflags=SUBPROCESS_FLAGS,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe failed on audio {audio_path.name}: {proc.stderr.strip()}")
    try:
        return max(0.2, float(proc.stdout.strip() or "0"))
    except ValueError as exc:
        raise RuntimeError(f"Could not read duration of audio file {audio_path.name}") from exc


FULL_16_9_FIT_ZOOM = 0.3164  # (9/16) / (16/9) = 81/256 -> exact full 16:9 width fit on 9:16


def _build_wide_fg_crop(zoom: float, x_factor: float) -> str:
    """Build foreground crop+scale filter for Wide Blur with unrestricted zoom-out (0.15x..0.995x).

    - At zoom == 0.3164, a 16:9 video fills 1080x608 with ZERO side cropping.
    - Below 0.3164 (down to 0.15x), the full 16:9 frame zooms out further as a centered floating card.
    """
    z = max(0.15, min(0.995, float(zoom)))
    fg_w = f"min(iw,(ih*9/16)/{z:.4f})"
    if z < FULL_16_9_FIT_ZOOM:
        target_w = max(240, min(OUTPUT_WIDTH, int(round((OUTPUT_WIDTH * (z / FULL_16_9_FIT_ZOOM)) / 2.0)) * 2))
    else:
        target_w = OUTPUT_WIDTH
    return (
        f"crop='{fg_w}':ih:"
        f"'max(0,min(iw-out_w,(iw-out_w)*{x_factor:.4f}))':0,"
        f"scale={target_w}:-2:flags=lanczos"
    )


def _run_ffmpeg(
    cmd: list[str],
    cwd: Path | None = None,
    cancel_event: threading.Event | None = None,
) -> None:
    """Run an FFmpeg subprocess with instant cancellation support via Popen."""
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("Cancelled by user.")

    logger.debug("Running FFmpeg (cwd=%s): %s", cwd, " ".join(cmd))
    proc = subprocess.Popen(
        cmd,
        cwd=str(cwd) if cwd else None,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        creationflags=SUBPROCESS_FLAGS,
    )

    stderr_chunks: list[str] = []

    def _drain_stderr() -> None:
        if proc.stderr is None:
            return
        try:
            for line in proc.stderr:
                stderr_chunks.append(line)
        except Exception:
            pass

    reader = threading.Thread(target=_drain_stderr, daemon=True)
    reader.start()

    try:
        while proc.poll() is None:
            if cancel_event is not None and cancel_event.is_set():
                logger.info("Cancelling active FFmpeg process (PID %s)...", proc.pid)
                try:
                    proc.terminate()
                    proc.wait(timeout=2.0)
                except Exception:
                    try:
                        proc.kill()
                        proc.wait(timeout=2.0)
                    except Exception:
                        pass
                raise JobCancelledError("Cancelled by user.")
            time.sleep(0.1)
    finally:
        reader.join(timeout=1.5)
        if proc.stderr is not None:
            try:
                proc.stderr.close()
            except Exception:
                pass

    if proc.returncode != 0:
        stderr_text = "".join(stderr_chunks).strip()
        tail = "\n".join(stderr_text.splitlines()[-12:])
        raise RuntimeError(f"FFmpeg failed (exit {proc.returncode}):\n{tail}")


def cut_raw_clip(
    source_video: Path,
    output_path: Path,
    start_seconds: float,
    end_seconds: float,
    use_nvenc: bool | None = None,
    cancel_event: threading.Event | None = None,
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
                "-movflags",
                "+faststart",
                str(output_path),
            ]
        )
        return cmd

    if try_nvenc:
        try:
            _run_ffmpeg(_build_cut_cmd("h264_nvenc"), cancel_event=cancel_event)
            return output_path
        except JobCancelledError:
            output_path.unlink(missing_ok=True)
            raise
        except RuntimeError as exc:
            logger.warning("NVENC raw clip cut failed (%s); falling back to libx264.", exc)

    try:
        _run_ffmpeg(_build_cut_cmd("libx264"), cancel_event=cancel_event)
    except JobCancelledError:
        output_path.unlink(missing_ok=True)
        raise
    return output_path


def _pane_crop_expr(target_w: int, target_h: int, zoom: float, pan_x: float, pan_y: float) -> str:
    """Build a safe aspect-matched crop + lanczos scale filter chain for a vertical pane."""
    ar = target_w / max(1, target_h)
    inv_ar = target_h / max(1, target_w)
    z = max(1.0, min(4.5, float(zoom)))
    xf = 0.5 + 0.5 * max(-1.0, min(1.0, float(pan_x)))
    yf = 0.5 + 0.5 * max(-1.0, min(1.0, float(pan_y)))

    crop_w = f"min(iw,ih*{ar:.6f})/{z:.4f}"
    crop_h = f"min(ih,iw*{inv_ar:.6f})/{z:.4f}"
    return (
        f"crop='{crop_w}':'{crop_h}':"
        f"'max(0,min(iw-out_w,(iw-out_w)*{xf:.4f}))':"
        f"'max(0,min(ih-out_h,(ih-out_h)*{yf:.4f}))',"
        f"scale={target_w}:{target_h}:flags=lanczos,setsar=1"
    )


def _normalize_ffmpeg_hex(hex_color: str) -> str:
    """Convert `#RRGGBB` into FFmpeg `0xRRGGBB` color literal."""
    raw = (hex_color or "#000000").strip().lstrip("#")
    if len(raw) == 3:
        raw = "".join(ch * 2 for ch in raw)
    if len(raw) != 6 or any(ch not in "0123456789abcdefABCDEF" for ch in raw):
        raw = "000000"
    return f"0x{raw.upper()}"


def _build_bg_backdrop_chain(
    bg_mode: str = "blur",
    bg_color: str = "#000000",
    bg_blur: float = 20.0,
    for_inserted: bool = False,
) -> str:
    """
    Build the 1080x1920 vertical canvas background chain for zoomed-out / wide clips.

    - `bg_mode == "color"`: solid color canvas matching exact source PTS & frame count.
    - `bg_mode == "blur"`: blurred background video with adjustable blur strength (`0..40`).
    """
    if (bg_mode or "blur").strip().lower() == "color":
        ff_hex = _normalize_ffmpeg_hex(bg_color)
        return (
            f"scale=16:28:flags=fast_bilinear,"
            f"drawbox=x=0:y=0:w=iw:h=ih:color={ff_hex}@1.0:t=fill,"
            f"scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=neighbor,setsar=1"
        )

    blur_px = max(0.0, min(40.0, float(bg_blur)))
    if blur_px < 0.5:
        if for_inserted:
            return (
                f"scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:force_original_aspect_ratio=increase,"
                f"crop={OUTPUT_WIDTH}:{OUTPUT_HEIGHT},eq=brightness=-0.04,setsar=1"
            )
        return (
            f"crop='min(iw,ih*9/16)':'min(ih,iw*16/9)',"
            f"scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=bilinear,eq=brightness=-0.04,setsar=1"
        )

    sigma = max(0.5, min(16.0, blur_px * 0.28))
    if for_inserted:
        return (
            f"scale=180:320:force_original_aspect_ratio=increase,crop=180:320,"
            f"gblur=sigma={sigma:.2f},scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=bilinear,"
            f"eq=brightness=-0.06,setsar=1"
        )
    return (
        f"crop='min(iw,ih*9/16)':'min(ih,iw*16/9)',"
        f"scale=180:320:flags=fast_bilinear,"
        f"gblur=sigma={sigma:.2f},"
        f"scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=bilinear,"
        f"eq=brightness=-0.06,setsar=1"
    )


def render_vertical_clip(
    raw_clip_path: Path,
    output_path: Path,
    ass_path: Path | None = None,
    use_nvenc: bool | None = None,
    layout_mode: str = "fill",
    crop_zoom: float = 1.0,
    crop_x: float = 0.0,
    crop_y: float = 0.0,
    bg_mode: str = "blur",
    bg_color: str = "#000000",
    bg_blur: float = 20.0,
    split_ratio: float = 0.36,
    face_x: float = 0.78,
    face_y: float = -0.75,
    face_zoom: float = 2.4,
    game_x: float = 0.0,
    game_y: float = 0.0,
    game_zoom: float = 1.1,
    audio_tracks: list[AudioTrackSpec] | None = None,
    shape_overlay_path: Path | None = None,
    cancel_event: threading.Event | None = None,
) -> tuple[Path, str]:
    """
    Stage 6: Single-pass video composition + .ass subtitle burn + NVENC/libx264 encode.

    Supported `layout_mode` values:
    - `"fill"`: Standard 9:16 crop (1.0x) or tighter zoom (>1.0x) with X/Y pan.
    - `"wide"`: Less-cropped widescreen framing (<1.0x) over a blurred 9:16 backdrop.
    - `"split"`: Stacked 2-layer Streamer Facecam (top) + Gameplay (bottom) 9:16 layout.
    - `"uncropped"`: Instant stream-copy keeping original 16:9 ratio as an editable draft.

    Uses the bulletproof Windows guardrail: runs FFmpeg with `cwd` set to the `.ass`
    clip temp folder and references the subtitle by relative filename (`ass=captions.ass`).
    """
    ffmpeg = _require_ffmpeg()
    if not raw_clip_path.exists():
        raise FileNotFoundError(f"Raw clip not found: {raw_clip_path}")

    output_path = output_path.resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    raw_clip_abs = raw_clip_path.resolve()

    mode = (layout_mode or "fill").strip().lower()

    # Fast uncropped draft mode: instant remux without vertical re-encoding
    if mode == "uncropped":
        copy_cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(raw_clip_abs),
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            str(output_path),
        ]
        try:
            _run_ffmpeg(copy_cmd, cancel_event=cancel_event)
        except JobCancelledError:
            output_path.unlink(missing_ok=True)
            raise
        logger.info("Saved uncropped 16:9 draft clip: %s", output_path.name)
        return output_path, "copy (draft)"

    work_dir: Path | None = None
    ass_filter: str | None = None
    if ass_path and ass_path.exists() and ass_path.stat().st_size > 0:
        ass_abs = ass_path.resolve()
        work_dir = ass_abs.parent
        ass_filter = f"ass={ass_abs.name}"

    has_shape_overlay = bool(shape_overlay_path and shape_overlay_path.exists())
    vf_filter: str | None = None
    filter_complex: str | None = None
    base_v_label = "basev" if has_shape_overlay else "outv"
    inline_ass = None if has_shape_overlay else ass_filter

    if mode == "split":
        ratio = max(0.24, min(0.56, float(split_ratio)))
        top_h = max(320, int(round((OUTPUT_HEIGHT * ratio) / 2.0)) * 2)
        bot_h = OUTPUT_HEIGHT - top_h
        top_chain = _pane_crop_expr(OUTPUT_WIDTH, top_h, face_zoom, face_x, face_y)
        bot_chain = _pane_crop_expr(OUTPUT_WIDTH, bot_h, game_zoom, game_x, game_y)
        post_chain = f",{inline_ass}" if inline_ass else ""
        filter_complex = (
            f"[0:v]split=2[facesrc][gamesrc];"
            f"[facesrc]{top_chain}[top];"
            f"[gamesrc]{bot_chain}[bot];"
            f"[top][bot]vstack=inputs=2,setsar=1{post_chain}[{base_v_label}]"
        )
    else:
        zoom = max(0.15, min(2.2, float(crop_zoom)))
        if mode == "wide" and zoom >= 0.995:
            zoom = 0.58
        pan_x = max(-1.0, min(1.0, float(crop_x)))
        pan_y = max(-1.0, min(1.0, float(crop_y)))
        x_factor = 0.5 + 0.5 * pan_x
        y_factor = 0.5 + 0.5 * pan_y

        use_blur_backdrop = mode == "wide" or zoom < 0.995
        if not use_blur_backdrop:
            crop_w = f"min(iw,ih*9/16)/{zoom:.4f}"
            crop_h = f"min(ih,iw*16/9)/{zoom:.4f}"
            crop_expr = (
                f"crop='{crop_w}':'{crop_h}':"
                f"'max(0,min(iw-out_w,(iw-out_w)*{x_factor:.4f}))':"
                f"'max(0,min(ih-out_h,(ih-out_h)*{y_factor:.4f}))'"
            )
            vf_parts: list[str] = [
                crop_expr,
                f"scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=lanczos",
                "setsar=1",
            ]
            if inline_ass:
                vf_parts.append(inline_ass)
            vf_filter = ",".join(vf_parts)
        else:
            fg_crop = _build_wide_fg_crop(zoom, x_factor)
            bg_chain = _build_bg_backdrop_chain(bg_mode, bg_color, bg_blur, for_inserted=False)
            overlay_y = f"max(0,min(H-h,(H-h)*{y_factor:.4f}))"
            post_chain = f",setsar=1,{inline_ass}" if inline_ass else ",setsar=1"
            filter_complex = (
                f"[0:v]split=2[bgsrc][fgsrc];"
                f"[bgsrc]{bg_chain}[bg];"
                f"[fgsrc]{fg_crop}[fg];"
                f"[bg][fg]overlay=(W-w)/2:'{overlay_y}'{post_chain}[{base_v_label}]"
            )

    extra_input_args: list[str] = []
    next_input_idx = 1

    if has_shape_overlay and shape_overlay_path is not None:
        shape_idx = next_input_idx
        extra_input_args.extend(["-i", str(shape_overlay_path.resolve())])
        next_input_idx += 1
        fc_shape: list[str] = []
        if filter_complex:
            fc_shape.append(filter_complex)
        elif vf_filter:
            fc_shape.append(f"[0:v]{vf_filter}[{base_v_label}]")
            vf_filter = None
        else:
            fc_shape.append(f"[0:v]null[{base_v_label}]")
        fc_shape.append(f"[{shape_idx}:v]scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=bilinear[shov]")
        if ass_filter:
            fc_shape.append(
                f"[{base_v_label}][shov]overlay=0:0:shortest=1:format=auto,format=yuv420p,{ass_filter}[outv]"
            )
        else:
            fc_shape.append(
                f"[{base_v_label}][shov]overlay=0:0:shortest=1:format=auto,format=yuv420p[outv]"
            )
        filter_complex = ";".join(fc_shape)

    active_music = [t for t in (audio_tracks or []) if not t.muted and t.path.exists()]
    audio_map_label = "0:a?"
    if active_music:
        fc_parts: list[str] = []
        if filter_complex:
            fc_parts.append(filter_complex)
        elif vf_filter:
            fc_parts.append(f"[0:v]{vf_filter}[outv]")
            vf_filter = None
        else:
            fc_parts.append("[0:v]null[outv]")

        raw_dur = max(0.5, probe_video(raw_clip_abs).duration or 30.0)
        if has_audio_stream(raw_clip_abs):
            fc_parts.append(
                "[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS[basea]"
            )
        else:
            fc_parts.append(
                f"anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:{raw_dur:.3f},asetpts=PTS-STARTPTS[basea]"
            )

        mix_inputs, mix_filters, next_audio_lbl = _build_audio_mix_graph(
            base_audio_label="basea",
            audio_tracks=active_music,
            start_input_index=next_input_idx,
            total_video_duration=raw_dur,
        )
        extra_input_args.extend(mix_inputs)
        fc_parts.extend(mix_filters)
        filter_complex = ";".join(fc_parts)
        audio_map_label = f"[{next_audio_lbl}]"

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
        ]
        cmd.extend(extra_input_args)
        if filter_complex:
            cmd.extend(["-filter_complex", filter_complex, "-map", "[outv]", "-map", audio_map_label])
        elif vf_filter:
            cmd.extend(["-vf", vf_filter])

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
                    "superfast",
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
            _run_ffmpeg(_build_render_cmd("h264_nvenc"), cwd=work_dir, cancel_event=cancel_event)
            logger.info("Rendered %s clip with h264_nvenc: %s", mode, output_path.name)
            return output_path, "h264_nvenc"
        except JobCancelledError:
            output_path.unlink(missing_ok=True)
            raise
        except RuntimeError as exc:
            logger.warning("NVENC render failed (%s); falling back to libx264.", exc)

    try:
        _run_ffmpeg(_build_render_cmd("libx264"), cwd=work_dir, cancel_event=cancel_event)
    except JobCancelledError:
        output_path.unlink(missing_ok=True)
        raise
    logger.info("Rendered %s clip with libx264: %s", mode, output_path.name)
    return output_path, "libx264"


def extract_preview_frame(
    video_path: Path,
    timestamp_seconds: float,
    output_jpg: Path,
    scale_width: int | None = None,
) -> Path:
    """Extract a single JPEG preview frame at `timestamp_seconds` for interactive crop & thumbnail picking."""
    ffmpeg = _require_ffmpeg()
    if not video_path.exists():
        raise FileNotFoundError(f"Video not found for frame extraction: {video_path}")

    output_jpg.parent.mkdir(parents=True, exist_ok=True)
    ts = max(0.0, float(timestamp_seconds))
    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{ts:.3f}",
        "-i",
        str(video_path),
    ]
    if scale_width and scale_width > 0:
        cmd.extend(["-vf", f"scale={int(scale_width)}:-2"])
    cmd.extend(
        [
            "-frames:v",
            "1",
            "-q:v",
            "4" if not scale_width else "6",
            str(output_jpg),
        ]
    )
    _run_ffmpeg(cmd)
    return output_jpg


def render_clip_thumbnail(
    source_video: Path,
    timestamp_seconds: float,
    output_jpg: Path,
    ass_path: Path | None = None,
    layout_mode: str = "fill",
    crop_zoom: float = 1.0,
    crop_x: float = 0.0,
    crop_y: float = 0.0,
    bg_mode: str = "blur",
    bg_color: str = "#000000",
    bg_blur: float = 20.0,
    split_ratio: float = 0.36,
    face_x: float = 0.78,
    face_y: float = -0.75,
    face_zoom: float = 2.4,
    game_x: float = 0.0,
    game_y: float = 0.0,
    game_zoom: float = 1.1,
    enhance_vibrancy: bool = True,
) -> Path:
    """
    Generate a crisp single-frame 1080x1920 (or native 16:9 for uncropped) JPEG thumbnail
    at `timestamp_seconds` matching the clip's exact framing + optional styled headline overlay.
    """
    ffmpeg = _require_ffmpeg()
    if not source_video.exists():
        raise FileNotFoundError(f"Source video not found for thumbnail generation: {source_video}")

    output_jpg = output_jpg.resolve()
    output_jpg.parent.mkdir(parents=True, exist_ok=True)
    source_abs = source_video.resolve()
    ts = max(0.0, float(timestamp_seconds))
    mode = (layout_mode or "fill").strip().lower()

    work_dir: Path | None = None
    ass_filter: str | None = None
    if ass_path and ass_path.exists() and ass_path.stat().st_size > 0:
        ass_abs = ass_path.resolve()
        work_dir = ass_abs.parent
        ass_filter = f"ass={ass_abs.name}"

    pop_filter = "eq=contrast=1.08:saturation=1.18:brightness=0.02" if enhance_vibrancy else None
    tail_parts = [p for p in (pop_filter, ass_filter) if p]
    tail_chain = ("," + ",".join(tail_parts)) if tail_parts else ""

    vf_filter: str | None = None
    filter_complex: str | None = None

    if mode == "uncropped":
        vf_parts = [p for p in (pop_filter, ass_filter) if p]
        vf_filter = ",".join(vf_parts) if vf_parts else None
    elif mode == "split":
        ratio = max(0.24, min(0.56, float(split_ratio)))
        top_h = max(320, int(round((OUTPUT_HEIGHT * ratio) / 2.0)) * 2)
        bot_h = OUTPUT_HEIGHT - top_h
        top_chain = _pane_crop_expr(OUTPUT_WIDTH, top_h, face_zoom, face_x, face_y)
        bot_chain = _pane_crop_expr(OUTPUT_WIDTH, bot_h, game_zoom, game_x, game_y)
        filter_complex = (
            f"[0:v]split=2[facesrc][gamesrc];"
            f"[facesrc]{top_chain}[top];"
            f"[gamesrc]{bot_chain}[bot];"
            f"[top][bot]vstack=inputs=2,setsar=1{tail_chain}[outv]"
        )
    else:
        zoom = max(0.15, min(2.2, float(crop_zoom)))
        if mode == "wide" and zoom >= 0.995:
            zoom = 0.58
        pan_x = max(-1.0, min(1.0, float(crop_x)))
        pan_y = max(-1.0, min(1.0, float(crop_y)))
        x_factor = 0.5 + 0.5 * pan_x
        y_factor = 0.5 + 0.5 * pan_y
        use_blur_backdrop = mode == "wide" or zoom < 0.995

        if not use_blur_backdrop:
            crop_w = f"min(iw,ih*9/16)/{zoom:.4f}"
            crop_h = f"min(ih,iw*16/9)/{zoom:.4f}"
            crop_expr = (
                f"crop='{crop_w}':'{crop_h}':"
                f"'max(0,min(iw-out_w,(iw-out_w)*{x_factor:.4f}))':"
                f"'max(0,min(ih-out_h,(ih-out_h)*{y_factor:.4f}))'"
            )
            vf_parts = [crop_expr, f"scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=lanczos", "setsar=1"]
            if pop_filter:
                vf_parts.append(pop_filter)
            if ass_filter:
                vf_parts.append(ass_filter)
            vf_filter = ",".join(vf_parts)
        else:
            fg_crop = _build_wide_fg_crop(zoom, x_factor)
            bg_chain = _build_bg_backdrop_chain(bg_mode, bg_color, bg_blur, for_inserted=False)
            overlay_y = f"max(0,min(H-h,(H-h)*{y_factor:.4f}))"
            filter_complex = (
                f"[0:v]split=2[bgsrc][fgsrc];"
                f"[bgsrc]{bg_chain}[bg];"
                f"[fgsrc]{fg_crop}[fg];"
                f"[bg][fg]overlay=(W-w)/2:'{overlay_y}',setsar=1{tail_chain}[outv]"
            )

    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{ts:.3f}",
        "-i",
        str(source_abs),
    ]
    if filter_complex:
        cmd.extend(["-filter_complex", filter_complex, "-map", "[outv]"])
    elif vf_filter:
        cmd.extend(["-vf", vf_filter])
    cmd.extend(["-frames:v", "1", "-q:v", "2", str(output_jpg)])

    _run_ffmpeg(cmd, cwd=work_dir)
    logger.info("Generated %s thumbnail: %s (t=%.2fs)", mode, output_jpg.name, ts)
    return output_jpg


def has_audio_stream(video_path: Path) -> bool:
    """Return True if `video_path` contains at least one audio stream."""
    hw = detect_hardware()
    ffprobe = hw.ffprobe_path
    if not ffprobe or not video_path.exists():
        return False
    proc = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=codec_type",
            "-of",
            "csv=p=0",
            str(video_path),
        ],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
        creationflags=SUBPROCESS_FLAGS,
    )
    return proc.returncode == 0 and bool(proc.stdout.strip())


VALID_XFADE_TRANSITIONS: frozenset[str] = frozenset(
    {"fade", "fadeblack", "fadewhite", "slideleft", "slideright", "wipeleft", "smoothleft"}
)


@dataclass(frozen=True)
class TimelineSegmentSpec:
    """A single ordered segment inside a multi-clip timeline (Before / Split Main / After)."""

    path: Path
    kind: str  # "main" | "inserted"
    trim_start: float = 0.0
    trim_end: float | None = None
    fit_mode: str = "cover"  # "cover" | "contain" (for inserted clips)
    muted: bool = False
    volume: float = 1.0
    crop_zoom: float = 1.0
    crop_x: float = 0.0
    crop_y: float = 0.0
    transition_type: str = "none"  # transition leaving this segment into the next segment
    transition_duration: float = 0.4
    gap_before: float = 0.0  # empty black screen dead air (seconds) before this clip


@dataclass(frozen=True)
class AudioTrackSpec:
    """An external music/audio overlay mixed cleanly under the clip during Export MP4."""

    path: Path
    start_seconds: float = 0.0
    end_seconds: float | None = None
    trim_start: float = 0.0
    volume: float = 0.28
    fade_in: float = 0.4
    fade_out: float = 0.6
    muted: bool = False


def _build_audio_mix_graph(
    base_audio_label: str,
    audio_tracks: list[AudioTrackSpec],
    start_input_index: int,
    total_video_duration: float,
) -> tuple[list[str], list[str], str]:
    """Build FFmpeg input args + amix filter fragments for external music tracks."""
    input_args: list[str] = []
    filters: list[str] = []
    mix_labels: list[str] = [f"[{base_audio_label}]"]
    inp_idx = start_input_index

    for k, track in enumerate(audio_tracks):
        if track.muted or not track.path.exists():
            continue
        start_s = max(0.0, float(track.start_seconds))
        end_s = (
            max(start_s + 0.1, float(track.end_seconds))
            if track.end_seconds is not None
            else max(start_s + 0.5, total_video_duration)
        )
        span_len = max(0.1, min(end_s - start_s, max(0.5, total_video_duration - start_s + 0.5)))
        t_off = max(0.0, float(track.trim_start))
        vol = max(0.0, min(2.0, float(track.volume)))
        f_in = max(0.0, min(3.0, float(track.fade_in)))
        f_out = max(0.0, min(3.0, float(track.fade_out)))

        if t_off > 0.02:
            input_args.extend(["-ss", f"{t_off:.3f}"])
        input_args.extend(["-t", f"{span_len:.3f}", "-i", str(track.path.resolve())])

        chain = [
            f"[{inp_idx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
            f"atrim=0:{span_len:.3f}",
            "asetpts=PTS-STARTPTS",
            f"volume={vol:.3f}",
        ]
        if f_in > 0.02:
            d_in = min(f_in, span_len * 0.45)
            chain.append(f"afade=t=in:st=0:d={d_in:.3f}")
        if f_out > 0.02:
            d_out = min(f_out, span_len * 0.45)
            st_out = max(0.0, span_len - d_out)
            chain.append(f"afade=t=out:st={st_out:.3f}:d={d_out:.3f}")
        start_ms = int(round(start_s * 1000))
        if start_ms > 0:
            chain.append(f"adelay={start_ms}|{start_ms}")

        lbl = f"mx{k}"
        filters.append(",".join(chain) + f"[{lbl}]")
        mix_labels.append(f"[{lbl}]")
        inp_idx += 1

    if len(mix_labels) == 1:
        return input_args, filters, base_audio_label

    filters.append(
        f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:duration=first:dropout_transition=0:normalize=0[mixeda]"
    )
    return input_args, filters, "mixeda"


def render_stitched_clip(
    segments: list[TimelineSegmentSpec],
    output_path: Path,
    ass_path: Path | None = None,
    use_nvenc: bool | None = None,
    layout_mode: str = "fill",
    crop_zoom: float = 1.0,
    crop_x: float = 0.0,
    crop_y: float = 0.0,
    bg_mode: str = "blur",
    bg_color: str = "#000000",
    bg_blur: float = 20.0,
    split_ratio: float = 0.36,
    face_x: float = 0.78,
    face_y: float = -0.75,
    face_zoom: float = 2.4,
    game_x: float = 0.0,
    game_y: float = 0.0,
    game_zoom: float = 1.1,
    audio_tracks: list[AudioTrackSpec] | None = None,
    shape_overlay_path: Path | None = None,
    cancel_event: threading.Event | None = None,
) -> tuple[Path, str]:
    """
    Concatenate multiple timeline segments (Before clips + Main clip + After clips) into
    a single normalized 1080x1920 30fps H.264/AAC MP4 with offset-aligned .ass captions/hook.
    """
    if not segments:
        raise ValueError("Cannot render empty timeline segments.")

    ffmpeg = _require_ffmpeg()
    output_path = output_path.resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)

    work_dir: Path | None = None
    ass_filter: str | None = None
    if ass_path and ass_path.exists() and ass_path.stat().st_size > 0:
        ass_abs = ass_path.resolve()
        work_dir = ass_abs.parent
        ass_filter = f"ass={ass_abs.name}"

    input_args: list[str] = []
    filter_parts: list[str] = []
    stream_items: list[tuple[str, str, float, str, float]] = []
    mode = (layout_mode or "fill").strip().lower()
    file_inp_idx = 0

    for idx, seg in enumerate(segments):
        gap_s = max(0.0, float(seg.gap_before or 0.0))
        if gap_s > 0.04:
            gv = f"gv{idx}"
            ga = f"ga{idx}"
            filter_parts.append(
                f"color=c=black:s={OUTPUT_WIDTH}x{OUTPUT_HEIGHT}:r=30:d={gap_s:.3f},"
                f"format=yuv420p,setsar=1,settb=1/30,setpts=PTS-STARTPTS[{gv}]"
            )
            filter_parts.append(
                f"anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:{gap_s:.3f},asetpts=PTS-STARTPTS[{ga}]"
            )
            stream_items.append((gv, ga, gap_s, "none", 0.0))

        seg_abs = seg.path.resolve()
        if not seg_abs.exists():
            raise FileNotFoundError(f"Timeline segment video not found: {seg_abs}")

        probe = probe_video(seg_abs)
        raw_dur = max(0.2, probe.duration or 5.0)
        t_start = max(0.0, min(raw_dur - 0.1, float(seg.trim_start)))
        t_end = raw_dur if seg.trim_end is None else max(t_start + 0.1, min(raw_dur, float(seg.trim_end)))
        seg_dur = max(0.1, t_end - t_start)

        if t_start > 0.02:
            input_args.extend(["-ss", f"{t_start:.3f}"])
        if seg.trim_end is not None or t_start > 0.02:
            input_args.extend(["-t", f"{seg_dur:.3f}"])
        input_args.extend(["-i", str(seg_abs)])
        inp_i = file_inp_idx
        file_inp_idx += 1

        v_out = f"v{idx}"
        a_out = f"a{idx}"

        if seg.kind == "main":
            if mode == "split":
                ratio = max(0.24, min(0.56, float(split_ratio)))
                top_h = max(320, int(round((OUTPUT_HEIGHT * ratio) / 2.0)) * 2)
                bot_h = OUTPUT_HEIGHT - top_h
                top_chain = _pane_crop_expr(OUTPUT_WIDTH, top_h, face_zoom, face_x, face_y)
                bot_chain = _pane_crop_expr(OUTPUT_WIDTH, bot_h, game_zoom, game_x, game_y)
                filter_parts.append(
                    f"[{inp_i}:v]split=2[mface{idx}][mgame{idx}];"
                    f"[mface{idx}]{top_chain}[mtop{idx}];"
                    f"[mgame{idx}]{bot_chain}[mbot{idx}];"
                    f"[mtop{idx}][mbot{idx}]vstack=inputs=2,fps=30,format=yuv420p,setsar=1,settb=1/30,setpts=PTS-STARTPTS[{v_out}]"
                )
            elif mode == "wide" or mode == "uncropped" or float(crop_zoom) < 0.995:
                zoom = max(0.15, min(2.2, float(crop_zoom)))
                if (mode in ("wide", "uncropped")) and zoom >= 0.995:
                    zoom = 0.58
                pan_x = max(-1.0, min(1.0, float(crop_x)))
                pan_y = max(-1.0, min(1.0, float(crop_y)))
                x_factor = 0.5 + 0.5 * pan_x
                y_factor = 0.5 + 0.5 * pan_y
                fg_crop = _build_wide_fg_crop(zoom, x_factor)
                bg_chain = _build_bg_backdrop_chain(bg_mode, bg_color, bg_blur, for_inserted=False)
                overlay_y = f"max(0,min(H-h,(H-h)*{y_factor:.4f}))"
                filter_parts.append(
                    f"[{inp_i}:v]split=2[mbg{idx}][mfg{idx}];"
                    f"[mbg{idx}]{bg_chain}[mbgo{idx}];"
                    f"[mfg{idx}]{fg_crop}[mfgo{idx}];"
                    f"[mbgo{idx}][mfgo{idx}]overlay=(W-w)/2:'{overlay_y}',fps=30,format=yuv420p,setsar=1,settb=1/30,setpts=PTS-STARTPTS[{v_out}]"
                )
            else:
                zoom = max(1.0, min(2.2, float(crop_zoom)))
                x_factor = 0.5 + 0.5 * max(-1.0, min(1.0, float(crop_x)))
                y_factor = 0.5 + 0.5 * max(-1.0, min(1.0, float(crop_y)))
                crop_w = f"min(iw,ih*9/16)/{zoom:.4f}"
                crop_h = f"min(ih,iw*16/9)/{zoom:.4f}"
                filter_parts.append(
                    f"[{inp_i}:v]crop='{crop_w}':'{crop_h}':"
                    f"'max(0,min(iw-out_w,(iw-out_w)*{x_factor:.4f}))':"
                    f"'max(0,min(ih-out_h,(ih-out_h)*{y_factor:.4f}))',"
                    f"scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=lanczos,"
                    f"fps=30,format=yuv420p,setsar=1,settb=1/30,setpts=PTS-STARTPTS[{v_out}]"
                )
        else:
            # Inserted / Full Video clip with per-segment zoom (0.15x-2.20x) & X/Y pan
            ins_zoom = max(0.15, min(2.2, float(seg.crop_zoom)))
            ins_x = 0.5 + 0.5 * max(-1.0, min(1.0, float(seg.crop_x)))
            ins_y = 0.5 + 0.5 * max(-1.0, min(1.0, float(seg.crop_y)))
            use_ins_blur = (seg.fit_mode or "cover").lower() == "contain" or ins_zoom < 0.995
            if use_ins_blur:
                eff_z = FULL_16_9_FIT_ZOOM if ins_zoom >= 0.995 else ins_zoom
                fg_crop = _build_wide_fg_crop(eff_z, ins_x)
                ins_bg_chain = _build_bg_backdrop_chain(bg_mode, bg_color, bg_blur, for_inserted=True)
                overlay_y = f"max(0,min(H-h,(H-h)*{ins_y:.4f}))"
                filter_parts.append(
                    f"[{inp_i}:v]split=2[ibg{idx}][ifg{idx}];"
                    f"[ibg{idx}]{ins_bg_chain}[ibgo{idx}];"
                    f"[ifg{idx}]{fg_crop}[ifgo{idx}];"
                    f"[ibgo{idx}][ifgo{idx}]overlay=(W-w)/2:'{overlay_y}',fps=30,format=yuv420p,setsar=1,settb=1/30,setpts=PTS-STARTPTS[{v_out}]"
                )
            else:
                crop_w = f"min(iw,ih*9/16)/{ins_zoom:.4f}"
                crop_h = f"min(ih,iw*16/9)/{ins_zoom:.4f}"
                filter_parts.append(
                    f"[{inp_i}:v]crop='{crop_w}':'{crop_h}':"
                    f"'max(0,min(iw-out_w,(iw-out_w)*{ins_x:.4f}))':"
                    f"'max(0,min(ih-out_h,(ih-out_h)*{ins_y:.4f}))',"
                    f"scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=lanczos,"
                    f"fps=30,format=yuv420p,setsar=1,settb=1/30,setpts=PTS-STARTPTS[{v_out}]"
                )

        seg_vol = max(0.0, min(2.0, float(seg.volume)))
        if not seg.muted and seg_vol > 0.005 and has_audio_stream(seg_abs):
            vol_filter = f",volume={seg_vol:.3f}" if abs(seg_vol - 1.0) > 0.01 else ""
            filter_parts.append(
                f"[{inp_i}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
                f"atrim=0:{seg_dur:.3f},asetpts=PTS-STARTPTS{vol_filter}[{a_out}]"
            )
        else:
            filter_parts.append(
                f"anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:{seg_dur:.3f},asetpts=PTS-STARTPTS[{a_out}]"
            )

        next_has_gap = idx + 1 < len(segments) and float(segments[idx + 1].gap_before or 0.0) > 0.04
        out_t_type = "none" if next_has_gap else (seg.transition_type or "none").strip().lower()
        out_t_dur = max(0.1, min(1.5, float(seg.transition_duration or 0.4)))
        stream_items.append((v_out, a_out, seg_dur, out_t_type, out_t_dur))

    n_items = len(stream_items)
    n_segs = len(segments)
    has_any_transition = n_items > 1 and any(
        item[3] in VALID_XFADE_TRANSITIONS for item in stream_items[:-1]
    )

    if n_items == 1:
        final_v = stream_items[0][0]
        final_a = stream_items[0][1]
        total_out_dur = stream_items[0][2]
    elif not has_any_transition:
        concat_refs = "".join(f"[{v}][{a}]" for v, a, _d, _tt, _td in stream_items)
        filter_parts.append(f"{concat_refs}concat=n={n_items}:v=1:a=1[catv][cata]")
        final_v = "catv"
        final_a = "cata"
        total_out_dur = sum(item[2] for item in stream_items)
    else:
        cur_v = stream_items[0][0]
        cur_a = stream_items[0][1]
        acc_dur = stream_items[0][2]
        for i in range(n_items - 1):
            next_v, next_a, next_dur, _nt, _nd = stream_items[i + 1]
            t_type = stream_items[i][3]
            t_dur = stream_items[i][4]
            out_v_step = f"xv{i + 1}"
            out_a_step = f"xa{i + 1}"

            if t_type in VALID_XFADE_TRANSITIONS and acc_dur > 0.25 and next_dur > 0.25:
                d = min(t_dur, acc_dur * 0.45, next_dur * 0.45)
                offset = max(0.0, acc_dur - d)
                filter_parts.append(
                    f"[{cur_v}][{next_v}]xfade=transition={t_type}:duration={d:.3f}:offset={offset:.3f},"
                    f"fps=30,format=yuv420p,setsar=1,settb=1/30[{out_v_step}]"
                )
                filter_parts.append(
                    f"[{cur_a}][{next_a}]acrossfade=d={d:.3f}:c1=tri:c2=tri[{out_a_step}]"
                )
                acc_dur = max(0.1, acc_dur + next_dur - d)
            else:
                filter_parts.append(
                    f"[{cur_v}][{cur_a}][{next_v}][{next_a}]concat=n=2:v=1:a=1[{out_v_step}raw][{out_a_step}]"
                )
                filter_parts.append(
                    f"[{out_v_step}raw]fps=30,format=yuv420p,setsar=1,settb=1/30[{out_v_step}]"
                )
                acc_dur += next_dur

            cur_v = out_v_step
            cur_a = out_a_step
        final_v = cur_v
        final_a = cur_a
        total_out_dur = acc_dur

    next_inp_idx = file_inp_idx
    if shape_overlay_path is not None and shape_overlay_path.exists():
        shape_inp_idx = next_inp_idx
        input_args.extend(["-i", str(shape_overlay_path.resolve())])
        next_inp_idx += 1
        filter_parts.append(f"[{shape_inp_idx}:v]scale={OUTPUT_WIDTH}:{OUTPUT_HEIGHT}:flags=bilinear[shov]")
        filter_parts.append(
            f"[{final_v}][shov]overlay=0:0:shortest=1:format=auto,format=yuv420p[vshaped]"
        )
        final_v = "vshaped"

    if ass_filter:
        filter_parts.append(f"[{final_v}]{ass_filter}[outv]")
        out_v_label = "[outv]"
    else:
        out_v_label = f"[{final_v}]"

    # Mix optional external music tracks under the stitched clip audio
    active_music = [t for t in (audio_tracks or []) if not t.muted and t.path.exists()]
    if active_music:
        mix_inputs, mix_filters, mixed_a_lbl = _build_audio_mix_graph(
            base_audio_label=final_a,
            audio_tracks=active_music,
            start_input_index=next_inp_idx,
            total_video_duration=total_out_dur,
        )
        input_args.extend(mix_inputs)
        filter_parts.extend(mix_filters)
        out_a_label = f"[{mixed_a_lbl}]"
    else:
        out_a_label = f"[{final_a}]"

    filter_complex = ";".join(filter_parts)
    use_script_file = len(filter_complex) >= 18000
    fc_script_path: Path | None = None
    if use_script_file:
        script_dir = work_dir or output_path.parent
        fc_script_path = script_dir / f".fc_{output_path.stem}_{int(time.time() * 1000)}.txt"
        fc_script_path.write_text(filter_complex, encoding="utf-8")

    hw = detect_hardware()
    try_nvenc = hw.nvenc_available if use_nvenc is None else use_nvenc

    def _build_cmd(encoder: str) -> list[str]:
        cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error"]
        cmd.extend(input_args)
        if fc_script_path is not None:
            cmd.extend(["-/filter_complex", str(fc_script_path)])
        else:
            cmd.extend(["-filter_complex", filter_complex])
        cmd.extend(["-map", out_v_label, "-map", out_a_label])
        if encoder == "h264_nvenc":
            cmd.extend(
                ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "23", "-b:v", "0", "-pix_fmt", "yuv420p"]
            )
        else:
            cmd.extend(["-c:v", "libx264", "-preset", "superfast", "-crf", "21", "-pix_fmt", "yuv420p"])
        cmd.extend(["-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", str(output_path)])
        return cmd

    try:
        if try_nvenc:
            try:
                _run_ffmpeg(_build_cmd("h264_nvenc"), cwd=work_dir, cancel_event=cancel_event)
                logger.info("Rendered %d-segment stitched clip with h264_nvenc: %s", n_segs, output_path.name)
                return output_path, "h264_nvenc"
            except JobCancelledError:
                output_path.unlink(missing_ok=True)
                raise
            except RuntimeError as exc:
                logger.warning("NVENC stitched render failed (%s); falling back to libx264.", exc)

        try:
            _run_ffmpeg(_build_cmd("libx264"), cwd=work_dir, cancel_event=cancel_event)
        except JobCancelledError:
            output_path.unlink(missing_ok=True)
            raise
        logger.info("Rendered %d-segment stitched clip with libx264: %s", n_segs, output_path.name)
        return output_path, "libx264"
    finally:
        if fc_script_path is not None:
            fc_script_path.unlink(missing_ok=True)
