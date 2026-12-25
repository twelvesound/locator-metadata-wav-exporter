import LibSampleRate from "@alexanderolsen/libsamplerate-js";
import { validateSettings, type ExportSettings } from "./export-settings.js";

const { create, ConverterType } = LibSampleRate;

export type DecodedWav = { samples: Float32Array; sampleRate: number; channels: number; channelMask: number };
const ascii = (bytes: Uint8Array, start: number, n: number) => String.fromCharCode(...bytes.subarray(start, start + n));
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export function decodeWav(bytes: Uint8Array): DecodedWav {
  if (bytes.length < 12 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WAVE") {
    throw new Error("RIFF/WAVE形式の音声が必要です（RF64・圧縮WAVは非対応）。");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = view.getUint32(4, true) + 8;
  if (end > bytes.length || end < 12) throw new Error("WAVのRIFFサイズが不正です。");
  let fmt: DataView | undefined;
  let data: DataView | undefined;
  for (let at = 12; at < end;) {
    if (at + 8 > end) throw new Error("WAVチャンクが途中で切れています。");
    const id = ascii(bytes, at, 4), size = view.getUint32(at + 4, true), start = at + 8;
    if (start + size + size % 2 > end) throw new Error("WAVチャンクサイズが不正です。");
    if (id === "fmt " || id === "data") {
      if ((id === "fmt " && fmt) || (id === "data" && data)) throw new Error("複数のfmt/dataチャンクは非対応です。");
      const chunk = new DataView(bytes.buffer, bytes.byteOffset + start, size);
      if (id === "fmt ") fmt = chunk; else data = chunk;
    }
    at = start + size + size % 2;
  }
  if (!fmt || fmt.byteLength < 16 || !data) throw new Error("WAVにfmt/dataチャンクがありません。");
  let format = fmt.getUint16(0, true);
  const channels = fmt.getUint16(2, true), sampleRate = fmt.getUint32(4, true);
  const align = fmt.getUint16(12, true), bits = fmt.getUint16(14, true);
  let channelMask = 0;
  if (format === 0xfffe) {
    if (fmt.byteLength < 40 || fmt.getUint16(16, true) < 22) throw new Error("WAVE_FORMAT_EXTENSIBLEのヘッダーが不正です。");
    const valid = fmt.getUint16(18, true);
    if (valid < 1 || valid > bits) throw new Error("WAVの有効ビット数が不正です。");
    // PCM/IEEE floatの標準サブフォーマットGUID以外は受け付けない。
    const tail = [0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113];
    if (!tail.every((b, i) => fmt!.getUint8(28 + i) === b)) throw new Error("WAVサブフォーマットが非対応です。");
    format = fmt.getUint32(24, true);
    channelMask = fmt.getUint32(20, true);
  }
  if ((format !== 1 || ![8, 16, 24, 32].includes(bits)) && (format !== 3 || ![32, 64].includes(bits))) {
    throw new Error("このWAV音声形式は非対応です。PCMまたはIEEE floatを使用してください。");
  }
  if (channels < 1 || channels > 128 || sampleRate < 8000 || sampleRate > 192000 ||
      align !== channels * bits / 8 || data.byteLength === 0 || data.byteLength % align !== 0) {
    throw new Error("WAVのチャンネル数・サンプルレート・フレーム長が不正または非対応です。");
  }
  const samples = new Float32Array(data.byteLength / (bits / 8));
  for (let i = 0, at = 0; i < samples.length; i++, at += bits / 8) {
    let value: number;
    if (format === 3) value = bits === 32 ? data.getFloat32(at, true) : data.getFloat64(at, true);
    else if (bits === 8) value = (data.getUint8(at) - 128) / 128;
    else if (bits === 16) value = data.getInt16(at, true) / 32768;
    else if (bits === 24) { const n = data.getUint8(at) | (data.getUint8(at + 1) << 8) | (data.getUint8(at + 2) << 16); value = ((n << 8) >> 8) / 8388608; }
    else value = data.getInt32(at, true) / 2147483648;
    samples[i] = value;
    if (!Number.isFinite(samples[i])) throw new Error("WAVにNaNまたは無限大のサンプルがあります。");
  }
  return { samples, sampleRate, channels, channelMask };
}

type ConvertOptions = { signal?: AbortSignal; random?: () => number; onProgress?: (progress: number) => Promise<void> };

async function resample(decoded: DecodedWav, rate: number, options: ConvertOptions) {
  const { samples, sampleRate, channels } = decoded;
  if (sampleRate === rate) return samples;
  const ratio = rate / sampleRate;
  const frames = Math.max(1, Math.round(samples.length / channels * ratio));
  const output = new Float32Array(frames * channels);
  const converter = await create(channels, sampleRate, rate, { converterType: ConverterType.SRC_SINC_BEST_QUALITY });
  try {
    // full()を小分けで呼び、simple()の大容量自動分割に伴う未flushの末尾欠落を回避。
    const chunkSize = Math.max(1, Math.floor(65536 / channels / Math.max(1, ratio))) * channels;
    let written = 0;
    const append = (part: Float32Array) => { const take = Math.min(part.length, output.length - written); output.set(part.subarray(0, take), written); written += take; };
    for (let at = 0; at < samples.length; at += chunkSize) {
      options.signal?.throwIfAborted();
      append(converter.full(samples.subarray(at, at + chunkSize)));
      await options.onProgress?.(Math.min(1, (at + chunkSize) / samples.length));
      await tick();
    }
    // ゼロ延長でフィルター末尾を取り出し、元の時間長に相当するフレーム数だけ残す。
    const maxTailSamples = Math.ceil(4096 * Math.max(1, 1 / ratio)) * channels;
    for (let tail = 0; written < output.length && tail < maxTailSamples; tail += chunkSize) {
      options.signal?.throwIfAborted();
      append(converter.full(new Float32Array(Math.min(chunkSize, maxTailSamples - tail))));
      await tick();
    }
    if (written !== output.length) throw new Error("サンプルレート変換の出力長が一致しません。");
    return output;
  } finally { converter.destroy(); }
}

export async function encodeWav(samples: Float32Array, channels: number, rate: number, settings: ExportSettings, channelMask = 0, options: ConvertOptions = {}) {
  const floating = settings.bitDepth === "32f", bits = floating ? 32 : settings.bitDepth as number;
  const frames = samples.length / channels, align = channels * bits / 8;
  const extended = channels > 2 || channelMask !== 0;
  const fmtSize = extended ? 40 : 16;
  const dataSize = frames * align;
  const headerSize = 12 + 8 + fmtSize + (floating ? 12 : 0) + 8;
  if (!Number.isSafeInteger(dataSize) || dataSize + headerSize > 0xffffffff) throw new Error("4 GiB以上のWAV（RF64）は非対応です。");
  const bytes = new Uint8Array(headerSize + dataSize + dataSize % 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i); };
  text(0, "RIFF"); view.setUint32(4, bytes.length - 8, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, fmtSize, true);
  view.setUint16(20, extended ? 0xfffe : floating ? 3 : 1, true);
  view.setUint16(22, channels, true); view.setUint32(24, rate, true);
  view.setUint32(28, rate * align, true); view.setUint16(32, align, true); view.setUint16(34, bits, true);
  if (extended) {
    view.setUint16(36, 22, true); view.setUint16(38, bits, true); view.setUint32(40, channelMask, true);
    view.setUint32(44, floating ? 3 : 1, true); bytes.set([0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 48);
  }
  let at = 20 + fmtSize;
  if (floating) { text(at, "fact"); view.setUint32(at + 4, 4, true); view.setUint32(at + 8, frames, true); at += 12; }
  text(at, "data"); view.setUint32(at + 4, dataSize, true); at += 8;
  const random = options.random ?? Math.random;
  const scale = 2 ** (bits - 1);
  let clippedSamples = 0;
  for (let i = 0; i < samples.length; i++, at += bits / 8) {
    if (i % 65536 === 0) { options.signal?.throwIfAborted(); await tick(); }
    const sample = samples[i];
    if (!Number.isFinite(sample)) throw new Error("変換後音声に不正なサンプルがあります。");
    if (floating) view.setFloat32(at, sample, true);
    else {
      if (sample > 1 || sample < -1) clippedSamples++;
      // TPDFは量子化の直前に一度だけ適用。各チャンネルに独立の2 LSB p-pノイズ。
      const noise = settings.dither === "tpdf" ? random() - random() : 0;
      const n = Math.max(-scale, Math.min(scale - 1, Math.round(Math.max(-1, Math.min(1, sample)) * scale + noise)));
      if (bits === 16) view.setInt16(at, n, true);
      else { bytes[at] = n & 255; bytes[at + 1] = (n >> 8) & 255; bytes[at + 2] = (n >> 16) & 255; }
    }
  }
  return { wav: bytes, clippedSamples };
}

export async function convertWav(bytes: Uint8Array, settings: ExportSettings, options: ConvertOptions = {}) {
  const checked = validateSettings(settings);
  options.signal?.throwIfAborted();
  const decoded = decodeWav(bytes);
  const rate = checked.sampleRate === "source" ? decoded.sampleRate : checked.sampleRate;
  let samples = await resample(decoded, rate, options);
  const channels = checked.channels === undefined || checked.channels === "source" ? decoded.channels : checked.channels;
  const frames = samples.length / decoded.channels;
  if (channels !== decoded.channels) {
    if (decoded.channels > 2) throw new Error("3チャンネル以上の音声では「Liveのレンダーと同じ」を選択してください。");
    const mixed = new Float32Array(frames * channels);
    for (let frame = 0; frame < frames; frame++) {
      if (frame % 65536 === 0) {
        options.signal?.throwIfAborted();
        await tick();
      }
      if (channels === 1) mixed[frame] = (samples[frame * 2] + samples[frame * 2 + 1]) * 0.5;
      else mixed[frame * 2] = mixed[frame * 2 + 1] = samples[frame];
    }
    samples = mixed;
  }
  const channelMask = channels === decoded.channels ? decoded.channelMask : 0;
  const encoded = await encodeWav(samples, channels, rate, checked, channelMask, options);
  return { ...encoded, sampleRate: rate, frames, channels };
}
