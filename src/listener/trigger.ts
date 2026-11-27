// Reactive path: decide whether an incoming message warrants a reply, then drive
// claude -p -> telegram skill -> channel. Updates arriving here are already scoped to the
// allowlisted chats by the loop. Replies draw on channel context, files shared in the chat and
// Google reads (mail in the DM only). Group runs read the vault through the F10 gate
// (src/vault/readGate.ts, installed per run by engine/runClaude.ts).
//
// The poll loop never waits for the engine: enqueue() picks the triggers out of a batch and
// returns. Each chat has its own queue and worker, so the owner's DM never waits behind a group
// turn (or the reverse), while turns within a chat stay in order (they share one claude
// session). Triggers that queue up in a chat while its turn runs are answered together in the
// next turn: one engine run, one rate-limit token, a prompt that lists every message id.
//
// At-least-once: a trigger is marked handled (messages.handled_at) only when its turn is over,
// and the run id is stored on it before the run starts. A restart re-drives recent unhandled
// triggers, skipping any whose run already posted (src/listener/dispatch.ts).
import { randomUUID } from 'node:crypto';
import type { Message, Update } from 'grammy/types';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import type { RateLimiter } from '../engine/rateLimit.js';
import { buildQueuedTurnPrompt, type TurnMessage } from '../engine/prompts.js';
import { runInChatSession } from '../engine/session.js';
import { childLogger } from '../logger.js';
import { getProfile } from '../profile.js';
import type { Api } from '../telegram/client.js';
import { isSkipDecision } from '../engine/skip.js';
import { deliverReply } from '../telegram/deliver.js';
import { isFromOwnerDm } from './agentReplies.js';

const log = childLogger('trigger');

export interface TriggerDeps {
  cfg: AppConfig;
  repos: Repos;
  rateLimiter: RateLimiter;
  api: Api;
  botId?: number;
  botUsername?: string;
  /** Listener shutdown: no new turn starts, and a running one is killed. Its triggers stay
   *  unhandled, for the next start to re-drive. */
  signal?: AbortSignal;
}

/** Show a live "typing…" indicator in `chatId` while `fn` runs. Telegram's typing action
 *  lasts ~5s, so we re-send it periodically until the work completes. */
async function withTyping<T>(api: Api, chatId: number, fn: () => Promise<T>): Promise<T> {
  const ping = () => {
    void api.sendChatAction(chatId, 'typing').catch(() => {});
  };
  ping();
  const timer = setInterval(ping, 4500);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}

const GREETING = /(^|\b)(hi|hii+|hey|hey there|hello|helo|yo|gm|good morning|good day|morning|howdy|greetings|sup)(\b|$|!|,|\.)/i;

/** Cheap heuristic pre-filter: is this message addressed to Brokk / worth a reply? */
function hasAttachment(m: Message): boolean {
  return Boolean(m.document || (Array.isArray(m.photo) && m.photo.length > 0));
}

/** Attachments on a message, as the engine needs them (file_id + name + mime). */
function attachmentsOf(m: Message): { fileId: string; fileName: string | null; mime: string | null }[] {
  const out: { fileId: string; fileName: string | null; mime: string | null }[] = [];
  if (m.document) {
    out.push({ fileId: m.document.file_id, fileName: m.document.file_name ?? null, mime: m.document.mime_type ?? null });
  }
  if (Array.isArray(m.photo) && m.photo.length > 0) {
    out.push({ fileId: m.photo[m.photo.length - 1]!.file_id, fileName: 'photo.jpg', mime: 'image/jpeg' });
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Does `text` contain `word` as a whole word (not inside "brokkoli" or "@brokk_bot2")? */
function hasWord(text: string, word: string): boolean {
  if (!word) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRe(word)}(?![\\p{L}\\p{N}_])`, 'iu').test(text);
}

/** Is this message addressed to the bot / worth a reply? A cheap heuristic pre-filter. */
export function shouldRespond(update: Update, deps: Pick<TriggerDeps, 'botId' | 'botUsername'>): boolean {
  const m = update.message;
  if (!m) return false;
  // Never react to other bots or our own messages (avoids loops).
  if (m.from?.is_bot || (deps.botId !== undefined && m.from?.id === deps.botId)) return false;

  // Document/photo messages carry their text in `caption`, not `text`.
  const text = m.text ?? m.caption ?? '';
  if (!text && !hasAttachment(m)) return false; // nothing to act on (service messages etc.)

  // In a private DM, every message is addressed to the bot — always respond.
  if (m.chat.type === 'private') return true;

  const lower = text.toLowerCase();
  const uname = deps.botUsername?.toLowerCase();

  // Direct reply to one of the bot's messages.
  if (deps.botId !== undefined && m.reply_to_message?.from?.id === deps.botId) return true;
  // @-mention or name, as whole words.
  if (uname && hasWord(lower, `@${uname}`)) return true;
  if (hasWord(lower, getProfile().botName.toLowerCase())) return true;
  // Slash commands.
  const first = lower.split(/\s+/)[0] ?? '';
  if (first === '/ping' || first === '/start' || (uname && first === `/ping@${uname}`)) return true;
  // Greetings — only short/room greetings, so we don't butt into human conversations.
  if (GREETING.test(text) && text.trim().split(/\s+/).length <= 6) return true;

  return false;
}

function senderName(m: Message): string {
  return m.from?.username
    ? `@${m.from.username}`
    : [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ');
}


/** Who a forwarded message originally came from, or undefined if it isn't a forward. */
export function forwardSource(m: Message): string | undefined {
  const o = m.forward_origin;
  if (!o) return undefined;
  switch (o.type) {
    case 'user':
      return o.sender_user.username ? `@${o.sender_user.username}` : o.sender_user.first_name;
    case 'hidden_user':
      return o.sender_user_name;
    case 'chat':
      return o.sender_chat.title ?? 'a chat';
    case 'channel':
      return o.chat.title ?? 'a channel';
    default:
      return 'someone else';
  }
}

/** A trigger waiting for its turn: the message, and the update it came in (for handled_at). */
interface Queued {
  updateId: number;
  message: Message;
}

export interface ReactiveTrigger {
  /** Pick the triggers out of a batch and queue them per chat; returns at once. The rest of the
   *  batch is marked handled. */
  enqueue(updates: Update[]): void;
  /** Resolves when no turn is queued or running (after shutdown: when the running ones died). */
  idle(): Promise<void>;
}

/** Build the reactive trigger: a per-chat queue of engine turns, off the poll loop. */
export function makeReactiveTrigger(deps: TriggerDeps): ReactiveTrigger {
  const queues = new Map<number, { pending: Queued[]; running?: Promise<void> }>();

  const work = async (chatId: number): Promise<void> => {
    const q = queues.get(chatId)!;
    for (;;) {
      // Checked and cleared in one tick, so an enqueue can't land between "empty" and "stopped".
      if (q.pending.length === 0 || deps.signal?.aborted) {
        q.running = undefined;
        return;
      }
      const batch = q.pending.splice(0);
      try {
        await runTurn(deps, batch);
      } catch (err) {
        // runTurn handles engine failures itself; this is a bug or a DB error. Don't re-run
        // something that may have sent: mark it handled and keep the worker alive.
        log.error({ err: err instanceof Error ? err.stack : String(err), chatId }, 'reactive turn threw');
        markHandled(deps, batch);
      }
    }
  };

  return {
    enqueue(updates) {
      const notTriggers: number[] = [];
      for (const u of updates) {
        const m = u.message;
        if (!m || !shouldRespond(u, deps)) {
          notTriggers.push(u.update_id);
          continue;
        }
        let q = queues.get(m.chat.id);
        if (!q) queues.set(m.chat.id, (q = { pending: [] }));
        q.pending.push({ updateId: u.update_id, message: m });
      }
      if (notTriggers.length > 0) deps.repos.messages.markHandled(notTriggers);
      for (const [chatId, q] of queues) {
        if (q.pending.length > 0 && !q.running) q.running = work(chatId);
      }
    },
    async idle() {
      for (;;) {
        const running = [...queues.values()].map((q) => q.running).filter((p) => p !== undefined);
        if (running.length === 0) return;
        await Promise.all(running);
      }
    },
  };
}

function markHandled(deps: TriggerDeps, batch: Queued[]): void {
  deps.repos.messages.markHandled(batch.map((b) => b.updateId));
}

/** One engine turn answering every message in `batch` (one chat, oldest first). */
async function runTurn(deps: TriggerDeps, batch: Queued[]): Promise<void> {
  const msgs = batch.map((b) => b.message);
  const m = msgs.at(-1)!;
  const ids = msgs.map((x) => x.message_id);
  const chatId = m.chat.id;

  if (deps.cfg.mute) {
    log.info({ messageIds: ids }, 'MUTE on; skipping reactive reply');
    markHandled(deps, batch);
    return;
  }
  if (!deps.rateLimiter.tryAcquire()) {
    log.warn({ perHour: deps.cfg.claudeCallsPerHour, chatId, messageIds: ids }, 'rate-capped; not answering these messages');
    markHandled(deps, batch);
    return;
  }

  const isDm = m.chat.type === 'private';
  // In the DM every message is the owner's (the chat id is their user id); `every` keeps it
  // honest if that ever stops being true.
  const fromOwnerDm = msgs.every((x) => isFromOwnerDm(x, deps.cfg.telegramDmChatId));
  const turn: TurnMessage[] = msgs.map((x) => ({
    sender: senderName(x),
    text: x.text ?? x.caption ?? '',
    messageId: x.message_id,
    attachments: attachmentsOf(x),
    forwardedFrom: forwardSource(x),
  }));
  const forwarded = turn.some((t) => t.forwardedFrom !== undefined);

  // Stored before the run, so a restart can tell whether this run already answered.
  const runId = randomUUID();
  deps.repos.messages.setRunId(batch.map((b) => b.updateId), runId);
  log.info({ messageIds: ids, chatId, from: senderName(m), runId }, 'reactive trigger; invoking engine');

  const result = await runInChatSession(
    { cfg: deps.cfg, repos: deps.repos, botUsername: deps.botUsername },
    {
      chatId,
      prompt: buildQueuedTurnPrompt(turn, isDm, fromOwnerDm),
      model: deps.cfg.claudeModelHeavy, // Sonnet 5 for substantive replies
      enableGoogle: true, // Calendar/Gmail/Drive read, in group + DM
      // herdr agent controls: the owner's own DM only (chat id == their user id, sender too).
      enableAgents: fromOwnerDm,
      // `tap` may only send words from these messages, one tap each. A forwarded DM message is
      // someone else's text: the run starts tainted, so it can't tap or post to the group unconfirmed.
      triggerMessageIds: ids,
      turnTaint: isDm && forwarded ? ['forward'] : undefined,
      runId,
      signal: deps.signal,
      wrap: (fn) => withTyping(deps.api, chatId, fn),
    },
  );

  // Shut down mid-run: the child was killed. Leave the triggers unhandled for the re-drive,
  // which skips them if this run had already posted.
  if (deps.signal?.aborted) {
    log.info({ messageIds: ids, sent: result.sent }, 'shutdown during a reactive turn; left for re-drive');
    return;
  }
  markHandled(deps, batch);

  if (!result.ok) {
    log.error({ error: result.error, messageIds: ids }, 'engine reply failed');
    return;
  }

  // The engine was asked to speak via the skill, but nothing makes it. When it answers in
  // prose instead, its reply is sitting in `result.text` and the user is staring at silence
  // — so deliver it ourselves rather than logging a success nobody received.
  if (!result.sent) {
    const text = (result.text ?? '').trim();
    if (!text) {
      log.warn(
        { costUsd: result.costUsd, messageIds: ids, chatId },
        'engine turn sent nothing and returned no text — reply dropped',
      );
      return;
    }
    // Prose that is a decision not to speak, not a reply. Delivering it would post the
    // engine's own deliberation into the chat.
    if (isSkipDecision(text)) {
      log.info({ messageIds: ids, chatId }, 'engine declined to reply (SKIP)');
      return;
    }
    const delivered = await deliverReply(
      { cfg: deps.cfg, repos: deps.repos, api: deps.api },
      { chatId, text, replyTo: m.message_id, reasoning: 'fallback: engine did not call send-message', runId },
    );
    log[delivered.ok ? 'warn' : 'error'](
      { costUsd: result.costUsd, muted: delivered.muted, error: delivered.error, text: text.slice(0, 200) },
      delivered.ok
        ? 'engine answered without sending; delivered its text as the reply'
        : 'engine answered without sending, and the fallback send failed',
    );
    return;
  }

  log.info({ costUsd: result.costUsd, text: result.text?.slice(0, 200) }, 'engine reply sent');
}
