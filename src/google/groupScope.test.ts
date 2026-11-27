// Group runs of the google CLI: calendar details only from GROUP_CALENDAR_IDS, Drive only for
// files shared in the group, no mail (S7).
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { makeRepos } from '../db/repos/index.js';
import { calAgenda, calFind, groupCalendarIds, mergeBusy, runScope, type CalendarApi } from './calendar.js';
import { groupRefusal } from './groupScope.js';

// --- calendar ----------------------------------------------------------------------------

const CALS = [
  { id: 'owner@example.com', summary: 'Owner', primary: true },
  { id: 'team@group.calendar.google.com', summary: 'Team' },
  { id: 'health@group.calendar.google.com', summary: 'Therapy' },
];
const EVENTS: Record<string, { summary: string; start: string; end: string }[]> = {
  'owner@example.com': [{ summary: 'Dentist', start: '2026-11-27T15:00:00Z', end: '2026-11-27T16:00:00Z' }],
  'team@group.calendar.google.com': [{ summary: 'Team standup', start: '2026-11-27T14:00:00Z', end: '2026-11-27T14:30:00Z' }],
  'health@group.calendar.google.com': [{ summary: 'Session with Dr. K', start: '2026-11-27T15:30:00Z', end: '2026-11-27T17:00:00Z' }],
};

function fakeCalendar() {
  const listed: string[] = [];
  const busyAsked: string[][] = [];
  const api = {
    calendarList: { list: async () => ({ data: { items: CALS } }) },
    events: {
      list: async ({ calendarId }: { calendarId: string }) => {
        listed.push(calendarId);
        const items = (EVENTS[calendarId] ?? []).map((e, i) => ({
          id: `${calendarId}-${i}`,
          summary: e.summary,
          start: { dateTime: e.start },
          end: { dateTime: e.end },
          organizer: { email: 'organiser@example.com' },
          attendees: [{ email: `guest-of-${calendarId}` }],
        }));
        return { data: { items } };
      },
    },
    freebusy: {
      query: async ({ requestBody }: { requestBody: { items: { id: string }[] } }) => {
        const ids = requestBody.items.map((i) => i.id);
        busyAsked.push(ids);
        const calendars = Object.fromEntries(
          ids.map((id) => [id, { busy: (EVENTS[id] ?? []).map(({ start, end }) => ({ start, end })) }]),
        );
        return { data: { calendars } };
      },
    },
  } as unknown as CalendarApi;
  return { api, listed, busyAsked };
}

test('a group agenda shows details only from GROUP_CALENDAR_IDS; the rest are merged busy blocks', async () => {
  const { api, listed, busyAsked } = fakeCalendar();
  const r = await calAgenda(api, {}, 'group', ['team@group.calendar.google.com']);
  const out = JSON.stringify(r);
  for (const secret of ['Dentist', 'Session with Dr. K', 'Therapy', 'Owner', 'guest-of-owner', 'guest-of-health']) {
    assert.ok(!out.includes(secret), `group output leaks ${secret}`);
  }
  assert.deepEqual(listed, ['team@group.calendar.google.com'], 'events read only from the shared calendar');
  assert.deepEqual(r.events.map((e) => e.summary), ['Team standup']);
  assert.deepEqual(r.calendars, ['Team']);
  assert.deepEqual(busyAsked, [['owner@example.com', 'health@group.calendar.google.com']]);
  assert.ok('busy' in r);
  assert.deepEqual(r.busy, [{ start: '2026-11-27T15:00:00Z', end: '2026-11-27T17:00:00Z' }]);
});

test('a group run with no GROUP_CALENDAR_IDS gets busy blocks only', async () => {
  const { api, listed } = fakeCalendar();
  const r = await calAgenda(api, {}, 'group', groupCalendarIds({}));
  assert.equal(r.count, 0);
  assert.deepEqual(listed, []);
  assert.ok('busy' in r && r.busy.length === 2);
});

test('`primary` in GROUP_CALENDAR_IDS names the primary calendar', async () => {
  const { api } = fakeCalendar();
  const r = await calAgenda(api, {}, 'group', groupCalendarIds({ GROUP_CALENDAR_IDS: ' primary , ' }));
  assert.deepEqual(r.events.map((e) => e.summary), ['Dentist']);
});

test('a group cal-find searches only GROUP_CALENDAR_IDS', async () => {
  const { api, listed } = fakeCalendar();
  const r = await calFind(api, { q: 'Dr' }, 'group', ['team@group.calendar.google.com']);
  assert.deepEqual(listed, ['team@group.calendar.google.com']);
  assert.ok(!JSON.stringify(r).includes('Dr. K'));
});

test('a DM agenda is unchanged: every calendar, full details, no busy field', async () => {
  const { api, busyAsked } = fakeCalendar();
  const r = await calAgenda(api, {}, 'dm', []);
  assert.deepEqual(r.calendars, ['Owner', 'Team', 'Therapy']);
  assert.equal(r.count, 3);
  assert.ok(!('busy' in r));
  assert.deepEqual(busyAsked, []);
});

test('mergeBusy joins overlapping and touching blocks', () => {
  assert.deepEqual(
    mergeBusy([
      { start: '2026-11-27T12:00:00Z', end: '2026-11-27T13:00:00Z' },
      { start: '2026-11-27T10:00:00Z', end: '2026-11-27T11:00:00Z' },
      { start: '2026-11-27T11:00:00Z', end: '2026-11-27T11:30:00Z' },
    ]),
    [
      { start: '2026-11-27T10:00:00Z', end: '2026-11-27T11:30:00Z' },
      { start: '2026-11-27T12:00:00Z', end: '2026-11-27T13:00:00Z' },
    ],
  );
});

test('runScope fails closed: only an explicit dm is the DM', () => {
  assert.equal(runScope({ FOUNDRY_RUN_SCOPE: 'dm' }), 'dm');
  assert.equal(runScope({ FOUNDRY_RUN_SCOPE: 'group' }), 'group');
  assert.equal(runScope({}), 'group');
});

// --- Drive + mail ------------------------------------------------------------------------

const SHARED = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const DM_ONLY = '1ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210';
const PRIVATE = '1PrivatePrivatePrivatePrivatePrivate01';

function cache() {
  const path = join(mkdtempSync(join(tmpdir(), 'gscope-')), 'db.sqlite');
  const db = openDb(path);
  migrate(db);
  const repos = makeRepos(db);
  const msg = (update_id: number, chat_id: number, text: string, raw: unknown) =>
    repos.messages.insertOrIgnore({
      update_id,
      message_id: update_id,
      chat_id,
      from_user: 'alex',
      from_id: 5,
      ts: 1,
      text,
      reply_to: null,
      entities: null,
      raw: JSON.stringify(raw),
    });
  msg(1, -100, `deck: https://docs.google.com/presentation/d/${SHARED}/edit`, {});
  msg(2, 42, `https://docs.google.com/document/d/${DM_ONLY}/edit`, {});
  // A hidden link (text_link entity) only in the raw update.
  msg(3, -100, 'the brief', { message: { entities: [{ type: 'text_link', url: `https://drive.google.com/open?id=${'1Hidden'.padEnd(30, 'x')}` }] } });
  db.close();
  return path;
}

test('a group run may open only Drive files shared in the group', async () => {
  const env = { FOUNDRY_RUN_SCOPE: 'group', TELEGRAM_CHAT_ID: '-100', FOUNDRY_DB_PATH: cache() };
  const refused = (cmd: string, flags: Record<string, string>) => groupRefusal(cmd, flags, { env });

  assert.equal(await refused('drive-read', { id: SHARED }), null);
  assert.equal(await refused('drive-resolve', { url: `https://docs.google.com/presentation/d/${SHARED}/view` }), null);
  assert.equal(await refused('drive-read', { id: '1Hidden'.padEnd(30, 'x') }), null, 'a hidden link counts');

  assert.match((await refused('drive-read', { id: DM_ONLY }))?.error ?? '', /shared in the group/, 'a DM-only link does not');
  assert.match((await refused('drive-read', { id: PRIVATE }))?.error ?? '', /shared in the group/);
  assert.match((await refused('drive-read', { id: '1' }))?.error ?? '', /shared in the group/, 'no short substring ids');
  assert.match((await refused('drive-read', { url: SHARED, id: PRIVATE }))?.error ?? '', /shared in the group/, '--id wins');
  assert.match((await refused('drive-read', {}))?.error ?? '', /shared in the group/);
  const noCache = await groupRefusal('drive-read', { id: SHARED }, { env: { ...env, FOUNDRY_DB_PATH: '' } });
  assert.match(noCache?.error ?? '', /shared in the group/, 'no cache = refused');
});

test('a group run gets no mail; a DM run is not gated', async () => {
  assert.match((await groupRefusal('mail-search', { q: 'x' }, { env: {} }))?.error ?? '', /private DM/);
  assert.equal(await groupRefusal('cal-agenda', {}, { env: {} }), null);
  const dm = { env: { FOUNDRY_RUN_SCOPE: 'dm' }, openDb: () => assert.fail('a DM run never checks the cache') };
  assert.equal(await groupRefusal('mail-search', {}, dm), null);
  assert.equal(await groupRefusal('drive-read', { id: PRIVATE }, dm), null);
});

// --- the foundry-google CLI itself: the scope check runs before any Google call ----------

function runGoogleCli(args: string[], env: Record<string, string>) {
  const repo = join(import.meta.dirname, '../..');
  return new Promise<{ code: number; out: Record<string, unknown> }>((res) => {
    execFile(
      process.execPath,
      [join(repo, 'node_modules/tsx/dist/cli.mjs'), join(repo, 'src/skill/google.ts'), ...args],
      {
        // An engine run: no .env is read. The credentials are fake, so any request that reached
        // Google would fail with an auth or network error, not a scope refusal.
        env: {
          PATH: process.env.PATH ?? '',
          LOG_LEVEL: 'silent',
          GOOGLE_CLIENT_ID: 'x',
          GOOGLE_CLIENT_SECRET: 'x',
          GOOGLE_REFRESH_TOKEN: 'x',
          ...env,
        },
      },
      (err, stdout) => res({ code: err ? 1 : 0, out: JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as Record<string, unknown> }),
    );
  });
}

test('foundry-google refuses group-scoped commands before calling Google, and taints only what it reads', async () => {
  const state = mkdtempSync(join(tmpdir(), 'gscope-run-'));
  const env = { FOUNDRY_RUN_SCOPE: 'group', FOUNDRY_RUN_STATE: state, TELEGRAM_CHAT_ID: '-100', FOUNDRY_DB_PATH: cache() };
  const mail = await runGoogleCli(['mail-search', '--q', 'from:bob'], env);
  assert.equal(mail.out.ok, false);
  assert.match(String(mail.out.error), /private DM/);
  const drive = await runGoogleCli(['drive-read', '--id', PRIVATE], env);
  assert.match(String(drive.out.error), /shared in the group/);
  // A scope env that is missing or garbled counts as the group.
  const garbled = await runGoogleCli(['mail-search', '--q', 'x'], { ...env, FOUNDRY_RUN_SCOPE: 'DM ' });
  assert.match(String(garbled.out.error), /private DM/);
  assert.deepEqual(readdirSync(state), [], 'a refused command read nothing, so nothing is tainted');
});
