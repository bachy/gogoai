// Réglages modifiés dans l'interface : lecture, validation, enregistrement.
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { t } from '../shared/i18n.js';
import { FIELDS, type Field, type FieldErrors, type FieldKey, type SettingValue, type SettingValues } from '../shared/settings.js';
import { type Config, rawConfig, resolvePath, saveConfig } from './config.js';

const get = (c: any, key: string) => key.split('.').reduce((o, k) => o?.[k], c);
function put(o: any, key: string, v: unknown) {
  const ks = key.split('.'), last = ks.pop()!;
  for (const k of ks) o = o[k] ??= {};
  o[last] = v;
}

export function settingValues(c: Config = rawConfig()): SettingValues {
  return Object.fromEntries(FIELDS.map((f) => [f.key, get(c, f.key)])) as SettingValues;
}

const isFile = (p: string) => existsSync(p) && statSync(p).isFile();
const runnable = (p: string) => { try { accessSync(p, constants.X_OK); return isFile(p); } catch { return false; } };

/** Le programme existe-t-il, dans le PATH ou à ce chemin ? */
export function findCommand(cmd: string): boolean {
  if (cmd.includes('/')) return runnable(resolvePath(cmd));
  return (process.env.PATH ?? '').split(delimiter).some((d) => d && runnable(join(d, cmd)));
}

function check(f: Field, v: SettingValue): string | null {
  if (f.kind === 'toggle') return typeof v === 'boolean' ? null : t('set.err.choice');
  if (f.kind === 'number') return typeof v === 'number' && Number.isInteger(v) && v >= f.min! && v <= f.max! ? null : t('set.err.number', { min: f.min!, max: f.max! });
  if (typeof v !== 'string') return t('set.err.required');
  if (f.kind === 'choice') return f.choices!.some(([k]) => k === v) ? null : t('set.err.choice');
  if (!v) return f.optional ? null : t('set.err.required');
  if (f.kind === 'command' && !findCommand(v)) return t('set.err.command');
  if (f.kind === 'file' && !isFile(resolvePath(v))) return t('set.err.file');
  return null;
}

/** Joueur OGS de ce nom (casse indifférente), ou null. */
export type FindPlayer = (name: string) => Promise<{ id: number; username: string } | null>;

/**
 * Valide et enregistre les champs modifiés ; rien n'est écrit s'il y a une erreur.
 * Renvoie les champs réellement changés.
 */
export async function saveSettings(values: Partial<SettingValues>, findPlayer: FindPlayer): Promise<{ errors?: FieldErrors; changed: FieldKey[] }> {
  const before = settingValues();
  const errors: FieldErrors = {};
  const patch: Record<string, unknown> = {};
  const changed: FieldKey[] = [];
  for (const f of FIELDS) {
    let v = values[f.key];
    if (v === undefined) continue;
    if (typeof v === 'string') v = v.trim();
    if (v === before[f.key]) continue;
    const e = check(f, v);
    if (e) { errors[f.key] = e; continue; }
    changed.push(f.key);
    put(patch, f.key, v);
  }
  if (changed.includes('ogsUser')) {
    const name = String(get(patch, 'ogsUser'));
    try {
      const p = name ? await findPlayer(name) : { id: 0, username: '' };
      if (p) { patch.ogsUser = p.username; patch.ogsId = p.id; } else errors.ogsUser = t('set.err.ogsUser');
    } catch (e: any) { errors.ogsUser = t('set.err.ogsDown', { msg: e?.message ?? e }); }
  }
  if (Object.keys(errors).length) return { errors, changed: [] };
  if (changed.length) saveConfig(patch);
  return { changed };
}

export const needsRestart = (changed: FieldKey[]) => FIELDS.some((f) => !f.live && changed.includes(f.key));
