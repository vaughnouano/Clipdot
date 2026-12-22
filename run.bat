@echo off
setlocal enabledelayedexpansion

cd /d "%~dp0"

echo ========================================================
echo   Clipdot - Local AI YouTube-to-Shorts Auto-Clipper
echo ========================================================
echo.

REM Ensure WinGet links / freshly installed Gyan.FFmpeg are on PATH
if exist "%LOCALAPPDATA%\Microsoft\WinGet\Links" (
    set "PATH=%LOCALAPPDATA%\Microsoft\WinGet\Links;!PATH!"
)
where ffmpeg >nul 2>&1
if errorlevel 1 (
    for /d %%P in ("%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*") do (
        for /d %%B in ("%%P\*") do (
            if exist "%%B\bin\ffmpeg.exe" (
                set "PATH=%%B\bin;!PATH!"
            )
        )
    )
)

REM 1. Check uv installation
where uv >nul 2>&1
if errorlevel 1 (
    echo [ERROR] 'uv' was not found on your PATH.
    echo Please install uv by running this command in PowerShell:
    echo.
    echo   powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 ^| iex"
    echo.
    echo After installing uv, close this window and run run.bat again.
    pause
    exit /b 1
)

REM 2. Check FFmpeg installation
where ffmpeg >nul 2>&1
if errorlevel 1 (
    echo [ERROR] FFmpeg was not found on your PATH.
    echo Please install FFmpeg by running this command in PowerShell or Command Prompt:
    echo.
    echo   winget install Gyan.FFmpeg
    echo.
    echo After installation finishes, restart your terminal / PC and run run.bat again.
    pause
    exit /b 1
)

REM 3. Ensure local workspace directories exist
if not exist "temp" mkdir "temp"
if not exist "output" mkdir "output"

REM 4. Create .env from .env.example if missing
if not exist ".env" (
    if exist ".env.example" (
        copy /y ".env.example" ".env" >nul
    )
)

REM 5. Sync Python environment and dependencies via uv
echo [1/2] Syncing Python dependencies with uv...
uv sync
if errorlevel 1 (
    echo.
    echo [ERROR] Failed to set up the Python environment with uv.
    pause
    exit /b 1
)

REM 6. Launch Streamlit app in browser
echo.
echo [2/2] Starting Clipdot at http://localhost:8501 ...
echo Press Ctrl+C in this window to stop the app.
echo.
uv run streamlit run app.py --server.port 8501 --browser.gatherUsageStats false --server.showEmailPrompt false
if errorlevel 1 (
    echo.
    echo [ERROR] Clipdot exited with an error.
    pause
    exit /b 1
)

endlocal
