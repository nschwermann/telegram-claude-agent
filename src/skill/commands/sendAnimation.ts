import { z } from 'zod';
import { resolveTargetChat, withRetry, type Ctx, type Flags } from '../context.js';

const schema = z.object({
  animation: z.string().min(1, '--animation is required (https URL or file_id)'),
  caption: z.string().optional(),
  replyTo: z.coerce.number().int().optional(),
});

/** Send a GIF/animation (by URL or file_id) to the FF group. Sprint-4 surface, but
 *  functional. chat_id is pinned to env, same as send-message. */
export async function sendAnimation(flags: Flags, ctx: Ctx) {
  const { animation, caption, replyTo } = schema.parse({
    animation: flags.animation,
    caption: flags.caption,
    replyTo: flags['reply-to'],
  });

  const target = resolveTargetChat(ctx);

  if (ctx.cfg.muteSends) {
    ctx.repos.posts.insert({ type: 'gif', text: caption ?? animation, reasoning: 'MUTE_SENDS=true: suppressed' });
    return { ok: true as const, muted: true as const };
  }

  const sent = await withRetry(() =>
    ctx.api.sendAnimation(target, animation, {
      ...(caption ? { caption } : {}),
      ...(replyTo ? { reply_parameters: { message_id: replyTo } } : {}),
    }),
  );

  ctx.repos.posts.insert({ type: 'gif', text: caption ?? animation });
  return { ok: true as const, message_id: sent.message_id };
}
