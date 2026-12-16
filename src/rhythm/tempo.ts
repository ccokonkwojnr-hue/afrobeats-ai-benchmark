/** Tempo from the spectral-flux envelope: autocorrelation with a comb over beat multiples. */
import { OnsetTracks, BAND_KEYS } from "./onsets.js";

export interface TempoResult { bpm: number; confidence: number; alternatives: number[] }

export function combinedEnvelope(onsets: OnsetTracks): Float64Array {
  const n = onsets.low.envelope.length;
  const out = new Float64Array(n);
  for (const b of BAND_KEYS) {
    const e = onsets[b].envelope;
    let max = 0;
    for (let i = 0; i < n; i++) max = Math.max(max, e[i]);
    if (max <= 0) continue;
    for (let i = 0; i < n; i++) out[i] += e[i] / max;   // equal weight per band
  }
  return out;
}

function autocorr(env: Float64Array, lag: number): number {
  const l0 = Math.floor(lag), frac = lag - l0;
  const at = (l: number) => {
    if (l >= env.length) return 0;
    let s = 0;
    for (let i = 0; i + l < env.length; i++) s += env[i] * env[i + l];
    return s / (env.length - l);
  };
  return at(l0) * (1 - frac) + at(l0 + 1) * frac;
}

export function estimateTempoFromFlux(
  onsets: OnsetTracks,
  opts: { minBpm?: number; maxBpm?: number } = {},
): TempoResult | null {
  const minBpm = opts.minBpm ?? 80, maxBpm = opts.maxBpm ?? 150;
  const env = combinedEnvelope(onsets);
  if (env.length < 64) return null;

  const scores: Array<{ bpm: number; score: number }> = [];
  for (let bpm = minBpm; bpm <= maxBpm; bpm += 0.25) {
    const beatFrames = 60 / bpm / onsets.hopSec;
    if (beatFrames * 2 >= env.length) continue;
    // Comb over 1, 2, 3, 4 beats: a real tempo repeats at every multiple, while a
    // half- or third-tempo candidate only lines up on some of them.
    let s = 0;
    for (const m of [1, 2, 3, 4]) s += autocorr(env, beatFrames * m) / m;
    scores.push({ bpm, score: s });
  }
  if (scores.length === 0) return null;

  // A mild preference for ordinary dance tempos. Without it, half- and
  // double-tempo candidates are decided by noise alone.
  const PRIOR_CENTRE = 115, PRIOR_WIDTH = 0.45;
  for (const c of scores) {
    const d = Math.log(c.bpm / PRIOR_CENTRE) / PRIOR_WIDTH;
    c.score *= Math.exp(-0.5 * d * d) * 0.5 + 0.75;   // at most a 1.25x tilt
  }

  scores.sort((a, b) => b.score - a.score);
  let best = scores[0];

  // Octave check: the beats of a half-tempo reading are every other beat of the
  // true one, so both fit. If the steps in between carry comparable energy, the
  // faster reading is the real pulse.
  const meanAtBeats = (bpm: number) => {
    const bf = 60 / bpm / onsets.hopSec;
    let s = 0, n = 0;
    for (let f = 0; f < env.length; f += bf) { s += env[Math.round(f)] ?? 0; n++; }
    return n > 0 ? s / n : 0;
  };
  for (const factor of [2, 3]) {
    const faster = best.bpm * factor;
    if (faster > maxBpm) continue;
    if (meanAtBeats(faster) >= 0.8 * meanAtBeats(best.bpm)) {
      best = { bpm: faster, score: best.score };
    }
  }
  const mean = scores.reduce((a, b) => a + b.score, 0) / scores.length;
  const sd = Math.sqrt(scores.reduce((a, b) => a + (b.score - mean) ** 2, 0) / scores.length) || 1e-9;
  const confidence = Math.max(0, Math.min(1, (best.score - mean) / (4 * sd)));

  const alternatives = scores
    .filter((c) => Math.abs(c.bpm - best.bpm) > 4 && c.score > best.score * 0.9)
    .slice(0, 3)
    .map((c) => Number(c.bpm.toFixed(1)));

  return { bpm: Number(best.bpm.toFixed(1)), confidence: Number(confidence.toFixed(2)), alternatives };
}
