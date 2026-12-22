// Stats calculées sans IA à partir de l'analyse complète (section 5 du plan).
import { type Color, type Vertex, dist, fromGtp, toGtp, sameV, signOf, fmtLead } from '../shared/coords.js';
import { type Game, boardsFor } from './game.js';
import type { GameAnalysis, TurnInfo } from './analysis.js';

export interface MoveStat {
  n: number;            // numéro du coup (1-based)
  color: Color;
  move: string;         // coup joué (GTP)
  loss: number;         // points perdus (point de vue du joueur), ≥ 0 en pratique
  best: string;
  good: string[];       // alternatives à moins de 2 points du meilleur
  follow: boolean;      // suivi : près du dernier coup adverse alors que le meilleur est loin
  missedPunish: boolean;
  phase: 1 | 2 | 3 | 4;
}

export interface IgnoredStreak { points: string[]; from: number; to: number; count: number; loss: number }

export interface KeyMoment { n: number; move: string; loss: number; best: string; streak?: IgnoredStreak; endN?: number }

export const THRESH = {
  goodWithin: 2,     // alternatives « à moins de 2 points »
  followDist: 4,
  punish: 10,
  ignoreWithin: 1.5, // un point « encore bon » : à moins de 1,5 pt du meilleur
  ignoreMinLoss: 1,  // le coup joué à la place doit perdre au moins ça
  ignoreMinCount: 3,
  ignoreMaxGap: 1,   // tours tolérés où le point n'apparaît pas dans l'analyse
  momentMinLoss: 3,
};

export const phaseOf = (n: number): 1 | 2 | 3 | 4 => (n <= 40 ? 1 : n <= 100 ? 2 : n <= 160 ? 3 : 4);
export const PHASES = ['', '1-40', '41-100', '101-160', '161+'];

/** Avance du point de vue de `c` au tour t. */
const leadFor = (t: TurnInfo, c: Color) => t.lead * signOf(c);

export function moveStats(g: Game, a: GameAnalysis): MoveStat[] {
  const out: MoveStat[] = [];
  for (let i = 0; i < g.moves.length; i++) {
    const before = a.turns[i], after = a.turns[i + 1];
    if (!before || !after) continue;
    const m = g.moves[i];
    const loss = leadFor(before, m.color) - leadFor(after, m.color);
    const bestC = before.cands[0];
    const bestLead = bestC ? bestC.lead * signOf(m.color) : 0;
    const good = before.cands.filter((c) => bestLead - c.lead * signOf(m.color) < THRESH.goodWithin).map((c) => c.move);
    const prevOpp = i > 0 ? g.moves[i - 1].v : null;
    const bestV = bestC && bestC.move !== 'pass' ? fromGtp(bestC.move, g.size) : null;
    const follow = !!prevOpp && !!m.v && dist(m.v, prevOpp) <= THRESH.followDist && dist(bestV, prevOpp) > THRESH.followDist;
    let missedPunish = false;
    if (i > 0 && a.turns[i - 1]) {
      const opp = g.moves[i - 1];
      const oppLoss = leadFor(a.turns[i - 1]!, opp.color) - leadFor(before, opp.color);
      missedPunish = oppLoss >= THRESH.punish && loss >= THRESH.punish;
    }
    out.push({
      n: i + 1, color: m.color, move: toGtp(m.v, g.size), loss: Math.round(loss * 10) / 10,
      best: bestC?.move ?? '?', good, follow, missedPunish, phase: phaseOf(i + 1),
    });
  }
  return out;
}

/**
 * Points ignorés : un même point (ou un point voisin, ex. G9/H8) reste parmi les meilleurs
 * coups du joueur plusieurs tours de suite, sans être joué, alors que le joueur perd des points ailleurs.
 */
export function ignoredStreaks(g: Game, a: GameAnalysis, color: Color): IgnoredStreak[] {
  const boards = boardsFor(g);
  type Open = { turns: Map<number, number>; points: Map<string, number>; last: Vertex[]; miss: number };
  const done: Open[] = [];
  let open: Open[] = [];
  for (let i = 0; i < g.moves.length; i++) {
    const m = g.moves[i];
    if (m.color !== color) continue;
    const t = a.turns[i], after = a.turns[i + 1];
    if (!t || !after || !t.cands.length) continue;
    const s = signOf(color);
    const bestLead = t.cands[0].lead * s;
    const loss = leadFor(t, color) - leadFor(after, color);
    const good = t.cands
      .filter((c) => c.move !== 'pass' && bestLead - c.lead * s < THRESH.ignoreWithin)
      .map((c) => fromGtp(c.move, g.size)!)
      .filter((v) => boards[i].get(v) === 0);
    const played = m.v;
    const next: Open[] = [];
    for (const st of open) {
      const hit = good.filter((v) => st.last.some((p) => dist(p, v) <= 1));
      const playedIt = st.last.some((p) => sameV(p, played)) || hit.some((v) => sameV(v, played));
      if (hit.length && !playedIt && loss >= THRESH.ignoreMinLoss) {
        st.turns.set(i + 1, loss);
        st.last = hit;
        st.miss = 0;
        for (const v of hit) { const k = toGtp(v, g.size); st.points.set(k, (st.points.get(k) ?? 0) + 1); }
        next.push(st);
      } else if (!playedIt && st.miss < THRESH.ignoreMaxGap && st.last.some((p) => boards[i].get(p) === 0 && !sameV(p, played))) {
        // tolérance : à faible nombre de visites, KataGo peut ne pas explorer le point un tour donné
        st.miss++;
        next.push(st);
      } else done.push(st);
    }
    const best = good[0];
    if (best && !sameV(best, played) && loss >= THRESH.ignoreMinLoss && !next.some((st) => st.last.some((p) => dist(p, best) <= 1))) {
      next.push({ turns: new Map([[i + 1, loss]]), points: new Map([[toGtp(best, g.size), 1]]), last: [best], miss: 0 });
    }
    open = next;
  }
  done.push(...open);
  // fusion des séquences qui se chevauchent dans le temps et partagent un point
  const span = (x: Open) => [Math.min(...x.turns.keys()), Math.max(...x.turns.keys())];
  const merged: Open[] = [];
  for (const st of done.sort((x, y) => span(x)[0] - span(y)[0])) {
    const tgt = merged.find((o) => {
      const [a0, a1] = span(o), [b0, b1] = span(st);
      return a0 <= b1 && b0 <= a1 && [...st.points.keys()].some((p) => o.points.has(p));
    });
    if (!tgt) { merged.push(st); continue; }
    for (const [n, l] of st.turns) tgt.turns.set(n, l);
    for (const [p, c] of st.points) tgt.points.set(p, Math.max(tgt.points.get(p) ?? 0, c));
  }
  return merged
    .filter((st) => st.turns.size >= THRESH.ignoreMinCount)
    .map((st) => {
      const [from, to] = span(st);
      const points = [...st.points.entries()].sort((x, y) => y[1] - x[1]).map(([p]) => p).slice(0, 2);
      const loss = Math.round([...st.turns.values()].reduce((t, l) => t + l, 0));
      return { points, from, to, count: st.turns.size, loss };
    })
    .sort((x, y) => y.loss - x.loss);
}

export function keyMoments(g: Game, a: GameAnalysis, color: Color, max = 8): KeyMoment[] {
  const stats = moveStats(g, a).filter((s) => s.color === color);
  const streaks = ignoredStreaks(g, a, color);
  const moments: KeyMoment[] = [];
  const covered = new Set<number>();
  for (const st of streaks) {
    const inStreak = stats.filter((s) => s.n >= st.from && s.n <= st.to);
    const worst = inStreak.reduce((x, y) => (y.loss > x.loss ? y : x), inStreak[0]);
    if (!worst || moments.some((m) => m.n === worst.n)) continue; // même pire coup : séquence redondante
    inStreak.forEach((s) => covered.add(s.n));
    moments.push({ n: worst.n, move: worst.move, loss: worst.loss, best: worst.best, streak: st });
  }
  for (const s of stats) {
    if (covered.has(s.n) || s.loss < THRESH.momentMinLoss) continue;
    moments.push({ n: s.n, move: s.move, loss: s.loss, best: s.best });
  }
  const weight = (m: KeyMoment) => (m.streak ? m.streak.loss : m.loss);
  return moments.sort((x, y) => weight(y) - weight(x)).slice(0, max).sort((x, y) => x.n - y.n);
}

export function fmtMoment(m: KeyMoment): string {
  if (m.streak) {
    const st = m.streak;
    return `${st.from}-${st.to} ${st.points.join('/')} ignored ${st.count}× (-${st.loss} in total; worst: ${m.n} ${m.move} ${fmtLead(-m.loss)}, better ${m.best})`;
  }
  return `${m.n} ${m.move} (${fmtLead(-m.loss)}, better ${m.best})`;
}

export interface PlayerSummary {
  games: number; moves: number;
  avgLoss: number;
  byPhase: { phase: string; moves: number; avgLoss: number; bigErrors: number }[];
  follow: number; followLoss: number;
  missedPunish: number;
  ignored: number; ignoredLoss: number;
  bigErrors: number; // ≥ 5 points
}

export function summarizePlayer(items: { game: Game; analysis: GameAnalysis }[]): PlayerSummary {
  const all: MoveStat[] = [];
  let ignored = 0, ignoredLoss = 0;
  for (const { game, analysis } of items) {
    if (!game.userColor) continue;
    all.push(...moveStats(game, analysis).filter((s) => s.color === game.userColor));
    for (const st of ignoredStreaks(game, analysis, game.userColor)) { ignored++; ignoredLoss += st.loss; }
  }
  const pos = (s: MoveStat) => Math.max(0, s.loss);
  const avg = (xs: MoveStat[]) => (xs.length ? Math.round((xs.reduce((t, s) => t + pos(s), 0) / xs.length) * 10) / 10 : 0);
  const follows = all.filter((s) => s.follow && s.loss >= 2);
  return {
    games: items.length, moves: all.length, avgLoss: avg(all),
    byPhase: [1, 2, 3, 4].map((p) => {
      const xs = all.filter((s) => s.phase === p);
      return { phase: PHASES[p], moves: xs.length, avgLoss: avg(xs), bigErrors: xs.filter((s) => s.loss >= 5).length };
    }),
    follow: follows.length, followLoss: Math.round(follows.reduce((t, s) => t + pos(s), 0)),
    missedPunish: all.filter((s) => s.missedPunish).length,
    ignored, ignoredLoss,
    bigErrors: all.filter((s) => s.loss >= 5).length,
  };
}
