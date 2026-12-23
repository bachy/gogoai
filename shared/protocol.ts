// Messages échangés entre le serveur et le navigateur (WebSocket).
import type { Color, Vertex, Sign } from './coords.js';
import type { FieldErrors, SettingsState, SettingValues } from './settings.js';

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
  idea?: boolean;                 // idée du coach, à distinguer des coups de KataGo
}

export interface GameItem {
  id: string; black: string; white: string; result: string; ended: string;
  userColor: Color | null; userWon: boolean | null;
  label: string;                 // étiquette dans le chat : l'adversaire, plus la date s'il revient
  size: number;
  /** Analyse de fond : faite, en cours, à faire, hors champ (taille, trop courte, illisible), pas demandée (réglages). */
  analysis: 'done' | 'running' | 'queued' | 'skipped' | 'off';
  progress: number;              // 0..1
}

/** Bibliothèque des parties de l'utilisateur et analyse de fond. */
export interface LibraryState {
  games: GameItem[];
  done: number; total: number;   // parties analysées / à analyser (19×19, assez longues, voulues par les réglages)
  size: number;                  // taille de goban analysée
  running: string | null;        // id de la partie en cours d'analyse
  paused: boolean;
  auto: boolean;                 // analyse automatique des nouvelles ou des anciennes parties demandée
  syncing: boolean;              // relevé OGS en cours
  lastSync: string | null;       // date ISO du dernier relevé réussi
}

/** Conversation affichée : celle d'une partie, ou la conversation générale. */
export interface ChatInfo { key: string; general: boolean; label: string }

export type ServerMsg =
  | { type: 'view'; view: ViewState | null }
  | { type: 'library'; library: LibraryState }
  | { type: 'chat-info'; chat: ChatInfo }
  | { type: 'chat-start'; role: 'assistant'; who: CoachEngine }
  | { type: 'chat-delta'; text: string }
  | { type: 'chat-tool'; name: string; summary: string; who?: CoachEngine }
  | { type: 'chat-end'; error?: string; cost?: number; ref?: string; game?: string; links?: Record<string, string>; who: CoachEngine }
  | { type: 'chat-user'; text: string; ref?: string; game?: string; to: CoachEngine[] }
  | { type: 'chat-history'; items: ChatItem[] }
  | { type: 'status'; text: string; level?: 'info' | 'warn' | 'error' }
  | { type: 'settings'; settings: SettingsState }
  | { type: 'settings-saved'; errors?: FieldErrors; restarting?: boolean }
  | { type: 'busy'; busy: boolean; who?: CoachEngine }
  | { type: 'addressee'; who: CoachEngine };   // destinataire d'un message sans @

export type CoachEngine = 'claude' | 'vibe';

/**
 * ref : position affichée au moment du message (« 95 » ou « V2.3 »), dans la partie `game`.
 * Les références sans étiquette du texte visent aussi `game` (absent : la partie affichée).
 * links : étiquettes de parties citées dans le texte → id, figées à la fin du message.
 * who : coach auteur d'une réponse ou d'un outil ; to : destinataires d'un message de l'utilisateur.
 * Absents (historique d'avant les deux coaches) : Claude.
 */
export type ChatItem = {
  role: 'user' | 'assistant' | 'tool'; text: string; ref?: string; game?: string; links?: Record<string, string>;
  who?: CoachEngine; to?: CoachEngine[];
};

export type NavDir = 'start' | 'end';

export type ClientMsg =
  | { type: 'hello' }
  | { type: 'list-games' }
  | { type: 'open-game'; id: string }
  | { type: 'goto'; n: number }
  | { type: 'show'; ref: string }            // « 37 », « V2.3 », ou « <id>:<ref> » pour une autre partie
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
  | { type: 'new-chat' }
  | { type: 'general-chat' }                  // ouvre la conversation générale
  | { type: 'game-chat' }                     // revient à la conversation de la partie affichée
  | { type: 'library-pause'; paused: boolean }
  | { type: 'save-settings'; values: Partial<SettingValues> }
  | { type: 'library-sync' };                 // relève tout de suite les nouvelles parties OGS
