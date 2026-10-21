import {
  AudioTrack,
  DataModelObject,
  TakeLane,
  initialize,
  type ActivationContext,
  type ArrangementSelection,
} from "@ableton-extensions/sdk";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { addLocatorMetadataToWav, readWavInfo } from "./wav-locator-metadata.js";

import exportDialog from "./export-dialog.html";
import { convertWav, parseExportSettings } from "./audio-export.js";

const API_VERSION = "1.0.0";
const COMMAND_ID = "locator-metadata-wav-exporter.render";
const MENU_TITLE = "Export WAV With Locators";

function assertArrangementSelection(value: unknown): ArrangementSelection {
  const selection = value as ArrangementSelection;
  if (
    typeof selection?.time_selection_start !== "number" ||
    typeof selection?.time_selection_end !== "number" ||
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

function getLocatorsInSelection(context: ReturnType<typeof initialize>, selection: ArrangementSelection) {
  const locatorsInSelection = context.application.song.cuePoints
    .filter(
      (cuePoint) =>
        cuePoint.time >= selection.time_selection_start &&
        cuePoint.time < selection.time_selection_end,
    )
    .sort((a, b) => a.time - b.time);

  if (locatorsInSelection.length === 0) {
    throw new Error("Place at least one locator inside the selected render range.");
  }

  return locatorsInSelection;
}

function beatToSample(beat: number, renderStartBeat: number, tempo: number, sampleRate: number) {
  const secondsPerBeat = 60 / tempo;
  return Math.round((beat - renderStartBeat) * secondsPerBeat * sampleRate);
}

export function activate(activation: ActivationContext) {
  const context = initialize(activation, API_VERSION);

  context.commands.registerCommand(COMMAND_ID, async (arg: unknown) => {
    try {
      const selection = assertArrangementSelection(arg);
      const track = getSelectedAudioTrack(context, selection);
      const locators = getLocatorsInSelection(context, selection);

      const result = await context.ui.showModalDialog(
        `data:text/html,${encodeURIComponent(exportDialog)}`, 500, 480,
      );
      if (!result) return;
      const settings = parseExportSettings(JSON.parse(result));
      if (!settings) return;
      // Capture values before asynchronous rendering so later edits cannot move markers.
      const tempo = context.application.song.tempo;
      const locatorSnapshot = locators.map(locator => ({ time: locator.time, name: locator.name }));
      const trackName = track.name || "render";

      const outputPath = await context.ui.withinProgressDialog(
        "Rendering WAV with locators...",
        { progress: 0 },
        async (update, signal) => {
          await update("Rendering audio...", 20);
          const renderedPath = await context.resources.renderPreFxAudio(
            track,
            selection.time_selection_start,
            selection.time_selection_end,
          );
          signal.throwIfAborted();

          await update("Converting audio format...", 35);
          const wavBuffer = await fs.readFile(renderedPath);
          const converted = await convertWav(wavBuffer, settings, signal,
            async fraction => { await update("Converting audio format...", 35 + fraction * 50); });
          if (converted.clippedSamples > 0) {
            console.warn(`${converted.clippedSamples} sample(s) clipped during integer PCM export.`);
          }
          await update("Writing locator metadata...", 90);
          const wavInfo = readWavInfo(converted.buffer);
          const locatorMetadata = locatorSnapshot.map((locator, index) => ({
            id: index + 1,
            sampleOffset: Math.min(wavInfo.dataFrames - 1, beatToSample(
              locator.time,
              selection.time_selection_start,
              tempo,
              wavInfo.sampleRate,
            )),
            name: locator.name || `Locator ${index + 1}`,
          }));
          const locatorWav = addLocatorMetadataToWav(converted.buffer, locatorMetadata);
          const outputName = `${trackName}-locators.wav`.replace(/[/:]/g, "-");
          const outputDirectory =
            context.environment.storageDirectory ?? context.environment.tempDirectory!;
          const outputPath = path.join(outputDirectory, outputName);
          signal.throwIfAborted();
          await fs.writeFile(outputPath, locatorWav);
          await update("Done", 100);
          return outputPath;
        },
      );

      console.log(`Exported locator WAV: ${outputPath}`);
    } catch (error) {
      console.error(error);
    }
  });

  context.ui.registerContextMenuAction(
    "AudioTrack.ArrangementSelection",
    MENU_TITLE,
    COMMAND_ID,
  );
}
