/**
 * RBJ-cookbook biquads (Direct Form I). These are the same filter designs the Web Audio API
 * uses, so band energies computed here match the browser-based CX Mix Translator.
 */

export interface BiquadCoefs {
  b0: number; b1: number; b2: number; a1: number; a2: number;
}

function norm(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): BiquadCoefs {
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export function highpass(fc: number, sr: number, q = Math.SQRT1_2): BiquadCoefs {
  const w = (2 * Math.PI * fc) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q);
  return norm((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al);
}

export function lowpass(fc: number, sr: number, q = Math.SQRT1_2): BiquadCoefs {
  const w = (2 * Math.PI * fc) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q);
  return norm((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al);
}

export function highShelf(fc: number, sr: number, gainDb: number, q = Math.SQRT1_2): BiquadCoefs {
  const A = Math.pow(10, gainDb / 40), w = (2 * Math.PI * fc) / sr, c = Math.cos(w), s = Math.sin(w);
  const al = s / (2 * q), t = 2 * Math.sqrt(A) * al;
  return norm(
    A * ((A + 1) + (A - 1) * c + t),
    -2 * A * ((A - 1) + (A + 1) * c),
    A * ((A + 1) + (A - 1) * c - t),
    (A + 1) - (A - 1) * c + t,
    2 * ((A - 1) - (A + 1) * c),
    (A + 1) - (A - 1) * c - t,
  );
}

/** Run a cascade of biquads over a signal, returning a new array. */
export function filter(x: Float32Array, stages: BiquadCoefs[]): Float32Array {
  let cur = x;
  for (const k of stages) {
    const y = new Float32Array(cur.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < cur.length; i++) {
      const xi = cur[i];
      const yi = k.b0 * xi + k.b1 * x1 + k.b2 * x2 - k.a1 * y1 - k.a2 * y2;
      x2 = x1; x1 = xi; y2 = y1; y1 = yi;
      y[i] = yi;
    }
    cur = y;
  }
  return cur;
}
