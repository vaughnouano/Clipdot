import type { CSSProperties } from "react";
import type {
  CaptionPresetInfo,
  CaptionTrackItem,
  HookStyle,
  HookTrackItem,
  ShapeKeyframe,
  ShapeTrackItem,
  TimelineSegment,
  WordCue,
} from "@/types";

export interface LiveCaptionChunk {
  words: WordCue[];
  start: number;
  end: number;
}

export interface ComputedTimelineSpan {
  segment: TimelineSegment;
  index: number;
  /** True playback start in the final output video (accounts for xfade overlaps). */
  actualStart: number;
  /** True playback end in the final output video. */
  actualEnd: number;
  /** Contiguous visual block start on the timeline (seams sit at transition midpoint). */
  timelineStart: number;
  /** Contiguous visual block end on the timeline. */
  timelineEnd: number;
  /** Effective source length of this trimmed segment (trim_end - trim_start). */
  effectiveDuration: number;
  /** Overlap duration into the next segment (0 when transition is 'none'). */
  outOverlap: number;
  /** Overlap duration coming from the previous segment. */
  inOverlap: number;
  role: "before" | "main" | "after";
}

const ACTIVE_XFADE_SET = new Set([
  "fade",
  "fadeblack",
  "fadewhite",
  "slideleft",
  "slideright",
  "wipeleft",
  "smoothleft",
]);

/**
 * Compute exact output-matched timeline coordinates for all segments.
 * Visual slots `[timelineStart, timelineEnd]` tile `[0, totalDuration]` contiguously
 * with zero gaps so every pixel maps 1:1 to exact output time.
 */
export function computeTimelineSpans(segments: TimelineSegment[]): {
  spans: ComputedTimelineSpan[];
  totalDuration: number;
  mainSpans: ComputedTimelineSpan[];
} {
  if (!segments.length) {
    return { spans: [], totalDuration: 0.5, mainSpans: [] };
  }
  const firstMainIdx = segments.findIndex((s) => s.kind === "main");
  const effDurs = segments.map((seg) => {
    const ts = Math.max(0, seg.trim_start ?? 0);
    const te = Math.max(ts + 0.2, seg.trim_end ?? seg.duration);
    return Math.max(0.2, Number((te - ts).toFixed(3)));
  });

  // Compute exact FFmpeg xfade overlap for each seam i -> i+1
  const overlaps: number[] = new Array(segments.length).fill(0);
  let accDur = effDurs[0];
  const actualStarts: number[] = [0];
  const actualEnds: number[] = [effDurs[0]];

  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1];
    const tType = (prev.transition_type || "none").toLowerCase();
    const tDur = Math.max(0.1, Math.min(1.5, prev.transition_duration ?? 0.4));
    const nextDur = effDurs[i];
    const ov =
      ACTIVE_XFADE_SET.has(tType) && accDur > 0.25 && nextDur > 0.25
        ? Number(Math.min(tDur, accDur * 0.45, nextDur * 0.45).toFixed(3))
        : 0;
    overlaps[i - 1] = ov;
    const startI = Math.max(0, Number((accDur - ov).toFixed(3)));
    actualStarts.push(startI);
    accDur = Math.max(0.1, Number((accDur + nextDur - ov).toFixed(3)));
    actualEnds.push(accDur);
  }

  const totalDuration = Math.max(0.5, Number(accDur.toFixed(3)));
  const spans: ComputedTimelineSpan[] = segments.map((seg, i) => {
    const inOv = i > 0 ? overlaps[i - 1] : 0;
    const outOv = i < segments.length - 1 ? overlaps[i] : 0;
    const slotStart = i === 0 ? 0 : Number((actualStarts[i] + inOv * 0.5).toFixed(3));
    const slotEnd =
      i === segments.length - 1
        ? totalDuration
        : Number((actualEnds[i] - outOv * 0.5).toFixed(3));
    const role: "before" | "main" | "after" =
      seg.kind === "main"
        ? "main"
        : firstMainIdx >= 0 && i < firstMainIdx
          ? "before"
          : "after";
    return {
      segment: seg,
      index: i,
      actualStart: actualStarts[i],
      actualEnd: actualEnds[i],
      timelineStart: slotStart,
      timelineEnd: Math.max(slotStart + 0.05, slotEnd),
      effectiveDuration: effDurs[i],
      outOverlap: outOv,
      inOverlap: inOv,
      role,
    };
  });

  return {
    spans,
    totalDuration,
    mainSpans: spans.filter((s) => s.role === "main"),
  };
}

/**
 * Remap Whisper word cues across all kept MAIN slices and build draggable CaptionTrackItems.
 * Words inside deleted middle cuts are automatically excluded.
 */
export function buildAutoCaptionItemsFromWords(
  words: WordCue[],
  spans: ComputedTimelineSpan[]
): CaptionTrackItem[] {
  if (!words.length || !spans.length) return [];
  const mainSpans = spans.filter((sp) => sp.segment.kind === "main");
  if (!mainSpans.length) return [];

  const remapped: WordCue[] = [];
  for (const sp of mainSpans) {
    const srcS = Math.max(0, sp.segment.trim_start ?? 0);
    const srcE = Math.max(srcS + 0.1, sp.segment.trim_end ?? sp.segment.duration);
    const sliceLen = srcE - srcS;
    for (const w of words) {
      const mid = 0.5 * (w.start + w.end);
      if (mid >= srcS - 0.03 && mid <= srcE + 0.03) {
        const relS = Math.max(0, w.start - srcS);
        const relE = Math.min(sliceLen, Math.max(relS + 0.04, w.end - srcS));
        remapped.push({
          word: w.word,
          start: Number((sp.actualStart + relS).toFixed(3)),
          end: Number((sp.actualStart + relE).toFixed(3)),
        });
      }
    }
  }

  remapped.sort((a, b) => a.start - b.start);
  const chunks = groupWordsIntoChunks(remapped);
  return chunks.map((chunk, idx) => ({
    id: `cap_auto_${idx}_${Math.round(chunk.start * 100)}`,
    text: chunk.words.map((w) => w.word.trim()).join(" "),
    start_seconds: Number(chunk.start.toFixed(2)),
    end_seconds: Number(Math.max(chunk.start + 0.15, chunk.end).toFixed(2)),
    words: chunk.words,
  }));
}

/**
 * Shift or rescale a CaptionTrackItem's per-word timestamps when moved or trimmed on the timeline.
 */
export function remapCaptionItemWords(
  item: CaptionTrackItem,
  newStart: number,
  newEnd: number
): CaptionTrackItem {
  const s = Math.max(0, Number(newStart.toFixed(2)));
  const e = Math.max(s + 0.2, Number(newEnd.toFixed(2)));
  const oldS = item.start_seconds;
  const oldE = Math.max(oldS + 0.1, item.end_seconds);
  const oldDur = oldE - oldS;
  const newDur = e - s;

  let nextWords: WordCue[] | undefined = item.words;
  if (item.words && item.words.length > 0) {
    if (Math.abs(newDur - oldDur) < 0.015) {
      // Pure move: preserve exact relative word cadence
      const delta = s - oldS;
      nextWords = item.words.map((w) => ({
        word: w.word,
        start: Math.max(s, Number((w.start + delta).toFixed(3))),
        end: Math.min(e, Math.max(s + 0.04, Number((w.end + delta).toFixed(3)))),
      }));
    } else {
      // Trim/stretch: proportionally map word cues into [s, e]
      const ratio = newDur / Math.max(0.1, oldDur);
      nextWords = item.words.map((w) => {
        const ws = s + (w.start - oldS) * ratio;
        const we = s + (w.end - oldS) * ratio;
        return {
          word: w.word,
          start: Math.max(s, Math.min(e - 0.04, Number(ws.toFixed(3)))),
          end: Math.max(s + 0.04, Math.min(e, Number(we.toFixed(3)))),
        };
      });
    }
  }

  return {
    ...item,
    start_seconds: s,
    end_seconds: e,
    words: nextWords,
  };
}

/**
 * Find the active CaptionTrackItem and highlighted word index at a given timeline timestamp.
 */
export function findActiveCaptionItem(
  items: CaptionTrackItem[],
  timelineTime: number
): { item: CaptionTrackItem; words: WordCue[]; activeWordIndex: number } | null {
  if (!items.length) return null;
  const sorted = [...items].sort((a, b) => a.start_seconds - b.start_seconds);
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    const nextStart = i + 1 < sorted.length ? sorted[i + 1].start_seconds : item.end_seconds + 0.14;
    const effEnd = Math.min(item.end_seconds + 0.12, nextStart);
    if (timelineTime >= item.start_seconds - 0.02 && timelineTime <= effEnd) {
      const tokens = item.text.trim().split(/\s+/).filter(Boolean);
      if (!tokens.length) continue;

      let cues: WordCue[];
      if (item.words && item.words.length === tokens.length) {
        cues = item.words.map((w, idx) => ({ ...w, word: tokens[idx] }));
      } else {
        const step = Math.max(0.1, item.end_seconds - item.start_seconds) / tokens.length;
        cues = tokens.map((tok, idx) => ({
          word: tok,
          start: item.start_seconds + idx * step,
          end: item.start_seconds + (idx + 1) * step,
        }));
      }

      let activeIdx = 0;
      for (let wi = 0; wi < cues.length; wi++) {
        if (timelineTime >= cues[wi].start - 0.02) {
          activeIdx = wi;
        }
      }
      return { item, words: cues, activeWordIndex: activeIdx };
    }
  }
  return null;
}

/**
 * Return all HookTrackItems visible at a given timeline timestamp.
 */
export function findActiveHookItems(
  items: HookTrackItem[],
  timelineTime: number
): HookTrackItem[] {
  if (!items.length) return [];
  return items.filter(
    (h) =>
      h.text.trim().length > 0 &&
      timelineTime >= h.start_seconds - 0.02 &&
      timelineTime <= h.end_seconds + 0.02
  );
}

/**
 * Interpolate a ShapeTrackItem's normalized (x, y, width, height) at `timelineTime`
 * matching the Python backend (`src/tracker.py`) 1:1.
 */
export function interpolateShapeAtTime(
  item: ShapeTrackItem,
  timelineTime: number
): { x: number; y: number; width: number; height: number } | null {
  if (timelineTime < item.start_seconds - 0.015 || timelineTime > item.end_seconds + 0.015) {
    return null;
  }
  const kfs = item.keyframes;
  if (!kfs || kfs.length === 0) {
    return { x: item.x, y: item.y, width: item.width, height: item.height };
  }
  if (kfs.length === 1 || timelineTime <= kfs[0].t) {
    const k = kfs[0];
    return { x: k.x, y: k.y, width: k.width, height: k.height };
  }
  const last = kfs[kfs.length - 1];
  if (timelineTime >= last.t) {
    return { x: last.x, y: last.y, width: last.width, height: last.height };
  }

  let lo = 0;
  let hi = kfs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (kfs[mid].t <= timelineTime) lo = mid;
    else hi = mid;
  }
  const a = kfs[lo];
  const b = kfs[hi];
  const u = Math.max(0, Math.min(1, (timelineTime - a.t) / Math.max(1e-6, b.t - a.t)));
  return {
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    width: a.width + (b.width - a.width) * u,
    height: a.height + (b.height - a.height) * u,
  };
}

export function findActiveShapes(
  items: ShapeTrackItem[],
  timelineTime: number
): { item: ShapeTrackItem; x: number; y: number; width: number; height: number }[] {
  if (!items.length) return [];
  const out: { item: ShapeTrackItem; x: number; y: number; width: number; height: number }[] = [];
  for (const item of items) {
    const geom = interpolateShapeAtTime(item, timelineTime);
    if (geom) {
      out.push({ item, ...geom });
    }
  }
  return out;
}

export function upsertShapeKeyframe(item: ShapeTrackItem, kf: ShapeKeyframe): ShapeTrackItem {
  const cleanKf: ShapeKeyframe = {
    t: Number(Math.max(0, kf.t).toFixed(3)),
    x: Number(Math.max(0.01, Math.min(0.99, kf.x)).toFixed(4)),
    y: Number(Math.max(0.01, Math.min(0.99, kf.y)).toFixed(4)),
    width: Number(Math.max(0.02, Math.min(1.0, kf.width)).toFixed(4)),
    height: Number(Math.max(0.02, Math.min(1.0, kf.height)).toFixed(4)),
  };
  const next = item.keyframes.filter((k) => Math.abs(k.t - cleanKf.t) > 0.06);
  next.push(cleanKf);
  next.sort((a, b) => a.t - b.t);
  return {
    ...item,
    x: cleanKf.x,
    y: cleanKf.y,
    width: cleanKf.width,
    height: cleanKf.height,
    keyframes: next,
  };
}

export const HOOK_STYLE_OPTIONS: { id: HookStyle; label: string; previewClass: string }[] = [
  {
    id: "pill",
    label: "Light Pill",
    previewClass: "bg-[#FFFDF6] text-[#181715] border border-black/10",
  },
  {
    id: "dark",
    label: "Dark Pill",
    previewClass: "bg-[#181715]/95 text-[#FAF6E9] border border-white/15",
  },
  {
    id: "highlight",
    label: "Yellow Bar",
    previewClass: "bg-[#FFE500] text-[#141414]",
  },
  {
    id: "bold",
    label: "Bold Text",
    previewClass: "bg-transparent text-white",
  },
];

export function getHookBannerStyle(style: HookStyle, scale: number, baseFontPx = 12): {
  className: string;
  inlineStyle: CSSProperties;
} {
  const clampedScale = Math.max(0.65, Math.min(1.55, scale || 1));
  const fontSize = Math.round(baseFontPx * clampedScale * 10) / 10;

  if (style === "dark") {
    return {
      className:
        "bg-[#181715]/92 text-[#FAF6E9] rounded-lg px-2.5 py-1.5 font-extrabold leading-tight text-center shadow-[0_4px_14px_rgba(0,0,0,0.45)] border border-white/12",
      inlineStyle: { fontSize: `${fontSize}px` },
    };
  }
  if (style === "highlight") {
    return {
      className:
        "bg-[#FFE500] text-[#141414] rounded-md px-2.5 py-1.5 font-extrabold leading-tight text-center shadow-[0_4px_14px_rgba(0,0,0,0.4)]",
      inlineStyle: { fontSize: `${fontSize}px` },
    };
  }
  if (style === "bold") {
    return {
      className: "text-white font-black leading-tight text-center px-2 py-1",
      inlineStyle: {
        fontSize: `${Math.round(fontSize * 1.12 * 10) / 10}px`,
        textShadow:
          "0 2px 6px rgba(0,0,0,0.92), -1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000",
      },
    };
  }
  // Default: "pill" (warm white rounded editorial card)
  return {
    className:
      "bg-[#FFFDF6]/96 text-[#181715] rounded-lg px-2.5 py-1.5 font-extrabold leading-tight text-center shadow-[0_4px_14px_rgba(0,0,0,0.35)]",
    inlineStyle: { fontSize: `${fontSize}px` },
  };
}

export function groupWordsIntoChunks(
  words: WordCue[],
  maxWords = 3,
  maxChars = 22,
  pauseThreshold = 0.55
): LiveCaptionChunk[] {
  if (!words.length) return [];
  const chunks: LiveCaptionChunk[] = [];
  let current: WordCue[] = [];

  const flush = () => {
    if (current.length > 0) {
      chunks.push({
        words: current,
        start: current[0].start,
        end: current[current.length - 1].end,
      });
      current = [];
    }
  };

  for (const w of words) {
    const token = (w.word || "").trim();
    if (!token) continue;
    if (current.length > 0) {
      const gap = w.start - current[current.length - 1].end;
      const projected = `${current.map((x) => x.word.trim()).join(" ")} ${token}`;
      if (gap >= pauseThreshold || current.length >= maxWords || projected.length > maxChars) {
        flush();
      }
    }
    current.push(w);
    if (current.length >= 2 && /[.!?]$/.test(token)) {
      flush();
    }
  }
  flush();
  return chunks;
}

export function findActiveCaptionState(
  chunks: LiveCaptionChunk[],
  currentTime: number
): { chunk: LiveCaptionChunk; activeWordIndex: number } | null {
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const nextStart = i + 1 < chunks.length ? chunks[i + 1].start : chunk.end + 0.18;
    const effectiveEnd = Math.min(chunk.end + 0.16, nextStart);
    if (currentTime >= chunk.start - 0.03 && currentTime <= effectiveEnd) {
      let activeIdx = 0;
      for (let wi = 0; wi < chunk.words.length; wi++) {
        if (currentTime >= chunk.words[wi].start - 0.02) {
          activeIdx = wi;
        }
      }
      return { chunk, activeWordIndex: activeIdx };
    }
  }
  return null;
}

export const FULL_16_9_FIT_ZOOM = 0.3164;

/**
 * Compute exact 1:1 CSS layout for Wide Blur foreground video/image matching FFmpeg's
 * `_build_wide_fg_crop` + `overlay=(W-w)/2:(H-h)*y_factor` across unrestricted zoom `0.15x..0.995x`.
 */
export function getWidePreviewStyle(
  cropZoom: number,
  cropX: number,
  cropY: number
): CSSProperties {
  const z = Math.max(0.15, Math.min(0.995, cropZoom || 0.58));
  const xFactor = 0.5 + 0.5 * Math.max(-1, Math.min(1, cropX || 0));
  const yFactor = 0.5 + 0.5 * Math.max(-1, Math.min(1, cropY || 0));
  const objPosX = `${Math.round(xFactor * 100)}%`;

  let widthPct: number;
  let heightPct: number;
  if (z < FULL_16_9_FIT_ZOOM) {
    widthPct = Math.max(22, Math.min(100, (z / FULL_16_9_FIT_ZOOM) * 100));
    heightPct = widthPct * FULL_16_9_FIT_ZOOM;
  } else {
    widthPct = 100;
    heightPct = Math.min(100, z * 100);
  }
  const topPct = yFactor * Math.max(0, 100 - heightPct);
  const leftPct = (100 - widthPct) * 0.5;

  return {
    position: "absolute",
    width: `${widthPct.toFixed(2)}%`,
    height: `${heightPct.toFixed(2)}%`,
    top: `${topPct.toFixed(2)}%`,
    left: `${leftPct.toFixed(2)}%`,
    objectFit: z < FULL_16_9_FIT_ZOOM ? "contain" : "cover",
    objectPosition: `${objPosX} 50%`,
  };
}

export function resolveCaptionPreset(
  presets: CaptionPresetInfo[],
  presetName?: string
): CaptionPresetInfo {
  const found = presets.find((p) => p.name === presetName);
  if (found) return found;
  if (presets.length > 0) return presets[0];
  return {
    name: "TikTok Classic (Yellow Highlight)",
    description: "Bold white text with bright yellow active-word highlight",
    primary_color_hex: "#FFFFFF",
    highlight_color_hex: "#FFFF00",
    uppercase: true,
    active_word_highlight: true,
  };
}
