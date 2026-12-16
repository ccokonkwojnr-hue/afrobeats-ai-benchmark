/**
 * Turn detected onsets into a 16-step-per-bar pattern.
 *
 * Deliberate choice: the bar phase (which beat is "1") is estimated from the LOW
 * band only. That makes any rule about the low band's placement relative to the
 * downbeat partly circular, so no such rule is scored. Rules about the mid and
 * high bands, and rules about placement relative to the beat grid (which needs no
 * downbeat), stay independent of that choice.
 */
import { AudioBuffer } from "../audio/wav.js";
import { estimateTempoFromFlux } from "./tempo.js";
import { BAND_KEYS, BandKey, detectOnsets, OnsetTracks } from "./onsets.js";

export interface BandPattern {
  /** Mean onset strength at each of the 16 steps, normalised so the strongest step is 1. */
  stepStrength: number[];
  /** Steps whose strength clears the occupancy threshold. */
  steps: number[];
  /** Hits per bar, averaged over the analysed bars. */
  density: number;
}

export interface RhythmExtraction {
  bpm: number;
  tempoConfidence: number;
  /** Seconds from the start of the file to the first downbeat. */
  barOffsetSec: number;
  bars: number;
  /** Standard deviation of inter-beat intervals implied by onsets, in BPM. */
  tempoDriftBpm: number;
  patterns: Record<BandKey, BandPattern>;
  /** Mean lateness of odd 16ths as a fraction of a 16th, from the high band. 0 = straight.
   *  null when the clip has too few hits on odd 16ths to measure it at all. */
  swing: number | null;
  /** How reliable this extraction looks, 0..1. Low means treat the pattern as a guess. */
  confidence: number;
  /** True when the kick alone fixed the grid, which makes kick-placement rules circular. */
  gridAnchoredOnKick: boolean;
}

const OCCUPANCY_THRESHOLD = 0.33;

/**
 * Steps that clear the threshold, minus the tail of the hit before them.
 * A loud kick is still ringing a 16th later and would otherwise register as a
 * second hit; a genuine double hit is of comparable strength, so it survives.
 */
function occupiedSteps(stepStrength: number[]): number[] {
  const steps: number[] = [];
  for (let i = 0; i < 16; i++) {
    if (stepStrength[i] < OCCUPANCY_THRESHOLD) continue;
    const prev = stepStrength[(i + 15) % 16];
    if (prev >= OCCUPANCY_THRESHOLD && stepStrength[i] < 0.6 * prev) continue;
    steps.push(i);
  }
  return steps;
}

/**
 * Remove from `target` the component explained by `source`.
 *
 * The scale is a low percentile of the per-step ratio, not a least-squares fit.
 * Least squares over-subtracts whenever the two genuinely coincide on most steps
 * (a snare that always lands on a kick), which can invert the pattern and report
 * the empty steps as the hits. A low percentile removes at most the bleed that is
 * present on every shared step, so a real extra hit survives.
 */
function deBleed(target: BandPattern, source: BandPattern): BandPattern {
  // Only steps where the source genuinely hits. A kick's ring-out leaves small
  // values on the following steps, and including those drags the estimate down
  // until no bleed is removed at all.
  const ratios: number[] = [];
  for (let i = 0; i < 16; i++) {
    if (source.stepStrength[i] > 0.5) ratios.push(target.stepStrength[i] / source.stepStrength[i]);
  }
  if (ratios.length === 0) return target;
  ratios.sort((a, b) => a - b);
  const alpha = Math.max(0, Math.min(0.9, ratios[Math.floor(ratios.length * 0.25)]));
  const raw = target.stepStrength.map((v, i) => Math.max(0, v - alpha * source.stepStrength[i]));
  const max = Math.max(...raw, 1e-9);
  const stepStrength = raw.map((v) => v / max);
  return { stepStrength, steps: occupiedSteps(stepStrength), density: target.density };
}

/**
 * Beat phase from a weighted blend of the three bands.
 *
 * Each band is normalised to unit total first, then weighted by how much it
 * carries the beat in this music: kick most, snare next, hats least. Without the
 * weighting a pattern with a hat on every off-eighth is symmetric in time with
 * one that has a kick on every quarter, and the denser hats win the vote, putting
 * the whole grid half a beat out.
 *
 * `lowDecided` records whether the low band alone swung the choice. When it did,
 * any rule about where the kick sits relative to the grid is circular, and the
 * scorer skips it for that clip.
 */
const PHASE_WEIGHTS: Record<BandKey, number> = { low: 2.0, mid: 1.5, high: 0.5 };

function weightedEnvelope(onsets: OnsetTracks, weights: Record<BandKey, number>): Float64Array {
  const n = onsets.low.envelope.length;
  const out = new Float64Array(n);
  for (const b of BAND_KEYS) {
    const e = onsets[b].envelope;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += e[i];
    if (sum <= 0) continue;
    for (let i = 0; i < n; i++) out[i] += (e[i] / sum) * weights[b];
  }
  return out;
}

function alignScore(env: Float64Array, off: number, beatFrames: number): number {
  let s = 0;
  for (let f = off; f < env.length; f += beatFrames) s += env[Math.round(f)] ?? 0;
  return s;
}

function bestPhase(env: Float64Array, beatFrames: number): number {
  let best = 0, bs = -Infinity;
  for (let off = 0; off < Math.round(beatFrames); off++) {
    const s = alignScore(env, off, beatFrames);
    if (s > bs) { bs = s; best = off; }
  }
  return best;
}

function beatPhase(onsets: OnsetTracks, beatFrames: number): { offset: number; lowDecided: boolean } {
  const offset = bestPhase(weightedEnvelope(onsets, PHASE_WEIGHTS), beatFrames);
  // Would the answer change if the kick had no vote? And is there anything in the
  // other bands to vote with? Either way round, the kick decided the grid.
  const withoutLow = bestPhase(weightedEnvelope(onsets, { ...PHASE_WEIGHTS, low: 0 }), beatFrames);
  const stepFrames = beatFrames / 4;
  const moved = Math.abs(offset - withoutLow) > stepFrames * 0.4;
  // Even when the phase agrees, the other bands may have nothing of their own to
  // agree with: a kick-only track still shows bleed in the mid and high bands, but
  // that bleed is the same event, not independent evidence. Measured on the
  // synthetic cases, a drums-free-of-kick ratio sits above 2 and bleed-only at 0.06.
  const total = (b: BandKey) => {
    const e = onsets[b].envelope;
    let s = 0;
    for (let i = 0; i < e.length; i++) s += e[i];
    return s;
  };
  const low = total("low");
  const independent = low > 0 ? (total("mid") + total("high")) / low : 0;
  return { offset, lowDecided: moved || independent < 0.25 };
}

/** Pick which of the four beats is the downbeat, using low-band energy only. */
function barPhase(low: Float64Array, beatFrames: number, beatOffset: number): number {
  let best = 0, bestScore = -Infinity;
  for (let b = 0; b < 4; b++) {
    let s = 0;
    for (let f = beatOffset + b * beatFrames; f < low.length; f += beatFrames * 4) s += low[Math.round(f)] ?? 0;
    if (s > bestScore) { bestScore = s; best = b; }
  }
  return best;
}

/**
 * Step occupancy measured straight from the flux envelope rather than from picked
 * peaks: take the strongest flux in a window around each step position, average
 * over bars, normalise. Peak picking is fragile exactly where two drums land
 * together — the adaptive threshold rises with the local energy and can reject
 * the very hit that caused it — and that is the case this has to get right.
 */
function patternFor(
  track: { envelope: Float64Array; peaks: number[]; strengths: number[] },
  stepFrames: number,
  gridStart: number,
  bars: number,
): BandPattern {
  const env = track.envelope;
  const half = Math.max(1, Math.round(stepFrames * 0.4));
  const sums = new Array(16).fill(0);
  for (let bar = 0; bar < bars; bar++) {
    for (let s = 0; s < 16; s++) {
      const centre = Math.round(gridStart + (bar * 16 + s) * stepFrames);
      let peak = 0;
      for (let f = Math.max(0, centre - half); f <= Math.min(env.length - 1, centre + half); f++) {
        peak = Math.max(peak, env[f]);
      }
      sums[s] += peak;
    }
  }
  const max = Math.max(...sums, 1e-9);
  const stepStrength = sums.map((v) => v / max);
  const steps = occupiedSteps(stepStrength);

  // Density still comes from picked peaks: it is a count of events, not a level.
  let hits = 0;
  const tol = stepFrames * 0.45;
  for (const pk of track.peaks) {
    const rel = (pk - gridStart) / stepFrames;
    const nearest = Math.round(rel);
    if (nearest < 0 || nearest >= bars * 16) continue;
    if (Math.abs(rel - nearest) * stepFrames <= tol) hits++;
  }
  return { stepStrength, steps, density: bars > 0 ? hits / bars : 0 };
}

/** Mean lateness of odd-16th onsets, as a fraction of a 16th. */
function swingOf(peaks: number[], stepFrames: number, gridStart: number, oddOccupancy: number): number | null {
  const devs: number[] = [];
  let evens = 0;
  for (const p of peaks) {
    const stepPos = (p - gridStart) / stepFrames;
    const nearest = Math.round(stepPos);
    if (nearest < 0) continue;
    if (((nearest % 2) + 2) % 2 === 0) { evens++; continue; }
    const dev = stepPos - nearest;
    if (Math.abs(dev) < 0.45) devs.push(dev);
  }
  // Needs real hits on the swung steps. A hat line that plays only even steps
  // carries no evidence either way, and reporting 0 there would claim the track
  // is straight when it simply cannot be known.
  if (oddOccupancy < 0.2 || devs.length < 6) return null;
  const mean = devs.reduce((a, b) => a + b, 0) / devs.length;
  return Math.max(0, Math.min(0.5, mean));
}

/** Tempo drift: the tempo of the first half against the second. */
function driftBpm(onsets: OnsetTracks, bpm: number, opts: { minBpm?: number; maxBpm?: number }): number {
  const n = onsets.low.envelope.length;
  if (n < 400) return 0;
  const half = Math.floor(n / 2);
  const slice = (from: number, to: number): OnsetTracks => ({
    hopSec: onsets.hopSec,
    low: { ...onsets.low, envelope: onsets.low.envelope.slice(from, to) },
    mid: { ...onsets.mid, envelope: onsets.mid.envelope.slice(from, to) },
    high: { ...onsets.high, envelope: onsets.high.envelope.slice(from, to) },
  });
  const a = estimateTempoFromFlux(slice(0, half), opts);
  const b = estimateTempoFromFlux(slice(half, n), opts);
  if (!a || !b) return 0;
  return Number(Math.abs(a.bpm - b.bpm).toFixed(2));
}

export function extractRhythm(buf: AudioBuffer, opts: { minBpm?: number; maxBpm?: number } = {}): RhythmExtraction | null {
  const onsets: OnsetTracks = detectOnsets(buf);
  const tempo = estimateTempoFromFlux(onsets, opts);
  if (!tempo) return null;

  const beatSec = 60 / tempo.bpm;
  const beatFrames = beatSec / onsets.hopSec;
  const stepFrames = beatFrames / 4;

  const { offset: beatOffset, lowDecided } = beatPhase(onsets, beatFrames);
  const combined = weightedEnvelope(onsets, PHASE_WEIGHTS);
  const bar = barPhase(onsets.low.envelope, beatFrames, beatOffset);
  const gridStart = beatOffset + bar * beatFrames;
  const bars = Math.max(0, Math.floor((combined.length - gridStart) / (beatFrames * 4)));

  const patterns = {} as Record<BandKey, BandPattern>;
  for (const b of BAND_KEYS) patterns[b] = patternFor(onsets[b], stepFrames, gridStart, bars);

  // A kick's attack click lands in every band, so the mid and high profiles carry a
  // scaled copy of the low one. Subtract the best-fitting multiple of it.
  // Cost: where a snare or clap genuinely lands on the same step as a kick, this
  // removes real evidence of it. That tradeoff is documented in the README.
  patterns.mid = deBleed(patterns.mid, patterns.low);
  patterns.high = deBleed(patterns.high, patterns.low);

  const oddOccupancy = Math.max(...[1, 3, 5, 7, 9, 11, 13, 15].map((i) => patterns.high.stepStrength[i]));
  const swing = swingOf(onsets.high.peaks, stepFrames, gridStart, oddOccupancy);
  const drift = driftBpm(onsets, tempo.bpm, opts);

  // Confidence: tempo clarity, enough bars to average over, and whether the step
  // profile actually has accents. A sustained pad with no drums still yields a
  // tempo and a grid, but its profile is flat, and a flat profile is not a groove.
  const barScore = Math.min(1, bars / 4);
  const contrast = (pat: BandPattern) => {
    const sorted = [...pat.stepStrength].sort((a, b) => a - b);
    const med = sorted[8];
    return Math.max(0, 1 - med / Math.max(...pat.stepStrength, 1e-9));
  };
  const accent = Math.min(1, (contrast(patterns.low) + contrast(patterns.high)) / 1.4);
  const confidence = Math.max(0, Math.min(1, tempo.confidence * 0.35 + barScore * 0.2 + accent * 0.45));

  return {
    bpm: tempo.bpm,
    tempoConfidence: tempo.confidence,
    barOffsetSec: Number((gridStart * onsets.hopSec).toFixed(3)),
    bars,
    tempoDriftBpm: drift,
    patterns,
    swing: swing === null ? null : Number(swing.toFixed(3)),
    confidence: Number(confidence.toFixed(2)),
    gridAnchoredOnKick: lowDecided,
  };
}

/** Render a pattern as a text grid, for the report and for eyeballing a bad extraction. */
export function asciiPattern(r: RhythmExtraction): string {
  const rows = BAND_KEYS.map((b) => {
    const cells = r.patterns[b].stepStrength.map((v) => (v >= OCCUPANCY_THRESHOLD ? "x" : v > 0.12 ? "-" : "."));
    return `${b.padEnd(5)} | ${cells.join(" ")}`;
  });
  return [`grid  | 1   .   2   .   3   .   4   .`.replace(/(.)/g, "$1"), ...rows].join("\n");
}
