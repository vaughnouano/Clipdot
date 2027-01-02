/**
 * Lightweight Web Audio API waveform peak extractor and onset beat detector.
 * Zero external dependencies; caches decoded peaks per audio URL.
 */

export interface AudioWaveformData {
  duration: number;
  peaks: Float32Array;
  peaksPerSecond: number;
}

const _WAVEFORM_CACHE = new Map<string, AudioWaveformData>();
const _INFLIGHT_CACHE = new Map<string, Promise<AudioWaveformData>>();

const PEAKS_PER_SECOND = 40;

export async function loadAudioWaveform(mediaUrl: string): Promise<AudioWaveformData> {
  const cached = _WAVEFORM_CACHE.get(mediaUrl);
  if (cached) return cached;

  const inflight = _INFLIGHT_CACHE.get(mediaUrl);
  if (inflight) return inflight;

  const job = (async () => {
    const res = await fetch(mediaUrl);
    if (!res.ok) throw new Error(`Failed to fetch audio (${res.status})`);
    const arrayBuf = await res.arrayBuffer();

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    try {
      const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
      const duration = Math.max(0.1, audioBuf.duration);
      const totalBins = Math.max(20, Math.min(24000, Math.ceil(duration * PEAKS_PER_SECOND)));
      const peaks = new Float32Array(totalBins);

      const ch0 = audioBuf.getChannelData(0);
      const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : null;
      const samplesPerBin = Math.max(1, Math.floor(ch0.length / totalBins));

      let maxPeak = 1e-4;
      for (let b = 0; b < totalBins; b++) {
        const start = b * samplesPerBin;
        const end = Math.min(ch0.length, start + samplesPerBin);
        let maxAbs = 0;
        let sumSq = 0;
        const step = Math.max(1, Math.floor((end - start) / 32));
        let count = 0;
        for (let i = start; i < end; i += step) {
          const s = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
          const a = Math.abs(s);
          if (a > maxAbs) maxAbs = a;
          sumSq += s * s;
          count++;
        }
        const rms = Math.sqrt(sumSq / Math.max(1, count));
        const val = 0.65 * maxAbs + 0.35 * rms;
        peaks[b] = val;
        if (val > maxPeak) maxPeak = val;
      }

      for (let b = 0; b < totalBins; b++) {
        peaks[b] = Math.min(1, peaks[b] / maxPeak);
      }

      const data: AudioWaveformData = {
        duration,
        peaks,
        peaksPerSecond: totalBins / duration,
      };
      _WAVEFORM_CACHE.set(mediaUrl, data);
      return data;
    } finally {
      ctx.close().catch(() => {});
    }
  })();

  _INFLIGHT_CACHE.set(mediaUrl, job);
  try {
    return await job;
  } finally {
    _INFLIGHT_CACHE.delete(mediaUrl);
  }
}

/**
 * Pure-JS energy-onset beat detector over decoded waveform peaks.
 * Returns sorted beat timestamps in audio-local seconds (locks onto kicks/snares/drops).
 */
export function detectBeatPoints(
  data: AudioWaveformData,
  minSpacingSec = 0.38,
  sensitivity = 1.25
): number[] {
  const { peaks, peaksPerSecond, duration } = data;
  const n = peaks.length;
  if (n < 8) return [];

  // Positive onset flux highlights crisp percussive attacks & beat drops
  const flux = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    const diff = peaks[i] - peaks[i - 1];
    flux[i] = diff > 0 ? diff * (0.4 + 0.6 * peaks[i]) : 0;
  }

  const halfWin = Math.max(4, Math.round(peaksPerSecond * 0.45));
  const minGapBins = Math.max(2, Math.round(peaksPerSecond * minSpacingSec));
  const beats: number[] = [];
  let lastBin = -minGapBins;

  for (let i = 1; i < n - 1; i++) {
    if (i - lastBin < minGapBins) continue;
    const f = flux[i];
    if (f <= 0.04 || f < flux[i - 1] || f < flux[i + 1]) continue;

    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(n - 1, i + halfWin);
    let sum = 0;
    let sumSq = 0;
    const len = hi - lo + 1;
    for (let j = lo; j <= hi; j++) {
      sum += flux[j];
      sumSq += flux[j] * flux[j];
    }
    const mean = sum / len;
    const std = Math.sqrt(Math.max(0, sumSq / len - mean * mean));
    const threshold = Math.max(0.055, mean + sensitivity * std);

    if (f >= threshold && peaks[i] >= 0.24) {
      const t = Math.min(duration - 0.05, i / peaksPerSecond);
      beats.push(Number(t.toFixed(3)));
      lastBin = i;
    }
  }

  return beats;
}
