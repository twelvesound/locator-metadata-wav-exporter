# Locator Metadata WAV Exporter

Ableton Live Extension that renders an Arrangement selection and writes WAV cue marker metadata from locators.

## Requirements

- Ableton Live Suite with Extensions SDK support.
- Ableton Extensions SDK `1.0.0-beta.0`.
- Node.js compatible with the Ableton Extensions CLI.

## Behavior

- Run from an AudioTrack Arrangement time selection.
- Uses the selected time range as the rendered WAV range.
- Writes every locator inside that range (start inclusive, end exclusive) as a WAV cue marker.
- Offers an export settings dialog for sample rate, bit depth, dither, and mono/stereo.
- Writes each locator name into the WAV `LIST/adtl` labels.
- Writes the marker WAV to this extension's private storage folder.

## Use

1. Select an Arrangement range on an audio track.
2. Place locators inside the selected range.
3. Right-click the selected range on the audio track.
4. Choose `Export WAV With Locators`.
5. Select sample rate, bit depth, dither, and channels, then click **書き出す**.

## Export Settings

- Sample rate: 44.1, 48, 88.2, 96, 176.4, or 192 kHz (default: 48 kHz).
- Bit depth: 16-bit PCM, 24-bit PCM (default), or 32-bit float.
- Dither: off (default) or TPDF, applied immediately before integer quantization. Disabled for 32-bit float.
- Channels: mono or stereo (default). Stereo to mono uses `0.5 * L + 0.5 * R`. Mono to stereo duplicates the signal to both sides. Stereo to stereo preserves L/R.
- Sample rate conversion uses a windowed-sinc low-pass filter to suppress aliasing when downsampling. Locator offsets use the destination sample rate.
- Cancel or Escape closes settings without rendering. The progress dialog also allows cancellation during conversion.

The SDK renders using Live's current format; this extension converts the result afterward. Set Live's **Record File Type** to **WAV**. Source WAVs may be mono/stereo PCM 16/24/32-bit or float 32/64-bit. Integer exports clip values above full scale and report a warning in the extension log; float exports preserve headroom. Conversion uses memory proportional to the audio length and supports RIFF WAV files below 4 GiB.

Locator timing assumes constant song tempo, as in the original version; tempo automation is not handled. Locators exactly at the selection end are excluded because they fall beyond the last audio sample.

The Extension uses `renderPreFxAudio()`, so it renders the selected audio track pre-effects.
The exported file path is printed to the extension log.

## Output Location

The exported WAV is saved in the extension's private storage folder. This is a per-extension folder managed by Ableton Live, not the same folder as your Live Set, Downloads folder, or Desktop.

After exporting, check the extension log for a line like this:

```txt
Exported locator WAV: /path/to/render-locators.wav
```

That log line shows the exact file path to the rendered WAV.

## Setup

Download the Ableton Extensions SDK from Ableton and copy these two archives into `vendor/`:

- `ableton-extensions-sdk-1.0.0-beta.0.tgz`
- `ableton-extensions-cli-1.0.0-beta.0.tgz`

Then install dependencies:

```sh
npm install
```

## Development

```sh
npm test
npm run build
npm run package
```

The package command creates `locator-metadata-wav-exporter.ablx`.

## Notes

This repository does not redistribute the Ableton Extensions SDK archives. Get them from the official Ableton SDK download.
