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

/** A message the listener has not finished with (see markHandled). */
export interface UnhandledRow {
  update_id: number;
  chat_id: number;
  ts: number;
  raw: string | null;
  run_id: string | null;
}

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

  /** The listener is done with these updates (relayed, confirmed a draft, answered, or not a
   *  trigger). Until then a message is re-driven at startup (src/listener/dispatch.ts). */
  markHandled(updateIds: readonly number[]): void {
    const stmt = this.db.prepare('UPDATE messages SET handled_at = unixepoch() WHERE update_id = ? AND handled_at IS NULL');
    this.db.transaction(() => {
      for (const id of updateIds) stmt.run(id);
    })();
  }

  /** Record the engine run that answers these updates, before it starts. */
  setRunId(updateIds: readonly number[], runId: string): void {
    const stmt = this.db.prepare('UPDATE messages SET run_id = ? WHERE update_id = ?');
    this.db.transaction(() => {
      for (const id of updateIds) stmt.run(runId, id);
    })();
  }

  /** Messages the listener ingested but never finished with, oldest first. */
  unhandled(): UnhandledRow[] {
    return this.db
      .prepare(
        `SELECT update_id, chat_id, ts, raw, run_id FROM messages
          WHERE handled_at IS NULL ORDER BY update_id ASC`,
      )
      .all() as UnhandledRow[];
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

  /** The text of one message the owner typed in their DM (not a forward), or undefined. A tap
   *  checks its words against the message that triggered the run, and nothing else. */
  ownerText(dmChatId: number, messageId: number): string | undefined {
    const row = this.db
      .prepare(
        `SELECT text, raw FROM messages
          WHERE chat_id = ? AND from_id = ? AND message_id = ? AND text IS NOT NULL
          ORDER BY update_id DESC LIMIT 1`,
      )
      .get(dmChatId, dmChatId, messageId) as { text: string; raw: string | null } | undefined;
    return row && !isForwarded(row.raw) ? row.text : undefined;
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
