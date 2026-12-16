/** Musical key estimation: FFT chroma + Krumhansl–Schmuckler profile correlation. */
import { AudioBuffer } from "./wav.js";
import { fft } from "./fft.js";

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export interface KeyEstimate {
  key: string; // e.g. "A minor"
  tonic: string;
  mode: "major" | "minor";
  correlation: number;
  /** Gap between best and second-best key correlation; small = ambiguous (often relative major/minor). */
  margin: number;
  relative: string;
}

function corr(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

export function chroma(buf: AudioBuffer, maxSeconds = 60): number[] {
  const sr = buf.sampleRate;
  const mono = buf.channels[0];
  const N = 8192, hop = 4096;
  const len = Math.min(mono.length, Math.floor(maxSeconds * sr));
  const start = Math.max(0, Math.floor((mono.length - len) / 2));
  const out = new Array(12).fill(0);
  const re = new Float64Array(N), im = new Float64Array(N);
  const win = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  const kLo = Math.ceil((80 * N) / sr), kHi = Math.floor((4000 * N) / sr);
  for (let s = start; s + N <= start + len; s += hop) {
    for (let i = 0; i < N; i++) { re[i] = mono[s + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = kLo; k <= kHi; k++) {
      const f = (k * sr) / N;
      const mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      const midi = 12 * Math.log2(f / 440) + 69;
      const pc = ((Math.round(midi) % 12) + 12) % 12;
      out[pc] += mag;
    }
  }
  return out;
}

export function estimateKey(buf: AudioBuffer): KeyEstimate | null {
  const c = chroma(buf);
  if (c.every((x) => x === 0)) return null;
  const scores: Array<{ tonic: number; mode: "major" | "minor"; r: number }> = [];
  for (let t = 0; t < 12; t++) {
    const rot = (p: number[]) => p.map((_, i) => p[(i - t + 12) % 12]);
    scores.push({ tonic: t, mode: "major", r: corr(c, rot(MAJOR)) });
    scores.push({ tonic: t, mode: "minor", r: corr(c, rot(MINOR)) });
  }
  scores.sort((a, b) => b.r - a.r);
  const best = scores[0];
  const relTonic = best.mode === "major" ? (best.tonic + 9) % 12 : (best.tonic + 3) % 12;
  return {
    key: `${NOTE_NAMES[best.tonic]} ${best.mode}`,
    tonic: NOTE_NAMES[best.tonic],
    mode: best.mode,
    correlation: best.r,
    margin: best.r - scores[1].r,
    relative: `${NOTE_NAMES[relTonic]} ${best.mode === "major" ? "minor" : "major"}`,
  };
}
