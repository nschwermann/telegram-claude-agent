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
}

/** The audit trail for every outbound message — central to the "zero embarrassment"
 *  guardrail (PRD §5). */
export class PostsRepo {
  constructor(private readonly db: DB) {}

  insert(p: PostInput): number {
    const info = this.db
      .prepare(
        `INSERT INTO posts (run_id, type, text, confidence, reasoning, source_notes)
         VALUES (@run_id, @type, @text, @confidence, @reasoning, @source_notes)`,
      )
      .run({
        run_id: p.run_id ?? null,
        type: p.type,
        text: p.text ?? null,
        confidence: p.confidence ?? null,
        reasoning: p.reasoning ?? null,
        source_notes: p.source_notes ?? null,
      });
    return Number(info.lastInsertRowid);
  }
}
