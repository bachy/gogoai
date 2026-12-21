import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fromGtp, toGtp } from '../shared/coords.js';
import { fmtLoss, quality } from '../shared/quality.js';
import type { KResponse } from '../server/katago.js';
import { parseSgf } from '../server/game.js';
import { Overlay, candidates } from '../server/overlay.js';
import { Session } from '../server/session.js';

const game = () => parseSgf(readFileSync('test/fixtures/93442676.sgf', 'utf8'), '93442676', 'bhbh');
const analysis = JSON.parse(readFileSync('test/fixtures/93442676.analysis.json', 'utf8'));
const open = () => { const s = new Session(); s.open(game()); s.analysis = analysis; return s; };
const cand = (move: string, lead: number, visits: number) => ({ move, lead, visits, pv: [move] });

describe('avis de KataGo sur le goban', () => {
  it('qualité et texte des pertes', () => {
    expect([0, 0.3, 1, 2, 6, 15].map(quality)).toEqual([1, 2, 3, 4, 5, 6]);
    expect([0, 0.5, 3, 6.14, 12.4].map(fmtLoss)).toEqual(['0', '−0.5', '−3', '−6.1', '−12']);
  });
  it('candidats : perte vue du joueur au trait, peu explorés et occupés écartés', () => {
    const t = { lead: 5, winrate: 0.6, visits: 100, cands: [cand('D4', 5, 50), cand('Q4', 7, 30), cand('K10', 9, 3), cand('C3', 6, 12), cand('pass', 9, 20)] };
    const free = (v: [number, number]) => toGtp(v) !== 'C3';
    expect(candidates(t, 'W', 19, free).map((c) => [toGtp(c.v), c.loss, c.best])).toEqual([['D4', 0, true], ['Q4', 2, false]]);
    expect(candidates(t, 'B', 19, free)[1].loss).toBe(0); // meilleur que le meilleur : bruit, pas un gain
  });
  it('sur la partie : le coup joué annoncé est le dernier coup de la position suivante', () => {
    const s = open();
    for (let n = 0; n < s.total; n++) {
      s.goTo(n); const before = s.view()!.ai!;
      s.goTo(n + 1); const after = s.view()!.ai!;
      const v = s.game!.moves[n].v;
      if (!v) continue;
      expect(before.played!.v).toEqual(v);
      expect(after.last!.v).toEqual(v);
    }
  });
  it('variante : analysée une fois à la demande, avec la position d\'avant ; pas de boucle sur erreur', async () => {
    const s = open();
    const asked: number[][] = [];
    let fail = false;
    const kata = { run: async (q: any): Promise<KResponse[]> => {
      asked.push(q.analyzeTurns);
      if (fail) throw new Error('panne');
      return q.analyzeTurns.map((turnNumber: number, i: number) => ({
        id: 'x', turnNumber, rootInfo: { scoreLead: i * 7, winrate: 0.5, visits: 10, currentPlayer: 'B' },
        moveInfos: [{ move: 'T1', visits: 10, order: 0, scoreLead: 0, winrate: 0.5, prior: 1, pv: ['T1'] }],
        ownership: q.includeOwnership ? Array(361).fill(0.123) : undefined,
      }));
    } };
    new Overlay(s, kata, 10, 0);
    const settle = () => new Promise((r) => setTimeout(r, 20));
    s.goTo(100);
    await settle();
    expect(asked).toEqual([]); // la partie vient de l'analyse de fond
    s.playVariation(['A1', 'A2', 'A3'].map((p) => fromGtp(p)), 'coach');
    expect(s.view()!.ai!.ready).toBe(false);
    await settle();
    expect(asked).toEqual([[102, 103]]);
    expect(s.view()!.ai!.last!.loss).toBe(s.game!.moves[99].color === 'W' ? 0 : 7);
    s.display = { ai: true, territory: true }; s.changed();
    await settle();
    expect(asked).toHaveLength(2);
    expect(s.view()!.ai!.ownership![0]).toBe(0.12);
    fail = true; s.goTo(50);
    await settle();
    expect(asked).toHaveLength(3);
  });
});
