import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fixture, chunks } from "./fixtures.js";

const require = createRequire(import.meta.url);
const code = fs.readFileSync(new URL("../dist/extension.js",import.meta.url),"utf8");

function mockHost({cancel=false,invalid=false,abort=false,indices=[0,1],stopSecond=false,channels=2}={}) {
  const logs: string[] = [], writes: {path:string; data:Buffer}[] = [], dialogs:string[]=[];
  let renderCount=0, command:Function, batch:Function, cancelProgress:Function;
  const m={exports:{} as any};
  const fakeRequire=(name:string)=> name === "node:fs/promises" ? {
    readFile: async()=>fixture(48000,48000),
    writeFile: async(p:string,data:Buffer,options:any)=>{if(options?.flag==="wx" && writes.some(w=>w.path===p))throw Object.assign(new Error(),{code:"EEXIST"});writes.push({path:p,data});},
  }:require(name);
  new Function("module","exports","require","__dirname","console",code)(m,m.exports,fakeRequire,path.resolve("dist"),{log:(x:string)=>logs.push(x),error:(x:unknown)=>logs.push(String(x))});
  const handle=(id:number)=>({id:BigInt(id)});
  const classes:Record<string,string>={"1":"Application","2":"Song","3":"AudioTrack","4":"CuePoint","5":"CuePoint","6":"CuePoint","7":"AudioClip","8":"AudioClip","9":"AudioClip","10":"AudioTrack"};
  const api={
    commands:{registerCommand:(id:string,fn:Function)=>{if(id.endsWith(".clips")){batch=fn;return;}assert.equal(id,"locator-metadata-wav-exporter.render");command=fn;}},
    dataModel:{
      getRoot:()=>handle(1),rootGetSong:()=>handle(2),getObjectIsOfClass:(h:any,cls:string)=>classes[h.id.toString()]===cls,
      trackGetArrangementClips:(h:any)=>h.id===3n?[handle(7),handle(9)]:[handle(8)],
      clipGetStartTime:(h:any)=>h.id===7n?1:h.id===8n?4:5,
      clipGetEndTime:(h:any)=>h.id===7n?3:h.id===8n?6:7,clipGetName:()=>"A<B",
      songGetTempo:()=>120,trackGetName:()=>"Test?Track",songGetCuePoints:()=>[handle(4),handle(5),handle(6)],
      cuePointGetTime:(h:any)=>h.id===4n?1:h.id===5n?2:3,cuePointGetName:()=>"テストLocator",withinTransaction:(fn:Function)=>fn(),
    },
    environment:{storageDirectory:path.resolve("test-output-in-memory"),tempDirectory:path.resolve("test-temp-in-memory")},
    resources:{renderPreFxAudio:(_h:any,args:any,done:Function)=>{assert.deepEqual(args,_h.id===10n?{startTime:4,endTime:6}:{startTime:1,endTime:3});renderCount++;if(abort || stopSecond && renderCount===2)cancelProgress();done("mock-render.wav");}},
    ui:{
      registerContextMenuAction:(scope:string,title:string,id:string,done:Function)=>{assert.equal(scope,"AudioTrack.ArrangementSelection");assert.equal(title,id.endsWith(".clips")?"Export WAV per Clip":"Export WAV With Locators");done((finish:Function)=>finish());},
      showModalDialog:(url:string,_w:number,_h:number,done:Function)=>{dialogs.push(decodeURIComponent(url.split(",").slice(1).join(",")));done(dialogs.length>1?"null":cancel?'{"cancelled":true}':JSON.stringify({indices,sampleRate:invalid?123:96000,bitDepth:24,dither:"tpdf",channels}));},
      showProgressDialog:(_options:any,ready:Function,onCancel:Function)=>{cancelProgress=onCancel;ready({update:(_args:any,done:Function)=>done(),close:(done:Function)=>done()});},
    },
  };
  m.exports.activate({hostApiVersion:"1.0.0",initializeExtensionHost:({apiVersion}:any)=>{assert.equal(apiVersion,"1.0.0");return api;}});
  return {clips:()=>batch!({time_selection_start:2,time_selection_end:5,selected_lanes:[handle(3),handle(10),handle(3)]}),run:()=>command!({time_selection_start:1,time_selection_end:3,selected_lanes:[handle(3)]}),writes,dialogs,logs,get renderCount(){return renderCount;}};
}

test("配布bundle: 設定→render→96 kHz/24bit/TPDF→cue→保存→完了画面",async()=>{
  const host=mockHost();await host.run();
  assert.equal(host.renderCount,1,host.logs.join("\n"));assert.equal(host.writes.length,1,host.logs.join("\n"));
  const c=chunks(host.writes[0].data);assert.equal(c["fmt "].readUInt32LE(4),96000);assert.equal(c["fmt "].readUInt16LE(14),24);
  assert.equal(c.data.length,96000*2*3);assert.equal(c["cue "].readUInt32LE(0),2); // 選択終端のLocatorは除外。
  assert.equal(c["cue "].readUInt32LE(48),48000);assert.ok(host.writes[0].path.endsWith("Test-Track-locators.wav"));
  assert.ok(host.dialogs[1].includes("96 kHz / 24-bit PCM"));assert.ok(host.dialogs[1].includes("TPDF"));
});
test("配布bundle: 設定キャンセルでレンダーも保存もしない",async()=>{const host=mockHost({cancel:true});await host.run();assert.equal(host.renderCount,0);assert.equal(host.writes.length,0);});
test("配布bundle: 不正設定は保存前にエラー表示",async()=>{const host=mockHost({invalid:true});await host.run();assert.equal(host.renderCount,0);assert.equal(host.writes.length,0);assert.ok(host.dialogs[1].includes("書き出し設定が不正"));});
test("配布bundle: 進捗キャンセルでは保存しない",async()=>{const host=mockHost({abort:true});await host.run();assert.equal(host.writes.length,0);assert.equal(host.dialogs.length,1);});
test("複数トラック・部分選択の全長・同名連番・Locatorなし",async()=>{
  const h=mockHost();await h.clips();
  assert.equal(h.writes.length,2,h.logs.join("\n"));
  assert.deepEqual(h.writes.map(w=>path.basename(w.path)),["A-B-locators.wav","A-B-locators-2.wav"]);
  assert.equal(chunks(h.writes[0].data)["cue "].readUInt32LE(48),48000);
  assert.equal(chunks(h.writes[1].data)["cue "],undefined);
  assert.equal(h.dialogs.length,2);
  assert.equal(h.dialogs[0].match(/type="checkbox" checked/g)?.length,2);
  assert.ok(h.dialogs[0].includes("A&lt;B"));
});
test("チェックしたクリップのみ保存",async()=>{
  const h=mockHost({indices:[1],channels:1});await h.clips();
  assert.equal(h.writes.length,1,h.logs.join("\n"));
  assert.equal(chunks(h.writes[0].data)["cue "],undefined);
  assert.equal(chunks(h.writes[0].data)["fmt "].readUInt16LE(2),1);
});
test("2件目の中止時に保存済みを表示",async()=>{
  const h=mockHost({stopSecond:true});await h.clips();
  assert.equal(h.writes.length,1);assert.match(h.dialogs[1],/保存済み 1件/);
});
test("範囲外・重複・空の選択を拒否",async()=>{
  for(const indices of [[2],[1,1],[]]){const h=mockHost({indices});await h.clips();assert.equal(h.renderCount,0);assert.match(h.dialogs[1],/選択が不正/);}
});
