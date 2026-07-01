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
