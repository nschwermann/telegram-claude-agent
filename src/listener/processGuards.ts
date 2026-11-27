// Process-level last-resort handlers for the always-on listener.
//
// - unhandledRejection: LOG AND KEEP RUNNING. A stray rejected promise (a fire-and-forget
//   vault write, a background retry) is one failed unit of work, not a corrupt process. Node's
//   default is to exit, which would drop every in-flight burst and reply for one bad promise.
// - uncaughtException: LOG AND EXIT(1). A synchronous throw that unwound the whole stack can
//   leave state half-updated, and Node documents resuming after it as unsafe. launchd's
//   KeepAlive (ops/launchagent.plist.template) restarts the listener.
import type { Logger } from '../logger.js';

export interface GuardTarget {
  on(event: 'unhandledRejection', fn: (reason: unknown) => void): unknown;
  on(event: 'uncaughtException', fn: (err: Error) => void): unknown;
}

function describe(e: unknown): string {
  return e instanceof Error ? (e.stack ?? e.message) : String(e);
}

export function installProcessGuards(
  log: Pick<Logger, 'error' | 'fatal'>,
  target: GuardTarget = process,
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  target.on('unhandledRejection', (reason) => {
    log.error({ err: describe(reason) }, 'unhandled promise rejection (logged; listener keeps running)');
  });
  target.on('uncaughtException', (err) => {
    log.fatal({ err: describe(err) }, 'uncaught exception — exiting for launchd to restart');
    exit(1);
  });
}
