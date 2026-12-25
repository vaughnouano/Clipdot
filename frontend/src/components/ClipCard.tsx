import { useState } from "react";
import { Check, Clock, Crop, Download, Loader2, Pencil, Star, Trash2, X } from "lucide-react";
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
      };
    };
  }
}

interface ClipCardProps {
  clip: RenderedClip;
  onEdit: (clip: RenderedClip) => void;
  onDelete: (clip: RenderedClip) => Promise<void>;
  disableActions?: boolean;
}

export function ClipCard({ clip, onEdit, onDelete, disableActions = false }: ClipCardProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);

  const durationSecs = Math.max(0, Math.round(clip.end_seconds - clip.start_seconds));
  const hasCustomCrop =
    Math.abs((clip.crop_zoom ?? 1) - 1) > 0.01 ||
    Math.abs(clip.crop_x ?? 0) > 0.01 ||
    Math.abs(clip.crop_y ?? 0) > 0.01;

  async function handleConfirmDelete() {
    setDeleting(true);
    try {
      await onDelete(clip);
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  async function handleDownload() {
    // Inside native pywebview desktop window: use real Windows Save As dialog
    const nativeSave = window.pywebview?.api?.save_clip;
    if (nativeSave) {
      setSavingFile(true);
      try {
        const res = await nativeSave(clip.video_slug, clip.filename);
        if (res?.saved) {
          setSavedFlash(true);
          setTimeout(() => setSavedFlash(false), 2200);
        }
      } finally {
        setSavingFile(false);
      }
      return;
    }

    // Regular browser fallback (--web mode)
    const link = document.createElement("a");
    link.href = clip.download_url;
    link.download = clip.filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  return (
    <article className="surface-clip-card rounded-[24px] p-3 flex flex-col gap-3">
      {/* Inner Nested Rounded Media Frame */}
      <div className="relative rounded-[18px] overflow-hidden bg-[#1e1d1a] border border-[#494949]/12 aspect-[9/14] shadow-[inset_0_1px_3px_rgba(0,0,0,0.25)]">
        <video
          key={clip.media_url}
          src={clip.media_url}
          controls
          playsInline
          preload="metadata"
          className="h-full w-full object-cover"
        />

        {/* Floating frosted glass pills over top edge */}
        <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
          <Badge variant="glass" className="text-[11px] font-semibold">
            <Star className="h-3 w-3 fill-[#494949] text-[#494949]" />
            {clip.virality_score}/10
          </Badge>
          <Badge variant="glass" className="text-[11px] tabular-nums">
            <Clock className="h-3 w-3 text-[#494949]/70" />
            {clip.start_label}–{clip.end_label}
          </Badge>
        </div>

        {hasCustomCrop && (
          <div className="pointer-events-none absolute bottom-12 left-2.5">
            <Badge variant="glass" className="text-[10px] tabular-nums">
              <Crop className="h-2.5 w-2.5 text-[#494949]/75" />
              {clip.crop_zoom.toFixed(2)}x crop
            </Badge>
          </div>
        )}
      </div>

      {/* Crisp Footer Strip in Inter */}
      <div className="px-1.5 pb-1 flex flex-col gap-2.5 flex-1 justify-between">
        <div className="space-y-1.5">
          <h3 className="text-[13.5px] font-semibold leading-snug tracking-[-0.015em] text-[#494949] line-clamp-2">
            <span className="text-[#494949]/40 mr-1.5 tabular-nums font-medium">
              #{String(clip.index).padStart(2, "0")}
            </span>
            {clip.clip_title}
          </h3>
          <p className="text-xs leading-relaxed text-[#494949]/65 line-clamp-2">{clip.reason}</p>
        </div>

        <div className="pt-2.5 border-t border-[#494949]/10 flex items-center justify-between gap-2">
          <span className="text-[11px] text-[#494949]/52 tabular-nums">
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
                size="icon"
                variant="outline"
                className="h-8 w-8 rounded-xl"
                onClick={() => onEdit(clip)}
                disabled={disableActions}
                title="Edit title, description, duration, and crop"
                aria-label={`Edit ${clip.clip_title}`}
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="h-8 w-8 rounded-xl hover:text-[#9F3A38] hover:border-[#9F3A38]/30"
                onClick={() => setConfirmDelete(true)}
                disabled={disableActions}
                title="Delete clip"
                aria-label={`Delete ${clip.clip_title}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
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
                {savedFlash ? "Saved" : "MP4"}
              </Button>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
