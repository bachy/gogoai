// Consignes des coaches : prompts/*.md, où {{nom}} est remplacé d'après les réglages.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from '../shared/i18n.js';
import { ENGINE_NAME } from '../shared/route.js';
import type { CoachEngine } from '../shared/protocol.js';
import { type Config, ROOT } from './config.js';

/** Nom de l'utilisateur dans les messages aux coaches. */
export const userName = (cfg: Pick<Config, 'ogsUser'>) => cfg.ogsUser || 'the player';

export function fill(text: string, cfg: Pick<Config, 'ogsUser' | 'language' | 'player'>): string {
  const l = LOCALES[cfg.language];
  const topics = cfg.player.focus.split('\n').map((s) => s.trim()).filter(Boolean);
  const vars: Record<string, string> = {
    user: userName(cfg), language: l.english, move: l.strings['ref.move'],
    level: cfg.player.level ? `, around ${cfg.player.level}` : '',
    focus: topics.length ? `## Priority topics for ${userName(cfg)}\n\n${topics.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n` : '',
  };
  return text.replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m);
}

export function coachPrompt(cfg: Config, engine: CoachEngine, extra: string): string {
  const read = (f: string) => fill(readFileSync(join(ROOT, 'prompts', f), 'utf8'), cfg);
  return [
    read('coach.md'),
    engine === 'vibe' ? read('coach-vibe.md') : '',
    extra,
    `In this chat, you are ${ENGINE_NAME[engine]}. Always answer in ${LOCALES[cfg.language].english}.`,
  ].filter(Boolean).join('\n\n') + '\n';
}
