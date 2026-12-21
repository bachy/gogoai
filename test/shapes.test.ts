import { describe, expect, it } from 'vitest';
import Board from '@sabaki/go-board';
import { analyzeShape, readLadder } from '../server/shapes.js';
import { fromGtp, toGtp, type Vertex } from '../shared/coords.js';

/** Plateau depuis des lignes : X noir, O blanc, . vide ; la première ligne est en haut. */
function board(rows: string[]) {
  const b = Board.fromDimensions(rows.length);
  rows.forEach((r, y) => [...r].forEach((c, x) => { if (c === 'X') b.set([x, y], 1); if (c === 'O') b.set([x, y], -1); }));
  return b;
}
const at = (p: string, n = 9) => fromGtp(p, n)!;
const g = (vs: Vertex[], n = 9) => vs.map((v) => toGtp(v, n)).sort();

describe('échelle', () => {
  const base = [
    '.........',
    '.........',
    '.........',
    '.........',
    '...OX....',
    '....OO...',
    '.........',
    '.........',
    '.........',
  ];
  it('marche jusqu\'au bord', () => {
    const r = readLadder(board(base), at('E5'));
    expect(r.outcome).toBe('captured');
    expect(r.moves[0]).toEqual({ color: 'W', v: at('E6') });
    expect(r.moves.at(-1)!.color).toBe('W');
  });
  it('cassée par une pierre amie sur la route', () => {
    const rows = [...base]; rows[1] = '......X..';
    const r = readLadder(board(rows), at('E5'));
    expect(r.outcome).toBe('escaped');
    expect(r.reason).toMatchObject({ kind: 'jonction', stone: at('G8') });
  });
  it('une pierre de l\'attaquant sur la route ne la casse pas', () => {
    const rows = [...base]; rows[0] = '........O';
    expect(readLadder(board(rows), at('E5')).outcome).toBe('captured');
  });
  it('chaîne en atari sans issue : prise tout de suite', () => {
    const b = board(['.........', '.........', '.........', '...X.....', '..XOX....', '..XO.X...', '...XX....', '.........', '.........']);
    const r = readLadder(b, at('D5'));
    expect(r.outcome).toBe('captured');
    expect(r.moves).toEqual([{ color: 'B', v: at('E4') }]);
  });
  it('le mauvais premier atari laisse sortir', () => {
    const r = readLadder(board(base), at('E5'), at('F5'));
    expect(r.outcome).toBe('escaped');
  });
  it('fuite par capture d\'une pierre en atari', () => {
    // la pierre blanche F4 n'a qu'une liberté : Noir la prend en fuyant
    const rows = [...base]; rows[6] = '.....X...'; rows[5] = '....OOX..'; rows[4] = '...OX.X..';
    const r = readLadder(board(rows), at('E5'), at('E6'));
    expect(r.outcome).toBe('escaped');
  });
});

describe('forme', () => {
  it('trois en ligne au bord : point vital au milieu', () => {
    const b = board([
      '.........', '.........', '.........', '.........', '.........', '.........',
      '.........',
      'XXXXX....',
      'X...X....',
    ]);
    const r = analyzeShape(b, at('A2'));
    expect(r.eyes).toHaveLength(1);
    expect(r.eyes[0].name).toBe('trois en ligne');
    expect(g(r.eyes[0].vital)).toEqual(['C1']);
  });
  it('trois coudé : point vital au coude', () => {
    const b = board([
      '.........', '.........', '.........', '.........', '.........', '.........',
      'XXX......',
      'X.XX.....',
      'X..X.....',
    ]);
    const r = analyzeShape(b, at('A1'));
    expect(r.eyes[0].name).toBe('trois coudé');
    expect(g(r.eyes[0].vital)).toEqual(['B1']);
  });
  it('carré de quatre, cinq massif, six du lapin', () => {
    const sq = analyzeShape(board([
      '.........', '.........', '.........', '.........', '.........',
      'XXXX.....', 'X..X.....', 'X..X.....', 'XXXX.....',
    ]), at('A1'));
    expect(sq.eyes[0].name).toBe('carré de quatre');
    const bulky = analyzeShape(board([
      '.........', '.........', '.........', '.........',
      'XXXX.....', 'X..X.....', 'X..X.....', 'X.XX.....', 'XXX......',
    ]), at('A1'));
    expect(bulky.eyes[0].name).toBe('cinq massif');
    expect(g(bulky.eyes[0].vital)).toEqual(['B3']);
    const rabbit = analyzeShape(board([
      '.........', '.........', '.........', '.........',
      '.XXX.....', 'XX.XX....', 'X...X....', 'XX..X....', '.XXXX....',
    ]), at('B1'));
    const six = rabbit.eyes.find((e) => e.points.length === 6)!;
    expect(six.name).toBe('six du lapin');
    expect(g(six.vital)).toEqual(['C3']);
  });
  it('faux œil au centre, vrai œil, œil menacé', () => {
    const b = board([
      '.........',
      '.........',
      '.........',
      '...OXO...',
      '...X.X...',
      '....X....',
      '.........',
      '.........',
      '.........',
    ]);
    const e = analyzeShape(b, at('E6')).eyes.find((x) => x.points.length === 1)!;
    expect(e.verdict).toMatch(/^faux œil/);
    expect(g(e.falseEye!.diagonals)).toEqual(['D6', 'F6']);
    const b2 = board(['.........', '.........', '.........', '....X....', '...X.X...', '....X....', '...X.....', '.........', '.........']);
    const e2 = analyzeShape(b2, at('E6')).eyes[0];
    expect(e2.verdict).toMatch(/^vrai œil pour l'instant/);
  });
  it('œil au bord : faux dès une diagonale adverse', () => {
    const b = board(['.........', '.........', '.........', '.........', '.........', '.........', '.........', 'XXO......', 'X.X......']);
    const e = analyzeShape(b, at('A1')).eyes[0];
    expect(e.verdict).toMatch(/^faux œil/);
  });
  it('point de coupe et triangle vide', () => {
    const b = board([
      '.........', '.........', '.........',
      '...XO....',
      '....X....',
      '...XX....',
      '...X.....',
      '.........', '.........',
    ]);
    const r = analyzeShape(b, at('D6'));
    expect(r.cuts.map((c) => toGtp(c.at, 9))).toEqual(['D5']);
    expect(r.emptyTriangles.length).toBeGreaterThan(0);
  });
});
