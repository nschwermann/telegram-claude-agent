import { z } from 'zod';
import { taintedBy, type TaintSource } from '../../engine/runState.js';
import { DRAFT_TTL_S, draftPreview } from '../../listener/groupDrafts.js';
import { getProfile } from '../../profile.js';
import {
  auditSent,
  NeedsConfirmationError,
  resolveTargetChat,
  withRetry,
  type Ctx,
  type Flags,
} from '../context.js';

const schema = z.object({
  text: z.string().min(1, '--text is required'),
  replyTo: z.coerce.number().int().optional(),
});

type ParseMode = 'HTML' | 'MarkdownV2';

/** Send a message. The destination defaults to the run's chat (TELEGRAM_TARGET_CHAT); the model
 *  may pick another with `--to`, and resolveTargetChat checks it against the allowlist and the
 *  run's taint. A tainted DM run's group post becomes a held draft (holdForConfirmation). */
export async function sendMessage(flags: Flags, ctx: Ctx) {
  const { text, replyTo } = schema.parse({ text: flags.text, replyTo: flags['reply-to'] });
  const parseMode: ParseMode | undefined = flags.html === true ? 'HTML' : flags.markdown === true ? 'MarkdownV2' : undefined;
  let target: number;
  try {
    target = resolveTargetChat(ctx, flags.to);
  } catch (err) {
    if (err instanceof NeedsConfirmationError && ctx.cfg.targetChatId === ctx.cfg.dmChatId) {
      return holdForConfirmation(ctx, text, parseMode, err.sources);
    }
    throw err;
  }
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

/** A tainted DM run asked to post to the group. Store the exact text and show it to the owner
 *  ourselves, so what they approve is what was stored (the engine could show one text and
 *  store another). The listener posts it only if their next DM message is an explicit yes. */
async function holdForConfirmation(ctx: Ctx, text: string, parseMode: ParseMode | undefined, sources: TaintSource[]) {
  const dm = ctx.cfg.targetChatId;
  const draftId = ctx.repos.groupDrafts.create({ dm_chat_id: dm, text, parse_mode: parseMode ?? null, taint: sources });
  const preview = draftPreview(text, getProfile().teamName);
  try {
    if (ctx.cfg.muteSends) {
      ctx.repos.posts.insert({ type: 'reply', text: preview, reasoning: `MUTE_SENDS=true: suppressed (draft #${draftId})`, chat_id: dm });
    } else {
      // Plain text and no link preview: the owner sees exactly the characters that would post.
      await withRetry(() => ctx.api.sendMessage(dm, preview, { link_preview_options: { is_disabled: true } }));
      auditSent(ctx, { type: 'reply', text: preview, reasoning: `group draft #${draftId} awaiting confirmation`, chat_id: dm });
    }
  } catch (err) {
    // The owner never saw it, so a "yes" must not post it.
    ctx.repos.groupDrafts.transition(draftId, 'pending', 'discarded');
    throw err;
  }
  return {
    ok: false as const,
    needs_confirmation: true as const,
    draft_id: draftId,
    chat_id: dm,
    note:
      `Not posted. This turn's context holds outside content (${sources.join(', ')}), so the group post is held. ` +
      `The exact draft was just sent to ${getProfile().ownerName} in this DM; it posts to the group only if their ` +
      `next message is an explicit "yes" within ${DRAFT_TTL_S / 60} minutes. Do not repeat the draft or send it ` +
      'again; if you reply at all, one short line saying it is waiting on their yes.',
  };
}
