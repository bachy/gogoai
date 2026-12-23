import { render } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BoundedGoban, type Marker } from '@sabaki/shudan';
import '@sabaki/shudan/css/goban.css';
import './style.css';
import type { ChatInfo, ChatItem, ClientMsg, CoachEngine, LibraryState, NavDir, ServerMsg, ViewState } from '../shared/protocol.js';
import { author, ENGINE_NAME, mentions } from '../shared/route.js';
import { findRefs, qualify, type RefHit } from '../shared/refs.js';
import { fmtLoss, quality } from '../shared/quality.js';
import { fromGtp, signOf, type Color, type Sign, type Vertex } from '../shared/coords.js';
import { currentNode, graph, neighbour, type Dir } from '../shared/graph.js';
import { TreePanel } from './tree.js';
import { type SaveResult, SettingsPanel } from './settings.js';
import type { SettingsState } from '../shared/settings.js';
import { DEFAULT_LANG, getLang, hasKey, isLang, resultText, setLang, shortDate, t } from '../shared/i18n.js';

// langue de la dernière visite, avant même que le serveur ne réponde
function applyLang(l: unknown) {
  setLang(isLang(l) ? l : DEFAULT_LANG);
  document.documentElement.lang = getLang();
  localStorage.setItem('gogoai-lang', getLang());
}
applyLang(localStorage.getItem('gogoai-lang'));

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
function renderText(text: string, labels: Record<string, string>, target: (h: RefHit, id: string | undefined) => string | null) {
  const esc = escHtml(text);
  const escLabels = new Map(Object.entries(labels).map(([l, id]) => [escHtml(l), id]));
  let html = '', at = 0;
  for (const h of findRefs(esc, escLabels.keys())) {
    const label = esc.slice(h.index, h.index + h.length);
    const to = target(h, h.game ? escLabels.get(h.game) : undefined);
    html += esc.slice(at, h.index) + (to
      ? `<button class="ref" data-ref="${escHtml(to)}" title="${escHtml(t('chat.showPosition'))}">${label}</button>`
      : label);
    at = h.index + h.length;
  }
  html = (html + esc.slice(at))
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br>');
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}
const refLabel = (ref: string) => (/^\d/.test(ref) ? `${t('ref.move')} ${ref}` : ref);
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
  const [settings, setSettings] = useState<SettingsState | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [saveResult, setSaveResult] = useState<SaveResult | null>(null);
  const [listMode, setListMode] = useState(false);   // liste des parties à la place du chat et de l'arbre

  useEffect(() => {
    const l: Listener = (m) => {
      switch (m.type) {
        case 'view': setView(m.view); break;
        case 'settings':
          applyLang(m.settings.values.language);
          setSettings((old) => { if (!old && m.settings.setup) setShowSettings(true); return m.settings; });   // premier lancement
          break;
        case 'settings-saved': setSaveResult({ errors: m.errors, restarting: m.restarting }); break;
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

  const openSettings = () => { setSaveResult(null); setShowSettings(true); };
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
            <span class={'dot ' + (up ? 'on' : 'off')} title={t(up ? 'connected' : 'disconnected')} />
            <span class="grow" />
            <KataGoBadge library={library} settings={settings} onClick={() => showList(true)} onError={openSettings} />
            <button class="icon" title={t('settings')} aria-label={t('settings')} disabled={!settings} onClick={openSettings}>⚙</button>
          </div>
          <nav class="tabs">
            <button class={'tab' + (!listMode && !general ? ' active' : '')} disabled={!gameTab}
              title={t('tab.game.title')} onClick={() => toChat(false)}>{t('tab.game', { label: gameTab ?? '' })}</button>
            <button class={'tab' + (!listMode && general ? ' active' : '')}
              title={t('tab.general.title')} onClick={() => toChat(true)}>{t('tab.general')}</button>
            <button class={'tab' + (listMode ? ' active' : '')}
              title={t('tab.games.title')} onClick={() => showList(true)}>{t('tab.games')}{library ? ` (${library.games.length})` : ''}</button>
            <span class="grow" />
            {!listMode && chatInfo && (
              <button class="icon" title={t('chat.clear')}
                onClick={() => confirm(general ? t('chat.clear.general') : t('chat.clear.game', { label: chatInfo.label })) && send({ type: 'new-chat' })}>🗑</button>
            )}
          </nav>
        </header>
        {listMode
          ? <GamesView library={library} hasUser={!settings?.setup} view={view} onOpen={(id) => { send({ type: 'open-game', id }); setListMode(false); }} />
          : <Chat items={chat} busy={busy} view={view} labels={labels} />}
        {statusMsg && <div class={'status ' + (statusMsg.level ?? '')} onClick={() => setStatus(null)}>{statusMsg.text}</div>}
        {!listMode && <Composer busy={busy} hasGame={!!view} addressee={addressee} />}
        {!listMode && view && <Controls view={view} />}
      </section>
      {!listMode && view && <TreePanel view={view} send={send} />}
      <section class="right">
        {view ? <Board view={view} /> : <Empty onOpen={() => showList(true)} />}
      </section>
      {showSettings && settings && (
        <SettingsPanel state={settings} busy={!!busy} result={saveResult} onClose={() => setShowSettings(false)}
          onSave={(values) => { setSaveResult(null); send({ type: 'save-settings', values }); }} />
      )}
    </div>
  );
}

/** État de l'analyse de fond, en haut à droite ; un clic ouvre la liste des parties. */
function KataGoBadge({ library, settings, onClick, onError }: { library: LibraryState | null; settings: SettingsState | null; onClick: () => void; onError: () => void }) {
  if (settings?.katago.state === 'error') return <button class="katago failed" onClick={onError} title={t('kata.error', { msg: settings.katago.error ?? '' })}>⚠ KataGo</button>;
  if (!library) return null;
  const running = library.games.find((g) => g.id === library.running);
  const pct = library.total ? library.done / library.total : 0;
  const state = !library.auto ? t('kata.autoOff') : library.paused ? t('kata.paused') : running ? `${Math.round(running.progress * 100)} % · ${running.label}` : library.done === library.total ? t('kata.upToDate') : '';
  return (
    <button class={'katago' + (library.paused || !library.auto ? ' paused' : running ? ' busy' : '')} onClick={onClick}
      title={`${t('kata.title', { done: library.done, total: library.total })}${state ? ` · ${state}` : ''}`}>
      <span class="label">KataGo {library.done}/{library.total}</span>
      <span class="meter"><span style={{ width: `${Math.round(pct * 100)}%` }} /></span>
      {state && <span class="state">{state}</span>}
    </button>
  );
}

function Empty({ onOpen }: { onOpen: () => void }) {
  return <div class="empty"><p>{t('empty.none')}</p><button onClick={onOpen}>{t('empty.choose')}</button><p class="hint">{t('empty.hint')}</p></div>;
}

const ANALYSIS_MARK = { done: '✓', running: '', queued: '·', skipped: '–', off: '' };

/** Liste de toutes les parties : prend la place du chat et de l'arbre. */
function GamesView({ library, hasUser, view, onOpen }: { library: LibraryState | null; hasUser: boolean; view: ViewState | null; onOpen: (id: string) => void }) {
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
          <div class="title">{t('games.moments')} · {library?.games.find((g) => g.id === view.game.id)?.label ?? view.game.id}</div>
          {view.moments.map((m) => (
            <button class="moment" onClick={() => send({ type: 'goto', n: Math.max(0, m.n - 1) })}>
              {m.label} <span class="loss">-{Math.round(m.loss)}</span>
            </button>
          ))}
        </div>
      )}
      <div class="toolbar">
        <input class="search" placeholder={t('games.filter')} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        <label class="check"><input type="checkbox" checked={onlyDone} onChange={(e) => setOnlyDone((e.target as HTMLInputElement).checked)} /> {t('games.onlyDone')}</label>
        <span class="grow" />
        <button title={t('games.sync.title')} disabled={!hasUser || library?.syncing} onClick={() => send({ type: 'library-sync' })}>
          {library?.syncing ? t('games.syncing') : t('games.sync')}
        </button>
      </div>
      {library && (
        <div class="lib-status">
          <span>{t('games.background', { done: library.done, total: library.total, size: library.size })}
            {!library.auto ? ` · ${t('kata.autoOff')}` : library.paused ? ` · ${t('kata.paused')}` : running ? ` · ${t('games.running', { label: running.label, pct: Math.round(running.progress * 100) })}` : ''}</span>
          {library.auto && <button onClick={() => send({ type: 'library-pause', paused: !library.paused })}>{library.paused ? t('games.resume') : t('games.pause')}</button>}
        </div>
      )}
      <div class="game head"><span /><span>{t('games.opponent')}</span><span /><span>{t('games.result')}</span><span>{t('games.date')}</span><span>{t('games.analysis')}</span></div>
      <div class="list">
        {!library && <div class="hint">{t('games.loading')}</div>}
        {library && !games.length && <div class="hint">{!hasUser ? t('games.noUser') : library.syncing ? t('games.syncing') : t('games.none')}</div>}
        {games.map((g) => {
          const opp = g.userColor === 'B' ? g.white : g.black;
          return (
            <button class={'game' + (view?.game.id === g.id ? ' current' : '')} onClick={() => onOpen(g.id)} title={`${g.label} · id ${g.id}`}>
              <span class={'res ' + (g.userWon ? 'won' : g.userWon === false ? 'lost' : '')}>{g.userWon ? t('games.won') : g.userWon === false ? t('games.lost') : '·'}</span>
              <span class="opp">{opp}</span>
              <span class="col" title={g.userColor === 'B' ? t('games.youBlack') : g.userColor === 'W' ? t('games.youWhite') : ''}>{g.userColor === 'B' ? '●' : g.userColor === 'W' ? '○' : ''}</span>
              <span class="r">{g.size !== 19 ? `${g.size}×${g.size} · ` : ''}{resultText(g.result)}</span>
              <span class="d">{shortDate(g.ended)}</span>
              <span class={'an ' + g.analysis} title={t(`an.${g.analysis}`)}>{g.analysis === 'running' ? `${Math.round(g.progress * 100)} %` : ANALYSIS_MARK[g.analysis]}</span>
            </button>
          );
        })}
      </div>
      <form class="byid" onSubmit={(e) => { e.preventDefault(); if (id.trim()) onOpen(id.trim().replace(/\D+/g, '')); }}>
        <input placeholder={t('games.byId')} value={id} onInput={(e) => setId((e.target as HTMLInputElement).value)} />
        <button>{t('games.open')}</button>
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
      {items.length === 0 && <div class="hint center">{t('chat.empty')}</div>}
      {items.map((it, i) => {
        if (it.role === 'tool') return <div class={'msg tool ' + author(it)} title={it.text}>{toolText(it.text)}</div>;
        const to = it.ref && target(it.ref, it.game);
        const away = it.game && it.game !== view?.game.id;
        const at = to && <button class="at" data-ref={to} title={t('chat.backTo')}>↪ {away ? `${gameLabel(labels, it.game!)} ` : ''}{refLabel(it.ref!)}</button>;
        if (it.role === 'user') return (
          <div class="msg user">
            {it.to && <span class="to">→ {it.to.map((e) => ENGINE_NAME[e]).join(` ${t('and')} `)}</span>}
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

/** « go_to_move n=36 » → « go to move n=36 », dans la langue de l'interface. */
function toolText(s: string): string {
  const [name, ...rest] = s.split(' ');
  const k = `tool.${name}`;
  return hasKey(k) ? [t(k), ...rest].join(' ') : s;
}

/** Le nom du coach s'affiche à chaque changement d'interlocuteur. */
function newSpeaker(items: ChatItem[], i: number): boolean {
  for (let k = i - 1; k >= 0; k--) {
    if (items[k].role === 'user') return true;
    if (items[k].role === 'assistant') return author(items[k]) !== author(items[i]);
  }
  return true;
}

type Target = CoachEngine | 'all';
const TARGETS: Target[] = ['claude', 'vibe', 'all'];
/** Mot à écrire après @ ; le serveur comprend « all » dans toutes les langues de l'interface. */
const mention = (o: Target) => (o === 'all' ? t('mention.all') : o);
const targetName = (o: Target) => (o === 'all' ? `Claude ${t('and')} Vibe` : ENGINE_NAME[o]);

/** Mot « @… » en cours de frappe juste avant le curseur. */
function mentionAt(text: string, caret: number): { start: number; options: Target[] } | null {
  const m = /(^|\s)@(\w*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  const q = m[2].toLowerCase();
  const options = TARGETS.filter((o) => mention(o).startsWith(q) && mention(o) !== q);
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
  const shown: CoachEngine[] = mentioned ? cited : chosen === 'all' ? ['claude', 'vibe'] : [chosen];

  const submit = () => {
    const msg = text.trim();
    if (!msg || busy) return;
    // destinataire choisi d'un clic : ajouté en mention si le message n'en a pas
    send({ type: 'chat', text: !mentioned && target && target !== addressee ? `@${mention(target)} ${msg}` : msg });
    setText(''); setMenu(null); setTarget(null);
  };
  const cycle = () => {
    setTarget(TARGETS[(TARGETS.indexOf(chosen) + 1) % TARGETS.length]);
    area.current?.focus();
  };
  const pick = (o: Target) => {
    if (!menu) return;
    const caret = area.current?.selectionStart ?? text.length;
    const next = text.slice(0, menu.start) + `@${mention(o)} ` + text.slice(caret);
    setText(next); setMenu(null);
    const pos = menu.start + mention(o).length + 2;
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
                @{mention(o)} <span class="muted">{targetName(o)}</span>
              </button>
            ))}
          </div>
        )}
        <button class="dest" onClick={cycle} disabled={mentioned} title={mentioned ? t('composer.dest.fixed') : t('composer.dest')}>
          → {shown.map((e, k) => <>{k > 0 && '+'}<span class={'name ' + e}>{ENGINE_NAME[e]}</span></>)}
        </button>
        <textarea
          ref={area}
          value={text}
          placeholder={t(hasGame ? 'composer.placeholder' : 'composer.placeholder.empty')}
          onInput={onInput}
          onKeyDown={onKeyDown}
          onBlur={() => setMenu(null)}
          rows={3}
        />
      </div>
      {busy ? <button class="stop" onClick={() => send({ type: 'stop' })}>{t('composer.stop')}</button> : <button onClick={submit} disabled={!text.trim()}>{t('composer.send')}</button>}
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

  // mode essai : la pierre qu'un clic poserait, en transparence
  const trial = useMemo(() => {
    const v = view.essai && hover ? hover.split(',').map(Number) as Vertex : null;
    if (!v || view.signMap[v[1]]?.[v[0]] !== 0) return null;
    const signMap = view.signMap.map((r) => [...r]);
    signMap[v[1]][v[0]] = signOf(view.toPlay) as Sign;
    return { signMap, v };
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
      put(p.v, 10 + (best ? 9 : p.loss === null ? 0 : quality(p.loss)), t('board.played') + (p.loss === null ? '' : `\n${fmtLoss(p.loss)}`));
    }
    if (ai.last && quality(ai.last.loss) >= 4) put(ai.last.v, 20 + quality(ai.last.loss), fmtLoss(ai.last.loss));
    if (trial) m[trial.v[1]][trial.v[0]] = null;   // la pierre survolée remplace l'étiquette
    return m;
  }, [view, preview, trial]);
  // coup joué ensuite : sa couleur, lue par style.css
  const playedMap = useMemo(() => {
    const m = grid<{ sign: Sign } | null>(null), p = view.show.ai && !preview ? ai?.played : null;
    if (p) m[p.v[1]][p.v[0]] = { sign: signOf(view.toPlay) as Sign };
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
        signMap={preview?.signMap ?? trial?.signMap ?? view.signMap}
        markerMap={preview?.markers ?? markerMap}
        dimmedVertices={preview?.stones ?? (trial ? [trial.v] : undefined)}
        ghostStoneMap={playedMap}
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
        <span class="muted">{resultText(g.result)} · komi {g.komi}</span>
        <span class="grow" />
        <span class="muted">{t('ctl.prisoners')} ●{view.captures.B} ○{view.captures.W}</span>
      </div>
      <div class="info">
        <span>{t('ctl.move')} <b>{view.n}</b>/{g.total}{cur && <> · <b>{cur.rev}.{cur.step}</b>/{cur.end} ({t(cur.owner === 'user' ? 'trial' : 'coach')})</>}</span>
        <span>{t('ctl.toPlay')} <span class={'stone ' + (view.toPlay === 'B' ? 'b' : 'w')} /></span>
        <span class="grow" />
        {view.show.ai && view.ai?.last && quality(view.ai.last.loss) >= 4 && <span class={`q q${quality(view.ai.last.loss)}`}>{t(`quality.${quality(view.ai.last.loss)}`)} {fmtLoss(view.ai.last.loss)}</span>}
        {view.analysisProgress === 1 && view.show.ai && view.ai && !view.ai.ready && <span class="muted">{t('kata.thinking')}</span>}
        {view.analysisProgress < 1 && <span class="muted">{t('ctl.analysis', { pct: Math.round(view.analysisProgress * 100) })}</span>}
      </div>
      <div class="nav">
        <button title={t('ctl.start')} onClick={nav('start')}>⏮</button>
        <button title={t('ctl.back10')} onClick={() => send({ type: 'goto', n: view.n - 10 })}>«</button>
        <button title={t('ctl.prev')} onClick={() => move(view, 'up')}>◀</button>
        <MoveInput n={view.n} total={g.total} />
        <button title={t('ctl.next')} onClick={() => move(view, 'down')}>▶</button>
        <button title={t('ctl.fwd10')} onClick={() => send({ type: 'goto', n: view.n + 10 })}>»</button>
        <button title={t('ctl.end')} onClick={nav('end')}>⏭</button>
        <span class="sep" />
        <label class={'toggle' + (view.essai ? ' on' : '')} title={t('ctl.trial.title')}>
          <input type="checkbox" checked={view.essai} onChange={(e) => send({ type: 'essai', on: (e.target as HTMLInputElement).checked })} /> {t('ctl.trial')}
        </label>
        <label class={'toggle' + (view.show.ai ? ' on' : '')} title={t('ctl.ai.title')}>
          <input type="checkbox" checked={view.show.ai} onChange={(e) => send({ type: 'overlay', ai: (e.target as HTMLInputElement).checked })} /> {t('ctl.ai')}
        </label>
        <label class={'toggle' + (view.show.territory ? ' on' : '')} title={t('ctl.territory.title')}>
          <input type="checkbox" checked={view.show.territory} onChange={(e) => send({ type: 'overlay', territory: (e.target as HTMLInputElement).checked })} /> {t('ctl.territory')}
        </label>
      </div>
      {cur && (
        <div class="nav">
          {cur.canUndo && <button onClick={() => send({ type: 'undo' })}>{t('ctl.undo')}</button>}
          <button title={t('ctl.backToGame.title')} onClick={() => send({ type: 'back-to-game' })}>{t('ctl.backToGame')}</button>
          {view.markCount > 0 && <button onClick={() => send({ type: 'clear-marks' })}>{t('ctl.clearMarks')}</button>}
        </div>
      )}
      <LeadCurve curve={view.curve} n={view.n} who={userName ?? t('black')} moments={view.moments} />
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
  if (!curve.length) return <div class="curve empty-curve">{t('curve.waiting')}</div>;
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
        {hover !== null ? t('curve.at', { n: hover, who, lead: hv === null ? '?' : (hv > 0 ? '+' : '') + hv }) : t('curve.lead', { who })}
      </div>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
