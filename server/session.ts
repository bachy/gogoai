// État de la revue : partie ouverte, coup courant, variante, marques. Pousse la vue au navigateur.
import { EventEmitter } from 'node:events';
import type Board from '@sabaki/go-board';
import { type Color, type Vertex, toGtp, other, sameV } from '../shared/coords.js';
import { type Game, type Move, boardsFor, play, toPlayAfter } from './game.js';
import type { GameAnalysis } from './analysis.js';
import type { KeyMoment } from './stats.js';
import type { ViewState, MarkerType } from '../shared/protocol.js';

export interface Variation { from: number; moves: Move[]; owner: 'coach' | 'user'; numbered: boolean }

export class Session extends EventEmitter {
  game: Game | null = null;
  boards: Board[] = [];
  n = 0;
  variation: Variation | null = null;
  markers = new Map<string, { v: Vertex; type: MarkerType; label?: string }>();
  essai = false;
  analysis: GameAnalysis | null = null;
  analysisProgress = 0;
  moments: KeyMoment[] = [];
  /** Actions de l'utilisateur sur le goban depuis son dernier message. */
  pendingUser: { kind: 'move' | 'point'; color?: Color; v: Vertex | null }[] = [];
  selected: Vertex | null = null;

  open(g: Game) {
    this.game = g;
    this.boards = boardsFor(g);
    this.n = g.moves.length;
    this.variation = null;
    this.markers.clear();
    this.analysis = null; this.analysisProgress = 0; this.moments = [];
    this.pendingUser = []; this.selected = null; this.essai = false;
    this.changed();
  }

  get total() { return this.game?.moves.length ?? 0; }

  goTo(n: number) {
    this.requireGame();
    this.n = Math.max(0, Math.min(this.total, n));
    this.variation = null;
    this.markers.clear();
    this.selected = null;
    this.changed();
  }

  /** Position affichée : plateau, coups depuis le début (pour KataGo), trait, dernier coup. */
  position(): { board: Board; moves: Move[]; toPlay: Color; last: Move | null; captured: Vertex[] } {
    const g = this.requireGame();
    let board = this.boards[this.n];
    const moves = g.moves.slice(0, this.n);
    let toPlay = toPlayAfter(g, this.n);
    let last: Move | null = this.n ? g.moves[this.n - 1] : null;
    let captured: Vertex[] = [];
    if (this.variation) {
      for (const m of this.variation.moves) {
        const r = play(board, m.color, m.v);
        board = r.board; captured = r.captured;
        moves.push(m); last = m; toPlay = other(m.color);
      }
    }
    return { board, moves, toPlay, last, captured };
  }

  /** Joue des coups en variante (alternance automatique depuis le trait courant). */
  playVariation(points: (Vertex | null)[], owner: 'coach' | 'user', opts: { numbered?: boolean; reset?: boolean; firstColor?: Color } = {}) {
    this.requireGame();
    // reset : la variante repart de la position de partie ; sinon on prolonge la variante affichée
    if (opts.reset) this.variation = null;
    if (this.variation) this.variation.owner = owner;
    const base = this.variation ?? { from: this.n, moves: [], owner, numbered: opts.numbered ?? true };
    let { board, toPlay } = this.positionWith(base);
    if (opts.firstColor) toPlay = opts.firstColor;
    const allCaptured: Vertex[] = [];
    const added: Move[] = [];
    for (const v of points) {
      let r;
      try { r = play(board, toPlay, v); } catch (e: any) {
        throw new Error(`coup ${added.length + 1} (${toPlay === 'B' ? 'Noir' : 'Blanc'} ${toGtp(v, this.game!.size)}) : ${e.message} — rien n'a été posé`);
      }
      added.push({ color: toPlay, v });
      allCaptured.push(...r.captured);
      board = r.board;
      toPlay = other(toPlay);
    }
    base.moves.push(...added);
    for (const m of added) if (m.v) this.markers.delete(m.v.join(',')); // le numéro de la variante prime sur une marque
    if (opts.numbered !== undefined) base.numbered = opts.numbered;
    this.variation = base;
    this.changed();
    return { added, captured: allCaptured };
  }

  private positionWith(v: Variation) {
    const saved = this.variation;
    this.variation = v;
    try { return this.position(); } finally { this.variation = saved; }
  }

  undoVariation(k = 1) {
    if (!this.variation) return;
    this.variation.moves.splice(Math.max(0, this.variation.moves.length - k));
    if (!this.variation.moves.length) this.variation = null;
    this.changed();
  }

  clearVariation() { this.variation = null; this.changed(); }

  mark(v: Vertex, type: MarkerType, label?: string) {
    this.markers.set(v.join(','), { v, type, label });
  }
  clearMarks() { this.markers.clear(); this.changed(); }

  /** Clic utilisateur. En mode essai : joue un coup ; sinon : sélectionne un point. */
  userClick(v: Vertex) {
    if (!this.game) return;
    if (this.essai) {
      const { toPlay } = this.position();
      this.playVariation([v], 'user');
      this.pendingUser.push({ kind: 'move', color: toPlay, v });
    } else {
      this.selected = sameV(this.selected, v) ? null : v;
      if (this.selected) this.pendingUser.push({ kind: 'point', v });
      this.changed();
    }
  }

  /** Contexte joint au message : « [goban: coup 124 + N H10, B M19 · point montré K12] ». */
  takeUserContext(): string {
    if (!this.game) return '';
    const parts: string[] = [`coup ${this.n}`];
    if (this.variation) {
      const who = this.variation.owner === 'user' ? 'essai' : 'variante coach';
      parts[0] += ` + ${who} ` + this.variation.moves.map((m) => `${m.color === 'B' ? 'N' : 'B'} ${toGtp(m.v, this.game!.size)}`).join(', ');
    }
    const pts = this.pendingUser.filter((p) => p.kind === 'point').map((p) => toGtp(p.v, this.game!.size));
    if (pts.length) parts.push('point montré ' + [...new Set(pts)].join(' '));
    this.pendingUser = [];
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
    const labels: ViewState['markers'] = [...this.markers.values()].map((m) => ({ v: m.v, type: m.type, label: m.label }));
    if (this.variation?.numbered) {
      this.variation.moves.forEach((m, i) => {
        if (!m.v || board.get(m.v) === 0) return; // pierre capturée
        const k = m.v.join(',');
        if (!this.markers.has(k)) labels.push({ v: m.v, type: 'label', label: String(i + 1) });
      });
    }
    const curve = this.analysis
      ? this.analysis.turns.map((t) => (t ? Math.round(t.lead * (g.userColor === 'W' ? -1 : 1) * 10) / 10 : null))
      : [];
    return {
      game: { id: g.id, black: g.black, white: g.white, result: g.result, userColor: g.userColor, total: g.moves.length, komi: g.komi, size: g.size },
      n: this.n,
      variation: this.variation ? { from: this.variation.from, owner: this.variation.owner, moves: this.variation.moves.map((m) => toGtp(m.v, g.size)) } : null,
      signMap: board.signMap,
      markers: labels,
      markCount: this.markers.size,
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
