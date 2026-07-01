import type { DB } from '../index.js';

export type PostType = 'insight' | 'question' | 'digest' | 'gif' | 'reply' | 'ping';

export interface PostInput {
  run_id?: string | null;
  type: PostType;
  text?: string | null;
  confidence?: number | null;
  reasoning?: string | null;
  /** JSON array of vault note paths behind the post (Sprint 2+). */
  source_notes?: string | null;
  /** Chat the message was sent to (null when muted/not sent). */
  chat_id?: number | null;
}

export interface OutgoingRow {
  text: string | null;
  ts: number;
}

/** The audit trail for every outbound message — central to the "zero embarrassment"
 *  guardrail (PRD §5). */
export class PostsRepo {
  constructor(private readonly db: DB) {}

  insert(p: PostInput): number {
    const info = this.db
      .prepare(
        `INSERT INTO posts (run_id, type, text, confidence, reasoning, source_notes, chat_id)
         VALUES (@run_id, @type, @text, @confidence, @reasoning, @source_notes, @chat_id)`,
      )
      .run({
        run_id: p.run_id ?? null,
        type: p.type,
        text: p.text ?? null,
        confidence: p.confidence ?? null,
        reasoning: p.reasoning ?? null,
        source_notes: p.source_notes ?? null,
        chat_id: p.chat_id ?? null,
      });
    return Number(info.lastInsertRowid);
  }

  /** Brokk's recent outgoing messages to a chat (for conversation history). */
  getRecentByChat(chatId: number, limit = 10): OutgoingRow[] {
    return this.db
      .prepare(
        `SELECT text, ts FROM posts WHERE chat_id = ? AND text IS NOT NULL ORDER BY post_id DESC LIMIT ?`,
      )
      .all(chatId, limit) as OutgoingRow[];
  }
}
