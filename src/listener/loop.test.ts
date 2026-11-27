// The poll loop: ingest + checkpoint in one transaction, allowlist scoping, and a handler that
// throws doesn't stall ingest (Q3).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Update } from 'grammy/types';
import { openDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { makeRepos } from '../db/repos/index.js';
import type { Api } from '../telegram/client.js';
import { runLoop } from './loop.js';

const GROUP = -100;
const STRANGER = -999;

const upd = (id: number, chat: number, text = 'hi'): Update =>
  ({
    update_id: id,
    message: { message_id: id, date: 1, chat: { id: chat, type: 'supergroup', title: 'x' }, from: { id: 5, is_bot: false, first_name: 'A' }, text },
  }) as unknown as Update;

/** A getUpdates that serves `batches` in turn, then aborts the loop. Records each offset. */
function fakeApi(batches: Update[][], controller: AbortController) {
  const offsets: number[] = [];
  const api = {
    getUpdates: async (o: { offset: number }) => {
      offsets.push(o.offset);
      const next = batches.shift();
      if (!next) {
        controller.abort();
        return [];
      }
      return next;
    },
  } as unknown as Api;
  return { api, offsets };
}

function setup() {
  const db = openDb(':memory:');
  migrate(db);
  return { db, repos: makeRepos(db) };
}

test('each batch is stored and the checkpoint advanced; only allowlisted chats reach the handler', async () => {
  const { db, repos } = setup();
  const controller = new AbortController();
  const { api, offsets } = fakeApi([[upd(10, GROUP), upd(11, STRANGER)], [upd(12, GROUP)]], controller);
  const seen: number[][] = [];
  await runLoop({
    db,
    api,
    repos,
    allowedChatIds: [GROUP],
    pollTimeoutS: 0,
    signal: controller.signal,
    onUpdates: async (u) => void seen.push(u.map((x) => x.update_id)),
  });
  assert.deepEqual(offsets, [1, 12, 13], 'each poll asks for the next update id');
  assert.equal(repos.checkpoint.get().last_update_id, 12);
  assert.deepEqual(seen, [[10], [12]], 'the stranger’s message is never handed on');
  assert.equal(repos.messages.unhandled().length, 2, 'only the allowlisted messages are stored');
});

test('a restart resumes from the checkpoint, and a replayed update is stored once', async () => {
  const { db, repos } = setup();
  repos.checkpoint.advanceUpdateId(20);
  const controller = new AbortController();
  const { api, offsets } = fakeApi([[upd(20, GROUP), upd(21, GROUP)]], controller);
  await runLoop({ db, api, repos, allowedChatIds: [GROUP], pollTimeoutS: 0, signal: controller.signal });
  assert.equal(offsets[0], 21);
  // Telegram re-delivering 21 (it was never acked) dedups on the update_id key.
  const again = new AbortController();
  const replay = fakeApi([[upd(21, GROUP)]], again);
  await runLoop({ db, api: replay.api, repos, allowedChatIds: [GROUP], pollTimeoutS: 0, signal: again.signal });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n, 2);
  assert.equal(repos.checkpoint.get().last_update_id, 21);
});

test('a handler that throws does not stop ingest', async () => {
  const { db, repos } = setup();
  const controller = new AbortController();
  const { api } = fakeApi([[upd(1, GROUP)], [upd(2, GROUP)]], controller);
  let calls = 0;
  await runLoop({
    db,
    api,
    repos,
    allowedChatIds: [GROUP],
    pollTimeoutS: 0,
    signal: controller.signal,
    onUpdates: async () => {
      calls++;
      throw new Error('boom');
    },
  });
  assert.equal(calls, 2);
  assert.equal(repos.checkpoint.get().last_update_id, 2);
});
