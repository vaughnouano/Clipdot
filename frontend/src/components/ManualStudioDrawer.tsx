import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Captions,
  ChevronLeft,
  ChevronRight,
  Film,
  Loader2,
  Scissors,
  Upload,
  Zap,
} from "lucide-react";
import { ClipdotLogo } from "@/components/ClipdotLogo";
import {
  ClipEditorDialog,
  type ClipEditPayload,
  type ThumbnailGeneratePayload,
} from "@/components/ClipEditorDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type {
  CaptionPresetInfo,
  ClipJobGroup,
  LayoutMode,
  RenderedClip,
} from "@/types";

interface ManualStudioDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeClip: RenderedClip | null;
  onActiveClipChange: (clip: RenderedClip | null) => void;
  allJobs: ClipJobGroup[];
  captionPresets: CaptionPresetInfo[];
  defaultLayoutMode: LayoutMode;
  defaultWhisperModel: string;
  defaultCaptionPreset: string;
  proEnabled: boolean;
  disabled?: boolean;
  onImportComplete: (clip: RenderedClip, videoSlug: string, recentJobs: ClipJobGroup[]) => void;
  onSaveClip: (clip: RenderedClip, payload: ClipEditPayload) => Promise<void>;
  onGenerateThumbnail: (
    clip: RenderedClip,
    payload: ThumbnailGeneratePayload
  ) => Promise<RenderedClip>;
}

export function ManualStudioDrawer({
  open,
  onOpenChange,
  activeClip,
  onActiveClipChange,
  allJobs,
  captionPresets,
  defaultLayoutMode,
  defaultWhisperModel,
  defaultCaptionPreset,
  proEnabled,
  disabled = false,
  onImportComplete,
  onSaveClip,
  onGenerateThumbnail,
}: ManualStudioDrawerProps) {
  const [importing, setImporting] = useState(false);
  const [importStage, setImportStage] = useState("");
  const [transcribeOnImport, setTranscribeOnImport] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pullStartXRef = useRef<number | null>(null);

  // Close drawer with Escape when on the launch screen (editor handles its own Escape/buttons)
  useEffect(() => {
    if (!open || activeClip) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !importing) {
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, activeClip, importing, onOpenChange]);

  const recentEditableClips = useMemo(() => {
    const out: { clip: RenderedClip; videoTitle: string }[] = [];
    for (const job of allJobs) {
      for (const c of job.clips) {
        out.push({ clip: c, videoTitle: job.video_title });
        if (out.length >= 6) return out;
      }
    }
    return out;
  }, [allJobs]);

  const activeDuration = useMemo(() => {
    if (!activeClip) return 0;
    const group = allJobs.find((j) => j.video_slug === activeClip.video_slug);
    return group?.video_duration ?? Math.max(1, activeClip.end_seconds - activeClip.start_seconds);
  }, [activeClip, allJobs]);

  async function importPathIntoStudio(localPath: string, titleHint?: string) {
    setImporting(true);
    setImportStage(
      transcribeOnImport
        ? "Importing video & transcribing captions locally..."
        : "Opening in Manual Studio..."
    );
    setError(null);
    try {
      const res = await fetch("/api/manual-studio/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          local_file_path: localPath,
          clip_title: titleHint ?? null,
          layout_mode: defaultLayoutMode,
          transcribe_captions: transcribeOnImport,
          whisper_model: defaultWhisperModel,
          caption_preset: defaultCaptionPreset,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Failed to open video (${res.status})`);
      }
      const data = await res.json();
      const importedClip = data.clip as RenderedClip;
      onImportComplete(importedClip, data.video_slug, data.recent_jobs);
      onActiveClipChange(importedClip);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to import local video.");
    } finally {
      setImporting(false);
      setImportStage("");
    }
  }

  async function handlePickLocalVideo() {
    if (importing || !proEnabled) return;
    const nativePicker = window.pywebview?.api?.pick_local_video;
    if (!nativePicker) {
      fileInputRef.current?.click();
      return;
    }
    setError(null);
    try {
      const picked = await nativePicker();
      if (!picked || picked.cancelled) return;
      if (!picked.selected || !picked.path) {
        throw new Error(picked.error || "Could not pick local video.");
      }
      await importPathIntoStudio(picked.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open file picker.");
    }
  }

  async function handleUploadDroppedFile(file: File) {
    if (importing || !proEnabled) return;
    setImporting(true);
    setImportStage("Loading video file...");
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const upRes = await fetch("/api/local-videos/upload", {
        method: "POST",
        body: form,
      });
      if (!upRes.ok) {
        const err = await upRes.json().catch(() => ({}));
        throw new Error(err.detail || `Upload failed (${upRes.status})`);
      }
      const upData = await upRes.json();
      await importPathIntoStudio(upData.video.path, upData.video.title);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to upload video.");
      setImporting(false);
      setImportStage("");
    }
  }

  function handleEdgePointerDown(e: React.PointerEvent) {
    if (disabled || !proEnabled) return;
    pullStartXRef.current = e.clientX;
    const onMove = (ev: PointerEvent) => {
      if (pullStartXRef.current !== null && pullStartXRef.current - ev.clientX > 32) {
        pullStartXRef.current = null;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        onOpenChange(true);
      }
    };
    const onUp = () => {
      pullStartXRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function handleCloseDrawer() {
    if (importing) return;
    onOpenChange(false);
    // Clear activeClip cleanly after slide-out transition finishes so next open starts fresh
    window.setTimeout(() => {
      onActiveClipChange(null);
      setError(null);
    }, 360);
  }

  return (
    <>
      {/* =================================================================
          SUBTLE FULL-HEIGHT RIGHT-EDGE GRADIENT PULL CURTAIN (Not a button!)
         ================================================================= */}
      {!open && proEnabled && (
        <div
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-label="Open Manual Studio"
          title="Pull or click to slide open Manual Studio"
          onPointerDown={handleEdgePointerDown}
          onClick={() => !disabled && onOpenChange(true)}
          onKeyDown={(e) => {
            if (!disabled && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              onOpenChange(true);
            }
          }}
          className={`group fixed top-0 right-0 bottom-0 z-40 w-11 hover:w-14 transition-all duration-300 ease-out flex items-center justify-end pr-1.5 select-none outline-none ${
            disabled ? "pointer-events-none opacity-35" : "cursor-w-resize"
          } bg-gradient-to-l from-foreground/[0.15] via-foreground/[0.045] to-transparent hover:from-foreground/[0.24] hover:via-foreground/[0.08] dark:from-black/80 dark:via-black/32 dark:to-transparent dark:hover:from-black/95 dark:hover:via-black/45`}
        >
          {/* Whisper-thin ambient edge highlight on hover */}
          <div className="pointer-events-none absolute top-0 right-0 bottom-0 w-[1.5px] bg-gradient-to-b from-transparent via-foreground/20 to-transparent opacity-50 group-hover:opacity-100 transition-opacity" />

          {/* Vertically centered rotated label + subtle pull chevron */}
          <div className="flex flex-col items-center justify-center gap-2.5 text-foreground/60 group-hover:text-foreground transition-all duration-300">
            <ChevronLeft className="h-3.5 w-3.5 opacity-65 group-hover:opacity-100 group-hover:-translate-x-1 transition-all duration-300" />
            <span className="[writing-mode:vertical-rl] rotate-180 text-[11px] font-medium tracking-[0.14em] uppercase whitespace-nowrap">
              Manual Studio
            </span>
          </div>
        </div>
      )}

      {/* =================================================================
          FULL-SCREEN SLIDE-IN MANUAL STUDIO OVERLAY (Slides across entire app)
         ================================================================= */}
      <div
        aria-hidden={!open}
        className={`fixed inset-0 z-50 bg-background text-foreground transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          open
            ? "translate-x-0 pointer-events-auto shadow-[-28px_0_72px_rgba(0,0,0,0.35)]"
            : "translate-x-full pointer-events-none shadow-none"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="video/mp4,video/x-matroska,video/quicktime,video/webm,video/x-msvideo,.mp4,.mkv,.mov,.webm,.avi,.m4v"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) handleUploadDroppedFile(f);
          }}
        />

        {activeClip ? (
          /* FULL-SCREEN EMBEDDED STUDIO EDITOR (Save or Exit slides entire sheet smoothly back!) */
          <ClipEditorDialog
            clip={activeClip}
            videoDuration={activeDuration}
            captionPresets={captionPresets}
            allJobs={allJobs}
            initialTab="framing"
            open={open}
            embedded
            exitLabel="Exit"
            onOpenChange={(nextOpen) => {
              if (!nextOpen) handleCloseDrawer();
            }}
            onSave={async (c, payload) => {
              await onSaveClip(c, payload);
            }}
            onGenerateThumbnail={onGenerateThumbnail}
          />
        ) : (
          /* MANUAL STUDIO INSTANT LAUNCH CANVAS (Upload/Drop Local Video -> Zero-Render Studio) */
          <div className="w-full h-full flex flex-col overflow-hidden">
            {/* Top Bar */}
            <header className="h-14 px-5 border-b border-border bg-card/85 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-xl bg-card border border-border flex items-center justify-center">
                  <ClipdotLogo className="h-4 w-4 text-foreground" />
                </div>
                <span className="text-sm font-semibold tracking-[-0.02em] text-foreground">
                  Manual Studio
                </span>
                <Badge variant="secondary" className="text-[10.5px] font-medium gap-1">
                  <Zap className="h-3 w-3" />
                  Zero-Render Local Editor
                </Badge>
              </div>

              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 px-3 rounded-xl text-xs gap-1"
                onClick={handleCloseDrawer}
                disabled={importing}
              >
                Exit
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </header>

            {/* Centered Drop & Quick-Launch Body */}
            <div className="flex-1 overflow-y-auto px-6 py-10 flex flex-col items-center justify-center">
              <div className="w-full max-w-[680px] space-y-6">
                <div className="text-center space-y-2">
                  <h2 className="text-2xl sm:text-[26px] font-semibold tracking-[-0.03em] text-foreground">
                    Edit any local video directly.
                  </h2>
                  <p className="text-xs sm:text-[13px] text-muted-foreground max-w-md mx-auto leading-relaxed">
                    Skip AI clipping for short videos, B-roll, or raw recordings. Drop a video to
                    frame, trim, add music, captions, or tracked shapes immediately.
                  </p>
                </div>

                {/* Main Drop Zone */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (!importing) setIsDraggingFile(true);
                  }}
                  onDragLeave={() => setIsDraggingFile(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsDraggingFile(false);
                    const f = e.dataTransfer.files?.[0];
                    if (f) handleUploadDroppedFile(f);
                  }}
                  onClick={handlePickLocalVideo}
                  className={`surface-elevated rounded-[26px] p-10 border-2 border-dashed transition-all cursor-pointer flex flex-col items-center justify-center text-center gap-4 ${
                    isDraggingFile
                      ? "border-primary bg-primary/10 scale-[1.01]"
                      : "border-border hover:border-foreground/40"
                  } ${importing ? "pointer-events-none opacity-80" : ""}`}
                >
                  <div className="h-14 w-14 rounded-2xl bg-card border border-border shadow-[0_2px_8px_rgba(0,0,0,0.08)] flex items-center justify-center">
                    {importing ? (
                      <Loader2 className="h-6 w-6 animate-spin text-foreground" />
                    ) : (
                      <Upload className="h-6 w-6 text-foreground/85" />
                    )}
                  </div>

                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-foreground">
                      {importing
                        ? importStage || "Opening in Manual Studio..."
                        : isDraggingFile
                          ? "Drop video to open in Studio"
                          : "Choose or drag a local video to edit"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      MP4, MKV, MOV, WebM, AVI, M4V · Any length (even 1-second clips) · Zero re-render on open
                    </p>
                  </div>

                  {!importing && (
                    <Button type="button" size="sm" className="h-9 px-5 rounded-xl text-xs">
                      <Scissors className="h-3.5 w-3.5" />
                      Select Local Video
                    </Button>
                  )}
                </div>

                {/* Optional Auto-Captions Toggle */}
                <div className="surface-tray rounded-2xl px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Captions className="h-4 w-4 text-muted-foreground shrink-0" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-foreground">
                        Auto-generate word captions (Whisper)
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Off = opens instantly (&lt;0.3s). Sidecar .srt/.vtt files always load automatically.
                      </p>
                    </div>
                  </div>
                  <Switch
                    checked={transcribeOnImport}
                    onCheckedChange={setTranscribeOnImport}
                    disabled={importing}
                  />
                </div>

                {error && (
                  <div className="rounded-2xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive flex items-start gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                {/* Quick Resume Existing Clips */}
                {recentEditableClips.length > 0 && !importing && (
                  <div className="space-y-2.5 pt-2">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground px-1">
                      Or jump into a recent clip
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {recentEditableClips.map(({ clip: rc, videoTitle }) => {
                        const dur = Math.max(1, Math.round(rc.end_seconds - rc.start_seconds));
                        return (
                          <button
                            key={`${rc.video_slug}_${rc.index}`}
                            type="button"
                            onClick={() => onActiveClipChange(rc)}
                            className="surface-tray hover:bg-secondary/80 rounded-2xl p-2.5 border border-border hover:border-foreground/30 flex items-center gap-2.5 text-left transition-all cursor-pointer"
                          >
                            <div className="h-10 w-8 rounded-lg bg-[#181715] border border-border flex items-center justify-center shrink-0 overflow-hidden">
                              <img
                                src={`/api/clips/${encodeURIComponent(rc.video_slug)}/${rc.index}/frame?t=0.5&thumb_w=120`}
                                alt={rc.clip_title}
                                loading="lazy"
                                className="h-full w-full object-cover"
                                onError={(e) => {
                                  (e.currentTarget as HTMLImageElement).style.display = "none";
                                }}
                              />
                              <Film className="h-3.5 w-3.5 text-white/40 hidden" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-foreground truncate">
                                {rc.clip_title}
                              </p>
                              <p className="text-[10.5px] text-muted-foreground truncate">
                                {dur}s · {videoTitle}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
