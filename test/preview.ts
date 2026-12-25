import http from "node:http";
import { SETTINGS_HTML } from "../src/export-dialog.js";

const mock = `<script>window.chrome = {webview:{postMessage:function(message){var result=document.createElement("pre");result.id="test-result";result.textContent=message.params[0];document.body.appendChild(result);}}};</script>`;
http.createServer((_req,res)=>{
  res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
  res.end(SETTINGS_HTML.replace("<script>",mock+"<script>"));
}).listen(43087,"127.0.0.1",()=>console.log("設定画面プレビュー: http://127.0.0.1:43087"));
