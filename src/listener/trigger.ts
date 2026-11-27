// Reactive path: decide whether an incoming message warrants a reply, then drive
// claude -p -> telegram skill -> channel. Updates arriving here are already scoped to the
// configured group by the loop. Replies draw on channel context, files shared in the chat and
// Google reads (mail in the DM only). Group runs read the vault through the F10 gate
// (src/vault/readGate.ts, installed per run by engine/runClaude.ts).
import type { Message, Update } from 'grammy/types';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import type { RateLimiter } from '../engine/rateLimit.js';
import { buildTurnPrompt } from '../engine/prompts.js';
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

function shouldRespond(update: Update, deps: TriggerDeps): boolean {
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
  // @-mention or name.
  if (uname && lower.includes(`@${uname}`)) return true;
  if (lower.includes(getProfile().botName.toLowerCase())) return true;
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

/** Build the onUpdates handler for runLoop. Responds to at most one message per batch. */
export function makeReactiveTrigger(deps: TriggerDeps) {
  return async function onUpdates(updates: Update[]): Promise<void> {
    const target = updates.filter((u) => shouldRespond(u, deps)).at(-1);
    const m = target?.message;
    if (!m) return;

    if (deps.cfg.mute) {
      log.info({ messageId: m.message_id }, 'MUTE on; skipping reactive reply');
      return;
    }
    if (!deps.rateLimiter.tryAcquire()) {
      log.warn({ perHour: deps.cfg.claudeCallsPerHour }, 'rate-capped; skipping reply');
      return;
    }

    const chatId = m.chat.id;
    const isDm = m.chat.type === 'private';
    const fromOwnerDm = isFromOwnerDm(m, deps.cfg.telegramDmChatId);
    log.info({ messageId: m.message_id, chatId, from: senderName(m) }, 'reactive trigger; invoking engine');

    const msgText = m.text ?? m.caption ?? '';
    const attachments = attachmentsOf(m);
    const forwardedFrom = forwardSource(m);

    const result = await runInChatSession(
      { cfg: deps.cfg, repos: deps.repos, botUsername: deps.botUsername },
      {
        chatId,
        prompt: buildTurnPrompt(
          senderName(m),
          msgText,
          m.message_id,
          isDm,
          attachments,
          fromOwnerDm,
          forwardedFrom,
        ),
        model: deps.cfg.claudeModelHeavy, // Sonnet 5 for substantive replies
        enableGoogle: true, // Calendar/Gmail/Drive read, in group + DM
        // herdr agent controls: the owner's own DM only (chat id == their user id, sender too).
        enableAgents: fromOwnerDm,
        // `tap` may only send words from this message. A forwarded DM message is someone else's
        // text: the run starts tainted, so it can't tap or post to the group unconfirmed.
        triggerMessageId: m.message_id,
        turnTaint: isDm && forwardedFrom !== undefined ? ['forward'] : undefined,
        wrap: (fn) => withTyping(deps.api, chatId, fn),
      },
    );

    if (!result.ok) {
      log.error({ error: result.error }, 'engine reply failed');
      return;
    }

    // The engine was asked to speak via the skill, but nothing makes it. When it answers in
    // prose instead, its reply is sitting in `result.text` and the user is staring at silence
    // — so deliver it ourselves rather than logging a success nobody received.
    if (!result.sent) {
      const text = (result.text ?? '').trim();
      if (!text) {
        log.warn(
          { costUsd: result.costUsd, messageId: m.message_id, chatId },
          'engine turn sent nothing and returned no text — reply dropped',
        );
        return;
      }
      // Prose that is a decision not to speak, not a reply. Delivering it would post the
      // engine's own deliberation into the chat.
      if (isSkipDecision(text)) {
        log.info({ messageId: m.message_id, chatId }, 'engine declined to reply (SKIP)');
        return;
      }
      const delivered = await deliverReply(
        { cfg: deps.cfg, repos: deps.repos, api: deps.api },
        { chatId, text, replyTo: m.message_id, reasoning: 'fallback: engine did not call send-message' },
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
  };
}
