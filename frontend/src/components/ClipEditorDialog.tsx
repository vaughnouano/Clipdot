import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  Clock,
  Crop,
  Image as ImageIcon,
  Loader2,
  RotateCcw,
  Save,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import type { RenderedClip } from "@/types";

export interface ClipEditPayload {
  clip_title: string;
  reason: string;
  start_seconds: number;
  end_seconds: number;
  crop_zoom: number;
  crop_x: number;
  crop_y: number;
}

interface ClipEditorDialogProps {
  clip: RenderedClip | null;
  videoDuration: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (clip: RenderedClip, payload: ClipEditPayload) => Promise<void>;
}

function formatMmss(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function ClipEditorDialog({
  clip,
  videoDuration,
  open,
  onOpenChange,
  onSave,
}: ClipEditorDialogProps) {
  const [title, setTitle] = useState("");
  const [reason, setReason] = useState("");
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(30);
  const [cropZoom, setCropZoom] = useState(1.0);
  const [cropX, setCropX] = useState(0.0);
  const [cropY, setCropY] = useState(0.0);

  const [sourcePreviewLoaded, setSourcePreviewLoaded] = useState(false);
  const [loadingSourceFrame, setLoadingSourceFrame] = useState(false);
  const [frameSrc, setFrameSrc] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!clip || !open) return;
    setTitle(clip.clip_title);
    setReason(clip.reason);
    setStartSec(Number(clip.start_seconds.toFixed(1)));
    setEndSec(Number(clip.end_seconds.toFixed(1)));
    setCropZoom(Number((clip.crop_zoom ?? 1.0).toFixed(2)));
    setCropX(Number((clip.crop_x ?? 0.0).toFixed(2)));
    setCropY(Number((clip.crop_y ?? 0.0).toFixed(2)));
    setSourcePreviewLoaded(false);
    setError(null);
    setFrameSrc(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?v=${Date.now()}`
    );
  }, [clip, open]);

  if (!clip) return null;

  const maxTimeline = Math.max(Math.ceil(videoDuration || 0), Math.ceil(clip.end_seconds + 30), 60);
  const durationLen = Math.max(0, endSec - startSec);

  const timingChanged =
    Math.abs(startSec - clip.start_seconds) > 0.05 || Math.abs(endSec - clip.end_seconds) > 0.05;
  const cropChanged =
    Math.abs(cropZoom - (clip.crop_zoom ?? 1.0)) > 0.005 ||
    Math.abs(cropX - (clip.crop_x ?? 0.0)) > 0.005 ||
    Math.abs(cropY - (clip.crop_y ?? 0.0)) > 0.005;
  const needsRerender = timingChanged || cropChanged;

  const isWideMode = cropZoom < 0.995;

  async function handleLoadFullSourceFrame() {
    if (!clip) return;
    setLoadingSourceFrame(true);
    setError(null);
    try {
      const url = `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?load_source=true&v=${Date.now()}`;
      const res = await fetch(url);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || "Could not load 16:9 source frame.");
      }
      const blob = await res.blob();
      setFrameSrc(URL.createObjectURL(blob));
      setSourcePreviewLoaded(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load source frame.");
    } finally {
      setLoadingSourceFrame(false);
    }
  }

  function handleResetCrop() {
    setCropZoom(1.0);
    setCropX(0.0);
    setCropY(0.0);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!clip) return;
    if (!title.trim()) {
      setError("Clip title cannot be empty.");
      return;
    }
    if (endSec <= startSec + 2) {
      setError("End time must be at least 2 seconds after start time.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onSave(clip, {
        clip_title: title.trim(),
        reason: reason.trim(),
        start_seconds: startSec,
        end_seconds: endSec,
        crop_zoom: cropZoom,
        crop_x: cropX,
        crop_y: cropY,
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save clip edits.");
    } finally {
      setSaving(false);
    }
  }

  // Live preview transform values approximating FFmpeg's crop/zoom output
  const objPosX = `${Math.round((0.5 + 0.5 * cropX) * 100)}%`;
  const objPosY = `${Math.round((0.5 + 0.5 * cropY) * 100)}%`;

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-w-3xl max-h-[92vh] overflow-y-auto p-6">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold tracking-[-0.02em]">
            Edit Clip #{String(clip.index).padStart(2, "0")}
          </DialogTitle>
          <DialogDescription className="text-xs">
            Update title &amp; description instantly, or adjust duration and 9:16 crop framing to re-render.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-[240px_1fr] gap-6 pt-1">
          {/* LEFT: Live 9:16 Framing Preview */}
          <div className="flex flex-col gap-3 items-center">
            <div className="w-full max-w-[232px] aspect-[9/16] rounded-[20px] overflow-hidden relative bg-[#1c1b18] border border-[#494949]/15 shadow-[0_6px_18px_-8px_rgba(45,42,35,0.28)]">
              {frameSrc && isWideMode ? (
                <>
                  {/* Blurred 9:16 backdrop matching FFmpeg gblur filter */}
                  <img
                    src={frameSrc}
                    alt=""
                    className="absolute inset-0 h-full w-full object-cover scale-110 blur-xl brightness-90"
                  />
                  {/* Wider less-cropped foreground frame */}
                  <div
                    className="absolute inset-x-0 flex items-center justify-center"
                    style={{
                      top: `${Math.round((0.5 + 0.5 * cropY) * 34)}%`,
                      bottom: `${Math.round((0.5 - 0.5 * cropY) * 34)}%`,
                    }}
                  >
                    <img
                      src={frameSrc}
                      alt="Crop preview"
                      className="w-full object-cover transition-all duration-150"
                      style={{
                        height: `${Math.round(cropZoom * 100)}%`,
                        objectPosition: `${objPosX} 50%`,
                      }}
                    />
                  </div>
                </>
              ) : frameSrc ? (
                <img
                  src={frameSrc}
                  alt="Crop preview"
                  className="h-full w-full object-cover transition-transform duration-150"
                  style={{
                    objectPosition: `${objPosX} ${objPosY}`,
                    transform: `scale(${cropZoom})`,
                    transformOrigin: `${objPosX} ${objPosY}`,
                  }}
                />
              ) : null}

              {/* Safe-zone caption guide */}
              <div className="pointer-events-none absolute inset-x-4 bottom-[20%] h-8 rounded-lg border border-dashed border-white/45 bg-black/20 flex items-center justify-center">
                <span className="text-[9.5px] font-semibold tracking-wide text-white/80 uppercase">
                  Caption Safe Zone
                </span>
              </div>

              <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between">
                <Badge variant="glass" className="text-[10px] tabular-nums">
                  {cropZoom < 0.995
                    ? `Wide ${Math.round(cropZoom * 100)}%`
                    : `${Math.round(cropZoom * 100)}% Fill`}
                </Badge>
                <Badge variant="glass" className="text-[10px] tabular-nums">
                  {durationLen.toFixed(0)}s
                </Badge>
              </div>
            </div>

            {/* Quick Crop Presets */}
            <div className="grid grid-cols-3 gap-1.5 w-full max-w-[232px]">
              <Button
                type="button"
                variant={cropZoom <= 0.65 ? "default" : "outline"}
                size="sm"
                className="h-7 px-1.5 text-[10.5px]"
                onClick={() => setCropZoom(0.58)}
                disabled={saving}
              >
                Wide 16:9
              </Button>
              <Button
                type="button"
                variant={Math.abs(cropZoom - 1.0) < 0.05 ? "default" : "outline"}
                size="sm"
                className="h-7 px-1.5 text-[10.5px]"
                onClick={() => setCropZoom(1.0)}
                disabled={saving}
              >
                9:16 Fill
              </Button>
              <Button
                type="button"
                variant={cropZoom >= 1.35 ? "default" : "outline"}
                size="sm"
                className="h-7 px-1.5 text-[10.5px]"
                onClick={() => setCropZoom(1.4)}
                disabled={saving}
              >
                Close-Up
              </Button>
            </div>

            {!sourcePreviewLoaded && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-[11px] text-[#494949]/68"
                onClick={handleLoadFullSourceFrame}
                disabled={loadingSourceFrame || saving}
              >
                {loadingSourceFrame ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <ImageIcon className="h-3 w-3" />
                )}
                Load 16:9 source frame
              </Button>
            )}
          </div>

          {/* RIGHT: Form Fields, Trim & Crop Sliders */}
          <div className="flex flex-col gap-4">
            {/* Title */}
            <div className="space-y-1.5">
              <Label htmlFor="edit-clip-title" className="text-xs">
                Clip Title
              </Label>
              <Input
                id="edit-clip-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Catchy short-form title"
                className="h-10 text-[13px]"
                disabled={saving}
              />
            </div>

            {/* Description / Reason */}
            <div className="space-y-1.5">
              <Label htmlFor="edit-clip-reason" className="text-xs">
                Description / Virality Hook
              </Label>
              <textarea
                id="edit-clip-reason"
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Why this moment hooks viewers..."
                disabled={saving}
                className="surface-well w-full rounded-xl px-3.5 py-2.5 text-[13px] text-[#494949] placeholder:text-[#494949]/40 transition-all focus-visible:outline-none focus-visible:border-[#494949]/35 focus-visible:bg-[#FFFDF6] focus-visible:ring-2 focus-visible:ring-[#494949]/12 disabled:opacity-50 resize-none"
              />
            </div>

            <Separator />

            {/* Duration / Trim Controls */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#494949]">
                  <Clock className="h-3.5 w-3.5 text-[#494949]/65" />
                  Video Duration &amp; Trim
                </div>
                <span className="text-xs font-medium tabular-nums text-[#494949]/75">
                  {formatMmss(startSec)} – {formatMmss(endSec)} ({durationLen.toFixed(1)}s)
                </span>
              </div>

              <Slider
                min={0}
                max={maxTimeline}
                step={0.5}
                minStepsBetweenThumbs={4}
                value={[startSec, Math.min(endSec, maxTimeline)]}
                onValueChange={(vals) => {
                  if (vals.length === 2) {
                    setStartSec(vals[0]);
                    setEndSec(vals[1]);
                  }
                }}
                disabled={saving}
              />

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="edit-start-sec" className="text-[11px]">
                    Start (seconds)
                  </Label>
                  <Input
                    id="edit-start-sec"
                    type="number"
                    min={0}
                    max={Math.max(0, endSec - 2)}
                    step={0.5}
                    value={startSec}
                    onChange={(e) => setStartSec(Math.max(0, Number(e.target.value) || 0))}
                    className="h-9 text-xs tabular-nums"
                    disabled={saving}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="edit-end-sec" className="text-[11px]">
                    End (seconds)
                  </Label>
                  <Input
                    id="edit-end-sec"
                    type="number"
                    min={startSec + 2}
                    max={maxTimeline}
                    step={0.5}
                    value={endSec}
                    onChange={(e) => setEndSec(Math.max(startSec + 2, Number(e.target.value) || startSec + 2))}
                    className="h-9 text-xs tabular-nums"
                    disabled={saving}
                  />
                </div>
              </div>
            </div>

            <Separator />

            {/* Crop Controls */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#494949]">
                  <Crop className="h-3.5 w-3.5 text-[#494949]/65" />
                  Crop &amp; Framing
                </div>
                <button
                  type="button"
                  onClick={handleResetCrop}
                  disabled={saving}
                  className="inline-flex items-center gap-1 text-[11px] text-[#494949]/60 hover:text-[#494949] cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset
                </button>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <Label className="text-[11.5px]">Crop Tightness / Zoom</Label>
                  <span className="tabular-nums font-medium text-[#494949]">
                    {cropZoom.toFixed(2)}x {cropZoom < 0.995 ? "(wide + blur bg)" : cropZoom > 1.01 ? "(zoomed)" : "(center 9:16)"}
                  </span>
                </div>
                <Slider
                  min={0.56}
                  max={2.0}
                  step={0.02}
                  value={[cropZoom]}
                  onValueChange={(v) => setCropZoom(v[0])}
                  disabled={saving}
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <Label>Horizontal Pan (X)</Label>
                    <span className="tabular-nums text-[#494949]/75">{Math.round(cropX * 100)}%</span>
                  </div>
                  <Slider
                    min={-1}
                    max={1}
                    step={0.05}
                    value={[cropX]}
                    onValueChange={(v) => setCropX(v[0])}
                    disabled={saving}
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <Label>Vertical Pan (Y)</Label>
                    <span className="tabular-nums text-[#494949]/75">{Math.round(cropY * 100)}%</span>
                  </div>
                  <Slider
                    min={-1}
                    max={1}
                    step={0.05}
                    value={[cropY]}
                    onValueChange={(v) => setCropY(v[0])}
                    disabled={saving}
                  />
                </div>
              </div>
            </div>

            {error && (
              <div className="rounded-xl border border-[#9F3A38]/25 bg-[#9F3A38]/[0.06] px-3 py-2 text-xs text-[#7c2927] flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11.5px] text-[#494949]/58">
                {needsRerender
                  ? "Duration or crop changed — will re-render this clip."
                  : "Metadata only — saves immediately."}
              </span>

              <div className="flex items-center gap-2 ml-auto">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {needsRerender ? "Re-rendering..." : "Saving..."}
                    </>
                  ) : needsRerender ? (
                    <>
                      <Sparkles className="h-3.5 w-3.5" />
                      Save &amp; Re-render
                    </>
                  ) : (
                    <>
                      <Save className="h-3.5 w-3.5" />
                      Save Changes
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
