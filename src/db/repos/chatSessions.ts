import type { DB } from '../index.js';

export interface ChatSession {
  session_id: string;
  updated_at: number; // epoch ms
}

/** Maps a Telegram chat to its ongoing `claude -p` session, so reactive replies resume the
 *  conversation (native context + compaction) instead of re-sending the transcript. */
export class ChatSessionsRepo {
  constructor(private readonly db: DB) {}

  get(chatId: number): ChatSession | undefined {
    return this.db
      .prepare('SELECT session_id, updated_at FROM chat_sessions WHERE chat_id = ?')
      .get(chatId) as ChatSession | undefined;
  }

  set(chatId: number, sessionId: string, updatedAt: number): void {
    this.db
      .prepare(
        `INSERT INTO chat_sessions (chat_id, session_id, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET session_id = excluded.session_id, updated_at = excluded.updated_at`,
      )
      .run(chatId, sessionId, updatedAt);
  }

  clear(chatId: number): void {
    this.db.prepare('DELETE FROM chat_sessions WHERE chat_id = ?').run(chatId);
  }
}
