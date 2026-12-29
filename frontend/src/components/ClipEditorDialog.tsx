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
  Type,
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
import { Switch } from "@/components/ui/switch";
import {
  getHookBannerStyle,
  HOOK_STYLE_OPTIONS,
  resolveCaptionPreset,
} from "@/lib/overlays";
import type { CaptionPresetInfo, HookStyle, LayoutMode, RenderedClip } from "@/types";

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
  hook_enabled: boolean;
  hook_text: string;
  hook_style: HookStyle;
  hook_y: number;
  hook_scale: number;
  caption_enabled: boolean;
  caption_preset: string;
  caption_position_y: number;
  caption_scale: number;
}

interface ClipEditorDialogProps {
  clip: RenderedClip | null;
  videoDuration: number;
  captionPresets: CaptionPresetInfo[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (clip: RenderedClip, payload: ClipEditPayload) => Promise<void>;
}

type EditorTab = "overlays" | "framing" | "details";

function formatMmss(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function ClipEditorDialog({
  clip,
  videoDuration,
  captionPresets,
  open,
  onOpenChange,
  onSave,
}: ClipEditorDialogProps) {
  const [activeTab, setActiveTab] = useState<EditorTab>("overlays");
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

  // Top Hook Banner & Overall Caption Studio (Instant Zero-Render)
  const [hookEnabled, setHookEnabled] = useState(true);
  const [hookText, setHookText] = useState("");
  const [hookStyle, setHookStyle] = useState<HookStyle>("pill");
  const [hookY, setHookY] = useState(0.14);
  const [hookScale, setHookScale] = useState(1.0);
  const [captionEnabled, setCaptionEnabled] = useState(true);
  const [captionPreset, setCaptionPreset] = useState("TikTok Classic (Yellow Highlight)");
  const [captionY, setCaptionY] = useState(0.78);
  const [captionScale, setCaptionScale] = useState(1.0);

  const [sourcePreviewLoaded, setSourcePreviewLoaded] = useState(false);
  const [loadingSourceFrame, setLoadingSourceFrame] = useState(false);
  const [frameSrc, setFrameSrc] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [cancellingEdit, setCancellingEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!clip || !open) return;
    setActiveTab("overlays");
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

    setHookEnabled(clip.hook_enabled ?? true);
    setHookText(clip.hook_text ?? clip.clip_title ?? "");
    setHookStyle(clip.hook_style || "pill");
    setHookY(Number((clip.hook_y ?? 0.14).toFixed(2)));
    setHookScale(Number((clip.hook_scale ?? 1.0).toFixed(2)));
    setCaptionEnabled(clip.caption_enabled ?? true);
    setCaptionPreset(
      clip.caption_preset || captionPresets[0]?.name || "TikTok Classic (Yellow Highlight)"
    );
    setCaptionY(Number((clip.caption_position_y ?? 0.78).toFixed(2)));
    setCaptionScale(Number((clip.caption_scale ?? 1.0).toFixed(2)));

    setSourcePreviewLoaded(Boolean(clip.has_raw_workspace));
    setCancellingEdit(false);
    setError(null);
    setFrameSrc(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?v=${Date.now()}`
    );
  }, [clip, open, captionPresets]);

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
    Math.abs(gameZoom - (clip.game_zoom ?? 1.1)) > 0.005 ||
    hookEnabled !== (clip.hook_enabled ?? true) ||
    hookText.trim() !== (clip.hook_text ?? clip.clip_title ?? "").trim() ||
    hookStyle !== (clip.hook_style || "pill") ||
    Math.abs(hookY - (clip.hook_y ?? 0.14)) > 0.005 ||
    Math.abs(hookScale - (clip.hook_scale ?? 1.0)) > 0.005 ||
    captionEnabled !== (clip.caption_enabled ?? true) ||
    captionPreset !== (clip.caption_preset || captionPresets[0]?.name || "") ||
    Math.abs(captionY - (clip.caption_position_y ?? 0.78)) > 0.005 ||
    Math.abs(captionScale - (clip.caption_scale ?? 1.0)) > 0.005;

  const needsCompose = timingChanged || visualChanged;
  const instantSaveReady = !timingChanged && visualChanged && clip.has_raw_workspace;
  const isWideMode = layoutMode === "wide" || (layoutMode === "fill" && cropZoom < 0.995);

  const activeCaptionStyle = resolveCaptionPreset(captionPresets, captionPreset);
  const hookVisual = getHookBannerStyle(hookStyle, hookScale, 12);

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

  function handleResetOverlays() {
    setHookEnabled(true);
    setHookStyle("pill");
    setHookY(0.14);
    setHookScale(1.0);
    setCaptionEnabled(true);
    setCaptionY(0.78);
    setCaptionScale(1.0);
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
        hook_enabled: hookEnabled,
        hook_text: hookText.trim(),
        hook_style: hookStyle,
        hook_y: hookY,
        hook_scale: hookScale,
        caption_enabled: captionEnabled,
        caption_preset: captionPreset,
        caption_position_y: captionY,
        caption_scale: captionScale,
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

  const sampleWords = ["THIS", "HOOK", "WORKS"];
  const captionPreviewPx = Math.round(13.5 * captionScale * 10) / 10;

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-w-4xl max-h-[92vh] overflow-y-auto p-6">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold tracking-[-0.02em] flex items-center gap-2">
            Edit Clip #{String(clip.index).padStart(2, "0")}
            {clip.has_raw_workspace && (
              <Badge variant="secondary" className="text-[10.5px] font-medium">
                <Zap className="h-3 w-3" />
                Instant Zero-Render Studio
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription>
            Edit top hook banner, caption style &amp; position, framing, or split-screen layers—saves instantly with zero re-render.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-[248px_1fr] gap-6 mt-2">
          {/* LEFT: Live 9:16 / Split / Uncropped Preview Canvas with Live Hook & Captions */}
          <div className="flex flex-col gap-2.5 items-center">
            <div
              className={`relative w-full max-w-[248px] rounded-[22px] overflow-hidden bg-[#181715] border border-border shadow-[0_8px_24px_rgba(0,0,0,0.22)] ${
                layoutMode === "uncropped" ? "aspect-video my-auto" : "aspect-[9/16]"
              }`}
            >
              {frameSrc && layoutMode === "split" ? (
                <div className="h-full w-full flex flex-col">
                  {/* Top Streamer Facecam Pane */}
                  <div
                    style={{ height: `${Math.round(splitRatio * 100)}%` }}
                    className="relative w-full overflow-hidden border-b border-white/25"
                  >
                    <img
                      src={frameSrc}
                      alt="Facecam layer"
                      style={{
                        objectPosition: `${facePosX} ${facePosY}`,
                        transform: `scale(${Math.min(3.5, Math.max(1.1, faceZoom))})`,
                        transformOrigin: `${facePosX} ${facePosY}`,
                      }}
                      className="h-full w-full object-cover transition-transform duration-100"
                    />
                  </div>
                  {/* Bottom Gameplay Pane */}
                  <div
                    style={{ height: `${Math.round((1 - splitRatio) * 100)}%` }}
                    className="relative w-full overflow-hidden"
                  >
                    <img
                      src={frameSrc}
                      alt="Gameplay layer"
                      style={{
                        objectPosition: `${gamePosX} ${gamePosY}`,
                        transform: `scale(${Math.max(1.0, gameZoom)})`,
                        transformOrigin: `${gamePosX} ${gamePosY}`,
                      }}
                      className="h-full w-full object-cover transition-transform duration-100"
                    />
                  </div>
                </div>
              ) : frameSrc && layoutMode === "uncropped" ? (
                <img src={frameSrc} alt="Uncropped draft" className="h-full w-full object-contain" />
              ) : frameSrc && isWideMode ? (
                <>
                  <img
                    src={frameSrc}
                    alt="Blurred backdrop"
                    className="absolute inset-0 h-full w-full object-cover scale-125 blur-xl opacity-75"
                  />
                  <div className="relative z-10 h-full w-full flex items-center justify-center">
                    <img
                      src={frameSrc}
                      alt="Wide foreground preview"
                      style={{
                        height: `${Math.round(Math.min(0.95, Math.max(0.55, cropZoom)) * 88)}%`,
                        objectPosition: `${objPosX} 50%`,
                        transform: `translateY(${Math.round(cropY * 18)}%)`,
                      }}
                      className="w-full object-cover shadow-[0_6px_20px_rgba(0,0,0,0.45)] transition-all duration-100"
                    />
                  </div>
                </>
              ) : frameSrc ? (
                <img
                  src={frameSrc}
                  alt="9:16 crop preview"
                  style={{
                    objectPosition: `${objPosX} ${objPosY}`,
                    transform: `scale(${Math.max(1, cropZoom)})`,
                    transformOrigin: `${objPosX} ${objPosY}`,
                  }}
                  className="h-full w-full object-cover transition-transform duration-100"
                />
              ) : (
                <div className="h-full w-full flex items-center justify-center text-white/40 text-xs">
                  Loading frame...
                </div>
              )}

              {/* LIVE TOP HOOK BANNER PREVIEW */}
              {layoutMode !== "uncropped" && hookEnabled && hookText.trim() && (
                <div
                  style={{ top: `${Math.round(hookY * 100)}%` }}
                  className="pointer-events-none absolute inset-x-3 -translate-y-1/2 z-20 flex justify-center transition-all duration-75"
                >
                  <div className={`max-w-[94%] ${hookVisual.className}`} style={hookVisual.inlineStyle}>
                    {hookText.trim()}
                  </div>
                </div>
              )}

              {/* LIVE WORD CAPTION STYLE & POSITION PREVIEW */}
              {layoutMode !== "uncropped" && captionEnabled && (
                <div
                  style={{ top: `${Math.round(captionY * 100)}%` }}
                  className="pointer-events-none absolute inset-x-3 -translate-y-1/2 z-20 flex justify-center transition-all duration-75"
                >
                  <div
                    className="flex flex-wrap items-center justify-center gap-1 font-black tracking-tight text-center leading-tight px-1"
                    style={{
                      fontSize: `${captionPreviewPx}px`,
                      textShadow:
                        "0 2px 5px rgba(0,0,0,0.9), -1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000",
                    }}
                  >
                    {sampleWords.map((w, idx) => {
                      const label = activeCaptionStyle.uppercase ? w : w.charAt(0) + w.slice(1).toLowerCase();
                      const isActive = activeCaptionStyle.active_word_highlight && idx === 1;
                      return (
                        <span
                          key={w}
                          style={{
                            color: isActive
                              ? activeCaptionStyle.highlight_color_hex
                              : activeCaptionStyle.primary_color_hex,
                            transform: isActive ? "scale(1.08)" : undefined,
                          }}
                        >
                          {label}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Subtle bottom corner tag */}
              <div className="pointer-events-none absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between z-20">
                <span className="rounded-full bg-black/55 backdrop-blur-md px-2 py-0.5 text-[10px] font-medium text-white/90 tabular-nums">
                  {layoutMode === "split"
                    ? `Split ${Math.round(splitRatio * 100)}/${Math.round((1 - splitRatio) * 100)}`
                    : layoutMode === "uncropped"
                      ? "16:9 Draft"
                      : isWideMode
                        ? `Wide ${Math.round(cropZoom * 100)}%`
                        : `${cropZoom.toFixed(2)}x Fill`}
                </span>
                <span className="rounded-full bg-black/55 backdrop-blur-md px-2 py-0.5 text-[10px] font-medium text-white/90 tabular-nums">
                  {Math.round(durationLen)}s
                </span>
              </div>
            </div>

            {!sourcePreviewLoaded && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full max-w-[248px] h-8 text-[11px] rounded-xl"
                onClick={handleLoadFullSourceFrame}
                disabled={loadingSourceFrame || saving}
              >
                {loadingSourceFrame ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <ImageIcon className="h-3 w-3" />
                )}
                Load 16:9 Source Frame
              </Button>
            )}
          </div>

          {/* RIGHT: Clean 3-Tab Studio Controls */}
          <div className="flex flex-col gap-4">
            {/* Tab Switcher */}
            <div className="surface-tray rounded-xl p-1 grid grid-cols-3 gap-1">
              {(
                [
                  { id: "overlays", label: "Hook & Captions", icon: Type },
                  { id: "framing", label: "Framing & Split", icon: Crop },
                  { id: "details", label: "Details & Trim", icon: Clock },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`rounded-lg py-1.5 px-2 text-xs font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      active
                        ? "bg-primary text-primary-foreground shadow-[0_1px_3px_rgba(0,0,0,0.2)]"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* TAB 1: HOOK BANNER & OVERALL CAPTION STUDIO */}
            {activeTab === "overlays" && (
              <div className="space-y-4">
                {/* Top Hook Banner Section */}
                <div className="surface-tray rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">Top Hook Banner</span>
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 font-semibold">
                        PRO
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleResetOverlays}
                        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer mr-1"
                        disabled={saving}
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reset
                      </button>
                      <Switch
                        checked={hookEnabled}
                        onCheckedChange={setHookEnabled}
                        disabled={saving || layoutMode === "uncropped"}
                        aria-label="Toggle top hook banner"
                      />
                    </div>
                  </div>

                  {hookEnabled && (
                    <div className="space-y-3">
                      <div className="space-y-1">
                        <Label htmlFor="edit-hook-text" className="text-[11px]">
                          Hook Text (AI-generated · edit freely)
                        </Label>
                        <Input
                          id="edit-hook-text"
                          value={hookText}
                          onChange={(e) => setHookText(e.target.value)}
                          maxLength={120}
                          placeholder="e.g. Why doomscrolling is an addiction"
                          className="h-9 text-xs"
                          disabled={saving}
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label className="text-[11px]">Banner Style</Label>
                        <div className="grid grid-cols-4 gap-1.5">
                          {HOOK_STYLE_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setHookStyle(opt.id)}
                              disabled={saving}
                              className={`rounded-xl py-1.5 px-2 text-[11px] font-medium transition-all cursor-pointer border ${
                                hookStyle === opt.id
                                  ? "bg-primary text-primary-foreground border-primary shadow-[0_1px_3px_rgba(0,0,0,0.2)]"
                                  : "bg-card/75 text-muted-foreground border-border hover:text-foreground"
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <Label>Hook Vertical Pos (Y)</Label>
                            <span className="tabular-nums text-muted-foreground">
                              {Math.round(hookY * 100)}%
                            </span>
                          </div>
                          <Slider
                            min={0.07}
                            max={0.42}
                            step={0.01}
                            value={[hookY]}
                            onValueChange={(v) => setHookY(v[0])}
                            disabled={saving}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <Label>Hook Size</Label>
                            <span className="tabular-nums text-muted-foreground">
                              {hookScale.toFixed(2)}x
                            </span>
                          </div>
                          <Slider
                            min={0.7}
                            max={1.45}
                            step={0.05}
                            value={[hookScale]}
                            onValueChange={(v) => setHookScale(v[0])}
                            disabled={saving}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Overall Word Captions Style & Reposition Section */}
                <div className="surface-tray rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        Word Captions Style &amp; Position
                      </span>
                    </div>
                    <Switch
                      checked={captionEnabled}
                      onCheckedChange={setCaptionEnabled}
                      disabled={saving || layoutMode === "uncropped"}
                      aria-label="Toggle word captions"
                    />
                  </div>

                  {captionEnabled && (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {captionPresets.map((p) => {
                          const selected = p.name === captionPreset;
                          return (
                            <button
                              key={p.name}
                              type="button"
                              onClick={() => setCaptionPreset(p.name)}
                              disabled={saving}
                              className={`rounded-xl p-2.5 text-left border transition-all cursor-pointer flex items-center justify-between gap-2 ${
                                selected
                                  ? "bg-primary text-primary-foreground border-primary shadow-[0_1px_3px_rgba(0,0,0,0.2)]"
                                  : "bg-card/80 text-foreground border-border hover:bg-card"
                              }`}
                            >
                              <div className="min-w-0">
                                <p className="text-[11.5px] font-semibold truncate">{p.name}</p>
                                <p
                                  className={`text-[10px] truncate mt-0.5 ${
                                    selected ? "text-primary-foreground/75" : "text-muted-foreground"
                                  }`}
                                >
                                  {p.uppercase ? "UPPERCASE" : "Mixed case"} ·{" "}
                                  {p.active_word_highlight ? "Active word pop" : "Clean static"}
                                </p>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <span
                                  className="h-3.5 w-3.5 rounded-full border border-black/25"
                                  style={{ backgroundColor: p.primary_color_hex }}
                                />
                                <span
                                  className="h-3.5 w-3.5 rounded-full border border-black/25"
                                  style={{ backgroundColor: p.highlight_color_hex }}
                                />
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <Label>Caption Vertical Pos (Y)</Label>
                            <span className="tabular-nums text-muted-foreground">
                              {Math.round(captionY * 100)}%
                            </span>
                          </div>
                          <Slider
                            min={0.18}
                            max={0.9}
                            step={0.01}
                            value={[captionY]}
                            onValueChange={(v) => setCaptionY(v[0])}
                            disabled={saving}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <Label>Caption Size</Label>
                            <span className="tabular-nums text-muted-foreground">
                              {captionScale.toFixed(2)}x
                            </span>
                          </div>
                          <Slider
                            min={0.7}
                            max={1.45}
                            step={0.05}
                            value={[captionScale]}
                            onValueChange={(v) => setCaptionScale(v[0])}
                            disabled={saving}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 2: VIDEO LAYOUT, CROP & SPLIT-SCREEN FRAMING */}
            {activeTab === "framing" && (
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
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                    disabled={saving}
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset
                  </button>
                </div>

                {/* 4-Way Layout Mode Segmented Selector */}
                <div className="surface-tray rounded-full p-1 grid grid-cols-4 gap-1">
                  {(
                    [
                      { id: "fill", label: "9:16 Fill" },
                      { id: "split", label: "Split Screen" },
                      { id: "wide", label: "Wide Blur" },
                      { id: "uncropped", label: "16:9 Draft" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setLayoutMode(item.id);
                        if (item.id === "wide" && cropZoom >= 0.99) setCropZoom(0.58);
                        if (item.id === "fill" && cropZoom < 1.0) setCropZoom(1.0);
                      }}
                      className={`rounded-full py-1.5 text-[11px] font-medium transition-all cursor-pointer ${
                        layoutMode === item.id
                          ? "bg-primary text-primary-foreground shadow-[0_1px_3px_rgba(0,0,0,0.2)]"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {/* Controls for SPLIT SCREEN */}
                {layoutMode === "split" && (
                  <div className="space-y-3.5 surface-tray rounded-2xl p-3.5">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <Label>Facecam Corner Preset</Label>
                        <span className="text-[11px] text-muted-foreground">Top Pane</span>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {(
                          [
                            ["top-left", "Top Left"],
                            ["top-right", "Top Right"],
                            ["bottom-left", "Bot Left"],
                            ["bottom-right", "Bot Right"],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => applyCornerPreset(key)}
                            disabled={saving}
                            className="micro-pill rounded-lg py-1 text-[10.5px] text-foreground/80 hover:text-foreground cursor-pointer"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <Label>Top Facecam Height</Label>
                        <span className="tabular-nums text-muted-foreground">
                          {Math.round(splitRatio * 100)}% / {Math.round((1 - splitRatio) * 100)}%
                        </span>
                      </div>
                      <Slider
                        min={0.25}
                        max={0.54}
                        step={0.01}
                        value={[splitRatio]}
                        onValueChange={(v) => setSplitRatio(v[0])}
                        disabled={saving}
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px]">
                          <Label>Face Zoom</Label>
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
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px]">
                          <Label>Face X</Label>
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
                          <Label>Face Y</Label>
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

                    <div className="grid grid-cols-3 gap-3 pt-1 border-t border-border">
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px]">
                          <Label>Game Zoom</Label>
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
                          <Label>Game X</Label>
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
                          <Label>Game Y</Label>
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
                  <div className="space-y-3 surface-tray rounded-2xl p-4">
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
                          <span className="tabular-nums text-muted-foreground">
                            {Math.round(cropX * 100)}%
                          </span>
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
                          <span className="tabular-nums text-muted-foreground">
                            {Math.round(cropY * 100)}%
                          </span>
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
                  <p className="text-xs text-muted-foreground surface-tray rounded-2xl p-4">
                    Exports the clipped segment at its native 16:9 ratio instantly (no vertical crop or burned overlays).
                  </p>
                )}
              </div>
            )}

            {/* TAB 3: DETAILS & DURATION TRIM */}
            {activeTab === "details" && (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="edit-clip-title" className="text-xs font-medium">
                    Clip Title
                  </Label>
                  <Input
                    id="edit-clip-title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Enter a catchy short-form title..."
                    className="h-10 text-xs"
                    disabled={saving}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="edit-clip-reason" className="text-xs font-medium">
                    Description / Virality Hook
                  </Label>
                  <textarea
                    id="edit-clip-reason"
                    rows={3}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Why viewers will watch until the end..."
                    className="w-full rounded-xl border border-input bg-card/85 px-3 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 focus-visible:border-ring/50 resize-none transition-all disabled:opacity-50"
                    disabled={saving}
                  />
                </div>

                <Separator />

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
                        onChange={(e) =>
                          setEndSec(Math.max(startSec + 2, Number(e.target.value) || startSec + 2))
                        }
                        className="h-9 text-xs tabular-nums"
                        disabled={saving}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <div className="pt-2 mt-auto border-t border-border flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11.5px] text-muted-foreground">
                {instantSaveReady
                  ? "Instant save — zero re-render; live preview updates immediately."
                  : timingChanged
                    ? "Duration changed — will re-cut & re-render this clip."
                    : needsCompose
                      ? "Will apply changes & re-render this clip."
                      : "Saves immediately."}
              </span>

              <div className="flex items-center gap-2 ml-auto">
                {saving && !instantSaveReady ? (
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
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onOpenChange(false)}
                    disabled={saving}
                  >
                    Cancel
                  </Button>
                )}
                <Button type="submit" disabled={saving}>
                  {saving ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {instantSaveReady ? "Saving..." : needsCompose ? "Rendering..." : "Saving..."}
                    </>
                  ) : instantSaveReady ? (
                    <>
                      <Zap className="h-3.5 w-3.5" />
                      Save Instantly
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
