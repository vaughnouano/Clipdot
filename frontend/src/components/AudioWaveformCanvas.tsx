import { useEffect, useRef } from "react";
import type { AudioWaveformData } from "@/lib/audioWaveform";

interface AudioWaveformCanvasProps {
  waveform: AudioWaveformData | undefined;
  trimStart: number;
  spanDuration: number;
  volume?: number;
  muted?: boolean;
  className?: string;
}

/**
 * Crisp high-DPI HTML5 canvas rendering the exact trimmed audio slice's waveform
 * inside a Music timeline block — dynamically scales as the user drags to extend
 * the Music track height or zooms the timeline.
 */
export function AudioWaveformCanvas({
  waveform,
  trimStart,
  spanDuration,
  volume = 1,
  muted = false,
  className,
}: AudioWaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 2 || rect.height <= 2) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(rect.width * dpr);
      const h = Math.round(rect.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);

      if (!waveform || waveform.peaks.length === 0) return;

      const { peaks, peaksPerSecond } = waveform;
      const startBin = Math.max(0, Math.floor(trimStart * peaksPerSecond));
      const endBin = Math.min(
        peaks.length,
        Math.max(startBin + 1, Math.ceil((trimStart + spanDuration) * peaksPerSecond))
      );
      const binSpan = Math.max(1, endBin - startBin);

      const barStep = Math.max(2 * dpr, Math.round(2.5 * dpr));
      const barW = Math.max(1 * dpr, barStep - 1 * dpr);
      const numBars = Math.max(1, Math.floor(w / barStep));
      const gainScale = muted ? 0.25 : Math.max(0.2, Math.min(1.15, volume));
      const midY = h * 0.54;
      const maxAmp = h * 0.44;

      // Subtle center baseline
      ctx.fillStyle = muted ? "rgba(167, 243, 208, 0.12)" : "rgba(110, 231, 183, 0.18)";
      ctx.fillRect(0, Math.round(midY), w, Math.max(1, Math.round(0.75 * dpr)));

      ctx.fillStyle = muted ? "rgba(167, 243, 208, 0.28)" : "rgba(52, 211, 153, 0.78)";

      for (let i = 0; i < numBars; i++) {
        const b0 = startBin + Math.floor((i / numBars) * binSpan);
        const b1 = Math.max(b0 + 1, startBin + Math.floor(((i + 1) / numBars) * binSpan));
        let p = 0;
        for (let b = b0; b < b1 && b < peaks.length; b++) {
          if (peaks[b] > p) p = peaks[b];
        }
        const amp = Math.max(1.5 * dpr, Math.min(maxAmp, p * maxAmp * gainScale));
        const x = i * barStep;
        ctx.fillRect(x, midY - amp, barW, amp * 2);
      }
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [waveform, trimStart, spanDuration, volume, muted]);

  return (
    <canvas
      ref={canvasRef}
      className={className ?? "pointer-events-none absolute inset-0 w-full h-full"}
    />
  );
}
