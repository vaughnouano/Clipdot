"""Configuration, paths, model options, caption presets, and hardware diagnostics."""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Literal

from dotenv import dotenv_values, load_dotenv, set_key

logger = logging.getLogger(__name__)

# Silence harmless Windows symlink warnings from huggingface_hub during Whisper downloads
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

# ---------------------------------------------------------------------------
# Project Paths (Portable PyInstaller-aware)
# ---------------------------------------------------------------------------
IS_FROZEN: bool = bool(getattr(sys, "frozen", False))
# Writable data directory: next to Clipdot.exe when packaged, or repo root when running from source
BASE_DIR: Path = Path(sys.executable).resolve().parent if IS_FROZEN else Path(__file__).resolve().parent.parent
# Read-only bundled resources directory (frontend/dist, assets/)
BUNDLE_DIR: Path = Path(getattr(sys, "_MEIPASS", str(BASE_DIR))).resolve()
BIN_DIR: Path = BASE_DIR / "bin"
TEMP_DIR: Path = BASE_DIR / "temp"
OUTPUT_DIR: Path = BASE_DIR / "output"
ENV_FILE: Path = BASE_DIR / ".env"
COOKIES_FILE: Path = BASE_DIR / "cookies.txt"

TEMP_DIR.mkdir(parents=True, exist_ok=True)
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

# ---------------------------------------------------------------------------
# AI Provider & Model Options
# ---------------------------------------------------------------------------
AI_PROVIDERS: tuple[str, ...] = ("ollama", "offline", "gemini")
DEFAULT_AI_PROVIDER: str = "ollama"

DEFAULT_OLLAMA_URL: str = "http://127.0.0.1:11434"
RECOMMENDED_OLLAMA_MODELS: tuple[str, ...] = (
    "qwen2.5:3b",
    "qwen3:4b",
    "qwen2.5:7b",
    "llama3.2:3b",
    "gemma3:4b",
    "phi4-mini",
)
DEFAULT_OLLAMA_MODEL: str = "qwen2.5:3b"

GEMINI_MODELS: tuple[str, ...] = (
    "gemini-3.8-flash",
    "gemini-4-hydrogen",
    "gemini-3.5-flash-lite",
)
DEFAULT_GEMINI_MODEL: str = "gemini-3.8-flash"

WHISPER_MODELS: tuple[str, ...] = ("base", "small")
DEFAULT_WHISPER_MODEL: str = "base"

# Clip defaults
DEFAULT_CLIP_COUNT: int = 3
MIN_CLIP_COUNT: int = 1
MAX_CLIP_COUNT: int = 5
DEFAULT_MIN_DURATION: int = 30
DEFAULT_MAX_DURATION: int = 60

# Video layout modes (9:16 fill, streamer+gameplay split screen, wide blur, uncropped 16:9 draft)
LAYOUT_MODES: tuple[str, ...] = ("fill", "split", "wide", "uncropped")
DEFAULT_LAYOUT_MODE: str = "fill"
BG_MODES: tuple[str, ...] = ("blur", "color")
DEFAULT_BG_MODE: str = "blur"
DEFAULT_BG_COLOR: str = "#000000"
DEFAULT_BG_BLUR: float = 20.0

# Top Hook Banner & Live Caption Studio defaults (Pro)
HOOK_STYLES: tuple[str, ...] = ("pill", "dark", "highlight", "bold")
DEFAULT_HOOK_STYLE: str = "pill"
DEFAULT_HOOK_Y: float = 0.14
DEFAULT_HOOK_SCALE: float = 1.0
DEFAULT_CAPTION_POSITION_Y: float = 0.78
DEFAULT_CAPTION_SCALE: float = 1.0
CAPTION_FONT_OPTIONS: tuple[str, ...] = (
    "Arial Black",
    "Impact",
    "Montserrat ExtraBold",
    "Arial",
    "Georgia",
    "Trebuchet MS",
    "Consolas",
)


# ---------------------------------------------------------------------------
# AI Prompt Scenario Presets (Custom Prompts v1 — Pro Tier)
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class PromptPreset:
    """Premade video scenario direction for Stage 2 viral highlight selection."""

    id: str
    label: str
    short_description: str
    tier: Literal["free", "pro"]
    scenario_instructions: str
    placeholder_example: str
    offline_boost_words: tuple[str, ...] = ()
    heatmap_weight: float = 8.0


DEFAULT_PROMPT_PRESET: str = "general"
MAX_CUSTOM_PROMPT_LENGTH: int = 600

PROMPT_PRESETS: dict[str, PromptPreset] = {
    "general": PromptPreset(
        id="general",
        label="General Viral",
        short_description="Balanced scroll-stopping hooks with clean standalone payoffs.",
        tier="free",
        scenario_instructions=(
            "Target broad short-form virality: open on an immediate hook (bold claim, surprising question, "
            "or emotional spark) and end right after a satisfying, self-contained payoff."
        ),
        placeholder_example="e.g. Focus on the most surprising reveal and skip intros or sponsor reads",
        offline_boost_words=("wait", "never", "secret", "crazy", "actually", "shocking", "finally"),
        heatmap_weight=8.0,
    ),
    "podcast": PromptPreset(
        id="podcast",
        label="Podcast & Debate",
        short_description="Hot takes, disagreements, quotable advice & mic-drop moments.",
        tier="pro",
        scenario_instructions=(
            "Treat this as a podcast or interview: prioritize bold opinions, counter-intuitive takes, "
            "heated disagreements, vulnerable confessions, or quotable standalone advice. "
            "Skip greetings, small talk, sponsor ads, and mid-topic rambling without a clear point."
        ),
        placeholder_example="e.g. Only pick heated debates or actionable career advice; ignore sponsor segments",
        offline_boost_words=(
            "truth",
            "wrong",
            "disagree",
            "problem",
            "mistake",
            "honestly",
            "unpopular",
            "actually",
            "advice",
            "listen",
            "money",
            "never",
            "always",
        ),
        heatmap_weight=7.5,
    ),
    "gaming": PromptPreset(
        id="gaming",
        label="Gaming & Streamer",
        short_description="Clutches, hype reactions, funny fails & high-energy banter.",
        tier="pro",
        scenario_instructions=(
            "Treat this as gaming/streamer content: prioritize clutch moments, sudden hype spikes, "
            "hilarious fails, unexpected plot twists, rage/laugh outbursts, and rapid banter. "
            "Weight YouTube 'Most Replayed' heatmap peaks strongly and favor tight, punchy clips over slow lobby talk."
        ),
        placeholder_example="e.g. Find the funniest fails and clutch rounds; skip queue time and menu setup",
        offline_boost_words=(
            "clutch",
            "bro",
            "what",
            "no way",
            "clip",
            "insane",
            "dead",
            "win",
            "lost",
            "oh my",
            "wait",
            "crazy",
            "gg",
        ),
        heatmap_weight=9.5,
    ),
    "storytime": PromptPreset(
        id="storytime",
        label="Storytime",
        short_description="Complete mini-stories with setup, tension & clear twist/resolution.",
        tier="pro",
        scenario_instructions=(
            "Treat this as storytelling/commentary: select self-contained anecdotes that clearly introduce "
            "a compelling setup, escalate tension or curiosity, and land on a real twist, lesson, or resolution. "
            "NEVER cut off the climax or final reveal."
        ),
        placeholder_example="e.g. Pick complete stories with a shocking twist at the end; skip channel announcements",
        offline_boost_words=(
            "story",
            "happened",
            "remember",
            "suddenly",
            "realized",
            "turned out",
            "finally",
            "moment",
            "told me",
            "secret",
            "worst",
            "best",
        ),
        heatmap_weight=7.0,
    ),
    "educational": PromptPreset(
        id="educational",
        label="Educational",
        short_description="Crisp 'aha!' takeaways, actionable tips & myth-busting facts.",
        tier="pro",
        scenario_instructions=(
            "Treat this as educational/tutorial content: prioritize clear, high-retention explanations, "
            "myth-busting facts, concrete before/after comparisons, or actionable step-by-step tips that "
            "make complete sense on their own. Skip channel intros, recaps, and filler."
        ),
        placeholder_example="e.g. Extract practical technique tips and myth-busting facts; skip intros and outros",
        offline_boost_words=(
            "how to",
            "tip",
            "trick",
            "secret",
            "mistake",
            "reason",
            "why",
            "actually",
            "step",
            "works",
            "science",
            "study",
            "example",
        ),
        heatmap_weight=6.5,
    ),
    "comedy": PromptPreset(
        id="comedy",
        label="Comedy & Roasts",
        short_description="Setups, punchlines, witty banter & unexpected funny turns.",
        tier="pro",
        scenario_instructions=(
            "Treat this as comedy/entertainment: protect comedic timing by starting just before the setup "
            "or question, keeping the banter intact, and ending right after the punchline or laugh peak. "
            "Skip dry exposition or repetitive transitions."
        ),
        placeholder_example="e.g. Pick the funniest roasts and awkward banter; end right after the punchline",
        offline_boost_words=(
            "funny",
            "joke",
            "laugh",
            "bro",
            "roast",
            "ridiculous",
            "literally",
            "awkward",
            "imagine",
            "crazy",
            "hilarious",
            "wait",
        ),
        heatmap_weight=8.5,
    ),
}


class JobCancelledError(RuntimeError):
    """Raised when the user explicitly cancels an active generation or edit task."""

# Render output geometry (9:16 Full HD vertical)
OUTPUT_WIDTH: int = 1080
OUTPUT_HEIGHT: int = 1920

FFMPEG_INSTALL_HINT: str = (
    "FFmpeg was not found on PATH. Install it in PowerShell with:\n"
    "  winget install Gyan.FFmpeg\n"
    "Then restart your terminal / app."
)


# ---------------------------------------------------------------------------
# Caption Style Presets
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class CaptionStylePreset:
    """Visual styling parameters for TikTok/Reels-style captions."""

    name: str
    description: str
    font_name: str
    font_size: int
    primary_color_hex: str  # Base word color (#RRGGBB)
    highlight_color_hex: str  # Active spoken word color (#RRGGBB)
    outline_color_hex: str  # Thick border color (#RRGGBB)
    shadow_color_hex: str  # Drop shadow color (#RRGGBB)
    outline_width: float
    shadow_depth: float
    margin_v: int  # Distance from bottom on 1920px frame (lower-middle safe zone)
    margin_lr: int  # Left/right safe margin to avoid right-side UI icons
    uppercase: bool = True
    max_words_per_chunk: int = 3
    max_chars_per_chunk: int = 22
    active_word_highlight: bool = True
    bold: bool = True
    italic: bool = False
    box_enabled: bool = False
    box_color_hex: str = "#111111"
    box_opacity: float = 0.0
    box_radius: int = 18
    letter_spacing: float = 0.0
    text_case: str = "upper"  # "upper" | "normal" | "lower"


def detect_preferred_font() -> str:
    """Choose a clean bold sans-serif font installed on Windows (fallback to Arial Black)."""
    if sys.platform == "win32":
        win_fonts = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
        user_fonts = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "Windows" / "Fonts"
        candidates: list[tuple[str, tuple[str, ...]]] = [
            ("Montserrat ExtraBold", ("Montserrat-ExtraBold.ttf", "Montserrat-Bold.ttf")),
            ("Arial Black", ("ariblk.ttf",)),
            ("Impact", ("impact.ttf",)),
            ("Arial", ("arialbd.ttf", "arial.ttf")),
        ]
        for font_family, filenames in candidates:
            for folder in (user_fonts, win_fonts):
                if folder.exists() and any((folder / fn).exists() for fn in filenames):
                    return font_family
    return "Arial Black"


DEFAULT_FONT_NAME: str = detect_preferred_font()

CAPTION_PRESETS: dict[str, CaptionStylePreset] = {
    "TikTok Classic (Yellow Highlight)": CaptionStylePreset(
        name="TikTok Classic (Yellow Highlight)",
        description="Bold white captions with bright yellow active-word highlight and thick black border.",
        font_name=DEFAULT_FONT_NAME,
        font_size=76,
        primary_color_hex="#FFFFFF",
        highlight_color_hex="#FFFF00",
        outline_color_hex="#000000",
        shadow_color_hex="#000000",
        outline_width=7.0,
        shadow_depth=3.0,
        margin_v=430,
        margin_lr=110,
        uppercase=True,
        max_words_per_chunk=3,
        max_chars_per_chunk=22,
        active_word_highlight=True,
    ),
    "Reels Pop (Cyan Highlight)": CaptionStylePreset(
        name="Reels Pop (Cyan Highlight)",
        description="High-contrast white text with electric cyan active-word karaoke highlight.",
        font_name=DEFAULT_FONT_NAME,
        font_size=76,
        primary_color_hex="#FFFFFF",
        highlight_color_hex="#00F0FF",
        outline_color_hex="#000000",
        shadow_color_hex="#000000",
        outline_width=7.0,
        shadow_depth=3.0,
        margin_v=430,
        margin_lr=110,
        uppercase=True,
        max_words_per_chunk=3,
        max_chars_per_chunk=22,
        active_word_highlight=True,
    ),
    "Viral Lime (Green Highlight)": CaptionStylePreset(
        name="Viral Lime (Green Highlight)",
        description="Bold punchy captions with neon green active-word highlight.",
        font_name=DEFAULT_FONT_NAME,
        font_size=76,
        primary_color_hex="#FFFFFF",
        highlight_color_hex="#39FF14",
        outline_color_hex="#000000",
        shadow_color_hex="#000000",
        outline_width=7.0,
        shadow_depth=3.0,
        margin_v=430,
        margin_lr=110,
        uppercase=True,
        max_words_per_chunk=3,
        max_chars_per_chunk=22,
        active_word_highlight=True,
    ),
    "Clean Bold White": CaptionStylePreset(
        name="Clean Bold White",
        description="Crisp bold white captions with thick black outline and subtle drop shadow.",
        font_name=DEFAULT_FONT_NAME,
        font_size=74,
        primary_color_hex="#FFFFFF",
        highlight_color_hex="#FFFFFF",
        outline_color_hex="#000000",
        shadow_color_hex="#000000",
        outline_width=7.0,
        shadow_depth=3.0,
        margin_v=430,
        margin_lr=110,
        uppercase=False,
        max_words_per_chunk=4,
        max_chars_per_chunk=24,
        active_word_highlight=False,
        text_case="normal",
    ),
    "Hormozi Box (Amber Pill)": CaptionStylePreset(
        name="Hormozi Box (Amber Pill)",
        description="High-retention dark pill backdrop with bold amber/gold active-word pop.",
        font_name="Impact",
        font_size=76,
        primary_color_hex="#FFFFFF",
        highlight_color_hex="#FBBF24",
        outline_color_hex="#000000",
        shadow_color_hex="#000000",
        outline_width=4.0,
        shadow_depth=2.0,
        margin_v=430,
        margin_lr=110,
        uppercase=True,
        max_words_per_chunk=3,
        max_chars_per_chunk=22,
        active_word_highlight=True,
        box_enabled=True,
        box_color_hex="#121110",
        box_opacity=0.82,
        box_radius=24,
        letter_spacing=1.0,
        text_case="upper",
    ),
    "Neon Pink Glow": CaptionStylePreset(
        name="Neon Pink Glow",
        description="Electric magenta/pink highlight with bold punchy contrast for music & edits.",
        font_name=DEFAULT_FONT_NAME,
        font_size=76,
        primary_color_hex="#FFF5FA",
        highlight_color_hex="#FF2E93",
        outline_color_hex="#1A0510",
        shadow_color_hex="#FF2E93",
        outline_width=6.0,
        shadow_depth=4.0,
        margin_v=430,
        margin_lr=110,
        uppercase=True,
        max_words_per_chunk=3,
        max_chars_per_chunk=22,
        active_word_highlight=True,
        letter_spacing=1.0,
        text_case="upper",
    ),
    "Cinematic Serif": CaptionStylePreset(
        name="Cinematic Serif",
        description="Editorial warm cream serif subtitles with soft film shadow and natural case.",
        font_name="Georgia",
        font_size=68,
        primary_color_hex="#FAF3E0",
        highlight_color_hex="#FDE047",
        outline_color_hex="#14110E",
        shadow_color_hex="#000000",
        outline_width=3.0,
        shadow_depth=4.0,
        margin_v=430,
        margin_lr=110,
        uppercase=False,
        max_words_per_chunk=4,
        max_chars_per_chunk=26,
        active_word_highlight=True,
        bold=False,
        italic=True,
        letter_spacing=0.5,
        text_case="normal",
    ),
    "Minimalist Dark Pill": CaptionStylePreset(
        name="Minimalist Dark Pill",
        description="Clean modern translucent dark pill badge with crisp white typography.",
        font_name="Arial",
        font_size=64,
        primary_color_hex="#F7F5F0",
        highlight_color_hex="#38BDF8",
        outline_color_hex="#000000",
        shadow_color_hex="#000000",
        outline_width=0.0,
        shadow_depth=1.0,
        margin_v=430,
        margin_lr=110,
        uppercase=False,
        max_words_per_chunk=4,
        max_chars_per_chunk=26,
        active_word_highlight=True,
        bold=True,
        box_enabled=True,
        box_color_hex="#0E0D0C",
        box_opacity=0.78,
        box_radius=28,
        letter_spacing=0.5,
        text_case="normal",
    ),
}
DEFAULT_CAPTION_PRESET: str = "TikTok Classic (Yellow Highlight)"


# ---------------------------------------------------------------------------
# Environment / API Key Persistence
# ---------------------------------------------------------------------------
def load_api_key() -> str:
    """Load GEMINI_API_KEY from local .env or environment variables."""
    if ENV_FILE.exists():
        load_dotenv(ENV_FILE, override=False)
        env_vals = dotenv_values(ENV_FILE)
        file_key = (env_vals.get("GEMINI_API_KEY") or "").strip()
        if file_key and file_key != "your_gemini_api_key_here":
            os.environ["GEMINI_API_KEY"] = file_key
            return file_key

    env_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if env_key == "your_gemini_api_key_here":
        return ""
    return env_key


def save_api_key(api_key: str) -> None:
    """Persist GEMINI_API_KEY to local .env (gitignored) and current process env."""
    cleaned = api_key.strip()
    if not ENV_FILE.exists():
        ENV_FILE.write_text("", encoding="utf-8")
    set_key(str(ENV_FILE), "GEMINI_API_KEY", cleaned)
    if cleaned:
        os.environ["GEMINI_API_KEY"] = cleaned
    else:
        os.environ.pop("GEMINI_API_KEY", None)


def get_cookies_path() -> Path | None:
    """Return path to cookies.txt if it exists and is non-empty."""
    if COOKIES_FILE.exists() and COOKIES_FILE.stat().st_size > 0:
        return COOKIES_FILE
    return None


def load_ollama_url() -> str:
    """Load OLLAMA_BASE_URL from local .env or environment, defaulting to localhost:11434."""
    if ENV_FILE.exists():
        env_vals = dotenv_values(ENV_FILE)
        file_url = (env_vals.get("OLLAMA_BASE_URL") or "").strip().rstrip("/")
        if file_url:
            return file_url
    env_url = os.environ.get("OLLAMA_BASE_URL", "").strip().rstrip("/")
    return env_url or DEFAULT_OLLAMA_URL


def save_ollama_url(base_url: str) -> str:
    """Persist OLLAMA_BASE_URL to local .env."""
    cleaned = (base_url.strip().rstrip("/") or DEFAULT_OLLAMA_URL)
    if not ENV_FILE.exists():
        ENV_FILE.write_text("", encoding="utf-8")
    set_key(str(ENV_FILE), "OLLAMA_BASE_URL", cleaned)
    os.environ["OLLAMA_BASE_URL"] = cleaned
    return cleaned


def probe_ollama_status(base_url: str | None = None) -> dict[str, object]:
    """Query local Ollama server (`GET /api/tags`) without hanging or launching external windows."""
    import requests

    target = (base_url or load_ollama_url()).rstrip("/")
    installed_binary = shutil.which("ollama") is not None
    try:
        resp = requests.get(f"{target}/api/tags", timeout=2.0)
        if resp.status_code == 200:
            payload = resp.json() or {}
            models = [
                str(m.get("name", "")).strip()
                for m in (payload.get("models") or [])
                if m.get("name")
            ]
            return {
                "available": True,
                "installed": True,
                "base_url": target,
                "models": models,
                "recommended_models": list(RECOMMENDED_OLLAMA_MODELS),
                "error": None,
            }
        return {
            "available": False,
            "installed": installed_binary,
            "base_url": target,
            "models": [],
            "recommended_models": list(RECOMMENDED_OLLAMA_MODELS),
            "error": f"Ollama responded with HTTP {resp.status_code}",
        }
    except Exception:
        return {
            "available": False,
            "installed": installed_binary,
            "base_url": target,
            "models": [],
            "recommended_models": list(RECOMMENDED_OLLAMA_MODELS),
            "error": "Ollama server not running on " + target,
        }


# ---------------------------------------------------------------------------
# Hardware Capability Detection
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class HardwareCapabilities:
    """Detected FFmpeg, NVIDIA NVENC, and faster-whisper CUDA capabilities."""

    ffmpeg_available: bool
    ffmpeg_path: str | None
    ffprobe_path: str | None
    ffmpeg_version: str | None
    nvenc_available: bool
    video_encoder: Literal["h264_nvenc", "libx264"]
    whisper_device: Literal["cuda", "cpu"]
    whisper_compute_type: Literal["int8"]
    gpu_name: str | None
    diagnostics: list[str] = field(default_factory=list)

    @property
    def encoder_badge(self) -> str:
        return "Encoder: NVENC" if self.nvenc_available else "Encoder: CPU (libx264)"

    @property
    def whisper_badge(self) -> str:
        return "Whisper: GPU" if self.whisper_device == "cuda" else "Whisper: CPU"


def _find_binary(binary_name: str) -> str | None:
    """Find an executable in portable `bin/` first, then PATH, then Windows WinGet folders."""
    exe_name = f"{binary_name}.exe" if (sys.platform == "win32" and not binary_name.endswith(".exe")) else binary_name

    # 1. Check portable bundled bin/ next to Clipdot.exe (or inside PyInstaller bundle)
    for local_bin in (BIN_DIR, BUNDLE_DIR / "bin"):
        candidate = local_bin / exe_name
        if candidate.exists():
            _prepend_to_path(str(local_bin))
            return str(candidate)

    # 2. Check system PATH
    found = shutil.which(binary_name)
    if found:
        return found

    if sys.platform == "win32":
        local_app = Path(os.environ.get("LOCALAPPDATA", ""))
        candidate_dirs = [
            local_app / "Microsoft" / "WinGet" / "Links",
            Path(r"C:\ffmpeg\bin"),
            Path(r"C:\ProgramData\chocolatey\bin"),
        ]
        for folder in candidate_dirs:
            candidate = folder / exe_name
            if candidate.exists():
                _prepend_to_path(str(folder))
                return str(candidate)

        winget_pkgs = local_app / "Microsoft" / "WinGet" / "Packages"
        if winget_pkgs.exists():
            for pkg_dir in winget_pkgs.glob("Gyan.FFmpeg*"):
                for match in pkg_dir.rglob(exe_name):
                    _prepend_to_path(str(match.parent))
                    return str(match)
    return None


def _prepend_to_path(directory: str) -> None:
    """Ensure directory is on the current process PATH so subprocesses find it."""
    current = os.environ.get("PATH", "")
    parts = current.split(os.pathsep) if current else []
    if directory not in parts:
        os.environ["PATH"] = f"{directory}{os.pathsep}{current}" if current else directory


SUBPROCESS_FLAGS: int = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0


def _detect_gpu_name() -> str | None:
    """Query NVIDIA GPU name via nvidia-smi if available."""
    nvidia_smi = shutil.which("nvidia-smi")
    if not nvidia_smi:
        return None
    try:
        proc = subprocess.run(
            [nvidia_smi, "--query-gpu=name", "--format=csv,noheader"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
            creationflags=SUBPROCESS_FLAGS,
        )
        if proc.returncode == 0:
            first_line = proc.stdout.strip().splitlines()[0].strip()
            return first_line or None
    except Exception:
        return None
    return None


def _get_ffmpeg_version(ffmpeg_path: str) -> str | None:
    """Read the first line of `ffmpeg -version`."""
    try:
        proc = subprocess.run(
            [ffmpeg_path, "-version"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
            creationflags=SUBPROCESS_FLAGS,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return proc.stdout.strip().splitlines()[0]
    except Exception:
        return None
    return None


def _probe_nvenc(ffmpeg_path: str) -> tuple[bool, str]:
    """Actually test encoding 1 frame with h264_nvenc on the host GPU."""
    cmd = [
        ffmpeg_path,
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:d=0.2",
        "-pix_fmt",
        "yuv420p",
        "-frames:v",
        "2",
        "-c:v",
        "h264_nvenc",
        "-f",
        "null",
        "-",
    ]
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
            creationflags=SUBPROCESS_FLAGS,
        )
        if proc.returncode == 0:
            return True, "h264_nvenc hardware encode probe succeeded."
        err_lines = [line.strip() for line in (proc.stderr or "").splitlines() if line.strip()]
        nvenc_specific = [
            line
            for line in err_lines
            if any(k in line.lower() for k in ("nvenc", "driver", "cuda", "capable", "minimum required"))
        ]
        if nvenc_specific:
            reason = " | ".join(nvenc_specific[:2])
        else:
            reason = err_lines[0] if err_lines else f"exit code {proc.returncode}"
        return False, f"h264_nvenc unavailable ({reason}); falling back to libx264."
    except Exception as exc:
        return False, f"h264_nvenc probe error ({exc}); falling back to libx264."


def _probe_whisper_cuda_inprocess() -> tuple[bool, str]:
    """In-process CUDA 12 / cuDNN 9 check (safe inside PyInstaller frozen executables)."""
    import ctypes

    try:
        import ctranslate2
    except Exception as exc:
        return False, f"faster-whisper CUDA unavailable (ctranslate2 import failed: {exc}); falling back to CPU int8."

    try:
        cuda_count = ctranslate2.get_cuda_device_count()
        if cuda_count <= 0:
            return False, "faster-whisper CUDA unavailable (no CUDA device visible); falling back to CPU int8."
        supported = ctranslate2.get_supported_compute_types("cuda")
        if "int8" not in supported:
            return False, f"faster-whisper CUDA unavailable (int8 not in {sorted(supported)}); falling back to CPU int8."
        if sys.platform == "win32":
            missing = []
            for dll in ("cublas64_12.dll", "cudnn_ops64_9.dll"):
                try:
                    ctypes.WinDLL(dll)
                except OSError:
                    missing.append(dll)
            if missing:
                return (
                    False,
                    f"faster-whisper CUDA unavailable (Missing CUDA 12 / cuDNN 9 DLLs: {', '.join(missing)}); falling back to CPU int8.",
                )
        return True, f"faster-whisper CUDA probe passed ({cuda_count} device(s), int8 ready)."
    except Exception as exc:
        return False, f"faster-whisper CUDA probe error ({exc}); falling back to CPU int8."


def _probe_whisper_cuda() -> tuple[bool, str]:
    """Verify faster-whisper/ctranslate2 can use CUDA + cuDNN 9 safely (frozen-aware)."""
    if IS_FROZEN:
        return _probe_whisper_cuda_inprocess()

    probe_script = r"""
import ctypes
import sys

try:
    import ctranslate2
except Exception as exc:
    print(f"ctranslate2 import failed: {exc}")
    sys.exit(1)

cuda_count = ctranslate2.get_cuda_device_count()
if cuda_count <= 0:
    print("No CUDA device visible to ctranslate2.")
    sys.exit(2)

supported = ctranslate2.get_supported_compute_types("cuda")
if "int8" not in supported:
    print(f"CUDA int8 not supported (available: {supported}).")
    sys.exit(3)

if sys.platform == "win32":
    required_dlls = ("cublas64_12.dll", "cudnn_ops64_9.dll")
    missing = []
    for dll in required_dlls:
        try:
            ctypes.WinDLL(dll)
        except OSError:
            missing.append(dll)
    if missing:
        print(f"Missing CUDA 12 / cuDNN 9 DLLs: {', '.join(missing)}")
        sys.exit(4)

print(f"CUDA ready ({cuda_count} device(s), compute_types={sorted(supported)})")
sys.exit(0)
"""
    try:
        proc = subprocess.run(
            [sys.executable, "-c", probe_script],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
            creationflags=SUBPROCESS_FLAGS,
        )
        output = (proc.stdout or proc.stderr or "").strip()
        if proc.returncode == 0:
            return True, f"faster-whisper CUDA probe passed: {output}"
        return False, f"faster-whisper CUDA unavailable ({output}); falling back to CPU int8."
    except Exception as exc:
        return False, f"faster-whisper CUDA probe error ({exc}); falling back to CPU int8."


@lru_cache(maxsize=1)
def detect_hardware() -> HardwareCapabilities:
    """Run startup hardware diagnostics and cache the result."""
    diagnostics: list[str] = []

    gpu_name = _detect_gpu_name()
    if gpu_name:
        diagnostics.append(f"Detected GPU: {gpu_name}")
    else:
        diagnostics.append("No NVIDIA GPU detected via nvidia-smi.")

    ffmpeg_path = _find_binary("ffmpeg")
    ffprobe_path = _find_binary("ffprobe")
    ffmpeg_available = ffmpeg_path is not None
    ffmpeg_version = _get_ffmpeg_version(ffmpeg_path) if ffmpeg_path else None

    if ffmpeg_available and ffmpeg_path:
        diagnostics.append(f"FFmpeg found: {ffmpeg_path}")
        if ffmpeg_version:
            diagnostics.append(ffmpeg_version)
        nvenc_ok, nvenc_msg = _probe_nvenc(ffmpeg_path)
        diagnostics.append(nvenc_msg)
    else:
        nvenc_ok = False
        diagnostics.append(FFMPEG_INSTALL_HINT)

    whisper_cuda_ok, whisper_msg = _probe_whisper_cuda()
    diagnostics.append(whisper_msg)

    caps = HardwareCapabilities(
        ffmpeg_available=ffmpeg_available,
        ffmpeg_path=ffmpeg_path,
        ffprobe_path=ffprobe_path,
        ffmpeg_version=ffmpeg_version,
        nvenc_available=nvenc_ok,
        video_encoder="h264_nvenc" if nvenc_ok else "libx264",
        whisper_device="cuda" if whisper_cuda_ok else "cpu",
        whisper_compute_type="int8",
        gpu_name=gpu_name,
        diagnostics=diagnostics,
    )
    logger.info(
        "Hardware check complete | ffmpeg=%s | encoder=%s | whisper=%s (%s)",
        caps.ffmpeg_available,
        caps.video_encoder,
        caps.whisper_device,
        caps.whisper_compute_type,
    )
    return caps


def refresh_hardware_cache() -> HardwareCapabilities:
    """Clear cached hardware diagnostics and re-run detection."""
    detect_hardware.cache_clear()
    return detect_hardware()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    hw = detect_hardware()
    print("=== Clipdot Hardware Diagnostics ===")
    print(f"FFmpeg Available : {hw.ffmpeg_available} ({hw.ffmpeg_path})")
    print(f"FFprobe Path     : {hw.ffprobe_path}")
    print(f"GPU              : {hw.gpu_name or 'None'}")
    print(f"Video Encoder    : {hw.video_encoder} ({hw.encoder_badge})")
    print(f"Whisper Runtime  : {hw.whisper_device} / {hw.whisper_compute_type} ({hw.whisper_badge})")
    print("Details:")
    for line in hw.diagnostics:
        print(f"  - {line}")
