// Serveur gogoai (lancé par main.ts) : HTTP (front + /mcp) et WebSocket (vue + chat), sur 127.0.0.1 uniquement.
import { createServer, type IncomingMessage } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { loadConfig, ROOT, settingsFileName } from './config.js';
import { needsRestart, saveSettings, settingValues } from './settings.js';
import { coachPrompt, userName } from './prompt.js';
import { canRestart, RESTART_CODE } from './restart.js';
import { setLang, t } from '../shared/i18n.js';
import type { SettingsState, SettingValues } from '../shared/settings.js';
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
setLang(cfg.language);
const DATA = process.env.GOGOAI_DATA ? resolve(process.env.GOGOAI_DATA) : join(ROOT, 'data'); // GOGOAI_DATA : instance séparée (démo, tests)
for (const d of ['', 'chats', 'claude-cwd', 'vibe-cwd', 'arbres', 'analysis', 'katago-logs']) mkdirSync(join(DATA, d), { recursive: true });

const kata = new KataGo(cfg.katago.bin, cfg.katago.model, cfg.katago.config, ROOT);
let kataState: SettingsState['katago'] = { state: 'starting' };
kata.ready.then(() => { log('KataGo ready'); kataState = { state: 'ready' }; })
  .catch((e) => { log(String(e)); kataState = { state: 'error', error: e.message }; status(t('kata.error', { msg: e.message }), 'error'); })
  .finally(() => broadcast({ type: 'settings', settings: settings() }));
const store = new AnalysisStore(join(DATA, 'analysis'), kata, cfg.katago.model);
const ogs = new Ogs(DATA, cfg.ogsId, cfg.ogsUser);
const session = new Session(join(DATA, 'arbres'));
new Overlay(session, kata, cfg.katago.boardVisits);
const autoAnalysis = () => ({ new: cfg.library.analyseNew, old: cfg.library.analyseOld });
const library = new Library(join(DATA, 'library.json'), ogs, store, {
  user: cfg.ogsUser, visits: cfg.katago.fullVisits, model: cfg.katago.model, minMoves: cfg.minMoves,
  ready: kata.ready, size: cfg.library.size, pollMinutes: cfg.library.pollMinutes, auto: autoAnalysis(), isOpen: (id) => session.game?.id === id,
});
const memory = new PlayerMemory(join(DATA, 'player-memory.md'));
const coach = new Coach(cfg, session, kata, store, ogs, new JosekiExplorer(join(DATA, 'oje')), library, memory);

// ---------- MCP ----------
const TOKEN = randomBytes(16).toString('hex');
const mcpFile = join(DATA, 'mcp.json');
writeFileSync(mcpFile, JSON.stringify({
  mcpServers: { goban: { type: 'http', url: `http://127.0.0.1:${cfg.port}/mcp`, headers: { Authorization: `Bearer ${TOKEN}` } } },
}, null, 2));
const VIBE_HOME = join(DATA, 'vibe-home');
const prepareVibe = () => writeVibeHome(VIBE_HOME, `http://127.0.0.1:${cfg.port}/mcp`, TOKEN, cfg.vibe.model);
prepareVibe();
const mcp = makeMcpHandler(() => coach.tools(), (name, args, result, ms) => log(`tool ${name} ${JSON.stringify(args)} → ${result.split('\n')[0].slice(0, 100)} (${ms} ms)`));

// ---------- chat ----------
// Deux coaches dans le même chat : @claude / @vibe / @all, sinon le dernier interlocuteur.
// Un seul parle à la fois ; chacun reçoit ce qui s'est dit sans lui depuis son dernier tour (route.ts).
const GENERAL = 'general';   // conversation générale : sur toutes les parties, liée à aucune
const sessionsFile = join(DATA, 'sessions.json');
const sessions: Record<string, string> = existsSync(sessionsFile) ? JSON.parse(readFileSync(sessionsFile, 'utf8')) : {};
let chatKey = GENERAL;
let history: ChatItem[] = loadHistory(chatKey);
const bridges: Partial<Record<CoachEngine, CoachBridge>> = {};
let active: CoachEngine | null = null;                                    // coach en train de répondre
let queue: { engine: CoachEngine; at: number; message: string }[] = [];   // @all : les suivants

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
  return { key: chatKey, general, label: general ? t('tab.general') : coach.labelOf(chatKey) };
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
    ? `## This conversation\n\nThis is the general conversation: it is about all of ${userName(cfg)}'s games, not the one shown. What you read with the \`game\` parameter is not on their board; to show them a position, open the game (\`open_game\`) or give the full reference, which they can click.`
    : '';
  return [memory.forPrompt(), general].filter(Boolean).join('\n\n');
}

/** Clé de sessions.json : la conversation Claude garde la clé historique, les autres sont préfixées. */
function sessionKey(e: CoachEngine): string { return e === 'claude' ? chatKey : `${e}:${chatKey}`; }

function getBridge(engine: CoachEngine): CoachBridge {
  const existing = bridges[engine];
  if (existing) return existing;
  const key = sessionKey(engine);
  let b: CoachBridge;
  if (engine === 'vibe') {
    b = new VibeBridge({
      bin: cfg.vibe.bin, model: cfg.vibe.model, home: VIBE_HOME, cwd: join(DATA, 'vibe-cwd'),
      prompt: () => coachPrompt(cfg, 'vibe', promptExtra()), resume: sessions[key],
      maxTurns: cfg.vibe.maxTurns, timeLimit: cfg.vibe.timeLimit,
    });
  } else {
    const prompt = join(DATA, 'prompt-claude.md');
    writeFileSync(prompt, coachPrompt(cfg, 'claude', promptExtra()));
    b = new ClaudeBridge({
      bin: cfg.claude.bin, model: cfg.claude.model, cwd: join(DATA, 'claude-cwd'),
      mcpConfigFile: mcpFile, systemPromptFile: prompt, resume: sessions[key],
    });
  }
  let current: ChatItem | null = null;
  b.on('session', (id: string) => { sessions[key] = id; writeFileSync(sessionsFile, JSON.stringify(sessions, null, 2)); });
  b.on('delta', (text: string) => {
    if (!current) { current = { role: 'assistant', text: '', who: engine }; history.push(current); broadcast({ type: 'chat-start', role: 'assistant', who: engine }); }
    current.text += text;
    broadcast({ type: 'chat-delta', text });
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
  b.on('status', (text: string, level: 'warn' | 'info') => status(text, level));
  bridges[engine] = b;
  return b;
}

// ---------- revue automatique à la fin de l'analyse ----------
let talkedAbout: unknown = null;       // partie sur laquelle l'utilisateur a déjà écrit depuis son ouverture
let reviewWaiting: unknown = null;     // partie à commenter dès que le coach aura fini de répondre

/** Lance la revue (coach par défaut) si le réglage autoReview est actif, sauf si la conversation de cette partie a déjà commencé. */
function autoReview() {
  const g = session.game;
  const waited = reviewWaiting;
  reviewWaiting = null;
  if (!cfg.autoReview) return;
  if (!g || !g.userColor || talkedAbout === g || (waited && waited !== g)) return;
  if (chatKey !== g.id || history.length) return;   // seulement dans la conversation, encore vide, de cette partie
  if (active) { reviewWaiting = g; return; }
  const engine = cfg.coach;
  const note = { name: t('msg.analysisDone'), summary: `· ${t('msg.reviewStarts', { coach: ENGINE_NAME[engine] })}` };
  history.push({ role: 'tool', text: `${note.name} ${note.summary}`, who: engine });
  broadcast({ type: 'chat-tool', ...note, who: engine });
  turn(engine, history.length, withContext('(automatic message) The KataGo analysis of the game is finished. Start the review: show the most important moment.'));
}
// cached : analyse déjà faite à l'ouverture ; si c'est le coach qui ouvre la partie, il répond déjà à une demande.
// Le délai laisse l'ouverture basculer sur la conversation de la partie.
session.on('analysed', (cached: boolean) => setTimeout(() => {
  if (!cached || chatKey === session.game?.id) autoReview();
}, 300));

function onChat(text: string) {
  if (active) { status(t('msg.coachBusy'), 'warn'); return; }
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
  const where = chatKey === GENERAL ? 'general conversation · ' : '';
  const g = session.game;
  const ctx = g ? `[${where}goban: game ${coach.labelOf(g.id)} (id ${g.id}) · ${session.takeUserContext().replace(/^\[goban: /, '')}` : where ? `[${where}no game shown]` : '';
  return ctx ? `${ctx}\n${text}` : text;
}

function turn(engine: CoachEngine, at: number, message: string) {
  session.coachRef = undefined;
  coach.newTurn();
  active = engine;
  broadcast({ type: 'busy', busy: true, who: engine });
  try {
    const b = getBridge(engine);
    b.send(promptFor(history, at, engine, message, !!sessions[sessionKey(engine)], userName(cfg)));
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
session.on('status', (text: string) => status(text, 'warn'));


// ---------- réglages ----------
function settings(): SettingsState {
  return { values: settingValues(), file: settingsFileName(), setup: !cfg.ogsUser, katago: kataState };
}

/** Enregistre les réglages ; ceux qui touchent KataGo ou OGS relancent le serveur, les autres s'appliquent tout de suite. */
async function onSettings(values: Partial<SettingValues>) {
  if (active) { status(t('set.busy'), 'warn'); return; }
  const { errors, changed } = await saveSettings(values, (name) => ogs.player(name));
  if (errors) { broadcast({ type: 'settings-saved', errors }); return; }
  if (needsRestart(changed)) {
    const restarting = canRestart();
    broadcast({ type: 'settings-saved', restarting });
    status(t(restarting ? 'set.restarting' : 'set.restartNeeded'), restarting ? 'info' : 'warn');
    if (restarting) setTimeout(() => shutdown(RESTART_CODE), 200);
    return;
  }
  Object.assign(cfg, loadConfig());   // même objet : les outils du coach le partagent
  setLang(cfg.language);
  library.relabel();
  if (changed.some((k) => k === 'library.analyseNew' || k === 'library.analyseOld')) library.setAuto(autoAnalysis());
  closeBridges();                     // les consignes du coach en dépendent ; la conversation reprend au message suivant
  prepareVibe();
  broadcast({ type: 'settings', settings: settings() });
  broadcast({ type: 'settings-saved' });
  broadcast({ type: 'library', library: library.state() });
  broadcast({ type: 'chat-info', chat: chatInfo() });
  broadcast({ type: 'addressee', who: lastAddressee(history, cfg.coach) });
  if (changed.length) status(t('set.saved'));
}

async function onClient(ws: WebSocket, m: ClientMsg) {
  const send = (x: ServerMsg) => ws.send(JSON.stringify(x));
  try {
    switch (m.type) {
      case 'hello':
        send({ type: 'settings', settings: settings() });
        send({ type: 'view', view: session.view() });
        send({ type: 'chat-history', items: history });
        send({ type: 'chat-info', chat: chatInfo() });
        send({ type: 'library', library: library.state() });
        send({ type: 'busy', busy: !!active, who: active ?? undefined });
        send({ type: 'addressee', who: lastAddressee(history, cfg.coach) });
        break;
      case 'list-games': send({ type: 'library', library: library.state() }); break;
      case 'library-sync': {
        status(t('msg.syncing'));
        const k = await library.sync();
        status(k ? t('msg.newGames', { n: k }) : t('msg.noNewGames'));
        break;
      }
      case 'save-settings': await onSettings(m.values); break;
      case 'library-pause': library.setPaused(m.paused); break;
      case 'general-chat': switchChat(GENERAL); break;
      case 'game-chat': if (session.game) switchChat(session.game.id); break;
      case 'open-game':
        status(t('msg.opening', { label: coach.labelOf(m.id) }));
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
        if (game && game !== session.game?.id) { status(t('msg.opening', { label: coach.labelOf(game) })); await coach.openGame(game); status(''); }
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
  if (!existsSync(p)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(t('msg.notBuilt')); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(p)] ?? 'application/octet-stream' });
  res.end(readFileSync(p));
});

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, sock, head) => {
  const origin = req.headers.origin ?? '';
  // nos pages seulement (le front, ou Vite en développement) : les réglages choisissent des programmes à lancer
  const okOrigin = [cfg.port, 5173].some((p) => origin === `http://127.0.0.1:${p}` || origin === `http://localhost:${p}`);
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
  coach.openGame(last.id).then(() => { switchChat(last.chat ?? last.id); try { session.show(last.ref ?? String(last.n ?? 0)); } catch { session.goTo(last.n ?? 0); } }).catch((e) => log(`resume: ${e.message}`));
}

// bibliothèque : relevé OGS et analyse de fond (GOGOAI_NO_LIBRARY : instance de test, sans réseau ni GPU en fond)
library.on('changed', () => broadcast({ type: 'library', library: library.state() }));
library.on('status', (text: string) => status(text, 'warn'));
library.on('log', (text: string) => log(text));
library.on('news', (ids: string[]) => {
  log(`new OGS games: ${ids.join(', ')}`);
  status(t('msg.newGame', { labels: ids.map((id) => coach.labelOf(id)).join(', ') }));
});
if (!process.env.GOGOAI_NO_LIBRARY) library.start();

server.listen(cfg.port, '127.0.0.1', () => log(`gogoai at http://127.0.0.1:${cfg.port}`));

function log(s: string) { console.log(`[${new Date().toTimeString().slice(0, 8)}] ${s}`); }

function shutdown(code = 0) { closeBridges(); kata.stop(); process.exit(code); }
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());
process.on('disconnect', () => shutdown());   // main.ts a disparu
if (process.send && !process.connected) shutdown();   // … pendant le démarrage
