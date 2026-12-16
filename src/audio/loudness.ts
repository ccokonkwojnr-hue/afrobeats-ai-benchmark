/** ITU-R BS.1770-4 integrated loudness (LUFS) with K-weighting and two-stage gating. */
import { AudioBuffer } from "./wav.js";
import { BiquadCoefs, filter } from "./biquad.js";

function kWeighting(sr: number): BiquadCoefs[] {
  // Shelving stage (parameters from the BS.1770 analog prototype)
  const G = 3.999843853973347, Q1 = 0.7071752369554196, f1 = 1681.974450955533;
  let K = Math.tan((Math.PI * f1) / sr);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q1 + K * K;
  const shelf: BiquadCoefs = {
    b0: (Vh + (Vb * K) / Q1 + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q1 + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q1 + K * K) / a0,
  };
  // RLB high-pass stage
  const Q2 = 0.5003270373238773, f2 = 38.13547087602444;
  K = Math.tan((Math.PI * f2) / sr);
  a0 = 1 + K / Q2 + K * K;
  const hp: BiquadCoefs = { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q2 + K * K) / a0 };
  return [shelf, hp];
}

export interface Loudness { integratedLUFS: number | null; loudnessRangeNote: string }

export function integratedLoudness(buf: AudioBuffer): Loudness {
  const sr = buf.sampleRate;
  const chs = buf.channels.slice(0, 2).map((c) => filter(c, kWeighting(sr)));
  const block = Math.round(0.4 * sr), step = Math.round(0.1 * sr);
  const len = chs[0].length;
  if (len < block) return { integratedLUFS: null, loudnessRangeNote: "Audio shorter than 400 ms." };
  const ms: number[] = [];
  for (let s = 0; s + block <= len; s += step) {
    let z = 0;
    for (const c of chs) {
      let sum = 0;
      for (let i = s; i < s + block; i++) sum += c[i] * c[i];
      z += sum / block; // channel weights are 1.0 for L/R
    }
    ms.push(z);
  }
  const lk = (z: number) => -0.691 + 10 * Math.log10(z);
  const abs = ms.filter((z) => z > 0 && lk(z) > -70);
  if (abs.length === 0) return { integratedLUFS: null, loudnessRangeNote: "Signal below absolute gate (-70 LUFS)." };
  const mean = abs.reduce((a, b) => a + b, 0) / abs.length;
  const rel = abs.filter((z) => lk(z) > lk(mean) - 10);
  const meanRel = rel.reduce((a, b) => a + b, 0) / rel.length;
  return { integratedLUFS: lk(meanRel), loudnessRangeNote: "BS.1770-4, gated." };
}
