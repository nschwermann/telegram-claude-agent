// The PROACTIVE response path — Brokk as a participant rather than a narrator.
//
// The capture classifier (Haiku) already reads every burst; when its `respond.warranted`
// verdict fires, this escalates to the heavy model to compose and send. Nobody @-mentioned
// him: this is the path that lets him answer a question that was put to the team.
//
// Three gates stand between a verdict and a message, in this order:
//   1. SHADOW_MODE  — the master switch. On (the default), he never speaks; the intent is
//                     logged to the review queue instead, so his precision can be judged on
//                     real traffic for free (no heavy-model call is even made).
//   2. MUTE         — kill switch, total silence.
//   3. caps         — the shared per-hour engine budget + a per-day proactive post cap, so a
//                     busy channel can't turn him into a chatterbox or burn the subscription.
//                     The day cap counts proactive runs that actually posted in the last 24 h,
//                     from the posts table: a SKIP or a failed run spends none of it, and a
//                     restart doesn't reset it.
// (MUTE_SENDS is the fourth, and lives further in: the skill's send-message composes and
//  writes the audit row but doesn't transmit.)
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import type { RateLimiter } from '../engine/rateLimit.js';
import { buildProactivePrompt, type BurstMessage, type CaptureDoc } from '../engine/prompts.js';
import { runInChatSession } from '../engine/session.js';
import { childLogger } from '../logger.js';
import type { Api } from '../telegram/client.js';
import { isSkipDecision } from '../engine/skip.js';
import { deliverReply } from '../telegram/deliver.js';
import { appendActivity, appendReviewItem } from '../vault/writer.js';
import type { CaptureResult } from './classify.js';
import { neutraliseText } from './writeCapture.js';

const log = childLogger('respond');

export interface RespondDeps {
  cfg: AppConfig;
  repos: Repos;
  /** The shared per-hour `claude -p` budget (also spent by capture + reactive replies). */
  rateLimiter: RateLimiter;
  /** Used only to deliver a composed reply the engine neglected to send itself. Absent in
   *  tests that stub the engine, in which case that fallback is simply unavailable. */
  api?: Api;
  botUsername?: string;
  /** Listener shutdown: kills a running compose turn, as for reactive turns. */
  signal?: AbortSignal;
}

export type RespondOutcome =
  | 'not_warranted'
  | 'shadow'
  | 'muted'
  | 'rate_capped'
  | 'post_capped'
  | 'no_target'
  | 'skipped_by_composer'
  | 'sent'
  | 'failed';

/** Proactive runs' ids start with this, so their posts can be counted for the day cap. */
export const PROACTIVE_RUN_PREFIX = 'proactive-';
const DAY_S = 24 * 60 * 60;

/** Where a proactive reply lands: the chat of the burst's last message, replying to it. */
function targetOf(messages: BurstMessage[]): { chatId: number; messageId: number } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.chatId !== undefined && m.messageId !== undefined) {
      return { chatId: m.chatId, messageId: m.messageId };
    }
  }
  return null;
}

/** Decide + (maybe) send a proactive response to a burst the classifier flagged. Never throws
 *  — capture must survive anything that happens in here. */
export async function maybeRespond(
  deps: RespondDeps,
  messages: BurstMessage[],
  result: CaptureResult,
  docs: CaptureDoc[],
  dateStr: string,
  timeStr: string,
): Promise<RespondOutcome> {
  const { cfg } = deps;
  const { warranted, why } = result.respond;
  if (!warranted) return 'not_warranted';

  // SHADOW: don't spend a heavy call — just record what he WOULD have spoken to, so the
  // verdict's precision can be reviewed before he's ever let loose on the channel.
  if (cfg.shadowMode) {
    appendReviewItem(cfg.vaultPath, dateStr, `- would have spoken up: ${neutraliseText(why)}`);
    log.info({ why }, 'SHADOW_MODE: proactive response suppressed (logged to review queue)');
    return 'shadow';
  }
  if (cfg.mute) {
    log.info({ why }, 'MUTE on; skipping proactive response');
    return 'muted';
  }

  const target = targetOf(messages);
  if (!target) {
    log.warn('burst carries no chat/message id — cannot place a proactive reply');
    return 'no_target';
  }

  const spokenToday = deps.repos.posts.countRunsSince(PROACTIVE_RUN_PREFIX, Math.floor(Date.now() / 1000) - DAY_S);
  if (spokenToday >= cfg.postsPerDayCap) {
    log.info(
      { perDay: cfg.postsPerDayCap, why },
      'proactive post cap reached for the day; staying quiet',
    );
    return 'post_capped';
  }
  if (!deps.rateLimiter.tryAcquire()) {
    log.warn({ perHour: cfg.claudeCallsPerHour }, 'rate-capped; skipping proactive response');
    return 'rate_capped';
  }

  log.info({ why, chatId: target.chatId }, 'proactive response warranted; composing');

  const res = await runInChatSession(
    { cfg, repos: deps.repos, botUsername: deps.botUsername },
    {
      chatId: target.chatId,
      prompt: buildProactivePrompt(messages, why, target.messageId, docs),
      model: cfg.claudeModelHeavy, // escalate: Haiku triaged, the heavy model actually speaks
      enableGoogle: true, // so a scheduling question can be answered from the owner's calendar
      runId: `${PROACTIVE_RUN_PREFIX}${randomUUID()}`,
      signal: deps.signal,
    },
  );

  if (!res.ok) {
    log.error({ error: res.error, why }, 'proactive response failed');
    return 'failed';
  }
  // The composer's own veto — it saw the full burst and judged it not worth interrupting.
  if (isSkipDecision(res.text)) {
    log.info({ why }, 'composer declined to speak (SKIP)');
    return 'skipped_by_composer';
  }

  // Composed but never transmitted — the engine answered in prose instead of calling the
  // skill. Deliver it, or the vault line below would claim he spoke when he didn't.
  if (!res.sent) {
    const text = (res.text ?? '').trim();
    if (!text) {
      log.warn({ why }, 'proactive turn sent nothing and returned no text — staying quiet');
      return 'failed';
    }
    if (!deps.api) {
      log.error({ why }, 'proactive composer did not send, and no api is wired to deliver it');
      return 'failed';
    }
    const delivered = await deliverReply(
      { cfg, repos: deps.repos, api: deps.api },
      {
        chatId: target.chatId,
        text,
        replyTo: target.messageId,
        reasoning: `fallback: proactive composer did not call send-message (${why})`,
        runId: res.runId,
      },
    );
    if (!delivered.ok) {
      log.error({ error: delivered.error, why }, 'proactive composer did not send, and the fallback send failed');
      return 'failed';
    }
    log.warn({ why, muted: delivered.muted }, 'proactive composer answered without sending; delivered its text');
  }

  // Record it in the VAULT, not just the posts table. A daily-review agent that reads the vault
  // but not this SQLite DB would otherwise be blind to everything the bot says in the channel,
  // and would re-raise questions it already answered.
  appendActivity(
    cfg.vaultPath,
    dateStr,
    [
      `- ${timeStr} — spoke up in the channel: ${neutraliseText(why)}`,
      `    - said: ${neutraliseText((res.text ?? '').trim().slice(0, 300))}`,
    ].join('\n'),
  );

  log.info({ costUsd: res.costUsd, text: res.text?.slice(0, 200) }, 'proactive response sent');
  return 'sent';
}
