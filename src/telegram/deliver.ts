// Last-resort delivery for an engine turn that composed a reply but never called the
// skill's send-message to actually transmit it.
//
// Why this exists: the engine is *asked* to speak by invoking the telegram skill, but nothing
// forces it to. When it just answers in prose instead, its words end up in `result.text` and
// go nowhere — the turn looks successful in the log while the user sees silence. The callers
// (listener/trigger.ts, capture/respond.ts) detect that case and route the text through here.
//
// Deliberately plainer than the skill's send-message: no parse_mode (the engine's prose is
// free-form and would trip MarkdownV2 parsing) and no retry ladder. It mirrors the one thing
// that matters for the audit trail — the posts row — and honours MUTE_SENDS the same way.
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import { isSkipDecision } from '../engine/skip.js';
import { childLogger } from '../logger.js';
import type { Api } from './client.js';

const log = childLogger('deliver');

export interface DeliverDeps {
  cfg: AppConfig;
  repos: Repos;
  api: Api;
}

export interface DeliverOpts {
  chatId: number;
  text: string;
  replyTo?: number;
  /** Recorded on the audit row so a fallback send is distinguishable in review. */
  reasoning?: string;
  /** The engine run this reply belongs to (posts.run_id), so a re-drive sees it was answered. */
  runId?: string;
}

/** Send `text` to `chatId` and record it in the audit trail. Never throws. */
export async function deliverReply(
  deps: DeliverDeps,
  opts: DeliverOpts,
): Promise<{ ok: boolean; muted?: boolean; error?: string }> {
  const { cfg, repos, api } = deps;
  const text = opts.text.trim();
  if (!text) return { ok: false, error: 'empty text' };

  // Backstop. Callers screen for SKIP before routing here, but this is the single door every
  // fallback send goes through — a decision to stay quiet must never leave via it, no matter
  // which caller missed it.
  if (isSkipDecision(text)) {
    log.info({ chatId: opts.chatId }, 'refusing to deliver a SKIP decision');
    return { ok: false, error: 'skip decision' };
  }

  // MUTE_SENDS: audit it, don't transmit — same contract as the skill's send-message.
  if (cfg.muteSends) {
    repos.posts.insert({
      type: 'reply',
      text,
      reasoning: `MUTE_SENDS=true: suppressed (${opts.reasoning ?? 'fallback send'})`,
      chat_id: opts.chatId,
      run_id: opts.runId ?? null,
    });
    return { ok: true, muted: true };
  }

  try {
    await api.sendMessage(opts.chatId, text, {
      ...(opts.replyTo ? { reply_parameters: { message_id: opts.replyTo } } : {}),
    });
    repos.posts.insert({
      type: 'reply',
      text,
      reasoning: opts.reasoning ?? 'fallback send',
      chat_id: opts.chatId,
      run_id: opts.runId ?? null,
    });
    return { ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    log.error({ error, chatId: opts.chatId }, 'fallback send failed');
    return { ok: false, error };
  }
}
