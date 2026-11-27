import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { makeRepos } from '../db/repos/index.js';
import { isForwarded } from '../db/repos/messages.js';
import { pruneOnce, startRetention } from './retention.js';

const DAY_S = 24 * 60 * 60;
const NOW_MS = Date.UTC(2026, 10, 26, 12);
const NOW_S = NOW_MS / 1000;

function setup() {
  const db = openDb(':memory:');
  migrate(db);
  const repos = makeRepos(db);
  const say = (id: number, ageDays: number) =>
    repos.messages.insertOrIgnore({
      update_id: id, message_id: id, chat_id: 42, from_user: 'owner', from_id: 42, ts: NOW_S - ageDays * DAY_S,
      text: `m${id}`, reply_to: null, entities: null, raw: JSON.stringify({ message: { text: `m${id}` } }),
    });
  const raw = (id: number) => (db.prepare('SELECT raw FROM messages WHERE update_id = ?').get(id) as { raw: string | null }).raw;
  const dl = mkdtempSync(join(tmpdir(), 'foundry-retention-'));
  const file = (rel: string, ageDays: number) => {
    const p = join(dl, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, 'x');
    const t = (NOW_MS - ageDays * DAY_S * 1000) / 1000;
    utimesSync(p, t, t);
    return p;
  };
  return { repos, say, raw, dl, file };
}

test('retention is off by default: nothing is pruned', () => {
  const { repos, say, raw, dl, file } = setup();
  say(1, 400);
  const old = file('old.pdf', 400);
  assert.deepEqual(pruneOnce({ repos, downloadDir: dl, days: undefined }, NOW_MS), { messages: 0, files: 0 });
  assert.notEqual(raw(1), null);
  assert.equal(existsSync(old), true);
});

test('MESSAGE_RETENTION_DAYS nulls old payloads and deletes old downloads, keeping recent ones', () => {
  const { repos, say, raw, dl, file } = setup();
  say(1, 31);
  say(2, 29);
  const old = file('a_old.pdf', 31);
  const nested = file('sub/b_old.txt', 40);
  const fresh = file('c_new.pdf', 1);
  const target = file('../outside-target.txt', 400); // outside DOWNLOAD_DIR, reachable by a symlink
  symlinkSync(target, join(dl, 'link.txt'));

  assert.deepEqual(pruneOnce({ repos, downloadDir: dl, days: 30 }, NOW_MS), { messages: 1, files: 2 });
  assert.equal(raw(1), null, 'payload of the old message dropped');
  assert.notEqual(raw(2), null, 'a recent message keeps its payload');
  assert.equal(existsSync(old) || existsSync(nested), false);
  assert.equal(existsSync(fresh), true);
  assert.equal(existsSync(target), true, 'a symlink is never followed');
  assert.equal(repos.messages.ownerText(42, 1), undefined, 'a pruned message no longer counts as the owner’s words');
  assert.equal(isForwarded(null), true);
});

test('startRetention prunes at once, and not at all when unset', () => {
  const { repos, say, raw, dl } = setup();
  say(1, 10_000);
  const ac = new AbortController();
  startRetention({ repos, downloadDir: dl, days: undefined }, ac.signal);
  assert.notEqual(raw(1), null);
  startRetention({ repos, downloadDir: dl, days: 30 }, ac.signal);
  assert.equal(raw(1), null);
  ac.abort();
});
