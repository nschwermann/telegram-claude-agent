// Deterministically write a CaptureResult into the vault via the tested writer. This is
// the SHADOW-MODE capture sink: it writes notes but NEVER posts to the channel. Insights
// and questions land in the Foreman's Log review queue as drafts for Nathan — not sent.
import { appendActivity, appendReviewItem, slugify, writeTaskNote } from '../vault/writer.js';
import type { CaptureResult } from './classify.js';

export type WrittenKind = 'log' | 'action';

export interface CaptureWriteResult {
  notesWritten: { path: string; kind: WrittenKind }[];
  wroteAnything: boolean;
}

export interface WriteOpts {
  dateStr: string; // YYYY-MM-DD
  timeStr: string; // HH:MM
  project?: string;
}

export function writeCaptureToVault(
  vaultRoot: string,
  result: CaptureResult,
  opts: WriteOpts,
): CaptureWriteResult {
  const notesWritten: CaptureWriteResult['notesWritten'] = [];
  if (!result.worthCapturing) return { notesWritten, wroteAnything: false };

  // 1. One Activity block summarising the burst.
  const activity: string[] = [`- ${opts.timeStr} — ${result.summary || 'captured channel activity'}`];
  for (const d of result.decisions) activity.push(`    - decision: ${d}`);
  for (const doc of result.docs) {
    activity.push(`    - doc: ${doc.title}${doc.link ? ` — ${doc.link}` : ''}`);
  }
  for (const a of result.actions) activity.push(`    - action: [[${slugify(a.title)}|${a.title}]]`);
  const logPath = appendActivity(vaultRoot, opts.dateStr, activity.join('\n'));
  notesWritten.push({ path: logPath, kind: 'log' });

  // 2. Action items -> task notes (create-only).
  for (const a of result.actions) {
    const { path, created } = writeTaskNote(vaultRoot, a.title, a.detail || '', {
      dateStr: opts.dateStr,
      project: opts.project,
    });
    if (created) notesWritten.push({ path, kind: 'action' });
  }

  // 3. Insights + open questions -> review queue (drafts; NOT posted in shadow mode).
  for (const i of result.insights) {
    appendReviewItem(vaultRoot, opts.dateStr, `- draft insight: ${i}`);
  }
  for (const q of result.questions) {
    appendReviewItem(vaultRoot, opts.dateStr, `- open question: ${q}`);
  }

  return { notesWritten, wroteAnything: true };
}
