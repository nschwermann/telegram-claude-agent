import type { DB } from '../index.js';

export type ReviewKind = 'doc-to-review' | 'withheld-insight' | 'open-question' | 'maybe-action';
export type ReviewStatus = 'unread' | 'cleared';

export interface ReviewItemInput {
  kind: ReviewKind;
  summary?: string | null;
  link?: string | null;
  reason_not_posted?: string | null;
}

export interface ReviewItemRow extends ReviewItemInput {
  id: number;
  status: ReviewStatus;
  ts: number;
}

/** Structured store for the "For the owner — review queue". Not used yet: the capture path
 *  writes the queue straight into the Foreman's Log note (src/vault/writer.ts). */
export class ReviewItemsRepo {
  constructor(private readonly db: DB) {}

  insert(r: ReviewItemInput): number {
    const info = this.db
      .prepare(
        `INSERT INTO review_items (kind, summary, link, reason_not_posted)
         VALUES (@kind, @summary, @link, @reason_not_posted)`,
      )
      .run({
        kind: r.kind,
        summary: r.summary ?? null,
        link: r.link ?? null,
        reason_not_posted: r.reason_not_posted ?? null,
      });
    return Number(info.lastInsertRowid);
  }

  listUnread(): ReviewItemRow[] {
    return this.db
      .prepare(`SELECT * FROM review_items WHERE status = 'unread' ORDER BY ts ASC`)
      .all() as ReviewItemRow[];
  }

  markCleared(id: number): void {
    this.db.prepare(`UPDATE review_items SET status = 'cleared' WHERE id = ?`).run(id);
  }
}
