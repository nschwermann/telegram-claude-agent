// Spawn the Claude Code CLI (`claude -p`) as the reasoning engine. The Telegram skill is
// loaded per-invocation via --plugin-dir (so it never touches the owner's interactive
// sessions). Secrets for the skill ride in the child ENV, never argv.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import type { AppConfig } from '../config.js';
import { childLogger } from '../logger.js';

const log = childLogger('engine');

export interface RunClaudeOptions {
  prompt: string;
  systemPrompt?: string;
  model?: string;
  /** Chat the skill's sends target this run (default: the primary team group). Must be one
   *  of cfg.allowedChatIds. */
  targetChatId?: number;
  /** Allow the google skill (Calendar/Gmail/Drive read) this run. Reactive turns (group and
   *  DM) and proactive responses opt in; the skill's guardrails limit what reaches the group. */
  enableGoogle?: boolean;
  /** Allow the agents skill (list/peek/tap the owner's herdr agents). ONLY for turns from
   *  the owner's own DM — it can type into panes that run with real permissions. */
  enableAgents?: boolean;
  /** Resume an existing claude -p session (native conversation memory + compaction). When
   *  set, don't also pass systemPrompt — the persona is already in the session. */
  resumeSessionId?: string;
}

export interface EngineResult {
  ok: boolean;
  text?: string;
  costUsd?: number;
  sessionId?: string;
  numTurns?: number;
  raw?: unknown;
  error?: string;
}

interface ClaudeJsonResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  session_id?: string;
  num_turns?: number;
  total_cost_usd?: number;
}

// The skill CLIs are invoked through bin/ launchers that pin the Node better-sqlite3 was built
// for, never `node` on PATH: claude -p's Bash tool runs a login shell, whose profile can put a
// different Node first (on the original host, another tool's bundled Node 22), which can't load
// the Node-24 native module (and trips macOS file-access prompts). Paths derive from cwd
// (= repo root for the listener).
function skillCliPath(): string {
  return resolve(process.cwd(), 'bin/foundry-tg');
}

// dist/plugin is plugin/ with __REPO_DIR__ filled in by `pnpm build` (src/scripts/renderPlugin.ts),
// so each SKILL.md names the same absolute CLI paths the allowlist below approves.
function pluginDir(): string {
  return resolve(process.cwd(), 'dist/plugin');
}

function googleCliPath(): string {
  return resolve(process.cwd(), 'bin/foundry-google');
}

function agentsCliPath(): string {
  return resolve(process.cwd(), 'bin/foundry-agents');
}

export function buildArgs(cfg: AppConfig, opts: RunClaudeOptions): string[] {
  // Tight allowlist: the telegram skill + its CLI (always). In -p mode anything not allowed
  // is denied. The google skill (Calendar/Gmail/Drive) is added only for runs that opt in, and
  // the agents skill only for turns from the owner's own DM.
  const allowedTools = ['Skill(foundry-telegram:telegram)', `Bash(${skillCliPath()}:*)`];
  if (opts.enableGoogle) {
    allowedTools.push('Skill(foundry-telegram:google)', `Bash(${googleCliPath()}:*)`);
  }
  if (opts.enableAgents) {
    allowedTools.push('Skill(foundry-telegram:agents)', `Bash(${agentsCliPath()}:*)`);
  }

  const args = [
    '-p',
    opts.prompt,
    '--model',
    opts.model ?? cfg.claudeModelTriage,
    '--plugin-dir',
    pluginDir(),
    '--permission-mode',
    'default',
    '--allowedTools',
    ...allowedTools,
    '--output-format',
    'json',
  ];
  if (opts.resumeSessionId) {
    args.push('--resume', opts.resumeSessionId);
  }
  if (opts.systemPrompt) {
    args.push('--append-system-prompt', opts.systemPrompt);
  }
  if (cfg.claudeAuthMode === 'apikey' && cfg.claudeMaxBudgetUsd !== undefined) {
    args.push('--max-budget-usd', String(cfg.claudeMaxBudgetUsd));
  }
  return args;
}

function buildEnv(cfg: AppConfig, targetChatId?: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };

  // COST GUARDRAIL: in subscription mode the CLI must use the logged-in OAuth/keychain
  // session, NOT a metered API key. Strip any key the parent env might carry.
  if (cfg.claudeAuthMode === 'subscription') {
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
  } else {
    env.ANTHROPIC_API_KEY = cfg.anthropicApiKey;
  }

  // Secrets/paths the telegram skill child inherits (Invariant B — never on argv).
  env.TELEGRAM_BOT_TOKEN = cfg.telegramBotToken;
  env.TELEGRAM_CHAT_ID = String(cfg.telegramChatId);
  // Per-run send destination (fixed here; the model cannot choose it) + the allowlist.
  env.TELEGRAM_TARGET_CHAT = String(targetChatId ?? cfg.telegramChatId);
  env.TELEGRAM_ALLOWED_CHATS = cfg.allowedChatIds.join(',');
  if (cfg.telegramDmChatId !== undefined) env.TELEGRAM_DM_CHAT = String(cfg.telegramDmChatId);
  env.FOUNDRY_DB_PATH = cfg.dbPath;
  env.DOWNLOAD_DIR = cfg.downloadDir;
  env.MUTE_SENDS = String(cfg.muteSends);
  env.FOUNDRY_TG = skillCliPath();
  env.FOUNDRY_GOOGLE = googleCliPath();
  env.FOUNDRY_AGENTS = agentsCliPath();
  // The launchers run this exact Node (the one the listener itself is running on).
  env.FOUNDRY_NODE = process.execPath;
  env.LOG_LEVEL = cfg.logLevel;
  // GOOGLE_* (client id/secret/refresh token) are already inherited via process.env from
  // the listener's .env, so the google skill child can auth; it's only *usable* when the
  // run opts into the google allowlist.

  return env;
}

export function runClaude(cfg: AppConfig, opts: RunClaudeOptions): Promise<EngineResult> {
  const args = buildArgs(cfg, opts);
  const env = buildEnv(cfg, opts.targetChatId);

  return new Promise<EngineResult>((resolvePromise) => {
    let settled = false;
    const settle = (r: EngineResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolvePromise(r);
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.claudeTimeoutMs);
    let killTimer: NodeJS.Timeout;

    log.info({ model: opts.model ?? cfg.claudeModelTriage, auth: cfg.claudeAuthMode }, 'spawning claude -p');

    const child = spawn(cfg.claudeBin, args, {
      cwd: cfg.vaultPath,
      env,
      signal: controller.signal,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // Escalate to SIGKILL if SIGTERM (from abort) doesn't land within 5s.
    controller.signal.addEventListener('abort', () => {
      killTimer = setTimeout(() => child.kill('SIGKILL'), 5000);
    });

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (controller.signal.aborted) {
        settle({ ok: false, error: `engine timeout after ${cfg.claudeTimeoutMs}ms` });
      } else {
        settle({ ok: false, error: `spawn failed: ${err.message}` });
      }
    });

    child.on('close', (code) => {
      if (controller.signal.aborted) {
        settle({ ok: false, error: `engine timeout after ${cfg.claudeTimeoutMs}ms` });
        return;
      }
      if (code !== 0) {
        settle({ ok: false, error: `claude exited ${code}: ${stderr.slice(0, 500)}` });
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as ClaudeJsonResult;
        settle({
          ok: parsed.is_error !== true,
          text: parsed.result,
          costUsd: parsed.total_cost_usd,
          sessionId: parsed.session_id,
          numTurns: parsed.num_turns,
          raw: parsed,
          error: parsed.is_error === true ? (parsed.result ?? 'engine returned is_error') : undefined,
        });
      } catch (err) {
        settle({
          ok: false,
          error: `failed to parse claude json: ${err instanceof Error ? err.message : String(err)}`,
          raw: stdout.slice(0, 1000),
        });
      }
    });
  });
}
