import { SAMPLE_RATES } from "./export-settings.js";

const style = `
* { box-sizing: border-box; } body { margin:0; padding:24px; background:#25272b; color:#eee; font:14px/1.6 "Segoe UI",sans-serif; }
h1 { margin:0 0 6px; font-size:21px; } p { margin:8px 0 18px; color:#c4c8cf; }
label { display:block; margin-top:16px; margin-bottom:5px; } select { width:100%; padding:9px; background:#373a40; color:#fff; border:1px solid #646970; border-radius:5px; font:inherit; }
select:disabled { opacity:.5; } .note { font-size:12px; color:#aeb5bf; } .buttons { display:flex; gap:12px; justify-content:flex-end; margin-top:22px; }
button { padding:9px 18px; border:1px solid #777; border-radius:5px; background:#373a40; color:#fff; font:inherit; cursor:pointer; }
button.primary { background:#ffcc40; color:#171717; border-color:#ffcc40; font-weight:600; } :focus-visible { outline:2px solid #ffcc40; outline-offset:3px; }
pre { white-space:pre-wrap; overflow-wrap:anywhere; background:#191b1e; padding:14px; user-select:text; } #bridge-error { color:#ffc2b8; }
`;

// SDK 1.0.0のWebViewブリッジ。値は常にJSON文字列としてホストへ返す。
const bridge = `function finish(value) {
  var message = { method: "close_and_send", params: [JSON.stringify(value)] };
  if (window.chrome && window.chrome.webview) window.chrome.webview.postMessage(message);
  else if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.live) window.webkit.messageHandlers.live.postMessage(message);
  else document.getElementById("bridge-error").textContent = "Liveとの接続がありません。この画面はLiveから開いてください。";
}`;

export function settingsHtml(clips?: string[]) {
  const list = clips ? `<div>対象クリップ <span id="count"></span>　<button type="button" id="all">全選択</button> <button type="button" id="clear">解除</button></div>
<div style="max-height:142px;overflow:auto;background:#191b1e;padding:6px">${clips.map((name,i)=>`<label style="margin:3px;overflow-wrap:anywhere"><input type="checkbox" checked value="${i}"> ${escapeHtml(name)}</label>`).join("")}</div>` : "";
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>WAV書き出し設定</title><style>${style}</style></head><body>
<h1>WAV書き出し設定</h1><p>Locator Metadata WAV Exporter · 0.3.0</p>
<form id="settings">${list}
<label for="sample-rate">サンプリングレート</label><select id="sample-rate"><option value="source">Liveのレンダーと同じ</option>${SAMPLE_RATES.map((r) => `<option value="${r}">${r / 1000} kHz</option>`).join("")}</select>
<label for="bit-depth">ビット深度</label><select id="bit-depth"><option value="16">16-bit PCM</option><option value="24" selected>24-bit PCM</option><option value="32f">32-bit float</option></select>
<label for="dither">ディザ</label><select id="dither"><option value="none">なし</option><option value="tpdf">あり — TPDF（三角分布）</option></select>
<label for="channels">チャンネル</label><select id="channels"><option value="source">Liveのレンダーと同じ</option><option value="1">モノラル</option><option value="2" selected>ステレオ</option></select>
<p class="note" id="dither-note">整数PCMへの量子化時に適用します。ノイズシェーピングは行いません。</p>
<p class="note">pre-FX音声を書き出します。テンポオートメーションを含まない範囲で使用してください。${clips ? "選択範囲に重なるクリップを全長で書き出します。既存ファイルは残し、同名には連番を付けます。" : "同名ファイルは上書きします。"}</p>
<p id="bridge-error" role="alert"></p>
<div class="buttons"><button type="button" id="cancel">キャンセル</button><button type="submit" class="primary">書き出す</button></div></form>
<script>${bridge}
var boxes = ${clips ? 'Array.from(document.querySelectorAll("input[type=checkbox]"))' : 'null'};
function selected() { return boxes.filter(b=>b.checked).map(b=>Number(b.value)); }
if(boxes){
  function refresh(){
    var n=selected().length;
    document.getElementById("count").textContent=n+" / "+boxes.length+" 件";
    document.querySelector("button.primary").disabled=!n;
  }
  boxes.forEach(b=>b.onchange=refresh);
  for(let id of ["all","clear"]) document.getElementById(id).onclick=()=>{boxes.forEach(b=>b.checked=id==="all"); refresh();};
  refresh();
}
var depth = document.getElementById("bit-depth"), dither = document.getElementById("dither");
function updateDither() { var floating = depth.value === "32f"; dither.disabled = floating; if (floating) dither.value = "none"; document.getElementById("dither-note").textContent = floating ? "32-bit floatではディザは不要なため適用しません。" : "整数PCMへの量子化時に適用します。ノイズシェーピングは行いません。"; }
depth.addEventListener("change", updateDither); updateDither();
document.getElementById("cancel").addEventListener("click", function() { finish({cancelled:true}); });
document.addEventListener("keydown", function(e) { if(e.key === "Escape") finish({cancelled:true}); });
document.getElementById("settings").addEventListener("submit", function(e) {
  e.preventDefault();
  var rate = document.getElementById("sample-rate").value;
  var channels = document.getElementById("channels").value;
  finish({...(boxes ? {indices:selected()} : {}), sampleRate: rate === "source" ? "source" : Number(rate),
    channels: channels === "source" ? "source" : Number(channels),
    bitDepth: depth.value === "32f" ? "32f" : Number(depth.value), dither: depth.value === "32f" ? "none" : dither.value});
});
</script></body></html>`;
}
export const SETTINGS_HTML = settingsHtml();

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]!);
}

export function messageHtml(title: string, message: string) {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${style}</style></head><body><h1>${escapeHtml(title)}</h1><pre>${escapeHtml(message)}</pre><p id="bridge-error" role="alert"></p><div class="buttons"><button id="close" class="primary">閉じる</button></div><script>${bridge}document.getElementById("close").onclick=function(){finish(null);};</script></body></html>`;
}

export function htmlUrl(html: string) { return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`; }
