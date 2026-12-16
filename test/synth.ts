/** Render a known drum pattern to audio, so extraction can be checked against ground truth. */
import { AudioBuffer } from "../src/audio/wav.js";
import { filter, highpass, lowpass } from "../src/audio/biquad.js";

/** Seeded PRNG (mulberry32), so rendering the same spec twice gives the same audio. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let rng = makeRng(1);

export interface SynthSpec {
  bpm: number;
  bars: number;
  /** 16 steps per bar; which steps each instrument hits. */
  kick: number[];
  snare: number[];
  hat: number[];
  /** Lateness of odd 16ths as a fraction of a 16th. */
  swing?: number;
  /** Add a sustained bass tone, which muddies the low band like a real mix. */
  bassNote?: number;
  sampleRate?: number;
  /** Noise seed; the same seed always renders identical audio. */
  seed?: number;
}

/** Band-limited noise burst, normalised to unit peak so callers set real levels.
 *  Without this the band-pass attenuation is unknown and a "loud" snare can end up
 *  20 dB below the kick, which looks like a detector bug but is a synth bug. */
function noiseBurst(n: number, sr: number, decay: number, lo: number, hi: number): Float32Array {
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) raw[i] = (rng() * 2 - 1) * Math.exp(-(i / sr) * decay);
  const out = filter(raw, [highpass(lo, sr), lowpass(hi, sr)]);
  let pk = 0;
  for (let i = 0; i < out.length; i++) pk = Math.max(pk, Math.abs(out[i]));
  if (pk > 0) for (let i = 0; i < out.length; i++) out[i] /= pk;
  return out;
}

/** Normalise a shaped signal to unit peak. */
function unit(x: Float32Array): Float32Array {
  let pk = 0;
  for (let i = 0; i < x.length; i++) pk = Math.max(pk, Math.abs(x[i]));
  if (pk > 0) for (let i = 0; i < x.length; i++) x[i] /= pk;
  return x;
}

/** Kick: pitch-swept sine with a 2 ms fade-in, so it does not emit an artificial
 *  broadband click that a real produced kick would not have. */
function addKick(out: Float32Array, at: number, sr: number, amp: number) {
  const dur = Math.floor(0.25 * sr);
  const fade = Math.floor(0.002 * sr);
  const body = new Float32Array(dur);
  for (let i = 0; i < dur; i++) {
    const t = i / sr;
    const f = 140 * Math.exp(-t * 28) + 45;
    const ramp = i < fade ? i / fade : 1;
    body[i] = ramp * Math.exp(-t * 16) * Math.sin(2 * Math.PI * f * t);
  }
  // Roll off above the sub range. A swept sine with a fast attack smears a lot of
  // energy into the midrange, which a produced kick does not have; leaving it in
  // makes the synthetic case harder than any real mix.
  const shaped = unit(filter(body, [lowpass(260, sr), lowpass(260, sr)]));
  for (let i = 0; i < dur && at + i < out.length; i++) out[at + i] += amp * shaped[i];
}

/** Snare: band-limited noise across its real 250 Hz-4 kHz body, plus a 200 Hz tone. */
function addSnare(out: Float32Array, at: number, sr: number, amp: number) {
  const dur = Math.floor(0.18 * sr);
  const body = noiseBurst(dur, sr, 26, 250, 4000);
  for (let i = 0; i < dur && at + i < out.length; i++) {
    const t = i / sr;
    out[at + i] += amp * (body[i] * 0.85 + 0.35 * Math.sin(2 * Math.PI * 200 * t) * Math.exp(-t * 38));
  }
}

/** Hat: short, bright noise above 6 kHz. */
function addHat(out: Float32Array, at: number, sr: number, amp: number) {
  const dur = Math.floor(0.06 * sr);
  const n = noiseBurst(dur, sr, 95, 6000, 18000);
  for (let i = 0; i < dur && at + i < out.length; i++) out[at + i] += amp * n[i];
}

export function renderPattern(spec: SynthSpec): AudioBuffer {
  rng = makeRng(spec.seed ?? 1);
  const sr = spec.sampleRate ?? 44100;
  const beat = 60 / spec.bpm;
  const step = beat / 4;
  const total = Math.ceil(spec.bars * 16 * step * sr) + sr;
  const out = new Float32Array(total);
  const swing = spec.swing ?? 0;

  for (let bar = 0; bar < spec.bars; bar++) {
    for (let s = 0; s < 16; s++) {
      const shifted = s % 2 === 1 ? swing * step : 0;
      const at = Math.floor(((bar * 16 + s) * step + shifted) * sr);
      if (spec.kick.includes(s)) addKick(out, at, sr, 0.95);
      if (spec.snare.includes(s)) addSnare(out, at, sr, 0.75);
      if (spec.hat.includes(s)) addHat(out, at, sr, 0.35);
    }
  }

  if (spec.bassNote !== undefined) {
    const f = 440 * Math.pow(2, (spec.bassNote - 69) / 12);
    for (let i = 0; i < total; i++) out[i] += 0.25 * Math.sin((2 * Math.PI * f * i) / sr);
  }

  let peak = 0;
  for (let i = 0; i < total; i++) peak = Math.max(peak, Math.abs(out[i]));
  if (peak > 0) for (let i = 0; i < total; i++) out[i] = (out[i] / peak) * 0.89;

  return { sampleRate: sr, channels: [out, Float32Array.from(out)] };
}

export const PATTERNS = {
  /** Four-on-the-floor, backbeat on 2 and 4, straight 8th hats. */
  house: { kick: [0, 4, 8, 12], snare: [4, 12], hat: [2, 6, 10, 14] },
  /** Syncopated kick, backbeat, 16th hats — afrobeats-shaped. */
  afro: { kick: [0, 10], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] },
  /** Hats on every 16th, so swing on the odd steps is actually measurable. */
  sixteenths: { kick: [0, 10], snare: [4, 12], hat: [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15] },
};
