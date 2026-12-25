# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for building portable Clipdot.exe (native Windows desktop app)."""

from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_dynamic_libs, collect_submodules

ROOT = Path(SPECPATH).resolve()

datas = [
    (str(ROOT / "frontend" / "dist"), "frontend/dist"),
    (str(ROOT / "assets"), "assets"),
]
binaries = []
hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "multipart",
    "python_multipart",
    "server",
]

# Collect native assets & DLLs required for pywebview, faster-whisper, ctranslate2, onnxruntime, yt-dlp
for pkg in ("webview", "pythonnet", "clr_loader", "faster_whisper", "ctranslate2", "onnxruntime", "tokenizers"):
    pkg_datas, pkg_bins, pkg_hidden = collect_all(pkg)
    datas += pkg_datas
    binaries += pkg_bins
    hiddenimports += pkg_hidden

datas += collect_data_files("certifi")
hiddenimports += collect_submodules("yt_dlp")

# Exclude heavy unused UI/test libraries from the standalone desktop executable
excludes = [
    "streamlit",
    "altair",
    "pyarrow",
    "pandas",
    "pydeck",
    "pytest",
    "tkinter",
    "matplotlib",
    "IPython",
    "jupyter",
]

a = Analysis(
    [str(ROOT / "desktop.py")],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Clipdot",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    icon=str(ROOT / "assets" / "clipdot.ico"),
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="Clipdot",
)
