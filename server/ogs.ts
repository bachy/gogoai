// Import OGS : liste des parties et SGF (mis en cache sur disque).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const API = 'https://online-go.com/api/v1';

export interface GameListItem {
  id: string; black: string; white: string; result: string; moves: number | null;
  ended: string; size: number; ranked: boolean; userColor: 'B' | 'W' | null; userWon: boolean | null;
}

export class Ogs {
  constructor(private dir: string, private playerId: number, private username: string) {
    mkdirSync(join(dir, 'sgf'), { recursive: true });
  }

  private async get(url: string): Promise<Response> {
    const r = await fetch(url, { headers: { 'User-Agent': 'gogoai (local review tool)' } });
    if (!r.ok) throw new Error(`OGS ${r.status} sur ${url}`);
    return r;
  }

  async list(n = 20): Promise<GameListItem[]> {
    const out: GameListItem[] = [];
    let url: string | null = `${API}/players/${this.playerId}/games/?ordering=-ended&page_size=50`;
    while (url && out.length < n) {
      const data: any = await (await this.get(url)).json();
      for (const g of data.results ?? []) {
        if (!g.ended || g.annulled) continue;
        const outcome = String(g.outcome ?? '');
        if (/cancel/i.test(outcome)) continue;
        const b = g.players?.black?.username ?? '?', w = g.players?.white?.username ?? '?';
        const userColor = b.toLowerCase() === this.username.toLowerCase() ? 'B' : w.toLowerCase() === this.username.toLowerCase() ? 'W' : null;
        const winner = g.black_lost && !g.white_lost ? 'W' : g.white_lost && !g.black_lost ? 'B' : null;
        out.push({
          id: String(g.id), black: b, white: w,
          result: `${winner ? winner + '+' : ''}${shortOutcome(outcome)}`,
          moves: null, ended: g.ended, size: g.width, ranked: !!g.ranked, userColor,
          userWon: winner && userColor ? winner === userColor : null,
        });
        if (out.length >= n) break;
      }
      url = data.next;
    }
    return out;
  }

  async sgf(id: string): Promise<string> {
    const f = join(this.dir, 'sgf', `${id}.sgf`);
    if (existsSync(f)) return readFileSync(f, 'utf8');
    const text = await (await this.get(`${API}/games/${id}/sgf`)).text();
    if (!text.startsWith('(')) throw new Error(`SGF invalide pour la partie ${id}`);
    writeFileSync(f, text);
    return text;
  }
}

function shortOutcome(o: string): string {
  const m = /([\d.]+)\s*points?/.exec(o);
  if (m) return m[1];
  if (/resign/i.test(o)) return 'abandon';
  if (/time/i.test(o)) return 'temps';
  if (/disconnect/i.test(o)) return 'déco';
  return o;
}
