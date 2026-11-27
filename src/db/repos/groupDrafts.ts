import type { DB } from '../index.js';

export interface GroupDraft {
  id: number;
  dm_chat_id: number;
  text: string;
  parse_mode: 'HTML' | 'MarkdownV2' | null;
  taint: string;
  status: 'pending' | 'posting' | 'posted' | 'discarded' | 'expired' | 'failed';
  created_at: number; // epoch s
}

/** Group posts held for the owner's "yes" (see listener/groupDrafts.ts). At most one draft per
 *  DM is pending: a new one discards the old. */
export class GroupDraftsRepo {
  constructor(private readonly db: DB) {}

  create(d: { dm_chat_id: number; text: string; parse_mode?: GroupDraft['parse_mode']; taint?: readonly string[] }): number {
    return this.db.transaction(() => {
      this.db
        .prepare(`UPDATE group_drafts SET status = 'discarded', decided_at = unixepoch() WHERE dm_chat_id = ? AND status = 'pending'`)
        .run(d.dm_chat_id);
      const info = this.db
        .prepare('INSERT INTO group_drafts (dm_chat_id, text, parse_mode, taint) VALUES (?, ?, ?, ?)')
        .run(d.dm_chat_id, d.text, d.parse_mode ?? null, (d.taint ?? []).join(','));
      return Number(info.lastInsertRowid);
    })();
  }

  get(id: number): GroupDraft | undefined {
    return this.db.prepare('SELECT * FROM group_drafts WHERE id = ?').get(id) as GroupDraft | undefined;
  }

  pending(dmChatId: number): GroupDraft | undefined {
    return this.db
      .prepare(`SELECT * FROM group_drafts WHERE dm_chat_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`)
      .get(dmChatId) as GroupDraft | undefined;
  }

  /** Move a draft out of `from`. True only for the caller that made the change, so a draft is
   *  posted at most once. */
  transition(id: number, from: GroupDraft['status'], to: GroupDraft['status']): boolean {
    return (
      this.db
        .prepare('UPDATE group_drafts SET status = ?, decided_at = unixepoch() WHERE id = ? AND status = ?')
        .run(to, id, from).changes === 1
    );
  }
}
