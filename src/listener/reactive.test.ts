// The reactive path off the poll loop (B2), at-least-once with a restart re-drive (B3), and the
// trigger pre-filter. The engine is the fake `claude` in src/testing/fakeClaude.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Update } from 'grammy/types';
import { openDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { migrations } from '../db/migrations.js';
import { makeRepos, type Repos } from '../db/repos/index.js';
import { RateLimiter } from '../engine/rateLimit.js';
import type { Api } from '../telegram/client.js';
import { updateToMessageRow } from '../telegram/types.js';
import { fakeClaude } from '../testing/fakeClaude.js';
import { makeDispatcher, redrivePending, REDRIVE_WINDOW_S } from './dispatch.js';
import { makeDraftConfirmer } from './groupDrafts.js';
import { makeReactiveTrigger, shouldRespond } from './trigger.js';

const GROUP = -100;
const DM = 42;
const BOT = 1;

let nextId = 1000;
function msg(chat: number, text: string, opts: { from?: number; date?: number } = {}): Update {
  const id = nextId++;
  const isDm = chat === DM;
  return {
    update_id: id,
    message: {
      message_id: id,
      date: opts.date ?? Math.floor(Date.now() / 1000),
      chat: isDm ? { id: DM, type: 'private', first_name: 'O' } : { id: GROUP, type: 'supergroup', title: 'T' },
      from: { id: opts.from ?? (isDm ? DM : 7), is_bot: false, first_name: 'U', username: 'u' },
      text,
    },
  } as unknown as Update;
}

function setup(over: { mute?: boolean; perHour?: number } = {}) {
  const fake = fakeClaude({ mute: over.mute ?? false });
  const db = openDb(fake.cfg.dbPath);
  migrate(db);
  const repos: Repos = makeRepos(db);
  const api = {
    sendChatAction: async () => true,
    setMessageReaction: async () => true,
    sendMessage: async () => ({ message_id: 1, date: 1 }),
  } as unknown as Api;
  const controller = new AbortController();
  const rateLimiter = new RateLimiter(over.perHour ?? 100);
  const reactive = makeReactiveTrigger({
    cfg: fake.cfg,
    repos,
    rateLimiter,
    api,
    botId: BOT,
    botUsername: 'brokk_bot',
    signal: controller.signal,
  });
  const dispatch = makeDispatcher({
    cfg: fake.cfg,
    repos,
    botId: BOT,
    routeAgentReplies: async (u) => u,
    confirmDrafts: makeDraftConfirmer({ cfg: fake.cfg, repos, api }),
    reactive,
  });
  /** What the poll loop does: store the batch, then hand it to dispatch. */
  const ingest = (updates: Update[]) => {
    for (const u of updates) repos.messages.insertOrIgnore(updateToMessageRow(u)!);
    return dispatch(updates);
  };
  const handled = (u: Update) =>
    (db.prepare('SELECT handled_at FROM messages WHERE update_id = ?').get(u.update_id) as { handled_at: number | null })
      .handled_at !== null;
  return { ...fake, db, repos, reactive, dispatch, ingest, handled, controller, rateLimiter };
}

test('the poll loop does not wait for the engine', async () => {
  const s = setup();
  const t0 = Date.now();
  await s.ingest([msg(DM, 'slow one [sleep:600]')]);
  assert.ok(Date.now() - t0 < 300, 'dispatch returned while the turn was still running');
  await s.reactive.idle();
  assert.equal(s.runs().length, 1);
});

test('a DM and a group mention in one batch both get a turn', async () => {
  const s = setup();
  const dm = msg(DM, 'what is on today?');
  const group = msg(GROUP, '@brokk_bot status?');
  const chatter = msg(GROUP, 'lunch anyone');
  await s.ingest([dm, group, chatter]);
  assert.equal(s.handled(chatter), true, 'a non-trigger is handled at once');
  assert.equal(s.handled(dm), false, 'a trigger is not handled until its turn is over');
  await s.reactive.idle();
  const triggers = s.runs().map((r) => Number(r.trigger)).sort();
  assert.deepEqual(triggers, [dm.update_id, group.update_id].sort());
  assert.equal(s.handled(dm) && s.handled(group), true);
});

test('triggers that queue while a turn runs are answered together, on one token', async () => {
  const s = setup();
  const first = msg(DM, 'first [sleep:500]');
  await s.ingest([first]);
  const second = msg(DM, 'second');
  const third = msg(DM, 'third');
  await s.ingest([second]);
  await s.ingest([third]);
  await s.reactive.idle();

  const runs = s.runs();
  assert.equal(runs.length, 2, 'one turn for the first, one for the two that queued');
  assert.equal(runs[1]!.trigger, `${second.message!.message_id},${third.message!.message_id}`, 'a tap may use any of them');
  assert.ok(runs[1]!.prompt.includes(`[#${second.message!.message_id}]`), 'the prompt lists every message');
  assert.ok(runs[1]!.prompt.includes(`[#${third.message!.message_id}]`));
  assert.ok(runs[1]!.prompt.includes(`--reply-to ${third.message!.message_id}`));
  assert.ok(runs[1]!.start >= runs[0]!.end, 'turns in one chat run in order');
  assert.equal(s.rateLimiter.count, 2, 'one rate-limit token per engine run');
  for (const u of [first, second, third]) assert.equal(s.handled(u), true);
  const rid = (u: Update) =>
    (s.db.prepare('SELECT run_id FROM messages WHERE update_id = ?').get(u.update_id) as { run_id: string }).run_id;
  assert.equal(rid(second), rid(third), 'the coalesced messages share the run id');
  assert.equal(rid(third), runs[1]!.runId);
});

test('a held draft is confirmed while an engine turn is still running', async () => {
  const s = setup();
  const draft = s.repos.groupDrafts.create({ dm_chat_id: DM, text: 'Launch is Friday.' });
  await s.ingest([msg(GROUP, '@brokk_bot long question [sleep:800]')]);
  const yes = msg(DM, 'yes');
  await s.ingest([yes]);
  assert.equal(s.repos.groupDrafts.get(draft)!.status, 'posted', 'posted before the group turn finished');
  assert.equal(s.handled(yes), true, 'the consumed yes is handled');
  assert.equal(s.runs().length, 0, 'the engine turn is still going');
  await s.reactive.idle();
});

test('MUTE and the rate cap mark triggers handled without a run', async () => {
  const muted = setup({ mute: true });
  const a = msg(DM, 'hi');
  await muted.ingest([a]);
  await muted.reactive.idle();
  assert.equal(muted.runs().length, 0);
  assert.equal(muted.handled(a), true);

  const capped = setup({ perHour: 0 });
  const b = msg(DM, 'hi');
  await capped.ingest([b]);
  await capped.reactive.idle();
  assert.equal(capped.runs().length, 0);
  assert.equal(capped.handled(b), true);
});

test('shutdown kills the running turn and leaves its messages for the re-drive', async () => {
  const s = setup();
  const a = msg(DM, 'long [sleep:5000] [send]');
  await s.ingest([a]);
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  s.controller.abort();
  await s.reactive.idle();
  assert.ok(Date.now() - t0 < 3000, 'the child was killed, not waited out');
  assert.equal(s.handled(a), false);
  assert.equal(s.repos.posts.countByRun(s.repos.messages.unhandled()[0]!.run_id!), 0);
});

test('at startup, recent unhandled triggers are re-driven; stale and answered ones are not', async () => {
  const s = setup();
  const now = Math.floor(Date.now() / 1000);
  const store = (u: Update, runId?: string) => {
    s.repos.messages.insertOrIgnore(updateToMessageRow(u)!);
    if (runId) s.repos.messages.setRunId([u.update_id], runId);
    return u;
  };
  const fresh = store(msg(DM, 'never answered'));
  const interrupted = store(msg(GROUP, '@brokk_bot killed mid-turn'), 'run-killed');
  const answered = store(msg(GROUP, '@brokk_bot answered before the crash'), 'run-done');
  s.repos.posts.insert({ type: 'reply', text: 'done', chat_id: GROUP, run_id: 'run-done' });
  const stale = store(msg(DM, 'from before a long outage', { date: now - REDRIVE_WINDOW_S - 60 }));

  const out = await redrivePending({ repos: s.repos, allowedChatIds: s.cfg.allowedChatIds, dispatch: s.dispatch }, now);
  assert.deepEqual(out, { redriven: 2, stale: 1, answered: 1 });
  await s.reactive.idle();
  const triggers = s.runs().map((r) => Number(r.trigger)).sort();
  assert.deepEqual(triggers, [fresh.update_id, interrupted.update_id].sort(), 'no second reply to the answered one');
  for (const u of [fresh, interrupted, answered, stale]) assert.equal(s.handled(u), true);
  assert.equal(s.repos.messages.unhandled().length, 0);
});

test('migration 8 counts messages stored before it as handled; new ones start unhandled', () => {
  const db = openDb(':memory:');
  for (const m of migrations.filter((x) => x.version < 8)) {
    db.exec(m.up);
    db.pragma(`user_version = ${m.version}`);
  }
  const repos = makeRepos(db);
  repos.messages.insertOrIgnore({ ...updateToMessageRow(msg(DM, 'old'))! });
  migrate(db);
  assert.equal(repos.messages.unhandled().length, 0, 'not re-driven after the upgrade');
  repos.messages.insertOrIgnore(updateToMessageRow(msg(DM, 'new'))!);
  assert.equal(repos.messages.unhandled().length, 1);
});

test('shouldRespond matches the bot’s name and @username only as whole words', () => {
  const deps = { botId: BOT, botUsername: 'brokk_bot' };
  const yes = (t: string) => shouldRespond(msg(GROUP, t), deps);
  assert.equal(yes('hey @brokk_bot, status?'), true);
  assert.equal(yes('@brokk_bot2 status?'), false);
  assert.equal(yes('ask Brokk about it'), true);
  assert.equal(yes("Brokk's take?"), true);
  assert.equal(yes('brokkoli for lunch?'), false);
  assert.equal(yes('the brokken build again'), false);
  assert.equal(shouldRespond(msg(DM, 'anything'), deps), true, 'every DM message');
  assert.equal(shouldRespond(msg(GROUP, '@brokk_bot hi', { from: BOT }), deps), false, 'never itself');
});
