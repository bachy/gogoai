// Coordonnées : vertex [x, y] avec x de gauche à droite, y depuis le HAUT (convention Sabaki/SGF).
// Notation GTP/humaine : lettres A…T sans I, ligne 1 en bas.

import { t as tr } from './i18n.js';

export type Vertex = [number, number];
export type Sign = 1 | -1 | 0;
export type Color = 'B' | 'W';

const LETTERS = 'ABCDEFGHJKLMNOPQRSTUVWXYZ';

export function toGtp(v: Vertex | null, size = 19): string {
  if (!v) return 'pass';
  const [x, y] = v;
  return LETTERS[x] + String(size - y);
}

export function fromGtp(s: string, size = 19): Vertex | null {
  const t = s.trim().toUpperCase();
  if (t === 'PASS' || t === '') return null;
  const m = /^([A-HJ-Z])(\d{1,2})$/.exec(t);
  if (!m) throw new Error(tr('err.badPoint', { p: s }));
  const x = LETTERS.indexOf(m[1]);
  const row = parseInt(m[2], 10);
  if (x < 0 || x >= size || row < 1 || row > size) throw new Error(tr('err.offBoard', { p: s }));
  return [x, size - row];
}

export function fromSgf(s: string, size = 19): Vertex | null {
  if (!s || s.length < 2) return null;
  const x = s.charCodeAt(0) - 97;
  const y = s.charCodeAt(1) - 97;
  if (x < 0 || y < 0 || x >= size || y >= size) return null; // "tt" = passe
  return [x, y];
}

export const signOf = (c: Color): Sign => (c === 'B' ? 1 : -1);
export const colorOf = (s: Sign): Color => (s === 1 ? 'B' : 'W');
export const other = (c: Color): Color => (c === 'B' ? 'W' : 'B');
/** Nom donné au coach (ses outils sont en anglais) ; l'interface passe par t(). */
export const colorName = (c: Color) => (c === 'B' ? 'Black' : 'White');

/** Distance de Chebyshev (« à N cases »). */
export function dist(a: Vertex | null, b: Vertex | null): number {
  if (!a || !b) return Infinity;
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
}

export const sameV = (a: Vertex | null, b: Vertex | null) =>
  !!a && !!b && a[0] === b[0] && a[1] === b[1];

export function fmtLead(x: number): string {
  const r = Math.round(x * 10) / 10;
  return (r > 0 ? '+' : '') + r.toFixed(Math.abs(r) >= 10 ? 0 : 1).replace(/\.0$/, '');
}
