import { describe, it, expect } from 'vitest';
import Board from '@sabaki/go-board';
import { GroupDemo, type Demo, type Line } from '../server/demo.js';
import type { Game } from '../server/game.js';
import { fromGtp, toGtp, type Vertex } from '../shared/coords.js';

const N = 5;
const game = { id: 't', size: N, komi: 6.5, rules: 'japanese', handicap: [], initialWhite: [], firstPlayer: 'B', moves: [] } as unknown as Game;
const board = (rows: string[]) => new Board(rows.map((r) => [...r].map((c) => (c === 'X' ? 1 : c === 'O' ? -1 : 0))));

/** KataGo simulé : propose les coups autorisés dans l'ordre reçu, avec une ownership fixe (positif = Noir). */
const fake = (own: number) => ({
  one: async (q: any) => ({
    ownership: Array(N * N).fill(own),
    rootInfo: { scoreLead: 0, winrate: 0.5, visits: 10 },
    moveInfos: q.allowMoves[0].moves.map((move: string, order: number) => ({ move, order, visits: 10, scoreLead: 0, pv: [move], ownership: Array(N * N).fill(own) })),
  }),
}) as any;

async function run(rows: string[], at: string, own: number) {
  const b = board(rows);
  const stones = b.getChain(fromGtp(at, N)!) as Vertex[];
  let demo: Demo | undefined; const lines: Line[] = [];
  await new GroupDemo(fake(own), game, { board: b, moves: [] }, stones, { visits: 10, seconds: 5 }).run(3, (d) => { demo = d; }, (l) => lines.push(l));
  return { demo: demo!, lines };
}

describe('démonstration de statut', () => {
  it('statut d\'après l\'estimation, tentatives du camp en danger, couleurs alternées', async () => {
    const { demo, lines } = await run(['OO...', '.X...', '.....', '.....', '.....'], 'A5', 1);
    expect(demo.status).toBe('dead');
    expect(demo.trying).toBe('W');
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) l.moves.forEach((m, i) => expect(m.color).toBe(i % 2 ? 'B' : 'W'));
  });
  it('capture immédiate reconnue comme certaine', async () => {
    // Blanc A5 n'a que B5 comme liberté ; toute tentative ailleurs se fait prendre
    const { lines } = await run(['O....', 'X....', '.....', '.....', '.....'], 'A5', 0);
    const away = lines.filter((l) => toGtp(l.moves[0].v, N) !== 'B5');
    expect(away.length).toBeGreaterThan(0);
    for (const l of away) {
      expect(l.outcome).toBe('captured');
      expect(toGtp(l.moves[1].v, N)).toBe('B5');
    }
  });
});
