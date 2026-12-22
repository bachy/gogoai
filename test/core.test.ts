import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Board from '@sabaki/go-board';
import { fromGtp, toGtp, fromSgf, dist, fmtLead } from '../shared/coords.js';
import { parseSgf, play, boardsFor, toPlayAfter } from '../server/game.js';
import { Session } from '../server/session.js';
import { findRefs, qualify, splitRef } from '../shared/refs.js';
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
    expect(() => play(b, 'W', [1, 0])).toThrow(/occupied/);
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
  const at = (n: number) => {
    const s = new Session();
    s.open(fixture('93442676'));
    s.goTo(n);
    return s;
  };
  const pts = (...p: string[]) => p.map((x) => fromGtp(x));

  it('variante numérotée, essai, annulation, contexte utilisateur', () => {
    const s = at(100);
    expect(s.position().toPlay).toBe('B');
    s.playVariation(pts('A1', 'A2'), 'coach');
    expect(s.ref).toBe('V1.2');
    expect(s.view()!.markers.map((m) => m.label)).toEqual(['1', '2']);
    s.undo(); // un coup du coach ne s'annule pas
    expect(s.ref).toBe('V1.2');
    s.show('V1.1');
    s.essai = true;
    s.userClick(fromGtp('B1')!);
    expect(s.ref).toBe('V1a.2'); // l'essai bifurque, V1 reste intacte
    expect(s.tree.get('V1')!.moves).toHaveLength(2);
    expect(s.takeUserContext()).toBe("[goban: move 100 · V1a.2 (user's trial): B A1, W B1]");
    s.undo();
    expect(s.ref).toBe('V1.1');
    expect(s.tree.get('V1a')).toBeUndefined();
    s.essai = false;
    s.userClick(fromGtp('K10')!);
    expect(s.takeUserContext()).toContain('point shown K10');
  });
  it('un coup illégal ne pose rien et ne crée pas de variante', () => {
    const s = at(10);
    const occupied = toGtp(s.game!.moves[0].v);
    expect(() => s.playVariation(pts('A1', occupied), 'coach')).toThrow(/move 2/);
    expect(s.tree.revs).toHaveLength(0);
    expect(s.ref).toBe('10');
  });
  it('une suite déjà jouée rouvre sa variante', () => {
    const s = at(100);
    s.playVariation(pts('A1', 'A2', 'B1'), 'coach');
    s.goTo(100);
    s.playVariation(pts('A1', 'A2'), 'coach');
    expect(s.ref).toBe('V1.2');
    s.playVariation(pts('A1', 'C1'), 'coach');
    expect(s.ref).toBe('V1a.2');
    s.goTo(100);
    s.playVariation(pts('A1', 'C1', 'D1'), 'coach');
    expect(s.ref).toBe('V1a.3');
    expect(s.tree.revs.map((r) => r.id)).toEqual(['V1', 'V1a']);
  });
  it('les marques restent attachées à leur position', () => {
    const s = at(50);
    s.mark([{ v: fromGtp('K10')!, type: 'triangle' }], 'coach');
    expect(s.ref).toBe('V1.0');
    s.goTo(60);
    expect(s.view()!.markCount).toBe(0);
    s.show('V1');
    expect(s.view()!.markCount).toBe(1);
    s.goTo(50);
    s.mark([{ v: fromGtp('K10')!, type: 'triangle' }], 'coach');
    expect(s.tree.revs).toHaveLength(1); // même annotation : pas de doublon
    s.clearMarks();
    expect(s.ref).toBe('50');
  });
  it('navigation : ordre de l\'arbre, début et fin de branche', () => {
    const s = at(100);
    s.playVariation(pts('A1', 'A2'), 'coach');
    s.playVariation(pts('B1'), 'user', { from: 'shown' });
    expect(s.ref).toBe('V1a.3');
    s.goTo(40);
    s.playVariation(pts('A1'), 'coach');
    expect(s.tree.ordered().map((r) => r.id)).toEqual(['V2', 'V1', 'V1a']);
    s.show('V1.1');
    s.nav('end'); expect(s.ref).toBe('V1.2');
    s.nav('start'); expect(s.ref).toBe('100'); // coup d'où part la variante
    s.nav('start'); expect(s.ref).toBe('0');
  });
  it('arbre relu du disque, numéros jamais réutilisés', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gogoai-'));
    const s = new Session(dir);
    s.open(fixture('93442676'));
    s.goTo(100);
    s.playVariation(pts('A1'), 'coach');
    s.goTo(100);
    s.playVariation(pts('B1'), 'coach');
    s.renameRev('V2', 'mon titre', 'user');
    s.renameRev('V2', 'titre du coach', 'coach');
    s.deleteRev('V1');
    const t = new Session(dir);
    t.open(fixture('93442676'));
    expect(t.tree.revs.map((r) => [r.id, r.title])).toEqual([['V2', 'mon titre']]);
    t.goTo(100);
    t.playVariation(pts('A1'), 'coach');
    expect(t.ref).toBe('V3.1');
    expect(() => t.show('V1')).toThrow(/unknown/);
    expect(() => t.show('V2.9')).toThrow(/step 1/);
  });
});

describe('références dans le chat', () => {
  it('variantes et coups, sans confondre avec un point du goban', () => {
    const refs = (s: string) => findRefs(s).map((r) => r.ref);
    expect(refs('Regarde V2.3, puis V12a. Et V2a1.4 ?')).toEqual(['V2.3', 'V12a', 'V2a1.4']);
    expect(refs('au coup 95, Noir R2')).toEqual(['95']);
    expect(refs('V2.')).toEqual(['V2']);
    expect(refs('at move 95, then Move 7; coup 12; remove 3')).toEqual(['95', '7', '12']);   // toutes les langues, historique mêlé
    expect(refs('AV2 Vrai')).toEqual([]);
  });

  it('étiquette de partie devant la référence', () => {
    const labels = ['CoenLoss', 'cirovac 20/12/26', 'cirovac 20/12/26 (2)'];
    const hits = findRefs('Contre CoenLoss coup 37, puis cirovac 20/12/26 (2) V4.1 et coup 12. XCoenLoss coup 3', labels);
    expect(hits.map((h) => [h.game, h.ref])).toEqual([
      ['CoenLoss', '37'], ['cirovac 20/12/26 (2)', 'V4.1'], [undefined, '12'], [undefined, '3'],
    ]);
    const t = 'Contre CoenLoss coup 37';
    expect(t.slice(hits[0].index, hits[0].index + hits[0].length)).toBe('CoenLoss coup 37');
    expect(findRefs('Contre CoenLoss coup 37').map((h) => h.game)).toEqual([undefined]);   // étiquette inconnue
  });

  it('référence qualifiée par l\'id de la partie', () => {
    expect(qualify('V4.1', '93526206')).toBe('93526206:V4.1');
    expect(qualify('37')).toBe('37');
    expect(splitRef('93526206:V4.1')).toEqual({ game: '93526206', ref: 'V4.1' });
    expect(splitRef('V4.1')).toEqual({ game: null, ref: 'V4.1' });
  });
});
