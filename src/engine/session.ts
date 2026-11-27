// Run the engine inside a chat's persistent `claude -p` session. Shared by BOTH paths that
// speak in a chat — the reactive @-mention reply (listener/trigger.ts) and the proactive
// capture-triggered response (capture/respond.ts).
//
// Why they must share it: both speak into the SAME Telegram chat, so they must speak into the
// same claude session. If the proactive path started its own session, Brokk would forget what
// he'd just volunteered the moment someone replied to him — and the persona would be re-sent
// on every turn.
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import { childLogger } from '../logger.js';
import { personaSystemPrompt } from './prompts.js';
import { runClaude, type EngineResult } from './runClaude.js';
import { mergeTaint, type TaintSource } from './runState.js';

const log = childLogger('session');

// Resume a chat's session if it was active within this window; otherwise start fresh so a
// brand-new day/topic doesn't drag along stale context (compaction handles length within it).
//
// Taint rides with the session: whatever outside content a run read stays in the resumed
// context, so the next run starts tainted (engine/runState.ts). Only a fresh session (rotation,
// expiry, or a failed resume) starts clean.
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface SessionDeps {
  cfg: AppConfig;
  repos: Repos;
  botUsername?: string;
}

export interface SessionResult extends EngineResult {
  /** Did this turn speak AT ALL — into any chat? True when the engine invoked the skill's
   *  send-* (which writes a posts row tagged with this run's id, and marks the run state even
   *  when that row can't be written). False means it answered into `text` and nothing reached
   *  Telegram, so the caller must deliver it or the user sees silence.
   *
   *  This is a guard on the engine, which is *asked* to send but not forced to: the longer a
   *  turn's tool sequence runs, the likelier that instruction gets lost and it just answers.
   *  The engine is never told the guard exists — it would only learn to lean on it. Callers
   *  must not deliver when this is true, or the reply goes out twice.
   *
   *  Deliberately not scoped to the turn's own chat: a turn may route its reply elsewhere
   *  (`--to dm` on a group question it judged too sensitive to answer in public). Any send at
   *  all means it routed on purpose. It is scoped to the run, though: another chat's turn
   *  posting at the same time doesn't count. */
  sent: boolean;
  /** This turn's run id (posts.run_id). */
  runId: string;
}

export interface SessionRunOpts {
  chatId: number;
  prompt: string;
  model?: string;
  enableGoogle?: boolean;
  enableAgents?: boolean;
  /** The Telegram messages this turn answers, oldest first (bound into the run's env for `tap`). */
  triggerMessageIds?: readonly number[];
  /** Taint of the triggering message itself, e.g. ['forward'] for a forwarded DM message. */
  turnTaint?: TaintSource[];
  /** The run id to tag this turn's posts with. Default: a fresh UUID. A caller that records
   *  the id before the run (the reactive queue, for its restart re-drive) passes its own. */
  runId?: string;
  /** Listener shutdown: kills the engine child. */
  signal?: AbortSignal;
  /** Wrap the engine call (e.g. to show a "typing…" indicator for the duration). */
  wrap?: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** The error `claude -p --resume <id>` gives when the session no longer exists (pruned, or a
 *  different machine/config dir): "No conversation found with session ID: <id>" on stderr,
 *  exit 1, nothing run. Checked against Claude Code 2.1.332. */
const RESUME_MISSING = /No conversation found with session ID|--resume requires a valid session/i;

export function isResumeMissing(error: string | undefined): boolean {
  return error !== undefined && RESUME_MISSING.test(error);
}

// One turn at a time per chat. Reactive and proactive turns both resume the chat's one session;
// two `--resume` runs of it at once would race (the last chat_sessions.set wins, and each
// run's context misses the other's turn).
const chatLocks = new Map<number, Promise<void>>();

async function withChatLock<T>(chatId: number, fn: () => Promise<T>): Promise<T> {
  const prev = chatLocks.get(chatId) ?? Promise.resolve();
  let release!: () => void;
  const tail = prev.then(() => new Promise<void>((r) => (release = r)));
  chatLocks.set(chatId, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (chatLocks.get(chatId) === tail) chatLocks.delete(chatId);
  }
}

/** Run one engine turn in `chatId`'s session, resuming it when it's still warm. Turns in one
 *  chat run one at a time. When the stored session no longer exists, it is dropped and the
 *  turn retried fresh, once. Any other failure is not retried: the run may already have sent
 *  its reply. */
export function runInChatSession(deps: SessionDeps, opts: SessionRunOpts): Promise<SessionResult> {
  return withChatLock(opts.chatId, () => runLocked(deps, opts));
}

async function runLocked(deps: SessionDeps, opts: SessionRunOpts): Promise<SessionResult> {
  const { cfg, repos } = deps;
  const runId = opts.runId ?? randomUUID();
  const prior = repos.chatSessions.get(opts.chatId);
  const resumeId =
    prior && Date.now() - prior.updated_at < SESSION_TTL_MS ? prior.session_id : undefined;
  let inherited: TaintSource[] = resumeId ? (prior?.taint ?? []) : [];

  const once = (resume?: string): Promise<EngineResult> => {
    const call = () =>
      runClaude(cfg, {
        prompt: opts.prompt,
        // Persona only on a fresh session; on resume it's already in the session history.
        systemPrompt: resume ? undefined : personaSystemPrompt(deps.botUsername),
        model: opts.model ?? cfg.claudeModelHeavy,
        targetChatId: opts.chatId,
        enableGoogle: opts.enableGoogle,
        enableAgents: opts.enableAgents,
        resumeSessionId: resume,
        triggerMessageIds: opts.triggerMessageIds,
        seedTaint: { inherited: resume ? inherited : [], turn: opts.turnTaint },
        runId,
        signal: opts.signal,
      });
    return opts.wrap ? opts.wrap(call) : call();
  };
  const sentBy = (r: EngineResult) => r.sentMarked === true || repos.posts.countByRun(runId) > 0;

  let result = await once(resumeId);
  if (!result.ok && resumeId) {
    // Either way the session is dropped: a failed run's context (whatever it read before it
    // failed) is never resumed, so its taint can't be lost.
    repos.chatSessions.clear(opts.chatId);
    inherited = [];
    if (isResumeMissing(result.error) && !sentBy(result) && !opts.signal?.aborted) {
      log.warn({ error: result.error }, 'stored session is gone; retrying with a fresh session');
      result = await once(undefined);
    } else {
      log.warn({ error: result.error }, 'resumed run failed; session dropped, not retried');
    }
  }

  repos.checkpoint.setLastRunAt(Date.now());
  // A resumed session keeps what it had read; a fresh one holds only this run's taint.
  if (result.ok && result.sessionId) {
    repos.chatSessions.set(opts.chatId, result.sessionId, Date.now(), mergeTaint(inherited, result.taint));
  }
  return { ...result, sent: sentBy(result), runId };
}
