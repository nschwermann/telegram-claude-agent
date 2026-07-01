#!/usr/bin/env node
import 'dotenv/config';
// `foundry-google <command> [--flags]` — read-only Calendar / Gmail / Drive for the engine.
// Prints ONE line of JSON to stdout; logs to stderr. Authenticates as Nathan via the stored
// refresh token (read-only scopes). READ is broad; what reaches the GROUP is gated elsewhere
// by F10 + the no-personal-data-leak rule (see docs/ASSISTANT.md).
import { authorizedClients } from '../google/auth.js';
import { childLogger } from '../logger.js';

const log = childLogger('gskill');

type Flags = Record<string, string | boolean>;
type Clients = ReturnType<typeof authorizedClients>;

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

function fileIdFromUrl(url: string): string | null {
  return /\/d\/([\w-]+)/.exec(url)?.[1] ?? /[?&]id=([\w-]+)/.exec(url)?.[1] ?? null;
}

async function calAgenda(flags: Flags, g: Clients) {
  const days = num(flags.days, 7);
  const now = new Date();
  const res = await g.calendar.events.list({
    calendarId: 'primary',
    timeMin: now.toISOString(),
    timeMax: new Date(now.getTime() + days * 86_400_000).toISOString(),
    singleEvents: true,
    orderBy: 'startTime',
    maxResults: 25,
  });
  const events = (res.data.items ?? []).map((e) => ({
    id: e.id,
    summary: e.summary,
    start: e.start?.dateTime ?? e.start?.date,
    end: e.end?.dateTime ?? e.end?.date,
    attendees: (e.attendees ?? []).map((a) => a.email),
    myStatus: e.attendees?.find((a) => a.self)?.responseStatus,
  }));
  return { count: events.length, events };
}

async function calFind(flags: Flags, g: Clients) {
  const q = str(flags.q);
  const days = num(flags.days, 60);
  const now = new Date();
  const res = await g.calendar.events.list({
    calendarId: 'primary',
    q,
    timeMin: new Date(now.getTime() - days * 86_400_000).toISOString(),
    timeMax: new Date(now.getTime() + days * 86_400_000).toISOString(),
    singleEvents: true,
    orderBy: 'startTime',
    maxResults: 25,
  });
  const events = (res.data.items ?? []).map((e) => ({
    id: e.id,
    summary: e.summary,
    start: e.start?.dateTime ?? e.start?.date,
    end: e.end?.dateTime ?? e.end?.date,
    organizer: e.organizer?.email,
    myStatus: e.attendees?.find((a) => a.self)?.responseStatus,
  }));
  return { count: events.length, events };
}

async function mailSearch(flags: Flags, g: Clients) {
  const q = str(flags.q);
  const limit = Math.min(num(flags.limit, 10), 25);
  const list = await g.gmail.users.messages.list({ userId: 'me', q, maxResults: limit });
  const messages = [];
  for (const ref of list.data.messages ?? []) {
    if (!ref.id) continue;
    const m = await g.gmail.users.messages.get({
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

async function driveResolve(flags: Flags, g: Clients) {
  const id = flags.id ? str(flags.id) : fileIdFromUrl(str(flags.url));
  if (!id) return { ok: false as const, error: 'could not extract a file id from --url (or pass --id)' };
  const res = await g.drive.files.get({
    fileId: id,
    fields: 'id,name,mimeType,size',
    supportsAllDrives: true,
  });
  return { ok: true as const, ...res.data };
}

const MAX_TEXT = 2_000_000;

async function driveRead(flags: Flags, g: Clients) {
  const id = str(flags.id);
  if (!id) return { ok: false as const, error: '--id required' };
  const meta = await g.drive.files.get({
    fileId: id,
    fields: 'id,name,mimeType,size',
    supportsAllDrives: true,
  });
  const mime = meta.data.mimeType ?? '';
  const name = meta.data.name ?? id;

  const asText = (data: unknown) => String(data).slice(0, MAX_TEXT);

  if (mime === 'application/vnd.google-apps.document') {
    const r = await g.drive.files.export({ fileId: id, mimeType: 'text/plain' }, { responseType: 'text' });
    return { ok: true as const, name, mimeType: mime, text: asText(r.data) };
  }
  if (mime === 'application/vnd.google-apps.spreadsheet') {
    const r = await g.drive.files.export({ fileId: id, mimeType: 'text/csv' }, { responseType: 'text' });
    return { ok: true as const, name, mimeType: mime, text: asText(r.data) };
  }
  if (mime.startsWith('text/') || mime === 'application/json') {
    const r = await g.drive.files.get(
      { fileId: id, alt: 'media', supportsAllDrives: true },
      { responseType: 'text' },
    );
    return { ok: true as const, name, mimeType: mime, text: asText(r.data) };
  }
  return {
    ok: false as const,
    reason: 'unsupported' as const,
    name,
    mimeType: mime,
    note: 'binary type (e.g. PDF/DOCX) — extraction not implemented yet; download separately',
  };
}

async function dispatch(command: string | undefined, flags: Flags, g: Clients): Promise<unknown> {
  switch (command) {
    case 'cal-agenda':
      return calAgenda(flags, g);
    case 'cal-find':
      return calFind(flags, g);
    case 'mail-search':
      return mailSearch(flags, g);
    case 'drive-resolve':
      return driveResolve(flags, g);
    case 'drive-read':
      return driveRead(flags, g);
    default:
      throw new Error(
        `unknown command: ${command ?? '(none)'}; expected cal-agenda | cal-find | mail-search | drive-resolve | drive-read`,
      );
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  let g: Clients;
  try {
    g = authorizedClients();
  } catch (err) {
    emit({ ok: false, error: errMsg(err) });
    process.exit(1);
  }

  try {
    emit(await dispatch(command, flags, g));
    process.exit(0);
  } catch (err) {
    log.error({ err: errMsg(err), command }, 'google command failed');
    emit({ ok: false, error: errMsg(err) });
    process.exit(1);
  }
}

void main();
