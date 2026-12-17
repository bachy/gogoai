// Messages échangés entre le serveur et le navigateur (WebSocket).
import type { Color, Vertex, Sign } from './coords.js';

export type MarkerType = 'label' | 'triangle' | 'square' | 'cross' | 'circle';

export interface ViewState {
  game: { id: string; black: string; white: string; result: string; userColor: Color | null; total: number; komi: number; size: number };
  n: number;
  variation: { from: number; owner: 'coach' | 'user'; moves: string[] } | null;
  signMap: Sign[][];
  markers: { v: Vertex; type: MarkerType; label?: string }[];
  markCount: number;             // marques posées (hors numéros de variante)
  lastMove: Vertex | null;
  toPlay: Color;
  captures: { B: number; W: number };
  curve: (number | null)[];      // avance de l'utilisateur (ou de Noir) par coup
  analysisProgress: number;      // 0..1
  moments: { n: number; label: string; loss: number }[];
  essai: boolean;
  selected: Vertex | null;
}

export interface GameItem {
  id: string; black: string; white: string; result: string; ended: string;
  userColor: Color | null; userWon: boolean | null;
}

export type ServerMsg =
  | { type: 'view'; view: ViewState | null }
  | { type: 'games'; games: GameItem[] }
  | { type: 'chat-start'; role: 'assistant' }
  | { type: 'chat-delta'; text: string }
  | { type: 'chat-tool'; name: string; summary: string }
  | { type: 'chat-end'; error?: string; cost?: number }
  | { type: 'chat-user'; text: string }
  | { type: 'chat-history'; items: ChatItem[] }
  | { type: 'status'; text: string; level?: 'info' | 'warn' | 'error' }
  | { type: 'busy'; busy: boolean };

export type ChatItem = { role: 'user' | 'assistant' | 'tool'; text: string };

export type ClientMsg =
  | { type: 'hello' }
  | { type: 'list-games' }
  | { type: 'open-game'; id: string }
  | { type: 'goto'; n: number }
  | { type: 'click'; v: Vertex }
  | { type: 'essai'; on: boolean }
  | { type: 'undo' }
  | { type: 'back-to-game' }
  | { type: 'clear-marks' }
  | { type: 'chat'; text: string }
  | { type: 'stop' }
  | { type: 'new-chat' };
