import { z } from 'zod';
import { withRetry, type Ctx, type Flags } from '../context.js';

const schema = z.object({
  text: z.string().min(1, '--text is required'),
  replyTo: z.coerce.number().int().optional(),
});

/** Send a message to the FF group. chat_id is read from env (ctx.cfg.chatId), NOT a
 *  flag — the engine can only ever post to the configured group (pre-stages F10). */
export async function sendMessage(flags: Flags, ctx: Ctx) {
  const { text, replyTo } = schema.parse({ text: flags.text, replyTo: flags['reply-to'] });
  const parseMode = flags.html === true ? 'HTML' : flags.markdown === true ? 'MarkdownV2' : undefined;

  // MUTE_SENDS: log to the audit trail but do not actually send.
  if (ctx.cfg.muteSends) {
    ctx.repos.posts.insert({ type: 'reply', text, reasoning: 'MUTE_SENDS=true: suppressed' });
    return { ok: true as const, muted: true as const };
  }

  const sent = await withRetry(() =>
    ctx.api.sendMessage(ctx.cfg.chatId, text, {
      ...(replyTo ? { reply_parameters: { message_id: replyTo } } : {}),
      ...(parseMode ? { parse_mode: parseMode } : {}),
    }),
  );

  ctx.repos.posts.insert({ type: 'reply', text });
  return { ok: true as const, message_id: sent.message_id, ts: sent.date };
}
