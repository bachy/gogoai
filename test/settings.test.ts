import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import en from '../shared/locales/en.js';
import { getLang, isLang, LOCALES, resultText, setLang, shortDate, t } from '../shared/i18n.js';
import { FIELDS } from '../shared/settings.js';
import { loadConfig } from '../server/config.js';
import { fill } from '../server/prompt.js';
import { needsRestart, saveSettings, settingValues } from '../server/settings.js';

afterEach(() => setLang('en'));

describe('traductions', () => {
  const params = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();
  it.each(Object.keys(LOCALES))('%s : mêmes clés, mêmes paramètres et pluriels que l\'anglais', (l) => {
    const s = LOCALES[l as keyof typeof LOCALES].strings;
    expect(Object.keys(s).sort()).toEqual(Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) {
      const x = s[k as keyof typeof en];
      expect(x.trim(), k).not.toBe('');
      if (k !== 'date.short') expect(params(x), k).toEqual(params(v));
      expect(x.includes(' || '), k).toBe(v.includes(' || '));
    }
  });
  it('chaque réglage a un nom et une aide', () => {
    for (const f of FIELDS) { expect(en).toHaveProperty([`set.${f.key}`]); expect(en).toHaveProperty([`set.${f.key}.help`]); }
  });
  it('paramètres, pluriel, dates et résultats selon la langue', () => {
    expect([1, 2].map((n) => t('msg.newGames', { n }))).toEqual(['1 new game', '2 new games']);
    expect([shortDate('2026-12-20T10:00:00Z'), resultText('W+R'), resultText('B+3.5'), resultText('B+abandon')]).toEqual(['2026-12-20', 'W+resignation', 'B+3.5', 'B+resignation']);
    setLang('fr');
    expect([1, 2].map((n) => t('msg.newGames', { n }))).toEqual(['1 nouvelle partie', '2 nouvelles parties']);
    expect([shortDate('2026-12-20T10:00:00Z'), resultText('W+T')]).toEqual(['20/12/26', 'W+temps']);
    expect([isLang('fr'), isLang('xx'), isLang('toString'), getLang()]).toEqual([true, false, false, 'fr']);
  });
});

describe('réglages', () => {
  let file: string;
  const old = process.env.GOGOAI_CONFIG;
  beforeEach(() => { file = join(mkdtempSync(join(tmpdir(), 'gogoai-set-')), 'c.json'); process.env.GOGOAI_CONFIG = file; });
  afterEach(() => { if (old === undefined) delete process.env.GOGOAI_CONFIG; else process.env.GOGOAI_CONFIG = old; });
  const player = async (n: string) => (n.toLowerCase() === 'someone' ? { id: 42, username: 'Someone' } : null);

  it('enregistre seulement ce qui change, sans perdre le reste du fichier', async () => {
    writeFileSync(file, JSON.stringify({ port: 9000, vibe: { maxTurns: 5 } }));
    const r = await saveSettings({ ...settingValues(), ogsUser: 'someone', 'vibe.model': 'x' }, player);
    expect(r).toEqual({ changed: ['ogsUser', 'vibe.model'] });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ port: 9000, vibe: { maxTurns: 5, model: 'x' }, ogsUser: 'Someone', ogsId: 42 });
    expect(loadConfig()).toMatchObject({ port: 9000, ogsId: 42 });
    expect([needsRestart(['ogsUser']), needsRestart(['language', 'vibe.model'])]).toEqual([true, false]);
  });
  it('une erreur : rien n\'est écrit', async () => {
    const r = await saveSettings({ 'player.level': '5 kyu', ogsUser: 'nobody', 'katago.bin': '/no/such/katago', 'katago.model': 'nope.bin.gz', 'katago.fullVisits': 1.5, language: 'xx' }, player);
    expect(Object.keys(r.errors!).sort()).toEqual(['katago.bin', 'katago.fullVisits', 'katago.model', 'language', 'ogsUser']);
    expect(existsSync(file)).toBe(false);
  });
  it('cases à cocher : vrai ou faux, sans redémarrage', async () => {
    expect((await saveSettings({ 'library.analyseOld': 'no' }, player)).errors).toHaveProperty(['library.analyseOld']);
    expect(await saveSettings({ 'library.analyseOld': false, 'library.analyseNew': true }, player)).toEqual({ changed: ['library.analyseOld'] });
    expect(loadConfig().library).toMatchObject({ analyseOld: false, analyseNew: true });
    expect(needsRestart(['library.analyseOld', 'library.analyseNew'])).toBe(false);
  });
  it('OGS injoignable : le dire, sans rien changer', async () => {
    const r = await saveSettings({ ogsUser: 'someone' }, async () => { throw new Error('offline'); });
    expect(r.errors!.ogsUser).toContain('offline');
  });
});

describe('consignes du coach', () => {
  const files = ['coach.md', 'coach-vibe.md'].map((f) => readFileSync(`prompts/${f}`, 'utf8'));
  it('remplies d\'après les réglages, sans balise oubliée', () => {
    for (const f of files) {
      const p = fill(f, { ogsUser: 'someone', language: 'fr', player: { level: '12 kyu', focus: 'false eyes\n\nreal sente' } });
      expect(p).not.toContain('{{');
      if (f === files[0]) { expect(p).toContain('around 12 kyu. You speak French'); expect(p).toContain('1. false eyes\n2. real sente'); expect(p).toContain('CoenLoss coup 37'); }
    }
    expect(fill(files[0], { ogsUser: '', language: 'en', player: { level: '', focus: '' } })).not.toContain('Priority topics');
  });
});
