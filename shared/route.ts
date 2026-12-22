// Chat à deux coaches : à qui s'adresse un message, et ce que chacun n'a pas encore vu.
import type { ChatItem, CoachEngine } from './protocol.js';

export const ENGINES: CoachEngine[] = ['claude', 'vibe'];
export const ENGINE_NAME: Record<CoachEngine, string> = { claude: 'Claude', vibe: 'Vibe' };

/** Coaches cités par @claude / @vibe (@mistral) / @all (@tous), dans l'ordre, sans doublon. */
export function mentions(text: string): CoachEngine[] {
  const out: CoachEngine[] = [];
  for (const m of text.matchAll(/(?<![\w@])@(claude|vibe|mistral|tous|all)\b/gi)) {
    const w = m[1].toLowerCase();
    const add = w === 'tous' || w === 'all' ? (['claude', 'vibe'] as const) : [w === 'mistral' ? 'vibe' : w as CoachEngine];
    for (const e of add) if (!out.includes(e)) out.push(e);
  }
  return out;
}

/** Destinataires d'un message : les coaches cités, sinon le dernier interlocuteur. */
export function addressees(text: string, last: CoachEngine): CoachEngine[] {
  const m = mentions(text);
  return m.length ? m : [last];
}

/** Auteur d'un élément du chat ; l'historique d'avant les deux coaches est celui de Claude. */
export const author = (it: ChatItem): CoachEngine => it.who ?? 'claude';
export const recipients = (it: ChatItem): CoachEngine[] => it.to ?? ['claude'];

/** Dernier interlocuteur : destinataire du dernier message de l'utilisateur (le dernier cité). */
export function lastAddressee(history: ChatItem[], fallback: CoachEngine): CoachEngine {
  for (let i = history.length - 1; i >= 0; i--) if (history[i].role === 'user') return recipients(history[i]).at(-1)!;
  return fallback;
}

/**
 * Message à envoyer à `engine` pour l'élément `history[at]` (message de l'utilisateur ; at = history.length pour une
 * consigne automatique). Les échanges qui ont eu lieu sans lui depuis son dernier tour sont joints, dans l'ordre.
 * `known` : la session du coach existe ; sinon il ne se souvient de rien et reçoit tout le chat.
 */
export function promptFor(history: ChatItem[], at: number, engine: CoachEngine, message: string, known: boolean, user = 'the player'): string {
  let seen = -1;
  if (known) {
    for (let i = at - 1; i >= 0; i--) {
      const it = history[i];
      if (it.role === 'user' ? recipients(it).includes(engine) : author(it) === engine) { seen = i; break; }
    }
  }
  const keep = known ? other(engine) : () => true;   // sans session, il a aussi oublié ses propres messages
  const before = history.slice(seen + 1, at).filter(keep);
  const after = history.slice(at + 1).filter(keep);   // @all : l'autre coach a déjà répondu
  if (!before.length && !after.length) return message;
  const me = ENGINE_NAME[engine];
  const parts: string[] = [];
  if (before.length) parts.push(`(Chat messages you, ${me}, have not seen yet:)`, ...before.map((it) => format(it, engine, user)), `(Message from ${user}:)`);
  parts.push(message);
  if (after.length) parts.push(`(Answer already given to this message:)`, ...after.map((it) => format(it, engine, user)), `(Your turn, ${me}.)`);
  return parts.join('\n');
}

/** Ce qu'un coach n'a pas dit lui-même. */
const other = (engine: CoachEngine) => (it: ChatItem) => it.role === 'user' || author(it) !== engine;

function format(it: ChatItem, engine: CoachEngine, user: string): string {
  if (it.role === 'user') return `[${user} → ${recipients(it).map((e) => ENGINE_NAME[e]).join(' and ')}] ${it.text}`;
  const who = author(it) === engine ? `${ENGINE_NAME[engine]} (you)` : ENGINE_NAME[author(it)];
  return it.role === 'tool' ? `[${who} · tool] ${it.text}` : `[${who}] ${it.text}`;
}
