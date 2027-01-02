import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Captions,
  Check,
  Clock,
  Copy,
  Crop,
  Crosshair,
  Diamond,
  Download,
  Film,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  Loader2,
  Music,
  Palette,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  ScanFace,
  Scissors,
  Shapes,
  SkipBack,
  Sparkles,
  Square,
  Trash2,
  Type,
  Undo2,
  Upload,
  Volume2,
  VolumeX,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { AudioWaveformCanvas } from "@/components/AudioWaveformCanvas";
import { FACE_CORNER_COORDS, type FaceCornerPreset } from "@/components/Sidebar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  detectBeatPoints,
  loadAudioWaveform,
  type AudioWaveformData,
} from "@/lib/audioWaveform";
import {
  applyCaptionTextCase,
  buildAutoCaptionItemsFromWords,
  buildCaptionItemsFromSegmentWords,
  buildCaptionTextShadowCss,
  captionFontFamilyCss,
  computeTimelineSpans,
  findActiveCaptionItem,
  findActiveHookItems,
  findActiveShapes,
  getHookBannerStyle,
  getTimelineBeatPoints,
  getWidePreviewStyle,
  hexToRgbaCss,
  HOOK_STYLE_OPTIONS,
  interpolateOverlayAtTime,
  interpolateShapeAtTime,
  realignCaptionsForSegmentChange,
  remapCaptionItemWords,
  resolveCaptionPreset,
  resolveEffectiveCaptionStyle,
  upsertOverlayKeyframe,
  upsertShapeKeyframe,
  type ComputedTimelineSpan,
} from "@/lib/overlays";
import type {
  AudioTrackItem,
  BgMode,
  CaptionPresetInfo,
  CaptionStyleOverride,
  CaptionTrackItem,
  ClipJobGroup,
  HookStyle,
  HookTrackItem,
  LayoutMode,
  OverlayKeyframe,
  RenderedClip,
  ShapeKeyframe,
  ShapeKind,
  ShapeTrackItem,
  TextCase,
  TimelineSegment,
  TrackAnchorOffset,
  TrackMode,
  TransitionType,
  WordCue,
} from "@/types";

const SHAPE_COLOR_SWATCHES = [
  "#181715",
  "#FFFFFF",
  "#EF4444",
  "#F59E0B",
  "#22C55E",
  "#3B82F6",
  "#8B5CF6",
  "#EC4899",
];

const BG_COLOR_SWATCHES = [
  "#000000",
  "#181715",
  "#FFFFFF",
  "#F5F2E9",
  "#0F172A",
  "#1E1B4B",
  "#14532D",
  "#7F1D1D",
];

const CAPTION_COLOR_SWATCHES = [
  "#FFFFFF",
  "#FFFF00",
  "#00F0FF",
  "#39FF14",
  "#FBBF24",
  "#FF2E93",
  "#EF4444",
  "#181715",
];

const CAPTION_FONT_OPTIONS = [
  "Arial Black",
  "Impact",
  "Montserrat ExtraBold",
  "Arial",
  "Georgia",
  "Trebuchet MS",
  "Consolas",
];

const TRANSITION_OPTIONS: { id: TransitionType; label: string; desc: string }[] = [
  { id: "none", label: "Cut (None)", desc: "Instant clean jump cut" },
  { id: "fade", label: "Cross Dissolve", desc: "Smooth opacity blend" },
  { id: "fadeblack", label: "Fade Black", desc: "Dip to black between cuts" },
  { id: "fadewhite", label: "Flash White", desc: "High-energy white flash" },
  { id: "slideleft", label: "Slide Left", desc: "Next clip slides in left" },
  { id: "slideright", label: "Slide Right", desc: "Next clip slides in right" },
  { id: "wipeleft", label: "Wipe Left", desc: "Crisp horizontal wipe" },
  { id: "smoothleft", label: "Smooth Push", desc: "Soft motion push left" },
];

export interface ClipEditPayload {
  clip_title: string;
  reason: string;
  start_seconds: number;
  end_seconds: number;
  layout_mode: LayoutMode;
  crop_zoom: number;
  crop_x: number;
  crop_y: number;
  bg_mode?: BgMode;
  bg_color?: string;
  bg_blur?: number;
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
  caption_style?: CaptionStyleOverride | null;
  clear_caption_style?: boolean;
  timeline_segments: {
    id: string;
    kind: "main" | "attachment" | "library_clip" | "source_range";
    label: string;
    source_filename?: string | null;
    source_video_slug?: string | null;
    source_clip_index?: number | null;
    duration: number;
    trim_start: number;
    trim_end: number;
    fit_mode: "cover" | "contain";
    muted: boolean;
    volume: number;
    crop_zoom: number;
    crop_x: number;
    crop_y: number;
    gap_before: number;
    transition_type: TransitionType;
    transition_duration: number;
  }[];
  hook_items?: HookTrackItem[];
  caption_items?: CaptionTrackItem[];
  audio_items?: AudioTrackItem[];
  shape_items?: ShapeTrackItem[];
  clear_caption_items?: boolean;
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
  bg_mode?: BgMode;
  bg_color?: string;
  bg_blur?: number;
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
  allJobs: ClipJobGroup[];
  initialTab?: EditorTab;
  open: boolean;
  embedded?: boolean;
  exitLabel?: string;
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

function formatTimecode(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const tenths = Math.floor((clamped % 1) * 10);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

function serializeHookItemsForCompare(items: HookTrackItem[]) {
  return items.map((h) => ({
    id: h.id,
    text: h.text.trim(),
    start_seconds: Number(h.start_seconds.toFixed(2)),
    end_seconds: Number(h.end_seconds.toFixed(2)),
    style: h.style,
    x: Number((h.x ?? 0.5).toFixed(3)),
    y: Number(h.y.toFixed(3)),
    scale: Number(h.scale.toFixed(3)),
    keyframes: [...(h.keyframes || [])]
      .sort((a, b) => a.t - b.t)
      .map((k) => ({
        t: Number(k.t.toFixed(3)),
        x: Number(k.x.toFixed(4)),
        y: Number(k.y.toFixed(4)),
        scale: Number(k.scale.toFixed(3)),
      })),
  }));
}

function serializeCaptionItemsForCompare(items: CaptionTrackItem[]) {
  return items.map((c) => ({
    id: c.id,
    text: c.text.trim(),
    start_seconds: Number(c.start_seconds.toFixed(2)),
    end_seconds: Number(c.end_seconds.toFixed(2)),
    words: c.words?.map((w) => ({
      word: w.word,
      start: Number(w.start.toFixed(3)),
      end: Number(w.end.toFixed(3)),
    })),
    x: c.x != null ? Number(c.x.toFixed(3)) : null,
    y: c.y != null ? Number(c.y.toFixed(3)) : null,
    scale: c.scale != null ? Number(c.scale.toFixed(3)) : null,
    segment_id: c.segment_id ?? null,
    keyframes: [...(c.keyframes || [])]
      .sort((a, b) => a.t - b.t)
      .map((k) => ({
        t: Number(k.t.toFixed(3)),
        x: Number(k.x.toFixed(4)),
        y: Number(k.y.toFixed(4)),
        scale: Number(k.scale.toFixed(3)),
      })),
  }));
}

interface StudioHistorySnapshot {
  title: string;
  reason: string;
  startSec: number;
  endSec: number;
  layoutMode: LayoutMode;
  cropZoom: number;
  cropX: number;
  cropY: number;
  bgMode: BgMode;
  bgColor: string;
  bgBlur: number;
  splitRatio: number;
  faceX: number;
  faceY: number;
  faceZoom: number;
  gameX: number;
  gameY: number;
  gameZoom: number;
  hookEnabled: boolean;
  hookText: string;
  hookStyle: HookStyle;
  hookY: number;
  hookScale: number;
  captionEnabled: boolean;
  captionPreset: string;
  captionY: number;
  captionScale: number;
  captionStyleOverride: CaptionStyleOverride;
  segments: TimelineSegment[];
  hookItems: HookTrackItem[];
  captionItems: CaptionTrackItem[];
  captionsCustomized: boolean;
  audioItems: AudioTrackItem[];
  shapeItems: ShapeTrackItem[];
}

function cloneStudioSnapshot(s: StudioHistorySnapshot): StudioHistorySnapshot {
  return JSON.parse(JSON.stringify(s)) as StudioHistorySnapshot;
}

function serializeAudioItemsForCompare(items: AudioTrackItem[]) {
  return items.map((a) => ({
    id: a.id,
    label: a.label.trim() || "Music",
    source_filename: a.source_filename,
    duration: Number(a.duration.toFixed(2)),
    start_seconds: Number(a.start_seconds.toFixed(2)),
    end_seconds: Number(a.end_seconds.toFixed(2)),
    trim_start: Number(a.trim_start.toFixed(2)),
    volume: Number(a.volume.toFixed(2)),
    fade_in: Number(a.fade_in.toFixed(2)),
    fade_out: Number(a.fade_out.toFixed(2)),
    muted: Boolean(a.muted),
    beats: [...(a.beats || [])]
      .filter((b) => Number.isFinite(b) && b >= 0)
      .sort((x, y) => x - y)
      .map((b) => Number(b.toFixed(3))),
  }));
}

function serializeShapeItemsForCompare(items: ShapeTrackItem[]) {
  return items.map((s) => ({
    id: s.id,
    label: s.label.trim() || "Shape",
    shape: s.shape,
    start_seconds: Number(s.start_seconds.toFixed(2)),
    end_seconds: Number(s.end_seconds.toFixed(2)),
    x: Number(s.x.toFixed(4)),
    y: Number(s.y.toFixed(4)),
    width: Number(s.width.toFixed(4)),
    height: Number(s.height.toFixed(4)),
    color: s.color || "#181715",
    opacity: Number(s.opacity.toFixed(2)),
    border_color: s.border_color || "#FFFFFF",
    border_width: Number(s.border_width.toFixed(1)),
    corner_radius: Number(s.corner_radius.toFixed(2)),
    keyframes: [...(s.keyframes || [])]
      .sort((a, b) => a.t - b.t)
      .map((k) => ({
        t: Number(k.t.toFixed(3)),
        x: Number(k.x.toFixed(4)),
        y: Number(k.y.toFixed(4)),
        width: Number(k.width.toFixed(4)),
        height: Number(k.height.toFixed(4)),
      })),
  }));
}

function serializeSegmentsForCompare(segs: TimelineSegment[]) {
  return segs.map((s) => ({
    id: s.id,
    kind: s.kind,
    label: s.label,
    source_filename: s.source_filename ?? null,
    source_video_slug: s.source_video_slug ?? null,
    source_clip_index: s.source_clip_index ?? null,
    duration: Number(s.duration.toFixed(2)),
    trim_start: Number((s.trim_start ?? 0).toFixed(2)),
    trim_end: Number((s.trim_end ?? s.duration).toFixed(2)),
    fit_mode: s.fit_mode || "cover",
    muted: Boolean(s.muted),
    volume: Number(Math.max(0, Math.min(2, s.volume ?? 1.0)).toFixed(2)),
    crop_zoom: Number((s.crop_zoom ?? (s.fit_mode === "contain" ? 0.32 : 1.0)).toFixed(3)),
    crop_x: Number((s.crop_x ?? 0).toFixed(3)),
    crop_y: Number((s.crop_y ?? 0).toFixed(3)),
    gap_before: Number(Math.max(0, s.gap_before ?? 0).toFixed(2)),
    transition_type: (s.transition_type || "none") as TransitionType,
    transition_duration: Number((s.transition_duration ?? 0.4).toFixed(2)),
  }));
}

export function ClipEditorDialog({
  clip,
  videoDuration,
  captionPresets,
  allJobs,
  initialTab = "overlays",
  open,
  embedded = false,
  exitLabel = "Close",
  onOpenChange,
  onSave,
  onGenerateThumbnail,
}: ClipEditorDialogProps) {
  const [activeTab, setActiveTab] = useState<EditorTab>(initialTab);
  const [leftBinTab, setLeftBinTab] = useState<"source" | "insert" | "library">("source");

  // Full Original Source Video clipper state (Zero-Render Range Insert)
  const [sourceAvailable, setSourceAvailable] = useState(false);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [sourceDuration, setSourceDuration] = useState(0);
  const [sourceRangeIn, setSourceRangeIn] = useState(0);
  const [sourceRangeOut, setSourceRangeOut] = useState(10);
  const [sourceRangeLabel, setSourceRangeLabel] = useState("");
  const sourcePickerVideoRef = useRef<HTMLVideoElement | null>(null);

  const [title, setTitle] = useState("");
  const [reason, setReason] = useState("");
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(30);

  // Framing, Canvas Background & Split-screen
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("fill");
  const [cropZoom, setCropZoom] = useState(1.0);
  const [cropX, setCropX] = useState(0.0);
  const [cropY, setCropY] = useState(0.0);
  const [bgMode, setBgMode] = useState<BgMode>("blur");
  const [bgColor, setBgColor] = useState<string>("#000000");
  const [bgBlur, setBgBlur] = useState<number>(20);
  const [splitRatio, setSplitRatio] = useState(0.36);
  const [faceX, setFaceX] = useState(0.78);
  const [faceY, setFaceY] = useState(-0.75);
  const [faceZoom, setFaceZoom] = useState(2.4);
  const [gameX, setGameX] = useState(0.0);
  const [gameY, setGameY] = useState(0.0);
  const [gameZoom, setGameZoom] = useState(1.1);

  // Top Hook Banner & Live Word Captions
  const [hookEnabled, setHookEnabled] = useState(true);
  const [hookText, setHookText] = useState("");
  const [hookStyle, setHookStyle] = useState<HookStyle>("pill");
  const [hookY, setHookY] = useState(0.14);
  const [hookScale, setHookScale] = useState(1.0);
  const [captionEnabled, setCaptionEnabled] = useState(true);
  const [captionPreset, setCaptionPreset] = useState("TikTok Classic (Yellow Highlight)");
  const [captionY, setCaptionY] = useState(0.78);
  const [captionScale, setCaptionScale] = useState(1.0);
  const [captionStyleOverride, setCaptionStyleOverride] = useState<CaptionStyleOverride>({});
  const [initialCaptionStyleJson, setInitialCaptionStyleJson] = useState("{}");
  const [headTrackAnchor, setHeadTrackAnchor] = useState<TrackAnchorOffset>("above");
  const [trackingOverlayKey, setTrackingOverlayKey] = useState<string | null>(null);
  const [overlayTrackStatusMsg, setOverlayTrackStatusMsg] = useState<string | null>(null);

  // Full Studio Undo / Redo / Revert History Engine
  const historyStackRef = useRef<StudioHistorySnapshot[]>([]);
  const historyIndexRef = useRef<number>(-1);
  const historyLastJsonRef = useRef<string>("");
  const suppressHistoryRef = useRef<boolean>(false);
  const [historyMeta, setHistoryMeta] = useState<{
    canUndo: boolean;
    canRedo: boolean;
    canRevert: boolean;
  }>({ canUndo: false, canRedo: false, canRevert: false });

  // Thumbnail Studio
  const [thumbTime, setThumbTime] = useState(1.2);
  const [thumbFrameSrc, setThumbFrameSrc] = useState<string>("");
  const [thumbTextEnabled, setThumbTextEnabled] = useState(true);
  const [thumbText, setThumbText] = useState("");
  const [thumbStyle, setThumbStyle] = useState<HookStyle>("pill");
  const [thumbY, setThumbY] = useState(0.2);
  const [thumbScale, setThumbScale] = useState(1.15);
  const [thumbVibrancy, setThumbVibrancy] = useState(true);
  const [thumbZoom, setThumbZoom] = useState(1.0);
  const [thumbCropX, setThumbCropX] = useState(0.0);
  const [thumbCropY, setThumbCropY] = useState(0.0);
  const [generatingThumb, setGeneratingThumb] = useState(false);
  const [thumbSavedFlash, setThumbSavedFlash] = useState(false);

  // Resizable Studio Panels (Left Media Bin, Right Inspector, Bottom Timeline) persisted in localStorage
  const [leftPaneWidth, setLeftPaneWidth] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("clipdot_studio_layout_v1") || "{}");
      return Math.max(196, Math.min(520, Number(saved.left) || 272));
    } catch {
      return 272;
    }
  });
  const [rightPaneWidth, setRightPaneWidth] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("clipdot_studio_layout_v1") || "{}");
      return Math.max(240, Math.min(560, Number(saved.right) || 340));
    } catch {
      return 340;
    }
  });
  const [bottomPaneHeight, setBottomPaneHeight] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("clipdot_studio_layout_v1") || "{}");
      return Math.max(176, Math.min(540, Number(saved.bottom) || 276));
    } catch {
      return 276;
    }
  });
  const [musicTrackHeight, setMusicTrackHeight] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("clipdot_studio_layout_v1") || "{}");
      return Math.max(36, Math.min(144, Number(saved.musicH) || 56));
    } catch {
      return 56;
    }
  });
  const [resizingPanel, setResizingPanel] = useState<"left" | "right" | "bottom" | "music" | null>(null);
  const [waveformsByUrl, setWaveformsByUrl] = useState<Record<string, AudioWaveformData>>({});
  const [detectingBeatsId, setDetectingBeatsId] = useState<string | null>(null);

  // CapCut Multi-Segment Timeline State
  const [segments, setSegments] = useState<TimelineSegment[]>([]);
  const [initialSegJson, setInitialSegJson] = useState("[]");
  const [selectedSegId, setSelectedSegId] = useState<string>("main");
  const [selectedTransitionSegId, setSelectedTransitionSegId] = useState<string | null>(null);
  const [uploadingSlot, setUploadingSlot] = useState<"before" | "after" | null>(null);

  // Multi-item Timed Hook Banners & Draggable/Editable Caption Blocks
  const [hookItems, setHookItems] = useState<HookTrackItem[]>([]);
  const [initialHookItemsJson, setInitialHookItemsJson] = useState("[]");
  const [selectedHookId, setSelectedHookId] = useState<string | null>(null);

  const [captionItems, setCaptionItems] = useState<CaptionTrackItem[]>([]);
  const [captionsCustomized, setCaptionsCustomized] = useState(false);
  const [initialCaptionItemsJson, setInitialCaptionItemsJson] = useState("null");
  const [selectedCaptionId, setSelectedCaptionId] = useState<string | null>(null);
  const [transcribingSegId, setTranscribingSegId] = useState<string | null>(null);
  const [captionStatusMsg, setCaptionStatusMsg] = useState<string | null>(null);
  const [captionLanguage, setCaptionLanguage] = useState<string>("en");

  // External Music / Audio Tracks (instant zero-render save + live synced preview + FFmpeg amix on export)
  const [audioItems, setAudioItems] = useState<AudioTrackItem[]>([]);
  const [initialAudioItemsJson, setInitialAudioItemsJson] = useState("[]");
  const [selectedAudioId, setSelectedAudioId] = useState<string | null>(null);
  const [uploadingAudio, setUploadingAudio] = useState(false);

  // Keyframed Shapes & Lightweight Object Tracking (instant zero-render save + live 60fps interpolation)
  const [shapeItems, setShapeItems] = useState<ShapeTrackItem[]>([]);
  const [initialShapeItemsJson, setInitialShapeItemsJson] = useState("[]");
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);
  const [trackingShapeId, setTrackingShapeId] = useState<string | null>(null);
  const [trackStatusMsg, setTrackStatusMsg] = useState<string | null>(null);

  // Timeline Zoom, Scrub & Drag-and-Drop Visual Feedback State
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [isScrubbingPlayhead, setIsScrubbingPlayhead] = useState(false);
  const [dragReorderState, setDragReorderState] = useState<{
    segId: string;
    dropIndex: number;
  } | null>(null);
  const [activeTrimTip, setActiveTrimTip] = useState<{
    label: string;
    pct: number;
  } | null>(null);

  // Live Playable Sequencer Monitor State
  const [words, setWords] = useState<WordCue[]>([]);
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [monitorMuted, setMonitorMuted] = useState(false);

  const [saving, setSaving] = useState(false);
  const [cancellingEdit, setCancellingEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mainVideoRef = useRef<HTMLVideoElement | null>(null);
  const auxVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const audioUploadInputRef = useRef<HTMLInputElement | null>(null);
  const audioElRefs = useRef<Record<string, HTMLAudioElement | null>>({});
  const pendingInsertPosRef = useRef<"before" | "after">("before");
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const timelineCanvasRef = useRef<HTMLDivElement | null>(null);
  const desiredLocalSeekRef = useRef<number | null>(null);
  const hydratedClipKeyRef = useRef<string | null>(null);
  const segmentsRef = useRef<TimelineSegment[]>(segments);
  segmentsRef.current = segments;
  const displayedCaptionsRef = useRef<CaptionTrackItem[]>([]);
  const playheadRef = useRef<number>(playhead);
  playheadRef.current = playhead;

  // Persist resizable studio panel dimensions cleanly across sessions
  useEffect(() => {
    try {
      localStorage.setItem(
        "clipdot_studio_layout_v1",
        JSON.stringify({
          left: leftPaneWidth,
          right: rightPaneWidth,
          bottom: bottomPaneHeight,
          musicH: musicTrackHeight,
        })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [leftPaneWidth, rightPaneWidth, bottomPaneHeight, musicTrackHeight]);

  // Decode visual audio waveforms asynchronously for every loaded music track (cached in memory)
  useEffect(() => {
    if (!open || audioItems.length === 0) return;
    let cancelled = false;
    for (const item of audioItems) {
      const url = item.media_url;
      if (!url || waveformsByUrl[url]) continue;
      void loadAudioWaveform(url)
        .then((wf) => {
          if (cancelled || !wf) return;
          setWaveformsByUrl((prev) => (prev[url] ? prev : { ...prev, [url]: wf }));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [open, audioItems, waveformsByUrl]);

  // Initialize studio state ONLY when opening a clip (never wipe unsaved Title or edits on thumbnail/bootstrap refresh!)
  useEffect(() => {
    if (!clip || !open) {
      hydratedClipKeyRef.current = null;
      return;
    }
    const clipKey = `${clip.video_slug}:${clip.index}`;
    if (hydratedClipKeyRef.current === clipKey) {
      return;
    }
    hydratedClipKeyRef.current = clipKey;

    setActiveTab(initialTab);
    setLeftBinTab("source");
    setTitle(clip.clip_title);
    setReason(clip.reason);
    setStartSec(clip.start_seconds);
    setEndSec(clip.end_seconds);
    setLayoutMode(clip.layout_mode || "fill");
    setCropZoom(Number((clip.crop_zoom ?? 1.0).toFixed(2)));
    setCropX(Number((clip.crop_x ?? 0.0).toFixed(2)));
    setCropY(Number((clip.crop_y ?? 0.0).toFixed(2)));
    const initBgMode: BgMode = clip.bg_mode === "color" ? "color" : "blur";
    const initBgColor = clip.bg_color || "#000000";
    const initBgBlur = Number((clip.bg_blur ?? 20).toFixed(1));
    setBgMode(initBgMode);
    setBgColor(initBgColor);
    setBgBlur(initBgBlur);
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
    const initCapStyle: CaptionStyleOverride =
      clip.caption_style && typeof clip.caption_style === "object"
        ? { ...clip.caption_style }
        : {};
    setCaptionStyleOverride(initCapStyle);
    setInitialCaptionStyleJson(JSON.stringify(initCapStyle));
    setTrackingOverlayKey(null);
    setOverlayTrackStatusMsg(null);

    const mainDur = Math.max(0.5, Number((clip.end_seconds - clip.start_seconds).toFixed(2)));
    const initThumbT = Number(
      (clip.thumbnail_time ?? Math.min(1.2, Math.max(0.2, mainDur * 0.2))).toFixed(1)
    );
    setThumbTime(initThumbT);
    setThumbTextEnabled(clip.thumbnail_text_enabled ?? true);
    setThumbText(clip.thumbnail_text ?? clip.hook_text ?? clip.clip_title ?? "");
    setThumbStyle(clip.thumbnail_style || clip.hook_style || "pill");
    setThumbY(Number((clip.thumbnail_y ?? 0.2).toFixed(2)));
    setThumbScale(Number((clip.thumbnail_scale ?? 1.15).toFixed(2)));
    setThumbVibrancy(clip.thumbnail_vibrancy ?? true);
    setThumbZoom(Number((clip.thumbnail_zoom ?? clip.crop_zoom ?? 1.0).toFixed(2)));
    setThumbCropX(Number((clip.thumbnail_crop_x ?? clip.crop_x ?? 0.0).toFixed(2)));
    setThumbCropY(Number((clip.thumbnail_crop_y ?? clip.crop_y ?? 0.0).toFixed(2)));
    setThumbSavedFlash(false);
    setThumbFrameSrc(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?t=${initThumbT}&v=${Date.now()}`
    );

    const initSegs: TimelineSegment[] =
      clip.timeline_segments && clip.timeline_segments.length > 0
        ? clip.timeline_segments.map((s) => ({
            ...s,
            volume: s.volume ?? 1.0,
            gap_before: Math.max(0, s.gap_before ?? 0),
          }))
        : [
            {
              id: "main",
              kind: "main",
              label: clip.clip_title,
              duration: mainDur,
              trim_start: 0,
              trim_end: mainDur,
              fit_mode: "cover",
              muted: false,
              volume: 1.0,
              gap_before: 0,
              transition_type: "none",
              transition_duration: 0.4,
              media_url: clip.raw_video_url || clip.media_url,
              thumb_url: `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?t=1.0&thumb_w=180`,
            },
          ];
    setSegments(initSegs);
    setInitialSegJson(JSON.stringify(serializeSegmentsForCompare(initSegs)));
    setSelectedSegId(initSegs[0]?.id || "main");
    setSelectedTransitionSegId(null);

    // Hydrate timed Hook Banners (preserving saved multi-item list OR seeding 1 banner over Main)
    const initComputed = computeTimelineSpans(initSegs);
    let initHooks: HookTrackItem[];
    if (Array.isArray(clip.hook_items)) {
      initHooks = clip.hook_items.map((h) => ({ ...h }));
    } else if ((clip.hook_enabled ?? true) && (clip.hook_text ?? clip.clip_title ?? "").trim()) {
      const mStart = initComputed.mainSpans[0]?.timelineStart ?? 0;
      const mEnd =
        initComputed.mainSpans[initComputed.mainSpans.length - 1]?.timelineEnd ??
        initComputed.totalDuration;
      initHooks = [
        {
          id: "hook_main",
          text: (clip.hook_text ?? clip.clip_title ?? "").trim(),
          start_seconds: Number(mStart.toFixed(2)),
          end_seconds: Number(Math.max(mStart + 0.5, mEnd).toFixed(2)),
          style: clip.hook_style || "pill",
          y: Number((clip.hook_y ?? 0.14).toFixed(2)),
          scale: Number((clip.hook_scale ?? 1.0).toFixed(2)),
        },
      ];
    } else {
      initHooks = [];
    }
    setHookItems(initHooks);
    setInitialHookItemsJson(JSON.stringify(serializeHookItemsForCompare(initHooks)));
    setSelectedHookId(null);

    // Hydrate custom Caption Blocks if already saved, else auto-sync from Whisper words
    if (Array.isArray(clip.caption_items)) {
      const initCaps = clip.caption_items.map((c) => ({ ...c }));
      setCaptionItems(initCaps);
      setCaptionsCustomized(true);
      setInitialCaptionItemsJson(JSON.stringify(serializeCaptionItemsForCompare(initCaps)));
    } else {
      setCaptionItems([]);
      setCaptionsCustomized(false);
      setInitialCaptionItemsJson("null");
    }
    setSelectedCaptionId(null);
    setTranscribingSegId(null);
    setCaptionStatusMsg(null);
    const initAudios: AudioTrackItem[] = Array.isArray(clip.audio_items)
      ? clip.audio_items.map((a) => ({
          ...a,
          beats: Array.isArray(a.beats) ? [...a.beats] : [],
        }))
      : [];
    setAudioItems(initAudios);
    setInitialAudioItemsJson(JSON.stringify(serializeAudioItemsForCompare(initAudios)));
    setSelectedAudioId(null);
    setUploadingAudio(false);

    const initShapes: ShapeTrackItem[] = Array.isArray(clip.shape_items)
      ? clip.shape_items.map((s) => ({
          ...s,
          keyframes: Array.isArray(s.keyframes) ? s.keyframes.map((k) => ({ ...k })) : [],
        }))
      : [];
    setShapeItems(initShapes);
    setInitialShapeItemsJson(JSON.stringify(serializeShapeItemsForCompare(initShapes)));
    setSelectedShapeId(null);
    setTrackingShapeId(null);
    setTrackStatusMsg(null);
    setTimelineZoom(1);
    setIsScrubbingPlayhead(false);
    setDragReorderState(null);
    setActiveTrimTip(null);
    setPlayhead(0);
    setIsPlaying(false);
    setCancellingEdit(false);
    setError(null);

    // Seed Undo / Redo / Revert history stack with initial saved state
    const seedSnap: StudioHistorySnapshot = cloneStudioSnapshot({
      title: clip.clip_title,
      reason: clip.reason,
      startSec: clip.start_seconds,
      endSec: clip.end_seconds,
      layoutMode: clip.layout_mode || "fill",
      cropZoom: Number((clip.crop_zoom ?? 1.0).toFixed(2)),
      cropX: Number((clip.crop_x ?? 0.0).toFixed(2)),
      cropY: Number((clip.crop_y ?? 0.0).toFixed(2)),
      bgMode: initBgMode,
      bgColor: initBgColor,
      bgBlur: initBgBlur,
      splitRatio: Number((clip.split_ratio ?? 0.36).toFixed(2)),
      faceX: Number((clip.face_x ?? 0.78).toFixed(2)),
      faceY: Number((clip.face_y ?? -0.75).toFixed(2)),
      faceZoom: Number((clip.face_zoom ?? 2.4).toFixed(2)),
      gameX: Number((clip.game_x ?? 0.0).toFixed(2)),
      gameY: Number((clip.game_y ?? 0.0).toFixed(2)),
      gameZoom: Number((clip.game_zoom ?? 1.1).toFixed(2)),
      hookEnabled: clip.hook_enabled ?? true,
      hookText: clip.hook_text ?? clip.clip_title ?? "",
      hookStyle: clip.hook_style || "pill",
      hookY: Number((clip.hook_y ?? 0.14).toFixed(2)),
      hookScale: Number((clip.hook_scale ?? 1.0).toFixed(2)),
      captionEnabled: clip.caption_enabled ?? true,
      captionPreset:
        clip.caption_preset || captionPresets[0]?.name || "TikTok Classic (Yellow Highlight)",
      captionY: Number((clip.caption_position_y ?? 0.78).toFixed(2)),
      captionScale: Number((clip.caption_scale ?? 1.0).toFixed(2)),
      captionStyleOverride: initCapStyle,
      segments: initSegs,
      hookItems: initHooks,
      captionItems: Array.isArray(clip.caption_items) ? clip.caption_items.map((c) => ({ ...c })) : [],
      captionsCustomized: Array.isArray(clip.caption_items),
      audioItems: initAudios,
      shapeItems: initShapes,
    });
    historyStackRef.current = [seedSnap];
    historyIndexRef.current = 0;
    historyLastJsonRef.current = JSON.stringify(seedSnap);
    suppressHistoryRef.current = true;
    setHistoryMeta({ canUndo: false, canRedo: false, canRevert: false });
    window.setTimeout(() => {
      suppressHistoryRef.current = false;
    }, 60);
  }, [clip, open, initialTab, captionPresets]);

  // Debounced Studio History Recorder (tracks EVERY edit cleanly for Undo / Redo / Revert All)
  useEffect(() => {
    if (!open || !clip || suppressHistoryRef.current || historyStackRef.current.length === 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (suppressHistoryRef.current) return;
      const snap: StudioHistorySnapshot = {
        title,
        reason,
        startSec,
        endSec,
        layoutMode,
        cropZoom,
        cropX,
        cropY,
        bgMode,
        bgColor,
        bgBlur,
        splitRatio,
        faceX,
        faceY,
        faceZoom,
        gameX,
        gameY,
        gameZoom,
        hookEnabled,
        hookText,
        hookStyle,
        hookY,
        hookScale,
        captionEnabled,
        captionPreset,
        captionY,
        captionScale,
        captionStyleOverride,
        segments,
        hookItems,
        captionItems,
        captionsCustomized,
        audioItems,
        shapeItems,
      };
      const json = JSON.stringify(snap);
      if (json === historyLastJsonRef.current) return;
      const nextStack = historyStackRef.current.slice(0, historyIndexRef.current + 1);
      nextStack.push(cloneStudioSnapshot(snap));
      if (nextStack.length > 60) {
        // Keep index 0 (initial saved state for Revert All) and drop index 1
        nextStack.splice(1, 1);
      }
      historyStackRef.current = nextStack;
      historyIndexRef.current = nextStack.length - 1;
      historyLastJsonRef.current = json;
      setHistoryMeta({
        canUndo: historyIndexRef.current > 0,
        canRedo: false,
        canRevert: historyIndexRef.current > 0,
      });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [
    open,
    clip,
    title,
    reason,
    startSec,
    endSec,
    layoutMode,
    cropZoom,
    cropX,
    cropY,
    bgMode,
    bgColor,
    bgBlur,
    splitRatio,
    faceX,
    faceY,
    faceZoom,
    gameX,
    gameY,
    gameZoom,
    hookEnabled,
    hookText,
    hookStyle,
    hookY,
    hookScale,
    captionEnabled,
    captionPreset,
    captionY,
    captionScale,
    captionStyleOverride,
    segments,
    hookItems,
    captionItems,
    captionsCustomized,
    audioItems,
    shapeItems,
  ]);

  // Check if full original source video is already cached locally for instant range clipping
  useEffect(() => {
    if (!clip || !open) return;
    let cancelled = false;
    setSourceLoading(false);
    fetch(`/api/jobs/${encodeURIComponent(clip.video_slug)}/source-status`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const dur = Math.max(1, Number(data.duration || videoDuration || clip.end_seconds || 60));
        setSourceAvailable(Boolean(data.available));
        setSourceUrl(data.source_url || null);
        setSourceDuration(dur);
        setSourceRangeIn(0);
        setSourceRangeOut(Number(Math.min(dur, 12).toFixed(1)));
        setSourceRangeLabel("");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [clip, open, videoDuration]);

  // Load Whisper words for live CapCut caption track + live video overlay
  useEffect(() => {
    if (!clip || !open || !clip.words_url) {
      setWords([]);
      return;
    }
    let cancelled = false;
    fetch(clip.words_url)
      .then((res) => (res.ok ? res.json() : { words: [] }))
      .then((data) => {
        if (!cancelled && Array.isArray(data.words)) setWords(data.words);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [clip, open]);

  // Debounced thumbnail frame fetch when scrubbing Cover tab
  useEffect(() => {
    if (!clip || !open || activeTab !== "thumbnail") return;
    const handle = window.setTimeout(() => {
      const tVal = Math.max(0, Number(thumbTime.toFixed(1)));
      setThumbFrameSrc(
        `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?t=${tVal}`
      );
    }, 130);
    return () => window.clearTimeout(handle);
  }, [clip, open, activeTab, thumbTime]);

  // Compute exact overlap-matched timeline spans (1:1 with FFmpeg xfade + dead-air gaps!)
  const { spans, totalDuration, mainSpans } = useMemo(
    () => computeTimelineSpans(segments),
    [segments]
  );

  // Project audio-local beat points onto timeline seconds for beat guide lines & magnetic snapping
  const timelineBeats = useMemo(
    () => getTimelineBeatPoints(audioItems),
    [audioItems]
  );

  // Auto-synced Whisper caption blocks (recalculated live as MAIN slices move/split until user customizes)
  const autoCaptionItems = useMemo(
    () => buildAutoCaptionItemsFromWords(words, spans),
    [words, spans]
  );
  const displayedCaptionItems = captionsCustomized ? captionItems : autoCaptionItems;
  displayedCaptionsRef.current = displayedCaptionItems;

  // Determine which segment is currently under the playhead (null = Dead Air / Black Screen!)
  const activeSpan = useMemo(() => {
    if (spans.length === 0) return null;
    for (const sp of spans) {
      if (playhead >= sp.timelineStart - 0.005 && playhead < sp.timelineEnd - 0.005) {
        return sp;
      }
    }
    const last = spans[spans.length - 1];
    if (last && playhead >= last.timelineStart - 0.005 && playhead >= totalDuration - 0.02) {
      return last;
    }
    return null;
  }, [spans, playhead, totalDuration]);

  const activeMediaUrl = activeSpan?.segment.media_url || clip?.raw_video_url || clip?.media_url || "";
  const activeSegId = activeSpan?.segment.id || "main";
  const isOnMainSegment = activeSpan?.segment.kind === "main";

  // Live Hook Banners, Captions & Keyframed Shapes visible at the exact current playhead across ALL clips
  const activeHookItems = useMemo(
    () => findActiveHookItems(hookItems, playhead),
    [hookItems, playhead]
  );
  const activeCaptionState = useMemo(() => {
    if (!captionEnabled) return null;
    return findActiveCaptionItem(displayedCaptionItems, playhead);
  }, [captionEnabled, displayedCaptionItems, playhead]);
  const activeShapes = useMemo(
    () => findActiveShapes(shapeItems, playhead),
    [shapeItems, playhead]
  );

  // Compute live CSS transition effect when playhead crosses an active transition seam!
  const liveTransitionFx = useMemo(() => {
    if (!activeSpan || activeTab === "thumbnail") {
      return { videoStyle: undefined as React.CSSProperties | undefined, flashOverlay: null as string | null, flashOpacity: 0 };
    }
    const outType = activeSpan.segment.transition_type || "none";
    const outHalf = Math.min(0.6, (activeSpan.segment.transition_duration ?? 0.4) * 0.5);
    const timeToEnd = activeSpan.timelineEnd - playhead;
    if (activeSpan.index < spans.length - 1 && outType !== "none" && timeToEnd >= 0 && timeToEnd < outHalf) {
      const p = 1 - timeToEnd / Math.max(0.05, outHalf);
      if (outType === "fade") return { videoStyle: { opacity: Math.max(0.15, 1 - p * 0.85) }, flashOverlay: null, flashOpacity: 0 };
      if (outType === "fadeblack") return { videoStyle: undefined, flashOverlay: "#000000", flashOpacity: Math.min(0.96, p) };
      if (outType === "fadewhite") return { videoStyle: undefined, flashOverlay: "#FFFFFF", flashOpacity: Math.min(0.96, p) };
      if (outType === "slideleft" || outType === "smoothleft" || outType === "wipeleft") {
        return { videoStyle: { transform: `translateX(${-p * 28}%)`, opacity: 1 - p * 0.35 }, flashOverlay: null, flashOpacity: 0 };
      }
      if (outType === "slideright") {
        return { videoStyle: { transform: `translateX(${p * 28}%)`, opacity: 1 - p * 0.35 }, flashOverlay: null, flashOpacity: 0 };
      }
    }

    if (activeSpan.index > 0) {
      const prevSeg = spans[activeSpan.index - 1].segment;
      const inType = prevSeg.transition_type || "none";
      const inHalf = Math.min(0.6, (prevSeg.transition_duration ?? 0.4) * 0.5);
      const timeFromStart = playhead - activeSpan.timelineStart;
      if (inType !== "none" && timeFromStart >= 0 && timeFromStart < inHalf) {
        const p = 1 - timeFromStart / Math.max(0.05, inHalf);
        if (inType === "fade") return { videoStyle: { opacity: Math.max(0.15, 1 - p * 0.85) }, flashOverlay: null, flashOpacity: 0 };
        if (inType === "fadeblack") return { videoStyle: undefined, flashOverlay: "#000000", flashOpacity: Math.min(0.96, p) };
        if (inType === "fadewhite") return { videoStyle: undefined, flashOverlay: "#FFFFFF", flashOpacity: Math.min(0.96, p) };
        if (inType === "slideleft" || inType === "smoothleft" || inType === "wipeleft") {
          return { videoStyle: { transform: `translateX(${p * 28}%)`, opacity: 1 - p * 0.35 }, flashOverlay: null, flashOpacity: 0 };
        }
        if (inType === "slideright") {
          return { videoStyle: { transform: `translateX(${-p * 28}%)`, opacity: 1 - p * 0.35 }, flashOverlay: null, flashOpacity: 0 };
        }
      }
    }

    return { videoStyle: undefined, flashOverlay: null, flashOpacity: 0 };
  }, [activeSpan, spans, playhead, activeTab]);

  // Keep playhead within totalDuration when segments are trimmed or deleted
  useEffect(() => {
    if (playhead > totalDuration) {
      setPlayhead(Math.max(0, totalDuration - 0.02));
    }
  }, [totalDuration, playhead]);

  // Sync video element when switching active segment across timeline boundaries
  useEffect(() => {
    const vid = mainVideoRef.current;
    if (!vid || !activeSpan || activeTab === "thumbnail") return;
    const trimS = activeSpan.segment.trim_start ?? 0;
    const trimE = activeSpan.segment.trim_end ?? activeSpan.segment.duration;
    const localT = Math.max(
      trimS,
      Math.min(trimE - 0.02, trimS + Math.max(0, playhead - activeSpan.actualStart))
    );
    desiredLocalSeekRef.current = localT;

    const applySeekAndPlay = () => {
      if (!mainVideoRef.current) return;
      const targetT = desiredLocalSeekRef.current ?? localT;
      if (Math.abs(mainVideoRef.current.currentTime - targetT) > 0.08) {
        try {
          mainVideoRef.current.currentTime = targetT;
        } catch {
          // ignore until metadata loaded
        }
      }
      if (auxVideoRef.current) {
        try {
          auxVideoRef.current.currentTime = targetT;
        } catch {
          // ignore
        }
      }
      if (isPlaying) {
        mainVideoRef.current.play().catch(() => {});
        auxVideoRef.current?.play().catch(() => {});
      }
    };

    if (vid.readyState >= 1) {
      applySeekAndPlay();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSegId, activeMediaUrl, activeTab]);

  // Apply per-clip live volume & mute to the active video preview element
  useEffect(() => {
    const vid = mainVideoRef.current;
    if (!vid || !activeSpan) return;
    const segVol = activeSpan.segment.volume ?? 1.0;
    vid.volume = Math.max(0, Math.min(1, segVol));
    vid.muted = monitorMuted || Boolean(activeSpan.segment.muted) || segVol <= 0.005;
  }, [activeSpan?.segment.id, activeSpan?.segment.volume, activeSpan?.segment.muted, monitorMuted, activeMediaUrl]);

  // Drive smooth playhead clock + auto-advance across stitched/split segments AND dead-air black gaps
  useEffect(() => {
    if (!isPlaying || activeTab === "thumbnail") {
      mainVideoRef.current?.pause();
      auxVideoRef.current?.pause();
      return;
    }

    // Playing through Dead Air (pure black screen gap) — run smooth real-time RAF clock so music & overlays keep playing!
    if (!activeSpan) {
      mainVideoRef.current?.pause();
      auxVideoRef.current?.pause();
      const startPh = playheadRef.current;
      const startWall = performance.now();
      const nextSpan = spans.find((sp) => sp.timelineStart > startPh + 0.005) ?? null;

      let rafId = 0;
      const tickGap = () => {
        const elapsed = (performance.now() - startWall) / 1000;
        const nextPh = startPh + elapsed;
        if (nextSpan && nextPh >= nextSpan.timelineStart) {
          const nextLocalStart =
            (nextSpan.segment.trim_start ?? 0) +
            Math.max(0, nextSpan.timelineStart - nextSpan.actualStart);
          desiredLocalSeekRef.current = nextLocalStart;
          setPlayhead(nextSpan.timelineStart + 0.005);
          return;
        }
        if (nextPh >= totalDuration) {
          setPlayhead(totalDuration);
          setIsPlaying(false);
          return;
        }
        setPlayhead(nextPh);
        rafId = requestAnimationFrame(tickGap);
      };
      rafId = requestAnimationFrame(tickGap);
      return () => cancelAnimationFrame(rafId);
    }

    const vid = mainVideoRef.current;
    if (vid && vid.paused) {
      vid.play().catch(() => {});
    }
    if (auxVideoRef.current && auxVideoRef.current.paused) {
      auxVideoRef.current.play().catch(() => {});
    }

    let rafId = 0;
    const tick = () => {
      const v = mainVideoRef.current;
      if (!v) return;
      const trimS = activeSpan.segment.trim_start ?? 0;
      const trimE = activeSpan.segment.trim_end ?? activeSpan.segment.duration;
      const slotEndLocal = Math.min(trimE, trimS + (activeSpan.timelineEnd - activeSpan.actualStart));
      const cur = v.currentTime;

      if (auxVideoRef.current && Math.abs(auxVideoRef.current.currentTime - cur) > 0.14) {
        auxVideoRef.current.currentTime = cur;
      }

      if (cur >= slotEndLocal - 0.035 || v.ended) {
        const nextSpan = spans[activeSpan.index + 1];
        if (nextSpan) {
          // If there is a dead-air black gap before nextSpan, step into the gap cleanly instead of skipping it!
          if (nextSpan.timelineStart > activeSpan.timelineEnd + 0.03) {
            v.pause();
            auxVideoRef.current?.pause();
            desiredLocalSeekRef.current = null;
            setPlayhead(activeSpan.timelineEnd + 0.01);
            return;
          }
          const nextLocalStart =
            (nextSpan.segment.trim_start ?? 0) +
            Math.max(0, nextSpan.timelineStart - nextSpan.actualStart);
          desiredLocalSeekRef.current = nextLocalStart;
          setPlayhead(nextSpan.timelineStart + 0.005);
          return;
        }
        setPlayhead(totalDuration);
        setIsPlaying(false);
        v.pause();
        auxVideoRef.current?.pause();
        return;
      }

      const nextPlayhead = Math.max(
        activeSpan.timelineStart,
        Math.min(activeSpan.timelineEnd, activeSpan.actualStart + (cur - trimS))
      );
      setPlayhead(nextPlayhead);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, activeSpan, spans, totalDuration, activeTab]);

  // Synchronize external Music <audio> elements with the live video playhead & fade envelope
  useEffect(() => {
    for (const item of audioItems) {
      const el = audioElRefs.current[item.id];
      if (!el) continue;
      const inRange =
        activeTab !== "thumbnail" &&
        !item.muted &&
        !monitorMuted &&
        playhead >= item.start_seconds - 0.02 &&
        playhead < item.end_seconds - 0.02;

      if (!inRange) {
        if (!el.paused) el.pause();
        continue;
      }

      const relT = Math.max(0, playhead - item.start_seconds);
      const spanLen = Math.max(0.1, item.end_seconds - item.start_seconds);
      const desiredAudioT = Math.min(
        Math.max(0, item.duration - 0.05),
        item.trim_start + relT
      );

      // Compute smooth fade-in / fade-out gain envelope matching FFmpeg afade
      let env = 1.0;
      const fIn = Math.min(item.fade_in, spanLen * 0.45);
      const fOut = Math.min(item.fade_out, spanLen * 0.45);
      if (fIn > 0.02 && relT < fIn) env *= Math.max(0, relT / fIn);
      if (fOut > 0.02 && spanLen - relT < fOut) env *= Math.max(0, (spanLen - relT) / fOut);
      el.volume = Math.max(0, Math.min(1, item.volume * env));

      if (Math.abs(el.currentTime - desiredAudioT) > (isPlaying ? 0.35 : 0.08)) {
        try {
          el.currentTime = desiredAudioT;
        } catch {
          // ignore until audio metadata loaded
        }
      }

      if (isPlaying) {
        if (el.paused) el.play().catch(() => {});
      } else {
        if (!el.paused) el.pause();
      }
    }
  }, [audioItems, playhead, isPlaying, monitorMuted, activeTab]);

  // Keyboard shortcuts: Ctrl+Z = Undo, Ctrl+Y/Ctrl+Shift+Z = Redo, Space = Play/Pause, M = Beat, S = Split, Del = Delete
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA") {
          e.preventDefault();
          if (e.shiftKey) handleRedo();
          else handleUndo();
          return;
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA") {
          e.preventDefault();
          handleRedo();
          return;
        }
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlayPause();
      } else if ((e.key === "m" || e.key === "M") && !e.ctrlKey && !e.metaKey) {
        if (audioItems.length > 0) {
          e.preventDefault();
          toggleBeatAtPlayhead();
        }
      } else if ((e.key === "s" || e.key === "S") && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        handleSplitAtPlayhead();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        if (selectedHookId) {
          deleteHookBanner(selectedHookId);
        } else if (selectedCaptionId) {
          deleteCaptionBlock(selectedCaptionId);
        } else if (selectedShapeId) {
          deleteShapeItem(selectedShapeId);
        } else if (selectedAudioId) {
          deleteAudioItem(selectedAudioId);
        } else if (segments.length > 1 && selectedSegId) {
          removeSegment(selectedSegId);
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setIsPlaying(false);
        seekToPlayhead(playhead - (e.shiftKey ? 1.0 : 0.1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setIsPlaying(false);
        seekToPlayhead(playhead + (e.shiftKey ? 1.0 : 0.1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    open,
    isPlaying,
    playhead,
    totalDuration,
    activeTab,
    activeSpan,
    segments,
    selectedHookId,
    selectedCaptionId,
    selectedShapeId,
    selectedAudioId,
    selectedSegId,
    audioItems,
  ]);

  const clipDurForThumb = clip ? Math.max(1, clip.end_seconds - clip.start_seconds) : 30;
  const filmstripTimes = useMemo(() => {
    const dur = Math.max(1, clipDurForThumb);
    return [0.06, 0.22, 0.4, 0.58, 0.76, 0.92].map((frac) =>
      Number(Math.max(0, Math.min(dur - 0.1, dur * frac)).toFixed(1))
    );
  }, [clipDurForThumb]);

  // Library clips available for 1-click insertion
  const libraryClips = useMemo(() => {
    const out: { clip: RenderedClip; videoTitle: string }[] = [];
    for (const job of allJobs) {
      for (const c of job.clips) {
        if (clip && c.video_slug === clip.video_slug && c.index === clip.index) continue;
        out.push({ clip: c, videoTitle: job.video_title });
      }
    }
    return out;
  }, [allJobs, clip]);

  if (!clip) return null;

  const maxTimeline = Math.max(Math.ceil(videoDuration || 0), Math.ceil(clip.end_seconds + 30), 60);
  const mainDurationLen = Math.max(0, endSec - startSec);
  const selectedSegment = segments.find((s) => s.id === selectedSegId) ?? segments[0] ?? null;
  const isInsertedSelected = Boolean(selectedSegment && selectedSegment.kind !== "main");

  const timingChanged =
    Math.abs(startSec - clip.start_seconds) > 0.1 || Math.abs(endSec - clip.end_seconds) > 0.1;
  const segmentsChanged = JSON.stringify(serializeSegmentsForCompare(segments)) !== initialSegJson;
  const hookItemsChanged =
    JSON.stringify(serializeHookItemsForCompare(hookItems)) !== initialHookItemsJson;
  const captionItemsChanged = captionsCustomized
    ? JSON.stringify(serializeCaptionItemsForCompare(captionItems)) !== initialCaptionItemsJson
    : initialCaptionItemsJson !== "null";
  const audioItemsChanged =
    JSON.stringify(serializeAudioItemsForCompare(audioItems)) !== initialAudioItemsJson;
  const shapeItemsChanged =
    JSON.stringify(serializeShapeItemsForCompare(shapeItems)) !== initialShapeItemsJson;
  const captionStyleChanged =
    JSON.stringify(captionStyleOverride) !== initialCaptionStyleJson;
  const visualChanged =
    layoutMode !== (clip.layout_mode || "fill") ||
    Math.abs(cropZoom - (clip.crop_zoom ?? 1.0)) > 0.005 ||
    Math.abs(cropX - (clip.crop_x ?? 0.0)) > 0.005 ||
    Math.abs(cropY - (clip.crop_y ?? 0.0)) > 0.005 ||
    bgMode !== (clip.bg_mode || "blur") ||
    bgColor.toLowerCase() !== (clip.bg_color || "#000000").toLowerCase() ||
    Math.abs(bgBlur - (clip.bg_blur ?? 20)) > 0.2 ||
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
    Math.abs(captionScale - (clip.caption_scale ?? 1.0)) > 0.005 ||
    captionStyleChanged ||
    segmentsChanged ||
    hookItemsChanged ||
    captionItemsChanged ||
    audioItemsChanged ||
    shapeItemsChanged;

  const needsCompose = timingChanged || visualChanged;
  const instantSaveReady = !timingChanged && visualChanged;
  const isWideMode = layoutMode === "wide" || (layoutMode === "fill" && cropZoom < 0.995);

  const activeCaptionPresetObj = resolveCaptionPreset(captionPresets, captionPreset);
  const activeCaptionStyle = resolveEffectiveCaptionStyle(
    activeCaptionPresetObj,
    captionStyleOverride
  );
  const captionFontChoices = useMemo(() => {
    const set = new Set<string>(CAPTION_FONT_OPTIONS);
    if (activeCaptionStyle.font_name) set.add(activeCaptionStyle.font_name);
    return Array.from(set);
  }, [activeCaptionStyle.font_name]);

  function restoreStudioSnapshot(rawSnap: StudioHistorySnapshot) {
    const snap = cloneStudioSnapshot(rawSnap);
    suppressHistoryRef.current = true;
    setIsPlaying(false);
    setTitle(snap.title);
    setReason(snap.reason);
    setStartSec(snap.startSec);
    setEndSec(snap.endSec);
    setLayoutMode(snap.layoutMode);
    setCropZoom(snap.cropZoom);
    setCropX(snap.cropX);
    setCropY(snap.cropY);
    setBgMode(snap.bgMode);
    setBgColor(snap.bgColor);
    setBgBlur(snap.bgBlur);
    setSplitRatio(snap.splitRatio);
    setFaceX(snap.faceX);
    setFaceY(snap.faceY);
    setFaceZoom(snap.faceZoom);
    setGameX(snap.gameX);
    setGameY(snap.gameY);
    setGameZoom(snap.gameZoom);
    setHookEnabled(snap.hookEnabled);
    setHookText(snap.hookText);
    setHookStyle(snap.hookStyle);
    setHookY(snap.hookY);
    setHookScale(snap.hookScale);
    setCaptionEnabled(snap.captionEnabled);
    setCaptionPreset(snap.captionPreset);
    setCaptionY(snap.captionY);
    setCaptionScale(snap.captionScale);
    setCaptionStyleOverride(snap.captionStyleOverride || {});
    segmentsRef.current = snap.segments;
    setSegments(snap.segments);
    setHookItems(snap.hookItems);
    setCaptionItems(snap.captionItems);
    setCaptionsCustomized(snap.captionsCustomized);
    setAudioItems(snap.audioItems);
    setShapeItems(snap.shapeItems);
    historyLastJsonRef.current = JSON.stringify(snap);
    window.setTimeout(() => {
      suppressHistoryRef.current = false;
    }, 60);
  }

  function handleUndo() {
    if (historyIndexRef.current <= 0) return;
    historyIndexRef.current -= 1;
    const snap = historyStackRef.current[historyIndexRef.current];
    if (snap) restoreStudioSnapshot(snap);
    setHistoryMeta({
      canUndo: historyIndexRef.current > 0,
      canRedo: historyIndexRef.current < historyStackRef.current.length - 1,
      canRevert: historyIndexRef.current > 0,
    });
  }

  function handleRedo() {
    if (historyIndexRef.current >= historyStackRef.current.length - 1) return;
    historyIndexRef.current += 1;
    const snap = historyStackRef.current[historyIndexRef.current];
    if (snap) restoreStudioSnapshot(snap);
    setHistoryMeta({
      canUndo: historyIndexRef.current > 0,
      canRedo: historyIndexRef.current < historyStackRef.current.length - 1,
      canRevert: historyIndexRef.current > 0,
    });
  }

  function handleRevertAll() {
    if (historyStackRef.current.length === 0) return;
    const initial = historyStackRef.current[0];
    historyIndexRef.current = 0;
    restoreStudioSnapshot(initial);
    setSelectedHookId(null);
    setSelectedCaptionId(null);
    setSelectedShapeId(null);
    setSelectedAudioId(null);
    setSelectedTransitionSegId(null);
    setHistoryMeta({
      canUndo: false,
      canRedo: historyStackRef.current.length > 1,
      canRevert: false,
    });
  }

  function updateCaptionStyleField(patch: Partial<CaptionStyleOverride>) {
    setCaptionStyleOverride((prev) => ({ ...prev, ...patch }));
  }
  const thumbVisual = getHookBannerStyle(thumbStyle, thumbScale, 13);

  const objPosX = `${Math.round((0.5 + 0.5 * cropX) * 100)}%`;
  const objPosY = `${Math.round((0.5 + 0.5 * cropY) * 100)}%`;
  const facePosX = `${Math.round((0.5 + 0.5 * faceX) * 100)}%`;
  const facePosY = `${Math.round((0.5 + 0.5 * faceY) * 100)}%`;
  const gamePosX = `${Math.round((0.5 + 0.5 * gameX) * 100)}%`;
  const gamePosY = `${Math.round((0.5 + 0.5 * gameY) * 100)}%`;

  function seekToPlayhead(nextSec: number, spansOverride?: ComputedTimelineSpan[]) {
    const activeList = spansOverride ?? spans;
    const maxDur =
      spansOverride && spansOverride.length > 0
        ? spansOverride[spansOverride.length - 1].timelineEnd
        : totalDuration;
    const clamped = Math.max(0, Math.min(Math.max(0.05, maxDur - 0.01), nextSec));
    setPlayhead(clamped);
    const lastSp = activeList[activeList.length - 1] ?? null;
    const targetSpan =
      activeList.find(
        (sp) => clamped >= sp.timelineStart - 0.005 && clamped < sp.timelineEnd - 0.005
      ) ??
      (lastSp && clamped >= lastSp.timelineStart - 0.005 && clamped >= maxDur - 0.02
        ? lastSp
        : null);
    if (targetSpan) {
      const trimS = targetSpan.segment.trim_start ?? 0;
      const trimE = targetSpan.segment.trim_end ?? targetSpan.segment.duration;
      const localT = Math.max(
        trimS,
        Math.min(trimE - 0.02, trimS + Math.max(0, clamped - targetSpan.actualStart))
      );
      desiredLocalSeekRef.current = localT;
      if (targetSpan.segment.id === activeSegId && mainVideoRef.current) {
        try {
          mainVideoRef.current.currentTime = localT;
          if (auxVideoRef.current) auxVideoRef.current.currentTime = localT;
        } catch {
          // ignore
        }
      }
    } else {
      // Dead air / black screen region — pause video elements cleanly
      desiredLocalSeekRef.current = null;
      mainVideoRef.current?.pause();
      auxVideoRef.current?.pause();
    }
  }

  function togglePlayPause() {
    if (activeTab === "thumbnail") {
      setActiveTab("overlays");
    }
    if (!isPlaying && playhead >= totalDuration - 0.08) {
      seekToPlayhead(0);
    }
    setIsPlaying((prev) => !prev);
  }

  function applySegmentsWithStickyCaptions(
    nextSegs: TimelineSegment[],
    splitInfo?: { oldId: string; leftId: string; rightId: string; splitTimelineT: number }
  ) {
    const prevSegs = segmentsRef.current;
    segmentsRef.current = nextSegs;
    setSegments(nextSegs);
    if (captionsCustomized) {
      setCaptionItems((prevCaps) =>
        realignCaptionsForSegmentChange(prevSegs, nextSegs, prevCaps, splitInfo)
      );
    }
  }

  function insertSegmentAt(newSeg: TimelineSegment, position: "before" | "after") {
    const segWithTrans: TimelineSegment = {
      ...newSeg,
      transition_type: newSeg.transition_type || "none",
      transition_duration: newSeg.transition_duration ?? 0.4,
    };
    const next = [...segments];
    const anchorIdx = next.findIndex((s) => s.id === selectedSegId);
    const fallbackMainIdx = next.findIndex((s) => s.kind === "main");
    const baseIdx = anchorIdx >= 0 ? anchorIdx : fallbackMainIdx >= 0 ? fallbackMainIdx : 0;
    if (position === "before") {
      next.splice(baseIdx, 0, segWithTrans);
    } else {
      next.splice(baseIdx + 1, 0, segWithTrans);
    }
    applySegmentsWithStickyCaptions(next);
    setSelectedSegId(segWithTrans.id);
    setSelectedTransitionSegId(null);
    setSelectedHookId(null);
    setSelectedCaptionId(null);
    setSelectedAudioId(null);
    setIsPlaying(false);

    // Jump playhead directly onto the newly inserted clip so Zoom & Pan edits preview live immediately!
    const nextComputed = computeTimelineSpans(next);
    const insertedSpan = nextComputed.spans.find((sp) => sp.segment.id === segWithTrans.id);
    if (insertedSpan) {
      seekToPlayhead(insertedSpan.timelineStart + 0.02, nextComputed.spans);
    }

    // Automatically generate Whisper word-by-word captions for the added clip in the background
    // so every added clip behaves just like a generated video!
    if (captionEnabled && layoutMode !== "uncropped") {
      void handleAutoCaptionSegment(segWithTrans, next);
    }
  }

  async function handleAutoCaptionSegment(
    targetSeg: TimelineSegment,
    segListOverride?: TimelineSegment[]
  ) {
    if (!clip) return;
    setTranscribingSegId(targetSeg.id);
    setCaptionStatusMsg(`Transcribing "${targetSeg.label}"...`);
    setError(null);
    try {
      const res = await fetch(
        `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/transcribe-segment`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            segment_id: targetSeg.id,
            segment_kind: targetSeg.kind,
            segment_source_filename: targetSeg.source_filename ?? null,
            segment_source_video_slug: targetSeg.source_video_slug ?? null,
            segment_source_clip_index: targetSeg.source_clip_index ?? null,
            trim_start: targetSeg.trim_start ?? 0,
            trim_end: targetSeg.trim_end ?? targetSeg.duration,
            language: captionLanguage,
          }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Auto-captions failed (${res.status})`);
      }
      const data = await res.json();
      const segWords: WordCue[] = Array.isArray(data.words) ? data.words : [];

      const liveSegs = segListOverride ?? segmentsRef.current;
      const computed = computeTimelineSpans(liveSegs);
      const currentSpan = computed.spans.find((sp) => sp.segment.id === targetSeg.id);
      if (!currentSpan) return;

      const newBlocks = buildCaptionItemsFromSegmentWords(
        segWords,
        currentSpan.actualStart,
        currentSpan.effectiveDuration,
        targetSeg.id
      );

      // Preserve existing captions on all OTHER clips; replace only captions inside this clip's span
      const baseExisting = displayedCaptionsRef.current.map((c) => ({
        ...c,
        words: c.words ? [...c.words] : undefined,
      }));
      const keptOther = baseExisting.filter((c) => {
        const mid = 0.5 * (c.start_seconds + c.end_seconds);
        return mid < currentSpan.timelineStart - 0.04 || mid > currentSpan.timelineEnd + 0.04;
      });
      const merged = [...keptOther, ...newBlocks].sort((a, b) => a.start_seconds - b.start_seconds);

      setCaptionItems(merged);
      setCaptionsCustomized(true);
      setCaptionEnabled(true);
      if (targetSeg.kind === "main" && words.length === 0 && segWords.length > 0) {
        setWords(segWords);
      }

      const secStr = ((Number(data.elapsed_ms) || 0) / 1000).toFixed(1);
      setCaptionStatusMsg(
        segWords.length > 0
          ? `Added ${segWords.length} captioned words (${secStr}s)`
          : "No spoken words detected in this clip"
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Auto-captions failed.");
      setCaptionStatusMsg(null);
    } finally {
      setTranscribingSegId((cur) => (cur === targetSeg.id ? null : cur));
    }
  }

  async function handleAutoCaptionAllClips(onlyMissing = false) {
    if (!clip || segments.length === 0) return;
    const computed = computeTimelineSpans(segmentsRef.current);
    const currentCaps = displayedCaptionsRef.current;
    const targets = computed.spans.filter((sp) => {
      if (!onlyMissing) return true;
      const hasAny = currentCaps.some((c) => {
        const mid = 0.5 * (c.start_seconds + c.end_seconds);
        return mid >= sp.timelineStart - 0.04 && mid <= sp.timelineEnd + 0.04;
      });
      return !hasAny;
    });
    const listToRun = targets.length > 0 ? targets : computed.spans;
    for (const sp of listToRun) {
      await handleAutoCaptionSegment(sp.segment);
    }
  }

  const canSplitAtPlayhead = Boolean(
    activeSpan &&
      playhead - activeSpan.timelineStart >= 0.25 &&
      activeSpan.timelineEnd - playhead >= 0.25
  );

  function handleSplitAtPlayhead() {
    if (!activeSpan || !canSplitAtPlayhead) return;
    const seg = activeSpan.segment;
    const trimS = seg.trim_start ?? 0;
    const trimE = seg.trim_end ?? seg.duration;
    const offsetInSeg = playhead - activeSpan.actualStart;
    const splitPoint = Number((trimS + offsetInSeg).toFixed(2));
    if (splitPoint <= trimS + 0.2 || splitPoint >= trimE - 0.2) return;

    const rightId = `${seg.kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const baseLabel = seg.label.replace(/(\s*\((Pt \d+|Cut)\))+$/i, "").trim();

    const leftHalf: TimelineSegment = {
      ...seg,
      label: seg.kind === "main" ? `${baseLabel} (Pt 1)` : seg.label,
      trim_start: Number(trimS.toFixed(2)),
      trim_end: splitPoint,
      transition_type: "none",
      transition_duration: 0.4,
    };

    const rightThumbUrl =
      seg.kind === "main" && clip
        ? `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?t=${Math.min(seg.duration - 0.1, splitPoint + 0.2).toFixed(1)}&thumb_w=180`
        : seg.kind === "source_range" && seg.source_video_slug
          ? `/api/jobs/${encodeURIComponent(seg.source_video_slug)}/source-frame?t=${splitPoint.toFixed(1)}&thumb_w=180`
          : seg.thumb_url;

    const rightHalf: TimelineSegment = {
      ...seg,
      id: rightId,
      label: seg.kind === "main" ? `${baseLabel} (Pt 2)` : `${baseLabel} (Cut)`,
      trim_start: splitPoint,
      trim_end: Number(trimE.toFixed(2)),
      transition_type: seg.transition_type || "none",
      transition_duration: seg.transition_duration ?? 0.4,
      thumb_url: rightThumbUrl,
    };

    const prev = segmentsRef.current;
    const idx = prev.findIndex((s) => s.id === seg.id);
    if (idx >= 0) {
      const next = [...prev];
      next.splice(idx, 1, leftHalf, rightHalf);
      applySegmentsWithStickyCaptions(next, {
        oldId: seg.id,
        leftId: leftHalf.id,
        rightId: rightHalf.id,
        splitTimelineT: playhead,
      });
    }
    setSelectedSegId(rightId);
    setSelectedTransitionSegId(null);
    setIsPlaying(false);
  }

  function updateTransitionForSegment(
    segId: string,
    patch: { transition_type?: TransitionType; transition_duration?: number }
  ) {
    const next = segmentsRef.current.map((s) => (s.id === segId ? { ...s, ...patch } : s));
    applySegmentsWithStickyCaptions(next);
  }

  function applyTransitionToAllCuts(tType: TransitionType, tDur: number) {
    const prev = segmentsRef.current;
    const next = prev.map((s, idx) =>
      idx < prev.length - 1
        ? { ...s, transition_type: tType, transition_duration: tDur }
        : s
    );
    applySegmentsWithStickyCaptions(next);
  }

  function triggerUpload(position: "before" | "after") {
    pendingInsertPosRef.current = position;
    uploadInputRef.current?.click();
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !clip) return;

    const pos = pendingInsertPosRef.current;
    setUploadingSlot(pos);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(
        `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/attachments`,
        { method: "POST", body: form }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Upload failed (${res.status})`);
      }
      const data = await res.json();
      if (data.segment) {
        insertSegmentAt(data.segment as TimelineSegment, pos);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to upload inserted clip.");
    } finally {
      setUploadingSlot(null);
    }
  }

  async function handlePrepareFullSource() {
    if (!clip) return;
    setSourceLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/jobs/${encodeURIComponent(clip.video_slug)}/source-video/prepare`,
        { method: "POST" }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Could not load full video (${res.status})`);
      }
      const data = await res.json();
      const dur = Math.max(1, Number(data.duration || videoDuration || 60));
      setSourceAvailable(true);
      setSourceUrl(data.source_url);
      setSourceDuration(dur);
      setSourceRangeIn(0);
      setSourceRangeOut(Number(Math.min(dur, 15).toFixed(1)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load full source video.");
    } finally {
      setSourceLoading(false);
    }
  }

  function handleInsertSourceRange(position: "before" | "after") {
    if (!clip || !sourceUrl) return;
    const dur = Math.max(1, sourceDuration || videoDuration || 60);
    const inS = Math.max(0, Math.min(dur - 0.5, Number(sourceRangeIn.toFixed(2))));
    const outS = Math.max(inS + 0.5, Math.min(dur, Number(sourceRangeOut.toFixed(2))));
    const customLbl = sourceRangeLabel.trim();
    const defaultLbl =
      inS <= 0.2 && outS >= dur - 0.5
        ? "Full Source Video"
        : `Full Video (${formatMmss(inS)}–${formatMmss(outS)})`;

    const seg: TimelineSegment = {
      id: `src_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      kind: "source_range",
      label: customLbl || defaultLbl,
      source_video_slug: clip.video_slug,
      duration: Number(dur.toFixed(2)),
      trim_start: inS,
      trim_end: outS,
      fit_mode: isWideMode || cropZoom < 0.995 ? "contain" : "cover",
      muted: false,
      crop_zoom: Number(cropZoom.toFixed(2)),
      crop_x: Number(cropX.toFixed(2)),
      crop_y: Number(cropY.toFixed(2)),
      media_url: sourceUrl,
      thumb_url: `/api/jobs/${encodeURIComponent(clip.video_slug)}/source-frame?t=${inS.toFixed(1)}&thumb_w=180`,
    };
    insertSegmentAt(seg, position);
  }

  function handleInsertLibraryClip(libClip: RenderedClip, position: "before" | "after") {
    const dur = Math.max(0.5, Number((libClip.end_seconds - libClip.start_seconds).toFixed(2)));
    const seg: TimelineSegment = {
      id: `lib_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      kind: "library_clip",
      label: libClip.clip_title,
      source_video_slug: libClip.video_slug,
      source_clip_index: libClip.index,
      duration: dur,
      trim_start: 0,
      trim_end: dur,
      fit_mode: isWideMode || cropZoom < 0.995 ? "contain" : "cover",
      muted: false,
      crop_zoom: Number(cropZoom.toFixed(2)),
      crop_x: Number(cropX.toFixed(2)),
      crop_y: Number(cropY.toFixed(2)),
      media_url: libClip.raw_video_url || libClip.media_url,
      thumb_url: `/api/clips/${encodeURIComponent(libClip.video_slug)}/${libClip.index}/frame?t=1.0&thumb_w=180`,
    };
    insertSegmentAt(seg, position);
  }

  function applyFramingToAllClips(z: number, x: number, y: number) {
    const clampedZ = Number(Math.max(0.15, Math.min(2.2, z)).toFixed(2));
    const clampedX = Number(Math.max(-1, Math.min(1, x)).toFixed(2));
    const clampedY = Number(Math.max(-1, Math.min(1, y)).toFixed(2));
    const nextFit: "cover" | "contain" = clampedZ < 0.995 ? "contain" : "cover";
    setCropZoom(clampedZ);
    setCropX(clampedX);
    setCropY(clampedY);
    setLayoutMode(clampedZ < 0.995 ? "wide" : "fill");
    setSegments((prev) =>
      prev.map((s) =>
        s.kind === "main"
          ? s
          : { ...s, fit_mode: nextFit, crop_zoom: clampedZ, crop_x: clampedX, crop_y: clampedY }
      )
    );
  }

  function updateSegmentById(segId: string, patch: Partial<TimelineSegment>) {
    const prev = segmentsRef.current;
    const next = prev.map((seg) => (seg.id === segId ? { ...seg, ...patch } : seg));
    if (patch.trim_start !== undefined || patch.trim_end !== undefined) {
      applySegmentsWithStickyCaptions(next);
    } else {
      segmentsRef.current = next;
      setSegments(next);
    }
  }

  function updateSelectedSegment(patch: Partial<TimelineSegment>) {
    updateSegmentById(selectedSegId, patch);
  }

  function moveSegment(segId: string, dir: -1 | 1) {
    const prev = segmentsRef.current;
    const idx = prev.findIndex((s) => s.id === segId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= prev.length) return;
    const next = [...prev];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    applySegmentsWithStickyCaptions(next);
  }

  function removeSegment(segId: string) {
    const prev = segmentsRef.current;
    if (prev.length <= 1) return;
    const next = prev.filter((s) => s.id !== segId);
    if (selectedSegId === segId) {
      setSelectedSegId(next[0]?.id || "main");
    }
    applySegmentsWithStickyCaptions(next);
    if (selectedTransitionSegId === segId) setSelectedTransitionSegId(null);
    setPlayhead(0);
    setIsPlaying(false);
  }

  // -------------------------------------------------------------------------
  // Magnetic Snap + Pointer Drag Engines (Playhead, Video Trim, Reorder, Hooks, Captions, Preview Y)
  // -------------------------------------------------------------------------
  function snapTime(rawSec: number, pxPerSec: number, ignoreAlt: boolean, extraTargets: number[] = []): number {
    if (ignoreAlt || pxPerSec <= 0) return rawSec;
    const thresholdSec = 7 / pxPerSec;
    const targets: number[] = [0, totalDuration, playhead, ...extraTargets];
    for (const sp of spans) {
      targets.push(sp.timelineStart, sp.timelineEnd);
    }
    for (const bt of timelineBeats) {
      targets.push(bt.timelineTime);
    }
    let best = rawSec;
    let bestDist = thresholdSec;
    for (const t of targets) {
      const d = Math.abs(rawSec - t);
      if (d < bestDist) {
        bestDist = d;
        best = t;
      }
    }
    return best;
  }

  function startPlayheadScrub(e: React.PointerEvent) {
    e.preventDefault();
    e.stopPropagation();
    const canvas = timelineCanvasRef.current;
    if (!canvas) return;
    setIsPlaying(false);
    setIsScrubbingPlayhead(true);

    const updateFromClientX = (clientX: number, altKey: boolean) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pxPerSec = rect.width / totalDuration;
      const raw = Math.max(0, Math.min(totalDuration, ((clientX - rect.left) / rect.width) * totalDuration));
      const snapped = snapTime(raw, pxPerSec, altKey);
      seekToPlayhead(snapped);
    };

    updateFromClientX(e.clientX, e.altKey);

    const onMove = (ev: PointerEvent) => {
      updateFromClientX(ev.clientX, ev.altKey);
    };
    const onUp = () => {
      setIsScrubbingPlayhead(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function startVideoTrim(
    e: React.PointerEvent,
    segId: string,
    edge: "left" | "right"
  ) {
    e.preventDefault();
    e.stopPropagation();
    const canvas = timelineCanvasRef.current;
    const origSeg = segments.find((s) => s.id === segId);
    const origSpan = spans.find((sp) => sp.segment.id === segId);
    if (!canvas || !origSeg || !origSpan) return;

    const rect = canvas.getBoundingClientRect();
    const pxPerSec = rect.width / Math.max(0.5, totalDuration);
    const startX = e.clientX;
    const origTrimS = origSeg.trim_start ?? 0;
    const origTrimE = origSeg.trim_end ?? origSeg.duration;
    const maxDur = origSeg.duration;
    const origSegsSnapshot = segments.map((s) => ({ ...s }));
    const origCapsSnapshot = captionsCustomized
      ? captionItems.map((c) => ({ ...c, words: c.words ? [...c.words] : undefined }))
      : null;

    setIsPlaying(false);
    setSelectedSegId(segId);
    setSelectedTransitionSegId(null);
    setSelectedHookId(null);
    setSelectedCaptionId(null);
    setSelectedShapeId(null);
    setSelectedAudioId(null);

    let lastTrimS = origTrimS;
    let lastTrimE = origTrimE;

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - startX) / Math.max(1, pxPerSec);
      let nextS = origTrimS;
      let nextE = origTrimE;
      if (edge === "left") {
        nextS = Math.max(0, Math.min(origTrimE - 0.3, Number((origTrimS + deltaSec).toFixed(2))));
      } else {
        nextE = Math.max(origTrimS + 0.3, Math.min(maxDur, Number((origTrimE + deltaSec).toFixed(2))));
      }
      lastTrimS = nextS;
      lastTrimE = nextE;

      const updatedSegs = origSegsSnapshot.map((s) =>
        s.id === segId ? { ...s, trim_start: nextS, trim_end: nextE } : s
      );
      segmentsRef.current = updatedSegs;
      setSegments(updatedSegs);
      if (origCapsSnapshot) {
        setCaptionItems(
          realignCaptionsForSegmentChange(origSegsSnapshot, updatedSegs, origCapsSnapshot)
        );
      }

      // Live frame-accurate monitor scrub right to the trimmed edge!
      const nextComputed = computeTimelineSpans(updatedSegs);
      const updatedSpan = nextComputed.spans.find((sp) => sp.segment.id === segId);
      if (updatedSpan) {
        const edgeTimelineT =
          edge === "left" ? updatedSpan.timelineStart + 0.01 : Math.max(updatedSpan.timelineStart, updatedSpan.timelineEnd - 0.04);
        seekToPlayhead(edgeTimelineT, nextComputed.spans);
        const pct = Math.max(2, Math.min(98, (edgeTimelineT / nextComputed.totalDuration) * 100));
        const durLen = Math.max(0.3, nextE - nextS);
        setActiveTrimTip({
          label: `${edge === "left" ? "In" : "Out"} ${formatTimecode(edge === "left" ? nextS : nextE)} · ${durLen.toFixed(1)}s`,
          pct,
        });
      }
    };

    const onUp = () => {
      setActiveTrimTip(null);
      if (edge === "left" && Math.abs(lastTrimS - origTrimS) > 0.25 && clip) {
        setSegments((prev) =>
          prev.map((s) => {
            if (s.id !== segId) return s;
            if (s.kind === "main") {
              return {
                ...s,
                thumb_url: `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?t=${Math.min(s.duration - 0.1, lastTrimS + 0.2).toFixed(1)}&thumb_w=180`,
              };
            }
            if (s.kind === "source_range" && s.source_video_slug) {
              return {
                ...s,
                thumb_url: `/api/jobs/${encodeURIComponent(s.source_video_slug)}/source-frame?t=${lastTrimS.toFixed(1)}&thumb_w=180`,
              };
            }
            return s;
          })
        );
      }
      void lastTrimE;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function startVideoBlockPointer(e: React.PointerEvent, sp: ComputedTimelineSpan) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const canvas = timelineCanvasRef.current;
    if (!canvas) return;

    const origRect = canvas.getBoundingClientRect();
    const origTotalDur = Math.max(0.5, totalDuration);
    const origPxPerSec = Math.max(1, origRect.width / origTotalDur);
    const origSpans = spans;
    const origGap = Math.max(0, sp.segment.gap_before ?? 0);
    const origPrevEnd = sp.index > 0 ? origSpans[sp.index - 1].timelineEnd : 0;
    const origSegsSnapshot = segmentsRef.current.map((s) => ({ ...s }));
    const origCapsSnapshot = captionsCustomized
      ? captionItems.map((c) => ({ ...c, words: c.words ? [...c.words] : undefined }))
      : null;

    const startX = e.clientX;
    let mode: "idle" | "gap" | "reorder" = "idle";
    let currentDropIdx = sp.index;

    const computeDropIndex = (clientX: number): number => {
      if (origRect.width <= 0) return sp.index;
      const ratio = Math.max(0, Math.min(1, (clientX - origRect.left) / origRect.width));
      const t = ratio * origTotalDur;
      for (let i = 0; i < origSpans.length; i++) {
        const mid = 0.5 * (origSpans[i].timelineStart + origSpans[i].timelineEnd);
        if (t < mid) return i;
      }
      return origSpans.length;
    };

    const onMove = (ev: PointerEvent) => {
      const dxPx = ev.clientX - startX;
      if (mode === "idle" && Math.abs(dxPx) > 6) {
        setIsPlaying(false);
        mode = "gap";
      }
      if (mode === "idle") return;

      const deltaSec = dxPx / origPxPerSec;

      // When multiple clips exist, check if the pointer crossed past a neighbor clip's midpoint to reorder
      if (origSegsSnapshot.length > 1) {
        const dropIdx = computeDropIndex(ev.clientX);
        const crossedLeft = sp.index > 0 && origGap + deltaSec < -0.15 && dropIdx < sp.index;
        const nextSp = sp.index < origSpans.length - 1 ? origSpans[sp.index + 1] : null;
        const ptrSec = ((ev.clientX - origRect.left) / Math.max(1, origRect.width)) * origTotalDur;
        const crossedRight =
          nextSp !== null &&
          ptrSec > nextSp.timelineStart + nextSp.effectiveDuration * 0.55 &&
          dropIdx > sp.index + 1;

        if (crossedLeft || crossedRight) {
          if (mode !== "reorder") {
            // Restore original gap layout cleanly while previewing reorder insertion bar
            segmentsRef.current = origSegsSnapshot;
            setSegments(origSegsSnapshot);
            if (origCapsSnapshot) setCaptionItems(origCapsSnapshot);
            setActiveTrimTip(null);
          }
          mode = "reorder";
          currentDropIdx = dropIdx;
          setDragReorderState({ segId: sp.segment.id, dropIndex: currentDropIdx });
          return;
        }
      }

      // Dead-Air Slide Mode: drag clip right to create empty black screen before it, or left to close the gap!
      if (mode === "reorder") {
        setDragReorderState(null);
      }
      mode = "gap";

      const rawGap = Math.max(0, Math.min(120, origGap + deltaSec));
      const rawStartT = origPrevEnd + rawGap;
      // Snap magnetically onto 0, previous clip edge, playhead, and every beat point!
      const beatAndEdgeTargets = [
        origPrevEnd,
        playhead,
        ...timelineBeats.map((b) => b.timelineTime),
      ];
      let snappedStartT = rawStartT;
      if (!ev.altKey) {
        const thresh = 8 / origPxPerSec;
        let bestDist = thresh;
        for (const target of beatAndEdgeTargets) {
          const d = Math.abs(rawStartT - target);
          if (d < bestDist) {
            bestDist = d;
            snappedStartT = target;
          }
        }
      }
      const nextGap = Math.max(0, Number((snappedStartT - origPrevEnd).toFixed(2)));
      const cleanGap = nextGap < 0.04 ? 0 : nextGap;

      const updatedSegs = origSegsSnapshot.map((s) =>
        s.id === sp.segment.id ? { ...s, gap_before: cleanGap } : s
      );
      segmentsRef.current = updatedSegs;
      setSegments(updatedSegs);
      if (origCapsSnapshot) {
        setCaptionItems(
          realignCaptionsForSegmentChange(origSegsSnapshot, updatedSegs, origCapsSnapshot)
        );
      }

      const nextComputed = computeTimelineSpans(updatedSegs);
      const updatedSpan = nextComputed.spans.find((x) => x.segment.id === sp.segment.id);
      if (updatedSpan) {
        const pct = Math.max(
          2,
          Math.min(98, (updatedSpan.timelineStart / nextComputed.totalDuration) * 100)
        );
        setActiveTrimTip({
          label:
            cleanGap > 0
              ? `Dead Air ${cleanGap.toFixed(1)}s · Starts @ ${formatTimecode(updatedSpan.timelineStart)}`
              : `No Dead Air · Starts @ ${formatTimecode(updatedSpan.timelineStart)}`,
          pct,
        });
      }
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setActiveTrimTip(null);

      if (mode === "reorder") {
        setDragReorderState(null);
        const prev = segmentsRef.current;
        const fromIdx = prev.findIndex((s) => s.id === sp.segment.id);
        if (fromIdx >= 0 && currentDropIdx !== fromIdx && currentDropIdx !== fromIdx + 1) {
          const next = [...prev];
          const [moved] = next.splice(fromIdx, 1);
          const insertAt = currentDropIdx > fromIdx ? currentDropIdx - 1 : currentDropIdx;
          next.splice(Math.max(0, Math.min(next.length, insertAt)), 0, moved);
          applySegmentsWithStickyCaptions(next);
        }
        setSelectedSegId(sp.segment.id);
        setSelectedTransitionSegId(null);
        setSelectedHookId(null);
        setSelectedCaptionId(null);
        setSelectedShapeId(null);
        setSelectedAudioId(null);
      } else if (mode === "gap") {
        setSelectedSegId(sp.segment.id);
        setSelectedTransitionSegId(null);
        setSelectedHookId(null);
        setSelectedCaptionId(null);
        setSelectedShapeId(null);
        setSelectedAudioId(null);
      } else {
        // Crisp single click: select clip & scrub playhead to exact clicked second!
        setSelectedSegId(sp.segment.id);
        setSelectedTransitionSegId(null);
        setSelectedHookId(null);
        setSelectedCaptionId(null);
        setSelectedShapeId(null);
        setSelectedAudioId(null);
        const rect = canvas.getBoundingClientRect();
        if (rect.width > 0) {
          const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
          seekToPlayhead(ratio * totalDuration);
        }
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // Hook Banner CRUD & Drag/Trim Handlers
  function addHookBannerAt(atSec: number, initialText?: string) {
    const startT = Math.max(0, Math.min(Math.max(0, totalDuration - 0.5), Number(atSec.toFixed(2))));
    const endT = Math.min(totalDuration, Number((startT + Math.min(4.0, Math.max(1.2, totalDuration - startT))).toFixed(2)));
    const newItem: HookTrackItem = {
      id: `hook_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      text: initialText || hookText.trim() || title.trim() || "New Hook Banner",
      start_seconds: startT,
      end_seconds: Math.max(startT + 0.4, endT),
      style: hookStyle || "pill",
      y: hookY,
      scale: hookScale,
    };
    setHookItems((prev) => [...prev, newItem]);
    setHookEnabled(true);
    setSelectedHookId(newItem.id);
    setSelectedCaptionId(null);
    setSelectedTransitionSegId(null);
    setActiveTab("overlays");
    setIsPlaying(false);
    seekToPlayhead(startT + 0.05);
  }

  function updateHookBanner(id: string, patch: Partial<HookTrackItem>) {
    setHookItems((prev) =>
      prev.map((h) => {
        if (h.id !== id) return h;
        const next = { ...h, ...patch };
        if (next.end_seconds < next.start_seconds + 0.25) {
          next.end_seconds = Number((next.start_seconds + 0.25).toFixed(2));
        }
        return next;
      })
    );
    if (patch.text !== undefined) setHookText(patch.text);
    if (patch.style !== undefined) setHookStyle(patch.style);
    if (patch.y !== undefined) setHookY(patch.y);
    if (patch.scale !== undefined) setHookScale(patch.scale);
  }

  function deleteHookBanner(id: string) {
    setHookItems((prev) => {
      const next = prev.filter((h) => h.id !== id);
      if (next.length === 0) setHookEnabled(false);
      return next;
    });
    if (selectedHookId === id) setSelectedHookId(null);
  }

  function startHookItemDrag(
    e: React.PointerEvent,
    item: HookTrackItem,
    mode: "move" | "left" | "right"
  ) {
    e.preventDefault();
    e.stopPropagation();
    const canvas = timelineCanvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const pxPerSec = rect.width / Math.max(0.5, totalDuration);
    const startX = e.clientX;
    const origS = item.start_seconds;
    const origE = item.end_seconds;
    const dur = Math.max(0.25, origE - origS);

    setIsPlaying(false);
    setSelectedHookId(item.id);
    setSelectedCaptionId(null);
    setSelectedShapeId(null);
    setSelectedAudioId(null);
    setSelectedTransitionSegId(null);

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - startX) / Math.max(1, pxPerSec);
      let nextS = origS;
      let nextE = origE;
      if (mode === "move") {
        const rawS = Math.max(0, Math.min(totalDuration - dur, origS + deltaSec));
        const snappedS = snapTime(rawS, pxPerSec, ev.altKey);
        const snappedE = snapTime(rawS + dur, pxPerSec, ev.altKey);
        if (Math.abs(snappedS - rawS) <= Math.abs(snappedE - (rawS + dur))) {
          nextS = Math.max(0, Math.min(totalDuration - dur, snappedS));
        } else {
          nextS = Math.max(0, Math.min(totalDuration - dur, snappedE - dur));
        }
        nextE = Math.min(totalDuration, nextS + dur);
      } else if (mode === "left") {
        const rawS = Math.max(0, Math.min(origE - 0.25, origS + deltaSec));
        nextS = Math.max(0, Math.min(origE - 0.25, snapTime(rawS, pxPerSec, ev.altKey)));
      } else {
        const rawE = Math.max(origS + 0.25, Math.min(totalDuration, origE + deltaSec));
        nextE = Math.max(origS + 0.25, Math.min(totalDuration, snapTime(rawE, pxPerSec, ev.altKey)));
      }
      nextS = Number(nextS.toFixed(2));
      nextE = Number(nextE.toFixed(2));

      setHookItems((prev) =>
        prev.map((h) => (h.id === item.id ? { ...h, start_seconds: nextS, end_seconds: nextE } : h))
      );
      const tipTime = mode === "right" ? nextE : nextS;
      setActiveTrimTip({
        label: `Hook ${formatTimecode(nextS)}–${formatTimecode(nextE)} (${(nextE - nextS).toFixed(1)}s)`,
        pct: Math.max(2, Math.min(98, (tipTime / totalDuration) * 100)),
      });
    };

    const onUp = () => {
      setActiveTrimTip(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // Caption Block CRUD & Drag/Trim Handlers
  function ensureCustomCaptions(): CaptionTrackItem[] {
    if (captionsCustomized) return captionItems;
    const materialized = autoCaptionItems.map((c) => ({ ...c, words: c.words ? [...c.words] : undefined }));
    setCaptionItems(materialized);
    setCaptionsCustomized(true);
    return materialized;
  }

  function addCaptionBlockAt(atSec: number) {
    const base = ensureCustomCaptions();
    const startT = Math.max(0, Math.min(Math.max(0, totalDuration - 0.4), Number(atSec.toFixed(2))));
    const endT = Math.min(totalDuration, Number((startT + Math.min(2.5, Math.max(0.8, totalDuration - startT))).toFixed(2)));
    const midT = 0.5 * (startT + endT);
    const ownerSpan =
      spans.find((sp) => midT >= sp.timelineStart - 0.04 && midT <= sp.timelineEnd + 0.04) ??
      activeSpan ??
      spans[0];
    const newItem: CaptionTrackItem = {
      id: `cap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      text: "New Caption",
      start_seconds: startT,
      end_seconds: Math.max(startT + 0.3, endT),
      segment_id: ownerSpan?.segment.id ?? null,
    };
    setCaptionItems([...base, newItem].sort((a, b) => a.start_seconds - b.start_seconds));
    setCaptionEnabled(true);
    setSelectedCaptionId(newItem.id);
    setSelectedHookId(null);
    setSelectedTransitionSegId(null);
    setActiveTab("overlays");
    setIsPlaying(false);
    seekToPlayhead(startT + 0.05);
  }

  function updateCaptionBlock(id: string, patch: Partial<CaptionTrackItem>) {
    const base = ensureCustomCaptions();
    setCaptionItems(
      base.map((c) => {
        if (c.id !== id) return c;
        let updated = { ...c, ...patch };
        if (patch.text !== undefined && patch.text.trim() !== c.text.trim()) {
          // Text changed -> clear stale Whisper word timings so words evenly highlight
          updated = { ...updated, words: undefined };
        }
        if (patch.start_seconds !== undefined || patch.end_seconds !== undefined) {
          updated = remapCaptionItemWords(
            updated,
            updated.start_seconds,
            Math.max(updated.start_seconds + 0.2, updated.end_seconds)
          );
        }
        return updated;
      })
    );
  }

  function deleteCaptionBlock(id: string) {
    const base = ensureCustomCaptions();
    setCaptionItems(base.filter((c) => c.id !== id));
    if (selectedCaptionId === id) setSelectedCaptionId(null);
  }

  function resetCaptionsToAutoSync() {
    setCaptionsCustomized(false);
    setCaptionItems([]);
    setSelectedCaptionId(null);
  }

  function startCaptionItemDrag(
    e: React.PointerEvent,
    item: CaptionTrackItem,
    mode: "move" | "left" | "right"
  ) {
    e.preventDefault();
    e.stopPropagation();
    const canvas = timelineCanvasRef.current;
    if (!canvas) return;

    const baseList = ensureCustomCaptions();
    const rect = canvas.getBoundingClientRect();
    const pxPerSec = rect.width / Math.max(0.5, totalDuration);
    const startX = e.clientX;
    const origS = item.start_seconds;
    const origE = item.end_seconds;
    const dur = Math.max(0.2, origE - origS);

    setIsPlaying(false);
    setSelectedCaptionId(item.id);
    setSelectedHookId(null);
    setSelectedShapeId(null);
    setSelectedAudioId(null);
    setSelectedTransitionSegId(null);

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - startX) / Math.max(1, pxPerSec);
      let nextS = origS;
      let nextE = origE;
      if (mode === "move") {
        const rawS = Math.max(0, Math.min(totalDuration - dur, origS + deltaSec));
        const snappedS = snapTime(rawS, pxPerSec, ev.altKey);
        const snappedE = snapTime(rawS + dur, pxPerSec, ev.altKey);
        if (Math.abs(snappedS - rawS) <= Math.abs(snappedE - (rawS + dur))) {
          nextS = Math.max(0, Math.min(totalDuration - dur, snappedS));
        } else {
          nextS = Math.max(0, Math.min(totalDuration - dur, snappedE - dur));
        }
        nextE = Math.min(totalDuration, nextS + dur);
      } else if (mode === "left") {
        const rawS = Math.max(0, Math.min(origE - 0.2, origS + deltaSec));
        nextS = Math.max(0, Math.min(origE - 0.2, snapTime(rawS, pxPerSec, ev.altKey)));
      } else {
        const rawE = Math.max(origS + 0.2, Math.min(totalDuration, origE + deltaSec));
        nextE = Math.max(origS + 0.2, Math.min(totalDuration, snapTime(rawE, pxPerSec, ev.altKey)));
      }
      nextS = Number(nextS.toFixed(2));
      nextE = Number(nextE.toFixed(2));

      const midT = 0.5 * (nextS + nextE);
      const dropSpan =
        spans.find((sp) => midT >= sp.timelineStart - 0.04 && midT <= sp.timelineEnd + 0.04) ??
        spans[0];
      setCaptionItems(
        baseList.map((c) =>
          c.id === item.id
            ? {
                ...remapCaptionItemWords(item, nextS, nextE),
                segment_id: dropSpan?.segment.id ?? item.segment_id ?? null,
              }
            : c
        )
      );
      const tipTime = mode === "right" ? nextE : nextS;
      setActiveTrimTip({
        label: `Cap ${formatTimecode(nextS)}–${formatTimecode(nextE)} (${(nextE - nextS).toFixed(1)}s)`,
        pct: Math.max(2, Math.min(98, (tipTime / totalDuration) * 100)),
      });
    };

    const onUp = () => {
      setActiveTrimTip(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // External Music Upload & Drag/Trim Handlers
  async function handleAudioFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !clip) return;

    setUploadingAudio(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(
        `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/audio`,
        { method: "POST", body: form }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Audio upload failed (${res.status})`);
      }
      const data = await res.json();
      if (data.audio) {
        const raw = data.audio as AudioTrackItem;
        const startT = playhead < totalDuration - 0.5 ? Number(playhead.toFixed(2)) : 0;
        const endT = Number(Math.min(totalDuration, startT + raw.duration).toFixed(2));
        const placed: AudioTrackItem = {
          ...raw,
          start_seconds: startT,
          end_seconds: Math.max(startT + 0.5, endT),
        };
        setAudioItems((prev) => [...prev, placed]);
        setSelectedAudioId(placed.id);
        setSelectedHookId(null);
        setSelectedCaptionId(null);
        setSelectedTransitionSegId(null);
        setIsPlaying(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to upload external music.");
    } finally {
      setUploadingAudio(false);
    }
  }

  function updateAudioItem(id: string, patch: Partial<AudioTrackItem>) {
    setAudioItems((prev) =>
      prev.map((a) => {
        if (a.id !== id) return a;
        const next = { ...a, ...patch };
        if (next.end_seconds < next.start_seconds + 0.3) {
          next.end_seconds = Number((next.start_seconds + 0.3).toFixed(2));
        }
        return next;
      })
    );
  }

  function deleteAudioItem(id: string) {
    setAudioItems((prev) => prev.filter((a) => a.id !== id));
    if (selectedAudioId === id) setSelectedAudioId(null);
  }

  // Beat Point Markers (stored in audio-local seconds so beats stay glued to the waveform!)
  function toggleBeatAtPlayhead(targetAudioId?: string) {
    const ph = playheadRef.current;
    const target =
      (targetAudioId ? audioItems.find((a) => a.id === targetAudioId) : null) ??
      (selectedAudioId ? audioItems.find((a) => a.id === selectedAudioId) : null) ??
      audioItems.find((a) => ph >= a.start_seconds - 0.05 && ph <= a.end_seconds + 0.05) ??
      audioItems[0] ??
      null;
    if (!target) return;

    const audioLocalT = Number(
      Math.max(
        0,
        Math.min(target.duration, target.trim_start + (ph - target.start_seconds))
      ).toFixed(3)
    );
    setAudioItems((prev) =>
      prev.map((a) => {
        if (a.id !== target.id) return a;
        const cur = Array.isArray(a.beats) ? [...a.beats] : [];
        const existingIdx = cur.findIndex((b) => Math.abs(b - audioLocalT) <= 0.12);
        if (existingIdx >= 0) {
          cur.splice(existingIdx, 1);
        } else {
          cur.push(audioLocalT);
          cur.sort((x, y) => x - y);
        }
        return { ...a, beats: cur };
      })
    );
  }

  function removeBeatPoint(audioId: string, audioTime: number) {
    setAudioItems((prev) =>
      prev.map((a) => {
        if (a.id !== audioId) return a;
        return {
          ...a,
          beats: (a.beats || []).filter((b) => Math.abs(b - audioTime) > 0.04),
        };
      })
    );
  }

  function clearBeatsForAudio(audioId: string) {
    setAudioItems((prev) =>
      prev.map((a) => (a.id === audioId ? { ...a, beats: [] } : a))
    );
  }

  async function autoDetectBeatsForAudio(audioId: string) {
    const target = audioItems.find((a) => a.id === audioId);
    if (!target || !target.media_url) return;
    setDetectingBeatsId(audioId);
    try {
      let wf: AudioWaveformData | null = waveformsByUrl[target.media_url] ?? null;
      if (!wf) {
        wf = await loadAudioWaveform(target.media_url);
        if (wf) {
          const url = target.media_url;
          setWaveformsByUrl((prev) => (prev[url] ? prev : { ...prev, [url]: wf! }));
        }
      }
      if (!wf) return;
      const detected = detectBeatPoints(wf, 0.42, 1.28);
      setAudioItems((prev) =>
        prev.map((a) => (a.id === audioId ? { ...a, beats: detected } : a))
      );
    } finally {
      setDetectingBeatsId((cur) => (cur === audioId ? null : cur));
    }
  }

  function startAudioItemDrag(
    e: React.PointerEvent,
    item: AudioTrackItem,
    mode: "move" | "left" | "right"
  ) {
    e.preventDefault();
    e.stopPropagation();
    const canvas = timelineCanvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const pxPerSec = rect.width / Math.max(0.5, totalDuration);
    const startX = e.clientX;
    const origS = item.start_seconds;
    const origE = item.end_seconds;
    const spanDur = Math.max(0.3, origE - origS);
    const maxAudioSpan = Math.max(0.3, item.duration - item.trim_start);

    setIsPlaying(false);
    setSelectedAudioId(item.id);
    setSelectedHookId(null);
    setSelectedCaptionId(null);
    setSelectedTransitionSegId(null);

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - startX) / Math.max(1, pxPerSec);
      let nextS = origS;
      let nextE = origE;
      if (mode === "move") {
        const rawS = Math.max(0, Math.min(totalDuration - spanDur, origS + deltaSec));
        const snappedS = snapTime(rawS, pxPerSec, ev.altKey);
        const snappedE = snapTime(rawS + spanDur, pxPerSec, ev.altKey);
        if (Math.abs(snappedS - rawS) <= Math.abs(snappedE - (rawS + spanDur))) {
          nextS = Math.max(0, Math.min(totalDuration - spanDur, snappedS));
        } else {
          nextS = Math.max(0, Math.min(totalDuration - spanDur, snappedE - spanDur));
        }
        nextE = Math.min(totalDuration, nextS + spanDur);
      } else if (mode === "left") {
        const rawS = Math.max(0, Math.min(origE - 0.3, origS + deltaSec));
        nextS = Math.max(0, Math.min(origE - 0.3, snapTime(rawS, pxPerSec, ev.altKey)));
      } else {
        const maxEnd = Math.min(totalDuration, origS + maxAudioSpan);
        const rawE = Math.max(origS + 0.3, Math.min(maxEnd, origE + deltaSec));
        nextE = Math.max(origS + 0.3, Math.min(maxEnd, snapTime(rawE, pxPerSec, ev.altKey)));
      }
      nextS = Number(nextS.toFixed(2));
      nextE = Number(nextE.toFixed(2));

      setAudioItems((prev) =>
        prev.map((a) => (a.id === item.id ? { ...a, start_seconds: nextS, end_seconds: nextE } : a))
      );
      const tipTime = mode === "right" ? nextE : nextS;
      setActiveTrimTip({
        label: `Music ${formatTimecode(nextS)}–${formatTimecode(nextE)} (${(nextE - nextS).toFixed(1)}s)`,
        pct: Math.max(2, Math.min(98, (tipTime / totalDuration) * 100)),
      });
    };

    const onUp = () => {
      setActiveTrimTip(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // Keyframed Shapes CRUD, Direct 9:16 Preview Drag/Resize, Timeline Drag & 1-Click Object Tracking
  function addShapeAt(atSec: number, kind: ShapeKind = "rounded") {
    const startT = Math.max(0, Math.min(Math.max(0, totalDuration - 0.4), Number(atSec.toFixed(2))));
    const segEnd = activeSpan ? activeSpan.timelineEnd : totalDuration;
    const endT = Math.min(
      totalDuration,
      Number(Math.max(startT + 0.6, Math.min(segEnd, startT + 4.0)).toFixed(2))
    );
    const nextIdx = shapeItems.length + 1;
    const newShape: ShapeTrackItem = {
      id: `shape_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      label: `Shape ${nextIdx}`,
      shape: kind,
      start_seconds: startT,
      end_seconds: Math.max(startT + 0.3, endT),
      x: 0.5,
      y: 0.46,
      width: 0.3,
      height: 0.12,
      color: "#181715",
      opacity: 0.92,
      border_color: "#FFFFFF",
      border_width: 0,
      corner_radius: 0.22,
      keyframes: [],
    };
    setShapeItems((prev) => [...prev, newShape]);
    setSelectedShapeId(newShape.id);
    setSelectedHookId(null);
    setSelectedCaptionId(null);
    setSelectedAudioId(null);
    setSelectedTransitionSegId(null);
    setTrackStatusMsg(null);
    setIsPlaying(false);
    seekToPlayhead(startT + 0.02);
  }

  function updateShapeItem(id: string, patch: Partial<ShapeTrackItem>) {
    setShapeItems((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        const next = { ...s, ...patch };
        if (next.end_seconds < next.start_seconds + 0.25) {
          next.end_seconds = Number((next.start_seconds + 0.25).toFixed(2));
        }
        return next;
      })
    );
  }

  function deleteShapeItem(id: string) {
    setShapeItems((prev) => prev.filter((s) => s.id !== id));
    if (selectedShapeId === id) {
      setSelectedShapeId(null);
      setTrackStatusMsg(null);
    }
  }

  function addShapeKeyframeAtPlayhead(shapeId: string) {
    setShapeItems((prev) =>
      prev.map((s) => {
        if (s.id !== shapeId) return s;
        const clampedT = Math.max(s.start_seconds, Math.min(s.end_seconds, playhead));
        const cur = interpolateShapeAtTime(s, clampedT) ?? {
          x: s.x,
          y: s.y,
          width: s.width,
          height: s.height,
        };
        return upsertShapeKeyframe(s, { t: clampedT, ...cur });
      })
    );
  }

  function removeShapeKeyframeAtPlayhead(shapeId: string) {
    setShapeItems((prev) =>
      prev.map((s) => {
        if (s.id !== shapeId) return s;
        const next = s.keyframes.filter((k) => Math.abs(k.t - playhead) > 0.12);
        return { ...s, keyframes: next };
      })
    );
  }

  function jumpToShapeKeyframe(item: ShapeTrackItem, dir: -1 | 1) {
    if (!item.keyframes.length) return;
    const sorted = [...item.keyframes].sort((a, b) => a.t - b.t);
    if (dir < 0) {
      const prevKf = [...sorted].reverse().find((k) => k.t < playhead - 0.06);
      if (prevKf) seekToPlayhead(prevKf.t);
    } else {
      const nextKf = sorted.find((k) => k.t > playhead + 0.06);
      if (nextKf) seekToPlayhead(nextKf.t);
    }
  }

  function startShapePreviewDrag(
    e: React.PointerEvent,
    item: ShapeTrackItem,
    mode: "move" | "nw" | "ne" | "sw" | "se"
  ) {
    e.preventDefault();
    e.stopPropagation();
    const box = previewContainerRef.current;
    if (!box) return;

    const rect = box.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    setIsPlaying(false);
    setSelectedShapeId(item.id);
    setSelectedHookId(null);
    setSelectedCaptionId(null);
    setSelectedAudioId(null);
    setSelectedTransitionSegId(null);

    const startX = e.clientX;
    const startY = e.clientY;
    const anchorT = Math.max(item.start_seconds, Math.min(item.end_seconds, playhead));
    const initGeom = interpolateShapeAtTime(item, anchorT) ?? {
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
    };
    const origLeft = initGeom.x - initGeom.width * 0.5;
    const origRight = initGeom.x + initGeom.width * 0.5;
    const origTop = initGeom.y - initGeom.height * 0.5;
    const origBottom = initGeom.y + initGeom.height * 0.5;
    const hasKeyframes = item.keyframes.length > 0;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / rect.width;
      const dy = (ev.clientY - startY) / rect.height;
      let nx = initGeom.x;
      let ny = initGeom.y;
      let nw = initGeom.width;
      let nh = initGeom.height;

      if (mode === "move") {
        nx = Math.max(0.02, Math.min(0.98, initGeom.x + dx));
        ny = Math.max(0.02, Math.min(0.98, initGeom.y + dy));
      } else {
        let l = origLeft;
        let r = origRight;
        let t = origTop;
        let b = origBottom;
        if (mode === "nw" || mode === "sw") l = Math.max(0.0, Math.min(r - 0.04, origLeft + dx));
        if (mode === "ne" || mode === "se") r = Math.min(1.0, Math.max(l + 0.04, origRight + dx));
        if (mode === "nw" || mode === "ne") t = Math.max(0.0, Math.min(b - 0.03, origTop + dy));
        if (mode === "sw" || mode === "se") b = Math.min(1.0, Math.max(t + 0.03, origBottom + dy));
        nw = Math.max(0.04, Math.min(1.0, r - l));
        nh = Math.max(0.03, Math.min(1.0, b - t));
        nx = l + nw * 0.5;
        ny = t + nh * 0.5;
      }

      setShapeItems((prev) =>
        prev.map((s) => {
          if (s.id !== item.id) return s;
          if (hasKeyframes) {
            return upsertShapeKeyframe(s, { t: anchorT, x: nx, y: ny, width: nw, height: nh });
          }
          return {
            ...s,
            x: Number(nx.toFixed(4)),
            y: Number(ny.toFixed(4)),
            width: Number(nw.toFixed(4)),
            height: Number(nh.toFixed(4)),
          };
        })
      );
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function startShapeTrackDrag(
    e: React.PointerEvent,
    item: ShapeTrackItem,
    mode: "move" | "left" | "right"
  ) {
    e.preventDefault();
    e.stopPropagation();
    const canvas = timelineCanvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const pxPerSec = rect.width / Math.max(0.5, totalDuration);
    const startX = e.clientX;
    const origS = item.start_seconds;
    const origE = item.end_seconds;
    const origKfs = item.keyframes.map((k) => ({ ...k }));
    const dur = Math.max(0.25, origE - origS);

    setIsPlaying(false);
    setSelectedShapeId(item.id);
    setSelectedHookId(null);
    setSelectedCaptionId(null);
    setSelectedAudioId(null);
    setSelectedTransitionSegId(null);

    const onMove = (ev: PointerEvent) => {
      const deltaSec = (ev.clientX - startX) / Math.max(1, pxPerSec);
      let nextS = origS;
      let nextE = origE;
      let nextKfs = origKfs;
      if (mode === "move") {
        const rawS = Math.max(0, Math.min(totalDuration - dur, origS + deltaSec));
        const snappedS = snapTime(rawS, pxPerSec, ev.altKey);
        nextS = Math.max(0, Math.min(totalDuration - dur, snappedS));
        nextE = Math.min(totalDuration, nextS + dur);
        const shift = nextS - origS;
        nextKfs = origKfs.map((k) => ({ ...k, t: Number(Math.max(0, k.t + shift).toFixed(3)) }));
      } else if (mode === "left") {
        const rawS = Math.max(0, Math.min(origE - 0.25, origS + deltaSec));
        nextS = Math.max(0, Math.min(origE - 0.25, snapTime(rawS, pxPerSec, ev.altKey)));
      } else {
        const rawE = Math.max(origS + 0.25, Math.min(totalDuration, origE + deltaSec));
        nextE = Math.max(origS + 0.25, Math.min(totalDuration, snapTime(rawE, pxPerSec, ev.altKey)));
      }
      nextS = Number(nextS.toFixed(2));
      nextE = Number(nextE.toFixed(2));

      setShapeItems((prev) =>
        prev.map((s) =>
          s.id === item.id ? { ...s, start_seconds: nextS, end_seconds: nextE, keyframes: nextKfs } : s
        )
      );
      const tipTime = mode === "right" ? nextE : nextS;
      setActiveTrimTip({
        label: `${item.label} ${formatTimecode(nextS)}–${formatTimecode(nextE)} (${(nextE - nextS).toFixed(1)}s)`,
        pct: Math.max(2, Math.min(98, (tipTime / totalDuration) * 100)),
      });
    };

    const onUp = () => {
      setActiveTrimTip(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  async function handleTrackSelectedShape(
    item: ShapeTrackItem,
    trackMode: TrackMode = "object",
    anchorOffset: TrackAnchorOffset = "center"
  ) {
    if (!clip || !activeSpan) return;
    setIsPlaying(false);
    setTrackingShapeId(item.id);
    setTrackStatusMsg(null);
    setError(null);

    const anchorT = Math.max(
      activeSpan.timelineStart,
      Math.min(activeSpan.timelineEnd, Math.max(item.start_seconds, Math.min(item.end_seconds, playhead)))
    );
    const curGeom = interpolateShapeAtTime(item, anchorT) ?? {
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
    };
    const seg = activeSpan.segment;
    const isMain = seg.kind === "main";

    try {
      const res = await fetch(
        `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/track-shape`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            anchor_time: anchorT,
            start_seconds: item.start_seconds,
            end_seconds: item.end_seconds,
            x: curGeom.x,
            y: curGeom.y,
            width: curGeom.width,
            height: curGeom.height,
            segment_kind: seg.kind,
            segment_source_filename: seg.source_filename ?? null,
            segment_source_video_slug: seg.source_video_slug ?? null,
            segment_source_clip_index: seg.source_clip_index ?? null,
            segment_trim_start: seg.trim_start ?? 0,
            segment_trim_end: seg.trim_end ?? seg.duration,
            segment_timeline_start: activeSpan.timelineStart,
            segment_timeline_end: activeSpan.timelineEnd,
            segment_fit_mode: seg.fit_mode || "cover",
            layout_mode: layoutMode,
            crop_zoom: isMain ? cropZoom : (seg.crop_zoom ?? (seg.fit_mode === "contain" ? 0.32 : 1.0)),
            crop_x: isMain ? cropX : (seg.crop_x ?? 0),
            crop_y: isMain ? cropY : (seg.crop_y ?? 0),
            split_ratio: splitRatio,
            face_x: faceX,
            face_y: faceY,
            face_zoom: faceZoom,
            game_x: gameX,
            game_y: gameY,
            game_zoom: gameZoom,
            track_mode: trackMode,
            auto_detect_head: trackMode === "head",
            anchor_offset: trackMode === "head" ? anchorOffset : "center",
          }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Tracking failed (${res.status})`);
      }
      const data = await res.json();
      const kfs: ShapeKeyframe[] = Array.isArray(data.keyframes) ? data.keyframes : [];
      if (kfs.length > 0) {
        updateShapeItem(item.id, { keyframes: kfs });
        const pct = Math.round((Number(data.confidence) || 0) * 100);
        const secLabel = ((Number(data.elapsed_ms) || 0) / 1000).toFixed(2);
        setTrackStatusMsg(
          `${trackMode === "head" ? "Head" : "Area"} tracked · ${kfs.length} keyframes (${pct}% lock · ${secLabel}s)`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Tracking failed.");
    } finally {
      setTrackingShapeId(null);
    }
  }

  // Universal Keyframe CRUD for Hook Banners & Caption Blocks
  function addHookKeyframeAtPlayhead(hookId: string) {
    setHookItems((prev) =>
      prev.map((h) => {
        if (h.id !== hookId) return h;
        const clampedT = Math.max(h.start_seconds, Math.min(h.end_seconds, playhead));
        const cur = interpolateOverlayAtTime(
          h.start_seconds,
          h.end_seconds,
          h.x ?? 0.5,
          h.y,
          h.scale,
          h.keyframes,
          clampedT
        ) ?? { x: h.x ?? 0.5, y: h.y, scale: h.scale };
        return {
          ...h,
          x: cur.x,
          y: cur.y,
          scale: cur.scale,
          keyframes: upsertOverlayKeyframe(h.keyframes, { t: clampedT, ...cur }),
        };
      })
    );
  }

  function removeHookKeyframeAtPlayhead(hookId: string) {
    setHookItems((prev) =>
      prev.map((h) =>
        h.id === hookId
          ? { ...h, keyframes: (h.keyframes || []).filter((k) => Math.abs(k.t - playhead) > 0.12) }
          : h
      )
    );
  }

  function jumpToHookKeyframe(item: HookTrackItem, dir: -1 | 1) {
    const kfs = item.keyframes || [];
    if (!kfs.length) return;
    const sorted = [...kfs].sort((a, b) => a.t - b.t);
    if (dir < 0) {
      const prevKf = [...sorted].reverse().find((k) => k.t < playhead - 0.06);
      if (prevKf) seekToPlayhead(prevKf.t);
    } else {
      const nextKf = sorted.find((k) => k.t > playhead + 0.06);
      if (nextKf) seekToPlayhead(nextKf.t);
    }
  }

  function addCaptionKeyframeAtPlayhead(capId: string) {
    const base = ensureCustomCaptions();
    const defX = activeCaptionStyle.position_x;
    setCaptionItems(
      base.map((c) => {
        if (c.id !== capId) return c;
        const clampedT = Math.max(c.start_seconds, Math.min(c.end_seconds, playhead));
        const cur = interpolateOverlayAtTime(
          c.start_seconds,
          c.end_seconds,
          c.x ?? defX,
          c.y ?? captionY,
          c.scale ?? captionScale,
          c.keyframes,
          clampedT
        ) ?? { x: c.x ?? defX, y: c.y ?? captionY, scale: c.scale ?? captionScale };
        return {
          ...c,
          x: cur.x,
          y: cur.y,
          scale: cur.scale,
          keyframes: upsertOverlayKeyframe(c.keyframes, { t: clampedT, ...cur }),
        };
      })
    );
  }

  function removeCaptionKeyframeAtPlayhead(capId: string) {
    const base = ensureCustomCaptions();
    setCaptionItems(
      base.map((c) =>
        c.id === capId
          ? { ...c, keyframes: (c.keyframes || []).filter((k) => Math.abs(k.t - playhead) > 0.12) }
          : c
      )
    );
  }

  function jumpToCaptionKeyframe(item: CaptionTrackItem, dir: -1 | 1) {
    const kfs = item.keyframes || [];
    if (!kfs.length) return;
    const sorted = [...kfs].sort((a, b) => a.t - b.t);
    if (dir < 0) {
      const prevKf = [...sorted].reverse().find((k) => k.t < playhead - 0.06);
      if (prevKf) seekToPlayhead(prevKf.t);
    } else {
      const nextKf = sorted.find((k) => k.t > playhead + 0.06);
      if (nextKf) seekToPlayhead(nextKf.t);
    }
  }

  // Unified Object & Head Tracker for Hook Banners, Captions, and All-Captions Head Tracking!
  async function handleTrackOverlayElement(
    kind: "hook" | "caption",
    itemId: string,
    trackMode: TrackMode,
    anchorOffset: TrackAnchorOffset
  ) {
    if (!clip) return;
    const hookTarget = kind === "hook" ? hookItems.find((h) => h.id === itemId) ?? null : null;
    const capTarget =
      kind === "caption" ? displayedCaptionItems.find((c) => c.id === itemId) ?? null : null;
    const targetStart = hookTarget?.start_seconds ?? capTarget?.start_seconds ?? 0;
    const targetEnd = hookTarget?.end_seconds ?? capTarget?.end_seconds ?? totalDuration;
    const midT = 0.5 * (targetStart + targetEnd);
    const spanForItem =
      (activeSpan && playhead >= targetStart - 0.1 && playhead <= targetEnd + 0.1
        ? activeSpan
        : spans.find((sp) => midT >= sp.timelineStart - 0.05 && midT <= sp.timelineEnd + 0.05)) ??
      activeSpan ??
      spans[0];
    if (!spanForItem) return;

    setIsPlaying(false);
    setTrackingOverlayKey(`${kind}:${itemId}`);
    setOverlayTrackStatusMsg(null);
    setError(null);

    const anchorT = Math.max(
      spanForItem.timelineStart,
      Math.min(
        spanForItem.timelineEnd,
        Math.max(targetStart, Math.min(targetEnd, playhead >= targetStart && playhead <= targetEnd ? playhead : targetStart))
      )
    );
    const defX = kind === "hook" ? (hookTarget?.x ?? 0.5) : (capTarget?.x ?? activeCaptionStyle.position_x);
    const defY = kind === "hook" ? (hookTarget?.y ?? hookY) : (capTarget?.y ?? captionY);
    const defScale = kind === "hook" ? (hookTarget?.scale ?? hookScale) : (capTarget?.scale ?? captionScale);
    const curPos = interpolateOverlayAtTime(
      targetStart,
      targetEnd,
      defX,
      defY,
      defScale,
      kind === "hook" ? hookTarget?.keyframes : capTarget?.keyframes,
      anchorT
    ) ?? { x: defX, y: defY, scale: defScale };

    const seg = spanForItem.segment;
    const isMain = seg.kind === "main";

    try {
      const res = await fetch(
        `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/track-shape`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            anchor_time: anchorT,
            start_seconds: targetStart,
            end_seconds: targetEnd,
            x: curPos.x,
            y: curPos.y,
            width: 0.28,
            height: 0.16,
            segment_kind: seg.kind,
            segment_source_filename: seg.source_filename ?? null,
            segment_source_video_slug: seg.source_video_slug ?? null,
            segment_source_clip_index: seg.source_clip_index ?? null,
            segment_trim_start: seg.trim_start ?? 0,
            segment_trim_end: seg.trim_end ?? seg.duration,
            segment_timeline_start: spanForItem.timelineStart,
            segment_timeline_end: spanForItem.timelineEnd,
            segment_fit_mode: seg.fit_mode || "cover",
            layout_mode: layoutMode,
            crop_zoom: isMain ? cropZoom : (seg.crop_zoom ?? (seg.fit_mode === "contain" ? 0.32 : 1.0)),
            crop_x: isMain ? cropX : (seg.crop_x ?? 0),
            crop_y: isMain ? cropY : (seg.crop_y ?? 0),
            split_ratio: splitRatio,
            face_x: faceX,
            face_y: faceY,
            face_zoom: faceZoom,
            game_x: gameX,
            game_y: gameY,
            game_zoom: gameZoom,
            track_mode: trackMode,
            auto_detect_head: trackMode === "head",
            anchor_offset: trackMode === "head" ? anchorOffset : "center",
          }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Tracking failed (${res.status})`);
      }
      const data = await res.json();
      const rawKfs: ShapeKeyframe[] = Array.isArray(data.keyframes) ? data.keyframes : [];
      if (rawKfs.length > 0) {
        const overlayKfs: OverlayKeyframe[] = rawKfs.map((k) => ({
          t: k.t,
          x: k.x,
          y: k.y,
          scale: curPos.scale,
        }));
        if (kind === "hook") {
          updateHookBanner(itemId, {
            x: overlayKfs[0].x,
            y: overlayKfs[0].y,
            keyframes: overlayKfs,
          });
        } else {
          const base = ensureCustomCaptions();
          setCaptionItems(
            base.map((c) =>
              c.id === itemId
                ? { ...c, x: overlayKfs[0].x, y: overlayKfs[0].y, keyframes: overlayKfs }
                : c
            )
          );
        }
        const pct = Math.round((Number(data.confidence) || 0) * 100);
        const secLabel = ((Number(data.elapsed_ms) || 0) / 1000).toFixed(2);
        setOverlayTrackStatusMsg(
          `${trackMode === "head" ? "Head" : "Object"} tracked · ${overlayKfs.length} kf (${pct}% lock · ${secLabel}s)`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Tracking failed.");
    } finally {
      setTrackingOverlayKey(null);
    }
  }

  async function handleTrackAllCaptionsToHead(anchorOffset: TrackAnchorOffset = headTrackAnchor) {
    if (!clip || !activeSpan) return;
    const baseCaps = ensureCustomCaptions();
    if (baseCaps.length === 0) return;

    setIsPlaying(false);
    setTrackingOverlayKey("caption:all");
    setOverlayTrackStatusMsg(null);
    setError(null);

    const seg = activeSpan.segment;
    const isMain = seg.kind === "main";
    try {
      const res = await fetch(
        `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/track-shape`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            anchor_time: Math.max(activeSpan.timelineStart, Math.min(activeSpan.timelineEnd, playhead)),
            start_seconds: activeSpan.timelineStart,
            end_seconds: activeSpan.timelineEnd,
            x: 0.5,
            y: 0.3,
            width: 0.28,
            height: 0.18,
            segment_kind: seg.kind,
            segment_source_filename: seg.source_filename ?? null,
            segment_source_video_slug: seg.source_video_slug ?? null,
            segment_source_clip_index: seg.source_clip_index ?? null,
            segment_trim_start: seg.trim_start ?? 0,
            segment_trim_end: seg.trim_end ?? seg.duration,
            segment_timeline_start: activeSpan.timelineStart,
            segment_timeline_end: activeSpan.timelineEnd,
            segment_fit_mode: seg.fit_mode || "cover",
            layout_mode: layoutMode,
            crop_zoom: isMain ? cropZoom : (seg.crop_zoom ?? (seg.fit_mode === "contain" ? 0.32 : 1.0)),
            crop_x: isMain ? cropX : (seg.crop_x ?? 0),
            crop_y: isMain ? cropY : (seg.crop_y ?? 0),
            split_ratio: splitRatio,
            face_x: faceX,
            face_y: faceY,
            face_zoom: faceZoom,
            game_x: gameX,
            game_y: gameY,
            game_zoom: gameZoom,
            track_mode: "head",
            auto_detect_head: true,
            anchor_offset: anchorOffset,
          }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Head tracking failed (${res.status})`);
      }
      const data = await res.json();
      const rawKfs: ShapeKeyframe[] = Array.isArray(data.keyframes) ? data.keyframes : [];
      if (rawKfs.length === 0) return;

      const sampleHead = (t: number) =>
        interpolateOverlayAtTime(
          activeSpan.timelineStart - 0.5,
          activeSpan.timelineEnd + 0.5,
          rawKfs[0].x,
          rawKfs[0].y,
          captionScale,
          rawKfs.map((k) => ({ t: k.t, x: k.x, y: k.y, scale: captionScale })),
          t
        ) ?? { x: rawKfs[0].x, y: rawKfs[0].y, scale: captionScale };

      let updatedCount = 0;
      setCaptionItems(
        baseCaps.map((c) => {
          const mid = 0.5 * (c.start_seconds + c.end_seconds);
          if (mid < activeSpan.timelineStart - 0.08 || mid > activeSpan.timelineEnd + 0.08) {
            return c;
          }
          updatedCount += 1;
          const sc = c.scale ?? captionScale;
          const inner = rawKfs
            .filter((k) => k.t >= c.start_seconds - 0.05 && k.t <= c.end_seconds + 0.05)
            .map((k) => ({ t: k.t, x: k.x, y: k.y, scale: sc }));
          const startPos = sampleHead(c.start_seconds);
          const endPos = sampleHead(c.end_seconds);
          const merged: OverlayKeyframe[] = [
            { t: Number(c.start_seconds.toFixed(3)), x: Number(startPos.x.toFixed(4)), y: Number(startPos.y.toFixed(4)), scale: sc },
            ...inner,
            { t: Number(c.end_seconds.toFixed(3)), x: Number(endPos.x.toFixed(4)), y: Number(endPos.y.toFixed(4)), scale: sc },
          ].sort((a, b) => a.t - b.t);
          return {
            ...c,
            x: startPos.x,
            y: startPos.y,
            keyframes: merged,
          };
        })
      );
      const secLabel = ((Number(data.elapsed_ms) || 0) / 1000).toFixed(2);
      setOverlayTrackStatusMsg(`Head-tracked ${updatedCount} captions (${secLabel}s)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Head tracking failed.");
    } finally {
      setTrackingOverlayKey(null);
    }
  }

  // Direct 2D (X + Y) Drag on the 9:16 Video Preview for Hook Banners & Captions (auto-updates keyframes!)
  function startPreviewOverlayDrag(
    e: React.PointerEvent,
    kind: "hook" | "caption",
    itemId?: string
  ) {
    e.preventDefault();
    e.stopPropagation();
    const box = previewContainerRef.current;
    if (!box) return;

    if (kind === "hook" && itemId) {
      setSelectedHookId(itemId);
      setSelectedCaptionId(null);
      setSelectedShapeId(null);
      setSelectedAudioId(null);
      setSelectedTransitionSegId(null);
    } else if (kind === "caption" && itemId) {
      setSelectedCaptionId(itemId);
      setSelectedHookId(null);
      setSelectedShapeId(null);
      setSelectedAudioId(null);
      setSelectedTransitionSegId(null);
    }

    const hookSnap = kind === "hook" && itemId ? hookItems.find((h) => h.id === itemId) ?? null : null;
    const capSnap =
      kind === "caption" && itemId
        ? displayedCaptionItems.find((c) => c.id === itemId) ?? null
        : null;
    const hasKfs =
      kind === "hook"
        ? Boolean(hookSnap?.keyframes && hookSnap.keyframes.length > 0)
        : Boolean(capSnap?.keyframes && capSnap.keyframes.length > 0);
    const anchorT =
      kind === "hook" && hookSnap
        ? Math.max(hookSnap.start_seconds, Math.min(hookSnap.end_seconds, playhead))
        : capSnap
          ? Math.max(capSnap.start_seconds, Math.min(capSnap.end_seconds, playhead))
          : playhead;

    const updatePos = (clientX: number, clientY: number) => {
      const rect = box.getBoundingClientRect();
      if (rect.height <= 0 || rect.width <= 0) return;
      const rx = (clientX - rect.left) / rect.width;
      const ry = (clientY - rect.top) / rect.height;
      // Gently snap X to center (0.50) within 3% so centering stays effortless
      const snappedX = Math.abs(rx - 0.5) < 0.03 ? 0.5 : rx;
      const nextX = Number(Math.max(0.08, Math.min(0.92, snappedX)).toFixed(3));

      if (kind === "hook" && itemId) {
        const nextY = Number(Math.max(0.06, Math.min(0.88, ry)).toFixed(3));
        setHookItems((prev) =>
          prev.map((h) => {
            if (h.id !== itemId) return h;
            if (hasKfs) {
              return {
                ...h,
                x: nextX,
                y: nextY,
                keyframes: upsertOverlayKeyframe(h.keyframes, {
                  t: anchorT,
                  x: nextX,
                  y: nextY,
                  scale: h.scale,
                }),
              };
            }
            return { ...h, x: nextX, y: nextY };
          })
        );
        setHookY(nextY);
      } else if (kind === "caption") {
        const nextY = Number(Math.max(0.08, Math.min(0.92, ry)).toFixed(3));
        const targetId = itemId || selectedCaptionId;
        if (targetId && (hasKfs || Math.abs(nextX - 0.5) > 0.01)) {
          const base = ensureCustomCaptions();
          setCaptionItems(
            base.map((c) => {
              if (c.id !== targetId) return c;
              const sc = c.scale ?? captionScale;
              if (hasKfs) {
                return {
                  ...c,
                  x: nextX,
                  y: nextY,
                  keyframes: upsertOverlayKeyframe(c.keyframes, {
                    t: anchorT,
                    x: nextX,
                    y: nextY,
                    scale: sc,
                  }),
                };
              }
              return { ...c, x: nextX, y: nextY };
            })
          );
        } else {
          setCaptionY(nextY);
          if (targetId) {
            updateCaptionBlock(targetId, { x: nextX, y: nextY });
          }
        }
      }
    };

    const onMove = (ev: PointerEvent) => updatePos(ev.clientX, ev.clientY);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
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
    setCropZoom(layoutMode === "wide" ? 0.32 : 1.0);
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
    const mStart = mainSpans[0]?.timelineStart ?? 0;
    const mEnd = mainSpans[mainSpans.length - 1]?.timelineEnd ?? totalDuration;
    if (hookText.trim()) {
      setHookItems([
        {
          id: "hook_main",
          text: hookText.trim(),
          start_seconds: Number(mStart.toFixed(2)),
          end_seconds: Number(Math.max(mStart + 0.5, mEnd).toFixed(2)),
          style: "pill",
          y: 0.14,
          scale: 1.0,
        },
      ]);
    }
    resetCaptionsToAutoSync();
  }

  function startPanelResize(e: React.PointerEvent, panel: "left" | "right" | "bottom") {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = panel === "left" ? leftPaneWidth : rightPaneWidth;
    const origH = bottomPaneHeight;
    setResizingPanel(panel);

    const onMove = (ev: PointerEvent) => {
      if (panel === "left") {
        setLeftPaneWidth(Math.max(196, Math.min(520, Math.round(origW + (ev.clientX - startX)))));
      } else if (panel === "right") {
        setRightPaneWidth(Math.max(240, Math.min(560, Math.round(origW - (ev.clientX - startX)))));
      } else {
        setBottomPaneHeight(Math.max(176, Math.min(540, Math.round(origH - (ev.clientY - startY)))));
      }
    };
    const onUp = () => {
      setResizingPanel(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function startMusicTrackResize(e: React.PointerEvent) {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const origMusicH = musicTrackHeight;
    const origBottomH = bottomPaneHeight;
    setResizingPanel("music");

    const onMove = (ev: PointerEvent) => {
      const dy = startY - ev.clientY;
      const nextMusicH = Math.max(36, Math.min(144, Math.round(origMusicH + dy)));
      setMusicTrackHeight(nextMusicH);
      // Keep the Video track comfortably visible when dragging the waveform taller
      const minBottomForVideo = nextMusicH + 196;
      if (origBottomH < minBottomForVideo) {
        setBottomPaneHeight(Math.min(540, minBottomForVideo));
      }
    };
    const onUp = () => {
      setResizingPanel(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function toggleSegmentMute(segId: string) {
    setSegments((prev) =>
      prev.map((s) => {
        if (s.id !== segId) return s;
        const currentlyMuted = Boolean(s.muted) || (s.volume ?? 1) <= 0.005;
        if (currentlyMuted) {
          return { ...s, muted: false, volume: (s.volume ?? 1) <= 0.005 ? 1.0 : s.volume };
        }
        return { ...s, muted: true };
      })
    );
  }

  function toggleMuteAllSegments() {
    setSegments((prev) => {
      const allMuted = prev.every((s) => Boolean(s.muted) || (s.volume ?? 1) <= 0.005);
      return prev.map((s) =>
        allMuted
          ? { ...s, muted: false, volume: (s.volume ?? 1) <= 0.005 ? 1.0 : s.volume }
          : { ...s, muted: true }
      );
    });
  }

  function applyCornerPreset(corner: FaceCornerPreset) {
    setFaceX(FACE_CORNER_COORDS[corner].x);
    setFaceY(FACE_CORNER_COORDS[corner].y);
  }

  async function handleGenerateThumb(alsoDownload = false) {
    if (!clip) return;
    setGeneratingThumb(true);
    setError(null);
    try {
      const thumbLayoutMode: LayoutMode =
        layoutMode === "split" ? "split" : thumbZoom < 0.995 ? "wide" : "fill";
      const updated = await onGenerateThumbnail(clip, {
        timestamp_seconds: thumbTime,
        text_enabled: thumbTextEnabled,
        text: thumbText.trim(),
        style: thumbStyle,
        text_y: thumbY,
        text_scale: thumbScale,
        enhance_vibrancy: thumbVibrancy,
        layout_mode: thumbLayoutMode,
        crop_zoom: thumbZoom,
        crop_x: thumbCropX,
        crop_y: thumbCropY,
        bg_mode: bgMode,
        bg_color: bgColor,
        bg_blur: bgBlur,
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

  async function handleSaveStudio(e?: React.FormEvent) {
    e?.preventDefault();
    if (!clip) return;
    if (!title.trim()) {
      setError("Clip title cannot be empty.");
      return;
    }
    if (endSec <= startSec + 0.4) {
      setError("End time must be at least 0.4 seconds after start time.");
      return;
    }

    setIsPlaying(false);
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
        crop_zoom: layoutMode === "wide" ? Math.min(cropZoom, 0.98) : cropZoom,
        crop_x: cropX,
        crop_y: cropY,
        bg_mode: bgMode,
        bg_color: bgColor,
        bg_blur: bgBlur,
        split_ratio: splitRatio,
        face_x: faceX,
        face_y: faceY,
        face_zoom: faceZoom,
        game_x: gameX,
        game_y: gameY,
        game_zoom: gameZoom,
        hook_enabled: hookItems.length > 0,
        hook_text: (hookItems[0]?.text ?? hookText).trim(),
        hook_style: hookItems[0]?.style ?? hookStyle,
        hook_y: hookItems[0]?.y ?? hookY,
        hook_scale: hookItems[0]?.scale ?? hookScale,
        caption_enabled: captionEnabled,
        caption_preset: captionPreset,
        caption_position_y: captionY,
        caption_scale: captionScale,
        ...(Object.keys(captionStyleOverride).length > 0
          ? { caption_style: captionStyleOverride }
          : { clear_caption_style: true }),
        timeline_segments: serializeSegmentsForCompare(segments),
        hook_items: serializeHookItemsForCompare(hookItems),
        audio_items: serializeAudioItemsForCompare(audioItems),
        shape_items: serializeShapeItemsForCompare(shapeItems),
        ...(captionsCustomized
          ? { caption_items: serializeCaptionItemsForCompare(captionItems) }
          : { clear_caption_items: true }),
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save clip edits.");
    } finally {
      setSaving(false);
      setCancellingEdit(false);
    }
  }

  const playheadPct = Math.max(0, Math.min(100, (playhead / totalDuration) * 100));
  const insertedCount = segments.filter((s) => s.kind !== "main").length;
  const activeTransitionCount = segments
    .slice(0, -1)
    .filter((s) => s.transition_type && s.transition_type !== "none").length;
  const selectedHookItem = selectedHookId
    ? hookItems.find((h) => h.id === selectedHookId) ?? null
    : null;
  const selectedCaptionItem = selectedCaptionId
    ? displayedCaptionItems.find((c) => c.id === selectedCaptionId) ?? null
    : null;
  const selectedAudioItem = selectedAudioId
    ? audioItems.find((a) => a.id === selectedAudioId) ?? null
    : null;
  const selectedShapeItem = selectedShapeId
    ? shapeItems.find((s) => s.id === selectedShapeId) ?? null
    : null;
  const widePreviewStyle = getWidePreviewStyle(cropZoom, cropX, cropY);
  const thumbIsWideMode = layoutMode !== "split" && (thumbZoom < 0.995 || layoutMode === "wide");
  const thumbWidePreviewStyle = getWidePreviewStyle(
    thumbZoom >= 0.995 ? 0.58 : thumbZoom,
    thumbCropX,
    thumbCropY
  );
  const thumbObjPosX = `${Math.round((0.5 + 0.5 * thumbCropX) * 100)}%`;
  const thumbObjPosY = `${Math.round((0.5 + 0.5 * thumbCropY) * 100)}%`;
  const selectedTransitionIdx = selectedTransitionSegId
    ? spans.findIndex((sp) => sp.segment.id === selectedTransitionSegId)
    : -1;
  const selectedTransitionSpan =
    selectedTransitionIdx >= 0 && selectedTransitionIdx < spans.length - 1
      ? spans[selectedTransitionIdx]
      : null;
  const nextAfterTransitionSpan =
    selectedTransitionIdx >= 0 && selectedTransitionIdx + 1 < spans.length
      ? spans[selectedTransitionIdx + 1]
      : null;

  // Adaptive precise ruler marks based on totalDuration & timelineZoom
  const rulerMarks = (() => {
    const visibleSec = totalDuration / Math.max(1, timelineZoom);
    const stepCandidates = [0.5, 1, 2, 5, 10, 15, 30, 60];
    const step =
      stepCandidates.find((s) => visibleSec / s <= 8) ?? 60;
    const marks: { sec: number; frac: number; label: string }[] = [];
    for (let t = 0; t <= totalDuration - step * 0.25; t += step) {
      marks.push({
        sec: Number(t.toFixed(2)),
        frac: t / totalDuration,
        label: step < 1 ? formatTimecode(t) : formatMmss(t),
      });
    }
    marks.push({
      sec: totalDuration,
      frac: 1,
      label: formatMmss(totalDuration),
    });
    return marks;
  })();

  const sampleCaptionWords = activeCaptionState
    ? activeCaptionState.words.map((w, wi) => ({
        text: applyCaptionTextCase(w.word, activeCaptionStyle.text_case),
        isActive:
          activeCaptionStyle.active_word_highlight && wi === activeCaptionState.activeWordIndex,
      }))
    : null;
  const activeCaptionInterp = activeCaptionState
    ? interpolateOverlayAtTime(
        activeCaptionState.item.start_seconds,
        activeCaptionState.item.end_seconds,
        activeCaptionState.item.x ?? activeCaptionStyle.position_x,
        activeCaptionState.item.y ?? captionY,
        activeCaptionState.item.scale ?? captionScale,
        activeCaptionState.item.keyframes,
        playhead
      )
    : null;
  const activeCaptionEffectiveX = activeCaptionInterp?.x ?? activeCaptionStyle.position_x;
  const activeCaptionEffectiveY = activeCaptionInterp?.y ?? activeCaptionState?.item.y ?? captionY;
  const activeCaptionEffectiveScale =
    activeCaptionInterp?.scale ?? activeCaptionState?.item.scale ?? captionScale;
  const activeCaptionPreviewPx = Math.round(14 * activeCaptionEffectiveScale * 10) / 10;

  const studioWorkspace = (
    <>
        {/* Hidden local video uploader for + Add Clip */}
        <input
          ref={uploadInputRef}
          type="file"
          accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v"
          className="hidden"
          onChange={handleFileSelected}
        />
        {/* Hidden external music uploader for + Music */}
        <input
          ref={audioUploadInputRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.webm,.opus"
          className="hidden"
          onChange={handleAudioFileSelected}
        />
        {/* Live synchronized hidden <audio> elements for external music tracks */}
        {audioItems.map((aItem) =>
          aItem.media_url ? (
            <audio
              key={aItem.id}
              ref={(el) => {
                audioElRefs.current[aItem.id] = el;
              }}
              src={aItem.media_url}
              preload="auto"
              className="hidden"
            />
          ) : null
        )}

        {/* ============================================================
            1. TOP CAPCUT STUDIO HEADER BAR
           ============================================================ */}
        <header className="h-14 px-4 border-b border-border bg-card/85 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Badge variant="default" className="text-[11px] font-semibold px-2.5 py-0.5 rounded-lg shrink-0">
              #{String(clip.index).padStart(2, "0")}
            </Badge>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={saving}
              aria-label="Clip Title"
              placeholder="Enter clip title..."
              title="Click to rename clip title"
              className="bg-transparent border border-transparent hover:border-border focus:border-primary/50 focus:bg-secondary/60 text-sm font-semibold tracking-[-0.02em] text-foreground focus:outline-none rounded-lg px-2.5 py-1 min-w-[160px] max-w-[380px] truncate transition-colors"
            />
            <Badge variant="secondary" className="hidden sm:inline-flex text-[10.5px] font-medium gap-1 shrink-0">
              <Zap className="h-3 w-3" />
              Zero-Render Studio
            </Badge>
            <span className="hidden md:inline text-[11px] text-muted-foreground tabular-nums shrink-0">
              {segments.length} {segments.length === 1 ? "clip" : "clips"} · {formatTimecode(totalDuration)}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {error && (
              <span className="hidden xl:inline-flex items-center gap-1.5 text-[11px] text-destructive bg-destructive/10 border border-destructive/25 rounded-lg px-2.5 py-1 max-w-[260px] truncate">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {error}
              </span>
            )}

            {/* Undo / Redo / Revert All History Controls */}
            <div className="flex items-center gap-0.5 rounded-xl border border-border bg-secondary/45 p-0.5 mr-1">
              <button
                type="button"
                onClick={handleUndo}
                disabled={!historyMeta.canUndo || saving}
                title="Undo last edit (Ctrl+Z)"
                className="h-7 w-7 rounded-lg flex items-center justify-center text-foreground/85 hover:bg-card hover:text-foreground disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-colors"
              >
                <Undo2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={!historyMeta.canRedo || saving}
                title="Redo (Ctrl+Y / Ctrl+Shift+Z)"
                className="h-7 w-7 rounded-lg flex items-center justify-center text-foreground/85 hover:bg-card hover:text-foreground disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-colors"
              >
                <Redo2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRevertAll}
                disabled={!historyMeta.canRevert || saving}
                title="Revert all unsaved edits back to the last saved state"
                className="h-7 px-2 rounded-lg flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:bg-card hover:text-foreground disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-colors"
              >
                <RotateCcw className="h-3 w-3" />
                <span className="hidden md:inline">Revert</span>
              </button>
            </div>

            {saving && !instantSaveReady ? (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-8 rounded-xl text-xs"
                onClick={handleCancelEdit}
                disabled={cancellingEdit}
              >
                <Square className="h-3 w-3 fill-current" />
                {cancellingEdit ? "Stopping..." : "Cancel Render"}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 rounded-xl text-xs"
                onClick={() => onOpenChange(false)}
                disabled={saving}
              >
                {exitLabel}
              </Button>
            )}

            <Button
              type="button"
              size="sm"
              className="h-8 px-3.5 rounded-xl text-xs font-medium"
              onClick={() => handleSaveStudio()}
              disabled={saving}
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {instantSaveReady ? "Saving..." : "Rendering..."}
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
                  Save
                </>
              )}
            </Button>
          </div>
        </header>

        {/* Mobile/tablet inline error banner */}
        {error && (
          <div className="xl:hidden px-4 py-2 bg-destructive/10 border-b border-destructive/25 text-xs text-destructive flex items-center gap-2 shrink-0">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
        )}

        {/* ============================================================
            2. UPPER 3-PANE RESIZABLE CAPCUT WORKSPACE (Media Bin | Live Monitor | Inspector)
           ============================================================ */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* LEFT PANE: Resizable Media, Full Video Clipper & Insert Bin */}
          <aside
            style={{ width: `${leftPaneWidth}px` }}
            className="hidden lg:flex flex-col bg-card/55 min-h-0 overflow-hidden shrink-0"
          >
            <div className="p-2.5 border-b border-border shrink-0">
              <div className="surface-tray rounded-xl p-1 grid grid-cols-3 gap-1">
                <button
                  type="button"
                  onClick={() => setLeftBinTab("source")}
                  className={`rounded-lg py-1.5 px-1 text-[10.5px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-all ${
                    leftBinTab === "source"
                      ? "bg-primary text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Film className="h-3 w-3 shrink-0" />
                  <span>Full Vid</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLeftBinTab("insert")}
                  className={`rounded-lg py-1.5 px-1 text-[10.5px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-all ${
                    leftBinTab === "insert"
                      ? "bg-primary text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Upload className="h-3 w-3 shrink-0" />
                  <span>Upload</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLeftBinTab("library")}
                  className={`rounded-lg py-1.5 px-1 text-[10.5px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-all ${
                    leftBinTab === "library"
                      ? "bg-primary text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <FolderPlus className="h-3 w-3 shrink-0" />
                  <span>Library</span>
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {leftBinTab === "source" ? (
                /* FULL ORIGINAL VIDEO CLIPPER TAB (ZERO RE-RENDER!) */
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                      Clip From Full Video
                    </span>
                    <Badge variant="outline" className="text-[9.5px] px-1.5 py-0 font-semibold">
                      PRO
                    </Badge>
                  </div>

                  {!sourceAvailable || !sourceUrl ? (
                    <div className="surface-tray rounded-2xl p-3.5 space-y-2.5 text-center">
                      <div className="h-9 w-9 mx-auto rounded-xl bg-card border border-border flex items-center justify-center">
                        <Film className="h-4 w-4 text-foreground/75" />
                      </div>
                      <div className="space-y-1">
                        <p className="text-xs font-semibold text-foreground">
                          Load Original Full Video
                        </p>
                        <p className="text-[10.5px] text-muted-foreground leading-relaxed">
                          Cache the full source video once to scrub and insert any moment before or after this clip with zero re-rendering.
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        className="w-full h-8 text-xs rounded-xl"
                        onClick={handlePrepareFullSource}
                        disabled={sourceLoading || saving}
                      >
                        {sourceLoading ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Loading Full Video...
                          </>
                        ) : (
                          <>
                            <Download className="h-3.5 w-3.5" />
                            Load Full Video
                          </>
                        )}
                      </Button>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {/* Playable Full Video Mini Scrubbing Player */}
                      <div className="rounded-xl overflow-hidden bg-[#181715] border border-border aspect-video">
                        <video
                          ref={sourcePickerVideoRef}
                          src={sourceUrl}
                          controls
                          playsInline
                          preload="metadata"
                          onLoadedMetadata={(e) => {
                            const d = e.currentTarget.duration;
                            if (d && Number.isFinite(d) && d > 1) {
                              setSourceDuration(Number(d.toFixed(2)));
                            }
                          }}
                          className="h-full w-full object-contain"
                        />
                      </div>

                      {/* Quick Set In / Set Out / Full Video Buttons */}
                      <div className="grid grid-cols-3 gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-1.5 text-[10px] rounded-lg"
                          onClick={() => {
                            const t = sourcePickerVideoRef.current?.currentTime ?? 0;
                            const clamped = Math.max(0, Math.min(sourceDuration - 0.5, Number(t.toFixed(1))));
                            setSourceRangeIn(clamped);
                            if (sourceRangeOut <= clamped + 0.5) {
                              setSourceRangeOut(Number(Math.min(sourceDuration, clamped + 10).toFixed(1)));
                            }
                          }}
                        >
                          Set In
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-1.5 text-[10px] rounded-lg"
                          onClick={() => {
                            const t = sourcePickerVideoRef.current?.currentTime ?? sourceDuration;
                            const clamped = Math.max(sourceRangeIn + 0.5, Math.min(sourceDuration, Number(t.toFixed(1))));
                            setSourceRangeOut(clamped);
                          }}
                        >
                          Set Out
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="h-7 px-1.5 text-[10px] rounded-lg"
                          onClick={() => {
                            setSourceRangeIn(0);
                            setSourceRangeOut(Number(sourceDuration.toFixed(1)));
                          }}
                          title="Select the entire full source video"
                        >
                          Full ({formatMmss(sourceDuration)})
                        </Button>
                      </div>

                      {/* Range Scrubber + Numeric In/Out */}
                      <div className="surface-tray rounded-xl p-2.5 space-y-2">
                        <div className="flex items-center justify-between text-[10.5px]">
                          <span className="font-medium text-foreground">Selected Part</span>
                          <span className="font-mono tabular-nums text-muted-foreground">
                            {formatMmss(sourceRangeIn)}–{formatMmss(sourceRangeOut)} ({Math.max(0, sourceRangeOut - sourceRangeIn).toFixed(1)}s)
                          </span>
                        </div>
                        <Slider
                          min={0}
                          max={Math.max(1, Number(sourceDuration.toFixed(1)))}
                          step={0.5}
                          minStepsBetweenThumbs={1}
                          value={[sourceRangeIn, Math.min(sourceRangeOut, sourceDuration)]}
                          onValueChange={(vals) => {
                            if (vals.length === 2) {
                              setSourceRangeIn(vals[0]);
                              setSourceRangeOut(vals[1]);
                            }
                          }}
                        />
                        <div className="grid grid-cols-2 gap-1.5">
                          <Input
                            type="number"
                            min={0}
                            max={Math.max(0, sourceRangeOut - 0.5)}
                            step={0.5}
                            value={sourceRangeIn}
                            onChange={(e) => setSourceRangeIn(Math.max(0, Number(e.target.value) || 0))}
                            className="h-7 text-[10.5px] tabular-nums px-2"
                            aria-label="Full video start seconds"
                          />
                          <Input
                            type="number"
                            min={sourceRangeIn + 0.5}
                            max={sourceDuration}
                            step={0.5}
                            value={sourceRangeOut}
                            onChange={(e) =>
                              setSourceRangeOut(
                                Math.max(sourceRangeIn + 0.5, Math.min(sourceDuration, Number(e.target.value) || sourceRangeIn + 1))
                              )
                            }
                            className="h-7 text-[10.5px] tabular-nums px-2"
                            aria-label="Full video end seconds"
                          />
                        </div>
                      </div>

                      <Input
                        value={sourceRangeLabel}
                        onChange={(e) => setSourceRangeLabel(e.target.value)}
                        placeholder="Optional label (e.g. Exhaust Rev)"
                        className="h-8 text-[11px]"
                      />

                      <Button
                        type="button"
                        size="sm"
                        variant="default"
                        className="w-full h-8 text-[11px] rounded-xl"
                        onClick={() => handleInsertSourceRange("after")}
                        disabled={saving}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add to Timeline
                      </Button>
                    </div>
                  )}

                  <Separator />

                  {/* Current Timeline Sequence Order */}
                  <div className="space-y-1.5">
                    <span className="text-[10.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                      Clip Sequence ({segments.length})
                    </span>
                    {spans.map((sp, idx) => {
                      const isSel = sp.segment.id === selectedSegId;
                      const isSegMuted = Boolean(sp.segment.muted) || (sp.segment.volume ?? 1) <= 0.005;
                      return (
                        <div
                          key={sp.segment.id}
                          onClick={() => {
                            setSelectedSegId(sp.segment.id);
                            seekToPlayhead(sp.timelineStart + 0.02);
                          }}
                          className={`rounded-xl p-2 border transition-all cursor-pointer flex items-center gap-2 ${
                            isSel
                              ? "bg-primary/10 border-primary/50"
                              : "bg-card/75 border-border hover:bg-card"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1">
                              <span className="text-[9px] font-mono font-semibold px-1.5 rounded bg-secondary text-foreground/85">
                                #{idx + 1}
                              </span>
                              {isSegMuted && (
                                <span className="text-[8.5px] font-mono px-1 rounded bg-red-600/90 text-white">
                                  MUTE
                                </span>
                              )}
                              <span className="text-[10px] text-muted-foreground tabular-nums ml-auto">
                                {sp.effectiveDuration.toFixed(1)}s
                              </span>
                            </div>
                            <p className="text-[11px] font-medium text-foreground truncate mt-0.5">
                              {sp.segment.label}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSegmentMute(sp.segment.id);
                            }}
                            title={isSegMuted ? "Unmute clip" : "Mute clip"}
                            className={`h-6 w-6 rounded-lg flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                              isSegMuted
                                ? "bg-red-600/90 text-white hover:bg-red-600"
                                : "bg-secondary/80 text-muted-foreground hover:text-foreground hover:bg-secondary"
                            }`}
                          >
                            {isSegMuted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : leftBinTab === "insert" ? (
                <>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                        Upload Local Video
                      </span>
                      <Badge variant="outline" className="text-[9.5px] px-1.5 py-0 font-semibold">
                        PRO
                      </Badge>
                    </div>

                    <button
                      type="button"
                      onClick={() => triggerUpload("after")}
                      disabled={uploadingSlot !== null || saving}
                      className="w-full surface-tray hover:bg-secondary/80 rounded-2xl p-3 text-left transition-all cursor-pointer border border-dashed border-border hover:border-foreground/35 flex items-center gap-2.5 disabled:opacity-50"
                    >
                      <div className="h-8 w-8 rounded-xl bg-card border border-border flex items-center justify-center shrink-0">
                        {uploadingSlot !== null ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Plus className="h-4 w-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground">Add Video Clip</p>
                        <p className="text-[10.5px] text-muted-foreground truncate">
                          MP4, MOV, WebM, MKV · drag to reorder
                        </p>
                      </div>
                    </button>
                  </div>

                  <Separator />

                  {/* Current Timeline Sequence Order */}
                  <div className="space-y-2">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                      Clip Sequence ({segments.length})
                    </span>
                    <div className="space-y-1.5">
                      {spans.map((sp, idx) => {
                        const isSel = sp.segment.id === selectedSegId;
                        const isSegMuted = Boolean(sp.segment.muted) || (sp.segment.volume ?? 1) <= 0.005;
                        return (
                          <div
                            key={sp.segment.id}
                            onClick={() => {
                              setSelectedSegId(sp.segment.id);
                              seekToPlayhead(sp.timelineStart + 0.02);
                            }}
                            className={`rounded-xl p-2 border transition-all cursor-pointer flex items-center gap-2 ${
                              isSel
                                ? "bg-primary/10 border-primary/50"
                                : "bg-card/75 border-border hover:bg-card"
                            }`}
                          >
                            <div className="h-9 w-7 rounded-lg overflow-hidden bg-[#181715] shrink-0 border border-border">
                              {sp.segment.thumb_url ? (
                                <img
                                  src={sp.segment.thumb_url}
                                  alt={sp.segment.label}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <div className="h-full w-full flex items-center justify-center">
                                  <Film className="h-3 w-3 text-white/40" />
                                </div>
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1">
                                <span className="text-[9px] font-mono font-semibold px-1.5 py-0.2 rounded bg-secondary text-foreground/85">
                                  #{idx + 1}
                                </span>
                                {isSegMuted && (
                                  <span className="text-[8.5px] font-mono px-1 rounded bg-red-600/90 text-white">
                                    MUTE
                                  </span>
                                )}
                                <span className="text-[10px] text-muted-foreground tabular-nums ml-auto">
                                  {sp.effectiveDuration.toFixed(1)}s
                                </span>
                              </div>
                              <p className="text-[11px] font-medium text-foreground truncate mt-0.5">
                                {sp.segment.label}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleSegmentMute(sp.segment.id);
                              }}
                              title={isSegMuted ? "Unmute clip" : "Mute clip"}
                              className={`h-6 w-6 rounded-lg flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                                isSegMuted
                                  ? "bg-red-600/90 text-white hover:bg-red-600"
                                  : "bg-secondary/80 text-muted-foreground hover:text-foreground hover:bg-secondary"
                              }`}
                            >
                              {isSegMuted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              ) : (
                /* Library Clips Tab */
                <div className="space-y-2">
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    Add any existing Clipdot clip to the timeline—drag to reorder anywhere, zero re-rendering.
                  </p>
                  {libraryClips.length === 0 ? (
                    <div className="surface-tray rounded-xl p-4 text-center text-xs text-muted-foreground">
                      No other generated clips found yet.
                    </div>
                  ) : (
                    libraryClips.map(({ clip: lc, videoTitle }) => {
                      const lDur = Math.max(1, Math.round(lc.end_seconds - lc.start_seconds));
                      const thumbUrl = `/api/clips/${encodeURIComponent(lc.video_slug)}/${lc.index}/frame?t=1.0&thumb_w=180`;
                      return (
                        <div
                          key={`${lc.video_slug}_${lc.index}`}
                          className="surface-tray rounded-xl p-2.5 space-y-2"
                        >
                          <div className="flex items-center gap-2">
                            <img
                              src={thumbUrl}
                              alt={lc.clip_title}
                              loading="lazy"
                              className="h-10 w-8 rounded-lg object-cover bg-[#181715] border border-border shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="text-[11.5px] font-semibold text-foreground truncate">
                                #{String(lc.index).padStart(2, "0")} {lc.clip_title}
                              </p>
                              <p className="text-[10px] text-muted-foreground truncate">
                                {lDur}s · {videoTitle}
                              </p>
                            </div>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="w-full h-7 text-[10.5px] rounded-lg"
                            onClick={() => handleInsertLibraryClip(lc, "after")}
                          >
                            <Plus className="h-3 w-3" />
                            Add to Timeline
                          </Button>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </aside>

          {/* LEFT RESIZE SPLITTER (Drag horizontally, double-click to reset) */}
          <div
            onPointerDown={(e) => startPanelResize(e, "left")}
            onDoubleClick={() => setLeftPaneWidth(272)}
            title="Drag to resize left panel · double-click to reset"
            className={`hidden lg:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-r border-border transition-colors group ${
              resizingPanel === "left" ? "bg-amber-500/45" : "hover:bg-amber-500/30"
            }`}
          >
            <div className="w-[2px] h-8 rounded-full bg-border group-hover:bg-amber-400 transition-colors" />
          </div>

          {/* CENTER STAGE: Live Playable 9:16 Video Monitor */}
          <section className="flex-1 min-w-0 flex flex-col items-center justify-center p-3 sm:p-4 bg-muted/25 dark:bg-[#131210] min-h-0 overflow-hidden relative">
            {/* Monitor Viewport */}
            <div
              ref={previewContainerRef}
              className={`relative rounded-[20px] overflow-hidden bg-[#181715] border border-border shadow-[0_14px_38px_rgba(0,0,0,0.28)] flex items-center justify-center ${
                layoutMode === "uncropped" && isOnMainSegment && activeTab !== "thumbnail"
                  ? "w-full max-w-[480px] aspect-video"
                  : "h-full max-h-[calc(100%-48px)] aspect-[9/16]"
              }`}
            >
              {/* Live CSS Transition Effect Layer (Crossfade / Slide / Wipe / Fade Black / Flash White) */}
              <div
                style={liveTransitionFx.videoStyle}
                className="relative h-full w-full transition-[opacity,transform] duration-75"
              >
              {activeTab === "thumbnail" ? (
                /* THUMBNAIL COVER PREVIEW MODE */
                <div
                  className="relative h-full w-full"
                  style={
                    thumbVibrancy
                      ? { filter: "contrast(1.08) saturate(1.18) brightness(1.02)" }
                      : undefined
                  }
                >
                  {thumbFrameSrc && layoutMode === "split" ? (
                    <div className="h-full w-full flex flex-col">
                      <div
                        style={{ height: `${Math.round(splitRatio * 100)}%` }}
                        className="relative w-full overflow-hidden border-b border-white/25"
                      >
                        <img
                          src={thumbFrameSrc}
                          alt="Cover facecam"
                          style={{
                            objectPosition: `${facePosX} ${facePosY}`,
                            transform: `scale(${Math.min(3.5, Math.max(1.1, faceZoom))})`,
                            transformOrigin: `${facePosX} ${facePosY}`,
                          }}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div
                        style={{ height: `${Math.round((1 - splitRatio) * 100)}%` }}
                        className="relative w-full overflow-hidden"
                      >
                        <img
                          src={thumbFrameSrc}
                          alt="Cover gameplay"
                          style={{
                            objectPosition: `${gamePosX} ${gamePosY}`,
                            transform: `scale(${Math.max(1.0, gameZoom)})`,
                            transformOrigin: `${gamePosX} ${gamePosY}`,
                          }}
                          className="h-full w-full object-cover"
                        />
                      </div>
                    </div>
                  ) : thumbFrameSrc && thumbIsWideMode ? (
                    <div
                      className="relative h-full w-full overflow-hidden"
                      style={bgMode === "color" ? { backgroundColor: bgColor } : undefined}
                    >
                      {bgMode === "blur" && (
                        <img
                          src={thumbFrameSrc}
                          alt="Cover blur bg"
                          style={{
                            filter:
                              bgBlur >= 0.5
                                ? `blur(${bgBlur}px) brightness(0.84)`
                                : "brightness(0.92)",
                            transform: bgBlur >= 0.5 ? "scale(1.18)" : "scale(1)",
                          }}
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                      )}
                      <img
                        src={thumbFrameSrc}
                        alt="Cover wide fg"
                        style={thumbWidePreviewStyle}
                        className="z-10 shadow-[0_6px_20px_rgba(0,0,0,0.45)]"
                      />
                    </div>
                  ) : thumbFrameSrc ? (
                    <img
                      src={thumbFrameSrc}
                      alt="Cover preview"
                      style={{
                        objectPosition: `${thumbObjPosX} ${thumbObjPosY}`,
                        transform: `scale(${Math.max(1, thumbZoom)})`,
                        transformOrigin: `${thumbObjPosX} ${thumbObjPosY}`,
                      }}
                      className="h-full w-full object-cover"
                    />
                  ) : null}

                  {thumbTextEnabled && thumbText.trim() && (
                    <div
                      style={{ top: `${Math.round(thumbY * 100)}%` }}
                      className="pointer-events-none absolute inset-x-3 -translate-y-1/2 z-20 flex justify-center"
                    >
                      <div className={`max-w-[94%] ${thumbVisual.className}`} style={thumbVisual.inlineStyle}>
                        {thumbText.trim()}
                      </div>
                    </div>
                  )}
                </div>
              ) : !activeSpan ? (
                /* DEAD AIR / EMPTY BLACK SCREEN (plays pure black while music, hooks & captions continue!) */
                <div
                  onClick={togglePlayPause}
                  className="h-full w-full bg-black cursor-pointer flex items-center justify-center"
                />
              ) : isOnMainSegment ? (
                /* LIVE PLAYABLE MAIN CLIP MONITOR (with Split / Wide / Fill + Hook + Live Word Captions) */
                layoutMode === "split" ? (
                  <div className="relative h-full w-full flex flex-col">
                    <div
                      style={{ height: `${Math.round(splitRatio * 100)}%` }}
                      className="relative w-full overflow-hidden border-b border-white/25"
                    >
                      <video
                        key={`aux_split_${activeMediaUrl}`}
                        ref={auxVideoRef}
                        src={activeMediaUrl}
                        muted
                        playsInline
                        preload="auto"
                        style={{
                          objectPosition: `${facePosX} ${facePosY}`,
                          transform: `scale(${Math.min(3.5, Math.max(1.1, faceZoom))})`,
                          transformOrigin: `${facePosX} ${facePosY}`,
                        }}
                        className="h-full w-full object-cover pointer-events-none"
                      />
                    </div>
                    <div
                      style={{ height: `${Math.round((1 - splitRatio) * 100)}%` }}
                      className="relative w-full overflow-hidden"
                    >
                      <video
                        key={`main_split_${activeMediaUrl}`}
                        ref={mainVideoRef}
                        src={activeMediaUrl}
                        muted={
                          monitorMuted ||
                          Boolean(activeSpan?.segment.muted) ||
                          (activeSpan?.segment.volume ?? 1) <= 0.005
                        }
                        playsInline
                        preload="auto"
                        onClick={togglePlayPause}
                        onLoadedMetadata={() => {
                          if (mainVideoRef.current) {
                            const segVol = activeSpan?.segment.volume ?? 1;
                            mainVideoRef.current.volume = Math.max(0, Math.min(1, segVol));
                            mainVideoRef.current.muted =
                              monitorMuted || Boolean(activeSpan?.segment.muted) || segVol <= 0.005;
                            if (desiredLocalSeekRef.current !== null) {
                              mainVideoRef.current.currentTime = desiredLocalSeekRef.current;
                              if (auxVideoRef.current) auxVideoRef.current.currentTime = desiredLocalSeekRef.current;
                            }
                          }
                          if (isPlaying) {
                            mainVideoRef.current?.play().catch(() => {});
                            auxVideoRef.current?.play().catch(() => {});
                          }
                        }}
                        style={{
                          objectPosition: `${gamePosX} ${gamePosY}`,
                          transform: `scale(${Math.max(1.0, gameZoom)})`,
                          transformOrigin: `${gamePosX} ${gamePosY}`,
                        }}
                        className="h-full w-full object-cover cursor-pointer"
                      />
                    </div>
                  </div>
                ) : isWideMode ? (
                  <div
                    className="relative h-full w-full overflow-hidden"
                    style={bgMode === "color" ? { backgroundColor: bgColor } : undefined}
                  >
                    {bgMode === "blur" && (
                      <video
                        key={`aux_wide_${activeMediaUrl}`}
                        ref={auxVideoRef}
                        src={activeMediaUrl}
                        muted
                        playsInline
                        preload="auto"
                        style={{
                          filter:
                            bgBlur >= 0.5
                              ? `blur(${bgBlur}px) brightness(0.84)`
                              : "brightness(0.92)",
                          transform: bgBlur >= 0.5 ? "scale(1.18)" : "scale(1)",
                        }}
                        className="absolute inset-0 h-full w-full object-cover pointer-events-none"
                      />
                    )}
                    <video
                      key={`main_wide_${activeMediaUrl}`}
                      ref={mainVideoRef}
                      src={activeMediaUrl}
                      muted={
                        monitorMuted ||
                        Boolean(activeSpan?.segment.muted) ||
                        (activeSpan?.segment.volume ?? 1) <= 0.005
                      }
                      playsInline
                      preload="auto"
                      onClick={togglePlayPause}
                      onLoadedMetadata={() => {
                        if (mainVideoRef.current) {
                          const segVol = activeSpan?.segment.volume ?? 1;
                          mainVideoRef.current.volume = Math.max(0, Math.min(1, segVol));
                          mainVideoRef.current.muted =
                            monitorMuted || Boolean(activeSpan?.segment.muted) || segVol <= 0.005;
                          if (desiredLocalSeekRef.current !== null) {
                            mainVideoRef.current.currentTime = desiredLocalSeekRef.current;
                            if (auxVideoRef.current) auxVideoRef.current.currentTime = desiredLocalSeekRef.current;
                          }
                        }
                        if (isPlaying) {
                          mainVideoRef.current?.play().catch(() => {});
                          auxVideoRef.current?.play().catch(() => {});
                        }
                      }}
                      style={widePreviewStyle}
                      className="z-10 shadow-[0_8px_24px_rgba(0,0,0,0.45)] cursor-pointer"
                    />
                  </div>
                ) : (
                  <video
                    key={`main_fill_${activeMediaUrl}`}
                    ref={mainVideoRef}
                    src={activeMediaUrl}
                    muted={
                      monitorMuted ||
                      Boolean(activeSpan?.segment.muted) ||
                      (activeSpan?.segment.volume ?? 1) <= 0.005
                    }
                    playsInline
                    preload="auto"
                    onClick={togglePlayPause}
                    onLoadedMetadata={() => {
                      if (mainVideoRef.current) {
                        const segVol = activeSpan?.segment.volume ?? 1;
                        mainVideoRef.current.volume = Math.max(0, Math.min(1, segVol));
                        mainVideoRef.current.muted =
                          monitorMuted || Boolean(activeSpan?.segment.muted) || segVol <= 0.005;
                        if (desiredLocalSeekRef.current !== null) {
                          mainVideoRef.current.currentTime = desiredLocalSeekRef.current;
                        }
                      }
                      if (isPlaying) mainVideoRef.current?.play().catch(() => {});
                    }}
                    style={
                      layoutMode === "uncropped"
                        ? undefined
                        : {
                            objectPosition: `${objPosX} ${objPosY}`,
                            transform: `scale(${Math.max(1, cropZoom)})`,
                            transformOrigin: `${objPosX} ${objPosY}`,
                          }
                    }
                    className={`h-full w-full cursor-pointer ${
                      layoutMode === "uncropped" ? "object-contain" : "object-cover"
                    }`}
                  />
                )
              ) : (() => {
                /* LIVE PLAYABLE INSERTED / FULL-VIDEO CLIP MONITOR (supports 0.15x–2.20x zoom & X/Y pan!) */
                const insSeg = activeSpan?.segment;
                const insZoom = insSeg?.crop_zoom ?? (insSeg?.fit_mode === "contain" ? 0.32 : 1.0);
                const insX = insSeg?.crop_x ?? 0;
                const insY = insSeg?.crop_y ?? 0;
                const insUseBlur = insSeg?.fit_mode === "contain" || insZoom < 0.995;
                const insWideStyle = getWidePreviewStyle(
                  insZoom >= 0.995 ? 0.32 : insZoom,
                  insX,
                  insY
                );
                const insObjPosX = `${Math.round((0.5 + 0.5 * insX) * 100)}%`;
                const insObjPosY = `${Math.round((0.5 + 0.5 * insY) * 100)}%`;

                return insUseBlur ? (
                  <div
                    className="relative h-full w-full overflow-hidden"
                    style={bgMode === "color" ? { backgroundColor: bgColor } : undefined}
                  >
                    {bgMode === "blur" && (
                      <video
                        key={`aux_ins_${activeMediaUrl}`}
                        ref={auxVideoRef}
                        src={activeMediaUrl}
                        muted
                        playsInline
                        preload="auto"
                        style={{
                          filter:
                            bgBlur >= 0.5
                              ? `blur(${bgBlur}px) brightness(0.84)`
                              : "brightness(0.92)",
                          transform: bgBlur >= 0.5 ? "scale(1.18)" : "scale(1)",
                        }}
                        className="absolute inset-0 h-full w-full object-cover pointer-events-none"
                      />
                    )}
                    <video
                      key={`ins_contain_${activeSegId}_${activeMediaUrl}`}
                      ref={mainVideoRef}
                      src={activeMediaUrl}
                      muted={
                        monitorMuted ||
                        Boolean(insSeg?.muted) ||
                        (insSeg?.volume ?? 1) <= 0.005
                      }
                      playsInline
                      preload="auto"
                      onClick={togglePlayPause}
                      onLoadedMetadata={() => {
                        if (mainVideoRef.current) {
                          const segVol = insSeg?.volume ?? 1;
                          mainVideoRef.current.volume = Math.max(0, Math.min(1, segVol));
                          mainVideoRef.current.muted =
                            monitorMuted || Boolean(insSeg?.muted) || segVol <= 0.005;
                          if (desiredLocalSeekRef.current !== null) {
                            mainVideoRef.current.currentTime = desiredLocalSeekRef.current;
                            if (auxVideoRef.current) auxVideoRef.current.currentTime = desiredLocalSeekRef.current;
                          }
                        }
                        if (isPlaying) {
                          mainVideoRef.current?.play().catch(() => {});
                          auxVideoRef.current?.play().catch(() => {});
                        }
                      }}
                      style={insWideStyle}
                      className="z-10 shadow-[0_8px_24px_rgba(0,0,0,0.45)] cursor-pointer"
                    />
                  </div>
                ) : (
                  <video
                    key={`ins_cover_${activeSegId}_${activeMediaUrl}`}
                    ref={mainVideoRef}
                    src={activeMediaUrl}
                    muted={
                      monitorMuted ||
                      Boolean(insSeg?.muted) ||
                      (insSeg?.volume ?? 1) <= 0.005
                    }
                    playsInline
                    preload="auto"
                    onClick={togglePlayPause}
                    onLoadedMetadata={() => {
                      if (mainVideoRef.current) {
                        const segVol = insSeg?.volume ?? 1;
                        mainVideoRef.current.volume = Math.max(0, Math.min(1, segVol));
                        mainVideoRef.current.muted =
                          monitorMuted || Boolean(insSeg?.muted) || segVol <= 0.005;
                        if (desiredLocalSeekRef.current !== null) {
                          mainVideoRef.current.currentTime = desiredLocalSeekRef.current;
                        }
                      }
                      if (isPlaying) mainVideoRef.current?.play().catch(() => {});
                    }}
                    style={{
                      objectPosition: `${insObjPosX} ${insObjPosY}`,
                      transform: `scale(${Math.max(1, insZoom)})`,
                      transformOrigin: `${insObjPosX} ${insObjPosY}`,
                    }}
                    className="h-full w-full object-cover cursor-pointer"
                  />
                );
              })()}

              {/* LIVE KEYFRAMED & OBJECT-TRACKED SHAPES LAYER (directly draggable & corner-resizable on 9:16 preview!) */}
              {activeTab !== "thumbnail" &&
                layoutMode !== "uncropped" &&
                activeShapes.map(({ item: sItem, x, y, width, height }) => {
                  const isShapeSel = selectedShapeId === sItem.id;
                  const borderRadius =
                    sItem.shape === "ellipse"
                      ? "9999px"
                      : sItem.shape === "rounded"
                        ? `${Math.round(Math.max(0, Math.min(0.5, sItem.corner_radius)) * 100)}%`
                        : "0px";
                  return (
                    <div
                      key={sItem.id}
                      style={{
                        left: `${(x - width * 0.5) * 100}%`,
                        top: `${(y - height * 0.5) * 100}%`,
                        width: `${width * 100}%`,
                        height: `${height * 100}%`,
                      }}
                      onPointerDown={(e) => startShapePreviewDrag(e, sItem, "move")}
                      title={`${sItem.label} · Drag to move, drag corners to resize`}
                      className={`absolute z-[15] cursor-move select-none ${
                        isShapeSel
                          ? "ring-2 ring-violet-400 shadow-[0_0_0_2px_rgba(139,92,246,0.3)]"
                          : "hover:ring-1 hover:ring-violet-300/80"
                      }`}
                    >
                      <div
                        style={{
                          backgroundColor: sItem.color,
                          opacity: sItem.opacity,
                          borderRadius,
                          border:
                            sItem.border_width > 0
                              ? `${sItem.border_width}px solid ${sItem.border_color}`
                              : "none",
                        }}
                        className="w-full h-full pointer-events-none"
                      />
                      {isShapeSel && (
                        <>
                          {(["nw", "ne", "sw", "se"] as const).map((corner) => (
                            <div
                              key={corner}
                              onPointerDown={(e) => startShapePreviewDrag(e, sItem, corner)}
                              className={`absolute h-3 w-3 rounded-full bg-white border-2 border-violet-500 shadow-sm z-30 ${
                                corner === "nw"
                                  ? "-top-1.5 -left-1.5 cursor-nwse-resize"
                                  : corner === "ne"
                                    ? "-top-1.5 -right-1.5 cursor-nesw-resize"
                                    : corner === "sw"
                                      ? "-bottom-1.5 -left-1.5 cursor-nesw-resize"
                                      : "-bottom-1.5 -right-1.5 cursor-nwse-resize"
                              }`}
                            />
                          ))}
                        </>
                      )}
                    </div>
                  );
                })}

              {/* LIVE TIMED & KEYFRAMED HOOK BANNERS OVERLAY (2D draggable + object/head trackable!) */}
              {activeTab !== "thumbnail" &&
                layoutMode !== "uncropped" &&
                activeHookItems.map((hItem) => {
                  const interp = interpolateOverlayAtTime(
                    hItem.start_seconds,
                    hItem.end_seconds,
                    hItem.x ?? 0.5,
                    hItem.y,
                    hItem.scale,
                    hItem.keyframes,
                    playhead
                  ) ?? { x: hItem.x ?? 0.5, y: hItem.y, scale: hItem.scale };
                  const hVis = getHookBannerStyle(hItem.style, interp.scale, 12.5);
                  const isHookSel = selectedHookId === hItem.id;
                  return (
                    <div
                      key={hItem.id}
                      style={{
                        left: `${(interp.x * 100).toFixed(2)}%`,
                        top: `${(interp.y * 100).toFixed(2)}%`,
                      }}
                      onPointerDown={(e) => startPreviewOverlayDrag(e, "hook", hItem.id)}
                      title="Drag anywhere (X & Y) to reposition or keyframe banner · click to edit or track"
                      className="absolute -translate-x-1/2 -translate-y-1/2 max-w-[90%] z-20 flex justify-center cursor-move select-none group"
                    >
                      <div
                        className={`transition-shadow ${hVis.className} ${
                          isHookSel
                            ? "ring-2 ring-amber-400 shadow-[0_0_0_4px_rgba(245,158,11,0.25)]"
                            : "group-hover:ring-2 group-hover:ring-amber-400/75"
                        }`}
                        style={hVis.inlineStyle}
                      >
                        {hItem.text.trim()}
                      </div>
                    </div>
                  );
                })}

              {/* LIVE WORD-BY-WORD KEYFRAMED & RICHLY STYLED CAPTIONS OVERLAY (2D draggable + object/head trackable!) */}
              {activeTab !== "thumbnail" &&
                layoutMode !== "uncropped" &&
                sampleCaptionWords && (
                  <div
                    style={{
                      left: `${(activeCaptionEffectiveX * 100).toFixed(2)}%`,
                      top: `${(activeCaptionEffectiveY * 100).toFixed(2)}%`,
                    }}
                    onPointerDown={(e) => {
                      const targetCapId = activeCaptionState?.item.id;
                      if (targetCapId) {
                        setSelectedCaptionId(targetCapId);
                        setSelectedHookId(null);
                        setSelectedShapeId(null);
                        setSelectedTransitionSegId(null);
                      }
                      startPreviewOverlayDrag(e, "caption", targetCapId);
                    }}
                    title="Drag anywhere (X & Y) to reposition or keyframe captions · click to edit or track"
                    className="absolute -translate-x-1/2 -translate-y-1/2 max-w-[92%] z-20 flex justify-center cursor-move select-none group"
                  >
                    <div
                      className={`flex flex-wrap items-center justify-center gap-x-1 gap-y-0.5 text-center leading-tight transition-all ${
                        activeCaptionState && selectedCaptionId === activeCaptionState.item.id
                          ? "ring-2 ring-sky-400"
                          : "group-hover:ring-1 group-hover:ring-white/50"
                      }`}
                      style={{
                        fontFamily: captionFontFamilyCss(activeCaptionStyle.font_name),
                        fontSize: `${activeCaptionPreviewPx}px`,
                        fontWeight: activeCaptionStyle.bold ? 900 : 500,
                        fontStyle: activeCaptionStyle.italic ? "italic" : "normal",
                        letterSpacing: `${(activeCaptionStyle.letter_spacing * 0.45).toFixed(2)}px`,
                        backgroundColor:
                          activeCaptionStyle.box_enabled && activeCaptionStyle.box_opacity > 0.01
                            ? hexToRgbaCss(
                                activeCaptionStyle.box_color_hex,
                                activeCaptionStyle.box_opacity
                              )
                            : undefined,
                        borderRadius: activeCaptionStyle.box_enabled
                          ? `${Math.round(activeCaptionStyle.box_radius * 0.45)}px`
                          : "8px",
                        padding: activeCaptionStyle.box_enabled ? "4px 9px" : "2px 6px",
                        textShadow: buildCaptionTextShadowCss(
                          activeCaptionStyle.outline_width,
                          activeCaptionStyle.outline_color_hex,
                          activeCaptionStyle.shadow_depth,
                          activeCaptionStyle.shadow_color_hex
                        ),
                      }}
                    >
                      {sampleCaptionWords.map((w, idx) => (
                        <span
                          key={`${w.text}_${idx}`}
                          style={{
                            color: w.isActive
                              ? activeCaptionStyle.highlight_color_hex
                              : activeCaptionStyle.primary_color_hex,
                            transform: w.isActive ? "scale(1.08)" : undefined,
                            display: "inline-block",
                          }}
                        >
                          {w.text}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

              {/* Active segment floating tag */}
              <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between z-20">
                <span className="rounded-full bg-black/55 backdrop-blur-md px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-white/95 max-w-[82%] truncate">
                  {activeTab === "thumbnail"
                    ? `Cover · ${thumbTime.toFixed(1)}s`
                    : !activeSpan
                      ? "Dead Air · Black"
                      : activeSpan.segment.label || title || "Clip"}
                </span>
                {activeTab === "thumbnail" && (
                  <span className="rounded-full bg-black/55 backdrop-blur-md px-2 py-0.5 text-[10px] text-white/90 tabular-nums">
                    1080×1920
                  </span>
                )}
              </div>
              </div>

              {/* Fade-to-Black / Flash-White live transition overlay */}
              {liveTransitionFx.flashOverlay && liveTransitionFx.flashOpacity > 0.01 && (
                <div
                  style={{
                    backgroundColor: liveTransitionFx.flashOverlay,
                    opacity: liveTransitionFx.flashOpacity,
                  }}
                  className="pointer-events-none absolute inset-0 z-30"
                />
              )}
            </div>

            {/* CapCut Transport Control Strip */}
            <div className="h-10 mt-2.5 px-3 rounded-2xl surface-tray flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  seekToPlayhead(0);
                }}
                title="Jump to start"
                className="text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <SkipBack className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={togglePlayPause}
                title="Play / Pause (Space)"
                className="h-7 w-7 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-[0_1px_3px_rgba(0,0,0,0.22)] cursor-pointer hover:opacity-90 transition-opacity"
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 ml-0.5" />}
              </button>

              <span className="text-[11.5px] font-mono tabular-nums text-foreground font-medium">
                {formatTimecode(playhead)}{" "}
                <span className="text-muted-foreground">/ {formatTimecode(totalDuration)}</span>
              </span>

              <button
                type="button"
                onClick={() => setMonitorMuted((m) => !m)}
                title={monitorMuted ? "Unmute preview" : "Mute preview"}
                className="text-muted-foreground hover:text-foreground transition-colors cursor-pointer ml-1"
              >
                {monitorMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
              </button>
            </div>
          </section>

          {/* RIGHT RESIZE SPLITTER (Drag horizontally, double-click to reset) */}
          <div
            onPointerDown={(e) => startPanelResize(e, "right")}
            onDoubleClick={() => setRightPaneWidth(340)}
            title="Drag to resize right inspector · double-click to reset"
            className={`hidden lg:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center border-l border-border transition-colors group ${
              resizingPanel === "right" ? "bg-amber-500/45" : "hover:bg-amber-500/30"
            }`}
          >
            <div className="w-[2px] h-8 rounded-full bg-border group-hover:bg-amber-400 transition-colors" />
          </div>

          {/* RIGHT PANE: Resizable Context-Aware CapCut Inspector (Hook | Caption | Music | Transition | Inserted | Main) */}
          <aside
            style={{ width: `${rightPaneWidth}px` }}
            className="bg-card/65 flex flex-col min-h-0 overflow-hidden shrink-0"
          >
            {selectedHookItem ? (
              /* SELECTED HOOK BANNER INSPECTOR */
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border">
                  <div className="flex items-center gap-2 min-w-0">
                    <Type className="h-4 w-4 text-amber-500 shrink-0" />
                    <span className="text-xs font-semibold text-foreground truncate">
                      Hook Banner Inspector
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px] rounded-lg"
                    onClick={() => setSelectedHookId(null)}
                  >
                    Done
                  </Button>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[11px]">Banner Text</Label>
                  <Input
                    value={selectedHookItem.text}
                    onChange={(e) => updateHookBanner(selectedHookItem.id, { text: e.target.value })}
                    maxLength={140}
                    placeholder="Type a catchy hook headline..."
                    className="h-9 text-xs"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[11px]">Banner Style</Label>
                  <div className="grid grid-cols-4 gap-1">
                    {HOOK_STYLE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => updateHookBanner(selectedHookItem.id, { style: opt.id })}
                        className={`rounded-lg py-1.5 px-1 text-[10px] font-medium transition-all cursor-pointer border ${
                          selectedHookItem.style === opt.id
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-card/75 text-muted-foreground border-border hover:text-foreground"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="surface-tray rounded-2xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <Label className="text-[11.5px]">Timing on Timeline</Label>
                    <span className="font-mono tabular-nums text-[10.5px] text-muted-foreground">
                      {(selectedHookItem.end_seconds - selectedHookItem.start_seconds).toFixed(1)}s
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label className="text-[10px]">Start (s)</Label>
                      <Input
                        type="number"
                        min={0}
                        max={Math.max(0, selectedHookItem.end_seconds - 0.25)}
                        step={0.1}
                        value={Number(selectedHookItem.start_seconds.toFixed(1))}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          updateHookBanner(selectedHookItem.id, {
                            start_seconds: Math.min(v, selectedHookItem.end_seconds - 0.25),
                          });
                        }}
                        className="h-7 text-[11px] tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px]">End (s)</Label>
                      <Input
                        type="number"
                        min={selectedHookItem.start_seconds + 0.25}
                        max={totalDuration}
                        step={0.1}
                        value={Number(selectedHookItem.end_seconds.toFixed(1))}
                        onChange={(e) => {
                          const v = Number(e.target.value) || selectedHookItem.end_seconds;
                          updateHookBanner(selectedHookItem.id, {
                            end_seconds: Math.max(
                              selectedHookItem.start_seconds + 0.25,
                              Math.min(totalDuration, v)
                            ),
                          });
                        }}
                        className="h-7 text-[11px] tabular-nums"
                      />
                    </div>
                  </div>
                  <p className="text-[10px] text-muted-foreground">
                    Tip: Drag this banner bar or its edges directly on the Hook track, or drag it up/down on the preview!
                  </p>
                </div>

                <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <Label>Pos X</Label>
                        <span className="tabular-nums text-muted-foreground">
                          {Math.round((selectedHookItem.x ?? 0.5) * 100)}%
                        </span>
                      </div>
                      <Slider
                        min={0.08}
                        max={0.92}
                        step={0.01}
                        value={[selectedHookItem.x ?? 0.5]}
                        onValueChange={(v) => updateHookBanner(selectedHookItem.id, { x: v[0] })}
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <Label>Pos Y</Label>
                        <span className="tabular-nums text-muted-foreground">
                          {Math.round(selectedHookItem.y * 100)}%
                        </span>
                      </div>
                      <Slider
                        min={0.06}
                        max={0.88}
                        step={0.01}
                        value={[selectedHookItem.y]}
                        onValueChange={(v) => updateHookBanner(selectedHookItem.id, { y: v[0] })}
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <Label>Size</Label>
                      <span className="tabular-nums text-muted-foreground">
                        {selectedHookItem.scale.toFixed(2)}x
                      </span>
                    </div>
                    <Slider
                      min={0.65}
                      max={1.55}
                      step={0.05}
                      value={[selectedHookItem.scale]}
                      onValueChange={(v) => updateHookBanner(selectedHookItem.id, { scale: v[0] })}
                    />
                  </div>
                </div>

                {/* KEYFRAMES, OBJECT TRACKING & HEAD TRACKING FOR HOOK BANNER */}
                {(() => {
                  const hkfs = selectedHookItem.keyframes || [];
                  const hasKfAtPh = hkfs.some((k) => Math.abs(k.t - playhead) <= 0.12);
                  const isTrackingHook = trackingOverlayKey === `hook:${selectedHookItem.id}`;
                  return (
                    <div className="surface-tray rounded-2xl p-3.5 space-y-2.5 border border-amber-500/25">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <ScanFace className="h-3.5 w-3.5 text-amber-500" />
                          <span className="text-xs font-semibold text-foreground">
                            Keyframes &amp; Tracking
                          </span>
                        </div>
                        <Badge variant="secondary" className="text-[9.5px] font-mono px-1.5 py-0">
                          {hkfs.length} kf
                        </Badge>
                      </div>

                      <div className="grid grid-cols-4 gap-1">
                        {(
                          [
                            { id: "above", label: "Above Head" },
                            { id: "below", label: "Below" },
                            { id: "center", label: "On Head" },
                            { id: "keep", label: "Offset" },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setHeadTrackAnchor(opt.id)}
                            className={`rounded-lg py-1 px-1 text-[9.5px] font-medium border cursor-pointer transition-all ${
                              headTrackAnchor === opt.id
                                ? "bg-primary text-primary-foreground border-primary"
                                : "bg-card/80 text-muted-foreground border-border hover:text-foreground"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-2 gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 rounded-xl text-[11px] bg-amber-500 hover:bg-amber-400 text-[#181715] font-semibold"
                          disabled={trackingOverlayKey !== null || saving}
                          onClick={() =>
                            void handleTrackOverlayElement(
                              "hook",
                              selectedHookItem.id,
                              "head",
                              headTrackAnchor
                            )
                          }
                        >
                          {isTrackingHook ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <ScanFace className="h-3.5 w-3.5" />
                          )}
                          Track Head
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 rounded-xl text-[11px]"
                          disabled={trackingOverlayKey !== null || saving}
                          onClick={() =>
                            void handleTrackOverlayElement(
                              "hook",
                              selectedHookItem.id,
                              "object",
                              "center"
                            )
                          }
                        >
                          <Crosshair className="h-3.5 w-3.5" />
                          Track Area
                        </Button>
                      </div>

                      {overlayTrackStatusMsg && (
                        <p className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
                          {overlayTrackStatusMsg}
                        </p>
                      )}

                      <div className="grid grid-cols-4 gap-1 pt-1 border-t border-border">
                        <Button
                          type="button"
                          size="sm"
                          variant={hasKfAtPh ? "default" : "outline"}
                          className="col-span-2 h-7 text-[10.5px] rounded-lg px-2"
                          onClick={() =>
                            hasKfAtPh
                              ? removeHookKeyframeAtPlayhead(selectedHookItem.id)
                              : addHookKeyframeAtPlayhead(selectedHookItem.id)
                          }
                        >
                          <Diamond className="h-3 w-3" />
                          {hasKfAtPh ? "Remove ◆" : "+ Keyframe"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-[10.5px] rounded-lg px-1"
                          onClick={() => jumpToHookKeyframe(selectedHookItem, -1)}
                          disabled={hkfs.length === 0}
                        >
                          <ArrowLeft className="h-3 w-3" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-[10.5px] rounded-lg px-1"
                          onClick={() => jumpToHookKeyframe(selectedHookItem, 1)}
                          disabled={hkfs.length === 0}
                        >
                          <ArrowRight className="h-3 w-3" />
                        </Button>
                      </div>

                      {hkfs.length > 0 && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="w-full h-6 text-[10px] text-muted-foreground hover:text-foreground"
                          onClick={() => {
                            updateHookBanner(selectedHookItem.id, { keyframes: [] });
                            setOverlayTrackStatusMsg(null);
                          }}
                        >
                          <RotateCcw className="h-3 w-3" />
                          Clear Keyframes
                        </Button>
                      )}
                    </div>
                  );
                })()}

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 rounded-xl text-xs"
                    onClick={() => addHookBannerAt(playhead, selectedHookItem.text)}
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Add at Playhead
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    className="h-8 rounded-xl text-xs"
                    onClick={() => deleteHookBanner(selectedHookItem.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove Banner
                  </Button>
                </div>
              </div>
            ) : selectedCaptionItem ? (
              /* SELECTED CAPTION BLOCK INSPECTOR */
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border">
                  <div className="flex items-center gap-2 min-w-0">
                    <Captions className="h-4 w-4 text-sky-500 shrink-0" />
                    <span className="text-xs font-semibold text-foreground truncate">
                      Caption Block Inspector
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px] rounded-lg"
                    onClick={() => setSelectedCaptionId(null)}
                  >
                    Done
                  </Button>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[11px]">Caption Text</Label>
                  <Input
                    value={selectedCaptionItem.text}
                    onChange={(e) => updateCaptionBlock(selectedCaptionItem.id, { text: e.target.value })}
                    maxLength={200}
                    placeholder="Edit or add spoken caption text..."
                    className="h-9 text-xs"
                  />
                </div>

                <div className="surface-tray rounded-2xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <Label className="text-[11.5px]">Timing on Timeline</Label>
                    <span className="font-mono tabular-nums text-[10.5px] text-muted-foreground">
                      {(selectedCaptionItem.end_seconds - selectedCaptionItem.start_seconds).toFixed(2)}s
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label className="text-[10px]">Start (s)</Label>
                      <Input
                        type="number"
                        min={0}
                        max={Math.max(0, selectedCaptionItem.end_seconds - 0.2)}
                        step={0.1}
                        value={Number(selectedCaptionItem.start_seconds.toFixed(2))}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          updateCaptionBlock(selectedCaptionItem.id, {
                            start_seconds: Math.min(v, selectedCaptionItem.end_seconds - 0.2),
                          });
                        }}
                        className="h-7 text-[11px] tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px]">End (s)</Label>
                      <Input
                        type="number"
                        min={selectedCaptionItem.start_seconds + 0.2}
                        max={totalDuration}
                        step={0.1}
                        value={Number(selectedCaptionItem.end_seconds.toFixed(2))}
                        onChange={(e) => {
                          const v = Number(e.target.value) || selectedCaptionItem.end_seconds;
                          updateCaptionBlock(selectedCaptionItem.id, {
                            end_seconds: Math.max(
                              selectedCaptionItem.start_seconds + 0.2,
                              Math.min(totalDuration, v)
                            ),
                          });
                        }}
                        className="h-7 text-[11px] tabular-nums"
                      />
                    </div>
                  </div>
                </div>

                <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <Label>Pos X</Label>
                        <span className="tabular-nums text-muted-foreground">
                          {Math.round((selectedCaptionItem.x ?? activeCaptionStyle.position_x) * 100)}%
                        </span>
                      </div>
                      <Slider
                        min={0.08}
                        max={0.92}
                        step={0.01}
                        value={[selectedCaptionItem.x ?? activeCaptionStyle.position_x]}
                        onValueChange={(v) => updateCaptionBlock(selectedCaptionItem.id, { x: v[0] })}
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <Label>Pos Y</Label>
                        <span className="tabular-nums text-muted-foreground">
                          {Math.round((selectedCaptionItem.y ?? captionY) * 100)}%
                        </span>
                      </div>
                      <Slider
                        min={0.08}
                        max={0.92}
                        step={0.01}
                        value={[selectedCaptionItem.y ?? captionY]}
                        onValueChange={(v) => {
                          setCaptionY(v[0]);
                          updateCaptionBlock(selectedCaptionItem.id, { y: v[0] });
                        }}
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <Label>Caption Size</Label>
                      <span className="tabular-nums text-muted-foreground">
                        {(selectedCaptionItem.scale ?? captionScale).toFixed(2)}x
                      </span>
                    </div>
                    <Slider
                      min={0.65}
                      max={1.55}
                      step={0.05}
                      value={[selectedCaptionItem.scale ?? captionScale]}
                      onValueChange={(v) => updateCaptionBlock(selectedCaptionItem.id, { scale: v[0] })}
                    />
                  </div>
                </div>

                {/* KEYFRAMES, OBJECT TRACKING & HEAD TRACKING FOR CAPTIONS */}
                {(() => {
                  const ckfs = selectedCaptionItem.keyframes || [];
                  const hasKfAtPh = ckfs.some((k) => Math.abs(k.t - playhead) <= 0.12);
                  const isTrackingCap =
                    trackingOverlayKey === `caption:${selectedCaptionItem.id}` ||
                    trackingOverlayKey === "caption:all";
                  return (
                    <div className="surface-tray rounded-2xl p-3.5 space-y-2.5 border border-sky-500/25">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <ScanFace className="h-3.5 w-3.5 text-sky-500" />
                          <span className="text-xs font-semibold text-foreground">
                            Keyframes &amp; Tracking
                          </span>
                        </div>
                        <Badge variant="secondary" className="text-[9.5px] font-mono px-1.5 py-0">
                          {ckfs.length} kf
                        </Badge>
                      </div>

                      <div className="grid grid-cols-4 gap-1">
                        {(
                          [
                            { id: "above", label: "Above Head" },
                            { id: "below", label: "Below" },
                            { id: "center", label: "On Head" },
                            { id: "keep", label: "Offset" },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setHeadTrackAnchor(opt.id)}
                            className={`rounded-lg py-1 px-1 text-[9.5px] font-medium border cursor-pointer transition-all ${
                              headTrackAnchor === opt.id
                                ? "bg-primary text-primary-foreground border-primary"
                                : "bg-card/80 text-muted-foreground border-border hover:text-foreground"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-2 gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 rounded-xl text-[11px] bg-sky-600 hover:bg-sky-500 text-white"
                          disabled={trackingOverlayKey !== null || saving}
                          onClick={() =>
                            void handleTrackOverlayElement(
                              "caption",
                              selectedCaptionItem.id,
                              "head",
                              headTrackAnchor
                            )
                          }
                        >
                          {isTrackingCap ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <ScanFace className="h-3.5 w-3.5" />
                          )}
                          Track Head
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 rounded-xl text-[11px]"
                          disabled={trackingOverlayKey !== null || saving}
                          onClick={() =>
                            void handleTrackOverlayElement(
                              "caption",
                              selectedCaptionItem.id,
                              "object",
                              "center"
                            )
                          }
                        >
                          <Crosshair className="h-3.5 w-3.5" />
                          Track Area
                        </Button>
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="w-full h-7 text-[10.5px] rounded-xl border-sky-500/35 text-sky-600 dark:text-sky-400"
                        disabled={trackingOverlayKey !== null || saving}
                        onClick={() => void handleTrackAllCaptionsToHead(headTrackAnchor)}
                      >
                        <ScanFace className="h-3 w-3" />
                        Head-Track All Captions in Clip
                      </Button>

                      {overlayTrackStatusMsg && (
                        <p className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
                          {overlayTrackStatusMsg}
                        </p>
                      )}

                      <div className="grid grid-cols-4 gap-1 pt-1 border-t border-border">
                        <Button
                          type="button"
                          size="sm"
                          variant={hasKfAtPh ? "default" : "outline"}
                          className="col-span-2 h-7 text-[10.5px] rounded-lg px-2"
                          onClick={() =>
                            hasKfAtPh
                              ? removeCaptionKeyframeAtPlayhead(selectedCaptionItem.id)
                              : addCaptionKeyframeAtPlayhead(selectedCaptionItem.id)
                          }
                        >
                          <Diamond className="h-3 w-3" />
                          {hasKfAtPh ? "Remove ◆" : "+ Keyframe"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-[10.5px] rounded-lg px-1"
                          onClick={() => jumpToCaptionKeyframe(selectedCaptionItem, -1)}
                          disabled={ckfs.length === 0}
                        >
                          <ArrowLeft className="h-3 w-3" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-[10.5px] rounded-lg px-1"
                          onClick={() => jumpToCaptionKeyframe(selectedCaptionItem, 1)}
                          disabled={ckfs.length === 0}
                        >
                          <ArrowRight className="h-3 w-3" />
                        </Button>
                      </div>

                      {ckfs.length > 0 && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="w-full h-6 text-[10px] text-muted-foreground hover:text-foreground"
                          onClick={() => {
                            updateCaptionBlock(selectedCaptionItem.id, { keyframes: [] });
                            setOverlayTrackStatusMsg(null);
                          }}
                        >
                          <RotateCcw className="h-3 w-3" />
                          Clear Keyframes
                        </Button>
                      )}
                    </div>
                  );
                })()}

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 rounded-xl text-xs"
                    onClick={() => addCaptionBlockAt(playhead)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add at Playhead
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    className="h-8 rounded-xl text-xs"
                    onClick={() => deleteCaptionBlock(selectedCaptionItem.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Caption
                  </Button>
                </div>

                {captionsCustomized && words.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="w-full h-7 text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={resetCaptionsToAutoSync}
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset Captions to Whisper Auto-Sync
                  </Button>
                )}
              </div>
            ) : selectedAudioItem ? (
              /* SELECTED EXTERNAL MUSIC TRACK INSPECTOR */
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border">
                  <div className="flex items-center gap-2 min-w-0">
                    <Music className="h-4 w-4 text-emerald-500 shrink-0" />
                    <span className="text-xs font-semibold text-foreground truncate">
                      External Music Inspector
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px] rounded-lg"
                    onClick={() => setSelectedAudioId(null)}
                  >
                    Done
                  </Button>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[11px]">Track Label</Label>
                  <Input
                    value={selectedAudioItem.label}
                    onChange={(e) => updateAudioItem(selectedAudioItem.id, { label: e.target.value })}
                    maxLength={120}
                    className="h-9 text-xs"
                  />
                </div>

                {/* BEAT POINTS & WAVEFORM ALIGNMENT */}
                <div className="surface-tray rounded-2xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.9)]" />
                      <Label className="text-[11.5px]">Beat Points</Label>
                    </div>
                    <span className="text-[10px] font-mono tabular-nums text-muted-foreground">
                      {(selectedAudioItem.beats || []).length} marked
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7.5 text-[11px] rounded-xl border-amber-500/40 text-amber-600 dark:text-amber-300"
                      onClick={() => toggleBeatAtPlayhead(selectedAudioItem.id)}
                    >
                      <Plus className="h-3 w-3" />
                      Beat at Playhead (M)
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7.5 text-[11px] rounded-xl"
                      disabled={detectingBeatsId === selectedAudioItem.id}
                      onClick={() => void autoDetectBeatsForAudio(selectedAudioItem.id)}
                    >
                      {detectingBeatsId === selectedAudioItem.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3 text-amber-400" />
                      )}
                      Auto-Detect
                    </Button>
                  </div>
                  {(selectedAudioItem.beats || []).length > 0 && (
                    <div className="flex items-center justify-between pt-1 border-t border-border/60">
                      <span className="text-[9.5px] text-muted-foreground">
                        Click a dot to seek · Right-click to delete
                      </span>
                      <button
                        type="button"
                        onClick={() => clearBeatsForAudio(selectedAudioItem.id)}
                        className="text-[10px] text-muted-foreground hover:text-destructive cursor-pointer"
                      >
                        Clear all
                      </button>
                    </div>
                  )}
                  <p className="text-[9.5px] text-muted-foreground leading-relaxed">
                    Tap <span className="font-mono font-semibold text-foreground">M</span> while playing to drop beats. Drag video clips forward to create black dead air and snap cleanly onto any beat.
                  </p>
                </div>

                <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <Label>Music Volume</Label>
                      <span className="font-mono tabular-nums text-foreground font-semibold">
                        {Math.round(selectedAudioItem.volume * 100)}%
                      </span>
                    </div>
                    <Slider
                      min={0}
                      max={1.5}
                      step={0.02}
                      value={[selectedAudioItem.volume]}
                      onValueChange={(v) => updateAudioItem(selectedAudioItem.id, { volume: Number(v[0].toFixed(2)) })}
                    />
                    <p className="text-[9.5px] text-muted-foreground">
                      20%–35% sits cleanly under voice; 100% is full track loudness.
                    </p>
                  </div>

                  <div className="space-y-1 pt-1 border-t border-border">
                    <div className="flex justify-between text-[11px]">
                      <Label>Song Start Offset (Beat Drop)</Label>
                      <span className="font-mono tabular-nums text-muted-foreground">
                        {formatTimecode(selectedAudioItem.trim_start)} / {formatTimecode(selectedAudioItem.duration)}
                      </span>
                    </div>
                    <Slider
                      min={0}
                      max={Math.max(0, Number((selectedAudioItem.duration - 0.5).toFixed(1)))}
                      step={0.1}
                      value={[selectedAudioItem.trim_start]}
                      onValueChange={(v) =>
                        updateAudioItem(selectedAudioItem.id, { trim_start: Number(v[0].toFixed(2)) })
                      }
                    />
                  </div>
                </div>

                <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <Label className="text-[11.5px]">Timeline Range</Label>
                    <span className="font-mono tabular-nums text-[10.5px] text-muted-foreground">
                      {(selectedAudioItem.end_seconds - selectedAudioItem.start_seconds).toFixed(1)}s
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label className="text-[10px]">Start (s)</Label>
                      <Input
                        type="number"
                        min={0}
                        max={Math.max(0, selectedAudioItem.end_seconds - 0.3)}
                        step={0.1}
                        value={Number(selectedAudioItem.start_seconds.toFixed(1))}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          updateAudioItem(selectedAudioItem.id, {
                            start_seconds: Math.min(v, selectedAudioItem.end_seconds - 0.3),
                          });
                        }}
                        className="h-7 text-[11px] tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px]">End (s)</Label>
                      <Input
                        type="number"
                        min={selectedAudioItem.start_seconds + 0.3}
                        max={totalDuration}
                        step={0.1}
                        value={Number(selectedAudioItem.end_seconds.toFixed(1))}
                        onChange={(e) => {
                          const v = Number(e.target.value) || selectedAudioItem.end_seconds;
                          updateAudioItem(selectedAudioItem.id, {
                            end_seconds: Math.max(
                              selectedAudioItem.start_seconds + 0.3,
                              Math.min(totalDuration, v)
                            ),
                          });
                        }}
                        className="h-7 text-[11px] tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 pt-1 border-t border-border">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[10.5px]">
                        <Label>Fade In</Label>
                        <span className="tabular-nums text-muted-foreground">
                          {selectedAudioItem.fade_in.toFixed(1)}s
                        </span>
                      </div>
                      <Slider
                        min={0}
                        max={3}
                        step={0.1}
                        value={[selectedAudioItem.fade_in]}
                        onValueChange={(v) => updateAudioItem(selectedAudioItem.id, { fade_in: Number(v[0].toFixed(2)) })}
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between text-[10.5px]">
                        <Label>Fade Out</Label>
                        <span className="tabular-nums text-muted-foreground">
                          {selectedAudioItem.fade_out.toFixed(1)}s
                        </span>
                      </div>
                      <Slider
                        min={0}
                        max={3}
                        step={0.1}
                        value={[selectedAudioItem.fade_out]}
                        onValueChange={(v) => updateAudioItem(selectedAudioItem.id, { fade_out: Number(v[0].toFixed(2)) })}
                      />
                    </div>
                  </div>
                </div>

                <div className="surface-tray rounded-2xl p-3 flex items-center justify-between">
                  <div>
                    <p className="text-xs font-medium text-foreground">Mute Music Track</p>
                    <p className="text-[10px] text-muted-foreground">
                      Temporarily silence without deleting.
                    </p>
                  </div>
                  <Switch
                    checked={Boolean(selectedAudioItem.muted)}
                    onCheckedChange={(v) => updateAudioItem(selectedAudioItem.id, { muted: v })}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 rounded-xl text-xs"
                    onClick={() => audioUploadInputRef.current?.click()}
                    disabled={uploadingAudio}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Add Track
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    className="h-8 rounded-xl text-xs"
                    onClick={() => deleteAudioItem(selectedAudioItem.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove Music
                  </Button>
                </div>
              </div>
            ) : selectedShapeItem ? (
              /* SELECTED SHAPE, COLOR, KEYFRAME & OBJECT TRACKING INSPECTOR */
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border">
                  <div className="flex items-center gap-2 min-w-0">
                    <Shapes className="h-4 w-4 text-violet-500 shrink-0" />
                    <span className="text-xs font-semibold text-foreground truncate">
                      Shape &amp; Tracking Inspector
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px] rounded-lg"
                    onClick={() => {
                      setSelectedShapeId(null);
                      setTrackStatusMsg(null);
                    }}
                  >
                    Done
                  </Button>
                </div>

                {/* 1-CLICK OBJECT TRACKING & KEYFRAMES */}
                {(() => {
                  const hasKfAtPlayhead = selectedShapeItem.keyframes.some(
                    (k) => Math.abs(k.t - playhead) <= 0.12
                  );
                  const isTrackingThis = trackingShapeId === selectedShapeItem.id;
                  return (
                    <div className="surface-tray rounded-2xl p-3.5 space-y-2.5 border border-violet-500/25">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <Crosshair className="h-3.5 w-3.5 text-violet-500" />
                          <span className="text-xs font-semibold text-foreground">
                            Object Tracking
                          </span>
                        </div>
                        <Badge variant="secondary" className="text-[9.5px] font-mono px-1.5 py-0">
                          {selectedShapeItem.keyframes.length} kf
                        </Badge>
                      </div>

                      <p className="text-[10.5px] text-muted-foreground leading-relaxed">
                        Place the shape over any area and click{" "}
                        <span className="font-semibold text-foreground">Track Area</span>, or click{" "}
                        <span className="font-semibold text-foreground">Track Head</span> to auto-lock onto a moving face/head.
                      </p>

                      <div className="grid grid-cols-2 gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 rounded-xl text-[11px] bg-violet-600 hover:bg-violet-500 text-white"
                          onClick={() => handleTrackSelectedShape(selectedShapeItem, "object", "center")}
                          disabled={isTrackingThis || saving}
                        >
                          {isTrackingThis ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Crosshair className="h-3.5 w-3.5" />
                          )}
                          Track Area
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 rounded-xl text-[11px] border-violet-500/40 text-violet-600 dark:text-violet-300"
                          onClick={() => handleTrackSelectedShape(selectedShapeItem, "head", "center")}
                          disabled={isTrackingThis || saving}
                        >
                          <ScanFace className="h-3.5 w-3.5" />
                          Track Head
                        </Button>
                      </div>

                      {trackStatusMsg && (
                        <p className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
                          {trackStatusMsg}
                        </p>
                      )}

                      <div className="grid grid-cols-4 gap-1 pt-1 border-t border-border">
                        <Button
                          type="button"
                          size="sm"
                          variant={hasKfAtPlayhead ? "default" : "outline"}
                          className="col-span-2 h-7 text-[10.5px] rounded-lg px-2"
                          onClick={() =>
                            hasKfAtPlayhead
                              ? removeShapeKeyframeAtPlayhead(selectedShapeItem.id)
                              : addShapeKeyframeAtPlayhead(selectedShapeItem.id)
                          }
                          title="Add or remove a keyframe at the current playhead time"
                        >
                          <Diamond className="h-3 w-3" />
                          {hasKfAtPlayhead ? "Remove ◆" : "+ Keyframe"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-[10.5px] rounded-lg px-1"
                          onClick={() => jumpToShapeKeyframe(selectedShapeItem, -1)}
                          disabled={selectedShapeItem.keyframes.length === 0}
                          title="Jump to previous keyframe"
                        >
                          <ArrowLeft className="h-3 w-3" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-[10.5px] rounded-lg px-1"
                          onClick={() => jumpToShapeKeyframe(selectedShapeItem, 1)}
                          disabled={selectedShapeItem.keyframes.length === 0}
                          title="Jump to next keyframe"
                        >
                          <ArrowRight className="h-3 w-3" />
                        </Button>
                      </div>

                      {selectedShapeItem.keyframes.length > 0 && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="w-full h-6 text-[10px] text-muted-foreground hover:text-foreground"
                          onClick={() => {
                            updateShapeItem(selectedShapeItem.id, { keyframes: [] });
                            setTrackStatusMsg(null);
                          }}
                        >
                          <RotateCcw className="h-3 w-3" />
                          Clear All Keyframes (Make Static)
                        </Button>
                      )}
                    </div>
                  );
                })()}

                {/* SHAPE TYPE */}
                <div className="space-y-1.5">
                  <Label className="text-[11px]">Shape Style</Label>
                  <div className="surface-tray rounded-xl p-1 grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: "rect", label: "Rectangle" },
                        { id: "rounded", label: "Rounded" },
                        { id: "ellipse", label: "Circle" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => updateShapeItem(selectedShapeItem.id, { shape: opt.id })}
                        className={`rounded-lg py-1.5 text-[11px] font-medium cursor-pointer transition-all ${
                          selectedShapeItem.shape === opt.id
                            ? "bg-primary text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* COLOR SWATCHES, CUSTOM COLOR PICKER & OPACITY */}
                <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <Label>Fill Color</Label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer text-[10.5px] font-mono text-muted-foreground hover:text-foreground">
                        <span>{selectedShapeItem.color.toUpperCase()}</span>
                        <input
                          type="color"
                          value={selectedShapeItem.color}
                          onChange={(e) =>
                            updateShapeItem(selectedShapeItem.id, { color: e.target.value })
                          }
                          className="h-5 w-6 rounded border border-border bg-transparent cursor-pointer p-0"
                        />
                      </label>
                    </div>
                    <div className="grid grid-cols-8 gap-1.5">
                      {SHAPE_COLOR_SWATCHES.map((hex) => {
                        const active =
                          selectedShapeItem.color.toLowerCase() === hex.toLowerCase();
                        return (
                          <button
                            key={hex}
                            type="button"
                            onClick={() => updateShapeItem(selectedShapeItem.id, { color: hex })}
                            style={{ backgroundColor: hex }}
                            title={hex}
                            className={`h-6 w-full rounded-lg border cursor-pointer transition-transform ${
                              active
                                ? "ring-2 ring-violet-500 scale-110 border-white"
                                : "border-border hover:scale-105"
                            }`}
                          />
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <Label>Opacity</Label>
                      <span className="tabular-nums text-muted-foreground">
                        {Math.round(selectedShapeItem.opacity * 100)}%
                      </span>
                    </div>
                    <Slider
                      min={0.1}
                      max={1}
                      step={0.02}
                      value={[selectedShapeItem.opacity]}
                      onValueChange={(v) =>
                        updateShapeItem(selectedShapeItem.id, {
                          opacity: Number(v[0].toFixed(2)),
                        })
                      }
                    />
                  </div>

                  <div className="space-y-1 pt-1 border-t border-border">
                    <div className="flex items-center justify-between text-[11px]">
                      <Label>Border Thickness</Label>
                      <div className="flex items-center gap-2">
                        <span className="tabular-nums text-muted-foreground">
                          {selectedShapeItem.border_width.toFixed(0)}px
                        </span>
                        <input
                          type="color"
                          value={selectedShapeItem.border_color}
                          onChange={(e) =>
                            updateShapeItem(selectedShapeItem.id, {
                              border_color: e.target.value,
                            })
                          }
                          title="Border color"
                          className="h-4 w-5 rounded border border-border bg-transparent cursor-pointer p-0"
                        />
                      </div>
                    </div>
                    <Slider
                      min={0}
                      max={10}
                      step={1}
                      value={[selectedShapeItem.border_width]}
                      onValueChange={(v) =>
                        updateShapeItem(selectedShapeItem.id, { border_width: v[0] })
                      }
                    />
                  </div>

                  {selectedShapeItem.shape === "rounded" && (
                    <div className="space-y-1 pt-1 border-t border-border">
                      <div className="flex justify-between text-[11px]">
                        <Label>Corner Roundness</Label>
                        <span className="tabular-nums text-muted-foreground">
                          {Math.round(selectedShapeItem.corner_radius * 100)}%
                        </span>
                      </div>
                      <Slider
                        min={0.04}
                        max={0.5}
                        step={0.02}
                        value={[selectedShapeItem.corner_radius]}
                        onValueChange={(v) =>
                          updateShapeItem(selectedShapeItem.id, {
                            corner_radius: Number(v[0].toFixed(2)),
                          })
                        }
                      />
                    </div>
                  )}
                </div>

                {/* TIMELINE DURATION & LABEL */}
                <div className="surface-tray rounded-2xl p-3.5 space-y-2.5">
                  <div className="space-y-1">
                    <Label className="text-[10.5px]">Label</Label>
                    <Input
                      value={selectedShapeItem.label}
                      onChange={(e) =>
                        updateShapeItem(selectedShapeItem.id, { label: e.target.value })
                      }
                      maxLength={80}
                      className="h-8 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label className="text-[10px]">Start (s)</Label>
                      <Input
                        type="number"
                        min={0}
                        max={Math.max(0, selectedShapeItem.end_seconds - 0.25)}
                        step={0.1}
                        value={Number(selectedShapeItem.start_seconds.toFixed(2))}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          updateShapeItem(selectedShapeItem.id, {
                            start_seconds: Math.min(v, selectedShapeItem.end_seconds - 0.25),
                          });
                        }}
                        className="h-7 text-[11px] tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px]">End (s)</Label>
                      <Input
                        type="number"
                        min={selectedShapeItem.start_seconds + 0.25}
                        max={totalDuration}
                        step={0.1}
                        value={Number(selectedShapeItem.end_seconds.toFixed(2))}
                        onChange={(e) => {
                          const v = Number(e.target.value) || selectedShapeItem.end_seconds;
                          updateShapeItem(selectedShapeItem.id, {
                            end_seconds: Math.max(
                              selectedShapeItem.start_seconds + 0.25,
                              Math.min(totalDuration, v)
                            ),
                          });
                        }}
                        className="h-7 text-[11px] tabular-nums"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 rounded-xl text-xs"
                    onClick={() => addShapeAt(playhead, selectedShapeItem.shape)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Shape
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    className="h-8 rounded-xl text-xs"
                    onClick={() => deleteShapeItem(selectedShapeItem.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Shape
                  </Button>
                </div>
              </div>
            ) : selectedTransitionSpan && nextAfterTransitionSpan ? (
              /* CAPCUT TRANSITION INSPECTOR (between adjacent clips on the timeline) */
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border">
                  <div className="flex items-center gap-2 min-w-0">
                    <Sparkles className="h-4 w-4 text-amber-500 shrink-0" />
                    <span className="text-xs font-semibold text-foreground truncate">
                      Transition Between Cuts
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px] rounded-lg"
                    onClick={() => setSelectedTransitionSegId(null)}
                  >
                    Done
                  </Button>
                </div>

                <div className="surface-tray rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate font-medium text-foreground max-w-[44%]">
                    {selectedTransitionSpan.segment.label}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                  <span className="truncate font-medium text-foreground max-w-[44%] text-right">
                    {nextAfterTransitionSpan.segment.label}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  {TRANSITION_OPTIONS.map((opt) => {
                    const active =
                      (selectedTransitionSpan.segment.transition_type || "none") === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          updateTransitionForSegment(selectedTransitionSpan.segment.id, {
                            transition_type: opt.id,
                          })
                        }
                        className={`rounded-xl p-2.5 text-left border transition-all cursor-pointer ${
                          active
                            ? "bg-primary text-primary-foreground border-primary shadow-[0_1px_3px_rgba(0,0,0,0.2)]"
                            : "bg-card/80 text-foreground border-border hover:bg-card"
                        }`}
                      >
                        <p className="text-[11.5px] font-semibold">{opt.label}</p>
                        <p
                          className={`text-[9.5px] mt-0.5 leading-tight ${
                            active ? "text-primary-foreground/75" : "text-muted-foreground"
                          }`}
                        >
                          {opt.desc}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {(selectedTransitionSpan.segment.transition_type || "none") !== "none" && (
                  <div className="surface-tray rounded-2xl p-3.5 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <Label className="text-[11.5px]">Transition Duration</Label>
                      <span className="font-mono tabular-nums text-[11px] text-foreground font-semibold">
                        {(selectedTransitionSpan.segment.transition_duration ?? 0.4).toFixed(1)}s
                      </span>
                    </div>
                    <Slider
                      min={0.2}
                      max={1.2}
                      step={0.1}
                      value={[selectedTransitionSpan.segment.transition_duration ?? 0.4]}
                      onValueChange={(v) =>
                        updateTransitionForSegment(selectedTransitionSpan.segment.id, {
                          transition_duration: Number(v[0].toFixed(2)),
                        })
                      }
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    className="h-9 rounded-xl text-xs"
                    onClick={() => {
                      setActiveTab("overlays");
                      const jumpT = Math.max(0, selectedTransitionSpan.timelineEnd - 1.2);
                      seekToPlayhead(jumpT);
                      setIsPlaying(true);
                    }}
                  >
                    <Play className="h-3.5 w-3.5" />
                    Preview Cut
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-9 rounded-xl text-xs"
                    onClick={() =>
                      applyTransitionToAllCuts(
                        (selectedTransitionSpan.segment.transition_type || "none") as TransitionType,
                        selectedTransitionSpan.segment.transition_duration ?? 0.4
                      )
                    }
                  >
                    Apply to All
                  </Button>
                </div>

                <p className="text-[10.5px] text-muted-foreground leading-relaxed">
                  Transitions preview live in real time and render natively with FFmpeg{" "}
                  <span className="font-mono">xfade</span> + audio crossfade when you Export MP4.
                </p>
              </div>
            ) : isInsertedSelected && selectedSegment ? (
              /* CLIP INSPECTOR (Per-Clip Audio, Framing, Trim & Order) */
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border">
                  <div className="flex items-center gap-2 min-w-0">
                    <Scissors className="h-4 w-4 text-foreground/80 shrink-0" />
                    <span className="text-xs font-semibold text-foreground truncate">
                      Clip Inspector
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px] rounded-lg"
                    onClick={() => setSelectedSegId("main")}
                  >
                    <ArrowLeft className="h-3 w-3" />
                    All Tabs
                  </Button>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[11px]">Clip Label</Label>
                  <Input
                    value={selectedSegment.label}
                    onChange={(e) => updateSelectedSegment({ label: e.target.value })}
                    className="h-9 text-xs"
                  />
                </div>

                {/* Per-Clip Audio Volume (0%–200%) & Mute — pinned at top for instant access! */}
                {(() => {
                  const segMuted =
                    Boolean(selectedSegment.muted) || (selectedSegment.volume ?? 1) <= 0.005;
                  return (
                    <div className="surface-tray rounded-2xl p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          {segMuted ? (
                            <VolumeX className="h-3.5 w-3.5 text-destructive" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5 text-foreground/80" />
                          )}
                          <span className="text-xs font-semibold text-foreground">Clip Audio</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                            {segMuted ? "Muted" : `${Math.round((selectedSegment.volume ?? 1) * 100)}%`}
                          </span>
                          <Switch
                            checked={!segMuted}
                            onCheckedChange={(on) =>
                              updateSelectedSegment(
                                on
                                  ? {
                                      muted: false,
                                      volume:
                                        (selectedSegment.volume ?? 1) <= 0.005
                                          ? 1.0
                                          : selectedSegment.volume,
                                    }
                                  : { muted: true }
                              )
                            }
                            title="Toggle clip audio on/off"
                          />
                        </div>
                      </div>
                      <Slider
                        min={0}
                        max={2}
                        step={0.05}
                        disabled={Boolean(selectedSegment.muted)}
                        value={[selectedSegment.volume ?? 1]}
                        onValueChange={(v) => {
                          const nextV = Number(v[0].toFixed(2));
                          updateSelectedSegment({ volume: nextV, muted: nextV <= 0.005 });
                        }}
                      />
                    </div>
                  );
                })()}

                {/* 1-Click Whisper Auto-Captions for This Added Clip */}
                {(() => {
                  const selSpan = spans.find((sp) => sp.segment.id === selectedSegment.id);
                  const existingCapCount = selSpan
                    ? displayedCaptionItems.filter((c) => {
                        const mid = 0.5 * (c.start_seconds + c.end_seconds);
                        return mid >= selSpan.timelineStart - 0.04 && mid <= selSpan.timelineEnd + 0.04;
                      }).length
                    : 0;
                  const isBusy = transcribingSegId === selectedSegment.id;
                  return (
                    <div className="surface-tray rounded-2xl p-3.5 space-y-2 border border-sky-500/20">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <Captions className="h-3.5 w-3.5 text-sky-500" />
                          <span className="text-xs font-semibold text-foreground">Auto-Captions</span>
                        </div>
                        <Badge variant="secondary" className="text-[9.5px] font-mono px-1.5 py-0">
                          {existingCapCount} blocks
                        </Badge>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant={existingCapCount > 0 ? "outline" : "default"}
                        className="w-full h-8 rounded-xl text-xs"
                        onClick={() => handleAutoCaptionSegment(selectedSegment)}
                        disabled={transcribingSegId !== null || saving || layoutMode === "uncropped"}
                      >
                        {isBusy ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Transcribing clip...
                          </>
                        ) : (
                          <>
                            <Sparkles className="h-3.5 w-3.5" />
                            {existingCapCount > 0 ? "Re-run Auto-Captions" : "Generate Auto-Captions"}
                          </>
                        )}
                      </Button>
                      {captionStatusMsg && (
                        <p className="text-[10px] text-sky-600 dark:text-sky-400 font-medium">
                          {captionStatusMsg}
                        </p>
                      )}
                    </div>
                  );
                })()}

                <div className="space-y-1.5">
                  <Label className="text-[11px]">Timeline Order</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs rounded-xl"
                      onClick={() => moveSegment(selectedSegment.id, -1)}
                      disabled={segments.findIndex((s) => s.id === selectedSegment.id) <= 0}
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      Move Earlier
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs rounded-xl"
                      onClick={() => moveSegment(selectedSegment.id, 1)}
                      disabled={
                        segments.findIndex((s) => s.id === selectedSegment.id) >= segments.length - 1
                      }
                    >
                      Move Later
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[11px]">9:16 Scaling Mode</Label>
                  <div className="surface-tray rounded-xl p-1 grid grid-cols-2 gap-1">
                    {(
                      [
                        { id: "cover", label: "Fill 9:16 (Cover)" },
                        { id: "contain", label: "Fit + Blur" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          const curZ =
                            selectedSegment.crop_zoom ??
                            (selectedSegment.fit_mode === "contain" ? 0.32 : 1.0);
                          updateSelectedSegment({
                            fit_mode: opt.id,
                            crop_zoom:
                              opt.id === "contain"
                                ? curZ >= 0.995
                                  ? 0.32
                                  : curZ
                                : curZ < 0.995
                                  ? 1.0
                                  : curZ,
                          });
                        }}
                        className={`rounded-lg py-1.5 text-[11px] font-medium cursor-pointer transition-all ${
                          selectedSegment.fit_mode === opt.id
                            ? "bg-primary text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Per-Clip Unrestricted Zoom (0.15x–2.20x) & Pan Controls */}
                {(() => {
                  const segZoom =
                    selectedSegment.crop_zoom ??
                    (selectedSegment.fit_mode === "contain" ? 0.32 : 1.0);
                  const segX = selectedSegment.crop_x ?? 0;
                  const segY = selectedSegment.crop_y ?? 0;
                  return (
                    <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                      <div className="space-y-2">
                        <div className="flex justify-between text-[11px]">
                          <Label>Zoom / Crop Tightness</Label>
                          <span className="tabular-nums font-medium">{segZoom.toFixed(2)}x</span>
                        </div>
                        <Slider
                          min={0.15}
                          max={2.2}
                          step={0.01}
                          value={[segZoom]}
                          onValueChange={(v) => {
                            const nextZ = Number(v[0].toFixed(2));
                            updateSelectedSegment({
                              crop_zoom: nextZ,
                              fit_mode: nextZ < 0.995 ? "contain" : "cover",
                            });
                          }}
                        />
                        <div className="grid grid-cols-4 gap-1 pt-0.5">
                          {(
                            [
                              { z: 0.22, label: "0.22x Card" },
                              { z: 0.32, label: "Full 16:9" },
                              { z: 0.56, label: "0.56x" },
                              { z: 1.0, label: "1.0x Fill" },
                            ] as const
                          ).map((preset) => {
                            const active = Math.abs(segZoom - preset.z) < 0.015;
                            return (
                              <button
                                key={preset.z}
                                type="button"
                                onClick={() =>
                                  updateSelectedSegment({
                                    crop_zoom: preset.z,
                                    fit_mode: preset.z < 0.995 ? "contain" : "cover",
                                  })
                                }
                                className={`rounded-lg py-1 px-1 text-[9.5px] font-medium border transition-all cursor-pointer ${
                                  active
                                    ? "bg-primary text-primary-foreground border-primary"
                                    : "bg-card/80 text-muted-foreground border-border hover:text-foreground"
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px]">
                          <Label>Horizontal Pan (X)</Label>
                          <span className="tabular-nums text-muted-foreground">{Math.round(segX * 100)}%</span>
                        </div>
                        <Slider
                          min={-1}
                          max={1}
                          step={0.05}
                          value={[segX]}
                          onValueChange={(v) => updateSelectedSegment({ crop_x: Number(v[0].toFixed(2)) })}
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px]">
                          <Label>Vertical Pan (Y)</Label>
                          <span className="tabular-nums text-muted-foreground">{Math.round(segY * 100)}%</span>
                        </div>
                        <Slider
                          min={-1}
                          max={1}
                          step={0.05}
                          value={[segY]}
                          onValueChange={(v) => updateSelectedSegment({ crop_y: Number(v[0].toFixed(2)) })}
                        />
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="w-full h-7 text-[10.5px] rounded-xl"
                        onClick={() => applyFramingToAllClips(segZoom, segX, segY)}
                      >
                        Apply Zoom &amp; Pan to All Clips
                      </Button>

                      {/* Canvas Background Color & Blur Strength */}
                      <div className="pt-2.5 border-t border-border space-y-2">
                        <div className="flex items-center justify-between">
                          <Label className="text-[11px] flex items-center gap-1.5">
                            <Palette className="h-3.5 w-3.5 text-amber-500" />
                            Background
                          </Label>
                          <div className="flex rounded-lg border border-border bg-card p-0.5 gap-0.5">
                            {(
                              [
                                { id: "blur", label: "Blur" },
                                { id: "color", label: "Color" },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setBgMode(opt.id)}
                                className={`px-2 py-0.5 rounded-md text-[10px] font-medium cursor-pointer ${
                                  bgMode === opt.id
                                    ? "bg-primary text-primary-foreground"
                                    : "text-muted-foreground hover:text-foreground"
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        {bgMode === "blur" ? (
                          <div className="space-y-1">
                            <div className="flex justify-between text-[10.5px]">
                              <Label>Blur Strength</Label>
                              <span className="font-mono tabular-nums text-muted-foreground">
                                {bgBlur.toFixed(0)}px
                              </span>
                            </div>
                            <Slider
                              min={0}
                              max={40}
                              step={1}
                              value={[bgBlur]}
                              onValueChange={(v) => setBgBlur(v[0])}
                            />
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[10.5px]">
                              <Label>Color</Label>
                              <input
                                type="color"
                                value={bgColor}
                                onChange={(e) => setBgColor(e.target.value)}
                                className="h-4.5 w-6 rounded border border-border bg-transparent cursor-pointer p-0"
                              />
                            </div>
                            <div className="grid grid-cols-8 gap-1">
                              {BG_COLOR_SWATCHES.map((hex) => (
                                <button
                                  key={`ibg_${hex}`}
                                  type="button"
                                  onClick={() => setBgColor(hex)}
                                  style={{ backgroundColor: hex }}
                                  className={`h-4.5 rounded-md border cursor-pointer ${
                                    bgColor.toLowerCase() === hex.toLowerCase()
                                      ? "ring-2 ring-amber-400 border-white"
                                      : "border-border"
                                  }`}
                                />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {/* Trim In / Out for Inserted Clip */}
                <div className="surface-tray rounded-2xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <Label className="text-[11.5px]">Trim Segment</Label>
                    <span className="tabular-nums text-[11px] text-muted-foreground">
                      {((selectedSegment.trim_end ?? selectedSegment.duration) - (selectedSegment.trim_start ?? 0)).toFixed(1)}s
                      {" "}of {selectedSegment.duration.toFixed(1)}s
                    </span>
                  </div>
                  <Slider
                    min={0}
                    max={Math.max(0.5, Number(selectedSegment.duration.toFixed(1)))}
                    step={0.1}
                    minStepsBetweenThumbs={3}
                    value={[
                      selectedSegment.trim_start ?? 0,
                      selectedSegment.trim_end ?? selectedSegment.duration,
                    ]}
                    onValueChange={(vals) => {
                      if (vals.length === 2) {
                        updateSelectedSegment({
                          trim_start: Number(vals[0].toFixed(2)),
                          trim_end: Number(vals[1].toFixed(2)),
                        });
                      }
                    }}
                  />
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div className="space-y-1">
                      <Label className="text-[10px]">In (seconds)</Label>
                      <Input
                        type="number"
                        min={0}
                        max={Math.max(0, (selectedSegment.trim_end ?? selectedSegment.duration) - 0.2)}
                        step={0.5}
                        value={Number((selectedSegment.trim_start ?? 0).toFixed(1))}
                        onChange={(e) => {
                          const v = Math.max(0, Number(e.target.value) || 0);
                          const maxIn = Math.max(0, (selectedSegment.trim_end ?? selectedSegment.duration) - 0.2);
                          updateSelectedSegment({ trim_start: Number(Math.min(v, maxIn).toFixed(2)) });
                        }}
                        className="h-7 text-[11px] tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px]">Out (seconds)</Label>
                      <Input
                        type="number"
                        min={(selectedSegment.trim_start ?? 0) + 0.2}
                        max={selectedSegment.duration}
                        step={0.5}
                        value={Number((selectedSegment.trim_end ?? selectedSegment.duration).toFixed(1))}
                        onChange={(e) => {
                          const v = Number(e.target.value) || selectedSegment.duration;
                          const minOut = (selectedSegment.trim_start ?? 0) + 0.2;
                          updateSelectedSegment({
                            trim_end: Number(Math.max(minOut, Math.min(selectedSegment.duration, v)).toFixed(2)),
                          });
                        }}
                        className="h-7 text-[11px] tabular-nums"
                      />
                    </div>
                  </div>
                </div>

                <Separator />

                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="w-full h-9 rounded-xl text-xs"
                  onClick={() => removeSegment(selectedSegment.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove from Timeline
                </Button>
              </div>
            ) : (
              /* MAIN CLIP 4-TAB INSPECTOR (Text | Framing | Cover | Details) */
              <>
                <div className="p-3 border-b border-border shrink-0">
                  <div className="surface-tray rounded-xl p-1 grid grid-cols-4 gap-1">
                    {(
                      [
                        { id: "overlays", label: "Text", icon: Type },
                        { id: "framing", label: "Framing", icon: Crop },
                        { id: "thumbnail", label: "Cover", icon: ImageIcon },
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
                          className={`rounded-lg py-1.5 px-1 text-[11px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer ${
                            active
                              ? "bg-primary text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          <Icon className="h-3 w-3 shrink-0" />
                          <span>{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
                  {/* TAB: TEXT (Top Hook Banner + Word Captions Style & Position) */}
                  {activeTab === "overlays" && (
                    <>
                      <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-foreground">Top Hook Banner</span>
                            <Badge variant="outline" className="text-[9.5px] px-1.5 py-0 font-semibold">
                              PRO
                            </Badge>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={handleResetOverlays}
                              className="text-[10.5px] text-muted-foreground hover:text-foreground cursor-pointer mr-1"
                              title="Reset hook & caption positions"
                            >
                              <RotateCcw className="h-3 w-3" />
                            </button>
                            <Switch
                              checked={hookItems.length > 0}
                              onCheckedChange={(checked) => {
                                setHookEnabled(checked);
                                if (checked && hookItems.length === 0) {
                                  addHookBannerAt(playhead, hookText.trim() || title.trim() || "Hook Banner");
                                } else if (!checked) {
                                  setHookItems([]);
                                  setSelectedHookId(null);
                                }
                              }}
                              disabled={saving || layoutMode === "uncropped"}
                            />
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10.5px] text-muted-foreground">
                            {hookItems.length} banner{hookItems.length === 1 ? "" : "s"} on timeline
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[10px] rounded-lg"
                            onClick={() => addHookBannerAt(playhead)}
                            disabled={saving || layoutMode === "uncropped"}
                          >
                            <Plus className="h-3 w-3" />
                            Add at Playhead
                          </Button>
                        </div>

                        {hookItems.length > 0 && (
                          <div className="space-y-2.5">
                            <Input
                              value={hookItems[0]?.text ?? hookText}
                              onChange={(e) => {
                                setHookText(e.target.value);
                                if (hookItems[0]) {
                                  updateHookBanner(hookItems[0].id, { text: e.target.value });
                                }
                              }}
                              maxLength={120}
                              placeholder="e.g. Why doomscrolling is an addiction"
                              className="h-8 text-xs"
                              disabled={saving}
                            />

                            <div className="grid grid-cols-4 gap-1">
                              {HOOK_STYLE_OPTIONS.map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => {
                                    setHookStyle(opt.id);
                                    if (hookItems[0]) {
                                      updateHookBanner(hookItems[0].id, { style: opt.id });
                                    }
                                  }}
                                  className={`rounded-lg py-1 px-1 text-[10px] font-medium transition-all cursor-pointer border ${
                                    (hookItems[0]?.style ?? hookStyle) === opt.id
                                      ? "bg-primary text-primary-foreground border-primary"
                                      : "bg-card/75 text-muted-foreground border-border hover:text-foreground"
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Pos Y</Label>
                                  <span className="tabular-nums text-muted-foreground">
                                    {Math.round((hookItems[0]?.y ?? hookY) * 100)}%
                                  </span>
                                </div>
                                <Slider
                                  min={0.06}
                                  max={0.88}
                                  step={0.01}
                                  value={[hookItems[0]?.y ?? hookY]}
                                  onValueChange={(v) => {
                                    setHookY(v[0]);
                                    if (hookItems[0]) {
                                      updateHookBanner(hookItems[0].id, { y: v[0] });
                                    }
                                  }}
                                />
                              </div>
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Size</Label>
                                  <span className="tabular-nums text-muted-foreground">
                                    {(hookItems[0]?.scale ?? hookScale).toFixed(2)}x
                                  </span>
                                </div>
                                <Slider
                                  min={0.7}
                                  max={1.45}
                                  step={0.05}
                                  value={[hookItems[0]?.scale ?? hookScale]}
                                  onValueChange={(v) => {
                                    setHookScale(v[0]);
                                    if (hookItems[0]) {
                                      updateHookBanner(hookItems[0].id, { scale: v[0] });
                                    }
                                  }}
                                />
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            Word Captions ({displayedCaptionItems.length})
                          </span>
                          <div className="flex items-center gap-2">
                            <select
                              aria-label="Auto-Caption Language"
                              value={captionLanguage}
                              onChange={(e) => setCaptionLanguage(e.target.value)}
                              disabled={transcribingSegId !== null || saving}
                              title="Whisper transcription language (English prevents foreign hallucinations on noise/music)"
                              className="h-6 rounded-lg border border-border bg-card px-1.5 text-[10px] text-foreground focus:outline-none cursor-pointer"
                            >
                              <option value="en">English</option>
                              <option value="auto">Auto-Detect</option>
                              <option value="es">Spanish</option>
                              <option value="fr">French</option>
                              <option value="de">German</option>
                              <option value="pt">Portuguese</option>
                              <option value="tl">Tagalog</option>
                              <option value="ja">Japanese</option>
                              <option value="ko">Korean</option>
                            </select>
                            <Switch
                              checked={captionEnabled}
                              onCheckedChange={setCaptionEnabled}
                              disabled={saving || layoutMode === "uncropped"}
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="default"
                            className="h-7 px-2 text-[10px] rounded-lg"
                            onClick={() => {
                              const target = activeSpan?.segment ?? selectedSegment;
                              if (target) void handleAutoCaptionSegment(target);
                            }}
                            disabled={transcribingSegId !== null || saving || layoutMode === "uncropped"}
                            title="Run local Whisper auto-captions on the clip under the playhead"
                          >
                            {transcribingSegId !== null ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Sparkles className="h-3 w-3" />
                            )}
                            Auto-Caption Clip
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-[10px] rounded-lg"
                            onClick={() => void handleAutoCaptionAllClips(true)}
                            disabled={transcribingSegId !== null || saving || layoutMode === "uncropped"}
                            title="Auto-caption every clip on the timeline that doesn't have captions yet"
                          >
                            <Captions className="h-3 w-3 text-sky-500" />
                            Caption All Clips
                          </Button>
                        </div>

                        {captionStatusMsg && (
                          <p className="text-[10px] text-sky-600 dark:text-sky-400 font-medium">
                            {captionStatusMsg}
                          </p>
                        )}

                        <div className="flex items-center justify-between gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[10px] rounded-lg"
                            onClick={() => addCaptionBlockAt(playhead)}
                            disabled={saving || layoutMode === "uncropped"}
                          >
                            <Plus className="h-3 w-3" />
                            Add Caption at Playhead
                          </Button>
                          {captionsCustomized && words.length > 0 && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-6 px-1.5 text-[10px] rounded-lg text-muted-foreground"
                              onClick={resetCaptionsToAutoSync}
                              title="Reset captions back to Whisper auto-sync"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              Auto-Sync
                            </Button>
                          )}
                        </div>

                        {captionEnabled && (
                          <div className="space-y-2.5">
                            <div className="space-y-1.5">
                              {captionPresets.map((p) => {
                                const selected = p.name === captionPreset;
                                return (
                                  <button
                                    key={p.name}
                                    type="button"
                                    onClick={() => setCaptionPreset(p.name)}
                                    className={`w-full rounded-xl p-2 text-left border transition-all cursor-pointer flex items-center justify-between gap-2 ${
                                      selected
                                        ? "bg-primary text-primary-foreground border-primary"
                                        : "bg-card/80 text-foreground border-border hover:bg-card"
                                    }`}
                                  >
                                    <div className="min-w-0">
                                      <p className="text-[11px] font-semibold truncate">{p.name}</p>
                                      <p
                                        className={`text-[9.5px] truncate ${
                                          selected ? "text-primary-foreground/75" : "text-muted-foreground"
                                        }`}
                                      >
                                        {p.uppercase ? "UPPERCASE" : "Mixed"} ·{" "}
                                        {p.active_word_highlight ? "Word pop" : "Static"}
                                      </p>
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <span
                                        className="h-3 w-3 rounded-full border border-black/25"
                                        style={{ backgroundColor: p.primary_color_hex }}
                                      />
                                      <span
                                        className="h-3 w-3 rounded-full border border-black/25"
                                        style={{ backgroundColor: p.highlight_color_hex }}
                                      />
                                    </div>
                                  </button>
                                );
                              })}
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Pos Y</Label>
                                  <span className="tabular-nums text-muted-foreground">
                                    {Math.round(captionY * 100)}%
                                  </span>
                                </div>
                                <Slider
                                  min={0.1}
                                  max={0.92}
                                  step={0.01}
                                  value={[captionY]}
                                  onValueChange={(v) => setCaptionY(v[0])}
                                />
                              </div>
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Size</Label>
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
                                />
                              </div>
                            </div>

                            {/* CUSTOM CAPTION STYLE STUDIO & HEAD TRACKING */}
                            <div className="pt-2.5 border-t border-border space-y-3">
                              <div className="flex items-center justify-between">
                                <span className="text-[11px] font-semibold text-foreground flex items-center gap-1.5">
                                  <Palette className="h-3.5 w-3.5 text-sky-500" />
                                  Custom Style Studio
                                </span>
                                {Object.keys(captionStyleOverride).length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setCaptionStyleOverride({})}
                                    className="text-[10px] text-muted-foreground hover:text-foreground cursor-pointer inline-flex items-center gap-1"
                                  >
                                    <RotateCcw className="h-2.5 w-2.5" />
                                    Reset
                                  </button>
                                )}
                              </div>

                              {/* Font Family + Bold / Italic / Case */}
                              <div className="space-y-2">
                                <div className="flex items-center gap-1.5">
                                  <select
                                    aria-label="Caption Font"
                                    value={activeCaptionStyle.font_name}
                                    onChange={(e) => updateCaptionStyleField({ font_name: e.target.value })}
                                    className="flex-1 h-7 rounded-lg border border-border bg-card px-2 text-[11px] text-foreground focus:outline-none cursor-pointer"
                                  >
                                    {captionFontChoices.map((fn) => (
                                      <option key={fn} value={fn}>
                                        {fn}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() => updateCaptionStyleField({ bold: !activeCaptionStyle.bold })}
                                    title="Bold"
                                    className={`h-7 w-7 rounded-lg border text-[11px] font-black cursor-pointer ${
                                      activeCaptionStyle.bold
                                        ? "bg-primary text-primary-foreground border-primary"
                                        : "bg-card text-muted-foreground border-border"
                                    }`}
                                  >
                                    B
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => updateCaptionStyleField({ italic: !activeCaptionStyle.italic })}
                                    title="Italic"
                                    className={`h-7 w-7 rounded-lg border text-[11px] italic font-serif cursor-pointer ${
                                      activeCaptionStyle.italic
                                        ? "bg-primary text-primary-foreground border-primary"
                                        : "bg-card text-muted-foreground border-border"
                                    }`}
                                  >
                                    I
                                  </button>
                                </div>

                                <div className="grid grid-cols-4 gap-1">
                                  {(
                                    [
                                      { id: "upper", label: "UPPER" },
                                      { id: "normal", label: "Normal" },
                                      { id: "lower", label: "lower" },
                                    ] as { id: TextCase; label: string }[]
                                  ).map((tc) => (
                                    <button
                                      key={tc.id}
                                      type="button"
                                      onClick={() => updateCaptionStyleField({ text_case: tc.id })}
                                      className={`rounded-lg py-1 text-[9.5px] font-medium border cursor-pointer ${
                                        activeCaptionStyle.text_case === tc.id
                                          ? "bg-primary text-primary-foreground border-primary"
                                          : "bg-card/80 text-muted-foreground border-border"
                                      }`}
                                    >
                                      {tc.label}
                                    </button>
                                  ))}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateCaptionStyleField({
                                        active_word_highlight: !activeCaptionStyle.active_word_highlight,
                                      })
                                    }
                                    title="Highlight active spoken word"
                                    className={`rounded-lg py-1 text-[9.5px] font-medium border cursor-pointer ${
                                      activeCaptionStyle.active_word_highlight
                                        ? "bg-amber-500 text-[#181715] border-amber-400 font-semibold"
                                        : "bg-card/80 text-muted-foreground border-border"
                                    }`}
                                  >
                                    Word Pop
                                  </button>
                                </div>
                              </div>

                              {/* Text Color + Highlight Color */}
                              <div className="space-y-2">
                                <div className="flex items-center justify-between text-[10.5px]">
                                  <Label>Text Color</Label>
                                  <input
                                    type="color"
                                    value={activeCaptionStyle.primary_color_hex}
                                    onChange={(e) =>
                                      updateCaptionStyleField({ primary_color_hex: e.target.value })
                                    }
                                    className="h-4.5 w-6 rounded border border-border bg-transparent cursor-pointer p-0"
                                  />
                                </div>
                                <div className="grid grid-cols-8 gap-1">
                                  {CAPTION_COLOR_SWATCHES.map((hex) => (
                                    <button
                                      key={`txt_${hex}`}
                                      type="button"
                                      onClick={() => updateCaptionStyleField({ primary_color_hex: hex })}
                                      style={{ backgroundColor: hex }}
                                      className={`h-4.5 rounded-md border cursor-pointer ${
                                        activeCaptionStyle.primary_color_hex.toLowerCase() === hex.toLowerCase()
                                          ? "ring-2 ring-sky-500 border-white"
                                          : "border-border"
                                      }`}
                                    />
                                  ))}
                                </div>

                                <div className="flex items-center justify-between text-[10.5px] pt-1">
                                  <Label>Active Word Highlight</Label>
                                  <input
                                    type="color"
                                    value={activeCaptionStyle.highlight_color_hex}
                                    onChange={(e) =>
                                      updateCaptionStyleField({ highlight_color_hex: e.target.value })
                                    }
                                    className="h-4.5 w-6 rounded border border-border bg-transparent cursor-pointer p-0"
                                  />
                                </div>
                                <div className="grid grid-cols-8 gap-1">
                                  {CAPTION_COLOR_SWATCHES.map((hex) => (
                                    <button
                                      key={`hi_${hex}`}
                                      type="button"
                                      onClick={() => updateCaptionStyleField({ highlight_color_hex: hex })}
                                      style={{ backgroundColor: hex }}
                                      className={`h-4.5 rounded-md border cursor-pointer ${
                                        activeCaptionStyle.highlight_color_hex.toLowerCase() === hex.toLowerCase()
                                          ? "ring-2 ring-amber-400 border-white"
                                          : "border-border"
                                      }`}
                                    />
                                  ))}
                                </div>
                              </div>

                              {/* Outline, Shadow & Letter Spacing */}
                              <div className="grid grid-cols-2 gap-2.5">
                                <div className="space-y-1">
                                  <div className="flex items-center justify-between text-[10px]">
                                    <Label>Outline ({activeCaptionStyle.outline_width.toFixed(0)})</Label>
                                    <input
                                      type="color"
                                      value={activeCaptionStyle.outline_color_hex}
                                      onChange={(e) =>
                                        updateCaptionStyleField({ outline_color_hex: e.target.value })
                                      }
                                      className="h-3.5 w-4 rounded border border-border bg-transparent cursor-pointer p-0"
                                    />
                                  </div>
                                  <Slider
                                    min={0}
                                    max={12}
                                    step={1}
                                    value={[activeCaptionStyle.outline_width]}
                                    onValueChange={(v) => updateCaptionStyleField({ outline_width: v[0] })}
                                  />
                                </div>
                                <div className="space-y-1">
                                  <div className="flex items-center justify-between text-[10px]">
                                    <Label>Shadow ({activeCaptionStyle.shadow_depth.toFixed(0)})</Label>
                                    <input
                                      type="color"
                                      value={activeCaptionStyle.shadow_color_hex}
                                      onChange={(e) =>
                                        updateCaptionStyleField({ shadow_color_hex: e.target.value })
                                      }
                                      className="h-3.5 w-4 rounded border border-border bg-transparent cursor-pointer p-0"
                                    />
                                  </div>
                                  <Slider
                                    min={0}
                                    max={8}
                                    step={1}
                                    value={[activeCaptionStyle.shadow_depth]}
                                    onValueChange={(v) => updateCaptionStyleField({ shadow_depth: v[0] })}
                                  />
                                </div>
                              </div>

                              <div className="grid grid-cols-2 gap-2.5">
                                <div className="space-y-1">
                                  <div className="flex justify-between text-[10px]">
                                    <Label>Letter Spacing</Label>
                                    <span className="tabular-nums text-muted-foreground">
                                      {activeCaptionStyle.letter_spacing.toFixed(1)}
                                    </span>
                                  </div>
                                  <Slider
                                    min={0}
                                    max={6}
                                    step={0.5}
                                    value={[activeCaptionStyle.letter_spacing]}
                                    onValueChange={(v) => updateCaptionStyleField({ letter_spacing: v[0] })}
                                  />
                                </div>
                                <div className="space-y-1">
                                  <div className="flex justify-between text-[10px]">
                                    <Label>Default X</Label>
                                    <span className="tabular-nums text-muted-foreground">
                                      {Math.round(activeCaptionStyle.position_x * 100)}%
                                    </span>
                                  </div>
                                  <Slider
                                    min={0.12}
                                    max={0.88}
                                    step={0.01}
                                    value={[activeCaptionStyle.position_x]}
                                    onValueChange={(v) => updateCaptionStyleField({ position_x: v[0] })}
                                  />
                                </div>
                              </div>

                              {/* Background Pill / Box Backdrop */}
                              <div className="rounded-xl bg-card/70 border border-border/70 p-2.5 space-y-2">
                                <div className="flex items-center justify-between">
                                  <Label className="text-[10.5px]">Background Pill / Box</Label>
                                  <div className="flex items-center gap-2">
                                    {activeCaptionStyle.box_enabled && (
                                      <input
                                        type="color"
                                        value={activeCaptionStyle.box_color_hex}
                                        onChange={(e) =>
                                          updateCaptionStyleField({ box_color_hex: e.target.value })
                                        }
                                        className="h-4 w-5 rounded border border-border bg-transparent cursor-pointer p-0"
                                      />
                                    )}
                                    <Switch
                                      checked={activeCaptionStyle.box_enabled}
                                      onCheckedChange={(checked) =>
                                        updateCaptionStyleField({
                                          box_enabled: checked,
                                          box_opacity:
                                            checked && activeCaptionStyle.box_opacity < 0.1
                                              ? 0.8
                                              : activeCaptionStyle.box_opacity,
                                        })
                                      }
                                    />
                                  </div>
                                </div>
                                {activeCaptionStyle.box_enabled && (
                                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                                    <div className="space-y-1">
                                      <div className="flex justify-between text-[10px]">
                                        <Label>Opacity</Label>
                                        <span className="tabular-nums text-muted-foreground">
                                          {Math.round(activeCaptionStyle.box_opacity * 100)}%
                                        </span>
                                      </div>
                                      <Slider
                                        min={0.1}
                                        max={1}
                                        step={0.05}
                                        value={[activeCaptionStyle.box_opacity]}
                                        onValueChange={(v) => updateCaptionStyleField({ box_opacity: v[0] })}
                                      />
                                    </div>
                                    <div className="space-y-1">
                                      <div className="flex justify-between text-[10px]">
                                        <Label>Roundness</Label>
                                        <span className="tabular-nums text-muted-foreground">
                                          {activeCaptionStyle.box_radius}px
                                        </span>
                                      </div>
                                      <Slider
                                        min={0}
                                        max={40}
                                        step={2}
                                        value={[activeCaptionStyle.box_radius]}
                                        onValueChange={(v) => updateCaptionStyleField({ box_radius: v[0] })}
                                      />
                                    </div>
                                  </div>
                                )}
                              </div>

                              {/* 1-Click Head Track All Captions */}
                              {displayedCaptionItems.length > 0 && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="w-full h-7.5 text-[10.5px] rounded-xl border-sky-500/35 text-sky-600 dark:text-sky-400"
                                  disabled={trackingOverlayKey !== null || saving}
                                  onClick={() => void handleTrackAllCaptionsToHead("below")}
                                >
                                  {trackingOverlayKey === "caption:all" ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <ScanFace className="h-3.5 w-3.5" />
                                  )}
                                  Head-Track All Captions
                                </Button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  {/* TAB: FRAMING & SPLIT-SCREEN */}
                  {activeTab === "framing" && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                          {layoutMode === "split" ? (
                            <Layers className="h-3.5 w-3.5 opacity-70" />
                          ) : (
                            <Crop className="h-3.5 w-3.5 opacity-70" />
                          )}
                          Layout Mode
                        </span>
                        <button
                          type="button"
                          onClick={handleResetFraming}
                          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reset
                        </button>
                      </div>

                      <div className="surface-tray rounded-xl p-1 grid grid-cols-2 gap-1">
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
                            onClick={() => {
                              setLayoutMode(item.id);
                              if (item.id === "wide" && cropZoom >= 0.99) setCropZoom(0.32);
                              if (item.id === "fill" && cropZoom < 1.0) setCropZoom(1.0);
                            }}
                            className={`rounded-lg py-1.5 text-[11px] font-medium transition-all cursor-pointer ${
                              layoutMode === item.id
                                ? "bg-primary text-primary-foreground shadow-[0_1px_2px_rgba(0,0,0,0.2)]"
                                : "text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>

                      {layoutMode === "split" && (
                        <div className="surface-tray rounded-2xl p-3 space-y-3">
                          <div className="grid grid-cols-2 gap-1.5">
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
                                className="micro-pill rounded-lg py-1 text-[10.5px] text-foreground/80 hover:text-foreground cursor-pointer"
                              >
                                {label}
                              </button>
                            ))}
                          </div>

                          <div className="space-y-1">
                            <div className="flex justify-between text-[11px]">
                              <Label>Facecam Height</Label>
                              <span className="tabular-nums text-muted-foreground">
                                {Math.round(splitRatio * 100)}%
                              </span>
                            </div>
                            <Slider
                              min={0.25}
                              max={0.54}
                              step={0.01}
                              value={[splitRatio]}
                              onValueChange={(v) => setSplitRatio(v[0])}
                            />
                          </div>

                          <div className="space-y-2 pt-1 border-t border-border">
                            <div className="space-y-1">
                              <div className="flex justify-between text-[10.5px]">
                                <Label>Face Zoom</Label>
                                <span className="tabular-nums text-muted-foreground">{faceZoom.toFixed(1)}x</span>
                              </div>
                              <Slider min={1.2} max={4.0} step={0.1} value={[faceZoom]} onValueChange={(v) => setFaceZoom(v[0])} />
                            </div>
                            <div className="grid grid-cols-2 gap-2.5">
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Face X</Label>
                                  <span className="tabular-nums text-muted-foreground">{Math.round(faceX * 100)}%</span>
                                </div>
                                <Slider min={-1} max={1} step={0.04} value={[faceX]} onValueChange={(v) => setFaceX(v[0])} />
                              </div>
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Face Y</Label>
                                  <span className="tabular-nums text-muted-foreground">{Math.round(faceY * 100)}%</span>
                                </div>
                                <Slider min={-1} max={1} step={0.04} value={[faceY]} onValueChange={(v) => setFaceY(v[0])} />
                              </div>
                            </div>
                          </div>

                          <div className="space-y-2 pt-1 border-t border-border">
                            <div className="space-y-1">
                              <div className="flex justify-between text-[10.5px]">
                                <Label>Game Zoom</Label>
                                <span className="tabular-nums text-muted-foreground">{gameZoom.toFixed(2)}x</span>
                              </div>
                              <Slider min={1.0} max={2.2} step={0.05} value={[gameZoom]} onValueChange={(v) => setGameZoom(v[0])} />
                            </div>
                            <div className="grid grid-cols-2 gap-2.5">
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Game X</Label>
                                  <span className="tabular-nums text-muted-foreground">{Math.round(gameX * 100)}%</span>
                                </div>
                                <Slider min={-1} max={1} step={0.05} value={[gameX]} onValueChange={(v) => setGameX(v[0])} />
                              </div>
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Game Y</Label>
                                  <span className="tabular-nums text-muted-foreground">{Math.round(gameY * 100)}%</span>
                                </div>
                                <Slider min={-1} max={1} step={0.05} value={[gameY]} onValueChange={(v) => setGameY(v[0])} />
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {(layoutMode === "fill" || layoutMode === "wide") && (
                        <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                          <div className="space-y-2">
                            <div className="flex justify-between text-[11px]">
                              <Label>Crop Tightness / Zoom</Label>
                              <span className="tabular-nums font-medium">{cropZoom.toFixed(2)}x</span>
                            </div>
                            <Slider
                              min={0.15}
                              max={layoutMode === "wide" ? 0.98 : 2.2}
                              step={0.01}
                              value={[layoutMode === "wide" ? Math.min(cropZoom, 0.98) : cropZoom]}
                              onValueChange={(v) => {
                                const nextZ = Number(v[0].toFixed(2));
                                setCropZoom(nextZ);
                                if (layoutMode === "fill" && nextZ < 0.995) {
                                  setLayoutMode("wide");
                                }
                              }}
                            />
                            <div className="grid grid-cols-4 gap-1 pt-0.5">
                              {(
                                [
                                  { z: 0.22, label: "0.22x Card" },
                                  { z: 0.32, label: "Full 16:9" },
                                  { z: 0.56, label: "0.56x" },
                                  { z: 1.0, label: "1.0x Fill" },
                                ] as const
                              ).map((preset) => {
                                const active = Math.abs(cropZoom - preset.z) < 0.015;
                                return (
                                  <button
                                    key={preset.z}
                                    type="button"
                                    onClick={() => {
                                      setCropZoom(preset.z);
                                      setLayoutMode(preset.z < 0.995 ? "wide" : "fill");
                                    }}
                                    className={`rounded-lg py-1 px-1 text-[9.5px] font-medium border transition-all cursor-pointer ${
                                      active
                                        ? "bg-primary text-primary-foreground border-primary"
                                        : "bg-card/80 text-muted-foreground border-border hover:text-foreground"
                                    }`}
                                  >
                                    {preset.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <div className="flex justify-between text-[11px]">
                              <Label>Horizontal Pan (X)</Label>
                              <span className="tabular-nums text-muted-foreground">{Math.round(cropX * 100)}%</span>
                            </div>
                            <Slider min={-1} max={1} step={0.05} value={[cropX]} onValueChange={(v) => setCropX(v[0])} />
                          </div>
                          <div className="space-y-1.5">
                            <div className="flex justify-between text-[11px]">
                              <Label>Vertical Pan (Y)</Label>
                              <span className="tabular-nums text-muted-foreground">{Math.round(cropY * 100)}%</span>
                            </div>
                            <Slider min={-1} max={1} step={0.05} value={[cropY]} onValueChange={(v) => setCropY(v[0])} />
                          </div>
                          {insertedCount > 0 && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="w-full h-7 text-[10.5px] rounded-xl"
                              onClick={() => applyFramingToAllClips(cropZoom, cropX, cropY)}
                            >
                              Apply Zoom &amp; Pan to All Clips
                            </Button>
                          )}

                          {/* CANVAS BACKGROUND: ADJUSTABLE BLUR OR SOLID COLOR */}
                          <div className="pt-2.5 border-t border-border space-y-2.5">
                            <div className="flex items-center justify-between">
                              <Label className="text-[11px] flex items-center gap-1.5">
                                <Palette className="h-3.5 w-3.5 text-amber-500" />
                                Canvas Background
                              </Label>
                              <div className="flex rounded-lg border border-border bg-card p-0.5 gap-0.5">
                                {(
                                  [
                                    { id: "blur", label: "Blur" },
                                    { id: "color", label: "Color" },
                                  ] as const
                                ).map((opt) => (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setBgMode(opt.id)}
                                    className={`px-2 py-0.5 rounded-md text-[10px] font-medium cursor-pointer transition-colors ${
                                      bgMode === opt.id
                                        ? "bg-primary text-primary-foreground"
                                        : "text-muted-foreground hover:text-foreground"
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            </div>

                            {bgMode === "blur" ? (
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Blur Strength</Label>
                                  <span className="font-mono tabular-nums text-muted-foreground">
                                    {bgBlur.toFixed(0)}px
                                  </span>
                                </div>
                                <Slider
                                  min={0}
                                  max={40}
                                  step={1}
                                  value={[bgBlur]}
                                  onValueChange={(v) => setBgBlur(v[0])}
                                />
                              </div>
                            ) : (
                              <div className="space-y-2">
                                <div className="flex items-center justify-between text-[10.5px]">
                                  <Label>Background Color</Label>
                                  <label className="inline-flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground cursor-pointer">
                                    <span>{bgColor.toUpperCase()}</span>
                                    <input
                                      type="color"
                                      value={bgColor}
                                      onChange={(e) => setBgColor(e.target.value)}
                                      className="h-4.5 w-6 rounded border border-border bg-transparent cursor-pointer p-0"
                                    />
                                  </label>
                                </div>
                                <div className="grid grid-cols-8 gap-1">
                                  {BG_COLOR_SWATCHES.map((hex) => (
                                    <button
                                      key={`bg_${hex}`}
                                      type="button"
                                      onClick={() => setBgColor(hex)}
                                      style={{ backgroundColor: hex }}
                                      title={hex}
                                      className={`h-5 rounded-md border cursor-pointer transition-transform ${
                                        bgColor.toLowerCase() === hex.toLowerCase()
                                          ? "ring-2 ring-amber-400 scale-105 border-white"
                                          : "border-border hover:scale-105"
                                      }`}
                                    />
                                  ))}
                                </div>
                              </div>
                            )}
                            {cropZoom >= 0.995 && layoutMode === "fill" && (
                              <p className="text-[9.5px] text-muted-foreground">
                                Zoom out below 1.0x (or pick Wide Blur) to see the background behind your video.
                              </p>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* TAB: COVER THUMBNAIL STUDIO */}
                  {activeTab === "thumbnail" && (
                    <div className="space-y-3">
                      <div className="surface-tray rounded-2xl p-3 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-foreground">Pick Cover Frame</span>
                          <span className="text-[10.5px] font-mono tabular-nums text-muted-foreground">
                            {thumbTime.toFixed(1)}s
                          </span>
                        </div>

                        <div className="grid grid-cols-3 gap-1.5">
                          {filmstripTimes.map((tVal) => {
                            const selected = Math.abs(thumbTime - tVal) < 0.25;
                            const url = `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?t=${tVal}&thumb_w=180`;
                            return (
                              <button
                                key={tVal}
                                type="button"
                                onClick={() => setThumbTime(tVal)}
                                className={`relative aspect-[9/12] rounded-xl overflow-hidden bg-[#181715] border-2 cursor-pointer transition-all ${
                                  selected ? "border-primary" : "border-border hover:border-foreground/40"
                                }`}
                              >
                                <img src={url} alt={`t=${tVal}s`} loading="lazy" className="h-full w-full object-cover" />
                                <span className="absolute bottom-0.5 inset-x-0.5 text-center rounded bg-black/65 text-[9px] font-mono text-white">
                                  {tVal.toFixed(1)}s
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        <Slider
                          min={0}
                          max={Math.max(0.5, Number((clipDurForThumb - 0.1).toFixed(1)))}
                          step={0.2}
                          value={[Math.min(thumbTime, Math.max(0.5, clipDurForThumb - 0.1))]}
                          onValueChange={(v) => setThumbTime(v[0])}
                        />
                      </div>

                      {/* Thumbnail Zoom & Pan Studio (Independent from video crop!) */}
                      {layoutMode !== "split" && (
                        <div className="surface-tray rounded-2xl p-3 space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-foreground">Thumbnail Zoom &amp; Pan</span>
                            <button
                              type="button"
                              onClick={() => {
                                setThumbZoom(cropZoom);
                                setThumbCropX(cropX);
                                setThumbCropY(cropY);
                              }}
                              className="inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground cursor-pointer"
                              title="Match clip framing"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              Match Clip
                            </button>
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex justify-between text-[10.5px]">
                              <Label>Zoom</Label>
                              <span className="tabular-nums font-medium">{thumbZoom.toFixed(2)}x</span>
                            </div>
                            <Slider
                              min={0.15}
                              max={2.2}
                              step={0.01}
                              value={[thumbZoom]}
                              onValueChange={(v) => setThumbZoom(Number(v[0].toFixed(2)))}
                            />
                            <div className="grid grid-cols-4 gap-1 pt-0.5">
                              {(
                                [
                                  { z: 0.22, label: "0.22x Card" },
                                  { z: 0.32, label: "Full 16:9" },
                                  { z: 0.56, label: "0.56x" },
                                  { z: 1.0, label: "1.0x Fill" },
                                ] as const
                              ).map((preset) => {
                                const active = Math.abs(thumbZoom - preset.z) < 0.015;
                                return (
                                  <button
                                    key={preset.z}
                                    type="button"
                                    onClick={() => setThumbZoom(preset.z)}
                                    className={`rounded-lg py-1 px-1 text-[9.5px] font-medium border transition-all cursor-pointer ${
                                      active
                                        ? "bg-primary text-primary-foreground border-primary"
                                        : "bg-card/80 text-muted-foreground border-border hover:text-foreground"
                                    }`}
                                  >
                                    {preset.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2.5">
                            <div className="space-y-1">
                              <div className="flex justify-between text-[10.5px]">
                                <Label>Pan X</Label>
                                <span className="tabular-nums text-muted-foreground">
                                  {Math.round(thumbCropX * 100)}%
                                </span>
                              </div>
                              <Slider
                                min={-1}
                                max={1}
                                step={0.05}
                                value={[thumbCropX]}
                                onValueChange={(v) => setThumbCropX(Number(v[0].toFixed(2)))}
                              />
                            </div>
                            <div className="space-y-1">
                              <div className="flex justify-between text-[10.5px]">
                                <Label>Pan Y</Label>
                                <span className="tabular-nums text-muted-foreground">
                                  {Math.round(thumbCropY * 100)}%
                                </span>
                              </div>
                              <Slider
                                min={-1}
                                max={1}
                                step={0.05}
                                value={[thumbCropY]}
                                onValueChange={(v) => setThumbCropY(Number(v[0].toFixed(2)))}
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      <div className="surface-tray rounded-2xl p-3 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-foreground">Cover Headline</span>
                          <Switch checked={thumbTextEnabled} onCheckedChange={setThumbTextEnabled} />
                        </div>

                        {thumbTextEnabled && (
                          <div className="space-y-2">
                            <Input
                              value={thumbText}
                              onChange={(e) => setThumbText(e.target.value)}
                              maxLength={120}
                              className="h-8 text-xs"
                              placeholder="Cover headline..."
                            />
                            <div className="grid grid-cols-4 gap-1">
                              {HOOK_STYLE_OPTIONS.map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => setThumbStyle(opt.id)}
                                  className={`rounded-lg py-1 text-[10px] font-medium cursor-pointer border ${
                                    thumbStyle === opt.id
                                      ? "bg-primary text-primary-foreground border-primary"
                                      : "bg-card/75 text-muted-foreground border-border"
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                            <div className="grid grid-cols-2 gap-2.5">
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Pos Y</Label>
                                  <span className="tabular-nums text-muted-foreground">{Math.round(thumbY * 100)}%</span>
                                </div>
                                <Slider min={0.08} max={0.86} step={0.01} value={[thumbY]} onValueChange={(v) => setThumbY(v[0])} />
                              </div>
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Size</Label>
                                  <span className="tabular-nums text-muted-foreground">{thumbScale.toFixed(2)}x</span>
                                </div>
                                <Slider min={0.7} max={1.55} step={0.05} value={[thumbScale]} onValueChange={(v) => setThumbScale(v[0])} />
                              </div>
                            </div>
                          </div>
                        )}

                        <div className="pt-2 border-t border-border flex items-center justify-between">
                          <span className="text-[11px] font-medium text-foreground">Color Pop Boost</span>
                          <Switch checked={thumbVibrancy} onCheckedChange={setThumbVibrancy} />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8 text-xs rounded-xl"
                          onClick={() => handleGenerateThumb(false)}
                          disabled={generatingThumb}
                        >
                          {generatingThumb ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : thumbSavedFlash ? (
                            <Check className="h-3.5 w-3.5" />
                          ) : (
                            <Sparkles className="h-3.5 w-3.5" />
                          )}
                          {thumbSavedFlash ? "Saved" : "Save Cover"}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          className="h-8 text-xs rounded-xl"
                          onClick={() => handleGenerateThumb(true)}
                          disabled={generatingThumb}
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download JPG
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* TAB: DETAILS, AUDIO & MAIN SOURCE TRIM */}
                  {activeTab === "details" && (
                    <div className="space-y-3.5">
                      <div className="space-y-1">
                        <Label className="text-[11px]">Clip Title</Label>
                        <Input
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                          maxLength={160}
                          placeholder="Enter clip title..."
                          className="h-8 text-xs"
                          disabled={saving}
                        />
                      </div>

                      {/* Active Clip Under Playhead (or Selected Clip) Audio Volume & Mute */}
                      {(() => {
                        const audioSeg = activeSpan?.segment ?? selectedSegment;
                        if (!audioSeg) return null;
                        const segMuted =
                          Boolean(audioSeg.muted) || (audioSeg.volume ?? 1) <= 0.005;
                        return (
                          <div className="surface-tray rounded-2xl p-3 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                {segMuted ? (
                                  <VolumeX className="h-3.5 w-3.5 text-destructive shrink-0" />
                                ) : (
                                  <Volume2 className="h-3.5 w-3.5 text-foreground/80 shrink-0" />
                                )}
                                <span className="text-xs font-semibold text-foreground truncate">
                                  Clip Audio ({audioSeg.label})
                                </span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="text-[10.5px] font-mono tabular-nums text-muted-foreground">
                                  {segMuted
                                    ? "Muted"
                                    : `${Math.round((audioSeg.volume ?? 1) * 100)}%`}
                                </span>
                                <Switch
                                  checked={!segMuted}
                                  onCheckedChange={(on) =>
                                    updateSegmentById(
                                      audioSeg.id,
                                      on
                                        ? {
                                            muted: false,
                                            volume:
                                              (audioSeg.volume ?? 1) <= 0.005
                                                ? 1.0
                                                : audioSeg.volume,
                                          }
                                        : { muted: true }
                                    )
                                  }
                                  title="Mute or unmute the current clip's audio"
                                />
                              </div>
                            </div>
                            <Slider
                              min={0}
                              max={2}
                              step={0.05}
                              disabled={Boolean(audioSeg.muted)}
                              value={[audioSeg.volume ?? 1]}
                              onValueChange={(v) => {
                                const nextV = Number(v[0].toFixed(2));
                                updateSegmentById(audioSeg.id, {
                                  volume: nextV,
                                  muted: nextV <= 0.005,
                                });
                              }}
                            />
                          </div>
                        );
                      })()}

                      <div className="space-y-1">
                        <Label className="text-[11px]">Description / Virality Hook</Label>
                        <textarea
                          rows={3}
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          className="w-full rounded-xl border border-input bg-card/85 px-3 py-2 text-xs leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 resize-none"
                        />
                      </div>

                      <Separator />

                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-foreground">Main Source Trim</span>
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {formatMmss(startSec)} – {formatMmss(endSec)} ({mainDurationLen.toFixed(1)}s)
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
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <Label className="text-[10.5px]">Start (s)</Label>
                            <Input
                              type="number"
                              min={0}
                              max={Math.max(0, endSec - 2)}
                              step={0.5}
                              value={startSec}
                              onChange={(e) => setStartSec(Math.max(0, Number(e.target.value) || 0))}
                              className="h-8 text-xs tabular-nums"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-[10.5px]">End (s)</Label>
                            <Input
                              type="number"
                              min={startSec + 2}
                              max={maxTimeline}
                              step={0.5}
                              value={endSec}
                              onChange={(e) =>
                                setEndSec(Math.max(startSec + 2, Number(e.target.value) || startSec + 2))
                              }
                              className="h-8 text-xs tabular-nums"
                            />
                          </div>
                        </div>
                        {timingChanged && (
                          <p className="text-[10.5px] text-amber-600 dark:text-amber-400">
                            Changing source start/end re-cuts the main clip on Save.
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </aside>
        </div>

        {/* BOTTOM RESIZE SPLITTER (Drag vertically to resize timeline, double-click to reset) */}
        <div
          onPointerDown={(e) => startPanelResize(e, "bottom")}
          onDoubleClick={() => setBottomPaneHeight(256)}
          title="Drag up/down to resize timeline · double-click to reset"
          className={`h-1.5 w-full shrink-0 cursor-row-resize flex items-center justify-center border-t border-border transition-colors group ${
            resizingPanel === "bottom" ? "bg-amber-500/45" : "hover:bg-amber-500/30"
          }`}
        >
          <div className="h-[2px] w-12 rounded-full bg-border group-hover:bg-amber-400 transition-colors" />
        </div>

        {/* ============================================================
            3. BOTTOM CAPCUT PRECISION MULTI-TRACK DRAG-AND-DROP TIMELINE (RESIZABLE)
           ============================================================ */}
        <footer
          style={{ height: `${bottomPaneHeight}px` }}
          className="bg-card/90 flex flex-col shrink-0 select-none"
        >
          {/* Timeline Action & Zoom Toolbar */}
          <div className="h-9 px-3 border-b border-border flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5 flex-wrap">
              <Button
                type="button"
                size="sm"
                variant={canSplitAtPlayhead ? "default" : "outline"}
                className="h-6 px-2.5 text-[10.5px] rounded-lg gap-1"
                onClick={handleSplitAtPlayhead}
                disabled={!canSplitAtPlayhead || saving}
                title="Split clip cleanly at the orange playhead (Shortcut: S)"
              >
                <Scissors className="h-3 w-3" />
                Split (S)
              </Button>

              {(selectedHookItem || selectedCaptionItem || selectedShapeItem || selectedAudioItem || (segments.length > 1 && selectedSegment)) && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[10.5px] rounded-lg gap-1 hover:text-destructive hover:border-destructive/40"
                  onClick={() => {
                    if (selectedHookItem) deleteHookBanner(selectedHookItem.id);
                    else if (selectedCaptionItem) deleteCaptionBlock(selectedCaptionItem.id);
                    else if (selectedShapeItem) deleteShapeItem(selectedShapeItem.id);
                    else if (selectedAudioItem) deleteAudioItem(selectedAudioItem.id);
                    else if (selectedSegment && segments.length > 1) removeSegment(selectedSegment.id);
                  }}
                  disabled={saving}
                  title="Delete selected item (Shortcut: Delete)"
                >
                  <Trash2 className="h-3 w-3" />
                  Delete
                </Button>
              )}

              <Button
                type="button"
                size="sm"
                variant={
                  segments.every((s) => Boolean(s.muted) || (s.volume ?? 1) <= 0.005)
                    ? "destructive"
                    : "outline"
                }
                className="h-6 px-2 text-[10.5px] rounded-lg gap-1"
                onClick={toggleMuteAllSegments}
                disabled={saving}
                title="Mute or unmute audio on ALL video clips at once"
              >
                {segments.every((s) => Boolean(s.muted) || (s.volume ?? 1) <= 0.005) ? (
                  <>
                    <VolumeX className="h-3 w-3" />
                    Unmute All
                  </>
                ) : (
                  <>
                    <Volume2 className="h-3 w-3" />
                    Mute All
                  </>
                )}
              </Button>

              <Separator orientation="vertical" className="h-4 mx-0.5" />

              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[10.5px] rounded-lg gap-1"
                onClick={() => triggerUpload("after")}
                disabled={uploadingSlot !== null || saving}
                title="Add a local video clip to the timeline (drag to reorder anywhere)"
              >
                {uploadingSlot !== null ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Plus className="h-3 w-3" />
                )}
                Clip
              </Button>

              <Separator orientation="vertical" className="h-4 mx-0.5" />

              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[10.5px] rounded-lg gap-1"
                onClick={() => addHookBannerAt(playhead)}
                disabled={saving || layoutMode === "uncropped"}
                title="Add a draggable Hook Banner at the orange playhead"
              >
                <Plus className="h-3 w-3 text-amber-500" />
                Banner
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[10.5px] rounded-lg gap-1"
                onClick={() => addCaptionBlockAt(playhead)}
                disabled={saving || layoutMode === "uncropped"}
                title="Add a draggable Caption block at the orange playhead"
              >
                <Plus className="h-3 w-3 text-sky-500" />
                Caption
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[10.5px] rounded-lg gap-1 border-sky-500/35 text-sky-600 dark:text-sky-400"
                onClick={() => {
                  const target = activeSpan?.segment ?? selectedSegment;
                  if (target) void handleAutoCaptionSegment(target);
                }}
                disabled={transcribingSegId !== null || saving || layoutMode === "uncropped"}
                title="Generate Whisper word-by-word auto-captions for the current clip under the playhead"
              >
                {transcribingSegId !== null ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Captions className="h-3 w-3" />
                )}
                {transcribingSegId !== null ? "Captioning..." : "Auto-Caps"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[10.5px] rounded-lg gap-1"
                onClick={() => addShapeAt(playhead, "rounded")}
                disabled={saving || layoutMode === "uncropped"}
                title="Add a customizable Shape with keyframes & object tracking at the playhead"
              >
                <Shapes className="h-3 w-3 text-violet-500" />
                Shape
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[10.5px] rounded-lg gap-1"
                onClick={() => audioUploadInputRef.current?.click()}
                disabled={uploadingAudio || saving}
                title="Upload external music (MP3, WAV, M4A, AAC, OGG, FLAC) — zero re-render"
              >
                {uploadingAudio ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Music className="h-3 w-3 text-emerald-500" />
                )}
                Music
              </Button>
              {audioItems.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[10.5px] rounded-lg gap-1 border-amber-500/40 text-amber-600 dark:text-amber-300"
                  onClick={() => toggleBeatAtPlayhead()}
                  disabled={saving}
                  title="Add or remove a Beat Point at the orange playhead (Shortcut: M)"
                >
                  <span className="h-2 w-2 rounded-full bg-amber-400" />
                  Beat (M)
                </Button>
              )}

              {insertedCount > 0 && (
                <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                  +{insertedCount} clip{insertedCount === 1 ? "" : "s"}
                </Badge>
              )}
              {activeTransitionCount > 0 && (
                <Badge variant="secondary" className="text-[10px] px-1.5 py-0 text-amber-600 dark:text-amber-400">
                  <Sparkles className="h-2.5 w-2.5 mr-0.5" />
                  {activeTransitionCount} fx
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-2 text-[10.5px] text-muted-foreground">
              <span className="hidden xl:inline">
                {instantSaveReady
                  ? "Unsaved edits — Save Instantly (0s re-render)"
                  : "Drag playhead · drag clip edges to trim · drag blocks to move"}
              </span>

              {/* Precision Timeline Zoom Controls */}
              <div className="flex items-center gap-0.5 rounded-lg border border-border bg-card/80 px-1 py-0.5">
                <button
                  type="button"
                  onClick={() => setTimelineZoom((z) => Math.max(1, Number((z / 1.4).toFixed(2))))}
                  disabled={timelineZoom <= 1}
                  title="Zoom out timeline"
                  className="h-5 w-5 rounded hover:bg-secondary flex items-center justify-center disabled:opacity-35 cursor-pointer"
                >
                  <ZoomOut className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setTimelineZoom(1)}
                  title="Reset zoom to Fit"
                  className="px-1 text-[10px] font-mono tabular-nums text-foreground hover:text-primary cursor-pointer"
                >
                  {timelineZoom.toFixed(1)}x
                </button>
                <button
                  type="button"
                  onClick={() => setTimelineZoom((z) => Math.min(6, Number((z * 1.4).toFixed(2))))}
                  disabled={timelineZoom >= 6}
                  title="Zoom in for frame-level precision (or Ctrl + Scroll)"
                  className="h-5 w-5 rounded hover:bg-secondary flex items-center justify-center disabled:opacity-35 cursor-pointer"
                >
                  <ZoomIn className="h-3 w-3" />
                </button>
              </div>

              <span className="font-mono tabular-nums text-foreground font-semibold min-w-[56px] text-right">
                {formatTimecode(playhead)}
              </span>
            </div>
          </div>

          {/* Multi-Track Canvas (Fixed Left Legend + Exact 1:1 Scrollable Time Canvas) */}
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* Left Track Legend Column (0px horizontal interference with time coordinates!) */}
            <div className="w-[86px] border-r border-border flex flex-col text-[10px] text-muted-foreground shrink-0 bg-muted/20">
              <div className="h-6 border-b border-border flex items-center justify-center font-mono text-[9.5px]">
                TIME
              </div>
              <div className="h-8 border-b border-border/60 px-1.5 flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1 font-medium">
                  <Type className="h-3 w-3 text-amber-500/90" />
                  Hook
                </span>
                <button
                  type="button"
                  onClick={() => addHookBannerAt(playhead)}
                  disabled={saving || layoutMode === "uncropped"}
                  title="Add Hook Banner at playhead"
                  className="h-4 w-4 rounded hover:bg-secondary text-muted-foreground hover:text-foreground flex items-center justify-center cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
              <div className="h-8 border-b border-border/60 px-1.5 flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1 font-medium">
                  <Captions className="h-3 w-3 text-sky-500/90" />
                  Caps
                </span>
                <button
                  type="button"
                  onClick={() => addCaptionBlockAt(playhead)}
                  disabled={saving || layoutMode === "uncropped"}
                  title="Add Caption block at playhead"
                  className="h-4 w-4 rounded hover:bg-secondary text-muted-foreground hover:text-foreground flex items-center justify-center cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
              <div className="h-7 border-b border-border/60 px-1.5 flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1 font-medium">
                  <Shapes className="h-3 w-3 text-violet-500/90" />
                  Shape
                </span>
                <button
                  type="button"
                  onClick={() => addShapeAt(playhead, "rounded")}
                  disabled={saving || layoutMode === "uncropped"}
                  title="Add keyframed Shape at playhead"
                  className="h-4 w-4 rounded hover:bg-secondary text-muted-foreground hover:text-foreground flex items-center justify-center cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
              <div className="flex-1 min-h-[54px] px-1.5 flex items-center justify-between gap-1 font-medium text-foreground/85">
                <span className="inline-flex items-center gap-1">
                  <Film className="h-3 w-3" />
                  Video
                </span>
                <span className="text-[9px] font-mono text-muted-foreground">
                  {segments.length}
                </span>
              </div>
              {/* Vertical Drag Handle to Extend / Shrink Music Waveform Track Height */}
              <div
                onPointerDown={startMusicTrackResize}
                onDoubleClick={() => setMusicTrackHeight(56)}
                title="Drag up/down to expand audio waveform height · double-click to reset"
                className={`h-1.5 shrink-0 cursor-row-resize flex items-center justify-center border-y border-border/70 transition-colors ${
                  resizingPanel === "music" ? "bg-emerald-500/45" : "hover:bg-emerald-500/30"
                }`}
              >
                <div className="h-[2px] w-6 rounded-full bg-border" />
              </div>
              <div
                style={{ height: `${musicTrackHeight}px` }}
                className="shrink-0 px-1.5 flex flex-col justify-center gap-1"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="inline-flex items-center gap-1 font-medium">
                    <Music className="h-3 w-3 text-emerald-500/90" />
                    Music
                  </span>
                  <button
                    type="button"
                    onClick={() => audioUploadInputRef.current?.click()}
                    disabled={uploadingAudio || saving}
                    title="Upload external music track"
                    className="h-4 w-4 rounded hover:bg-secondary text-muted-foreground hover:text-foreground flex items-center justify-center cursor-pointer"
                  >
                    {uploadingAudio ? (
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    ) : (
                      <Plus className="h-3 w-3" />
                    )}
                  </button>
                </div>
                {timelineBeats.length > 0 && (
                  <span className="text-[8.5px] font-mono text-amber-500 dark:text-amber-400 truncate">
                    ● {timelineBeats.length} beat{timelineBeats.length === 1 ? "" : "s"}
                  </span>
                )}
              </div>
            </div>

            {/* Right Exact 1:1 Pixel-to-Time Scrollable Canvas */}
            <div
              ref={timelineScrollRef}
              onWheel={(e) => {
                if (e.ctrlKey) {
                  e.preventDefault();
                  setTimelineZoom((z) => {
                    const next = e.deltaY < 0 ? z * 1.2 : z / 1.2;
                    return Math.max(1, Math.min(6, Number(next.toFixed(2))));
                  });
                }
              }}
              className="flex-1 min-w-0 overflow-x-auto overflow-y-hidden relative px-3"
            >
              <div
                ref={timelineCanvasRef}
                style={{ width: `${timelineZoom * 100}%`, minWidth: "100%" }}
                className="h-full flex flex-col relative"
              >
                {/* Background Subtle Vertical Grid Lines aligned to Ruler Marks + Golden Beat Guide Lines */}
                <div className="pointer-events-none absolute inset-0 z-[5]">
                  {rulerMarks.map((m) => (
                    <div
                      key={`grid_${m.sec}`}
                      style={{ left: `${m.frac * 100}%` }}
                      className="absolute top-6 bottom-0 w-px bg-border/35"
                    />
                  ))}
                  {timelineBeats.map((bt, bi) => {
                    const bPct = Math.max(0, Math.min(100, (bt.timelineTime / totalDuration) * 100));
                    return (
                      <div
                        key={`beat_guide_${bt.audioId}_${bi}`}
                        style={{ left: `${bPct}%` }}
                        className="absolute top-6 bottom-0 w-px border-l border-dashed border-amber-400/45"
                      />
                    );
                  })}
                </div>

                {/* Click-and-Drag Time Ruler */}
                <div
                  onPointerDown={startPlayheadScrub}
                  className="h-6 border-b border-border relative cursor-ew-resize flex items-center z-20"
                  title="Click or drag anywhere along the ruler to scrub frame-by-frame"
                >
                  {rulerMarks.map((m) => (
                    <div
                      key={`mark_${m.sec}`}
                      style={{
                        left: `${m.frac * 100}%`,
                        transform:
                          m.frac === 0
                            ? "translateX(0%)"
                            : m.frac === 1
                              ? "translateX(-100%)"
                              : "translateX(-50%)",
                      }}
                      className="absolute flex flex-col items-center pointer-events-none"
                    >
                      <span className="text-[9.5px] font-mono tabular-nums text-muted-foreground/85 leading-none">
                        {m.label}
                      </span>
                    </div>
                  ))}
                </div>

                {/* DRAGGABLE ORANGE PLAYHEAD NEEDLE + TOP KNOB (1:1 Exact Time Position!) */}
                <div
                  style={{ left: `${playheadPct}%` }}
                  onPointerDown={startPlayheadScrub}
                  title="Drag playhead left/right to scrub exact timing (Hold Alt to disable snap)"
                  className="absolute top-0 bottom-0 w-3 -translate-x-1/2 z-40 cursor-ew-resize group flex flex-col items-center"
                >
                  {/* Floating live timecode tooltip while dragging */}
                  {isScrubbingPlayhead && (
                    <div className="pointer-events-none absolute top-0.5 -translate-y-full rounded-md bg-amber-500 text-[#181715] px-1.5 py-0.5 text-[9.5px] font-mono font-bold tabular-nums shadow-md whitespace-nowrap">
                      {formatTimecode(playhead)}
                    </div>
                  )}
                  <div className="w-3 h-3 rounded-full bg-amber-500 border-2 border-card shadow-[0_0_8px_rgba(245,158,11,0.75)] mt-[14px] group-hover:scale-125 transition-transform" />
                  <div className="w-[2px] flex-1 bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.6)]" />
                </div>

                {/* Floating Live Trim Feedback Pill */}
                {activeTrimTip && (
                  <div
                    style={{ left: `${activeTrimTip.pct}%` }}
                    className="pointer-events-none absolute top-6 -translate-x-1/2 z-50 rounded-md bg-[#181715] text-amber-300 border border-amber-500/50 px-2 py-0.5 text-[9.5px] font-mono font-semibold tabular-nums shadow-lg whitespace-nowrap"
                  >
                    {activeTrimTip.label}
                  </div>
                )}

                {/* TRACK 1: DRAGGABLE / RESIZABLE HOOK BANNERS TRACK */}
                <div
                  onDoubleClick={(e) => {
                    if (layoutMode === "uncropped") return;
                    const rect = timelineCanvasRef.current?.getBoundingClientRect();
                    if (!rect || rect.width <= 0) return;
                    const t = Math.max(0, Math.min(totalDuration, ((e.clientX - rect.left) / rect.width) * totalDuration));
                    addHookBannerAt(t);
                  }}
                  title="Double-click empty space to add a Hook Banner · drag blocks or ends to move/trim"
                  className="h-8 border-b border-border/50 relative flex items-center z-10"
                >
                  {hookItems.length === 0 && (
                    <span className="pointer-events-none text-[9.5px] text-muted-foreground/50 pl-2">
                      Double-click or press + to add a Hook Banner anywhere
                    </span>
                  )}
                  {hookItems.map((hItem) => {
                    const leftP = Math.max(0, Math.min(100, (hItem.start_seconds / totalDuration) * 100));
                    const widthP = Math.max(
                      1.2,
                      Math.min(100 - leftP, ((hItem.end_seconds - hItem.start_seconds) / totalDuration) * 100)
                    );
                    const isSel = selectedHookId === hItem.id;
                    return (
                      <div
                        key={hItem.id}
                        style={{ left: `${leftP}%`, width: `${widthP}%` }}
                        onPointerDown={(e) => startHookItemDrag(e, hItem, "move")}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedHookId(hItem.id);
                          setSelectedCaptionId(null);
                          setSelectedTransitionSegId(null);
                        }}
                        title={`${hItem.text} (${formatTimecode(hItem.start_seconds)}–${formatTimecode(hItem.end_seconds)}) · Drag to move, drag edges to resize`}
                        className={`group absolute h-6 rounded-md border flex items-center overflow-hidden cursor-grab active:cursor-grabbing transition-colors ${
                          isSel
                            ? "bg-amber-500/35 border-amber-400 ring-1 ring-amber-400/70 z-20"
                            : "bg-amber-500/20 border-amber-500/45 hover:bg-amber-500/30 z-10"
                        }`}
                      >
                        {/* Left Resize Handle */}
                        <div
                          onPointerDown={(e) => startHookItemDrag(e, hItem, "left")}
                          className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-amber-400/70 z-20 flex items-center justify-center"
                        >
                          <div className="w-[2px] h-3 rounded-full bg-amber-300/80 opacity-0 group-hover:opacity-100" />
                        </div>

                        <span className="px-2.5 text-[10px] font-medium text-foreground truncate flex-1 pointer-events-none">
                          {hItem.text || "Hook Banner"}
                          {(hItem.keyframes?.length ?? 0) > 0 ? ` · ${hItem.keyframes!.length}◆` : ""}
                        </span>

                        {(hItem.keyframes || []).map((kf, ki) => {
                          const hSpanDur = Math.max(0.1, hItem.end_seconds - hItem.start_seconds);
                          const kfFrac = (kf.t - hItem.start_seconds) / hSpanDur;
                          if (kfFrac < -0.02 || kfFrac > 1.02) return null;
                          return (
                            <span
                              key={`${hItem.id}_hkf_${ki}`}
                              style={{ left: `${Math.max(2, Math.min(98, kfFrac * 100))}%` }}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedHookId(hItem.id);
                                seekToPlayhead(kf.t);
                              }}
                              title={`Hook keyframe @ ${formatTimecode(kf.t)}`}
                              className="absolute bottom-0.5 -translate-x-1/2 h-1.5 w-1.5 rotate-45 bg-amber-300 border border-black/50 cursor-pointer z-25"
                            />
                          );
                        })}

                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteHookBanner(hItem.id);
                          }}
                          title="Remove banner"
                          className="opacity-0 group-hover:opacity-100 mr-2 h-4 w-4 rounded bg-black/50 hover:bg-red-600 text-white flex items-center justify-center shrink-0 cursor-pointer z-30"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>

                        {/* Right Resize Handle */}
                        <div
                          onPointerDown={(e) => startHookItemDrag(e, hItem, "right")}
                          className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-amber-400/70 z-20 flex items-center justify-center"
                        >
                          <div className="w-[2px] h-3 rounded-full bg-amber-300/80 opacity-0 group-hover:opacity-100" />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* TRACK 2: DRAGGABLE / RESIZABLE / EDITABLE CAPTIONS TRACK */}
                <div
                  onDoubleClick={(e) => {
                    if (layoutMode === "uncropped") return;
                    const rect = timelineCanvasRef.current?.getBoundingClientRect();
                    if (!rect || rect.width <= 0) return;
                    const t = Math.max(0, Math.min(totalDuration, ((e.clientX - rect.left) / rect.width) * totalDuration));
                    addCaptionBlockAt(t);
                  }}
                  title="Double-click empty space to add a Caption · drag blocks or ends to move/trim · click to edit text"
                  className="h-8 border-b border-border/50 relative flex items-center z-10"
                >
                  {(!captionEnabled || displayedCaptionItems.length === 0) && (
                    <span className="pointer-events-none text-[9.5px] text-muted-foreground/50 pl-2">
                      {captionEnabled
                        ? "Double-click or press + to add captions anywhere"
                        : "Captions hidden — enable in Text tab or click + to add"}
                    </span>
                  )}
                  {captionEnabled &&
                    displayedCaptionItems.map((cItem) => {
                      const leftP = Math.max(0, Math.min(100, (cItem.start_seconds / totalDuration) * 100));
                      const widthP = Math.max(
                        0.8,
                        Math.min(100 - leftP, ((cItem.end_seconds - cItem.start_seconds) / totalDuration) * 100)
                      );
                      const isSel = selectedCaptionId === cItem.id;
                      return (
                        <div
                          key={cItem.id}
                          style={{ left: `${leftP}%`, width: `${widthP}%` }}
                          onPointerDown={(e) => startCaptionItemDrag(e, cItem, "move")}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedCaptionId(cItem.id);
                            setSelectedHookId(null);
                            setSelectedTransitionSegId(null);
                          }}
                          title={`${cItem.text} (${formatTimecode(cItem.start_seconds)}–${formatTimecode(cItem.end_seconds)}) · Drag to shift timing, drag edges to stretch, click to edit/delete`}
                          className={`group absolute h-6 rounded-md border flex items-center overflow-hidden cursor-grab active:cursor-grabbing transition-colors ${
                            isSel
                              ? "bg-sky-500/35 border-sky-400 ring-1 ring-sky-400/70 z-20"
                              : "bg-sky-500/18 border-sky-500/40 hover:bg-sky-500/28 z-10"
                          }`}
                        >
                          {/* Left Resize Handle */}
                          <div
                            onPointerDown={(e) => startCaptionItemDrag(e, cItem, "left")}
                            className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-sky-400/80 z-20"
                          />

                          <span className="px-1.5 text-[9.5px] font-medium text-foreground truncate flex-1 pointer-events-none">
                            {cItem.text}
                            {(cItem.keyframes?.length ?? 0) > 0 ? ` · ${cItem.keyframes!.length}◆` : ""}
                          </span>

                          {(cItem.keyframes || []).map((kf, ki) => {
                            const cSpanDur = Math.max(0.1, cItem.end_seconds - cItem.start_seconds);
                            const kfFrac = (kf.t - cItem.start_seconds) / cSpanDur;
                            if (kfFrac < -0.02 || kfFrac > 1.02) return null;
                            return (
                              <span
                                key={`${cItem.id}_ckf_${ki}`}
                                style={{ left: `${Math.max(2, Math.min(98, kfFrac * 100))}%` }}
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedCaptionId(cItem.id);
                                  seekToPlayhead(kf.t);
                                }}
                                title={`Caption keyframe @ ${formatTimecode(kf.t)}`}
                                className="absolute bottom-0.5 -translate-x-1/2 h-1.5 w-1.5 rotate-45 bg-amber-300 border border-black/50 cursor-pointer z-25"
                              />
                            );
                          })}

                          <button
                            type="button"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteCaptionBlock(cItem.id);
                            }}
                            title="Delete caption block"
                            className="opacity-0 group-hover:opacity-100 mr-1.5 h-3.5 w-3.5 rounded bg-black/55 hover:bg-red-600 text-white flex items-center justify-center shrink-0 cursor-pointer z-30"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>

                          {/* Right Resize Handle */}
                          <div
                            onPointerDown={(e) => startCaptionItemDrag(e, cItem, "right")}
                            className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-sky-400/80 z-20"
                          />
                        </div>
                      );
                    })}
                </div>

                {/* TRACK 2.5: DRAGGABLE / KEYFRAMED SHAPES TRACK */}
                <div
                  onDoubleClick={(e) => {
                    if (layoutMode === "uncropped") return;
                    const rect = timelineCanvasRef.current?.getBoundingClientRect();
                    if (!rect || rect.width <= 0) return;
                    const t = Math.max(
                      0,
                      Math.min(totalDuration, ((e.clientX - rect.left) / rect.width) * totalDuration)
                    );
                    addShapeAt(t, "rounded");
                  }}
                  title="Double-click or press + Shape to add a tracked/keyframed shape"
                  className="h-7 border-b border-border/50 relative flex items-center z-10"
                >
                  {shapeItems.length === 0 && (
                    <span className="pointer-events-none text-[9.5px] text-muted-foreground/50 pl-2">
                      Double-click or press + Shape to add color shapes with object tracking
                    </span>
                  )}
                  {shapeItems.map((sItem) => {
                    const leftP = Math.max(0, Math.min(100, (sItem.start_seconds / totalDuration) * 100));
                    const widthP = Math.max(
                      1.2,
                      Math.min(100 - leftP, ((sItem.end_seconds - sItem.start_seconds) / totalDuration) * 100)
                    );
                    const spanDur = Math.max(0.1, sItem.end_seconds - sItem.start_seconds);
                    const isSel = selectedShapeId === sItem.id;
                    return (
                      <div
                        key={sItem.id}
                        style={{ left: `${leftP}%`, width: `${widthP}%` }}
                        onPointerDown={(e) => startShapeTrackDrag(e, sItem, "move")}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedShapeId(sItem.id);
                          setSelectedHookId(null);
                          setSelectedCaptionId(null);
                          setSelectedAudioId(null);
                          setSelectedTransitionSegId(null);
                        }}
                        title={`${sItem.label} (${sItem.keyframes.length} keyframes) · Drag to move or trim`}
                        className={`group absolute h-5 rounded-md border flex items-center overflow-hidden cursor-grab active:cursor-grabbing transition-colors ${
                          isSel
                            ? "bg-violet-500/35 border-violet-400 ring-1 ring-violet-400/75 z-20"
                            : "bg-violet-500/20 border-violet-500/45 hover:bg-violet-500/30 z-10"
                        }`}
                      >
                        <div
                          onPointerDown={(e) => startShapeTrackDrag(e, sItem, "left")}
                          className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-violet-400/80 z-20"
                        />

                        {/* Color swatch dot + label */}
                        <span
                          style={{ backgroundColor: sItem.color }}
                          className="ml-2 h-2.5 w-2.5 rounded-sm border border-white/50 shrink-0 pointer-events-none"
                        />
                        <span className="px-1 text-[9.5px] font-medium text-foreground truncate flex-1 pointer-events-none">
                          {sItem.label}
                          {sItem.keyframes.length > 0 ? ` · ${sItem.keyframes.length}◆` : ""}
                        </span>

                        {/* Live Keyframe Diamond Markers along the block */}
                        {sItem.keyframes.map((kf, ki) => {
                          const kfFrac = (kf.t - sItem.start_seconds) / spanDur;
                          if (kfFrac < -0.02 || kfFrac > 1.02) return null;
                          return (
                            <span
                              key={`${sItem.id}_kf_${ki}`}
                              style={{ left: `${Math.max(2, Math.min(98, kfFrac * 100))}%` }}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedShapeId(sItem.id);
                                seekToPlayhead(kf.t);
                              }}
                              title={`Keyframe @ ${formatTimecode(kf.t)}`}
                              className="absolute bottom-0.5 -translate-x-1/2 h-1.5 w-1.5 rotate-45 bg-amber-300 border border-black/50 cursor-pointer z-25"
                            />
                          );
                        })}

                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteShapeItem(sItem.id);
                          }}
                          title="Delete shape"
                          className="opacity-0 group-hover:opacity-100 mr-1.5 h-3.5 w-3.5 rounded bg-black/55 hover:bg-red-600 text-white flex items-center justify-center shrink-0 cursor-pointer z-30"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>

                        <div
                          onPointerDown={(e) => startShapeTrackDrag(e, sItem, "right")}
                          className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-violet-400/80 z-20"
                        />
                      </div>
                    );
                  })}
                </div>

                {/* TRACK 3: EXACT 1:1 VIDEO SEQUENCE TRACK WITH DEAD-AIR GAPS, DRAGGABLE TRIM HANDLES, DRAG REORDER & FLOATING SEAMS */}
                <div className="flex-1 min-h-[54px] py-1.5 relative z-10">
                  <div className="relative h-full w-full">
                    {spans.map((sp, idx) => {
                      const leftP = (sp.timelineStart / totalDuration) * 100;
                      const widthP = Math.max(
                        0.6,
                        ((sp.timelineEnd - sp.timelineStart) / totalDuration) * 100
                      );
                      const gapBefore = Math.max(0, sp.segment.gap_before ?? 0);
                      const gapStart = Math.max(0, sp.timelineStart - gapBefore);
                      const gapLeftP = (gapStart / totalDuration) * 100;
                      const gapWidthP = ((sp.timelineStart - gapStart) / totalDuration) * 100;
                      const isSel =
                        sp.segment.id === selectedSegId &&
                        !selectedTransitionSegId &&
                        !selectedHookId &&
                        !selectedCaptionId &&
                        !selectedShapeId &&
                        !selectedAudioId;
                      const isBeingDragged = dragReorderState?.segId === sp.segment.id;
                      const nextSpan = idx < spans.length - 1 ? spans[idx + 1] : null;
                      const hasTouchingNext =
                        nextSpan !== null && (nextSpan.segment.gap_before ?? 0) <= 0.04;
                      const tType = sp.segment.transition_type || "none";
                      const hasActiveTrans = tType !== "none";
                      const isTransSel = selectedTransitionSegId === sp.segment.id;

                      const isClipMuted =
                        Boolean(sp.segment.muted) || (sp.segment.volume ?? 1) <= 0.005;

                      return (
                        <React.Fragment key={sp.segment.id}>
                          {/* Dead Air (Empty Black Screen) Indicator when clip is dragged forward */}
                          {gapBefore > 0.08 && gapWidthP > 0.4 && (
                            <div
                              style={{ left: `${gapLeftP}%`, width: `${gapWidthP}%` }}
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = timelineCanvasRef.current?.getBoundingClientRect();
                                if (rect && rect.width > 0) {
                                  const t = Math.max(
                                    0,
                                    Math.min(
                                      totalDuration,
                                      ((e.clientX - rect.left) / rect.width) * totalDuration
                                    )
                                  );
                                  seekToPlayhead(t);
                                }
                              }}
                              title={`Dead Air (Empty Black Screen · ${gapBefore.toFixed(1)}s) · Drag clip left or click × to close`}
                              className="group/gap absolute top-0 bottom-0 rounded-xl border border-dashed border-border/80 bg-black/45 hover:bg-black/60 flex items-center justify-center overflow-hidden cursor-pointer z-[5] transition-colors"
                            >
                              <span className="text-[9px] font-mono text-muted-foreground/85 truncate px-1.5 pointer-events-none">
                                Black · {gapBefore.toFixed(1)}s
                              </span>
                              <button
                                type="button"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const next = segmentsRef.current.map((s) =>
                                    s.id === sp.segment.id ? { ...s, gap_before: 0 } : s
                                  );
                                  applySegmentsWithStickyCaptions(next);
                                }}
                                title="Close dead-air gap"
                                className="opacity-0 group-hover/gap:opacity-100 absolute top-1 right-1 h-4 w-4 rounded bg-black/75 hover:bg-red-600 text-white flex items-center justify-center cursor-pointer transition-opacity"
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          )}

                          {/* Exact-coordinate Video Clip Block */}
                          <div
                            style={{ left: `${leftP}%`, width: `${widthP}%` }}
                            onPointerDown={(e) => startVideoBlockPointer(e, sp)}
                            className={`group absolute top-0 bottom-0 rounded-xl overflow-hidden border-2 transition-[border-color,opacity,box-shadow] cursor-grab active:cursor-grabbing flex flex-col justify-between px-3.5 py-1.5 ${
                              isBeingDragged ? "opacity-55 scale-[0.98]" : ""
                            } ${
                              isSel
                                ? "border-primary ring-2 ring-primary/25 z-20"
                                : "border-foreground/30 hover:border-foreground/55 z-10"
                            }`}
                          >
                            {sp.segment.thumb_url && (
                              <img
                                src={sp.segment.thumb_url}
                                alt=""
                                draggable={false}
                                className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-35"
                              />
                            )}
                            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/35 to-black/50" />

                            {/* LEFT DRAGGABLE TRIM HANDLE */}
                            <div
                              onPointerDown={(e) => startVideoTrim(e, sp.segment.id, "left")}
                              title="Drag left edge to trim clip start (zero re-render)"
                              className="absolute left-0 top-0 bottom-0 w-2.5 cursor-ew-resize z-30 flex items-center justify-center bg-black/25 hover:bg-amber-400/85 transition-colors group/lh"
                            >
                              <div className="w-[2px] h-5 rounded-full bg-white/75 group-hover/lh:bg-[#181715]" />
                            </div>

                            {/* RIGHT DRAGGABLE TRIM HANDLE */}
                            <div
                              onPointerDown={(e) => startVideoTrim(e, sp.segment.id, "right")}
                              title="Drag right edge to trim clip end (zero re-render)"
                              className="absolute right-0 top-0 bottom-0 w-2.5 cursor-ew-resize z-30 flex items-center justify-center bg-black/25 hover:bg-amber-400/85 transition-colors group/rh"
                            >
                              <div className="w-[2px] h-5 rounded-full bg-white/75 group-hover/rh:bg-[#181715]" />
                            </div>

                            {/* Header Row: Clip # + Audio Status + Always-Clickable 1-Click Mute + Delete X */}
                            <div className="relative z-30 flex items-center justify-between gap-1 pointer-events-none">
                              <div className="flex items-center gap-1 min-w-0">
                                <span className="text-[9px] font-mono font-bold px-1.5 py-0.2 rounded bg-black/65 text-white/90 shrink-0">
                                  #{idx + 1}
                                </span>
                                {(isClipMuted || Math.abs((sp.segment.volume ?? 1) - 1) > 0.02) && (
                                  <span
                                    className={`text-[8.5px] font-mono px-1 rounded shrink-0 ${
                                      isClipMuted
                                        ? "bg-red-600/95 text-white"
                                        : "bg-black/65 text-white/90"
                                    }`}
                                  >
                                    {isClipMuted
                                      ? "MUTE"
                                      : `${Math.round((sp.segment.volume ?? 1) * 100)}%`}
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleSegmentMute(sp.segment.id);
                                  }}
                                  title={isClipMuted ? "Unmute this clip" : "Mute this clip"}
                                  className={`pointer-events-auto h-4.5 w-4.5 rounded flex items-center justify-center cursor-pointer transition-colors shrink-0 ${
                                    isClipMuted
                                      ? "bg-red-600/95 text-white hover:bg-red-500"
                                      : "bg-black/70 text-white/90 hover:bg-black/95 hover:text-white"
                                  }`}
                                >
                                  {isClipMuted ? (
                                    <VolumeX className="h-2.5 w-2.5" />
                                  ) : (
                                    <Volume2 className="h-2.5 w-2.5" />
                                  )}
                                </button>

                                {segments.length > 1 && (
                                  <button
                                    type="button"
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      removeSegment(sp.segment.id);
                                    }}
                                    title="Delete this cut"
                                    className="pointer-events-auto opacity-0 group-hover:opacity-100 h-4 w-4 rounded bg-red-600/85 text-white hover:bg-red-600 flex items-center justify-center cursor-pointer transition-opacity shrink-0"
                                  >
                                    <X className="h-2.5 w-2.5" />
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Footer Row: Label + Live Trimmed Duration */}
                            <div className="relative z-10 flex items-center justify-between gap-1 text-white pointer-events-none">
                              <span className="text-[10.5px] font-semibold truncate">{sp.segment.label}</span>
                              <span className="text-[9.5px] font-mono tabular-nums opacity-90 shrink-0">
                                {sp.effectiveDuration.toFixed(1)}s
                              </span>
                            </div>
                          </div>

                          {/* 0px-OFFSET FLOATING TRANSITION SEAM BUTTON RIGHT AT THE EXACT CUT BOUNDARY (hidden across dead-air gaps) */}
                          {hasTouchingNext && (
                            <button
                              type="button"
                              style={{ left: `${(sp.timelineEnd / totalDuration) * 100}%` }}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedHookId(null);
                                setSelectedCaptionId(null);
                                setSelectedShapeId(null);
                                setSelectedAudioId(null);
                                setSelectedTransitionSegId((prev) =>
                                  prev === sp.segment.id ? null : sp.segment.id
                                );
                              }}
                              title={
                                hasActiveTrans
                                  ? `Transition: ${tType} (${(sp.segment.transition_duration ?? 0.4).toFixed(1)}s) — click to edit`
                                  : "Add transition between these clips"
                              }
                              className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 z-30 h-6 w-5 rounded-md border flex items-center justify-center transition-all cursor-pointer shadow-md ${
                                isTransSel
                                  ? "bg-amber-500 text-[#181715] border-amber-300 scale-115"
                                  : hasActiveTrans
                                    ? "bg-amber-500/95 text-[#181715] border-amber-300 hover:scale-110"
                                    : "bg-card/95 border-border text-muted-foreground hover:text-foreground hover:border-foreground/60 hover:scale-110"
                              }`}
                            >
                              <Sparkles className="h-3 w-3" />
                            </button>
                          )}
                        </React.Fragment>
                      );
                    })}

                    {/* Drag-and-Drop Reorder Glowing Insertion Indicator */}
                    {dragReorderState && (() => {
                      const dropPct =
                        dragReorderState.dropIndex <= 0
                          ? 0
                          : dragReorderState.dropIndex >= spans.length
                            ? 100
                            : (spans[dragReorderState.dropIndex].timelineStart / totalDuration) * 100;
                      return (
                        <div
                          style={{ left: `${dropPct}%` }}
                          className="pointer-events-none absolute -top-1 -bottom-1 w-1 -translate-x-1/2 rounded-full bg-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.95)] z-50"
                        />
                      );
                    })()}
                  </div>
                </div>

                {/* VERTICAL RESIZE DIVIDER ABOVE MUSIC TRACK (Drag up/down to inspect audio wavelength clearly!) */}
                <div
                  onPointerDown={startMusicTrackResize}
                  onDoubleClick={() => setMusicTrackHeight(56)}
                  title="Drag up or down to expand the audio waveform clearly · double-click to reset"
                  className={`h-1.5 shrink-0 cursor-row-resize flex items-center justify-center border-y border-border/70 transition-colors z-20 group/mres ${
                    resizingPanel === "music" ? "bg-emerald-500/45" : "hover:bg-emerald-500/30"
                  }`}
                >
                  <div className="h-[2px] w-14 rounded-full bg-border group-hover/mres:bg-emerald-400 transition-colors" />
                </div>

                {/* TRACK 4: RESIZABLE VISUAL WAVEFORM EXTERNAL MUSIC TRACK + BEAT POINTS */}
                <div
                  style={{ height: `${musicTrackHeight}px` }}
                  onDoubleClick={() => audioUploadInputRef.current?.click()}
                  title="Click + Music or double-click to add music · drag bar or edges to position/trim · press M to mark beat points"
                  className="shrink-0 relative flex items-center z-10 py-1"
                >
                  {audioItems.length === 0 && (
                    <span className="pointer-events-none text-[9.5px] text-muted-foreground/50 pl-2">
                      Click + Music or double-click to add external background music (MP3, WAV, M4A)
                    </span>
                  )}
                  {audioItems.map((aItem) => {
                    const leftP = Math.max(0, Math.min(100, (aItem.start_seconds / totalDuration) * 100));
                    const spanDur = Math.max(0.1, aItem.end_seconds - aItem.start_seconds);
                    const widthP = Math.max(
                      1.4,
                      Math.min(100 - leftP, (spanDur / totalDuration) * 100)
                    );
                    const isSel = selectedAudioId === aItem.id;
                    const wfData = aItem.media_url ? waveformsByUrl[aItem.media_url] : undefined;
                    const visibleBeats = (aItem.beats || []).filter(
                      (bt) => bt >= aItem.trim_start - 0.02 && bt <= aItem.trim_start + spanDur + 0.02
                    );
                    return (
                      <div
                        key={aItem.id}
                        style={{ left: `${leftP}%`, width: `${widthP}%` }}
                        onPointerDown={(e) => startAudioItemDrag(e, aItem, "move")}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedAudioId(aItem.id);
                          setSelectedHookId(null);
                          setSelectedCaptionId(null);
                          setSelectedShapeId(null);
                          setSelectedTransitionSegId(null);
                        }}
                        title={`${aItem.label} (${Math.round(aItem.volume * 100)}% vol · ${formatTimecode(aItem.start_seconds)}–${formatTimecode(aItem.end_seconds)}) · Drag to move or trim · Press M to mark beats`}
                        className={`group absolute top-1 bottom-1 rounded-lg border overflow-hidden cursor-grab active:cursor-grabbing transition-colors ${
                          aItem.muted ? "opacity-50" : ""
                        } ${
                          isSel
                            ? "bg-emerald-950/65 border-emerald-400 ring-1 ring-emerald-400/75 z-20"
                            : "bg-emerald-950/45 border-emerald-500/45 hover:bg-emerald-950/55 z-10"
                        }`}
                      >
                        {/* High-DPI Live Audio Waveform Canvas */}
                        <AudioWaveformCanvas
                          waveform={wfData}
                          trimStart={aItem.trim_start}
                          spanDuration={spanDur}
                          volume={aItem.volume}
                          muted={aItem.muted}
                          className="pointer-events-none absolute inset-0 h-full w-full"
                        />

                        {/* Beat Points on Waveform (Click to seek · Alt-click or right-click to delete) */}
                        {visibleBeats.map((bt, bi) => {
                          const frac = Math.max(
                            0.005,
                            Math.min(0.995, (bt - aItem.trim_start) / spanDur)
                          );
                          const timelineT = aItem.start_seconds + (bt - aItem.trim_start);
                          return (
                            <button
                              key={`${aItem.id}_beat_${bi}`}
                              type="button"
                              style={{ left: `${frac * 100}%` }}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (e.altKey) {
                                  removeBeatPoint(aItem.id, bt);
                                } else {
                                  setSelectedAudioId(aItem.id);
                                  seekToPlayhead(timelineT);
                                }
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                removeBeatPoint(aItem.id, bt);
                              }}
                              title={`Beat @ ${formatTimecode(timelineT)} · Click to jump · Right-click or Alt+click to remove`}
                              className="absolute top-0 bottom-0 -translate-x-1/2 w-3 flex flex-col items-center justify-start pt-0.5 cursor-pointer z-25 group/bt"
                            >
                              <span className="h-2.5 w-2.5 rounded-full bg-amber-400 border border-[#181715] shadow-[0_0_8px_rgba(251,191,36,0.95)] group-hover/bt:scale-125 transition-transform shrink-0" />
                              <span className="w-[1.5px] flex-1 bg-amber-400/75 group-hover/bt:bg-amber-300" />
                            </button>
                          );
                        })}

                        {/* Left Trim Handle */}
                        <div
                          onPointerDown={(e) => startAudioItemDrag(e, aItem, "left")}
                          className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-emerald-400/80 z-30 flex items-center justify-center"
                        >
                          <div className="w-[2px] h-4 rounded-full bg-emerald-200/80 opacity-0 group-hover:opacity-100" />
                        </div>

                        {/* Compact Floating Top-Left Label Pill (keeps waveform clearly visible!) */}
                        <div className="pointer-events-none absolute top-1 left-2.5 right-7 flex items-center gap-1.5 z-20">
                          <span className="inline-flex items-center gap-1 rounded bg-black/60 backdrop-blur-[2px] px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-100 max-w-full truncate">
                            <Music className="h-2.5 w-2.5 text-emerald-400 shrink-0" />
                            <span className="truncate">
                              {aItem.label} · {Math.round(aItem.volume * 100)}%
                            </span>
                            {visibleBeats.length > 0 && (
                              <span className="text-amber-300 font-mono shrink-0">
                                · {visibleBeats.length}●
                              </span>
                            )}
                          </span>
                        </div>

                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteAudioItem(aItem.id);
                          }}
                          title="Remove music track"
                          className="opacity-0 group-hover:opacity-100 absolute top-1 right-2.5 h-4 w-4 rounded bg-black/65 hover:bg-red-600 text-white flex items-center justify-center shrink-0 cursor-pointer z-30"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>

                        {/* Right Trim Handle */}
                        <div
                          onPointerDown={(e) => startAudioItemDrag(e, aItem, "right")}
                          className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-emerald-400/80 z-30 flex items-center justify-center"
                        >
                          <div className="w-[2px] h-4 rounded-full bg-emerald-200/80 opacity-0 group-hover:opacity-100" />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </footer>
    </>
  );

  if (embedded) {
    return (
      <div className="w-full h-full bg-background text-foreground flex flex-col overflow-hidden">
        {studioWorkspace}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent
        hideClose
        className="inset-0 left-0 top-0 translate-x-0 translate-y-0 w-screen max-w-none h-screen max-h-none p-0 gap-0 flex flex-col overflow-hidden rounded-none border-0"
      >
        <DialogTitle className="sr-only">
          Clipdot Studio — Edit Clip #{String(clip.index).padStart(2, "0")}
        </DialogTitle>
        <DialogDescription className="sr-only">
          CapCut-style instant timeline editor for adding clips, editing hook banners, captions, shapes, framing, and cover thumbnails.
        </DialogDescription>
        {studioWorkspace}
      </DialogContent>
    </Dialog>
  );
}
