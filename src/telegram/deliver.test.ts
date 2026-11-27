import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AppConfig } from '../config.js';
import { openDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { makeRepos, type Repos } from '../db/repos/index.js';
import type { Api } from './client.js';
import { deliverReply } from './deliver.js';

const CHAT = -1001234567;

function tmpRepos(): { repos: Repos; lastText: (chatId: number) => string | null | undefined; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'foundry-deliver-'));
  const db = openDb(join(dir, 'test.sqlite'));
  migrate(db);
  return {
    repos: makeRepos(db),
    lastText: (chatId) =>
      (db.prepare('SELECT text FROM posts WHERE chat_id = ? ORDER BY post_id DESC LIMIT 1').get(chatId) as { text: string | null } | undefined)?.text,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Records what would have gone out, so we can assert on it without touching Telegram. */
function fakeApi(onSend?: () => void) {
  const sends: { chatId: number; text: string; replyTo?: number }[] = [];
  const api = {
    sendMessage: (chatId: number, text: string, opts?: { reply_parameters?: { message_id: number } }) => {
      onSend?.();
      sends.push({ chatId, text, replyTo: opts?.reply_parameters?.message_id });
      return Promise.resolve({ message_id: 1, date: 0 });
    },
  } as unknown as Api;
  return { api, sends };
}

const cfg = (muteSends: boolean): AppConfig => ({ muteSends }) as AppConfig;

test('deliverReply sends the text, threads the reply, and writes the audit row', async () => {
  const { repos, lastText, cleanup } = tmpRepos();
  const { api, sends } = fakeApi();
  try {
    const before = repos.posts.countByChat(CHAT);
    const res = await deliverReply(
      { cfg: cfg(false), repos, api },
      { chatId: CHAT, text: '  the report  ', replyTo: 142, reasoning: 'fallback' },
    );

    assert.equal(res.ok, true);
    assert.equal(res.muted, undefined);
    assert.deepEqual(sends, [{ chatId: CHAT, text: 'the report', replyTo: 142 }]);
    // The audit row is what makes the next turn's `sent` detection work.
    assert.equal(repos.posts.countByChat(CHAT), before + 1);
    assert.equal(lastText(CHAT), 'the report');
  } finally {
    cleanup();
  }
});

test('deliverReply honours MUTE_SENDS: audits but does not transmit', async () => {
  const { repos, cleanup } = tmpRepos();
  const { api, sends } = fakeApi();
  try {
    const res = await deliverReply({ cfg: cfg(true), repos, api }, { chatId: CHAT, text: 'quiet' });

    assert.equal(res.ok, true);
    assert.equal(res.muted, true);
    assert.deepEqual(sends, [], 'MUTE_SENDS must not reach Telegram');
    assert.equal(repos.posts.countByChat(CHAT), 1, 'but it must still be audited');
  } finally {
    cleanup();
  }
});

test('deliverReply refuses empty text and never audits a failed send', async () => {
  const { repos, cleanup } = tmpRepos();
  const { api } = fakeApi(() => {
    throw new Error('403: bot was blocked by the user');
  });
  try {
    const empty = await deliverReply({ cfg: cfg(false), repos, api }, { chatId: CHAT, text: '   ' });
    assert.equal(empty.ok, false);

    const failed = await deliverReply({ cfg: cfg(false), repos, api }, { chatId: CHAT, text: 'boom' });
    assert.equal(failed.ok, false);
    assert.match(failed.error ?? '', /blocked/);
    assert.equal(repos.posts.countByChat(CHAT), 0, 'a send that never landed must not be audited');
  } finally {
    cleanup();
  }
});

test('countByChat is scoped per chat', () => {
  const { repos, cleanup } = tmpRepos();
  try {
    repos.posts.insert({ type: 'reply', text: 'a', chat_id: CHAT });
    repos.posts.insert({ type: 'reply', text: 'b', chat_id: 123456789 });
    assert.equal(repos.posts.countByChat(CHAT), 1);
    assert.equal(repos.posts.countByChat(123456789), 1);
  } finally {
    cleanup();
  }
});

// The `sent` guard counts a run's posts across ALL chats, not the turn's own chat. A
// group-triggered turn that deliberately routes its answer to the DM (`--to dm`, because it
// judged the reply too sensitive for the channel) must read as "sent" — otherwise the fallback
// would push its text into the very chat it chose to avoid. Another run's posts don't count.
test('countByRun sees a send that was routed to another chat, and only that run’s', () => {
  const { repos, cleanup } = tmpRepos();
  try {
    repos.posts.insert({ type: 'reply', text: 'privately, boss', chat_id: 123456789, run_id: 'run-a' });
    repos.posts.insert({ type: 'reply', text: 'other turn', chat_id: CHAT, run_id: 'run-b' });
    assert.equal(repos.posts.countByChat(CHAT), 1, 'the group chat itself saw only the other run…');
    assert.equal(repos.posts.countByRun('run-a'), 1, '…but this turn did speak, so no fallback');
    assert.equal(repos.posts.countByRun('run-c'), 0);
  } finally {
    cleanup();
  }
});

