import type { DB } from '../index.js';

export interface Checkpoint {
  last_update_id: number;
  last_run_at: number | null;
  last_digest_at: number | null;
}

export class CheckpointRepo {
  constructor(private readonly db: DB) {}

  get(): Checkpoint {
    const row = this.db
      .prepare('SELECT last_update_id, last_run_at, last_digest_at FROM checkpoint WHERE id = 1')
      .get() as Checkpoint | undefined;
    return row ?? { last_update_id: 0, last_run_at: null, last_digest_at: null };
  }

  /** Monotonic advance — never moves the ingest cursor backwards. */
  advanceUpdateId(updateId: number): void {
    this.db
      .prepare('UPDATE checkpoint SET last_update_id = ? WHERE id = 1 AND ? > last_update_id')
      .run(updateId, updateId);
  }

  setLastRunAt(tsMs: number): void {
    this.db.prepare('UPDATE checkpoint SET last_run_at = ? WHERE id = 1').run(tsMs);
  }

  setLastDigestAt(tsMs: number): void {
    this.db.prepare('UPDATE checkpoint SET last_digest_at = ? WHERE id = 1').run(tsMs);
  }
}
