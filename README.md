# Locator Metadata WAV Exporter 0.3.0

Arrangementのオーディオトラック時間選択をpre-FX WAVに書き出し、Locatorの位置と名前をWAVのcue / LIST/adtlメタデータに保存するAbleton Live Extensionです。

## クリップごとに一括書き出し

1. Arrangementでメインのオーディオトラックを時間選択します。複数トラックも対象です。
2. 範囲を右クリックし、Export WAV per Clip を選びます。
3. 範囲と重なるクリップが全選択で表示されます。不要なものを外し、共通の音声設定を決めて「書き出す」を押します。

チェックした各クリップの開始から終了までを、トラックのpre-FX音声として順にレンダーします。拍数はArrangement先頭を0とします。部分選択でも全長が対象です。SessionやTake Lane単体の音声には対応しません。Locatorはクリップ先頭基準で付け、該当しない場合も音声を保存します。

ファイル名は「クリップ名-locators.wav」です。空の名前にはトラック名を使用し、同名の場合は「-2」「-3」などを追加します。中止・エラー時は処理を止め、保存済みのファイルを残します。

## 書き出し設定

- サンプリングレート: Liveのレンダーと同じ（初期値）、44.1 / 48 / 88.2 / 96 / 176.4 / 192 kHz。
- ビット深度: 16-bit PCM / 24-bit PCM（初期値）/ 32-bit float。
- ディザ: なし（初期値）/ TPDF（三角分布）。32-bit floatでは無効です。
- チャンネルはステレオ（初期値）、モノラル、Liveのレンダーと同じ、から選べます。ステレオからモノラルに変換すると左右を平均し、モノラルからステレオに変換すると両側に同じ信号を入れます。3チャンネル以上は「Liveのレンダーと同じ」を選びます。

設定画面は書き出すたびに表示され、初期値に戻ります。Liveの「Record File Type」を「WAV」に設定してください。Liveのレンダー後に指定の形式へ変換します。サンプルレートを変えてもLocatorの時間位置を維持します。

サンプルレート変換には[libsamplerate-js](https://github.com/aolsenjazz/libsamplerate-js)のSINC BEST QUALITYを使用します。実行コードとWASMは配布ファイルに含まれ、書き出し時のダウンロードは不要です。TPDFは整数PCMへの最終量子化時に一度だけ加え、ノイズシェーピングはしません。整数PCMで0 dBFSを超えたサンプルは制限し、完了画面で知らせます。32-bit floatは範囲外の有限サンプル値も保持します。

## 従来の範囲を1ファイルに書き出す方法

1. Extensions対応のLiveで「Settings → Extensions」から配布された `.ablx` をインストールします。既存版を使っている場合は、登録されている本拡張が0.3.0になったことを確認してください。
2. Arrangementの1本のオーディオトラック、またはそのTake Laneで時間範囲を選択します。
3. 固定テンポの選択範囲内に1個以上のLocatorを置きます。
4. 選択範囲を右クリックして `Export WAV With Locators` を選びます。
5. サンプリングレート・ビット深度・ディザを指定し「書き出す」を押します。
6. 完了画面に表示される保存先でWAVを確認します。

Extensionsの導入方法と公式対応条件は[Ableton公式FAQ](https://help.ableton.com/hc/en-us/articles/27303428331420-Ableton-Extensions-FAQ)を参照してください。SDK / CLIは1.0.0-beta.0、manifestと実行APIは1.0.0です。

## 書き出し先

Liveが提供する本拡張専用の `storageDirectory`（未提供なら `tempDirectory`）です。Live Setのフォルダー、デスクトップ、ダウンロードではありません。

このPCの通常のパス例:

```text
%LOCALAPPDATA%\Ableton\Extensions Data\<Liveが割り当てる拡張ID>\<トラック名>-locators.wav
```

正確なパスは書き出し完了画面と拡張ログに表示します。Windowsで使えないファイル名文字を置換します。従来の範囲書き出しでは同じトラック名で再書き出すと同名ファイルを上書きします。保存先を選ぶ機能はありません。

## 制限・互換性

- レンダーは選択したオーディオトラックのpre-FXです。MIDIトラック、マスター、エフェクト後の書き出しではありません。
- Locator位置の計算は実行時の単一テンポを使います。テンポオートメーションを含む範囲には対応しません。
- 選択開始位置のLocatorは含み、選択終了位置ちょうどのLocatorは含みません。
- 入力は非圧縮RIFF/WAVE（PCM8/16/24/32、float32/64、標準拡張形式）、8–192 kHz、1–128チャンネルが対象です。RF64・圧縮WAVには対応しません。
- 音声全体と変換結果をメモリに保持します。長時間・多チャンネル・高サンプルレートではメモリ使用量が増えます。4 GiB以上のWAVは対象外です。
- Liveのレンダー精度・形式自体はSDK APIで指定できません。変換は取得できたレンダーの精度を上限とします。
- 0.3.0は模擬ホストで確認し、Live内の実行は未確認です。

## 開発・検証

Abletonから SDK / CLI 1.0.0-beta.0 を取得し、`vendor/` に `ableton-extensions-sdk-1.0.0-beta.0.tgz` と `ableton-extensions-cli-1.0.0-beta.0.tgz` を置いてください。

```sh
npm ci
npm run build:production
npm test
npm run package
```

配布ファイルは `locator-metadata-wav-exporter-0.3.0.ablx` です。サンプルレート変換ライブラリのMIT/BSDライセンスは `THIRD_PARTY_LICENSES/libsamplerate.txt` にあり、配布ファイルにも含めます。

テストはサンプリングレート/ビット深度の全18組、TPDFの統計、周波数とチャンネル分離、折り返し雑音、長い音声の末尾、cueとラベル、設定受け渡し、キャンセル、バンドル済みWASMの模擬ホスト実行を含みます。Liveの起動、インストール、Abletonユーザーデータ領域への書き込みは行っていません。
