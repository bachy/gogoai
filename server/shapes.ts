// Détecteurs exacts, sans IA, pour ce que les LLM lisent mal : échelles, espaces d'œil, faux yeux, coupes, formes.
import type Board from '@sabaki/go-board';
import { type Color, type Sign, type Vertex, colorOf, other } from '../shared/coords.js';
import { play } from './game.js';

const key = (v: Vertex) => `${v[0]},${v[1]}`;
const uniq = (vs: Vertex[]) => { const m = new Map<string, Vertex>(); for (const v of vs) m.set(key(v), v); return [...m.values()]; };

// ---------- échelle (shicho) ----------

export interface LadderResult {
  /** captured : l'échelle marche ; escaped : la chaîne s'échappe ; unknown : lecture trop longue. */
  outcome: 'captured' | 'escaped' | 'unknown';
  moves: { color: Color; v: Vertex }[];   // la suite lue (pour une échappée : le meilleur essai de l'attaquant)
  reason?: { kind: 'libertes' | 'capture' | 'jonction'; at: Vertex; stone?: Vertex };
}

const NODE_BUDGET = 20000;

/**
 * Lit l'échelle sur la chaîne qui contient `v` : l'attaquant ne joue que des ataris, le défenseur fuit ou capture.
 * Chaîne à 2 libertés : l'attaquant commence (`first` impose son premier atari) ; à 1 liberté : le défenseur fuit.
 */
export function readLadder(board: Board, v: Vertex, first?: Vertex): LadderResult {
  const sign = board.get(v) as Sign;
  if (!sign) throw new Error('point vide');
  const def = colorOf(sign), att = other(def);
  const start = new Set(board.getChain(v).map(key));
  let nodes = 0;

  type R = LadderResult;
  const attTurn = (b: Board, seq: R['moves'], only?: Vertex): R => {
    if (++nodes > NODE_BUDGET || seq.length > 160) return { outcome: 'unknown', moves: seq };
    const libs = b.getLiberties(v);
    if (libs.length >= 3) return { outcome: 'escaped', moves: seq, reason: { kind: 'libertes', at: seq.at(-1)?.v ?? v } };
    if (libs.length === 1) return { outcome: 'captured', moves: [...seq, { color: att, v: libs[0] }] };
    let best: R | null = null;
    for (const L of only ? [only] : libs) {
      let nb: Board;
      try { nb = play(b, att, L).board; } catch { continue; }
      if (nb.getLiberties(v).length !== 1) continue;
      const r = defTurn(nb, [...seq, { color: att, v: L }]);
      if (r.outcome === 'captured') return r;
      // toutes les tentatives échouent : on montre celle qui va le plus loin (le meilleur essai de l'attaquant)
      if (!best || r.outcome === 'unknown' || r.moves.length > best.moves.length) best = r;
    }
    return best ?? { outcome: 'escaped', moves: seq, reason: { kind: 'libertes', at: seq.at(-1)?.v ?? v } };
  };

  const defTurn = (b: Board, seq: R['moves']): R => {
    if (++nodes > NODE_BUDGET) return { outcome: 'unknown', moves: seq };
    const chain = b.getChain(v);
    const libs = b.getLiberties(v);
    // fuir sur la dernière liberté, ou capturer une pierre de l'attaquant en atari
    const captures: { at: Vertex; stone: Vertex }[] = [];
    for (const s of chain)
      for (const n of b.getNeighbors(s))
        if (b.get(n) === -sign) {
          const l = b.getLiberties(n);
          if (l.length === 1) captures.push({ at: l[0], stone: n });
        }
    const options: { at: Vertex; stone?: Vertex }[] = [...captures, ...libs.map((at) => ({ at }))];
    let captured: R | null = null;
    for (const o of uniq(options.map((o) => o.at)).map((at) => options.find((x) => key(x.at) === key(at))!)) {
      let nb: Board;
      try { nb = play(b, def, o.at).board; } catch { continue; }
      const moves = [...seq, { color: def, v: o.at }];
      const n = nb.getLiberties(v).length;
      if (n >= 3) {
        if (o.stone) return { outcome: 'escaped', moves, reason: { kind: 'capture', at: o.at, stone: o.stone } };
        // a-t-il rejoint une pierre amie qui n'était pas dans la chaîne au départ ?
        const joined = nb.getChain(v).find((s) => !start.has(key(s)) && !moves.some((m) => m.color === def && key(m.v) === key(s)));
        return { outcome: 'escaped', moves, reason: joined ? { kind: 'jonction', at: o.at, stone: joined } : { kind: 'libertes', at: o.at } };
      }
      if (n <= 1) { captured ??= { outcome: 'captured', moves: [...moves, { color: att, v: nb.getLiberties(v)[0] }] }; continue; }
      const r = attTurn(nb, moves);
      if (r.outcome !== 'captured') return r;
      if (!o.stone || !captured) captured = r;
    }
    // aucun coup légal pour fuir : l'attaquant prend sur la dernière liberté
    return captured ?? { outcome: 'captured', moves: [...seq, { color: att, v: libs[0] }] };
  };

  const libs = board.getLiberties(v).length;
  if (libs >= 3) return { outcome: 'escaped', moves: [], reason: { kind: 'libertes', at: v } };
  return libs === 1 && !first ? defTurn(board, []) : attTurn(board, [], first);
}

// ---------- espaces d'œil ----------

interface Pattern { name: string; verdict: string; vital: boolean }
/** Formes d'espace d'œil connues ; V = point vital. Comparées à toutes les rotations et symétries. */
const PATTERNS: [string, Pattern][] = [
  ['XVX', { name: 'trois en ligne', verdict: 'un seul œil si l\'adversaire joue au point vital, deux yeux si le défenseur y joue', vital: true }],
  ['XV\n.X', { name: 'trois coudé', verdict: 'un seul œil si l\'adversaire joue au point vital, deux yeux si le défenseur y joue', vital: true }],
  ['XX\nXX', { name: 'carré de quatre', verdict: 'mort : un seul œil quoi qu\'on joue', vital: false }],
  ['XVX\n.X.', { name: 'pyramide de quatre', verdict: 'un seul œil si l\'adversaire joue au point vital', vital: true }],
  ['XXXX', { name: 'quatre en ligne', verdict: 'vivant : deux points pour faire deux yeux (miai)', vital: false }],
  ['XXX\nX..', { name: 'quatre coudé', verdict: 'vivant en général (miai) ; dans le coin, voir le « quatre coudé dans le coin »', vital: false }],
  ['XX.\n.XX', { name: 'quatre en zigzag', verdict: 'vivant : deux yeux (miai)', vital: false }],
  ['XX\nVX\nX.', { name: 'cinq massif', verdict: 'un seul œil si l\'adversaire joue au point vital', vital: true }],
  ['.X.\nXVX\n.X.', { name: 'croix de cinq (fleur de prunier)', verdict: 'un seul œil si l\'adversaire joue au point vital', vital: true }],
  ['.X.\nXVX\n.XX', { name: 'six du lapin', verdict: 'un seul œil si l\'adversaire joue au point vital', vital: true }],
];

type Cells = { x: number; y: number; v: boolean }[];
function cellsOf(pattern: string): Cells {
  const out: Cells = [];
  pattern.split('\n').forEach((row, y) => [...row].forEach((c, x) => { if (c !== '.') out.push({ x, y, v: c === 'V' }); }));
  return out;
}
/** Forme canonique (min des 8 symétries) ; renvoie aussi la transformation retenue. */
function canonical(cells: Cells): { id: string; cells: Cells } {
  let best: { id: string; cells: Cells } | null = null;
  for (let t = 0; t < 8; t++) {
    const m = cells.map((c) => {
      let { x, y } = c;
      if (t & 1) x = -x;
      if (t & 2) y = -y;
      if (t & 4) [x, y] = [y, x];
      return { x, y, v: c.v };
    });
    const mx = Math.min(...m.map((c) => c.x)), my = Math.min(...m.map((c) => c.y));
    const n = m.map((c) => ({ x: c.x - mx, y: c.y - my, v: c.v })).sort((a, b) => a.y - b.y || a.x - b.x);
    const id = n.map((c) => `${c.x},${c.y}`).join(' ');
    if (!best || id < best.id) best = { id, cells: n };
  }
  return best!;
}
const KNOWN = new Map(PATTERNS.map(([p, info]) => {
  const c = canonical(cellsOf(p));
  return [c.id, { info, vitalCells: c.cells.filter((x) => x.v).map((x) => `${x.x},${x.y}`) }];
}));

export interface EyeSpace {
  points: Vertex[];            // espace d'œil : points vides et pierres adverses enfermées
  opponents: number;           // pierres adverses dedans
  name: string;
  verdict: string;
  vital: Vertex[];
  falseEye?: { diagonals: Vertex[]; threatened: Vertex[] }; // œil d'un point : diagonales adverses ou à prendre
}

export interface ShapeReport {
  color: Color;
  stones: number;              // pierres du groupe (chaînes reliées par leurs espaces d'œil)
  chains: number;
  eyes: EyeSpace[];
  cuts: { at: Vertex; between: [Vertex, Vertex] }[];
  emptyTriangles: Vertex[][];
}

const MAX_EYE = 7;

/** Groupe de la pierre en `v` : ses espaces d'œil (≤ 7 points, nommés), faux yeux, points de coupe, triangles vides. */
export function analyzeShape(board: Board, v: Vertex): ShapeReport {
  const sign = board.get(v) as Sign;
  if (!sign) throw new Error('point vide');
  const W = board.width, H = board.height;
  const inside = ([x, y]: Vertex) => x >= 0 && y >= 0 && x < W && y < H;

  // le groupe : chaînes amies reliées en diagonale (sauf si les deux points de croisement sont adverses)
  // ou par de petits espaces enfermés
  const chainOf = new Map<string, number>();
  const chains: Vertex[][] = [];
  const spaces: Vertex[][] = [];
  const seenSpace = new Set<string>();
  const todo = [v];
  while (todo.length) {
    const s = todo.pop()!;
    if (chainOf.has(key(s))) continue;
    const ch = board.getChain(s);
    const id = chains.push(ch) - 1;
    for (const p of ch) chainOf.set(key(p), id);
    for (const [x, y] of ch)
      for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const d: Vertex = [x + dx, y + dy];
        if (inside(d) && board.get(d) === sign && !chainOf.has(key(d))
          && (board.get([x + dx, y]) !== -sign || board.get([x, y + dy]) !== -sign)) todo.push(d);
      }
    for (const p of ch)
      for (const n of board.getNeighbors(p)) {
        if (board.get(n) === sign || seenSpace.has(key(n))) continue;
        const comp = board.getConnectedComponent(n, (w: Vertex) => board.get(w) !== sign);
        for (const c of comp) seenSpace.add(key(c));
        if (comp.length > MAX_EYE) continue;
        spaces.push(comp);
        for (const c of comp) for (const m of board.getNeighbors(c)) if (board.get(m) === sign && !chainOf.has(key(m))) todo.push(m);
      }
  }

  const eyes: EyeSpace[] = spaces.map((pts) => {
    const opponents = pts.filter((p) => board.get(p) === -sign).length;
    const ks = new Set(pts.map(key));
    const eye: EyeSpace = { points: pts, opponents, name: '', verdict: '', vital: [] };
    if (pts.length === 1) {
      eye.name = 'œil d\'un point';
      const [x, y] = pts[0];
      const diag = ([[1, 1], [1, -1], [-1, 1], [-1, -1]] as Vertex[]).map(([dx, dy]) => [x + dx, y + dy] as Vertex).filter(inside);
      const edge = diag.length < 4;
      const taken = diag.filter((d) => board.get(d) === -sign);
      const free = diag.filter((d) => board.get(d) === 0);
      const limit = edge ? 1 : 2;
      if (opponents) eye.verdict = 'pierre adverse dedans : pas encore un œil';
      else if (taken.length >= limit) { eye.verdict = 'faux œil : les diagonales sont à l\'adversaire'; eye.falseEye = { diagonals: taken, threatened: [] }; }
      else if (taken.length + free.length >= limit) {
        eye.verdict = `vrai œil pour l'instant, mais il devient faux si l'adversaire prend ${limit - taken.length > 1 ? 'deux diagonales' : 'une diagonale de plus'}`;
        eye.falseEye = { diagonals: taken, threatened: free };
      } else eye.verdict = 'vrai œil';
      return eye;
    }
    if (pts.length === 2) { eye.name = 'deux points'; eye.verdict = 'un seul œil'; return eye; }
    const minX = Math.min(...pts.map((p) => p[0])), minY = Math.min(...pts.map((p) => p[1]));
    const cells = pts.map(([x, y]) => ({ x: x - minX, y: y - minY, v: false }));
    // retrouve le point vital dans la forme d'origine : on applique la même canonicalisation en marquant chaque point
    const can = canonical(cells);
    const known = KNOWN.get(can.id);
    if (known) {
      eye.name = known.info.name;
      eye.verdict = known.info.verdict;
      if (known.info.vital) eye.vital = pts.filter((p) => {
        const marked = canonical(pts.map(([x, y]) => ({ x: x - minX, y: y - minY, v: x === p[0] && y === p[1] })));
        return marked.cells.some((c) => c.v && known.vitalCells.includes(`${c.x},${c.y}`));
      });
      // plusieurs symétries donnent la même forme : on garde le point le plus central (le plus de voisins dedans)
      if (eye.vital.length > 1) {
        const deg = (p: Vertex) => board.getNeighbors(p).filter((n) => ks.has(key(n))).length;
        const m = Math.max(...eye.vital.map(deg));
        eye.vital = eye.vital.filter((p) => deg(p) === m);
      }
    } else {
      eye.name = `espace de ${pts.length} points`;
      eye.verdict = pts.length >= 6 ? 'grand espace : deux yeux en général' : 'deux yeux en général';
    }
    if (opponents) eye.verdict += ` (${opponents} pierre${opponents > 1 ? 's' : ''} adverse${opponents > 1 ? 's' : ''} dedans)`;
    return eye;
  });

  // points de coupe : deux chaînes du groupe en diagonale, un point de croisement à l'adversaire, l'autre libre
  const cuts: ShapeReport['cuts'] = [];
  const seenCut = new Set<string>();
  for (const ch of chains)
    for (const [x, y] of ch)
      for (const [dx, dy] of [[1, 1], [1, -1]] as Vertex[]) {
        const d: Vertex = [x + dx, y + dy];
        if (!inside(d) || board.get(d) !== sign || chainOf.get(key(d)) === chainOf.get(key([x, y]))) continue;
        const c1: Vertex = [x + dx, y], c2: Vertex = [x, y + dy];
        for (const [a, b] of [[c1, c2], [c2, c1]] as [Vertex, Vertex][])
          if (board.get(a) === -sign && board.get(b) === 0 && !seenCut.has(key(b))) {
            seenCut.add(key(b));
            cuts.push({ at: b, between: [[x, y], d] });
          }
      }

  // triangles vides : trois pierres du groupe dans un carré 2×2, le quatrième point vide
  const emptyTriangles: Vertex[][] = [];
  const seenTri = new Set<string>();
  for (const ch of chains)
    for (const [x, y] of ch)
      for (const [ox, oy] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) {
        const sq: Vertex[] = [[x + ox, y + oy], [x + ox + 1, y + oy], [x + ox, y + oy + 1], [x + ox + 1, y + oy + 1]];
        if (!sq.every(inside) || seenTri.has(key(sq[0]))) continue;
        const own = sq.filter((p) => board.get(p) === sign), empty = sq.filter((p) => board.get(p) === 0);
        if (own.length === 3 && empty.length === 1) { seenTri.add(key(sq[0])); emptyTriangles.push(own); }
      }

  return {
    color: colorOf(sign), stones: chains.reduce((t, c) => t + c.length, 0), chains: chains.length,
    eyes, cuts, emptyTriangles,
  };
}
