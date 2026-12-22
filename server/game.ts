import sgf from '@sabaki/sgf';
import Board from '@sabaki/go-board';
import { t } from '../shared/i18n.js';
import { type Color, type Vertex, type Sign, fromSgf, signOf, other } from '../shared/coords.js';

export interface Move { color: Color; v: Vertex | null }

export interface Game {
  id: string;
  size: number;
  komi: number;
  rules: string;           // japanese, chinese, aga…
  handicap: Vertex[];      // pierres noires initiales (AB)
  initialWhite: Vertex[];  // AW éventuelles
  firstPlayer: Color;
  moves: Move[];
  black: string;
  white: string;
  result: string;
  date: string;
  userColor: Color | null; // couleur de l'utilisateur dans cette partie
}

export function parseSgf(text: string, id: string, username: string): Game {
  const [root] = sgf.parse(text) as any[];
  if (!root) throw new Error(t('err.badSgf', { id }));
  const d = root.data;
  const one = (k: string) => (d[k]?.[0] ?? '') as string;
  const size = parseInt(one('SZ') || '19', 10);
  const handicap = (d.AB ?? []).flatMap((s: string) => expand(s, size));
  const initialWhite = (d.AW ?? []).flatMap((s: string) => expand(s, size));
  const moves: Move[] = [];
  let node: any = root;
  while (node) {
    for (const c of ['B', 'W'] as const) {
      if (node.data[c]) moves.push({ color: c, v: fromSgf(node.data[c][0], size) });
    }
    node = node.children?.[0];
  }
  const firstPlayer: Color = moves[0]?.color ?? (handicap.length > 1 ? 'W' : 'B');
  const black = one('PB'), white = one('PW');
  const u = username.toLowerCase() || null;   // pas de joueur réglé : aucune couleur à lui
  const userColor: Color | null = black.toLowerCase() === u ? 'B' : white.toLowerCase() === u ? 'W' : null;
  return {
    id, size,
    komi: parseFloat(one('KM') || '6.5'),
    rules: (one('RU') || 'japanese').toLowerCase(),
    handicap, initialWhite, firstPlayer, moves,
    black, white, result: one('RE'), date: one('DT'), userColor,
  };
}

// AB[aa:cc] (compressé) ou AB[aa]
function expand(s: string, size: number): Vertex[] {
  if (s.includes(':')) {
    const [a, b] = s.split(':').map((p) => fromSgf(p, size)!);
    const out: Vertex[] = [];
    for (let x = Math.min(a[0], b[0]); x <= Math.max(a[0], b[0]); x++)
      for (let y = Math.min(a[1], b[1]); y <= Math.max(a[1], b[1]); y++) out.push([x, y]);
    return out;
  }
  const v = fromSgf(s, size);
  return v ? [v] : [];
}

export function initialBoard(g: Game): Board {
  const b = Board.fromDimensions(g.size);
  for (const v of g.handicap) b.set(v, 1);
  for (const v of g.initialWhite) b.set(v, -1);
  return b;
}

export interface PlayResult { board: Board; captured: Vertex[] }

/** Joue un coup ; lève une erreur si illégal (occupé, suicide, ko). */
export function play(board: Board, color: Color, v: Vertex | null): PlayResult {
  if (!v) {
    const b = board.clone();
    (b as any)._koInfo = { sign: 0, vertex: [-1, -1] }; // une passe lève le ko
    return { board: b, captured: [] };
  }
  const sign = signOf(color);
  const a = board.analyzeMove(sign, v);
  if (a.overwrite) throw new Error(t('err.occupied'));
  if (a.suicide) throw new Error(t('err.suicide'));
  if (a.ko) throw new Error(t('err.ko'));
  const next = board.makeMove(sign, v);
  const captured: Vertex[] = [];
  for (let y = 0; y < board.height; y++)
    for (let x = 0; x < board.width; x++)
      if (board.get([x, y]) === -sign && next.get([x, y]) === 0) captured.push([x, y]);
  return { board: next, captured };
}

/** Plateaux après 0..n coups (index = nombre de coups joués). Les coups illégaux du SGF sont tolérés. */
export function boardsFor(g: Game): Board[] {
  const out: Board[] = [initialBoard(g)];
  for (const m of g.moves) {
    const b = out[out.length - 1];
    out.push(m.v ? b.makeMove(signOf(m.color), m.v) : b);
  }
  return out;
}

export function toPlayAfter(g: Game, n: number): Color {
  if (n === 0) return g.firstPlayer;
  return other(g.moves[n - 1].color);
}

export const signToChar = (s: Sign | null) => (s === 1 ? 'X' : s === -1 ? 'O' : '.');
