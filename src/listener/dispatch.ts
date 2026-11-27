// What the listener does with a batch the poll loop has just ingested, and the startup re-drive
// of messages it never finished with.
//
// Order per batch: the owner's swipe-replies to agents go to their panes, then an owner "yes"
// may post a held group draft, then the reactive trigger queues engine turns (and returns at
// once), then capture buffers the group's messages. Only the first two are awaited by the poll
// loop, and neither waits for the engine.
//
// Every stored message starts unhandled (messages.handled_at NULL). The relay and draft steps
// mark what they consume; the trigger marks a non-trigger at once and a trigger when its turn is
// over. At startup, redrivePending() feeds recent unhandled messages through the same steps
// (not capture). A message whose engine run already posted is marked handled, not re-run.
//
// Capture is not re-driven: its debounce buffer lives in memory, so a restart loses the burst
// being collected (up to DEBOUNCE_MAX_WAIT_MS of group messages). They stay in the messages
// table, and the engine still sees them through get-new-messages.
import type { Update } from 'grammy/types';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import type { BurstAttachment, BurstMessage } from '../engine/prompts.js';
import { childLogger } from '../logger.js';
import type { ReactiveTrigger } from './trigger.js';

const log = childLogger('dispatch');

/** A trigger older than this at startup is not answered: after a long outage, a flood of
 *  stale replies would be worse than silence. */
export const REDRIVE_WINDOW_S = 10 * 60;

export interface DispatchDeps {
  cfg: AppConfig;
  repos: Repos;
  botId?: number;
  /** Returns the updates that were not the owner's replies to an agent. */
  routeAgentReplies: (updates: Update[]) => Promise<Update[]>;
  /** Returns the updates that were not an owner "yes" that posted a draft. */
  confirmDrafts: (updates: Update[]) => Promise<Update[]>;
  reactive: ReactiveTrigger;
  /** Passive capture (the debouncer), when enabled. */
  capture?: (item: BurstMessage) => void;
}

export type Dispatch = (updates: Update[], opts?: { redrive?: boolean }) => Promise<void>;

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function makeDispatcher(deps: DispatchDeps): Dispatch {
  const { cfg, repos } = deps;
  /** Mark the updates a step consumed (in `before`, not in `after`). */
  const consumed = (before: Update[], after: Update[]) => {
    const kept = new Set(after.map((u) => u.update_id));
    const ids = before.filter((u) => !kept.has(u.update_id)).map((u) => u.update_id);
    if (ids.length > 0) repos.messages.markHandled(ids);
  };

  return async function dispatch(all, opts = {}) {
    let updates: Update[];
    try {
      updates = await deps.routeAgentReplies(all);
    } catch (err) {
      // Fail closed for the agent's reply (it isn't re-routed to Brokk as if meant for him) —
      // but never let the relay stall the rest of the batch.
      log.error({ err: errMsg(err) }, 'agent reply routing failed');
      updates = all.filter((u) => !(u.message?.reply_to_message && u.message.chat.id === cfg.telegramDmChatId));
    }
    consumed(all, updates);
    if (updates.length === 0) return;

    const beforeDrafts = updates;
    try {
      updates = await deps.confirmDrafts(updates);
    } catch (err) {
      // Never let a draft check stall the batch; the draft stays pending until it lapses.
      log.error({ err: errMsg(err) }, 'draft confirmation failed');
    }
    consumed(beforeDrafts, updates);
    if (updates.length === 0) return;

    deps.reactive.enqueue(updates);

    if (deps.capture && !opts.redrive) {
      for (const u of updates) {
        const item = captureItem(u, cfg, deps.botId);
        if (item) deps.capture(item);
      }
    }
  };
}

/** The capture buffer's view of a group message, or null when it isn't captured. */
function captureItem(u: Update, cfg: AppConfig, botId?: number): BurstMessage | null {
  const m = u.message;
  // Capture is for the team group only. The owner's DM (personal mail, agent screens,
  // anything they tell the bot privately) must never be staged into the team's Inbox.
  if (!m || m.chat.id !== cfg.telegramChatId) return null;
  if (m.from?.is_bot || m.from?.id === botId) return null;
  // Capture text, captioned media, and bare file/photo drops (a file dropped in the
  // channel should always land in the Inbox — even with no caption).
  const text =
    m.text ??
    m.caption ??
    (m.document ? `[shared a file: ${m.document.file_name ?? 'document'}]` : undefined) ??
    (m.photo ? '[shared a photo]' : undefined) ??
    null;
  if (!text) return null;
  // Documents ride along so the pipeline can download + extract them. Photos are left as
  // the text placeholder above — the extractor has nothing to say about a JPEG.
  const attachments: BurstAttachment[] = m.document
    ? [{ fileId: m.document.file_id, fileName: m.document.file_name ?? null, mime: m.document.mime_type ?? null }]
    : [];
  return {
    from: m.from?.username ?? m.from?.first_name ?? null,
    ts: m.date,
    text,
    attachments,
    // Carried so a proactive response can reply in the right chat, to the right message.
    chatId: m.chat.id,
    messageId: m.message_id,
  };
}

export interface RedriveResult {
  redriven: number;
  /** Older than REDRIVE_WINDOW_S: marked handled, not answered. */
  stale: number;
  /** Their engine run had already posted: marked handled. */
  answered: number;
}

/** At startup, before polling: feed the messages the last process ingested but never finished
 *  with back through dispatch. Only recent ones, and never one whose run already posted. */
export async function redrivePending(
  deps: { repos: Repos; allowedChatIds: number[]; dispatch: Dispatch },
  nowSec = Math.floor(Date.now() / 1000),
): Promise<RedriveResult> {
  const { repos } = deps;
  const allowed = new Set(deps.allowedChatIds);
  const out: RedriveResult = { redriven: 0, stale: 0, answered: 0 };
  const skip: number[] = [];
  const again: Update[] = [];

  for (const row of repos.messages.unhandled()) {
    let update: Update | undefined;
    try {
      update = row.raw ? (JSON.parse(row.raw) as Update) : undefined;
    } catch {
      update = undefined;
    }
    if (!update?.message || !allowed.has(row.chat_id)) {
      skip.push(row.update_id);
    } else if (nowSec - row.ts > REDRIVE_WINDOW_S) {
      out.stale++;
      skip.push(row.update_id);
    } else if (row.run_id && repos.posts.countByRun(row.run_id) > 0) {
      out.answered++;
      skip.push(row.update_id);
    } else {
      again.push(update);
    }
  }
  if (skip.length > 0) repos.messages.markHandled(skip);
  if (again.length > 0) {
    out.redriven = again.length;
    await deps.dispatch(again, { redrive: true });
  }
  if (skip.length > 0 || again.length > 0) log.info(out, 're-drove messages left unhandled by the last run');
  return out;
}
