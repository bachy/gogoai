// Ce que KataGo pense de la position affichée : coups candidats, coup joué ensuite, dernier coup, territoire.
import { type Color, type Vertex, fromGtp, sameV, signOf } from '../shared/coords.js';
import type { AiView } from '../shared/protocol.js';
import { type TurnInfo, summarize } from './analysis.js';
import { buildQuery, type KataGo, type Query } from './katago.js';
import type { Session } from './session.js';
import type { Pos } from './tree.js';
import { t } from '../shared/i18n.js';

const MAX_CANDS = 6;
const MIN_SHARE = 0.1; // part des visites sous laquelle un candidat n'est pas fiable

const r1 = (x: number) => Math.round(x * 10) / 10;

/** Candidats à afficher ; l'écart est compté par rapport au meilleur, pour le joueur au trait. */
export function candidates(t: TurnInfo, toPlay: Color, size: number, isFree: (v: Vertex) => boolean): AiView['cands'] {
  const s = signOf(toPlay);
  const best = t.cands[0];
  const all = t.cands.slice(0, MAX_CANDS).flatMap((c, i) => {
    const v = fromGtp(c.move, size);
    if (!v || !isFree(v)) return [];
    return [{ v, loss: r1(Math.max(0, (best.lead - c.lead) * s)), best: i === 0, pv: c.pv, solid: c.visits >= MIN_SHARE * t.visits }];
  });
  const solid = all.some((c) => c.solid && !c.best);
  return all.filter((c) => c.best || c.solid || !solid).map(({ solid: _, ...c }) => c);
}

/** Points perdus par un coup, d'après les analyses avant et après. */
export function lossOf(before: TurnInfo | null, after: TurnInfo | null, color: Color): number | null {
  return before && after ? r1(Math.max(0, (before.lead - after.lead) * signOf(color))) : null;
}

export function aiView(s: Session): AiView {
  const g = s.requireGame();
  const { board, toPlay, last } = s.position();
  const info = s.infoAt(s.cur);
  const cands = info ? candidates(info, toPlay, g.size, (v) => board.get(v) === 0) : [];
  const next = s.nextMove();
  const prev = s.before();
  let played: AiView['played'] = null;
  if (next?.move.v) {
    const { v } = next.move;
    const measured = lossOf(info, s.infoAt(next.pos), next.move.color);
    const cand = cands.find((c) => sameV(c.v, v));
    // un candidat garde son écart affiché : même recherche que ses voisins
    played = { v, loss: cand ? cand.loss : measured };
  }
  const lastLoss = prev && last ? lossOf(s.infoAt(prev), info, last.color) : null;
  return {
    ready: !!info,
    cands, played,
    last: last?.v && lastLoss !== null ? { v: last.v, loss: lastLoss } : null,
    ownership: s.display.territory ? s.ownershipAt(s.cur) : null,
  };
}

/** Analyse à la demande ce que l'analyse de fond ne donne pas : les variantes et le territoire. */
export class Overlay {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private failed = '';

  constructor(private s: Session, private kata: Pick<KataGo, 'run'>, private visits: number, private delay = 200) {
    s.on('view', () => this.check());
  }

  private missing(): { pos: Pos; key: string } | null {
    const { s } = this;
    if (!s.game) return null;
    const needMoves = s.display.ai && !!s.cur.rev && s.cur.step > 0 && !s.infoAt(s.cur);
    const needOwner = s.display.territory && !s.ownershipAt(s.cur);
    const key = s.keyOf(s.cur);
    return (needMoves || needOwner) && key !== this.failed ? { pos: s.cur, key } : null;
  }

  private check() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.running && this.missing()) this.timer = setTimeout(() => this.run(), this.delay); // laisse défiler vite
  }

  private async run() {
    this.timer = null;
    const todo = this.missing();
    if (!todo || this.running) return;
    this.running = true;
    const { s } = this, g = s.requireGame(), { pos, key } = todo;
    try {
      const { moves } = s.position(pos);
      // la position d'avant aussi, si elle manque : elle sert à juger le dernier coup
      const prev = pos.rev && pos.step > 0 ? s.before(pos) : null;
      const turns = prev && !s.infoAt(prev) ? [moves.length - 1, moves.length] : [moves.length];
      const extra: Partial<Query> & { maxVisits: number } = { maxVisits: this.visits, analyzeTurns: turns, includeOwnership: s.display.territory, priority: 5 };
      for (const r of await this.kata.run(buildQuery({ ...g, moves }, extra))) {
        if (s.game !== g) return;
        s.remember(r.turnNumber === moves.length ? key : s.keyOf(prev!), summarize(r), r.ownership);
      }
    } catch (e: any) {
      this.failed = key; // ne pas réessayer en boucle la même position
      s.emit('status', t('msg.analysisFailed', { msg: e.message }));
    } finally {
      this.running = false;
      s.changed(); // rafraîchit, et relance pour la position affichée si elle a changé entre-temps
    }
  }
}
