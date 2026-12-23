// Consignes des coaches : prompts/*.md, où {{nom}} est remplacé d'après les réglages.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from '../shared/i18n.js';
import { ENGINE_NAME } from '../shared/route.js';
import type { CoachEngine } from '../shared/protocol.js';
import type { Style } from '../shared/settings.js';
import { type Config, ROOT } from './config.js';

/** Nom de l'utilisateur dans les messages aux coaches. */
export const userName = (cfg: Pick<Config, 'ogsUser'>) => cfg.ogsUser || 'the player';

/** Goût de chaque style, dit au coach. */
const TASTE: Record<Exclude<Style, 'free'>, string> = {
  builder: 'You are a **builder**. You like thickness, influence, big frameworks and moves that make all your stones work together. You dislike small territorial moves played too early.',
  attacker: 'You are an **attacker**. You like to cut, to chase weak groups and to gain something while chasing. You look for the weakest group on the board first.',
  light: 'You are a **light player**. You like to sacrifice stones, to leave groups before they become heavy, to play elsewhere and to keep several options open (aji).',
};

function stylePrompt(style: Style): string {
  if (style === 'free') return '';
  return `## Your taste\n\n${TASTE[style]} Your taste chooses which ideas you look at first and which of two nearly equal moves you prefer. It never changes a fact or a number, and never hides a better move. When the other coach has another taste, you may disagree openly, with the tools.`;
}

/** {{#classic}}…{{/classic}} : passage gardé seulement en mode classique ; {{#creative}} : dans les autres. */
function sections(text: string, creative: boolean): string {
  return text.replace(/\{\{#(classic|creative)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, k, body) => ((k === 'creative') === creative ? body : ''));
}

export function fill(text: string, cfg: Pick<Config, 'ogsUser' | 'language' | 'player'>): string {
  const l = LOCALES[cfg.language];
  const topics = cfg.player.focus.split('\n').map((s) => s.trim()).filter(Boolean);
  const vars: Record<string, string> = {
    user: userName(cfg), language: l.english, move: l.strings['ref.move'],
    budget: cfg.player.creativity === 'bold' ? '3 or 4 ideas, costing up to about 5 points' : '2 ideas, costing up to about 2 points',
    level: cfg.player.level ? `, around ${cfg.player.level}` : '',
    focus: topics.length ? `## Priority topics for ${userName(cfg)}\n\n${topics.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n` : '',
  };
  return sections(text, cfg.player.creativity !== 'classic').replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m);
}

export function coachPrompt(cfg: Config, engine: CoachEngine, extra: string): string {
  const read = (f: string) => fill(readFileSync(join(ROOT, 'prompts', f), 'utf8'), cfg);
  return [
    read('coach.md'),
    cfg.player.creativity === 'classic' ? '' : read('creative.md'),
    stylePrompt(cfg[engine].style),
    engine === 'vibe' ? read('coach-vibe.md') : '',
    extra,
    `In this chat, you are ${ENGINE_NAME[engine]}. Always answer in ${LOCALES[cfg.language].english}.`,
  ].filter(Boolean).join('\n\n') + '\n';
}
