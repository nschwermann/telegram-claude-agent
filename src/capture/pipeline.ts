// Shadow-mode capture pipeline: burst -> classify (engine) -> write to vault -> audit.
// NEVER posts to the channel. This is built and tested but intentionally NOT wired into the
// live listener yet — enabling capture writes real notes into Nathan's vault, so it waits
// for his review (see docs/SPRINTS.md). To enable, feed group messages to a Debouncer whose
// onFlush is makeCaptureHandler(...).onBurst.
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import type { RateLimiter } from '../engine/rateLimit.js';
import type { BurstMessage } from '../engine/prompts.js';
import { childLogger } from '../logger.js';
import { classifyBurst, makeCaptureRunner, type EngineRunner } from './classify.js';
import { writeCaptureToVault } from './writeCapture.js';

const log = childLogger('capture');

export interface CaptureDeps {
  cfg: AppConfig;
  repos: Repos;
  rateLimiter: RateLimiter;
  /** Override the engine runner (tests). Defaults to Haiku via makeCaptureRunner. */
  runner?: EngineRunner;
  /** Injectable clock for deterministic dating (tests). Defaults to new Date(). */
  now?: () => Date;
}

export function makeCaptureHandler(deps: CaptureDeps) {
  const runner = deps.runner ?? makeCaptureRunner(deps.cfg);
  const clock = deps.now ?? (() => new Date());

  return async function onBurst(messages: BurstMessage[]): Promise<void> {
    if (messages.length === 0) return;
    if (!deps.rateLimiter.tryAcquire()) {
      log.warn({ perHour: deps.cfg.claudeCallsPerHour }, 'rate-capped; skipping capture burst');
      return;
    }

    const result = await classifyBurst(messages, runner);
    if (!result.worthCapturing) {
      log.info({ count: messages.length }, 'burst not worth capturing');
      return;
    }

    const d = clock();
    const dateStr = d.toISOString().slice(0, 10);
    const timeStr = d.toTimeString().slice(0, 5);

    const { notesWritten, wroteAnything } = writeCaptureToVault(deps.cfg.vaultPath, result, {
      dateStr,
      timeStr,
      sources: messages,
    });

    for (const n of notesWritten) {
      deps.repos.notesWritten.insert({ path: n.path, kind: n.kind });
    }
    deps.repos.checkpoint.setLastRunAt(Date.now());

    log.info(
      { notes: notesWritten.length, actions: result.actions.length, wroteAnything },
      'capture written (shadow mode — nothing posted)',
    );
  };
}
