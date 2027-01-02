"""Stage 4 (and Stage 1 fallback): faster-whisper transcription with GPU + automatic CPU fallback."""

from __future__ import annotations

import logging
import subprocess
import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from faster_whisper import WhisperModel

from src.config import (
    DEFAULT_WHISPER_MODEL,
    FFMPEG_INSTALL_HINT,
    SUBPROCESS_FLAGS,
    JobCancelledError,
    detect_hardware,
)
from src.downloader import TranscriptSegment, format_transcript_blocks

logger = logging.getLogger(__name__)

# Cache loaded WhisperModel instances across clips in the same session
_MODEL_CACHE: dict[tuple[str, str, str], WhisperModel] = {}
# Track whether CUDA failed at runtime so subsequent clips skip straight to CPU
_CUDA_RUNTIME_FAILED: bool = False


def _decode_audio_ffmpeg(
    media_path: Path,
    sample_rate: int = 16000,
    start_seconds: float | None = None,
    duration_seconds: float | None = None,
) -> np.ndarray:
    """Decode any media file (or trimmed slice) to 16kHz mono float32 PCM via native FFmpeg."""
    hw = detect_hardware()
    if not hw.ffmpeg_available or not hw.ffmpeg_path:
        raise RuntimeError(FFMPEG_INSTALL_HINT)

    cmd = [
        hw.ffmpeg_path,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
    ]
    if start_seconds is not None and start_seconds > 0.02:
        cmd.extend(["-ss", f"{float(start_seconds):.3f}"])
    if duration_seconds is not None and duration_seconds > 0.05:
        cmd.extend(["-t", f"{float(duration_seconds):.3f}"])
    cmd.extend(
        [
            "-i",
            str(media_path),
            "-f",
            "s16le",
            "-ac",
            "1",
            "-acodec",
            "pcm_s16le",
            "-ar",
            str(sample_rate),
            "-",
        ]
    )
    proc = subprocess.run(cmd, capture_output=True, check=False, creationflags=SUBPROCESS_FLAGS)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg audio decode failed for {media_path.name}: {err}")

    audio = np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32) / 32768.0
    return audio


@dataclass(frozen=True)
class WordTimestamp:
    """Single word with frame-accurate start/end timestamps relative to the clip."""

    word: str
    start: float
    end: float
    probability: float = 1.0


def _get_whisper_model(model_size: str, device: str, compute_type: str) -> WhisperModel:
    """Load or return a cached faster-whisper model."""
    key = (model_size, device, compute_type)
    if key not in _MODEL_CACHE:
        logger.info("Loading faster-whisper model '%s' on %s (%s)...", model_size, device, compute_type)
        _MODEL_CACHE[key] = WhisperModel(model_size, device=device, compute_type=compute_type)
    return _MODEL_CACHE[key]


def _select_device_and_compute() -> tuple[str, str]:
    """Choose CUDA or CPU int8 based on startup diagnostics and runtime health."""
    if _CUDA_RUNTIME_FAILED:
        return "cpu", "int8"
    hw = detect_hardware()
    return hw.whisper_device, hw.whisper_compute_type


def _normalize_whisper_language(language: str | None) -> str | None:
    """Normalize caption language code (`'auto'` / empty -> None for auto-detect; default `'en'`)."""
    if language is None:
        return None
    cleaned = language.strip().lower()
    if not cleaned or cleaned == "auto":
        return None
    return cleaned


def _run_word_transcription(
    audio_array: np.ndarray,
    model_size: str,
    device: str,
    compute_type: str,
    vad_filter: bool = True,
    cancel_event: threading.Event | None = None,
    language: str | None = "en",
) -> list[WordTimestamp]:
    """Execute faster-whisper word-level transcription with anti-hallucination filtering."""
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("Cancelled by user.")
    model = _get_whisper_model(model_size=model_size, device=device, compute_type=compute_type)
    resolved_lang = _normalize_whisper_language(language)
    segments_iter, _info = model.transcribe(
        audio_array,
        language=resolved_lang,
        word_timestamps=True,
        vad_filter=vad_filter,
        beam_size=5,
        condition_on_previous_text=False,
        no_speech_threshold=0.65,
        log_prob_threshold=-1.6,
        compression_ratio_threshold=2.4,
    )

    words: list[WordTimestamp] = []
    for segment in segments_iter:
        if cancel_event is not None and cancel_event.is_set():
            raise JobCancelledError("Cancelled by user.")
        # Filter out non-speech hallucinations (engine revs, music, silence) while preserving
        # real accented speech over loud background music (which has low no_speech_prob ~0.05-0.25)
        nsp = float(getattr(segment, "no_speech_prob", 0.0) or 0.0)
        lp = float(getattr(segment, "avg_logprob", 0.0) or 0.0)
        if nsp >= 0.65 or (nsp >= 0.40 and lp < -1.45):
            continue
        if segment.words:
            for w in segment.words:
                cleaned = (w.word or "").strip()
                if not cleaned:
                    continue
                start = max(0.0, float(w.start))
                end = max(start + 0.04, float(w.end))
                words.append(
                    WordTimestamp(
                        word=cleaned,
                        start=start,
                        end=end,
                        probability=float(getattr(w, "probability", 1.0)),
                    )
                )
        else:
            # Fallback if a segment lacks per-word splits
            seg_text = (segment.text or "").strip()
            if seg_text:
                tokens = seg_text.split()
                seg_start = max(0.0, float(segment.start))
                seg_end = max(seg_start + 0.1, float(segment.end))
                step = (seg_end - seg_start) / max(1, len(tokens))
                for i, tok in enumerate(tokens):
                    words.append(
                        WordTimestamp(
                            word=tok,
                            start=seg_start + i * step,
                            end=seg_start + (i + 1) * step,
                        )
                    )
    return words


def transcribe_clip_words(
    clip_path: Path,
    model_size: str = DEFAULT_WHISPER_MODEL,
    cancel_event: threading.Event | None = None,
    start_seconds: float | None = None,
    duration_seconds: float | None = None,
    language: str | None = "en",
) -> tuple[list[WordTimestamp], str]:
    """
    Stage 4: Extract exact word-level timestamps on a clip (or trimmed slice).

    Defaults to English (`language="en"`) with VAD + non-speech hallucination filtering
    so music/B-roll clips never produce foreign gibberish. Pass `language="auto"` for
    automatic language detection.
    """
    global _CUDA_RUNTIME_FAILED

    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("Cancelled by user.")
    if not clip_path.exists():
        raise FileNotFoundError(f"Clip file not found for transcription: {clip_path}")

    device, compute_type = _select_device_and_compute()
    if start_seconds is not None or duration_seconds is not None:
        audio_array = _decode_audio_ffmpeg(
            clip_path,
            start_seconds=start_seconds,
            duration_seconds=duration_seconds,
        )
    else:
        audio_array = _decode_audio_ffmpeg(clip_path)
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("Cancelled by user.")
    if audio_array.size == 0:
        logger.warning("Decoded 0 audio samples from %s; returning empty word list.", clip_path.name)
        return [], device

    def _transcribe_on(target_device: str, target_compute: str) -> list[WordTimestamp]:
        kwargs: dict[str, object] = {
            "audio_array": audio_array,
            "model_size": model_size,
            "device": target_device,
            "compute_type": target_compute,
            "vad_filter": True,
            "cancel_event": cancel_event,
        }
        if language != "en":
            kwargs["language"] = language
        return _run_word_transcription(**kwargs)  # type: ignore[arg-type]

    try:
        words = _transcribe_on(device, compute_type)
        return words, device
    except JobCancelledError:
        raise
    except Exception as exc:
        if device == "cuda":
            logger.warning(
                "faster-whisper CUDA failed (%s); falling back seamlessly to CPU (int8).",
                exc,
            )
            _CUDA_RUNTIME_FAILED = True
            _MODEL_CACHE.pop((model_size, "cuda", compute_type), None)
            words = _transcribe_on("cpu", "int8")
            return words, "cpu"
        raise


def transcribe_audio_fallback(
    audio_path: Path,
    model_size: str = "base",
    cancel_event: threading.Event | None = None,
    language: str | None = "en",
) -> tuple[list[TranscriptSegment], str, str]:
    """
    Stage 1 Fallback: Transcribe audio-only track when a YouTube video has zero captions.

    Uses faster-whisper (`base`, `int8`) with automatic CUDA -> CPU fallback.
    Returns (segments, formatted_transcript_text, actual_device_used).
    """
    global _CUDA_RUNTIME_FAILED

    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("Cancelled by user.")
    if not audio_path.exists():
        raise FileNotFoundError(f"Audio file not found for fallback transcription: {audio_path}")

    device, compute_type = _select_device_and_compute()
    audio_array = _decode_audio_ffmpeg(audio_path)
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("Cancelled by user.")
    if audio_array.size == 0:
        return [], "", device

    resolved_lang = _normalize_whisper_language(language)

    def _run_segments(target_device: str, target_compute: str) -> list[TranscriptSegment]:
        model = _get_whisper_model(model_size=model_size, device=target_device, compute_type=target_compute)
        seg_iter, _info = model.transcribe(
            audio_array,
            language=resolved_lang,
            word_timestamps=False,
            vad_filter=True,
            beam_size=1,
            condition_on_previous_text=False,
            no_speech_threshold=0.6,
            log_prob_threshold=-1.0,
        )
        out: list[TranscriptSegment] = []
        for seg in seg_iter:
            if cancel_event is not None and cancel_event.is_set():
                raise JobCancelledError("Cancelled by user.")
            if float(getattr(seg, "no_speech_prob", 0.0) or 0.0) >= 0.65:
                continue
            text = (seg.text or "").strip()
            if text:
                out.append(
                    TranscriptSegment(
                        start_seconds=max(0.0, float(seg.start)),
                        end_seconds=max(0.0, float(seg.end)),
                        text=text,
                    )
                )
        return out

    try:
        segments = _run_segments(device, compute_type)
        actual_device = device
    except JobCancelledError:
        raise
    except Exception as exc:
        if device == "cuda":
            logger.warning("Stage 1 Whisper CUDA fallback failed (%s); switching to CPU (int8).", exc)
            _CUDA_RUNTIME_FAILED = True
            _MODEL_CACHE.pop((model_size, "cuda", compute_type), None)
            segments = _run_segments("cpu", "int8")
            actual_device = "cpu"
        else:
            raise

    return segments, format_transcript_blocks(segments), actual_device
