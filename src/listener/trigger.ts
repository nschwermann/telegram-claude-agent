// Reactive path: decide whether an incoming message warrants a reply, then drive
// claude -p -> telegram skill -> channel. Updates arriving here are already scoped to the
// configured group by the loop. The engine has no file-read tools, so replies can draw on
// channel context + persona only — never vault content (that gated path is Sprint 2.6).
import type { Message, Update } from 'grammy/types';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import { runClaude, type EngineResult } from '../engine/runClaude.js';
import type { RateLimiter } from '../engine/rateLimit.js';
import { buildTurnPrompt, personaSystemPrompt } from '../engine/prompts.js';
import { childLogger } from '../logger.js';
import type { Api } from '../telegram/client.js';

const log = childLogger('trigger');

// Resume a chat's session if it was active within this window; otherwise start fresh so a
// brand-new day/topic doesn't drag along stale context (compaction handles length within it).
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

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
function shouldRespond(update: Update, deps: TriggerDeps): boolean {
  const m = update.message;
  if (!m?.text) return false;
  // Never react to other bots or our own messages (avoids loops).
  if (m.from?.is_bot || (deps.botId !== undefined && m.from?.id === deps.botId)) return false;

  // In a private DM, every message is addressed to the bot — always respond.
  if (m.chat.type === 'private') return true;

  const text = m.text;
  const lower = text.toLowerCase();
  const uname = deps.botUsername?.toLowerCase();

  // Direct reply to one of the bot's messages.
  if (deps.botId !== undefined && m.reply_to_message?.from?.id === deps.botId) return true;
  // @-mention or name.
  if (uname && lower.includes(`@${uname}`)) return true;
  if (lower.includes('brokk')) return true;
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
    log.info({ messageId: m.message_id, chatId, from: senderName(m) }, 'reactive trigger; invoking engine');

    // Resume this chat's claude -p session for native conversation memory + compaction; the
    // durable persona/rules are set as the system prompt only when a fresh session starts.
    const prior = deps.repos.chatSessions.get(chatId);
    const resumeId =
      prior && Date.now() - prior.updated_at < SESSION_TTL_MS ? prior.session_id : undefined;

    const run = (resume?: string): Promise<EngineResult> =>
      withTyping(deps.api, chatId, () =>
        runClaude(deps.cfg, {
          prompt: buildTurnPrompt(senderName(m), m.text ?? '', m.message_id, isDm),
          // Persona only on a fresh session; on resume it's already in the session history.
          systemPrompt: resume ? undefined : personaSystemPrompt(deps.botUsername),
          model: deps.cfg.claudeModelHeavy, // Sonnet 5 for substantive replies
          targetChatId: chatId,
          enableGoogle: true, // Calendar/Gmail/Drive read, in group + DM
          resumeSessionId: resume,
        }),
      );

    let result = await run(resumeId);
    // If resuming failed (e.g. the session was pruned), drop it and retry fresh once.
    if (!result.ok && resumeId) {
      log.warn({ error: result.error }, 'resume failed; retrying with a fresh session');
      deps.repos.chatSessions.clear(chatId);
      result = await run(undefined);
    }

    deps.repos.checkpoint.setLastRunAt(Date.now());
    if (result.ok) {
      if (result.sessionId) deps.repos.chatSessions.set(chatId, result.sessionId, Date.now());
      log.info(
        { costUsd: result.costUsd, resumed: Boolean(resumeId), text: result.text?.slice(0, 200) },
        'engine reply ok',
      );
    } else {
      log.error({ error: result.error }, 'engine reply failed');
    }
  };
}
