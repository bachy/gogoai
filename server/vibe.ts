// Pont Mistral Vibe : un processus `vibe -p` par message (mode headless), conversation reprise par --resume.
// VIBE_HOME dédié : seul le serveur MCP du goban, ni la config ni les outils de l'utilisateur.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { shortArgs, spawnError, type CoachBridge } from './bridge.js';
import { t } from '../shared/i18n.js';

export interface VibeOptions {
  bin: string;
  model: string;
  home: string;            // VIBE_HOME (voir writeVibeHome)
  cwd: string;             // dossier vide dédié
  prompt: () => string;    // prompt système, relu à chaque message
  resume?: string;
  maxTurns: number;
  timeLimit: number;       // secondes par message
}

/** Écrit la config du VIBE_HOME dédié ; le jeton change à chaque démarrage du serveur. */
export function writeVibeHome(home: string, mcpUrl: string, token: string, model: string) {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.toml'), [
    `active_model = ${JSON.stringify(model)}`,
    'enable_telemetry = false',
    '',
    '[[mcp_servers]]',
    'name = "goban"',
    'transport = "streamable-http"',
    `url = ${JSON.stringify(mcpUrl)}`,
    'prompt = "gogoai go board: position, navigation, KataGo analysis, marks, variations, group status"',
    'tool_timeout_sec = 180',
    `headers = { Authorization = ${JSON.stringify(`Bearer ${token}`)} }`,
    '',
  ].join('\n'));
  // l'authentification (OIDC, trousseau système) se choisit dans auth_mechanism.json
  const auth = join(process.env.HOME ?? '', '.vibe', 'auth_mechanism.json');
  if (existsSync(auth)) writeFileSync(join(home, 'auth_mechanism.json'), readFileSync(auth));
}

export class VibeBridge extends EventEmitter implements CoachBridge {
  readonly engine = 'vibe' as const;
  private proc: ChildProcessWithoutNullStreams | null = null;
  sessionId: string | undefined;
  busy = false;
  private saved: boolean;            // la session existe chez Vibe : --resume, sinon --session-id
  private stderr: string[] = [];
  private stopping = false;
  private lastWasText = false;       // deux messages de suite sans outil : séparés par un paragraphe

  constructor(private o: VibeOptions) {
    super();
    this.sessionId = o.resume;
    this.saved = !!o.resume;
  }

  send(text: string) {
    if (this.busy) throw new Error(t('msg.coachBusy'));
    this.busy = true;
    this.stopping = false;
    this.lastWasText = false;
    this.stderr = [];
    this.sessionId ??= randomUUID();

    const promptFile = join(this.o.home, 'prompt.md');
    writeFileSync(promptFile, this.o.prompt());
    const out = mkdtempSync(join(tmpdir(), 'gogoai-vibe-'));
    const args = [
      '-p', '--output', 'streaming',
      '--enabled-tools', 'goban_*',
      '--auto-approve',
      '--system-prompt-file', promptFile,
      '--max-turns', String(this.o.maxTurns),
      '--time-limit', String(this.o.timeLimit),
      '--output-dir', out,
      ...(this.saved ? ['--resume', this.sessionId] : ['--session-id', this.sessionId, '--model', this.o.model]),
    ];
    const p = spawn(this.o.bin, args, { cwd: this.o.cwd, stdio: 'pipe', env: { ...process.env, VIBE_HOME: this.o.home } });
    this.proc = p;
    createInterface({ input: p.stdout }).on('line', (l) => this.onLine(l));
    createInterface({ input: p.stderr }).on('line', (l) => { this.stderr.push(l); if (this.stderr.length > 20) this.stderr.shift(); });
    let failed: string | undefined;
    p.stdin.on('error', () => {});
    p.on('error', (e) => { failed = spawnError(this.o.bin, e); });
    p.on('close', (code) => {
      this.proc = null;
      const exp = readExport(out);
      rmSync(out, { recursive: true, force: true });
      if (!this.busy) { this.emit('exit'); return; }   // close() pendant la réponse
      this.busy = false;
      let error: string | undefined;
      if (failed) error = failed;
      else if (this.stopping) error = t('msg.interrupted');
      else if (exp?.error) error = `vibe: ${typeof exp.error === 'string' ? exp.error : JSON.stringify(exp.error)}`;
      else if (code !== 0) error = t('msg.stopped', { bin: 'vibe', code: `${code}${exp?.stop_reason ? `, ${exp.stop_reason}` : ''}`, detail: this.stderr.filter((l) => !/keyring/.test(l)).slice(-3).join(' ') });
      this.emit('end', { error, cost: exp?.cost_usd || undefined });
      this.emit('exit');
    });
    p.stdin.end(text);
  }

  stop() {
    if (!this.proc) return;
    this.stopping = true;
    this.proc.kill('SIGTERM');   // Vibe s'arrête proprement et garde la session
  }

  close() {
    this.busy = false;
    this.proc?.kill('SIGTERM');
    this.proc = null;
  }

  private onLine(line: string) {
    if (!line.startsWith('{')) return;
    let e: any;
    try { e = JSON.parse(line); } catch { return; }
    if (e.sessionId && !this.saved) {
      this.saved = true;
      this.sessionId = e.sessionId;
      this.emit('session', e.sessionId);
    }
    if (e.type === 'message' && e.role === 'assistant') {
      const t = (e.content ?? []).map((c: any) => c.text ?? '').join('');
      if (!t) return;
      this.emit('delta', (this.lastWasText ? '\n\n' : '') + t);
      this.lastWasText = true;
    } else if (e.type === 'effect' && e.detail?.kind === 'tool') {
      const name = String(e.detail.toolName ?? '');
      if (!name.startsWith('mcp_goban.')) return;   // recherche d'outils interne à Vibe
      this.lastWasText = false;
      this.emit('tool', name.slice('mcp_goban.'.length), shortArgs(e.detail.input));
      const s = e.state ?? {};
      this.emit('tool-result', s.outputText || (s.output != null ? JSON.stringify(s.output) : ''));
    }
  }
}

function readExport(dir: string): any {
  try { return JSON.parse(readFileSync(join(dir, 'export.json'), 'utf8')); } catch { return undefined; }
}
