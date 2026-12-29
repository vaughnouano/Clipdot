import React, { useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  HardDriveUpload,
  Loader2,
  Play,
  Plus,
  Sparkles,
  Square,
  Terminal,
  Timer,
  Wand2,
  X,
} from "lucide-react";
import { ClipdotLogo } from "@/components/ClipdotLogo";
import { PromptGuideDialog } from "@/components/PromptGuideDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { ActiveVideoMeta, AiProvider, HardwareInfo, PromptPresetInfo } from "@/types";

const PIPELINE_STEPS = [
  { id: 1, num: "01", label: "Transcript" },
  { id: 2, num: "02", label: "AI Select" },
  { id: 3, num: "03", label: "Download" },
  { id: 4, num: "04", label: "Whisper" },
  { id: 5, num: "05", label: "Captions" },
  { id: 6, num: "06", label: "Render" },
];

const QUICK_CUE_CHIPS = [
  { label: "Skip sponsors & intros", text: "Skip channel intros, sponsor reads, and subscribe plugs." },
  { label: "Highest-energy reactions", text: "Prioritize the highest-energy reactions and surprising twists." },
  { label: "Standalone takeaways", text: "Only pick clips that make complete sense on their own without extra context." },
];

function formatStopwatch(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

interface HeroWorkspaceProps {
  url: string;
  onUrlChange: (v: string) => void;
  promptPresets: PromptPresetInfo[];
  promptPreset: string;
  onPromptPresetChange: (presetId: string) => void;
  customPrompt: string;
  onCustomPromptChange: (value: string) => void;
  maxCustomPromptLength: number;
  proCustomPromptsEnabled: boolean;
  onGenerate: () => void;
  onCancel: () => void;
  isRunning: boolean;
  isCancelling: boolean;
  activeStage: number;
  stageLabel: string;
  elapsedSeconds: number;
  lastRunElapsed: number | null;
  activeMeta: ActiveVideoMeta | null;
  logs: string[];
  errorMessage: string | null;
  statusNotice: string | null;
  hardware: HardwareInfo;
  aiProvider: AiProvider;
  apiKeyConfigured: boolean;
}

export function HeroWorkspace({
  url,
  onUrlChange,
  promptPresets,
  promptPreset,
  onPromptPresetChange,
  customPrompt,
  onCustomPromptChange,
  maxCustomPromptLength,
  proCustomPromptsEnabled,
  onGenerate,
  onCancel,
  isRunning,
  isCancelling,
  activeStage,
  stageLabel,
  elapsedSeconds,
  lastRunElapsed,
  activeMeta,
  logs,
  errorMessage,
  statusNotice,
  hardware,
  aiProvider,
  apiKeyConfigured,
}: HeroWorkspaceProps) {
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  const selectedPresetObj =
    promptPresets.find((p) => p.id === promptPreset) ?? promptPresets[0] ?? null;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isRunning) onGenerate();
  }

  function handleAppendCue(snippet: string) {
    const trimmed = customPrompt.trim();
    if (trimmed.toLowerCase().includes(snippet.toLowerCase())) return;
    const combined = trimmed ? `${trimmed} ${snippet}` : snippet;
    onCustomPromptChange(combined.slice(0, maxCustomPromptLength));
  }

  const isCompletedRun = !isRunning && activeStage === 6 && !errorMessage;

  return (
    <Card className="surface-elevated rounded-[26px] p-6 sm:p-7 flex flex-col gap-5">
      {/* Top editorial header row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-card border border-border text-foreground flex items-center justify-center shadow-[0_1px_3px_rgba(0,0,0,0.08)]">
            <ClipdotLogo className="h-5 w-5" />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-semibold tracking-[-0.025em] text-foreground">Clipdot</span>
            <Badge variant="secondary" className="text-[11px] font-medium">
              Local Studio
            </Badge>
          </div>
        </div>

        {/* Live Status + Stopwatch Pill */}
        <div className="flex items-center gap-2">
          {(isRunning || lastRunElapsed !== null) && (
            <Badge variant="secondary" className="px-2.5 py-1 text-[11.5px] font-mono tabular-nums">
              <Timer className={`h-3 w-3 ${isRunning ? "animate-pulse" : "opacity-65"}`} />
              {isRunning ? formatStopwatch(elapsedSeconds) : formatStopwatch(lastRunElapsed ?? 0)}
            </Badge>
          )}

          <Badge variant="outline" className="px-3 py-1 text-[11.5px] font-medium">
            <span
              className={`h-2 w-2 rounded-full ${
                !hardware.ffmpeg_available
                  ? "bg-destructive"
                  : isCancelling
                    ? "bg-amber-500"
                    : isRunning
                      ? "bg-amber-500 animate-pulse"
                      : "bg-emerald-500"
              }`}
            />
            {!hardware.ffmpeg_available
              ? "FFmpeg Missing"
              : isCancelling
                ? "Cancelling..."
                : isRunning
                  ? stageLabel || `Stage ${activeStage}/6`
                  : isCompletedRun && lastRunElapsed !== null
                    ? `Done in ${formatStopwatch(lastRunElapsed)}`
                    : "Local Engine Ready"}
          </Badge>
        </div>
      </div>

      {/* Editorial two-tone headline in Inter */}
      <div className="space-y-1.5 max-w-2xl">
        <h1 className="text-2xl sm:text-[26px] font-semibold leading-[1.24] tracking-[-0.03em] text-foreground">
          Turn long YouTube videos into 9:16 shorts.{" "}
          <span className="text-muted-foreground font-medium">
            Local rendering, word captions, zero subscriptions.
          </span>
        </h1>
      </div>

      {/* Source mode pill bar (YouTube active + Local Video prepped for next update) */}
      <div className="flex items-center gap-1.5 -mb-2">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-primary text-primary-foreground px-3 py-1 text-[11px] font-medium">
          <Play className="h-2.5 w-2.5 fill-current" />
          YouTube URL
        </span>
        <span
          className="inline-flex items-center gap-1.5 rounded-full micro-pill px-3 py-1 text-[11px] text-muted-foreground/75 select-none"
          title="Backend local_file pipeline is ready; drag-and-drop file upload coming in the next update"
        >
          <HardDriveUpload className="h-3 w-3" />
          Local Video · Coming Soon
        </span>
      </div>

      {/* FFmpeg missing guardrail banner */}
      {!hardware.ffmpeg_available && (
        <div className="rounded-2xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive flex items-start gap-2.5">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">FFmpeg was not found on your PATH.</p>
            <p className="text-xs opacity-90">
              Install it in PowerShell with{" "}
              <code className="font-mono px-1.5 py-0.5 rounded bg-foreground/10 font-semibold">
                winget install Gyan.FFmpeg
              </code>{" "}
              and restart Clipdot.
            </p>
          </div>
        </div>
      )}

      {/* Primary URL Input, Generate & Instant Cancel Action Bar */}
      <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
        <div className="relative flex-1">
          <Play className="h-3.5 w-3.5 text-muted-foreground absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            id="youtube-url"
            name="youtube-url"
            autoComplete="url"
            aria-label="YouTube Video URL"
            value={url}
            onChange={(e) => onUrlChange(e.target.value)}
            placeholder="Paste a YouTube URL (https://www.youtube.com/watch?v=...)"
            className="h-11 pl-9 pr-4 text-[13px] rounded-2xl"
            disabled={isRunning}
          />
        </div>

        {isRunning ? (
          <div className="flex items-center gap-2 shrink-0">
            <Button type="button" size="lg" disabled className="h-11 rounded-2xl px-5 text-[13px]">
              <Loader2 className="h-4 w-4 animate-spin" />
              {formatStopwatch(elapsedSeconds)}
            </Button>
            <Button
              type="button"
              size="lg"
              variant="destructive"
              onClick={onCancel}
              disabled={isCancelling}
              className="h-11 rounded-2xl px-4 text-[13px]"
              title="Stop generation immediately and unlock controls"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              {isCancelling ? "Stopping..." : "Cancel"}
            </Button>
          </div>
        ) : (
          <Button
            type="submit"
            size="lg"
            className="h-11 rounded-2xl px-6 text-[13px] font-medium shrink-0"
            disabled={!hardware.ffmpeg_available}
          >
            <Sparkles className="h-4 w-4" />
            Generate Viral Clips
          </Button>
        )}
      </form>

      {/* AI Clip Direction — Premade Video Scenarios + Custom Prompts v1 (Pro) + Prompting Guide */}
      <div className="surface-tray rounded-2xl p-3.5 sm:p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wand2 className="h-3.5 w-3.5 text-foreground/80" />
            <span className="text-xs font-semibold tracking-[-0.01em] text-foreground">
              Clip Direction &amp; Scenarios
            </span>
            <Badge variant="outline" className="text-[10px] px-2 py-0 font-semibold tracking-wide">
              PRO · v1
            </Badge>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setGuideOpen(true)}
            className="h-7 px-2.5 text-[11px] rounded-xl gap-1.5"
          >
            <BookOpen className="h-3 w-3" />
            Prompting Guide
          </Button>
        </div>

        {/* Premade Scenario Preset Pills */}
        <div className="flex flex-wrap gap-1.5">
          {promptPresets.map((preset) => {
            const active = preset.id === promptPreset;
            const locked = preset.tier === "pro" && !proCustomPromptsEnabled;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={isRunning || locked}
                onClick={() => onPromptPresetChange(preset.id)}
                title={locked ? "Requires Clipdot Pro" : preset.short_description}
                className={`rounded-full px-3 py-1.5 text-[11.5px] transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  active
                    ? "bg-primary text-primary-foreground font-medium shadow-[0_1px_3px_rgba(0,0,0,0.2)]"
                    : "micro-pill text-muted-foreground hover:text-foreground"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {selectedPresetObj && (
          <p className="text-[11.5px] text-muted-foreground leading-relaxed -mt-1">
            {selectedPresetObj.short_description}
          </p>
        )}

        {/* Optional Custom Prompt Textarea */}
        <div className="space-y-2">
          <div className="relative">
            <textarea
              id="custom-ai-prompt"
              rows={2}
              maxLength={maxCustomPromptLength}
              value={customPrompt}
              onChange={(e) => onCustomPromptChange(e.target.value)}
              disabled={isRunning || !proCustomPromptsEnabled}
              placeholder={
                selectedPresetObj?.placeholder_example ||
                "Optional custom instructions: e.g. Focus on the funniest roasts and skip sponsor reads..."
              }
              className="w-full rounded-xl border border-input bg-card/90 px-3.5 py-2.5 pr-9 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 focus-visible:border-ring/50 resize-y min-h-[60px] max-h-[150px] transition-all disabled:opacity-50"
            />
            {customPrompt.length > 0 && !isRunning && (
              <button
                type="button"
                onClick={() => onCustomPromptChange("")}
                title="Clear custom instructions"
                className="absolute top-2 right-2 h-6 w-6 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-secondary/80 transition-colors cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {QUICK_CUE_CHIPS.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  disabled={isRunning || !proCustomPromptsEnabled}
                  onClick={() => handleAppendCue(chip.text)}
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] bg-card/70 border border-border text-muted-foreground hover:text-foreground hover:bg-card transition-colors cursor-pointer disabled:opacity-45"
                >
                  <Plus className="h-2.5 w-2.5 opacity-75" />
                  {chip.label}
                </button>
              ))}
            </div>

            <span className="text-[10.5px] text-muted-foreground tabular-nums ml-auto">
              {customPrompt.length}/{maxCustomPromptLength}
            </span>
          </div>
        </div>
      </div>

      {/* Subtle hint if Gemini cloud mode selected without a key */}
      {aiProvider === "gemini" && !apiKeyConfigured && !errorMessage && (
        <p className="text-xs text-muted-foreground -mt-2">
          Add your Gemini API key in the sidebar, or switch{" "}
          <span className="font-semibold text-foreground/85">AI Engine</span> to{" "}
          <span className="font-semibold text-foreground/85">Ollama</span> or{" "}
          <span className="font-semibold text-foreground/85">Offline</span> for zero limits.
        </p>
      )}

      {/* Cancellation / neutral status notice */}
      {statusNotice && !errorMessage && (
        <div className="surface-tray rounded-2xl px-4 py-2.5 text-xs text-foreground/80 flex items-center gap-2">
          <Timer className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          <span>{statusNotice}</span>
        </div>
      )}

      {/* Error alert */}
      {errorMessage && (
        <div className="rounded-2xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs leading-relaxed text-destructive flex items-start gap-2.5">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span className="break-words">{errorMessage}</span>
        </div>
      )}

      {/* Live Video Metadata & Log Stream */}
      {(activeMeta || (isRunning && logs.length > 0)) && (
        <div className="surface-tray rounded-2xl p-3.5 flex flex-col gap-2.5">
          {activeMeta && (
            <div className="flex items-center gap-3">
              {activeMeta.thumbnail_url && (
                <img
                  src={activeMeta.thumbnail_url}
                  alt={activeMeta.title}
                  className="h-12 w-20 rounded-xl object-cover border border-border shrink-0 shadow-[0_1px_3px_rgba(0,0,0,0.16)]"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold text-foreground truncate">{activeMeta.title}</p>
                <p className="text-xs text-muted-foreground tabular-nums mt-0.5">
                  {activeMeta.duration_label} · {activeMeta.transcript_blocks} blocks ({activeMeta.transcript_source}) ·{" "}
                  {activeMeta.heatmap_peaks} heatmap peaks
                </p>
              </div>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setLogsExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground px-2.5 py-1 rounded-lg hover:bg-card/60 transition-colors cursor-pointer shrink-0"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  Logs
                  {logsExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
              )}
            </div>
          )}

          {logs.length > 0 && (
            <div className="text-xs text-foreground/78 leading-relaxed">
              {!logsExpanded ? (
                <p className="truncate font-medium">› {logs[logs.length - 1]}</p>
              ) : (
                <div className="max-h-36 overflow-y-auto space-y-1 pt-1.5 border-t border-border">
                  {logs.map((line, idx) => (
                    <p key={idx} className="break-words">
                      › {line}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 6-Stage Segmented Stepper Rail */}
      <div className="surface-tray rounded-2xl p-1.5 grid grid-cols-3 sm:grid-cols-6 gap-1">
        {PIPELINE_STEPS.map((step) => {
          const isActive = isRunning && activeStage === step.id;
          const isDone = isCompletedRun || (activeStage > step.id && !errorMessage && !statusNotice);

          return (
            <div
              key={step.id}
              className={`rounded-xl px-2.5 py-2 flex items-center justify-center gap-1.5 text-xs transition-all duration-200 select-none ${
                isActive
                  ? "bg-primary text-primary-foreground font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.22)]"
                  : isDone
                    ? "bg-card/85 text-foreground font-medium border border-border"
                    : "text-muted-foreground/75"
              }`}
            >
              {isDone ? (
                <Check className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <span className="opacity-65 tabular-nums text-[11px]">{step.num}</span>
              )}
              <span className="truncate">{step.label}</span>
            </div>
          );
        })}
      </div>

      {/* Interactive Prompting Guide Dialog */}
      <PromptGuideDialog
        open={guideOpen}
        onOpenChange={setGuideOpen}
        onApplyTemplate={(presetId, promptText) => {
          onPromptPresetChange(presetId);
          onCustomPromptChange(promptText.slice(0, maxCustomPromptLength));
        }}
      />
    </Card>
  );
}
