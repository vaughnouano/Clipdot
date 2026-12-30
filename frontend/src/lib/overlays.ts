import type { CSSProperties } from "react";
import type {
  AudioTrackItem,
  CaptionPresetInfo,
  CaptionStyleOverride,
  CaptionTrackItem,
  HookStyle,
  HookTrackItem,
  OverlayKeyframe,
  ShapeKeyframe,
  ShapeTrackItem,
  TextCase,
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

  // Compute exact FFmpeg dead-air gaps & xfade overlap for each seam i -> i+1
  const overlaps: number[] = new Array(segments.length).fill(0);
  const firstGap = Math.max(0, Number((segments[0].gap_before ?? 0).toFixed(3)));
  let accDur = Number((firstGap + effDurs[0]).toFixed(3));
  const actualStarts: number[] = [firstGap];
  const actualEnds: number[] = [accDur];

  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1];
    const gapBefore = Math.max(0, Number((segments[i].gap_before ?? 0).toFixed(3)));
    const tType = (prev.transition_type || "none").toLowerCase();
    const tDur = Math.max(0.1, Math.min(1.5, prev.transition_duration ?? 0.4));
    const nextDur = effDurs[i];
    const ov =
      gapBefore <= 0.04 && ACTIVE_XFADE_SET.has(tType) && accDur > 0.25 && nextDur > 0.25
        ? Number(Math.min(tDur, accDur * 0.45, nextDur * 0.45).toFixed(3))
        : 0;
    overlaps[i - 1] = ov;
    const startI = Math.max(0, Number((accDur + gapBefore - ov).toFixed(3)));
    actualStarts.push(startI);
    accDur = Math.max(0.1, Number((startI + nextDur).toFixed(3)));
    actualEnds.push(accDur);
  }

  const totalDuration = Math.max(0.5, Number(accDur.toFixed(3)));
  const spans: ComputedTimelineSpan[] = segments.map((seg, i) => {
    const inOv = i > 0 ? overlaps[i - 1] : 0;
    const outOv = i < segments.length - 1 ? overlaps[i] : 0;
    const slotStart = Number((actualStarts[i] + inOv * 0.5).toFixed(3));
    const slotEnd = Number((actualEnds[i] - outOv * 0.5).toFixed(3));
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
 * Project audio-local beat points (`AudioTrackItem.beats`) onto exact timeline seconds
 * so beat markers stay locked to the sound as you slide or trim the music bar.
 */
export function getTimelineBeatPoints(
  audioItems: AudioTrackItem[]
): { audioId: string; audioTime: number; timelineTime: number }[] {
  const out: { audioId: string; audioTime: number; timelineTime: number }[] = [];
  for (const a of audioItems) {
    if (!a.beats || a.beats.length === 0) continue;
    const spanLen = Math.max(0.1, a.end_seconds - a.start_seconds);
    const minLocal = a.trim_start;
    const maxLocal = a.trim_start + spanLen;
    for (const bt of a.beats) {
      if (bt >= minLocal - 0.02 && bt <= maxLocal + 0.02) {
        const tl = a.start_seconds + (bt - a.trim_start);
        if (tl >= 0) {
          out.push({
            audioId: a.id,
            audioTime: bt,
            timelineTime: Number(tl.toFixed(3)),
          });
        }
      }
    }
  }
  return out.sort((a, b) => a.timelineTime - b.timelineTime);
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

  const items: CaptionTrackItem[] = [];
  for (const sp of mainSpans) {
    const srcS = Math.max(0, sp.segment.trim_start ?? 0);
    const srcE = Math.max(srcS + 0.1, sp.segment.trim_end ?? sp.segment.duration);
    const sliceLen = srcE - srcS;
    const segRemapped: WordCue[] = [];
    for (const w of words) {
      const mid = 0.5 * (w.start + w.end);
      if (mid >= srcS - 0.03 && mid <= srcE + 0.03) {
        const relS = Math.max(0, w.start - srcS);
        const relE = Math.min(sliceLen, Math.max(relS + 0.04, w.end - srcS));
        segRemapped.push({
          word: w.word,
          start: Number((sp.actualStart + relS).toFixed(3)),
          end: Number((sp.actualStart + relE).toFixed(3)),
        });
      }
    }
    segRemapped.sort((a, b) => a.start - b.start);
    const chunks = groupWordsIntoChunks(segRemapped);
    for (let idx = 0; idx < chunks.length; idx++) {
      const chunk = chunks[idx];
      items.push({
        id: `cap_auto_${sp.segment.id}_${idx}_${Math.round(chunk.start * 100)}`,
        text: chunk.words.map((w) => w.word.trim()).join(" "),
        start_seconds: Number(chunk.start.toFixed(2)),
        end_seconds: Number(Math.max(chunk.start + 0.15, chunk.end).toFixed(2)),
        words: chunk.words,
        segment_id: sp.segment.id,
      });
    }
  }
  return items.sort((a, b) => a.start_seconds - b.start_seconds);
}

/**
 * Convert slice-relative Whisper words (`0..sliceDur`) for ANY timeline segment
 * into timeline-aligned CaptionTrackItems matching generated clips 1:1.
 */
export function buildCaptionItemsFromSegmentWords(
  sliceWords: WordCue[],
  timelineStart: number,
  maxDuration: number,
  segmentId: string
): CaptionTrackItem[] {
  if (!sliceWords.length) return [];
  const shifted: WordCue[] = [];
  for (const w of sliceWords) {
    const token = (w.word || "").trim();
    if (!token) continue;
    const relS = Math.max(0, Math.min(maxDuration - 0.04, w.start));
    const relE = Math.max(relS + 0.04, Math.min(maxDuration, w.end));
    shifted.push({
      word: token,
      start: Number((timelineStart + relS).toFixed(3)),
      end: Number((timelineStart + relE).toFixed(3)),
    });
  }
  shifted.sort((a, b) => a.start - b.start);
  const chunks = groupWordsIntoChunks(shifted);
  return chunks.map((chunk, idx) => ({
    id: `cap_${segmentId}_${idx}_${Math.round(chunk.start * 100)}`,
    text: chunk.words.map((w) => w.word.trim()).join(" "),
    start_seconds: Number(chunk.start.toFixed(2)),
    end_seconds: Number(Math.max(chunk.start + 0.15, chunk.end).toFixed(2)),
    words: chunk.words,
    segment_id: segmentId,
  }));
}

/**
 * Keep every CaptionTrackItem glued to its assigned timeline segment whenever clips
 * are reordered, moved, inserted, trimmed, deleted, split, or given transitions.
 */
export function realignCaptionsForSegmentChange(
  prevSegments: TimelineSegment[],
  nextSegments: TimelineSegment[],
  captions: CaptionTrackItem[],
  splitInfo?: { oldId: string; leftId: string; rightId: string; splitTimelineT: number }
): CaptionTrackItem[] {
  if (!captions.length) return captions;
  const prevSpans = computeTimelineSpans(prevSegments).spans;
  const nextSpans = computeTimelineSpans(nextSegments).spans;
  if (!prevSpans.length || !nextSpans.length) return captions;

  const prevById = new Map(prevSpans.map((sp) => [sp.segment.id, sp]));
  const nextById = new Map(nextSpans.map((sp) => [sp.segment.id, sp]));

  const findOwnerPrevSpan = (c: CaptionTrackItem): ComputedTimelineSpan | null => {
    if (c.segment_id && prevById.has(c.segment_id)) {
      return prevById.get(c.segment_id) ?? null;
    }
    const mid = 0.5 * (c.start_seconds + c.end_seconds);
    return (
      prevSpans.find((sp) => mid >= sp.timelineStart - 0.04 && mid <= sp.timelineEnd + 0.04) ??
      prevSpans[0] ??
      null
    );
  };

  const out: CaptionTrackItem[] = [];
  for (const c of captions) {
    const oldSpan = findOwnerPrevSpan(c);
    if (!oldSpan) {
      out.push(c);
      continue;
    }

    let targetSegId = oldSpan.segment.id;
    const mid = 0.5 * (c.start_seconds + c.end_seconds);
    if (splitInfo && targetSegId === splitInfo.oldId) {
      targetSegId = mid < splitInfo.splitTimelineT ? splitInfo.leftId : splitInfo.rightId;
    }

    const newSpan = nextById.get(targetSegId);
    if (!newSpan) {
      // Owner clip was deleted -> drop its captions so they don't float over other clips
      continue;
    }

    const oldTrimS = oldSpan.segment.trim_start ?? 0;
    const newTrimS = newSpan.segment.trim_start ?? 0;
    const delta = newSpan.actualStart - oldSpan.actualStart - (newTrimS - oldTrimS);

    const shiftedS = c.start_seconds + delta;
    const shiftedE = c.end_seconds + delta;
    const shiftedMid = 0.5 * (shiftedS + shiftedE);

    // If clip was trimmed past this caption, hide it cleanly instead of bleeding into neighbors
    if (shiftedMid < newSpan.actualStart - 0.06 || shiftedMid > newSpan.actualEnd + 0.06) {
      continue;
    }

    const clampedS = Number(
      Math.max(newSpan.actualStart, Math.min(newSpan.actualEnd - 0.12, shiftedS)).toFixed(2)
    );
    const clampedE = Number(
      Math.max(clampedS + 0.12, Math.min(newSpan.actualEnd, shiftedE)).toFixed(2)
    );

    const nextWords = c.words?.map((w) => {
      const ws = Math.max(clampedS, Math.min(clampedE - 0.04, w.start + delta));
      const we = Math.max(ws + 0.04, Math.min(clampedE, w.end + delta));
      return {
        word: w.word,
        start: Number(ws.toFixed(3)),
        end: Number(we.toFixed(3)),
      };
    });

    const nextKeyframes = c.keyframes?.map((kf) => ({
      ...kf,
      t: Number(Math.max(clampedS, Math.min(clampedE, kf.t + delta)).toFixed(3)),
    }));

    out.push({
      ...c,
      start_seconds: clampedS,
      end_seconds: clampedE,
      words: nextWords,
      keyframes: nextKeyframes,
      segment_id: targetSegId,
    });
  }

  return out.sort((a, b) => a.start_seconds - b.start_seconds);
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

/**
 * Interpolate a Hook Banner or Caption Block's `(x, y, scale)` at `timelineTime`
 * matching `src/tracker.py::interpolate_overlay_at_time` 1:1.
 */
export function interpolateOverlayAtTime(
  startSeconds: number,
  endSeconds: number,
  defaultX: number,
  defaultY: number,
  defaultScale: number,
  keyframes: OverlayKeyframe[] | undefined,
  timelineTime: number
): { x: number; y: number; scale: number } | null {
  if (timelineTime < startSeconds - 0.02 || timelineTime > endSeconds + 0.12) {
    return null;
  }
  const kfs = keyframes;
  if (!kfs || kfs.length === 0) {
    return { x: defaultX, y: defaultY, scale: defaultScale };
  }
  if (kfs.length === 1 || timelineTime <= kfs[0].t) {
    const k = kfs[0];
    return { x: k.x, y: k.y, scale: k.scale };
  }
  const last = kfs[kfs.length - 1];
  if (timelineTime >= last.t) {
    return { x: last.x, y: last.y, scale: last.scale };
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
    scale: a.scale + (b.scale - a.scale) * u,
  };
}

export function upsertOverlayKeyframe(
  keyframes: OverlayKeyframe[] | undefined,
  kf: OverlayKeyframe
): OverlayKeyframe[] {
  const cleanKf: OverlayKeyframe = {
    t: Number(Math.max(0, kf.t).toFixed(3)),
    x: Number(Math.max(0.04, Math.min(0.96, kf.x)).toFixed(4)),
    y: Number(Math.max(0.04, Math.min(0.96, kf.y)).toFixed(4)),
    scale: Number(Math.max(0.5, Math.min(2.0, kf.scale)).toFixed(3)),
  };
  const next = (keyframes || []).filter((k) => Math.abs(k.t - cleanKf.t) > 0.06);
  next.push(cleanKf);
  next.sort((a, b) => a.t - b.t);
  return next;
}

export interface ResolvedCaptionStyle {
  font_name: string;
  primary_color_hex: string;
  highlight_color_hex: string;
  outline_color_hex: string;
  shadow_color_hex: string;
  outline_width: number;
  shadow_depth: number;
  bold: boolean;
  italic: boolean;
  text_case: TextCase;
  active_word_highlight: boolean;
  box_enabled: boolean;
  box_color_hex: string;
  box_opacity: number;
  box_radius: number;
  letter_spacing: number;
  position_x: number;
}

export function resolveEffectiveCaptionStyle(
  preset: CaptionPresetInfo,
  override?: CaptionStyleOverride | null
): ResolvedCaptionStyle {
  const ov = override || {};
  const fallbackCase: TextCase = preset.text_case ?? (preset.uppercase ? "upper" : "normal");
  return {
    font_name: ov.font_name ?? preset.font_name ?? "Arial Black",
    primary_color_hex: ov.primary_color_hex ?? preset.primary_color_hex ?? "#FFFFFF",
    highlight_color_hex: ov.highlight_color_hex ?? preset.highlight_color_hex ?? "#FFFF00",
    outline_color_hex: ov.outline_color_hex ?? preset.outline_color_hex ?? "#000000",
    shadow_color_hex: ov.shadow_color_hex ?? preset.shadow_color_hex ?? "#000000",
    outline_width: ov.outline_width ?? preset.outline_width ?? 7,
    shadow_depth: ov.shadow_depth ?? preset.shadow_depth ?? 3,
    bold: ov.bold ?? preset.bold ?? true,
    italic: ov.italic ?? preset.italic ?? false,
    text_case: ov.text_case ?? fallbackCase,
    active_word_highlight: ov.active_word_highlight ?? preset.active_word_highlight ?? true,
    box_enabled: ov.box_enabled ?? preset.box_enabled ?? false,
    box_color_hex: ov.box_color_hex ?? preset.box_color_hex ?? "#111111",
    box_opacity: ov.box_opacity ?? preset.box_opacity ?? 0.8,
    box_radius: ov.box_radius ?? preset.box_radius ?? 18,
    letter_spacing: ov.letter_spacing ?? preset.letter_spacing ?? 0,
    position_x: ov.position_x ?? 0.5,
  };
}

export function captionFontFamilyCss(fontName: string): string {
  const fn = (fontName || "Arial Black").toLowerCase();
  if (fn.includes("impact")) return 'Impact, "Arial Black", sans-serif';
  if (fn.includes("georgia") || fn.includes("serif")) return 'Georgia, "Times New Roman", serif';
  if (fn.includes("consolas") || fn.includes("mono") || fn.includes("jetbrains")) {
    return '"JetBrains Mono", Consolas, monospace';
  }
  if (fn.includes("trebuchet")) return '"Trebuchet MS", Inter, sans-serif';
  if (fn.includes("montserrat")) return '"Montserrat ExtraBold", "Arial Black", Inter, sans-serif';
  if (fn.includes("arial black")) return '"Arial Black", Inter, sans-serif';
  return 'Arial, Inter, sans-serif';
}

export function applyCaptionTextCase(text: string, textCase: TextCase): string {
  if (textCase === "upper") return text.toUpperCase();
  if (textCase === "lower") return text.toLowerCase();
  return text;
}

export function hexToRgbaCss(hex: string, opacity: number): string {
  const raw = (hex || "#111111").replace("#", "").trim();
  const norm = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw.padEnd(6, "0");
  const r = parseInt(norm.slice(0, 2), 16) || 0;
  const g = parseInt(norm.slice(2, 4), 16) || 0;
  const b = parseInt(norm.slice(4, 6), 16) || 0;
  const a = Math.max(0, Math.min(1, opacity));
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`;
}

export function buildCaptionTextShadowCss(
  outlineWidth: number,
  outlineColor: string,
  shadowDepth: number,
  shadowColor: string
): string {
  const parts: string[] = [];
  const ow = Math.max(0, Math.min(3.5, outlineWidth * 0.25));
  if (ow >= 0.25) {
    const o = ow.toFixed(2);
    parts.push(
      `-${o}px -${o}px 0 ${outlineColor}`,
      `${o}px -${o}px 0 ${outlineColor}`,
      `-${o}px ${o}px 0 ${outlineColor}`,
      `${o}px ${o}px 0 ${outlineColor}`,
      `0 -${o}px 0 ${outlineColor}`,
      `0 ${o}px 0 ${outlineColor}`,
      `-${o}px 0 0 ${outlineColor}`,
      `${o}px 0 0 ${outlineColor}`
    );
  }
  const sd = Math.max(0, Math.min(10, shadowDepth * 0.9));
  if (sd >= 0.2) {
    parts.push(`0 ${sd.toFixed(1)}px ${(sd * 2.1).toFixed(1)}px ${hexToRgbaCss(shadowColor, 0.85)}`);
  }
  return parts.length > 0 ? parts.join(", ") : "none";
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
