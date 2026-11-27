// Spawn the Claude Code CLI (`claude -p`) as the reasoning engine. The Telegram skill is
// loaded per-invocation via --plugin-dir (so it never touches the owner's interactive
// sessions). Secrets for the skill ride in the child ENV, and the prompt on its stdin: never
// argv, which any local user can read with `ps`.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AppConfig } from '../config.js';
import { childLogger } from '../logger.js';
import { readRunSent, readRunTaint, seedRunState, type TaintSource } from './runState.js';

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
  /** 'none' = a JSON-only run (capture triage): no tools, skills, plugin or MCP at all, so
   *  text it is classifying can't make it call anything. Default 'skills'. */
  tools?: 'skills' | 'none';
  /** The Telegram messages this run answers, oldest first (several when triggers queued up
   *  behind a running turn). Skill CLIs get them as FOUNDRY_TRIGGER_MESSAGE_IDS; `tap` checks its
   *  words against these messages only. */
  triggerMessageIds?: readonly number[];
  /** Taint the run starts with: `inherited` from the resumed session, `turn` for the
   *  triggering message itself (a forward). See engine/runState.ts. */
  seedTaint?: { inherited?: readonly TaintSource[]; turn?: readonly TaintSource[] };
  /** This run's id. Skill CLIs get it as FOUNDRY_RUN_ID and tag every posts row with it, so
   *  the listener can tell whether this run (and not another) spoke. */
  runId?: string;
  /** Abort the run (listener shutdown): the child is killed as on a timeout. */
  signal?: AbortSignal;
}

export interface EngineResult {
  ok: boolean;
  text?: string;
  costUsd?: number;
  sessionId?: string;
  numTurns?: number;
  raw?: unknown;
  error?: string;
  /** Every taint mark the run's state held when it ended, inherited ones included. A run that
   *  timed out or never finished reports 'run-state-missing': its marks can't be known. */
  taint?: TaintSource[];
  /** A skill CLI marked the run as having sent a message (runState.markSent). */
  sentMarked?: boolean;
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

function boundaryHookPath(): string {
  return resolve(process.cwd(), 'bin/foundry-boundary');
}

/** The built-in tools an engine run gets at all. Everything else (Write, Edit, WebFetch,
 *  subagents, workflows…) doesn't exist for it, whatever a settings file might allow. */
export const ENGINE_TOOLS = 'Bash,Read,Glob,Grep,Skill';

/** Does this run answer the owner's private DM (vs. the team group)? */
export function isDmRun(cfg: AppConfig, targetChatId?: number): boolean {
  return cfg.telegramDmChatId !== undefined && targetChatId === cfg.telegramDmChatId;
}

const shq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/** --settings for every skills run: the boundary hook (src/skill/boundary.ts) as a PreToolUse
 *  hook. Bash is gated in every run: only one call of a launcher in `launchers` (passed on the
 *  hook's argv) with plain arguments; Claude Code would otherwise auto-allow read-only shell
 *  commands like `cat` and `grep -r` across the whole vault. Group runs also gate the vault
 *  tools (Read / Grep / Glob) to notes shared with the team (F10). */
export function engineRunSettings(hookPath: string, launchers: string[], group: boolean): string {
  const command = [hookPath, ...launchers].map(shq).join(' ');
  return JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: group ? 'Read|Grep|Glob|Bash' : 'Bash', hooks: [{ type: 'command', command }] }],
    },
  });
}

/** The `claude -p` argv for a run. The prompt is not in it: it carries chat and DM text, and
 *  argv is visible to every local user in `ps`, so runClaude writes it to the child's stdin
 *  (which `claude -p` reads when no prompt argument is given; checked against 2.1.332). */
export function buildArgs(cfg: AppConfig, opts: RunClaudeOptions): string[] {
  if (opts.tools === 'none') {
    const args = [
      '-p',
      '--model',
      opts.model ?? cfg.claudeModelTriage,
      '--permission-mode',
      'default',
      '--setting-sources',
      '',
      '--tools',
      '',
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--output-format',
      'json',
    ];
    if (opts.resumeSessionId) args.push('--resume', opts.resumeSessionId);
    if (opts.systemPrompt) args.push('--append-system-prompt', opts.systemPrompt);
    if (cfg.claudeAuthMode === 'apikey' && cfg.claudeMaxBudgetUsd !== undefined) {
      args.push('--max-budget-usd', String(cfg.claudeMaxBudgetUsd));
    }
    return args;
  }

  // Tight allowlist: the telegram skill + its CLI (always). In -p mode anything not allowed
  // is denied. The google skill (Calendar/Gmail/Drive) is added only for runs that opt in, and
  // the agents skill only for turns from the owner's own DM.
  const launchers = [skillCliPath()];
  const allowedTools = ['Skill(foundry-telegram:telegram)'];
  if (opts.enableGoogle) {
    allowedTools.push('Skill(foundry-telegram:google)');
    launchers.push(googleCliPath());
  }
  if (opts.enableAgents) {
    allowedTools.push('Skill(foundry-telegram:agents)');
    launchers.push(agentsCliPath());
  }
  allowedTools.push(...launchers.map((l) => `Bash(${l}:*)`));

  const args = [
    '-p',
    '--model',
    opts.model ?? cfg.claudeModelTriage,
    '--plugin-dir',
    pluginDir(),
    '--permission-mode',
    'default',
    // Load none of the host's settings, CLAUDE.md files, skills or plugins: the engine runs as
    // the bot, not as the owner's interactive Claude (whose settings may allow far more).
    '--setting-sources',
    '',
    '--tools',
    ENGINE_TOOLS,
    '--allowedTools',
    ...allowedTools,
    '--output-format',
    'json',
  ];
  const group = !isDmRun(cfg, opts.targetChatId ?? cfg.telegramChatId);
  args.push('--settings', engineRunSettings(boundaryHookPath(), launchers, group));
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

function buildEnv(
  cfg: AppConfig,
  targetChatId: number | undefined,
  runState: string,
  triggerMessageIds?: readonly number[],
  runId?: string,
): NodeJS.ProcessEnv {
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
  // The run's default send destination + the allowlist. `--to` may pick another allowlisted
  // chat; the skill checks it against the allowlist and the run's taint (src/skill/context.ts).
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
  // Which audience this run answers (the google skill keeps mail to the DM), the vault root
  // for the group read gate, and the run's private state dir (see engine/runState.ts).
  env.FOUNDRY_RUN_SCOPE = isDmRun(cfg, targetChatId ?? cfg.telegramChatId) ? 'dm' : 'group';
  env.VAULT_PATH = cfg.vaultPath;
  env.FOUNDRY_RUN_STATE = runState;
  // The messages this run answers: a tap may only send words from one of them (src/skill/agents.ts).
  if (triggerMessageIds?.length) env.FOUNDRY_TRIGGER_MESSAGE_IDS = triggerMessageIds.join(',');
  else delete env.FOUNDRY_TRIGGER_MESSAGE_IDS;
  // Tags the run's posts rows, so "did this run speak?" doesn't depend on other runs.
  if (runId !== undefined) env.FOUNDRY_RUN_ID = runId;
  else delete env.FOUNDRY_RUN_ID;
  // GOOGLE_* (client id/secret/refresh token) are already inherited via process.env from
  // the listener's .env, so the google skill child can auth; it's only *usable* when the
  // run opts into the google allowlist.

  return env;
}

export function runClaude(cfg: AppConfig, opts: RunClaudeOptions): Promise<EngineResult> {
  const args = buildArgs(cfg, opts);
  const runState = mkdtempSync(join(tmpdir(), 'foundry-run-'));
  if (opts.seedTaint) seedRunState(runState, opts.seedTaint);
  const env = buildEnv(cfg, opts.targetChatId, runState, opts.triggerMessageIds, opts.runId);
  // The run-state dir holds the run's taint marks, so it must outlive the child: on a timeout
  // the promise settles at once, but the child (and the skill CLIs it started) may still be
  // running until SIGTERM/SIGKILL lands. Remove it on 'close' only (or when nothing was
  // spawned). The CLIs treat a missing dir as tainted, so a straggler fails closed anyway.
  const removeRunState = () => {
    try {
      rmSync(runState, { recursive: true, force: true });
    } catch (err) {
      log.warn({ err, runState }, 'could not remove the run-state dir');
    }
  };

  return new Promise<EngineResult>((resolvePromise) => {
    let settled = false;
    const settle = (r: EngineResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(r);
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.claudeTimeoutMs);
    let killTimer: NodeJS.Timeout;
    // Shutdown kills the child too, so nothing it started can still send after the listener
    // has gone (a re-drive at the next start would answer the same message again).
    const onShutdown = () => controller.abort();
    if (opts.signal?.aborted) controller.abort();
    else opts.signal?.addEventListener('abort', onShutdown, { once: true });
    const stopReason = () =>
      opts.signal?.aborted ? 'engine aborted: listener shutting down' : `engine timeout after ${cfg.claudeTimeoutMs}ms`;

    log.info({ model: opts.model ?? cfg.claudeModelTriage, auth: cfg.claudeAuthMode }, 'spawning claude -p');

    const child = spawn(cfg.claudeBin, args, {
      cwd: cfg.vaultPath,
      env,
      signal: controller.signal,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // The prompt goes in on stdin, never argv (see buildArgs). A child that dies before reading
    // it makes the write fail with EPIPE; the 'close' handler reports that run.
    child.stdin?.on('error', (err) => log.debug({ err: err.message }, 'engine stdin closed early'));
    child.stdin?.end(opts.prompt);

    // Escalate to SIGKILL if SIGTERM (from abort) doesn't land within 5s.
    controller.signal.addEventListener('abort', () => {
      killTimer = setTimeout(() => child.kill('SIGKILL'), 5000);
    });

    let stdout = '';
    let stderr = '';
    // Decode as a stream so a multi-byte character split across chunks stays whole.
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      stdout += d;
    });
    child.stderr?.on('data', (d: string) => {
      stderr += d;
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (child.pid === undefined) {
        removeRunState(); // never started: nothing can still use it
        opts.signal?.removeEventListener('abort', onShutdown);
      }
      // The child may still be running (and tainting): its marks aren't known yet.
      const taint: TaintSource[] = ['run-state-missing'];
      if (controller.signal.aborted) {
        settle({ ok: false, error: stopReason(), taint });
      } else {
        settle({ ok: false, error: `spawn failed: ${err.message}`, taint });
      }
    });

    child.on('close', (code) => {
      clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onShutdown);
      // Read the marks before the dir goes: the session stores them for its next run.
      const taint = readRunTaint(runState);
      const sentMarked = readRunSent(runState);
      removeRunState();
      if (controller.signal.aborted) {
        settle({ ok: false, error: stopReason(), taint: ['run-state-missing'], sentMarked });
        return;
      }
      if (code !== 0) {
        settle({ ok: false, error: `claude exited ${code}: ${stderr.slice(0, 500)}`, taint, sentMarked });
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
          taint,
          sentMarked,
        });
      } catch (err) {
        settle({
          ok: false,
          error: `failed to parse claude json: ${err instanceof Error ? err.message : String(err)}`,
          raw: stdout.slice(0, 1000),
          taint,
          sentMarked,
        });
      }
    });
  });
}
