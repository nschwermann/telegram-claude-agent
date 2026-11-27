// The skill CLIs run with cwd = the vault. Their config must come from the env the engine
// injected, or (run by hand) from this checkout's .env, never from a .env in the cwd.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { loadRepoEnv, REPO_ENV_FILE, REPO_ROOT } from './env.js';

const REPO = resolve(import.meta.dirname, '..');

test('the .env is this checkout’s, found from the module, not the cwd', () => {
  assert.equal(REPO_ROOT, REPO);
  assert.equal(REPO_ENV_FILE, join(REPO, '.env'));
});

test('loadRepoEnv fills unset keys by hand, and reads nothing inside an engine run', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'foundry-env-')), '.env');
  writeFileSync(file, 'TELEGRAM_CHAT_ID=-5\nLOG_LEVEL=debug\n');

  const byHand: NodeJS.ProcessEnv = { LOG_LEVEL: 'warn' };
  loadRepoEnv(byHand, file);
  assert.equal(byHand.TELEGRAM_CHAT_ID, '-5');
  assert.equal(byHand.LOG_LEVEL, 'warn', 'never overrides what the environment already says');

  const engineRun: NodeJS.ProcessEnv = { FOUNDRY_RUN_STATE: '/tmp/run' };
  loadRepoEnv(engineRun, file);
  assert.equal(engineRun.TELEGRAM_CHAT_ID, undefined, 'an engine run gets only the injected env');
});

test('a skill CLI ignores a .env in its working directory (the vault)', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'foundry-vault-env-'));
  writeFileSync(join(vault, '.env'), 'TELEGRAM_BOT_TOKEN=planted\nTELEGRAM_CHAT_ID=-1\nFOUNDRY_DB_PATH=./x.db\n');
  const out = await new Promise<string>((res) => {
    execFile(
      process.execPath,
      [join(REPO, 'node_modules/tsx/dist/cli.mjs'), join(REPO, 'src/skill/cli.ts'), 'get-new-messages'],
      // An engine run: FOUNDRY_RUN_STATE is set, so not even the repo's .env is read.
      { cwd: vault, env: { PATH: process.env.PATH, HOME: vault, FOUNDRY_RUN_STATE: vault, LOG_LEVEL: 'silent' } },
      (_err, stdout, stderr) => res(`${stdout}${stderr}`),
    );
  });
  assert.match(out, /Invalid skill configuration[\s\S]*botToken/, out);
  assert.doesNotMatch(out, /planted/);
});
