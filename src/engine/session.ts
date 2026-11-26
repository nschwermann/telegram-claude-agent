// Run the engine inside a chat's persistent `claude -p` session. Shared by BOTH paths that
// speak in a chat — the reactive @-mention reply (listener/trigger.ts) and the proactive
// capture-triggered response (capture/respond.ts).
//
// Why they must share it: both speak into the SAME Telegram chat, so they must speak into the
// same claude session. If the proactive path started its own session, Brokk would forget what
// he'd just volunteered the moment someone replied to him — and the persona would be re-sent
// on every turn.
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import { childLogger } from '../logger.js';
import { personaSystemPrompt } from './prompts.js';
import { runClaude, type EngineResult } from './runClaude.js';

const log = childLogger('session');

// Resume a chat's session if it was active within this window; otherwise start fresh so a
// brand-new day/topic doesn't drag along stale context (compaction handles length within it).
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface SessionDeps {
  cfg: AppConfig;
  repos: Repos;
  botUsername?: string;
}

export interface SessionResult extends EngineResult {
  /** Did this turn speak AT ALL — into any chat? True when the engine invoked the skill's
   *  send-* (which writes the audit row). False means it answered into `text` and nothing
   *  reached Telegram, so the caller must deliver it or the user sees silence.
   *
   *  This is a guard on the engine, which is *asked* to send but not forced to: the longer a
   *  turn's tool sequence runs, the likelier that instruction gets lost and it just answers.
   *  The engine is never told the guard exists — it would only learn to lean on it. Callers
   *  must not deliver when this is true, or the reply goes out twice. */
  sent: boolean;
}

export interface SessionRunOpts {
  chatId: number;
  prompt: string;
  model?: string;
  enableGoogle?: boolean;
  enableAgents?: boolean;
  /** Wrap the engine call (e.g. to show a "typing…" indicator for the duration). */
  wrap?: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** Run one engine turn in `chatId`'s session, resuming it when it's still warm. On a resume
 *  failure (e.g. the session was pruned) the session is dropped and retried fresh once. */
export async function runInChatSession(
  deps: SessionDeps,
  opts: SessionRunOpts,
): Promise<SessionResult> {
  const { cfg, repos } = deps;
  // Baseline for the "did it actually speak?" check below: the skill's send-* commands are
  // the only things that write a posts row, so a delta means it transmitted.
  const postsBefore = repos.posts.countAll();
  const prior = repos.chatSessions.get(opts.chatId);
  const resumeId =
    prior && Date.now() - prior.updated_at < SESSION_TTL_MS ? prior.session_id : undefined;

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
      });
    return opts.wrap ? opts.wrap(call) : call();
  };

  let result = await once(resumeId);
  if (!result.ok && resumeId) {
    log.warn({ error: result.error }, 'resume failed; retrying with a fresh session');
    repos.chatSessions.clear(opts.chatId);
    result = await once(undefined);
  }

  repos.checkpoint.setLastRunAt(Date.now());
  if (result.ok && result.sessionId) {
    repos.chatSessions.set(opts.chatId, result.sessionId, Date.now());
  }
  return { ...result, sent: repos.posts.countAll() > postsBefore };
}
