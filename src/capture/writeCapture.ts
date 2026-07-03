// Deterministically write a CaptureResult into the vault via the tested writer. This is
// the SHADOW-MODE capture sink: it writes notes but NEVER posts to the channel.
//
// Per the FF charter, Brokk writes to ONLY two places:
//   1. Foreman's Log — its own activity timeline + a "For Nathan" review queue (drafts).
//   2. The FF Inbox — one structured entry per finding (schema: Inbox/_about.md), which the
//      Scribe later ingests into FF knowledge (project/people notes, Tasks). Brokk never
//      writes organized notes directly — so an action becomes an Inbox `action` entry, not a
//      Tasks/ note; the Scribe makes the task.
import {
  appendActivity,
  appendReviewItem,
  writeInboxEntry,
  type InboxEntryType,
} from '../vault/writer.js';
import type { CaptureResult } from './classify.js';

export type WrittenKind = 'log' | 'inbox';

export interface SourceMsg {
  from: string | null;
  ts: number;
  text: string | null;
}

export interface CaptureWriteResult {
  notesWritten: { path: string; kind: WrittenKind }[];
  wroteAnything: boolean;
}

export interface WriteOpts {
  dateStr: string; // YYYY-MM-DD
  timeStr: string; // HH:MM
  /** The burst's raw messages — provenance for each Inbox entry (leak-audit trail). */
  sources?: SourceMsg[];
}

/** Build the provenance reference + an optional quoted source block from the burst. */
function sourceRef(opts: WriteOpts): { line: string; block?: string } {
  const msgs = (opts.sources ?? []).filter((m) => m.text);
  const who = [...new Set(msgs.map((m) => m.from).filter((f): f is string => !!f))].join(', ');
  const line =
    `Telegram (FF group), ${opts.dateStr} ${opts.timeStr}` +
    (who ? `, from ${who}` : '') +
    (msgs.length ? ` (${msgs.length} msg${msgs.length > 1 ? 's' : ''})` : '');
  const block = msgs.length
    ? msgs.map((m) => `> **${m.from ?? 'unknown'}:** ${m.text}`).join('\n')
    : undefined;
  return { line, block };
}

export function writeCaptureToVault(
  vaultRoot: string,
  result: CaptureResult,
  opts: WriteOpts,
): CaptureWriteResult {
  const notesWritten: CaptureWriteResult['notesWritten'] = [];
  if (!result.worthCapturing) return { notesWritten, wroteAnything: false };

  // 1. Foreman's Log activity block — Brokk's own timeline of the burst.
  const activity: string[] = [`- ${opts.timeStr} — ${result.summary || 'captured channel activity'}`];
  for (const d of result.decisions) activity.push(`    - decision: ${d}`);
  for (const doc of result.docs) activity.push(`    - doc: ${doc.title}${doc.link ? ` — ${doc.link}` : ''}`);
  for (const a of result.actions) activity.push(`    - action: ${a.title}`);
  const logPath = appendActivity(vaultRoot, opts.dateStr, activity.join('\n'));
  notesWritten.push({ path: logPath, kind: 'log' });

  // 2. Insights + open questions -> Foreman's Log review queue (Nathan-facing drafts).
  for (const i of result.insights) appendReviewItem(vaultRoot, opts.dateStr, `- draft insight: ${i}`);
  for (const q of result.questions) appendReviewItem(vaultRoot, opts.dateStr, `- open question: ${q}`);

  // 3. One Inbox entry per item -> the Scribe ingests these into FF knowledge.
  const src = sourceRef(opts);
  const items: { type: InboxEntryType; title: string; body: string }[] = [
    ...result.decisions.map((d) => ({ type: 'decision' as const, title: d, body: d })),
    ...result.actions.map((a) => ({
      type: 'action' as const,
      title: a.title,
      body: a.detail ? `${a.title}\n\n${a.detail}` : a.title,
    })),
    ...result.docs.map((doc) => ({
      type: 'doc' as const,
      title: doc.title,
      body: doc.link ? `${doc.title} — ${doc.link}` : doc.title,
    })),
    ...result.insights.map((i) => ({ type: 'insight' as const, title: i, body: i })),
    ...result.questions.map((q) => ({ type: 'gap' as const, title: q, body: q })),
    ...result.followups.map((f) => ({
      type: 'followup' as const,
      title: f.owed,
      body: [
        f.owed,
        '',
        `- **Owed to:** ${f.who || '—'}`,
        `- **Due:** ${f.due || '—'}`,
        '- **Material:** the item(s) shared in this burst — the Scribe links the distilled note when registering this in `Follow-ups.md`.',
      ].join('\n'),
    })),
  ];
  for (const item of items) {
    const { path } = writeInboxEntry(vaultRoot, {
      dateStr: opts.dateStr,
      type: item.type,
      title: item.title,
      body: item.body,
      sourceMsgs: src.line,
      sourceBlock: src.block,
    });
    notesWritten.push({ path, kind: 'inbox' });
  }

  return { notesWritten, wroteAnything: notesWritten.length > 0 };
}
