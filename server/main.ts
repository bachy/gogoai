// Lance le serveur (app.ts) et le relance quand il le demande : un réglage changé dans l'interface.
// Le pid de ce processus ne change pas ; l'arrêter arrête le serveur.
import { fork, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { RESTART_CODE } from './restart.js';

let child: ChildProcess;
function start() {
  child = fork(join(import.meta.dirname, 'app.ts'), { stdio: 'inherit' });
  child.on('exit', (code) => { if (code === RESTART_CODE) start(); else process.exit(code ?? 0); });
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, () => child.kill('SIGTERM'));
start();
