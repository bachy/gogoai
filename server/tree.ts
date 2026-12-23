// Arbre des variantes d'une partie, enregistré sur disque.
// Chaque variante a une étiquette stable (V1, V2, V2a, V2a1…), jamais réutilisée même après suppression.
// « V » et pas « R » : R2 est aussi un point du goban, alors que la colonne V n'existe pas en 19×19.
// Un pas compte les pierres posées depuis la partie : V2.3 = 3 pierres de variante, numérotées 1 à 3.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { sameV, type Vertex } from '../shared/coords.js';
import type { MarkerType, Owner } from '../shared/protocol.js';
import type { Move } from './game.js';
import { t } from '../shared/i18n.js';

export interface Mark { v: Vertex; type: MarkerType; label?: string }

export interface Rev {
  id: string;
  parent: string | null;       // null : part de la partie
  n: number;                   // coup de la partie d'où part la variante (ou son ancêtre)
  at: number;                  // pas du parent où elle bifurque (0 si elle part de la partie)
  moves: Move[];               // coups propres, pas at+1 … at+moves.length
  marks: Record<number, Mark[]>; // marques par pas
  title?: string;
  titleBy?: Owner;
  owner: Owner;
  idea?: boolean;              // idée du coach, pas un coup de KataGo
  nextChild: number;
}

/** Position : coup n de la partie, ou pas `step` de la variante `rev`. */
export interface Pos { n: number; rev: string | null; step: number }

const same = (a?: Move, b?: Move) =>
  !!a && !!b && a.color === b.color && (a.v === null ? b.v === null : sameV(a.v, b.v));

export class Tree {
  revs: Rev[] = [];
  private nextTop = 1;

  constructor(private file?: string) {
    if (!file || !existsSync(file)) return;
    try {
      const d = JSON.parse(readFileSync(file, 'utf8'));
      this.revs = d.revs;
      this.nextTop = d.nextTop;
    } catch {
      renameSync(file, `${file}.illisible-${Date.now()}`); // ne jamais écraser un arbre qu'on n'a pas su lire
    }
  }

  save() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file + '.tmp', JSON.stringify({ version: 1, nextTop: this.nextTop, revs: this.revs }));
    renameSync(this.file + '.tmp', this.file);
  }

  get(id: string): Rev | undefined { return this.revs.find((r) => r.id === id); }
  need(id: string): Rev {
    const r = this.get(id);
    if (!r) throw new Error(t('err.noVariation', { id }));
    return r;
  }
  end(r: Rev) { return r.at + r.moves.length; }
  children(id: string) { return this.revs.filter((r) => r.parent === id); }

  /** Tous les coups depuis la partie jusqu'au bout de la variante. */
  line(id: string): Move[] {
    const r = this.need(id);
    return r.parent ? [...this.line(r.parent).slice(0, r.at), ...r.moves] : r.moves;
  }

  /** Variante à laquelle appartient vraiment la position (V2a.1 peut être V2.1). */
  holder(id: string, step: number): Rev {
    let r = this.need(id);
    while (r.parent && step <= r.at) r = this.need(r.parent);
    return r;
  }

  marksAt(p: Pos): Mark[] {
    return p.rev ? this.holder(p.rev, p.step).marks[p.step] ?? [] : [];
  }

  setMarks(p: Pos, marks: Mark[]) {
    const h = this.holder(p.rev!, p.step);
    if (marks.length) h.marks[p.step] = marks; else delete h.marks[p.step];
  }

  createTop(n: number, owner: Owner, moves: Move[] = []): Rev {
    const r: Rev = { id: `V${this.nextTop++}`, parent: null, n, at: 0, moves, marks: {}, owner, nextChild: 0 };
    this.revs.push(r);
    return r;
  }

  private createChild(parent: Rev, at: number, owner: Owner, moves: Move[]): Rev {
    const i = parent.nextChild++;
    const suffix = /\d$/.test(parent.id) ? letters(i) : String(i + 1); // V2 → V2a → V2a1 → V2a1a
    const r: Rev = { id: parent.id + suffix, parent: parent.id, n: parent.n, at, moves, marks: {}, owner, nextChild: 0 };
    this.revs.push(r);
    return r;
  }

  /** Position atteinte par ce coup s'il est déjà dans l'arbre. */
  private follow(p: Pos, m: Move): Pos | null {
    const next = (r: Rev): Pos => ({ n: p.n, rev: r.id, step: p.step + 1 });
    if (p.rev) {
      if (same(this.line(p.rev)[p.step], m)) return next(this.need(p.rev));
      const h = this.holder(p.rev, p.step);
      if (same(this.line(h.id)[p.step], m)) return next(h);
      const c = this.children(h.id).find((r) => r.at === p.step && same(r.moves[0], m));
      if (c) return next(c);
    }
    if (p.step === 0) {
      const t = this.revs.find((r) => !r.parent && r.n === p.n && same(r.moves[0], m));
      if (t) return next(t);
    }
    return null;
  }

  /** Ajoute une suite (déjà vérifiée légale) depuis `p`, en réutilisant les branches existantes. */
  add(p: Pos, moves: Move[], owner: Owner, opts: { child?: boolean } = {}): Pos {
    let i = 0;
    for (; i < moves.length; i++) {
      const q = this.follow(p, moves[i]);
      if (!q) break;
      p = q;
    }
    const rest = moves.slice(i);
    if (!rest.length) return p;
    const done = (r: Rev): Pos => ({ n: p.n, rev: r.id, step: p.step + rest.length });
    if (!p.rev) return done(this.createTop(p.n, owner, rest));
    const h = this.holder(p.rev, p.step);
    const forks = this.children(h.id).some((r) => r.at === p.step);
    if (!opts.child && !forks && h.owner === owner && p.step === this.end(h)) {
      h.moves.push(...rest); // même auteur, bout de branche : on prolonge
      return done(h);
    }
    if (p.step === 0 && !forks && !opts.child) return done(this.createTop(p.n, owner, rest));
    return done(this.createChild(h, p.step, owner, rest));
  }

  /** Supprime une variante et ses sous-variantes. */
  remove(id: string) {
    for (const c of this.children(id)) this.remove(c.id);
    this.revs = this.revs.filter((r) => r.id !== id);
  }

  /** Ordre d'affichage : par coup de la partie, chaque variante suivie de ses sous-variantes. */
  ordered(): Rev[] {
    const walk = (rs: Rev[]): Rev[] => rs.flatMap((r) => [r, ...walk(this.children(r.id).sort((a, b) => a.at - b.at))]);
    return walk(this.revs.filter((r) => !r.parent).sort((a, b) => a.n - b.n));
  }

  /** « 95 », « V2 » (bout de la variante) ou « V2.3 » → position. */
  parse(ref: string): Pos {
    const s = ref.trim();
    if (/^\d+$/.test(s)) return { n: parseInt(s, 10), rev: null, step: 0 };
    const m = /^V(\w+)(?:\.(\d+))?$/i.exec(s);
    if (!m) throw new Error(t('err.badRef', { ref }));
    const r = this.need('V' + m[1].toLowerCase());
    const step = m[2] === undefined ? this.end(r) : parseInt(m[2], 10);
    if (step > this.end(r)) throw new Error(t('err.variationEnd', { id: r.id, end: this.end(r) }));
    return { n: r.n, rev: r.id, step };
  }
}

function letters(i: number): string {
  return i < 26 ? String.fromCharCode(97 + i) : letters(Math.floor(i / 26) - 1) + String.fromCharCode(97 + (i % 26));
}
