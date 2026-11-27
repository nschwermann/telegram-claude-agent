// Calendar reads for the `foundry-google` skill CLI, scoped by who the run answers.
//
// A DM run sees every calendar in the owner's list. A run answering the team group sees event
// details (titles, attendees, organisers) only on the calendars named in GROUP_CALENDAR_IDS;
// every other calendar contributes merged busy blocks and nothing else. Anyone in the group
// can ask the bot about the calendar, so the owner's other calendars stay out of the output
// rather than relying on the prompt to keep them out of the reply.
import type { calendarClient } from './auth.js';
import type { Flags } from '../skill/args.js';

export type CalendarApi = Awaited<ReturnType<typeof calendarClient>>;
export type RunScope = 'dm' | 'group';

export const GROUP_CALENDAR_NOTE =
  'group run: only calendars in GROUP_CALENDAR_IDS show event details; the rest show busy blocks only';

/** The run's audience. Anything but an explicit `dm` is treated as the group (fails closed). */
export function runScope(env: NodeJS.ProcessEnv = process.env): RunScope {
  return env.FOUNDRY_RUN_SCOPE === 'dm' ? 'dm' : 'group';
}

/** Calendars whose events a group run may see in full: GROUP_CALENDAR_IDS, comma-separated.
 *  `primary` names the owner's primary calendar. Unset = none. */
export function groupCalendarIds(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.GROUP_CALENDAR_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function num(v: string | boolean | undefined, fallback: number): number {
  const n = typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

interface CalInfo {
  id: string;
  summary: string;
  primary: boolean;
}

/** All calendars in the user's list (routines, timeblocks, normal, shared, etc.). */
async function listCalendars(calendar: CalendarApi): Promise<CalInfo[]> {
  const res = await calendar.calendarList.list({ maxResults: 250 });
  return (res.data.items ?? [])
    .filter((c): c is typeof c & { id: string } => Boolean(c.id))
    .map((c) => ({ id: c.id, summary: c.summary ?? c.id, primary: c.primary === true }));
}

function shareable(c: CalInfo, allow: string[]): boolean {
  return allow.includes(c.id) || (c.primary && allow.includes('primary'));
}

/** Query one calendar for a window; never throws (a single bad calendar shouldn't sink all). */
async function eventsIn(
  calendar: CalendarApi,
  calId: string,
  calName: string,
  timeMin: string,
  timeMax: string,
  q?: string,
) {
  try {
    const res = await calendar.events.list({
      calendarId: calId,
      ...(q ? { q } : {}),
      timeMin,
      timeMax,
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 50,
    });
    return (res.data.items ?? []).map((e) => ({
      calendar: calName,
      id: e.id,
      summary: e.summary,
      start: e.start?.dateTime ?? e.start?.date,
      end: e.end?.dateTime ?? e.end?.date,
      organizer: e.organizer?.email,
      attendees: (e.attendees ?? []).map((a) => a.email),
      myStatus: e.attendees?.find((a) => a.self)?.responseStatus,
    }));
  } catch {
    return [];
  }
}

export interface Busy {
  start: string;
  end: string;
}

/** Merge overlapping or touching intervals, so a block can't be traced to one calendar. */
export function mergeBusy(blocks: Busy[]): Busy[] {
  const sorted = blocks
    .filter((b) => !Number.isNaN(Date.parse(b.start)) && !Number.isNaN(Date.parse(b.end)))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const out: Busy[] = [];
  for (const b of sorted) {
    const last = out.at(-1);
    if (last && Date.parse(b.start) <= Date.parse(last.end)) {
      if (Date.parse(b.end) > Date.parse(last.end)) last.end = b.end;
    } else {
      out.push({ start: b.start, end: b.end });
    }
  }
  return out;
}

/** Busy blocks across `ids` (free/busy only: no titles). Undefined if the query failed, so the
 *  caller doesn't report a failed lookup as a free calendar. */
async function busyBlocks(
  calendar: CalendarApi,
  ids: string[],
  timeMin: string,
  timeMax: string,
): Promise<Busy[] | undefined> {
  if (ids.length === 0) return [];
  try {
    const blocks: Busy[] = [];
    // The API takes at most 50 calendars per query.
    for (let i = 0; i < ids.length; i += 50) {
      const res = await calendar.freebusy.query({
        requestBody: { timeMin, timeMax, items: ids.slice(i, i + 50).map((id) => ({ id })) },
      });
      for (const cal of Object.values(res.data.calendars ?? {})) {
        for (const b of cal.busy ?? []) {
          if (b.start && b.end) blocks.push({ start: b.start, end: b.end });
        }
      }
    }
    return mergeBusy(blocks);
  } catch {
    return undefined;
  }
}

const byStart = (a: { start?: string | null }, b: { start?: string | null }) =>
  String(a.start).localeCompare(String(b.start));

export async function calAgenda(calendar: CalendarApi, flags: Flags, scope: RunScope, allow: string[]) {
  const days = num(flags.days, 7);
  const now = new Date();
  const timeMin = now.toISOString();
  const timeMax = new Date(now.getTime() + days * 86_400_000).toISOString();

  const cals = await listCalendars(calendar);
  const shown = scope === 'dm' ? cals : cals.filter((c) => shareable(c, allow));
  const perCal = await Promise.all(shown.map((c) => eventsIn(calendar, c.id, c.summary, timeMin, timeMax)));
  const events = perCal.flat().sort(byStart);
  const result = { count: events.length, calendars: shown.map((c) => c.summary), events };
  if (scope === 'dm') return result;

  const hidden = cals.filter((c) => !shareable(c, allow)).map((c) => c.id);
  const busy = await busyBlocks(calendar, hidden, timeMin, timeMax);
  return { ...result, busy: busy ?? [], ...(busy ? {} : { busy_unavailable: true }), note: GROUP_CALENDAR_NOTE };
}

/** Find events matching a query. A group run searches only GROUP_CALENDAR_IDS: a search
 *  over the other calendars would answer "is there an event called X?" even without titles. */
export async function calFind(calendar: CalendarApi, flags: Flags, scope: RunScope, allow: string[]) {
  const q = typeof flags.q === 'string' ? flags.q : '';
  const days = num(flags.days, 60);
  const now = new Date();
  const timeMin = new Date(now.getTime() - days * 86_400_000).toISOString();
  const timeMax = new Date(now.getTime() + days * 86_400_000).toISOString();

  const cals = await listCalendars(calendar);
  const shown = scope === 'dm' ? cals : cals.filter((c) => shareable(c, allow));
  const perCal = await Promise.all(shown.map((c) => eventsIn(calendar, c.id, c.summary, timeMin, timeMax, q)));
  const events = perCal.flat().sort(byStart);
  const result = { count: events.length, calendars: shown.map((c) => c.summary), events };
  return scope === 'dm' ? result : { ...result, note: GROUP_CALENDAR_NOTE };
}
