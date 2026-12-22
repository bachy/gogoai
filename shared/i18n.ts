// Traductions de l'interface : un fichier par langue dans shared/locales/, l'anglais fait référence.
// Ajouter une langue : copier locales/en.ts, le traduire, l'inscrire dans LOCALES.
import en from './locales/en.js';
import fr from './locales/fr.js';

export type Key = keyof typeof en;
export type Locale = Record<Key, string>;

/** english : nom de la langue donné au coach dans ses consignes. */
export const LOCALES = {
  en: { name: 'English', english: 'English', strings: en as Locale },
  fr: { name: 'Français', english: 'French', strings: fr },
};
export type Lang = keyof typeof LOCALES;
export const DEFAULT_LANG: Lang = 'en';
export const isLang = (x: unknown): x is Lang => typeof x === 'string' && Object.hasOwn(LOCALES, x);

let current: Lang = DEFAULT_LANG;
export const getLang = (): Lang => current;
export function setLang(l: Lang) { current = l; }

export const hasKey = (k: string): k is Key => Object.hasOwn(en, k);

/** Texte traduit ; {nom} est remplacé par params.nom. « un || plusieurs » : forme choisie d'après params.n. */
export function t(key: Key, params: Record<string, string | number> = {}): string {
  let s = LOCALES[current].strings[key];
  if (s.includes(' || ')) {
    const [one, many] = s.split(' || ');
    s = new Intl.PluralRules(current).select(Number(params.n)) === 'one' ? one : many;
  }
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
}

/** Date courte des listes et des étiquettes de parties, à partir d'une date ISO. */
export function shortDate(iso: string): string {
  return t('date.short', { d: iso.slice(8, 10), m: iso.slice(5, 7), y: iso.slice(2, 4), Y: iso.slice(0, 4) });
}

/** « W+R » → « W+resignation » ; lit aussi les mots français des anciens index. */
export function resultText(r: string): string {
  const m = /^([BW]\+)?(R|Resign|abandon|T|Time|temps|D|déco)$/i.exec(r.trim());
  if (!m) return r;
  const c = m[2].toLowerCase()[0];
  return (m[1] ?? '') + t(c === 't' ? 'result.time' : c === 'd' ? 'result.disconnect' : 'result.resign');
}
