// Bibliothèque des parties de l'utilisateur : index OGS sur disque, étiquettes pour le chat,
// analyse KataGo de fond de toutes les parties 19×19 (de la plus récente à la plus ancienne),
// relevé périodique des nouvelles parties OGS (une nouvelle partie passe devant les autres).
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { colorName } from '../shared/coords.js';
import type { GameItem, LibraryState } from '../shared/protocol.js';
import { type Game, parseSgf } from './game.js';
import type { AnalysisStore } from './analysis.js';
import { type GameListItem, type Ogs, OgsError } from './ogs.js';
import { shortDate, t } from '../shared/i18n.js';

/** Parties à analyser d'office : les nouvelles (arrivées après le premier relevé OGS), les anciennes. */
export interface AutoAnalysis { new: boolean; old: boolean }

export interface LibraryOptions {
  user: string;
  visits: number;          // visites par tour de l'analyse de fond
  model: string;           // modèle KataGo : une analyse faite avec un autre ne compte pas
  minMoves: number;
  size: number;            // seules les parties de cette taille sont analysées
  pollMinutes: number;     // 0 : pas de relevé automatique
  auto: AutoAnalysis;
  ready?: Promise<void>;   // KataGo prêt ; en échec, pas d'analyse de fond
  isOpen: (id: string) => boolean;   // partie affichée : jamais interrompue
}

interface Meta { moves?: number; skip?: string; done?: string; new?: true }
interface Saved { user?: string; complete: boolean; paused: boolean; lastSync: string | null; games: GameListItem[]; meta: Record<string, Meta> }

export class Library extends EventEmitter {
  private games: GameListItem[] = [];          // de la plus récente à la plus ancienne
  private meta: Record<string, Meta> = {};
  private complete = false;                    // le premier relevé complet est allé jusqu'au bout
  paused = false;
  private lastSync: string | null = null;
  private syncing = false;
  private working = false;
  private running: { id: string; progress: number } | null = null;
  private preempt = false;                     // une nouvelle partie attend : céder la place (ou la partie en cours n'est plus à analyser)
  private labelsById = new Map<string, string>();
  private idsByLabel = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private lastEmit = 0;
  private emitTimer: NodeJS.Timeout | null = null;

  constructor(private file: string, private ogs: Pick<Ogs, 'listSince' | 'sgf'>, private store: AnalysisStore, private o: LibraryOptions) {
    super();
    if (existsSync(file)) {
      const s = JSON.parse(readFileSync(file, 'utf8')) as Saved;
      // index d'un autre compte OGS : on repart de zéro (les analyses déjà faites sont retrouvées sur disque)
      if (s.user === undefined || s.user === o.user) this.load(s);
      else this.paused = !!s.paused;
    }
    this.relabel();
  }

  private load(s: Saved) {
      this.games = s.games ?? []; this.meta = s.meta ?? {}; this.complete = !!s.complete;
      this.paused = !!s.paused; this.lastSync = s.lastSync ?? null;
  }

  /** Premier relevé, analyse de fond, puis relevé toutes les pollMinutes. */
  start() {
    this.sync().catch(() => {}).finally(() => this.work());
    if (this.o.pollMinutes > 0) this.timer = setInterval(() => this.sync().catch(() => {}), this.o.pollMinutes * 60_000);
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; this.paused = true; }

  // ---------- index et étiquettes ----------

  list(): GameListItem[] { return this.games; }
  get(id: string): GameListItem | undefined { return this.games.find((g) => g.id === id); }
  label(id: string): string | undefined { return this.labelsById.get(id); }
  labels(): Record<string, string> { return Object.fromEntries(this.idsByLabel); }

  /** id d'une partie à partir de son id, de son étiquette, ou du nom de l'adversaire s'il n'y a qu'une partie contre lui. */
  resolve(s: string): string {
    const q = s.trim();
    if (/^\d+$/.test(q)) return q;
    const exact = this.idsByLabel.get(q);
    if (exact) return exact;
    const low = q.toLowerCase();
    for (const [l, id] of this.idsByLabel) if (l.toLowerCase() === low) return id;
    const vs = this.games.filter((g) => opponent(g)?.toLowerCase() === low);
    if (vs.length === 1) return vs[0].id;
    if (vs.length > 1) throw new Error(`several games against ${q}: ${vs.slice(0, 8).map((g) => this.label(g.id)).join(', ')}${vs.length > 8 ? '…' : ''}`);
    throw new Error(`unknown game: "${q}" (OGS id or label from list_games)`);
  }

  /** Étiquette : l'adversaire ; s'il revient, plus la date ; plus (2), (3)… le même jour. */
  relabel() {
    this.labelsById.clear(); this.idsByLabel.clear();
    const byOpp = new Map<string, GameListItem[]>();
    for (const g of this.games) {
      const opp = opponent(g) ?? `${g.black}-${g.white}`;
      byOpp.set(opp, [...(byOpp.get(opp) ?? []), g]);
    }
    for (const [opp, gs] of byOpp) {
      if (gs.length === 1) { this.setLabel(gs[0].id, opp); continue; }
      const byDay = new Map<string, GameListItem[]>();
      for (const g of gs) { const d = shortDate(g.ended); byDay.set(d, [...(byDay.get(d) ?? []), g]); }
      for (const [d, same] of byDay) {
        const chrono = [...same].sort((a, b) => a.ended.localeCompare(b.ended));
        chrono.forEach((g, i) => this.setLabel(g.id, `${opp} ${d}${chrono.length > 1 ? ` (${i + 1})` : ''}`));
      }
    }
  }
  private setLabel(id: string, l: string) { this.labelsById.set(id, l); this.idsByLabel.set(l, id); }

  // ---------- relevé OGS ----------

  /** Ajoute les parties terminées depuis le dernier relevé ; renvoie le nombre de nouvelles. */
  async sync(): Promise<number> {
    if (this.syncing) return 0;
    this.syncing = true; this.changed(true);
    try {
      const known = new Set(this.games.map((g) => g.id));
      const first = !this.complete || !known.size;
      const fresh = (await this.ogs.listSince(this.complete ? known : new Set(), { pause: 500 })).filter((g) => !known.has(g.id));
      const wasComplete = this.complete;
      this.complete = true;
      this.lastSync = new Date().toISOString();
      if (fresh.length) {
        if (wasComplete) for (const g of fresh) this.meta[g.id] = { ...this.meta[g.id], new: true };
        this.games = [...fresh, ...this.games].sort((a, b) => b.ended.localeCompare(a.ended));
        this.relabel();
        if (this.running && this.next()?.id !== this.running.id) this.preempt = true;   // la nouvelle passe devant
      }
      if (fresh.length && !first) this.emit('news', fresh.map((g) => g.id));
      this.save();
      this.work();
      return fresh.length;
    } catch (e: any) {
      this.emit('log', `OGS sync: ${e?.message ?? e}`);
      throw e;
    } finally {
      this.syncing = false; this.changed(true);
    }
  }

  // ---------- analyse de fond ----------

  private analysedWith() { return `${this.o.model}|${this.o.visits}`; }
  isDone(id: string) { return this.meta[id]?.done === this.analysedWith(); }

  /** Pourquoi la partie n'est pas analysée (taille, utilisateur absent, trop courte, illisible), sinon null. */
  private skipReason(g: GameListItem): string | null {
    if (g.size !== this.o.size) return `${g.size}×${g.size}`;
    if (!g.userColor) return 'the user is not playing';
    return this.meta[g.id]?.skip ?? null;
  }

  /** Partie à analyser d'office, selon les réglages. */
  private wanted(g: GameListItem): boolean { return this.meta[g.id]?.new ? this.o.auto.new : this.o.auto.old; }

  /** Prochaine partie à analyser : la plus récente qui ne l'est pas encore. */
  private next(): GameListItem | undefined {
    return this.games.find((g) => this.wanted(g) && !this.skipReason(g) && !this.isDone(g.id));
  }

  setPaused(p: boolean) {
    this.paused = p; this.save(); this.changed(true);
    if (!p) this.work();
  }

  /** Réglages changés : la partie en cours s'arrête si elle n'est plus à analyser (ce qui est calculé est gardé). */
  setAuto(auto: AutoAnalysis) {
    this.o.auto = auto;
    if (this.running && this.next()?.id !== this.running.id) this.preempt = true;
    this.changed(true);
    this.work();
  }

  /** Partie analysée ailleurs (ouverte sur le goban) : la noter comme faite. */
  noteAnalysed(g: Game) {
    if (!this.get(g.id)) return;
    this.meta[g.id] = { ...this.meta[g.id], moves: g.moves.length, done: this.analysedWith() };
    this.save(); this.changed(true);
  }

  async work() {
    if (this.working) return;
    this.working = true;
    try {
      try { await this.o.ready; } catch { return; }
      while (!this.paused) {
        const it = this.next();
        if (!it) break;
        this.preempt = false;
        if (!(await this.analyse(it))) break;   // OGS injoignable : on réessaiera au prochain relevé
      }
    } finally {
      this.working = false; this.running = null; this.changed(true);
    }
  }

  /** Analyse une partie (ou constate qu'elle l'est) ; false si son SGF n'a pas pu être téléchargé. */
  private async analyse(it: GameListItem): Promise<boolean> {
    let game: Game;
    try {
      const text = await this.ogs.sgf(it.id);
      try { game = parseSgf(text, it.id, this.o.user); } catch { this.skip(it.id, 'unreadable'); return true; }
    } catch (e: any) {
      if (e instanceof OgsError && e.status >= 400 && e.status < 500 && e.status !== 429) { this.skip(it.id, 'unreadable'); return true; }
      this.emit('status', t('msg.backgroundFailed', { msg: e?.message ?? String(e) }));
      return false;
    }
    if (game.moves.length < this.o.minMoves) { this.skip(it.id, 'too short', game.moves.length); return true; }
    const done = () => { this.meta[it.id] = { ...this.meta[it.id], moves: game.moves.length, done: this.analysedWith() }; this.save(); };
    const a0 = this.store.peek(game, this.o.visits, false);
    if (a0 && this.store.progress(a0) === 1) { done(); return true; }
    this.running = { id: it.id, progress: this.store.progress(a0) };
    this.changed(true);
    try {
      const a = await this.store.ensure(game, this.o.visits, (x) => {
        if (this.running?.id === it.id) this.running.progress = this.store.progress(x);
        this.changed();
      }, () => (this.paused || this.preempt) && !this.o.isOpen(it.id));
      if (this.store.progress(a) === 1) done();
    } catch (e: any) {
      this.emit('status', t('msg.backgroundFailed', { msg: `${this.label(it.id) ?? it.id}: ${e?.message ?? e}` }));
      await new Promise((r) => setTimeout(r, 10_000));
    }
    this.running = null;
    return true;
  }

  private skip(id: string, why: string, moves?: number) {
    this.meta[id] = { ...this.meta[id], skip: why, ...(moves !== undefined ? { moves } : {}) };
    this.save(); this.changed(true);
  }

  // ---------- état ----------

  item(g: GameListItem): GameItem {
    const running = this.running?.id === g.id;
    return {
      id: g.id, black: g.black, white: g.white, result: g.result, ended: g.ended,
      userColor: g.userColor, userWon: g.userWon, size: g.size, label: this.label(g.id) ?? g.id,
      analysis: this.isDone(g.id) ? 'done' : this.skipReason(g) ? 'skipped' : running ? 'running' : this.wanted(g) ? 'queued' : 'off',
      progress: this.isDone(g.id) ? 1 : running ? this.running!.progress : 0,
    };
  }

  state(): LibraryState {
    const todo = this.games.filter((g) => !this.skipReason(g) && (this.wanted(g) || this.isDone(g.id)));
    return {
      games: this.games.map((g) => this.item(g)),
      done: todo.filter((g) => this.isDone(g.id)).length, total: todo.length,
      size: this.o.size, running: this.running?.id ?? null, paused: this.paused, auto: this.o.auto.new || this.o.auto.old, syncing: this.syncing, lastSync: this.lastSync,
    };
  }

  /** Une ligne par partie, pour le coach. */
  describe(g: GameListItem): string {
    const it = this.item(g);
    const res = g.userWon === null ? g.result : `${g.userWon ? 'won' : 'lost'} ${g.result}`;
    const an = it.analysis === 'done' ? 'analysed' : it.analysis === 'running' ? `analysis ${Math.round(it.progress * 100)}%`
      : it.analysis === 'queued' ? 'not analysed yet' : it.analysis === 'off' ? 'not analysed (automatic analysis is off for it; opening it analyses it)' : `not analysed (${this.skipReason(g)})`;
    return `${it.label} · id ${g.id} · ${g.userColor ? colorName(g.userColor) : '?'} · ${res} · ${g.ended.slice(0, 10)} · ${an}`;
  }

  /** Notifie un changement ; sans force, au plus une fois toutes les 2 s (progression). */
  private changed(force = false) {
    const fire = () => { this.lastEmit = Date.now(); this.emitTimer = null; this.emit('changed'); };
    if (force) { if (this.emitTimer) clearTimeout(this.emitTimer); fire(); return; }
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(fire, Math.max(0, 2000 - (Date.now() - this.lastEmit)));
  }

  private save() {
    const s: Saved = { user: this.o.user, complete: this.complete, paused: this.paused, lastSync: this.lastSync, games: this.games, meta: this.meta };
    writeFileSync(this.file, JSON.stringify(s));
  }
}

export function opponent(g: Pick<GameListItem, 'black' | 'white' | 'userColor'>): string | null {
  return g.userColor === 'B' ? g.white : g.userColor === 'W' ? g.black : null;
}
