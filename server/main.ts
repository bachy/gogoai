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
import { JosekiExplorer } from './joseki.js';
import type { CoachBridge } from './bridge.js';
import { addressees, ENGINE_NAME, ENGINES, lastAddressee, promptFor } from '../shared/route.js';
import { VibeBridge, writeVibeHome } from './vibe.js';
import { Library } from './library.js';
import { PlayerMemory } from './memory.js';
import { findRefs, splitRef } from '../shared/refs.js';
import type { ChatInfo, ChatItem, ClientMsg, CoachEngine, ServerMsg } from '../shared/protocol.js';

const cfg = loadConfig();
const DATA = process.env.GOGOAI_DATA ? resolve(process.env.GOGOAI_DATA) : join(ROOT, 'data'); // GOGOAI_DATA : instance séparée (démo, tests)
for (const d of ['', 'chats', 'claude-cwd', 'vibe-cwd', 'arbres', 'analysis', 'katago-logs']) mkdirSync(join(DATA, d), { recursive: true });

const kata = new KataGo(cfg.katago.bin, cfg.katago.model, cfg.katago.config, ROOT);
kata.ready.then(() => log('KataGo prêt')).catch((e) => { log(String(e)); status(`KataGo : ${e.message}`, 'error'); });
const store = new AnalysisStore(join(DATA, 'analysis'), kata, cfg.katago.model);
const ogs = new Ogs(DATA, cfg.ogsId, cfg.ogsUser);
const session = new Session(join(DATA, 'arbres'));
new Overlay(session, kata, cfg.katago.boardVisits);
const library = new Library(join(DATA, 'library.json'), ogs, store, {
  user: cfg.ogsUser, visits: cfg.katago.fullVisits, model: cfg.katago.model, minMoves: cfg.minMoves,
  size: cfg.library.size, pollMinutes: cfg.library.pollMinutes, isOpen: (id) => session.game?.id === id,
});
const memory = new PlayerMemory(join(DATA, 'memoire-joueur.md'));
const coach = new Coach(cfg, session, kata, store, ogs, new JosekiExplorer(join(DATA, 'oje')), library, memory);

// ---------- MCP ----------
const TOKEN = randomBytes(16).toString('hex');
const mcpFile = join(DATA, 'mcp.json');
writeFileSync(mcpFile, JSON.stringify({
  mcpServers: { goban: { type: 'http', url: `http://127.0.0.1:${cfg.port}/mcp`, headers: { Authorization: `Bearer ${TOKEN}` } } },
}, null, 2));
const VIBE_HOME = join(DATA, 'vibe-home');
writeVibeHome(VIBE_HOME, `http://127.0.0.1:${cfg.port}/mcp`, TOKEN, cfg.vibe.model);
const mcp = makeMcpHandler(() => coach.tools(), (name, args, result, ms) => log(`outil ${name} ${JSON.stringify(args)} → ${result.split('\n')[0].slice(0, 100)} (${ms} ms)`));

// ---------- chat ----------
// Deux coaches dans le même chat : @claude / @vibe / @tous, sinon le dernier interlocuteur.
// Un seul parle à la fois ; chacun reçoit ce qui s'est dit sans lui depuis son dernier tour (route.ts).
const GENERAL = 'general';   // conversation générale : sur toutes les parties, liée à aucune
const sessionsFile = join(DATA, 'sessions.json');
const sessions: Record<string, string> = existsSync(sessionsFile) ? JSON.parse(readFileSync(sessionsFile, 'utf8')) : {};
let chatKey = GENERAL;
let history: ChatItem[] = loadHistory(chatKey);
const bridges: Partial<Record<CoachEngine, CoachBridge>> = {};
let active: CoachEngine | null = null;                                    // coach en train de répondre
let queue: { engine: CoachEngine; at: number; message: string }[] = [];   // @tous : les suivants

function loadHistory(key: string): ChatItem[] {
  const f = join(DATA, 'chats', `${key}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : [];
}
function saveHistory() { writeFileSync(join(DATA, 'chats', `${chatKey}.json`), JSON.stringify(history)); }

function closeBridges() {
  queue = [];
  active = null;
  for (const e of ENGINES) { bridges[e]?.close(); delete bridges[e]; }
}

function switchChat(key: string) {
  if (key === chatKey && Object.keys(bridges).length) return;
  closeBridges();
  chatKey = key;
  history = loadHistory(key);
  broadcast({ type: 'chat-history', items: history });
  broadcast({ type: 'chat-info', chat: chatInfo() });
  broadcast({ type: 'busy', busy: false });
  broadcast({ type: 'addressee', who: lastAddressee(history, cfg.coach) });
  session.changed();   // last.json retient la conversation ouverte
}

function chatInfo(): ChatInfo {
  const general = chatKey === GENERAL;
  return { key: chatKey, general, label: general ? 'Générale' : coach.labelOf(chatKey) };
}

/** Étiquettes de parties citées dans un texte (« CoenLoss coup 37 ») → id, figées dans l'élément du chat. */
function linksIn(text: string): Record<string, string> | undefined {
  const labels = library.labels();
  const out: Record<string, string> = {};
  for (const h of findRefs(text, Object.keys(labels))) if (h.game) out[h.game] = labels[h.game];
  return Object.keys(out).length ? out : undefined;
}

/** Consignes propres à la conversation, ajoutées au prompt de chaque coach : mémoire du joueur, conversation générale. */
function promptExtra(): string {
  const general = chatKey === GENERAL
    ? "\n\n## Cette conversation\n\nC'est la conversation générale : elle porte sur l'ensemble des parties de bhbh, pas sur celle qui est affichée. Ce que tu lis avec le paramètre `partie` n'est pas sur son goban ; pour lui montrer une position, ouvre la partie (`ouvrir_partie`) ou donne la référence complète, qu'il cliquera.\n"
    : '';
  return memory.forPrompt() + general;
}

/** Clé de sessions.json : la conversation Claude garde la clé historique, les autres sont préfixées. */
function sessionKey(e: CoachEngine): string { return e === 'claude' ? chatKey : `${e}:${chatKey}`; }

function getBridge(engine: CoachEngine): CoachBridge {
  const existing = bridges[engine];
  if (existing) return existing;
  const key = sessionKey(engine);
  let b: CoachBridge;
  if (engine === 'vibe') {
    const vibeExtra = join(DATA, 'prompt-vibe-extra.md');
    writeFileSync(vibeExtra, promptExtra());
    b = new VibeBridge({
      bin: cfg.vibe.bin, model: cfg.vibe.model, home: VIBE_HOME, cwd: join(DATA, 'vibe-cwd'),
      promptFiles: [join(ROOT, 'coach.md'), join(ROOT, 'coach-vibe.md'), vibeExtra], resume: sessions[key],
      maxTurns: cfg.vibe.maxTurns, timeLimit: cfg.vibe.timeLimit,
    });
  } else {
    const prompt = join(DATA, 'prompt-claude.md');
    writeFileSync(prompt, readFileSync(join(ROOT, 'coach.md'), 'utf8') + promptExtra() + '\n\nDans ce chat, tu es Claude.\n');
    b = new ClaudeBridge({
      bin: cfg.claude.bin, model: cfg.claude.model, cwd: join(DATA, 'claude-cwd'),
      mcpConfigFile: mcpFile, systemPromptFile: prompt, resume: sessions[key],
    });
  }
  let current: ChatItem | null = null;
  b.on('session', (id: string) => { sessions[key] = id; writeFileSync(sessionsFile, JSON.stringify(sessions, null, 2)); });
  b.on('delta', (t: string) => {
    if (!current) { current = { role: 'assistant', text: '', who: engine }; history.push(current); broadcast({ type: 'chat-start', role: 'assistant', who: engine }); }
    current.text += t;
    broadcast({ type: 'chat-delta', text: t });
  });
  b.on('tool', (name: string, summary: string) => {
    current = null;
    history.push({ role: 'tool', text: `${name} ${summary}`, who: engine });
    broadcast({ type: 'chat-tool', name, summary, who: engine });
  });
  b.on('end', (r: { error?: string; cost?: number }) => {
    current = null;
    // la réponse garde la position que le coach montrait, pour y revenir plus tard
    // game : partie affichée à la fin de la réponse, que visent ses références sans étiquette
    const ref = session.coachRef;
    const game = session.game?.id;
    const last = history.at(-1);
    let links: Record<string, string> | undefined;
    if (last?.role === 'assistant') {
      if (ref) last.ref = ref;
      if (game) last.game = game;
      links = linksIn(last.text);
      if (links) last.links = links;
    }
    if (r.error) history.push({ role: 'tool', text: `⚠ ${r.error}`, who: engine });
    saveHistory();
    broadcast({ type: 'chat-end', error: r.error, cost: r.cost, ref, game, links, who: engine });
    active = null;
    const next = queue.shift();
    if (next) { turn(next.engine, next.at, next.message); return; }
    broadcast({ type: 'busy', busy: false });
    if (reviewWaiting) autoReview();
  });
  b.on('status', (t: string, level: 'warn' | 'info') => status(t, level));
  bridges[engine] = b;
  return b;
}

// ---------- revue automatique à la fin de l'analyse ----------
let talkedAbout: unknown = null;       // partie sur laquelle l'utilisateur a déjà écrit depuis son ouverture
let reviewWaiting: unknown = null;     // partie à commenter dès que le coach aura fini de répondre

/** Lance la revue (coach par défaut), sauf si la conversation de cette partie a déjà commencé. */
function autoReview() {
  const g = session.game;
  const waited = reviewWaiting;
  reviewWaiting = null;
  if (!g || !g.userColor || talkedAbout === g || (waited && waited !== g)) return;
  if (chatKey !== g.id || history.length) return;   // seulement dans la conversation, encore vide, de cette partie
  if (active) { reviewWaiting = g; return; }
  const engine = cfg.coach;
  const note = { name: 'analyse terminée', summary: `· ${ENGINE_NAME[engine]} commence la revue` };
  history.push({ role: 'tool', text: `${note.name} ${note.summary}`, who: engine });
  broadcast({ type: 'chat-tool', ...note, who: engine });
  turn(engine, history.length, withContext("(message automatique) L'analyse KataGo de la partie est terminée. Commence la revue : montre le moment le plus important."));
}
// cached : analyse déjà faite à l'ouverture ; si c'est le coach qui ouvre la partie, il répond déjà à une demande.
// Le délai laisse l'ouverture basculer sur la conversation de la partie.
session.on('analysed', (cached: boolean) => setTimeout(() => {
  if (!cached || chatKey === session.game?.id) autoReview();
}, 300));

function onChat(text: string) {
  if (active) { status('un coach est déjà en train de répondre', 'warn'); return; }
  talkedAbout = session.game;
  const ref = session.game ? session.ref : undefined;
  const game = session.game?.id;
  const to = addressees(text, lastAddressee(history, cfg.coach));
  const links = linksIn(text);
  history.push({ role: 'user', text, ref, game, to, ...(links ? { links } : {}) });
  broadcast({ type: 'chat-user', text, ref, game, to });
  broadcast({ type: 'addressee', who: to.at(-1)! });
  const at = history.length - 1;
  const message = withContext(text);   // même position pour tous les destinataires
  queue = to.slice(1).map((engine) => ({ engine, at, message }));
  turn(to[0], at, message);
}

/** Préfixe [goban: …] : position affichée et points montrés par l'utilisateur. */
function withContext(text: string): string {
  const where = chatKey === GENERAL ? 'conversation générale · ' : '';
  const g = session.game;
  const ctx = g ? `[${where}goban: partie ${coach.labelOf(g.id)} (id ${g.id}) · ${session.takeUserContext().replace(/^\[goban: /, '')}` : where ? `[${where}aucune partie affichée]` : '';
  return ctx ? `${ctx}\n${text}` : text;
}

function turn(engine: CoachEngine, at: number, message: string) {
  session.coachRef = undefined;
  active = engine;
  broadcast({ type: 'busy', busy: true, who: engine });
  try {
    const b = getBridge(engine);
    b.send(promptFor(history, at, engine, message, !!sessions[sessionKey(engine)]));
  } catch (e: any) {
    active = null; queue = [];
    status(e.message, 'error');
    broadcast({ type: 'busy', busy: false });
  }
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
        send({ type: 'chat-info', chat: chatInfo() });
        send({ type: 'library', library: library.state() });
        send({ type: 'busy', busy: !!active, who: active ?? undefined });
        send({ type: 'addressee', who: lastAddressee(history, cfg.coach) });
        break;
      case 'list-games': send({ type: 'library', library: library.state() }); break;
      case 'library-sync': {
        status('relevé des parties OGS…');
        const k = await library.sync();
        status(k ? `${k} nouvelle${k > 1 ? 's' : ''} partie${k > 1 ? 's' : ''}` : 'aucune nouvelle partie');
        break;
      }
      case 'library-pause': library.setPaused(m.paused); break;
      case 'general-chat': switchChat(GENERAL); break;
      case 'game-chat': if (session.game) switchChat(session.game.id); break;
      case 'open-game':
        status(`ouverture de la partie ${m.id}…`);
        await coach.openGame(m.id);
        if (chatKey !== GENERAL) switchChat(m.id);   // la conversation générale reste ouverte
        status('');
        break;
      case 'goto': session.goTo(m.n); break;
      case 'click': session.userClick(m.v); break;
      case 'overlay':
        session.display = { ai: m.ai ?? session.display.ai, territory: m.territory ?? session.display.territory };
        session.changed();
        break;
      case 'essai': session.essai = m.on; session.changed(); break;
      case 'show': {
        // référence vers une autre partie : on l'ouvre sans quitter la conversation en cours
        const { game, ref } = splitRef(m.ref);
        if (game && game !== session.game?.id) { status(`ouverture de ${coach.labelOf(game)}…`); await coach.openGame(game); status(''); }
        session.show(ref);
        break;
      }
      case 'nav': session.nav(m.dir); break;
      case 'rename-rev': session.renameRev(m.id, m.title, 'user'); break;
      case 'delete-rev': session.deleteRev(m.id); break;
      case 'undo': session.undo(); break;
      case 'back-to-game': session.backToGame(); break;
      case 'clear-marks': session.clearMarks(); break;
      case 'chat': if (m.text?.trim()) onChat(m.text.trim()); break;
      case 'stop': queue = []; if (active) bridges[active]?.stop(); break;
      case 'new-chat':
        closeBridges();
        for (const e of ENGINES) delete sessions[sessionKey(e)];
        writeFileSync(sessionsFile, JSON.stringify(sessions, null, 2));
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
  const cur = JSON.stringify({ id: session.game.id, n: session.n, ref: session.ref, display: session.display, chat: chatKey });
  if (cur !== lastSaved) { lastSaved = cur; writeFileSync(lastFile, cur); }
});
if (existsSync(lastFile)) {
  const last = JSON.parse(readFileSync(lastFile, 'utf8'));
  Object.assign(session.display, last.display);
  coach.openGame(last.id).then(() => { switchChat(last.chat ?? last.id); try { session.show(last.ref ?? String(last.n ?? 0)); } catch { session.goTo(last.n ?? 0); } }).catch((e) => log(`reprise : ${e.message}`));
}

// bibliothèque : relevé OGS et analyse de fond (GOGOAI_NO_LIBRARY : instance de test, sans réseau ni GPU en fond)
library.on('changed', () => broadcast({ type: 'library', library: library.state() }));
library.on('status', (t: string) => status(t, 'warn'));
library.on('log', (t: string) => log(t));
library.on('news', (ids: string[]) => {
  log(`nouvelles parties OGS : ${ids.join(', ')}`);
  status(`nouvelle partie OGS : ${ids.map((id) => coach.labelOf(id)).join(', ')} · analyse prioritaire`);
});
if (!process.env.GOGOAI_NO_LIBRARY) library.start();

server.listen(cfg.port, '127.0.0.1', () => log(`gogoai sur http://127.0.0.1:${cfg.port}`));

function log(s: string) { console.log(`[${new Date().toLocaleTimeString('fr-FR')}] ${s}`); }

function shutdown() { closeBridges(); kata.stop(); process.exit(0); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
