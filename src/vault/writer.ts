// Vault writers for the capture path. Follows vault conventions: YAML frontmatter,
// callouts, [[wikilinks]]. The cardinal rule (CLAUDE.md): NEVER overwrite human edits —
// only append-or-create. Section inserts only ever ADD lines; task notes are create-only.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { getProfile, type Profile } from '../profile.js';

/** Absolute path of the bot's daily log note (VAULT_LOG_DIR, default "<team>/Foundry Bot/
 *  Foreman's Log"). */
export function foremanLogPath(vaultRoot: string, dateStr: string, profile: Profile = getProfile()): string {
  return join(vaultRoot, profile.vault.logDir, `${dateStr}.md`);
}

/** Heading of the owner-facing section of the daily log. */
export function reviewQueueHeading(profile: Profile = getProfile()): string {
  return `For ${profile.ownerName} — review queue`;
}

function foremanLogTemplate(dateStr: string, profile: Profile): string {
  return [
    '---',
    'tags: [foundry-bot, foreman-log]',
    'project: Foundry Bot',
    `${profile.vault.teamKey}: ${profile.vault.teamValue}`,
    `date: ${dateStr}`,
    '---',
    '',
    `# ${basename(profile.vault.logDir)} — ${dateStr}`,
    '',
    '## Activity',
    '',
    `## ${reviewQueueHeading(profile)}`,
    '',
    '## Digest',
    '',
  ].join('\n');
}

/** Create a file with initial content only if it does not already exist. Returns true if
 *  it created the file. Never touches an existing file. */
export function ensureFile(absPath: string, initialContent: string): boolean {
  if (existsSync(absPath)) return false;
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, initialContent);
  return true;
}

/** Insert `entry` at the end of the `## heading` section (before the next `## ` header, or
 *  EOF). Only ADDS lines — existing content is preserved, so human edits are never lost.
 *  If the heading is absent, the section is appended at EOF. */
export function appendToSection(absPath: string, heading: string, entry: string): void {
  const content = existsSync(absPath) ? readFileSync(absPath, 'utf8') : '';
  const lines = content.split('\n');
  const headingLine = `## ${heading}`;
  const headingIdx = lines.findIndex((l) => l.trim() === headingLine);

  if (headingIdx === -1) {
    const sep = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
    appendFileSync(absPath, `${sep}\n${headingLine}\n\n${entry}\n`);
    return;
  }

  let insertAt = lines.length;
  for (let i = headingIdx + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i] ?? '')) {
      insertAt = i;
      break;
    }
  }

  const before = lines.slice(0, insertAt);
  const after = lines.slice(insertAt);
  while (before.length > 0 && (before[before.length - 1] ?? '').trim() === '') before.pop();

  const rebuilt = [...before, '', entry, '', ...after].join('\n');
  writeFileSync(absPath, rebuilt);
}

/** Strictly append a block to EOF. Use for human-authored notes (e.g. appending a captured
 *  decision to a canonical project note) — never edits existing content. Creates the file
 *  with an optional header if missing. */
export function appendBlock(absPath: string, block: string, headerIfNew?: string): void {
  if (!existsSync(absPath)) {
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, `${headerIfNew ? `${headerIfNew}\n\n` : ''}${block}\n`);
    return;
  }
  const content = readFileSync(absPath, 'utf8');
  const sep = content.endsWith('\n') ? '' : '\n';
  appendFileSync(absPath, `${sep}\n${block}\n`);
}

// --- Foreman's Log helpers -------------------------------------------------------------

export function appendActivity(vaultRoot: string, dateStr: string, entry: string): string {
  const profile = getProfile();
  const path = foremanLogPath(vaultRoot, dateStr, profile);
  ensureFile(path, foremanLogTemplate(dateStr, profile));
  appendToSection(path, 'Activity', entry);
  return path;
}

export function appendReviewItem(vaultRoot: string, dateStr: string, entry: string): string {
  const profile = getProfile();
  const path = foremanLogPath(vaultRoot, dateStr, profile);
  ensureFile(path, foremanLogTemplate(dateStr, profile));
  appendToSection(path, reviewQueueHeading(profile), entry);
  return path;
}

export function appendDigest(vaultRoot: string, dateStr: string, entry: string): string {
  const profile = getProfile();
  const path = foremanLogPath(vaultRoot, dateStr, profile);
  ensureFile(path, foremanLogTemplate(dateStr, profile));
  appendToSection(path, 'Digest', entry);
  return path;
}

// --- Task notes ------------------------------------------------------------------------

export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 80);
}

export interface TaskNoteResult {
  path: string;
  created: boolean;
}

/** Create a task note in the vault's tasks folder (VAULT_TASKS_DIR, default Tasks/). Create-only: if a note with the same
 *  slug exists, it is left untouched (returns created:false). */
export function writeTaskNote(
  vaultRoot: string,
  title: string,
  body: string,
  opts: { project?: string; dateStr: string },
): TaskNoteResult {
  const path = join(vaultRoot, getProfile().vault.tasksDir, `${slugify(title)}.md`);
  const content = [
    '---',
    'tags: [task]',
    `project: ${opts.project ?? 'Foundry Bot'}`,
    `created: ${opts.dateStr}`,
    'source: foundry-bot',
    '---',
    '',
    `# ${title}`,
    '',
    body,
    '',
  ].join('\n');
  const created = ensureFile(path, content);
  return { path, created };
}

// --- Inbox (the bot stages structured findings for a curator agent) ----------------------
// One file per item, dated, create-only, under VAULT_INBOX_DIR. Flat-scalar frontmatter for
// the F10 parser and the curator (team key + status).

export type InboxEntryType = 'decision' | 'action' | 'doc' | 'insight' | 'gap' | 'followup';

export function foundryBotInboxDir(vaultRoot: string, profile: Profile = getProfile()): string {
  return join(vaultRoot, profile.vault.inboxDir);
}

/** A document filed by this burst, as an entry links to it: the Inbox note holding its
 *  contents (`noteBasename`, wikilink target) plus the original file name to display. */
export interface InboxAttachment {
  name: string;
  noteBasename: string;
}

export interface InboxEntryInput {
  dateStr: string; // YYYY-MM-DD
  type: InboxEntryType;
  title: string; // drives the slug + the finding headline
  body: string; // the finding, a sentence or two
  sourceMsgs: string; // provenance ref → `source_msgs` (the leak-audit trail)
  sourceBlock?: string; // optional quoted source for a `## Source` section
  /** Documents that arrived in the same burst. Rendered as `## Attachments` wikilinks so a
   *  finding is never orphaned from the file it came with. */
  attachments?: InboxAttachment[];
}

/** Stage one structured finding into the Inbox for the curator to ingest. Create-only
 *  (dated `YYYY-MM-DD--<slug>.md`, numeric suffix on same-day collisions); never overwrites. */
export function writeInboxEntry(vaultRoot: string, e: InboxEntryInput): { path: string } {
  const profile = getProfile();
  const dir = foundryBotInboxDir(vaultRoot, profile);
  const base = `${e.dateStr}--${slugify(e.title) || e.type}`;
  let path = join(dir, `${base}.md`);
  let n = 2;
  while (existsSync(path)) path = join(dir, `${base}-${n++}.md`);
  const lines = [
    '---',
    `type: ${e.type}`,
    `area: ${slugify(profile.teamName)}`,
    `${profile.vault.teamKey}: ${profile.vault.teamValue}`,
    `created: ${e.dateStr}`,
    'status: unprocessed',
    `source_msgs: ${JSON.stringify(e.sourceMsgs)}`,
    'tags: [foundry-bot, capture]',
    '---',
    '',
    e.body,
    '',
  ];
  if (e.attachments?.length) {
    lines.push(
      '## Attachments',
      '',
      ...e.attachments.map((a) => `- [[${a.noteBasename}|${a.name}]] — shared in this burst; full contents filed in the Inbox.`),
      '',
    );
  }
  if (e.sourceBlock) lines.push('## Source', '', e.sourceBlock, '');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, lines.join('\n'));
  return { path };
}
