// Outils du coach : chaque outil renvoie un texte court (jamais de JSON KataGo brut).
import { z } from 'zod';
import { type Color, type Vertex, colorName, fmtLead, fromGtp, other, sameV, signOf, toGtp } from '../shared/coords.js';
import type { MarkerType } from '../shared/protocol.js';
import { type Game, type Move, parseSgf, signToChar } from './game.js';
import { buildQuery, type KataGo, type KResponse } from './katago.js';
import type { AnalysisStore, GameAnalysis } from './analysis.js';
import { fmtMoment, keyMoments, moveStats, summarizePlayer } from './stats.js';
import type { Ogs, GameListItem } from './ogs.js';
import { Session } from './session.js';
import type { Library } from './library.js';
import { type PlayerMemory, SECTIONS, type Section } from './memory.js';
import type { Rev } from './tree.js';
import { GroupDemo, type Demo, type Line } from './demo.js';
import type { Config } from './config.js';
import { categoryName, CORNERS, type Corner, inCorner, type JosekiExplorer } from './joseki.js';
import { analyzeShape, readLadder } from './shapes.js';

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
    private josekiDb: JosekiExplorer,
    private library: Library | null = null,
    private memory: PlayerMemory | null = null,
  ) {}

  /** Coach lié à une partie qui n'est pas affichée (outils en lecture, paramètre `partie`), gardé quelques minutes. */
  private headless = new Map<string, { coach: Coach; at: number }>();

  private async offscreen(partie: string, coup?: number): Promise<Coach> {
    const id = this.library ? this.library.resolve(partie) : partie.trim();
    const now = Date.now();
    for (const [k, v] of this.headless) if (now - v.at > 10 * 60_000) this.headless.delete(k);
    let h = this.headless.get(id);
    if (!h) {
      const g = parseSgf(await this.ogs.sgf(id), id, this.cfg.ogsUser);
      const s = new Session();   // sans dossier d'arbre : rien n'est enregistré
      s.open(g);
      const a = this.store.peek(g, this.cfg.katago.fullVisits, false);
      if (a) { s.analysis = a; s.analysisProgress = this.store.progress(a); }
      h = { coach: new Coach(this.cfg, s, this.kata, this.store, this.ogs, this.josekiDb, this.library, this.memory), at: now };
      this.headless.set(id, h);
    }
    h.at = now;
    h.coach.s.goTo(coup ?? h.coach.s.total);
    return h.coach;
  }

  /** Étiquette de la partie pour le chat (« CoenLoss », « CoenLoss 20/12/26 »), ou son id. */
  labelOf(id: string): string { return this.library?.label(id) ?? id; }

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
    const cached = !!a0 && this.store.progress(a0) === 1;
    if (a0) update(a0);
    let last = 0;
    this.store.ensure(g, visits, (a) => {
      update(a);
      if (Date.now() - last > 1000) { last = Date.now(); this.s.changed(); }
    }).then((a) => {
      // analyse de fond d'une autre partie qui a cédé la place : reprendre pour celle-ci
      if (this.store.progress(a) < 1) { if (this.s.game === g) this.startBackgroundAnalysis(); return; }
      update(a);
      this.s.changed();
      this.library?.noteAnalysed(g);
      if (this.s.game === g) this.s.emit('analysed', cached);
    })
      .catch((e) => this.s.emit('status', `analyse : ${e.message}`));
    this.s.changed();
  }

  async openGame(idOrLabel: string): Promise<Game> {
    const id = this.library ? this.library.resolve(idOrLabel) : idOrLabel;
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
    const list: ToolDef[] = [
      {
        name: 'liste_parties',
        description: 'Liste les parties OGS de l\'utilisateur, de la plus récente à la plus ancienne : étiquette (à écrire devant une référence, « CoenLoss coup 37 »), id, couleur, résultat, date, état de l\'analyse de fond.',
        shape: {
          n: z.number().int().min(1).max(200).optional().describe('nombre de parties (défaut 10)'),
          analysees: z.boolean().optional().describe('seulement celles que KataGo a déjà analysées'),
        },
        run: async ({ n, analysees }) => {
          const lib = this.library;
          if (!lib) {
            const games = await this.listGames(n ?? 10);
            return games.map((g) => `${g.id} ${g.userColor === 'B' ? g.white : g.black} ${g.userColor ? colorName(g.userColor) : ''} ${g.userWon === null ? '' : g.userWon ? 'gagné' : 'perdu'} ${g.result} · ${g.ended.slice(0, 10)}`).join('\n') || 'aucune partie';
          }
          const all = lib.list().filter((g) => !analysees || lib.isDone(g.id));
          const st = lib.state();
          const head = `${all.length} parties${analysees ? ' analysées' : ''} · analyse de fond ${st.done}/${st.total}${st.paused ? ' (en pause)' : ''}`;
          return [head, ...all.slice(0, n ?? 10).map((g) => lib.describe(g))].join('\n');
        },
      },
      {
        name: 'ouvrir_partie',
        description: 'Ouvre une partie OGS sur le goban de bhbh (son affichage change) et lance son analyse KataGo si elle n\'est pas faite. Pour seulement lire une autre partie, préférer le paramètre `partie` des outils de lecture.',
        shape: { id: z.string().describe('id OGS ou étiquette de la partie') },
        run: async ({ id }) => {
          const g = await this.openGame(this.library ? this.library.resolve(String(id)) : String(id));
          return `ouverte · ${this.labelOf(g.id)} · ${g.black} (N) vs ${g.white} (B) · ${g.userColor ? `${this.cfg.ogsUser}=${colorName(g.userColor)}` : 'utilisateur absent'} · ${g.moves.length} coups · ${g.result} · komi ${g.komi} · analyse ${Math.round(this.s.analysisProgress * 100)}%`;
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
        description: 'Affiche la position de la partie après le coup n (quitte la variante affichée, qui reste dans l\'arbre). Dit quelles variantes partent de ce coup.',
        shape: { n: z.number().int().min(0) },
        run: async ({ n }) => {
          this.s.goTo(n);
          this.shown();
          const here = this.s.tree.ordered().filter((r) => !r.parent && r.n === this.s.n);
          return this.describeCurrent() + (here.length ? `\nvariantes ici : ${here.map((r) => this.fmtRev(r)).join(' | ')}` : '');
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
        description: 'Pose des marques sur la position affichée et les enregistre avec elle (elles s\'ajoutent aux existantes ; chaque position a les siennes). Sur une position de partie, crée une position annotée avec son étiquette (V1…). type : lettre (avec texte), triangle, carré, croix, cercle, texte.',
        shape: {
          marques: z.array(z.object({
            point: P,
            type: z.enum(['lettre', 'texte', 'triangle', 'carré', 'croix', 'cercle']),
            texte: z.string().max(3).optional(),
          })).min(1),
          effacer_avant: z.boolean().optional().describe('remplace les marques déjà enregistrées sur cette position'),
          titre: z.string().max(80).optional().describe('titre court de la position annotée'),
        },
        run: async ({ marques, effacer_avant, titre }) => {
          const map: Record<string, MarkerType> = { lettre: 'label', texte: 'label', triangle: 'triangle', carré: 'square', croix: 'cross', cercle: 'circle' };
          const numbers = this.s.numbers();
          const refused: string[] = [];
          let letter = 0;
          const list = [];
          for (const m of marques) {
            const t = map[m.type];
            const label = t === 'label' ? (m.texte ?? String.fromCharCode(65 + letter++)) : undefined;
            const v = this.pt(m.point);
            const k = numbers.get(v.join(','));
            if (k) refused.push(`${m.point} porte déjà le numéro ${k}`);
            else list.push({ v, type: t, label });
          }
          if (list.length || effacer_avant) this.s.mark(list, 'coach', effacer_avant);
          if (titre && this.s.cur.rev) this.s.renameRev(this.s.cur.rev, titre, 'coach');
          this.shown();
          return `marques posées sur ${this.s.ref}${refused.length ? ` · non posées : ${refused.join(', ')}` : ''}`;
        },
      },
      {
        name: 'effacer_marques',
        description: 'Efface les marques de la position affichée.',
        shape: {},
        run: async () => { this.s.clearMarks(); return 'ok'; },
      },
      {
        name: 'jouer_variante',
        description: 'Joue une suite de coups, couleurs alternées à partir du trait, pierres numérotées. La suite est enregistrée dans l\'arbre et reçoit une étiquette (V2, V2a…) ; une suite déjà jouée rouvre la sienne. Par défaut part de la position de partie ; prolonger=true continue la position affichée ; depuis="V2.1" part de ce pas. « pass » autorisé.',
        shape: {
          coups: z.array(z.string()).min(1).describe('ex. ["K10","L11","pass"]'),
          titre: z.string().max(80).optional().describe('titre court, ex. « Noir coupe en K5 »'),
          prolonger: z.boolean().optional(),
          depuis: z.string().optional().describe('référence de départ : « V2.1 » ou un numéro de coup'),
          premiere_couleur: z.enum(['B', 'W']).optional().describe('forcer la couleur du premier coup (B=Noir, W=Blanc)'),
        },
        run: async ({ coups, titre, prolonger, depuis, premiere_couleur }) => {
          const g = this.g();
          const pts = coups.map((c: string) => fromGtp(c, g.size));
          const from = depuis ? this.s.tree.parse(depuis) : prolonger ? 'affiche' : 'partie';
          if (typeof from === 'object' && from.n > this.s.total) throw new Error(`la partie s'arrête au coup ${this.s.total}`);
          const { added, captured } = this.s.playVariation(pts, 'coach', { from, firstColor: premiere_couleur });
          if (titre) this.s.renameRev(this.s.cur.rev!, titre, 'coach');
          this.shown();
          const cap = captured.length ? ` · capture ${captured.length} (${captured.slice(0, 6).map((v) => this.gtp(v)).join(' ')})` : '';
          return `affiché ${this.s.ref} · ${this.s.fmtMoves(added)}${cap} · trait ${colorName(this.s.position().toPlay)}`;
        },
      },
      {
        name: 'afficher',
        description: 'Réaffiche une position de l\'arbre : « V2.3 » (3e pierre de V2), « V2 » (bout de V2) ou un numéro de coup de la partie.',
        shape: { ref: z.string() },
        run: async ({ ref }) => {
          this.s.show(ref);
          this.shown();
          return `${this.s.describePosition()} · trait ${this.who(this.s.position().toPlay)}${this.s.marks.length ? ` · marques : ${this.s.marks.map((m) => `${this.gtp(m.v)} ${m.label ?? m.type}`).join(', ')}` : ''}`;
        },
      },
      {
        name: 'liste_variantes',
        description: 'Arbre des variantes enregistrées pour cette partie (les tiennes et les essais de l\'utilisateur), y compris celles de conversations passées.',
        shape: {},
        run: async () => {
          this.g();
          return this.s.tree.ordered().map((r) => `coup ${r.n} · ${this.fmtRev(r)}`).join('\n') || 'aucune variante';
        },
      },
      {
        name: 'demontrer_statut',
        description: 'Montre POURQUOI un groupe est mort (ou vivant) : calcule les tentatives sérieuses et la réfutation de chacune, et les ajoute à l\'arbre (V5a, V5b…). Part de la position affichée. Lent : 20 à 60 s. Les suites sont celles de KataGo : sérieuses, mais pas exhaustives.',
        shape: { point: P, tentatives: z.number().int().min(1).max(6).optional().describe('nombre de tentatives (défaut 4)') },
        run: async ({ point, tentatives }) => this.demonstrate(point, tentatives ?? 4),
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
        name: 'joseki',
        description: 'Compare les coups joués dans un coin (jusqu\'à la position affichée, tenuki compris) à la base de joseki d\'OGS : coups reconnus et leur catégorie (idéal, bon, erreur, piège), premier coup hors base, suites que la base propose, commentaire. Sans `coin` : un résumé des quatre coins. La base dit ce qui est standard ; KataGo reste juge de la position entière (pierres des autres coins, échelles).',
        shape: { coin: z.enum(['haut-gauche', 'haut-droit', 'bas-gauche', 'bas-droit']).optional() },
        run: async ({ coin }) => this.joseki(coin),
      },
      {
        name: 'echelle',
        description: 'Lit l\'échelle (shicho) sur la chaîne qui contient `point` : l\'attaquant ne joue que des ataris, le défenseur fuit ou capture. Chaîne à 2 libertés : l\'adversaire attaque (`premier_atari` impose son premier coup) ; à 1 liberté : elle fuit. Dit si l\'échelle marche, la suite, et ce qui la casse (pierre amie rejointe, capture). Lecture exacte, sans IA ; ne lit pas les filets (geta).',
        shape: { point: P, premier_atari: P.optional() },
        run: async ({ point, premier_atari }) => this.ladder(point, premier_atari),
      },
      {
        name: 'forme',
        description: 'Forme du groupe qui contient `point`, calcul exact sans IA : espaces d\'œil nommés (trois en ligne, carré de quatre, cinq massif, six du lapin…) avec leur point vital, vrais et faux yeux, points de coupe, triangles vides. Le statut réel se vérifie avec statut_groupe.',
        shape: { point: P },
        run: async ({ point }) => this.shape(point),
      },
      {
        name: 'stats_joueur',
        description: 'Bilan de l\'utilisateur sur ses n dernières parties analysées (perte moyenne par phase, suivis, punitions ratées, points ignorés). Toutes les parties 19×19 sont analysées en fond, des plus récentes aux plus anciennes.',
        shape: { n: z.number().int().min(1).max(600).optional().describe('nombre de parties analysées (défaut 10)') },
        run: async ({ n }) => this.playerStats(n ?? 10),
      },
      {
        name: 'moments_parties',
        description: 'Plus grosses pertes de l\'utilisateur sur ses n dernières parties analysées, partie par partie (étiquette, coup, perte, meilleur coup), sans rien afficher. Pour repérer un motif qui revient d\'une partie à l\'autre ; vérifier ensuite chaque cas avec les outils de lecture et leur paramètre `partie`.',
        shape: {
          n: z.number().int().min(1).max(100).optional().describe('nombre de parties (défaut 10)'),
          par_partie: z.number().int().min(1).max(8).optional().describe('moments par partie (défaut 3)'),
          perte_min: z.number().min(0).optional().describe('perte minimale en points (défaut 3)'),
          coups: z.string().optional().describe('plage de coups, ex. « 30-60 » (défaut : toute la partie)'),
        },
        run: async ({ n, par_partie, perte_min, coups }) => this.momentsAcross(n ?? 10, par_partie ?? 3, perte_min ?? 3, coups),
      },
      {
        name: 'memoire_joueur',
        description: 'Relit la mémoire du joueur : ce que les coaches ont noté sur son jeu dans toutes les conversations (faiblesses, progrès, travail fait). Elle est déjà jointe à tes consignes en début de conversation ; à relire après l\'avoir modifiée.',
        shape: {},
        run: async () => this.memory?.read().trim() || 'mémoire vide',
      },
      {
        name: 'noter',
        description: 'Ajoute une ligne à la mémoire du joueur, partagée par toutes les conversations. Seulement un constat établi (vérifié sur plusieurs parties ou confirmé par bhbh), avec ses exemples en références complètes (« CoenLoss coup 37 »). Une ligne courte par constat.',
        shape: {
          section: z.enum(Object.keys(SECTIONS) as [Section, ...Section[]]).describe('faiblesse, progres, travail (ce qu\'on a travaillé ensemble) ou autre'),
          texte: z.string().min(5).max(400),
        },
        run: async ({ section, texte }) => {
          if (!this.memory) return 'mémoire indisponible';
          return `noté dans « ${SECTIONS[section as Section]} » : ${this.memory.note(section, texte)}`;
        },
      },
      {
        name: 'oublier',
        description: 'Retire de la mémoire du joueur les lignes qui contiennent un fragment de texte (constat dépassé ou faux, sur demande de bhbh ou après vérification).',
        shape: { fragment: z.string().min(4) },
        run: async ({ fragment }) => {
          if (!this.memory) return 'mémoire indisponible';
          const gone = this.memory.forget(fragment);
          return gone.length ? `retiré :\n${gone.join('\n')}` : 'aucune ligne ne contient ce fragment';
        },
      },
      {
        name: 'etat_utilisateur',
        description: 'Ce que l\'utilisateur a fait sur le goban : position affichée (étiquette et coups de la variante), point sélectionné.',
        shape: {},
        run: async () => {
          const s = this.s;
          if (!s.game) return 'aucune partie ouverte';
          const parts = [s.describePosition(), `partie de ${s.total} coups`];
          if (s.selected) parts.push(`point sélectionné ${this.gtp(s.selected)}`);
          parts.push(`mode essai ${s.essai ? 'actif' : 'inactif'}`);
          return parts.join(' · ');
        },
      },
    ];
    return this.withOffscreen(list);
  }

  // ---------- joseki, échelle, forme ----------

  private async joseki(coin?: Corner): Promise<string> {
    const g = this.g();
    if (g.size !== 19) return 'la base de joseki ne couvre que le 19×19';
    const { moves } = this.s.position();
    const fmt = (m: { color: Color; v: Vertex | null }) => `${m.color === 'B' ? 'N' : 'B'} ${m.v ? this.gtp(m.v) : 'tenuki'}`;
    const corners = coin ? [coin] : CORNERS;
    const out: string[] = [];
    for (const c of corners) {
      const hcap = g.handicap.some((v) => inCorner(v, c)) ? ' · pierre de handicap dans ce coin : la base suppose un coin vide' : '';
      const m = await this.josekiDb.match(moves, c);
      if (!m) { out.push(`${c} : aucun coup`); continue; }
      const seq = m.sequence;
      const odd = m.known.map((k, i) => ({ k, i })).filter(({ k }) => k.category !== 'IDEAL' && k.category !== 'GOOD')
        .map(({ k, i }) => `${i + 1}. ${fmt(seq[i])} (${categoryName(k.category)})`);
      const where = m.leftAt === null
        ? `toute la séquence est dans la base (${seq.length} coups)`
        : m.leftAt === 0 ? `premier coup ${fmt(seq[0])} absent de la base`
        : `${m.leftAt} coup${m.leftAt > 1 ? 's' : ''} dans la base, sort au ${m.leftAt + 1}e : ${fmt(seq[m.leftAt])}`;
      if (!coin) {
        out.push(`${c} : ${seq.length} coups · ${where}${odd.length ? ' · ' + odd.join(', ') : ''}${hcap}`);
        continue;
      }
      const conts = this.josekiDb.continuations(m).slice(0, 8).map((x) => `${x.p} (${categoryName(x.category)})`);
      const tags = (m.node.tags ?? []).map((t) => t.description).filter(Boolean);
      const desc = m.known.length ? this.josekiDb.describe(m) : '';
      out.push([
        `${c} : ${seq.map(fmt).join(', ')}${hcap}`,
        where,
        odd.length ? `coups signalés par la base : ${odd.join(', ')}` : m.known.length ? 'tous les coups reconnus sont classés idéal ou bon' : '',
        conts.length ? `suites de la base ${m.leftAt === null ? 'après le dernier coup' : `au lieu de ${fmt(seq[m.leftAt])}`} (${colorName(m.leftAt === null ? other(seq.at(-1)!.color) : seq[m.leftAt].color)} joue) : ${conts.join(', ')}` : 'fin de la séquence dans la base : joseki terminé',
        tags.length ? `étiquettes : ${tags.join(', ')}` : '',
        desc ? `commentaire de la base (anglais) : ${desc}` : '',
      ].filter(Boolean).join('\n'));
    }
    return out.join('\n');
  }

  private ladder(point: string, first?: string): string {
    const v = this.pt(point);
    const { board } = this.s.position();
    const sign = board.get(v);
    if (!sign) return `${point} : point vide`;
    const def: Color = sign === 1 ? 'B' : 'W', att = other(def);
    const libs = board.getLiberties(v);
    const chain = board.getChain(v);
    const name = `${chain.length <= 4 ? chain.map((p) => this.gtp(p)).join('-') : `${chain.length} pierres`} (${colorName(def)}, ${libs.length} liberté${libs.length > 1 ? 's' : ''})`;
    if (libs.length >= 3) return `${name} : trop de libertés pour une échelle`;
    let f: Vertex | undefined;
    if (first) {
      f = this.pt(first);
      if (!libs.some((l) => sameV(l, f!))) return `${first} n'est pas une liberté de ${name}`;
      if (libs.length !== 2) return `${name} : déjà en atari, c'est à lui de fuir (sans premier_atari)`;
    }
    const r = readLadder(board, v, f);
    const seq = r.moves.map((m) => `${m.color === 'B' ? 'N' : 'B'} ${this.gtp(m.v)}`);
    const shown = seq.length > 16 ? [...seq.slice(0, 14), '…', ...seq.slice(-2)] : seq;
    const who = libs.length === 1 && !f ? `${colorName(def)} fuit` : `${colorName(att)} attaque`;
    if (r.outcome === 'unknown') return `${name} · ${who} : lecture trop longue, pas de conclusion · début ${shown.join(', ')}`;
    if (r.outcome === 'captured') {
      if (r.moves.length === 1 && libs.length === 1 && !f) return `${name} : aucune fuite possible, ${colorName(att)} capture en ${this.gtp(r.moves[0].v)}`;
      return `${name} · ${who} : l'échelle MARCHE, ${colorName(def)} est capturé après ${r.moves.length} coups (dernier ${seq.at(-1)})\nsuite : ${shown.join(', ')}`;
    }
    const why = r.reason?.kind === 'capture' ? `${colorName(def)} capture ${this.gtp(r.reason.stone!)} en ${this.gtp(r.reason.at)}`
      : r.reason?.kind === 'jonction' ? `${colorName(def)} rejoint sa pierre ${this.gtp(r.reason.stone!)} en ${this.gtp(r.reason.at)} (casse-échelle)`
      : `${colorName(def)} sort avec 3 libertés${r.moves.length ? ` en ${this.gtp(r.reason!.at)}` : ''}`;
    return `${name} · ${who} : l'échelle NE MARCHE PAS, ${why}\nsuite : ${shown.join(', ') || '(aucun atari possible)'}`;
  }

  private shape(point: string): string {
    const v = this.pt(point);
    const { board } = this.s.position();
    if (!board.get(v)) return `${point} : point vide`;
    const r = analyzeShape(board, v);
    const pts = (vs: Vertex[]) => vs.map((p) => this.gtp(p)).join(' ');
    const lines = [`groupe de ${point} (${colorName(r.color)}) : ${r.stones} pierres en ${r.chains} chaîne${r.chains > 1 ? 's' : ''}`];
    if (!r.eyes.length) lines.push('aucun espace d\'œil enfermé (7 points au plus)');
    for (const e of r.eyes) {
      let t = `espace d'œil ${pts(e.points)} : ${e.name}, ${e.verdict}`;
      if (e.vital.length) t += ` · point vital ${pts(e.vital)}`;
      if (e.falseEye?.diagonals.length) t += ` · diagonales adverses ${pts(e.falseEye.diagonals)}`;
      if (e.falseEye?.threatened.length) t += ` · diagonales libres ${pts(e.falseEye.threatened)}`;
      lines.push(t);
    }
    if (r.cuts.length) lines.push(`points de coupe : ${r.cuts.map((c) => `${this.gtp(c.at)} (sépare ${this.gtp(c.between[0])} et ${this.gtp(c.between[1])})`).join(', ')}`);
    if (r.emptyTriangles.length) lines.push(`triangles vides (mauvaise forme) : ${r.emptyTriangles.map(pts).map((s) => s.replace(/ /g, '-')).join(', ')}`);
    return lines.join('\n');
  }

  /** Note la position comme montrée par le coach (référence jointe à sa réponse). */
  private shown() { this.s.coachRef = this.s.ref; }

  private fmtRev(r: Rev): string {
    const s = this.s;
    const moves = r.moves.length ? `${r.at ? `après ${r.parent}.${r.at} ` : ''}${s.fmtMoves(r.moves)}` : 'position annotée';
    return `${r.id}${r.title ? ` « ${r.title} »` : ''} (${r.owner === 'user' ? this.cfg.ogsUser : 'coach'}) ${moves}`;
  }

  private async demonstrate(point: string, max: number): Promise<string> {
    const s = this.s, g = this.g(), tree = s.tree;
    const v = this.pt(point);
    const base = s.position();
    const sign = base.board.get(v);
    if (!sign) return `${point} : point vide`;
    const stones = base.board.getChain(v) as Vertex[];
    let root = s.cur;
    let info: Demo | undefined;
    const out: { id: string; line: Line }[] = [];
    const alive = () => { if (s.game !== g || s.tree !== tree) throw new Error('partie changée pendant le calcul'); };
    const demo = new GroupDemo(this.kata, g, base, stones, { visits: this.cfg.katago.demoVisits, seconds: this.cfg.katago.demoSeconds });
    await demo.run(max, (d) => {
      alive();
      info = d;
      if (root.step === 0) {
        // position annotée propre à cette démonstration ; la même, refaite, réutilise la sienne
        const marks = stones.map((p) => ({ v: p, type: 'triangle' as const }));
        const top = tree.revs.find((r) => !r.parent && r.n === root.n && !r.moves.length && JSON.stringify(r.marks[0]) === JSON.stringify(marks))
          ?? tree.createTop(root.n, 'coach');
        root = { n: root.n, rev: top.id, step: 0 };
        tree.setMarks(root, marks);
        if (top.titleBy !== 'user') { top.title = `${point} : ${d.status}`; top.titleBy = 'coach'; }
      }
      if (d.saving) {
        const p = tree.add(root, [d.saving], 'coach', { child: true });
        out.push({ id: p.rev!, line: { moves: [d.saving], outcome: 'vivant' } });
      }
      if (d.key) root = tree.add(root, [d.key], 'coach', { child: true });
      tree.save();
      s.changed();
    }, (line) => {
      alive();
      const p = tree.add(root, line.moves, 'coach', { child: true });
      out.push({ id: p.rev!, line });
      tree.save();
      s.changed();
    });
    const d = info!;
    const tries = out.filter((o) => o.line.moves[0] !== d.saving);
    // une branche conclue à l'inverse de l'estimation la met en doute : le verdict le dit, le titre aussi
    const against = d.status === 'incertain' ? [] : tries.filter(({ line: { outcome: o } }) =>
      o !== 'non conclu' && (o === 'vivant') !== (d.status === 'vivant'));
    const verdict = against.length ? `douteux (estimation : ${d.status}, mais ${against.map((o) => o.id).join(', ')} montre le contraire)` : d.status;
    const top = tree.get(root.rev!);
    if (against.length && top && !top.moves.length && top.titleBy === 'coach') { top.title = `${point} : statut douteux`; tree.save(); }
    s.show(root.rev ? `${root.rev}.${root.step}` : String(root.n));
    this.shown();
    const head = `${stones.length <= 4 ? stones.map((p) => this.gtp(p)).join('-') : `${stones.length} pierres`} (${colorName(d.color)}) : ${verdict}`;
    return [
      `${head} · affiché ${s.ref}`,
      ...(d.key ? [`${colorName(d.key.color)} tue en ${this.gtp(d.key.v)} (${root.rev}) ; ensuite, tentatives de ${colorName(d.trying)} :`] : [`tentatives de ${colorName(d.trying)} :`]),
      ...out.sort((x, y) => x.id.localeCompare(y.id)).map(({ id, line }) =>
        `${id} : ${s.fmtMoves(line.moves)} → ${line.moves[0] === d.saving ? 'fait vivre' : line.outcome}`),
      ...(tries.length ? [] : ['aucun coup possible près du groupe']),
      '(montre une seule branche à la fois avec afficher ; tentatives sérieuses selon KataGo, pas toutes)',
    ].join('\n');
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

  /** Outils de lecture utilisables sur une autre partie sans toucher au goban de bhbh (paramètres partie, coup). */
  private static OFFSCREEN = new Set(['moments_cles', 'position_texte', 'analyser', 'evaluer_coup', 'valeur_sente', 'statut_groupe', 'libertes', 'joseki', 'echelle', 'forme']);

  private withOffscreen(list: ToolDef[]): ToolDef[] {
    return list.map((t) => {
      if (!Coach.OFFSCREEN.has(t.name)) return t;
      const positional = t.name !== 'moments_cles';
      return {
        ...t,
        description: t.description + ` Avec \`partie\` (étiquette ou id)${positional ? ' et `coup`' : ''} : lit cette partie${positional ? ' après ce coup' : ''} sans changer le goban de bhbh.`,
        shape: {
          ...t.shape,
          partie: z.string().optional().describe('étiquette ou id d\'une partie à lire sans l\'afficher'),
          ...(positional ? { coup: z.number().int().min(0).optional().describe('avec partie : position après ce coup (défaut : fin de partie)') } : {}),
        },
        run: async ({ partie, coup, ...args }: any) => {
          if (!partie) return t.run(args);
          const c = await this.offscreen(String(partie), positional ? coup : undefined);
          const res = await c.tools().find((x) => x.name === t.name)!.run(args);
          return `[${this.labelOf(c.g().id)}${positional ? ` coup ${c.s.n}` : ''}, non affiché] ${res}`;
        },
      };
    });
  }

  /** Parties de l'utilisateur déjà analysées, les plus récentes d'abord (analyses lues sans cache). */
  private async *analysedGames(n: number): AsyncGenerator<{ game: Game; analysis: GameAnalysis }> {
    const visits = this.cfg.katago.fullVisits;
    const ids = this.library
      ? this.library.list().filter((g) => this.library!.isDone(g.id)).map((g) => g.id)
      : (await this.listGames(Math.min(n, 50))).map((g) => g.id);
    let k = 0;
    for (const id of ids) {
      if (k >= n) return;
      try {
        const game = parseSgf(await this.ogs.sgf(id), id, this.cfg.ogsUser);
        if (game.moves.length < this.cfg.minMoves || !game.userColor) continue;
        const analysis = this.store.peek(game, visits, false);
        if (!analysis || this.store.progress(analysis) < 1) continue;
        k++;
        yield { game, analysis };
      } catch { /* partie illisible : ignorée */ }
    }
  }

  private backgroundNote(): string {
    const st = this.library?.state();
    return st ? `analyse de fond : ${st.done}/${st.total} parties 19×19${st.paused ? ' (en pause)' : ''}` : '';
  }

  async playerStats(n: number): Promise<string> {
    const items: { game: Game; analysis: GameAnalysis }[] = [];
    for await (const it of this.analysedGames(n)) items.push(it);
    if (!items.length) return `aucune partie analysée pour l'instant · ${this.backgroundNote()}`;
    const p = summarizePlayer(items);
    const span = `${items.at(-1)!.game.date ?? ''} → ${items[0].game.date ?? ''}`.trim();
    return [
      `${p.games} parties analysées${span !== '→' ? ` (${span})` : ''}, ${p.moves} coups · perte moyenne ${p.avgLoss} pt/coup · ${p.bigErrors} fautes ≥ 5 pts`,
      'par phase : ' + p.byPhase.map((b) => `${b.phase} ${b.avgLoss} (${b.bigErrors} fautes)`).join(' · '),
      `suivis coûteux : ${p.follow} (-${p.followLoss} pts) · punitions ratées : ${p.missedPunish} · points ignorés : ${p.ignored} séquences (-${p.ignoredLoss} pts)`,
      this.backgroundNote(),
    ].filter(Boolean).join('\n');
  }

  async momentsAcross(n: number, perGame: number, minLoss: number, range?: string): Promise<string> {
    const m = range ? /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(range) : null;
    if (range && !m) return 'plage de coups attendue sous la forme « 30-60 »';
    const [lo, hi] = m ? [+m[1], +m[2]] : [0, Infinity];
    const out: string[] = [];
    let games = 0;
    for await (const { game, analysis } of this.analysedGames(n)) {
      games++;
      const ms = keyMoments(game, analysis, game.userColor!, 20)
        .filter((x) => x.loss >= minLoss && x.n >= lo && x.n <= hi)
        .slice(0, perGame);
      const res = game.result ? ` ${game.result}` : '';
      out.push(`${this.labelOf(game.id)} (${colorName(game.userColor!)}${res}) : ${ms.map((x) => `${x.streak ? '' : 'coup '}${fmtMoment(x)}`).join(' ; ') || 'rien au-dessus du seuil'}`);
    }
    if (!games) return `aucune partie analysée pour l'instant · ${this.backgroundNote()}`;
    return [...out, this.backgroundNote()].filter(Boolean).join('\n');
  }

}
