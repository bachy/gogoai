import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '..');

const defaults = {
  port: 8787,
  ogsUser: 'bhbh',
  ogsId: 2006163,
  katago: {
    bin: 'katago',
    model: 'katago/b18.bin.gz',
    config: 'katago/analysis.cfg',
    fullVisits: 100,   // analyse de fond, par tour
    pointVisits: 500,  // analyse ponctuelle
    boardVisits: 200,  // variantes et territoire affichés sur le goban
    demoVisits: 120,   // par position, pour demontrer_statut
    demoSeconds: 45,   // au-delà, les suites en cours s'arrêtent là
  },
  coach: 'claude' as 'claude' | 'vibe',   // coach par défaut : premier message sans @, revue automatique
  claude: {
    bin: 'claude',
    model: 'opus',
  },
  vibe: {
    bin: 'vibe',
    model: 'mistral-5-0-flash',
    maxTurns: 40,        // appels d'outils compris, par message
    timeLimit: 600,      // secondes par message
  },
  minMoves: 30,        // parties trop courtes ignorées
  library: {
    size: 19,            // analyse de fond : seules les parties de cette taille
    pollMinutes: 10,     // relevé des nouvelles parties OGS (0 : jamais)
  },
};
export type Config = typeof defaults;

function merge<T>(a: T, b: any): T {
  if (!b || typeof b !== 'object') return a;
  const out: any = Array.isArray(a) ? [...(a as any)] : { ...a };
  for (const k of Object.keys(b)) out[k] = typeof b[k] === 'object' && !Array.isArray(b[k]) ? merge((a as any)[k] ?? {}, b[k]) : b[k];
  return out;
}

export function loadConfig(): Config {
  let c = defaults;
  // GOGOAI_CONFIG : réglages en plus, pour une instance de test (faux KataGo, pas de relevé OGS…)
  for (const f of ['config.json', 'config.local.json', process.env.GOGOAI_CONFIG].filter(Boolean) as string[]) {
    const p = resolve(ROOT, f);
    if (existsSync(p)) c = merge(c, JSON.parse(readFileSync(p, 'utf8')));
  }
  if (process.env.GOGOAI_PORT) c.port = parseInt(process.env.GOGOAI_PORT, 10);
  c.katago.model = resolve(ROOT, c.katago.model);
  c.katago.config = resolve(ROOT, c.katago.config);
  return c;
}
