import { useRef, useState } from "react";
import { Check, Clock, Crop, Download, Layers, Loader2, Pencil, Star, Trash2, X, Zap } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { RenderedClip } from "@/types";

declare global {
  interface Window {
    pywebview?: {
      api?: {
        save_clip?: (
          videoSlug: string,
          filename: string
        ) => Promise<{ saved: boolean; path?: string; cancelled?: boolean; error?: string }>;
        reveal_clip?: (
          videoSlug: string,
          filename: string
        ) => Promise<{ opened: boolean; path?: string; error?: string }>;
        set_titlebar_theme?: (mode: "light" | "dark") => Promise<{ applied: boolean; mode: string }>;
      };
    };
  }
}

interface ClipCardProps {
  clip: RenderedClip;
  onEdit: (clip: RenderedClip) => void;
  onDelete: (clip: RenderedClip) => Promise<void>;
  onExport: (clip: RenderedClip) => Promise<RenderedClip>;
  disableActions?: boolean;
}

export function ClipCard({ clip, onEdit, onDelete, onExport, disableActions = false }: ClipCardProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [bakingExport, setBakingExport] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Secondary video refs kept in sync for real-time Wide Blur / Split Screen previews
  const auxVideoRef = useRef<HTMLVideoElement | null>(null);

  const durationSecs = Math.max(0, Math.round(clip.end_seconds - clip.start_seconds));
  const mode = clip.layout_mode || "fill";
  const isUncropped = mode === "uncropped";
  const isLivePreview = Boolean(clip.render_dirty && clip.raw_video_url);
  const hasCustomCrop =
    mode !== "fill" ||
    Math.abs((clip.crop_zoom ?? 1) - 1) > 0.01 ||
    Math.abs(clip.crop_x ?? 0) > 0.01 ||
    Math.abs(clip.crop_y ?? 0) > 0.01;

  const layoutLabel =
    mode === "split"
      ? "Split Screen"
      : mode === "wide"
        ? "Wide Blur"
        : mode === "uncropped"
          ? "16:9 Draft"
          : `${(clip.crop_zoom ?? 1).toFixed(2)}x Crop`;

  const objPosX = `${Math.round((0.5 + 0.5 * (clip.crop_x ?? 0)) * 100)}%`;
  const objPosY = `${Math.round((0.5 + 0.5 * (clip.crop_y ?? 0)) * 100)}%`;
  const facePosX = `${Math.round((0.5 + 0.5 * (clip.face_x ?? 0.78)) * 100)}%`;
  const facePosY = `${Math.round((0.5 + 0.5 * (clip.face_y ?? -0.75)) * 100)}%`;
  const gamePosX = `${Math.round((0.5 + 0.5 * (clip.game_x ?? 0)) * 100)}%`;
  const gamePosY = `${Math.round((0.5 + 0.5 * (clip.game_y ?? 0)) * 100)}%`;
  const splitPct = Math.round((clip.split_ratio ?? 0.36) * 100);
  const wideScale = Math.min(0.95, Math.max(0.55, clip.crop_zoom ?? 0.58));

  function syncAuxPlay(mainEl: HTMLVideoElement) {
    const aux = auxVideoRef.current;
    if (!aux) return;
    if (Math.abs(aux.currentTime - mainEl.currentTime) > 0.15) {
      aux.currentTime = mainEl.currentTime;
    }
    aux.playbackRate = mainEl.playbackRate;
    aux.play().catch(() => {});
  }

  function syncAuxPause() {
    auxVideoRef.current?.pause();
  }

  function syncAuxSeek(mainEl: HTMLVideoElement) {
    const aux = auxVideoRef.current;
    if (!aux) return;
    aux.currentTime = mainEl.currentTime;
  }

  async function handleConfirmDelete() {
    setDeleting(true);
    try {
      await onDelete(clip);
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  async function handleCancelExport() {
    await fetch(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/cancel-edit`,
      { method: "POST" }
    ).catch(() => {});
  }

  async function handleDownload() {
    setExportError(null);
    let readyClip = clip;

    // If framing was edited non-destructively, bake final MP4 cleanly on demand before saving
    if (clip.render_dirty) {
      setBakingExport(true);
      try {
        readyClip = await onExport(clip);
      } catch (err) {
        setExportError(err instanceof Error ? err.message : "Export cancelled or failed.");
        return;
      } finally {
        setBakingExport(false);
      }
    }

    const nativeSave = window.pywebview?.api?.save_clip;
    if (nativeSave) {
      setSavingFile(true);
      try {
        const res = await nativeSave(readyClip.video_slug, readyClip.filename);
        if (res?.saved) {
          setSavedFlash(true);
          setTimeout(() => setSavedFlash(false), 2200);
        }
      } finally {
        setSavingFile(false);
      }
      return;
    }

    const link = document.createElement("a");
    link.href = readyClip.download_url;
    link.download = readyClip.filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  return (
    <article className="surface-clip-card rounded-[24px] p-3 flex flex-col gap-3">
      {/* Inner Nested Rounded Media Frame */}
      <div
        className={`relative rounded-[18px] overflow-hidden bg-[#181715] border border-border shadow-[inset_0_1px_3px_rgba(0,0,0,0.28)] ${
          isUncropped ? "aspect-video" : "aspect-[9/14]"
        }`}
      >
        {isLivePreview && clip.raw_video_url ? (
          mode === "split" ? (
            <div className="relative h-full w-full flex flex-col overflow-hidden bg-[#181715]">
              {/* Top Streamer Facecam Pane (synced muted) */}
              <div
                style={{ height: `${splitPct}%` }}
                className="relative w-full overflow-hidden border-b border-white/20"
              >
                <video
                  ref={auxVideoRef}
                  src={clip.raw_video_url}
                  muted
                  playsInline
                  preload="metadata"
                  style={{
                    objectPosition: `${facePosX} ${facePosY}`,
                    transform: `scale(${Math.min(3.5, Math.max(1.1, clip.face_zoom ?? 2.4))})`,
                    transformOrigin: `${facePosX} ${facePosY}`,
                  }}
                  className="h-full w-full object-cover pointer-events-none"
                />
              </div>
              {/* Bottom Gameplay Pane (master controls + audio) */}
              <div
                style={{ height: `${100 - splitPct}%` }}
                className="relative w-full overflow-hidden"
              >
                <video
                  src={clip.raw_video_url}
                  controls
                  playsInline
                  preload="metadata"
                  onPlay={(e) => syncAuxPlay(e.currentTarget)}
                  onPause={syncAuxPause}
                  onSeeked={(e) => syncAuxSeek(e.currentTarget)}
                  onRateChange={(e) => syncAuxPlay(e.currentTarget)}
                  style={{
                    objectPosition: `${gamePosX} ${gamePosY}`,
                    transform: `scale(${Math.max(1.0, clip.game_zoom ?? 1.1)})`,
                    transformOrigin: `${gamePosX} ${gamePosY}`,
                  }}
                  className="h-full w-full object-cover"
                />
              </div>
            </div>
          ) : mode === "wide" ? (
            <div className="relative h-full w-full overflow-hidden bg-[#181715]">
              {/* Blurred backdrop video (synced muted) */}
              <video
                ref={auxVideoRef}
                src={clip.raw_video_url}
                muted
                playsInline
                preload="metadata"
                className="absolute inset-0 h-full w-full object-cover scale-125 blur-xl brightness-75 pointer-events-none"
              />
              {/* Centered widescreen foreground */}
              <div className="relative z-10 h-full w-full flex items-center justify-center">
                <video
                  src={clip.raw_video_url}
                  controls
                  playsInline
                  preload="metadata"
                  onPlay={(e) => syncAuxPlay(e.currentTarget)}
                  onPause={syncAuxPause}
                  onSeeked={(e) => syncAuxSeek(e.currentTarget)}
                  onRateChange={(e) => syncAuxPlay(e.currentTarget)}
                  style={{
                    height: `${Math.round(wideScale * 88)}%`,
                    objectPosition: `${objPosX} 50%`,
                    transform: `translateY(${Math.round((clip.crop_y ?? 0) * 18)}%)`,
                  }}
                  className="w-full object-cover shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
                />
              </div>
            </div>
          ) : mode === "uncropped" ? (
            <video
              key={`raw_${clip.raw_video_url}`}
              src={clip.raw_video_url}
              controls
              playsInline
              preload="metadata"
              className="h-full w-full object-contain bg-[#181715]"
            />
          ) : (
            <video
              key={`fill_${clip.raw_video_url}`}
              src={clip.raw_video_url}
              controls
              playsInline
              preload="metadata"
              style={{
                objectPosition: `${objPosX} ${objPosY}`,
                transform: `scale(${Math.max(1, clip.crop_zoom ?? 1)})`,
                transformOrigin: `${objPosX} ${objPosY}`,
              }}
              className="h-full w-full object-cover"
            />
          )
        ) : (
          <video
            key={clip.media_url}
            src={clip.media_url}
            controls
            playsInline
            preload="metadata"
            className="h-full w-full object-cover"
          />
        )}

        {/* Floating frosted glass pills over top edge */}
        <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2 z-20">
          <Badge variant="glass" className="text-[11px] font-semibold">
            <Star className="h-3 w-3 fill-current" />
            {clip.virality_score}/10
          </Badge>
          <Badge variant="glass" className="text-[11px] tabular-nums">
            <Clock className="h-3 w-3 opacity-75" />
            {clip.start_label}–{clip.end_label}
          </Badge>
        </div>

        {(hasCustomCrop || isLivePreview) && (
          <div className="pointer-events-none absolute bottom-12 left-2.5 right-2.5 flex items-center justify-between gap-1.5 z-20">
            {hasCustomCrop && (
              <Badge variant="glass" className="text-[10px] tabular-nums">
                {mode === "split" ? (
                  <Layers className="h-2.5 w-2.5 opacity-80" />
                ) : (
                  <Crop className="h-2.5 w-2.5 opacity-80" />
                )}
                {layoutLabel}
              </Badge>
            )}
            {isLivePreview && (
              <Badge variant="glass" className="text-[10px] ml-auto">
                <Zap className="h-2.5 w-2.5 text-amber-500" />
                Live · Bakes on MP4
              </Badge>
            )}
          </div>
        )}
      </div>

      {/* Crisp Footer Strip in Inter */}
      <div className="px-1.5 pb-1 flex flex-col gap-2.5 flex-1 justify-between">
        <div className="space-y-1.5">
          <h3 className="text-[13.5px] font-semibold leading-snug tracking-[-0.015em] text-foreground line-clamp-2">
            <span className="text-muted-foreground mr-1.5 tabular-nums font-medium">
              #{String(clip.index).padStart(2, "0")}
            </span>
            {clip.clip_title}
          </h3>
          <p className="text-xs leading-relaxed text-muted-foreground line-clamp-2">{clip.reason}</p>
          {exportError && (
            <p className="text-[11px] text-destructive leading-snug">{exportError}</p>
          )}
        </div>

        <div className="pt-2.5 border-t border-border flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {durationSecs}s · {clip.size_mb.toFixed(1)} MB
          </span>

          {confirmDelete ? (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-8 px-2.5 text-[11px] rounded-xl"
                onClick={handleConfirmDelete}
                disabled={deleting}
              >
                {deleting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                Delete
              </Button>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="h-8 w-8 rounded-xl"
                onClick={() => setConfirmDelete(false)}
                disabled={deleting}
                title="Cancel delete"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size={isUncropped ? "sm" : "icon"}
                variant="outline"
                className={isUncropped ? "h-8 px-2.5 text-[11px] rounded-xl" : "h-8 w-8 rounded-xl"}
                onClick={() => onEdit(clip)}
                disabled={disableActions || bakingExport}
                title="Edit title, description, duration, layout, and crop"
                aria-label={`Edit ${clip.clip_title}`}
              >
                <Pencil className="h-3.5 w-3.5" />
                {isUncropped && <span>Crop</span>}
              </Button>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="h-8 w-8 rounded-xl hover:text-destructive hover:border-destructive/40"
                onClick={() => setConfirmDelete(true)}
                disabled={disableActions || bakingExport}
                title="Delete clip"
                aria-label={`Delete ${clip.clip_title}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>

              {bakingExport ? (
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-8 px-2.5 text-[11px] rounded-xl"
                    disabled
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Baking...
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="destructive"
                    className="h-8 w-8 rounded-xl"
                    onClick={handleCancelExport}
                    title="Cancel export"
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="default"
                  className="h-8 px-3 text-[11.5px] rounded-xl"
                  onClick={handleDownload}
                  disabled={savingFile}
                >
                  {savingFile ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : savedFlash ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  {savedFlash ? "Saved" : clip.render_dirty ? "Export MP4" : "MP4"}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
