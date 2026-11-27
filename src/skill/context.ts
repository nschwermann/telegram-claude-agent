// Shared execution context for the `foundry-tg` skill CLI. Built once per invocation.
// Secrets/paths arrive (absolute) via the env that the engine wrapper injects.
import { GrammyError, HttpError } from 'grammy';
import { loadSkillConfig, type SkillConfig } from '../config.js';
import { markSent, taintedBy, type TaintSource } from '../engine/runState.js';
import { openDb, type DB } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { makeRepos, type Repos } from '../db/repos/index.js';
import type { PostInput } from '../db/repos/posts.js';
import { childLogger } from '../logger.js';
import { makeApi, type Api } from '../telegram/client.js';

export interface Ctx {
  cfg: SkillConfig;
  db: DB;
  repos: Repos;
  api: Api;
}

export type Flags = Record<string, string | boolean>;

const log = childLogger('skill');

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

/** A tainted DM run asked to post to the group. send-message turns this into a held draft
 *  (src/listener/groupDrafts.ts); other sends just fail. */
export class NeedsConfirmationError extends Error {
  constructor(
    readonly target: number,
    readonly sources: TaintSource[],
  ) {
    super(
      `needs_confirmation: this turn's context holds outside content (${sources.join(', ')}), so it can't post to the group. ` +
        'Only a text send-message can be held for the owner to confirm.',
    );
    this.name = 'NeedsConfirmationError';
  }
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
  // A run from the owner's DM whose context holds outside content (an email, a Drive doc, a
  // file, an agent's screen, read this turn or earlier in the resumed session) may not post to
  // the group: that content could be steering it. send-message holds the draft instead, and
  // code posts it only on the owner's explicit "yes".
  const tainted = taintedBy();
  if (target === ctx.cfg.chatId && ctx.cfg.targetChatId !== ctx.cfg.chatId && tainted.length > 0) {
    throw new NeedsConfirmationError(target, tainted);
  }
  return target;
}

/** Network errors raised while *connecting* (DNS, refused, unreachable): the request never
 *  reached Telegram, so sending again cannot post twice. A reset or timeout after connecting
 *  is not on this list: Telegram may already have accepted the message. */
const PRE_SEND_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
]);

/** Longest Telegram flood wait (429 `retry_after`) we sit out inside one CLI call. */
export const MAX_RETRY_AFTER_S = 30;

/** How long to wait before retrying `err`, or undefined when it must not be retried. Only two
 *  kinds are safe for a send: a connect-time network error (the request never left), and a 429
 *  with `retry_after` (Telegram refused it). Anything else may already have been delivered, or
 *  will fail the same way again (400, 403). */
export function retryDelayMs(err: unknown, attempt: number, baseMs: number): number | undefined {
  if (err instanceof GrammyError) {
    const after = err.parameters.retry_after;
    if (err.error_code === 429 && typeof after === 'number' && after <= MAX_RETRY_AFTER_S) {
      return after * 1000;
    }
    return undefined;
  }
  if (err instanceof HttpError) {
    const code = (err.error as { code?: unknown } | undefined)?.code;
    if (typeof code === 'string' && PRE_SEND_CODES.has(code)) return baseMs * (attempt + 1);
  }
  return undefined;
}

/** Retry a Telegram send only when it provably did not post (see retryDelayMs). An error that
 *  leaves delivery unknown is rethrown with a note telling the engine not to send again. */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3, baseMs = 500): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const wait = retryDelayMs(err, i, baseMs);
      if (wait !== undefined && i < attempts - 1) {
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      if (err instanceof HttpError && wait === undefined) {
        throw new Error(
          `delivery_unknown: ${err.message} The network failed after the request was sent, so ` +
            'Telegram may have delivered it. Do not send it again; say it may not have gone through.',
          { cause: err },
        );
      }
      throw err;
    }
  }
}

/** Record a send that already happened. Telegram has the message, so a failed audit write
 *  (e.g. SQLITE_BUSY) must not turn the result into an error: the engine would send again.
 *  The row carries this run's id, and the run-state marker records the send even when the row
 *  can't be written, so the listener never delivers a fallback reply on top of it. */
export function auditSent(ctx: Ctx, post: PostInput): boolean {
  markSent();
  for (let i = 0; i < 2; i++) {
    try {
      ctx.repos.posts.insert({ ...post, run_id: ctx.cfg.runId ?? null });
      return true;
    } catch (err) {
      log.error({ err: errMsg(err), chat_id: post.chat_id }, 'audit write failed after a successful send');
    }
  }
  return false;
}

/** Audit a MUTE_SENDS send that was suppressed. It counts as this run speaking: the engine did
 *  its job, so no fallback reply goes out either. */
export function auditMuted(ctx: Ctx, post: PostInput): void {
  ctx.repos.posts.insert({ ...post, run_id: ctx.cfg.runId ?? null });
  markSent();
}
