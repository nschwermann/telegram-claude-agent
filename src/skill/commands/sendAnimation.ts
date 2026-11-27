import { z } from 'zod';
import { taintedBy } from '../../engine/runState.js';
import { auditMuted, auditSent, resolveTargetChat, withRetry, type Ctx, type Flags } from '../context.js';

const schema = z.object({
  animation: z.string().min(1, '--animation is required (https URL or file_id)'),
  caption: z.string().optional(),
  replyTo: z.coerce.number().int().optional(),
});

/** A Telegram file_id is base64url; a URL (or `attach://`) always has other characters. */
const FILE_ID = /^[\w-]+$/;

/** Send a GIF/animation (by URL or file_id). The destination is chosen as for send-message. */
export async function sendAnimation(flags: Flags, ctx: Ctx) {
  const { animation, caption, replyTo } = schema.parse({
    animation: flags.animation,
    caption: flags.caption,
    replyTo: flags['reply-to'],
  });

  const target = resolveTargetChat(ctx, flags.to);

  // Telegram's servers fetch a URL animation, so a run that has read outside content could leak
  // a secret in the URL without anyone opening it. Such a run may send only a file_id.
  const tainted = taintedBy();
  if (tainted.length > 0 && !FILE_ID.test(animation)) {
    throw new Error(
      `this turn read outside content (${tainted.join(', ')}), so send-animation takes only a Telegram file_id, not a URL`,
    );
  }

  if (ctx.cfg.muteSends) {
    auditMuted(ctx, { type: 'gif', text: caption ?? animation, reasoning: 'MUTE_SENDS=true: suppressed', chat_id: target });
    return { ok: true as const, muted: true as const, chat_id: target };
  }

  const sent = await withRetry(() =>
    ctx.api.sendAnimation(target, animation, {
      ...(caption ? { caption } : {}),
      ...(replyTo ? { reply_parameters: { message_id: replyTo } } : {}),
    }),
  );

  const audited = auditSent(ctx, { type: 'gif', text: caption ?? animation, chat_id: target });
  return {
    ok: true as const,
    message_id: sent.message_id,
    chat_id: target,
    ...(audited ? {} : { audit_logged: false as const }),
  };
}
