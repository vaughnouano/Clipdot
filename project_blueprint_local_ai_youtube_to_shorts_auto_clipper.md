# Project Blueprint: Local AI YouTube-to-Shorts Auto-Clipper

## 1. WHAT We Are Building
A **100% local, zero-subscription Windows web application** (built purely in Python with Streamlit) that turns any long-form YouTube video into ready-to-post vertical short-form clips (9:16) for **TikTok, Instagram Reels, and YouTube Shorts**.

**Core User Experience:**
1. Open the app locally in a browser via a one-click Windows launcher (`run.bat`).
2. Paste a YouTube URL (and optionally adjust clip count, duration range, or caption style).
3. The app automatically fetches the video's transcript, uses AI to find the funniest, most shocking, or highest-retention viral moments, cuts those clips, crops them to 9:16, generates crisp word-by-word animated captions, and renders the final MP4s locally.
4. Preview every generated clip directly in the browser with its suggested title and virality reasoning, then download or grab them from the local `output/` folder.

---

## 2. WHY We Are Building It (Goals & Constraints)
* **Zero Monthly Subscriptions or Credit Caps:** Paid clipping platforms (OpusClip, OpenShorts, etc.) impose monthly token limits, paywalls, and watermarks. This tool runs locally with zero recurring fees.
* **Built for Personal Use + Easy Sharing with Friends:** Instead of paying for cloud video-rendering servers, each friend receives the project folder and runs it on their own Windows PC using their own hardware and free API key.
* **No Local LLM Overhead (No Ollama):** Running a local LLM alongside transcription and video rendering would choke 4GB VRAM GPUs and complicate installation. Sending only the lightweight text transcript to a free cloud LLM API is faster, smarter, and keeps VRAM free.
* **Optimized for Mid/Older GPUs (GTX 1050 Ti Baseline):** The primary development machine runs Windows with an **NVIDIA GTX 1050 Ti (4GB VRAM)**. Friends' PCs may vary (including machines without NVIDIA GPUs), so hardware acceleration must gracefully fall back to CPU when needed.
* **Lightest Possible Vibe-Coding Stack:** Everything stays in **100% Python**—no separate React/Node frontend, no Docker requirement for friends, and minimal dependencies.

---

## 3. Tech Stack & Strict Architectural Rules

| Layer | Selected Tool / Library | Why & Implementation Constraint |
| :--- | :--- | :--- |
| **Language & Runtime** | Python 3.11+ managed by **`uv`** | Fast, reproducible environment setup for Windows users via a single `run.bat` launcher. |
| **Frontend / UI** | **`streamlit`** | Single-file local web UI (`localhost:8501`) with built-in progress status containers, video players, and download buttons. |
| **YouTube Downloader** | **`yt-dlp`** | Extracts video metadata, auto-captions, YouTube's "Most Replayed" `heatmap` data, and video streams. Must support an optional `cookies.txt` file to bypass YouTube bot checks. |
| **Viral Moment Detection** | **`google-genai`** (Official SDK) | Uses the **Gemini API Free Tier** (no credit card required) via Google AI Studio. Default model: `gemini-3.8-flash`, with selectable fallbacks `gemini-4-hydrogen` and `gemini-3.5-flash-lite`. **Strictly DO NOT use the deprecated `google-generativeai` library.** |
| **Structured AI Output** | **`pydantic`** | Enforce strict JSON schemas on Gemini responses so timestamps, titles, and hook scores never break parsing. |
| **Word-Level Captions** | **`faster-whisper`** | Runs locally *only* on the final 30–60s clips (`small` or `base` model, `int8` quantization) to produce exact word-level timestamps. Because newer `ctranslate2` builds require CUDA 12 and cuDNN 9 on GPU, auto-detect CUDA and seamlessly fall back to `cpu` (`int8`) if DLLs are missing. |
| **Video Engine** | **Native `FFmpeg`** (via `subprocess`) | **Strictly DO NOT use `moviepy`** (too slow and error-prone on Windows). Auto-detect `h264_nvenc` for GTX 1050 Ti GPU acceleration, with automatic fallback to `libx264` (`-preset veryfast`) on non-NVIDIA PCs. |
| **Subtitle Format** | **`.ass` (Advanced SubStation Alpha)** | Generated programmatically in Python for TikTok/Reels-style bold captions (2–4 words per chunk, active-word color highlight, dark outline/shadow, safe-zone positioning). |

---

## 4. HOW It Works: The High-Speed 6-Stage Pipeline

To avoid wasting minutes transcribing an entire 1-hour video or burning GPU memory, build the pipeline in this exact order:

### Stage 1: Fast Metadata & Transcript Pull (No Full Video Yet)
* Use `yt-dlp` (with `skip_download=True`) to fetch:
  * Video title, duration, and thumbnail.
  * Existing YouTube subtitles or auto-generated captions (`.vtt` / `.srt`), parsed into clean `[MM:SS] text` blocks.
  * YouTube's built-in **`heatmap`** ("Most Replayed") timestamps if available.
* **Fallback:** If a video has zero YouTube captions, download **audio-only** (`m4a`/`mp3`) and transcribe it with `faster-whisper` (`base`, `int8`).

### Stage 2: Viral Highlight Selection (Gemini Free API)
* Send the timestamped transcript (plus top `heatmap` peak timestamps as optional engagement hints) to Gemini via `google-genai`.
* Prompt Gemini to act as a short-form viral video editor and return **3 to 5 self-contained clips** (target duration: 30–60 seconds each) that start with a strong hook, contain a funny/shocking/insightful payoff, and end cleanly without cutting mid-sentence.
* Validate output with a Pydantic model containing:
  * `clip_title` (catchy short-form title)
  * `start_seconds` (float)
  * `end_seconds` (float)
  * `virality_score` (1–10)
  * `reason` (1-sentence explanation of why this moment works)
* Include clean retry/exponential backoff handling for `429 RESOURCE_EXHAUSTED` free-tier rate limits.

### Stage 3: Targeted Video Acquisition & Raw Clip Cutting
* Download the source video up to 1080p MP4 via `yt-dlp` (preferring H.264/AAC streams for fast NVENC/FFmpeg compatibility) into a temporary workspace (`temp/<job_id>/`).
* Cut each selected `[start_seconds, end_seconds]` segment cleanly using FFmpeg.

### Stage 4: Clip-Only Word-Level Transcription (Speed Optimization)
* Run `faster-whisper` (`word_timestamps=True`) **only on the extracted 30–60 second clips**—never on the full original video.
* This keeps transcription down to a few seconds per clip and guarantees frame-accurate word timing even if YouTube's original auto-captions were slightly drifted.

### Stage 5: Styled `.ass` Caption Generation
* Group words into punchy, readable chunks (2–4 words per line, max ~20–24 characters).
* Generate an `.ass` subtitle file configured for 1080x1920 vertical video:
  * Clean bold sans-serif font (e.g., Arial Black / Impact / Montserrat if installed).
  * High-contrast white text with thick black border and subtle drop shadow.
  * Active-word karaoke/highlight color (e.g., bright yellow `#FFFF00`) so viewers track speech effortlessly.
  * Positioned in the lower-middle safe zone (high enough to avoid TikTok/Reels bottom descriptions and right-side icons).

### Stage 6: Single-Pass 9:16 Render & UI Delivery
* Run a single FFmpeg pass per clip:
  * Center-crop 16:9 to 9:16 and scale to `1080x1920`.
  * Burn in the `.ass` subtitles.
  * Encode video with `h264_nvenc` (if available) or `libx264` fallback, and audio with `aac`.
* Save final clips to `output/<video_slug>/` and display them in Streamlit with video previews, virality reasons, and download buttons.
* Clean up temporary raw files in `temp/` once rendering finishes (or provide a toggle to keep/clear cache).

---

## 5. Target Project Folder Structure

```text
local-yt-clipper/
├── app.py                  # Streamlit UI entry point
├── pyproject.toml          # Dependencies managed by uv
├── run.bat                 # Windows 1-click launcher (installs via uv & opens browser)
├── .env.example            # Template for GEMINI_API_KEY
├── .gitignore              # Ignores .env, temp/, output/, cookies.txt, .venv/
├── src/
│   ├── __init__.py
│   ├── config.py           # Settings, paths, model options, hardware capability detection
│   ├── downloader.py       # yt-dlp metadata, captions, heatmap, and video downloading
│   ├── viral_finder.py     # google-genai + Pydantic structured highlight finder
│   ├── transcriber.py      # faster-whisper word-level timestamp extractor (GPU + CPU fallback)
│   ├── subtitles.py        # Word-timestamps to styled .ass subtitle generator
│   └── renderer.py         # FFmpeg 9:16 crop + subtitle burn + NVENC/x264 encoder
├── temp/                   # Ephemeral job files (auto-cleaned)
└── output/                 # Final rendered 9:16 MP4 clips
```

---

## 6. Phased Build Plan (Instructions for Antigravity)

Build this project incrementally so each stage is verified before moving to the next:

1. **Phase 1 — Environment & Hardware Check:**
   * Initialize the `uv` project, `pyproject.toml`, `.gitignore`, `.env.example`, and `run.bat`.
   * Write `src/config.py` with a startup diagnostic check that verifies `ffmpeg` is on `PATH`, checks whether `h264_nvenc` actually works on the host GPU (not just listed in encoders), and checks whether `faster-whisper` can initialize CUDA cleanly or should default to CPU `int8`.
2. **Phase 2 — Core Pipeline Modules (Testable Independently):**
   * Implement `downloader.py`, `viral_finder.py`, `transcriber.py`, `subtitles.py`, and `renderer.py` as clean, decoupled Python modules with clear type hints and logging.
   * Verify the full pipeline end-to-end on a single short YouTube test URL via CLI/test script before building the UI.
3. **Phase 3 — Streamlit Web Interface (`app.py`):**
   * **Sidebar:** Gemini API key input (persisted locally to `.env`), model selector (`gemini-3.8-flash` default), clip count slider (1–5), min/max clip duration, Whisper model selector (`base` / `small`), caption style preset, optional `cookies.txt` uploader, and live hardware status badges (e.g., `Encoder: NVENC` / `Whisper: GPU` or `CPU`).
   * **Main View:** YouTube URL input + "Generate Viral Clips" button, live step-by-step progress tracker using `st.status`, and a responsive grid/list of finished clips with `st.video` preview, title, virality score, hook explanation, and `st.download_button`.
4. **Phase 4 — Future V2 Upgrades (Do NOT implement until Phase 1–3 work reliably):**
   * Active-speaker 9:16 face-tracking crop using MediaPipe.
   * Interactive trim sliders in the UI to nudge start/end times and re-render a single clip.
   * Offline-only mode using YouTube Heatmap peaks without calling any LLM API.

---

## 7. Critical Windows & Engineering Guardrails
* **Windows Path Escaping in FFmpeg:** On Windows, FFmpeg's `ass=` filter breaks on unescaped drive-letter colons (e.g., `C:\...`) and backslashes. Always convert subtitle paths to forward slashes with escaped colons (`C\:/path/to/file.ass`) OR run FFmpeg with `cwd` set to the clip's temp folder using a relative filename (`ass=captions.ass`). **Prefer the `cwd` relative filename approach—it is 100% bulletproof on Windows.**
* **Cross-Machine Resilience:** Never crash if a friend's PC lacks an NVIDIA GPU or CUDA 12/cuDNN 9. Every GPU-accelerated step (`h264_nvenc` and `faster-whisper` CUDA) must catch initialization failures and fall back silently to CPU with a clear UI status badge.
* **No Secrets in Code:** Never hardcode API keys or commit `.env` or `cookies.txt`.
* **FFmpeg Check for Friends:** If `ffmpeg` is missing on a friend's Windows machine, display a clear error in the UI (and `run.bat`) telling them to run `winget install Gyan.FFmpeg` and restart.