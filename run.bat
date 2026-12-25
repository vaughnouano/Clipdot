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
echo [1/3] Syncing Python dependencies with uv...
uv sync
if errorlevel 1 (
    echo.
    echo [ERROR] Failed to set up the Python environment with uv.
    pause
    exit /b 1
)

REM 6. Build frontend production bundle if not yet built
if not exist "frontend\dist\index.html" (
    echo.
    echo [2/3] Building Clipdot web UI (React + Tailwind + shadcn/ui)...
    where npm >nul 2>&1
    if errorlevel 1 (
        echo [ERROR] Node.js / npm was not found on PATH to build the frontend.
        echo Install Node.js LTS via: winget install OpenJS.NodeJS.LTS
        pause
        exit /b 1
    )
    pushd frontend
    if not exist "node_modules" (
        call npm install
        if errorlevel 1 (
            popd
            pause
            exit /b 1
        )
    )
    call npm run build
    if errorlevel 1 (
        popd
        pause
        exit /b 1
    )
    popd
) else (
    echo [2/3] Frontend bundle ready.
)

REM 7. Launch Clipdot FastAPI + React UI and open default browser
echo.
echo [3/3] Starting Clipdot at http://localhost:8501 ...
echo Press Ctrl+C in this window to stop the app.
echo.
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:8501"
uv run python server.py
if errorlevel 1 (
    echo.
    echo [ERROR] Clipdot exited with an error.
    pause
    exit /b 1
)

endlocal
