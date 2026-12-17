import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseSgf } from '../server/game.js';
import { ignoredStreaks, keyMoments, moveStats } from '../server/stats.js';

// Analyse KataGo figée (b18, 100 visites/tour) de la partie 93442676, bhbh Blanc.
const g = parseSgf(readFileSync('test/fixtures/93442676.sgf', 'utf8'), '93442676', 'bhbh');
const a = JSON.parse(readFileSync('test/fixtures/93442676.analysis.json', 'utf8'));

describe('stats 93442676', () => {
  it('une stat par coup', () => {
    expect(moveStats(g, a).length).toBe(262);
  });
  it('retrouve « 84-104 K5 ignoré » et « 118-141 F16 ignoré »', () => {
    const st = ignoredStreaks(g, a, 'W');
    const k5 = st.find((s) => s.points.includes('K5') && s.from <= 86 && s.to >= 100);
    const f16 = st.find((s) => s.points.includes('F16') && s.from <= 120 && s.to >= 140);
    expect(k5, JSON.stringify(st)).toBeTruthy();
    expect(f16, JSON.stringify(st)).toBeTruthy();
    expect(k5!.count).toBeGreaterThanOrEqual(8);
  });
  it('les moments clés incluent ces deux séquences et la faute 118 K2', () => {
    const ms = keyMoments(g, a, 'W');
    expect(ms.some((m) => m.streak?.points.includes('K5'))).toBe(true);
    expect(ms.some((m) => m.streak?.points.includes('F16') && m.n === 118)).toBe(true);
  });
});

describe('stats 93439583', () => {
  const g2 = parseSgf(readFileSync('test/fixtures/93439583.sgf', 'utf8'), '93439583', 'bhbh');
  const a2 = JSON.parse(readFileSync('test/fixtures/93439583.analysis.json', 'utf8'));
  it('retrouve « 143-151 G9/H8 ignoré »', () => {
    const st = ignoredStreaks(g2, a2, 'B');
    const g9 = st.find((s) => s.points.includes('G9') && s.from <= 143 && s.to >= 151);
    expect(g9, JSON.stringify(st)).toBeTruthy();
  });
  it('pas deux moments clés sur le même coup', () => {
    const ns = keyMoments(g2, a2, 'B').map((m) => m.n);
    expect(new Set(ns).size).toBe(ns.length);
  });
});
