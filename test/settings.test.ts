import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { SETTINGS_HTML, settingsHtml, messageHtml } from "../src/export-dialog.js";
import { parseSettingsResult, safeOutputName, locatorSampleOffset } from "../src/export-settings.js";

test("設定値は厳格に検証し、キャンセルでは変換しない", () => {
  assert.equal(parseSettingsResult(""),null);
  assert.equal(parseSettingsResult('{"cancelled":true}'),null);
  assert.equal(parseSettingsResult("null"),null);
  for(const value of [{}, {sampleRate:123,bitDepth:24,dither:"none"}, {sampleRate:48000,bitDepth:8,dither:"none"}, {sampleRate:48000,bitDepth:24,dither:true}]) assert.throws(()=>parseSettingsResult(JSON.stringify(value)));
  assert.deepEqual(parseSettingsResult('{"sampleRate":96000,"bitDepth":"32f","dither":"tpdf"}'),{sampleRate:96000,bitDepth:"32f",dither:"none"});
});

test("Windowsファイル名はトラック名から安全に作る", () => {
  assert.equal(safeOutputName('..\\Drums:?>. '), '..-Drums----locators.wav');
  assert.ok(!/[\\/:*?"<>|]/.test(safeOutputName('A/B\\C:D*E?F"G<H>I|J')));
  assert.equal(safeOutputName(''), 'render-locators.wav');
});

test("Locator位置は出力レート基準、終端の丸めだけを補正",()=>{
  assert.equal(locatorSampleOffset(3,1,120,96000,192000),96000);
  assert.equal(locatorSampleOffset(2.999999,1,120,48000,48000),47999);
  assert.throws(()=>locatorSampleOffset(9,1,120,48000,48000));
});

for(const platform of ["windows","mac"] as const) test(`設定UI: ${platform}ブリッジ・floatのディザ無効・キャンセル`,()=>{
  const messages: any[] = [], elements: Record<string, any> = {};
  for(const id of ["sample-rate","bit-depth","dither","dither-note","bridge-error","cancel","settings","channels"]) elements[id]={value:id==="sample-rate"?"48000":id==="bit-depth"?"24":id==="channels"?"1":"tpdf",events:{},addEventListener(name:string,fn:Function){this.events[name]=fn;}};
  const postMessage=(value:unknown)=>messages.push(value);
  const window=platform==="windows"?{chrome:{webview:{postMessage}}}:{webkit:{messageHandlers:{live:{postMessage}}}};
  vm.runInNewContext(SETTINGS_HTML.match(/<script>([\s\S]*)<\/script>/)![1],{window,document:{getElementById:(id:string)=>elements[id],addEventListener(){}}});
  elements.settings.events.submit({preventDefault(){}});
  assert.equal(messages[0].method,"close_and_send");
  assert.deepEqual(JSON.parse(messages[0].params[0]),{sampleRate:48000,bitDepth:24,dither:"tpdf",channels:1});
  elements["bit-depth"].value="32f"; elements["bit-depth"].events.change();
  assert.equal(elements.dither.disabled,true); assert.equal(elements.dither.value,"none");
  elements.settings.events.submit({preventDefault(){}});
  assert.equal(JSON.parse(messages[1].params[0]).dither,"none");
  elements.cancel.events.click(); assert.equal(JSON.parse(messages[2].params[0]).cancelled,true);
});

test("結果画面はパス/エラーのHTMLをエスケープ",()=>{
  assert.ok(messageHtml("結果",'<script>alert("x")</script>').includes('&lt;script&gt;'));
});
test("クリップ一覧の全解除・全選択・個別指定をWebViewに送る",()=>{
  const boxes=[0,1].map(i=>({value:String(i),checked:true,onchange:()=>{}}));
  const elements:any={};
  for(const id of ["all","clear","count","settings","cancel","bit-depth","sample-rate","dither","dither-note","submit","channels"])
    elements[id]={value:"24",addEventListener(event:string,fn:Function){this[event]=fn;}};
  let result:any;
  const document={querySelectorAll:()=>boxes,querySelector:()=>elements.submit,getElementById:(id:string)=>elements[id],addEventListener(){}};
  const window={chrome:{webview:{postMessage:(msg:any)=>{result=JSON.parse(msg.params[0]);}}}};
  vm.runInNewContext(settingsHtml(["A","B"]).match(/<script>([\s\S]*)<\/script>/)![1],{document,window});
  elements.clear.onclick();assert.equal(elements.submit.disabled,true);
  elements.all.onclick();assert.equal(elements.count.textContent,"2 / 2 件");
  boxes[0].checked=false;boxes[0].onchange();
  elements.settings.submit({preventDefault(){}});assert.deepEqual(result.indices,[1]);
});
