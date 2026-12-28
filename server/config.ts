import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { relative, resolve } from 'node:path';
import type { Creativity, Style } from '../shared/settings.js';
import { DEFAULT_LANG, isLang, type Lang } from '../shared/i18n.js';

export const ROOT = resolve(import.meta.dirname, '..');

export const defaults = {
  port: 8787,
  language: DEFAULT_LANG as Lang,   // interface et réponses des coaches
  ogsUser: '',
  ogsId: 0,                         // trouvé à partir de ogsUser quand on l'enregistre dans les réglages
  player: {
    level: '',                      // « 12 kyu » : le coach adapte ses explications
    focus: '',                      // thèmes à travailler, un par ligne
    creativity: 'inventive' as Creativity,   // le coach part-il de ses propres idées ? (prompts/creative.md)
  },
  katago: {
    bin: 'katago',
    model: 'katago/b18.bin.gz',
    config: 'katago/analysis.cfg',
    fullVisits: 100,   // analyse de fond, par tour
    pointVisits: 500,  // analyse ponctuelle
    boardVisits: 200,  // variantes et territoire affichés sur le goban
    tryVisits: 120,    // par coup, pour try_line (essais silencieux du coach)
    demoVisits: 120,   // par position, pour demonstrate_status
    demoSeconds: 45,   // au-delà, les suites en cours s'arrêtent là
  },
  coach: 'claude' as 'claude' | 'vibe',   // coach par défaut : premier message sans @, revue automatique
  autoReview: false,   // le coach commence la revue tout seul quand la partie ouverte est analysée
  claude: {
    bin: 'claude',
    model: 'opus',
    style: 'free' as Style,         // goût du coach au go
  },
  vibe: {
    bin: 'vibe',
    model: 'mistral-5-0-flash',
    style: 'free' as Style,
    maxTurns: 40,        // appels d'outils compris, par message
    timeLimit: 600,      // secondes par message
  },
  minMoves: 30,        // parties trop courtes ignorées
  library: {
    size: 19,            // analyse de fond : seules les parties de cette taille
    pollMinutes: 10,     // relevé des nouvelles parties OGS (0 : jamais)
    analyseNew: true,    // analyse de fond des parties arrivées depuis le premier relevé OGS
    analyseOld: true,    // … et de celles qui existaient déjà
  },
};
export type Config = typeof defaults;

function merge<T>(a: T, b: any): T {
  if (!b || typeof b !== 'object') return a;
  const out: any = Array.isArray(a) ? [...(a as any)] : { ...a };
  for (const k of Object.keys(b)) out[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) ? merge((a as any)[k] ?? {}, b[k]) : b[k];
  return out;
}

const readJson = (f: string) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {});

/** Fichier où l'interface enregistre les réglages (GOGOAI_CONFIG : celui d'une instance séparée). */
export const settingsFile = () => resolve(ROOT, process.env.GOGOAI_CONFIG || 'config.local.json');

/** Chemin d'un fichier réglé : relatif au dossier de l'application, « ~ » accepté. */
export const resolvePath = (p: string) => resolve(ROOT, p.replace(/^~(?=\/|$)/, homedir()));

/** Réglages tels qu'écrits (chemins non résolus). */
export function rawConfig(): Config {
  let c = defaults;
  for (const f of ['config.json', 'config.local.json', process.env.GOGOAI_CONFIG].filter(Boolean) as string[]) c = merge(c, readJson(resolve(ROOT, f)));
  if (process.env.GOGOAI_PORT) c = { ...c, port: parseInt(process.env.GOGOAI_PORT, 10) };
  if (!isLang(c.language)) c = { ...c, language: DEFAULT_LANG };
  return c;
}

export function loadConfig(): Config {
  const c = rawConfig();
  return { ...c, katago: { ...c.katago, model: resolvePath(c.katago.model), config: resolvePath(c.katago.config) } };
}

/** Ajoute des réglages au fichier de l'utilisateur, sans toucher à ceux qu'il contient déjà. */
export function saveConfig(patch: object) {
  const f = settingsFile();
  writeFileSync(f + '.tmp', JSON.stringify(merge(readJson(f), patch), null, 2) + '\n');
  renameSync(f + '.tmp', f);
}

/** Pour l'affichage : relatif au dossier de l'application s'il est dedans. */
export const settingsFileName = () => { const r = relative(ROOT, settingsFile()); return r.startsWith('..') ? settingsFile() : r; };
