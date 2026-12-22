// Capture de l'interface après un script JS (usage : tsx scripts/shot.ts sortie.png "js à évaluer" [attente ms])
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import WebSocket from 'ws';
const [out, js = '', wait = '2500'] = process.argv.slice(2);
const port = process.env.CDP_PORT ?? '9333';   // un port par capture pour en lancer plusieurs à la fois
const chrome = spawn('chromium', ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/gc-cdp-${port}`, `--window-size=${process.env.SIZE ?? '1600,950'}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
await sleep(1500);
const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const ws = new WebSocket(tabs.find((t: any) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.on('open', r));
let id = 0;
const call = (method: string, params: any = {}) => new Promise<any>((res) => {
  const i = ++id;
  const h = (d: any) => { const m = JSON.parse(String(d)); if (m.id === i) { ws.off('message', h); res(m.result); } };
  ws.on('message', h);
  ws.send(JSON.stringify({ id: i, method, params }));
});
await call('Page.navigate', { url: `http://127.0.0.1:${process.env.GOGOAI_PORT ?? 8787}/` });
await sleep(2500);
if (js) { const r = await call('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true }); if (r?.exceptionDetails) console.log(r.exceptionDetails.text); else if (r?.result?.value !== undefined) console.log(r.result.value); }
await sleep(+wait);
const shot = await call('Page.captureScreenshot', { format: 'png' });
writeFileSync(out, Buffer.from(shot.data, 'base64'));
chrome.kill(); process.exit(0);
