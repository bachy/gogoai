import { LOCALES } from './i18n.js';

// Références de position dans le texte du chat : « V2 », « V2a.3 », « coup 95 », éventuellement précédées
// de l'étiquette d'une partie (« CoenLoss coup 37 », « CoenLoss V4.1 ») pour viser une autre partie.
export interface RefHit {
  index: number; length: number;
  ref: string;       // « 37 », « V4.1 »
  game?: string;     // étiquette de partie qui précède la référence, si elle est connue
}

/** « coup 37 », « move 37 » : le mot de chaque langue est reconnu, un historique peut en mêler plusieurs. */
const MOVE = Object.values(LOCALES).map((l) => { const w = l.strings['ref.move']; return `[${w[0].toUpperCase()}${w[0]}]${w.slice(1)}`; }).join('|');
const BARE = String.raw`\b(?:${MOVE}) (\d{1,3})\b|\b(V\d+(?:[a-z]+\d+)*[a-z]*)(?:\.(\d+))?(?![\p{L}\p{N}])`;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** labels : étiquettes de parties reconnues devant une référence. */
export function findRefs(text: string, labels: Iterable<string> = []): RefHit[] {
  const alts = [...new Set(labels)].filter(Boolean).sort((a, b) => b.length - a.length).map(esc);
  const re = alts.length
    ? new RegExp(String.raw`(?:(?<![\p{L}\p{N}_])(${alts.join('|')}) )?(?:${BARE})`, 'gu')
    : new RegExp(String.raw`()(?:${BARE})`, 'gu');
  return [...text.matchAll(re)].map((m) => ({
    index: m.index, length: m[0].length,
    ref: m[2] ?? (m[4] === undefined ? m[3] : `${m[3]}.${m[4]}`),
    ...(m[1] ? { game: m[1] } : {}),
  }));
}

/** Référence complète envoyée au serveur : « 37 », ou « 93526206:37 » pour viser une partie précise. */
export function qualify(ref: string, game?: string | null): string { return game ? `${game}:${ref}` : ref; }

export function splitRef(full: string): { game: string | null; ref: string } {
  const m = /^(\d+):(.+)$/.exec(full);
  return m ? { game: m[1], ref: m[2] } : { game: null, ref: full };
}
