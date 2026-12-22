# Clipdot — Local AI YouTube-to-Shorts Auto-Clipper

A **100% local, zero-subscription Windows web application** built purely in Python + Streamlit that turns long-form YouTube videos into ready-to-post **9:16 vertical short-form clips** (`1080×1920`) for TikTok, Instagram Reels, and YouTube Shorts.

## Features
- **Zero subscriptions or watermarks:** Runs completely locally on Windows with your own free Google AI Studio Gemini API key.
- **6-Stage High-Speed Pipeline:**
  1. **Metadata & Transcript Pull (`yt-dlp`):** Pulls video info, YouTube captions, and "Most Replayed" heatmap peaks without downloading the full video first (falls back to audio-only `faster-whisper` `base`/`int8` if zero captions exist).
  2. **Viral Highlight Selection (`google-genai` + `pydantic`):** Identifies 1–5 self-contained clips with hooks, virality scores (1–10), and reasoning using `gemini-3.8-flash` (with selectable fallbacks `gemini-4-hydrogen` and `gemini-3.5-flash-lite`) and exponential backoff for `429 RESOURCE_EXHAUSTED` limits.
  3. **Targeted Video Download & Raw Cutting:** Downloads up to 1080p MP4 (preferring H.264/AAC) and cuts selected segments cleanly with native FFmpeg.
  4. **Clip-Only Word-Level Transcription (`faster-whisper`):** Runs only on the 30–60s clips (`base` or `small`, `int8`) with automatic CUDA-to-CPU fallback.
  5. **Styled `.ass` Captions:** Generates bold 2–4 word TikTok/Reels captions with active-word color highlighting and safe-zone placement.
  6. **Single-Pass 9:16 Render:** Center-crops to `1080×1920`, burns `.ass` subtitles, and encodes via `h264_nvenc` (when supported) or `libx264` (`-preset veryfast`) fallback.

## Quick Start (Windows)

### Prerequisites
1. **uv** (Python package manager):
   ```powershell
   powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
   ```
2. **FFmpeg**:
   ```powershell
   winget install Gyan.FFmpeg
   ```
   *(Restart your terminal after installing FFmpeg.)*
3. **Free Gemini API Key** (no credit card required): [Google AI Studio](https://aistudio.google.com/apikey)

### Run the App
Double-click **`run.bat`** (or run `.\run.bat` in PowerShell). It automatically sets up Python 3.12 + dependencies via `uv` and opens the web UI at `http://localhost:8501`.

Paste your Gemini API key into the sidebar (saved locally to `.env`, which is gitignored), paste a YouTube URL, and click **Generate Viral Clips**. Finished clips are previewable and downloadable in the browser and saved under `output/<video_slug>/`.

## Running Tests
```powershell
uv sync --dev
uv run pytest -v
```
