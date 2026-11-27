// Loads this checkout's `.env` into process.env. The file is found from this module's own
// location (src/ or dist/, one level below the repo root), never from the working directory:
// the skill CLIs run with cwd = the vault, and a `.env` there must not configure them.
//
// Inside an engine run (FOUNDRY_RUN_STATE is set) nothing is read from disk at all: the
// listener injected exactly the environment the run gets (engine/runClaude.ts). Run by hand,
// from any directory, a skill CLI reads the repo's `.env`, as the listener and scripts do.
//
// Entry points import this module first, before anything that reads the environment at
// import time (the logger reads LOG_LEVEL).
import { config } from 'dotenv';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ENV_FILE = join(REPO_ROOT, '.env');

/** Fill unset variables in `env` from `file` (this checkout's .env), unless this process is
 *  part of an engine run. A missing file is fine: every key has a default or is checked later. */
export function loadRepoEnv(env: NodeJS.ProcessEnv = process.env, file: string = REPO_ENV_FILE): void {
  if (env.FOUNDRY_RUN_STATE) return;
  config({ path: file, quiet: true, processEnv: env as Record<string, string> });
}

loadRepoEnv();
