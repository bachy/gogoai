import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AnalysisStore, GameAnalysis } from '../server/analysis.js';
import { loadConfig } from '../server/config.js';
import { type Move, parseSgf } from '../server/game.js';
import { ideaReport, surprises } from '../server/ideas.js';
import type { KataGo, KResponse, Query } from '../server/katago.js';
import { Session } from '../server/session.js';
import { Coach } from '../server/tools.js';
import { fromGtp } from '../shared/coords.js';

const game = () => parseSgf(readFileSync('test/fixtures/93442676.sgf', 'utf8'), '93442676', 'bhbh');
const mv = (color: 'B' | 'W', p: string): Move => ({ color, v: fromGtp(p) });
const at = (lead: number, move = 'A1') => ({ lead, best: { move, pv: [move] } });

describe('bilan d\'une idée', () => {
  const line = [mv('W', 'K10'), mv('B', 'L10'), mv('W', 'K11')];
  it('sépare les pertes du joueur de celles de l\'adversaire (Blanc : signe inversé)', () => {
    const r = ideaReport(line, [at(2), at(3), at(-2, 'M9'), at(-2)].map((x, i) => (i === 1 ? at(3, 'M9') : x)), 19, 'W');
    expect(r).toContain("lost by White's moves 1.0 · lost by the opponent's moves 5.0");
    expect(r).toContain("Black's number 2 (L10) is a mistake, better M9");
    expect(r).not.toContain('the idea loses points');
  });
  it('dit où l\'idée casse', () => {
    expect(ideaReport(line, [at(0), at(0), at(0, 'C3'), at(6)], 19, 'W')).toContain('the idea loses points at number 3 (K11, better C3)');
  });
  it('hors tour : le premier coup, offert, n\'est pas jugé', () => {
    const r = ideaReport(line, [at(0), at(-9), at(-9), at(-9)], 19, 'B');
    expect(r).toContain('1. W K10 (out of turn)');
    expect(r).toContain("White's moves 0.0");
  });
});

describe('coups surprenants', () => {
  const g = game();
  const N = 12, color = g.moves[N].color, s = color === 'B' ? 1 : -1;
  const cand = (move: string, loss: number, visits: number) => ({ move, lead: -loss * s, visits, pv: [move] });
  const policy = Array(362).fill(0.001);
  policy[9 * 19 + 9] = 0.6;   // K10 : le coup naturel
  const analysis = (cands: ReturnType<typeof cand>[]): GameAnalysis => ({ key: 'x', visits: 100, turns: g.moves.map((_, i) => (i === N || i === 0 ? { lead: 0, winrate: .5, visits: 100, cands } : null)) });
  const policies = g.moves.map(() => policy);
  it('garde les coups improbables, bons et assez explorés', () => {
    const a = analysis([cand('K10', 0, 50), cand('C3', 0.5, 20), cand('D3', 0.5, 2), cand('E3', 4, 20), cand('pass', 0, 20)]);
    expect(surprises(g, a, policies, null).map((x) => [x.n, x.move])).toEqual([[N, 'C3']]);
    expect(surprises(g, a, policies, color === 'B' ? 'W' : 'B')).toEqual([]);
  });
});

/** KataGo simulé : toujours la même avance ; retient les requêtes. */
function setup() {
  const queries: Query[] = [];
  const kata = {
    async run(q: Query): Promise<KResponse[]> {
      queries.push(q);
      return q.analyzeTurns!.map((turnNumber) => ({ id: '', turnNumber, moveInfos: [], rootInfo: { scoreLead: 1, winrate: .5, visits: 1, currentPlayer: 'B' } }));
    },
  };
  const s = new Session(mkdtempSync(join(tmpdir(), 'gogoai-ideas-')));
  s.open(game());
  s.goTo(20);
  const coach = new Coach(loadConfig(), s, kata as unknown as KataGo, {} as AnalysisStore, {} as any, {} as any);
  const run = (name: string, args: object) => coach.tools().find((t) => t.name === name)!.run(args);
  return { s, coach, run, queries };
}

describe('outils', () => {
  const free = (s: Session, k: number) => {
    const { board } = s.position(), out: string[] = [];
    for (const l of 'ABCDEFGHJKLMNOPQRST') if (!board.get(fromGtp(l + '10')!)) out.push(l + '10');
    return out.slice(0, k);
  };
  it('try_line ne touche ni au goban ni à l\'arbre', async () => {
    const { s, run, queries } = setup();
    let views = 0;
    s.on('view', () => views++);
    const moves = free(s, 3);
    expect(await run('try_line', { moves })).toContain('not shown, not saved');
    expect([s.ref, s.tree.revs.length, views]).toEqual(['20', 0, 0]);
    expect(queries[0].analyzeTurns).toEqual([20, 21, 22, 23]);
    expect(queries[0].moves).toHaveLength(23);
  });
  it('coup illégal : dit lequel, sans compter l\'essai ; plafond par réponse', async () => {
    const { s, coach, run, queries } = setup();
    const [a, b] = free(s, 2);
    await expect(run('try_line', { moves: [a, a] })).rejects.toThrow(/move 2/);
    for (let i = 0; i < 10; i++) await run('try_line', { moves: [a, b] });
    expect(await run('try_line', { moves: [a] })).toContain('no more tries');
    expect(queries).toHaveLength(10);
    coach.newTurn();
    expect(await run('try_line', { moves: [a] })).toContain('tries left in this answer: 9');
  });
  it('une idée a sa branche marquée, sans étiqueter la suite de KataGo', async () => {
    const { s, run } = setup();
    const [a, b, c] = free(s, 3);
    await run('play_variation', { moves: [a, b] });
    await run('play_variation', { moves: [c], extend: true, idea: true });
    expect(s.view()!.tree.map((r) => [r.id, !!r.idea])).toEqual([['V1', false], ['V1a', true]]);
    await run('play_variation', { moves: [a, b], idea: true });   // déjà dans l'arbre
    expect(s.tree.need('V1').idea).toBeUndefined();
  });
});
