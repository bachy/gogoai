// Outils du coach : chaque outil renvoie un texte court (jamais de JSON KataGo brut).
import { z } from 'zod';
import { type Color, type Vertex, colorName, fmtLead, fromGtp, other, sameV, signOf, toGtp } from '../shared/coords.js';
import type { MarkerType } from '../shared/protocol.js';
import { type Game, type Move, parseSgf, play, signToChar } from './game.js';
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
import { userName } from './prompt.js';
import { t } from '../shared/i18n.js';
import { categoryName, CORNERS, type Corner, inCorner, type JosekiExplorer } from './joseki.js';
import { analyzeShape, readLadder } from './shapes.js';
import { ideaReport, SURPRISE, surprises, type Surprise } from './ideas.js';

export interface ToolDef {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  run: (args: any) => Promise<string>;
}

/** Essais silencieux par réponse : borne l'attente et la consommation. */
const MAX_TRIES = 10;

const liberties = (n: number) => `${n} libert${n === 1 ? 'y' : 'ies'}`;
const count = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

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

  /** Essais encore permis dans la réponse en cours ; objet partagé avec les coaches hors écran. */
  private budget = { left: MAX_TRIES };
  /** Avis immédiat du réseau, coup par coup, pour la partie `game`. */
  private policies: { game: Game; turns: Promise<number[][]> } | null = null;

  /** Une nouvelle réponse commence. */
  newTurn() { this.budget.left = MAX_TRIES; }

  /** Coach lié à une partie qui n'est pas affichée (outils en lecture, paramètre `game`), gardé quelques minutes. */
  private headless = new Map<string, { coach: Coach; at: number }>();

  private async offscreen(game: string, move?: number): Promise<Coach> {
    const id = this.library ? this.library.resolve(game) : game.trim();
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
      h.coach.budget = this.budget;
      this.headless.set(id, h);
    }
    h.at = now;
    h.coach.s.goTo(move ?? h.coach.s.total);
    return h.coach;
  }

  /** Étiquette de la partie pour le chat (« CoenLoss », « CoenLoss 20/12/26 »), ou son id. */
  labelOf(id: string): string { return this.library?.label(id) ?? id; }

  // ---------- helpers ----------

  private g(): Game { return this.s.requireGame(); }
  private pt(p: string): Vertex {
    const v = fromGtp(p, this.g().size);
    if (!v) throw new Error(`a point is expected, not "${p}"`);
    return v;
  }
  private gtp(v: Vertex | null) { return toGtp(v, this.g().size); }
  /** Couleur de référence pour l'avance : l'utilisateur (ou Noir). */
  private ref(): Color { return this.g().userColor ?? 'B'; }
  private refName(): string { return this.g().userColor ? userName(this.cfg) : 'Black'; }
  private leadRef(leadBlack: number) { return leadBlack * signOf(this.ref()); }
  private who(c: Color) { return c === this.g().userColor ? `${colorName(c)} (${userName(this.cfg)})` : colorName(c); }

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
      .catch((e) => this.s.emit('status', t('msg.analysisFailed', { msg: e.message })));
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
    const user = userName(this.cfg);
    const P = z.string().describe('point in board notation, e.g. K10 (letters without I, row 1 at the bottom)');
    const list: ToolDef[] = [
      {
        name: 'list_games',
        description: `Lists ${user}'s OGS games, most recent first: label (to write before a reference, "CoenLoss ${t('ref.move')} 37"), id, color, result, date, state of the background analysis.`,
        shape: {
          n: z.number().int().min(1).max(200).optional().describe('number of games (default 10)'),
          analysed: z.boolean().optional().describe('only those KataGo has already analysed'),
        },
        run: async ({ n, analysed }) => {
          const lib = this.library;
          if (!lib) {
            const games = await this.listGames(n ?? 10);
            return games.map((g) => `${g.id} ${g.userColor === 'B' ? g.white : g.black} ${g.userColor ? colorName(g.userColor) : ''} ${g.userWon === null ? '' : g.userWon ? 'won' : 'lost'} ${g.result} · ${g.ended.slice(0, 10)}`).join('\n') || 'no games';
          }
          const all = lib.list().filter((g) => !analysed || lib.isDone(g.id));
          const st = lib.state();
          const head = `${all.length} ${analysed ? 'analysed ' : ''}games · background analysis ${st.done}/${st.total}${st.paused ? ' (paused)' : ''}`;
          return [head, ...all.slice(0, n ?? 10).map((g) => lib.describe(g))].join('\n');
        },
      },
      {
        name: 'open_game',
        description: `Opens an OGS game on ${user}'s board (what they see changes) and starts its KataGo analysis if needed. To only read another game, prefer the \`game\` parameter of the reading tools.`,
        shape: { id: z.string().describe('OGS id or label of the game') },
        run: async ({ id }) => {
          const g = await this.openGame(this.library ? this.library.resolve(String(id)) : String(id));
          return `opened · ${this.labelOf(g.id)} · ${g.black} (B) vs ${g.white} (W) · ${g.userColor ? `${user}=${colorName(g.userColor)}` : 'the user is not playing'} · ${g.moves.length} moves · ${g.result} · komi ${g.komi} · analysis ${Math.round(this.s.analysisProgress * 100)}%`;
        },
      },
      {
        name: 'key_moments',
        description: "Key moments of the open game for the user: biggest losses, points ignored several turns in a row. Computed from the background analysis.",
        shape: {},
        run: async () => {
          const g = this.g(); const a = this.fullAnalysis();
          if (!g.userColor) return 'the user is not playing in this game';
          if (!a) return 'analysis not started yet';
          const prog = Math.round(this.s.analysisProgress * 100);
          const ms = keyMoments(g, a, g.userColor);
          const head = prog < 100 ? `(analysis ${prog}%, partial results)\n` : '';
          return head + (ms.map(fmtMoment).join('\n') || 'no notable loss') + (ms.length ? `\n(one moment at a time: show it with go_to_move, talk only about it, then wait for ${user})` : '');
        },
      },
      {
        name: 'go_to_move',
        description: 'Shows the game position after move n (leaves the variation shown, which stays in the tree). Says which variations start from this move.',
        shape: { n: z.number().int().min(0) },
        run: async ({ n }) => {
          this.s.goTo(n);
          this.shown();
          const here = this.s.tree.ordered().filter((r) => !r.parent && r.n === this.s.n);
          return this.describeCurrent() + (here.length ? `\nvariations here: ${here.map((r) => this.fmtRev(r)).join(' | ')}` : '');
        },
      },
      {
        name: 'position_text',
        description: 'Shown position as text (X=Black, O=White, .=empty) with coordinates. area: all, top-left, top-right, bottom-left, bottom-right, or a point (9×9 window around it).',
        shape: { area: z.string().optional() },
        run: async ({ area }) => this.positionText(area ?? 'all'),
      },
      {
        name: 'mark',
        description: 'Places marks on the shown position and saves them with it (added to the existing ones; each position has its own). On a game position, creates an annotated position with its label (V1…). type: letter (with text), triangle, square, cross, circle, text.',
        shape: {
          marks: z.array(z.object({
            point: P,
            type: z.enum(['letter', 'text', 'triangle', 'square', 'cross', 'circle']),
            text: z.string().max(3).optional(),
          })).min(1),
          clear_first: z.boolean().optional().describe('replaces the marks already saved on this position'),
          title: z.string().max(80).optional().describe('short title of the annotated position'),
        },
        run: async ({ marks, clear_first, title }) => {
          const numbers = this.s.numbers();
          const refused: string[] = [];
          let letter = 0;
          const list = [];
          for (const m of marks) {
            const type: MarkerType = m.type === 'letter' || m.type === 'text' ? 'label' : m.type;
            const label = type === 'label' ? (m.text ?? String.fromCharCode(65 + letter++)) : undefined;
            const v = this.pt(m.point);
            const k = numbers.get(v.join(','));
            if (k) refused.push(`${m.point} already carries number ${k}`);
            else list.push({ v, type, label });
          }
          if (list.length || clear_first) this.s.mark(list, 'coach', clear_first);
          if (title && this.s.cur.rev) this.s.renameRev(this.s.cur.rev, title, 'coach');
          this.shown();
          return `marks placed on ${this.s.ref}${refused.length ? ` · not placed: ${refused.join(', ')}` : ''}`;
        },
      },
      {
        name: 'clear_marks',
        description: 'Clears the marks of the shown position.',
        shape: {},
        run: async () => { this.s.clearMarks(); return 'ok'; },
      },
      {
        name: 'play_variation',
        description: 'Plays a sequence of moves, alternating colors from the player to move, with numbered stones. The sequence is saved in the tree and gets a label (V2, V2a…); a sequence already played reopens its own. By default starts from the game position; extend=true continues the shown position; from="V2.1" starts from that step. "pass" is allowed.',
        shape: {
          moves: z.array(z.string()).min(1).describe('e.g. ["K10","L11","pass"]'),
          title: z.string().max(80).optional().describe('short title, e.g. "Black cuts at K5"'),
          extend: z.boolean().optional(),
          from: z.string().optional().describe('starting reference: "V2.1" or a move number'),
          first_color: z.enum(['B', 'W']).optional().describe('force the color of the first move (B=Black, W=White)'),
          idea: z.boolean().optional().describe('true when the sequence is your own idea and not the move KataGo prefers: the tree shows it with a star'),
        },
        run: async ({ moves, title, extend, from, first_color, idea }) => {
          const g = this.g();
          const pts = moves.map((c: string) => fromGtp(c, g.size));
          const start = from ? this.s.tree.parse(from) : extend ? 'shown' : 'game';
          if (typeof start === 'object' && start.n > this.s.total) throw new Error(`the game ends at move ${this.s.total}`);
          const { added, captured } = this.s.playVariation(pts, 'coach', { from: start, firstColor: first_color, idea });
          if (title) this.s.renameRev(this.s.cur.rev!, title, 'coach');
          this.shown();
          const cap = captured.length ? ` · captures ${captured.length} (${captured.slice(0, 6).map((v) => this.gtp(v)).join(' ')})` : '';
          return `shown ${this.s.ref} · ${this.s.fmtMoves(added)}${cap} · ${colorName(this.s.position().toPlay)} to play`;
        },
      },
      {
        name: 'show',
        description: 'Shows a position of the tree again: "V2.3" (3rd stone of V2), "V2" (end of V2) or a move number of the game.',
        shape: { ref: z.string() },
        run: async ({ ref }) => {
          this.s.show(ref);
          this.shown();
          return `${this.s.describePosition()} · ${this.who(this.s.position().toPlay)} to play${this.s.marks.length ? ` · marks: ${this.s.marks.map((m) => `${this.gtp(m.v)} ${m.label ?? m.type}`).join(', ')}` : ''}`;
        },
      },
      {
        name: 'list_variations',
        description: "Tree of the variations saved for this game (yours and the user's trials), including those of past conversations.",
        shape: {},
        run: async () => {
          this.g();
          return this.s.tree.ordered().map((r) => `move ${r.n} · ${this.fmtRev(r)}`).join('\n') || 'no variations';
        },
      },
      {
        name: 'demonstrate_status',
        description: 'Shows WHY a group is dead (or alive): computes the serious attempts and the refutation of each one, and adds them to the tree (V5a, V5b…). Starts from the shown position. Slow: 20 to 60 s. The sequences are KataGo\'s: serious, but not exhaustive.',
        shape: { point: P, attempts: z.number().int().min(1).max(6).optional().describe('number of attempts (default 4)') },
        run: async ({ point, attempts }) => this.demonstrate(point, attempts ?? 4),
      },
      {
        name: 'analyze',
        description: 'KataGo analysis of the shown position (game or variation): best move, alternatives with their difference in points, main line.',
        shape: { visits: z.number().int().min(50).max(5000).optional() },
        run: async ({ visits }) => {
          const r = await this.analyze([], { visits });
          const toPlay = this.s.position().toPlay;
          const s = signOf(toPlay);
          const c = r.moveInfos.sort((a, b) => a.order - b.order);
          const best = c[0];
          const alts = c.slice(1, 7).sort((a, b) => (b.scoreLead - a.scoreLead) * s).map((m) => `${m.move} ${fmtLead((m.scoreLead - best.scoreLead) * s)}`).join(' · ');
          return `${this.who(toPlay)} to play · lead of ${this.refName()} ${fmtLead(this.leadRef(r.rootInfo.scoreLead))} (win ${Math.round((this.ref() === 'B' ? r.rootInfo.winrate : 1 - r.rootInfo.winrate) * 100)}%)\nbest ${best.move} · ${alts}\nline ${best.pv.slice(0, 8).join(' ')}`;
        },
      },
      {
        name: 'evaluate_move',
        description: 'Evaluates one move in the shown position for the player to move: loss in points compared with the best move, expected answer.',
        shape: { point: P },
        run: async ({ point }) => {
          const v = this.pt(point);
          const pos = this.s.position();
          const toPlay = pos.toPlay;
          const ana = pos.board.analyzeMove(signOf(toPlay), v);
          if (ana.overwrite) return `${point}: occupied`;
          if (ana.suicide) return `${point}: suicide, illegal`;
          if (ana.ko) return `${point}: retaking the ko is not allowed now`;
          const [r0, r1] = await Promise.all([this.analyze(), this.analyze([{ color: toPlay, v }])]);
          const s = signOf(toPlay);
          const best = r0.moveInfos.sort((a, b) => a.order - b.order)[0];
          const loss = (best.scoreLead - r1.rootInfo.scoreLead) * s;
          const reply = r1.moveInfos.sort((a, b) => a.order - b.order)[0];
          const verdict = loss < 1 ? 'as good as the best' : loss < 3 ? 'fine' : loss < 8 ? 'mistake' : 'big mistake';
          return `${point} (${colorName(toPlay)}): ${fmtLead(-Math.max(0, loss))} vs ${best.move} · ${verdict} · expected answer ${reply?.move ?? '?'} · line ${reply?.pv.slice(0, 6).join(' ') ?? ''}`;
        },
      },
      {
        name: 'try_line',
        description: `Tests a sequence of moves WITHOUT showing or saving anything: ${user}'s board does not move. Gives the points lost by each move, so you see where an idea breaks and whether it only works because the opponent answers badly. Use it to test your own ideas, change the order of moves or add an exchange first. Quick estimate: check with evaluate_move before showing. At most ${MAX_TRIES} per answer.`,
        shape: {
          moves: z.array(z.string()).min(1).max(12).describe('alternating colors, "pass" allowed (to see what a move gains if it is ignored), e.g. ["K10","L11","K12"]'),
          from: z.string().optional().describe('starting position: "V2.1" or a move number (default: the shown position)'),
          first_color: z.enum(['B', 'W']).optional().describe('color of the first move, if it is not the player to move'),
        },
        run: async ({ moves, from, first_color }) => this.tryLine(moves, from, first_color),
      },
      {
        name: 'surprising_moves',
        description: "Strong moves of the open game that do not look natural: the network hardly considers them at first sight, the search finds them good. Says whether they were played. Gives the move, not the idea behind it: finding it is your job. Needs the background analysis. Quick estimate: check with evaluate_move before showing. Slow: 10 to 40 s.",
        shape: {
          n: z.number().int().min(1).max(5).optional().describe('number of moves (default 3)'),
          side: z.enum(['user', 'opponent', 'both']).optional().describe('whose turns to look at (default both)'),
        },
        run: async ({ n, side }) => this.surprising(n ?? 3, side ?? 'both'),
      },
      {
        name: 'sente_value',
        description: '"If they ignore me, how much do I gain?" The player to move plays `point`; compares the opponent answering and the opponent playing elsewhere (pass). Says whether the move is really sente.',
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
          const verdict = gain >= 8 ? 'real sente: it must be answered' : gain >= 3 ? 'light sente: it can sometimes be ignored' : 'not sente: the opponent can play elsewhere';
          return `${point} (${colorName(X)}) · if ${colorName(Y)} answers (${reply?.move}): ${colorName(X)} ${fmtLead(respond)} · if ignored, ${colorName(X)} continues at ${follow?.move}: ${fmtLead(tenuki)} · ignoring costs ${Math.round(gain)} points → ${verdict}`;
        },
      },
      {
        name: 'group_status',
        description: 'Status of the group containing `point`: alive, dead, unsettled (depends on who plays first) or unclear, from the KataGo ownership with each side to move. Also gives the liberties and the key move.',
        shape: { point: P },
        run: async ({ point }) => {
          const v = this.pt(point);
          const { board } = this.s.position();
          const sign = board.get(v);
          if (!sign) return `${point}: empty point`;
          const c: Color = sign === 1 ? 'B' : 'W';
          const chain = board.getChain(v);
          const libs = board.getLiberties(v);
          const g = this.g();
          const [own, opp] = await Promise.all([
            this.analyze([], { ownership: true, toPlay: c }),
            this.analyze([], { ownership: true, toPlay: other(c) }),
          ]);
          const avg = (r: KResponse) => chain.reduce((sum, [x, y]) => sum + r.ownership![y * g.size + x] * sign, 0) / chain.length;
          const a = avg(own), b = avg(opp); // ≈ +1 : le groupe reste ; ≈ -1 : il est capturé
          let status: string;
          if (a > 0.6 && b > 0.6) status = 'alive';
          else if (a < -0.6 && b < -0.6) status = 'dead';
          else if (a > 0.3 && b < -0.3) status = `unsettled: lives if ${colorName(c)} plays (${own.moveInfos.sort((x, y) => x.order - y.order)[0]?.move}), dies if ${colorName(other(c))} plays (${opp.moveInfos.sort((x, y) => x.order - y.order)[0]?.move})`;
          else status = 'unclear';
          const stones = chain.length <= 4 ? chain.map((p) => this.gtp(p)).join('-') : `${chain.length} stones`;
          return `${stones} (${colorName(c)}): ${status} · ownership ${a.toFixed(2)} if ${colorName(c)} plays, ${b.toFixed(2)} otherwise · ${liberties(libs.length)}${libs.length <= 4 ? ' ' + libs.map((p) => this.gtp(p)).join(' ') : ''}`;
        },
      },
      {
        name: 'liberties',
        description: 'Liberties of the chain containing `point` (exact, no AI).',
        shape: { point: P },
        run: async ({ point }) => {
          const v = this.pt(point);
          const { board } = this.s.position();
          const sign = board.get(v);
          if (!sign) return `${point}: empty point`;
          const chain = board.getChain(v), libs = board.getLiberties(v);
          const stones = chain.length <= 6 ? chain.map((p) => this.gtp(p)).join(' ') : `${chain.length} stones`;
          return `${point} (${sign === 1 ? 'Black' : 'White'}, ${stones}): ${liberties(libs.length)}${libs.length <= 8 ? ' (' + libs.map((p) => this.gtp(p)).join(', ') + ')' : ''}${libs.length === 1 ? ' · in atari' : ''}`;
        },
      },
      {
        name: 'joseki',
        description: 'Compares the moves played in a corner (up to the shown position, tenuki included) with the OGS joseki database: recognised moves and their category (ideal, good, mistake, trick), first move outside the database, continuations it suggests, comment. Without `corner`: a summary of the four corners. The database says what is standard; KataGo judges the whole position (other corners, ladders).',
        shape: { corner: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right']).optional() },
        run: async ({ corner }) => this.joseki(corner),
      },
      {
        name: 'ladder',
        description: 'Reads the ladder (shicho) on the chain containing `point`: the attacker only plays atari, the defender runs or captures. Chain with 2 liberties: the opponent attacks (`first_atari` sets their first move); with 1 liberty: it runs. Says whether the ladder works, the sequence, and what breaks it (friendly stone reached, capture). Exact reading, no AI; does not read nets (geta).',
        shape: { point: P, first_atari: P.optional() },
        run: async ({ point, first_atari }) => this.ladder(point, first_atari),
      },
      {
        name: 'shape',
        description: 'Shape of the group containing `point`, exact, no AI: named eye spaces (straight three, square four, bulky five, rabbity six…) with their vital point, real and false eyes, cutting points, empty triangles. Check the real status with group_status.',
        shape: { point: P },
        run: async ({ point }) => this.shape(point),
      },
      {
        name: 'player_stats',
        description: "Summary of the user's last n analysed games (average loss per phase, followed moves, missed punishments, ignored points). All 19×19 games are analysed in the background, most recent first.",
        shape: { n: z.number().int().min(1).max(600).optional().describe('number of analysed games (default 10)') },
        run: async ({ n }) => this.playerStats(n ?? 10),
      },
      {
        name: 'moments_across_games',
        description: "Biggest losses of the user in their last n analysed games, game by game (label, move, loss, best move), without showing anything. To find a pattern that comes back from one game to the next; then check each case with the reading tools and their `game` parameter.",
        shape: {
          n: z.number().int().min(1).max(100).optional().describe('number of games (default 10)'),
          per_game: z.number().int().min(1).max(8).optional().describe('moments per game (default 3)'),
          min_loss: z.number().min(0).optional().describe('minimum loss in points (default 3)'),
          moves: z.string().optional().describe('move range, e.g. "30-60" (default: whole game)'),
        },
        run: async ({ n, per_game, min_loss, moves }) => this.momentsAcross(n ?? 10, per_game ?? 3, min_loss ?? 3, moves),
      },
      {
        name: 'player_memory',
        description: 'Reads the player memory again: what the coaches noted about their play in all conversations (weaknesses, progress, work done). It is already attached to your instructions at the start of a conversation; read it again after changing it.',
        shape: {},
        run: async () => this.memory?.read().trim() || 'empty memory',
      },
      {
        name: 'remember',
        description: `Adds a line to the player memory, shared by all conversations. Only an established finding (checked over several games or confirmed by ${user}), with its examples as full references ("CoenLoss ${t('ref.move')} 37"). One short line per finding. Section idea: an inventive idea ${user} liked, or found themselves.`,
        shape: {
          section: z.enum(Object.keys(SECTIONS) as [Section, ...Section[]]).describe('weakness, progress, work (what was worked on together), idea (ideas they liked or found) or other'),
          text: z.string().min(5).max(400),
        },
        run: async ({ section, text }) => {
          if (!this.memory) return 'memory not available';
          return `noted in "${SECTIONS[section as Section]}": ${this.memory.note(section, text)}`;
        },
      },
      {
        name: 'forget',
        description: `Removes from the player memory the lines containing a piece of text (outdated or wrong finding, at ${user}'s request or after checking).`,
        shape: { fragment: z.string().min(4) },
        run: async ({ fragment }) => {
          if (!this.memory) return 'memory not available';
          const gone = this.memory.forget(fragment);
          return gone.length ? `removed:\n${gone.join('\n')}` : 'no line contains this text';
        },
      },
      {
        name: 'user_state',
        description: 'What the user did on the board: position shown (label and moves of the variation), selected point.',
        shape: {},
        run: async () => {
          const s = this.s;
          if (!s.game) return 'no game open';
          const parts = [s.describePosition(), `game of ${s.total} moves`];
          if (s.selected) parts.push(`selected point ${this.gtp(s.selected)}`);
          parts.push(`trial mode ${s.essai ? 'on' : 'off'}`);
          return parts.join(' · ');
        },
      },
    ];
    return this.withOffscreen(list);
  }

  // ---------- idées du coach ----------

  private async tryLine(points: string[], from?: string, first?: Color): Promise<string> {
    if (this.budget.left <= 0) return `no more tries in this answer (${MAX_TRIES} at most): conclude with what you have`;
    const g = this.g();
    const start = from ? this.s.tree.parse(from) : this.s.cur;
    if (start.n > this.s.total) throw new Error(`the game ends at move ${this.s.total}`);
    const base = this.s.position(start);
    let board = base.board, color = first ?? base.toPlay;
    const line: Move[] = [];
    for (const p of points) {
      const v = fromGtp(p, g.size);
      try { board = play(board, color, v).board; }
      catch (e: any) { throw new Error(`move ${line.length + 1} (${colorName(color)} ${p}): ${e.message}`); }
      line.push({ color, v });
      color = other(color);
    }
    this.budget.left--;
    const n0 = base.moves.length;
    const turns = Array.from({ length: line.length + 1 }, (_, i) => n0 + i);
    const res = await this.kata.run(buildQuery({ ...g, moves: [...base.moves, ...line] }, { maxVisits: this.cfg.katago.tryVisits, analyzeTurns: turns, priority: 10 }));
    const infos = res.map((r) => ({
      lead: r.rootInfo.scoreLead,
      best: r.moveInfos.slice().sort((a, b) => a.order - b.order)[0],
    }));
    return `${ideaReport(line, infos, g.size, base.toPlay)}\n(not shown, not saved; tries left in this answer: ${this.budget.left})`;
  }

  private async surprising(n: number, side: 'user' | 'opponent' | 'both'): Promise<string> {
    const g = this.g(), a = this.fullAnalysis();
    if (!a || this.store.progress(a) < 1) return `the background analysis of this game is not finished (${Math.round(this.s.analysisProgress * 100)}%)`;
    if (side !== 'both' && !g.userColor) return 'the user is not playing in this game: use side "both"';
    const color = side === 'both' ? null : side === 'user' ? g.userColor! : other(g.userColor!);
    if (this.policies?.game !== g) {
      // une visite par coup : quelques secondes pour une partie entière
      const turns = this.kata.run(buildQuery(g, { maxVisits: 1, analyzeTurns: g.moves.map((_, i) => i), includePolicy: true, priority: 10 }))
        .then((rs) => rs.map((r) => r.policy ?? []));
      this.policies = { game: g, turns };
      turns.catch(() => { this.policies = null; });
    }
    const found = surprises(g, a, await this.policies.turns, color).slice(0, n + 2);
    // l'analyse de fond a peu de visites : chaque trouvaille est revue avec davantage (assez pour trier, pas pour conclure)
    const checked = await Promise.all(found.map(async (x): Promise<Surprise | null> => {
      const maxVisits = Math.min(this.cfg.katago.pointVisits, 250);
      const r = await this.kata.one(buildQuery({ ...g, moves: g.moves.slice(0, x.n) }, { maxVisits, priority: 10 }));
      const best = r.moveInfos.sort((p, q) => p.order - q.order)[0];
      const c = r.moveInfos.find((m) => m.move === x.move);
      if (!best || !c || c.visits < SURPRISE.minShare * r.rootInfo.visits) return null;
      const loss = Math.max(0, (best.scoreLead - c.scoreLead) * signOf(x.color));
      return loss <= SURPRISE.maxLoss ? { ...x, loss, best: best.move, pv: c.pv.slice(0, 6) } : null;
    }));
    const ok = checked.filter((x) => x !== null).slice(0, n);
    if (!ok.length) return 'no surprising move that holds up in this game';
    return ok.map((x) => {
      const next = g.moves[x.n];
      const played = x.played ? 'PLAYED in the game' : `played instead: ${this.gtp(next.v)}`;
      return `after move ${x.n}, ${this.who(x.color)} to play: ${x.move} · first-sight probability ${(x.prior * 100).toFixed(1)}% · ${x.best === x.move ? 'best move' : `${fmtLead(-x.loss)} vs ${x.best}`} · ${played} · line ${x.pv.join(' ')}`;
    }).join('\n');
  }

  // ---------- joseki, échelle, forme ----------

  private async joseki(corner?: Corner): Promise<string> {
    const g = this.g();
    if (g.size !== 19) return 'the joseki database only covers 19×19';
    const { moves } = this.s.position();
    const fmt = (m: { color: Color; v: Vertex | null }) => `${m.color} ${m.v ? this.gtp(m.v) : 'tenuki'}`;
    const corners = corner ? [corner] : CORNERS;
    const out: string[] = [];
    for (const c of corners) {
      const hcap = g.handicap.some((v) => inCorner(v, c)) ? ' · handicap stone in this corner: the database assumes an empty corner' : '';
      const m = await this.josekiDb.match(moves, c);
      if (!m) { out.push(`${c}: no moves`); continue; }
      const seq = m.sequence;
      const odd = m.known.map((k, i) => ({ k, i })).filter(({ k }) => k.category !== 'IDEAL' && k.category !== 'GOOD')
        .map(({ k, i }) => `${i + 1}. ${fmt(seq[i])} (${categoryName(k.category)})`);
      const where = m.leftAt === null
        ? `the whole sequence is in the database (${count(seq.length, 'move')})`
        : m.leftAt === 0 ? `first move ${fmt(seq[0])} is not in the database`
        : `${count(m.leftAt, 'move')} in the database, leaves it at number ${m.leftAt + 1}: ${fmt(seq[m.leftAt])}`;
      if (!corner) {
        out.push(`${c}: ${count(seq.length, 'move')} · ${where}${odd.length ? ' · ' + odd.join(', ') : ''}${hcap}`);
        continue;
      }
      const conts = this.josekiDb.continuations(m).slice(0, 8).map((x) => `${x.p} (${categoryName(x.category)})`);
      const tags = (m.node.tags ?? []).map((x) => x.description).filter(Boolean);
      const desc = m.known.length ? this.josekiDb.describe(m) : '';
      out.push([
        `${c}: ${seq.map(fmt).join(', ')}${hcap}`,
        where,
        odd.length ? `moves flagged by the database: ${odd.join(', ')}` : m.known.length ? 'all recognised moves are rated ideal or good' : '',
        conts.length ? `database continuations ${m.leftAt === null ? 'after the last move' : `instead of ${fmt(seq[m.leftAt])}`} (${colorName(m.leftAt === null ? other(seq.at(-1)!.color) : seq[m.leftAt].color)} to play): ${conts.join(', ')}` : 'end of the sequence in the database: joseki finished',
        tags.length ? `tags: ${tags.join(', ')}` : '',
        desc ? `database comment: ${desc}` : '',
      ].filter(Boolean).join('\n'));
    }
    return out.join('\n');
  }

  private ladder(point: string, first?: string): string {
    const v = this.pt(point);
    const { board } = this.s.position();
    const sign = board.get(v);
    if (!sign) return `${point}: empty point`;
    const def: Color = sign === 1 ? 'B' : 'W', att = other(def);
    const libs = board.getLiberties(v);
    const chain = board.getChain(v);
    const name = `${chain.length <= 4 ? chain.map((p) => this.gtp(p)).join('-') : `${chain.length} stones`} (${colorName(def)}, ${liberties(libs.length)})`;
    if (libs.length >= 3) return `${name}: too many liberties for a ladder`;
    let f: Vertex | undefined;
    if (first) {
      f = this.pt(first);
      if (!libs.some((l) => sameV(l, f!))) return `${first} is not a liberty of ${name}`;
      if (libs.length !== 2) return `${name}: already in atari, it is its turn to run (without first_atari)`;
    }
    const r = readLadder(board, v, f);
    const seq = r.moves.map((m) => `${m.color} ${this.gtp(m.v)}`);
    const shown = seq.length > 16 ? [...seq.slice(0, 14), '…', ...seq.slice(-2)] : seq;
    const who = libs.length === 1 && !f ? `${colorName(def)} runs` : `${colorName(att)} attacks`;
    if (r.outcome === 'unknown') return `${name} · ${who}: reading too long, no conclusion · starts ${shown.join(', ')}`;
    if (r.outcome === 'captured') {
      if (r.moves.length === 1 && libs.length === 1 && !f) return `${name}: no escape, ${colorName(att)} captures at ${this.gtp(r.moves[0].v)}`;
      return `${name} · ${who}: the ladder WORKS, ${colorName(def)} is captured after ${count(r.moves.length, 'move')} (last ${seq.at(-1)})\nsequence: ${shown.join(', ')}`;
    }
    const why = r.reason?.kind === 'capture' ? `${colorName(def)} captures ${this.gtp(r.reason.stone!)} at ${this.gtp(r.reason.at)}`
      : r.reason?.kind === 'connection' ? `${colorName(def)} connects to its stone ${this.gtp(r.reason.stone!)} at ${this.gtp(r.reason.at)} (ladder breaker)`
      : `${colorName(def)} gets out with 3 liberties${r.moves.length ? ` at ${this.gtp(r.reason!.at)}` : ''}`;
    return `${name} · ${who}: the ladder DOES NOT WORK, ${why}\nsequence: ${shown.join(', ') || '(no atari possible)'}`;
  }

  private shape(point: string): string {
    const v = this.pt(point);
    const { board } = this.s.position();
    if (!board.get(v)) return `${point}: empty point`;
    const r = analyzeShape(board, v);
    const pts = (vs: Vertex[]) => vs.map((p) => this.gtp(p)).join(' ');
    const lines = [`group of ${point} (${colorName(r.color)}): ${count(r.stones, 'stone')} in ${count(r.chains, 'chain')}`];
    if (!r.eyes.length) lines.push('no enclosed eye space (up to 7 points)');
    for (const e of r.eyes) {
      let line = `eye space ${pts(e.points)}: ${e.name}, ${e.verdict}`;
      if (e.vital.length) line += ` · vital point ${pts(e.vital)}`;
      if (e.falseEye?.diagonals.length) line += ` · diagonals held by the opponent ${pts(e.falseEye.diagonals)}`;
      if (e.falseEye?.threatened.length) line += ` · free diagonals ${pts(e.falseEye.threatened)}`;
      lines.push(line);
    }
    if (r.cuts.length) lines.push(`cutting points: ${r.cuts.map((c) => `${this.gtp(c.at)} (separates ${this.gtp(c.between[0])} and ${this.gtp(c.between[1])})`).join(', ')}`);
    if (r.emptyTriangles.length) lines.push(`empty triangles (bad shape): ${r.emptyTriangles.map(pts).map((s) => s.replace(/ /g, '-')).join(', ')}`);
    return lines.join('\n');
  }

  /** Note la position comme montrée par le coach (référence jointe à sa réponse). */
  private shown() { this.s.coachRef = this.s.ref; }

  private fmtRev(r: Rev): string {
    const s = this.s;
    const moves = r.moves.length ? `${r.at ? `after ${r.parent}.${r.at} ` : ''}${s.fmtMoves(r.moves)}` : 'annotated position';
    return `${r.id}${r.title ? ` "${r.title}"` : ''} (${r.owner === 'user' ? userName(this.cfg) : r.idea ? 'idea of a coach' : 'coach'}) ${moves}`;
  }

  private async demonstrate(point: string, max: number): Promise<string> {
    const s = this.s, g = this.g(), tree = s.tree;
    const v = this.pt(point);
    const base = s.position();
    const sign = base.board.get(v);
    if (!sign) return `${point}: empty point`;
    const stones = base.board.getChain(v) as Vertex[];
    let root = s.cur;
    let info: Demo | undefined;
    const out: { id: string; line: Line }[] = [];
    const alive = () => { if (s.game !== g || s.tree !== tree) throw new Error('the game changed during the computation'); };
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
        if (top.titleBy !== 'user') { top.title = `${point}: ${t(`status.${d.status}`)}`; top.titleBy = 'coach'; }
      }
      if (d.saving) {
        const p = tree.add(root, [d.saving], 'coach', { child: true });
        out.push({ id: p.rev!, line: { moves: [d.saving], outcome: 'alive' } });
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
    const against = d.status === 'unclear' ? [] : tries.filter(({ line: { outcome: o } }) =>
      o !== 'inconclusive' && (o === 'alive') !== (d.status === 'alive'));
    const verdict = against.length ? `doubtful (estimate: ${d.status}, but ${against.map((o) => o.id).join(', ')} shows the opposite)` : d.status;
    const top = tree.get(root.rev!);
    if (against.length && top && !top.moves.length && top.titleBy === 'coach') { top.title = `${point}: ${t('status.doubtful')}`; tree.save(); }
    s.show(root.rev ? `${root.rev}.${root.step}` : String(root.n));
    this.shown();
    const head = `${stones.length <= 4 ? stones.map((p) => this.gtp(p)).join('-') : `${stones.length} stones`} (${colorName(d.color)}): ${verdict}`;
    return [
      `${head} · shown ${s.ref}`,
      ...(d.key ? [`${colorName(d.key.color)} kills at ${this.gtp(d.key.v)} (${root.rev}); then, attempts by ${colorName(d.trying)}:`] : [`attempts by ${colorName(d.trying)}:`]),
      ...out.sort((x, y) => x.id.localeCompare(y.id)).map(({ id, line }) =>
        `${id}: ${s.fmtMoves(line.moves)} → ${line.moves[0] === d.saving ? 'makes it live' : line.outcome}`),
      ...(tries.length ? [] : ['no possible move near the group']),
      '(show one branch at a time with show; serious attempts according to KataGo, not all of them)',
    ].join('\n');
  }

  describeCurrent(): string {
    const g = this.g();
    const n = this.s.n;
    const pos = this.s.position();
    const parts = [`move ${n}/${g.moves.length}`, `${this.who(pos.toPlay)} to play`];
    if (n > 0) {
      const m = g.moves[n - 1];
      parts.push(`last ${this.gtp(m.v)} (${colorName(m.color)})`);
    }
    const a = this.fullAnalysis();
    const turn = a?.turns[n];
    if (turn) parts.push(`lead of ${this.refName()} ${fmtLead(this.leadRef(turn.lead))}`);
    if (a && n > 0) {
      const st = moveStats({ ...g, moves: g.moves.slice(0, n) }, a).at(-1);
      if (st && st.n === n) parts.push(`this move ${fmtLead(-st.loss)}${st.loss >= 1 ? `, better ${st.best}` : ''}`);
    }
    if (n < g.moves.length && turn?.cands[0]) parts.push(`best here ${turn.cands[0].move}, played ${this.gtp(g.moves[n].v)}`);
    return parts.join(' · ');
  }

  positionText(area: string): string {
    const g = this.g();
    const { board, last, toPlay } = this.s.position();
    const N = g.size;
    let x0 = 0, x1 = N - 1, y0 = 0, y1 = N - 1;
    const z = area.toLowerCase().trim();
    const half = Math.floor(N / 2);
    if (z === 'top-left') { x1 = half; y1 = half; }
    else if (z === 'top-right') { x0 = half; y1 = half; }
    else if (z === 'bottom-left') { x1 = half; y0 = half; }
    else if (z === 'bottom-right') { x0 = half; y0 = half; }
    else if (z !== 'all' && z !== '') {
      const c = this.pt(area);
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
    rows.push(`X=Black O=White · ${colorName(toPlay)} to play${last ? ` · last ${this.gtp(last.v)}` : ''} · prisoners B ${board.getCaptures(1)} W ${board.getCaptures(-1)}`);
    return rows.join('\n');
  }

  /** Outils de lecture utilisables sur une autre partie sans toucher au goban de l'utilisateur (paramètres game, at_move). */
  private static OFFSCREEN = new Set(['key_moments', 'surprising_moves', 'position_text', 'analyze', 'evaluate_move', 'try_line', 'sente_value', 'group_status', 'liberties', 'joseki', 'ladder', 'shape']);

  private withOffscreen(list: ToolDef[]): ToolDef[] {
    return list.map((tool) => {
      if (!Coach.OFFSCREEN.has(tool.name)) return tool;
      const positional = tool.name !== 'key_moments' && tool.name !== 'surprising_moves';
      return {
        ...tool,
        description: tool.description + ` With \`game\` (label or id)${positional ? ' and `at_move`' : ''}: reads that game${positional ? ' after that move' : ''} without changing the user's board.`,
        shape: {
          ...tool.shape,
          game: z.string().optional().describe('label or id of a game to read without showing it'),
          ...(positional ? { at_move: z.number().int().min(0).optional().describe('with game: position after this move (default: end of the game)') } : {}),
        },
        run: async ({ game, at_move, ...args }: any) => {
          if (!game) return tool.run(args);
          const c = await this.offscreen(String(game), positional ? at_move : undefined);
          const res = await c.tools().find((x) => x.name === tool.name)!.run(args);
          return `[${this.labelOf(c.g().id)}${positional ? ` move ${c.s.n}` : ''}, not shown] ${res}`;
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
    return st ? `background analysis: ${st.done}/${st.total} ${st.size}×${st.size} games${st.paused ? ' (paused)' : ''}` : '';
  }

  async playerStats(n: number): Promise<string> {
    const items: { game: Game; analysis: GameAnalysis }[] = [];
    for await (const it of this.analysedGames(n)) items.push(it);
    if (!items.length) return `no analysed game yet · ${this.backgroundNote()}`;
    const p = summarizePlayer(items);
    const span = `${items.at(-1)!.game.date ?? ''} → ${items[0].game.date ?? ''}`.trim();
    return [
      `${count(p.games, 'analysed game')}${span !== '→' ? ` (${span})` : ''}, ${p.moves} moves · average loss ${p.avgLoss} pt/move · ${p.bigErrors} mistakes ≥ 5 pts`,
      'by phase: ' + p.byPhase.map((b) => `${b.phase} ${b.avgLoss} (${b.bigErrors} mistakes)`).join(' · '),
      `costly followed moves: ${p.follow} (-${p.followLoss} pts) · missed punishments: ${p.missedPunish} · ignored points: ${p.ignored} sequences (-${p.ignoredLoss} pts)`,
      this.backgroundNote(),
    ].filter(Boolean).join('\n');
  }

  async momentsAcross(n: number, perGame: number, minLoss: number, range?: string): Promise<string> {
    const m = range ? /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(range) : null;
    if (range && !m) return 'move range expected in the form "30-60"';
    const [lo, hi] = m ? [+m[1], +m[2]] : [0, Infinity];
    const out: string[] = [];
    let games = 0;
    for await (const { game, analysis } of this.analysedGames(n)) {
      games++;
      const ms = keyMoments(game, analysis, game.userColor!, 20)
        .filter((x) => x.loss >= minLoss && x.n >= lo && x.n <= hi)
        .slice(0, perGame);
      const res = game.result ? ` ${game.result}` : '';
      out.push(`${this.labelOf(game.id)} (${colorName(game.userColor!)}${res}): ${ms.map((x) => `${x.streak ? '' : 'move '}${fmtMoment(x)}`).join('; ') || 'nothing above the threshold'}`);
    }
    if (!games) return `no analysed game yet · ${this.backgroundNote()}`;
    return [...out, this.backgroundNote()].filter(Boolean).join('\n');
  }

}
