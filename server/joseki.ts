// Joseki : séquence d'un coin comparée à l'OGS Joseki Explorer (base annotée : idéal, bon, erreur, piège).
// La base est orientée coin haut-droit ; un tenuki y est une passe. Réponses gardées en cache (data/oje/).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Color, type Vertex, fromGtp, other, toGtp } from '../shared/coords.js';
import type { Move } from './game.js';

export type Corner = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';
export const CORNERS: Corner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

export interface OjeMove { placement: string; category: string; node_id: string }
export interface OjeNode {
  node_id: string; placement: string; category: string; description: string;
  tags?: { description: string }[]; next_moves: OjeMove[];
}
export type Fetcher = (id: string) => Promise<OjeNode>;

const N = 19;
const CATEGORY: Record<string, string> = { IDEAL: 'ideal', GOOD: 'good', MISTAKE: 'mistake', TRICK: 'trick', QUESTION: 'questionable' };
export const categoryName = (c: string) => CATEGORY[c] ?? c.toLowerCase();

/** Repère de la base : coin ramené en haut à droite, puis transposé (symétrie par la diagonale du coin) si `flip`. */
export function toOje(v: Vertex, corner: Corner, flip: boolean): Vertex {
  let [x, y] = v;
  if (corner.endsWith('left')) x = N - 1 - x;
  if (corner.startsWith('bottom')) y = N - 1 - y;
  return flip ? [N - 1 - y, N - 1 - x] : [x, y];
}
export function fromOje(v: Vertex, corner: Corner, flip: boolean): Vertex {
  let [x, y] = flip ? [N - 1 - v[1], N - 1 - v[0]] as Vertex : v;
  if (corner.endsWith('left')) x = N - 1 - x;
  if (corner.startsWith('bottom')) y = N - 1 - y;
  return [x, y];
}

/** Le point appartient-il au coin ? (quart du goban, ligne centrale comprise) */
export function inCorner(v: Vertex, corner: Corner): boolean {
  const [x, y] = toOje(v, corner, false);
  return x >= 9 && y <= 9;
}

/**
 * Coups joués dans le coin, avec une passe pour chaque tenuki (le même camp joue deux fois de suite dans le coin).
 * La base ne dépend pas des couleurs : la séquence commence par le premier qui joue dans le coin.
 */
export function cornerSequence(moves: Move[], corner: Corner): { color: Color; v: Vertex | null }[] {
  const out: { color: Color; v: Vertex | null }[] = [];
  let expected: Color | null = null;
  for (const m of moves) {
    if (!m.v || !inCorner(m.v, corner)) continue;
    if (expected && m.color !== expected) out.push({ color: expected, v: null });
    out.push({ color: m.color, v: m.v });
    expected = other(m.color);
  }
  return out;
}

export interface JosekiMatch {
  corner: Corner;
  flip: boolean;
  sequence: { color: Color; v: Vertex | null }[];   // coups du coin, coordonnées de la partie
  known: { category: string }[];                     // catégorie de chaque coup reconnu par la base
  node: OjeNode;                                     // dernier nœud reconnu
  /** Premier coup absent de la base (index dans sequence), ou null si toute la séquence y est. */
  leftAt: number | null;
}

export class JosekiExplorer {
  constructor(private cacheDir: string, private fetcher: Fetcher = ogsFetcher) {
    mkdirSync(cacheDir, { recursive: true });
  }

  /** Nœud de la base ; un nœud vide qui renvoie ailleurs (« See <position: 123> », même position par un autre ordre) est suivi. */
  async node(id: string, hops = 0): Promise<OjeNode> {
    const n = await this.raw(id);
    const see = /<position:\s*(\d+)>/i.exec(n.description ?? '');
    if (!n.next_moves.length && see && hops < 3) return this.node(see[1], hops + 1);
    return n;
  }

  private async raw(id: string): Promise<OjeNode> {
    const f = join(this.cacheDir, `${id.replace(/\W/g, '')}.json`);
    if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
    const n = await this.fetcher(id);
    writeFileSync(f, JSON.stringify(n));
    return n;
  }

  /** Suit la séquence du coin dans la base, dans les deux orientations ; garde celle qui va le plus loin. */
  async match(moves: Move[], corner: Corner): Promise<JosekiMatch | null> {
    const sequence = cornerSequence(moves, corner);
    if (!sequence.length) return null;
    let best: JosekiMatch | null = null;
    for (const flip of [false, true]) {
      let node = await this.node('root');
      const known: { category: string }[] = [];
      let leftAt: number | null = null;
      for (let i = 0; i < sequence.length; i++) {
        const s = sequence[i];
        const p = s.v ? toGtp(toOje(s.v, corner, flip), N) : 'pass';
        const next = node.next_moves.find((m) => m.placement === p);
        if (!next) { leftAt = i; break; }
        known.push({ category: next.category });
        node = await this.node(next.node_id);
      }
      const m: JosekiMatch = { corner, flip, sequence, known, node, leftAt };
      if (!best || known.length > best.known.length) best = m;
      if (leftAt === null) break;
    }
    return best;
  }

  /** Commentaire du dernier nœud reconnu, coordonnées ramenées dans la partie. */
  describe(m: JosekiMatch, max = 400): string {
    return cleanDescription(m.node.description ?? '', max, (p) => {
      const v = fromGtp(p, N);
      return v ? toGtp(fromOje(v, m.corner, m.flip), N) : p;
    });
  }

  /** Suites proposées par la base au dernier nœud reconnu, en coordonnées de la partie. */
  continuations(m: JosekiMatch): { p: string; category: string }[] {
    const order = ['IDEAL', 'GOOD', 'TRICK', 'QUESTION', 'MISTAKE'];
    return m.node.next_moves
      .map((n) => {
        if (n.placement === 'pass') return { p: 'tenuki', category: n.category };
        const v = fromGtp(n.placement, N);
        if (!v || !inCorner(v, 'top-right')) return null;   // coups ailleurs sur le goban : hors sujet ici
        return { p: toGtp(fromOje(v, m.corner, m.flip), N), category: n.category };
      })
      .filter((x): x is { p: string; category: string } => !!x)
      .sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
  }
}

/**
 * Texte d'un commentaire de la base : sans Markdown ni balises, raccourci. Les repères <A:M17> sont dans le repère
 * de la base : `point` les ramène dans la partie.
 */
export function cleanDescription(d: string, max = 400, point: (p: string) => string = (p) => p): string {
  const t = d
    .replace(/<([A-Z]):([A-T]\d{1,2})>/g, (_, l, p) => `[${l} ${point(p)}]`)
    .replace(/<position:\s*\d+>/gi, '(other position)')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

async function ogsFetcher(id: string): Promise<OjeNode> {
  const r = await fetch(`https://online-go.com/oje/position?id=${encodeURIComponent(id)}`, {
    headers: { 'User-Agent': 'gogoai' }, signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`OGS joseki database: HTTP ${r.status}`);
  return r.json() as Promise<OjeNode>;
}
