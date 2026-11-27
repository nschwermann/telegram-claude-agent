// Debounce-on-lull batching (PRD §4.6 / ADR-003). Ambient messages are buffered and the
// whole burst is processed as one chunk when the conversation goes quiet (idle timer),
// with a max-wait cap and a message-count cap so a busy channel still flushes. This is the
// PROACTIVE/capture trigger — distinct from the reactive @-mention path, which is immediate.
import { childLogger } from '../logger.js';

const log = childLogger('debounce');

export interface DebounceConfig {
  idleMs: number;
  maxWaitMs: number;
  msgCap: number;
}

export type FlushReason = 'idle' | 'maxwait' | 'cap';

/** Pure buffer + flush-decision core. No timers — `now` is injected, so it's fully
 *  deterministic to test. The Debouncer below drives it with real timers. */
export class CaptureBuffer<T> {
  private items: T[] = [];
  private firstAt = 0;
  private lastAt = 0;

  constructor(private readonly cfg: DebounceConfig) {}

  add(item: T, now: number): void {
    if (this.items.length === 0) this.firstAt = now;
    this.lastAt = now;
    this.items.push(item);
  }

  get size(): number {
    return this.items.length;
  }

  isEmpty(): boolean {
    return this.items.length === 0;
  }

  /** Which flush condition (if any) is met at `now`. */
  flushReason(now: number): FlushReason | null {
    if (this.items.length === 0) return null;
    if (this.items.length >= this.cfg.msgCap) return 'cap';
    if (now - this.lastAt >= this.cfg.idleMs) return 'idle';
    if (now - this.firstAt >= this.cfg.maxWaitMs) return 'maxwait';
    return null;
  }

  drain(): T[] {
    const out = this.items;
    this.items = [];
    this.firstAt = 0;
    this.lastAt = 0;
    return out;
  }
}

/** Real-timer wrapper: reset an idle timer on each add; a max-wait timer caps a busy
 *  burst; hitting msgCap flushes immediately. */
export class Debouncer<T> {
  private readonly buffer: CaptureBuffer<T>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private maxTimer?: ReturnType<typeof setTimeout>;
  private readonly inflight = new Set<Promise<void>>();

  constructor(
    private readonly cfg: DebounceConfig,
    private readonly onFlush: (items: T[], reason: FlushReason) => void | Promise<void>,
  ) {
    this.buffer = new CaptureBuffer<T>(cfg);
  }

  add(item: T): void {
    const wasEmpty = this.buffer.isEmpty();
    this.buffer.add(item, Date.now());

    if (wasEmpty) {
      this.maxTimer = setTimeout(() => void this.flush('maxwait'), this.cfg.maxWaitMs);
    }
    if (this.buffer.size >= this.cfg.msgCap) {
      void this.flush('cap');
      return;
    }
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.flush('idle'), this.cfg.idleMs);
  }

  private clearTimers(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.idleTimer = undefined;
    this.maxTimer = undefined;
  }

  private async flush(reason: FlushReason): Promise<void> {
    this.clearTimers();
    if (this.buffer.isEmpty()) return;
    const items = this.buffer.drain();
    // flush runs from a timer (`void this.flush()`), so nothing awaits it: a throw here (an
    // iCloud EPERM on a vault write, a SQLite error) would be an unhandled rejection. Log it
    // and drop the burst; the debouncer stays live for the next one.
    const run = (async () => {
      try {
        await this.onFlush(items, reason);
      } catch (err) {
        log.error(
          { reason, count: items.length, err: err instanceof Error ? err.stack : String(err) },
          'capture flush failed; burst dropped',
        );
      }
    })();
    this.inflight.add(run);
    try {
      await run;
    } finally {
      this.inflight.delete(run);
    }
  }

  /** Resolves when no flush is running (shutdown waits for this before closing the DB). */
  async idle(): Promise<void> {
    while (this.inflight.size > 0) await Promise.all(this.inflight);
  }

  /** Cancel timers (e.g. on shutdown). Does not flush. */
  stop(): void {
    this.clearTimers();
  }
}
