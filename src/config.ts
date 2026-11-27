// Typed, validated configuration loaded from the environment (.env via dotenv).
//
// There are two "surfaces" that read config:
//   1. the listener / engine — runs with cwd = the repo root, needs the full config.
//   2. the `foundry-tg` skill CLI — spawned by `claude -p` with cwd = the vault and a
//      handful of secrets injected into its env. It must NOT depend on listener-only
//      keys, and any relative paths it receives are already absolute (the engine
//      resolves them before injecting), so loadSkillConfig() is intentionally minimal.
import 'dotenv/config';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Read an env var, treating empty string as "unset" so schema defaults apply. */
function raw(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === '' ? undefined : v;
}

/** Parse a boolean env var. Done outside zod because z.coerce.boolean() treats any
 *  non-empty string (including "false") as true. */
function boolEnv(name: string, def: boolean): boolean {
  const v = raw(name);
  if (v === undefined) return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('\n');
}

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const appSchema = z.object({
  // --- Telegram ---
  telegramBotToken: z.string().min(1, 'TELEGRAM_BOT_TOKEN is required'),
  // Primary channel = the team group (the "channel" the F10 boundary governs).
  telegramChatId: z.coerce.number({ message: 'TELEGRAM_CHAT_ID is required (numeric)' }).int(),
  // Optional: the owner's private DM with the bot. Positive number (= the owner's user id).
  telegramDmChatId: z.coerce.number().int().optional(),

  // --- Claude engine ---
  claudeAuthMode: z.enum(['subscription', 'apikey']).default('subscription'),
  anthropicApiKey: z.string().min(1).optional(),
  // Absolute path: launchd starts the listener with a minimal PATH. Defaults to the
  // Claude Code installer's location.
  claudeBin: z.string().default(join(homedir(), '.local/bin/claude')),
  claudeModelTriage: z.string().default('haiku'),
  claudeModelHeavy: z.string().default('sonnet'),
  claudeTimeoutMs: z.coerce.number().int().positive().default(300_000),
  claudeCallsPerHour: z.coerce.number().int().positive().default(20),
  claudeMaxBudgetUsd: z.coerce.number().positive().optional(),

  // --- Vault ---
  vaultPath: z.string().min(1, 'VAULT_PATH is required'),

  // --- Listener timing (long-poll + capture debounce) ---
  pollTimeoutS: z.coerce.number().int().positive().default(50),
  debounceIdleMs: z.coerce.number().int().positive().default(60_000),
  debounceMaxWaitMs: z.coerce.number().int().positive().default(600_000),
  debounceMsgCap: z.coerce.number().int().positive().default(20),

  // --- Behaviour flags ---
  shadowMode: z.boolean(),
  mute: z.boolean(),
  muteSends: z.boolean(),
  captureEnabled: z.boolean(),
  personalityLevel: z.coerce.number().int().min(0).max(3).default(2),

  // --- Thresholds / caps (Sprint 4; present so the schema is stable) ---
  confidenceThreshold: z.coerce.number().min(0).max(1).default(0.7),
  postsPerDayCap: z.coerce.number().int().positive().default(8),

  // --- GIFs (Sprint 4) ---
  giphyApiKey: z.string().min(1).optional(),
  tenorApiKey: z.string().min(1).optional(),

  // --- Storage / logging ---
  dbPath: z.string().default('./data/foundry.sqlite'),
  downloadDir: z.string().default('./data/downloads'),
  logLevel: z.enum(LOG_LEVELS).default('info'),
});

export type AppConfig = z.infer<typeof appSchema> & {
  dbPath: string;
  downloadDir: string;
  vaultPath: string;
  /** Chats the bot listens + reacts in (team group + optional DM). */
  allowedChatIds: number[];
};

let cached: AppConfig | undefined;

/** Full configuration for the listener / engine. Throws ConfigError on invalid env. */
export function loadConfig(): AppConfig {
  if (cached) return cached;

  const parsed = appSchema.safeParse({
    telegramBotToken: raw('TELEGRAM_BOT_TOKEN'),
    telegramChatId: raw('TELEGRAM_CHAT_ID'),
    telegramDmChatId: raw('TELEGRAM_DM_CHAT_ID'),
    claudeAuthMode: raw('CLAUDE_AUTH_MODE'),
    anthropicApiKey: raw('ANTHROPIC_API_KEY'),
    claudeBin: raw('CLAUDE_BIN'),
    claudeModelTriage: raw('CLAUDE_MODEL_TRIAGE'),
    claudeModelHeavy: raw('CLAUDE_MODEL_HEAVY'),
    claudeTimeoutMs: raw('CLAUDE_TIMEOUT_MS'),
    claudeCallsPerHour: raw('CLAUDE_CALLS_PER_HOUR'),
    claudeMaxBudgetUsd: raw('CLAUDE_MAX_BUDGET_USD'),
    vaultPath: raw('VAULT_PATH'),
    pollTimeoutS: raw('POLL_TIMEOUT_S'),
    debounceIdleMs: raw('DEBOUNCE_IDLE_MS'),
    debounceMaxWaitMs: raw('DEBOUNCE_MAX_WAIT_MS'),
    debounceMsgCap: raw('DEBOUNCE_MSG_CAP'),
    shadowMode: boolEnv('SHADOW_MODE', true),
    mute: boolEnv('MUTE', false),
    muteSends: boolEnv('MUTE_SENDS', false),
    captureEnabled: boolEnv('CAPTURE_ENABLED', false),
    personalityLevel: raw('PERSONALITY_LEVEL'),
    confidenceThreshold: raw('CONFIDENCE_THRESHOLD'),
    postsPerDayCap: raw('POSTS_PER_DAY_CAP'),
    giphyApiKey: raw('GIPHY_API_KEY'),
    tenorApiKey: raw('TENOR_API_KEY'),
    dbPath: raw('FOUNDRY_DB_PATH'),
    downloadDir: raw('DOWNLOAD_DIR'),
    logLevel: raw('LOG_LEVEL'),
  });

  if (!parsed.success) {
    throw new ConfigError(`Invalid configuration:\n${formatIssues(parsed.error)}`);
  }
  const cfg = parsed.data;

  if (cfg.claudeAuthMode === 'apikey' && !cfg.anthropicApiKey) {
    throw new ConfigError(
      'Invalid configuration:\n  - anthropicApiKey: ANTHROPIC_API_KEY is required when CLAUDE_AUTH_MODE=apikey',
    );
  }

  const allowedChatIds = [
    cfg.telegramChatId,
    ...(cfg.telegramDmChatId !== undefined ? [cfg.telegramDmChatId] : []),
  ].filter((id, i, arr) => arr.indexOf(id) === i);

  cached = {
    ...cfg,
    // Resolve to absolute against cwd (repo root for the listener). The engine passes
    // these on to the skill child as already-absolute paths.
    dbPath: resolve(process.cwd(), cfg.dbPath),
    downloadDir: resolve(process.cwd(), cfg.downloadDir),
    vaultPath: resolve(cfg.vaultPath),
    allowedChatIds,
  };

  if (!existsSync(cached.vaultPath)) {
    // Warn, don't crash — lets the project build/typecheck on a machine without the vault.
    console.warn(`[config] WARNING: VAULT_PATH does not exist: ${cached.vaultPath}`);
  }

  return cached;
}

export interface SkillConfig {
  botToken: string;
  /** The team group chat id (also the default `--to group`). */
  chatId: number;
  /** The owner's DM chat id (`--to dm`), if configured. */
  dmChatId?: number;
  /** The chat sends default to this run (the originating chat). The model may override with
   *  `--to group|dm|<id>`, validated against allowedChats. */
  targetChatId: number;
  /** Chats a send is permitted to target. */
  allowedChats: number[];
  dbPath: string;
  downloadDir: string;
  muteSends: boolean;
  logLevel: (typeof LOG_LEVELS)[number];
  /** The Telegram message this engine run answers (FOUNDRY_TRIGGER_MESSAGE_ID), if any. */
  triggerMessageId?: number;
  /** The engine run this CLI call belongs to (FOUNDRY_RUN_ID); tags its posts rows. */
  runId?: string;
}

function parseChatList(raw: string | undefined, fallback: number[]): number[] {
  if (!raw) return fallback;
  const ids = raw
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n));
  return ids.length > 0 ? ids : fallback;
}

const skillSchema = z.object({
  botToken: z.string().min(1, 'TELEGRAM_BOT_TOKEN is required'),
  chatId: z.coerce.number({ message: 'TELEGRAM_CHAT_ID is required (numeric)' }).int(),
  dbPath: z.string().min(1, 'FOUNDRY_DB_PATH is required'),
  downloadDir: z.string().default('./data/downloads'),
  logLevel: z.enum(LOG_LEVELS).default('info'),
});

/** Minimal config for the `foundry-tg` skill CLI. Secrets/paths are injected (absolute)
 *  by the engine wrapper into the child env. */
export function loadSkillConfig(): SkillConfig {
  const parsed = skillSchema.safeParse({
    botToken: raw('TELEGRAM_BOT_TOKEN'),
    chatId: raw('TELEGRAM_CHAT_ID'),
    dbPath: raw('FOUNDRY_DB_PATH'),
    downloadDir: raw('DOWNLOAD_DIR'),
    logLevel: raw('LOG_LEVEL'),
  });
  if (!parsed.success) {
    throw new ConfigError(`Invalid skill configuration:\n${formatIssues(parsed.error)}`);
  }
  const allowedChats = parseChatList(raw('TELEGRAM_ALLOWED_CHATS'), [parsed.data.chatId]);
  const target = raw('TELEGRAM_TARGET_CHAT');
  const targetChatId = target !== undefined ? Number(target) : parsed.data.chatId;
  // The engine injects TELEGRAM_DM_CHAT into the skill child; fall back to the .env name so
  // the CLI also works when run by hand against .env.
  const dm = raw('TELEGRAM_DM_CHAT') ?? raw('TELEGRAM_DM_CHAT_ID');
  const dmChatId = dm !== undefined ? Number(dm) : undefined;
  const trigger = Number(raw('FOUNDRY_TRIGGER_MESSAGE_ID'));

  return {
    ...parsed.data,
    dmChatId,
    targetChatId,
    allowedChats,
    muteSends: boolEnv('MUTE_SENDS', false),
    triggerMessageId: Number.isInteger(trigger) && trigger > 0 ? trigger : undefined,
    runId: raw('FOUNDRY_RUN_ID') || undefined,
    dbPath: resolve(process.cwd(), parsed.data.dbPath),
    downloadDir: resolve(process.cwd(), parsed.data.downloadDir),
  };
}

/** Resolve just the DB path (default-aware) without requiring full config — used by db:init. */
export function getDbPath(): string {
  return resolve(process.cwd(), raw('FOUNDRY_DB_PATH') ?? './data/foundry.sqlite');
}
