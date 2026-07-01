import { z } from 'zod';
import { resolveTargetChat, withRetry, type Ctx, type Flags } from '../context.js';

const schema = z.object({
  text: z.string().min(1, '--text is required'),
  replyTo: z.coerce.number().int().optional(),
});

/** Send a message. The destination chat is fixed per-invocation by the engine
 *  (TELEGRAM_TARGET_CHAT) and validated against the allowlist — NOT a model-chosen flag. */
export async function sendMessage(flags: Flags, ctx: Ctx) {
  const { text, replyTo } = schema.parse({ text: flags.text, replyTo: flags['reply-to'] });
  const parseMode = flags.html === true ? 'HTML' : flags.markdown === true ? 'MarkdownV2' : undefined;
  const target = resolveTargetChat(ctx, flags.to);

  // MUTE_SENDS: log to the audit trail but do not actually send.
  if (ctx.cfg.muteSends) {
    ctx.repos.posts.insert({ type: 'reply', text, reasoning: 'MUTE_SENDS=true: suppressed', chat_id: target });
    return { ok: true as const, muted: true as const, chat_id: target };
  }

  const sent = await withRetry(() =>
    ctx.api.sendMessage(target, text, {
      ...(replyTo ? { reply_parameters: { message_id: replyTo } } : {}),
      ...(parseMode ? { parse_mode: parseMode } : {}),
    }),
  );

  ctx.repos.posts.insert({ type: 'reply', text, chat_id: target });
  return { ok: true as const, message_id: sent.message_id, ts: sent.date, chat_id: target };
}
