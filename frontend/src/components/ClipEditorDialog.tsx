import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  Clock,
  Crop,
  Download,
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

export interface ThumbnailGeneratePayload {
  timestamp_seconds: number;
  text_enabled: boolean;
  text: string;
  style: HookStyle;
  text_y: number;
  text_scale: number;
  enhance_vibrancy: boolean;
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

export type EditorTab = "overlays" | "framing" | "thumbnail" | "details";

interface ClipEditorDialogProps {
  clip: RenderedClip | null;
  videoDuration: number;
  captionPresets: CaptionPresetInfo[];
  initialTab?: EditorTab;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (clip: RenderedClip, payload: ClipEditPayload) => Promise<void>;
  onGenerateThumbnail: (clip: RenderedClip, payload: ThumbnailGeneratePayload) => Promise<RenderedClip>;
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
  captionPresets,
  initialTab = "overlays",
  open,
  onOpenChange,
  onSave,
  onGenerateThumbnail,
}: ClipEditorDialogProps) {
  const [activeTab, setActiveTab] = useState<EditorTab>(initialTab);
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

  // Thumbnail Studio state (Frame picker + styled 1080x1920 cover creator)
  const [thumbTime, setThumbTime] = useState(1.2);
  const [thumbFrameSrc, setThumbFrameSrc] = useState<string>("");
  const [thumbTextEnabled, setThumbTextEnabled] = useState(true);
  const [thumbText, setThumbText] = useState("");
  const [thumbStyle, setThumbStyle] = useState<HookStyle>("pill");
  const [thumbY, setThumbY] = useState(0.2);
  const [thumbScale, setThumbScale] = useState(1.15);
  const [thumbVibrancy, setThumbVibrancy] = useState(true);
  const [generatingThumb, setGeneratingThumb] = useState(false);
  const [thumbSavedFlash, setThumbSavedFlash] = useState(false);

  const [sourcePreviewLoaded, setSourcePreviewLoaded] = useState(false);
  const [loadingSourceFrame, setLoadingSourceFrame] = useState(false);
  const [frameSrc, setFrameSrc] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [cancellingEdit, setCancellingEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!clip || !open) return;
    setActiveTab(initialTab);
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

    const initThumbT = Number((clip.thumbnail_time ?? Math.min(1.2, Math.max(0.2, (clip.end_seconds - clip.start_seconds) * 0.2))).toFixed(1));
    setThumbTime(initThumbT);
    setThumbTextEnabled(clip.thumbnail_text_enabled ?? true);
    setThumbText(clip.thumbnail_text ?? clip.hook_text ?? clip.clip_title ?? "");
    setThumbStyle(clip.thumbnail_style || clip.hook_style || "pill");
    setThumbY(Number((clip.thumbnail_y ?? 0.2).toFixed(2)));
    setThumbScale(Number((clip.thumbnail_scale ?? 1.15).toFixed(2)));
    setThumbVibrancy(clip.thumbnail_vibrancy ?? true);
    setThumbSavedFlash(false);

    setSourcePreviewLoaded(Boolean(clip.has_raw_workspace));
    setCancellingEdit(false);
    setError(null);
    const defaultFrameUrl = `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?t=${initThumbT}&v=${Date.now()}`;
    setFrameSrc(defaultFrameUrl);
    setThumbFrameSrc(defaultFrameUrl);
  }, [clip, open, initialTab, captionPresets]);

  // Debounced frame fetch when scrubbing Thumbnail timestamp
  useEffect(() => {
    if (!clip || !open || activeTab !== "thumbnail") return;
    const handle = window.setTimeout(() => {
      const tVal = Math.max(0, Number(thumbTime.toFixed(1)));
      setThumbFrameSrc(
        `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?t=${tVal}`
      );
    }, 140);
    return () => window.clearTimeout(handle);
  }, [clip, open, activeTab, thumbTime]);

  const clipDurForThumb = clip ? Math.max(1, clip.end_seconds - clip.start_seconds) : 30;
  const filmstripTimes = useMemo(() => {
    const dur = Math.max(1, clipDurForThumb);
    return [0.06, 0.22, 0.4, 0.58, 0.76, 0.92].map((frac) =>
      Number(Math.max(0, Math.min(dur - 0.1, dur * frac)).toFixed(1))
    );
  }, [clipDurForThumb]);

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
  const thumbVisual = getHookBannerStyle(thumbStyle, thumbScale, 13);
  const activePreviewImg = activeTab === "thumbnail" ? thumbFrameSrc || frameSrc : frameSrc;
  const previewFilterStyle =
    activeTab === "thumbnail" && thumbVibrancy
      ? { filter: "contrast(1.08) saturate(1.18) brightness(1.02)" }
      : undefined;

  async function handleGenerateThumb(alsoDownload = false) {
    if (!clip) return;
    setGeneratingThumb(true);
    setError(null);
    try {
      const updated = await onGenerateThumbnail(clip, {
        timestamp_seconds: thumbTime,
        text_enabled: thumbTextEnabled,
        text: thumbText.trim(),
        style: thumbStyle,
        text_y: thumbY,
        text_scale: thumbScale,
        enhance_vibrancy: thumbVibrancy,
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
      setThumbSavedFlash(true);
      setTimeout(() => setThumbSavedFlash(false), 2400);

      if (alsoDownload && updated.thumbnail_filename) {
        const nativeSaveThumb = window.pywebview?.api?.save_thumbnail;
        if (nativeSaveThumb) {
          await nativeSaveThumb(updated.video_slug, updated.thumbnail_filename);
        } else if (updated.thumbnail_download_url) {
          const link = document.createElement("a");
          link.href = updated.thumbnail_download_url;
          link.download = updated.thumbnail_filename;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to generate thumbnail.");
    } finally {
      setGeneratingThumb(false);
    }
  }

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
              {activePreviewImg && layoutMode === "split" ? (
                <div className="h-full w-full flex flex-col" style={previewFilterStyle}>
                  {/* Top Streamer Facecam Pane */}
                  <div
                    style={{ height: `${Math.round(splitRatio * 100)}%` }}
                    className="relative w-full overflow-hidden border-b border-white/25"
                  >
                    <img
                      src={activePreviewImg}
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
                      src={activePreviewImg}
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
              ) : activePreviewImg && layoutMode === "uncropped" ? (
                <img
                  src={activePreviewImg}
                  alt="Uncropped draft"
                  style={previewFilterStyle}
                  className="h-full w-full object-contain"
                />
              ) : activePreviewImg && isWideMode ? (
                <div className="relative h-full w-full" style={previewFilterStyle}>
                  <img
                    src={activePreviewImg}
                    alt="Blurred backdrop"
                    className="absolute inset-0 h-full w-full object-cover scale-125 blur-xl opacity-75"
                  />
                  <div className="relative z-10 h-full w-full flex items-center justify-center">
                    <img
                      src={activePreviewImg}
                      alt="Wide foreground preview"
                      style={{
                        height: `${Math.round(Math.min(0.95, Math.max(0.55, cropZoom)) * 88)}%`,
                        objectPosition: `${objPosX} 50%`,
                        transform: `translateY(${Math.round(cropY * 18)}%)`,
                      }}
                      className="w-full object-cover shadow-[0_6px_20px_rgba(0,0,0,0.45)] transition-all duration-100"
                    />
                  </div>
                </div>
              ) : activePreviewImg ? (
                <img
                  src={activePreviewImg}
                  alt="9:16 crop preview"
                  style={{
                    ...previewFilterStyle,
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

              {/* LIVE THUMBNAIL COVER HEADLINE (when Thumbnail tab is active) */}
              {activeTab === "thumbnail" ? (
                thumbTextEnabled &&
                thumbText.trim() && (
                  <div
                    style={{ top: `${Math.round(thumbY * 100)}%` }}
                    className="pointer-events-none absolute inset-x-3 -translate-y-1/2 z-20 flex justify-center transition-all duration-75"
                  >
                    <div
                      className={`max-w-[94%] ${thumbVisual.className}`}
                      style={thumbVisual.inlineStyle}
                    >
                      {thumbText.trim()}
                    </div>
                  </div>
                )
              ) : (
                <>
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
                          const label = activeCaptionStyle.uppercase
                            ? w
                            : w.charAt(0) + w.slice(1).toLowerCase();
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
                </>
              )}

              {/* Subtle bottom corner tag */}
              <div className="pointer-events-none absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between z-20">
                <span className="rounded-full bg-black/55 backdrop-blur-md px-2 py-0.5 text-[10px] font-medium text-white/90 tabular-nums">
                  {activeTab === "thumbnail"
                    ? `Cover · ${thumbTime.toFixed(1)}s`
                    : layoutMode === "split"
                      ? `Split ${Math.round(splitRatio * 100)}/${Math.round((1 - splitRatio) * 100)}`
                      : layoutMode === "uncropped"
                        ? "16:9 Draft"
                        : isWideMode
                          ? `Wide ${Math.round(cropZoom * 100)}%`
                          : `${cropZoom.toFixed(2)}x Fill`}
                </span>
                <span className="rounded-full bg-black/55 backdrop-blur-md px-2 py-0.5 text-[10px] font-medium text-white/90 tabular-nums">
                  {activeTab === "thumbnail" ? "1080×1920" : `${Math.round(durationLen)}s`}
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
            {/* 4-Tab Switcher */}
            <div className="surface-tray rounded-xl p-1 grid grid-cols-4 gap-1">
              {(
                [
                  { id: "overlays", label: "Hook & Captions", icon: Type },
                  { id: "framing", label: "Framing", icon: Crop },
                  { id: "thumbnail", label: "Thumbnail", icon: ImageIcon },
                  { id: "details", label: "Details", icon: Clock },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`rounded-lg py-1.5 px-1.5 text-[11.5px] font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      active
                        ? "bg-primary text-primary-foreground shadow-[0_1px_3px_rgba(0,0,0,0.2)]"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{tab.label}</span>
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

            {/* TAB 3: THUMBNAIL STUDIO (Frame Picker + Styled 1080x1920 Cover Creator) */}
            {activeTab === "thumbnail" && (
              <div className="space-y-3.5">
                {/* 6-Frame Auto-Sampled Filmstrip + Fine Scrubber */}
                <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">Pick Video Frame</span>
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 font-semibold">
                        PRO
                      </Badge>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                      t = {thumbTime.toFixed(1)}s / {clipDurForThumb.toFixed(1)}s
                    </span>
                  </div>

                  {/* 6 clickable filmstrip moments */}
                  <div className="grid grid-cols-6 gap-1.5">
                    {filmstripTimes.map((tVal) => {
                      const selected = Math.abs(thumbTime - tVal) < 0.25;
                      const url = `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?t=${tVal}&thumb_w=180`;
                      return (
                        <button
                          key={tVal}
                          type="button"
                          onClick={() => setThumbTime(tVal)}
                          disabled={generatingThumb || saving}
                          className={`group relative aspect-[9/13] rounded-xl overflow-hidden bg-[#181715] border-2 transition-all cursor-pointer ${
                            selected
                              ? "border-primary ring-2 ring-primary/25 scale-[1.02]"
                              : "border-border hover:border-foreground/45"
                          }`}
                          title={`Jump to ${tVal.toFixed(1)}s`}
                        >
                          <img
                            src={url}
                            alt={`Frame at ${tVal}s`}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                          <span className="absolute bottom-0.5 inset-x-0.5 text-center rounded bg-black/65 text-[9px] font-mono text-white/90 tabular-nums py-0.5">
                            {tVal.toFixed(1)}s
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Fine Scrubber */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <Label>Fine Frame Scrubber</Label>
                      <span className="tabular-nums text-muted-foreground">{thumbTime.toFixed(1)}s</span>
                    </div>
                    <Slider
                      min={0}
                      max={Math.max(0.5, Number((clipDurForThumb - 0.1).toFixed(1)))}
                      step={0.2}
                      value={[Math.min(thumbTime, Math.max(0.5, clipDurForThumb - 0.1))]}
                      onValueChange={(v) => setThumbTime(v[0])}
                      disabled={generatingThumb || saving}
                    />
                  </div>
                </div>

                {/* Cover Headline Overlay + Color Pop */}
                <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">Cover Headline Overlay</span>
                    <Switch
                      checked={thumbTextEnabled}
                      onCheckedChange={setThumbTextEnabled}
                      disabled={generatingThumb || saving}
                      aria-label="Toggle thumbnail headline"
                    />
                  </div>

                  {thumbTextEnabled && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2">
                        <Input
                          value={thumbText}
                          onChange={(e) => setThumbText(e.target.value)}
                          maxLength={120}
                          placeholder="e.g. Why doomscrolling is an addiction"
                          className="h-9 text-xs flex-1"
                          disabled={generatingThumb || saving}
                        />
                        {hookText.trim() && thumbText.trim() !== hookText.trim() && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-9 px-2.5 text-[11px] rounded-xl shrink-0"
                            onClick={() => setThumbText(hookText.trim())}
                          >
                            Use Hook
                          </Button>
                        )}
                      </div>

                      <div className="grid grid-cols-4 gap-1.5">
                        {HOOK_STYLE_OPTIONS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setThumbStyle(opt.id)}
                            disabled={generatingThumb || saving}
                            className={`rounded-xl py-1.5 px-2 text-[11px] font-medium transition-all cursor-pointer border ${
                              thumbStyle === opt.id
                                ? "bg-primary text-primary-foreground border-primary shadow-[0_1px_3px_rgba(0,0,0,0.2)]"
                                : "bg-card/75 text-muted-foreground border-border hover:text-foreground"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <Label>Text Position (Y)</Label>
                            <span className="tabular-nums text-muted-foreground">
                              {Math.round(thumbY * 100)}%
                            </span>
                          </div>
                          <Slider
                            min={0.08}
                            max={0.86}
                            step={0.01}
                            value={[thumbY]}
                            onValueChange={(v) => setThumbY(v[0])}
                            disabled={generatingThumb || saving}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <Label>Text Size</Label>
                            <span className="tabular-nums text-muted-foreground">
                              {thumbScale.toFixed(2)}x
                            </span>
                          </div>
                          <Slider
                            min={0.7}
                            max={1.55}
                            step={0.05}
                            value={[thumbScale]}
                            onValueChange={(v) => setThumbScale(v[0])}
                            disabled={generatingThumb || saving}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="pt-2 border-t border-border flex items-center justify-between gap-2">
                    <div>
                      <p className="text-[11.5px] font-medium text-foreground">Thumbnail Color Pop</p>
                      <p className="text-[10.5px] text-muted-foreground">
                        Subtle contrast &amp; vibrancy boost for clickable Shorts/Reels covers.
                      </p>
                    </div>
                    <Switch
                      checked={thumbVibrancy}
                      onCheckedChange={setThumbVibrancy}
                      disabled={generatingThumb || saving}
                      aria-label="Toggle thumbnail vibrancy boost"
                    />
                  </div>
                </div>

                {/* Generate & Download Thumbnail Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">
                    {clip.thumbnail_filename
                      ? `Saved cover: ${clip.thumbnail_filename}`
                      : "Generates a 1080×1920 JPEG in ~0.3s (zero video re-render)."}
                  </span>
                  <div className="flex items-center gap-2 ml-auto">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 px-3 text-xs rounded-xl"
                      onClick={() => handleGenerateThumb(false)}
                      disabled={generatingThumb || saving}
                    >
                      {generatingThumb ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : thumbSavedFlash ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {thumbSavedFlash ? "Cover Saved" : "Save Cover"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="h-9 px-3.5 text-xs rounded-xl"
                      onClick={() => handleGenerateThumb(true)}
                      disabled={generatingThumb || saving}
                    >
                      {generatingThumb ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      Download JPG
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: DETAILS & DURATION TRIM */}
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
