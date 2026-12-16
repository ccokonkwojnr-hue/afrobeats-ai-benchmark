/** Minimal WAV (RIFF) decoder/encoder. Supports PCM 8/16/24/32-bit and 32-bit float. */

export interface AudioBuffer {
  sampleRate: number;
  /** One Float32Array per channel, samples in [-1, 1]. */
  channels: Float32Array[];
}

export function durationSec(b: AudioBuffer): number {
  return b.channels[0].length / b.sampleRate;
}

export function decodeWav(data: Uint8Array): AudioBuffer {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (o: number) => String.fromCharCode(data[o], data[o + 1], data[o + 2], data[o + 3]);
  if (data.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") {
    throw new Error("Not a WAV file. This version decodes WAV only (convert MP3/FLAC to WAV first).");
  }
  let pos = 12;
  let fmt: { format: number; ch: number; sr: number; bits: number } | null = null;
  let dataStart = -1;
  let dataLen = 0;
  while (pos + 8 <= data.byteLength) {
    const id = tag(pos);
    const size = v.getUint32(pos + 4, true);
    const body = pos + 8;
    if (id === "fmt ") {
      let format = v.getUint16(body, true);
      const ch = v.getUint16(body + 2, true);
      const sr = v.getUint32(body + 4, true);
      const bits = v.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 26) format = v.getUint16(body + 24, true); // WAVE_FORMAT_EXTENSIBLE
      fmt = { format, ch, sr, bits };
    } else if (id === "data") {
      dataStart = body;
      dataLen = Math.min(size, data.byteLength - body);
      break;
    }
    pos = body + size + (size % 2);
  }
  if (!fmt || dataStart < 0) throw new Error("Malformed WAV: missing fmt or data chunk.");
  const { format, ch, sr, bits } = fmt;
  if (!(format === 1 || format === 3)) throw new Error(`Unsupported WAV format tag ${format} (only PCM and float).`);
  const bytes = bits / 8;
  const frames = Math.floor(dataLen / (bytes * ch));
  const channels = Array.from({ length: ch }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < ch; c++) {
      const o = dataStart + (i * ch + c) * bytes;
      let s: number;
      if (format === 3) s = bits === 32 ? v.getFloat32(o, true) : v.getFloat64(o, true);
      else if (bits === 8) s = (v.getUint8(o) - 128) / 128;
      else if (bits === 16) s = v.getInt16(o, true) / 32768;
      else if (bits === 24) {
        let x = data[o] | (data[o + 1] << 8) | (data[o + 2] << 16);
        if (x & 0x800000) x |= ~0xffffff;
        s = x / 8388608;
      } else if (bits === 32) s = v.getInt32(o, true) / 2147483648;
      else throw new Error(`Unsupported bit depth ${bits}.`);
      channels[c][i] = s;
    }
  }
  return { sampleRate: sr, channels };
}

export function encodeWav16(b: AudioBuffer): Uint8Array {
  const ch = b.channels.length;
  const frames = b.channels[0].length;
  const out = new Uint8Array(44 + frames * ch * 2);
  const v = new DataView(out.buffer);
  const w = (o: number, s: string) => [...s].forEach((c, i) => (out[o + i] = c.charCodeAt(0)));
  w(0, "RIFF");
  v.setUint32(4, 36 + frames * ch * 2, true);
  w(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, ch, true);
  v.setUint32(24, b.sampleRate, true);
  v.setUint32(28, b.sampleRate * ch * 2, true);
  v.setUint16(32, ch * 2, true);
  v.setUint16(34, 16, true);
  w(36, "data");
  v.setUint32(40, frames * ch * 2, true);
  let o = 44;
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < ch; c++) {
      const s = Math.max(-1, Math.min(1, b.channels[c][i]));
      v.setInt16(o, Math.round(s * 32767), true);
      o += 2;
    }
  return out;
}
