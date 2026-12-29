"""Stage 5: Convert word-level timestamps & optional top hook banner into styled .ass subtitles."""

from __future__ import annotations

import textwrap
from dataclasses import dataclass
from pathlib import Path

from src.config import (
    CAPTION_PRESETS,
    DEFAULT_CAPTION_PRESET,
    DEFAULT_CAPTION_SCALE,
    DEFAULT_HOOK_SCALE,
    DEFAULT_HOOK_STYLE,
    DEFAULT_HOOK_Y,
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


@dataclass(frozen=True)
class TimedHookBanner:
    """A single independently timed & positioned Hook Banner on the timeline."""

    text: str
    start_seconds: float
    end_seconds: float
    style: str = DEFAULT_HOOK_STYLE
    y: float = DEFAULT_HOOK_Y
    scale: float = DEFAULT_HOOK_SCALE


@dataclass(frozen=True)
class TimedCaptionBlock:
    """A single draggable, trimmable, editable caption phrase block on the timeline."""

    text: str
    start_seconds: float
    end_seconds: float
    words: list[WordTimestamp] | None = None
    y: float | None = None
    scale: float | None = None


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


def _wrap_hook_lines(text: str, max_chars: int = 24) -> str:
    """Wrap a top hook banner into 1-3 balanced lines joined by ASS line break `\\N`."""
    cleaned = " ".join(text.strip().split())
    if not cleaned:
        return ""
    lines = textwrap.wrap(cleaned, width=max_chars, break_long_words=False, break_on_hyphens=False)
    return r"\N".join(escape_ass_text(line) for line in lines[:3])


def remap_words_for_timeline(
    words: list[WordTimestamp],
    main_slices: list[tuple[float, float, float]],
) -> list[WordTimestamp]:
    """
    Remap Whisper word timestamps from original `raw_clip.mp4` coordinates onto a
    split/reordered/stitched timeline.

    Each tuple in `main_slices` is `(src_trim_start, src_trim_end, output_timeline_start)`.
    Words outside all kept slices (e.g., deleted middle cuts) are dropped automatically.
    """
    if not words or not main_slices:
        return []

    remapped: list[WordTimestamp] = []
    for src_s, src_e, out_start in main_slices:
        slice_len = max(0.0, src_e - src_s)
        if slice_len <= 0.05:
            continue
        for w in words:
            mid = 0.5 * (w.start + w.end)
            if src_s - 0.03 <= mid <= src_e + 0.03:
                rel_s = max(0.0, w.start - src_s)
                rel_e = min(slice_len, max(rel_s + 0.04, w.end - src_s))
                remapped.append(
                    WordTimestamp(
                        word=w.word,
                        start=round(out_start + rel_s, 3),
                        end=round(out_start + rel_e, 3),
                        probability=w.probability,
                    )
                )

    remapped.sort(key=lambda item: item.start)
    return remapped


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


def _build_hook_style_line(
    font_name: str,
    hook_style: str,
    hook_scale: float,
    style_name: str = "Hook",
) -> str:
    """Build an ASS `[V4+ Styles]` definition for a Top Hook Banner style."""
    mode = (hook_style or DEFAULT_HOOK_STYLE).strip().lower()
    scale = max(0.65, min(1.55, float(hook_scale)))
    font_size = max(32, int(round(56 * scale)))

    if mode == "dark":
        # Dark charcoal opaque pill box with warm parchment text
        primary = hex_to_ass_color("#FAF6E9", alpha=0)
        box_fill = hex_to_ass_color("#181715", alpha=24)
        back = hex_to_ass_color("#000000", alpha=128)
        border_style = 3
        outline = round(18.0 * scale, 1)
        shadow = 0.0
    elif mode == "highlight":
        # High-contrast bright yellow bar with bold dark text
        primary = hex_to_ass_color("#141414", alpha=0)
        box_fill = hex_to_ass_color("#FFE500", alpha=0)
        back = hex_to_ass_color("#000000", alpha=140)
        border_style = 3
        outline = round(16.0 * scale, 1)
        shadow = 0.0
    elif mode == "bold":
        # Clean floating bold white viral headline with thick crisp black outline & shadow
        primary = hex_to_ass_color("#FFFFFF", alpha=0)
        box_fill = hex_to_ass_color("#000000", alpha=0)
        back = hex_to_ass_color("#000000", alpha=96)
        border_style = 1
        outline = round(6.5 * scale, 1)
        shadow = round(3.0 * scale, 1)
    else:
        # Default "pill": crisp warm white opaque box with dark charcoal bold text
        primary = hex_to_ass_color("#181715", alpha=0)
        box_fill = hex_to_ass_color("#FFFDF6", alpha=14)
        back = hex_to_ass_color("#000000", alpha=120)
        border_style = 3
        outline = round(18.0 * scale, 1)
        shadow = 0.0

    return (
        f"Style: {style_name},{font_name},{font_size},{primary},{primary},{box_fill},{back},"
        f"-1,0,0,0,100,100,0,0,{border_style},{outline:.1f},{shadow:.1f},5,70,70,80,1"
    )


def _synthesize_block_words(
    text: str,
    start_seconds: float,
    end_seconds: float,
    existing_words: list[WordTimestamp] | None = None,
) -> list[WordTimestamp]:
    """Return usable per-word timestamps for a TimedCaptionBlock."""
    tokens = [t for t in text.strip().split() if t]
    if not tokens:
        return []
    s = max(0.0, float(start_seconds))
    e = max(s + 0.1, float(end_seconds))

    if existing_words and len(existing_words) == len(tokens):
        out: list[WordTimestamp] = []
        for tok, w in zip(tokens, existing_words):
            ws = max(s, min(e - 0.04, float(w.start)))
            we = max(ws + 0.04, min(e, float(w.end)))
            out.append(WordTimestamp(word=tok, start=ws, end=we, probability=w.probability))
        return out

    step = (e - s) / len(tokens)
    return [
        WordTimestamp(
            word=tok,
            start=round(s + idx * step, 3),
            end=round(s + (idx + 1) * step, 3),
            probability=1.0,
        )
        for idx, tok in enumerate(tokens)
    ]


def build_ass_content(
    words: list[WordTimestamp],
    preset: CaptionStylePreset | None = None,
    play_res_x: int = OUTPUT_WIDTH,
    play_res_y: int = OUTPUT_HEIGHT,
    caption_enabled: bool = True,
    caption_position_y: float | None = None,
    caption_scale: float = DEFAULT_CAPTION_SCALE,
    hook_enabled: bool = False,
    hook_text: str = "",
    hook_style: str = DEFAULT_HOOK_STYLE,
    hook_y: float = DEFAULT_HOOK_Y,
    hook_scale: float = DEFAULT_HOOK_SCALE,
    clip_duration: float | None = None,
    time_offset: float = 0.0,
    hook_spans: list[tuple[float, float]] | None = None,
    hook_items: list[TimedHookBanner] | None = None,
    caption_items: list[TimedCaptionBlock] | None = None,
) -> str:
    """
    Generate complete Advanced SubStation Alpha (.ass) subtitle text for 1080x1920 video.

    Supports both legacy auto-chunked captions + persistent top hook AND full timeline-level
    multi-item `hook_items` and editable/draggable `caption_items` anywhere on the video.
    """
    style = preset or CAPTION_PRESETS[DEFAULT_CAPTION_PRESET]
    cap_scale = max(0.65, min(1.55, float(caption_scale)))
    font_size = max(28, int(round(style.font_size * cap_scale)))
    outline_w = round(style.outline_width * cap_scale, 1)
    shadow_d = round(style.shadow_depth * cap_scale, 1)

    primary_ass = hex_to_ass_color(style.primary_color_hex, alpha=0)
    highlight_ass = hex_to_ass_color(style.highlight_color_hex, alpha=0)
    outline_ass = hex_to_ass_color(style.outline_color_hex, alpha=0)
    shadow_ass = hex_to_ass_color(style.shadow_color_hex, alpha=96)

    # Exact center-aligned positioning when caption_position_y is specified (matches React preview 1:1)
    use_custom_pos = caption_position_y is not None
    cap_alignment = 5 if use_custom_pos else 2
    cap_pos_tag = ""
    if use_custom_pos:
        clamped_y = max(0.12, min(0.92, float(caption_position_y)))
        cap_y_px = int(round(clamped_y * play_res_y))
        cap_pos_tag = f"{{\\an5\\pos({play_res_x // 2},{cap_y_px})}}"

    hook_style_lines = [
        _build_hook_style_line(style.font_name, hook_style, hook_scale, "Hook"),
        _build_hook_style_line(style.font_name, "pill", 1.0, "Hook_pill"),
        _build_hook_style_line(style.font_name, "dark", 1.0, "Hook_dark"),
        _build_hook_style_line(style.font_name, "highlight", 1.0, "Hook_highlight"),
        _build_hook_style_line(style.font_name, "bold", 1.0, "Hook_bold"),
    ]

    header = f"""[Script Info]
Title: Clipdot Auto-Captions
ScriptType: v4.00+
WrapStyle: 2
ScaledBorderAndShadow: yes
PlayResX: {play_res_x}
PlayResY: {play_res_y}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{style.font_name},{font_size},{primary_ass},{highlight_ass},{outline_ass},{shadow_ass},-1,0,0,0,100,100,0,0,1,{outline_w:.1f},{shadow_d:.1f},{cap_alignment},{style.margin_lr},{style.margin_lr},{style.margin_v},1
{chr(10).join(hook_style_lines)}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

    events: list[str] = []
    offset = max(0.0, float(time_offset))

    # Layer 1: Multi-item timed Hook Banners (preferred) OR legacy single persistent hook
    if hook_items is not None:
        for h_item in sorted(hook_items, key=lambda x: x.start_seconds):
            wrapped = _wrap_hook_lines(h_item.text, max_chars=24)
            s_t = max(0.0, float(h_item.start_seconds))
            e_t = float(h_item.end_seconds)
            if not wrapped or e_t <= s_t + 0.05:
                continue
            mode = (h_item.style or DEFAULT_HOOK_STYLE).strip().lower()
            if mode not in ("pill", "dark", "highlight", "bold"):
                mode = "pill"
            clamped_y = max(0.06, min(0.88, float(h_item.y)))
            y_px = int(round(clamped_y * play_res_y))
            sc_pct = int(round(max(0.65, min(1.55, float(h_item.scale))) * 100))
            events.append(
                f"Dialogue: 1,{format_ass_time(s_t)},{format_ass_time(e_t)},"
                f"Hook_{mode},,0,0,0,,{{\\an5\\pos({play_res_x // 2},{y_px})\\fscx{sc_pct}\\fscy{sc_pct}}}{wrapped}"
            )
    else:
        cleaned_hook = (hook_text or "").strip()
        if hook_enabled and cleaned_hook:
            clamped_hook_y = max(0.06, min(0.88, float(hook_y)))
            hook_y_px = int(round(clamped_hook_y * play_res_y))
            wrapped_hook = _wrap_hook_lines(cleaned_hook, max_chars=24)
            if wrapped_hook:
                if hook_spans:
                    merged_spans: list[tuple[float, float]] = []
                    for raw_s, raw_e in sorted(hook_spans):
                        if raw_e <= raw_s + 0.05:
                            continue
                        if merged_spans and raw_s <= merged_spans[-1][1] + 0.05:
                            merged_spans[-1] = (merged_spans[-1][0], max(merged_spans[-1][1], raw_e))
                        else:
                            merged_spans.append((raw_s, raw_e))
                    for span_s, span_e in merged_spans:
                        events.append(
                            f"Dialogue: 1,{format_ass_time(span_s)},{format_ass_time(span_e)},"
                            f"Hook,,0,0,0,,{{\\an5\\pos({play_res_x // 2},{hook_y_px})}}{wrapped_hook}"
                        )
                else:
                    max_word_end = words[-1].end if words else 0.0
                    banner_len = max(
                        float(clip_duration or 0.0),
                        max_word_end + 1.0,
                        60.0 if clip_duration is None else 0.5,
                    )
                    banner_start = offset
                    banner_end = offset + banner_len
                    events.append(
                        f"Dialogue: 1,{format_ass_time(banner_start)},{format_ass_time(banner_end)},"
                        f"Hook,,0,0,0,,{{\\an5\\pos({play_res_x // 2},{hook_y_px})}}{wrapped_hook}"
                    )

    # Layer 0: Custom/edited timeline Caption Blocks (when provided) OR auto-chunked Whisper words
    if caption_items is not None:
        if caption_enabled:
            sorted_blocks = sorted(caption_items, key=lambda b: b.start_seconds)
            for blk_idx, blk in enumerate(sorted_blocks):
                blk_words = _synthesize_block_words(
                    blk.text, blk.start_seconds, blk.end_seconds, blk.words
                )
                if not blk_words:
                    continue
                next_blk_start = (
                    sorted_blocks[blk_idx + 1].start_seconds
                    if blk_idx + 1 < len(sorted_blocks)
                    else None
                )
                blk_y = blk.y if blk.y is not None else (caption_position_y if use_custom_pos else 0.78)
                blk_y_px = int(round(max(0.12, min(0.92, float(blk_y))) * play_res_y))
                blk_scale_ratio = (
                    max(0.65, min(1.55, float(blk.scale))) / cap_scale
                    if blk.scale is not None
                    else 1.0
                )
                base_sc = int(round(blk_scale_ratio * 100))
                active_sc = int(round(blk_scale_ratio * 106))
                blk_pos_tag = (
                    f"{{\\an5\\pos({play_res_x // 2},{blk_y_px})\\fscx{base_sc}\\fscy{base_sc}}}"
                )
                display_tokens = [
                    escape_ass_text(w.word.upper() if style.uppercase else w.word) for w in blk_words
                ]

                if not style.active_word_highlight:
                    s_t = max(0.0, float(blk.start_seconds))
                    e_t = max(s_t + 0.08, float(blk.end_seconds))
                    if next_blk_start is not None and e_t > next_blk_start:
                        e_t = max(s_t + 0.04, next_blk_start)
                    events.append(
                        f"Dialogue: 0,{format_ass_time(s_t)},{format_ass_time(e_t)},"
                        f"Default,,0,0,0,,{blk_pos_tag}{' '.join(display_tokens)}"
                    )
                    continue

                for word_idx, w in enumerate(blk_words):
                    w_start = w.start
                    if word_idx + 1 < len(blk_words):
                        w_end = max(w.end, blk_words[word_idx + 1].start)
                    else:
                        w_end = max(w.end, float(blk.end_seconds))
                        if next_blk_start is not None and w_end > next_blk_start:
                            w_end = max(w_start + 0.04, next_blk_start)
                    if w_end <= w_start:
                        w_end = w_start + 0.04

                    styled_parts: list[str] = []
                    for idx, tok in enumerate(display_tokens):
                        if idx == word_idx:
                            styled_parts.append(
                                f"{{\\c{highlight_ass}\\fscx{active_sc}\\fscy{active_sc}}}{tok}"
                                f"{{\\c{primary_ass}\\fscx{base_sc}\\fscy{base_sc}}}"
                            )
                        else:
                            styled_parts.append(tok)
                    events.append(
                        f"Dialogue: 0,{format_ass_time(w_start)},{format_ass_time(w_end)},"
                        f"Default,,0,0,0,,{blk_pos_tag}{' '.join(styled_parts)}"
                    )
    elif caption_enabled and words:
        chunks = group_words_into_chunks(
            words=words,
            max_words=style.max_words_per_chunk,
            max_chars=style.max_chars_per_chunk,
        )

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
                    f"Dialogue: 0,{format_ass_time(start_t + offset)},{format_ass_time(end_t + offset)},"
                    f"Default,,0,0,0,,{cap_pos_tag}{text_line}"
                )
                continue

            # Emit one non-overlapping Dialogue event per active word in the chunk
            for word_idx, w in enumerate(chunk.words):
                w_start = w.start
                if word_idx + 1 < len(chunk.words):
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
                    f"Dialogue: 0,{format_ass_time(w_start + offset)},{format_ass_time(w_end + offset)},"
                    f"Default,,0,0,0,,{cap_pos_tag}{line_text}"
                )

    return header + "\n".join(events) + "\n"


def generate_ass_file(
    words: list[WordTimestamp],
    output_path: Path,
    preset_name: str = DEFAULT_CAPTION_PRESET,
    caption_enabled: bool = True,
    caption_position_y: float | None = None,
    caption_scale: float = DEFAULT_CAPTION_SCALE,
    hook_enabled: bool = False,
    hook_text: str = "",
    hook_style: str = DEFAULT_HOOK_STYLE,
    hook_y: float = DEFAULT_HOOK_Y,
    hook_scale: float = DEFAULT_HOOK_SCALE,
    clip_duration: float | None = None,
    time_offset: float = 0.0,
    hook_spans: list[tuple[float, float]] | None = None,
    hook_items: list[TimedHookBanner] | None = None,
    caption_items: list[TimedCaptionBlock] | None = None,
) -> Path:
    """Write a styled .ass subtitle file (word captions + optional top hook banners) and return its Path."""
    preset = CAPTION_PRESETS.get(preset_name, CAPTION_PRESETS[DEFAULT_CAPTION_PRESET])
    output_path.parent.mkdir(parents=True, exist_ok=True)
    ass_text = build_ass_content(
        words=words,
        preset=preset,
        caption_enabled=caption_enabled,
        caption_position_y=caption_position_y,
        caption_scale=caption_scale,
        hook_enabled=hook_enabled,
        hook_text=hook_text,
        hook_style=hook_style,
        hook_y=hook_y,
        hook_scale=hook_scale,
        clip_duration=clip_duration,
        time_offset=time_offset,
        hook_spans=hook_spans,
        hook_items=hook_items,
        caption_items=caption_items,
    )
    output_path.write_text(ass_text, encoding="utf-8")
    return output_path
