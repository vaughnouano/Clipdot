"""Stage 5: Convert word-level timestamps into styled TikTok/Reels .ass subtitles."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from src.config import (
    CAPTION_PRESETS,
    DEFAULT_CAPTION_PRESET,
    OUTPUT_HEIGHT,
    OUTPUT_WIDTH,
    CaptionStylePreset,
)
from src.transcriber import WordTimestamp


@dataclass(frozen=True)
class CaptionChunk:
    """A punchy 2-4 word caption group displayed together on screen."""

    words: list[WordTimestamp]

    @property
    def start(self) -> float:
        return self.words[0].start

    @property
    def end(self) -> float:
        return self.words[-1].end


def hex_to_ass_color(hex_color: str, alpha: int = 0) -> str:
    """Convert `#RRGGBB` into ASS `&HAABBGGRR` color string."""
    cleaned = hex_color.strip().lstrip("#")
    if len(cleaned) != 6:
        raise ValueError(f"Expected 6-digit hex color (#RRGGBB), got: {hex_color!r}")
    r = int(cleaned[0:2], 16)
    g = int(cleaned[2:4], 16)
    b = int(cleaned[4:6], 16)
    a = max(0, min(255, alpha))
    return f"&H{a:02X}{b:02X}{g:02X}{r:02X}"


def format_ass_time(seconds: float) -> str:
    """Format seconds into ASS timestamp `H:MM:SS.cc` (centiseconds)."""
    total_cs = max(0, int(round(seconds * 100)))
    cs = total_cs % 100
    total_s = total_cs // 100
    secs = total_s % 60
    total_m = total_s // 60
    mins = total_m % 60
    hours = total_m // 60
    return f"{hours}:{mins:02d}:{secs:02d}.{cs:02d}"


def escape_ass_text(text: str) -> str:
    """Escape characters that have special meaning in ASS override blocks."""
    return (
        text.replace("\\", r"\\")
        .replace("{", r"\{")
        .replace("}", r"\}")
        .replace("\n", " ")
        .strip()
    )


def group_words_into_chunks(
    words: list[WordTimestamp],
    max_words: int = 3,
    max_chars: int = 22,
    pause_threshold: float = 0.55,
) -> list[CaptionChunk]:
    """
    Group word timestamps into punchy, readable 2-4 word chunks (<= max_chars).

    Splits cleanly on speech pauses, character limits, word count limits,
    and natural sentence-ending punctuation.
    """
    if not words:
        return []

    chunks: list[CaptionChunk] = []
    current: list[WordTimestamp] = []

    def _flush() -> None:
        nonlocal current
        if current:
            chunks.append(CaptionChunk(words=current))
            current = []

    for word in words:
        token = word.word.strip()
        if not token:
            continue

        if current:
            gap = word.start - current[-1].end
            projected_text = " ".join(w.word.strip() for w in current) + " " + token
            if (
                gap >= pause_threshold
                or len(current) >= max_words
                or len(projected_text) > max_chars
            ):
                _flush()

        current.append(word)

        # Break early after sentence-ending punctuation if we already have at least 2 words
        if len(current) >= 2 and token[-1] in ".!?":
            _flush()

    _flush()
    return chunks


def build_ass_content(
    words: list[WordTimestamp],
    preset: CaptionStylePreset | None = None,
    play_res_x: int = OUTPUT_WIDTH,
    play_res_y: int = OUTPUT_HEIGHT,
) -> str:
    """Generate complete Advanced SubStation Alpha (.ass) subtitle text for 1080x1920 video."""
    style = preset or CAPTION_PRESETS[DEFAULT_CAPTION_PRESET]

    primary_ass = hex_to_ass_color(style.primary_color_hex, alpha=0)
    highlight_ass = hex_to_ass_color(style.highlight_color_hex, alpha=0)
    outline_ass = hex_to_ass_color(style.outline_color_hex, alpha=0)
    shadow_ass = hex_to_ass_color(style.shadow_color_hex, alpha=96)

    header = f"""[Script Info]
Title: Clipdot Auto-Captions
ScriptType: v4.00+
WrapStyle: 2
ScaledBorderAndShadow: yes
PlayResX: {play_res_x}
PlayResY: {play_res_y}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{style.font_name},{style.font_size},{primary_ass},{highlight_ass},{outline_ass},{shadow_ass},-1,0,0,0,100,100,0,0,1,{style.outline_width:.1f},{style.shadow_depth:.1f},2,{style.margin_lr},{style.margin_lr},{style.margin_v},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

    chunks = group_words_into_chunks(
        words=words,
        max_words=style.max_words_per_chunk,
        max_chars=style.max_chars_per_chunk,
    )

    events: list[str] = []
    for chunk_idx, chunk in enumerate(chunks):
        next_chunk_start = chunks[chunk_idx + 1].start if chunk_idx + 1 < len(chunks) else None
        display_tokens = [
            escape_ass_text(w.word.upper() if style.uppercase else w.word) for w in chunk.words
        ]

        if not style.active_word_highlight or len(chunk.words) == 0:
            start_t = chunk.start
            end_t = max(start_t + 0.08, chunk.end)
            if next_chunk_start is not None and end_t > next_chunk_start:
                end_t = max(start_t + 0.04, next_chunk_start)
            text_line = " ".join(display_tokens)
            events.append(
                f"Dialogue: 0,{format_ass_time(start_t)},{format_ass_time(end_t)},Default,,0,0,0,,{text_line}"
            )
            continue

        # Emit one non-overlapping Dialogue event per active word in the chunk
        # so the spoken word highlights cleanly without flicker between words.
        for word_idx, w in enumerate(chunk.words):
            w_start = w.start
            if word_idx + 1 < len(chunk.words):
                # Bridge tiny inter-word silence cleanly until the next word begins
                next_word_start = chunk.words[word_idx + 1].start
                w_end = max(w.end, next_word_start)
            else:
                w_end = max(w.end, w_start + 0.12)
                if next_chunk_start is not None and w_end > next_chunk_start:
                    w_end = max(w_start + 0.04, next_chunk_start)

            if w_end <= w_start:
                w_end = w_start + 0.04

            styled_parts: list[str] = []
            for idx, tok in enumerate(display_tokens):
                if idx == word_idx:
                    styled_parts.append(
                        f"{{\\c{highlight_ass}\\fscx106\\fscy106}}{tok}{{\\c{primary_ass}\\fscx100\\fscy100}}"
                    )
                else:
                    styled_parts.append(tok)

            line_text = " ".join(styled_parts)
            events.append(
                f"Dialogue: 0,{format_ass_time(w_start)},{format_ass_time(w_end)},Default,,0,0,0,,{line_text}"
            )

    return header + "\n".join(events) + "\n"


def generate_ass_file(
    words: list[WordTimestamp],
    output_path: Path,
    preset_name: str = DEFAULT_CAPTION_PRESET,
) -> Path:
    """Write a styled .ass subtitle file to `output_path` and return its Path."""
    preset = CAPTION_PRESETS.get(preset_name, CAPTION_PRESETS[DEFAULT_CAPTION_PRESET])
    output_path.parent.mkdir(parents=True, exist_ok=True)
    ass_text = build_ass_content(words=words, preset=preset)
    output_path.write_text(ass_text, encoding="utf-8")
    return output_path
