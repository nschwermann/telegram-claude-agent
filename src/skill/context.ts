// Shared execution context for the `foundry-tg` skill CLI. Built once per invocation.
// Secrets/paths arrive (absolute) via the env that the engine wrapper injects.
import { loadSkillConfig, type SkillConfig } from '../config.js';
import { openDb, type DB } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { makeRepos, type Repos } from '../db/repos/index.js';
import { makeApi, type Api } from '../telegram/client.js';

export interface Ctx {
  cfg: SkillConfig;
  db: DB;
  repos: Repos;
  api: Api;
}

export type Flags = Record<string, string | boolean>;

export function makeCtx(): Ctx {
  const cfg = loadSkillConfig();
  const db = openDb(cfg.dbPath);
  // migrate() is idempotent (a no-op once the listener has created the schema) — safe to
  // call so the CLI also works standalone after `pnpm db:init`.
  migrate(db);
  const repos = makeRepos(db);
  const api = makeApi(cfg.botToken);
  return { cfg, db, repos, api };
}

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
