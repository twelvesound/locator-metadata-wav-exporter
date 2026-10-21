import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { convertWav, parseExportSettings, SAMPLE_RATES } from '../src/audio-export.ts';
import { makeChunk, parseChunks, addLocatorMetadataToWav, readWavInfo } from '../src/wav-locator-metadata.ts';

const defaults = { sampleRate: 48000, bitDepth: 24 as const, channels: 2 as const, dither: false };
function fixture(values: number[][], rate = 48000, bits = 32, float = true, extensible = false) {
  const channels = values[0].length;
  const fmt = Buffer.alloc(extensible ? 40 : 16);
  fmt.writeUInt16LE(extensible ? 0xfffe : float ? 3 : 1, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * channels * bits / 8, 8);
  fmt.writeUInt16LE(channels * bits / 8, 12);
  fmt.writeUInt16LE(bits, 14);
  if (extensible) {
    fmt.writeUInt16LE(22, 16); fmt.writeUInt16LE(bits, 18);
    fmt.writeUInt32LE(channels === 1 ? 4 : 3, 20);
    fmt.writeUInt16LE(float ? 3 : 1, 24);
    Buffer.from([0,0,0,0,16,0,128,0,0,170,0,56,155,113]).copy(fmt, 26);
  }
  const data = Buffer.alloc(values.length * channels * bits / 8);
  values.flat().forEach((v, i) => {
    if (float) bits === 64 ? data.writeDoubleLE(v, i * 8) : data.writeFloatLE(v, i * 4);
    else data.writeIntLE(Math.round(v * 2 ** (bits - 1)), i * bits / 8, bits / 8);
  });
  const body = Buffer.concat([makeChunk('fmt ', fmt), makeChunk('data', data)]);
  const header = Buffer.alloc(12); header.write('RIFF'); header.writeUInt32LE(body.length + 4, 4); header.write('WAVE', 8);
  return Buffer.concat([header, body]);
}
function samples(buffer: Buffer) {
  const chunks = parseChunks(buffer);
  const fmt = chunks.find(c => c.id === 'fmt ')!.data;
  const data = chunks.find(c => c.id === 'data')!.data;
  const bits = fmt.readUInt16LE(14), format = fmt.readUInt16LE(0);
  return Array.from({length: data.length / (bits / 8)}, (_, i) => format === 3 ? data.readFloatLE(i * 4) : data.readIntLE(i * bits / 8, bits / 8) / 2 ** (bits - 1));
}

test('stereo to mono uses exactly half of each side; opposite phase cancels', async () => {
  const input = fixture([[.75, -.25], [.5, -.5], [1, 0]]);
  const result = await convertWav(input, {...defaults, channels: 1, bitDepth: 32});
  assert.deepEqual(samples(result.buffer), [.25, 0, .5]);
});
test('mono duplicates to both sides; stereo retains channels', async () => {
  assert.deepEqual(samples((await convertWav(fixture([[.25], [-.5]]), {...defaults, bitDepth:32})).buffer), [.25,.25,-.5,-.5]);
  assert.deepEqual(samples((await convertWav(fixture([[.25,-.5]]), {...defaults, bitDepth:32})).buffer), [.25,-.5]);
});
test('all 72 export formats have expected rate, depth, channels, duration, and metadata offsets', async () => {
  const input = fixture(Array.from({length:480}, () => [.125, -.25]));
  for (const sampleRate of SAMPLE_RATES) for (const bitDepth of [16,24,32] as const)
    for (const channels of [1,2] as const) for (const dither of [false,true]) {
      const out = (await convertWav(input, {sampleRate,bitDepth,channels,dither})).buffer;
      const info = readWavInfo(out);
      assert.equal(info.sampleRate, sampleRate);
      assert.equal(info.dataFrames, Math.round(480 * sampleRate / 48000));
      assert.equal(info.blockAlign, channels * bitDepth / 8);
      assert.equal(out.readUInt32LE(4), out.length - 8);
      const fmt = parseChunks(out).find(c => c.id === 'fmt ')!.data;
      assert.equal(fmt.readUInt16LE(14), bitDepth);
      assert.equal(fmt.readUInt16LE(0), bitDepth === 32 ? 3 : 1);
      const offset = Math.round(.005 * sampleRate);
      const marked = addLocatorMetadataToWav(out, [{id:1, sampleOffset:offset, name:'開始'}]);
      const chunks = parseChunks(marked);
      assert.equal(chunks.find(c => c.id === 'cue ')!.data.readUInt32LE(24), offset);
      assert.ok(chunks.find(c => c.id === 'LIST')!.data.includes(Buffer.from('開始')));
    }
});
test('integer source encodings and extensible formats decode correctly', async () => {
  for (const bits of [16,24,32]) for (const ext of [false,true]) {
    const out = await convertWav(fixture([[.25,-.5]], 48000,bits,false,ext), {...defaults,bitDepth:32});
    assert.deepEqual(samples(out.buffer), [.25,-.5]);
  }
  for (const bits of [32,64]) {
    assert.deepEqual(samples((await convertWav(fixture([[.25]],48000,bits,true,true), {...defaults,channels:1,bitDepth:32})).buffer), [.25]);
  }
});
test('integer clipping and float headroom', async () => {
  const input = fixture([[1.5],[-1.5]]);
  for (const bitDepth of [16,24] as const) {
    const result = await convertWav(input, {...defaults,channels:1,bitDepth});
    assert.equal(result.clippedSamples, 2);
    assert.deepEqual(samples(result.buffer), [1 - 1 / 2 ** (bitDepth - 1), -1]);
  }
  assert.deepEqual(samples((await convertWav(input, {...defaults,channels:1,bitDepth:32})).buffer), [1.5,-1.5]);
});
test('TPDF is applied only to integer output and off is deterministic', async () => {
  const input = fixture(Array.from({length:20000}, () => [0]));
  const off = samples((await convertWav(input, {...defaults,channels:1,bitDepth:16})).buffer);
  assert.ok(off.every(v => v === 0));
  const on = samples((await convertWav(input, {...defaults,channels:1,bitDepth:16,dither:true})).buffer);
  const counts = on.filter(v=>v!==0).length;
  assert.ok(counts > 3500 && counts < 6500, `nonzero samples: ${counts}`);
  assert.ok(Math.abs(on.reduce((a,b)=>a+b,0) / on.length) < .03 / 32768);
  assert.ok(on.every(v => Math.abs(v) <= 1 / 32768));
  const float = samples((await convertWav(input, {...defaults,channels:1,bitDepth:32,dither:true})).buffer);
  assert.ok(float.every(v=>v===0));
});
test('downsampling preserves a 1 kHz tone and rejects a 30 kHz tone at 48 kHz', async () => {
  for (const frequency of [1000,30000]) {
    const input = fixture(Array.from({length:9600}, (_,i)=>[Math.sin(2*Math.PI*frequency*i/96000)]),96000);
    const result = samples((await convertWav(input, {...defaults,channels:1,bitDepth:32})).buffer).slice(200,-200);
    const rms = Math.sqrt(result.reduce((sum,v)=>sum+v*v,0)/result.length);
    if (frequency === 1000) assert.ok(Math.abs(rms - Math.SQRT1_2) < .01);
    else assert.ok(rms < .001, `aliased RMS ${rms}`);
  }
});
test('rejects bad settings and malformed audio; cancellation is honored', async () => {
  assert.equal(parseExportSettings(null), null);
  assert.throws(()=>parseExportSettings({...defaults,sampleRate:123}));
  assert.throws(()=>parseExportSettings({...defaults,dither:'yes'}));
  assert.equal(parseExportSettings({...defaults,bitDepth:32,dither:true})!.dither,false);
  await assert.rejects(convertWav(Buffer.from('bad'), defaults));
  await assert.rejects(convertWav(fixture([[NaN]]), defaults));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(convertWav(fixture([[0]]), defaults,controller.signal), {name:'AbortError'});
  const running = new AbortController();
  await assert.rejects(convertWav(fixture(Array.from({length:10000},()=>[0])), defaults,running.signal,
    async () => { running.abort(); }), {name:'AbortError'});
});
test('dialog submits options, disables dither for float, and cancels on both host bridges', () => {
  const html = readFileSync(new URL('../src/export-dialog.html',import.meta.url),'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
  for (const platform of ['mac','windows']) {
    const elements: any = {};
    for (const id of ['settings','sample-rate','bit-depth','dither','channels','cancel']) {
      elements[id] = {value: '',listeners:{},addEventListener(e:string,f:Function){this.listeners[e]=f;},focus(){}};
    }
    const sent:any[]=[]; const key:any={};
    const postMessage = (message:any)=>sent.push(JSON.parse(message.params[0]));
    const window = platform === 'mac' ? {webkit:{messageHandlers:{live:{postMessage}}}} : {chrome:{webview:{postMessage}}};
    vm.runInNewContext(script,{window,document:{getElementById:(id:string)=>elements[id],addEventListener:(e:string,f:Function)=>key[e]=f}});
    elements['sample-rate'].value='96000'; elements['bit-depth'].value='24'; elements.dither.value='on'; elements.channels.value='1';
    elements.settings.listeners.submit({preventDefault(){}});
    assert.deepEqual(sent.pop(),{sampleRate:96000,bitDepth:24,dither:true,channels:1});
    elements['bit-depth'].value='32'; elements['bit-depth'].listeners.change();
    assert.equal(elements.dither.disabled,true);
    elements.settings.listeners.submit({preventDefault(){}}); assert.equal(sent.pop().dither,false);
    elements.cancel.listeners.click(); assert.equal(sent.pop(),null);
    key.keydown({key:'Escape'}); assert.equal(sent.pop(),null);
  }
});
