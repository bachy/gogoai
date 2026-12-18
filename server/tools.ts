// Outils du coach : chaque outil renvoie un texte court (jamais de JSON KataGo brut).
import { z } from 'zod';
import { type Color, type Vertex, colorName, fmtLead, fromGtp, other, signOf, toGtp } from '../shared/coords.js';
import type { MarkerType } from '../shared/protocol.js';
import { type Game, type Move, parseSgf, signToChar } from './game.js';
import { buildQuery, type KataGo, type KResponse } from './katago.js';
import type { AnalysisStore, GameAnalysis } from './analysis.js';
import { fmtMoment, keyMoments, moveStats, summarizePlayer } from './stats.js';
import type { Ogs, GameListItem } from './ogs.js';
import type { Session } from './session.js';
import type { Config } from './config.js';

export interface ToolDef {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  run: (args: any) => Promise<string>;
}

export class Coach {
  private gameList: GameListItem[] = [];

  constructor(
    private cfg: Config,
    private s: Session,
    private kata: KataGo,
    private store: AnalysisStore,
    private ogs: Ogs,
  ) {}

  // ---------- helpers ----------

  private g(): Game { return this.s.requireGame(); }
  private pt(p: string): Vertex {
    const v = fromGtp(p, this.g().size);
    if (!v) throw new Error(`point attendu, pas « ${p} »`);
    return v;
  }
  private gtp(v: Vertex | null) { return toGtp(v, this.g().size); }
  /** Couleur de référence pour l'avance : l'utilisateur (ou Noir). */
  private ref(): Color { return this.g().userColor ?? 'B'; }
  private refName(): string { return this.g().userColor ? this.cfg.ogsUser : 'Noir'; }
  private leadRef(leadBlack: number) { return leadBlack * signOf(this.ref()); }
  private who(c: Color) { return c === this.g().userColor ? `${colorName(c)} (${this.cfg.ogsUser})` : colorName(c); }

  /** Analyse ponctuelle de la position affichée (+ coups supplémentaires). */
  private async analyze(extra: Move[] = [], opts: { visits?: number; ownership?: boolean; toPlay?: Color } = {}): Promise<KResponse> {
    const g = this.g();
    const pos = this.s.position();
    const moves = [...pos.moves, ...extra];
    let q;
    if (opts.toPlay) {
      // position libre : pierres actuelles + trait imposé (perd l'historique de ko, suffit pour un statut)
      const board = pos.board;
      const stones: [Color, string][] = [];
      for (let y = 0; y < g.size; y++)
        for (let x = 0; x < g.size; x++) {
          const s = board.get([x, y]);
          if (s) stones.push([s === 1 ? 'B' : 'W', toGtp([x, y], g.size)]);
        }
      q = { moves: [] as [Color, string][], initialStones: stones, initialPlayer: opts.toPlay, rules: g.rules.startsWith('chi') ? 'chinese' : 'japanese', komi: g.komi, size: g.size, maxVisits: opts.visits ?? this.cfg.katago.pointVisits, includeOwnership: !!opts.ownership, priority: 10 };
    } else {
      q = buildQuery({ ...g, moves }, { maxVisits: opts.visits ?? this.cfg.katago.pointVisits, includeOwnership: !!opts.ownership, priority: 10 });
    }
    return this.kata.one(q);
  }

  private fullAnalysis(): GameAnalysis | null { return this.s.analysis; }

  /** Lance l'analyse de fond de la partie ouverte. */
  startBackgroundAnalysis() {
    const g = this.g();
    const visits = this.cfg.katago.fullVisits;
    const a0 = this.store.peek(g, visits);
    if (a0) this.s.analysis = a0;
    const update = (a: GameAnalysis) => {
      if (this.s.game?.id !== g.id) return;
      this.s.analysis = a;
      this.s.analysisProgress = this.store.progress(a);
      if (this.s.analysisProgress === 1 && g.userColor) this.s.moments = keyMoments(g, a, g.userColor);
    };
    if (a0) update(a0);
    let last = 0;
    this.store.ensure(g, visits, (a) => {
      update(a);
      if (Date.now() - last > 1000) { last = Date.now(); this.s.changed(); }
    }).then((a) => { update(a); this.s.changed(); })
      .catch((e) => this.s.emit('status', `analyse : ${e.message}`));
    this.s.changed();
  }

  async openGame(id: string): Promise<Game> {
    const text = await this.ogs.sgf(id);
    const g = parseSgf(text, id, this.cfg.ogsUser);
    this.s.open(g);
    this.startBackgroundAnalysis();
    return g;
  }

  async listGames(n: number): Promise<GameListItem[]> {
    this.gameList = await this.ogs.list(n);
    return this.gameList;
  }

  // ---------- outils ----------

  tools(): ToolDef[] {
    const P = z.string().describe('point en notation goban, ex. K10 (lettres sans I, ligne 1 en bas)');
    return [
      {
        name: 'liste_parties',
        description: 'Liste les dernières parties OGS de l\'utilisateur (une ligne par partie).',
        shape: { n: z.number().int().min(1).max(50).optional().describe('nombre de parties (défaut 10)') },
        run: async ({ n }) => {
          const games = await this.listGames(n ?? 10);
          return games.map((g) => `${g.id} ${g.userColor === 'B' ? g.white : g.black} ${g.userColor ? colorName(g.userColor) : ''} ${g.userWon === null ? '' : g.userWon ? 'gagné' : 'perdu'} ${g.result} · ${g.ended.slice(0, 10)}`).join('\n') || 'aucune partie';
        },
      },
      {
        name: 'ouvrir_partie',
        description: 'Ouvre une partie OGS (par id) sur le goban et lance son analyse KataGo en tâche de fond.',
        shape: { id: z.string().describe('id OGS de la partie') },
        run: async ({ id }) => {
          const g = await this.openGame(String(id));
          return `ouverte · ${g.black} (N) vs ${g.white} (B) · ${g.userColor ? `${this.cfg.ogsUser}=${colorName(g.userColor)}` : 'utilisateur absent'} · ${g.moves.length} coups · ${g.result} · komi ${g.komi} · analyse ${Math.round(this.s.analysisProgress * 100)}%`;
        },
      },
      {
        name: 'moments_cles',
        description: 'Moments clés de la partie ouverte pour l\'utilisateur : plus grosses pertes, points ignorés plusieurs tours de suite. Calculé sur l\'analyse de fond.',
        shape: {},
        run: async () => {
          const g = this.g(); const a = this.fullAnalysis();
          if (!g.userColor) return 'l\'utilisateur ne joue pas dans cette partie';
          if (!a) return 'analyse pas encore commencée';
          const prog = Math.round(this.s.analysisProgress * 100);
          const ms = keyMoments(g, a, g.userColor);
          const head = prog < 100 ? `(analyse ${prog} %, résultats partiels)\n` : '';
          return head + (ms.map(fmtMoment).join('\n') || 'aucune perte notable') + (ms.length ? '\n(un seul moment à la fois : affiche-le avec aller_au_coup, parle uniquement de lui, puis attends bhbh)' : '');
        },
      },
      {
        name: 'aller_au_coup',
        description: 'Affiche la position de la partie après le coup n (efface variante et marques).',
        shape: { n: z.number().int().min(0) },
        run: async ({ n }) => {
          this.s.goTo(n);
          return this.describeCurrent();
        },
      },
      {
        name: 'position_texte',
        description: 'Position affichée en texte (X=Noir, O=Blanc, .=vide) avec coordonnées. zone : tout, haut-gauche, haut-droite, bas-gauche, bas-droite, ou un point (fenêtre 9×9 centrée).',
        shape: { zone: z.string().optional() },
        run: async ({ zone }) => this.positionText(zone ?? 'tout'),
      },
      {
        name: 'marquer',
        description: 'Pose des marques sur le goban (s\'ajoutent aux existantes). type : lettre (avec texte), triangle, carré, croix, cercle, texte.',
        shape: {
          marques: z.array(z.object({
            point: P,
            type: z.enum(['lettre', 'texte', 'triangle', 'carré', 'croix', 'cercle']),
            texte: z.string().max(3).optional(),
          })).min(1),
          effacer_avant: z.boolean().optional(),
        },
        run: async ({ marques, effacer_avant }) => {
          this.g();
          if (effacer_avant) this.s.markers.clear();
          const map: Record<string, MarkerType> = { lettre: 'label', texte: 'label', triangle: 'triangle', carré: 'square', croix: 'cross', cercle: 'circle' };
          let letter = 0;
          for (const m of marques) {
            const t = map[m.type];
            const label = t === 'label' ? (m.texte ?? String.fromCharCode(65 + letter++)) : undefined;
            this.s.mark(this.pt(m.point), t, label);
          }
          this.s.changed();
          return 'ok';
        },
      },
      {
        name: 'effacer_marques',
        description: 'Efface toutes les marques.',
        shape: {},
        run: async () => { this.s.clearMarks(); return 'ok'; },
      },
      {
        name: 'jouer_variante',
        description: 'Joue une suite de coups sur le goban, couleurs alternées à partir du trait. Par défaut part de la position de partie affichée ; prolonger=true continue la variante affichée (ex. celle de l\'utilisateur). « pass » autorisé.',
        shape: {
          coups: z.array(z.string()).min(1).describe('ex. ["K10","L11","pass"]'),
          numeroter: z.boolean().optional().describe('numéros sur les pierres (défaut oui)'),
          prolonger: z.boolean().optional(),
          premiere_couleur: z.enum(['B', 'W']).optional().describe('forcer la couleur du premier coup (B=Noir, W=Blanc)'),
        },
        run: async ({ coups, numeroter, prolonger, premiere_couleur }) => {
          const g = this.g();
          const pts = coups.map((c: string) => fromGtp(c, g.size));
          const { added, captured } = this.s.playVariation(pts, 'coach', { numbered: numeroter ?? true, reset: !prolonger, firstColor: premiere_couleur });
          const cap = captured.length ? ` · capture ${captured.length} (${captured.slice(0, 6).map((v) => this.gtp(v)).join(' ')})` : '';
          return `variante posée · ${added.length} coups (${added.map((m) => `${m.color === 'B' ? 'N' : 'B'} ${this.gtp(m.v)}`).join(', ')})${cap} · trait ${colorName(this.s.position().toPlay)}`;
        },
      },
      {
        name: 'analyser',
        description: 'Analyse KataGo de la position affichée (partie ou variante) : meilleur coup, alternatives avec leur écart en points, suite principale.',
        shape: { visites: z.number().int().min(50).max(5000).optional() },
        run: async ({ visites }) => {
          const r = await this.analyze([], { visits: visites });
          const toPlay = this.s.position().toPlay;
          const s = signOf(toPlay);
          const c = r.moveInfos.sort((a, b) => a.order - b.order);
          const best = c[0];
          const alts = c.slice(1, 7).sort((a, b) => (b.scoreLead - a.scoreLead) * s).map((m) => `${m.move} ${fmtLead((m.scoreLead - best.scoreLead) * s)}`).join(' · ');
          return `trait ${this.who(toPlay)} · avance ${this.refName()} ${fmtLead(this.leadRef(r.rootInfo.scoreLead))} (victoire ${Math.round((this.ref() === 'B' ? r.rootInfo.winrate : 1 - r.rootInfo.winrate) * 100)} %)\nmeilleur ${best.move} · ${alts}\nsuite ${best.pv.slice(0, 8).join(' ')}`;
        },
      },
      {
        name: 'evaluer_coup',
        description: 'Évalue un coup précis dans la position affichée pour le joueur au trait : perte en points par rapport au meilleur, réponse attendue.',
        shape: { point: P },
        run: async ({ point }) => {
          const v = this.pt(point);
          const pos = this.s.position();
          const toPlay = pos.toPlay;
          const ana = pos.board.analyzeMove(signOf(toPlay), v);
          if (ana.overwrite) return `${point} : point occupé`;
          if (ana.suicide) return `${point} : suicide, illégal`;
          if (ana.ko) return `${point} : reprise de ko interdite maintenant`;
          const [r0, r1] = await Promise.all([this.analyze(), this.analyze([{ color: toPlay, v }])]);
          const s = signOf(toPlay);
          const best = r0.moveInfos.sort((a, b) => a.order - b.order)[0];
          const loss = (best.scoreLead - r1.rootInfo.scoreLead) * s;
          const reply = r1.moveInfos.sort((a, b) => a.order - b.order)[0];
          const verdict = loss < 1 ? 'aussi bon que le meilleur' : loss < 3 ? 'correct' : loss < 8 ? 'faute' : 'grosse faute';
          return `${point} (${colorName(toPlay)}) : ${fmtLead(-Math.max(0, loss))} vs ${best.move} · ${verdict} · réponse attendue ${reply?.move ?? '?'} · suite ${reply?.pv.slice(0, 6).join(' ') ?? ''}`;
        },
      },
      {
        name: 'valeur_sente',
        description: '« S\'il m\'ignore, je gagne combien ? » Le joueur au trait joue `point` ; compare l\'adversaire qui répond et l\'adversaire qui joue ailleurs (passe). Dit si le coup est vraiment sente.',
        shape: { point: P },
        run: async ({ point }) => {
          const v = this.pt(point);
          const X = this.s.position().toPlay, Y = other(X);
          const [rr, rt] = await Promise.all([
            this.analyze([{ color: X, v }]),
            this.analyze([{ color: X, v }, { color: Y, v: null }]),
          ]);
          const s = signOf(X);
          const respond = rr.rootInfo.scoreLead * s, tenuki = rt.rootInfo.scoreLead * s;
          const reply = rr.moveInfos.sort((a, b) => a.order - b.order)[0];
          const follow = rt.moveInfos.sort((a, b) => a.order - b.order)[0];
          const gain = tenuki - respond;
          const verdict = gain >= 8 ? 'vrai sente : il doit répondre' : gain >= 3 ? 'sente léger : il peut parfois ignorer' : 'pas sente : il peut jouer ailleurs';
          return `${point} (${colorName(X)}) · si ${colorName(Y)} répond (${reply?.move}) : ${colorName(X)} ${fmtLead(respond)} · s'il ignore, ${colorName(X)} poursuit en ${follow?.move} : ${fmtLead(tenuki)} · ignorer coûte ${Math.round(gain)} points → ${verdict}`;
        },
      },
      {
        name: 'statut_groupe',
        description: 'Statut du groupe qui contient `point` : vivant, mort, à régler (dépend de qui joue en premier) ou incertain, d\'après l\'ownership KataGo avec chaque camp au trait. Indique aussi les libertés et le coup clé.',
        shape: { point: P },
        run: async ({ point }) => {
          const v = this.pt(point);
          const { board } = this.s.position();
          const sign = board.get(v);
          if (!sign) return `${point} : point vide`;
          const c: Color = sign === 1 ? 'B' : 'W';
          const chain = board.getChain(v);
          const libs = board.getLiberties(v);
          const g = this.g();
          const [own, opp] = await Promise.all([
            this.analyze([], { ownership: true, toPlay: c }),
            this.analyze([], { ownership: true, toPlay: other(c) }),
          ]);
          const avg = (r: KResponse) => chain.reduce((t, [x, y]) => t + r.ownership![y * g.size + x] * sign, 0) / chain.length;
          const a = avg(own), b = avg(opp); // ≈ +1 : le groupe reste ; ≈ -1 : il est capturé
          let status: string;
          if (a > 0.6 && b > 0.6) status = 'vivant';
          else if (a < -0.6 && b < -0.6) status = 'mort';
          else if (a > 0.3 && b < -0.3) status = `à régler : vit si ${colorName(c)} joue (${own.moveInfos.sort((x, y) => x.order - y.order)[0]?.move}), meurt si ${colorName(other(c))} joue (${opp.moveInfos.sort((x, y) => x.order - y.order)[0]?.move})`;
          else status = 'incertain';
          const stones = chain.length <= 4 ? chain.map((p) => this.gtp(p)).join('-') : `${chain.length} pierres`;
          return `${stones} (${colorName(c)}) : ${status} · ownership ${a.toFixed(2)} si ${colorName(c)} joue, ${b.toFixed(2)} sinon · ${libs.length} libertés${libs.length <= 4 ? ' ' + libs.map((p) => this.gtp(p)).join(' ') : ''}`;
        },
      },
      {
        name: 'libertes',
        description: 'Libertés de la chaîne qui contient `point` (calcul exact, sans IA).',
        shape: { point: P },
        run: async ({ point }) => {
          const v = this.pt(point);
          const { board } = this.s.position();
          const sign = board.get(v);
          if (!sign) return `${point} : point vide`;
          const chain = board.getChain(v), libs = board.getLiberties(v);
          const stones = chain.length <= 6 ? chain.map((p) => this.gtp(p)).join(' ') : `${chain.length} pierres`;
          return `${point} (${sign === 1 ? 'Noir' : 'Blanc'}, ${stones}) : ${libs.length} liberté${libs.length > 1 ? 's' : ''}${libs.length <= 8 ? ' (' + libs.map((p) => this.gtp(p)).join(', ') + ')' : ''}${libs.length === 1 ? ' · en atari' : ''}`;
        },
      },
      {
        name: 'stats_joueur',
        description: 'Bilan de l\'utilisateur sur ses parties déjà analysées (perte moyenne par phase, suivis, punitions ratées, points ignorés). analyser_manquantes=true lance l\'analyse de fond des n dernières parties (lent : plusieurs minutes par partie).',
        shape: { n: z.number().int().min(1).max(30).optional(), analyser_manquantes: z.boolean().optional() },
        run: async ({ n, analyser_manquantes }) => this.playerStats(n ?? 10, !!analyser_manquantes),
      },
      {
        name: 'etat_utilisateur',
        description: 'Ce que l\'utilisateur a fait sur le goban : position affichée, variante d\'essai, point sélectionné.',
        shape: {},
        run: async () => {
          const s = this.s;
          if (!s.game) return 'aucune partie ouverte';
          const parts = [`coup ${s.n}/${s.total}`];
          if (s.variation) parts.push(`variante ${s.variation.owner === 'user' ? 'de l\'utilisateur' : 'du coach'} : ${s.variation.moves.map((m) => `${m.color === 'B' ? 'N' : 'B'} ${this.gtp(m.v)}`).join(', ')}`);
          if (s.selected) parts.push(`point sélectionné ${this.gtp(s.selected)}`);
          parts.push(`mode essai ${s.essai ? 'actif' : 'inactif'}`);
          return parts.join(' · ');
        },
      },
    ];
  }

  describeCurrent(): string {
    const g = this.g();
    const n = this.s.n;
    const pos = this.s.position();
    const parts = [`coup ${n}/${g.moves.length}`, `trait ${this.who(pos.toPlay)}`];
    if (n > 0) {
      const m = g.moves[n - 1];
      parts.push(`dernier ${this.gtp(m.v)} (${colorName(m.color)})`);
    }
    const a = this.fullAnalysis();
    const t = a?.turns[n];
    if (t) parts.push(`avance ${this.refName()} ${fmtLead(this.leadRef(t.lead))}`);
    if (a && n > 0) {
      const st = moveStats({ ...g, moves: g.moves.slice(0, n) }, a).at(-1);
      if (st && st.n === n) parts.push(`ce coup ${fmtLead(-st.loss)}${st.loss >= 1 ? `, mieux ${st.best}` : ''}`);
    }
    if (n < g.moves.length && t?.cands[0]) parts.push(`meilleur ici ${t.cands[0].move}, joué ${this.gtp(g.moves[n].v)}`);
    return parts.join(' · ');
  }

  positionText(zone: string): string {
    const g = this.g();
    const { board, last, toPlay } = this.s.position();
    const N = g.size;
    let x0 = 0, x1 = N - 1, y0 = 0, y1 = N - 1;
    const z = zone.toLowerCase().trim();
    const half = Math.floor(N / 2);
    if (z === 'haut-gauche') { x1 = half; y1 = half; }
    else if (z === 'haut-droite') { x0 = half; y1 = half; }
    else if (z === 'bas-gauche') { x1 = half; y0 = half; }
    else if (z === 'bas-droite') { x0 = half; y0 = half; }
    else if (z !== 'tout' && z !== '') {
      const c = this.pt(zone);
      x0 = Math.max(0, c[0] - 4); x1 = Math.min(N - 1, c[0] + 4);
      y0 = Math.max(0, c[1] - 4); y1 = Math.min(N - 1, c[1] + 4);
    }
    const letters = 'ABCDEFGHJKLMNOPQRSTUVWXYZ';
    const head = '    ' + Array.from({ length: x1 - x0 + 1 }, (_, i) => letters[x0 + i]).join(' ');
    const rows = [head];
    for (let y = y0; y <= y1; y++) {
      const num = String(N - y).padStart(2, ' ');
      let row = '';
      for (let x = x0; x <= x1; x++) row += signToChar(board.get([x, y])) + ' ';
      rows.push(`${num}  ${row.trimEnd()}  ${num}`);
    }
    rows.push(head);
    rows.push(`X=Noir O=Blanc · trait ${colorName(toPlay)}${last ? ` · dernier ${this.gtp(last.v)}` : ''} · prisonniers N ${board.getCaptures(1)} B ${board.getCaptures(-1)}`);
    return rows.join('\n');
  }

  async playerStats(n: number, analyzeMissing: boolean): Promise<string> {
    const list = this.gameList.length >= n ? this.gameList.slice(0, n) : await this.listGames(n);
    const visits = this.cfg.katago.fullVisits;
    const items: { game: Game; analysis: GameAnalysis }[] = [];
    const missing: string[] = [];
    for (const it of list) {
      try {
        const game = parseSgf(await this.ogs.sgf(it.id), it.id, this.cfg.ogsUser);
        if (game.moves.length < this.cfg.minMoves || !game.userColor) continue;
        const a = this.store.peek(game, visits);
        if (a && this.store.progress(a) === 1) items.push({ game, analysis: a });
        else {
          missing.push(it.id);
          if (analyzeMissing) this.store.ensure(game, visits).catch(() => {});
        }
      } catch { /* partie illisible : ignorée */ }
    }
    if (!items.length) return `aucune partie analysée parmi les ${list.length} dernières${analyzeMissing ? ' · analyse lancée en fond' : ' · relancer avec analyser_manquantes=true'}`;
    const p = summarizePlayer(items);
    const lines = [
      `${p.games} parties analysées, ${p.moves} coups · perte moyenne ${p.avgLoss} pt/coup · ${p.bigErrors} fautes ≥ 5 pts`,
      'par phase : ' + p.byPhase.map((b) => `${b.phase} ${b.avgLoss} (${b.bigErrors} fautes)`).join(' · '),
      `suivis coûteux : ${p.follow} (-${p.followLoss} pts) · punitions ratées : ${p.missedPunish} · points ignorés : ${p.ignored} séquences (-${p.ignoredLoss} pts)`,
    ];
    if (missing.length) lines.push(`non analysées : ${missing.length}${analyzeMissing ? ' (analyse lancée en fond)' : ''}`);
    return lines.join('\n');
  }
}
