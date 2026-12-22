"""Clipdot: 100% local Windows Streamlit web app for turning YouTube videos into 9:16 viral clips."""

from __future__ import annotations

import json
import logging
import shutil
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path

import streamlit as st

from src.config import (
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
from src.viral_finder import find_viral_clips

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("clipdot.app")


@dataclass
class RenderedClipResult:
    """Metadata and output file path for a finished 9:16 clip."""

    index: int
    clip_title: str
    start_seconds: float
    end_seconds: float
    virality_score: int
    reason: str
    file_path: str
    word_count: int
    encoder_used: str
    whisper_device_used: str


def _save_job_manifest(output_folder: Path, video_title: str, video_url: str, results: list[RenderedClipResult]) -> None:
    """Persist clip metadata alongside rendered MP4s in output/<video_slug>/."""
    manifest = {
        "video_title": video_title,
        "video_url": video_url,
        "clips": [asdict(r) for r in results],
    }
    (output_folder / "clips_metadata.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )


def _load_existing_output_jobs() -> list[dict]:
    """Read previously rendered clip sets from output/ for quick previewing."""
    jobs: list[dict] = []
    if not OUTPUT_DIR.exists():
        return jobs

    for manifest_path in sorted(
        OUTPUT_DIR.glob("*/clips_metadata.json"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    ):
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            clips = [c for c in data.get("clips", []) if Path(c.get("file_path", "")).exists()]
            if clips:
                jobs.append(
                    {
                        "folder": manifest_path.parent,
                        "video_title": data.get("video_title", manifest_path.parent.name),
                        "video_url": data.get("video_url", ""),
                        "clips": clips,
                    }
                )
        except Exception:
            continue
    return jobs


def _clear_temp_cache() -> int:
    """Delete all ephemeral job directories inside temp/."""
    removed = 0
    if not TEMP_DIR.exists():
        return 0
    for child in TEMP_DIR.iterdir():
        try:
            if child.is_dir():
                shutil.rmtree(child, ignore_errors=True)
            else:
                child.unlink(missing_ok=True)
            removed += 1
        except Exception as exc:
            logger.warning("Could not remove temp item %s: %s", child, exc)
    return removed


def _render_clip_cards(clips: list[dict], key_prefix: str) -> None:
    """Display generated clips in a responsive grid with video players, reasoning, and downloads."""
    if not clips:
        return

    cols_per_row = min(3, len(clips))
    for row_start in range(0, len(clips), cols_per_row):
        row_items = clips[row_start : row_start + cols_per_row]
        cols = st.columns(cols_per_row, gap="medium")
        for col, clip in zip(cols, row_items):
            with col:
                with st.container(border=True):
                    st.subheader(f"#{clip['index']} {clip['clip_title']}")
                    start_s = float(clip["start_seconds"])
                    end_s = float(clip["end_seconds"])
                    dur_s = max(0.0, end_s - start_s)
                    st.caption(
                        f"Virality Score: **{clip['virality_score']}/10**  |  "
                        f"{format_mmss(start_s)} - {format_mmss(end_s)} ({dur_s:.0f}s)"
                    )
                    st.write(clip["reason"])

                    clip_path = Path(clip["file_path"])
                    if clip_path.exists():
                        st.video(str(clip_path))
                        video_bytes = clip_path.read_bytes()
                        st.download_button(
                            label=f"Download MP4 ({clip_path.stat().st_size / (1024 * 1024):.1f} MB)",
                            data=video_bytes,
                            file_name=clip_path.name,
                            mime="video/mp4",
                            use_container_width=True,
                            key=f"{key_prefix}_dl_{clip['index']}_{clip_path.name}",
                        )
                    else:
                        st.warning(f"Clip file missing: {clip_path.name}")


def _run_pipeline(
    url: str,
    api_key: str,
    gemini_model: str,
    clip_count: int,
    min_duration: int,
    max_duration: int,
    whisper_model: str,
    caption_preset: str,
    auto_clean_temp: bool,
) -> tuple[Path, str, list[RenderedClipResult]]:
    """Execute the complete 6-stage Clipdot pipeline with live st.status progress updates."""
    job_id = uuid.uuid4().hex[:10]
    job_dir = TEMP_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    cookies_path = get_cookies_path()

    results: list[RenderedClipResult] = []

    with st.status("Running 6-stage auto-clipping pipeline...", expanded=True) as status:
        try:
            # ------------------------------------------------------------------
            # Stage 1: Fast Metadata & Transcript Pull (No Full Video Yet)
            # ------------------------------------------------------------------
            status.update(label="Stage 1/6: Fetching video metadata, transcript & heatmap...")
            st.write("**Stage 1:** Pulling YouTube metadata, captions, and Most Replayed heatmap...")
            meta = fetch_metadata_and_transcript(url=url, job_dir=job_dir, cookies_path=cookies_path)

            if meta.thumbnail_url:
                info_col1, info_col2 = st.columns([1, 3])
                with info_col1:
                    st.image(meta.thumbnail_url, use_container_width=True)
                with info_col2:
                    st.markdown(f"**{meta.title}**")
                    st.caption(
                        f"Duration: {format_mmss(meta.duration)}  |  "
                        f"Heatmap peaks: {len(meta.heatmap_peaks)}  |  "
                        f"Captions: {meta.transcript_source}"
                    )

            if not meta.transcript_text.strip():
                st.write(
                    "No YouTube captions found — downloading audio-only track and running "
                    "`faster-whisper` (`base`, `int8`) fallback..."
                )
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
                st.write(f"Fallback transcription complete ({len(segments)} blocks on {fb_device.upper()}).")
            else:
                st.write(
                    f"Loaded {len(meta.transcript_segments)} transcript blocks ({meta.transcript_source}) "
                    f"and {len(meta.heatmap_peaks)} heatmap peaks."
                )

            if not meta.transcript_text.strip():
                raise RuntimeError("Could not extract any spoken transcript from this video.")

            # ------------------------------------------------------------------
            # Stage 2: Viral Highlight Selection (Gemini Free API)
            # ------------------------------------------------------------------
            status.update(label=f"Stage 2/6: Finding top {clip_count} viral moments with {gemini_model}...")
            st.write(f"**Stage 2:** Analyzing transcript with `{gemini_model}`...")
            clips = find_viral_clips(
                api_key=api_key,
                title=meta.title,
                duration_seconds=meta.duration,
                transcript_text=meta.transcript_text,
                heatmap_peaks=meta.heatmap_peaks,
                model=gemini_model,
                clip_count=clip_count,
                min_duration=min_duration,
                max_duration=max_duration,
                status_callback=lambda msg: st.write(f"⏳ {msg}"),
            )
            st.write(f"Selected **{len(clips)}** viral highlight clips.")

            # ------------------------------------------------------------------
            # Stage 3: Targeted Video Acquisition & Raw Clip Cutting
            # ------------------------------------------------------------------
            status.update(label="Stage 3/6: Downloading source video (up to 1080p MP4) & cutting clips...")
            st.write("**Stage 3:** Downloading source video (up to 1080p H.264/AAC MP4)...")
            dl_placeholder = st.empty()
            source_video = download_source_video(
                url=meta.webpage_url,
                job_dir=job_dir,
                cookies_path=cookies_path,
                progress_callback=lambda msg: dl_placeholder.caption(msg),
            )
            dl_placeholder.caption(f"Downloaded: {source_video.name}")

            output_folder = OUTPUT_DIR / meta.video_slug
            output_folder.mkdir(parents=True, exist_ok=True)

            total = len(clips)
            for idx, clip in enumerate(clips, start=1):
                clip_dir = job_dir / f"clip_{idx:02d}"
                clip_dir.mkdir(parents=True, exist_ok=True)

                # Cut raw clip segment
                status.update(label=f"Stage 3-6: Processing clip {idx}/{total} — cutting raw segment...")
                raw_clip_path = cut_raw_clip(
                    source_video=source_video,
                    output_path=clip_dir / "raw_clip.mp4",
                    start_seconds=clip.start_seconds,
                    end_seconds=clip.end_seconds,
                )

                # Stage 4: Clip-only word-level transcription
                status.update(
                    label=f"Stage 4/6: Transcribing clip {idx}/{total} word timestamps ({whisper_model})..."
                )
                words, whisper_device = transcribe_clip_words(
                    clip_path=raw_clip_path,
                    model_size=whisper_model,
                )

                # Stage 5: Styled .ass caption generation
                status.update(label=f"Stage 5/6: Generating styled .ass captions for clip {idx}/{total}...")
                ass_path: Path | None = None
                if words:
                    ass_path = generate_ass_file(
                        words=words,
                        output_path=clip_dir / "captions.ass",
                        preset_name=caption_preset,
                    )

                # Stage 6: Single-pass 9:16 render & subtitle burn
                status.update(label=f"Stage 6/6: Rendering 9:16 vertical MP4 for clip {idx}/{total}...")
                clip_filename = f"{idx:02d}_{slugify(clip.clip_title, max_len=40)}.mp4"
                final_output_path = output_folder / clip_filename
                rendered_path, encoder_used = render_vertical_clip(
                    raw_clip_path=raw_clip_path,
                    output_path=final_output_path,
                    ass_path=ass_path,
                )

                st.write(
                    f"✅ Clip {idx}/{total}: **{clip.clip_title}** "
                    f"({format_mmss(clip.start_seconds)}–{format_mmss(clip.end_seconds)}, "
                    f"{len(words)} words, `{encoder_used}`, Whisper `{whisper_device}`)"
                )

                results.append(
                    RenderedClipResult(
                        index=idx,
                        clip_title=clip.clip_title,
                        start_seconds=clip.start_seconds,
                        end_seconds=clip.end_seconds,
                        virality_score=clip.virality_score,
                        reason=clip.reason,
                        file_path=str(rendered_path),
                        word_count=len(words),
                        encoder_used=encoder_used,
                        whisper_device_used=whisper_device,
                    )
                )

            _save_job_manifest(output_folder, meta.title, meta.webpage_url, results)
            status.update(label=f"Done! Generated {len(results)} vertical 9:16 clips.", state="complete")
            return output_folder, meta.title, results

        except Exception:
            status.update(label="Pipeline failed — see error details below.", state="error")
            raise
        finally:
            if auto_clean_temp and job_dir.exists():
                shutil.rmtree(job_dir, ignore_errors=True)


def main() -> None:
    st.set_page_config(
        page_title="Clipdot — Local AI YouTube-to-Shorts Auto-Clipper",
        page_icon="🎬",
        layout="wide",
    )

    hw = detect_hardware()

    # ------------------------------------------------------------------
    # Sidebar Controls & Live Hardware Status Badges
    # ------------------------------------------------------------------
    with st.sidebar:
        st.header("Settings")

        # Hardware Status Badges
        st.subheader("Hardware Status")
        badge_cols = st.columns(2)
        with badge_cols[0]:
            if hw.nvenc_available:
                st.success(hw.encoder_badge)
            else:
                st.info(hw.encoder_badge)
        with badge_cols[1]:
            if hw.whisper_device == "cuda":
                st.success(hw.whisper_badge)
            else:
                st.info(hw.whisper_badge)

        if hw.ffmpeg_available:
            st.caption(f"FFmpeg: Ready{f' | GPU: {hw.gpu_name}' if hw.gpu_name else ''}")
        else:
            st.error("FFmpeg: Missing")

        with st.expander("Hardware Diagnostics", expanded=False):
            for line in hw.diagnostics:
                st.text(f"- {line}")
            if st.button("Re-check Hardware", use_container_width=True):
                refresh_hardware_cache()
                st.rerun()

        st.divider()

        # Gemini API Key (persisted locally to .env)
        st.subheader("Gemini API (Free Tier)")
        stored_key = load_api_key()
        api_key_input = st.text_input(
            "Gemini API Key",
            value=stored_key,
            type="password",
            placeholder="AIza...",
            help="Free Google AI Studio API key (stored locally in .env, never committed).",
        )
        if api_key_input.strip() != stored_key:
            save_api_key(api_key_input)
            st.toast("Saved Gemini API key to local .env")
        if api_key_input.strip():
            st.caption("API key saved locally in `.env`.")
        else:
            st.caption("Get a free key at [Google AI Studio](https://aistudio.google.com/apikey).")

        gemini_model = st.selectbox(
            "Gemini Model",
            options=list(GEMINI_MODELS),
            index=list(GEMINI_MODELS).index(DEFAULT_GEMINI_MODEL),
            help="Default is gemini-3.8-flash; switch fallbacks if hitting free-tier quota limits.",
        )

        st.divider()

        # Clip Generation Parameters
        st.subheader("Clip & Caption Options")
        clip_count = st.slider(
            "Number of Clips",
            min_value=MIN_CLIP_COUNT,
            max_value=MAX_CLIP_COUNT,
            value=DEFAULT_CLIP_COUNT,
        )
        min_duration, max_duration = st.slider(
            "Clip Duration Range (seconds)",
            min_value=15,
            max_value=120,
            value=(DEFAULT_MIN_DURATION, DEFAULT_MAX_DURATION),
            step=5,
        )
        whisper_model = st.selectbox(
            "Whisper Model (Clip Captions)",
            options=list(WHISPER_MODELS),
            index=list(WHISPER_MODELS).index(DEFAULT_WHISPER_MODEL),
            help="'base' is fastest; 'small' improves word accuracy slightly on harder audio.",
        )
        caption_preset = st.selectbox(
            "Caption Style Preset",
            options=list(CAPTION_PRESETS.keys()),
            index=list(CAPTION_PRESETS.keys()).index(DEFAULT_CAPTION_PRESET),
        )
        st.caption(CAPTION_PRESETS[caption_preset].description)

        st.divider()

        # Optional cookies.txt Uploader
        st.subheader("YouTube Cookies (Optional)")
        if "cookies_uploader_key" not in st.session_state:
            st.session_state["cookies_uploader_key"] = 0

        uploaded_cookies = st.file_uploader(
            "Upload cookies.txt",
            type=["txt"],
            key=f"cookies_uploader_{st.session_state['cookies_uploader_key']}",
            help="Optional Netscape-format cookies.txt to bypass YouTube bot checks.",
        )
        if uploaded_cookies is not None:
            new_bytes = uploaded_cookies.getvalue()
            existing_bytes = COOKIES_FILE.read_bytes() if COOKIES_FILE.exists() else None
            if new_bytes != existing_bytes:
                COOKIES_FILE.write_bytes(new_bytes)
                st.toast("Saved cookies.txt locally.")

        active_cookies = get_cookies_path()
        if active_cookies:
            st.caption("Active: `cookies.txt` loaded")
            if st.button("Remove cookies.txt", use_container_width=True):
                COOKIES_FILE.unlink(missing_ok=True)
                st.session_state["cookies_uploader_key"] += 1
                st.rerun()

        st.divider()

        # Temp Cache Control
        st.subheader("Temp Cache")
        auto_clean_temp = st.toggle(
            "Auto-clean temp/ after render",
            value=True,
            help="Automatically delete downloaded source videos and intermediate clip files after rendering.",
        )
        temp_items = list(TEMP_DIR.iterdir()) if TEMP_DIR.exists() else []
        if st.button(f"Clear temp/ cache ({len(temp_items)} items)", use_container_width=True):
            cleared = _clear_temp_cache()
            st.toast(f"Cleared {cleared} item(s) from temp/.")
            st.rerun()

    # ------------------------------------------------------------------
    # Main View
    # ------------------------------------------------------------------
    st.title("Clipdot — Local AI YouTube-to-Shorts Auto-Clipper")
    st.caption(
        "100% local Windows pipeline: YouTube transcript + heatmap → Gemini viral selection → "
        "clip-only Whisper word timing → animated .ass captions → 1080×1920 vertical MP4."
    )

    if not hw.ffmpeg_available:
        st.error(FFMPEG_INSTALL_HINT)

    url_col, btn_col = st.columns([3, 1.4], vertical_alignment="bottom")
    with url_col:
        youtube_url = st.text_input(
            "YouTube Video URL",
            placeholder="https://www.youtube.com/watch?v=...",
        )
    with btn_col:
        generate_clicked = st.button(
            "Generate Viral Clips",
            type="primary",
            use_container_width=True,
            disabled=not hw.ffmpeg_available,
        )

    if generate_clicked:
        cleaned_url = youtube_url.strip()
        cleaned_key = api_key_input.strip()

        if not cleaned_url or not (cleaned_url.startswith("http://") or cleaned_url.startswith("https://")):
            st.warning("Please paste a valid YouTube URL starting with https://")
        elif not cleaned_key:
            st.warning("Please enter your free Gemini API key in the sidebar first.")
        else:
            try:
                out_folder, video_title, clip_results = _run_pipeline(
                    url=cleaned_url,
                    api_key=cleaned_key,
                    gemini_model=gemini_model,
                    clip_count=clip_count,
                    min_duration=min_duration,
                    max_duration=max_duration,
                    whisper_model=whisper_model,
                    caption_preset=caption_preset,
                    auto_clean_temp=auto_clean_temp,
                )
                st.session_state["last_job"] = {
                    "output_folder": str(out_folder),
                    "video_title": video_title,
                    "clips": [asdict(c) for c in clip_results],
                }
            except Exception as exc:
                logger.exception("Pipeline execution failed")
                st.error(f"Error: {exc}")

    # Display Latest Generated Clips
    last_job = st.session_state.get("last_job")
    if last_job and last_job.get("clips"):
        st.divider()
        st.header(f"Generated Clips — {last_job['video_title']}")
        st.caption(f"Saved locally to `{last_job['output_folder']}`")
        _render_clip_cards(last_job["clips"], key_prefix="current")

    # Browse Previously Generated Output Folders
    existing_jobs = _load_existing_output_jobs()
    current_folder = last_job.get("output_folder") if last_job else None
    older_jobs = [j for j in existing_jobs if str(j["folder"]) != current_folder]
    if older_jobs:
        st.divider()
        st.subheader("Previously Generated Clips (Local `output/` Folder)")
        for idx, job in enumerate(older_jobs):
            with st.expander(f"{job['video_title']} ({len(job['clips'])} clips) — {job['folder'].name}"):
                st.caption(f"Folder: `{job['folder']}`")
                _render_clip_cards(job["clips"], key_prefix=f"history_{idx}")


if __name__ == "__main__":
    main()
