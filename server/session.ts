// État de la revue : partie ouverte, arbre des variantes, position affichée. Pousse la vue au navigateur.
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import type Board from '@sabaki/go-board';
import { type Color, type Vertex, toGtp, other, sameV } from '../shared/coords.js';
import { type Game, type Move, boardsFor, play, toPlayAfter } from './game.js';
import type { GameAnalysis } from './analysis.js';
import type { KeyMoment } from './stats.js';
import { Tree, type Mark, type Pos } from './tree.js';
import type { NavDir, Owner, ViewState } from '../shared/protocol.js';

export interface Position { board: Board; moves: Move[]; toPlay: Color; last: Move | null }

export class Session extends EventEmitter {
  game: Game | null = null;
  boards: Board[] = [];
  tree = new Tree();
  cur: Pos = { n: 0, rev: null, step: 0 };
  essai = false;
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
    this.pendingPoints = []; this.selected = null; this.essai = false;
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

  nav(dir: NavDir) {
    if (!this.game) return;
    const { n, rev, step } = this.cur;
    if (dir === 'up' || dir === 'down') {
      // d'une variante à l'autre, dans l'ordre de l'arbre
      const list = this.tree.ordered();
      const i = list.findIndex((r) => r.id === rev);
      const next = rev
        ? list[dir === 'down' ? i + 1 : i - 1]
        : dir === 'down' ? list.find((r) => r.n >= n) : list.filter((r) => r.n < n).at(-1);
      if (next) this.moveTo({ n: next.n, rev: next.id, step: this.tree.end(next) });
      return;
    }
    if (!rev) return this.goTo({ prev: n - 1, next: n + 1, start: 0, end: this.total }[dir]);
    const r = this.tree.need(rev), end = this.tree.end(r);
    if (dir === 'start') this.moveTo({ n, rev, step: 0 });
    else if (dir === 'end') this.moveTo({ n, rev, step: end });
    else if (dir === 'prev') { if (step > 0) this.moveTo({ n, rev, step: step - 1 }); else this.goTo(n - 1); }
    else if (step < end) this.moveTo({ n, rev, step: step + 1 });
    else {
      const c = this.tree.children(rev).find((x) => x.at === step); // bout de branche : première suite
      if (c) this.moveTo({ n, rev: c.id, step: step + 1 });
    }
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

  /**
   * Joue des coups en variante, couleurs alternées, et les range dans l'arbre.
   * from : 'partie' (défaut : la position de partie dont part l'affichage), 'affiche', ou une position.
   */
  playVariation(points: (Vertex | null)[], owner: Owner, opts: { from?: 'partie' | 'affiche' | Pos; firstColor?: Color } = {}) {
    this.requireGame();
    const from = opts.from ?? 'partie';
    const start: Pos = typeof from === 'object' ? from : from === 'affiche' || this.cur.step === 0 ? this.cur : { n: this.n, rev: null, step: 0 };
    let { board, toPlay } = this.position(start);
    if (opts.firstColor) toPlay = opts.firstColor;
    const captured: Vertex[] = [];
    const added: Move[] = [];
    for (const v of points) {
      let r;
      try { r = play(board, toPlay, v); } catch (e: any) {
        throw new Error(`coup ${added.length + 1} (${toPlay === 'B' ? 'Noir' : 'Blanc'} ${toGtp(v, this.game!.size)}) : ${e.message} — rien n'a été posé`);
      }
      added.push({ color: toPlay, v });
      captured.push(...r.captured);
      board = r.board;
      toPlay = other(toPlay);
    }
    const end = this.tree.add(start, added, owner);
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
    if (this.essai) this.playVariation([v], 'user', { from: 'affiche' });
    else {
      this.selected = sameV(this.selected, v) ? null : v;
      if (this.selected) this.pendingPoints.push(v);
      this.changed();
    }
  }

  fmtMoves(moves: Move[]) {
    return moves.map((m) => `${m.color === 'B' ? 'N' : 'B'} ${toGtp(m.v, this.game!.size)}`).join(', ');
  }

  /** « coup 95 » ou « coup 95 · V2.3 (essai de bhbh) : N K5, B J2, N H2 ». */
  describePosition(): string {
    const { n, rev, step } = this.cur;
    if (!rev) return `coup ${n}`;
    const r = this.tree.holder(rev, step);
    const moves = this.fmtMoves(this.tree.line(rev).slice(0, step));
    return `coup ${n} · ${this.ref} (${r.owner === 'user' ? 'essai de l\'utilisateur' : 'coach'})${moves ? ` : ${moves}` : ''}`;
  }

  /** Contexte joint au message : « [goban: coup 124 · V2.1 (…) : N H10 · point montré K12] ». */
  takeUserContext(): string {
    if (!this.game) return '';
    const parts = [this.describePosition()];
    const pts = this.pendingPoints.map((v) => toGtp(v, this.game!.size));
    if (pts.length) parts.push('point montré ' + [...new Set(pts)].join(' '));
    this.pendingPoints = [];
    return `[goban: ${parts.join(' · ')}]`;
  }

  requireGame(): Game {
    if (!this.game) throw new Error('aucune partie ouverte (utiliser ouvrir_partie)');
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
      ? this.analysis.turns.map((t) => (t ? Math.round(t.lead * (g.userColor === 'W' ? -1 : 1) * 10) / 10 : null))
      : [];
    return {
      game: { id: g.id, black: g.black, white: g.white, result: g.result, userColor: g.userColor, total: g.moves.length, komi: g.komi, size: g.size },
      n: this.n,
      cursor: r ? { rev: r.id, step, end: this.tree.end(r), owner: this.tree.holder(r.id, step).owner, canUndo: this.canUndo() } : null,
      tree: this.tree.ordered().map((x) => ({
        id: x.id, parent: x.parent, depth: depth(x.parent), n: x.n, at: x.at, owner: x.owner, title: x.title,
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
      essai: this.essai,
      selected: this.selected,
    };
  }
}
