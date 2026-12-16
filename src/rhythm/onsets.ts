/**
 * Onset detection on a full mix, in three frequency bands, via spectral flux.
 *
 * Flux (the positive change in each FFT bin from one frame to the next) is used
 * rather than band energy because a sustained bass note or pad contributes almost
 * no flux while a drum hit contributes a lot. An energy-difference detector, by
 * contrast, loses the kick as soon as a loud bass line shares the low band.
 *
 * This is still a proxy, not source separation: the low band is dominated by the
 * kick but also catches bass transients and toms; the mid band catches snare and
 * clap but also vocal consonants and piano attacks. Everything downstream
 * inherits that approximation.
 */
import { AudioBuffer } from "../audio/wav.js";
import { fft } from "../audio/fft.js";

export const BAND_KEYS = ["low", "mid", "high"] as const;
export type BandKey = (typeof BAND_KEYS)[number];

/** Hz ranges per band: kick, snare/clap body, hats/shakers. */
const BAND_HZ: Record<BandKey, [number, number]> = {
  low: [30, 120],
  mid: [300, 3500],
  high: [7000, 16000],
};

const FFT_SIZE = 1024;
/** 256 samples at 44.1 kHz ~ 5.8 ms. A 16th at 112 BPM is ~134 ms, so ~23 frames per step. */
const HOP_SAMPLES = 256;

export interface OnsetTrack {
  /** Spectral flux per frame, restricted to this band. */
  envelope: Float64Array;
  peaks: number[];
  strengths: number[];
}

export interface OnsetTracks {
  low: OnsetTrack;
  mid: OnsetTrack;
  high: OnsetTrack;
  hopSec: number;
}

function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function pickPeaks(env: Float64Array, hopSec: number, k: number): { peaks: number[]; strengths: number[] } {
  const peaks: number[] = [];
  const strengths: number[] = [];
  const half = Math.max(2, Math.round(0.125 / hopSec));
  const clusterFrames = Math.max(1, Math.round(0.045 / hopSec));
  for (let f = 0; f < env.length - 1; f++) {
    // Frame 0 has no predecessor; treat silence before the file as the previous
    // value, otherwise a clip that starts on a hit loses that hit entirely.
    const before = f > 0 ? env[f - 1] : 0;
    if (env[f] <= before || env[f] < env[f + 1]) continue;
    const lo = Math.max(0, f - half), hi = Math.min(env.length, f + half);
    const win: number[] = [];
    for (let i = lo; i < hi; i++) win.push(env[i]);
    const med = median(win);
    const mad = median(win.map((v) => Math.abs(v - med))) || 1e-9;
    if (env[f] <= med + k * mad) continue;
    const last = peaks[peaks.length - 1];
    // One hit is not two onsets: inside a short cluster keep only the strongest.
    if (last !== undefined && f - last < clusterFrames) {
      if (env[f] > strengths[strengths.length - 1]) {
        peaks[peaks.length - 1] = f;
        strengths[strengths.length - 1] = env[f];
      }
      continue;
    }
    peaks.push(f);
    strengths.push(env[f]);
  }
  // Drop anything far weaker than a recent neighbour: the tail of one loud hit
  // ringing on, or a resonance, is not a second hit.
  const keptP: number[] = [], keptS: number[] = [];
  const lookback = Math.round(0.18 / hopSec);
  for (let i = 0; i < peaks.length; i++) {
    let localMax = 0;
    for (let j = i - 1; j >= 0 && peaks[i] - peaks[j] <= lookback; j--) localMax = Math.max(localMax, strengths[j]);
    if (localMax > 0 && strengths[i] < 0.3 * localMax) continue;
    keptP.push(peaks[i]);
    keptS.push(strengths[i]);
  }
  return { peaks: keptP, strengths: keptS };
}

export function detectOnsets(buf: AudioBuffer, maxSeconds = 40): OnsetTracks {
  const sr = buf.sampleRate;
  const len = Math.min(buf.channels[0].length, Math.floor(maxSeconds * sr));
  const mono = new Float32Array(len);
  for (const ch of buf.channels) for (let i = 0; i < len; i++) mono[i] += ch[i] / buf.channels.length;

  const win = hann(FFT_SIZE);
  const frames = Math.max(0, Math.floor((len - FFT_SIZE) / HOP_SAMPLES) + 1);
  const binHz = sr / FFT_SIZE;
  const ranges: Record<BandKey, [number, number]> = {
    low: [0, 0], mid: [0, 0], high: [0, 0],
  };
  for (const b of BAND_KEYS) {
    ranges[b] = [
      Math.max(1, Math.floor(BAND_HZ[b][0] / binHz)),
      Math.min(FFT_SIZE / 2 - 1, Math.ceil(BAND_HZ[b][1] / binHz)),
    ];
  }

  const envs: Record<BandKey, Float64Array> = {
    low: new Float64Array(frames), mid: new Float64Array(frames), high: new Float64Array(frames),
  };

  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  let prevMag = new Float64Array(FFT_SIZE / 2);
  let mag = new Float64Array(FFT_SIZE / 2);

  for (let f = 0; f < frames; f++) {
    const start = f * HOP_SAMPLES;
    for (let i = 0; i < FFT_SIZE; i++) { re[i] = mono[start + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < FFT_SIZE / 2; k++) mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    if (f > 0) {
      for (const b of BAND_KEYS) {
        const [k0, k1] = ranges[b];
        let flux = 0;
        for (let k = k0; k <= k1; k++) {
          const d = mag[k] - prevMag[k];
          if (d > 0) flux += d;
        }
        envs[b][f] = flux;
      }
    }
    const swap = prevMag; prevMag = mag; mag = swap;
  }

  // The first analysis frame has nothing to difference against, so a hit at t=0
  // would be invisible. Seed it from the next frame, where that hit still shows.
  for (const b of BAND_KEYS) if (frames > 1) envs[b][0] = envs[b][1];

  const hopSec = HOP_SAMPLES / sr;
  const low = pickPeaks(envs.low, hopSec, 3);
  const mid = pickPeaks(envs.mid, hopSec, 3);
  const high = pickPeaks(envs.high, hopSec, 2.5);
  return {
    hopSec,
    low: { envelope: envs.low, ...low },
    mid: { envelope: envs.mid, ...mid },
    high: { envelope: envs.high, ...high },
  };
}
