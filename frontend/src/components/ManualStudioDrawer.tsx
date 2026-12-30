import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Captions,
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

function ShiftKnobIcon({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg
      version="1.1"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 104.1265496979895 102.24804876293047"
      className={className}
      aria-hidden="true"
    >
      <g strokeLinecap="round">
        <g transform="translate(10.376451528031794 24.020387634761846) rotate(0 39.7615956729378 26.91009884736627)">
          <path
            d="M0 0 C1.1 12.3, 1.89 23.98, -0.23 28.95 M0 0 C-0.05 9.87, -0.64 20.45, -0.23 28.95 M-0.23 28.95 C7.79 28.15, 18.53 29.38, 26.8 29.62 M-0.23 28.95 C8.24 29.58, 16.85 29.4, 26.8 29.62 M26.8 29.62 C27.04 15.54, 26.29 2.45, 25.42 -14.02 M26.8 29.62 C26.58 17.66, 25.25 5.32, 25.42 -14.02 M25.42 -14.02 C25.48 12.65, 26.18 37.39, 25.19 65.58 M25.42 -14.02 C26.62 2.17, 25.13 17.44, 25.19 65.58 M25.19 65.58 C25.57 54.69, 24.97 46.18, 27.5 28.95 M25.19 65.58 C25.93 55.22, 25.5 44.84, 27.5 28.95 M27.5 28.95 C35.46 28.92, 43.14 28.26, 50.37 28.27 M27.5 28.95 C36.6 28.23, 43.45 27.48, 50.37 28.27 M50.37 28.27 C50.94 20.26, 53.06 8.67, 51.06 -10.63 M50.37 28.27 C51.67 13.58, 51.69 1.57, 51.06 -10.63 M51.06 -10.63 C52.27 6.28, 53.22 22.2, 51.99 61.96 M51.06 -10.63 C50.56 5.65, 51.41 23.17, 51.99 61.96 M51.99 61.96 C51.36 52.16, 51.1 43.65, 51.76 26.68 M51.99 61.96 C51.28 50.87, 52.19 38.38, 51.76 26.68 M51.76 26.68 C60.19 25.22, 65.77 27.13, 79.48 26.91 M51.76 26.68 C61.98 27.22, 74.07 25.97, 79.48 26.91 M79.48 26.91 C78.7 16.67, 80.73 5.14, 79.48 -13.57 M79.48 26.91 C79.9 18.82, 78.21 10.47, 79.48 -13.57 M79.48 -13.57 C79.36 5.23, 79.63 26.98, 79.02 67.84 M79.48 -13.57 C78.93 19.41, 79.61 51, 79.02 67.84"
            stroke="currentColor"
            strokeWidth="4"
            fill="none"
          />
        </g>
      </g>
      <g strokeLinecap="round">
        <g transform="translate(10.45021543565781 24.298268097268647) rotate(0 0.573793396579731 -6.426785695173976)">
          <path
            d="M0 0 C0.96 -3.69, 0.95 -8.62, 1.15 -12.85 M0 0 C0.29 -4.02, 0.93 -8.28, 1.15 -12.85"
            stroke="currentColor"
            strokeWidth="4"
            fill="none"
          />
        </g>
      </g>
      <g strokeLinecap="round">
        <g transform="translate(13.816923700057487 20.822458380472654) rotate(0 39.87200450514956 30.349874286500835)">
          <path
            d="M0 0 C0.04 5.66, 1.43 13.41, -0.23 28.74 M0 0 C-0.92 10.29, -0.51 21.21, -0.23 28.74 M-0.23 28.74 C9.7 29.81, 18.33 29.03, 26.8 29.41 M-0.23 28.74 C7.34 29.01, 15.39 28.93, 26.8 29.41 M26.8 29.41 C27.16 16.3, 27.1 6.74, 25.42 -10.73 M26.8 29.41 C27.03 16.21, 26.42 1.41, 25.42 -10.73 M25.42 -10.73 C24.86 16.13, 23.01 44.82, 25.19 68.89 M25.42 -10.73 C25.11 7.97, 25.72 28.23, 25.19 68.89 M25.19 68.89 C26.75 52.39, 28.12 39.44, 27.5 28.74 M25.19 68.89 C26.36 55.01, 26.96 40.9, 27.5 28.74 M27.5 28.74 C32.53 27.5, 37.3 27.25, 50.37 28.07 M27.5 28.74 C33.13 29.58, 36.98 29.01, 50.37 28.07 M50.37 28.07 C48.34 19.88, 51.99 7.24, 50.48 -7.65 M50.37 28.07 C50.87 17.72, 50.94 5.09, 50.48 -7.65 M50.48 -7.65 C49.35 10.85, 50.34 27.26, 51.99 65.01 M50.48 -7.65 C50.54 8.93, 51.15 26.81, 51.99 65.01 M51.99 65.01 C53.36 55.76, 51.64 45.02, 51.76 26.49 M51.99 65.01 C50.92 51.69, 51.77 39.71, 51.76 26.49 M51.76 26.49 C62.48 27.15, 69.77 26.19, 79.48 26.72 M51.76 26.49 C59.63 27.25, 66.85 25.84, 79.48 26.72 M79.48 26.72 C80.42 11.01, 80.74 -1.96, 79.48 -10.57 M79.48 26.72 C79.03 14.9, 80.26 3.86, 79.48 -10.57 M79.48 -10.57 C80.03 18.33, 78.03 47.9, 78.73 71.43 M79.48 -10.57 C78.42 10.19, 79.41 32.26, 78.73 71.43"
            stroke="currentColor"
            strokeWidth="4"
            fill="none"
          />
        </g>
      </g>
      <g strokeLinecap="round">
        <g transform="translate(13.890687607684413 21.09836689122767) rotate(0 0.4314725474196166 -5.074112109335374)">
          <path
            d="M0 0 C0.65 -3.03, 0.91 -7.03, 0.86 -10.15 M0 0 C0.19 -2.19, 0.53 -4.58, 0.86 -10.15"
            stroke="currentColor"
            strokeWidth="4"
            fill="none"
          />
        </g>
      </g>
    </svg>
  );
}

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
          FLOATING BOTTOM-RIGHT MANUAL SHIFT-KNOB CIRCLE BUTTON
         ================================================================= */}
      {!open && proEnabled && (
        <div className="fixed bottom-6 right-6 z-40 group flex items-center gap-2.5">
          {/* Subtle floating label that softly glides out on hover */}
          <span className="pointer-events-none opacity-0 translate-x-2 group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-200 rounded-full surface-glass px-3 py-1.5 text-[11.5px] font-medium tracking-[-0.01em] text-foreground shadow-[0_4px_14px_-2px_rgba(0,0,0,0.18)] whitespace-nowrap">
            Manual Studio
          </span>

          <button
            type="button"
            disabled={disabled}
            onClick={() => !disabled && onOpenChange(true)}
            aria-label="Open Manual Studio"
            title="Manual Studio — edit local videos directly"
            className="relative h-14 w-14 rounded-full bg-card/95 backdrop-blur-md border border-border/90 text-foreground flex items-center justify-center cursor-pointer transition-all duration-200 ease-out shadow-[0_8px_22px_-4px_rgba(0,0,0,0.24),0_2px_6px_-1px_rgba(0,0,0,0.14),inset_0_1px_0_rgba(255,255,255,0.45)] dark:shadow-[0_10px_26px_-4px_rgba(0,0,0,0.72),0_2px_8px_-1px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,255,255,0.12)] hover:-translate-y-0.5 hover:border-foreground/35 active:translate-y-0 active:scale-95 disabled:opacity-40 disabled:pointer-events-none"
          >
            {/* Subtle concentric machined shift-knob inner ring */}
            <span className="pointer-events-none absolute inset-1.5 rounded-full border border-dashed border-foreground/15 group-hover:border-foreground/30 transition-colors" />
            <ShiftKnobIcon className="h-7 w-7 transition-transform duration-200 group-hover:scale-105" />
          </button>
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
