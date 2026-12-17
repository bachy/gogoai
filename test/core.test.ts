import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import Board from '@sabaki/go-board';
import { fromGtp, toGtp, fromSgf, dist, fmtLead } from '../shared/coords.js';
import { parseSgf, play, boardsFor, toPlayAfter } from '../server/game.js';
import { Session } from '../server/session.js';
import { buildQuery } from '../server/katago.js';

const fixture = (id: string) => parseSgf(readFileSync(`test/fixtures/${id}.sgf`, 'utf8'), id, 'bhbh');

describe('coordonnées', () => {
  it('lettres sans I, ligne 1 en bas', () => {
    expect(toGtp([0, 18])).toBe('A1');
    expect(toGtp([8, 0])).toBe('J19');
    expect(toGtp([18, 0])).toBe('T19');
    expect(fromGtp('K10')).toEqual([9, 9]);
    expect(fromGtp('j19')).toEqual([8, 0]);
    expect(fromGtp('pass')).toBeNull();
    expect(() => fromGtp('I5')).toThrow();
    expect(() => fromGtp('A20')).toThrow();
  });
  it('aller-retour SGF ↔ GTP', () => {
    expect(toGtp(fromSgf('dp'))).toBe('D4');
    expect(toGtp(fromSgf('pd'))).toBe('Q16');
    expect(fromSgf('tt')).toBeNull();
    expect(fromSgf('')).toBeNull();
  });
  it('distance de Chebyshev et format des avances', () => {
    expect(dist([3, 3], [7, 5])).toBe(4);
    expect(dist(null, [1, 1])).toBe(Infinity);
    expect(fmtLead(62.3)).toBe('+62');
    expect(fmtLead(-2.04)).toBe('-2');
    expect(fmtLead(1.5)).toBe('+1.5');
  });
});

describe('SGF OGS', () => {
  it('lit la partie 93442676 (bhbh Blanc)', () => {
    const g = fixture('93442676');
    expect(g.userColor).toBe('W');
    expect(g.moves.length).toBe(262);
    expect(g.komi).toBe(6.5);
    expect(g.rules).toBe('japanese');
    expect(g.moves[0]).toEqual({ color: 'B', v: fromGtp('R16') });
    expect(g.moves[1].color).toBe('W');
  });
  it('lit la partie 93439583 (bhbh Noir)', () => {
    const g = fixture('93439583');
    expect(g.userColor).toBe('B');
    expect(toGtp(g.moves[0].v)).toBe('D4');
  });
  it('handicap : pierres AB, Blanc commence', () => {
    const g = parseSgf('(;FF[4]SZ[19]KM[0.5]HA[2]AB[dp][pd]PB[x]PW[bhbh];W[dd];B[pp])', 'h', 'bhbh');
    expect(g.handicap.map((v) => toGtp(v))).toEqual(['D4', 'Q16']);
    expect(g.firstPlayer).toBe('W');
    expect(toPlayAfter(g, 0)).toBe('W');
    expect(toPlayAfter(g, 1)).toBe('B');
    const q = buildQuery(g, { maxVisits: 10 });
    expect(q.initialStones).toEqual([['B', 'D4'], ['B', 'Q16']]);
    expect(q.initialPlayer).toBe('W');
    expect(q.moves).toEqual([['W', 'D16'], ['B', 'Q4']]);
  });
  it('passe codée tt ou vide', () => {
    const g = parseSgf('(;FF[4]SZ[19];B[dd];W[tt];B[])', 'p', 'bhbh');
    expect(g.moves.map((m) => m.v)).toEqual([[3, 3], null, null]);
    expect(buildQuery(g, { maxVisits: 1 }).moves.map((m) => m[1])).toEqual(['D16', 'pass', 'pass']);
  });
  it('rejoue toute la partie sans erreur', () => {
    const g = fixture('93442676');
    const boards = boardsFor(g);
    expect(boards.length).toBe(263);
  });
});

describe('règles', () => {
  const B = (rows: string[]) => {
    const b = Board.fromDimensions(5);
    rows.forEach((r, y) => [...r].forEach((c, x) => c !== '.' && b.set([x, y], c === 'X' ? 1 : -1)));
    return b;
  };
  it('capture', () => {
    const b = B(['.X...', 'XO...', '.X...', '.....', '.....']);
    const r = play(b, 'B', [2, 1]);
    expect(r.captured).toEqual([[1, 1]]);
    expect(r.board.get([1, 1])).toBe(0);
  });
  it('suicide interdit, point occupé', () => {
    const b = B(['.X...', 'X....', '.....', '.....', '.....']);
    expect(() => play(b, 'W', [0, 0])).toThrow(/suicide/);
    expect(() => play(b, 'W', [1, 0])).toThrow(/occupé/);
  });
  it('ko : reprise immédiate interdite, permise après un autre coup', () => {
    // .XO..
    // X.XO.   Noir prend en B4 ? On monte un ko classique.
    const b = B(['.XO..', 'XO.O.', '.XO..', '.....', '.....']);
    const r1 = play(b, 'B', [2, 1]); // Noir capture B2 (O en [1,1])
    expect(r1.captured).toEqual([[1, 1]]);
    expect(() => play(r1.board, 'W', [1, 1])).toThrow(/ko/);
    const r2 = play(r1.board, 'W', [4, 4]); // menace ailleurs
    const r3 = play(r2.board, 'B', [4, 3]);
    expect(() => play(r3.board, 'W', [1, 1])).not.toThrow();
  });
});

describe('session et variantes', () => {
  it('variante numérotée, annulation, contexte utilisateur', () => {
    const s = new Session();
    s.open(fixture('93442676'));
    s.goTo(100);
    expect(s.position().toPlay).toBe('B');
    s.playVariation([fromGtp('A1'), fromGtp('A2')], 'coach', { reset: true });
    const v = s.view()!;
    expect(v.variation?.moves).toEqual(['A1', 'A2']);
    expect(v.markers.filter((m) => m.type === 'label').map((m) => m.label)).toEqual(['1', '2']);
    expect(s.position().toPlay).toBe('B');
    s.undoVariation();
    expect(s.view()!.variation?.moves).toEqual(['A1']);
    s.essai = true;
    s.userClick(fromGtp('B1')!);
    expect(s.takeUserContext()).toBe('[goban: coup 100 + essai N A1, B B1]');
    s.essai = false;
    s.userClick(fromGtp('K10')!);
    expect(s.takeUserContext()).toContain('point montré K10');
  });
  it('un coup illégal dans une variante ne pose rien', () => {
    const s = new Session();
    s.open(fixture('93442676'));
    s.goTo(10);
    const occupied = toGtp(s.game!.moves[0].v);
    expect(() => s.playVariation([fromGtp('A1'), fromGtp(occupied)], 'coach', { reset: true })).toThrow(/coup 2/);
    expect(s.variation).toBeNull();
  });
});
