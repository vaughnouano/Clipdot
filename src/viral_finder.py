"""Stage 2: Viral highlight detection via official google-genai SDK + Pydantic structured output."""

from __future__ import annotations

import json
import logging
import random
import re
import threading
import time
from dataclasses import dataclass
from typing import Callable

import requests
from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from pydantic import BaseModel, Field

from src.config import (
    DEFAULT_GEMINI_MODEL,
    DEFAULT_MAX_DURATION,
    DEFAULT_MIN_DURATION,
    DEFAULT_OLLAMA_MODEL,
    DEFAULT_OLLAMA_URL,
    DEFAULT_PROMPT_PRESET,
    GEMINI_MODELS,
    MAX_CUSTOM_PROMPT_LENGTH,
    PROMPT_PRESETS,
    JobCancelledError,
)
from src.downloader import HeatmapPeak, TranscriptSegment, format_mmss

logger = logging.getLogger(__name__)


class ViralClip(BaseModel):
    """Structured viral highlight segment returned by Gemini."""

    clip_title: str = Field(
        ...,
        description="Catchy, curiosity-driven short-form title suitable for TikTok, Reels, or YouTube Shorts.",
    )
    hook_text: str = Field(
        default="",
        description=(
            "Punchy 4-9 word scroll-stopping on-screen top hook banner displayed at the top of the video "
            "(e.g., 'Why doomscrolling is an addiction'). Plain sentence case, no quotes or emojis."
        ),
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
    prompt_preset: str = DEFAULT_PROMPT_PRESET,
    custom_prompt: str = "",
) -> str:
    """Construct the short-form viral editor prompt with scenario presets, custom direction, and heatmap hints."""
    effective_min = min(min_duration, max(10, int(duration_seconds * 0.6))) if duration_seconds > 0 else min_duration
    effective_max = min(max_duration, int(duration_seconds)) if duration_seconds > 0 else max_duration
    if effective_max < effective_min:
        effective_min = max(5, int(duration_seconds * 0.5))
        effective_max = max(effective_min + 1, int(duration_seconds))

    preset = PROMPT_PRESETS.get((prompt_preset or DEFAULT_PROMPT_PRESET).strip().lower(), PROMPT_PRESETS[DEFAULT_PROMPT_PRESET])
    cleaned_custom = (custom_prompt or "").strip()[:MAX_CUSTOM_PROMPT_LENGTH]

    scenario_section = (
        f"\nSelected Content Scenario — {preset.label}:\n"
        f"{preset.scenario_instructions}\n"
    )

    custom_section = ""
    if cleaned_custom:
        custom_section = (
            "\nUser Custom Direction (HIGHEST PRIORITY — follow this closely when selecting and filtering scenes):\n"
            f'"{cleaned_custom}"\n'
        )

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
{scenario_section}{custom_section}{heatmap_section}
Strict Editing Rules:
1. Every clip MUST start on a strong scroll-stopping hook (a bold claim, question, funny setup, shocking revelation, or intense reaction).
2. Every clip MUST contain a complete, self-contained payoff (funny, shocking, emotional, or insightful) and end cleanly at the end of a thought — NEVER cut mid-sentence.
3. Keep each clip between {effective_min} and {effective_max} seconds long (strictly within 0.0 to {duration_seconds:.1f} seconds).
4. Clips must NOT overlap significantly with each other.
5. Convert transcript [MM:SS] timestamps accurately into total seconds (`start_seconds`, `end_seconds`). For example, [02:15] = 135.0 seconds.
6. Give each clip a catchy `clip_title`, a punchy 4-9 word on-screen top banner `hook_text` (e.g. "Why doomscrolling is an addiction" — plain sentence case, no quotes or emojis), an honest `virality_score` (1 to 10), and a 1-sentence `reason` explaining why viewers will watch until the end.

Timestamped Transcript:
{transcript_text}
"""


def _sanitize_clips(
    clips: list[ViralClip],
    video_duration: float,
    clip_count: int,
    min_duration: int = DEFAULT_MIN_DURATION,
    max_duration: int = DEFAULT_MAX_DURATION,
    transcript_segments: list[TranscriptSegment] | None = None,
) -> list[ViralClip]:
    """
    Clamp timestamps to valid video bounds, strictly enforce [min_duration, max_duration]
    (snapping expanded/trimmed edges onto clean transcript boundaries when available),
    and drop degenerate or duplicate clips.
    """
    valid: list[ViralClip] = []
    seen_ranges: list[tuple[float, float]] = []

    eff_max = float(max_duration)
    if video_duration > 0:
        eff_max = min(eff_max, video_duration)
    eff_min = min(float(min_duration), eff_max)

    for clip in clips:
        start = max(0.0, float(clip.start_seconds))
        end = float(clip.end_seconds)

        if video_duration > 0:
            end = min(end, video_duration)
            if start >= video_duration - 2.0:
                continue

        if end <= start + 3.0:
            continue

        # 1. Strictly enforce minimum duration (fixes small LLMs picking single 15-20s blocks)
        if end - start < eff_min:
            min_target_end = start + eff_min
            max_target_end = start + eff_max
            if video_duration > 0:
                max_target_end = min(max_target_end, video_duration)

            snapped_end: float | None = None
            if transcript_segments:
                candidates = [
                    s.end_seconds
                    for s in transcript_segments
                    if min_target_end <= s.end_seconds <= max_target_end
                ]
                if candidates:
                    snapped_end = min(candidates)

            if snapped_end is not None:
                end = snapped_end
            else:
                end = min_target_end
                if video_duration > 0 and end > video_duration:
                    end = video_duration
                    start = max(0.0, end - eff_min)

        # 2. Strictly enforce maximum duration (never allow runaway clips past max_duration)
        if end - start > eff_max:
            min_target_end = start + eff_min
            max_target_end = start + eff_max
            if video_duration > 0:
                max_target_end = min(max_target_end, video_duration)

            snapped_end = None
            if transcript_segments:
                candidates = [
                    s.end_seconds
                    for s in transcript_segments
                    if min_target_end <= s.end_seconds <= max_target_end
                ]
                if candidates:
                    snapped_end = max(candidates)

            end = snapped_end if snapped_end is not None else max_target_end

        if video_duration > 0:
            end = min(end, video_duration)
        if end <= start + 3.0:
            continue

        # Skip near-identical overlapping selections (>65% overlap with an already kept clip)
        is_duplicate = False
        for prev_start, prev_end in seen_ranges:
            overlap = max(0.0, min(end, prev_end) - max(start, prev_start))
            shorter = min(end - start, prev_end - prev_start)
            if shorter > 0 and (overlap / shorter) > 0.65:
                is_duplicate = True
                break
        if is_duplicate:
            continue

        seen_ranges.append((start, end))
        cleaned_title = clip.clip_title.strip() or f"Viral Clip {len(valid) + 1}"
        raw_hook = (clip.hook_text or "").strip().strip('"\'“”')
        raw_hook = re.sub(r"\s+", " ", raw_hook).strip()
        if not raw_hook:
            # Auto-derive a punchy top hook banner cleanly from clip_title when omitted
            derived = re.sub(r"^(?:clip\s*#?\d+[:\-\s]*|#\d+[:\-\s]*)", "", cleaned_title, flags=re.IGNORECASE).strip()
            raw_hook = derived.rstrip(".") or cleaned_title
        valid.append(
            ViralClip(
                clip_title=cleaned_title,
                hook_text=raw_hook[:110],
                start_seconds=round(start, 2),
                end_seconds=round(end, 2),
                virality_score=max(1, min(10, int(clip.virality_score))),
                reason=clip.reason.strip() or "Strong hook and standalone payoff.",
            )
        )

    valid.sort(key=lambda c: c.virality_score, reverse=True)
    return valid[:clip_count]


def _sleep_cancelable(seconds: float, cancel_event: threading.Event | None) -> None:
    if cancel_event is None:
        time.sleep(seconds)
        return
    if cancel_event.wait(timeout=seconds):
        raise JobCancelledError("Cancelled by user.")


def _check_cancelled(cancel_event: threading.Event | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise JobCancelledError("Cancelled by user.")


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
    prompt_preset: str = DEFAULT_PROMPT_PRESET,
    custom_prompt: str = "",
    transcript_segments: list[TranscriptSegment] | None = None,
    max_retries: int = 2,
    base_backoff_seconds: float = 4.0,
    fallback_models: tuple[str, ...] | None = None,
    status_callback: Callable[[str], None] | None = None,
    usage_callback: Callable[[GeminiUsageMetadata], None] | None = None,
    cancel_event: threading.Event | None = None,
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
        prompt_preset=prompt_preset,
        custom_prompt=custom_prompt,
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
            _check_cancelled(cancel_event)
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
                _check_cancelled(cancel_event)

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
                    min_duration=min_duration,
                    max_duration=max_duration,
                    transcript_segments=transcript_segments,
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
                    _sleep_cancelable(delay, cancel_event)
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


# ---------------------------------------------------------------------------
# Local AI Provider: Ollama (Zero API Limits, 100% Local Structured JSON)
# ---------------------------------------------------------------------------
def _prepare_local_transcript(transcript_text: str, max_chars: int = 24000) -> str:
    """Keep transcript within comfortable local-LLM context limits without losing start/middle/end."""
    cleaned = transcript_text.strip()
    if len(cleaned) <= max_chars:
        return cleaned
    lines = [ln for ln in cleaned.splitlines() if ln.strip()]
    if not lines:
        return cleaned[:max_chars]
    # Sample evenly across the whole video so 3B/4B local models stay fast and cover the entire timeline
    step = max(1, len(lines) // 260)
    sampled = lines[::step]
    joined = "\n".join(sampled)
    return joined[:max_chars]


def _extract_json_block(raw_text: str) -> str:
    """Extract raw JSON object even if a local LLM wraps it in markdown fences."""
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    start_idx = text.find("{")
    end_idx = text.rfind("}")
    if start_idx != -1 and end_idx != -1 and end_idx > start_idx:
        return text[start_idx : end_idx + 1]
    return text


def _is_thinking_ollama_model(model_name: str) -> bool:
    """Detect reasoning/thinking local model families (e.g., qwen3, deepseek-r1) that need think=False for JSON."""
    lower = model_name.lower()
    return any(tok in lower for tok in ("qwen3", "deepseek-r1", "qwq", "gpt-oss", "thinking"))


def _compute_dynamic_num_ctx(prompt_text: str) -> int:
    """Size Ollama KV-cache cleanly to the transcript so 1.7B-4B models stay inside 4GB VRAM."""
    estimated_tokens = (len(prompt_text) // 3) + 1600
    for bucket in (4096, 6144, 8192, 12288):
        if estimated_tokens <= bucket:
            return bucket
    return 12288


def find_viral_clips_ollama(
    title: str,
    duration_seconds: float,
    transcript_text: str,
    heatmap_peaks: list[HeatmapPeak] | None = None,
    model: str = DEFAULT_OLLAMA_MODEL,
    base_url: str = DEFAULT_OLLAMA_URL,
    clip_count: int = 3,
    min_duration: int = DEFAULT_MIN_DURATION,
    max_duration: int = DEFAULT_MAX_DURATION,
    prompt_preset: str = DEFAULT_PROMPT_PRESET,
    custom_prompt: str = "",
    transcript_segments: list[TranscriptSegment] | None = None,
    status_callback: Callable[[str], None] | None = None,
    usage_callback: Callable[[GeminiUsageMetadata], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> list[ViralClip]:
    """
    Stage 2 (Local AI): Select viral highlights using a local Ollama model with strict JSON schema.

    Disables thinking tokens for reasoning models (e.g., qwen3 / deepseek-r1), caps output length,
    and sizes num_ctx dynamically to fit 4GB+ GPUs cleanly.
    """
    _check_cancelled(cancel_event)
    if not transcript_text.strip():
        raise ValueError("Transcript is empty; cannot analyze viral moments.")

    target_url = base_url.rstrip("/")
    local_transcript = _prepare_local_transcript(transcript_text)
    prompt = _build_prompt(
        title=title,
        duration_seconds=duration_seconds,
        transcript_text=local_transcript,
        clip_count=clip_count,
        min_duration=min_duration,
        max_duration=max_duration,
        heatmap_peaks=heatmap_peaks,
        prompt_preset=prompt_preset,
        custom_prompt=custom_prompt,
    )
    prompt += (
        "\nReturn ONLY valid JSON matching the schema with top-level key `clips` "
        "(an array of objects with clip_title, hook_text, start_seconds, end_seconds, virality_score, reason)."
    )

    dynamic_ctx = _compute_dynamic_num_ctx(prompt)
    disable_think = _is_thinking_ollama_model(model)
    if status_callback:
        mode_note = f"ctx={dynamic_ctx}" + (", fast/no-think" if disable_think else "")
        status_callback(f"Running local AI analysis with Ollama ({model}, {mode_note})...")

    payload: dict[str, object] = {
        "model": model,
        "messages": [
            {
                "role": "system",
                "content": (
                    "You are a viral short-form video editor. Always respond with valid JSON matching "
                    "the exact requested schema."
                ),
            },
            {"role": "user", "content": prompt},
        ],
        "stream": False,
        "format": ViralHighlightsResponse.model_json_schema(),
        "options": {
            "temperature": 0.3,
            "num_ctx": dynamic_ctx,
            "num_predict": 1024,
        },
    }
    if disable_think:
        payload["think"] = False

    def _send_request(req_payload: dict[str, object]) -> requests.Response:
        # Run HTTP request in a daemon thread so cancel_event can abort waiting immediately
        result_box: dict[str, object] = {}

        def _do_post() -> None:
            try:
                result_box["resp"] = requests.post(f"{target_url}/api/chat", json=req_payload, timeout=300)
            except Exception as err:
                result_box["err"] = err

        t = threading.Thread(target=_do_post, daemon=True)
        t.start()
        while t.is_alive():
            if cancel_event is not None and cancel_event.is_set():
                raise JobCancelledError("Cancelled by user.")
            t.join(timeout=0.15)
        if "err" in result_box:
            raise result_box["err"]  # type: ignore[misc]
        return result_box["resp"]  # type: ignore[return-value]

    try:
        resp = _send_request(payload)
        # Fallback if an older Ollama server rejects the `think` top-level parameter with HTTP 400
        if resp.status_code == 400 and "think" in payload:
            fallback_payload = {k: v for k, v in payload.items() if k != "think"}
            resp = _send_request(fallback_payload)
    except JobCancelledError:
        raise
    except requests.ConnectionError as exc:
        raise RuntimeError(
            f"Could not connect to local Ollama at {target_url}. "
            "Make sure Ollama is running (or switch to Offline Smart mode in the sidebar)."
        ) from exc
    except requests.Timeout as exc:
        raise RuntimeError(
            f"Local Ollama model '{model}' timed out. Try a faster model like qwen3:1.7b / llama3.2:3b or Offline Smart mode."
        ) from exc

    _check_cancelled(cancel_event)

    if resp.status_code == 404:
        raise RuntimeError(
            f"Ollama model '{model}' is not installed locally yet. "
            f"Click 'Pull Model' in the sidebar or run `ollama pull {model}`."
        )
    if resp.status_code != 200:
        raise RuntimeError(f"Ollama returned HTTP {resp.status_code}: {resp.text[:300]}")

    body = resp.json()
    content = str((body.get("message") or {}).get("content") or "").strip()
    if not content:
        raise RuntimeError(f"Ollama ({model}) returned an empty response.")

    try:
        parsed = ViralHighlightsResponse.model_validate_json(_extract_json_block(content))
    except Exception:
        # Attempt tolerant JSON dict parsing if model wrapped clips slightly differently
        raw_obj = json.loads(_extract_json_block(content))
        if isinstance(raw_obj, list):
            parsed = ViralHighlightsResponse.model_validate({"clips": raw_obj})
        else:
            parsed = ViralHighlightsResponse.model_validate(raw_obj)

    sanitized = _sanitize_clips(
        clips=parsed.clips,
        video_duration=duration_seconds,
        clip_count=clip_count,
        min_duration=min_duration,
        max_duration=max_duration,
        transcript_segments=transcript_segments,
    )
    if not sanitized:
        raise RuntimeError(
            f"Local Ollama model '{model}' returned clips outside the video duration ({duration_seconds:.1f}s)."
        )

    if usage_callback:
        prompt_toks = int(body.get("prompt_eval_count") or 0)
        output_toks = int(body.get("eval_count") or 0)
        usage_callback(
            GeminiUsageMetadata(
                model=f"ollama/{model}",
                prompt_tokens=prompt_toks,
                output_tokens=output_toks,
                total_tokens=prompt_toks + output_toks,
            )
        )

    logger.info("Ollama (%s) selected %d valid viral clips.", model, len(sanitized))
    return sanitized


# ---------------------------------------------------------------------------
# Zero-LLM Offline Provider: YouTube Heatmap + Transcript Hook Scoring
# ---------------------------------------------------------------------------
_HOOK_WORDS = (
    "wait",
    "never",
    "secret",
    "crazy",
    "insane",
    "actually",
    "why",
    "how",
    "stop",
    "mistake",
    "truth",
    "shocking",
    "best",
    "worst",
    "million",
    "broke",
    "impossible",
    "finally",
)


_STOPWORDS = frozenset(
    {
        "the", "and", "for", "with", "that", "this", "from", "about", "into", "only", "pick", "find",
        "clips", "clip", "video", "videos", "moment", "moments", "scene", "scenes", "focus", "where",
        "they", "them", "their", "have", "just", "make", "more", "most", "really", "very", "good",
        "great", "best", "want", "when", "what", "should", "must", "keep", "give", "using", "short",
        "shorts", "skip", "avoid", "ignore", "without", "dont", "don", "not", "end", "start",
    }
)


def _parse_custom_prompt_keywords(custom_prompt: str) -> tuple[list[str], list[str]]:
    """Extract positive focus keywords and negative (skip/avoid/ignore) keywords for Offline Smart mode."""
    cleaned = (custom_prompt or "").strip().lower()
    if not cleaned:
        return [], []

    avoid_words: list[str] = []
    # Match phrases following skip/avoid/ignore/no (up to punctuation or clause break)
    for m in re.finditer(r"\b(?:skip|avoid|ignore|no|without)\s+([a-z0-9\s/-]{2,40})", cleaned):
        clause = re.split(r"[.,;!?]|\b(?:and\s+focus|but|instead)\b", m.group(1))[0]
        for tok in re.findall(r"[a-z0-9]{3,}", clause):
            if tok not in _STOPWORDS and tok not in avoid_words:
                avoid_words.append(tok)

    positive_words: list[str] = []
    for tok in re.findall(r"[a-z0-9]{3,}", cleaned):
        if tok not in _STOPWORDS and tok not in avoid_words and tok not in positive_words:
            positive_words.append(tok)

    return positive_words[:16], avoid_words[:10]


def _score_window_text(
    text: str,
    boost_words: tuple[str, ...] = (),
    custom_positive: list[str] | None = None,
    custom_avoid: list[str] | None = None,
) -> float:
    lower = text.lower()
    score = 0.0
    score += min(3.0, text.count("?") * 1.2 + text.count("!") * 1.1)
    for kw in _HOOK_WORDS:
        if kw in lower:
            score += 0.45
    for kw in boost_words:
        if kw in lower:
            score += 0.70
    for kw in custom_positive or ():
        if kw in lower:
            score += 1.35
    for kw in custom_avoid or ():
        if kw in lower:
            score -= 1.80
    word_count = len(text.split())
    if 65 <= word_count <= 170:
        score += 1.2
    return score


def _make_offline_title(text: str, fallback_idx: int) -> str:
    cleaned = re.sub(r"\[[^\]]+\]", "", text).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    first_sentence = re.split(r"[.!?]", cleaned)[0].strip()
    words = (first_sentence or cleaned).split()
    if not words:
        return f"Viral Highlight #{fallback_idx}"
    snippet = " ".join(words[:7]).strip(" ,;:-")
    if len(words) > 7:
        snippet += "..."
    return snippet[:1].upper() + snippet[1:]


def find_viral_clips_offline(
    title: str,
    duration_seconds: float,
    transcript_segments: list[TranscriptSegment],
    heatmap_peaks: list[HeatmapPeak] | None = None,
    clip_count: int = 3,
    min_duration: int = DEFAULT_MIN_DURATION,
    max_duration: int = DEFAULT_MAX_DURATION,
    prompt_preset: str = DEFAULT_PROMPT_PRESET,
    custom_prompt: str = "",
    status_callback: Callable[[str], None] | None = None,
) -> list[ViralClip]:
    """
    Stage 2 (100% Offline, Zero LLM): Combine YouTube 'Most Replayed' heatmap peaks with
    scenario-preset + custom-prompt keyword scoring & clean speech boundary snapping.
    """
    preset = PROMPT_PRESETS.get((prompt_preset or DEFAULT_PROMPT_PRESET).strip().lower(), PROMPT_PRESETS[DEFAULT_PROMPT_PRESET])
    custom_pos, custom_avoid = _parse_custom_prompt_keywords(custom_prompt)

    if status_callback:
        note = f"Offline {preset.label}" + (f" + {len(custom_pos)} custom cues" if custom_pos else "")
        status_callback(f"Scoring viral moments locally ({note})...")

    target_dur = max(12.0, min(float(max_duration), (float(min_duration) + float(max_duration)) / 2.0))
    total_dur = max(duration_seconds, transcript_segments[-1].end_seconds if transcript_segments else target_dur)
    effective_target = min(target_dur, total_dur)

    def _snap_to_segment(target_start: float, desired_len: float) -> tuple[float, float, str]:
        clamped_start = max(0.0, min(target_start, max(0.0, total_dur - desired_len)))
        clamped_end = min(total_dur, clamped_start + desired_len)
        if not transcript_segments:
            return round(clamped_start, 2), round(clamped_end, 2), title

        # Snap start to nearest transcript block start within +/- 6s so we never start mid-word
        best_start_seg = min(transcript_segments, key=lambda s: abs(s.start_seconds - clamped_start))
        if abs(best_start_seg.start_seconds - clamped_start) <= 6.0:
            clamped_start = best_start_seg.start_seconds

        # Snap end to a clean block boundary within [min_duration, max_duration]
        ideal_end = min(total_dur, clamped_start + desired_len)
        min_end = min(total_dur, clamped_start + float(min_duration))
        max_end = min(total_dur, clamped_start + float(max_duration))
        in_range = [s for s in transcript_segments if min_end <= s.end_seconds <= max_end]
        if in_range:
            best_end_seg = min(in_range, key=lambda s: abs(s.end_seconds - ideal_end))
            clamped_end = best_end_seg.end_seconds
        else:
            clamped_end = min(total_dur, max(min_end, ideal_end))

        window_text = " ".join(
            s.text for s in transcript_segments if s.end_seconds > clamped_start + 0.05 and s.start_seconds < clamped_end - 0.05
        ).strip()
        return round(clamped_start, 2), round(clamped_end, 2), window_text or title

    scored_candidates: list[tuple[float, float, float, str, str]] = []

    # 1. Seed candidates around YouTube 'Most Replayed' heatmap peaks (highest engagement signal)
    for peak in heatmap_peaks or []:
        lead_in = max(0.0, peak.start_seconds - effective_target * 0.28)
        s_t, e_t, w_text = _snap_to_segment(lead_in, effective_target)
        hook_bonus = _score_window_text(
            w_text,
            boost_words=preset.offline_boost_words,
            custom_positive=custom_pos,
            custom_avoid=custom_avoid,
        )
        total_score = peak.intensity * preset.heatmap_weight + min(2.5, max(-2.0, hook_bonus * 0.4))
        reason = (
            f"Centered on a YouTube Most Replayed peak ({int(peak.intensity * 100)}% replay intensity) "
            f"scored for {preset.label}."
        )
        scored_candidates.append((total_score, s_t, e_t, w_text, reason))

    # 2. Sliding transcript windows across the whole video (ensures great picks even without heatmap)
    if transcript_segments and total_dur > 5.0:
        stride = max(15.0, effective_target * 0.55)
        cursor = 0.0
        while cursor < max(1.0, total_dur - 8.0):
            s_t, e_t, w_text = _snap_to_segment(cursor, effective_target)
            if e_t - s_t >= min(8.0, total_dur):
                hook_score = _score_window_text(
                    w_text,
                    boost_words=preset.offline_boost_words,
                    custom_positive=custom_pos,
                    custom_avoid=custom_avoid,
                )
                reason = (
                    f"Matched {preset.label} cues and spoken hook pacing from the local transcript."
                    if not custom_pos
                    else f"Matched custom direction & {preset.label} cues from the local transcript."
                )
                scored_candidates.append((4.5 + min(5.0, max(-2.5, hook_score * 0.85)), s_t, e_t, w_text, reason))
            cursor += stride
            if cursor + 8.0 >= total_dur and scored_candidates:
                break

    if not scored_candidates:
        s_t, e_t = 0.0, round(min(total_dur, effective_target), 2)
        scored_candidates.append((7.0, s_t, e_t, title, "Opening segment selected cleanly from video start."))

    scored_candidates.sort(key=lambda item: item[0], reverse=True)

    selected: list[ViralClip] = []
    for raw_score, s_t, e_t, w_text, reason in scored_candidates:
        if len(selected) >= clip_count:
            break
        # Avoid overlapping picks
        overlaps = False
        for existing in selected:
            ov = max(0.0, min(e_t, existing.end_seconds) - max(s_t, existing.start_seconds))
            shorter = min(e_t - s_t, existing.end_seconds - existing.start_seconds)
            if shorter > 0 and (ov / shorter) > 0.35:
                overlaps = True
                break
        if overlaps:
            continue

        virality_int = max(5, min(10, int(round(raw_score))))
        selected.append(
            ViralClip(
                clip_title=_make_offline_title(w_text, len(selected) + 1),
                start_seconds=s_t,
                end_seconds=e_t,
                virality_score=virality_int,
                reason=reason,
            )
        )

    return _sanitize_clips(
        clips=selected,
        video_duration=total_dur,
        clip_count=clip_count,
        min_duration=min_duration,
        max_duration=max_duration,
        transcript_segments=transcript_segments,
    )
