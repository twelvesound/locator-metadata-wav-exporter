import {
  AudioTrack,
  AudioClip,
  DataModelObject,
  TakeLane,
  initialize,
  type ActivationContext,
  type ArrangementSelection,
} from "@ableton-extensions/sdk";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { addLocatorMetadataToWav } from "./wav-locator-metadata.js";
import { convertWav } from "./wav-conversion.js";
import { parseSettingsResult, safeOutputName, locatorSampleOffset } from "./export-settings.js";
import { settingsHtml, htmlUrl, messageHtml } from "./export-dialog.js";

const API_VERSION = "1.0.0";
const COMMAND_ID = "locator-metadata-wav-exporter.render";
const MENU_TITLE = "Export WAV With Locators";

function assertArrangementSelection(value: unknown): ArrangementSelection {
  const selection = value as ArrangementSelection;
  if (
    !Number.isFinite(selection?.time_selection_start) ||
    !Number.isFinite(selection?.time_selection_end) ||
    !Array.isArray(selection?.selected_lanes)
  ) {
    throw new Error("This command must be run from an Arrangement time selection.");
  }

  if (selection.time_selection_end <= selection.time_selection_start) {
    throw new Error("Select a non-empty Arrangement time range before running this command.");
  }

  return selection;
}

function getSelectedAudioTrack(context: ReturnType<typeof initialize>, selection: ArrangementSelection) {
  const objects = selection.selected_lanes.map((handle) =>
    context.getObjectFromHandle(handle, DataModelObject),
  );
  const audioTrack = objects.find((object): object is AudioTrack<"1.0.0"> => object instanceof AudioTrack);

  if (audioTrack) {
    return audioTrack;
  }

  const audioTakeLane = objects.find(
    (object): object is TakeLane<"1.0.0"> =>
      object instanceof TakeLane && object.parent instanceof AudioTrack,
  );

  if (audioTakeLane?.parent instanceof AudioTrack) {
    return audioTakeLane.parent;
  }

  throw new Error("Select an audio track or audio take lane.");
}

type Job = { track: AudioTrack<"1.0.0">; start: number; end: number; name: string; label: string };

function clipJobs(context: ReturnType<typeof initialize>, selection: ArrangementSelection) {
  const jobs: Job[] = [];
  const seen = new Set<bigint>();
  for (const handle of selection.selected_lanes) {
    if (seen.has(handle.id)) continue;
    seen.add(handle.id);
    const track = context.getObjectFromHandle(handle, DataModelObject);
    // SDKのレンダー対象はメイントラックのみ。Take Laneを親トラック音声で代用しない。
    if (!(track instanceof AudioTrack)) continue;
    const clips = track.arrangementClips.filter(c => c instanceof AudioClip && c.startTime < selection.time_selection_end &&
      c.endTime > selection.time_selection_start && c.endTime > c.startTime).sort((a,b)=>a.startTime-b.startTime);
    for (const clip of clips) {
      const name = clip.name.trim() || track.name;
      const start = clip.startTime, end = clip.endTime;
      jobs.push({track,start,end,name,label:`${track.name} / ${name} （${+start.toFixed(3)}–${+end.toFixed(3)} 拍）`});
    }
  }
  if (!jobs.length) throw new Error("メインのオーディオトラックでクリップを含む時間範囲を選択してください。");
  return jobs;
}

async function saveClip(directory: string, name: string, data: Uint8Array) {
  const stem = safeOutputName(name).slice(0, -4);
  for (let n=1; ; n++) {
    const file = path.join(directory, stem + (n===1 ? "" : "-"+n) + ".wav");
    try {
      await fs.writeFile(file, data, {flag:"wx"});
      return file;
    } catch (err) {
      if ((err as {code?:string}).code !== "EEXIST") throw err;
    }
  }
}

export function activate(activation: ActivationContext) {
  const context = initialize(activation, API_VERSION);
  let busy = false;
  async function run(arg: unknown, batch: boolean) {
    if (busy) return;
    busy = true;
    const saved: string[] = [];
    let current = "";
    try {
      const selection = assertArrangementSelection(arg);
      const start = selection.time_selection_start, end = selection.time_selection_end;
      const candidates = batch ? clipJobs(context, selection) : [];
      if (!batch) {
        const track = getSelectedAudioTrack(context, selection);
        candidates.push({track,start,end,name:track.name,label:track.name});
      }
      const tempo = context.application.song.tempo;
      const cues = context.application.song.cuePoints.map(c=>({time:c.time,name:c.name})).sort((a,b)=>a.time-b.time);
      const inJob = (job:Job) => cues.filter(c=>c.time>=job.start && c.time<job.end);
      if (!batch && !inJob(candidates[0]).length) throw new Error("選択範囲内にLocatorを置いてください。");
      const page = settingsHtml(batch ? candidates.map(j=>j.label) : undefined);
      const result = await context.ui.showModalDialog(htmlUrl(page), 540, batch ? 780 : 680);
      const settings = parseSettingsResult(result);
      if (!settings) return;
      const indices: number[] = batch ? JSON.parse(result).indices : [0];
      if (!Array.isArray(indices) || !indices.length || new Set(indices).size !== indices.length ||
          indices.some(i=>!Number.isInteger(i) || !candidates[i])) throw new Error("クリップの選択が不正です。");
      const jobs = indices.map(i=>candidates[i]);
      const directory = context.environment.storageDirectory ?? context.environment.tempDirectory;
      if (!directory) throw new Error("Liveから書き出し先が提供されていません。");
      const summaries: string[] = [];
      await context.ui.withinProgressDialog("Locator付きWAVを書き出しています…", {progress:0}, async (update,signal)=>{
        for (const [i,job] of jobs.entries()) {
          current = job.label;
          const progress = async (fraction:number) => {
            await update(`${i+1}/${jobs.length}　${job.name}`, 100*(i+fraction)/jobs.length);
            signal.throwIfAborted();
          };
          await progress(0);
          const rendered = await context.resources.renderPreFxAudio(job.track,job.start,job.end);
          await progress(.3);
          const converted = await convertWav(await fs.readFile(rendered), settings, {
            signal, onProgress: p=>progress(.3+.5*p),
          });
          await progress(.9);
          const metadata = inJob(job).map((cue,index)=>({
            id:index+1, name:cue.name || "Locator "+(index+1),
            sampleOffset:locatorSampleOffset(cue.time,job.start,tempo,converted.sampleRate,converted.frames),
          }));
          const wav = metadata.length ? addLocatorMetadataToWav(Buffer.from(converted.wav),metadata) : Buffer.from(converted.wav);
          const output = batch ? await saveClip(directory,job.name,wav) : path.join(directory,safeOutputName(job.name));
          if (!batch) await fs.writeFile(output,wav);
          saved.push(output);
          console.log("Exported locator WAV: "+output);
          const depth = settings.bitDepth==="32f" ? "32-bit float" : settings.bitDepth+"-bit PCM";
          let summary = `${output}\n${converted.sampleRate/1000} kHz / ${depth} / ${converted.channels} ch / Locator ${metadata.length}個`;
          if (converted.clippedSamples) summary += `\n注意: 0 dBFSを超えた${converted.clippedSamples}サンプルを制限しました。`;
          summaries.push(summary);
          console.log(summary);
          await progress(1);
        }
      });
      const details = `${saved.length}件　ディザ ${settings.dither==="tpdf"?"TPDF":"なし"}\n\n保存先\n${summaries.join("\n\n")}`;
      await context.ui.showModalDialog(htmlUrl(messageHtml("WAVを書き出しました",details)),620,460);
    } catch (error) {
      const aborted = error instanceof Error && error.name==="AbortError";
      if (aborted && !saved.length) return;
      if (!aborted) console.error(error);
      let details = aborted ? "" : current+"\n"+(error instanceof Error ? error.message : String(error));
      if (saved.length) details += "\n保存済み "+saved.length+"件\n"+saved.join("\n");
      await context.ui.showModalDialog(htmlUrl(messageHtml(aborted?"書き出しを中止しました":"WAV書き出しエラー",details)),580,380).catch(console.error);
    } finally { busy = false; }
  }
  for (const batch of [false,true]) {
    const id = batch ? COMMAND_ID+".clips" : COMMAND_ID;
    context.commands.registerCommand(id,(arg:unknown)=>run(arg,batch));
    context.ui.registerContextMenuAction("AudioTrack.ArrangementSelection",batch?"Export WAV per Clip":MENU_TITLE,id);
  }
}
