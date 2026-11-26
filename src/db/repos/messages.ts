import type { DB } from '../index.js';

export interface MessageRow {
  update_id: number;
  message_id: number;
  chat_id: number;
  from_user: string | null;
  from_id: number | null;
  ts: number;
  text: string | null;
  reply_to: number | null;
  entities: string | null; // JSON array of MessageEntity
  raw: string | null; // full update JSON
}

/** Shape returned to the engine (the skill's get-new-messages) — no raw blob. */
export type MessageView = Omit<MessageRow, 'raw'>;

/** Same, but keeps `raw` so the caller can extract attachment metadata. */
export type MessageWithRaw = MessageView & { raw: string | null };

export class MessagesRepo {
  constructor(private readonly db: DB) {}

  /** Crash-safe dedup: the update_id PK + INSERT OR IGNORE means a re-processed batch
   *  never double-stores. */
  insertOrIgnore(m: MessageRow): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO messages
           (update_id, message_id, chat_id, from_user, from_id, ts, text, reply_to, entities, raw)
         VALUES
           (@update_id, @message_id, @chat_id, @from_user, @from_id, @ts, @text, @reply_to, @entities, @raw)`,
      )
      .run(m);
  }

  getSince(sinceUpdateId: number, limit = 100): MessageView[] {
    return this.db
      .prepare(
        `SELECT update_id, message_id, chat_id, from_user, from_id, ts, text, reply_to, entities
           FROM messages
          WHERE update_id > ?
          ORDER BY update_id ASC
          LIMIT ?`,
      )
      .all(sinceUpdateId, limit) as MessageView[];
  }

  /** Like getSince but includes `raw`, so the engine surface can pull out attachment
   *  (document/photo) metadata. */
  getSinceWithRaw(sinceUpdateId: number, limit = 100): MessageWithRaw[] {
    return this.db
      .prepare(
        `SELECT update_id, message_id, chat_id, from_user, from_id, ts, text, reply_to, entities, raw
           FROM messages
          WHERE update_id > ?
          ORDER BY update_id ASC
          LIMIT ?`,
      )
      .all(sinceUpdateId, limit) as MessageWithRaw[];
  }

  /** getSinceWithRaw, limited to the given chats (a run only sees the chats it may). */
  getSinceWithRawInChats(sinceUpdateId: number, chatIds: number[], limit = 100): MessageWithRaw[] {
    if (chatIds.length === 0) return [];
    const marks = chatIds.map(() => '?').join(', ');
    return this.db
      .prepare(
        `SELECT update_id, message_id, chat_id, from_user, from_id, ts, text, reply_to, entities, raw
           FROM messages
          WHERE update_id > ? AND chat_id IN (${marks})
          ORDER BY update_id ASC
          LIMIT ?`,
      )
      .all(sinceUpdateId, ...chatIds, limit) as MessageWithRaw[];
  }

  /** The owner's own recent words in their DM: messages they typed (not forwarded), newest
   *  first, within `windowS`. Code that acts on "what the owner asked" checks against these. */
  ownerRecentTexts(dmChatId: number, nowS: number, windowS = 30 * 60, limit = 8): string[] {
    const rows = this.db
      .prepare(
        `SELECT text, raw FROM messages
          WHERE chat_id = ? AND from_id = ? AND ts >= ? AND text IS NOT NULL
          ORDER BY update_id DESC LIMIT ?`,
      )
      .all(dmChatId, dmChatId, nowS - windowS, limit) as { text: string; raw: string | null }[];
    return rows.filter((r) => !isForwarded(r.raw)).map((r) => r.text);
  }

  /** Recent incoming messages for one chat (for conversation history), oldest→newest. */
  getRecentByChat(chatId: number, limit = 12): MessageView[] {
    const rows = this.db
      .prepare(
        `SELECT update_id, message_id, chat_id, from_user, from_id, ts, text, reply_to, entities
           FROM messages WHERE chat_id = ? ORDER BY update_id DESC LIMIT ?`,
      )
      .all(chatId, limit) as MessageView[];
    return rows.reverse();
  }

  maxUpdateId(): number {
    const row = this.db.prepare('SELECT MAX(update_id) AS m FROM messages').get() as {
      m: number | null;
    };
    return row.m ?? 0;
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS c FROM messages').get() as { c: number };
    return row.c;
  }
}

/** Did this stored update carry a forwarded message? Forwarded text is someone else's words. */
export function isForwarded(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const m = (JSON.parse(raw) as { message?: Record<string, unknown> }).message ?? {};
    return m.forward_origin !== undefined || m.forward_from !== undefined || m.forward_date !== undefined;
  } catch {
    return true; // unreadable: don't treat it as the owner's own words
  }
}
