import { describe, expect, it } from 'vitest';
import { currentNode, graph, neighbour, type Dir } from '../shared/graph.js';
import type { RevView } from '../shared/protocol.js';

const mv = (s: string) => s.split(' ').filter(Boolean).map((p, i) => ({ color: (i % 2 ? 'W' : 'B') as 'B' | 'W', p }));
const rev = (id: string, parent: string | null, n: number, at: number, moves: string, start = false): RevView =>
  ({ id, parent, depth: 0, n, at, moves: mv(moves), owner: 'coach', start });

describe('arbre complet', () => {
  const tree = [rev('V1', null, 1, 0, 'A1 A2 A3'), rev('V1a', 'V1', 1, 2, 'B3'), rev('V2', null, 1, 0, '', true), rev('V2a', 'V2', 1, 0, 'C1'), rev('V3', null, 3, 0, 'E1 E2')];
  const nodes = graph({ moves: mv('D4 Q16 Q4'), tree });
  const node = (ref: string) => nodes.find((x) => x.ref === ref)!;

  it('contient chaque position, en face du bon numéro de coup', () => {
    expect(nodes.map((r) => r.ref).sort()).toEqual(['0', '1', '2', '3', 'V1.1', 'V1.2', 'V1.3', 'V1a.3', 'V2.0', 'V2a.1', 'V3.1', 'V3.2'].sort());
    expect(['3', 'V1.1', 'V1a.3', 'V2.0', 'V3.2'].map((r) => node(r).row)).toEqual([3, 2, 4, 1, 5]);
  });
  it('ne superpose jamais deux positions', () => {
    expect(new Set(nodes.map((r) => `${r.lane},${r.row}`)).size).toBe(nodes.length);
  });
  it('met chaque variante à droite de la branche d\'où elle part', () => {
    for (const r of nodes) if (r.first) expect(r.lane).toBeGreaterThan(nodes[r.parent].lane);
    expect(nodes[node('V1a.3').parent].ref).toBe('V1.2');
    expect(nodes[node('V2a.1').parent].ref).toBe('V2.0');
  });
  it('↑ ↓ suivent la branche, ← → en changent', () => {
    const go = (ref: string, dir: Dir) => neighbour(nodes, nodes.indexOf(node(ref)), dir)?.ref;
    expect([go('1', 'down'), go('V1.1', 'down'), go('V2.0', 'down'), go('3', 'down')]).toEqual(['2', 'V1.2', 'V2a.1', undefined]);
    expect([go('V1.1', 'up'), go('V1a.3', 'up'), go('0', 'up')]).toEqual(['1', 'V1.2', undefined]);
    expect([go('V1.2', 'right'), go('3', 'right')]).toEqual(['V1a.3', 'V3.1']);
    expect([go('V1.1', 'left'), go('V3.2', 'left'), go('2', 'left')]).toEqual(['2', '3', undefined]);
  });
  it('toute position est atteignable au clavier, même après la fin de la partie', () => {
    const t = [...tree, rev('V4', null, 3, 0, '', true), rev('V5', null, 3, 0, 'F1'), rev('V5a', 'V5', 3, 1, 'G1'), rev('V5b', 'V5', 3, 1, 'G2'), rev('V6', null, 3, 0, 'H1'), rev('V7', null, 2, 0, 'J1')];
    const all = graph({ moves: mv('D4 Q16 Q4'), tree: t });
    const seen = new Set([all.find((x) => x.ref === '0')!]);
    for (const x of seen) for (const d of ['up', 'down', 'left', 'right'] as Dir[]) {
      const to = neighbour(all, all.indexOf(x), d);
      if (to) seen.add(to);
    }
    expect(all.filter((x) => !seen.has(x)).map((x) => x.ref)).toEqual([]);
  });
  it('retrouve la position affichée', () => {
    const at = (rev: string | null, step = 0) =>
      nodes[currentNode(nodes, { tree, n: 1, cursor: rev ? { rev, step, end: 9, owner: 'coach', canUndo: false } : null })].ref;
    expect([at(null), at('V1a', 3), at('V1a', 1), at('V1'), at('V2')]).toEqual(['1', 'V1a.3', 'V1.1', '1', 'V2.0']);
  });
});
