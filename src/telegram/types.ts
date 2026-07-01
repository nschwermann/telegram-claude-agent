import type { Update } from 'grammy/types';
import type { MessageRow } from '../db/repos/messages.js';

/** Map a Telegram Update to a durable messages-cache row. Returns null for updates we
 *  don't persist in Phase 1 (anything that isn't a message — edits, joins, etc.). */
export function updateToMessageRow(update: Update): MessageRow | null {
  const msg = update.message;
  if (!msg) return null;

  const text = msg.text ?? msg.caption ?? null;
  const entities = msg.entities ?? msg.caption_entities ?? null;

  return {
    update_id: update.update_id,
    message_id: msg.message_id,
    chat_id: msg.chat.id,
    from_user: msg.from?.username ?? msg.from?.first_name ?? null,
    from_id: msg.from?.id ?? null,
    ts: msg.date,
    text,
    reply_to: msg.reply_to_message?.message_id ?? null,
    entities: entities ? JSON.stringify(entities) : null,
    raw: JSON.stringify(update),
  };
}
