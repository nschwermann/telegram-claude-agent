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

/** The chat a send targets. Default = the originating chat (TELEGRAM_TARGET_CHAT). The model
 *  may override with `--to group|dm|<id>` (e.g. the owner asks from their DM to post to the team
 *  group). Always validated against the allowlist. */
export function resolveTargetChat(ctx: Ctx, to?: string | boolean): number {
  let target: number;
  const toStr = typeof to === 'string' ? to.trim().toLowerCase() : '';
  if (toStr === 'group') {
    target = ctx.cfg.chatId;
  } else if (toStr === 'dm') {
    if (ctx.cfg.dmChatId === undefined) throw new Error('no DM chat configured (TELEGRAM_DM_CHAT_ID)');
    target = ctx.cfg.dmChatId;
  } else if (toStr && Number.isFinite(Number(toStr))) {
    target = Number(toStr);
  } else {
    target = ctx.cfg.targetChatId;
  }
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
