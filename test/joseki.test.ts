import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanDescription, CORNERS, cornerSequence, fromOje, inCorner, JosekiExplorer, type OjeNode, toOje } from '../server/joseki.js';
import { fromGtp, toGtp, type Color } from '../shared/coords.js';
import type { Move } from '../server/game.js';

const mv = (s: string): Move[] => s.split(' ').map((t) => ({ color: t[0] as Color, v: t.slice(1) === 'pass' ? null : fromGtp(t.slice(1), 19) }));
const node = (id: string, placement: string, category: string, next: [string, string, string][], description = ''): OjeNode =>
  ({ node_id: id, placement, category, description, next_moves: next.map(([placement, category, node_id]) => ({ placement, category, node_id })) });

// base miniature : hoshi, approche au cavalier, réponse, tenuki…
const DB: Record<string, OjeNode> = {
  root: node('root', 'root', 'IDEAL', [['Q16', 'IDEAL', '1'], ['K10', 'GOOD', '9']]),
  1: node('1', 'Q16', 'IDEAL', [['R14', 'IDEAL', '2'], ['R15', 'MISTAKE', '7']]),
  2: node('2', 'R14', 'IDEAL', [['O17', 'IDEAL', '3'], ['pass', 'GOOD', '4'], ['D4', 'GOOD', '8']], '## Knight approach\n\nThe most **common** approach. <Position: 12>'),
  3: node('3', 'O17', 'IDEAL', [['R17', 'IDEAL', '5']]),
  4: node('4', 'pass', 'GOOD', []),
  5: node('5', 'R17', 'IDEAL', []),
  7: node('7', 'R15', 'MISTAKE', [['Q15', 'IDEAL', '10']]),
  10: node('10', 'Q15', 'IDEAL', [['Q14', 'IDEAL', '11']]),
  11: node('11', 'Q14', 'IDEAL', [], 'See <position: 12>'),
  12: node('12', 'Q14', 'IDEAL', [['P17', 'GOOD', '13']], 'Same shape, other order.'),
};
function db() {
  const calls: string[] = [];
  const j = new JosekiExplorer(mkdtempSync(join(tmpdir(), 'oje-')), async (id) => { calls.push(id); return DB[id]; });
  return { j, calls };
}

describe('repère de la base', () => {
  it('aller-retour dans les quatre coins, avec et sans symétrie', () => {
    for (const c of CORNERS) for (const flip of [false, true]) for (const p of ['D4', 'C3', 'R16', 'F17', 'K10']) {
      const v = fromGtp(p, 19)!;
      expect(fromOje(toOje(v, c, flip), c, flip)).toEqual(v);
    }
  });
  it('chaque hoshi est Q16 dans le repère de son coin', () => {
    expect(toGtp(toOje(fromGtp('D4')!, 'bottom-left', false))).toBe('Q16');
    expect(toGtp(toOje(fromGtp('D16')!, 'top-left', false))).toBe('Q16');
    expect(toGtp(toOje(fromGtp('Q4')!, 'bottom-right', false))).toBe('Q16');
    expect(inCorner(fromGtp('K10')!, 'bottom-left')).toBe(true);
    expect(inCorner(fromGtp('L10')!, 'bottom-left')).toBe(false);
  });
});

describe('séquence d\'un coin', () => {
  it('ignore les autres coins et marque les tenuki', () => {
    const s = cornerSequence(mv('BQ16 WD4 BR14 WQ4 BO17'), 'top-right');
    expect(s.map((m) => `${m.color}${m.v ? toGtp(m.v) : 'pass'}`)).toEqual(['BQ16', 'Wpass', 'BR14', 'Wpass', 'BO17']);
  });
  it('Blanc joue en premier dans le coin : la séquence commence par lui', () => {
    expect(cornerSequence(mv('BD4 WQ16 BQ4 WR14'), 'top-right').map((m) => m.color)).toEqual(['W', 'B', 'W']);
  });
});

describe('comparaison à la base', () => {
  it('séquence connue, dans le coin bas-gauche et en miroir (approche F3 = R14 transposé)', async () => {
    const { j } = db();
    const m = (await j.match(mv('BD4 WF3 BC6'), 'bottom-left'))!;
    expect(m.flip).toBe(true);
    expect(m.leftAt).toBeNull();
    expect(m.known.map((k) => k.category)).toEqual(['IDEAL', 'IDEAL', 'IDEAL']);
    // suite R17 de la base, ramenée dans le coin et l'orientation de la partie
    expect(j.continuations(m)).toEqual([{ p: toGtp(fromOje(fromGtp('R17')!, 'bottom-left', true)), category: 'IDEAL' }]);
  });
  it('erreur signalée, puis sortie de la base', async () => {
    const { j } = db();
    const m = (await j.match(mv('BQ16 WR15 BS12'), 'top-right'))!;
    expect(m.known.map((k) => k.category)).toEqual(['IDEAL', 'MISTAKE']);
    expect(m.leftAt).toBe(2);
    expect(j.continuations(m)).toEqual([{ p: 'Q15', category: 'IDEAL' }]);
  });
  it('suit les renvois vers la même position', async () => {
    const { j } = db();
    const m = (await j.match(mv('BQ16 WR15 BQ15 WQ14'), 'top-right'))!;
    expect(m.leftAt).toBeNull();
    expect(m.node.description).toBe('Same shape, other order.');
    expect(j.continuations(m)).toEqual([{ p: 'P17', category: 'GOOD' }]);
  });
  it('tenuki reconnu ; suites ailleurs sur le goban écartées ; cache', async () => {
    const { j, calls } = db();
    const m = (await j.match(mv('BQ16 WR14 BD4'), 'top-right'))!;
    expect(m.leftAt).toBeNull();                       // BD4 est hors du coin : le coin s'arrête à R14, Noir a joué ailleurs
    expect(j.continuations(m).map((c) => c.p)).toEqual(['O17', 'tenuki']);   // D4 (autre coin) écarté
    const n = calls.length;
    await j.match(mv('BQ16 WR14'), 'top-right');
    expect(calls.length).toBe(n);                      // tout vient du cache
  });
  it('commentaire nettoyé, repères ramenés dans la partie', async () => {
    expect(cleanDescription(DB[2].description)).toBe('Knight approach The most common approach. (other position)');
    expect(cleanDescription('Play <A:Q10>.<br>Then <B:R13>.', 400, (p) => p.toLowerCase())).toBe('Play [A q10]. Then [B r13].');
    const { j } = db();
    const m = (await j.match(mv('BD4'), 'bottom-left'))!;
    expect(j.describe({ ...m, node: { ...m.node, description: 'see <A:R14>' } })).toBe(`see [A ${toGtp(fromOje(fromGtp('R14')!, 'bottom-left', m.flip))}]`);
  });
});
