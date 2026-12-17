// Analyse complète des parties de test (cache dans data/analysis).
import { readFileSync } from 'node:fs';
import { parseSgf } from '../server/game.js';
import { KataGo } from '../server/katago.js';
import { AnalysisStore } from '../server/analysis.js';
import { loadConfig, ROOT } from '../server/config.js';

const cfg = loadConfig();
const k = new KataGo(cfg.katago.bin, cfg.katago.model, cfg.katago.config, ROOT);
const store = new AnalysisStore(ROOT + '/data/analysis', k, cfg.katago.model);
const visits = +(process.argv[2] ?? cfg.katago.fullVisits);
for (const id of ['93442676', '93439583']) {
  const g = parseSgf(readFileSync(`${ROOT}/test/fixtures/${id}.sgf`, 'utf8'), id, cfg.ogsUser);
  const t0 = Date.now();
  await store.ensure(g, visits);
  console.log(id, g.moves.length, 'coups', ((Date.now() - t0) / 1000).toFixed(0), 's');
}
k.stop();
