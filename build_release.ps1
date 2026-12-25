# Build portable Windows release: dist/Clipdot/Clipdot.exe + dist/Clipdot-Windows-x64.zip
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "=== [1/4] Building React + Tailwind + shadcn/ui frontend ===" -ForegroundColor Cyan
Push-Location frontend
if (-not (Test-Path "node_modules")) {
    npm ci
}
npm run build
Pop-Location

Write-Host "=== [2/4] Syncing Python dependencies with uv ===" -ForegroundColor Cyan
uv sync --dev

Write-Host "=== [3/4] Packaging Clipdot.exe with PyInstaller ===" -ForegroundColor Cyan
uv run pyinstaller --clean --noconfirm clipdot.spec

Write-Host "=== [4/4] Bundling portable FFmpeg and creating release ZIP ===" -ForegroundColor Cyan
$distApp = Join-Path $PSScriptRoot "dist\Clipdot"
$binDir = Join-Path $distApp "bin"
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $distApp "output") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $distApp "temp") | Out-Null

# Locate FFmpeg & FFprobe (from local bin/, PATH, or WinGet Gyan.FFmpeg) and bundle into portable bin/
function Find-ToolPath([string]$name) {
    $local = Join-Path $PSScriptRoot "bin\$name"
    if (Test-Path $local) { return $local }
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $winget = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Gyan.FFmpeg*" -Recurse -Filter $name -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($winget) { return $winget.FullName }
    return $null
}

$ffmpegSrc = Find-ToolPath "ffmpeg.exe"
$ffprobeSrc = Find-ToolPath "ffprobe.exe"
if ($ffmpegSrc -and $ffprobeSrc) {
    Copy-Item $ffmpegSrc (Join-Path $binDir "ffmpeg.exe") -Force
    Copy-Item $ffprobeSrc (Join-Path $binDir "ffprobe.exe") -Force
    Write-Host "Bundled portable FFmpeg & FFprobe into dist\Clipdot\bin\" -ForegroundColor Green
} else {
    Write-Warning "FFmpeg/FFprobe not found locally; users will need `winget install Gyan.FFmpeg` unless bundled."
}

Copy-Item (Join-Path $PSScriptRoot ".env.example") (Join-Path $distApp ".env.example") -Force

@"
Clipdot - Local AI YouTube-to-Shorts Studio (Portable Windows App)
==================================================================

How to Run:
1. Double-click Clipdot.exe to open the native Windows app.
2. Choose your AI Engine in the left sidebar:
   - Ollama (Local AI, zero API limits): Install Ollama from https://ollama.com/download
     and pull a lightweight model like `qwen2.5:3b` (one click inside the app).
   - Offline (Zero LLM): Works immediately with no Ollama and no API key using YouTube
     Most Replayed heatmaps + transcript hook scoring.
   - Gemini (Optional Cloud Free Tier): Paste your free Google AI Studio key.
3. All rendered 9:16 MP4 clips are saved right here inside the `output\` folder.
"@ | Set-Content -Path (Join-Path $distApp "README_PORTABLE.txt") -Encoding UTF8

$zipPath = Join-Path $PSScriptRoot "dist\Clipdot-Windows-x64.zip"
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
Compress-Archive -Path $distApp -DestinationPath $zipPath -CompressionLevel Optimal

$zipSizeMb = [math]::Round((Get-Item $zipPath).Length / 1MB, 1)
Write-Host ""
Write-Host "Build complete!" -ForegroundColor Green
Write-Host "  Portable App : $distApp\Clipdot.exe"
Write-Host "  Release ZIP  : $zipPath ($zipSizeMb MB)"
