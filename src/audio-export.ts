import { makeChunk, parseChunks } from "./wav-locator-metadata.js";

export const SAMPLE_RATES = [44100, 48000, 88200, 96000, 176400, 192000] as const;
export type ExportSettings = {
  sampleRate: number;
  bitDepth: 16 | 24 | 32;
  channels: 1 | 2;
  dither: boolean;
};

export function parseExportSettings(value: unknown): ExportSettings | null {
  if (value === null) return null;
  const v = value as Partial<ExportSettings>;
  if (!v || !SAMPLE_RATES.includes(v.sampleRate as typeof SAMPLE_RATES[number]) ||
      ![16, 24, 32].includes(v.bitDepth!) || ![1, 2].includes(v.channels!) ||
      typeof v.dither !== "boolean") throw new Error("Invalid export settings.");
  return { sampleRate: v.sampleRate!, bitDepth: v.bitDepth!, channels: v.channels!,
    dither: v.bitDepth === 32 ? false : v.dither };
}

function decodeWav(buffer: any) {
  const chunks = parseChunks(buffer);
  const fmt = chunks.find(c => c.id === "fmt ")?.data;
  const data = chunks.find(c => c.id === "data")?.data;
  if (!fmt || fmt.length < 16 || !data) throw new Error("Missing WAV audio data or format.");
  let format = fmt.readUInt16LE(0);
  const channels = fmt.readUInt16LE(2);
  const sampleRate = fmt.readUInt32LE(4);
  const blockAlign = fmt.readUInt16LE(12);
  const bits = fmt.readUInt16LE(14);
  if (format === 0xfffe) {
    const guidTail = [0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113];
    if (fmt.length < 40 || fmt.readUInt16LE(16) < 22 ||
        !guidTail.every((b, i) => fmt[26 + i] === b) || fmt.readUInt16LE(18) !== bits) {
      throw new Error("Unsupported extensible WAV format.");
    }
    format = fmt.readUInt16LE(24);
  }
  if (![1, 2].includes(channels) || !sampleRate ||
      !(format === 1 && [16, 24, 32].includes(bits) || format === 3 && [32, 64].includes(bits)) ||
      blockAlign !== channels * bits / 8 || data.length % blockAlign !== 0) {
    throw new Error("Expected mono/stereo PCM (16/24/32-bit) or float (32/64-bit) WAV.");
  }
  const frames = data.length / blockAlign;
  if (!frames) throw new Error("Rendered audio is empty.");
  const read = (frame: number, channel: number): number => {
    const offset = frame * blockAlign + channel * bits / 8;
    const value = format === 3 ? (bits === 32 ? data.readFloatLE(offset) : data.readDoubleLE(offset))
      : data.readIntLE(offset, bits / 8) / 2 ** (bits - 1);
    if (!Number.isFinite(value)) throw new Error("Audio contains non-finite samples.");
    return value;
  };
  return { channels, sampleRate, frames, read };
}

// Windowed-sinc low-pass interpolation. Lower the cutoff when downsampling to
// reject frequencies above the destination Nyquist frequency before decimation.
function resamplingKernel(ratio: number) {
  const cutoff = Math.min(1, ratio) * 0.94;
  const radius = Math.ceil(48 / Math.min(1, ratio));
  const phases = 1024;
  const table: Float64Array[] = [];
  for (let phase = 0; phase <= phases; phase++) {
    const weights = new Float64Array(radius * 2 + 1);
    let sum = 0;
    for (let j = -radius; j <= radius; j++) {
      const x = j - phase / phases;
      const t = x / radius;
      const window = Math.abs(t) <= 1 ? 0.42 + 0.5 * Math.cos(Math.PI * t) + 0.08 * Math.cos(2 * Math.PI * t) : 0;
      const y = Math.PI * cutoff * x;
      const weight = cutoff * (y === 0 ? 1 : Math.sin(y) / y) * window;
      weights[j + radius] = weight;
      sum += weight;
    }
    for (let i = 0; i < weights.length; i++) weights[i] /= sum;
    table.push(weights);
  }
  return { radius, phases, table };
}

export async function convertWav(buffer: any, settings: ExportSettings,
  signal?: AbortSignal, onProgress?: (fraction: number) => Promise<void>) {
  parseExportSettings(settings);
  signal?.throwIfAborted();
  const source = decodeWav(buffer);
  const ratio = settings.sampleRate / source.sampleRate;
  const frames = Math.max(1, Math.round(source.frames * ratio));
  const bytes = settings.bitDepth / 8;
  const dataSize = frames * settings.channels * bytes;
  if (!Number.isSafeInteger(dataSize) || dataSize > 0xffffffff - 128) {
    throw new Error("Export exceeds the RIFF WAV size limit (4 GiB).");
  }
  const data = Buffer.alloc(dataSize);
  const kernel = ratio === 1 ? null : resamplingKernel(ratio);
  let clippedSamples = 0;
  for (let frame = 0; frame < frames; frame++) {
    if (frame % 4096 === 0) {
      signal?.throwIfAborted();
      // Yield to Live's event loop so its Cancel button stays responsive.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      if (onProgress) await onProgress(frame / frames);
    }
    const position = frame / ratio;
    const base = Math.floor(position);
    const weights = kernel?.table[Math.round((position - base) * kernel.phases)];
    const sourceValues = [0, 0];
    for (let channel = 0; channel < source.channels; channel++) {
      let value = 0;
      if (kernel && weights) {
        for (let j = -kernel.radius; j <= kernel.radius; j++) {
          const index = Math.max(0, Math.min(source.frames - 1, base + j));
          value += source.read(index, channel) * weights[j + kernel.radius];
        }
      } else value = source.read(frame, channel);
      sourceValues[channel] = value;
    }
    for (let channel = 0; channel < settings.channels; channel++) {
      const value = source.channels === 1 ? sourceValues[0]
        : settings.channels === 1 ? (sourceValues[0] + sourceValues[1]) * 0.5 : sourceValues[channel];
      const offset = (frame * settings.channels + channel) * bytes;
      if (settings.bitDepth === 32) data.writeFloatLE(value, offset);
      else {
        const scale = 2 ** (settings.bitDepth - 1);
        // TPDF dither, two independent uniform draws, added immediately before
        // the final integer quantization. Never dither floating-point output.
        const noise = settings.dither ? Math.random() - Math.random() : 0;
        if (value < -1 || value > 1 - 1 / scale) clippedSamples++;
        const integer = Math.max(-scale, Math.min(scale - 1, Math.round(value * scale + noise)));
        data.writeIntLE(integer, offset, bytes);
      }
    }
  }
  signal?.throwIfAborted();
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(settings.bitDepth === 32 ? 3 : 1, 0);
  fmt.writeUInt16LE(settings.channels, 2);
  fmt.writeUInt32LE(settings.sampleRate, 4);
  fmt.writeUInt32LE(settings.sampleRate * settings.channels * bytes, 8);
  fmt.writeUInt16LE(settings.channels * bytes, 12);
  fmt.writeUInt16LE(settings.bitDepth, 14);
  const fact = Buffer.alloc(4);
  fact.writeUInt32LE(frames, 0);
  // Rebuild format-dependent chunks; source cue offsets no longer apply.
  const body = Buffer.concat([makeChunk("fmt ", fmt),
    ...(settings.bitDepth === 32 ? [makeChunk("fact", fact)] : []), makeChunk("data", data)]);
  const output = Buffer.alloc(12 + body.length);
  output.write("RIFF", 0, "ascii");
  output.writeUInt32LE(4 + body.length, 4);
  output.write("WAVE", 8, "ascii");
  body.copy(output, 12);
  return { buffer: output, clippedSamples };
}
