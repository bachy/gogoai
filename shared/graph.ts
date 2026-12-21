// Disposition de l'arbre complet : une rangée par numéro de coup, une colonne par branche.
// La partie est la colonne 0 ; les variantes sont à côté, en parallèle des coups de la partie.
import type { Color } from './coords.js';
import type { RevView, ViewState } from './protocol.js';

export interface Node {
  ref: string;             // « 95 » ou « V2.3 »
  lane: number;            // colonne
  row: number;             // coup compté depuis le début de la partie
  parent: number;          // indice de la position précédente (-1 : début)
  move: { color: Color; p: string } | null; // null : début de partie ou position annotée
  rev: RevView | null;
  first: boolean;          // première position de sa variante
}

export function graph(view: Pick<ViewState, 'tree' | 'moves'>): Node[] {
  const nodes: Node[] = view.moves.map((move, i) => ({ ref: String(i + 1), lane: 0, row: i + 1, parent: i, move, rev: null, first: false }));
  nodes.unshift({ ref: '0', lane: 0, row: 0, parent: -1, move: null, rev: null, first: false });

  const used: Set<number>[] = []; // rangées prises dans chaque colonne
  const place = (r: RevView, parentLane: number, parent: number) => {
    const fork = r.n + r.at, end = fork + r.moves.length;
    const from = r.start ? fork - 1 : fork; // une rangée de plus au-dessus, pour l'étiquette
    const rows = Array.from({ length: end - from + 1 }, (_, i) => from + i);
    let lane = parentLane + 1;
    while (rows.some((y) => used[lane]?.has(y))) lane++;
    used[lane] ??= new Set();
    rows.forEach((y) => used[lane].add(y));
    let first = true;
    const at = new Map<number, number>();
    const add = (step: number, move: Node['move']) => {
      parent = nodes.push({ ref: `${r.id}.${step}`, lane, row: r.n + step, parent, move, rev: r, first }) - 1;
      at.set(step, parent);
      first = false;
    };
    if (r.start) add(r.at, null);
    r.moves.forEach((m, i) => add(r.at + i + 1, m));
    for (const c of deepestFirst(view.tree.filter((c) => c.parent === r.id))) place(c, lane, at.get(c.at) ?? r.n);
  };
  for (const r of deepestFirst(view.tree.filter((r) => !r.parent))) place(r, 0, r.n);
  return nodes;
}

/** Les départs les plus tardifs prennent les colonnes intérieures : les traits se croisent moins. */
const deepestFirst = (rs: RevView[]) => [...rs].sort((a, b) => b.n + b.at - a.n - a.at);

/** Position affichée : le début commun d'une sous-variante appartient à son parent. */
export function currentNode(nodes: Node[], view: Pick<ViewState, 'tree' | 'n' | 'cursor'>): number {
  const at = (ref: string) => nodes.findIndex((r) => r.ref === ref);
  if (view.cursor) {
    const { step } = view.cursor;
    let id: string | null = view.cursor.rev;
    while (id) {
      const i = at(`${id}.${step}`);
      if (i >= 0) return i;
      id = view.tree.find((r) => r.id === id)?.parent ?? null;
    }
  }
  return at(String(view.n));
}

export type Dir = 'up' | 'down' | 'left' | 'right';

/** Position voisine : haut/bas le long de la branche, gauche/droite d'une branche à l'autre. */
export function neighbour(nodes: Node[], i: number, dir: Dir): Node | undefined {
  const cur = nodes[i];
  if (!cur) return;
  if (dir === 'up') return nodes[cur.parent];
  const byLane = (a: Node, b: Node) => a.lane - b.lane;
  const after = (p: number) => nodes.filter((x) => x.parent === p).sort((a, b) => a.row - b.row || byLane(a, b));
  const next = after(i);
  const own = next.find((x) => x.rev?.id === cur.rev?.id);
  if (dir === 'down') return own ?? (cur.rev ? next[0] : undefined); // bout de variante : première suite
  const beside = nodes.filter((x) => x.row === cur.row).sort(byLane);
  if (dir === 'right') {
    const child = next.find((x) => x !== own);
    if (child) return child;
    // au départ d'une variante : la variante suivante partie du même coup, ou d'un départ au-dessus
    for (let x = cur; x.first; x = nodes[x.parent]) {
      const starts = after(x.parent).filter((s) => s.first);
      const sibling = starts[starts.indexOf(x) + 1];
      if (sibling) return sibling;
    }
    return beside.find((x) => x.lane > cur.lane);
  }
  const left = beside.filter((x) => x.lane < cur.lane).at(-1);
  if (left || !cur.rev) return left;
  let p: Node = cur; // rien à gauche (variante plus longue que la partie) : point de départ
  while (p.rev?.id === cur.rev.id) p = nodes[p.parent];
  return p;
}
