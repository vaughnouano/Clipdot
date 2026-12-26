import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  Clock,
  Crop,
  Image as ImageIcon,
  Layers,
  Loader2,
  RotateCcw,
  Save,
  Sparkles,
  Square,
  Zap,
} from "lucide-react";
import { FACE_CORNER_COORDS, type FaceCornerPreset } from "@/components/Sidebar";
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
import type { LayoutMode, RenderedClip } from "@/types";

export interface ClipEditPayload {
  clip_title: string;
  reason: string;
  start_seconds: number;
  end_seconds: number;
  layout_mode: LayoutMode;
  crop_zoom: number;
  crop_x: number;
  crop_y: number;
  split_ratio: number;
  face_x: number;
  face_y: number;
  face_zoom: number;
  game_x: number;
  game_y: number;
  game_zoom: number;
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

  // Layout & framing controls
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("fill");
  const [cropZoom, setCropZoom] = useState(1.0);
  const [cropX, setCropX] = useState(0.0);
  const [cropY, setCropY] = useState(0.0);

  // Split-screen (Streamer Facecam Top + Gameplay Bottom)
  const [splitRatio, setSplitRatio] = useState(0.36);
  const [faceX, setFaceX] = useState(0.78);
  const [faceY, setFaceY] = useState(-0.75);
  const [faceZoom, setFaceZoom] = useState(2.4);
  const [gameX, setGameX] = useState(0.0);
  const [gameY, setGameY] = useState(0.0);
  const [gameZoom, setGameZoom] = useState(1.1);

  const [sourcePreviewLoaded, setSourcePreviewLoaded] = useState(false);
  const [loadingSourceFrame, setLoadingSourceFrame] = useState(false);
  const [frameSrc, setFrameSrc] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [cancellingEdit, setCancellingEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!clip || !open) return;
    setTitle(clip.clip_title);
    setReason(clip.reason);
    setStartSec(clip.start_seconds);
    setEndSec(clip.end_seconds);
    setLayoutMode(clip.layout_mode || "fill");
    setCropZoom(Number((clip.crop_zoom ?? 1.0).toFixed(2)));
    setCropX(Number((clip.crop_x ?? 0.0).toFixed(2)));
    setCropY(Number((clip.crop_y ?? 0.0).toFixed(2)));
    setSplitRatio(Number((clip.split_ratio ?? 0.36).toFixed(2)));
    setFaceX(Number((clip.face_x ?? 0.78).toFixed(2)));
    setFaceY(Number((clip.face_y ?? -0.75).toFixed(2)));
    setFaceZoom(Number((clip.face_zoom ?? 2.4).toFixed(2)));
    setGameX(Number((clip.game_x ?? 0.0).toFixed(2)));
    setGameY(Number((clip.game_y ?? 0.0).toFixed(2)));
    setGameZoom(Number((clip.game_zoom ?? 1.1).toFixed(2)));
    setSourcePreviewLoaded(Boolean(clip.has_raw_workspace));
    setCancellingEdit(false);
    setError(null);
    setFrameSrc(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?v=${Date.now()}`
    );
  }, [clip, open]);

  if (!clip) return null;

  const maxTimeline = Math.max(Math.ceil(videoDuration || 0), Math.ceil(clip.end_seconds + 30), 60);
  const durationLen = Math.max(0, endSec - startSec);

  const timingChanged =
    Math.abs(startSec - clip.start_seconds) > 0.1 || Math.abs(endSec - clip.end_seconds) > 0.1;
  const visualChanged =
    layoutMode !== (clip.layout_mode || "fill") ||
    Math.abs(cropZoom - (clip.crop_zoom ?? 1.0)) > 0.005 ||
    Math.abs(cropX - (clip.crop_x ?? 0.0)) > 0.005 ||
    Math.abs(cropY - (clip.crop_y ?? 0.0)) > 0.005 ||
    Math.abs(splitRatio - (clip.split_ratio ?? 0.36)) > 0.005 ||
    Math.abs(faceX - (clip.face_x ?? 0.78)) > 0.005 ||
    Math.abs(faceY - (clip.face_y ?? -0.75)) > 0.005 ||
    Math.abs(faceZoom - (clip.face_zoom ?? 2.4)) > 0.005 ||
    Math.abs(gameX - (clip.game_x ?? 0.0)) > 0.005 ||
    Math.abs(gameY - (clip.game_y ?? 0.0)) > 0.005 ||
    Math.abs(gameZoom - (clip.game_zoom ?? 1.1)) > 0.005;

  const needsCompose = timingChanged || visualChanged;
  const fastWorkspaceCompose = !timingChanged && visualChanged && clip.has_raw_workspace;
  const isWideMode = layoutMode === "wide" || (layoutMode === "fill" && cropZoom < 0.995);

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

  async function handleCancelEdit() {
    if (!clip) return;
    setCancellingEdit(true);
    await fetch(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/cancel-edit`,
      { method: "POST" }
    ).catch(() => {});
  }

  function handleResetFraming() {
    setCropZoom(layoutMode === "wide" ? 0.58 : 1.0);
    setCropX(0.0);
    setCropY(0.0);
    setSplitRatio(0.36);
    setFaceX(0.78);
    setFaceY(-0.75);
    setFaceZoom(2.4);
    setGameX(0.0);
    setGameY(0.0);
    setGameZoom(1.1);
  }

  function applyCornerPreset(corner: FaceCornerPreset) {
    setFaceX(FACE_CORNER_COORDS[corner].x);
    setFaceY(FACE_CORNER_COORDS[corner].y);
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
    setCancellingEdit(false);
    setError(null);
    try {
      await onSave(clip, {
        clip_title: title.trim(),
        reason: reason.trim(),
        start_seconds: startSec,
        end_seconds: endSec,
        layout_mode: layoutMode,
        crop_zoom: layoutMode === "wide" ? Math.min(cropZoom, 0.92) : cropZoom,
        crop_x: cropX,
        crop_y: cropY,
        split_ratio: splitRatio,
        face_x: faceX,
        face_y: faceY,
        face_zoom: faceZoom,
        game_x: gameX,
        game_y: gameY,
        game_zoom: gameZoom,
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save clip edits.");
    } finally {
      setSaving(false);
      setCancellingEdit(false);
    }
  }

  const objPosX = `${Math.round((0.5 + 0.5 * cropX) * 100)}%`;
  const objPosY = `${Math.round((0.5 + 0.5 * cropY) * 100)}%`;
  const facePosX = `${Math.round((0.5 + 0.5 * faceX) * 100)}%`;
  const facePosY = `${Math.round((0.5 + 0.5 * faceY) * 100)}%`;
  const gamePosX = `${Math.round((0.5 + 0.5 * gameX) * 100)}%`;
  const gamePosY = `${Math.round((0.5 + 0.5 * gameY) * 100)}%`;

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-w-4xl max-h-[92vh] overflow-y-auto p-6">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold tracking-[-0.02em] flex items-center gap-2">
            Edit Clip #{String(clip.index).padStart(2, "0")}
            {clip.has_raw_workspace && (
              <Badge variant="secondary" className="text-[10.5px] font-medium">
                <Zap className="h-3 w-3" />
                Uncropped Workspace Ready
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            Adjust title, description, trim duration, or compose 9:16 fill / split-screen layers without re-running AI.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-[248px_1fr] gap-6 pt-1">
          {/* LEFT: Live 9:16 Interactive Layered Framing Preview */}
          <div className="flex flex-col gap-3 items-center">
            <div
              className={`w-full max-w-[240px] rounded-[20px] overflow-hidden relative bg-[#181715] border border-border shadow-[0_8px_22px_-8px_rgba(0,0,0,0.35)] ${
                layoutMode === "uncropped" ? "aspect-video" : "aspect-[9/16]"
              }`}
            >
              {frameSrc && layoutMode === "split" ? (
                <div className="h-full w-full flex flex-col">
                  {/* Top Layer: Streamer Facecam */}
                  <div
                    className="relative w-full overflow-hidden border-b border-white/25"
                    style={{ height: `${Math.round(splitRatio * 100)}%` }}
                  >
                    <img
                      src={frameSrc}
                      alt="Facecam layer"
                      className="h-full w-full object-cover transition-transform duration-150"
                      style={{
                        objectPosition: `${facePosX} ${facePosY}`,
                        transform: `scale(${faceZoom})`,
                        transformOrigin: `${facePosX} ${facePosY}`,
                      }}
                    />
                    <span className="pointer-events-none absolute bottom-1.5 left-2 rounded-md bg-black/55 px-1.5 py-0.5 text-[9px] font-semibold text-white/90 uppercase tracking-wide">
                      Facecam {Math.round(splitRatio * 100)}%
                    </span>
                  </div>

                  {/* Bottom Layer: Gameplay */}
                  <div className="relative w-full flex-1 overflow-hidden">
                    <img
                      src={frameSrc}
                      alt="Gameplay layer"
                      className="h-full w-full object-cover transition-transform duration-150"
                      style={{
                        objectPosition: `${gamePosX} ${gamePosY}`,
                        transform: `scale(${gameZoom})`,
                        transformOrigin: `${gamePosX} ${gamePosY}`,
                      }}
                    />
                    <span className="pointer-events-none absolute top-1.5 left-2 rounded-md bg-black/55 px-1.5 py-0.5 text-[9px] font-semibold text-white/90 uppercase tracking-wide">
                      Gameplay {Math.round((1 - splitRatio) * 100)}%
                    </span>
                  </div>
                </div>
              ) : frameSrc && layoutMode === "uncropped" ? (
                <img src={frameSrc} alt="Uncropped preview" className="h-full w-full object-cover" />
              ) : frameSrc && isWideMode ? (
                <>
                  <img
                    src={frameSrc}
                    alt=""
                    className="absolute inset-0 h-full w-full object-cover scale-110 blur-xl brightness-90"
                  />
                  <div
                    className="absolute inset-x-0 flex items-center justify-center"
                    style={{
                      top: `${Math.round((0.5 + 0.5 * cropY) * 34)}%`,
                      bottom: `${Math.round((0.5 - 0.5 * cropY) * 34)}%`,
                    }}
                  >
                    <img
                      src={frameSrc}
                      alt="Wide crop preview"
                      className="w-full object-cover transition-all duration-150"
                      style={{
                        height: `${Math.round(Math.min(cropZoom, 0.92) * 100)}%`,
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

              {layoutMode !== "uncropped" && (
                <div className="pointer-events-none absolute inset-x-4 bottom-[20%] h-8 rounded-lg border border-dashed border-white/45 bg-black/25 flex items-center justify-center">
                  <span className="text-[9.5px] font-semibold tracking-wide text-white/85 uppercase">
                    Caption Safe Zone
                  </span>
                </div>
              )}

              <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between">
                <Badge variant="glass" className="text-[10px] tabular-nums">
                  {layoutMode === "split"
                    ? "Split 9:16"
                    : layoutMode === "wide"
                      ? `Wide ${Math.round(Math.min(cropZoom, 0.92) * 100)}%`
                      : layoutMode === "uncropped"
                        ? "16:9 Draft"
                        : `${Math.round(cropZoom * 100)}% Fill`}
                </Badge>
                <Badge variant="glass" className="text-[10px] tabular-nums">
                  {durationLen.toFixed(0)}s
                </Badge>
              </div>
            </div>

            {!sourcePreviewLoaded && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-[11px] text-muted-foreground"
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

          {/* RIGHT: Form Fields, Layout Tabs, Trim & Crop/Split Sliders */}
          <div className="flex flex-col gap-4">
            {/* Title & Description */}
            <div className="grid grid-cols-1 gap-3">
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
                  className="surface-well w-full rounded-xl px-3.5 py-2.5 text-[13px] text-foreground placeholder:text-muted-foreground/75 transition-all focus-visible:outline-none focus-visible:border-foreground/35 focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-ring/25 disabled:opacity-50 resize-none"
                />
              </div>
            </div>

            <Separator />

            {/* 4-Way Layout Mode Switcher */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  {layoutMode === "split" ? (
                    <Layers className="h-3.5 w-3.5 opacity-70" />
                  ) : (
                    <Crop className="h-3.5 w-3.5 opacity-70" />
                  )}
                  Video Layout &amp; Framing
                </div>
                <button
                  type="button"
                  onClick={handleResetFraming}
                  disabled={saving}
                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset
                </button>
              </div>

              <div className="surface-tray rounded-xl p-1 grid grid-cols-4 gap-1">
                {(
                  [
                    { id: "fill", label: "9:16 Fill" },
                    { id: "split", label: "Split Screen" },
                    { id: "wide", label: "Wide Blur" },
                    { id: "uncropped", label: "16:9 Draft" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setLayoutMode(tab.id);
                      if (tab.id === "wide" && cropZoom >= 0.99) setCropZoom(0.58);
                      if (tab.id === "fill" && cropZoom < 1.0) setCropZoom(1.0);
                    }}
                    className={`rounded-lg py-1.5 text-[11px] transition-all cursor-pointer ${
                      layoutMode === tab.id
                        ? "bg-primary text-primary-foreground font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Controls for SPLIT SCREEN (Facecam Top + Gameplay Bottom) */}
              {layoutMode === "split" && (
                <div className="surface-well rounded-2xl p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-foreground">
                      Top Layer · Streamer Facecam
                    </span>
                    <div className="flex items-center gap-1">
                      {(Object.keys(FACE_CORNER_COORDS) as FaceCornerPreset[]).map((corner) => (
                        <button
                          key={corner}
                          type="button"
                          disabled={saving}
                          onClick={() => applyCornerPreset(corner)}
                          className="micro-pill rounded-md px-2 py-0.5 text-[10px] text-foreground/80 hover:text-foreground cursor-pointer"
                        >
                          {FACE_CORNER_COORDS[corner].label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px]">
                        <Label>Split Height (Top)</Label>
                        <span className="tabular-nums text-muted-foreground">
                          {Math.round(splitRatio * 100)}%
                        </span>
                      </div>
                      <Slider
                        min={0.25}
                        max={0.55}
                        step={0.01}
                        value={[splitRatio]}
                        onValueChange={(v) => setSplitRatio(v[0])}
                        disabled={saving}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px]">
                        <Label>Facecam Zoom</Label>
                        <span className="tabular-nums text-muted-foreground">{faceZoom.toFixed(1)}x</span>
                      </div>
                      <Slider
                        min={1.2}
                        max={4.0}
                        step={0.1}
                        value={[faceZoom]}
                        onValueChange={(v) => setFaceZoom(v[0])}
                        disabled={saving}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px]">
                        <Label>Facecam Pan X</Label>
                        <span className="tabular-nums text-muted-foreground">{Math.round(faceX * 100)}%</span>
                      </div>
                      <Slider
                        min={-1}
                        max={1}
                        step={0.04}
                        value={[faceX]}
                        onValueChange={(v) => setFaceX(v[0])}
                        disabled={saving}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px]">
                        <Label>Facecam Pan Y</Label>
                        <span className="tabular-nums text-muted-foreground">{Math.round(faceY * 100)}%</span>
                      </div>
                      <Slider
                        min={-1}
                        max={1}
                        step={0.04}
                        value={[faceY]}
                        onValueChange={(v) => setFaceY(v[0])}
                        disabled={saving}
                      />
                    </div>
                  </div>

                  <Separator />

                  <span className="block text-[11px] font-semibold text-foreground">
                    Bottom Layer · Gameplay
                  </span>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px]">
                        <Label>Zoom</Label>
                        <span className="tabular-nums text-muted-foreground">{gameZoom.toFixed(2)}x</span>
                      </div>
                      <Slider
                        min={1.0}
                        max={2.2}
                        step={0.05}
                        value={[gameZoom]}
                        onValueChange={(v) => setGameZoom(v[0])}
                        disabled={saving}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px]">
                        <Label>Pan X</Label>
                        <span className="tabular-nums text-muted-foreground">{Math.round(gameX * 100)}%</span>
                      </div>
                      <Slider
                        min={-1}
                        max={1}
                        step={0.05}
                        value={[gameX]}
                        onValueChange={(v) => setGameX(v[0])}
                        disabled={saving}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px]">
                        <Label>Pan Y</Label>
                        <span className="tabular-nums text-muted-foreground">{Math.round(gameY * 100)}%</span>
                      </div>
                      <Slider
                        min={-1}
                        max={1}
                        step={0.05}
                        value={[gameY]}
                        onValueChange={(v) => setGameY(v[0])}
                        disabled={saving}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Controls for FILL or WIDE BLUR */}
              {(layoutMode === "fill" || layoutMode === "wide") && (
                <div className="space-y-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <Label className="text-[11.5px]">Crop Tightness / Zoom</Label>
                      <span className="tabular-nums font-medium text-foreground">
                        {cropZoom.toFixed(2)}x
                      </span>
                    </div>
                    <Slider
                      min={layoutMode === "wide" ? 0.56 : 1.0}
                      max={layoutMode === "wide" ? 0.92 : 2.0}
                      step={0.02}
                      value={[
                        layoutMode === "wide" ? Math.min(cropZoom, 0.92) : Math.max(cropZoom, 1.0),
                      ]}
                      onValueChange={(v) => setCropZoom(v[0])}
                      disabled={saving}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <Label>Horizontal Pan (X)</Label>
                        <span className="tabular-nums text-muted-foreground">{Math.round(cropX * 100)}%</span>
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
                        <span className="tabular-nums text-muted-foreground">{Math.round(cropY * 100)}%</span>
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
              )}

              {layoutMode === "uncropped" && (
                <p className="text-xs text-muted-foreground">
                  Exports the clipped segment at its native 16:9 ratio instantly (no vertical crop).
                </p>
              )}
            </div>

            <Separator />

            {/* Duration / Trim Controls */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Clock className="h-3.5 w-3.5 opacity-70" />
                  Video Duration &amp; Trim
                </div>
                <span className="text-xs font-medium tabular-nums text-muted-foreground">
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

            {error && (
              <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11.5px] text-muted-foreground">
                {fastWorkspaceCompose
                  ? "Instant save — updates live preview immediately (bakes MP4 on export)."
                  : timingChanged
                    ? "Duration changed — will re-cut & re-render this clip."
                    : needsCompose
                      ? "Will apply framing & re-render this clip."
                      : "Metadata only — saves immediately."}
              </span>

              <div className="flex items-center gap-2 ml-auto">
                {saving && !fastWorkspaceCompose ? (
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={handleCancelEdit}
                    disabled={cancellingEdit}
                  >
                    <Square className="h-3 w-3 fill-current" />
                    {cancellingEdit ? "Stopping..." : "Cancel Render"}
                  </Button>
                ) : (
                  <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
                    Cancel
                  </Button>
                )}
                <Button type="submit" disabled={saving}>
                  {saving ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {fastWorkspaceCompose ? "Saving..." : needsCompose ? "Rendering..." : "Saving..."}
                    </>
                  ) : fastWorkspaceCompose ? (
                    <>
                      <Zap className="h-3.5 w-3.5" />
                      Save Framing
                    </>
                  ) : needsCompose ? (
                    <>
                      <Sparkles className="h-3.5 w-3.5" />
                      Save &amp; Render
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
