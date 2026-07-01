// Shared execution context for the `foundry-tg` skill CLI. Built once per invocation.
// Secrets/paths arrive (absolute) via the env that the engine wrapper injects.
import { loadSkillConfig, type SkillConfig } from '../config.js';
import { openDb, type DB } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { makeRepos, type Repos } from '../db/repos/index.js';
import { makeApi, type Api } from '../telegram/client.js';

export interface Ctx {
  cfg: SkillConfig;
  db: DB;
  repos: Repos;
  api: Api;
}

export type Flags = Record<string, string | boolean>;

export function makeCtx(): Ctx {
  const cfg = loadSkillConfig();
  const db = openDb(cfg.dbPath);
  // migrate() is idempotent (a no-op once the listener has created the schema) — safe to
  // call so the CLI also works standalone after `pnpm db:init`.
  migrate(db);
  const repos = makeRepos(db);
  const api = makeApi(cfg.botToken);
  return { cfg, db, repos, api };
}

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The chat a send targets this run — fixed by the engine via TELEGRAM_TARGET_CHAT and
 *  validated against the allowlist. The model never chooses the destination. */
export function resolveTargetChat(ctx: Ctx): number {
  const target = ctx.cfg.targetChatId;
  if (!ctx.cfg.allowedChats.includes(target)) {
    throw new Error(
      `target chat ${target} is not in the allowlist [${ctx.cfg.allowedChats.join(', ')}]`,
    );
  }
  return target;
}

/** Retry a flaky async op (e.g. a Telegram API call) a few times with linear backoff.
 *  Telegram HTTP calls occasionally blip; one retry usually clears it. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseMs = 500): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, baseMs * (i + 1)));
    }
  }
  throw lastErr;
}
