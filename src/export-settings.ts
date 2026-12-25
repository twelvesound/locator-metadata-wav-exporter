export const SAMPLE_RATES = [44100, 48000, 88200, 96000, 176400, 192000] as const;
export type ExportSettings = {
  sampleRate: "source" | number;
  bitDepth: 16 | 24 | "32f";
  dither: "none" | "tpdf";
  channels?: "source" | 1 | 2;
};

export function validateSettings(value: unknown): ExportSettings {
  const s = value as Partial<ExportSettings> | null;
  if (!s || (s.sampleRate !== "source" && !SAMPLE_RATES.some((r) => r === s.sampleRate)) ||
      ![16, 24, "32f"].includes(s.bitDepth!) || !["none", "tpdf"].includes(s.dither!) ||
      (s.channels !== undefined && s.channels !== "source" && s.channels !== 1 && s.channels !== 2)) {
    throw new Error("書き出し設定が不正です。設定画面から選び直してください。");
  }
  return { sampleRate: s.sampleRate!, bitDepth: s.bitDepth!, dither: s.bitDepth === "32f" ? "none" : s.dither!,
    ...(s.channels === undefined ? {} : { channels: s.channels }) };
}

export function parseSettingsResult(result: string): ExportSettings | null {
  if (!result) return null;
  const value = JSON.parse(result);
  if (value === null || value?.cancelled === true) return null;
  return validateSettings(value);
}

export function safeOutputName(trackName: string): string {
  let name = trackName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/[. ]+$/g, "");
  name = Array.from(name).slice(0, 70).join("") || "render";
  return `${name}-locators.wav`;
}

export function locatorSampleOffset(beat: number, startBeat: number, tempo: number, rate: number, frames: number): number {
  if (![beat, startBeat, tempo, rate, frames].every(Number.isFinite) || tempo <= 0 || rate <= 0 || frames <= 0) {
    throw new Error("Locatorの時刻またはテンポが不正です。");
  }
  const offset = Math.round((beat - startBeat) * 60 / tempo * rate);
  // 終端直前のLocatorが丸めで1サンプルだけはみ出した場合に限定。
  if (offset === frames) return frames - 1;
  if (offset < 0 || offset >= frames) throw new Error("Locatorが音声範囲外です。固定テンポの範囲で実行してください。");
  return offset;
}
