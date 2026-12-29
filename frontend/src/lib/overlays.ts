import type { CSSProperties } from "react";
import type { CaptionPresetInfo, HookStyle, WordCue } from "@/types";

export interface LiveCaptionChunk {
  words: WordCue[];
  start: number;
  end: number;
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
