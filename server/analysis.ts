// Analyse complète d'une partie, en tâche de fond, avec cache disque reprenable.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Game } from './game.js';
import { KataGo, buildQuery, type KResponse } from './katago.js';

/** Résumé d'un tour : tout en point de vue NOIR. */
export interface TurnInfo {
  lead: number;      // avance de Noir (rootInfo)
  winrate: number;   // proba de victoire de Noir
  visits: number;
  cands: { move: string; lead: number; visits: number; pv: string[] }[]; // triés par ordre KataGo
}

export interface GameAnalysis {
  key: string;
  visits: number;
  turns: (TurnInfo | null)[]; // index = nombre de coups joués (0..N)
}

export function summarize(r: KResponse): TurnInfo {
  return {
    lead: round(r.rootInfo.scoreLead),
    winrate: round(r.rootInfo.winrate, 3),
    visits: r.rootInfo.visits,
    cands: r.moveInfos
      .slice()
      .sort((a, b) => a.order - b.order)
      .slice(0, 10)
      .map((m) => ({ move: m.move, lead: round(m.scoreLead), visits: m.visits, pv: m.pv.slice(0, 8) })),
  };
}
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

const CHUNK = 8; // tours par requête d'arrière-plan (≈ numAnalysisThreads)

export class AnalysisStore {
  private running = new Map<string, Promise<GameAnalysis>>();
  private live = new Map<string, GameAnalysis>();

  constructor(private dir: string, private kata: KataGo, private modelName: string) {
    mkdirSync(dir, { recursive: true });
  }

  keyFor(g: Game, visits: number): string {
    const h = createHash('sha1')
      .update(JSON.stringify([g.size, g.rules, g.komi, g.handicap, g.initialWhite, g.moves, this.modelName, visits]))
      .digest('hex').slice(0, 10);
    return `${g.id}-${h}`;
  }

  private file(key: string) { return join(this.dir, key + '.json'); }

  /** Analyse en cours ou terminée (éventuellement partielle) — sans rien lancer. */
  peek(g: Game, visits: number): GameAnalysis | null {
    const key = this.keyFor(g, visits);
    if (this.live.has(key)) return this.live.get(key)!;
    if (existsSync(this.file(key))) {
      const a = JSON.parse(readFileSync(this.file(key), 'utf8')) as GameAnalysis;
      this.live.set(key, a);
      return a;
    }
    return null;
  }

  progress(a: GameAnalysis | null): number {
    if (!a) return 0;
    return a.turns.filter(Boolean).length / a.turns.length;
  }

  /** Lance (ou reprend) l'analyse complète ; onProgress à chaque tour reçu. */
  ensure(g: Game, visits: number, onProgress?: (a: GameAnalysis) => void): Promise<GameAnalysis> {
    const key = this.keyFor(g, visits);
    const cur = this.running.get(key);
    if (cur) return cur;
    const a: GameAnalysis = this.peek(g, visits) ?? { key, visits, turns: Array(g.moves.length + 1).fill(null) };
    this.live.set(key, a);
    let lastSave = Date.now();
    let errors = 0;
    const loop = async () => {
      for (;;) {
        const missing = a.turns.map((t, i) => (t ? -1 : i)).filter((i) => i >= 0);
        if (!missing.length) break;
        await this.kata.foregroundIdle();
        const chunk = missing.slice(0, CHUNK);
        try {
          await this.kata.run(buildQuery(g, { maxVisits: visits, analyzeTurns: chunk }), (r) => {
            a.turns[r.turnNumber] = summarize(r);
            if (Date.now() - lastSave > 5000) { this.save(a); lastSave = Date.now(); }
            onProgress?.(a);
          }, { background: true });
          errors = 0;
        } catch (e) {
          // KataGo a planté : il redémarre seul ; on réessaie quelques fois
          this.save(a);
          if (++errors >= 3) throw e;
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
      this.save(a);
      return a;
    };
    const p = loop().finally(() => this.running.delete(key));
    this.running.set(key, p);
    return p;
  }

  private save(a: GameAnalysis) { writeFileSync(this.file(a.key), JSON.stringify(a)); }
}
