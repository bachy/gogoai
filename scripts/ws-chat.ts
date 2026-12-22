// Test : envoie un message au coach par WebSocket et affiche le flux (usage : tsx scripts/ws-chat.ts "message" [idPartie] [coup])
import WebSocket from 'ws';
const [text, gameId, n] = process.argv.slice(2);
const ws = new WebSocket(`ws://127.0.0.1:${process.env.GOGOAI_PORT ?? 8787}/ws`, { origin: `http://127.0.0.1:${process.env.GOGOAI_PORT ?? 8787}` });
const send = (m: any) => ws.send(JSON.stringify(m));
let sent = false;
ws.on('open', () => {
  send({ type: 'hello' });
  if (gameId) send({ type: 'open-game', id: gameId });
  setTimeout(() => { if (n) send({ type: 'goto', n: +n }); send({ type: 'chat', text }); sent = true; if (process.env.STOP) setTimeout(() => send({ type: 'stop' }), +process.env.STOP); }, gameId ? 3000 : 300);
});
ws.on('message', (d) => {
  const m = JSON.parse(String(d));
  if (m.type === 'chat-start') process.stdout.write(`\n[${m.who}] `);
  else if (m.type === 'chat-delta') process.stdout.write(m.text);
  else if (m.type === 'chat-tool') console.log(`\n  [outil] ${m.name} ${m.summary}`);
  else if (m.type === 'status' && m.text) console.log(`\n  [status ${m.level}] ${m.text}`);
  else if (m.type === 'chat-end') console.log(`\n[fin ${m.who}] ${m.error ?? ''} coût ${m.cost}`);
  else if (m.type === 'busy' && !m.busy && sent) process.exit(0);   // @all : après le dernier coach
});
setTimeout(() => { console.log('\n[timeout]'); process.exit(1); }, 720000);   // une revue de Vibe prend quelques minutes
