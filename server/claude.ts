// Pont Claude Code : un processus `claude -p` en stream-json, gardé ouvert, isolé de la config utilisateur.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';
import { shortArgs, spawnError, type CoachBridge } from './bridge.js';
import { getLang, t } from '../shared/i18n.js';

export interface ClaudeOptions {
  bin: string;
  model: string;
  cwd: string;            // dossier vide dédié
  mcpConfigFile: string;
  systemPromptFile: string;
  resume?: string;        // session_id à reprendre
}

/**
 * Événements : 'session' (id), 'delta' (texte), 'tool' (nom, résumé), 'tool-result' (texte),
 * 'end' ({ error?, cost? }), 'status' (texte, niveau), 'exit'.
 */
export class ClaudeBridge extends EventEmitter implements CoachBridge {
  readonly engine = 'claude' as const;
  private proc: ChildProcessWithoutNullStreams | null = null;
  sessionId: string | undefined;
  busy = false;
  private stderr: string[] = [];
  private stopping = false;

  constructor(private o: ClaudeOptions) {
    super();
    this.sessionId = o.resume;
  }

  private args(): string[] {
    const a = [
      '-p',
      '--input-format', 'stream-json', '--output-format', 'stream-json',
      '--verbose', '--include-partial-messages',
      '--model', this.o.model,
      '--setting-sources', '',          // ni CLAUDE.md, ni hooks, ni plugins de l'utilisateur
      '--tools', '',                    // aucun outil intégré (Bash, Read…)
      '--strict-mcp-config', '--mcp-config', this.o.mcpConfigFile,
      '--allowedTools', 'mcp__goban__*',
      '--permission-mode', 'dontAsk',
      '--append-system-prompt-file', this.o.systemPromptFile,
      '--system-prompt-snapshot', 'off',  // consignes modifiées = appliqué aussi aux conversations reprises
    ];
    if (this.sessionId) a.push('--resume', this.sessionId);
    return a;
  }

  private ensure() {
    if (this.proc) return;
    const p = spawn(this.o.bin, this.args(), { cwd: this.o.cwd, stdio: 'pipe', env: cleanEnv() });
    this.proc = p;
    this.stderr = [];
    createInterface({ input: p.stdout }).on('line', (l) => this.onLine(l));
    createInterface({ input: p.stderr }).on('line', (l) => { this.stderr.push(l); if (this.stderr.length > 20) this.stderr.shift(); });
    p.stdin.on('error', () => {});   // programme absent ou tué : 'error' ou 'exit' le dit
    p.on('error', (e) => {
      if (this.proc !== p) return;
      this.proc = null;
      if (this.busy) { this.busy = false; this.emit('end', { error: spawnError(this.o.bin, e) }); }
    });
    p.on('exit', (code, sig) => {
      this.proc = null;
      if (this.busy) {
        this.busy = false;
        const why = this.stopping || sig === 'SIGTERM' ? t('msg.interrupted') : t('msg.stopped', { bin: 'claude', code: code ?? '?', detail: this.stderr.slice(-3).join(' ') });
        this.emit('end', { error: why });
      }
      this.stopping = false;
      this.emit('exit');
    });
  }

  send(text: string) {
    if (this.busy) throw new Error(t('msg.coachBusy'));
    this.ensure();
    this.busy = true;
    const msg = { type: 'user', message: { role: 'user', content: text } };
    this.proc!.stdin.write(JSON.stringify(msg) + '\n');
  }

  /** Interrompt la réponse en cours : le processus est tué, la conversation reprendra avec --resume. */
  stop() {
    if (!this.proc) return;
    this.stopping = true;
    this.proc.kill('SIGTERM');
  }

  close() {
    this.busy = false;
    this.proc?.stdin.end();
    this.proc?.kill('SIGTERM');
    this.proc = null;
  }

  private onLine(line: string) {
    let d: any;
    try { d = JSON.parse(line); } catch { return; }
    switch (d.type) {
      case 'system':
        if (d.subtype === 'init' && d.session_id) {
          this.sessionId = d.session_id;
          this.emit('session', d.session_id);
        } else if (d.subtype === 'api_retry') {
          const err = JSON.stringify(d.error ?? d.error_status ?? '');
          const delay = d.retry_delay_ms ?? d.retryDelayMs;
          const at = delay ? new Date(Date.now() + delay).toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' }) : '';
          const limit = /usage_limit|rate_limit|429/.test(err);
          this.emit('status', limit ? usage(at) : t('msg.apiRetry'), 'warn');
        }
        break;
      case 'stream_event': {
        const e = d.event;
        if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') this.emit('delta', e.delta.text);
        break;
      }
      case 'assistant':
        for (const b of d.message?.content ?? []) {
          if (b.type === 'tool_use') this.emit('tool', String(b.name).replace(/^mcp__goban__/, ''), shortArgs(b.input));
        }
        break;
      case 'user':
        for (const b of d.message?.content ?? []) {
          if (b.type === 'tool_result') {
            const t = Array.isArray(b.content) ? b.content.map((c: any) => c.text ?? '').join('\n') : String(b.content ?? '');
            this.emit('tool-result', t);
          }
        }
        break;
      case 'rate_limit_event': {
        const info = d.rate_limit_info ?? d;
        if (info?.status && info.status !== 'allowed') {
          const at = info.resetsAt ? new Date(info.resetsAt * 1000).toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' }) : '';
          this.emit('status', usage(at), 'warn');
        }
        break;
      }
      case 'result':
        this.busy = false;
        if (d.session_id) this.sessionId = d.session_id;
        this.emit('end', { error: d.is_error ? (d.result || d.subtype || 'error') : undefined, cost: d.total_cost_usd });
        break;
    }
  }
}

const usage = (at: string) => (at ? t('msg.usageLimitUntil', { at }) : t('msg.usageLimit'));

/** Environnement sans les variables d'une éventuelle session Claude Code parente (lancement depuis un terminal Claude). */
function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_PID|CLAUDE_EFFORT)/.test(k)) env[k] = v;
  env.MCP_TOOL_TIMEOUT ??= '180000'; // demonstrate_status peut prendre une minute
  return env;
}
