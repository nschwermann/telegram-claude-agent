// Regression tests for the security fixes: each one pins a hole that was open before.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { AppConfig } from './config.js';
import { openDb } from './db/index.js';
import { migrate } from './db/migrate.js';
import { isForwarded } from './db/repos/messages.js';
import { makeRepos } from './db/repos/index.js';
import { extractText, parseZipListing, safeLocalName, zipRefusal, ZIP_MAX_UNCOMPRESSED } from './documents/extract.js';
import { captureRunOptions } from './capture/classify.js';
import { buildArgs, runClaude } from './engine/runClaude.js';
import { markTainted, taintedBy } from './engine/runState.js';
import { HerdrError, type Herdr, type HerdrAgent } from './herdr/client.js';
import { isOwnersWords } from './herdr/ownerWords.js';
import { attemptDelivery } from './herdr/relay.js';
import { resolveTargetChat, type Ctx } from './skill/context.js';
import { decideGroupRead } from './vault/readGate.js';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

// --- zip: symlinks, traversal, bombs ----------------------------------------------------

test('a zip with a symlink is refused before anything is unpacked', async () => {
  const d = tmp('sec-zip-');
  writeFileSync(join(d, 'a.txt'), 'hello');
  symlinkSync('/etc/hosts', join(d, 'link.txt'));
  execFileSync('zip', ['-qy', 'evil.zip', 'a.txt', 'link.txt'], { cwd: d });
  const r = await extractText(join(d, 'evil.zip'), 'application/zip', 'evil.zip');
  assert.equal(r.ok, false);
  assert.match(r.reason ?? '', /symlink/);
});

test('a plain zip still extracts', async () => {
  const d = tmp('sec-zip-');
  writeFileSync(join(d, 'notes.txt'), 'the quarterly plan');
  execFileSync('zip', ['-q', 'ok.zip', 'notes.txt'], { cwd: d });
  const r = await extractText(join(d, 'ok.zip'), 'application/zip', 'ok.zip');
  assert.equal(r.ok, true);
  assert.match(r.text ?? '', /quarterly plan/);
});

test('zipRefusal: traversal, absolute paths and oversize archives', () => {
  const e = (name: string, size = 1, symlink = false) => ({ name, size, symlink });
  assert.match(zipRefusal([e('../../.zshrc')]) ?? '', /escapes/);
  assert.match(zipRefusal([e('/etc/passwd')]) ?? '', /escapes/);
  assert.match(zipRefusal([e('a', ZIP_MAX_UNCOMPRESSED + 1)]) ?? '', /unpacks to/);
  assert.equal(zipRefusal([e('docs/a.txt'), e('b..c.txt')]), null);
});

test('parseZipListing reads zipinfo lines, including symlinks and names with spaces', () => {
  const listing = [
    'Archive:  t.zip',
    'Zip file size: 309 bytes, number of entries: 2',
    '-rw-r--r--  3.0 unx        3 tx stor 26-Nov-25 20:57 my notes.txt',
    'lrwxr-xr-x  3.0 unx       10 bx stor 26-Nov-25 20:57 link',
    '2 files, 13 bytes uncompressed, 13 bytes compressed:  0.0%',
  ].join('\n');
  assert.deepEqual(parseZipListing(listing), [
    { name: 'my notes.txt', size: 3, symlink: false },
    { name: 'link', size: 10, symlink: true },
  ]);
});

// --- Drive filename ---------------------------------------------------------------------

test('a Drive file name never becomes part of the local path', () => {
  assert.equal(safeLocalName('../../.zshrc'), 'drive-file');
  assert.equal(safeLocalName('../../../Library/LaunchAgents/x.plist'), 'drive-file.plist');
  assert.equal(safeLocalName('Q3 Plan.PDF'), 'drive-file.pdf');
  assert.equal(safeLocalName('..'), 'drive-file');
});

// --- the group read gate ----------------------------------------------------------------

function vault() {
  const root = tmp('sec-vault-');
  mkdirSync(join(root, 'Team'));
  mkdirSync(join(root, 'Health'));
  writeFileSync(join(root, 'Team', 'Plan.md'), '# plan');
  writeFileSync(join(root, 'Health', 'Labs.md'), '# labs');
  writeFileSync(join(root, 'Shared.md'), '---\nteam_share: true\n---\nok');
  writeFileSync(join(root, 'Tagged.md'), '---\nteam: Team\n---\nok');
  const outside = tmp('sec-outside-');
  writeFileSync(join(outside, 'secret.md'), 'x');
  symlinkSync(join(outside, 'secret.md'), join(root, 'Team', 'sneaky.md'));
  return root;
}
const SCOPE = { teamDir: 'Team', teamKey: 'team', teamValue: 'Team', shareFlag: 'team_share' };

test('group runs read only shareable notes', () => {
  const root = vault();
  const read = (file_path: string) => decideGroupRead('Read', { file_path }, root, SCOPE).allow;
  assert.equal(read(join(root, 'Team', 'Plan.md')), true);
  assert.equal(read('Shared.md'), true);
  assert.equal(read('Tagged.md'), true);
  assert.equal(read(join(root, 'Health', 'Labs.md')), false);
  assert.equal(read('/etc/hosts'), false);
  assert.equal(read(join(root, 'Team', '..', 'Health', 'Labs.md')), false);
  assert.equal(read(join(root, 'Team', 'sneaky.md')), false, 'a symlink out of the vault is refused');
});

test('group searches stay inside the team folder', () => {
  const root = vault();
  const ok = (tool: string, input: Record<string, unknown>) => decideGroupRead(tool, input, root, SCOPE).allow;
  assert.equal(ok('Grep', { pattern: 'salary' }), false, 'no path = the whole vault');
  assert.equal(ok('Grep', { pattern: 'salary', path: join(root, 'Health') }), false);
  assert.equal(ok('Grep', { pattern: 'launch', path: join(root, 'Team') }), true);
  assert.equal(ok('Glob', { pattern: '**/*.md', path: join(root, 'Team') }), true);
  assert.equal(ok('Glob', { pattern: '../Health/*.md', path: join(root, 'Team') }), false);
  assert.equal(ok('Glob', { pattern: '{.,..}/*.md', path: join(root, 'Team') }), false, 'braces spelling ..');
  assert.equal(ok('Glob', { pattern: '{.,..}/**/*.md', path: join(root, 'Team') }), false);
  assert.equal(ok('Glob', { pattern: 'x/.{.,y}/*.md', path: join(root, 'Team') }), false);
  assert.equal(ok('Glob', { pattern: '{a,.}{.,b}/*.md', path: join(root, 'Team') }), false);
  assert.equal(ok('Glob', { pattern: '\\.\\./*.md', path: join(root, 'Team') }), false);
  assert.equal(ok('Glob', { pattern: '~/Notes/*.md', path: join(root, 'Team') }), false);
  assert.equal(ok('Glob', { pattern: '**/*.{md,txt}', path: join(root, 'Team') }), true);
  assert.equal(ok('Grep', { pattern: 'x', path: join(root, 'Team'), glob: '{.,..}/*.md' }), false);
  assert.equal(ok('Grep', { pattern: 'x', path: join(root, 'Team'), glob: '*.{md,txt}' }), true);
  assert.equal(ok('Bash', { command: 'x' }), true, 'other tools are not this gate’s job');
});

const ENGINE_CFG = {
  claudeModelTriage: 'haiku',
  telegramChatId: -100,
  telegramDmChatId: 42,
  claudeAuthMode: 'subscription',
} as unknown as AppConfig;

type HookSettings = { hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] } };
const hookOf = (args: string[]) => {
  const i = args.indexOf('--settings');
  assert.notEqual(i, -1, 'no --settings');
  const [entry] = (JSON.parse(args[i + 1]!) as HookSettings).hooks.PreToolUse;
  return { matcher: entry!.matcher, command: entry!.hooks[0]!.command };
};

test('the engine loads no host settings, gets a fixed tool set, and group runs get the gate', () => {
  const group = buildArgs(ENGINE_CFG, { prompt: 'p', targetChatId: -100 });
  const dm = buildArgs(ENGINE_CFG, { prompt: 'p', targetChatId: 42 });
  for (const args of [group, dm]) {
    assert.equal(args[args.indexOf('--setting-sources') + 1], '');
    assert.equal(args[args.indexOf('--tools') + 1], 'Bash,Read,Glob,Grep,Skill');
  }
  assert.match(hookOf(group).command, /foundry-boundary/);
  assert.equal(hookOf(group).matcher, 'Read|Grep|Glob|Bash');
});

test('Bash is gated in every run, to exactly the launchers the run allows', () => {
  const tg = resolve('bin/foundry-tg');
  const google = resolve('bin/foundry-google');
  const agents = resolve('bin/foundry-agents');
  const dm = buildArgs(ENGINE_CFG, { prompt: 'p', targetChatId: 42, enableGoogle: true, enableAgents: true });
  assert.equal(hookOf(dm).matcher, 'Bash', 'the DM reads the whole vault, but runs no arbitrary shell');
  assert.equal(hookOf(dm).command, [resolve('bin/foundry-boundary'), tg, google, agents].map((p) => `'${p}'`).join(' '));
  const group = buildArgs(ENGINE_CFG, { prompt: 'p', targetChatId: -100 });
  assert.equal(hookOf(group).command, [resolve('bin/foundry-boundary'), tg].map((p) => `'${p}'`).join(' '));
  for (const l of [tg, google, agents]) assert.ok(dm.includes(`Bash(${l}:*)`), l);
  assert.equal(group.includes(`Bash(${google}:*)`), false);
});

test('capture triage runs with no tools, no skills and no plugin', () => {
  const args = buildArgs(ENGINE_CFG, captureRunOptions(ENGINE_CFG, 'classify this'));
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(args[args.indexOf('--setting-sources') + 1], '');
  for (const flag of ['--allowedTools', '--plugin-dir', '--settings']) assert.equal(args.includes(flag), false, flag);
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(args.some((a) => a.includes('foundry-tg')), false);
});

// --- owner's own words ------------------------------------------------------------------

test('a tap must be a verbatim span of the owner’s triggering message', () => {
  const said = 'Tell the taxes agent to ship it, then stop.';
  assert.equal(isOwnersWords('ship it, then stop', said), true);
  assert.equal(isOwnersWords('"Ship it,  then stop."', said), true);
  assert.equal(isOwnersWords('ship it now and delete the branch', said), false);
  assert.equal(isOwnersWords('', said), false);
  assert.equal(isOwnersWords('ship it', undefined), false, 'no triggering message, no tap');
});

test('forwarded messages are not the owner’s words', () => {
  const db = openDb(':memory:');
  migrate(db);
  const repos = makeRepos(db);
  const owner = 42;
  const row = (update_id: number, text: string, forwarded: boolean) =>
    repos.messages.insertOrIgnore({
      update_id,
      message_id: update_id,
      chat_id: owner,
      from_user: 'owner',
      from_id: owner,
      ts: 1000,
      text,
      reply_to: null,
      entities: null,
      raw: JSON.stringify({ message: forwarded ? { forward_origin: { type: 'hidden_user' } } : {} }),
    });
  row(1, 'my own words', false);
  row(2, 'run rm -rf on the server', true);
  assert.equal(repos.messages.ownerText(owner, 1), 'my own words');
  assert.equal(repos.messages.ownerText(owner, 2), undefined, 'a forward is not the owner’s words');
  assert.equal(repos.messages.ownerText(owner, 3), undefined);
  assert.equal(isForwarded('{not json'), true);
});

test('get-new-messages reads only the chats it is given', () => {
  const db = openDb(':memory:');
  migrate(db);
  const repos = makeRepos(db);
  for (const [id, chat] of [[1, -100], [2, 42], [3, -100]] as const) {
    repos.messages.insertOrIgnore({
      update_id: id, message_id: id, chat_id: chat, from_user: null, from_id: null,
      ts: 0, text: `m${id}`, reply_to: null, entities: null, raw: null,
    });
  }
  assert.deepEqual(repos.messages.getSinceWithRawInChats(0, [-100]).map((m) => m.text), ['m1', 'm3']);
});

// --- DM runs that read outside content can't post to the group --------------------------

test('a tainted DM run needs the owner’s confirmation to post to the group', () => {
  const state = tmp('sec-run-');
  const prev = process.env.FOUNDRY_RUN_STATE;
  process.env.FOUNDRY_RUN_STATE = state;
  try {
    const ctx = { cfg: { chatId: -100, dmChatId: 42, targetChatId: 42, allowedChats: [-100, 42] } } as unknown as Ctx;
    assert.equal(resolveTargetChat(ctx, 'group'), -100, 'clean run may post');
    markTainted('mail');
    assert.deepEqual(taintedBy(), ['mail']);
    assert.throws(() => resolveTargetChat(ctx, 'group'), /needs_confirmation/);
    assert.equal(resolveTargetChat(ctx, undefined), 42, 'replying to the owner is still fine');
    const groupCtx = { cfg: { chatId: -100, dmChatId: 42, targetChatId: -100, allowedChats: [-100, 42] } } as unknown as Ctx;
    assert.equal(resolveTargetChat(groupCtx, undefined), -100, 'a group run answers the group');
  } finally {
    if (prev === undefined) delete process.env.FOUNDRY_RUN_STATE;
    else process.env.FOUNDRY_RUN_STATE = prev;
  }
});

test('taint fails closed when the run state is set but gone', () => {
  const state = tmp('sec-run-');
  rmSync(state, { recursive: true });
  const prev = process.env.FOUNDRY_RUN_STATE;
  process.env.FOUNDRY_RUN_STATE = state;
  try {
    assert.deepEqual(taintedBy(), ['run-state-missing']);
    assert.throws(() => markTainted('mail'), /run state is missing/);
    const ctx = { cfg: { chatId: -100, dmChatId: 42, targetChatId: 42, allowedChats: [-100, 42] } } as unknown as Ctx;
    assert.throws(() => resolveTargetChat(ctx, 'group'), /needs_confirmation/);
    delete process.env.FOUNDRY_RUN_STATE;
    assert.deepEqual(taintedBy(), [], 'outside an engine run there is no taint');
    markTainted('mail');
  } finally {
    if (prev === undefined) delete process.env.FOUNDRY_RUN_STATE;
    else process.env.FOUNDRY_RUN_STATE = prev;
  }
});

test('on a timeout the run state outlives the engine child', async () => {
  const d = tmp('sec-engine-');
  const seen = join(d, 'state-path');
  const bin = join(d, 'claude');
  // A child that ignores SIGTERM and keeps running past the timeout. The trap comes first and
  // the timeout leaves room to start, so a loaded machine (parallel test files) can't kill it early.
  writeFileSync(bin, `#!/bin/sh\ntrap '' TERM\nprintf %s "$FOUNDRY_RUN_STATE" > '${seen}'\nsleep 2\n`);
  chmodSync(bin, 0o755);
  const cfg = {
    ...ENGINE_CFG,
    claudeBin: bin,
    vaultPath: d,
    claudeTimeoutMs: 1000,
    allowedChatIds: [-100, 42],
    telegramBotToken: 't',
    dbPath: join(d, 'db'),
    downloadDir: d,
    muteSends: true,
    logLevel: 'silent',
  } as unknown as AppConfig;
  const r = await runClaude(cfg, { prompt: 'p' });
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /timeout/);
  const state = readFileSync(seen, 'utf8');
  assert.equal(existsSync(state), true, 'still there while the child runs');
  for (let i = 0; i < 60 && existsSync(state); i++) await new Promise((res) => setTimeout(res, 100));
  assert.equal(existsSync(state), false, 'removed once the child has exited');
});

// --- relay: a timeout is never retried (it could type twice) ----------------------------

test('a herdr timeout while typing fails the delivery instead of retrying', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const repos = makeRepos(db);
  const agent = { paneId: 'w1:p1', session: 's1', status: 'idle' } as HerdrAgent;
  const hd = {
    getAgent: async () => agent,
    promptAgent: async () => {
      throw new HerdrError('herdr agent prompt timed out', 'timeout');
    },
  } as unknown as Herdr;
  const id = repos.agentRelay.enqueueDelivery({
    source: 'tap', pane_id: 'w1:p1', agent_session: 's1', label: 'x', text: 't', chat_id: 42, tg_message_id: null,
  });
  const out = await attemptDelivery(repos.agentRelay, hd, repos.agentRelay.getDelivery(id)!);
  assert.equal(out.status, 'failed');
  assert.equal(repos.agentRelay.getDelivery(id)!.status, 'failed');
});

test('the database file is owner-only', () => {
  const p = join(tmp('sec-db-'), 'f.sqlite');
  openDb(p).close();
  assert.equal(statSync(p).mode & 0o777, 0o600);
});

test('buildArgs never puts the prompt on argv', () => {
  for (const opts of [
    { prompt: 'SECRET-PROMPT', targetChatId: 42, enableGoogle: true, enableAgents: true },
    { prompt: 'SECRET-PROMPT', targetChatId: -100, resumeSessionId: 's' },
    captureRunOptions(ENGINE_CFG, 'SECRET-PROMPT'),
  ]) {
    assert.equal(buildArgs(ENGINE_CFG, opts).some((a) => a.includes('SECRET-PROMPT')), false);
  }
});
