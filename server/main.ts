// Serveur gogoai : HTTP (front + /mcp) et WebSocket (vue + chat), sur 127.0.0.1 uniquement.
import { createServer, type IncomingMessage } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { loadConfig, ROOT } from './config.js';
import { KataGo } from './katago.js';
import { AnalysisStore } from './analysis.js';
import { Ogs } from './ogs.js';
import { Overlay } from './overlay.js';
import { Session } from './session.js';
import { Coach } from './tools.js';
import { makeMcpHandler } from './mcp.js';
import { ClaudeBridge } from './claude.js';
import type { ChatItem, ClientMsg, ServerMsg } from '../shared/protocol.js';

const cfg = loadConfig();
const DATA = process.env.GOGOAI_DATA ? resolve(process.env.GOGOAI_DATA) : join(ROOT, 'data'); // GOGOAI_DATA : instance séparée (démo, tests)
for (const d of ['', 'chats', 'claude-cwd', 'arbres', 'analysis', 'katago-logs']) mkdirSync(join(DATA, d), { recursive: true });

const kata = new KataGo(cfg.katago.bin, cfg.katago.model, cfg.katago.config, ROOT);
kata.ready.then(() => log('KataGo prêt')).catch((e) => { log(String(e)); status(`KataGo : ${e.message}`, 'error'); });
const store = new AnalysisStore(join(DATA, 'analysis'), kata, cfg.katago.model);
const ogs = new Ogs(DATA, cfg.ogsId, cfg.ogsUser);
const session = new Session(join(DATA, 'arbres'));
new Overlay(session, kata, cfg.katago.boardVisits);
const coach = new Coach(cfg, session, kata, store, ogs);

// ---------- MCP ----------
const TOKEN = randomBytes(16).toString('hex');
const mcpFile = join(DATA, 'mcp.json');
writeFileSync(mcpFile, JSON.stringify({
  mcpServers: { goban: { type: 'http', url: `http://127.0.0.1:${cfg.port}/mcp`, headers: { Authorization: `Bearer ${TOKEN}` } } },
}, null, 2));
const mcp = makeMcpHandler(() => coach.tools(), (name, args, result, ms) => log(`outil ${name} ${JSON.stringify(args)} → ${result.split('\n')[0].slice(0, 100)} (${ms} ms)`));

// ---------- chat ----------
const sessionsFile = join(DATA, 'sessions.json');
const sessions: Record<string, string> = existsSync(sessionsFile) ? JSON.parse(readFileSync(sessionsFile, 'utf8')) : {};
let chatKey = 'general';
let history: ChatItem[] = loadHistory(chatKey);
let bridge: ClaudeBridge | null = null;

function loadHistory(key: string): ChatItem[] {
  const f = join(DATA, 'chats', `${key}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : [];
}
function saveHistory() { writeFileSync(join(DATA, 'chats', `${chatKey}.json`), JSON.stringify(history)); }

function switchChat(key: string) {
  if (key === chatKey && bridge) return;
  bridge?.close();
  bridge = null;
  chatKey = key;
  history = loadHistory(key);
  broadcast({ type: 'chat-history', items: history });
  broadcast({ type: 'busy', busy: false });
}

function getBridge(): ClaudeBridge {
  if (bridge) return bridge;
  const b = new ClaudeBridge({
    bin: cfg.claude.bin, model: cfg.claude.model, cwd: join(DATA, 'claude-cwd'),
    mcpConfigFile: mcpFile, systemPromptFile: join(ROOT, 'coach.md'), resume: sessions[chatKey],
  });
  let current: ChatItem | null = null;
  b.on('session', (id: string) => { sessions[chatKey] = id; writeFileSync(sessionsFile, JSON.stringify(sessions, null, 2)); });
  b.on('delta', (t: string) => {
    if (!current) { current = { role: 'assistant', text: '' }; history.push(current); broadcast({ type: 'chat-start', role: 'assistant' }); }
    current.text += t;
    broadcast({ type: 'chat-delta', text: t });
  });
  b.on('tool', (name: string, summary: string) => {
    current = null;
    history.push({ role: 'tool', text: `${name} ${summary}` });
    broadcast({ type: 'chat-tool', name, summary });
  });
  b.on('end', (r: { error?: string; cost?: number }) => {
    current = null;
    // la réponse garde la position que le coach montrait, pour y revenir plus tard
    const ref = session.coachRef;
    const last = history.at(-1);
    if (ref && last?.role === 'assistant') last.ref = ref;
    if (r.error) history.push({ role: 'tool', text: `⚠ ${r.error}` });
    saveHistory();
    broadcast({ type: 'chat-end', error: r.error, cost: r.cost, ref });
    broadcast({ type: 'busy', busy: false });
    if (reviewWaiting) autoReview();
  });
  b.on('status', (t: string, level: 'warn' | 'info') => status(t, level));
  bridge = b;
  return b;
}

// ---------- revue automatique à la fin de l'analyse ----------
let talkedAbout: unknown = null;       // partie sur laquelle l'utilisateur a déjà écrit depuis son ouverture
let reviewWaiting: unknown = null;     // partie à commenter dès que le coach aura fini de répondre

/** Lance la revue, sauf si la conversation de cette partie a déjà commencé. */
function autoReview() {
  const g = session.game;
  const waited = reviewWaiting;
  reviewWaiting = null;
  if (!g || !g.userColor || talkedAbout === g || (waited && waited !== g)) return;
  if (chatKey === g.id && history.length) return;
  if (bridge?.busy) { reviewWaiting = g; return; }
  const note = { name: 'analyse terminée', summary: '· le coach commence la revue' };
  history.push({ role: 'tool', text: `${note.name} ${note.summary}` });
  broadcast({ type: 'chat-tool', ...note });
  ask("(message automatique) L'analyse KataGo de la partie est terminée. Commence la revue : montre le moment le plus important.");
}
// cached : analyse déjà faite à l'ouverture ; si c'est le coach qui ouvre la partie, il répond déjà à une demande.
// Le délai laisse l'ouverture basculer sur la conversation de la partie.
session.on('analysed', (cached: boolean) => setTimeout(() => {
  if (!cached || chatKey === session.game?.id) autoReview();
}, 300));

function onChat(text: string) {
  talkedAbout = session.game;
  const ref = session.game ? session.ref : undefined;
  history.push({ role: 'user', text, ref });
  broadcast({ type: 'chat-user', text, ref });
  ask(text);
}

function ask(text: string) {
  const ctx = session.game ? `[goban: partie ${session.game.id} · ${session.takeUserContext().replace(/^\[goban: /, '')}` : '';
  const full = ctx ? `${ctx}\n${text}` : text;
  session.coachRef = undefined;
  broadcast({ type: 'busy', busy: true });
  try { getBridge().send(full); } catch (e: any) { status(e.message, 'error'); broadcast({ type: 'busy', busy: false }); }
}

// ---------- WebSocket ----------
const clients = new Set<WebSocket>();
function broadcast(m: ServerMsg) { const s = JSON.stringify(m); for (const c of clients) if (c.readyState === 1) c.send(s); }
function status(text: string, level: 'info' | 'warn' | 'error' = 'info') { broadcast({ type: 'status', text, level }); }
session.on('view', () => broadcast({ type: 'view', view: session.view() }));
session.on('status', (t: string) => status(t, 'warn'));

async function onClient(ws: WebSocket, m: ClientMsg) {
  const send = (x: ServerMsg) => ws.send(JSON.stringify(x));
  try {
    switch (m.type) {
      case 'hello':
        send({ type: 'view', view: session.view() });
        send({ type: 'chat-history', items: history });
        send({ type: 'busy', busy: !!bridge?.busy });
        break;
      case 'list-games': {
        const games = await coach.listGames(30);
        send({ type: 'games', games });
        break;
      }
      case 'open-game':
        status(`ouverture de la partie ${m.id}…`);
        await coach.openGame(m.id);
        switchChat(m.id);
        status('');
        break;
      case 'goto': session.goTo(m.n); break;
      case 'click': session.userClick(m.v); break;
      case 'overlay':
        session.display = { ai: m.ai ?? session.display.ai, territory: m.territory ?? session.display.territory };
        session.changed();
        break;
      case 'essai': session.essai = m.on; session.changed(); break;
      case 'show': session.show(m.ref); break;
      case 'nav': session.nav(m.dir); break;
      case 'rename-rev': session.renameRev(m.id, m.title, 'user'); break;
      case 'delete-rev': session.deleteRev(m.id); break;
      case 'undo': session.undo(); break;
      case 'back-to-game': session.backToGame(); break;
      case 'clear-marks': session.clearMarks(); break;
      case 'chat': if (m.text?.trim()) onChat(m.text.trim()); break;
      case 'stop': bridge?.stop(); break;
      case 'new-chat':
        bridge?.close(); bridge = null;
        delete sessions[chatKey]; writeFileSync(sessionsFile, JSON.stringify(sessions, null, 2));
        history = []; saveHistory();
        broadcast({ type: 'chat-history', items: [] });
        break;
    }
  } catch (e: any) {
    send({ type: 'status', text: e.message ?? String(e), level: 'error' });
  }
}

// ---------- HTTP ----------
const DIST = process.env.GOGOAI_DIST ? resolve(process.env.GOGOAI_DIST) : join(ROOT, 'dist');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((ok, ko) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => { try { ok(s ? JSON.parse(s) : undefined); } catch (e) { ko(e); } });
    req.on('error', ko);
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/mcp') {
    if (req.headers.authorization !== `Bearer ${TOKEN}` || req.headers.origin) { res.writeHead(403).end(); return; }
    try {
      const body = req.method === 'POST' ? await readBody(req) : undefined;
      await mcp(req, res, body);
    } catch (e: any) {
      log('mcp: ' + e.message);
      if (!res.headersSent) res.writeHead(500).end();
    }
    return;
  }
  if (req.method !== 'GET') { res.writeHead(405).end(); return; }
  let p = resolve(DIST, '.' + decodeURIComponent(url.pathname));
  if (!p.startsWith(DIST)) { res.writeHead(403).end(); return; }
  if (!existsSync(p) || statSync(p).isDirectory()) p = join(DIST, 'index.html');
  if (!existsSync(p)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('front non construit : npm run build (ou npm run dev)'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(p)] ?? 'application/octet-stream' });
  res.end(readFileSync(p));
});

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, sock, head) => {
  const origin = req.headers.origin ?? '';
  const okOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws' || !okOrigin) { sock.destroy(); return; }
  wss.handleUpgrade(req, sock, head, (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', (data) => { try { onClient(ws, JSON.parse(String(data))); } catch { /* ignoré */ } });
  });
});

// mémorise la dernière partie, le coup affiché et les options du goban, pour les retrouver au prochain lancement
const lastFile = join(DATA, 'last.json');
let lastSaved = '';
session.on('view', () => {
  if (!session.game) return;
  const cur = JSON.stringify({ id: session.game.id, n: session.n, ref: session.ref, display: session.display });
  if (cur !== lastSaved) { lastSaved = cur; writeFileSync(lastFile, cur); }
});
if (existsSync(lastFile)) {
  const last = JSON.parse(readFileSync(lastFile, 'utf8'));
  Object.assign(session.display, last.display);
  coach.openGame(last.id).then(() => { switchChat(last.id); try { session.show(last.ref ?? String(last.n ?? 0)); } catch { session.goTo(last.n ?? 0); } }).catch((e) => log(`reprise : ${e.message}`));
}

server.listen(cfg.port, '127.0.0.1', () => log(`gogoai sur http://127.0.0.1:${cfg.port}`));

function log(s: string) { console.log(`[${new Date().toLocaleTimeString('fr-FR')}] ${s}`); }

function shutdown() { bridge?.close(); kata.stop(); process.exit(0); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
