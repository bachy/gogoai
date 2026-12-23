// État de la revue : partie ouverte, arbre des variantes, position affichée. Pousse la vue au navigateur.
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import type Board from '@sabaki/go-board';
import { type Color, type Vertex, toGtp, other, sameV } from '../shared/coords.js';
import { type Game, type Move, boardsFor, play, toPlayAfter } from './game.js';
import type { GameAnalysis, TurnInfo } from './analysis.js';
import { aiView } from './overlay.js';
import type { KeyMoment } from './stats.js';
import { Tree, type Mark, type Pos } from './tree.js';
import { t } from '../shared/i18n.js';
import type { NavDir, Owner, ViewState } from '../shared/protocol.js';

export interface Position { board: Board; moves: Move[]; toPlay: Color; last: Move | null }

export class Session extends EventEmitter {
  game: Game | null = null;
  boards: Board[] = [];
  tree = new Tree();
  cur: Pos = { n: 0, rev: null, step: 0 };
  essai = false;
  /** Affichage de l'avis de KataGo sur le goban. */
  display = { ai: true, territory: false };
  /** Positions analysées à la demande (variantes, territoire), par suite de coups. */
  private live = new Map<string, { info: TurnInfo; ownership?: number[] }>();
  analysis: GameAnalysis | null = null;
  analysisProgress = 0;
  moments: KeyMoment[] = [];
  /** Points cliqués par l'utilisateur depuis son dernier message. */
  pendingPoints: Vertex[] = [];
  selected: Vertex | null = null;
  /** Dernière position montrée par le coach pendant sa réponse en cours. */
  coachRef: string | undefined;

  constructor(private treeDir?: string) { super(); }

  open(g: Game) {
    this.game = g;
    this.boards = boardsFor(g);
    this.tree = new Tree(this.treeDir && join(this.treeDir, `${g.id}.json`));
    this.cur = { n: g.moves.length, rev: null, step: 0 };
    this.analysis = null; this.analysisProgress = 0; this.moments = [];
    this.pendingPoints = []; this.selected = null; this.essai = false; this.live.clear();
    this.changed();
  }

  get total() { return this.game?.moves.length ?? 0; }
  get n() { return this.cur.n; }
  /** Référence de la position affichée : « 95 » ou « V2.3 ». */
  get ref() { return this.cur.rev ? `${this.cur.rev}.${this.cur.step}` : String(this.cur.n); }

  private moveTo(p: Pos) {
    this.cur = p;
    this.selected = null;
    this.changed();
  }

  goTo(n: number) {
    this.requireGame();
    this.moveTo({ n: Math.max(0, Math.min(this.total, n)), rev: null, step: 0 });
  }

  show(ref: string) {
    this.requireGame();
    const p = this.tree.parse(ref);
    if (p.rev) this.moveTo(p); else this.goTo(p.n);
  }

  /** Début ou fin de la branche affichée ; le début d'une variante est le coup d'où elle part. */
  nav(dir: NavDir) {
    if (!this.game) return;
    const { n, rev } = this.cur;
    if (!rev) this.goTo(dir === 'start' ? 0 : this.total);
    else if (dir === 'start') this.goTo(n);
    else this.moveTo({ n, rev, step: this.tree.end(this.tree.need(rev)) });
  }

  /** Plateau, coups depuis le début (pour KataGo), trait et dernier coup d'une position (défaut : affichée). */
  position(p: Pos = this.cur): Position {
    const g = this.requireGame();
    let board = this.boards[p.n];
    const moves = g.moves.slice(0, p.n);
    let toPlay = toPlayAfter(g, p.n);
    let last: Move | null = p.n ? g.moves[p.n - 1] : null;
    for (const m of p.rev ? this.tree.line(p.rev).slice(0, p.step) : []) {
      board = play(board, m.color, m.v).board;
      moves.push(m); last = m; toPlay = other(m.color);
    }
    return { board, moves, toPlay, last };
  }

  // ---------- avis de KataGo ----------

  keyOf(p: Pos): string { return this.position(p).moves.map((m) => m.color + (m.v ?? 'pass')).join(' '); }
  private onTrunk(p: Pos) { return !p.rev || p.step === 0; }

  infoAt(p: Pos): TurnInfo | null {
    return (this.onTrunk(p) ? this.analysis?.turns[p.n] : null) ?? this.live.get(this.keyOf(p))?.info ?? null;
  }
  ownershipAt(p: Pos): number[] | null { return this.live.get(this.keyOf(p))?.ownership ?? null; }

  remember(key: string, info: TurnInfo, ownership?: number[]) {
    this.live.set(key, { info, ownership: ownership?.map((x) => Math.round(x * 100) / 100) ?? this.live.get(key)?.ownership });
  }

  /** Coup suivant sur la branche affichée (la partie, ou la variante). */
  nextMove(): { move: Move; pos: Pos } | null {
    const { n, rev, step } = this.cur;
    const own = rev ? this.tree.line(rev)[step] : undefined;
    if (own) return { move: own, pos: { n, rev, step: step + 1 } };
    const move = this.onTrunk(this.cur) ? this.requireGame().moves[n] : undefined;
    return move ? { move, pos: { n: n + 1, rev: null, step: 0 } } : null;
  }

  /** Position d'avant le dernier coup. */
  before(p: Pos = this.cur): Pos | null {
    if (!this.onTrunk(p)) return { ...p, step: p.step - 1 };
    return p.n ? { n: p.n - 1, rev: null, step: 0 } : null;
  }

  /**
   * Joue des coups en variante, couleurs alternées, et les range dans l'arbre.
   * idea : idée du coach ; elle a sa propre branche, pour ne pas étiqueter ce qui précède.
   * from : 'game' (défaut : la position de partie dont part l'affichage), 'shown', ou une position.
   */
  playVariation(points: (Vertex | null)[], owner: Owner, opts: { from?: 'game' | 'shown' | Pos; firstColor?: Color; idea?: boolean } = {}) {
    this.requireGame();
    const from = opts.from ?? 'game';
    const start: Pos = typeof from === 'object' ? from : from === 'shown' || this.cur.step === 0 ? this.cur : { n: this.n, rev: null, step: 0 };
    let { board, toPlay } = this.position(start);
    if (opts.firstColor) toPlay = opts.firstColor;
    const captured: Vertex[] = [];
    const added: Move[] = [];
    for (const v of points) {
      let r;
      try { r = play(board, toPlay, v); } catch (e: any) {
        throw new Error(t('err.illegalAt', { n: added.length + 1, color: t(toPlay === 'B' ? 'black' : 'white'), point: toGtp(v, this.game!.size), msg: e.message }));
      }
      added.push({ color: toPlay, v });
      captured.push(...r.captured);
      board = r.board;
      toPlay = other(toPlay);
    }
    const known = new Set(this.tree.revs);
    const end = this.tree.add(start, added, owner, { child: opts.idea });
    const r = this.tree.need(end.rev!);
    if (opts.idea && !known.has(r)) r.idea = true;   // une suite déjà dans l'arbre garde son origine
    this.tree.save();
    this.moveTo(end);
    return { added, captured };
  }

  /** Le dernier coup affiché est-il un essai de l'utilisateur qu'on peut retirer sans casser l'arbre ? */
  private canUndo(): boolean {
    const { rev, step } = this.cur;
    const r = rev ? this.tree.get(rev) : undefined;
    return !!r && r.owner === 'user' && r.moves.length > 0 && step === this.tree.end(r)
      && !this.tree.children(r.id).some((c) => c.at === step);
  }

  undo() {
    if (!this.canUndo()) return;
    const r = this.tree.need(this.cur.rev!);
    delete r.marks[this.cur.step];
    r.moves.pop();
    const back: Pos = { ...this.cur, step: this.cur.step - 1 };
    if (!r.moves.length && !r.marks[0]?.length && !this.tree.children(r.id).length) {
      this.tree.remove(r.id);
      back.rev = r.parent;
      if (!r.parent) back.step = 0;
    }
    this.tree.save();
    this.moveTo(back);
  }

  backToGame() { this.goTo(this.n); }

  renameRev(id: string, title: string, by: Owner) {
    const r = this.tree.need(id);
    if (by === 'coach' && r.titleBy === 'user') return; // le titre choisi par l'utilisateur prime
    r.title = title.trim().slice(0, 80) || undefined;
    r.titleBy = r.title ? by : undefined;
    this.tree.save();
    this.changed();
  }

  deleteRev(id: string) {
    this.tree.need(id);
    this.tree.remove(id);
    this.tree.save();
    if (this.cur.rev && !this.tree.get(this.cur.rev)) this.goTo(this.n); else this.changed();
  }

  /** Numéro porté par chaque pierre de variante encore sur le plateau (clé « x,y »). */
  numbers(board: Board = this.position().board): Map<string, number> {
    const out = new Map<string, number>();
    if (!this.cur.rev) return out;
    this.tree.line(this.cur.rev).slice(0, this.cur.step).forEach((m, i) => {
      if (m.v && board.get(m.v) !== 0) out.set(m.v.join(','), i + 1);
    });
    return out;
  }

  get marks(): Mark[] { return this.tree.marksAt(this.cur); }

  /** Pose des marques sur la position affichée ; sur la partie, crée une variante sans coup (position annotée). */
  mark(marks: Mark[], owner: Owner, clear = false) {
    this.requireGame();
    const merged = new Map((clear ? [] : this.marks).map((m) => [m.v.join(','), m]));
    for (const m of marks) merged.set(m.v.join(','), m);
    const list = [...merged.values()];
    if (!this.cur.rev) {
      const key = JSON.stringify(list);
      const twin = this.tree.revs.find((r) => !r.parent && r.n === this.n && JSON.stringify(r.marks[0] ?? []) === key);
      this.cur = { n: this.n, rev: (twin ?? this.tree.createTop(this.n, owner)).id, step: 0 };
    }
    this.tree.setMarks(this.cur, list);
    this.tree.save();
    this.changed();
  }

  clearMarks() {
    if (!this.cur.rev) return;
    this.tree.setMarks(this.cur, []);
    const r = this.tree.need(this.cur.rev);
    if (!r.parent && !r.moves.length && !this.tree.children(r.id).length) return this.deleteRev(r.id); // plus rien à garder
    this.tree.save();
    this.changed();
  }

  /** Clic utilisateur. En mode essai : joue un coup ; sinon : sélectionne un point. */
  userClick(v: Vertex) {
    if (!this.game) return;
    if (this.essai) this.playVariation([v], 'user', { from: 'shown' });
    else {
      this.selected = sameV(this.selected, v) ? null : v;
      if (this.selected) this.pendingPoints.push(v);
      this.changed();
    }
  }

  fmtMoves(moves: Move[]) {
    return moves.map((m) => `${m.color} ${toGtp(m.v, this.game!.size)}`).join(', ');
  }

  /** Pour le coach : « move 95 » ou « move 95 · V2.3 (user's trial): B K5, W J2, B H2 ». */
  describePosition(): string {
    const { n, rev, step } = this.cur;
    if (!rev) return `move ${n}`;
    const r = this.tree.holder(rev, step);
    const moves = this.fmtMoves(this.tree.line(rev).slice(0, step));
    return `move ${n} · ${this.ref} (${r.owner === 'user' ? "user's trial" : 'coach'})${moves ? `: ${moves}` : ''}`;
  }

  /** Contexte joint au message : « [goban: move 124 · V2.1 (…): B H10 · point shown K12] ». */
  takeUserContext(): string {
    if (!this.game) return '';
    const parts = [this.describePosition()];
    const pts = this.pendingPoints.map((v) => toGtp(v, this.game!.size));
    if (pts.length) parts.push('point shown ' + [...new Set(pts)].join(' '));
    this.pendingPoints = [];
    return `[goban: ${parts.join(' · ')}]`;
  }

  requireGame(): Game {
    if (!this.game) throw new Error(t('err.noGame'));
    return this.game;
  }

  changed() { this.emit('view'); }

  view(): ViewState | null {
    const g = this.game;
    if (!g) return null;
    const { board, toPlay, last } = this.position();
    const marks = this.marks;
    const markers: ViewState['markers'] = [...marks];
    for (const [k, i] of this.numbers(board)) markers.push({ v: k.split(',').map(Number) as Vertex, type: 'label', label: String(i) });
    const { rev, step } = this.cur;
    const r = rev ? this.tree.need(rev) : null;
    const depth = (id: string | null): number => (id ? 1 + depth(this.tree.need(id).parent) : 0);
    const curve = this.analysis
      ? this.analysis.turns.map((x) => (x ? Math.round(x.lead * (g.userColor === 'W' ? -1 : 1) * 10) / 10 : null))
      : [];
    return {
      game: { id: g.id, black: g.black, white: g.white, result: g.result, userColor: g.userColor, total: g.moves.length, komi: g.komi, size: g.size },
      moves: g.moves.map((m) => ({ color: m.color, p: toGtp(m.v, g.size) })),
      n: this.n,
      cursor: r ? { rev: r.id, step, end: this.tree.end(r), owner: this.tree.holder(r.id, step).owner, canUndo: this.canUndo() } : null,
      tree: this.tree.ordered().map((x) => ({
        id: x.id, parent: x.parent, depth: depth(x.parent), n: x.n, at: x.at, owner: x.owner, title: x.title, idea: x.idea,
        start: !x.parent && (!x.moves.length || !!x.marks[0]?.length || this.tree.children(x.id).some((c) => c.at === 0)),
        moves: x.moves.map((m) => ({ color: m.color, p: toGtp(m.v, g.size) })),
      })),
      signMap: board.signMap,
      markers,
      markCount: marks.length,
      lastMove: last?.v ?? null,
      toPlay,
      captures: { B: board.getCaptures(1), W: board.getCaptures(-1) },
      curve,
      analysisProgress: this.analysisProgress,
      moments: this.moments.map((m) => ({ n: m.n, label: m.streak ? `${m.streak.from}-${m.streak.to} ${m.streak.points.join('/')}` : `${m.n} ${m.move}`, loss: m.streak ? m.streak.loss : m.loss })),
      show: this.display,
      ai: this.display.ai || this.display.territory ? aiView(this) : null,
      essai: this.essai,
      selected: this.selected,
    };
  }
}
