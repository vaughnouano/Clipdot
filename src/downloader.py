"""Stage 1 & Stage 3: YouTube metadata, captions, heatmap, audio fallback, and video download via yt-dlp."""

from __future__ import annotations

import html
import logging
import re
import shutil
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import yt_dlp

from src.config import JobCancelledError, detect_hardware

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class HeatmapPeak:
    """A high-engagement peak from YouTube's 'Most Replayed' heatmap."""

    start_seconds: float
    end_seconds: float
    intensity: float  # Normalized 0.0 to 1.0


@dataclass(frozen=True)
class TranscriptSegment:
    """A single parsed transcript block with start/end timestamps."""

    start_seconds: float
    end_seconds: float
    text: str


@dataclass
class VideoMetadata:
    """Metadata, transcript, and heatmap extracted in Stage 1."""

    video_id: str
    title: str
    duration: float
    thumbnail_url: str | None
    webpage_url: str
    uploader: str | None
    video_slug: str
    transcript_segments: list[TranscriptSegment] = field(default_factory=list)
    transcript_text: str = ""
    transcript_source: str = "none"  # "youtube_manual" | "youtube_auto" | "whisper_fallback" | "none"
    heatmap_peaks: list[HeatmapPeak] = field(default_factory=list)


def slugify(text: str, max_len: int = 48) -> str:
    """Create a Windows-safe lowercase slug for folder/file names."""
    cleaned = re.sub(r"[^a-zA-Z0-9\s_-]+", "", text or "")
    cleaned = re.sub(r"[\s_-]+", "_", cleaned).strip("_").lower()
    if not cleaned:
        cleaned = "video"
    return cleaned[:max_len].rstrip("_") or "video"


def format_mmss(seconds: float) -> str:
    """Format seconds as [MM:SS] (total minutes, zero-padded)."""
    total = max(0, int(round(seconds)))
    minutes, secs = divmod(total, 60)
    return f"{minutes:02d}:{secs:02d}"


def format_transcript_blocks(segments: list[TranscriptSegment]) -> str:
    """Format transcript segments into clean `[MM:SS] text` lines."""
    lines: list[str] = []
    for seg in segments:
        text = seg.text.strip()
        if text:
            lines.append(f"[{format_mmss(seg.start_seconds)}] {text}")
    return "\n".join(lines)


_ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def _strip_ansi(text: str) -> str:
    """Remove raw ANSI terminal color codes from yt-dlp error strings."""
    return _ANSI_ESCAPE_RE.sub("", text).strip()


def _detect_js_runtimes() -> dict[str, dict[str, str | None]]:
    """Detect installed JS runtimes so yt-dlp can solve YouTube EJS challenges (prevents HTTP 403)."""
    runtimes: dict[str, dict[str, str | None]] = {}
    for runtime_name, binary in (
        ("deno", "deno"),
        ("node", "node"),
        ("bun", "bun"),
        ("quickjs", "qjs"),
    ):
        found = shutil.which(binary)
        if found:
            runtimes[runtime_name] = {"path": found}
    return runtimes


def _base_ydl_opts(cookies_path: Path | None = None) -> dict[str, Any]:
    """Shared yt-dlp options with JS challenge solving, optional cookies.txt, and detected FFmpeg."""
    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "noplaylist": True,
        "retries": 3,
        "fragment_retries": 3,
        "remote_components": ["ejs:github"],
    }
    js_runtimes = _detect_js_runtimes()
    if js_runtimes:
        opts["js_runtimes"] = js_runtimes
    hw = detect_hardware()
    if hw.ffmpeg_path:
        opts["ffmpeg_location"] = str(Path(hw.ffmpeg_path).parent)
    if cookies_path and cookies_path.exists() and cookies_path.stat().st_size > 0:
        opts["cookiefile"] = str(cookies_path)
    return opts


def _is_http_403_error(exc: Exception) -> bool:
    msg = _strip_ansi(str(exc)).lower()
    return "403" in msg or "forbidden" in msg


def _wrap_yt_dlp_error(exc: Exception) -> RuntimeError:
    """Provide clean, ANSI-free, actionable error guidance when YouTube blocks or fails download."""
    msg = _strip_ansi(str(exc))
    lower = msg.lower()
    if "sign in to confirm" in lower or "not a bot" in lower or "cookies" in lower:
        return RuntimeError(
            "YouTube requested bot verification for this video. "
            "Export a YouTube cookies.txt file from your browser and upload it in the sidebar, then retry."
        )
    if "403" in lower or "forbidden" in lower:
        return RuntimeError(
            "YouTube blocked the video stream (HTTP 403 Forbidden) even after automatic fallback retries. "
            "Upload a fresh YouTube cookies.txt in the sidebar or update yt-dlp and try again."
        )
    if "private video" in lower or "members-only" in lower:
        return RuntimeError("This video is private or members-only and cannot be accessed.")
    if "unavailable" in lower:
        return RuntimeError("This YouTube video is unavailable or the URL is invalid.")
    return RuntimeError(f"yt-dlp failed: {msg}")


def extract_top_heatmap_peaks(
    raw_heatmap: list[dict[str, Any]] | None,
    max_peaks: int = 8,
    min_gap_seconds: float = 20.0,
) -> list[HeatmapPeak]:
    """Select the highest-intensity, well-spaced 'Most Replayed' peaks from YouTube heatmap data."""
    if not raw_heatmap:
        return []

    candidates: list[HeatmapPeak] = []
    for entry in raw_heatmap:
        try:
            start = float(entry["start_time"])
            end = float(entry["end_time"])
            val = float(entry["value"])
        except (KeyError, TypeError, ValueError):
            continue
        if val >= 0.45 and end > start:
            candidates.append(HeatmapPeak(start_seconds=start, end_seconds=end, intensity=val))

    # Rank strongest peaks first while suppressing clustered duplicates within min_gap_seconds
    candidates.sort(key=lambda p: p.intensity, reverse=True)
    selected: list[HeatmapPeak] = []
    for peak in candidates:
        if len(selected) >= max_peaks:
            break
        if all(abs(peak.start_seconds - kept.start_seconds) >= min_gap_seconds for kept in selected):
            selected.append(peak)

    selected.sort(key=lambda p: p.start_seconds)
    return selected


def _pick_subtitle_language(
    subtitles: dict[str, Any],
    preferred_lang: str | None = None,
) -> str | None:
    """Pick the best available subtitle language key (preferring video language or English)."""
    if not subtitles:
        return None

    available = [k for k in subtitles.keys() if k != "live_chat"]
    if not available:
        return None

    candidates: list[str] = []
    if preferred_lang:
        base = preferred_lang.split("-")[0].lower()
        candidates.extend([preferred_lang, f"{base}-orig", base])
    candidates.extend(["en-orig", "en", "en-US", "en-GB"])

    for lang in candidates:
        if lang in available:
            return lang

    # Prefix match (e.g. en-CA or preferred language variant)
    for prefix in ([preferred_lang.split("-")[0].lower()] if preferred_lang else []) + ["en"]:
        for key in available:
            if key.lower().startswith(f"{prefix}-") or key.lower() == prefix:
                return key

    return available[0]


_TIMESTAMP_RE = re.compile(
    r"(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})"
)
_TAG_RE = re.compile(r"<[^>]+>")


def _ts_to_seconds(hours: str | None, minutes: str, seconds: str, millis: str) -> float:
    h = int(hours) if hours else 0
    return h * 3600 + int(minutes) * 60 + int(seconds) + int(millis) / 1000.0


def _clean_caption_text(raw: str) -> str:
    text = _TAG_RE.sub("", raw)
    text = html.unescape(text)
    text = text.replace("\u200b", " ").replace("\ufeff", "")
    text = re.sub(r"\s+", " ", text).strip()
    return text


def parse_subtitle_file(sub_path: Path, block_window_seconds: float = 8.0) -> list[TranscriptSegment]:
    """Parse a .vtt or .srt file into deduplicated, readable TranscriptSegments."""
    content = sub_path.read_text(encoding="utf-8", errors="replace")
    lines = content.splitlines()

    raw_cues: list[TranscriptSegment] = []
    idx = 0
    n = len(lines)

    while idx < n:
        line = lines[idx].strip()
        match = _TIMESTAMP_RE.search(line)
        if not match:
            idx += 1
            continue

        start_s = _ts_to_seconds(match.group(1), match.group(2), match.group(3), match.group(4))
        end_s = _ts_to_seconds(match.group(5), match.group(6), match.group(7), match.group(8))
        idx += 1

        cue_lines: list[str] = []
        while idx < n and lines[idx].strip() != "":
            cleaned = _clean_caption_text(lines[idx])
            if cleaned:
                cue_lines.append(cleaned)
            idx += 1

        if cue_lines:
            # YouTube rolling VTT cues often repeat the previous cue's line on line 1
            cue_text = " ".join(cue_lines)
            raw_cues.append(TranscriptSegment(start_seconds=start_s, end_seconds=max(end_s, start_s), text=cue_text))

    # Deduplicate overlapping rolling caption lines
    deduped: list[TranscriptSegment] = []
    prev_text = ""
    for cue in raw_cues:
        curr = cue.text.strip()
        if not curr:
            continue
        if curr == prev_text:
            continue

        new_portion = curr
        if prev_text:
            if curr.startswith(prev_text):
                new_portion = curr[len(prev_text) :].strip()
            else:
                # Check suffix-prefix word overlap (common in rolling YouTube auto-captions)
                prev_words = prev_text.split()
                curr_words = curr.split()
                max_overlap = min(len(prev_words), len(curr_words))
                overlap = 0
                for k in range(max_overlap, 0, -1):
                    if [w.lower() for w in prev_words[-k:]] == [w.lower() for w in curr_words[:k]]:
                        overlap = k
                        break
                if overlap > 0:
                    new_portion = " ".join(curr_words[overlap:]).strip()

        prev_text = curr
        if new_portion:
            deduped.append(
                TranscriptSegment(
                    start_seconds=cue.start_seconds,
                    end_seconds=cue.end_seconds,
                    text=new_portion,
                )
            )

    if not deduped:
        return []

    # Merge tiny micro-cues into clean ~block_window_seconds blocks for Gemini readability
    merged: list[TranscriptSegment] = []
    cur_start = deduped[0].start_seconds
    cur_end = deduped[0].end_seconds
    cur_parts = [deduped[0].text]

    for seg in deduped[1:]:
        span = seg.end_seconds - cur_start
        gap = seg.start_seconds - cur_end
        if span <= block_window_seconds and gap <= 2.5 and len(" ".join(cur_parts)) < 260:
            cur_parts.append(seg.text)
            cur_end = max(cur_end, seg.end_seconds)
        else:
            merged.append(
                TranscriptSegment(
                    start_seconds=cur_start,
                    end_seconds=cur_end,
                    text=" ".join(cur_parts),
                )
            )
            cur_start = seg.start_seconds
            cur_end = seg.end_seconds
            cur_parts = [seg.text]

    merged.append(TranscriptSegment(start_seconds=cur_start, end_seconds=cur_end, text=" ".join(cur_parts)))
    return merged


def _check_cancelled(cancel_event: threading.Event | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("Cancelled by user.")


def fetch_metadata_and_transcript(
    url: str,
    job_dir: Path,
    cookies_path: Path | None = None,
    cancel_event: threading.Event | None = None,
) -> VideoMetadata:
    """
    Stage 1: Fast metadata, heatmap, and YouTube caption pull (skip_download=True).

    Does NOT download the full video. If zero YouTube captions exist, `transcript_segments`
    will be empty and `transcript_source == "none"` so the caller can run the Stage 1
    audio-only Whisper fallback.
    """
    _check_cancelled(cancel_event)
    job_dir.mkdir(parents=True, exist_ok=True)
    opts = _base_ydl_opts(cookies_path)
    opts["skip_download"] = True

    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
    except JobCancelledError:
        raise
    except Exception as exc:
        raise _wrap_yt_dlp_error(exc) from exc

    _check_cancelled(cancel_event)

    if not info:
        raise RuntimeError("Could not extract metadata for the provided URL.")

    video_id = str(info.get("id") or "video")
    title = str(info.get("title") or f"YouTube Video {video_id}")
    duration = float(info.get("duration") or 0.0)
    thumbnail_url = info.get("thumbnail")
    webpage_url = str(info.get("webpage_url") or url)
    uploader = info.get("uploader")
    video_slug = f"{slugify(title, max_len=40)}_{video_id}"

    heatmap_peaks = extract_top_heatmap_peaks(info.get("heatmap"))

    # Decide between manual subtitles and automatic captions
    manual_subs: dict[str, Any] = info.get("subtitles") or {}
    auto_subs: dict[str, Any] = info.get("automatic_captions") or {}
    video_lang = info.get("language")

    chosen_lang: str | None = None
    is_auto = False
    chosen_lang = _pick_subtitle_language(manual_subs, preferred_lang=video_lang)
    if not chosen_lang:
        chosen_lang = _pick_subtitle_language(auto_subs, preferred_lang=video_lang)
        is_auto = chosen_lang is not None

    segments: list[TranscriptSegment] = []
    transcript_source = "none"

    if chosen_lang:
        subs_dir = job_dir / "subs"
        subs_dir.mkdir(parents=True, exist_ok=True)
        sub_opts = _base_ydl_opts(cookies_path)
        sub_opts.update(
            {
                "skip_download": True,
                "writesubtitles": not is_auto,
                "writeautomaticsub": is_auto,
                "subtitleslangs": [chosen_lang],
                "subtitlesformat": "vtt/srt/best",
                "outtmpl": str(subs_dir / "%(id)s.%(ext)s"),
            }
        )
        try:
            with yt_dlp.YoutubeDL(sub_opts) as ydl:
                ydl.download([webpage_url])

            sub_files = sorted(
                list(subs_dir.glob("*.vtt")) + list(subs_dir.glob("*.srt")),
                key=lambda p: p.stat().st_size,
                reverse=True,
            )
            if sub_files:
                segments = parse_subtitle_file(sub_files[0])
                if segments:
                    transcript_source = "youtube_auto" if is_auto else "youtube_manual"
                    logger.info(
                        "Loaded %d transcript blocks from %s (%s)",
                        len(segments),
                        transcript_source,
                        chosen_lang,
                    )
        except Exception as exc:
            logger.warning("Subtitle pull failed (%s); will trigger Whisper audio fallback.", exc)

    return VideoMetadata(
        video_id=video_id,
        title=title,
        duration=duration,
        thumbnail_url=thumbnail_url,
        webpage_url=webpage_url,
        uploader=uploader,
        video_slug=video_slug,
        transcript_segments=segments,
        transcript_text=format_transcript_blocks(segments),
        transcript_source=transcript_source,
        heatmap_peaks=heatmap_peaks,
    )


def load_local_video_metadata(video_path: Path, job_dir: Path) -> VideoMetadata:
    """
    Stage 1 (Local File Prep): Build unified VideoMetadata from a local MP4/MKV/MOV/WebM file.

    Loads matching sidecar `.srt`/`.vtt` captions if present; otherwise sets `transcript_source='none'`
    so Stage 1 automatically runs local faster-whisper transcription.
    """
    import hashlib
    from src.renderer import probe_video

    resolved = video_path.resolve()
    if not resolved.is_file():
        raise FileNotFoundError(f"Local video file not found: {resolved}")

    job_dir.mkdir(parents=True, exist_ok=True)
    info = probe_video(resolved)
    raw_stem = re.sub(r"^[0-9a-f]{8}_", "", resolved.stem)
    title = raw_stem.replace("_", " ").replace("-", " ").strip() or "Local Video"
    digest = hashlib.sha1(str(resolved).encode("utf-8", errors="ignore")).hexdigest()[:6]
    video_id = f"local_{digest}"
    video_slug = f"{slugify(title, max_len=40)}_{digest}"

    segments: list[TranscriptSegment] = []
    transcript_source = "none"
    for ext in (".srt", ".vtt"):
        sidecar = resolved.with_suffix(ext)
        if sidecar.is_file():
            segments = parse_subtitle_file(sidecar)
            if segments:
                transcript_source = "local_sidecar"
                break

    return VideoMetadata(
        video_id=video_id,
        title=title,
        duration=info.duration,
        thumbnail_url=None,
        webpage_url=str(resolved),
        uploader="Local File",
        video_slug=video_slug,
        transcript_segments=segments,
        transcript_text=format_transcript_blocks(segments),
        transcript_source=transcript_source,
        heatmap_peaks=[],
    )


def download_audio_only(
    url: str,
    job_dir: Path,
    cookies_path: Path | None = None,
    cancel_event: threading.Event | None = None,
) -> Path:
    """Stage 1 Fallback: Download audio-only (m4a/mp3) for Whisper transcription with 403 fallback."""
    _check_cancelled(cancel_event)
    audio_dir = job_dir / "audio_fallback"
    audio_dir.mkdir(parents=True, exist_ok=True)

    def _cancel_hook(_data: dict[str, Any]) -> None:
        _check_cancelled(cancel_event)

    strategies: list[dict[str, Any]] = [
        {},
        {"extractor_args": {"youtube": {"player_client": ["android_vr", "tv", "ios", "web"]}}},
        {"extractor_args": {"youtube": {"player_client": ["android_vr", "mweb"]}}},
    ]

    last_exc: Exception | None = None
    for idx, extra_opts in enumerate(strategies):
        _check_cancelled(cancel_event)
        opts = _base_ydl_opts(cookies_path)
        opts.update(
            {
                "format": "bestaudio[ext=m4a]/bestaudio[ext=mp3]/bestaudio/best",
                "outtmpl": str(audio_dir / "source_audio.%(ext)s"),
                "progress_hooks": [_cancel_hook],
            }
        )
        opts.update(extra_opts)

        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                if idx == 1:
                    ydl.cache.remove()
                info = ydl.extract_info(url, download=True)
                prepared = Path(ydl.prepare_filename(info))
                if prepared.exists():
                    return prepared
            break
        except JobCancelledError:
            raise
        except Exception as exc:
            last_exc = exc
            if _is_http_403_error(exc) and idx + 1 < len(strategies):
                logger.warning("Audio download hit HTTP 403 (strategy %d); retrying with fallback client...", idx + 1)
                continue
            raise _wrap_yt_dlp_error(exc) from exc

    files = sorted(audio_dir.glob("source_audio.*"), key=lambda p: p.stat().st_mtime, reverse=True)
    if not files:
        if last_exc:
            raise _wrap_yt_dlp_error(last_exc) from last_exc
        raise RuntimeError("Audio-only download finished but no audio file was found.")
    return files[0]


def download_source_video(
    url: str,
    job_dir: Path,
    cookies_path: Path | None = None,
    progress_callback: Callable[[str], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> Path:
    """
    Stage 3: Download source video up to 1080p MP4 (preferring H.264/AAC for fast NVENC/FFmpeg).

    Uses installed JS runtimes (Node/Deno/Bun) to solve YouTube EJS challenges and automatically
    falls back across alternate player clients + cache reset if YouTube returns HTTP 403.
    """
    _check_cancelled(cancel_event)
    job_dir.mkdir(parents=True, exist_ok=True)
    target_template = str(job_dir / "source_video.%(ext)s")

    last_percent = {"val": -1}

    def _hook(data: dict[str, Any]) -> None:
        _check_cancelled(cancel_event)
        if not progress_callback:
            return
        status = data.get("status")
        if status == "downloading":
            total = data.get("total_bytes") or data.get("total_bytes_estimate") or 0
            downloaded = data.get("downloaded_bytes") or 0
            if total > 0:
                pct = int((downloaded / total) * 100)
                if pct >= last_percent["val"] + 10 or pct == 100:
                    last_percent["val"] = pct
                    progress_callback(f"Downloading source video: {pct}%")
        elif status == "finished":
            progress_callback("Merging video and audio streams...")

    preferred_format = (
        "bestvideo[height<=1080][vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/"
        "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/"
        "bestvideo[height<=1080]+bestaudio/"
        "best[height<=1080]/best"
    )
    fallback_format = "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best"

    strategies: list[tuple[str, dict[str, Any]]] = [
        ("default (JS challenge solver)", {"format": preferred_format}),
        (
            "fallback clients (android_vr/tv/ios)",
            {
                "format": fallback_format,
                "extractor_args": {"youtube": {"player_client": ["android_vr", "tv", "ios", "web"]}},
            },
        ),
        (
            "progressive fallback (android_vr/mweb)",
            {
                "format": "best[height<=1080]/best",
                "extractor_args": {"youtube": {"player_client": ["android_vr", "mweb"]}},
            },
        ),
    ]

    last_exc: Exception | None = None
    for idx, (label, extra_opts) in enumerate(strategies):
        _check_cancelled(cancel_event)
        last_percent["val"] = -1
        opts = _base_ydl_opts(cookies_path)
        opts.update(
            {
                "merge_output_format": "mp4",
                "outtmpl": target_template,
                "progress_hooks": [_hook],
            }
        )
        opts.update(extra_opts)

        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                if idx == 1:
                    ydl.cache.remove()
                info = ydl.extract_info(url, download=True)
                _check_cancelled(cancel_event)
                expected_mp4 = job_dir / "source_video.mp4"
                if expected_mp4.exists():
                    return expected_mp4
                prepared = Path(ydl.prepare_filename(info))
                if prepared.exists():
                    return prepared
            break
        except JobCancelledError:
            raise
        except Exception as exc:
            last_exc = exc
            if _is_http_403_error(exc) and idx + 1 < len(strategies):
                next_label = strategies[idx + 1][0]
                msg = f"YouTube returned HTTP 403 on {label}; retrying with {next_label}..."
                logger.warning("%s (%s)", msg, _strip_ansi(str(exc)))
                if progress_callback:
                    progress_callback(msg)
                # Clean any partial files before retrying
                for part in job_dir.glob("source_video*.part"):
                    part.unlink(missing_ok=True)
                continue
            raise _wrap_yt_dlp_error(exc) from exc

    candidates = [
        p
        for p in sorted(job_dir.glob("source_video.*"), key=lambda f: f.stat().st_size, reverse=True)
        if not p.name.endswith(".part")
    ]
    if not candidates:
        if last_exc:
            raise _wrap_yt_dlp_error(last_exc) from last_exc
        raise RuntimeError("Video download completed but output file was not found.")
    return candidates[0]
