import React, { useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Play,
  Sparkles,
  Terminal,
} from "lucide-react";
import { ClipdotLogo } from "@/components/ClipdotLogo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { ActiveVideoMeta, AiProvider, HardwareInfo } from "@/types";

const PIPELINE_STEPS = [
  { id: 1, num: "01", label: "Transcript" },
  { id: 2, num: "02", label: "AI Select" },
  { id: 3, num: "03", label: "Download" },
  { id: 4, num: "04", label: "Whisper" },
  { id: 5, num: "05", label: "Captions" },
  { id: 6, num: "06", label: "Render" },
];

interface HeroWorkspaceProps {
  url: string;
  onUrlChange: (v: string) => void;
  onGenerate: () => void;
  isRunning: boolean;
  activeStage: number;
  stageLabel: string;
  activeMeta: ActiveVideoMeta | null;
  logs: string[];
  errorMessage: string | null;
  hardware: HardwareInfo;
  aiProvider: AiProvider;
  apiKeyConfigured: boolean;
}

export function HeroWorkspace({
  url,
  onUrlChange,
  onGenerate,
  isRunning,
  activeStage,
  stageLabel,
  activeMeta,
  logs,
  errorMessage,
  hardware,
  aiProvider,
  apiKeyConfigured,
}: HeroWorkspaceProps) {
  const [logsExpanded, setLogsExpanded] = useState(false);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    onGenerate();
  }

  const isCompletedRun = !isRunning && activeStage === 6 && !errorMessage;

  return (
    <Card className="surface-elevated rounded-[26px] p-6 sm:p-7 flex flex-col gap-5">
      {/* Top editorial header row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-[#FFFDF6] border border-[#494949]/14 text-[#494949] flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_3px_rgba(73,68,56,0.1)]">
            <ClipdotLogo className="h-5 w-5" />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-semibold tracking-[-0.025em] text-[#494949]">Clipdot</span>
            <Badge variant="secondary" className="text-[11px] font-medium">
              Local Studio
            </Badge>
          </div>
        </div>

        {/* Modul.so-style live status pill */}
        <Badge variant="outline" className="px-3 py-1 text-[11.5px] font-medium">
          <span
            className={`h-2 w-2 rounded-full ${
              !hardware.ffmpeg_available
                ? "bg-[#9F3A38]"
                : isRunning
                  ? "bg-amber-500 animate-pulse"
                  : "bg-emerald-600"
            }`}
          />
          {!hardware.ffmpeg_available
            ? "FFmpeg Missing"
            : isRunning
              ? stageLabel || `Stage ${activeStage}/6`
              : "Local Engine Ready"}
        </Badge>
      </div>

      {/* Editorial two-tone headline in Inter */}
      <div className="space-y-1.5 max-w-2xl">
        <h1 className="text-2xl sm:text-[26px] font-semibold leading-[1.24] tracking-[-0.03em] text-[#494949]">
          Turn long YouTube videos into 9:16 shorts.{" "}
          <span className="text-[#494949]/44 font-medium">
            Local rendering, word captions, zero subscriptions.
          </span>
        </h1>
      </div>

      {/* FFmpeg missing guardrail banner */}
      {!hardware.ffmpeg_available && (
        <div className="rounded-2xl border border-[#9F3A38]/25 bg-[#9F3A38]/[0.06] px-4 py-3 text-xs text-[#7c2927] flex items-start gap-2.5">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold">FFmpeg was not found on your PATH.</p>
            <p className="text-xs opacity-85">
              Install it in PowerShell with{" "}
              <code className="font-mono px-1.5 py-0.5 rounded bg-[#494949]/10 font-semibold">
                winget install Gyan.FFmpeg
              </code>{" "}
              and restart Clipdot.
            </p>
          </div>
        </div>
      )}

      {/* Primary URL Input & Action Bar */}
      <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
        <div className="relative flex-1">
          <Play className="h-3.5 w-3.5 text-[#494949]/40 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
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
        <Button
          type="submit"
          size="lg"
          className="h-11 rounded-2xl px-6 text-[13px] font-medium shrink-0"
          disabled={isRunning || !hardware.ffmpeg_available}
        >
          {isRunning ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Processing...
            </>
          ) : (
            <>
              <Sparkles className="h-4 w-4" />
              Generate Viral Clips
            </>
          )}
        </Button>
      </form>

      {/* Subtle hint if Gemini cloud mode selected without a key */}
      {aiProvider === "gemini" && !apiKeyConfigured && !errorMessage && (
        <p className="text-xs text-[#494949]/58 -mt-2">
          Add your Gemini API key in the sidebar, or switch <span className="font-semibold text-[#494949]/80">AI Engine</span>{" "}
          to <span className="font-semibold text-[#494949]/80">Ollama</span> or{" "}
          <span className="font-semibold text-[#494949]/80">Offline</span> for zero limits.
        </p>
      )}

      {/* Error alert */}
      {errorMessage && (
        <div className="rounded-2xl border border-[#9F3A38]/25 bg-[#9F3A38]/[0.06] px-4 py-3 text-xs leading-relaxed text-[#7c2927] flex items-start gap-2.5">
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
                  className="h-12 w-20 rounded-xl object-cover border border-[#494949]/12 shrink-0 shadow-[0_1px_3px_rgba(73,68,56,0.12)]"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold text-[#494949] truncate">{activeMeta.title}</p>
                <p className="text-xs text-[#494949]/60 tabular-nums mt-0.5">
                  {activeMeta.duration_label} · {activeMeta.transcript_blocks} blocks ({activeMeta.transcript_source}) ·{" "}
                  {activeMeta.heatmap_peaks} heatmap peaks
                </p>
              </div>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setLogsExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs text-[#494949]/65 hover:text-[#494949] px-2.5 py-1 rounded-lg hover:bg-[#FFFDF6]/60 transition-colors cursor-pointer shrink-0"
                >
                  <Terminal className="h-3.5 w-3.5" />
                  Logs
                  {logsExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
              )}
            </div>
          )}

          {logs.length > 0 && (
            <div className="text-xs text-[#494949]/72 leading-relaxed">
              {!logsExpanded ? (
                <p className="truncate font-medium">› {logs[logs.length - 1]}</p>
              ) : (
                <div className="max-h-36 overflow-y-auto space-y-1 pt-1.5 border-t border-[#494949]/10">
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
          const isDone = isCompletedRun || (activeStage > step.id && !errorMessage);

          return (
            <div
              key={step.id}
              className={`rounded-xl px-2.5 py-2 flex items-center justify-center gap-1.5 text-xs transition-all duration-200 select-none ${
                isActive
                  ? "bg-[#494949] text-[#FFFDF6] font-semibold shadow-[0_1px_3px_rgba(45,42,35,0.22),inset_0_1px_0_rgba(255,253,246,0.15)]"
                  : isDone
                    ? "bg-[#FFFDF6]/80 text-[#494949] font-medium border border-[#494949]/10"
                    : "text-[#494949]/48"
              }`}
            >
              {isDone ? (
                <Check className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <span className="opacity-60 tabular-nums text-[11px]">{step.num}</span>
              )}
              <span className="truncate">{step.label}</span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
