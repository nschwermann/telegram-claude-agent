import { z } from 'zod';
import type { Ctx, Flags } from '../context.js';

const schema = z.object({
  since: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(100).default(100),
});

/** Read new messages from the SQLite cache the listener populates. NEVER calls
 *  getUpdates — that would fight the listener for the long-poll offset. */
export async function getNewMessages(flags: Flags, ctx: Ctx) {
  const { since, limit } = schema.parse({ since: flags.since, limit: flags.limit });

  const rows = ctx.repos.messages.getSince(since, limit);
  const messages = rows.map((m) => ({
    update_id: m.update_id,
    message_id: m.message_id,
    from: m.from_user,
    ts: m.ts,
    text: m.text,
    reply_to: m.reply_to,
    entities: m.entities ? (JSON.parse(m.entities) as unknown) : null,
  }));

  const lastRow = rows.at(-1);
  return {
    messages,
    count: messages.length,
    max_update_id: lastRow ? lastRow.update_id : since,
  };
}
