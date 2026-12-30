import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Clock,
  Crop,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Music,
  Pencil,
  Star,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  applyCaptionTextCase,
  buildAutoCaptionItemsFromWords,
  buildCaptionTextShadowCss,
  captionFontFamilyCss,
  computeTimelineSpans,
  findActiveCaptionItem,
  findActiveHookItems,
  getHookBannerStyle,
  getWidePreviewStyle,
  hexToRgbaCss,
  interpolateOverlayAtTime,
  resolveCaptionPreset,
  resolveEffectiveCaptionStyle,
} from "@/lib/overlays";
import type {
  CaptionPresetInfo,
  CaptionTrackItem,
  HookTrackItem,
  RenderedClip,
  TimelineSegment,
  WordCue,
} from "@/types";

declare global {
  interface Window {
    pywebview?: {
      api?: {
        save_clip?: (
          videoSlug: string,
          filename: string
        ) => Promise<{ saved: boolean; path?: string; cancelled?: boolean; error?: string }>;
        save_thumbnail?: (
          videoSlug: string,
          filename: string
        ) => Promise<{ saved: boolean; path?: string; cancelled?: boolean; error?: string }>;
        reveal_clip?: (
          videoSlug: string,
          filename: string
        ) => Promise<{ opened: boolean; path?: string; error?: string }>;
        pick_local_video?: () => Promise<{
          selected: boolean;
          path?: string;
          filename?: string;
          cancelled?: boolean;
          error?: string;
        }>;
        set_titlebar_theme?: (mode: "light" | "dark") => Promise<{ applied: boolean; mode: string }>;
      };
    };
  }
}

interface ClipCardProps {
  clip: RenderedClip;
  captionPresets: CaptionPresetInfo[];
  onEdit: (clip: RenderedClip, initialTab?: "overlays" | "framing" | "thumbnail" | "details") => void;
  onDelete: (clip: RenderedClip) => Promise<void>;
  onExport: (clip: RenderedClip) => Promise<RenderedClip>;
  disableActions?: boolean;
}

export function ClipCard({
  clip,
  captionPresets,
  onEdit,
  onDelete,
  onExport,
  disableActions = false,
}: ClipCardProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [bakingExport, setBakingExport] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Live synced word-caption & multi-segment sequencer state
  const [words, setWords] = useState<WordCue[]>([]);
  const [playTime, setPlayTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [activeSegIdx, setActiveSegIdx] = useState(0);

  const mainVideoRef = useRef<HTMLVideoElement | null>(null);
  const auxVideoRef = useRef<HTMLVideoElement | null>(null);
  const cardAudioRefs = useRef<Record<string, HTMLAudioElement | null>>({});
  const autoAdvancePlayRef = useRef(false);

  const segments: TimelineSegment[] = useMemo(() => {
    if (clip.timeline_segments && clip.timeline_segments.length > 0) {
      return clip.timeline_segments;
    }
    const dur = Math.max(0.5, clip.end_seconds - clip.start_seconds);
    return [
      {
        id: "main",
        kind: "main",
        label: clip.clip_title,
        duration: dur,
        trim_start: 0,
        trim_end: dur,
        fit_mode: "cover",
        muted: false,
        media_url: clip.raw_video_url || clip.media_url,
      },
    ];
  }, [clip]);

  const totalSegCount = segments.length;
  const durationSecs = Math.max(
    0,
    Math.round(clip.total_timeline_duration ?? clip.end_seconds - clip.start_seconds)
  );
  const mode = clip.layout_mode || "fill";
  const isUncropped = mode === "uncropped" && totalSegCount <= 1;
  const isLivePreview = Boolean(
    clip.render_dirty && (clip.raw_video_url || totalSegCount > 1)
  );

  // Clamp activeSegIdx if timeline changed
  const safeSegIdx = Math.min(activeSegIdx, Math.max(0, segments.length - 1));
  const currentSeg = segments[safeSegIdx] ?? segments[0];
  const isCurrentMain = currentSeg?.kind === "main";
  const currentSrc = currentSeg?.media_url || clip.raw_video_url || clip.media_url;

  useEffect(() => {
    setActiveSegIdx(0);
    setPlayTime(0);
    setIsPlaying(false);
  }, [clip.video_slug, clip.index, segments.length]);

  // Seek seamlessly when advancing between split slices that share the same video URL + sync volume/mute
  useEffect(() => {
    if (!isLivePreview) return;
    const v = mainVideoRef.current;
    if (!v) return;
    const segVol = currentSeg?.volume ?? 1.0;
    v.volume = Math.max(0, Math.min(1, segVol));
    v.muted = Boolean(currentSeg?.muted) || segVol <= 0.005;
    if (v.readyState < 1) return;
    const startOffset = currentSeg?.trim_start ?? 0;
    if (Math.abs(v.currentTime - startOffset) > 0.12) {
      try {
        v.currentTime = startOffset;
        if (auxVideoRef.current) auxVideoRef.current.currentTime = startOffset;
      } catch {
        // ignore if not seekable yet
      }
    }
    if (autoAdvancePlayRef.current) {
      autoAdvancePlayRef.current = false;
      v.play().catch(() => {});
      auxVideoRef.current?.play().catch(() => {});
    }
  }, [isLivePreview, safeSegIdx, currentSeg?.id, currentSeg?.trim_start, currentSeg?.muted, currentSeg?.volume, currentSrc]);

  // Load saved Whisper words only when rendering live non-destructive preview
  useEffect(() => {
    if (!isLivePreview || !clip.words_url || !clip.caption_enabled) {
      setWords([]);
      return;
    }
    let cancelled = false;
    fetch(clip.words_url)
      .then((res) => (res.ok ? res.json() : { words: [] }))
      .then((data) => {
        if (!cancelled && Array.isArray(data.words)) {
          setWords(data.words);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isLivePreview, clip.words_url, clip.caption_enabled]);

  // Smooth animation-frame clock while playing live preview + auto-advance across stitched segments
  useEffect(() => {
    if (!isLivePreview || !isPlaying) return;
    let rafId = 0;
    const tick = () => {
      const v = mainVideoRef.current;
      if (v) {
        setPlayTime(v.currentTime);
        const trimEnd = currentSeg?.trim_end ?? currentSeg?.duration ?? v.duration;
        if (segments.length > 1 && trimEnd > 0 && v.currentTime >= trimEnd - 0.05) {
          if (safeSegIdx + 1 < segments.length) {
            autoAdvancePlayRef.current = true;
            setActiveSegIdx(safeSegIdx + 1);
            return;
          } else {
            v.pause();
            auxVideoRef.current?.pause();
            setIsPlaying(false);
            setActiveSegIdx(0);
            return;
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isLivePreview, isPlaying, safeSegIdx, segments.length, currentSeg]);

  const { spans } = useMemo(() => computeTimelineSpans(segments), [segments]);
  const currentSpan = spans[safeSegIdx] ?? spans[0];
  const timelinePlayTime = currentSpan
    ? Math.max(
        0,
        currentSpan.actualStart + Math.max(0, playTime - (currentSpan.segment.trim_start ?? 0))
      )
    : playTime;

  const effectiveHookItems: HookTrackItem[] = useMemo(() => {
    if (Array.isArray(clip.hook_items)) return clip.hook_items;
    if (clip.hook_enabled && clip.hook_text?.trim()) {
      const mSpans = spans.filter((s) => s.role === "main");
      const s = mSpans[0]?.timelineStart ?? 0;
      const e = mSpans[mSpans.length - 1]?.timelineEnd ?? Math.max(1, durationSecs);
      return [
        {
          id: "legacy_hook",
          text: clip.hook_text.trim(),
          start_seconds: s,
          end_seconds: e,
          style: clip.hook_style || "pill",
          y: clip.hook_y ?? 0.14,
          scale: clip.hook_scale ?? 1.0,
        },
      ];
    }
    return [];
  }, [clip, spans, durationSecs]);

  const effectiveCaptionItems: CaptionTrackItem[] = useMemo(() => {
    if (Array.isArray(clip.caption_items)) return clip.caption_items;
    return buildAutoCaptionItemsFromWords(words, spans);
  }, [clip.caption_items, words, spans]);

  const activeCardHooks = useMemo(
    () => (isLivePreview ? findActiveHookItems(effectiveHookItems, timelinePlayTime) : []),
    [isLivePreview, effectiveHookItems, timelinePlayTime]
  );
  const activeCaption = useMemo(
    () =>
      isLivePreview && clip.caption_enabled
        ? findActiveCaptionItem(effectiveCaptionItems, timelinePlayTime)
        : null,
    [isLivePreview, clip.caption_enabled, effectiveCaptionItems, timelinePlayTime]
  );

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
  const cardWideStyle = getWidePreviewStyle(clip.crop_zoom ?? 0.58, clip.crop_x ?? 0, clip.crop_y ?? 0);
  const cardBgMode = clip.bg_mode === "color" ? "color" : "blur";
  const cardBgColor = clip.bg_color || "#000000";
  const cardBgBlur = clip.bg_blur ?? 20;
  const cardEffectiveCaptionStyle = resolveEffectiveCaptionStyle(
    resolveCaptionPreset(captionPresets, clip.caption_preset),
    clip.caption_style
  );
  const cardAudioItems = useMemo(() => clip.audio_items || [], [clip.audio_items]);

  // Synchronize external music <audio> elements during live ClipCard playback
  useEffect(() => {
    if (!isLivePreview || cardAudioItems.length === 0) return;
    for (const item of cardAudioItems) {
      const el = cardAudioRefs.current[item.id];
      if (!el) continue;
      const inRange =
        !item.muted &&
        timelinePlayTime >= item.start_seconds - 0.02 &&
        timelinePlayTime < item.end_seconds - 0.02;
      if (!inRange || !isPlaying) {
        if (!el.paused) el.pause();
        continue;
      }
      const relT = Math.max(0, timelinePlayTime - item.start_seconds);
      const desiredT = Math.min(Math.max(0, item.duration - 0.05), item.trim_start + relT);
      el.volume = Math.max(0, Math.min(1, item.volume));
      if (Math.abs(el.currentTime - desiredT) > 0.35) {
        try {
          el.currentTime = desiredT;
        } catch {
          // ignore
        }
      }
      if (el.paused) el.play().catch(() => {});
    }
  }, [isLivePreview, cardAudioItems, timelinePlayTime, isPlaying]);

  function syncAuxPlay(mainEl: HTMLVideoElement) {
    setIsPlaying(true);
    setPlayTime(mainEl.currentTime);
    const aux = auxVideoRef.current;
    if (!aux) return;
    if (Math.abs(aux.currentTime - mainEl.currentTime) > 0.15) {
      aux.currentTime = mainEl.currentTime;
    }
    aux.playbackRate = mainEl.playbackRate;
    aux.play().catch(() => {});
  }

  function syncAuxPause() {
    setIsPlaying(false);
    auxVideoRef.current?.pause();
  }

  function syncAuxSeek(mainEl: HTMLVideoElement) {
    setPlayTime(mainEl.currentTime);
    const aux = auxVideoRef.current;
    if (!aux) return;
    aux.currentTime = mainEl.currentTime;
  }

  function handleSegmentVideoLoaded(el: HTMLVideoElement) {
    const startOffset = currentSeg?.trim_start ?? 0;
    if (startOffset > 0.05 && el.currentTime < startOffset) {
      el.currentTime = startOffset;
      if (auxVideoRef.current) auxVideoRef.current.currentTime = startOffset;
    }
    if (autoAdvancePlayRef.current) {
      autoAdvancePlayRef.current = false;
      el.play().catch(() => {});
      auxVideoRef.current?.play().catch(() => {});
    }
  }

  function handleSegmentEnded() {
    if (isLivePreview && safeSegIdx + 1 < segments.length) {
      autoAdvancePlayRef.current = true;
      setActiveSegIdx(safeSegIdx + 1);
    } else {
      setIsPlaying(false);
      if (segments.length > 1) setActiveSegIdx(0);
    }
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

    // If framing, hook banner, captions, or before/after timeline were edited non-destructively, bake on demand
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
        {isLivePreview && currentSrc ? (
          !isCurrentMain ? (() => {
            /* Live preview of an inserted / Full Video clip with per-segment zoom & pan */
            const insZoom =
              currentSeg?.crop_zoom ?? (currentSeg?.fit_mode === "contain" ? 0.32 : 1.0);
            const insX = currentSeg?.crop_x ?? 0;
            const insY = currentSeg?.crop_y ?? 0;
            const insUseBlur = currentSeg?.fit_mode === "contain" || insZoom < 0.995;
            const insWide = getWidePreviewStyle(insZoom >= 0.995 ? 0.32 : insZoom, insX, insY);
            const insPosX = `${Math.round((0.5 + 0.5 * insX) * 100)}%`;
            const insPosY = `${Math.round((0.5 + 0.5 * insY) * 100)}%`;
            return insUseBlur ? (
              <div
                className="relative h-full w-full overflow-hidden bg-[#181715]"
                style={cardBgMode === "color" ? { backgroundColor: cardBgColor } : undefined}
              >
                {cardBgMode === "blur" && (
                  <video
                    key={`aux_card_ins_${currentSeg.id}_${currentSrc}`}
                    ref={auxVideoRef}
                    src={currentSrc}
                    muted
                    playsInline
                    preload="metadata"
                    style={{
                      filter:
                        cardBgBlur >= 0.5
                          ? `blur(${cardBgBlur}px) brightness(0.84)`
                          : "brightness(0.92)",
                      transform: cardBgBlur >= 0.5 ? "scale(1.18)" : "scale(1)",
                    }}
                    className="absolute inset-0 h-full w-full object-cover pointer-events-none"
                  />
                )}
                <video
                  key={`card_ins_${currentSeg.id}_${currentSrc}`}
                  ref={mainVideoRef}
                  src={currentSrc}
                  muted={Boolean(currentSeg.muted)}
                  controls
                  playsInline
                  preload="metadata"
                  onLoadedMetadata={(e) => handleSegmentVideoLoaded(e.currentTarget)}
                  onPlay={(e) => syncAuxPlay(e.currentTarget)}
                  onPause={syncAuxPause}
                  onSeeked={(e) => syncAuxSeek(e.currentTarget)}
                  onEnded={handleSegmentEnded}
                  style={insWide}
                  className="z-10 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
                />
              </div>
            ) : (
              <video
                key={`card_ins_cov_${currentSeg.id}_${currentSrc}`}
                ref={mainVideoRef}
                src={currentSrc}
                muted={Boolean(currentSeg.muted)}
                controls
                playsInline
                preload="metadata"
                onLoadedMetadata={(e) => handleSegmentVideoLoaded(e.currentTarget)}
                onPlay={(e) => syncAuxPlay(e.currentTarget)}
                onPause={syncAuxPause}
                onSeeked={(e) => syncAuxSeek(e.currentTarget)}
                onEnded={handleSegmentEnded}
                style={{
                  objectPosition: `${insPosX} ${insPosY}`,
                  transform: `scale(${Math.max(1, insZoom)})`,
                  transformOrigin: `${insPosX} ${insPosY}`,
                }}
                className="h-full w-full object-cover"
              />
            );
          })() : mode === "split" ? (
            <div className="relative h-full w-full flex flex-col overflow-hidden bg-[#181715]">
              <div
                style={{ height: `${splitPct}%` }}
                className="relative w-full overflow-hidden border-b border-white/20"
              >
                <video
                  key={`aux_card_split_${currentSrc}`}
                  ref={auxVideoRef}
                  src={currentSrc}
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
              <div
                style={{ height: `${100 - splitPct}%` }}
                className="relative w-full overflow-hidden"
              >
                <video
                  key={`card_split_${currentSrc}`}
                  ref={mainVideoRef}
                  src={currentSrc}
                  controls
                  playsInline
                  preload="metadata"
                  onLoadedMetadata={(e) => handleSegmentVideoLoaded(e.currentTarget)}
                  onPlay={(e) => syncAuxPlay(e.currentTarget)}
                  onPause={syncAuxPause}
                  onSeeked={(e) => syncAuxSeek(e.currentTarget)}
                  onTimeUpdate={(e) => setPlayTime(e.currentTarget.currentTime)}
                  onRateChange={(e) => syncAuxPlay(e.currentTarget)}
                  onEnded={handleSegmentEnded}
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
            <div
              className="relative h-full w-full overflow-hidden bg-[#181715]"
              style={cardBgMode === "color" ? { backgroundColor: cardBgColor } : undefined}
            >
              {cardBgMode === "blur" && (
                <video
                  key={`aux_card_wide_${currentSrc}`}
                  ref={auxVideoRef}
                  src={currentSrc}
                  muted
                  playsInline
                  preload="metadata"
                  style={{
                    filter:
                      cardBgBlur >= 0.5
                        ? `blur(${cardBgBlur}px) brightness(0.84)`
                        : "brightness(0.92)",
                    transform: cardBgBlur >= 0.5 ? "scale(1.18)" : "scale(1)",
                  }}
                  className="absolute inset-0 h-full w-full object-cover pointer-events-none"
                />
              )}
              <video
                key={`card_wide_${currentSrc}`}
                ref={mainVideoRef}
                src={currentSrc}
                controls
                playsInline
                preload="metadata"
                onLoadedMetadata={(e) => handleSegmentVideoLoaded(e.currentTarget)}
                onPlay={(e) => syncAuxPlay(e.currentTarget)}
                onPause={syncAuxPause}
                onSeeked={(e) => syncAuxSeek(e.currentTarget)}
                onTimeUpdate={(e) => setPlayTime(e.currentTarget.currentTime)}
                onRateChange={(e) => syncAuxPlay(e.currentTarget)}
                onEnded={handleSegmentEnded}
                style={cardWideStyle}
                className="z-10 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
              />
            </div>
          ) : mode === "uncropped" ? (
            <video
              ref={mainVideoRef}
              key={`raw_${currentSrc}`}
              src={currentSrc}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => handleSegmentVideoLoaded(e.currentTarget)}
              onEnded={handleSegmentEnded}
              className="h-full w-full object-contain bg-[#181715]"
            />
          ) : (
            <video
              ref={mainVideoRef}
              key={`fill_${currentSrc}`}
              src={currentSrc}
              poster={safeSegIdx === 0 ? clip.thumbnail_url ?? undefined : undefined}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => handleSegmentVideoLoaded(e.currentTarget)}
              onPlay={(e) => {
                setIsPlaying(true);
                setPlayTime(e.currentTarget.currentTime);
              }}
              onPause={() => setIsPlaying(false)}
              onSeeked={(e) => setPlayTime(e.currentTarget.currentTime)}
              onTimeUpdate={(e) => setPlayTime(e.currentTarget.currentTime)}
              onEnded={handleSegmentEnded}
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
            poster={clip.thumbnail_url ?? undefined}
            controls
            playsInline
            preload="metadata"
            className="h-full w-full object-cover"
          />
        )}

        {/* Hidden live synchronized external music <audio> elements */}
        {isLivePreview &&
          cardAudioItems.map((aItem) =>
            aItem.media_url ? (
              <audio
                key={aItem.id}
                ref={(el) => {
                  cardAudioRefs.current[aItem.id] = el;
                }}
                src={aItem.media_url}
                preload="metadata"
                className="hidden"
              />
            ) : null
          )}

        {/* LIVE TIMED & KEYFRAMED HOOK BANNERS OVERLAY */}
        {isLivePreview &&
          !isUncropped &&
          activeCardHooks.map((hItem) => {
            const pos = interpolateOverlayAtTime(
              hItem.start_seconds,
              hItem.end_seconds,
              hItem.x ?? 0.5,
              hItem.y,
              hItem.scale,
              hItem.keyframes,
              timelinePlayTime
            ) ?? { x: hItem.x ?? 0.5, y: hItem.y, scale: hItem.scale };
            const hv = getHookBannerStyle(hItem.style, pos.scale, 12.5);
            return (
              <div
                key={hItem.id}
                style={{
                  left: `${(pos.x * 100).toFixed(2)}%`,
                  top: `${(pos.y * 100).toFixed(2)}%`,
                }}
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 max-w-[92%] z-20 flex justify-center"
              >
                <div className={hv.className} style={hv.inlineStyle}>
                  {hItem.text.trim()}
                </div>
              </div>
            );
          })}

        {/* LIVE WORD-BY-WORD KEYFRAMED & RICHLY STYLED CAPTIONS OVERLAY */}
        {isLivePreview && !isUncropped && clip.caption_enabled && activeCaption && (() => {
          const capPos = interpolateOverlayAtTime(
            activeCaption.item.start_seconds,
            activeCaption.item.end_seconds,
            activeCaption.item.x ?? cardEffectiveCaptionStyle.position_x,
            activeCaption.item.y ?? clip.caption_position_y ?? 0.78,
            activeCaption.item.scale ?? clip.caption_scale ?? 1.0,
            activeCaption.item.keyframes,
            timelinePlayTime
          ) ?? {
            x: activeCaption.item.x ?? cardEffectiveCaptionStyle.position_x,
            y: activeCaption.item.y ?? clip.caption_position_y ?? 0.78,
            scale: activeCaption.item.scale ?? clip.caption_scale ?? 1.0,
          };
          return (
            <div
              style={{
                left: `${(capPos.x * 100).toFixed(2)}%`,
                top: `${(capPos.y * 100).toFixed(2)}%`,
              }}
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 max-w-[92%] z-20 flex justify-center"
            >
              <div
                className="flex flex-wrap items-center justify-center gap-x-1 gap-y-0.5 text-center leading-tight"
                style={{
                  fontFamily: captionFontFamilyCss(cardEffectiveCaptionStyle.font_name),
                  fontSize: `${Math.round(14.5 * capPos.scale * 10) / 10}px`,
                  fontWeight: cardEffectiveCaptionStyle.bold ? 900 : 500,
                  fontStyle: cardEffectiveCaptionStyle.italic ? "italic" : "normal",
                  letterSpacing: `${(cardEffectiveCaptionStyle.letter_spacing * 0.45).toFixed(2)}px`,
                  backgroundColor:
                    cardEffectiveCaptionStyle.box_enabled && cardEffectiveCaptionStyle.box_opacity > 0.01
                      ? hexToRgbaCss(
                          cardEffectiveCaptionStyle.box_color_hex,
                          cardEffectiveCaptionStyle.box_opacity
                        )
                      : undefined,
                  borderRadius: cardEffectiveCaptionStyle.box_enabled
                    ? `${Math.round(cardEffectiveCaptionStyle.box_radius * 0.45)}px`
                    : "8px",
                  padding: cardEffectiveCaptionStyle.box_enabled ? "3px 8px" : "2px 4px",
                  textShadow: buildCaptionTextShadowCss(
                    cardEffectiveCaptionStyle.outline_width,
                    cardEffectiveCaptionStyle.outline_color_hex,
                    cardEffectiveCaptionStyle.shadow_depth,
                    cardEffectiveCaptionStyle.shadow_color_hex
                  ),
                }}
              >
                {activeCaption.words.map((w, wi) => {
                  const text = applyCaptionTextCase(w.word, cardEffectiveCaptionStyle.text_case);
                  const isWordActive =
                    cardEffectiveCaptionStyle.active_word_highlight &&
                    wi === activeCaption.activeWordIndex;
                  return (
                    <span
                      key={`${w.start}_${wi}`}
                      style={{
                        color: isWordActive
                          ? cardEffectiveCaptionStyle.highlight_color_hex
                          : cardEffectiveCaptionStyle.primary_color_hex,
                        transform: isWordActive ? "scale(1.07)" : undefined,
                        display: "inline-block",
                      }}
                    >
                      {text}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })()}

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

        {(hasCustomCrop || isLivePreview || totalSegCount > 1 || cardAudioItems.length > 0) && (
          <div className="pointer-events-none absolute bottom-12 left-2.5 right-2.5 flex items-center flex-wrap gap-1.5 z-20">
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
            {totalSegCount > 1 && (
              <Badge variant="glass" className="text-[10px] tabular-nums">
                <Film className="h-2.5 w-2.5 opacity-80" />
                {totalSegCount} cuts
              </Badge>
            )}
            {cardAudioItems.length > 0 && (
              <Badge variant="glass" className="text-[10px] tabular-nums">
                <Music className="h-2.5 w-2.5 text-emerald-400" />
                Music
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
                onClick={() => onEdit(clip, "overlays")}
                disabled={disableActions || bakingExport}
                title="Open CapCut-style Studio (insert clips, edit hook, captions & framing)"
                aria-label={`Edit ${clip.clip_title}`}
              >
                <Pencil className="h-3.5 w-3.5" />
                {isUncropped && <span>Edit</span>}
              </Button>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="relative h-8 w-8 rounded-xl"
                onClick={() => onEdit(clip, "thumbnail")}
                disabled={disableActions || bakingExport}
                title={
                  clip.thumbnail_filename
                    ? `Thumbnail ready (${clip.thumbnail_filename}) — click to edit or download JPG`
                    : "Create cover thumbnail or pick frame from clip"
                }
                aria-label={`Thumbnail for ${clip.clip_title}`}
              >
                <ImageIcon className="h-3.5 w-3.5" />
                {clip.thumbnail_url && (
                  <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-emerald-500" />
                )}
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
