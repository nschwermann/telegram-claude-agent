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
import { resolve } from 'node:path';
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
  telegramChatId: z.coerce.number({ message: 'TELEGRAM_CHAT_ID is required (numeric)' }).int(),

  // --- Claude engine ---
  claudeAuthMode: z.enum(['subscription', 'apikey']).default('subscription'),
  anthropicApiKey: z.string().min(1).optional(),
  claudeBin: z.string().default('~/.local/bin/claude'),
  claudeModelTriage: z.string().default('haiku'),
  claudeModelHeavy: z.string().default('sonnet'),
  claudeTimeoutMs: z.coerce.number().int().positive().default(120_000),
  claudeCallsPerHour: z.coerce.number().int().positive().default(20),
  claudeMaxBudgetUsd: z.coerce.number().positive().optional(),

  // --- Vault ---
  vaultPath: z.string().min(1, 'VAULT_PATH is required'),

  // --- Listener timing (debounce unused until Sprint 2) ---
  pollTimeoutS: z.coerce.number().int().positive().default(50),
  debounceIdleMs: z.coerce.number().int().positive().default(60_000),
  debounceMaxWaitMs: z.coerce.number().int().positive().default(600_000),
  debounceMsgCap: z.coerce.number().int().positive().default(20),

  // --- Behaviour flags ---
  shadowMode: z.boolean(),
  mute: z.boolean(),
  muteSends: z.boolean(),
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
};

let cached: AppConfig | undefined;

/** Full configuration for the listener / engine. Throws ConfigError on invalid env. */
export function loadConfig(): AppConfig {
  if (cached) return cached;

  const parsed = appSchema.safeParse({
    telegramBotToken: raw('TELEGRAM_BOT_TOKEN'),
    telegramChatId: raw('TELEGRAM_CHAT_ID'),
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

  cached = {
    ...cfg,
    // Resolve to absolute against cwd (repo root for the listener). The engine passes
    // these on to the skill child as already-absolute paths.
    dbPath: resolve(process.cwd(), cfg.dbPath),
    downloadDir: resolve(process.cwd(), cfg.downloadDir),
    vaultPath: resolve(cfg.vaultPath),
  };

  if (!existsSync(cached.vaultPath)) {
    // Warn, don't crash — lets the project build/typecheck on a machine without the vault.
    console.warn(`[config] WARNING: VAULT_PATH does not exist: ${cached.vaultPath}`);
  }

  return cached;
}

export interface SkillConfig {
  botToken: string;
  chatId: number;
  dbPath: string;
  downloadDir: string;
  muteSends: boolean;
  logLevel: (typeof LOG_LEVELS)[number];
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
  return {
    ...parsed.data,
    muteSends: boolEnv('MUTE_SENDS', false),
    dbPath: resolve(process.cwd(), parsed.data.dbPath),
    downloadDir: resolve(process.cwd(), parsed.data.downloadDir),
  };
}

/** Resolve just the DB path (default-aware) without requiring full config — used by db:init. */
export function getDbPath(): string {
  return resolve(process.cwd(), raw('FOUNDRY_DB_PATH') ?? './data/foundry.sqlite');
}
