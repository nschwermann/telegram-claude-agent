// Translate SIGINT/SIGTERM into an AbortController the poll loop watches. The loop
// cancels its in-flight getUpdates and exits at the top of the next iteration; the
// entrypoint then closes the DB. Bounded latency = the remaining long-poll.
import { childLogger } from '../logger.js';

const log = childLogger('listener');

export function createShutdownController(): AbortController {
  const controller = new AbortController();
  const handle = (signal: NodeJS.Signals) => {
    if (controller.signal.aborted) return;
    log.info({ signal }, 'shutdown signal received; draining');
    controller.abort();
  };
  process.once('SIGINT', () => handle('SIGINT'));
  process.once('SIGTERM', () => handle('SIGTERM'));
  return controller;
}

/** Abort-aware sleep used by the loop's backoff. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
