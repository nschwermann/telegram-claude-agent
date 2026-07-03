import type { DB } from '../index.js';

export type NoteKind = 'decision' | 'action' | 'doc' | 'log' | 'inbox';

export interface NoteWrittenInput {
  path: string;
  kind: NoteKind;
  source_message_id?: number | null;
}

/** Records vault writes. Stub for Phase 1; the capture writers in Sprint 2 use it. */
export class NotesWrittenRepo {
  constructor(private readonly db: DB) {}

  insert(n: NoteWrittenInput): number {
    const info = this.db
      .prepare(
        `INSERT INTO notes_written (path, kind, source_message_id)
         VALUES (@path, @kind, @source_message_id)`,
      )
      .run({ path: n.path, kind: n.kind, source_message_id: n.source_message_id ?? null });
    return Number(info.lastInsertRowid);
  }
}
