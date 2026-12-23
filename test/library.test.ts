import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../server/library.js';
import { PlayerMemory } from '../server/memory.js';
import type { GameListItem } from '../server/ogs.js';
import type { AnalysisStore, GameAnalysis } from '../server/analysis.js';
import type { Game } from '../server/game.js';

const SGF = readFileSync('test/fixtures/93439583.sgf', 'utf8');   // bhbh, 19×19, assez longue

const item = (id: string, opp: string, ended: string, extra: Partial<GameListItem> = {}): GameListItem => ({
  id, black: 'bhbh', white: opp, result: 'B+R', moves: null, ended, size: 19, ranked: true, userColor: 'B', userWon: true, ...extra,
});

/** OGS simulé : liste triée de la plus récente à la plus ancienne, SGF identique pour toutes. */
function fakeOgs(games: GameListItem[]) {
  return {
    games,
    calls: 0,
    async listSince(known: Set<string>) { this.calls++; return this.games.filter((g) => !known.has(g.id)); },
    async sgf(_id: string) { return SGF; },
  };
}

/** Stock d'analyses simulé : chaque analyse se termine quand on le décide. */
function fakeStore() {
  const done = new Set<string>();
  const started: string[] = [];
  const pending = new Map<string, { resolve: (a: GameAnalysis) => void; yieldIf?: () => boolean }>();
  const full = (g: Game): GameAnalysis => ({ key: g.id, visits: 1, turns: [{ lead: 0, winrate: .5, visits: 1, cands: [] }] });
  const store = {
    peek: (g: Game) => (done.has(g.id) ? full(g) : null),
    progress: (a: GameAnalysis | null) => (a && a.turns.every(Boolean) && a.turns.length ? 1 : 0),
    ensure: (g: Game, _v: number, _p?: unknown, yieldIf?: () => boolean) => new Promise<GameAnalysis>((resolve) => {
      started.push(g.id);
      pending.set(g.id, { resolve, yieldIf });
    }),
  };
  /** Termine (ou fait céder, si yieldIf le demande) l'analyse en cours de `id`. */
  const step = async (id: string) => {
    const p = pending.get(id)!;
    pending.delete(id);
    if (p.yieldIf?.()) p.resolve({ key: id, visits: 1, turns: [null] });
    else { done.add(id); p.resolve({ key: id, visits: 1, turns: [{ lead: 0, winrate: .5, visits: 1, cands: [] }] }); }
    await new Promise((r) => setTimeout(r, 0));
  };
  return { store: store as unknown as AnalysisStore, started, pending, step, done };
}

const opts = { user: 'bhbh', visits: 100, model: 'm', minMoves: 30, size: 19, pollMinutes: 0, auto: { new: true, old: true }, isOpen: () => false };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('bibliothèque', () => {
  it('étiquettes : adversaire, date s\'il revient, numéro le même jour', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gogoai-lib-'));
    const ogs = fakeOgs([
      item('5', 'cirovac', '2026-12-20T18:00:00Z'), item('4', 'cirovac', '2026-12-20T10:00:00Z'),
      item('3', 'CoenLoss', '2026-12-19T10:00:00Z'), item('2', 'cirovac', '2026-12-01T10:00:00Z'),
    ]);
    const lib = new Library(join(dir, 'lib.json'), ogs, fakeStore().store, { ...opts });
    lib.setPaused(true);
    await lib.sync();
    expect(lib.label('3')).toBe('CoenLoss');
    expect(lib.label('4')).toBe('cirovac 2026-12-20 (1)');
    expect(lib.label('5')).toBe('cirovac 2026-12-20 (2)');
    expect(lib.label('2')).toBe('cirovac 2026-12-01');
    expect(lib.resolve('coenloss')).toBe('3');
    expect(lib.resolve('cirovac 2026-12-01')).toBe('2');
    expect(lib.resolve('93526206')).toBe('93526206');
    expect(() => lib.resolve('cirovac')).toThrow(/several games/);
    expect(() => lib.resolve('inconnu')).toThrow(/unknown/);
  });

  it('analyse de la plus récente à la plus ancienne ; une nouvelle partie passe devant', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gogoai-lib-'));
    const ogs = fakeOgs([
      item('3', 'a', '2026-12-03T00:00:00Z'), item('2', 'b', '2026-12-02T00:00:00Z'),
      item('9', 'c', '2026-12-02T12:00:00Z', { size: 9 }), item('1', 'd', '2026-12-01T00:00:00Z'),
    ]);
    const fs = fakeStore();
    const lib = new Library(join(dir, 'lib.json'), ogs, fs.store, { ...opts });
    await lib.sync();
    await tick(); await tick();
    expect(fs.started).toEqual(['3']);
    expect(lib.state().running).toBe('3');
    await fs.step('3');
    await tick();
    expect(fs.started).toEqual(['3', '2']);
    // une partie arrive pendant l'analyse de 2 : 2 cède la place
    ogs.games = [item('4', 'e', '2026-12-04T00:00:00Z'), ...ogs.games];
    const news: string[][] = [];
    lib.on('news', (ids) => news.push(ids));
    expect(await lib.sync()).toBe(1);
    expect(news).toEqual([['4']]);
    await fs.step('2');            // 2 cède (yieldIf), partielle
    await tick();
    expect(fs.started).toEqual(['3', '2', '4']);
    await fs.step('4');
    await tick();
    expect(fs.started.at(-1)).toBe('2');   // 2 reprend
    await fs.step('2');
    await tick();
    expect(fs.started.at(-1)).toBe('1');
    await fs.step('1');
    await tick();
    const st = lib.state();
    expect(st).toMatchObject({ done: 4, total: 4, running: null });
    expect(st.games.find((g) => g.id === '9')!.analysis).toBe('skipped');   // 9×9
  });

  it('pause : l\'analyse en cours s\'arrête, reprend à la levée ; état gardé sur disque', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gogoai-lib-'));
    const ogs = fakeOgs([item('2', 'b', '2026-12-02T00:00:00Z'), item('1', 'a', '2026-12-01T00:00:00Z')]);
    const fs = fakeStore();
    const lib = new Library(join(dir, 'lib.json'), ogs, fs.store, { ...opts });
    await lib.sync();
    await tick(); await tick();
    lib.setPaused(true);
    await fs.step('2');
    await tick();
    expect(fs.pending.size).toBe(0);
    expect(lib.state()).toMatchObject({ done: 0, paused: true, running: null });
    const again = new Library(join(dir, 'lib.json'), ogs, fs.store, { ...opts });
    expect(again.state()).toMatchObject({ total: 2, paused: true });
    lib.setPaused(false);
    await tick(); await tick();
    expect(fs.started).toEqual(['2', '2']);
  });

  it('réglages : nouvelles et anciennes parties, chacune à part, à chaud', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gogoai-lib-'));
    const file = join(dir, 'lib.json');
    const ogs = fakeOgs([item('2', 'b', '2026-12-02T00:00:00Z'), item('1', 'a', '2026-12-01T00:00:00Z')]);
    const fs = fakeStore();
    const lib = new Library(file, ogs, fs.store, { ...opts, auto: { new: true, old: false } });
    await lib.sync();
    await tick(); await tick();
    expect(fs.started).toEqual([]);          // que des anciennes
    expect(lib.state()).toMatchObject({ done: 0, total: 0, auto: true });
    expect(lib.state().games.map((g) => g.analysis)).toEqual(['off', 'off']);
    ogs.games = [item('3', 'c', '2026-12-03T00:00:00Z'), ...ogs.games];
    await lib.sync();
    await tick(); await tick();
    expect(fs.started).toEqual(['3']);
    lib.setAuto({ new: false, old: true });  // 3 cède, les anciennes démarrent
    await fs.step('3');
    await tick();
    expect(fs.started).toEqual(['3', '2']);
    lib.setAuto({ new: false, old: false });
    await fs.step('2');
    await tick();
    expect(fs.pending.size).toBe(0);
    expect(lib.state()).toMatchObject({ running: null, auto: false });
    // après redémarrage, 3 est toujours une nouvelle partie
    const again = new Library(file, ogs, fs.store, { ...opts, auto: { new: true, old: false } });
    expect(again.state().games.map((g) => g.analysis)).toEqual(['queued', 'off', 'off']);
  });

  it('relevé incrémental : une fois complet, ne redemande que les nouvelles', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gogoai-lib-'));
    let seen: Set<string> | null = null;
    const ogs = { async listSince(known: Set<string>) { seen = known; return [item('1', 'a', '2026-12-01T00:00:00Z')]; }, async sgf() { return SGF; } };
    const lib = new Library(join(dir, 'lib.json'), ogs, fakeStore().store, { ...opts });
    lib.setPaused(true);
    await lib.sync();
    expect(seen!.size).toBe(0);
    await lib.sync();
    expect([...seen!]).toEqual(['1']);
    expect(lib.list().length).toBe(1);
  });
});

describe('mémoire du joueur', () => {
  it('note par section, forPrompt, oublier', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gogoai-mem-'));
    const m = new PlayerMemory(join(dir, 'm.md'));
    expect(m.forPrompt()).toBe('');
    const d = new Date('2026-12-22T10:00:00Z');
    m.note('weakness', 'Ajoute des coups à des groupes déjà réglés (CoenLoss coup 37)', d);
    m.note('progress', 'Moins de suivis', d);
    m.note('weakness', 'Ignore le grand point après le joseki', d);
    const t = m.read();
    expect(t).toMatch(/## Weaknesses\n- Ajoute.*\(2026-12-22\)\n- Ignore.*\n\n## Progress\n- Moins de suivis/);
    expect(m.forPrompt()).toContain('CoenLoss coup 37');
    expect(m.forget('grand point')).toHaveLength(1);
    expect(m.read()).not.toContain('grand point');
    expect(() => m.forget('ab')).toThrow();
  });
});
