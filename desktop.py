"""Clipdot Native Windows Desktop App Launcher (pywebview Edge WebView2 + embedded FastAPI)."""

from __future__ import annotations

import argparse
import ctypes
import logging
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path
from typing import Any

import uvicorn

from src.config import BASE_DIR, BUNDLE_DIR, IS_FROZEN, OUTPUT_DIR, SUBPROCESS_FLAGS


def _hex_to_colorref(hex_rgb: str) -> int:
    """Convert `#RRGGBB` to Win32 COLORREF (`0x00BBGGRR`)."""
    cleaned = hex_rgb.strip().lstrip("#")
    r = int(cleaned[0:2], 16)
    g = int(cleaned[2:4], 16)
    b = int(cleaned[4:6], 16)
    return (b << 16) | (g << 8) | r


def _apply_windows_titlebar_theme(window: Any, mode: str) -> bool:
    """Sync the native Windows 11 DWM title bar color & caption icons with Light / Dark mode."""
    if sys.platform != "win32" or window is None:
        return False

    hwnd = 0
    try:
        native = getattr(window, "native", None)
        handle = getattr(native, "Handle", None) if native is not None else None
        if handle is not None:
            if hasattr(handle, "ToInt64"):
                hwnd = int(handle.ToInt64())
            else:
                hwnd = int(handle)
    except Exception:
        hwnd = 0

    if not hwnd:
        try:
            hwnd = int(ctypes.windll.user32.FindWindowW(None, str(getattr(window, "title", ""))))
        except Exception:
            return False

    if not hwnd:
        return False

    is_dark = mode.strip().lower() == "dark"
    caption_hex = "#181715" if is_dark else "#FAF6E9"
    text_hex = "#FAF6E9" if is_dark else "#494949"

    try:
        dwmapi = ctypes.windll.dwmapi
        DWMWA_USE_IMMERSIVE_DARK_MODE = 20
        DWMWA_CAPTION_COLOR = 35
        DWMWA_TEXT_COLOR = 36

        dark_val = ctypes.c_int(1 if is_dark else 0)
        caption_val = ctypes.c_uint32(_hex_to_colorref(caption_hex))
        text_val = ctypes.c_uint32(_hex_to_colorref(text_hex))

        dwmapi.DwmSetWindowAttribute(
            ctypes.c_void_p(hwnd),
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            ctypes.byref(dark_val),
            ctypes.sizeof(dark_val),
        )
        dwmapi.DwmSetWindowAttribute(
            ctypes.c_void_p(hwnd),
            DWMWA_CAPTION_COLOR,
            ctypes.byref(caption_val),
            ctypes.sizeof(caption_val),
        )
        dwmapi.DwmSetWindowAttribute(
            ctypes.c_void_p(hwnd),
            DWMWA_TEXT_COLOR,
            ctypes.byref(text_val),
            ctypes.sizeof(text_val),
        )
        return True
    except Exception:
        return False


def _configure_logging() -> None:
    """Route logs safely to a local log file when running as a windowless frozen .exe."""
    handlers: list[logging.Handler] = []
    if IS_FROZEN or sys.stderr is None:
        log_file = BASE_DIR / "clipdot.log"
        handlers.append(logging.FileHandler(log_file, encoding="utf-8"))
    else:
        handlers.append(logging.StreamHandler(sys.stderr))

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
        handlers=handlers,
        force=True,
    )


def _find_available_port(preferred: int = 8501) -> int:
    """Use `preferred` port if free, otherwise ask the OS for an ephemeral free localhost port."""
    for candidate in (preferred, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind(("127.0.0.1", candidate))
                return int(sock.getsockname()[1])
            except OSError:
                continue
    raise RuntimeError("Could not bind a local port for Clipdot backend.")


def _wait_for_health(url: str, timeout_seconds: float = 20.0) -> bool:
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.5) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.2)
    return False


def _start_backend(port: int) -> tuple[uvicorn.Server, threading.Thread]:
    import server as clipdot_server

    config = uvicorn.Config(
        app=clipdot_server.app,
        host="127.0.0.1",
        port=port,
        log_level="warning",
        # Critical for PyInstaller --noconsole where sys.stdout/stderr may be None
        log_config=None,
    )
    uvi_server = uvicorn.Server(config=config)
    # Disable signal handler registration since Uvicorn runs inside a worker thread
    uvi_server.install_signal_handlers = lambda: None  # type: ignore[method-assign]

    thread = threading.Thread(target=uvi_server.run, name="clipdot-backend", daemon=True)
    thread.start()
    return uvi_server, thread


class DesktopBridge:
    """Native JS-to-Python bridge exposed to the pywebview window as `window.pywebview.api`."""

    def __init__(self) -> None:
        # Leading underscore prevents pywebview from recursively introspecting WinForms window objects
        self._window: Any = None

    def _resolve_clip(self, video_slug: str, filename: str) -> Path | None:
        base = OUTPUT_DIR.resolve()
        target = (base / video_slug / filename).resolve()
        if str(target).startswith(str(base)) and target.is_file():
            return target
        return None

    def save_clip(self, video_slug: str, filename: str) -> dict[str, Any]:
        """Open a native Windows Save As dialog and copy the rendered MP4 to the chosen destination."""
        import webview

        src = self._resolve_clip(video_slug, filename)
        if src is None:
            return {"saved": False, "error": "Clip file not found on disk."}

        downloads_dir = Path.home() / "Downloads"
        initial_dir = str(downloads_dir if downloads_dir.exists() else Path.home())

        if self._window is None:
            return {"saved": False, "error": "Desktop window is not ready."}

        result = self._window.create_file_dialog(
            webview.FileDialog.SAVE,
            directory=initial_dir,
            save_filename=src.name,
            file_types=("MP4 Video (*.mp4)", "All files (*.*)"),
        )
        if not result:
            return {"saved": False, "cancelled": True}

        dest_raw = result[0] if isinstance(result, (list, tuple)) else str(result)
        if not dest_raw:
            return {"saved": False, "cancelled": True}

        dest = Path(dest_raw)
        if dest.suffix.lower() != ".mp4":
            dest = dest.with_suffix(".mp4")

        try:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
            return {"saved": True, "path": str(dest)}
        except Exception as exc:
            return {"saved": False, "error": str(exc)}

    def save_thumbnail(self, video_slug: str, filename: str) -> dict[str, Any]:
        """Open a native Windows Save As dialog and copy the generated JPEG thumbnail."""
        import webview

        src = self._resolve_clip(video_slug, filename)
        if src is None:
            return {"saved": False, "error": "Thumbnail file not found on disk."}

        downloads_dir = Path.home() / "Downloads"
        initial_dir = str(downloads_dir if downloads_dir.exists() else Path.home())

        if self._window is None:
            return {"saved": False, "error": "Desktop window is not ready."}

        result = self._window.create_file_dialog(
            webview.FileDialog.SAVE,
            directory=initial_dir,
            save_filename=src.name,
            file_types=("JPEG Image (*.jpg)", "All files (*.*)"),
        )
        if not result:
            return {"saved": False, "cancelled": True}

        dest_raw = result[0] if isinstance(result, (list, tuple)) else str(result)
        if not dest_raw:
            return {"saved": False, "cancelled": True}

        dest = Path(dest_raw)
        if dest.suffix.lower() not in (".jpg", ".jpeg"):
            dest = dest.with_suffix(".jpg")

        try:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
            return {"saved": True, "path": str(dest)}
        except Exception as exc:
            return {"saved": False, "error": str(exc)}

    def reveal_clip(self, video_slug: str, filename: str) -> dict[str, Any]:
        """Open Windows Explorer with the clip MP4 highlighted."""
        src = self._resolve_clip(video_slug, filename)
        if src is None:
            return {"opened": False, "error": "Clip file not found."}
        if sys.platform == "win32":
            subprocess.Popen(["explorer", "/select,", str(src)], creationflags=SUBPROCESS_FLAGS)
        return {"opened": True, "path": str(src)}

    def pick_local_video(self) -> dict[str, Any]:
        """Open a native Windows Open File dialog for zero-copy local video selection."""
        import webview

        if self._window is None:
            return {"selected": False, "error": "Desktop window is not ready."}

        videos_dir = Path.home() / "Videos"
        downloads_dir = Path.home() / "Downloads"
        initial_dir = str(
            videos_dir if videos_dir.exists() else downloads_dir if downloads_dir.exists() else Path.home()
        )

        result = self._window.create_file_dialog(
            webview.FileDialog.OPEN,
            directory=initial_dir,
            allow_multiple=False,
            file_types=(
                "Video Files (*.mp4;*.mkv;*.mov;*.webm;*.avi;*.m4v)",
                "All files (*.*)",
            ),
        )
        if not result:
            return {"selected": False, "cancelled": True}

        picked = result[0] if isinstance(result, (list, tuple)) else str(result)
        if not picked:
            return {"selected": False, "cancelled": True}

        path_obj = Path(picked)
        if not path_obj.is_file():
            return {"selected": False, "error": "Selected video file does not exist."}

        return {"selected": True, "path": str(path_obj.resolve()), "filename": path_obj.name}

    def set_titlebar_theme(self, mode: str) -> dict[str, Any]:
        """Update the native Windows 11 title bar to match Light (#FAF6E9) or Dark (#181715) mode."""
        ok = _apply_windows_titlebar_theme(self._window, mode)
        return {"applied": ok, "mode": mode}


def main() -> None:
    parser = argparse.ArgumentParser(description="Launch Clipdot Local AI Studio.")
    parser.add_argument(
        "--web",
        action="store_true",
        help="Open in your default web browser instead of the native desktop window.",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=8501,
        help="Preferred localhost port (falls back to a free port automatically if busy).",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Self-test backend boot & health check, then exit cleanly (used by CI/build verification).",
    )
    args = parser.parse_args()

    _configure_logging()
    logger = logging.getLogger("clipdot.desktop")

    port = _find_available_port(args.port)
    base_url = f"http://127.0.0.1:{port}"
    health_url = f"{base_url}/api/health"

    logger.info("Starting embedded Clipdot backend on %s (frozen=%s)", base_url, IS_FROZEN)
    uvi_server, server_thread = _start_backend(port)

    if not _wait_for_health(health_url, timeout_seconds=25.0):
        logger.error("Clipdot backend failed to pass health check at %s", health_url)
        uvi_server.should_exit = True
        sys.exit(1)

    if args.check:
        logger.info("Self-check passed: %s returned 200 OK.", health_url)
        print(f"CLIPDOT_SELF_CHECK_OK:{port}")
        uvi_server.should_exit = True
        server_thread.join(timeout=3.0)
        return

    if args.web:
        logger.info("Opening Clipdot in default browser at %s", base_url)
        webbrowser.open(base_url)
        try:
            while server_thread.is_alive():
                server_thread.join(timeout=0.5)
        except KeyboardInterrupt:
            pass
        finally:
            uvi_server.should_exit = True
            server_thread.join(timeout=3.0)
        return

    try:
        import webview
    except Exception as exc:
        logger.warning("pywebview unavailable (%s); falling back to browser mode.", exc)
        webbrowser.open(base_url)
        try:
            while server_thread.is_alive():
                server_thread.join(timeout=0.5)
        except KeyboardInterrupt:
            pass
        finally:
            uvi_server.should_exit = True
            server_thread.join(timeout=3.0)
        return

    icon_candidates = [
        BUNDLE_DIR / "assets" / "clipdot.ico",
        BASE_DIR / "assets" / "clipdot.ico",
    ]
    icon_path: str | None = next((str(p) for p in icon_candidates if p.exists()), None)

    bridge = DesktopBridge()
    window = webview.create_window(
        title="Clipdot — Local AI Studio",
        url=base_url,
        js_api=bridge,
        width=1440,
        height=900,
        min_size=(1024, 680),
        resizable=True,
        background_color="#FAF6E9",
        text_select=True,
    )
    bridge._window = window

    if window is not None:
        def _on_shown() -> None:
            # Apply warm light parchment title bar immediately on startup (UI will sync dark mode if saved)
            _apply_windows_titlebar_theme(window, "light")

        def _on_closed() -> None:
            logger.info("Desktop window closed; shutting down backend.")
            uvi_server.should_exit = True

        window.events.shown += _on_shown
        window.events.closed += _on_closed

    storage_dir = BASE_DIR / "temp" / "_webview_cache"
    storage_dir.mkdir(parents=True, exist_ok=True)

    try:
        webview.start(
            gui="edgechromium" if sys.platform == "win32" else None,
            private_mode=False,
            storage_path=str(storage_dir),
            icon=icon_path,
        )
    finally:
        uvi_server.should_exit = True
        server_thread.join(timeout=3.0)


if __name__ == "__main__":
    main()
