import { z } from 'zod';
import { taintedBy } from '../../engine/runState.js';
import { auditSent, resolveTargetChat, withRetry, type Ctx, type Flags } from '../context.js';

const schema = z.object({
  text: z.string().min(1, '--text is required'),
  replyTo: z.coerce.number().int().optional(),
});

/** Send a message. The destination defaults to the run's chat (TELEGRAM_TARGET_CHAT); the model
 *  may pick another with `--to`, and resolveTargetChat checks it against the allowlist and the
 *  run's taint. */
export async function sendMessage(flags: Flags, ctx: Ctx) {
  const { text, replyTo } = schema.parse({ text: flags.text, replyTo: flags['reply-to'] });
  const parseMode = flags.html === true ? 'HTML' : flags.markdown === true ? 'MarkdownV2' : undefined;
  const target = resolveTargetChat(ctx, flags.to);
  // A run that has read outside content may have been told to put a secret in a URL. With a
  // link preview Telegram's servers fetch that URL, so the secret leaves without anyone clicking.
  const noPreview = taintedBy().length > 0;

  // MUTE_SENDS: log to the audit trail but do not actually send.
  if (ctx.cfg.muteSends) {
    ctx.repos.posts.insert({ type: 'reply', text, reasoning: 'MUTE_SENDS=true: suppressed', chat_id: target });
    return { ok: true as const, muted: true as const, chat_id: target };
  }

  const sent = await withRetry(() =>
    ctx.api.sendMessage(target, text, {
      ...(replyTo ? { reply_parameters: { message_id: replyTo } } : {}),
      ...(parseMode ? { parse_mode: parseMode } : {}),
      ...(noPreview ? { link_preview_options: { is_disabled: true } } : {}),
    }),
  );

  const audited = auditSent(ctx, { type: 'reply', text, chat_id: target });
  return {
    ok: true as const,
    message_id: sent.message_id,
    ts: sent.date,
    chat_id: target,
    ...(audited ? {} : { audit_logged: false as const }),
  };
}
