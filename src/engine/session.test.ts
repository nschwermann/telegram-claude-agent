// Session resume and retry (B1), "did this run send?" by run id (B6 + the audit-failure gap),
// and one turn at a time per chat (B6).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { makeRepos, type Repos } from '../db/repos/index.js';
import { fakeClaude } from '../testing/fakeClaude.js';
import { isResumeMissing, runInChatSession } from './session.js';

const GROUP = -100;
const DM = 42;

function setup() {
  const fake = fakeClaude();
  const db = openDb(fake.cfg.dbPath);
  migrate(db);
  const repos: Repos = makeRepos(db);
  const turn = (prompt: string, chatId = DM, runId?: string) =>
    runInChatSession({ cfg: fake.cfg, repos }, { chatId, prompt, runId });
  return { ...fake, repos, turn };
}

/** Point the chat at a warm stored session, so the next turn resumes it. */
function warm(repos: Repos, chatId: number, sessionId = 'old-session') {
  repos.chatSessions.set(chatId, sessionId, Date.now(), []);
}

test('isResumeMissing matches only the CLI’s missing-session errors', () => {
  assert.equal(isResumeMissing('claude exited 1: No conversation found with session ID: 0000'), true);
  assert.equal(isResumeMissing('claude exited 1: Error: --resume requires a valid session ID or session title'), true);
  assert.equal(isResumeMissing('engine timeout after 300000ms'), false);
  assert.equal(isResumeMissing('claude exited 1: boom'), false);
  assert.equal(isResumeMissing(undefined), false);
});

test('a missing stored session is dropped and the turn retried fresh, once', async () => {
  const { repos, turn, runs } = setup();
  warm(repos, DM);
  const r = await turn('[missing-session] hello');
  assert.equal(r.ok, true);
  assert.deepEqual(
    runs().map((x) => x.resume),
    ['old-session', null],
    'one resume, then one fresh run',
  );
  assert.equal(runs()[0]!.runId, runs()[1]!.runId, 'the retry is the same turn');
  assert.match(repos.chatSessions.get(DM)!.session_id, /^fresh-/);
});

test('a resumed run that fails for any other reason is not re-run (it may have sent)', async () => {
  const { repos, turn, runs } = setup();
  warm(repos, DM);
  const r = await turn('[send] [fail] hello');
  assert.equal(r.ok, false);
  assert.equal(runs().length, 1, 'no second run, so no second reply');
  assert.equal(r.sent, true);
  assert.equal(repos.chatSessions.get(DM), undefined, 'the failed run’s session is not resumed');

  warm(repos, DM);
  await turn('[fail] hello');
  assert.equal(runs().length, 2, 'not even when it sent nothing');
});

test('sent counts only this run’s posts, or its marker when the audit row was lost', async () => {
  const { repos, turn } = setup();
  // Another chat's turn posting at the same time must not hide this one's prose-only answer.
  repos.posts.insert({ type: 'reply', text: 'other', chat_id: GROUP, run_id: 'someone-else' });
  const quiet = await turn('[say:here is your answer]');
  assert.equal(quiet.sent, false);
  assert.equal(quiet.text, 'here is your answer');

  const spoke = await turn('[send]');
  assert.equal(spoke.sent, true);
  assert.equal(repos.posts.countByRun(spoke.runId), 1, 'the posts row carries the run id');

  const lostAudit = await turn('[mark-sent]');
  assert.equal(lostAudit.sent, true, 'a send whose posts row failed still counts');
  assert.equal(repos.posts.countByRun(lostAudit.runId), 0);
});

test('turns on one chat never overlap; turns on different chats may', async () => {
  const { turn, runs } = setup();
  await Promise.all([turn('[sleep:300] a', DM), turn('[sleep:300] b', DM), turn('[sleep:300] c', GROUP)]);
  const all = runs();
  assert.equal(all.length, 3);
  assert.ok(all.every((r) => !r.overlap), 'no run saw another on its chat still going');
  const dm = all.filter((r) => r.chat === String(DM)).sort((a, b) => a.start - b.start);
  assert.ok(dm[1]!.start >= dm[0]!.end, 'the second DM turn started after the first ended');
  const group = all.find((r) => r.chat === String(GROUP))!;
  assert.ok(group.start < dm[0]!.end, 'the group turn ran alongside the DM');
});

test('the second turn on a chat resumes the session the first one stored', async () => {
  const { turn, runs } = setup();
  await Promise.all([turn('one'), turn('two')]);
  const [first, second] = runs();
  assert.equal(first!.resume, null);
  assert.match(second!.resume ?? '', /^fresh-/, 'not a second fresh session racing the first');
});

test('the prompt reaches claude on stdin, never on argv (argv is visible in ps)', async () => {
  const { turn, runs } = setup();
  const secret = 'dm text: my bank PIN is 4321 — naïve ünïcode ✓';
  await turn(`[say:ok] ${secret}`);
  const [run] = runs();
  assert.ok(run, 'the engine ran');
  assert.ok(run.prompt.includes(secret), 'the whole prompt arrived on stdin, multi-byte characters intact');
  assert.equal(run.argv.includes('PIN'), false, 'no prompt text in argv');
  assert.ok((JSON.parse(run.argv) as string[]).includes('-p'));
});
