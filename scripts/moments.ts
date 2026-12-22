// Affiche stats et moments clés d'une partie de test déjà analysée (usage : tsx scripts/moments.ts 93442676)
import { readFileSync } from 'node:fs';
import { parseSgf } from '../server/game.js';
import { AnalysisStore } from '../server/analysis.js';
import { loadConfig, ROOT } from '../server/config.js';
import { fmtMoment, ignoredStreaks, keyMoments, moveStats, summarizePlayer } from '../server/stats.js';
const cfg = loadConfig();
const store = new AnalysisStore(ROOT + '/data/analysis', null as any, cfg.katago.model);
for (const id of process.argv.slice(2)) {
  const g = parseSgf(readFileSync(`${ROOT}/test/fixtures/${id}.sgf`, 'utf8'), id, cfg.ogsUser);
  const a = store.peek(g, cfg.katago.fullVisits)!;
  console.log(`== ${id} · ${cfg.ogsUser} ${g.userColor} · analyse ${Math.round(store.progress(a) * 100)}%`);
  const st = moveStats(g, a).filter((s) => s.color === g.userColor);
  console.log('pires coups :', st.slice().sort((x, y) => y.loss - x.loss).slice(0, 12).map((s) => `${s.n} ${s.move} -${s.loss.toFixed(1)} (${s.best})`).join(' · '));
  console.log('streaks :'); for (const s of ignoredStreaks(g, a, g.userColor!)) console.log('  ', JSON.stringify(s));
  console.log('moments :'); for (const m of keyMoments(g, a, g.userColor!)) console.log('  ', fmtMoment(m));
  if (process.env.V) for (const s of st) console.log(s.n, s.move, s.loss, 'best', s.best, 'good', s.good.join(','), s.follow ? 'SUIVI' : '', s.missedPunish ? 'PUNITION' : '');
  console.log(JSON.stringify(summarizePlayer([{ game: g, analysis: a }])));
}
