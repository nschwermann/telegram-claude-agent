// Phase-1 dev trigger: detect a `/ping` in the channel and drive the full engine path
// (listener -> claude -p -> telegram skill -> channel reply). This is the smoke-test
// hook; real capture/debounce logic replaces it in Sprint 2. Commands and mentions reach
// the bot even in privacy mode, so /ping works before privacy is disabled.
import type { Update } from 'grammy/types';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import { runClaude } from '../engine/runClaude.js';
import type { RateLimiter } from '../engine/rateLimit.js';
import { buildPingPrompt, PERSONA_SYSTEM_PROMPT } from '../engine/prompts.js';
import { childLogger } from '../logger.js';

const log = childLogger('trigger');

export interface TriggerDeps {
  cfg: AppConfig;
  repos: Repos;
  rateLimiter: RateLimiter;
  botUsername?: string;
}

function isPingCommand(update: Update, botUsername?: string): boolean {
  const text = update.message?.text?.trim();
  if (!text) return false;
  const first = text.split(/\s+/)[0]?.toLowerCase();
  if (!first) return false;
  return first === '/ping' || (botUsername ? first === `/ping@${botUsername.toLowerCase()}` : false);
}

/** Build the onUpdates handler for runLoop. */
export function makePingTrigger(deps: TriggerDeps) {
  return async function onUpdates(updates: Update[]): Promise<void> {
    const ping = updates.find((u) => isPingCommand(u, deps.botUsername));
    if (!ping?.message) return;

    if (!deps.rateLimiter.tryAcquire()) {
      log.warn({ perHour: deps.cfg.claudeCallsPerHour }, 'rate-capped; skipping /ping');
      return;
    }

    log.info({ messageId: ping.message.message_id }, '/ping received; invoking engine');
    const result = await runClaude(deps.cfg, {
      prompt: buildPingPrompt(ping.message.message_id),
      systemPrompt: PERSONA_SYSTEM_PROMPT,
      model: deps.cfg.claudeModelTriage,
    });
    deps.repos.checkpoint.setLastRunAt(Date.now());

    if (result.ok) {
      log.info({ costUsd: result.costUsd, text: result.text?.slice(0, 200) }, 'engine run ok');
    } else {
      log.error({ error: result.error }, 'engine run failed');
    }
  };
}
