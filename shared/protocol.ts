// Messages échangés entre le serveur et le navigateur (WebSocket).
import type { Color, Vertex, Sign } from './coords.js';

export type Owner = 'coach' | 'user';
export type MarkerType = 'label' | 'triangle' | 'square' | 'cross' | 'circle';

export interface ViewState {
  game: { id: string; black: string; white: string; result: string; userColor: Color | null; total: number; komi: number; size: number };
  moves: { color: Color; p: string }[]; // coups de la partie
  n: number;
  /** Variante affichée (null : la partie elle-même). */
  cursor: { rev: string; step: number; end: number; owner: Owner; canUndo: boolean } | null;
  tree: RevView[];
  signMap: Sign[][];
  markers: { v: Vertex; type: MarkerType; label?: string }[];
  markCount: number;             // marques posées (hors numéros de variante)
  lastMove: Vertex | null;
  toPlay: Color;
  captures: { B: number; W: number };
  curve: (number | null)[];      // avance de l'utilisateur (ou de Noir) par coup
  analysisProgress: number;      // 0..1
  moments: { n: number; label: string; loss: number }[];
  show: { ai: boolean; territory: boolean };
  ai: AiView | null;             // null : affichage coupé
  essai: boolean;
  selected: Vertex | null;
}

/** Avis de KataGo sur la position affichée ; les pertes sont en points, positives, pour le joueur concerné. */
export interface AiView {
  ready: boolean;                // false : analyse en cours
  cands: { v: Vertex; loss: number; best: boolean; pv: string[] }[];
  played: { v: Vertex; loss: number | null } | null; // coup joué ensuite
  last: { v: Vertex; loss: number } | null;          // dernier coup posé
  ownership: number[] | null;    // par intersection, de -1 (Blanc) à 1 (Noir)
}

/** Une variante de l'arbre, dans l'ordre d'affichage. */
export interface RevView {
  id: string; parent: string | null; depth: number;
  n: number;                      // coup de la partie d'où elle part
  at: number;                     // ses coups propres portent les numéros at+1, at+2…
  moves: { color: Color; p: string }[];
  start: boolean;                 // son point de départ est une position à part (annotée)
  owner: Owner; title?: string;
}

export interface GameItem {
  id: string; black: string; white: string; result: string; ended: string;
  userColor: Color | null; userWon: boolean | null;
}

export type ServerMsg =
  | { type: 'view'; view: ViewState | null }
  | { type: 'games'; games: GameItem[] }
  | { type: 'chat-start'; role: 'assistant'; who: CoachEngine }
  | { type: 'chat-delta'; text: string }
  | { type: 'chat-tool'; name: string; summary: string; who?: CoachEngine }
  | { type: 'chat-end'; error?: string; cost?: number; ref?: string; who: CoachEngine }
  | { type: 'chat-user'; text: string; ref?: string; to: CoachEngine[] }
  | { type: 'chat-history'; items: ChatItem[] }
  | { type: 'status'; text: string; level?: 'info' | 'warn' | 'error' }
  | { type: 'busy'; busy: boolean; who?: CoachEngine }
  | { type: 'addressee'; who: CoachEngine };   // destinataire d'un message sans @

export type CoachEngine = 'claude' | 'vibe';

/**
 * ref : position affichée au moment du message (« 95 » ou « V2.3 »).
 * who : coach auteur d'une réponse ou d'un outil ; to : destinataires d'un message de l'utilisateur.
 * Absents (historique d'avant les deux coaches) : Claude.
 */
export type ChatItem = { role: 'user' | 'assistant' | 'tool'; text: string; ref?: string; who?: CoachEngine; to?: CoachEngine[] };

export type NavDir = 'start' | 'end';

export type ClientMsg =
  | { type: 'hello' }
  | { type: 'list-games' }
  | { type: 'open-game'; id: string }
  | { type: 'goto'; n: number }
  | { type: 'show'; ref: string }
  | { type: 'nav'; dir: NavDir }
  | { type: 'rename-rev'; id: string; title: string }
  | { type: 'delete-rev'; id: string }
  | { type: 'click'; v: Vertex }
  | { type: 'essai'; on: boolean }
  | { type: 'overlay'; ai?: boolean; territory?: boolean }
  | { type: 'undo' }
  | { type: 'back-to-game' }
  | { type: 'clear-marks' }
  | { type: 'chat'; text: string }
  | { type: 'stop' }
  | { type: 'new-chat' };
