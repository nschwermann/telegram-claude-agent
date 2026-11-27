// Deterministically write a CaptureResult into the vault via the tested writer. This is
// the SHADOW-MODE capture sink: it writes notes but NEVER posts to the channel.
//
// The bot writes to ONLY two places (paths from the profile, src/profile.ts):
//   1. Its daily log (VAULT_LOG_DIR) — its own activity timeline + an owner-facing review
//      queue (drafts).
//   2. The Inbox (VAULT_INBOX_DIR) — one structured entry per finding, which a curator agent
//      later ingests into the team's knowledge (project/people notes, tasks). The bot never
//      writes organized notes directly — so an action becomes an Inbox `action` entry, not a
//      task note; the curator makes the task.
import { basename, isAbsolute, relative, sep } from 'node:path';
import { getProfile } from '../profile.js';
import {
  appendActivity,
  appendReviewItem,
  slugify,
  writeInboxEntry,
  type InboxAttachment,
  type InboxEntryType,
} from '../vault/writer.js';
import type { CaptureResult } from './classify.js';

export type WrittenKind = 'log' | 'inbox';

/** A document from the burst that the pipeline downloaded. `text` is null when extraction
 *  failed — we still file an entry, because the file is on disk and a human can open it. */
export interface IngestedDoc {
  fileId: string;
  name: string;
  mime: string | null;
  bytes: number;
  localPath: string;
  text: string | null;
  extractError?: string;
}

/** Cap the contents embedded in an Inbox entry. The file itself stays on disk at `localPath`,
 *  so nothing is lost — this only keeps a single note from becoming unreadable. */
export const INBOX_DOC_MAX_CHARS = 60_000;

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Pick a fence longer than any backtick run in the body, so extracted text can't break out. */
function fenceFor(body: string): string {
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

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
  /** Documents already filed by writeIngestedDocs (name + the Inbox note holding their
   *  contents). Serves two jobs: every entry from this burst links to them under
   *  `## Attachments`, and the classifier's `docs[]` is de-duped against them so we don't
   *  file a second, content-less stub for the same file. */
  ingestedDocs?: InboxAttachment[];
}

/** Does a classifier `doc` title just name a file we already filed with its full contents? */
function namesIngestedDoc(title: string, ingested: string[]): boolean {
  const t = slugify(title);
  if (!t) return false;
  return ingested.some((name) => {
    const full = slugify(name);
    const stem = slugify(name.replace(/\.[^.]+$/, ''));
    return t === full || t === stem || (stem.length > 6 && t.includes(stem));
  });
}

/** Build the provenance reference + an optional quoted source block from the burst. */
function sourceRef(opts: WriteOpts): { line: string; block?: string } {
  const msgs = (opts.sources ?? []).filter((m) => m.text);
  const who = [...new Set(msgs.map((m) => m.from).filter((f): f is string => !!f))].join(', ');
  const line =
    `Telegram (${getProfile().teamName} group), ${opts.dateStr} ${opts.timeStr}` +
    (who ? `, from ${who}` : '') +
    (msgs.length ? ` (${msgs.length} msg${msgs.length > 1 ? 's' : ''})` : '');
  const block = msgs.length
    ? msgs.map((m) => quoteMessage(m.from ?? 'unknown', m.text ?? '')).join('\n')
    : undefined;
  return { line, block };
}

/** Neutralise one line of chat text for the quoted `## Source` block. Backticks are escaped so
 *  no code span or fence forms: Obsidian runs ```dataviewjs fences and `$= …` inline queries
 *  even inside a blockquote, and these notes are team-shareable. A leading `~~~` fence is
 *  broken the same way. Everything else stays readable Markdown. */
function neutraliseLine(line: string): string {
  return line.replace(/`/g, '\\`').replace(/^(\s*)~(?=~~)/, '$1\\~');
}

/** Neutralise model-written text (the classifier's summary, decisions, actions…, or a composed
 *  reply) before it lands in a note. It is derived from group messages and documents, so it
 *  gets the same treatment as a quoted message, line by line: no backtick survives to open a
 *  code span or fence, and no line starts a `~~~` fence. */
export function neutraliseText(text: string): string {
  return text.split(/\r?\n/).map(neutraliseLine).join('\n');
}

/** A file name as inline code, on one line. The fence is one backtick longer than any run in
 *  the name, so a name with backticks in it can't close the span early and leave the rest live. */
function codeSpan(name: string): string {
  const s = name.replace(/\s*[\r\n]+\s*/g, ' ');
  const longest = Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

/** Every text field of a classifier result, neutralised (see neutraliseText). */
function neutraliseResult(r: CaptureResult): CaptureResult {
  const n = neutraliseText;
  return {
    ...r,
    summary: n(r.summary),
    decisions: r.decisions.map(n),
    actions: r.actions.map((a) => ({ title: n(a.title), detail: n(a.detail) })),
    docs: r.docs.map((d) => ({ title: n(d.title), link: n(d.link) })),
    insights: r.insights.map(n),
    questions: r.questions.map(n),
    followups: r.followups.map((f) => ({ owed: n(f.owed), who: n(f.who), due: n(f.due) })),
    respond: { ...r.respond, why: n(r.respond.why) },
  };
}

/** Quote a whole group message — EVERY line, not just the first — so a multi-line message
 *  can't escape the blockquote and land as raw Markdown in the note. */
export function quoteMessage(from: string, text: string): string {
  const [first = '', ...rest] = text.split(/\r?\n/).map(neutraliseLine);
  return [`> **${neutraliseLine(from)}:** ${first}`, ...rest.map((l) => (l ? `> ${l}` : '>'))].join('\n');
}

/** How an Inbox note points at a downloaded file without leaking the host's absolute path
 *  (home directory, checkout location) into a team-shareable note. Inside the vault it is a
 *  vault-relative Markdown link Obsidian can open; outside (the default DOWNLOAD_DIR) it is
 *  just the file's name under `DOWNLOAD_DIR`, which the owner can find on the bot's host. */
export function localCopyRef(vaultRoot: string, localPath: string): string {
  const rel = relative(vaultRoot, localPath);
  const inVault = rel !== '' && !isAbsolute(rel) && rel.split(sep)[0] !== '..';
  if (!inVault) return `\`DOWNLOAD_DIR/${basename(localPath)}\` (on the bot's host)`;
  const href = rel
    .split(sep)
    .map((seg) => encodeURIComponent(seg).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
  return `[${basename(localPath).replace(/[[\]]/g, '\\$&')}](${href})`;
}

/** File one Inbox `doc` entry per document dropped in the channel, carrying its extracted
 *  contents. Runs on EVERY burst that has attachments — independent of whether the classifier
 *  judged the surrounding chatter worth capturing. The curator distils these into team notes. */
export function writeIngestedDocs(
  vaultRoot: string,
  docs: IngestedDoc[],
  opts: WriteOpts,
): { path: string; kind: WrittenKind; fileId: string; name: string; noteBasename: string }[] {
  const src = sourceRef(opts);
  const written: { path: string; kind: WrittenKind; fileId: string; name: string; noteBasename: string }[] = [];

  for (const doc of docs) {
    const meta = [
      `- **File:** ${codeSpan(doc.name)}`,
      `- **Type:** ${doc.mime ?? 'unknown'} · ${humanBytes(doc.bytes)}`,
      `- **Local copy:** ${localCopyRef(vaultRoot, doc.localPath)}`,
    ];

    let contents: string[];
    if (doc.text === null) {
      contents = [
        '## Document contents',
        '',
        `> [!warning] Text could not be extracted — ${doc.extractError ?? 'unknown reason'}`,
        '> The file is downloaded at the local copy path above; open it directly.',
      ];
    } else {
      const truncated = doc.text.length > INBOX_DOC_MAX_CHARS;
      const body = doc.text.slice(0, INBOX_DOC_MAX_CHARS);
      const fence = fenceFor(body);
      contents = [
        '## Document contents',
        '',
        ...(truncated
          ? [`> [!note] Truncated to ${INBOX_DOC_MAX_CHARS} of ${doc.text.length} characters — full text is at the local copy above.`, '']
          : []),
        `${fence}text`,
        body,
        fence,
      ];
    }

    const { path } = writeInboxEntry(vaultRoot, {
      dateStr: opts.dateStr,
      type: 'doc',
      title: doc.name,
      body: [
        `${codeSpan(doc.name)} — shared in the ${getProfile().teamName} group on ${opts.dateStr}.`,
        '',
        ...meta,
        '',
        ...contents,
      ].join('\n'),
      sourceMsgs: src.line,
      sourceBlock: src.block,
    });
    // The note's own basename is the wikilink target the burst's other entries point at —
    // writeInboxEntry may have suffixed it to dodge a same-day collision, so take it from
    // the path it actually wrote rather than re-deriving the slug.
    written.push({ path, kind: 'inbox', fileId: doc.fileId, name: doc.name, noteBasename: basename(path, '.md') });
  }
  return written;
}

export function writeCaptureToVault(
  vaultRoot: string,
  classified: CaptureResult,
  opts: WriteOpts,
): CaptureWriteResult {
  const notesWritten: CaptureWriteResult['notesWritten'] = [];
  if (!classified.worthCapturing) return { notesWritten, wroteAnything: false };
  // The classifier's text is steered by group messages, and these notes are team-shareable.
  const result = neutraliseResult(classified);

  // Documents dropped in the channel are filed separately (writeIngestedDocs) with their full
  // contents; drop the classifier's bare mention of them so we don't file a duplicate stub.
  const attachments = opts.ingestedDocs ?? [];
  const ingestedNames = attachments.map((a) => a.name);
  const classifierDocs = result.docs.filter((d) => !namesIngestedDoc(d.title, ingestedNames));

  // 1. Daily-log activity block — the bot's own timeline of the burst.
  const activity: string[] = [`- ${opts.timeStr} — ${result.summary || 'captured channel activity'}`];
  for (const d of result.decisions) activity.push(`    - decision: ${d}`);
  for (const name of ingestedNames) activity.push(`    - doc ingested: ${neutraliseText(name)}`);
  for (const doc of classifierDocs) activity.push(`    - doc: ${doc.title}${doc.link ? ` — ${doc.link}` : ''}`);
  for (const a of result.actions) activity.push(`    - action: ${a.title}`);
  const logPath = appendActivity(vaultRoot, opts.dateStr, activity.join('\n'));
  notesWritten.push({ path: logPath, kind: 'log' });

  // 2. Insights + open questions -> the daily log's review queue (owner-facing drafts).
  for (const i of result.insights) appendReviewItem(vaultRoot, opts.dateStr, `- draft insight: ${i}`);
  for (const q of result.questions) appendReviewItem(vaultRoot, opts.dateStr, `- open question: ${q}`);

  // 3. One Inbox entry per item -> the curator ingests these into the team's knowledge.
  const src = sourceRef(opts);
  const items: { type: InboxEntryType; title: string; body: string }[] = [
    ...result.decisions.map((d) => ({ type: 'decision' as const, title: d, body: d })),
    ...result.actions.map((a) => ({
      type: 'action' as const,
      title: a.title,
      body: a.detail ? `${a.title}\n\n${a.detail}` : a.title,
    })),
    ...classifierDocs.map((doc) => ({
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
        `- **Material:** the item(s) shared in this burst — the curator links the distilled note when registering this in \`${getProfile().vault.followupsNote}\`.`,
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
      attachments,
    });
    notesWritten.push({ path, kind: 'inbox' });
  }

  return { notesWritten, wroteAnything: notesWritten.length > 0 };
}
