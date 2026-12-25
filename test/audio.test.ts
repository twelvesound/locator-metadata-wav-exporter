import assert from "node:assert/strict";
import test from "node:test";
import { convertWav, decodeWav, encodeWav } from "../src/wav-conversion.js";
import { SAMPLE_RATES, locatorSampleOffset } from "../src/export-settings.js";
import { addLocatorMetadataToWav } from "../src/wav-locator-metadata.js";
import { fixture, chunks, rms } from "./fixtures.js";

for (const rate of SAMPLE_RATES) for (const bitDepth of [16, 24, "32f"] as const) {
  test(`${rate} Hz / ${bitDepth}: ヘッダー・長さ・周波数・ステレオ分離・cue位置`, async () => {
    const result = await convertWav(fixture(), { sampleRate: rate, bitDepth, dither: "none" });
    const c = chunks(result.wav), fmt = c["fmt "];
    assert.equal(fmt.readUInt16LE(0), bitDepth === "32f" ? 3 : 1);
    assert.equal(fmt.readUInt16LE(14), bitDepth === "32f" ? 32 : bitDepth);
    assert.equal(fmt.readUInt32LE(4), rate);
    assert.equal(result.frames, Math.round(4800 * rate / 48000));
    assert.equal(c.data.length, result.frames * 2 * (bitDepth === "32f" ? 4 : bitDepth / 8));
    assert.equal(Buffer.from(result.wav).readUInt32LE(4), result.wav.length - 8);
    const decoded = decodeWav(result.wav);
    let error = 0, count = 0;
    for (let f = 1000; f < result.frames - 1000; f++) {
      error += (decoded.samples[f * 2] - .5 * Math.sin(2 * Math.PI * 1000 * f / rate)) ** 2; count++;
      assert.equal(decoded.samples[f * 2 + 1], 0);
    }
    assert.ok(Math.sqrt(error / count) < 0.0002);
    const offset = locatorSampleOffset(1.1, 1, 120, rate, result.frames);
    const withCue = addLocatorMetadataToWav(Buffer.from(result.wav), [{ id: 1, name: "中央", sampleOffset: offset }]);
    assert.equal(chunks(withCue)["cue "].readUInt32LE(24), Math.round(.05 * rate));
    assert.ok(chunks(withCue).LIST.includes(Buffer.from("中央\0")));
  });
}

for (const [format, bits] of [[1,8],[1,16],[1,24],[1,32],[3,32],[3,64]]) {
  test(`入力WAVのデコード: format=${format}, bits=${bits}`, () => {
    const d = decodeWav(fixture(48000, 3, 1, bits, format, (i) => [-.5, 0, .5][i]));
    assert.deepEqual(Array.from(d.samples), [-.5, 0, .5]);
  });
}

test("同一レート/PCM16変換・ディザなしはサンプル完全一致", async () => {
  const src = fixture(44100, 2000, 2, 16, 1);
  const out = await convertWav(src, { sampleRate: "source", bitDepth: 16, dither: "none" });
  assert.deepEqual(chunks(src).data, chunks(out.wav).data);
  assert.equal(out.sampleRate, 44100);
});

for (const bitDepth of [16,24] as const) test(`TPDF ${bitDepth} bit: ノイズ・平均・分散・独立チャンネル`, async () => {
  let state = 0x12345678;
  const random = () => { state = (Math.imul(state,1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
  const out = await convertWav(fixture(48000, 100000, 2, 32, 3, () => 0), {sampleRate:"source",bitDepth,dither:"tpdf"}, {random});
  const data = chunks(out.wav).data, values = [];
  let different = 0;
  for (let at = 0; at < data.length; at += bitDepth / 8) values.push(data.readIntLE(at, bitDepth / 8));
  for (let i = 0; i < values.length; i+=2) if(values[i] !== values[i+1]) different++;
  assert.ok(values.every((v) => v >= -1 && v <= 1));
  const mean = values.reduce((a,b) => a+b,0) / values.length;
  const variance = values.reduce((a,b) => a+b*b,0) / values.length;
  assert.ok(Math.abs(mean) < .01); assert.ok(variance > .23 && variance < .27); assert.ok(different > 10000);
});

test("32-bit float: オーバーレベル保持・ディザ無効", async () => {
  const out = await convertWav(fixture(48000, 3, 1, 32, 3, (i) => [-1.5, 0, 1.5][i]), {sampleRate:"source",bitDepth:"32f",dither:"tpdf"}, {random: () => {throw new Error("floatで乱数が呼ばれました");}});
  assert.deepEqual(Array.from(decodeWav(out.wav).samples), [-1.5, 0, 1.5]);
  assert.equal(chunks(out.wav).fact.readUInt32LE(0), 3);
});

test("PCM16/24のクリップは飽和し、折り返さない", async () => {
  for (const bitDepth of [16,24] as const) {
    const out = await convertWav(fixture(48000, 4, 1, 32, 3, (i) => [-2, -1, 1, 2][i]), {sampleRate:"source",bitDepth,dither:"none"});
    const data = chunks(out.wav).data, step = bitDepth / 8;
    assert.equal(data.readIntLE(0, step), -(2 ** (bitDepth-1)));
    assert.equal(data.readIntLE(step*3, step), 2 ** (bitDepth-1)-1);
    assert.equal(out.clippedSamples, 2);
  }
});

test("96→44.1 kHz: 30 kHz成分のエイリアス抑制", async () => {
  const out = await convertWav(fixture(96000, 96000, 1, 32, 3, (i) => .5 * Math.sin(2*Math.PI*30000*i/96000)), {sampleRate:44100,bitDepth:"32f",dither:"none"});
  const d = decodeWav(out.wav);
  assert.ok(rms(d.samples, 1000, d.samples.length-1000) < 1e-5);
});

test("4 MB超の長いWAV: 正確なフレーム数と末尾信号の保持", async () => {
  const out = await convertWav(fixture(48000, 550000, 2), {sampleRate:44100,bitDepth:"32f",dither:"none"});
  assert.equal(out.frames, Math.round(550000*44100/48000));
  const d = decodeWav(out.wav);
  assert.ok(rms(d.samples, (out.frames-300)*2, (out.frames-30)*2, 2) > .3);
});

test("短い1フレーム音声も末尾flushで出力", async () => {
  const out = await convertWav(fixture(48000, 1, 1, 32, 3, () => .5), {sampleRate:192000,bitDepth:"32f",dither:"none"});
  assert.equal(out.frames, 4); assert.ok(rms(decodeWav(out.wav).samples) > .1);
});

test("24-bit monoの奇数データサイズはパディングされる", async () => {
  const out = await convertWav(fixture(48000, 3, 1), {sampleRate:"source",bitDepth:24,dither:"none"});
  assert.equal(out.wav.length % 2, 0); assert.equal(chunks(out.wav).data.length, 9);
});

test("WAVE_FORMAT_EXTENSIBLEのch maskとPCM/floatを保持", async () => {
  for(const bitDepth of [24,"32f"] as const) {
    const settings = {sampleRate:"source",bitDepth,dither:"none"} as const;
    const wav = await encodeWav(new Float32Array([.5,0,-.5,0,.25,0,-.25,0]), 4, 48000, settings, 0x33);
    const d = decodeWav(wav.wav); assert.equal(d.channelMask, 0x33); assert.equal(d.channels,4);
    const out = await convertWav(wav.wav, settings);
    assert.equal(chunks(out.wav)["fmt "].readUInt32LE(20),0x33);
  }
});

test("壊れたWAV・圧縮形式・NaNは明示エラー", () => {
  assert.throws(() => decodeWav(new Uint8Array(5)));
  const broken = fixture(); broken.writeUInt32LE(0xffffffff, 40); assert.throws(() => decodeWav(broken));
  const badFormat = fixture(); badFormat.writeUInt16LE(6,20); assert.throws(() => decodeWav(badFormat));
  assert.throws(() => decodeWav(fixture(48000,1,1,32,3,() => NaN)));
  const align = fixture(); align.writeUInt16LE(0,32); assert.throws(() => decodeWav(align));
});

test("変換前・変換中のキャンセルはAbortError", async () => {
  const ac = new AbortController(); ac.abort();
  await assert.rejects(convertWav(fixture(),{sampleRate:96000,bitDepth:24,dither:"none"},{signal:ac.signal}),{name:"AbortError"});
  const mid = new AbortController();
  await assert.rejects(convertWav(fixture(48000,100000),{sampleRate:96000,bitDepth:24,dither:"none"},{signal:mid.signal,onProgress:async()=>mid.abort()}),{name:"AbortError"});
});
