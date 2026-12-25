export function fixture(rate = 48000, frames = 4800, channels = 2, bits = 32, format = 3, sample = (frame: number, channel: number) => channel === 0 ? 0.5 * Math.sin(2 * Math.PI * 1000 * frame / rate) : 0) {
  const align = channels * bits / 8, dataSize = frames * align;
  const wav = Buffer.alloc(44 + dataSize + dataSize % 2);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(format, 20); wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * align, 28); wav.writeUInt16LE(align, 32); wav.writeUInt16LE(bits, 34);
  wav.write("data", 36); wav.writeUInt32LE(dataSize, 40);
  for (let f = 0; f < frames; f++) for (let c = 0; c < channels; c++) {
    const at = 44 + (f * channels + c) * bits / 8, s = sample(f, c);
    if (format === 3) { if (bits === 64) wav.writeDoubleLE(s, at); else wav.writeFloatLE(s, at); }
    else if (bits === 8) wav.writeUInt8(Math.max(0, Math.min(255, Math.round(s * 128 + 128))), at);
    else wav.writeIntLE(Math.max(-(2 ** (bits - 1)), Math.min(2 ** (bits - 1) - 1, Math.round(s * 2 ** (bits - 1)))), at, bits / 8);
  }
  return wav;
}

export function chunks(value: Uint8Array) {
  const wav = Buffer.from(value), result: Record<string, Buffer> = {};
  for (let at = 12; at + 8 <= wav.length;) {
    const size = wav.readUInt32LE(at + 4), id = wav.toString("ascii", at, at + 4);
    if (result[id]) throw new Error(`duplicate ${id}`);
    result[id] = wav.subarray(at + 8, at + 8 + size);
    at += 8 + size + size % 2;
  }
  return result;
}

export function rms(samples: Float32Array, start = 0, end = samples.length, stride = 1) {
  let sum = 0, n = 0;
  for (let i = start; i < end; i += stride) { sum += samples[i] ** 2; n++; }
  return Math.sqrt(sum / n);
}
