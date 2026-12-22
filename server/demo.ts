// « Pourquoi ce groupe est mort (ou vivant) » : tentatives sérieuses d'un camp et réfutation de chacune.
// Le statut reste une estimation KataGo (ownership), pas une preuve ; seule une capture est certaine.
import type Board from '@sabaki/go-board';
import { type Color, type Vertex, colorOf, dist, fromGtp, other, signOf, toGtp } from '../shared/coords.js';
import { type Game, type Move, play } from './game.js';
import { type KataGo, type KMoveInfo, type KResponse, type Query, buildQuery } from './katago.js';

export type Status = 'alive' | 'dead' | 'unsettled' | 'unclear';
export interface Line { moves: Move[]; outcome: 'captured' | 'dead' | 'alive' | 'inconclusive' }
export interface Demo {
  color: Color;        // couleur du groupe
  stones: Vertex[];
  status: Status;
  trying: Color;       // camp qui tente (et qui devrait échouer)
  key?: Move;          // à régler : le coup qui tue, joué avant les tentatives
  saving?: Move;       // à régler : le coup qui fait vivre
}

const MAX_PLIES = 10;
const RADIUS = 2;

export class GroupDemo {
  private deadline: number;

  constructor(private kata: KataGo, private g: Game, private base: { board: Board; moves: Move[] },
    private stones: Vertex[], private opts: { visits: number; seconds: number }) {
    this.deadline = Date.now() + opts.seconds * 1000;
  }

  private get sign() { return this.base.board.get(this.stones[0])!; }

  /** Survie moyenne du groupe : +1 il reste, -1 il est capturé. */
  private survival(own: number[]) {
    return this.stones.reduce((t, [x, y]) => t + own[y * this.g.size + x] * this.sign, 0) / this.stones.length;
  }
  private captured(b: Board) { return this.stones.every((v) => b.get(v) !== this.sign); }

  /** Coup qui capture tout le groupe immédiatement, s'il existe. */
  private capture(b: Board): Vertex | null {
    const v = this.stones.find((p) => b.get(p) === this.sign);
    const libs = v ? b.getLiberties(v) : [];
    if (libs.length !== 1) return null;
    try { return this.captured(play(b, other(colorOf(this.sign)), libs[0]).board) ? libs[0] : null; } catch { return null; } // ko
  }

  /** Points jouables près du groupe, y compris les libertés des chaînes voisines peu libres. */
  private near(b: Board, c: Color, radius = RADIUS): string[] {
    const group = this.stones.filter((v) => b.get(v) === this.sign).flatMap((v) => b.getChain(v));
    const pts = new Map<string, Vertex>();
    const N = this.g.size;
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const v: Vertex = [x, y];
        if (!group.some((p) => dist(p, v) <= radius)) continue;
        if (b.get(v) === 0) pts.set(String(v), v);
        else { const l = b.getLiberties(v); if (l.length <= 3) l.forEach((q) => pts.set(String(q), q)); }
      }
    return [...pts.values()].filter((v) => {
      const a = b.analyzeMove(signOf(c), v);
      return !a.overwrite && !a.suicide && !a.ko;
    }).map((v) => toGtp(v, N));
  }

  /** Analyse avec `c` au trait, limité aux coups proches du groupe. null : aucun coup possible. */
  private async local(b: Board, moves: Move[] | null, c: Color, radius = RADIUS): Promise<KResponse | null> {
    const allowed = this.near(b, c, radius);
    if (!allowed.length) return null;
    const extra: Partial<Query> & { maxVisits: number } = {
      maxVisits: this.opts.visits, includeOwnership: true, includeMovesOwnership: true, priority: 10,
      allowMoves: [{ player: c, moves: allowed, untilDepth: 1 }],
    };
    if (moves) return this.kata.one(buildQuery({ ...this.g, moves }, extra));
    // trait imposé : on part des pierres posées (l'historique de ko est perdu)
    const at = (s: number) => b.signMap.flatMap((row, y) => row.flatMap((v, x) => (v === s ? [[x, y] as Vertex] : [])));
    return this.kata.one(buildQuery({ ...this.g, handicap: at(1), initialWhite: at(-1), firstPlayer: c, moves: [] }, extra));
  }

  /** Le coup sert-il le but de `c` pour le groupe ? +1 : but atteint, -1 : raté. */
  private value(m: KMoveInfo | undefined, c: Color) {
    return m?.ownership ? this.survival(m.ownership) * (signOf(c) === this.sign ? 1 : -1) : -1;
  }

  /** Meilleur coup local pour `c`, en préférant celui qui change nettement le sort du groupe. */
  private pick(r: KResponse, c: Color, minShare = 0.1): KMoveInfo | undefined {
    const ms = r.moveInfos.filter((m) => m.move !== 'pass').sort((a, b) => a.order - b.order);
    const top = Math.max(...ms.map((m) => m.visits));
    return ms.filter((m) => m.visits >= top * minShare)
      .reduce<KMoveInfo | undefined>((best, m) => (best && this.value(m, c) <= this.value(best, c) + 0.3 ? best : m), undefined);
  }

  /**
   * Réponse qui compte pour ce groupe. KataGo cherche le meilleur score : il peut abandonner le groupe pour
   * un plus gros coup. Dans ce cas on cherche encore, au contact du groupe seulement.
   */
  private async answer(r: KResponse, b: Board, moves: Move[], c: Color): Promise<KMoveInfo | undefined> {
    const first = this.pick(r, c);
    if (this.value(first, c) > 0.3) return first;
    const close = await this.local(b, moves, c, 1);
    const m = close && this.pick(close, c, 0);
    return m && this.value(m, c) > this.value(first, c) + 0.3 ? m : first;
  }
  private move(m: KMoveInfo, c: Color): Move { return { color: c, v: fromGtp(m.move, this.g.size) }; }

  /** Statut du groupe, puis branches données à onLine au fur et à mesure. */
  async run(max: number, onStatus: (d: Demo) => void, onLine: (l: Line) => void): Promise<void> {
    const D = colorOf(this.sign), A = other(D);
    const { board } = this.base;
    const [rd, ra] = await Promise.all([this.local(board, null, D), this.local(board, null, A)]);
    const a = rd ? this.survival(rd.ownership!) : -1; // le groupe joue en premier
    const b = ra ? this.survival(ra.ownership!) : 1;  // l'adversaire joue en premier
    const status: Status = a < -0.6 && b < -0.6 ? 'dead' : a > 0.6 && b > 0.6 ? 'alive' : a > 0.3 && b < -0.3 ? 'unsettled' : 'unclear';
    const kill = status === 'unsettled' ? this.pick(ra!, A) : undefined;
    const save = status === 'unsettled' ? this.pick(rd!, D) : undefined;
    const trying = status === 'alive' ? A : D;
    const demo: Demo = { color: D, stones: this.stones, status, trying, key: kill && this.move(kill, A), saving: save && this.move(save, D) };
    onStatus(demo);

    let start = board, prefix: Move[] = [];
    let root = status === 'alive' ? ra : rd;
    if (demo.key) {
      prefix = [demo.key];
      start = play(board, A, demo.key.v).board;
      root = await this.local(start, [...this.base.moves, ...prefix], D);
    }
    const tries = (root?.moveInfos ?? []).filter((m) => m.move !== 'pass').sort((x, y) => x.order - y.order).slice(0, max);
    await Promise.all(tries.map(async (m) => onLine(await this.refute(start, prefix, this.move(m, trying)))));
  }

  private async refute(start: Board, prefix: Move[], first: Move): Promise<Line> {
    const T = first.color, R = other(T);
    const groupTries = signOf(T) === this.sign;
    const moves = [first];
    let board = play(start, T, first.v).board;
    let surv = 0;
    const line = () => [...this.base.moves, ...prefix, ...moves];
    const verdict = (): Line['outcome'] => (surv > 0.6 ? 'alive' : surv < -0.6 ? 'dead' : 'inconclusive');
    while (moves.length < MAX_PLIES) {
      if (this.captured(board)) return { moves, outcome: 'captured' };
      const turn = moves.length % 2 ? R : T;
      const take = signOf(turn) === this.sign ? null : this.capture(board);
      if (take) { // groupe en atari : la capture est certaine, inutile de demander à KataGo
        board = play(board, turn, take).board;
        moves.push({ color: turn, v: take });
        continue;
      }
      if (Date.now() > this.deadline) break;
      const r = await this.local(board, line(), turn);
      if (!r) break;
      surv = this.survival(r.ownership!);
      // sort réglé après une réponse : inutile d'allonger la suite
      if (turn === T && (groupTries ? surv < -0.85 : surv > 0.85)) break;
      const m = turn === R ? await this.answer(r, board, line(), turn) : this.pick(r, turn);
      if (!m) break;
      const mv = this.move(m, turn);
      board = play(board, turn, mv.v).board;
      moves.push(mv);
    }
    return { moves, outcome: this.captured(board) ? 'captured' : verdict() };
  }
}
