# Clipdot — Local AI YouTube-to-Shorts Desktop Studio

A **100% local, zero-subscription Windows desktop application** that turns long-form YouTube videos into ready-to-post **9:16 vertical short-form clips** (`1080×1920`) for TikTok, Instagram Reels, and YouTube Shorts — stored directly inside your own local folder with **zero cloud API limits**.

## Features
- **Native Windows Desktop Window (`pywebview` + Edge WebView2):** Runs as a clean standalone window (`Clipdot.exe`) — no browser tabs, no Python/Node install required when using the portable GitHub Release.
- **3 Selectable AI Highlight Engines (Zero API Limits by Default):**
  - **Local AI (`Ollama`):** Runs lightweight local models (`qwen2.5:3b`, `llama3.2:3b`, `gemma3:4b`, `phi4-mini`) on your PC with strict JSON schema output and 1-click model pull in the sidebar — unlimited runs, zero rate limits.
  - **Offline Smart Mode (`No LLM`):** Works immediately with zero Ollama and zero API keys by combining YouTube's "Most Replayed" heatmap peaks with local transcript hook scoring & sentence boundary snapping.
  - **Gemini Cloud (Optional):** Keep Google AI Studio free-tier support (`gemini-3.8-flash` + auto-fallback) whenever you want it.
- **High-Speed 6-Stage Local Pipeline:**
  1. Fast `yt-dlp` metadata, captions, and heatmap pull (with local JS challenge solver & automatic `403` fallback).
  2. Viral moment selection (Ollama / Offline Heatmap / optional Gemini).
  3. Up-to-1080p MP4 acquisition & frame-accurate raw clip cutting via native FFmpeg.
  4. Clip-only word-level transcription via `faster-whisper` (`base` / `small`, `int8`, CUDA + automatic CPU fallback).
  5. Styled `.ass` word-by-word active-highlight captions in lower-middle safe zones.
  6. Single-pass 9:16 crop (`1080×1920`) + `.ass` burn + `h264_nvenc` / `libx264` encoding.
- **Built-in Clip Studio:** Preview, edit title/description, trim duration, adjust 9:16 crop zoom (`Wide 16:9` with blurred backdrop → `9:16 Fill` → `2.0x Zoom`) & X/Y pan, delete clips, open local `output/` in Explorer, or download MP4s.

---

## Download & Run (No Setup Required)

1. Go to [**Releases**](https://github.com/vaughnouano/Clipdot/releases) and download **`Clipdot-Windows-x64.zip`**.
2. Extract the ZIP anywhere on your PC (e.g. `Documents\Clipdot`).
3. Double-click **`Clipdot.exe`** (portable FFmpeg is bundled inside `bin\`).
4. Optional for Local LLM mode: install [Ollama](https://ollama.com/download) and click **Pull `qwen2.5:3b`** inside Clipdot's sidebar — or use **Offline** mode immediately with zero extra installs.

All rendered clips are saved locally inside `Clipdot\output\<video_slug>\`.

---

## Run or Build from Source (Developers)

### Prerequisites
- [uv](https://docs.astral.sh/uv/) (`powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`)
- [Node.js LTS](https://nodejs.org/) (for building the React + Tailwind + shadcn/ui frontend)
- [FFmpeg](https://www.gyan.dev/ffmpeg/builds/) (`winget install Gyan.FFmpeg`)

### Launch Locally
```powershell
.\run.bat            # Opens the native Windows desktop window
.\run.bat --web      # Opens in your default browser instead
```

### Build Portable `Clipdot.exe` + Release ZIP Locally
```powershell
.\build_release.ps1
```
Produces `dist\Clipdot\Clipdot.exe` and `dist\Clipdot-Windows-x64.zip` with portable FFmpeg bundled.

### Publishing a GitHub Release Automatically
Push a version tag (e.g. `git tag v1.0.0 && git push origin v1.0.0`) or run **Actions → Build & Release Windows Desktop App → Run workflow** to build and attach `Clipdot-Windows-x64.zip` automatically.

### Running Tests
```powershell
uv sync --dev
uv run pytest -v
```
