import type { DB } from '../index.js';

export interface DocumentRow {
  file_id: string;
  file_name: string | null;
  mime: string | null;
  sha: string | null;
  local_path: string | null;
  summary_path: string | null;
  bytes: number | null;
}

export class DocumentsRepo {
  constructor(private readonly db: DB) {}

  upsert(d: DocumentRow): void {
    this.db
      .prepare(
        `INSERT INTO documents (file_id, file_name, mime, sha, local_path, summary_path, bytes)
         VALUES (@file_id, @file_name, @mime, @sha, @local_path, @summary_path, @bytes)
         ON CONFLICT(file_id) DO UPDATE SET
           file_name    = excluded.file_name,
           mime         = excluded.mime,
           sha          = excluded.sha,
           local_path   = excluded.local_path,
           summary_path = excluded.summary_path,
           bytes        = excluded.bytes`,
      )
      .run(d);
  }

  getByFileId(fileId: string): DocumentRow | undefined {
    return this.db
      .prepare(
        'SELECT file_id, file_name, mime, sha, local_path, summary_path, bytes FROM documents WHERE file_id = ?',
      )
      .get(fileId) as DocumentRow | undefined;
  }
}
