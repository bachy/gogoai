// Réglages modifiables dans l'interface : une ligne par champ, l'affichage et la validation en découlent.
import { LOCALES } from './i18n.js';

export type FieldKey =
  | 'language' | 'ogsUser' | 'player.level' | 'player.focus' | 'player.creativity' | 'library.pollMinutes' | 'library.analyseNew' | 'library.analyseOld'
  | 'katago.bin' | 'katago.model' | 'katago.config' | 'katago.fullVisits' | 'katago.pointVisits' | 'katago.boardVisits'
  | 'coach' | 'autoReview' | 'claude.bin' | 'claude.model' | 'claude.style' | 'vibe.bin' | 'vibe.model' | 'vibe.style';

/** classic : le coach explique KataGo ; inventive, bold : il part de ses idées, puis les vérifie. */
export const CREATIVITY = ['classic', 'inventive', 'bold'] as const;
export type Creativity = (typeof CREATIVITY)[number];
/** Goût du coach : free (aucun en particulier), bâtisseur, attaquant, joueur léger. */
export const STYLES = ['free', 'builder', 'attacker', 'light'] as const;
export type Style = (typeof STYLES)[number];
const named = (prefix: string, keys: readonly string[]) => keys.map((k): [string, string] => [k, `${prefix}.${k}`]);

export interface Field {
  key: FieldKey;
  section: 'general' | 'katago' | 'coaches';
  /** command : programme du PATH ou chemin ; file : fichier qui doit exister. */
  kind: 'text' | 'lines' | 'number' | 'toggle' | 'choice' | 'command' | 'file';
  choices?: [string, string][];   // valeur, puis nom ou clé de traduction
  min?: number; max?: number;
  optional?: boolean;   // peut être vide, ou désigner un programme absent
  live?: boolean;       // appliqué sans redémarrer le serveur
}

export const FIELDS: Field[] = [
  { key: 'language', section: 'general', kind: 'choice', choices: Object.entries(LOCALES).map(([k, l]) => [k, l.name]), live: true },
  { key: 'ogsUser', section: 'general', kind: 'text', optional: true },
  { key: 'player.level', section: 'general', kind: 'text', optional: true, live: true },
  { key: 'player.focus', section: 'general', kind: 'lines', optional: true, live: true },
  { key: 'player.creativity', section: 'general', kind: 'choice', choices: named('creativity', CREATIVITY), live: true },
  { key: 'library.pollMinutes', section: 'general', kind: 'number', min: 0, max: 1440 },
  { key: 'library.analyseNew', section: 'general', kind: 'toggle', live: true },
  { key: 'library.analyseOld', section: 'general', kind: 'toggle', live: true },
  { key: 'katago.bin', section: 'katago', kind: 'command' },
  { key: 'katago.model', section: 'katago', kind: 'file' },
  { key: 'katago.config', section: 'katago', kind: 'file' },
  { key: 'katago.fullVisits', section: 'katago', kind: 'number', min: 10, max: 10000 },
  { key: 'katago.pointVisits', section: 'katago', kind: 'number', min: 10, max: 100000 },
  { key: 'katago.boardVisits', section: 'katago', kind: 'number', min: 10, max: 100000 },
  { key: 'coach', section: 'coaches', kind: 'choice', choices: [['claude', 'Claude'], ['vibe', 'Vibe']], live: true },
  { key: 'autoReview', section: 'coaches', kind: 'toggle', live: true },
  { key: 'claude.bin', section: 'coaches', kind: 'command', optional: true, live: true },
  { key: 'claude.model', section: 'coaches', kind: 'text', live: true },
  { key: 'claude.style', section: 'coaches', kind: 'choice', choices: named('style', STYLES), live: true },
  { key: 'vibe.bin', section: 'coaches', kind: 'command', optional: true, live: true },
  { key: 'vibe.model', section: 'coaches', kind: 'text', live: true },
  { key: 'vibe.style', section: 'coaches', kind: 'choice', choices: named('style', STYLES), live: true },
];

export type SettingValue = string | number | boolean;
export type SettingValues = Record<FieldKey, SettingValue>;
export type FieldErrors = Partial<Record<FieldKey, string>>;

export interface SettingsState {
  values: SettingValues;
  file: string;                                       // où les réglages sont enregistrés
  setup: boolean;                                     // premier lancement : rien n'est encore réglé
  katago: { state: 'starting' | 'ready' | 'error'; error?: string };
}
