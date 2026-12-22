import { render } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BoundedGoban, type Marker } from '@sabaki/shudan';
import '@sabaki/shudan/css/goban.css';
import './style.css';
import type { ChatInfo, ChatItem, ClientMsg, CoachEngine, LibraryState, NavDir, ServerMsg, ViewState } from '../shared/protocol.js';
import { author, ENGINE_NAME, mentions } from '../shared/route.js';
import { findRefs, qualify, type RefHit } from '../shared/refs.js';
import { fmtLoss, quality, QUALITY_NAMES } from '../shared/quality.js';
import { fromGtp, signOf, type Color, type Sign, type Vertex } from '../shared/coords.js';
import { currentNode, graph, neighbour, type Dir } from '../shared/graph.js';
import { TreePanel } from './tree.js';

// ---------- connexion ----------
type Listener = (m: ServerMsg) => void;
let ws: WebSocket | null = null;
const listeners = new Set<Listener>();
let queue: ClientMsg[] = [];
function connect(onState: (up: boolean) => void) {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { onState(true); send({ type: 'hello' }); queue.forEach(send); queue = []; };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); listeners.forEach((l) => l(m)); };
  ws.onclose = () => { onState(false); setTimeout(() => connect(onState), 1000); };
}
function send(m: ClientMsg) {
  if (ws?.readyState === 1) ws.send(JSON.stringify(m)); else queue.push(m);
}

/** Va à la position voisine dans l'arbre. */
function move(view: ViewState, dir: Dir) {
  const nodes = graph(view);
  const to = neighbour(nodes, currentNode(nodes, view), dir);
  if (to) send({ type: 'show', ref: to.ref });
}

// ---------- rendu léger du texte de Claude ----------
const escHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * labels : étiquettes de parties (« CoenLoss ») → id ; target : référence complète à envoyer au serveur pour une
 * référence trouvée dans le texte, ou null si elle ne mène nulle part.
 */
function renderText(t: string, labels: Record<string, string>, target: (h: RefHit, id: string | undefined) => string | null) {
  const esc = escHtml(t);
  const escLabels = new Map(Object.entries(labels).map(([l, id]) => [escHtml(l), id]));
  let html = '', at = 0;
  for (const h of findRefs(esc, escLabels.keys())) {
    const label = esc.slice(h.index, h.index + h.length);
    const to = target(h, h.game ? escLabels.get(h.game) : undefined);
    html += esc.slice(at, h.index) + (to
      ? `<button class="ref" data-ref="${escHtml(to)}" title="Afficher cette position">${label}</button>`
      : label);
    at = h.index + h.length;
  }
  html = (html + esc.slice(at))
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br>');
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}
const refLabel = (ref: string) => (/^\d/.test(ref) ? `coup ${ref}` : ref);
const gameLabel = (labels: Record<string, string>, id: string) => Object.keys(labels).find((l) => labels[l] === id) ?? id;

// ---------- application ----------
function App() {
  const [up, setUp] = useState(false);
  const [view, setView] = useState<ViewState | null>(null);
  const [chat, setChat] = useState<ChatItem[]>([]);
  const [busy, setBusy] = useState<CoachEngine | false>(false);   // coach en train de répondre
  const [addressee, setAddressee] = useState<CoachEngine>('claude'); // destinataire d'un message sans @
  const [statusMsg, setStatus] = useState<{ text: string; level?: string } | null>(null);
  const [library, setLibrary] = useState<LibraryState | null>(null);
  const [chatInfo, setChatInfo] = useState<ChatInfo | null>(null);
  const [listMode, setListMode] = useState(false);   // liste des parties à la place du chat et de l'arbre

  useEffect(() => {
    const l: Listener = (m) => {
      switch (m.type) {
        case 'view': setView(m.view); break;
        case 'library': setLibrary(m.library); break;
        case 'chat-info': setChatInfo(m.chat); break;
        case 'chat-history': setChat(m.items); break;
        case 'chat-user': setChat((c) => [...c, { role: 'user', text: m.text, ref: m.ref, game: m.game, to: m.to }]); break;
        case 'chat-start': setChat((c) => [...c, { role: 'assistant', text: '', who: m.who }]); break;
        case 'chat-delta': setChat((c) => {
          const last = c[c.length - 1];
          if (last?.role !== 'assistant') return [...c, { role: 'assistant', text: m.text }];
          return [...c.slice(0, -1), { ...last, text: last.text + m.text }];
        }); break;
        case 'chat-tool': setChat((c) => [...c, { role: 'tool', text: `${m.name} ${m.summary}`, who: m.who }]); break;
        case 'chat-end': setChat((c) => {
          const last = c[c.length - 1];
          const out = last?.role === 'assistant' ? [...c.slice(0, -1), { ...last, ref: m.ref, game: m.game, links: m.links }] : c;
          return m.error ? [...out, { role: 'tool', text: `⚠ ${m.error}`, who: m.who }] : out;
        }); break;
        case 'busy': setBusy(m.busy ? m.who ?? 'claude' : false); break;
        case 'addressee': setAddressee(m.who); break;
        case 'status': setStatus(m.text ? { text: m.text, level: m.level } : null); break;
      }
    };
    listeners.add(l);
    connect(setUp);
    return () => { listeners.delete(l); };
  }, []);

  // clavier : ↑ ↓ suivre la branche, ← → changer de branche ; aussi depuis la zone de message quand elle est vide
  // (useLayoutEffect : une touche rapide ne doit pas partir de la position précédente)
  useLayoutEffect(() => {
    const keys: Record<string, Dir> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    const h = (e: KeyboardEvent) => {
      const field = (e.target as HTMLElement).closest('textarea, input') as HTMLTextAreaElement | null;
      if (!view || e.ctrlKey || e.altKey || e.metaKey || (field && (field.tagName === 'INPUT' || field.value))) return;
      if (e.key === 'Escape') return send({ type: 'back-to-game' });
      const dir = keys[e.key];
      if (!dir && e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      if (!dir) send({ type: 'nav', dir: e.key === 'Home' ? 'start' : 'end' });
      else if (e.shiftKey && (dir === 'up' || dir === 'down')) send({ type: 'goto', n: view.n + (dir === 'down' ? 10 : -10) });
      else move(view, dir);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [view]);

  const showList = (on: boolean) => { setListMode(on); if (on && !library) send({ type: 'list-games' }); };
  const general = !!chatInfo?.general;
  const labels = useMemo(() => Object.fromEntries((library?.games ?? []).map((g) => [g.label, g.id])), [library]);
  const labelOf = (id: string) => library?.games.find((g) => g.id === id)?.label ?? id;
  // onglet de la partie : celle de la conversation ouverte, sinon la partie affichée
  const gameTab = chatInfo && !general ? chatInfo.label : view ? labelOf(view.game.id) : null;
  const toChat = (gen: boolean) => {
    setListMode(false);
    if (gen !== general) send({ type: gen ? 'general-chat' : 'game-chat' });
  };

  useEffect(() => {
    if (!listMode) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') setListMode(false); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [listMode]);

  return (
    <div class={'app' + (listMode ? ' list-mode' : view ? '' : ' no-tree')}>
      <section class="left">
        <header>
          <div class="bar">
            <b>gogoai</b>
            <span class={'dot ' + (up ? 'on' : 'off')} title={up ? 'connecté' : 'déconnecté'} />
            <span class="grow" />
            <KataGoBadge library={library} onClick={() => showList(true)} />
          </div>
          <nav class="tabs">
            <button class={'tab' + (!listMode && !general ? ' active' : '')} disabled={!gameTab}
              title="Conversation propre à cette partie" onClick={() => toChat(false)}>Partie {gameTab ?? ''}</button>
            <button class={'tab' + (!listMode && general ? ' active' : '')}
              title="Conversation sur l'ensemble de tes parties, liée à aucune" onClick={() => toChat(true)}>Générale</button>
            <button class={'tab' + (listMode ? ' active' : '')}
              title="Toutes tes parties OGS et leur analyse KataGo" onClick={() => showList(true)}>Parties{library ? ` (${library.games.length})` : ''}</button>
            <span class="grow" />
            {!listMode && chatInfo && (
              <button class="icon" title="Effacer cette conversation"
                onClick={() => confirm(general ? 'Effacer la conversation générale ?' : `Effacer la conversation de la partie ${chatInfo.label} ?`) && send({ type: 'new-chat' })}>🗑</button>
            )}
          </nav>
        </header>
        {listMode
          ? <GamesView library={library} view={view} onOpen={(id) => { send({ type: 'open-game', id }); setListMode(false); }} />
          : <Chat items={chat} busy={busy} view={view} labels={labels} />}
        {statusMsg && <div class={'status ' + (statusMsg.level ?? '')} onClick={() => setStatus(null)}>{statusMsg.text}</div>}
        {!listMode && <Composer busy={busy} hasGame={!!view} addressee={addressee} />}
        {!listMode && view && <Controls view={view} />}
      </section>
      {!listMode && view && <TreePanel view={view} send={send} />}
      <section class="right">
        {view ? <Board view={view} /> : <Empty onOpen={() => showList(true)} />}
      </section>
    </div>
  );
}

/** État de l'analyse de fond, en haut à droite ; un clic ouvre la liste des parties. */
function KataGoBadge({ library, onClick }: { library: LibraryState | null; onClick: () => void }) {
  if (!library) return null;
  const running = library.games.find((g) => g.id === library.running);
  const pct = library.total ? library.done / library.total : 0;
  const state = library.paused ? 'en pause' : running ? `${Math.round(running.progress * 100)} % · ${running.label}` : library.done === library.total ? 'à jour' : '';
  return (
    <button class={'katago' + (library.paused ? ' paused' : running ? ' busy' : '')} onClick={onClick}
      title={`Analyse KataGo de fond : ${library.done} parties analysées sur ${library.total}${state ? ` · ${state}` : ''}`}>
      <span class="label">KataGo {library.done}/{library.total}</span>
      <span class="meter"><span style={{ width: `${Math.round(pct * 100)}%` }} /></span>
      {state && <span class="state">{state}</span>}
    </button>
  );
}

function Empty({ onOpen }: { onOpen: () => void }) {
  return <div class="empty"><p>Aucune partie ouverte.</p><button onClick={onOpen}>Choisir une partie</button><p class="hint">ou demande au coach : « ouvre ma dernière partie »</p></div>;
}

const ANALYSIS_MARK = { done: '✓', running: '', queued: '·', skipped: '–' };
const ANALYSIS_TITLE = { done: 'analysée par KataGo', running: 'analyse en cours', queued: 'en attente d\'analyse', skipped: 'pas analysée (autre taille, trop courte ou illisible)' };

/** Liste de toutes les parties : prend la place du chat et de l'arbre. */
function GamesView({ library, view, onOpen }: { library: LibraryState | null; view: ViewState | null; onOpen: (id: string) => void }) {
  const [id, setId] = useState('');
  const [q, setQ] = useState('');
  const [onlyDone, setOnlyDone] = useState(false);
  const running = library?.games.find((g) => g.id === library.running);
  const needle = q.trim().toLowerCase();
  const games = (library?.games ?? []).filter((g) =>
    (!onlyDone || g.analysis === 'done') && (!needle || g.label.toLowerCase().includes(needle) || g.id.includes(needle)));
  return (
    <div class="games-view">
      {view && view.moments.length > 0 && (
        <div class="moments">
          <div class="title">Moments clés · {library?.games.find((g) => g.id === view.game.id)?.label ?? view.game.id}</div>
          {view.moments.map((m) => (
            <button class="moment" onClick={() => send({ type: 'goto', n: Math.max(0, m.n - 1) })}>
              {m.label} <span class="loss">-{Math.round(m.loss)}</span>
            </button>
          ))}
        </div>
      )}
      <div class="toolbar">
        <input class="search" placeholder="Filtrer : adversaire, date, id" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        <label class="check"><input type="checkbox" checked={onlyDone} onChange={(e) => setOnlyDone((e.target as HTMLInputElement).checked)} /> analysées</label>
        <span class="grow" />
        <button title="Relever tout de suite les nouvelles parties OGS (sinon toutes les 10 min)" disabled={library?.syncing} onClick={() => send({ type: 'library-sync' })}>
          {library?.syncing ? 'Relevé OGS…' : '↻ Relever OGS'}
        </button>
      </div>
      {library && (
        <div class="lib-status">
          <span>Analyse KataGo de fond : <b>{library.done}</b> / {library.total} parties 19×19
            {library.paused ? ' · en pause' : running ? ` · en cours : ${running.label} ${Math.round(running.progress * 100)} %` : ''}</span>
          <button onClick={() => send({ type: 'library-pause', paused: !library.paused })}>{library.paused ? '▶ Reprendre' : '⏸ Pause'}</button>
        </div>
      )}
      <div class="game head"><span /><span>Adversaire</span><span /><span>Résultat</span><span>Date</span><span>Analyse</span></div>
      <div class="list">
        {!library && <div class="hint">chargement…</div>}
        {library && !games.length && <div class="hint">{library.syncing ? 'relevé OGS en cours…' : 'aucune partie'}</div>}
        {games.map((g) => {
          const opp = g.userColor === 'B' ? g.white : g.black;
          return (
            <button class={'game' + (view?.game.id === g.id ? ' current' : '')} onClick={() => onOpen(g.id)} title={`${g.label} · id ${g.id}`}>
              <span class={'res ' + (g.userWon ? 'won' : g.userWon === false ? 'lost' : '')}>{g.userWon ? 'G' : g.userWon === false ? 'P' : '·'}</span>
              <span class="opp">{opp}</span>
              <span class="col" title={g.userColor === 'B' ? 'tu avais Noir' : g.userColor === 'W' ? 'tu avais Blanc' : ''}>{g.userColor === 'B' ? '●' : g.userColor === 'W' ? '○' : ''}</span>
              <span class="r">{g.size !== 19 ? `${g.size}×${g.size} · ` : ''}{g.result}</span>
              <span class="d">{g.ended.slice(2, 10).split('-').reverse().join('/')}</span>
              <span class={'an ' + g.analysis} title={ANALYSIS_TITLE[g.analysis]}>{g.analysis === 'running' ? `${Math.round(g.progress * 100)} %` : ANALYSIS_MARK[g.analysis]}</span>
            </button>
          );
        })}
      </div>
      <form class="byid" onSubmit={(e) => { e.preventDefault(); if (id.trim()) onOpen(id.trim().replace(/\D+/g, '')); }}>
        <input placeholder="Autre partie OGS : id ou lien" value={id} onInput={(e) => setId((e.target as HTMLInputElement).value)} />
        <button>Ouvrir</button>
      </form>
    </div>
  );
}

function Chat({ items, busy, view, labels }: { items: ChatItem[]; busy: CoachEngine | false; view: ViewState | null; labels: Record<string, string> }) {
  const ids = new Set(view?.tree.map((r) => r.id));
  const known = (ref: string) => !!view && (/^\d/.test(ref) ? +ref <= view.game.total : ids.has(ref.split('.')[0]));
  /** Référence à envoyer : une autre partie est qualifiée par son id ; dans la partie affichée, seulement si elle existe. */
  const target = (ref: string, game: string | undefined) =>
    game && game !== view?.game.id ? qualify(ref, game) : known(ref) ? ref : null;
  const render = (it: ChatItem) => {
    const all = it.links ? { ...labels, ...it.links } : labels;
    return renderText(it.text, all, (h, id) => target(h.ref, h.game ? id : it.game));
  };
  const onClick = (e: MouseEvent) => {
    const ref = (e.target as HTMLElement).closest<HTMLElement>('[data-ref]')?.dataset.ref;
    if (ref) send({ type: 'show', ref });
  };
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, busy]);
  return (
    <div class="chat" ref={ref} onClick={onClick} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
      {items.length === 0 && <div class="hint center">Pose une question au coach. Exemple : « fais-moi la revue de cette partie ».</div>}
      {items.map((it, i) => {
        if (it.role === 'tool') return <div class={'msg tool ' + author(it)}>{it.text}</div>;
        const to = it.ref && target(it.ref, it.game);
        const away = it.game && it.game !== view?.game.id;
        const at = to && <button class="at" data-ref={to} title="Revenir à la position de ce message">↪ {away ? `${gameLabel(labels, it.game!)} ` : ''}{refLabel(it.ref!)}</button>;
        if (it.role === 'user') return (
          <div class="msg user">
            {it.to && <span class="to">→ {it.to.map((e) => ENGINE_NAME[e]).join(' et ')}</span>}
            {render(it)}{at}
          </div>
        );
        const who = author(it);
        return (
          <div class={'msg assistant ' + who}>
            {newSpeaker(items, i) && <span class={'who ' + who}>{ENGINE_NAME[who]}</span>}
            {render(it)}{at}
          </div>
        );
      })}
      {busy && <div class={'msg typing ' + busy}>{ENGINE_NAME[busy]} …</div>}
    </div>
  );
}

/** Le nom du coach s'affiche à chaque changement d'interlocuteur. */
function newSpeaker(items: ChatItem[], i: number): boolean {
  for (let k = i - 1; k >= 0; k--) {
    if (items[k].role === 'user') return true;
    if (items[k].role === 'assistant') return author(items[k]) !== author(items[i]);
  }
  return true;
}

const MENTIONS = ['claude', 'vibe', 'tous'] as const;
type Target = CoachEngine | 'tous';
const TARGET_NAME: Record<Target, string> = { ...ENGINE_NAME, tous: 'Claude et Vibe' };

/** Mot « @… » en cours de frappe juste avant le curseur. */
function mentionAt(text: string, caret: number): { start: number; options: Target[] } | null {
  const m = /(^|\s)@(\w*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  const q = m[2].toLowerCase();
  const options = MENTIONS.filter((o) => o.startsWith(q) && o !== q);
  return options.length ? { start: caret - q.length - 1, options } : null;
}

function Composer({ busy, hasGame, addressee }: { busy: CoachEngine | false; hasGame: boolean; addressee: CoachEngine }) {
  const [text, setText] = useState('');
  const [target, setTarget] = useState<Target | null>(null);   // choisi d'un clic, sinon le dernier interlocuteur
  const [menu, setMenu] = useState<{ start: number; options: Target[]; sel: number } | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setTarget(null), [addressee]);

  // destinataires tels que le serveur les comprendra
  const chosen: Target = target ?? addressee;
  const cited = mentions(text);
  const mentioned = cited.length > 0;
  const shown: CoachEngine[] = mentioned ? cited : chosen === 'tous' ? ['claude', 'vibe'] : [chosen];

  const submit = () => {
    const t = text.trim();
    if (!t || busy) return;
    // destinataire choisi d'un clic : ajouté en mention si le message n'en a pas
    send({ type: 'chat', text: !mentioned && target && target !== addressee ? `@${target} ${t}` : t });
    setText(''); setMenu(null); setTarget(null);
  };
  const cycle = () => {
    const order: Target[] = ['claude', 'vibe', 'tous'];
    setTarget(order[(order.indexOf(chosen) + 1) % order.length]);
    area.current?.focus();
  };
  const pick = (o: Target) => {
    if (!menu) return;
    const caret = area.current?.selectionStart ?? text.length;
    const next = text.slice(0, menu.start) + `@${o} ` + text.slice(caret);
    setText(next); setMenu(null);
    const pos = menu.start + o.length + 2;
    requestAnimationFrame(() => area.current?.setSelectionRange(pos, pos));
  };
  const onInput = (e: Event) => {
    const el = e.target as HTMLTextAreaElement;
    setText(el.value);
    const m = mentionAt(el.value, el.selectionStart);
    setMenu(m ? { ...m, sel: 0 } : null);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (menu) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); e.stopPropagation();
        const n = menu.options.length;
        setMenu({ ...menu, sel: (menu.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n });
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(menu.options[menu.sel]); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setMenu(null); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  };

  return (
    <div class="composer">
      <div class="field">
        {menu && (
          <div class="mentions">
            {menu.options.map((o, k) => (
              <button class={'mention ' + o + (k === menu.sel ? ' sel' : '')} onMouseDown={(e) => { e.preventDefault(); pick(o); }}>
                @{o} <span class="muted">{TARGET_NAME[o]}</span>
              </button>
            ))}
          </div>
        )}
        <button class="dest" onClick={cycle} disabled={mentioned} title={mentioned ? 'Destinataire donné par les @ du message' : 'Changer de destinataire (ou écris @claude, @vibe, @tous)'}>
          → {shown.map((e, k) => <>{k > 0 && '+'}<span class={'name ' + e}>{ENGINE_NAME[e]}</span></>)}
        </button>
        <textarea
          ref={area}
          value={text}
          placeholder={hasGame ? 'Message (Entrée pour envoyer, Maj+Entrée pour aller à la ligne, @ pour choisir le coach)' : 'Message au coach… (@ pour choisir le coach)'}
          onInput={onInput}
          onKeyDown={onKeyDown}
          onBlur={() => setMenu(null)}
          rows={3}
        />
      </div>
      {busy ? <button class="stop" onClick={() => send({ type: 'stop' })}>Stop</button> : <button onClick={submit} disabled={!text.trim()}>Envoyer</button>}
    </div>
  );
}

function Board({ view }: { view: ViewState }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 600, h: 600 });
  useLayoutEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const N = view.game.size;
  const grid = <T,>(fill: T): T[][] => Array.from({ length: N }, () => Array(N).fill(fill));
  const ai = view.ai;

  // survol d'un coup candidat : la suite prévue par KataGo, pierres numérotées
  const [hover, setHover] = useState<string | null>(null);
  const preview = useMemo(() => {
    const c = view.show.ai && !view.essai ? ai?.cands.find((c) => String(c.v) === hover) : undefined;
    if (!c) return null;
    const signMap = view.signMap.map((r) => [...r]), markers = grid<Marker | null>(null), stones: Vertex[] = [];
    let color: Color = view.toPlay;
    c.pv.forEach((p, i) => {
      const v = fromGtp(p, N);
      if (v && !signMap[v[1]][v[0]]) {
        signMap[v[1]][v[0]] = signOf(color) as Sign;
        markers[v[1]][v[0]] = { type: 'label', label: String(i + 1) };
        stones.push(v);
      }
      color = color === 'B' ? 'W' : 'B';
    });
    return { signMap, markers, stones };
  }, [view, hover]);

  // avis de KataGo. Codes lus par style.css : unité = qualité (9 meilleur, 0 inconnue), +10 coup joué ensuite, +20 dernier coup
  const heatMap = useMemo(() => {
    if (!view.show.ai || !ai || preview) return undefined;
    const m = grid<{ strength: number; text: string } | null>(null);
    const marked = new Set(view.markers.map((k) => String(k.v)));
    const put = (v: Vertex, strength: number, text: string) => { m[v[1]][v[0]] = { strength, text }; };
    const p = ai.played;
    for (const c of ai.cands) if (!marked.has(String(c.v))) put(c.v, c.best ? 9 : quality(c.loss), fmtLoss(c.loss));
    if (p && !marked.has(String(p.v))) {
      const best = ai.cands.some((c) => c.best && String(c.v) === String(p.v));
      put(p.v, 10 + (best ? 9 : p.loss === null ? 0 : quality(p.loss)), 'joué' + (p.loss === null ? '' : `\n${fmtLoss(p.loss)}`));
    }
    if (ai.last && quality(ai.last.loss) >= 4) put(ai.last.v, 20 + quality(ai.last.loss), fmtLoss(ai.last.loss));
    return m;
  }, [view, preview]);

  // territoire : rien sur une pierre qui reste à son propriétaire, un carré sur une pierre morte
  const paintMap = useMemo(() => {
    const own = view.show.territory && !preview ? ai?.ownership : null;
    if (!own) return undefined;
    return view.signMap.map((row, y) => row.map((s, x) => {
      const o = own[y * N + x];
      return Math.abs(o) < 0.2 || s === Math.sign(o) ? 0 : o;
    }));
  }, [view, preview]);

  const markerMap = useMemo(() => {
    const m = grid<Marker | null>(null);
    if (view.lastMove) m[view.lastMove[1]][view.lastMove[0]] = { type: 'point' };
    for (const k of view.markers) m[k.v[1]][k.v[0]] = { type: k.type, label: k.label ?? null };
    return m;
  }, [view]);
  const selected = view.selected ? [view.selected] : [];

  return (
    <div class={'goban-box' + (view.essai ? ' essai' : '')} ref={box}>
      <BoundedGoban
        maxWidth={size.w}
        maxHeight={size.h}
        maxVertexSize={120}
        showCoordinates
        style={COORDS_BOTTOM_LEFT}
        signMap={preview?.signMap ?? view.signMap}
        markerMap={preview?.markers ?? markerMap}
        dimmedVertices={preview?.stones}
        heatMap={heatMap}
        paintMap={paintMap}
        onVertexMouseEnter={(_e, v) => setHover(String(v))}
        onVertexMouseLeave={() => setHover(null)}
        selectedVertices={selected}
        fuzzyStonePlacement={false}
        animateStonePlacement={false}
        onVertexClick={(_e, v) => send({ type: 'click', v })}
      />
    </div>
  );
}

/** Coordonnées à gauche et en bas seulement : les pistes du haut et de droite gardent une
 *  marge fine (les pierres du bord ne touchent pas le cadre), le reste va à la grille. */
const COORDS_BOTTOM_LEFT = { gridTemplateRows: '.3em 1fr 1em', gridTemplateColumns: '1em 1fr .3em' };

/** Infos de partie, navigation et courbe : sous le chat. */
function Controls({ view }: { view: ViewState }) {
  const g = view.game, cur = view.cursor;
  const nav = (dir: NavDir) => () => send({ type: 'nav', dir });
  const userName = g.userColor === 'B' ? g.black : g.userColor === 'W' ? g.white : null;
  return (
    <div class="controls">
      <div class="info">
        <span><span class="stone b" />{g.black}</span>
        <span><span class="stone w" />{g.white}</span>
        <span class="muted">{g.result} · komi {g.komi}</span>
        <span class="grow" />
        <span class="muted">prisonniers ●{view.captures.B} ○{view.captures.W}</span>
      </div>
      <div class="info">
        <span>coup <b>{view.n}</b>/{g.total}{cur && <> · <b>{cur.rev}.{cur.step}</b>/{cur.end} ({cur.owner === 'user' ? 'essai' : 'coach'})</>}</span>
        <span>trait <span class={'stone ' + (view.toPlay === 'B' ? 'b' : 'w')} /></span>
        <span class="grow" />
        {view.show.ai && view.ai?.last && quality(view.ai.last.loss) >= 4 && <span class={`q q${quality(view.ai.last.loss)}`}>{QUALITY_NAMES[quality(view.ai.last.loss)]} {fmtLoss(view.ai.last.loss)}</span>}
        {view.analysisProgress === 1 && view.show.ai && view.ai && !view.ai.ready && <span class="muted">KataGo réfléchit…</span>}
        {view.analysisProgress < 1 && <span class="muted">analyse {Math.round(view.analysisProgress * 100)} %</span>}
      </div>
      <div class="nav">
        <button title="Début (Origine)" onClick={nav('start')}>⏮</button>
        <button title="-10 (Maj+↑)" onClick={() => send({ type: 'goto', n: view.n - 10 })}>«</button>
        <button title="Précédent (↑)" onClick={() => move(view, 'up')}>◀</button>
        <MoveInput n={view.n} total={g.total} />
        <button title="Suivant (↓)" onClick={() => move(view, 'down')}>▶</button>
        <button title="+10 (Maj+↓)" onClick={() => send({ type: 'goto', n: view.n + 10 })}>»</button>
        <button title="Fin" onClick={nav('end')}>⏭</button>
        <span class="sep" />
        <label class={'toggle' + (view.essai ? ' on' : '')} title="Mode essai : un clic pose une pierre (sinon un clic montre un point au coach)">
          <input type="checkbox" checked={view.essai} onChange={(e) => send({ type: 'essai', on: (e.target as HTMLInputElement).checked })} /> Essai
        </label>
        <label class={'toggle' + (view.show.ai ? ' on' : '')} title={'Coups de KataGo, avec les points perdus.\nBleu : le meilleur ; vert : bon ; jaune : imprécision ; orange : erreur ; rouge : gaffe.\nSurvole un coup pour voir la suite prévue.'}>
          <input type="checkbox" checked={view.show.ai} onChange={(e) => send({ type: 'overlay', ai: (e.target as HTMLInputElement).checked })} /> Coups IA
        </label>
        <label class={'toggle' + (view.show.territory ? ' on' : '')} title="Territoire estimé par KataGo ; un carré sur une pierre : elle est morte">
          <input type="checkbox" checked={view.show.territory} onChange={(e) => send({ type: 'overlay', territory: (e.target as HTMLInputElement).checked })} /> Territoire
        </label>
      </div>
      {cur && (
        <div class="nav">
          {cur.canUndo && <button onClick={() => send({ type: 'undo' })}>Annuler un coup</button>}
          <button title="Échap" onClick={() => send({ type: 'back-to-game' })}>Retour à la partie</button>
          {view.markCount > 0 && <button onClick={() => send({ type: 'clear-marks' })}>Effacer les marques</button>}
        </div>
      )}
      <LeadCurve curve={view.curve} n={view.n} who={userName ?? 'Noir'} moments={view.moments} />
    </div>
  );
}

function MoveInput({ n, total }: { n: number; total: number }) {
  const [v, setV] = useState(String(n));
  useEffect(() => setV(String(n)), [n]);
  return (
    <input class="move-input" value={v} onInput={(e) => setV((e.target as HTMLInputElement).value)}
      onKeyDown={(e) => { if (e.key === 'Enter') send({ type: 'goto', n: Math.max(0, Math.min(total, parseInt(v, 10) || 0)) }); }} />
  );
}

function LeadCurve({ curve, n, who, moments }: { curve: (number | null)[]; n: number; who: string; moments: ViewState['moments'] }) {
  const W = 1000, H = 90;
  const [hover, setHover] = useState<number | null>(null);
  if (!curve.length) return <div class="curve empty-curve">courbe d'avance : analyse en attente…</div>;
  const vals = curve.filter((x): x is number => x !== null);
  const maxAbs = Math.max(10, ...vals.map(Math.abs));
  const x = (i: number) => (i / Math.max(1, curve.length - 1)) * W;
  const y = (v: number) => H / 2 - (v / maxAbs) * (H / 2 - 4);
  let d = '';
  let first = -1, lastI = -1;
  curve.forEach((v, i) => {
    if (v === null) return;
    if (first < 0) first = i;
    lastI = i;
    d += `${d ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
  });
  const area = d ? `${d}L${x(lastI)},${H / 2}L${x(first)},${H / 2}Z` : '';
  const pick = (e: MouseEvent) => {
    const r = (e.currentTarget as SVGElement).getBoundingClientRect();
    return Math.round(((e.clientX - r.left) / r.width) * (curve.length - 1));
  };
  const hv = hover !== null ? curve[hover] : null;
  return (
    <div class="curve">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none"
        onClick={(e) => send({ type: 'goto', n: pick(e) })}
        onMouseMove={(e) => setHover(pick(e))} onMouseLeave={() => setHover(null)}>
        <defs>
          <clipPath id="above"><rect x="0" y="0" width={W} height={H / 2} /></clipPath>
          <clipPath id="below"><rect x="0" y={H / 2} width={W} height={H / 2} /></clipPath>
        </defs>
        <path d={area} class="area-pos" clip-path="url(#above)" />
        <path d={area} class="area-neg" clip-path="url(#below)" />
        <line x1="0" x2={W} y1={H / 2} y2={H / 2} class="axis" />
        {moments.map((m) => <line x1={x(m.n)} x2={x(m.n)} y1="0" y2={H} class="moment-line" />)}
        <path d={d} class="line" />
        <line x1={x(n)} x2={x(n)} y1="0" y2={H} class="cursor" />
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1="0" y2={H} class="hover" />}
      </svg>
      <div class="curve-label">
        {hover !== null ? `coup ${hover} · ${who} ${hv === null ? '?' : (hv > 0 ? '+' : '') + hv}` : `avance de ${who} (au-dessus : devant)`}
      </div>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
