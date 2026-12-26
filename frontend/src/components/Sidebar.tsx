import React, { useRef, useState } from "react";
import {
  Activity,
  Bot,
  Check,
  Cloud,
  Cookie,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Moon,
  PanelLeftClose,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Timer,
  Trash2,
  Upload,
  WifiOff,
} from "lucide-react";
import { ClipdotLogo } from "@/components/ClipdotLogo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import type { AiProvider, AppConfig, HardwareInfo, LayoutMode, OllamaStatus, ThemeMode, UsageStats } from "@/types";

export type FaceCornerPreset = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export const FACE_CORNER_COORDS: Record<FaceCornerPreset, { x: number; y: number; label: string }> = {
  "top-left": { x: -0.78, y: -0.75, label: "Top-L" },
  "top-right": { x: 0.78, y: -0.75, label: "Top-R" },
  "bottom-left": { x: -0.78, y: 0.75, label: "Bot-L" },
  "bottom-right": { x: 0.78, y: 0.75, label: "Bot-R" },
};

function formatStopwatch(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

interface SidebarProps {
  config: AppConfig;
  hardware: HardwareInfo;
  ollama: OllamaStatus;
  usage: UsageStats;
  theme: ThemeMode;
  onToggleTheme: () => void;
  isRunning: boolean;
  activeStage: number;
  elapsedSeconds: number;
  lastRunElapsed: number | null;
  onCloseSidebar: () => void;
  // Options state
  layoutMode: LayoutMode;
  onLayoutModeChange: (m: LayoutMode) => void;
  faceCorner: FaceCornerPreset;
  onFaceCornerChange: (c: FaceCornerPreset) => void;
  clipCount: number;
  onClipCountChange: (v: number) => void;
  durationRange: [number, number];
  onDurationRangeChange: (v: [number, number]) => void;
  whisperModel: string;
  onWhisperModelChange: (v: string) => void;
  captionPreset: string;
  onCaptionPresetChange: (v: string) => void;
  autoCleanTemp: boolean;
  onAutoCleanTempChange: (v: boolean) => void;
  tempItemsCount: number;
  onClearTemp: () => Promise<void>;
  // Cookies
  cookiesActive: boolean;
  onUploadCookies: (file: File) => Promise<void>;
  onDeleteCookies: () => Promise<void>;
  // AI Engine
  aiProvider: AiProvider;
  onAiProviderChange: (p: AiProvider) => void;
  ollamaModel: string;
  onOllamaModelChange: (m: string) => void;
  onRefreshOllama: () => Promise<void>;
  onPullOllamaModel: (model: string) => Promise<void>;
  apiKeyConfigured: boolean;
  apiKeyMasked: string;
  geminiModel: string;
  onGeminiModelChange: (v: string) => void;
  onSaveApiKey: (key: string) => Promise<void>;
  // Hardware
  onRefreshHardware: () => Promise<void>;
}

export function Sidebar({
  config,
  hardware,
  ollama,
  usage,
  theme,
  onToggleTheme,
  isRunning,
  activeStage,
  elapsedSeconds,
  lastRunElapsed,
  onCloseSidebar,
  layoutMode,
  onLayoutModeChange,
  faceCorner,
  onFaceCornerChange,
  clipCount,
  onClipCountChange,
  durationRange,
  onDurationRangeChange,
  whisperModel,
  onWhisperModelChange,
  captionPreset,
  onCaptionPresetChange,
  autoCleanTemp,
  onAutoCleanTempChange,
  tempItemsCount,
  onClearTemp,
  cookiesActive,
  onUploadCookies,
  onDeleteCookies,
  aiProvider,
  onAiProviderChange,
  ollamaModel,
  onOllamaModelChange,
  onRefreshOllama,
  onPullOllamaModel,
  apiKeyConfigured,
  apiKeyMasked,
  geminiModel,
  onGeminiModelChange,
  onSaveApiKey,
  onRefreshHardware,
}: SidebarProps) {
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [keySavedFlash, setKeySavedFlash] = useState(false);
  const [refreshingHw, setRefreshingHw] = useState(false);
  const [refreshingOllama, setRefreshingOllama] = useState(false);
  const [pullingModel, setPullingModel] = useState<string | null>(null);
  const [ollamaPullError, setOllamaPullError] = useState<string | null>(null);
  const [clearingTemp, setClearingTemp] = useState(false);
  const cookieInputRef = useRef<HTMLInputElement>(null);

  const selectedPreset = config.caption_presets.find((p) => p.name === captionPreset);
  const ollamaModelOptions =
    ollama.models.length > 0 ? ollama.models : config.recommended_ollama_models;

  const pipelinePct =
    activeStage <= 0 ? 0 : Math.min(100, Math.round((activeStage / 6) * 100));

  function formatTokens(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(n);
  }

  async function handleRefreshOllama() {
    setRefreshingOllama(true);
    setOllamaPullError(null);
    try {
      await onRefreshOllama();
    } finally {
      setRefreshingOllama(false);
    }
  }

  async function handlePullModel(modelToPull: string) {
    setPullingModel(modelToPull);
    setOllamaPullError(null);
    try {
      await onPullOllamaModel(modelToPull);
    } catch (err) {
      setOllamaPullError(err instanceof Error ? err.message : "Failed to pull model.");
    } finally {
      setPullingModel(null);
    }
  }

  async function handleSaveKey(e: React.FormEvent) {
    e.preventDefault();
    if (!apiKeyDraft.trim()) return;
    setSavingKey(true);
    try {
      await onSaveApiKey(apiKeyDraft.trim());
      setApiKeyDraft("");
      setKeySavedFlash(true);
      setTimeout(() => setKeySavedFlash(false), 2200);
    } finally {
      setSavingKey(false);
    }
  }

  async function handleClearKey() {
    setSavingKey(true);
    try {
      await onSaveApiKey("");
      setApiKeyDraft("");
    } finally {
      setSavingKey(false);
    }
  }

  async function handleRefreshHw() {
    setRefreshingHw(true);
    try {
      await onRefreshHardware();
    } finally {
      setRefreshingHw(false);
    }
  }

  async function handleClearTemp() {
    setClearingTemp(true);
    try {
      await onClearTemp();
    } finally {
      setClearingTemp(false);
    }
  }

  async function handleCookieFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    await onUploadCookies(file);
    e.target.value = "";
  }

  return (
    <aside className="sidebar-shell font-mono flex flex-col gap-3.5 w-full lg:w-[356px] xl:w-[372px] shrink-0 lg:sticky lg:top-0 lg:min-h-screen lg:max-h-screen lg:overflow-y-auto px-4 py-4 sm:px-5 lg:py-5 border-b lg:border-b-0 lg:border-r">
      {/* Sidebar Brand Header + Dark Mode Toggle + Collapse */}
      <div className="flex items-center justify-between gap-2 px-1 pb-1">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-card border border-border flex items-center justify-center shadow-[0_1px_3px_rgba(0,0,0,0.08)]">
            <ClipdotLogo className="h-5 w-5 text-foreground" />
          </div>
          <div className="flex flex-col">
            <span className="text-[13px] font-bold tracking-[-0.03em] text-foreground leading-tight">
              Clipdot
            </span>
            <span className="text-[10px] text-muted-foreground leading-tight">local studio</span>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onToggleTheme}
            title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
            aria-label={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
            className="h-8 w-8 rounded-xl"
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onCloseSidebar}
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
            className="h-8 w-8 rounded-xl"
          >
            <PanelLeftClose className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* ================================================================
          GROUP 1: Outer recessed tray housing AI Usage + Clip & Caption Options
         ================================================================ */}
      <div className="surface-tray rounded-[24px] p-2.5 flex flex-col gap-2.5">
        {/* Nested Card A: Real Pipeline Progress, Live Stopwatch & Token Usage */}
        <Card className="rounded-[18px] p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <Badge variant="secondary" className="text-[10.5px]">
              <Sparkles className="h-3 w-3 opacity-75" />
              AI Usage
            </Badge>
            {isRunning ? (
              <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold tabular-nums text-foreground">
                <Timer className="h-3 w-3 opacity-70" />
                {formatStopwatch(elapsedSeconds)} · {pipelinePct}%
              </span>
            ) : (
              <a
                href="https://aistudio.google.com/rate-limit"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[10.5px] text-muted-foreground hover:text-foreground transition-colors"
                title="View Gemini free-tier rate limits in Google AI Studio"
              >
                Quota
                <ExternalLink className="h-2.5 w-2.5" />
              </a>
            )}
          </div>

          <Progress value={pipelinePct} className="h-2" />

          <div className="mt-2.5 flex items-center justify-between text-[10.5px] text-foreground/72 tabular-nums">
            <span
              title={`Prompt: ${usage.prompt_tokens_today.toLocaleString()} · Output: ${usage.output_tokens_today.toLocaleString()}`}
            >
              {formatTokens(usage.total_tokens_today)} tok today
            </span>
            <span>
              {usage.requests_today} {usage.requests_today === 1 ? "call" : "calls"} today
            </span>
          </div>

          <div className="mt-1 flex items-center justify-between text-[10px] text-muted-foreground tabular-nums">
            <span>
              {isRunning
                ? `Stage ${activeStage}/6 active`
                : lastRunElapsed !== null
                  ? `Last run: ${formatStopwatch(lastRunElapsed)}`
                  : "Idle"}
            </span>
            <span>{usage.total_clips_generated} clips total</span>
          </div>
        </Card>

        {/* Nested Card B: Clip & Caption Options */}
        <Card className="rounded-[18px] p-4 flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <Badge variant="secondary" className="text-[10.5px]">
              <SlidersHorizontal className="h-3 w-3 opacity-75" />
              Clip &amp; Caption Options
            </Badge>
          </div>

          {/* Video Layout Mode Selector (Standard / Split Streamer+Gameplay / Wide Blur / Draft) */}
          <div className="space-y-2">
            <Label>Video Layout</Label>
            <Select
              value={layoutMode}
              onValueChange={(v) => onLayoutModeChange(v as LayoutMode)}
              disabled={isRunning}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="font-mono">
                <SelectItem value="fill">9:16 Fill (Standard Crop)</SelectItem>
                <SelectItem value="split">Split Screen (Facecam + Gameplay)</SelectItem>
                <SelectItem value="wide">Wide 16:9 + Blur Backdrop</SelectItem>
                <SelectItem value="uncropped">Uncropped 16:9 Draft (Crop Later)</SelectItem>
              </SelectContent>
            </Select>

            {layoutMode === "split" && (
              <div className="space-y-1.5 pt-0.5">
                <span className="text-[10px] text-muted-foreground">Facecam Corner Preset</span>
                <div className="grid grid-cols-4 gap-1">
                  {(Object.keys(FACE_CORNER_COORDS) as FaceCornerPreset[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      disabled={isRunning}
                      onClick={() => onFaceCornerChange(key)}
                      className={`rounded-lg py-1 text-[10px] transition-all cursor-pointer ${
                        faceCorner === key
                          ? "bg-primary text-primary-foreground font-semibold"
                          : "micro-pill text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {FACE_CORNER_COORDS[key].label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {layoutMode === "uncropped" && (
              <p className="text-[10px] text-muted-foreground leading-snug">
                Cuts &amp; transcribes once; adjust crop/split later in Edit Clip with zero AI re-run.
              </p>
            )}
          </div>

          {/* Clip count slider */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Clips to Generate</Label>
              <span className="text-[11px] font-semibold tabular-nums text-foreground">
                {String(clipCount).padStart(2, "0")} {clipCount === 1 ? "clip" : "clips"}
              </span>
            </div>
            <Slider
              min={config.min_clip_count}
              max={config.max_clip_count}
              step={1}
              value={[clipCount]}
              onValueChange={(vals) => onClipCountChange(vals[0])}
              disabled={isRunning}
            />
          </div>

          {/* Min/Max duration range slider */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Clip Duration</Label>
              <span className="text-[11px] font-semibold tabular-nums text-foreground">
                {durationRange[0]}s – {durationRange[1]}s
              </span>
            </div>
            <Slider
              min={15}
              max={120}
              step={5}
              minStepsBetweenThumbs={1}
              value={durationRange}
              onValueChange={(vals) => {
                if (vals.length === 2) {
                  onDurationRangeChange([vals[0], vals[1]]);
                }
              }}
              disabled={isRunning}
            />
          </div>

          {/* Whisper model selector */}
          <div className="space-y-1.5">
            <Label>Whisper Model (Local)</Label>
            <Select value={whisperModel} onValueChange={onWhisperModelChange} disabled={isRunning}>
              <SelectTrigger>
                <SelectValue placeholder="Select whisper model" />
              </SelectTrigger>
              <SelectContent className="font-mono">
                {config.whisper_models.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m === "base" ? "base · fastest (int8)" : "small · sharper timing (int8)"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Caption style preset selector + live swatch */}
          <div className="space-y-2">
            <Label>Caption Style</Label>
            <Select value={captionPreset} onValueChange={onCaptionPresetChange} disabled={isRunning}>
              <SelectTrigger>
                <SelectValue placeholder="Select caption style" />
              </SelectTrigger>
              <SelectContent className="font-mono">
                {config.caption_presets.map((p) => (
                  <SelectItem key={p.name} value={p.name}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {selectedPreset && (
              <div className="surface-well rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[10.5px] font-bold tracking-wide">
                  <span
                    className="px-1.5 py-0.5 rounded bg-[#2d2c28] text-white text-[10px]"
                    style={{ color: selectedPreset.highlight_color_hex }}
                  >
                    {selectedPreset.uppercase ? "VIRAL" : "Viral"}
                  </span>
                  <span className="text-foreground/75 text-[10px] font-medium">
                    {selectedPreset.uppercase ? "HOOK READY" : "Hook ready"}
                  </span>
                </div>
                <span
                  className="h-3 w-3 rounded-full border border-border shrink-0"
                  style={{ backgroundColor: selectedPreset.highlight_color_hex }}
                  title={`Highlight ${selectedPreset.highlight_color_hex}`}
                />
              </div>
            )}
          </div>

          <Separator />

          {/* Optional cookies.txt + temp cache controls */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] text-foreground/80">
                <Cookie className="h-3.5 w-3.5 text-muted-foreground" />
                <span>YouTube cookies.txt</span>
              </div>
              <input
                ref={cookieInputRef}
                type="file"
                accept=".txt"
                className="hidden"
                onChange={handleCookieFile}
              />
              {cookiesActive ? (
                <div className="flex items-center gap-1.5">
                  <Badge variant="outline" className="text-[10px] py-0 px-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    Loaded
                  </Badge>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6"
                    onClick={onDeleteCookies}
                    title="Remove cookies.txt"
                    disabled={isRunning}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-[10.5px]"
                  onClick={() => cookieInputRef.current?.click()}
                  disabled={isRunning}
                >
                  <Upload className="h-3 w-3" />
                  Upload
                </Button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="auto-clean-switch" className="cursor-pointer">
                Auto-clean temp/
              </Label>
              <div className="flex items-center gap-2">
                {tempItemsCount > 0 && (
                  <button
                    type="button"
                    onClick={handleClearTemp}
                    disabled={clearingTemp || isRunning}
                    className="text-[10px] underline underline-offset-2 text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    clear ({tempItemsCount})
                  </button>
                )}
                <Switch
                  id="auto-clean-switch"
                  checked={autoCleanTemp}
                  onCheckedChange={onAutoCleanTempChange}
                  disabled={isRunning}
                />
              </div>
            </div>
          </div>
        </Card>
      </div>

      {/* ================================================================
          GROUP 2: AI Engine Configuration (Ollama | Offline | Gemini)
         ================================================================ */}
      <Card className="p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Badge variant="secondary" className="text-[10.5px]">
            {aiProvider === "ollama" ? (
              <Bot className="h-3 w-3 opacity-75" />
            ) : aiProvider === "offline" ? (
              <WifiOff className="h-3 w-3 opacity-75" />
            ) : (
              <Cloud className="h-3 w-3 opacity-75" />
            )}
            AI Engine
          </Badge>
          <span className="inline-flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                aiProvider === "offline"
                  ? "bg-emerald-500"
                  : aiProvider === "ollama"
                    ? ollama.available
                      ? "bg-emerald-500"
                      : "bg-amber-500"
                    : apiKeyConfigured
                      ? "bg-emerald-500"
                      : "bg-amber-500"
              }`}
            />
            {aiProvider === "offline"
              ? "Zero Limits"
              : aiProvider === "ollama"
                ? ollama.available
                  ? "Local Ready"
                  : "Offline"
                : keySavedFlash
                  ? "Saved"
                  : apiKeyConfigured
                    ? "Ready"
                    : "No Key"}
          </span>
        </div>

        <div className="surface-tray rounded-xl p-1 grid grid-cols-3 gap-1">
          {(
            [
              { id: "ollama", label: "Ollama" },
              { id: "offline", label: "Offline" },
              { id: "gemini", label: "Gemini" },
            ] as const
          ).map((tab) => {
            const active = aiProvider === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                disabled={isRunning}
                onClick={() => onAiProviderChange(tab.id)}
                className={`rounded-lg py-1.5 text-[10.5px] transition-all cursor-pointer ${
                  active
                    ? "bg-primary text-primary-foreground font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {aiProvider === "ollama" && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <Label>Local Model (0 API limits)</Label>
              <button
                type="button"
                onClick={handleRefreshOllama}
                disabled={refreshingOllama}
                className="inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground cursor-pointer"
                title="Re-scan installed Ollama models"
              >
                <RefreshCw className={`h-2.5 w-2.5 ${refreshingOllama ? "animate-spin" : ""}`} />
                Refresh
              </button>
            </div>

            <Select value={ollamaModel} onValueChange={onOllamaModelChange} disabled={isRunning}>
              <SelectTrigger>
                <SelectValue placeholder="Select local Ollama model" />
              </SelectTrigger>
              <SelectContent className="font-mono">
                {ollamaModelOptions.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {!ollama.available ? (
              <div className="surface-well rounded-xl p-2.5 space-y-1.5 text-[10.5px] text-foreground/75">
                <p>
                  Ollama isn&apos;t running locally yet. Start Ollama, or switch to{" "}
                  <button
                    type="button"
                    onClick={() => onAiProviderChange("offline")}
                    className="underline font-semibold text-foreground cursor-pointer"
                  >
                    Offline
                  </button>{" "}
                  mode for instant zero-setup clipping.
                </p>
                <a
                  href="https://ollama.com/download"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                >
                  Download Ollama
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              </div>
            ) : ollama.models.length === 0 ? (
              <div className="surface-well rounded-xl p-2.5 space-y-2 text-[10.5px] text-foreground/75">
                <p>Ollama is running with no models pulled yet. Pull a fast model:</p>
                <Button
                  type="button"
                  size="sm"
                  className="w-full h-8 text-[10.5px]"
                  onClick={() => handlePullModel(ollamaModel || "qwen2.5:3b")}
                  disabled={pullingModel !== null || isRunning}
                >
                  {pullingModel ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Pulling {pullingModel}...
                    </>
                  ) : (
                    <>
                      <Download className="h-3 w-3" />
                      Pull {ollamaModel || "qwen2.5:3b"}
                    </>
                  )}
                </Button>
              </div>
            ) : (
              <p className="text-[10px] text-muted-foreground">
                {ollama.models.length} local {ollama.models.length === 1 ? "model" : "models"} ready (qwen3 fast-mode supported)
              </p>
            )}

            {ollamaPullError && (
              <p className="text-[10px] text-destructive leading-snug">{ollamaPullError}</p>
            )}
          </div>
        )}

        {aiProvider === "offline" && (
          <div className="surface-well rounded-xl p-3 space-y-1.5 text-[10.5px] leading-relaxed text-foreground/75">
            <p className="font-semibold text-foreground">100% Local · Zero API Keys · Zero Quotas</p>
            <p>
              Combines YouTube&apos;s &ldquo;Most Replayed&rdquo; heatmap peaks with transcript hook
              scoring &amp; sentence boundary snapping. Unlimited runs offline.
            </p>
          </div>
        )}

        {aiProvider === "gemini" && (
          <>
            <form onSubmit={handleSaveKey} className="space-y-2">
              <div className="relative flex items-center gap-1.5">
                <div className="relative flex-1">
                  <Input
                    id="gemini-api-key"
                    name="gemini-api-key"
                    autoComplete="new-password"
                    type={showKey ? "text" : "password"}
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    placeholder={apiKeyConfigured ? apiKeyMasked : "Paste AIza... key"}
                    className="h-9 pr-8 text-[11px]"
                    disabled={savingKey}
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    aria-label={showKey ? "Hide API key" : "Show API key"}
                  >
                    {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                <Button
                  type="submit"
                  size="sm"
                  className="h-9 px-3 shrink-0"
                  disabled={savingKey || !apiKeyDraft.trim()}
                >
                  {keySavedFlash ? <Check className="h-3.5 w-3.5" /> : "Save"}
                </Button>
              </div>

              <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
                >
                  Get free key
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
                {apiKeyConfigured && (
                  <button
                    type="button"
                    onClick={handleClearKey}
                    className="hover:text-destructive transition-colors cursor-pointer"
                  >
                    Remove key
                  </button>
                )}
              </div>
            </form>

            <div className="space-y-1.5">
              <Label>Model (auto-fallback enabled)</Label>
              <Select value={geminiModel} onValueChange={onGeminiModelChange} disabled={isRunning}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="font-mono">
                  {config.gemini_models.map((m) => (
                    <SelectItem key={m} value={m}>
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        )}
      </Card>

      {/* ================================================================
          GROUP 3: Hardware Status
         ================================================================ */}
      <Card className="p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Badge variant="secondary" className="text-[10.5px]">
            <Cpu className="h-3 w-3 opacity-75" />
            Hardware Status
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={handleRefreshHw}
            disabled={refreshingHw}
            title="Re-check hardware"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshingHw ? "animate-spin" : ""}`} />
          </Button>
        </div>

        <CardContent className="p-0 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <div className="surface-well rounded-xl px-2.5 py-2 flex flex-col gap-0.5">
              <span className="text-[9.5px] uppercase tracking-wider text-muted-foreground">Encoder</span>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
                <span
                  className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                    hardware.nvenc_available ? "bg-emerald-500" : "bg-foreground/45"
                  }`}
                />
                {hardware.nvenc_available ? "NVENC" : "libx264"}
              </span>
            </div>

            <div className="surface-well rounded-xl px-2.5 py-2 flex flex-col gap-0.5">
              <span className="text-[9.5px] uppercase tracking-wider text-muted-foreground">Whisper</span>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
                <span
                  className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                    hardware.whisper_device === "cuda" ? "bg-emerald-500" : "bg-foreground/45"
                  }`}
                />
                {hardware.whisper_device === "cuda" ? "GPU CUDA" : "CPU int8"}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between text-[10.5px] text-muted-foreground pt-0.5">
            <span className="truncate max-w-[195px]" title={hardware.gpu_name ?? "No NVIDIA GPU"}>
              {hardware.gpu_name ?? "CPU-only host"}
            </span>

            <Dialog>
              <DialogTrigger asChild>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-[10.5px] font-medium text-foreground/75 hover:text-foreground transition-colors cursor-pointer shrink-0"
                >
                  <Activity className="h-3 w-3" />
                  Details
                </button>
              </DialogTrigger>
              <DialogContent className="font-mono">
                <DialogHeader>
                  <DialogTitle>Hardware Diagnostics</DialogTitle>
                  <DialogDescription>
                    Live FFmpeg, NVENC, and faster-whisper startup probes on this machine.
                  </DialogDescription>
                </DialogHeader>
                <div className="surface-well rounded-xl p-3.5 space-y-1.5 max-h-72 overflow-y-auto">
                  {hardware.diagnostics.map((line, idx) => (
                    <p key={idx} className="text-[11px] leading-relaxed text-foreground/85 break-words">
                      • {line}
                    </p>
                  ))}
                </div>
                <div className="flex justify-end">
                  <Button type="button" variant="secondary" size="sm" onClick={handleRefreshHw}>
                    <RefreshCw className={`h-3.5 w-3.5 ${refreshingHw ? "animate-spin" : ""}`} />
                    Re-check Hardware
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        </CardContent>
      </Card>
    </aside>
  );
}
