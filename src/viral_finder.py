"""Stage 2: Viral highlight detection via official google-genai SDK + Pydantic structured output."""

from __future__ import annotations

import logging
import random
import re
import time
from dataclasses import dataclass
from typing import Callable

from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from pydantic import BaseModel, Field

from src.config import DEFAULT_GEMINI_MODEL, DEFAULT_MAX_DURATION, DEFAULT_MIN_DURATION, GEMINI_MODELS
from src.downloader import HeatmapPeak, format_mmss

logger = logging.getLogger(__name__)


class ViralClip(BaseModel):
    """Structured viral highlight segment returned by Gemini."""

    clip_title: str = Field(
        ...,
        description="Catchy, curiosity-driven short-form title suitable for TikTok, Reels, or YouTube Shorts.",
    )
    start_seconds: float = Field(
        ...,
        ge=0.0,
        description="Exact start timestamp of the clip in total seconds (matching the transcript).",
    )
    end_seconds: float = Field(
        ...,
        ge=0.0,
        description="Exact end timestamp of the clip in total seconds (must be greater than start_seconds).",
    )
    virality_score: int = Field(
        ...,
        ge=1,
        le=10,
        description="Predicted short-form retention and virality score from 1 (weak) to 10 (must-watch).",
    )
    reason: str = Field(
        ...,
        description="One concise sentence explaining why this moment hooks viewers and works as a standalone clip.",
    )

    @property
    def duration_seconds(self) -> float:
        return max(0.0, self.end_seconds - self.start_seconds)


class ViralHighlightsResponse(BaseModel):
    """Top-level Pydantic schema enforced on Gemini JSON responses."""

    clips: list[ViralClip] = Field(
        ...,
        description="List of selected self-contained viral short-form clips.",
    )


@dataclass(frozen=True)
class GeminiUsageMetadata:
    """Exact token usage reported by Gemini's response.usage_metadata."""

    model: str
    prompt_tokens: int
    output_tokens: int
    total_tokens: int


def _extract_usage_metadata(response: object, model_name: str) -> GeminiUsageMetadata:
    meta = getattr(response, "usage_metadata", None)
    prompt_tokens = int(getattr(meta, "prompt_token_count", 0) or 0)
    output_tokens = int(getattr(meta, "candidates_token_count", 0) or 0)
    total_tokens = int(getattr(meta, "total_token_count", 0) or 0)
    if total_tokens == 0 and (prompt_tokens or output_tokens):
        total_tokens = prompt_tokens + output_tokens
    return GeminiUsageMetadata(
        model=model_name,
        prompt_tokens=prompt_tokens,
        output_tokens=output_tokens,
        total_tokens=total_tokens,
    )


def _is_rate_limit_or_transient(exc: Exception) -> bool:
    """Detect Gemini 429 RESOURCE_EXHAUSTED or transient 503/500 errors."""
    status_code = getattr(exc, "code", None) or getattr(exc, "status_code", None)
    if status_code in (429, 500, 503, 504):
        return True
    msg = str(exc).upper()
    return any(
        token in msg
        for token in (
            "429",
            "RESOURCE_EXHAUSTED",
            "RATE_LIMIT",
            "QUOTA",
            "TOO MANY REQUESTS",
            "503",
            "UNAVAILABLE",
            "OVERLOADED",
        )
    )


def _extract_retry_after_seconds(exc: Exception) -> float | None:
    """Parse server-suggested retry delay from error message if present."""
    msg = str(exc)
    match = re.search(r"retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*s", msg, flags=re.IGNORECASE)
    if match:
        try:
            return float(match.group(1))
        except ValueError:
            return None
    return None


def _build_prompt(
    title: str,
    duration_seconds: float,
    transcript_text: str,
    clip_count: int,
    min_duration: int,
    max_duration: int,
    heatmap_peaks: list[HeatmapPeak] | None = None,
) -> str:
    """Construct the short-form viral editor prompt with optional YouTube heatmap hints."""
    effective_min = min(min_duration, max(10, int(duration_seconds * 0.6))) if duration_seconds > 0 else min_duration
    effective_max = min(max_duration, int(duration_seconds)) if duration_seconds > 0 else max_duration
    if effective_max < effective_min:
        effective_min = max(5, int(duration_seconds * 0.5))
        effective_max = max(effective_min + 1, int(duration_seconds))

    heatmap_section = ""
    if heatmap_peaks:
        peak_lines = [
            f"- [{format_mmss(p.start_seconds)}] to [{format_mmss(p.end_seconds)}] "
            f"({p.start_seconds:.1f}s - {p.end_seconds:.1f}s, replay intensity {p.intensity:.2f})"
            for p in heatmap_peaks
        ]
        heatmap_section = (
            "\nYouTube 'Most Replayed' Engagement Peaks (use as helpful hints, not strict limits):\n"
            + "\n".join(peak_lines)
            + "\n"
        )

    return f"""You are an elite short-form viral video editor for TikTok, Instagram Reels, and YouTube Shorts.

Analyze the timestamped transcript below and select the {clip_count} strongest, self-contained viral moments.

Video Title: {title}
Total Video Duration: {duration_seconds:.1f} seconds ({format_mmss(duration_seconds)})
Target Clip Count: {clip_count}
Target Clip Duration: {effective_min} to {effective_max} seconds per clip
{heatmap_section}
Strict Editing Rules:
1. Every clip MUST start on a strong scroll-stopping hook (a bold claim, question, funny setup, shocking revelation, or intense reaction).
2. Every clip MUST contain a complete, self-contained payoff (funny, shocking, emotional, or insightful) and end cleanly at the end of a thought — NEVER cut mid-sentence.
3. Keep each clip between {effective_min} and {effective_max} seconds long (strictly within 0.0 to {duration_seconds:.1f} seconds).
4. Clips must NOT overlap significantly with each other.
5. Convert transcript [MM:SS] timestamps accurately into total seconds (`start_seconds`, `end_seconds`). For example, [02:15] = 135.0 seconds.
6. Give each clip a catchy `clip_title`, an honest `virality_score` (1 to 10), and a 1-sentence `reason` explaining why viewers will watch until the end.

Timestamped Transcript:
{transcript_text}
"""


def _sanitize_clips(
    clips: list[ViralClip],
    video_duration: float,
    clip_count: int,
    max_duration: int,
) -> list[ViralClip]:
    """Clamp timestamps to valid video bounds and drop degenerate or duplicate clips."""
    valid: list[ViralClip] = []
    seen_ranges: list[tuple[float, float]] = []

    for clip in clips:
        start = max(0.0, float(clip.start_seconds))
        end = float(clip.end_seconds)

        if video_duration > 0:
            end = min(end, video_duration)
            if start >= video_duration - 2.0:
                continue

        if end <= start + 3.0:
            continue

        # Cap runaway clip length softly if Gemini overshot drastically
        hard_max = max(float(max_duration) * 1.5, 90.0)
        if end - start > hard_max:
            end = start + float(max_duration)

        # Skip near-identical overlapping selections (>75% overlap with an already kept clip)
        is_duplicate = False
        for prev_start, prev_end in seen_ranges:
            overlap = max(0.0, min(end, prev_end) - max(start, prev_start))
            shorter = min(end - start, prev_end - prev_start)
            if shorter > 0 and (overlap / shorter) > 0.75:
                is_duplicate = True
                break
        if is_duplicate:
            continue

        seen_ranges.append((start, end))
        valid.append(
            ViralClip(
                clip_title=clip.clip_title.strip() or f"Viral Clip {len(valid) + 1}",
                start_seconds=round(start, 2),
                end_seconds=round(end, 2),
                virality_score=max(1, min(10, int(clip.virality_score))),
                reason=clip.reason.strip() or "Strong hook and standalone payoff.",
            )
        )

    valid.sort(key=lambda c: c.virality_score, reverse=True)
    return valid[:clip_count]


def find_viral_clips(
    api_key: str,
    title: str,
    duration_seconds: float,
    transcript_text: str,
    heatmap_peaks: list[HeatmapPeak] | None = None,
    model: str = DEFAULT_GEMINI_MODEL,
    clip_count: int = 3,
    min_duration: int = DEFAULT_MIN_DURATION,
    max_duration: int = DEFAULT_MAX_DURATION,
    max_retries: int = 2,
    base_backoff_seconds: float = 4.0,
    fallback_models: tuple[str, ...] | None = None,
    status_callback: Callable[[str], None] | None = None,
    usage_callback: Callable[[GeminiUsageMetadata], None] | None = None,
) -> list[ViralClip]:
    """
    Stage 2: Send transcript + heatmap peaks to Gemini and return validated ViralClip objects.

    Implements exponential backoff with jitter for 429 RESOURCE_EXHAUSTED / 503 UNAVAILABLE
    errors, and automatically falls back across the configured Gemini fallback models if the
    primary model remains overloaded or rate-limited.
    """
    cleaned_key = api_key.strip()
    if not cleaned_key:
        raise ValueError("Gemini API key is missing. Add your free Google AI Studio key in the sidebar.")
    if not transcript_text.strip():
        raise ValueError("Transcript is empty; cannot analyze viral moments.")

    prompt = _build_prompt(
        title=title,
        duration_seconds=duration_seconds,
        transcript_text=transcript_text,
        clip_count=clip_count,
        min_duration=min_duration,
        max_duration=max_duration,
        heatmap_peaks=heatmap_peaks,
    )

    client = genai.Client(api_key=cleaned_key)
    config = types.GenerateContentConfig(
        response_mime_type="application/json",
        response_schema=ViralHighlightsResponse,
        temperature=0.3,
    )

    # Build ordered model chain: selected model first, then remaining blueprint fallback models
    fallbacks = fallback_models if fallback_models is not None else GEMINI_MODELS
    model_chain: list[str] = [model] + [m for m in fallbacks if m != model]

    last_error: Exception | None = None
    for model_idx, current_model in enumerate(model_chain):
        has_next_model = model_idx + 1 < len(model_chain)
        for attempt in range(max_retries + 1):
            try:
                logger.info(
                    "Requesting viral highlights from %s (attempt %d/%d)",
                    current_model,
                    attempt + 1,
                    max_retries + 1,
                )
                response = client.models.generate_content(
                    model=current_model,
                    contents=prompt,
                    config=config,
                )

                parsed: ViralHighlightsResponse | None = None
                if getattr(response, "parsed", None) is not None:
                    if isinstance(response.parsed, ViralHighlightsResponse):
                        parsed = response.parsed
                    else:
                        parsed = ViralHighlightsResponse.model_validate(response.parsed)
                elif getattr(response, "text", None):
                    parsed = ViralHighlightsResponse.model_validate_json(response.text)

                if not parsed or not parsed.clips:
                    raise RuntimeError("Gemini returned an empty clip list.")

                sanitized = _sanitize_clips(
                    clips=parsed.clips,
                    video_duration=duration_seconds,
                    clip_count=clip_count,
                    max_duration=max_duration,
                )
                if not sanitized:
                    raise RuntimeError("Gemini returned clips with invalid timestamps outside video duration.")

                if usage_callback:
                    usage_callback(_extract_usage_metadata(response, current_model))
                if current_model != model and status_callback:
                    status_callback(f"Succeeded with fallback model `{current_model}`.")
                logger.info("Gemini (%s) selected %d valid viral clips.", current_model, len(sanitized))
                return sanitized

            except Exception as exc:
                last_error = exc
                is_transient = _is_rate_limit_or_transient(exc)

                if is_transient and attempt < max_retries:
                    suggested = _extract_retry_after_seconds(exc)
                    delay = suggested if suggested is not None else base_backoff_seconds * (2**attempt)
                    delay = min(30.0, delay + random.uniform(0.25, 1.25))
                    msg = (
                        f"`{current_model}` rate-limited / high demand "
                        f"(attempt {attempt + 1}/{max_retries + 1}). Retrying in {delay:.1f}s..."
                    )
                    logger.warning("%s (%s)", msg, exc)
                    if status_callback:
                        status_callback(msg)
                    time.sleep(delay)
                    continue

                if is_transient and has_next_model:
                    next_model = model_chain[model_idx + 1]
                    msg = (
                        f"`{current_model}` is currently unavailable/rate-limited. "
                        f"Automatically switching to fallback model `{next_model}`..."
                    )
                    logger.warning("%s (%s)", msg, exc)
                    if status_callback:
                        status_callback(msg)
                    break

                if isinstance(exc, genai_errors.APIError):
                    raise RuntimeError(f"Gemini API error ({current_model}): {exc}") from exc
                raise

    raise RuntimeError(
        f"Failed to get viral highlights across all Gemini models ({', '.join(model_chain)}): {last_error}"
    )
