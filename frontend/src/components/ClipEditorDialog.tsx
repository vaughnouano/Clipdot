import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Captions,
  Check,
  Clock,
  Crop,
  Download,
  Film,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  Scissors,
  SkipBack,
  Sparkles,
  Square,
  Trash2,
  Type,
  Upload,
  Volume2,
  VolumeX,
  X,
  Zap,
} from "lucide-react";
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
  findActiveCaptionState,
  getHookBannerStyle,
  groupWordsIntoChunks,
  HOOK_STYLE_OPTIONS,
  resolveCaptionPreset,
} from "@/lib/overlays";
import type {
  CaptionPresetInfo,
  ClipJobGroup,
  HookStyle,
  LayoutMode,
  RenderedClip,
  TimelineSegment,
  TransitionType,
  WordCue,
} from "@/types";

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
    transition_type: TransitionType;
    transition_duration: number;
  }[];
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
  allJobs: ClipJobGroup[];
  initialTab?: EditorTab;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (clip: RenderedClip, payload: ClipEditPayload) => Promise<void>;
  onGenerateThumbnail: (clip: RenderedClip, payload: ThumbnailGeneratePayload) => Promise<RenderedClip>;
}

interface ComputedSegmentSpan {
  segment: TimelineSegment;
  index: number;
  timelineStart: number;
  timelineEnd: number;
  effectiveDuration: number;
  role: "before" | "main" | "after";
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

  // Framing & Split-screen
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("fill");
  const [cropZoom, setCropZoom] = useState(1.0);
  const [cropX, setCropX] = useState(0.0);
  const [cropY, setCropY] = useState(0.0);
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

  // Thumbnail Studio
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

  // CapCut Multi-Segment Timeline State
  const [segments, setSegments] = useState<TimelineSegment[]>([]);
  const [initialSegJson, setInitialSegJson] = useState("[]");
  const [selectedSegId, setSelectedSegId] = useState<string>("main");
  const [selectedTransitionSegId, setSelectedTransitionSegId] = useState<string | null>(null);
  const [uploadingSlot, setUploadingSlot] = useState<"before" | "after" | null>(null);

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
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const pendingInsertPosRef = useRef<"before" | "after">("before");
  const timelineRulerRef = useRef<HTMLDivElement | null>(null);
  const desiredLocalSeekRef = useRef<number | null>(null);

  // Initialize studio state whenever clip opens
  useEffect(() => {
    if (!clip || !open) return;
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
    setThumbSavedFlash(false);
    setThumbFrameSrc(
      `/api/clips/${encodeURIComponent(clip.video_slug)}/${clip.index}/frame?t=${initThumbT}&v=${Date.now()}`
    );

    const initSegs: TimelineSegment[] =
      clip.timeline_segments && clip.timeline_segments.length > 0
        ? clip.timeline_segments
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
    setPlayhead(0);
    setIsPlaying(false);
    setCancellingEdit(false);
    setError(null);
  }, [clip, open, initialTab, captionPresets]);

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

  // Compute proportional timeline spans for all segments (supporting split Main slices!)
  const { spans, totalDuration, mainSpans } = useMemo(() => {
    const firstMainIdx = segments.findIndex((s) => s.kind === "main");
    let cursor = 0;
    const list: ComputedSegmentSpan[] = segments.map((seg, idx) => {
      const ts = Math.max(0, seg.trim_start ?? 0);
      const te = Math.max(ts + 0.2, seg.trim_end ?? seg.duration);
      const eff = Math.max(0.2, Number((te - ts).toFixed(2)));
      const start = cursor;
      cursor += eff;
      const role: "before" | "main" | "after" =
        seg.kind === "main" ? "main" : firstMainIdx >= 0 && idx < firstMainIdx ? "before" : "after";
      return {
        segment: seg,
        index: idx,
        timelineStart: start,
        timelineEnd: cursor,
        effectiveDuration: eff,
        role,
      };
    });
    return {
      spans: list,
      totalDuration: Math.max(0.5, cursor),
      mainSpans: list.filter((s) => s.role === "main"),
    };
  }, [segments]);

  // Determine which segment is currently under the playhead
  const activeSpan = useMemo(() => {
    if (spans.length === 0) return null;
    for (const sp of spans) {
      if (playhead < sp.timelineEnd - 0.01) return sp;
    }
    return spans[spans.length - 1];
  }, [spans, playhead]);

  const activeMediaUrl = activeSpan?.segment.media_url || clip?.raw_video_url || clip?.media_url || "";
  const activeSegId = activeSpan?.segment.id || "main";
  const isOnMainSegment = activeSpan?.segment.kind === "main";
  const mainLocalTime =
    isOnMainSegment && activeSpan
      ? Math.max(0, (activeSpan.segment.trim_start ?? 0) + (playhead - activeSpan.timelineStart))
      : null;

  // Compute live CSS transition effect when playhead crosses an active transition seam!
  const liveTransitionFx = useMemo(() => {
    if (!activeSpan || activeTab === "thumbnail") {
      return { videoStyle: undefined as React.CSSProperties | undefined, flashOverlay: null as string | null, flashOpacity: 0 };
    }
    // Check outgoing transition leaving activeSpan into activeSpan.index + 1
    const outType = activeSpan.segment.transition_type || "none";
    const outHalf = Math.min(0.6, (activeSpan.segment.transition_duration ?? 0.4) * 0.5);
    const timeToEnd = activeSpan.timelineEnd - playhead;
    if (activeSpan.index < spans.length - 1 && outType !== "none" && timeToEnd >= 0 && timeToEnd < outHalf) {
      const p = 1 - timeToEnd / Math.max(0.05, outHalf); // 0 -> 1 leaving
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

    // Check incoming transition arriving from spans[activeSpan.index - 1]
    if (activeSpan.index > 0) {
      const prevSeg = spans[activeSpan.index - 1].segment;
      const inType = prevSeg.transition_type || "none";
      const inHalf = Math.min(0.6, (prevSeg.transition_duration ?? 0.4) * 0.5);
      const timeFromStart = playhead - activeSpan.timelineStart;
      if (inType !== "none" && timeFromStart >= 0 && timeFromStart < inHalf) {
        const p = 1 - timeFromStart / Math.max(0.05, inHalf); // 1 -> 0 entering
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

  const captionChunks = useMemo(() => groupWordsIntoChunks(words), [words]);
  const activeCaption = useMemo(() => {
    if (!captionEnabled || !isOnMainSegment || mainLocalTime === null) return null;
    return findActiveCaptionState(captionChunks, mainLocalTime);
  }, [captionEnabled, isOnMainSegment, mainLocalTime, captionChunks]);

  // Sync video element when switching active segment across timeline boundaries
  useEffect(() => {
    const vid = mainVideoRef.current;
    if (!vid || !activeSpan || activeTab === "thumbnail") return;
    const localT = Math.max(
      activeSpan.segment.trim_start ?? 0,
      (activeSpan.segment.trim_start ?? 0) + (playhead - activeSpan.timelineStart)
    );
    desiredLocalSeekRef.current = localT;

    const applySeekAndPlay = () => {
      if (!mainVideoRef.current) return;
      const targetT = desiredLocalSeekRef.current ?? localT;
      if (Math.abs(mainVideoRef.current.currentTime - targetT) > 0.12) {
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

  // Drive smooth playhead clock + auto-advance across Before -> Main -> After clips
  useEffect(() => {
    if (!isPlaying || !activeSpan || activeTab === "thumbnail") {
      mainVideoRef.current?.pause();
      auxVideoRef.current?.pause();
      return;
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
      const cur = v.currentTime;

      if (auxVideoRef.current && Math.abs(auxVideoRef.current.currentTime - cur) > 0.18) {
        auxVideoRef.current.currentTime = cur;
      }

      if (cur >= trimE - 0.04 || v.ended) {
        const nextSpan = spans[activeSpan.index + 1];
        if (nextSpan) {
          desiredLocalSeekRef.current = nextSpan.segment.trim_start ?? 0;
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
        Math.min(activeSpan.timelineEnd, activeSpan.timelineStart + (cur - trimS))
      );
      setPlayhead(nextPlayhead);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, activeSpan, spans, totalDuration, activeTab]);

  // Keyboard shortcuts: Space = Play/Pause, S = Split at Playhead
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlayPause();
      } else if ((e.key === "s" || e.key === "S") && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        handleSplitAtPlayhead();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isPlaying, playhead, totalDuration, activeTab, activeSpan, segments]);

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
    Math.abs(captionScale - (clip.caption_scale ?? 1.0)) > 0.005 ||
    segmentsChanged;

  const needsCompose = timingChanged || visualChanged;
  const instantSaveReady = !timingChanged && visualChanged;
  const isWideMode = layoutMode === "wide" || (layoutMode === "fill" && cropZoom < 0.995);

  const activeCaptionStyle = resolveCaptionPreset(captionPresets, captionPreset);
  const hookVisual = getHookBannerStyle(hookStyle, hookScale, 12.5);
  const thumbVisual = getHookBannerStyle(thumbStyle, thumbScale, 13);
  const captionPreviewPx = Math.round(14 * captionScale * 10) / 10;

  const objPosX = `${Math.round((0.5 + 0.5 * cropX) * 100)}%`;
  const objPosY = `${Math.round((0.5 + 0.5 * cropY) * 100)}%`;
  const facePosX = `${Math.round((0.5 + 0.5 * faceX) * 100)}%`;
  const facePosY = `${Math.round((0.5 + 0.5 * faceY) * 100)}%`;
  const gamePosX = `${Math.round((0.5 + 0.5 * gameX) * 100)}%`;
  const gamePosY = `${Math.round((0.5 + 0.5 * gameY) * 100)}%`;

  function seekToPlayhead(nextSec: number) {
    const clamped = Math.max(0, Math.min(totalDuration - 0.02, nextSec));
    setPlayhead(clamped);
    const targetSpan = spans.find((sp) => clamped < sp.timelineEnd - 0.01) ?? spans[spans.length - 1];
    if (targetSpan) {
      const localT = (targetSpan.segment.trim_start ?? 0) + (clamped - targetSpan.timelineStart);
      desiredLocalSeekRef.current = localT;
      if (targetSpan.segment.id === activeSegId && mainVideoRef.current) {
        try {
          mainVideoRef.current.currentTime = localT;
          if (auxVideoRef.current) auxVideoRef.current.currentTime = localT;
        } catch {
          // ignore
        }
      }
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

  function insertSegmentAt(newSeg: TimelineSegment, position: "before" | "after") {
    const segWithTrans: TimelineSegment = {
      ...newSeg,
      transition_type: newSeg.transition_type || "none",
      transition_duration: newSeg.transition_duration ?? 0.4,
    };
    setSegments((prev) => {
      const next = [...prev];
      const anchorIdx = next.findIndex((s) => s.id === selectedSegId);
      const fallbackMainIdx = next.findIndex((s) => s.kind === "main");
      const baseIdx = anchorIdx >= 0 ? anchorIdx : fallbackMainIdx >= 0 ? fallbackMainIdx : 0;
      if (position === "before") {
        next.splice(baseIdx, 0, segWithTrans);
      } else {
        next.splice(baseIdx + 1, 0, segWithTrans);
      }
      return next;
    });
    setSelectedSegId(segWithTrans.id);
    setSelectedTransitionSegId(null);
    setIsPlaying(false);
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
    const offsetInSeg = playhead - activeSpan.timelineStart;
    const splitPoint = Number((trimS + offsetInSeg).toFixed(2));
    if (splitPoint <= trimS + 0.2 || splitPoint >= trimE - 0.2) return;

    const rightId = `${seg.kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const baseLabel = seg.label.replace(/\s*\(Pt \d+\)$/i, "").trim();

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

    setSegments((prev) => {
      const idx = prev.findIndex((s) => s.id === seg.id);
      if (idx < 0) return prev;
      const next = [...prev];
      next.splice(idx, 1, leftHalf, rightHalf);
      return next;
    });
    setSelectedSegId(rightId);
    setSelectedTransitionSegId(null);
    setIsPlaying(false);
  }

  function updateTransitionForSegment(
    segId: string,
    patch: { transition_type?: TransitionType; transition_duration?: number }
  ) {
    setSegments((prev) => prev.map((s) => (s.id === segId ? { ...s, ...patch } : s)));
  }

  function applyTransitionToAllCuts(tType: TransitionType, tDur: number) {
    setSegments((prev) =>
      prev.map((s, idx) =>
        idx < prev.length - 1
          ? { ...s, transition_type: tType, transition_duration: tDur }
          : s
      )
    );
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
      fit_mode: "cover",
      muted: false,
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
      fit_mode: "cover",
      muted: false,
      media_url: libClip.raw_video_url || libClip.media_url,
      thumb_url: `/api/clips/${encodeURIComponent(libClip.video_slug)}/${libClip.index}/frame?t=1.0&thumb_w=180`,
    };
    insertSegmentAt(seg, position);
  }

  function updateSelectedSegment(patch: Partial<TimelineSegment>) {
    setSegments((prev) =>
      prev.map((seg) => (seg.id === selectedSegId ? { ...seg, ...patch } : seg))
    );
  }

  function moveSegment(segId: string, dir: -1 | 1) {
    setSegments((prev) => {
      const idx = prev.findIndex((s) => s.id === segId);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }

  function removeSegment(segId: string) {
    if (segments.length <= 1) return;
    setSegments((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((s) => s.id !== segId);
      if (selectedSegId === segId) {
        setSelectedSegId(next[0]?.id || "main");
      }
      return next;
    });
    if (selectedTransitionSegId === segId) setSelectedTransitionSegId(null);
    setPlayhead(0);
    setIsPlaying(false);
  }

  function handleTimelineRulerPointer(e: React.MouseEvent<HTMLDivElement>) {
    const rect = timelineRulerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekToPlayhead(ratio * totalDuration);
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

  async function handleSaveStudio(e?: React.FormEvent) {
    e?.preventDefault();
    if (!clip) return;
    if (!title.trim()) {
      setError("Clip title cannot be empty.");
      return;
    }
    if (endSec <= startSec + 2) {
      setError("End time must be at least 2 seconds after start time.");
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
        timeline_segments: serializeSegmentsForCompare(segments),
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
  const rulerMarks = [0, 0.2, 0.4, 0.6, 0.8, 1.0].map((frac) => ({
    frac,
    label: formatMmss(frac * totalDuration),
  }));

  const sampleCaptionWords = activeCaption
    ? activeCaption.chunk.words.map((w, wi) => ({
        text: activeCaptionStyle.uppercase ? w.word.toUpperCase() : w.word,
        isActive: activeCaptionStyle.active_word_highlight && wi === activeCaption.activeWordIndex,
      }))
    : !isPlaying && isOnMainSegment && captionEnabled
      ? ["THIS", "HOOK", "WORKS"].map((w, wi) => ({
          text: activeCaptionStyle.uppercase ? w : w.charAt(0) + w.slice(1).toLowerCase(),
          isActive: activeCaptionStyle.active_word_highlight && wi === 1,
        }))
      : null;

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent
        hideClose
        className="w-[96vw] max-w-[1380px] h-[91vh] max-h-[91vh] p-0 gap-0 flex flex-col overflow-hidden rounded-[22px]"
      >
        <DialogTitle className="sr-only">
          Clipdot Studio — Edit Clip #{String(clip.index).padStart(2, "0")}
        </DialogTitle>
        <DialogDescription className="sr-only">
          CapCut-style instant timeline editor for inserting clips before/after, editing hook banner, captions, framing, and cover thumbnail.
        </DialogDescription>

        {/* Hidden local video uploader for + Insert Before / + Insert After */}
        <input
          ref={uploadInputRef}
          type="file"
          accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v"
          className="hidden"
          onChange={handleFileSelected}
        />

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
              className="bg-transparent text-sm font-semibold tracking-[-0.02em] text-foreground focus:outline-none focus:bg-secondary/60 rounded-lg px-2 py-1 min-w-[140px] max-w-[340px] truncate transition-colors"
            />
            <Badge variant="secondary" className="hidden sm:inline-flex text-[10.5px] font-medium gap-1 shrink-0">
              <Zap className="h-3 w-3" />
              Zero-Render Studio
            </Badge>
            <span className="hidden md:inline text-[11px] text-muted-foreground tabular-nums shrink-0">
              {segments.length} {segments.length === 1 ? "clip" : "clips"} · {formatTimecode(totalDuration)}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {error && (
              <span className="hidden xl:inline-flex items-center gap-1.5 text-[11px] text-destructive bg-destructive/10 border border-destructive/25 rounded-lg px-2.5 py-1 max-w-[320px] truncate">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {error}
              </span>
            )}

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
                Close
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
            2. UPPER 3-PANE CAPCUT WORKSPACE (Media Bin | Live Monitor | Inspector)
           ============================================================ */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[264px_1fr_340px] overflow-hidden">
          {/* LEFT PANE: Media, Full Video Clipper & Insert Bin */}
          <aside className="hidden lg:flex flex-col border-r border-border bg-card/55 min-h-0 overflow-hidden">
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

                      <div className="grid grid-cols-2 gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="default"
                          className="h-8 text-[11px] rounded-xl"
                          onClick={() => handleInsertSourceRange("before")}
                          disabled={saving}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Before
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="default"
                          className="h-8 text-[11px] rounded-xl"
                          onClick={() => handleInsertSourceRange("after")}
                          disabled={saving}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          After
                        </Button>
                      </div>
                    </div>
                  )}

                  <Separator />

                  {/* Current Timeline Sequence Order */}
                  <div className="space-y-1.5">
                    <span className="text-[10.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                      Clip Sequence ({segments.length})
                    </span>
                    {spans.map((sp) => {
                      const isSel = sp.segment.id === selectedSegId;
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
                              <span
                                className={`text-[9px] font-semibold uppercase px-1.5 rounded ${
                                  sp.role === "main"
                                    ? "bg-primary text-primary-foreground"
                                    : "bg-secondary text-foreground/80"
                                }`}
                              >
                                {sp.role}
                              </span>
                              <span className="text-[10px] text-muted-foreground tabular-nums ml-auto">
                                {sp.effectiveDuration.toFixed(1)}s
                              </span>
                            </div>
                            <p className="text-[11px] font-medium text-foreground truncate mt-0.5">
                              {sp.segment.label}
                            </p>
                          </div>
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
                      onClick={() => triggerUpload("before")}
                      disabled={uploadingSlot !== null || saving}
                      className="w-full surface-tray hover:bg-secondary/80 rounded-2xl p-3 text-left transition-all cursor-pointer border border-dashed border-border hover:border-foreground/35 flex items-center gap-2.5 disabled:opacity-50"
                    >
                      <div className="h-8 w-8 rounded-xl bg-card border border-border flex items-center justify-center shrink-0">
                        {uploadingSlot === "before" ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Plus className="h-4 w-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground">Insert Before (Intro)</p>
                        <p className="text-[10.5px] text-muted-foreground truncate">
                          MP4, MOV, WebM · plays first
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => triggerUpload("after")}
                      disabled={uploadingSlot !== null || saving}
                      className="w-full surface-tray hover:bg-secondary/80 rounded-2xl p-3 text-left transition-all cursor-pointer border border-dashed border-border hover:border-foreground/35 flex items-center gap-2.5 disabled:opacity-50"
                    >
                      <div className="h-8 w-8 rounded-xl bg-card border border-border flex items-center justify-center shrink-0">
                        {uploadingSlot === "after" ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Plus className="h-4 w-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground">Insert After (Outro)</p>
                        <p className="text-[10.5px] text-muted-foreground truncate">
                          CTA, reaction, or B-roll clip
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
                      {spans.map((sp) => {
                        const isSel = sp.segment.id === selectedSegId;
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
                                <span
                                  className={`text-[9px] font-semibold uppercase px-1.5 py-0.2 rounded ${
                                    sp.role === "main"
                                      ? "bg-primary text-primary-foreground"
                                      : "bg-secondary text-foreground/80"
                                  }`}
                                >
                                  {sp.role}
                                </span>
                                <span className="text-[10px] text-muted-foreground tabular-nums ml-auto">
                                  {sp.effectiveDuration.toFixed(1)}s
                                </span>
                              </div>
                              <p className="text-[11px] font-medium text-foreground truncate mt-0.5">
                                {sp.segment.label}
                              </p>
                            </div>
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
                    Stitch any existing Clipdot clip before or after this short—zero re-rendering.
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
                          <div className="grid grid-cols-2 gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 text-[10.5px] rounded-lg"
                              onClick={() => handleInsertLibraryClip(lc, "before")}
                            >
                              <Plus className="h-3 w-3" />
                              Before
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 text-[10.5px] rounded-lg"
                              onClick={() => handleInsertLibraryClip(lc, "after")}
                            >
                              <Plus className="h-3 w-3" />
                              After
                            </Button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </aside>

          {/* CENTER STAGE: Live Playable 9:16 Video Monitor */}
          <section className="flex flex-col items-center justify-center p-3 sm:p-4 bg-muted/25 dark:bg-[#131210] min-h-0 overflow-hidden relative">
            {/* Monitor Viewport */}
            <div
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
                  ) : thumbFrameSrc && isWideMode ? (
                    <>
                      <img
                        src={thumbFrameSrc}
                        alt="Cover blur bg"
                        className="absolute inset-0 h-full w-full object-cover scale-125 blur-xl opacity-75"
                      />
                      <div className="relative z-10 h-full w-full flex items-center justify-center">
                        <img
                          src={thumbFrameSrc}
                          alt="Cover wide fg"
                          style={{
                            height: `${Math.round(Math.min(0.95, Math.max(0.55, cropZoom)) * 88)}%`,
                            objectPosition: `${objPosX} 50%`,
                            transform: `translateY(${Math.round(cropY * 18)}%)`,
                          }}
                          className="w-full object-cover shadow-[0_6px_20px_rgba(0,0,0,0.45)]"
                        />
                      </div>
                    </>
                  ) : thumbFrameSrc ? (
                    <img
                      src={thumbFrameSrc}
                      alt="Cover preview"
                      style={{
                        objectPosition: `${objPosX} ${objPosY}`,
                        transform: `scale(${Math.max(1, cropZoom)})`,
                        transformOrigin: `${objPosX} ${objPosY}`,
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
                        muted={monitorMuted || Boolean(activeSpan?.segment.muted)}
                        playsInline
                        preload="auto"
                        onClick={togglePlayPause}
                        onLoadedMetadata={() => {
                          if (desiredLocalSeekRef.current !== null && mainVideoRef.current) {
                            mainVideoRef.current.currentTime = desiredLocalSeekRef.current;
                            if (auxVideoRef.current) auxVideoRef.current.currentTime = desiredLocalSeekRef.current;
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
                  <div className="relative h-full w-full">
                    <video
                      key={`aux_wide_${activeMediaUrl}`}
                      ref={auxVideoRef}
                      src={activeMediaUrl}
                      muted
                      playsInline
                      preload="auto"
                      className="absolute inset-0 h-full w-full object-cover scale-125 blur-xl brightness-75 pointer-events-none"
                    />
                    <div className="relative z-10 h-full w-full flex items-center justify-center">
                      <video
                        key={`main_wide_${activeMediaUrl}`}
                        ref={mainVideoRef}
                        src={activeMediaUrl}
                        muted={monitorMuted || Boolean(activeSpan?.segment.muted)}
                        playsInline
                        preload="auto"
                        onClick={togglePlayPause}
                        onLoadedMetadata={() => {
                          if (desiredLocalSeekRef.current !== null && mainVideoRef.current) {
                            mainVideoRef.current.currentTime = desiredLocalSeekRef.current;
                            if (auxVideoRef.current) auxVideoRef.current.currentTime = desiredLocalSeekRef.current;
                          }
                          if (isPlaying) {
                            mainVideoRef.current?.play().catch(() => {});
                            auxVideoRef.current?.play().catch(() => {});
                          }
                        }}
                        style={{
                          height: `${Math.round(Math.min(0.95, Math.max(0.55, cropZoom)) * 88)}%`,
                          objectPosition: `${objPosX} 50%`,
                          transform: `translateY(${Math.round(cropY * 18)}%)`,
                        }}
                        className="w-full object-cover shadow-[0_8px_24px_rgba(0,0,0,0.45)] cursor-pointer"
                      />
                    </div>
                  </div>
                ) : (
                  <video
                    key={`main_fill_${activeMediaUrl}`}
                    ref={mainVideoRef}
                    src={activeMediaUrl}
                    muted={monitorMuted || Boolean(activeSpan?.segment.muted)}
                    playsInline
                    preload="auto"
                    onClick={togglePlayPause}
                    onLoadedMetadata={() => {
                      if (desiredLocalSeekRef.current !== null && mainVideoRef.current) {
                        mainVideoRef.current.currentTime = desiredLocalSeekRef.current;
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
              ) : (
                /* LIVE PLAYABLE INSERTED BEFORE / AFTER CLIP MONITOR */
                activeSpan?.segment.fit_mode === "contain" ? (
                  <div className="relative h-full w-full">
                    <video
                      key={`aux_ins_${activeMediaUrl}`}
                      ref={auxVideoRef}
                      src={activeMediaUrl}
                      muted
                      playsInline
                      preload="auto"
                      className="absolute inset-0 h-full w-full object-cover scale-125 blur-xl brightness-75 pointer-events-none"
                    />
                    <video
                      key={`ins_contain_${activeSegId}_${activeMediaUrl}`}
                      ref={mainVideoRef}
                      src={activeMediaUrl}
                      muted={monitorMuted || Boolean(activeSpan?.segment.muted)}
                      playsInline
                      preload="auto"
                      onClick={togglePlayPause}
                      onLoadedMetadata={() => {
                        if (desiredLocalSeekRef.current !== null && mainVideoRef.current) {
                          mainVideoRef.current.currentTime = desiredLocalSeekRef.current;
                          if (auxVideoRef.current) auxVideoRef.current.currentTime = desiredLocalSeekRef.current;
                        }
                        if (isPlaying) {
                          mainVideoRef.current?.play().catch(() => {});
                          auxVideoRef.current?.play().catch(() => {});
                        }
                      }}
                      className="relative z-10 h-full w-full object-contain cursor-pointer"
                    />
                  </div>
                ) : (
                  <video
                    key={`ins_cover_${activeSegId}_${activeMediaUrl}`}
                    ref={mainVideoRef}
                    src={activeMediaUrl}
                    muted={monitorMuted || Boolean(activeSpan?.segment.muted)}
                    playsInline
                    preload="auto"
                    onClick={togglePlayPause}
                    onLoadedMetadata={() => {
                      if (desiredLocalSeekRef.current !== null && mainVideoRef.current) {
                        mainVideoRef.current.currentTime = desiredLocalSeekRef.current;
                      }
                      if (isPlaying) mainVideoRef.current?.play().catch(() => {});
                    }}
                    className="h-full w-full object-cover cursor-pointer"
                  />
                )
              )}

              {/* LIVE TOP HOOK BANNER OVERLAY (on Main Clip when not in Cover tab) */}
              {activeTab !== "thumbnail" &&
                isOnMainSegment &&
                layoutMode !== "uncropped" &&
                hookEnabled &&
                hookText.trim() && (
                  <div
                    style={{ top: `${Math.round(hookY * 100)}%` }}
                    className="pointer-events-none absolute inset-x-3 -translate-y-1/2 z-20 flex justify-center transition-all duration-75"
                  >
                    <div className={`max-w-[94%] ${hookVisual.className}`} style={hookVisual.inlineStyle}>
                      {hookText.trim()}
                    </div>
                  </div>
                )}

              {/* LIVE WORD-BY-WORD CAPTIONS OVERLAY (on Main Clip when not in Cover tab) */}
              {activeTab !== "thumbnail" &&
                isOnMainSegment &&
                layoutMode !== "uncropped" &&
                sampleCaptionWords && (
                  <div
                    style={{ top: `${Math.round(captionY * 100)}%` }}
                    className="pointer-events-none absolute inset-x-3 -translate-y-1/2 z-20 flex justify-center transition-all duration-75"
                  >
                    <div
                      className="flex flex-wrap items-center justify-center gap-1 font-black tracking-tight text-center leading-tight px-1"
                      style={{
                        fontSize: `${captionPreviewPx}px`,
                        textShadow:
                          "0 2px 5px rgba(0,0,0,0.92), -1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000",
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
                <span className="rounded-full bg-black/55 backdrop-blur-md px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/95">
                  {activeTab === "thumbnail"
                    ? `Cover · ${thumbTime.toFixed(1)}s`
                    : activeSpan?.role === "before"
                      ? `Before · ${activeSpan.segment.label}`
                      : activeSpan?.role === "after"
                        ? `After · ${activeSpan.segment.label}`
                        : "Main Clip"}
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

          {/* RIGHT PANE: Context-Aware CapCut Inspector (Transition | Inserted Clip | Main Clip) */}
          <aside className="border-l border-border bg-card/65 flex flex-col min-h-0 overflow-hidden">
            {selectedTransitionSpan && nextAfterTransitionSpan ? (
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
              /* INSERTED CLIP (BEFORE / AFTER) INSPECTOR */
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border">
                  <div className="flex items-center gap-2 min-w-0">
                    <Scissors className="h-4 w-4 text-foreground/80 shrink-0" />
                    <span className="text-xs font-semibold text-foreground truncate">
                      Inserted Clip Inspector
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
                    Main Clip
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
                        onClick={() => updateSelectedSegment({ fit_mode: opt.id })}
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

                <div className="surface-tray rounded-2xl p-3.5 flex items-center justify-between">
                  <div>
                    <p className="text-xs font-medium text-foreground">Mute This Clip</p>
                    <p className="text-[10.5px] text-muted-foreground">
                      Silence audio on this inserted clip during preview &amp; export.
                    </p>
                  </div>
                  <Switch
                    checked={Boolean(selectedSegment.muted)}
                    onCheckedChange={(v) => updateSelectedSegment({ muted: v })}
                  />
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
                              checked={hookEnabled}
                              onCheckedChange={setHookEnabled}
                              disabled={saving || layoutMode === "uncropped"}
                            />
                          </div>
                        </div>

                        {hookEnabled && (
                          <div className="space-y-2.5">
                            <Input
                              value={hookText}
                              onChange={(e) => setHookText(e.target.value)}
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
                                  onClick={() => setHookStyle(opt.id)}
                                  className={`rounded-lg py-1 px-1 text-[10px] font-medium transition-all cursor-pointer border ${
                                    hookStyle === opt.id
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
                                    {Math.round(hookY * 100)}%
                                  </span>
                                </div>
                                <Slider
                                  min={0.07}
                                  max={0.42}
                                  step={0.01}
                                  value={[hookY]}
                                  onValueChange={(v) => setHookY(v[0])}
                                />
                              </div>
                              <div className="space-y-1">
                                <div className="flex justify-between text-[10.5px]">
                                  <Label>Size</Label>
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
                                />
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="surface-tray rounded-2xl p-3.5 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            Word Captions Style
                          </span>
                          <Switch
                            checked={captionEnabled}
                            onCheckedChange={setCaptionEnabled}
                            disabled={saving || layoutMode === "uncropped"}
                          />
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
                                  min={0.18}
                                  max={0.9}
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
                              if (item.id === "wide" && cropZoom >= 0.99) setCropZoom(0.58);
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
                          <div className="space-y-1.5">
                            <div className="flex justify-between text-[11px]">
                              <Label>Crop Tightness / Zoom</Label>
                              <span className="tabular-nums font-medium">{cropZoom.toFixed(2)}x</span>
                            </div>
                            <Slider
                              min={layoutMode === "wide" ? 0.56 : 1.0}
                              max={layoutMode === "wide" ? 0.92 : 2.0}
                              step={0.02}
                              value={[layoutMode === "wide" ? Math.min(cropZoom, 0.92) : Math.max(cropZoom, 1.0)]}
                              onValueChange={(v) => setCropZoom(v[0])}
                            />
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

                  {/* TAB: DETAILS & MAIN SOURCE TRIM */}
                  {activeTab === "details" && (
                    <div className="space-y-3.5">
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

        {/* ============================================================
            3. BOTTOM CAPCUT MULTI-TRACK TIMELINE DOCK
           ============================================================ */}
        <footer className="h-[196px] border-t border-border bg-card/90 flex flex-col shrink-0 select-none">
          {/* Timeline Action Toolbar */}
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

              {segments.length > 1 && selectedSegment && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[10.5px] rounded-lg gap-1 hover:text-destructive hover:border-destructive/40"
                  onClick={() => removeSegment(selectedSegment.id)}
                  disabled={saving}
                  title="Delete the selected cut from the timeline (zero re-render)"
                >
                  <Trash2 className="h-3 w-3" />
                  Delete Cut
                </Button>
              )}

              <Separator orientation="vertical" className="h-4 mx-0.5" />

              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[10.5px] rounded-lg gap-1"
                onClick={() => triggerUpload("before")}
                disabled={uploadingSlot !== null || saving}
              >
                {uploadingSlot === "before" ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Plus className="h-3 w-3" />
                )}
                Before
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[10.5px] rounded-lg gap-1"
                onClick={() => triggerUpload("after")}
                disabled={uploadingSlot !== null || saving}
              >
                {uploadingSlot === "after" ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Plus className="h-3 w-3" />
                )}
                After
              </Button>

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

            <div className="flex items-center gap-3 text-[10.5px] text-muted-foreground">
              <span className="hidden md:inline">
                {instantSaveReady
                  ? "Unsaved edits — click Save Instantly (0s re-render)"
                  : "Scrub playhead & press S to split · click seams for transitions"}
              </span>
              <span className="font-mono tabular-nums text-foreground font-medium">
                {formatTimecode(playhead)}
              </span>
            </div>
          </div>

          {/* Multi-Track Canvas (Track Labels + Scrubbable Ruler & Tracks) */}
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* Left Track Legend Column */}
            <div className="w-[74px] border-r border-border flex flex-col text-[10px] text-muted-foreground shrink-0 bg-muted/20">
              <div className="h-6 border-b border-border flex items-center justify-center font-mono text-[9.5px]">
                TIME
              </div>
              <div className="h-7 border-b border-border/60 flex items-center justify-center gap-1">
                <Type className="h-3 w-3 opacity-75" />
                <span>Hook</span>
              </div>
              <div className="h-7 border-b border-border/60 flex items-center justify-center gap-1">
                <Captions className="h-3 w-3 opacity-75" />
                <span>Caps</span>
              </div>
              <div className="flex-1 flex items-center justify-center gap-1 font-medium text-foreground/80">
                <Film className="h-3 w-3" />
                <span>Video</span>
              </div>
            </div>

            {/* Right Interactive Track Area */}
            <div className="flex-1 min-w-0 flex flex-col relative px-3">
              {/* Clickable Time Ruler */}
              <div
                ref={timelineRulerRef}
                onClick={handleTimelineRulerPointer}
                className="h-6 border-b border-border relative cursor-pointer flex items-center"
              >
                {rulerMarks.map((m) => (
                  <span
                    key={m.frac}
                    style={{
                      left: `${m.frac * 100}%`,
                      transform:
                        m.frac === 0
                          ? "translateX(0%)"
                          : m.frac === 1
                            ? "translateX(-100%)"
                            : "translateX(-50%)",
                    }}
                    className="absolute text-[9.5px] font-mono tabular-nums text-muted-foreground/80"
                  >
                    {m.label}
                  </span>
                ))}
              </div>

              {/* Tracks Container with Live Vertical Playhead */}
              <div className="flex-1 relative flex flex-col">
                {/* Playhead Needle across all tracks */}
                <div
                  style={{ left: `${playheadPct}%` }}
                  className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-amber-500 z-30 shadow-[0_0_8px_rgba(245,158,11,0.55)]"
                >
                  <div className="w-2.5 h-2.5 rounded-full bg-amber-500 -translate-x-[4px] -translate-y-1.5" />
                </div>

                {/* Track 1: Hook Banner Track (spans every kept Main slice!) */}
                <div className="h-7 border-b border-border/50 relative flex items-center">
                  {hookEnabled &&
                    hookText.trim() &&
                    mainSpans.map((ms) => {
                      const leftP = (ms.timelineStart / totalDuration) * 100;
                      const widthP = (ms.effectiveDuration / totalDuration) * 100;
                      return (
                        <button
                          key={`hook_${ms.segment.id}`}
                          type="button"
                          onClick={() => {
                            setSelectedSegId(ms.segment.id);
                            setSelectedTransitionSegId(null);
                            setActiveTab("overlays");
                          }}
                          style={{ left: `${leftP}%`, width: `${widthP}%` }}
                          className="absolute h-5 rounded-md bg-amber-500/20 border border-amber-500/45 px-2 text-[10px] font-medium text-foreground truncate text-left hover:bg-amber-500/30 transition-colors cursor-pointer"
                          title={`Hook Banner: ${hookText}`}
                        >
                          {hookText}
                        </button>
                      );
                    })}
                </div>

                {/* Track 2: Word Captions Track (spans every kept Main slice!) */}
                <div className="h-7 border-b border-border/50 relative flex items-center">
                  {captionEnabled &&
                    mainSpans.map((ms) => {
                      const leftP = (ms.timelineStart / totalDuration) * 100;
                      const widthP = (ms.effectiveDuration / totalDuration) * 100;
                      return (
                        <button
                          key={`cap_${ms.segment.id}`}
                          type="button"
                          onClick={() => {
                            setSelectedSegId(ms.segment.id);
                            setSelectedTransitionSegId(null);
                            setActiveTab("overlays");
                          }}
                          style={{ left: `${leftP}%`, width: `${widthP}%` }}
                          className="absolute h-5 rounded-md bg-secondary/90 border border-border px-2 text-[10px] text-muted-foreground truncate text-left hover:text-foreground transition-colors cursor-pointer"
                          title={`Captions: ${captionPreset}`}
                        >
                          CC · {captionPreset}
                        </button>
                      );
                    })}
                </div>

                {/* Track 3: Main Video Sequence Track with Clickable Transition Seam Buttons */}
                <div className="flex-1 py-1.5 flex items-center gap-1 min-w-0">
                  {/* Quick + Before slot */}
                  <button
                    type="button"
                    onClick={() => triggerUpload("before")}
                    disabled={uploadingSlot !== null || saving}
                    title="Insert a local video clip BEFORE the selected clip"
                    className="h-full w-7 rounded-xl border border-dashed border-border hover:border-foreground/45 hover:bg-secondary/70 flex items-center justify-center text-muted-foreground hover:text-foreground transition-all cursor-pointer shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>

                  {/* Proportional Video Clip Blocks + Inter-Clip Transition Seam Buttons */}
                  <div className="flex-1 h-full flex items-stretch min-w-0">
                    {spans.map((sp, idx) => {
                      const pct = Math.max(8, (sp.effectiveDuration / totalDuration) * 100);
                      const isSel = sp.segment.id === selectedSegId && !selectedTransitionSegId;
                      const hasNext = idx < spans.length - 1;
                      const tType = sp.segment.transition_type || "none";
                      const hasActiveTrans = tType !== "none";
                      const isTransSel = selectedTransitionSegId === sp.segment.id;

                      return (
                        <React.Fragment key={sp.segment.id}>
                          <div
                            style={{ width: `${pct}%` }}
                            onClick={(e) => {
                              setSelectedSegId(sp.segment.id);
                              setSelectedTransitionSegId(null);
                              // Scrub right to the exact clicked position inside this clip block!
                              const rect = e.currentTarget.getBoundingClientRect();
                              const rel = rect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) : 0;
                              seekToPlayhead(sp.timelineStart + rel * sp.effectiveDuration);
                            }}
                            className={`group relative h-full rounded-xl overflow-hidden border-2 transition-all cursor-pointer flex flex-col justify-between p-1.5 min-w-[60px] ${
                              isSel
                                ? "border-primary ring-2 ring-primary/20"
                                : sp.role === "main"
                                  ? "border-foreground/25 hover:border-foreground/45"
                                  : "border-amber-500/45 hover:border-amber-500/80"
                            }`}
                          >
                            {sp.segment.thumb_url && (
                              <img
                                src={sp.segment.thumb_url}
                                alt=""
                                className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30"
                              />
                            )}
                            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/35 to-black/45" />

                            <div className="relative z-10 flex items-center justify-between gap-1">
                              <span
                                className={`text-[9px] font-bold uppercase px-1.5 py-0.2 rounded ${
                                  sp.role === "main"
                                    ? "bg-white text-[#181715]"
                                    : "bg-amber-400 text-[#181715]"
                                }`}
                              >
                                {sp.role}
                              </span>

                              {segments.length > 1 && (
                                <div className="flex items-center gap-0.5 opacity-80 group-hover:opacity-100">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      moveSegment(sp.segment.id, -1);
                                    }}
                                    title="Move earlier"
                                    className="h-4 w-4 rounded bg-black/55 text-white hover:bg-black/85 flex items-center justify-center cursor-pointer"
                                  >
                                    <ArrowLeft className="h-2.5 w-2.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      moveSegment(sp.segment.id, 1);
                                    }}
                                    title="Move later"
                                    className="h-4 w-4 rounded bg-black/55 text-white hover:bg-black/85 flex items-center justify-center cursor-pointer"
                                  >
                                    <ArrowRight className="h-2.5 w-2.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      removeSegment(sp.segment.id);
                                    }}
                                    title="Delete this cut"
                                    className="h-4 w-4 rounded bg-red-600/80 text-white hover:bg-red-600 flex items-center justify-center cursor-pointer"
                                  >
                                    <X className="h-2.5 w-2.5" />
                                  </button>
                                </div>
                              )}
                            </div>

                            <div className="relative z-10 flex items-center justify-between gap-1 text-white">
                              <span className="text-[10.5px] font-semibold truncate">{sp.segment.label}</span>
                              <span className="text-[9.5px] font-mono tabular-nums opacity-85 shrink-0">
                                {sp.effectiveDuration.toFixed(1)}s
                              </span>
                            </div>
                          </div>

                          {/* CAPCUT CLICKABLE TRANSITION SEAM BUTTON BETWEEN CLIPS */}
                          {hasNext && (
                            <div className="relative flex items-center justify-center w-4 shrink-0 z-20 -mx-0.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedTransitionSegId((prev) =>
                                    prev === sp.segment.id ? null : sp.segment.id
                                  );
                                }}
                                title={
                                  hasActiveTrans
                                    ? `Transition: ${tType} (${(sp.segment.transition_duration ?? 0.4).toFixed(1)}s) — click to edit`
                                    : "Add transition between these clips"
                                }
                                className={`h-6 w-5 rounded-md border flex items-center justify-center transition-all cursor-pointer shadow-sm ${
                                  isTransSel
                                    ? "bg-amber-500 text-[#181715] border-amber-400 scale-110"
                                    : hasActiveTrans
                                      ? "bg-amber-500/90 text-[#181715] border-amber-400 hover:scale-110"
                                      : "bg-card border-border text-muted-foreground hover:text-foreground hover:border-foreground/50 hover:scale-105"
                                }`}
                              >
                                <Sparkles className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </div>

                  {/* Quick + After slot */}
                  <button
                    type="button"
                    onClick={() => triggerUpload("after")}
                    disabled={uploadingSlot !== null || saving}
                    title="Insert a local video clip AFTER the selected clip"
                    className="h-full w-7 rounded-xl border border-dashed border-border hover:border-foreground/45 hover:bg-secondary/70 flex items-center justify-center text-muted-foreground hover:text-foreground transition-all cursor-pointer shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
