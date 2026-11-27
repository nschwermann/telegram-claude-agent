import type { DB } from '../index.js';
import { mergeTaint, type TaintSource } from '../../engine/runState.js';

export interface ChatSession {
  session_id: string;
  updated_at: number; // epoch ms
  /** Outside content this session has read (see engine/runState.ts). Empty when clean. */
  taint: TaintSource[];
}

const parseTaint = (s: string): TaintSource[] => (s ? (s.split(',') as TaintSource[]) : []);

/** Maps a Telegram chat to its ongoing `claude -p` session, so reactive replies resume the
 *  conversation (native context + compaction) instead of re-sending the transcript. */
export class ChatSessionsRepo {
  constructor(private readonly db: DB) {}

  get(chatId: number): ChatSession | undefined {
    const row = this.db
      .prepare('SELECT session_id, updated_at, taint FROM chat_sessions WHERE chat_id = ?')
      .get(chatId) as { session_id: string; updated_at: number; taint: string } | undefined;
    return row && { ...row, taint: parseTaint(row.taint) };
  }

  /** Point the chat at `sessionId`. `taint` replaces the stored taint: the caller passes the
   *  merged taint of a resumed session, or only the new run's for a fresh one. */
  set(chatId: number, sessionId: string, updatedAt: number, taint: readonly string[] = []): void {
    this.db
      .prepare(
        `INSERT INTO chat_sessions (chat_id, session_id, updated_at, taint)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET session_id = excluded.session_id,
           updated_at = excluded.updated_at, taint = excluded.taint`,
      )
      .run(chatId, sessionId, updatedAt, mergeTaint(taint).join(','));
  }

  clear(chatId: number): void {
    this.db.prepare('DELETE FROM chat_sessions WHERE chat_id = ?').run(chatId);
  }
}
