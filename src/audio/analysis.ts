/**
 * Mix analysis ported from CX Mix Translator (browser, Web Audio) to plain Node.
 * Same measurements: peak, RMS, mid/side, L/R correlation, crest factor and six band energies.
 */
import { AudioBuffer } from "./wav.js";
import { filter, highpass, lowpass } from "./biquad.js";

export const BANDS = [
  { key: "sub", lo: 20, hi: 60 },
  { key: "low", lo: 60, hi: 200 },
  { key: "lowmid", lo: 200, hi: 500 },
  { key: "mid", lo: 500, hi: 2000 },
  { key: "presence", lo: 2000, hi: 5000 },
  { key: "air", lo: 5000, hi: 10000 },
] as const;
export type BandKey = (typeof BANDS)[number]["key"];

export interface MixAnalysis {
  durationSec: number;
  sampleRate: number;
  channels: number;
  peak: number; peakL: number; peakR: number;
  rmsL: number; rmsR: number; rmsM: number; rmsS: number;
  crest: number;
  correlation: number;
  sideMid: number;
  bandRMS: Record<BandKey, number>;
}

/** Web Audio interprets biquad Q for low/highpass as dB; the browser app set 0.707 -> 10^(0.707/20). */
const WEBAUDIO_Q = Math.pow(10, 0.707 / 20);

export const MAX_ANALYSIS_SECONDS = 90;

function bandRMS(chs: Float32Array[], lo: number, hi: number, sr: number): number {
  const hiClamped = Math.min(hi, sr / 2 - 1);
  const stages = [highpass(lo, sr, WEBAUDIO_Q), lowpass(hiClamped, sr, WEBAUDIO_Q)];
  let sum = 0, n = 0;
  for (const ch of chs) {
    const y = filter(ch, stages);
    for (let i = 0; i < y.length; i++) sum += y[i] * y[i];
    n += y.length;
  }
  return Math.sqrt(sum / n);
}

export function analyzeMix(buf: AudioBuffer): MixAnalysis {
  const sr = buf.sampleRate;
  const total = buf.channels[0].length;
  const len = Math.min(total, Math.floor(MAX_ANALYSIS_SECONDS * sr));
  if (len === 0) throw new Error("Audio is empty.");
  const L = buf.channels[0].subarray(0, len);
  const R = (buf.channels.length > 1 ? buf.channels[1] : buf.channels[0]).subarray(0, len);

  let peakL = 0, peakR = 0, sumL2 = 0, sumR2 = 0, sumLR = 0, sumM2 = 0, sumS2 = 0;
  for (let i = 0; i < len; i++) {
    const l = L[i], r = R[i];
    peakL = Math.max(peakL, Math.abs(l));
    peakR = Math.max(peakR, Math.abs(r));
    sumL2 += l * l; sumR2 += r * r; sumLR += l * r;
    const m = (l + r) * 0.5, s = (l - r) * 0.5;
    sumM2 += m * m; sumS2 += s * s;
  }
  const rmsL = Math.sqrt(sumL2 / len), rmsR = Math.sqrt(sumR2 / len);
  const rmsM = Math.sqrt(sumM2 / len), rmsS = Math.sqrt(sumS2 / len);
  const correlation = sumL2 > 0 && sumR2 > 0 ? sumLR / Math.sqrt(sumL2 * sumR2) : 1;
  const sideMid = rmsM > 0 ? rmsS / rmsM : 0;
  const peak = Math.max(peakL, peakR);
  const crest = rmsM > 0 ? peak / rmsM : 0;

  const chs = buf.channels.slice(0, 2).map((c) => c.subarray(0, len));
  const bands = {} as Record<BandKey, number>;
  for (const b of BANDS) bands[b.key] = bandRMS(chs, b.lo, b.hi, sr);

  return {
    durationSec: total / sr, sampleRate: sr, channels: buf.channels.length,
    peak, peakL, peakR, rmsL, rmsR, rmsM, rmsS, crest, correlation, sideMid, bandRMS: bands,
  };
}
