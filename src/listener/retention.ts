// Opt-in retention (MESSAGE_RETENTION_DAYS). Unset, the bot keeps everything, as it always
// has. Set to N, it runs at startup and then daily and:
//   - nulls `messages.raw` (the full Telegram update) for messages older than N days. The row
//     keeps its text, sender, ids and entities, so get-new-messages and the Drive group check
//     still work; attachment metadata and the forward marker go. A message with no raw counts
//     as possibly forwarded (isForwarded), so pruning never makes a forward look like the
//     owner's own words.
//   - deletes downloaded files under DOWNLOAD_DIR last modified more than N days ago. Inbox
//     notes keep the extracted text; their `DOWNLOAD_DIR/…` pointer then names a deleted file.
// Vault notes are never touched: the vault belongs to the owner.
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Repos } from '../db/repos/index.js';
import { childLogger } from '../logger.js';

const log = childLogger('retention');

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionDeps {
  repos: Pick<Repos, 'messages'>;
  downloadDir: string;
  /** Keep this many days; undefined = keep everything (the default). */
  days: number | undefined;
}

/** Delete regular files under `dir` (recursively) last modified before `cutoffMs`. Symlinks are
 *  neither followed nor removed. Returns how many files went. */
function pruneFiles(dir: string, cutoffMs: number): number {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0; // no download dir yet
  }
  let removed = 0;
  for (const name of entries) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isDirectory()) removed += pruneFiles(p, cutoffMs);
    else if (st.isFile() && st.mtimeMs < cutoffMs) {
      rmSync(p, { force: true });
      removed++;
    }
  }
  return removed;
}

/** One retention pass. A no-op when no retention is configured. */
export function pruneOnce(deps: RetentionDeps, nowMs = Date.now()): { messages: number; files: number } {
  if (deps.days === undefined) return { messages: 0, files: 0 };
  const cutoffMs = nowMs - deps.days * DAY_MS;
  const messages = deps.repos.messages.clearRawBefore(Math.floor(cutoffMs / 1000));
  const files = pruneFiles(deps.downloadDir, cutoffMs);
  if (messages > 0 || files > 0) log.info({ days: deps.days, messages, files }, 'retention: pruned old message payloads and downloads');
  return { messages, files };
}

/** Prune now, then once a day until `signal` aborts. Does nothing when retention is unset. */
export function startRetention(deps: RetentionDeps, signal: AbortSignal, intervalMs = DAY_MS): void {
  if (deps.days === undefined) return;
  const tick = () => {
    if (signal.aborted) return;
    try {
      pruneOnce(deps);
    } catch (err) {
      log.error({ err: err instanceof Error ? err.message : String(err) }, 'retention pass failed');
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
}
