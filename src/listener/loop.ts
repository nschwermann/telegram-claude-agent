// The always-on long-poll loop. We own the offset (in SQLite), not grammY. The core
// invariant: ingest a batch into SQLite AND advance the checkpoint in a single
// transaction, then move the in-memory offset. A crash between fetch and commit loses
// nothing — Telegram re-delivers anything below an un-acked offset, and the update_id PK
// dedups on replay.
import type { Update } from 'grammy/types';
import type { DB } from '../db/index.js';
import type { Repos } from '../db/repos/index.js';
import { childLogger } from '../logger.js';
import type { Api } from '../telegram/client.js';
import { updateToMessageRow } from '../telegram/types.js';
import { sleep } from './shutdown.js';

const log = childLogger('listener');

export interface LoopDeps {
  db: DB;
  api: Api;
  repos: Repos;
  /** Chats the bot listens + reacts in (team group + optional DM). */
  allowedChatIds: number[];
  pollTimeoutS: number;
  signal: AbortSignal;
  /** Called after each batch is durably ingested. Trigger detection plugs in here.
   *  Handler errors are logged and swallowed — they never stall ingest. */
  onUpdates?: (updates: Update[]) => Promise<void>;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function runLoop(deps: LoopDeps): Promise<void> {
  const { db, api, repos, allowedChatIds, pollTimeoutS, signal } = deps;
  const allowed = new Set(allowedChatIds);
  const seenUnlisted = new Set<number>();

  let offset = repos.checkpoint.get().last_update_id + 1;
  let backoff = 1000;
  log.info({ offset, allowedChatIds }, 'listener loop started');

  const ingest = db.transaction((batch: Update[]) => {
    for (const u of batch) {
      const row = updateToMessageRow(u);
      if (row && allowed.has(row.chat_id)) {
        repos.messages.insertOrIgnore(row);
      } else if (u.message && !allowed.has(u.message.chat.id) && !seenUnlisted.has(u.message.chat.id)) {
        // Discovery aid: surface unlisted chat ids once (e.g. a new DM) so they can be
        // added to the allowlist. Their messages are otherwise ignored.
        seenUnlisted.add(u.message.chat.id);
        const chat = u.message.chat;
        log.info(
          { chatId: chat.id, type: chat.type, title: 'title' in chat ? chat.title : undefined },
          'saw message from a chat NOT in the allowlist — add its id to enable it',
        );
      }
    }
    const maxId = Math.max(...batch.map((u) => u.update_id));
    repos.checkpoint.advanceUpdateId(maxId);
  });

  while (!signal.aborted) {
    let updates: Update[];
    try {
      updates = await api.getUpdates(
        { offset, timeout: pollTimeoutS, limit: 100, allowed_updates: ['message'] },
        // Node's global AbortSignal is runtime-compatible; grammY's types reference the
        // abort-controller shim, so cast across the nominal gap.
        signal as unknown as Parameters<typeof api.getUpdates>[1],
      );
      backoff = 1000; // reset after a clean poll
    } catch (err) {
      if (signal.aborted) break;
      log.warn({ err: errMsg(err), backoff }, 'getUpdates failed; backing off');
      await sleep(backoff, signal);
      backoff = Math.min(backoff * 2, 30_000) + Math.floor(Math.random() * 250);
      continue;
    }

    if (updates.length === 0) continue; // long-poll timed out with nothing new

    ingest(updates);
    offset = Math.max(...updates.map((u) => u.update_id)) + 1;
    log.debug({ count: updates.length, offset }, 'ingested batch');

    // Reactive triggers fire ONLY for allowlisted chats (team group + optional DM). Anyone
    // can add the bot to another group; scoping here prevents a stranger's message from
    // spawning claude -p on this machine. Capture storage is already chat-scoped above.
    if (deps.onUpdates) {
      const inChat = updates.filter((u) => u.message && allowed.has(u.message.chat.id));
      if (inChat.length > 0) {
        try {
          await deps.onUpdates(inChat);
        } catch (err) {
          log.error({ err: errMsg(err) }, 'onUpdates handler failed (non-fatal)');
        }
      }
    }
  }

  log.info('listener loop exited');
}
