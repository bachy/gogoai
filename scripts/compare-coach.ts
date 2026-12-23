// Compare les réponses du coach sur les mêmes positions (instance de test déjà lancée, conversation générale).
// usage : GOGOAI_PORT=8797 tsx scripts/compare-coach.ts sortie.md "question" id:coup [id:coup…]
import { appendFileSync } from 'node:fs';
import WebSocket from 'ws';
const [out, question, ...spots] = process.argv.slice(2);
const port = process.env.GOGOAI_PORT;
if (!port || port === '8787') { console.error('GOGOAI_PORT : celui d\'une instance de test (la conversation générale est effacée)'); process.exit(1); }
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });
const send = (m: object) => ws.send(JSON.stringify(m));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let text = '', tools: string[] = [], finish: (() => void) | null = null;
ws.on('message', (d) => {
  const m = JSON.parse(String(d));
  if (m.type === 'chat-delta') text += m.text;
  else if (m.type === 'chat-tool') { tools.push(`${m.name} ${m.summary}`); text += '\n'; }
  else if (m.type === 'chat-end' && m.error) text += `\n⚠ ${m.error}`;
  else if (m.type === 'busy' && !m.busy) finish?.();
});
ws.on('open', async () => {
  send({ type: 'hello' });
  for (const spot of spots) {
    const [id, n] = spot.split(':');
    send({ type: 'general-chat' }); send({ type: 'new-chat' }); send({ type: 'open-game', id });
    await wait(2000);
    send({ type: 'goto', n: +n });
    await wait(500);
    text = ''; tools = [];
    const t0 = Date.now();
    const done = new Promise<void>((r) => { finish = r; });
    send({ type: 'chat', text: question });
    await done;
    finish = null;
    appendFileSync(out, `## ${spot} · ${Math.round((Date.now() - t0) / 1000)} s · ${tools.length} outils\n\n${tools.map((t) => `- ${t}`).join('\n')}\n\n${text.trim()}\n\n`);
    console.log(spot, `${Math.round((Date.now() - t0) / 1000)} s`, tools.length, 'outils');
  }
  process.exit(0);
});
