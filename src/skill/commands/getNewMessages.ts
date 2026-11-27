import { z } from 'zod';
import { isForwarded } from '../../db/repos/messages.js';
import { markTainted } from '../../engine/runState.js';
import type { Ctx, Flags } from '../context.js';

const schema = z.object({
  since: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(100).default(100),
  chat: z.enum(['current', 'group']).default('current'),
});

interface Attachment {
  file_id: string;
  file_name: string | null;
  mime: string | null;
}

/** Pull document/photo attachment metadata out of the stored raw update. */
function attachmentsFromRaw(raw: string | null): Attachment[] {
  if (!raw) return [];
  try {
    const msg = (JSON.parse(raw) as { message?: Record<string, unknown> }).message ?? {};
    const out: Attachment[] = [];
    const doc = msg.document as { file_id: string; file_name?: string; mime_type?: string } | undefined;
    if (doc?.file_id) out.push({ file_id: doc.file_id, file_name: doc.file_name ?? null, mime: doc.mime_type ?? null });
    const photo = msg.photo as { file_id: string }[] | undefined;
    if (Array.isArray(photo) && photo.length > 0) {
      out.push({ file_id: photo[photo.length - 1]!.file_id, file_name: 'photo.jpg', mime: 'image/jpeg' });
    }
    return out;
  } catch {
    return [];
  }
}

/** Read new messages from the SQLite cache the listener populates. NEVER calls
 *  getUpdates — that would fight the listener for the long-poll offset. Includes any file
 *  attachments (use read-file --file-id to read them).
 *
 *  Scoped to the chat this run answers: a group run never sees the owner's DM. A DM run may
 *  look at the group with `--chat group` (the owner is in it). For a DM run, group messages and
 *  forwards are other people's text: reading them taints the run (engine/runState.ts). */
export async function getNewMessages(flags: Flags, ctx: Ctx) {
  const { since, limit, chat } = schema.parse({ since: flags.since, limit: flags.limit, chat: flags.chat });
  const run = ctx.cfg.targetChatId;
  const isDmRun = ctx.cfg.dmChatId !== undefined && run === ctx.cfg.dmChatId;
  if (chat === 'group' && !isDmRun && run !== ctx.cfg.chatId) {
    throw new Error('--chat group is only available from the owner\'s DM');
  }
  const chatId = chat === 'group' ? ctx.cfg.chatId : run;

  if (isDmRun && chat === 'group') markTainted('group-messages');
  const rows = ctx.repos.messages.getSinceWithRawInChats(since, [chatId], limit);
  if (isDmRun && rows.some((m) => isForwarded(m.raw))) markTainted('forward');
  const messages = rows.map((m) => {
    const attachments = attachmentsFromRaw(m.raw);
    return {
      update_id: m.update_id,
      message_id: m.message_id,
      from: m.from_user,
      ts: m.ts,
      text: m.text,
      reply_to: m.reply_to,
      entities: m.entities ? (JSON.parse(m.entities) as unknown) : null,
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  });

  const lastRow = rows.at(-1);
  return {
    chat_id: chatId,
    messages,
    count: messages.length,
    max_update_id: lastRow ? lastRow.update_id : since,
  };
}
