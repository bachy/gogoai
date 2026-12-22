// Import OGS : liste des parties et SGF (mis en cache sur disque).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { t } from '../shared/i18n.js';

const API = 'https://online-go.com/api/v1';

export interface GameListItem {
  id: string; black: string; white: string; result: string; moves: number | null;
  ended: string; size: number; ranked: boolean; userColor: 'B' | 'W' | null; userWon: boolean | null;
}

/** status : code HTTP, ou 422 si la partie est illisible. */
export class OgsError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export class Ogs {
  constructor(private dir: string, private playerId: number, private username: string) {
    mkdirSync(join(dir, 'sgf'), { recursive: true });
  }

  private async get(url: string): Promise<Response> {
    const r = await fetch(url, { headers: { 'User-Agent': 'gogoai (local review tool)' } });
    if (!r.ok) throw new OgsError(r.status, t('err.ogs', { status: r.status, url }));
    return r;
  }

  /** Joueur de ce nom (casse indifférente), ou null. */
  async player(name: string): Promise<{ id: number; username: string } | null> {
    const data: any = await (await this.get(`${API}/players/?username=${encodeURIComponent(name)}`)).json();
    const p = (data.results ?? []).find((x: any) => String(x.username).toLowerCase() === name.toLowerCase());
    return p ? { id: p.id, username: p.username } : null;
  }

  async list(n = 20): Promise<GameListItem[]> {
    const out: GameListItem[] = [];
    if (!this.playerId) return out;   // compte OGS pas encore réglé
    let url: string | null = `${API}/players/${this.playerId}/games/?ordering=-ended&page_size=50`;
    while (url && out.length < n) {
      const data: any = await (await this.get(url)).json();
      for (const g of data.results ?? []) {
        const it = this.item(g);
        if (it) out.push(it);
        if (out.length >= n) break;
      }
      url = data.next;
    }
    return out;
  }

  /**
   * Parties terminées de l'utilisateur, de la plus récente à la plus ancienne, page par page ;
   * s'arrête à la première page qui ne contient que des parties déjà connues (relevé incrémental).
   */
  async listSince(known: Set<string>, opts: { size?: number; pause?: number } = {}): Promise<GameListItem[]> {
    const out: GameListItem[] = [];
    if (!this.playerId) return out;
    const filter = opts.size ? `&width=${opts.size}&height=${opts.size}` : '';
    let url: string | null = `${API}/players/${this.playerId}/games/?ordering=-ended&page_size=100&ended__isnull=false${filter}`;
    while (url) {
      const data: any = await (await this.get(url)).json();
      let fresh = 0;
      for (const g of data.results ?? []) {
        if (known.has(String(g.id))) continue;
        fresh++;
        const it = this.item(g);
        if (it) out.push(it);
      }
      if (!fresh && known.size) break;
      url = data.next;
      if (url && opts.pause) await new Promise((r) => setTimeout(r, opts.pause));
    }
    return out;
  }

  /** Une partie de l'API OGS, ou null si elle n'est pas terminée, annulée, ou sans résultat. */
  private item(g: any): GameListItem | null {
    if (!g.ended || g.annulled) return null;
    const outcome = String(g.outcome ?? '');
    if (/cancel/i.test(outcome)) return null;
    const b = g.players?.black?.username ?? '?', w = g.players?.white?.username ?? '?';
    const me = this.username.toLowerCase() || null;
    const userColor = b.toLowerCase() === me ? 'B' : w.toLowerCase() === me ? 'W' : null;
    const winner = g.black_lost && !g.white_lost ? 'W' : g.white_lost && !g.black_lost ? 'B' : null;
    return {
      id: String(g.id), black: b, white: w,
      result: `${winner ? winner + '+' : ''}${shortOutcome(outcome)}`,
      moves: null, ended: g.ended, size: g.width, ranked: !!g.ranked, userColor,
      userWon: winner && userColor ? winner === userColor : null,
    };
  }

  async sgf(id: string): Promise<string> {
    const f = join(this.dir, 'sgf', `${id}.sgf`);
    if (existsSync(f)) return readFileSync(f, 'utf8');
    const text = await (await this.get(`${API}/games/${id}/sgf`)).text();
    if (!text.startsWith('(')) throw new OgsError(422, t('err.badSgf', { id }));
    writeFileSync(f, text);
    return text;
  }
}

/** Codes des SGF ; l'interface les traduit (resultText). */
function shortOutcome(o: string): string {
  const m = /([\d.]+)\s*points?/.exec(o);
  if (m) return m[1];
  if (/resign/i.test(o)) return 'R';
  if (/time/i.test(o)) return 'T';
  if (/disconnect/i.test(o)) return 'D';
  return o;
}
