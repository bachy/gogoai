import { spawnError } from './bridge.js';
import { t } from '../shared/i18n.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { type Color, type Vertex, toGtp } from '../shared/coords.js';

export interface KMoveInfo {
  move: string; visits: number; order: number;
  scoreLead: number; winrate: number; prior: number; pv: string[]; ownership?: number[];
}
export interface KRootInfo { scoreLead: number; winrate: number; visits: number; currentPlayer: Color }
export interface KResponse {
  id: string; turnNumber: number; isDuringSearch?: boolean;
  moveInfos: KMoveInfo[]; rootInfo: KRootInfo; ownership?: number[];
  policy?: number[];   // avis du réseau au premier regard, par intersection puis passe ; -1 : illégal
  error?: string; warning?: string; field?: string;
}

export interface Query {
  moves: [Color, string][];
  initialStones?: [Color, string][];
  initialPlayer?: Color;
  rules: string; komi: number; size: number;
  analyzeTurns?: number[];
  maxVisits: number;
  includeOwnership?: boolean;
  includePolicy?: boolean;
  priority?: number;
  includeMovesOwnership?: boolean;
  allowMoves?: { player: Color; moves: string[]; untilDepth: number }[];
}

/** Positions données en vertex → requête KataGo (coordonnées GTP). */
export function buildQuery(p: {
  size: number; rules: string; komi: number;
  handicap: Vertex[]; initialWhite?: Vertex[]; firstPlayer: Color;
  moves: { color: Color; v: Vertex | null }[];
}, extra: Partial<Query> & { maxVisits: number }): Query {
  const initialStones: [Color, string][] = [
    ...p.handicap.map((v) => ['B', toGtp(v, p.size)] as [Color, string]),
    ...(p.initialWhite ?? []).map((v) => ['W', toGtp(v, p.size)] as [Color, string]),
  ];
  return {
    moves: p.moves.map((m) => [m.color, toGtp(m.v, p.size)]),
    initialStones, initialPlayer: p.firstPlayer,
    rules: normRules(p.rules), komi: p.komi, size: p.size, ...extra,
  };
}

function normRules(r: string): string {
  const s = r.toLowerCase();
  if (s.startsWith('jap') || s === 'korean') return 'japanese';
  if (s.startsWith('chi')) return 'chinese';
  if (s.startsWith('aga')) return 'aga';
  if (s.startsWith('nz') || s.startsWith('new')) return 'new-zealand';
  return 'japanese';
}

type Pending = { onResult: (r: KResponse) => void; remaining: number; reject: (e: Error) => void };

export class KataGo {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<string, Pending>();
  private seq = 0;
  public ready: Promise<void>;
  private stderrTail: string[] = [];

  constructor(private bin: string, private model: string, private config: string, private cwd?: string) {
    this.ready = this.start();
  }

  private start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const p = spawn(this.bin, ['analysis', '-config', this.config, '-model', this.model], { stdio: 'pipe', cwd: this.cwd });
      this.proc = p;
      let started = false;
      p.stdin.on('error', () => {});
      p.on('error', (e) => { this.proc = null; reject(new Error(spawnError(this.bin, e))); });   // programme introuvable
      createInterface({ input: p.stderr }).on('line', (l) => {
        this.stderrTail.push(l);
        if (this.stderrTail.length > 30) this.stderrTail.shift();
        if (!started && /Started, ready to begin handling requests/.test(l)) { started = true; resolve(); }
      });
      createInterface({ input: p.stdout }).on('line', (l) => this.onLine(l));
      p.on('exit', (code) => {
        const err = new Error(t('msg.kataStopped', { code: code ?? '?', detail: this.stderrTail.slice(-5).join(' | ') }));
        if (!started) reject(err);
        for (const pd of this.pending.values()) pd.reject(err);
        this.pending.clear();
        this.background.clear();
        this.proc = null;
        if (started && !this.stopped) {
          // plantage en cours de route : on relance (les analyses de fond reprendront d'elles-mêmes)
          setTimeout(() => { this.ready = this.start(); this.ready.catch(() => {}); }, 2000);
        }
      });
    });
  }

  private onLine(line: string) {
    let r: KResponse;
    try { r = JSON.parse(line); } catch { return; }
    const pd = this.pending.get(r.id);
    if (!pd) return;
    if (r.error) { this.pending.delete(r.id); pd.reject(new Error(`KataGo: ${r.error} ${r.field ?? ''}`)); return; }
    if (r.warning && !r.moveInfos) return;
    if (r.isDuringSearch) return;
    pd.onResult(r);
    if (--pd.remaining <= 0) this.pending.delete(r.id);
  }

  // Premier plan / arrière-plan : une requête de premier plan (analyse ponctuelle) interrompt
  // les requêtes d'arrière-plan, qui seront relancées ensuite (les tours manquants restent à faire).
  private foreground = 0;
  private background = new Map<string, (out: KResponse[]) => void>();
  private idleWaiters: (() => void)[] = [];

  /** Résout quand aucune requête de premier plan n'est en cours. */
  foregroundIdle(): Promise<void> {
    if (this.foreground === 0) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  /** Requête multi-tours : appelle onTurn pour chaque tour fini, résout quand tout est reçu
   *  (ou, en arrière-plan, quand la requête est interrompue : résultat partiel). */
  async run(q: Query, onTurn?: (r: KResponse) => void, opts: { background?: boolean } = {}): Promise<KResponse[]> {
    await this.ready;
    if (!this.proc) throw new Error('KataGo is not running');
    const id = `q${++this.seq}`;
    const turns = q.analyzeTurns ?? [q.moves.length];
    const out: KResponse[] = [];
    const fg = !opts.background;
    if (fg) {
      this.foreground++;
      for (const [bid, finish] of this.background) {
        this.proc.stdin.write(JSON.stringify({ id: `t${bid}`, action: 'terminate', terminateId: bid }) + '\n');
        this.pending.delete(bid);
        finish(out.slice(0, 0));
      }
      this.background.clear();
    }
    const done = () => {
      if (!fg) { this.background.delete(id); return; }
      if (--this.foreground === 0) { const w = this.idleWaiters; this.idleWaiters = []; w.forEach((f) => f()); }
    };
    return new Promise<KResponse[]>((resolve, reject) => {
      const sorted = () => out.sort((a, b) => a.turnNumber - b.turnNumber);
      this.pending.set(id, {
        remaining: turns.length,
        reject: (e) => { done(); reject(e); },
        onResult: (r) => {
          out.push(r); onTurn?.(r);
          if (out.length === turns.length) { done(); resolve(sorted()); }
        },
      });
      if (!fg) this.background.set(id, () => { done(); resolve(sorted()); });
      const { size, ...rest } = q;
      this.proc!.stdin.write(JSON.stringify({ id, ...rest, boardXSize: size, boardYSize: size }) + '\n');
    });
  }

  async one(q: Query): Promise<KResponse> {
    return (await this.run({ ...q, analyzeTurns: q.analyzeTurns ?? [q.moves.length] }))[0];
  }

  private stopped = false;
  stop() { this.stopped = true; this.proc?.kill(); }
}
