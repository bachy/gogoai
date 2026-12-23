// Idées du coach : bilan d'une suite essayée en silence, et coups surprenants d'une partie. Sans KataGo ici : que des calculs.
import { type Color, colorName, fmtLead, fromGtp, sameV, signOf, toGtp } from '../shared/coords.js';
import type { GameAnalysis } from './analysis.js';
import type { Game, Move } from './game.js';

/** Avance de Noir et meilleur coup d'une position. */
export interface LineInfo { lead: number; best?: { move: string; pv: string[] } }

const BREAKS = 2;   // points perdus par un coup à partir desquels on le signale

/**
 * Bilan d'une suite : infos[i] est la position avant le coup i (la dernière : après la suite).
 * L'idée est celle du joueur qui commence. Les pertes de l'adversaire comptent à part :
 * une idée qui ne marche que s'il répond mal n'en est pas une.
 */
export function ideaReport(line: Move[], infos: LineInfo[], size: number, toPlay: Color): string {
  const me = line[0].color, s = signOf(me);
  const outOfTurn = me !== toPlay;   // le premier coup est offert : sa « perte » ne veut rien dire
  let mine = 0, theirs = 0;
  let broke = '', wishful = '';
  const steps = line.map((m, i) => {
    const point = toGtp(m.v, size);
    if (i === 0 && outOfTurn) return `1. ${m.color} ${point} (out of turn)`;
    const loss = Math.max(0, (infos[i].lead - infos[i + 1].lead) * signOf(m.color));
    if (m.color === me) mine += loss; else theirs += loss;
    const best = infos[i].best?.move;
    const bad = loss >= BREAKS;
    const better = bad && best && best !== point ? `, better ${best}` : '';
    if (bad && m.color === me) broke ||= `the idea loses points at number ${i + 1} (${point}${better})`;
    if (bad && m.color !== me) wishful ||= `${colorName(m.color)}'s number ${i + 1} (${point}) is a mistake${better}: do not count on it, try the idea against the better answer`;
    return `${i + 1}. ${m.color} ${point} ${fmtLead(-loss)}${better}`;
  });
  const before = infos[0].lead * s, after = infos.at(-1)!.lead * s;
  const next = infos.at(-1)!.best;
  return [
    steps.join(' · '),
    `lead of ${colorName(me)} ${fmtLead(before)} → ${fmtLead(after)} · lost by ${colorName(me)}'s moves ${mine.toFixed(1)} · lost by the opponent's moves ${theirs.toFixed(1)}`,
    broke, wishful,
    next ? `expected next: ${next.pv.slice(0, 5).join(' ')}` : '',
  ].filter(Boolean).join('\n');
}

export interface Surprise {
  n: number;          // coups déjà joués : la trouvaille est le coup n+1
  color: Color;
  move: string;
  prior: number;      // probabilité donnée par le réseau avant toute recherche
  loss: number; best: string; pv: string[];
  played: boolean;
}

export const SURPRISE = {
  fromMove: 10,       // avant, les coins se valent tous : rien de surprenant à en dire
  maxPrior: 0.05,     // le réseau n'y pense presque pas
  maxLoss: 1,         // … et pourtant le coup vaut le meilleur, à un point près
  minShare: 0.1,      // part des visites sous laquelle l'estimation ne vaut rien
};

/** Coups peu naturels mais bons, les plus surprenants d'abord ; un même point n'est cité qu'une fois. */
export function surprises(g: Game, a: GameAnalysis, policies: number[][], color: Color | null): Surprise[] {
  const out: Surprise[] = [];
  g.moves.forEach((next, n) => {
    const turn = a.turns[n], policy = policies[n];
    if (n < SURPRISE.fromMove || !turn?.cands.length || !policy?.length || (color && next.color !== color)) return;
    const s = signOf(next.color), best = turn.cands[0];
    for (const c of turn.cands) {
      const v = fromGtp(c.move, g.size);
      if (!v) continue;
      const prior = policy[v[1] * g.size + v[0]];
      const loss = Math.max(0, (best.lead - c.lead) * s);
      if (prior < 0 || prior > SURPRISE.maxPrior || loss > SURPRISE.maxLoss || c.visits < SURPRISE.minShare * turn.visits) continue;
      out.push({ n, color: next.color, move: c.move, prior, loss, best: best.move, pv: c.pv, played: sameV(next.v, v) });
    }
  });
  out.sort((x, y) => +y.played - +x.played || x.prior - y.prior);   // un coup trouvé en vrai passe devant
  const seen = new Set<string>();
  return out.filter((x) => { const k = x.color + x.move; return !seen.has(k) && !!seen.add(k); });
}
