// Interface commune des ponts vers un LLM coach (Claude Code, Mistral Vibe).
import type { EventEmitter } from 'node:events';
import { t } from '../shared/i18n.js';
import type { CoachEngine } from '../shared/protocol.js';

export type { CoachEngine };

/**
 * Événements : 'session' (id), 'delta' (texte), 'tool' (nom, résumé), 'tool-result' (texte),
 * 'end' ({ error?, cost? }), 'status' (texte, niveau), 'exit'.
 */
export interface CoachBridge extends EventEmitter {
  readonly engine: CoachEngine;
  sessionId: string | undefined;
  busy: boolean;
  send(text: string): void;
  /** Interrompt la réponse en cours ; la conversation reprend au message suivant. */
  stop(): void;
  close(): void;
}

/** Message d'un programme qui n'a pas pu être lancé. */
export const spawnError = (bin: string, e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? t('msg.notFound', { bin }) : e.message);

export function shortArgs(input: any): string {
  if (!input || typeof input !== 'object') return '';
  const s = Object.entries(input)
    .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' ');
  return s.length > 120 ? s.slice(0, 117) + '…' : s;
}
