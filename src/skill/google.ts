#!/usr/bin/env node
import 'dotenv/config';
// `foundry-google <command> [--flags]` — read-only Calendar / Gmail / Drive for the engine.
// Prints ONE line of JSON to stdout; logs to stderr. Authenticates as the owner via the stored
// refresh token (read-only scopes). Each command loads ONLY the Google API it needs (lazy
// dynamic import), so a calendar query never pulls in the gmail/drive libraries. A DM run reads
// broadly. A group run gets no mail, Drive files only if they were shared in the group, and
// event details only from GROUP_CALENDAR_IDS (free/busy for the rest): see src/google/.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OAuth2Client } from 'google-auth-library';
import { extractText, safeLocalName } from '../documents/extract.js';
import {
  authorizedOAuthClient,
  calendarClient,
  driveClient,
  gmailClient,
} from '../google/auth.js';
import { calAgenda, calFind, groupCalendarIds, runScope } from '../google/calendar.js';
import { driveIdFrom, groupRefusal } from '../google/groupScope.js';
import { markTainted } from '../engine/runState.js';
import { childLogger } from '../logger.js';

const log = childLogger('gskill');

type Flags = Record<string, string | boolean>;

function parseFlags(argv: string[]): Flags {
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined || !arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return flags;
}

function emit(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}
function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
function str(v: string | boolean | undefined, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}
function num(v: string | boolean | undefined, fallback: number): number {
  const n = typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}
async function mailSearch(flags: Flags, auth: OAuth2Client) {
  markTainted('mail');
  const gmail = await gmailClient(auth);
  const q = str(flags.q);
  const limit = Math.min(num(flags.limit, 10), 25);
  const list = await gmail.users.messages.list({ userId: 'me', q, maxResults: limit });
  const messages = [];
  for (const ref of list.data.messages ?? []) {
    if (!ref.id) continue;
    const m = await gmail.users.messages.get({
      userId: 'me',
      id: ref.id,
      format: 'metadata',
      metadataHeaders: ['From', 'Subject', 'Date'],
    });
    const headers = m.data.payload?.headers ?? [];
    const h = (name: string) => headers.find((x) => x.name === name)?.value ?? null;
    messages.push({
      id: ref.id,
      threadId: m.data.threadId,
      from: h('From'),
      subject: h('Subject'),
      date: h('Date'),
      snippet: m.data.snippet,
    });
  }
  return { count: messages.length, messages };
}

async function driveResolve(flags: Flags, auth: OAuth2Client) {
  const drive = await driveClient(auth);
  const id = driveIdFrom(flags);
  if (!id) return { ok: false as const, error: 'could not extract a file id from --url (or pass --id)' };
  const res = await drive.files.get({
    fileId: id,
    fields: 'id,name,mimeType,size',
    supportsAllDrives: true,
  });
  return { ok: true as const, ...res.data };
}

const MAX_TEXT = 2_000_000;
/** Binary Drive files are downloaded whole before extraction; refuse anything bigger. */
export const DRIVE_MAX_BYTES = 25 * 1024 * 1024;

async function driveRead(flags: Flags, auth: OAuth2Client) {
  markTainted('drive');
  const drive = await driveClient(auth);
  const id = str(flags.id);
  if (!id) return { ok: false as const, error: '--id required' };
  const meta = await drive.files.get({
    fileId: id,
    fields: 'id,name,mimeType,size',
    supportsAllDrives: true,
  });
  const mime = meta.data.mimeType ?? '';
  const name = meta.data.name ?? id;
  const asText = (data: unknown) => String(data).slice(0, MAX_TEXT);

  if (mime === 'application/vnd.google-apps.document') {
    const r = await drive.files.export({ fileId: id, mimeType: 'text/plain' }, { responseType: 'text' });
    return { ok: true as const, name, mimeType: mime, text: asText(r.data) };
  }
  if (mime === 'application/vnd.google-apps.spreadsheet') {
    const r = await drive.files.export({ fileId: id, mimeType: 'text/csv' }, { responseType: 'text' });
    return { ok: true as const, name, mimeType: mime, text: asText(r.data) };
  }
  if (mime.startsWith('text/') || mime === 'application/json') {
    const r = await drive.files.get(
      { fileId: id, alt: 'media', supportsAllDrives: true },
      { responseType: 'text' },
    );
    return { ok: true as const, name, mimeType: mime, text: asText(r.data) };
  }

  // Binary (PDF / DOCX / etc.): download the bytes and extract text via system tools.
  const size = Number(meta.data.size ?? 0);
  if (size > DRIVE_MAX_BYTES) {
    return { ok: false as const, reason: 'oversize' as const, name, mimeType: mime, bytes: size };
  }
  const bin = await drive.files.get(
    { fileId: id, alt: 'media', supportsAllDrives: true },
    { responseType: 'arraybuffer', maxContentLength: DRIVE_MAX_BYTES },
  );
  const buf = Buffer.from(bin.data as unknown as ArrayBuffer);
  const dir = mkdtempSync(join(tmpdir(), 'foundry-drive-'));
  let ex;
  try {
    const local = join(dir, safeLocalName(name));
    writeFileSync(local, buf);
    ex = await extractText(local, mime, name);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (!ex.ok) {
    return { ok: false as const, reason: 'extract_failed' as const, name, mimeType: mime, detail: ex.reason };
  }
  return { ok: true as const, name, mimeType: mime, bytes: buf.length, text: ex.text };
}

async function dispatch(command: string | undefined, flags: Flags, auth: OAuth2Client): Promise<unknown> {
  // What a group run may do: no mail, Drive only for files shared in the group (groupScope.ts).
  const refusal = await groupRefusal(command, flags);
  if (refusal) return refusal;
  switch (command) {
    case 'cal-agenda':
      return calAgenda(await calendarClient(auth), flags, runScope(), groupCalendarIds());
    case 'cal-find':
      return calFind(await calendarClient(auth), flags, runScope(), groupCalendarIds());
    case 'mail-search':
      return mailSearch(flags, auth);
    case 'drive-resolve':
      return driveResolve(flags, auth);
    case 'drive-read':
      return driveRead(flags, auth);
    default:
      throw new Error(
        `unknown command: ${command ?? '(none)'}; expected cal-agenda | cal-find | mail-search | drive-resolve | drive-read`,
      );
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  let auth: OAuth2Client;
  try {
    auth = authorizedOAuthClient();
  } catch (err) {
    emit({ ok: false, error: errMsg(err) });
    process.exit(1);
  }

  try {
    emit(await dispatch(command, flags, auth));
    process.exit(0);
  } catch (err) {
    log.error({ err: errMsg(err), command }, 'google command failed');
    emit({ ok: false, error: errMsg(err) });
    process.exit(1);
  }
}

void main();
