import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { CaptureBuffer, Debouncer, type FlushReason } from './debounce.js';

const CFG = { idleMs: 1000, maxWaitMs: 5000, msgCap: 3 };

test('CaptureBuffer: empty buffer never flushes', () => {
  const b = new CaptureBuffer<number>(CFG);
  assert.equal(b.flushReason(0), null);
});

test('CaptureBuffer: idle flush after idleMs of quiet', () => {
  const b = new CaptureBuffer<number>(CFG);
  b.add(1, 0);
  assert.equal(b.flushReason(500), null); // still within idle window
  assert.equal(b.flushReason(1000), 'idle');
});

test('CaptureBuffer: idle timer resets on new activity', () => {
  const b = new CaptureBuffer<number>(CFG);
  b.add(1, 0);
  b.add(2, 800); // resets idle window to 800
  assert.equal(b.flushReason(1000), null); // 1000-800 = 200 < idle
  assert.equal(b.flushReason(1800), 'idle');
});

test('CaptureBuffer: cap flush takes priority', () => {
  const b = new CaptureBuffer<number>(CFG);
  b.add(1, 0);
  b.add(2, 10);
  b.add(3, 20); // size == msgCap
  assert.equal(b.flushReason(20), 'cap');
});

test('CaptureBuffer: maxwait flush during continuous activity', () => {
  const b = new CaptureBuffer<number>(CFG);
  // steady drip that keeps resetting idle but never hits cap (2 msgs), crosses maxWait
  b.add(1, 0);
  b.add(2, 4900);
  assert.equal(b.flushReason(5000), 'maxwait'); // 5000-0 >= maxWaitMs
});

test('CaptureBuffer: drain returns items and resets', () => {
  const b = new CaptureBuffer<number>(CFG);
  b.add(1, 0);
  b.add(2, 10);
  assert.deepEqual(b.drain(), [1, 2]);
  assert.equal(b.isEmpty(), true);
  assert.equal(b.flushReason(999_999), null);
});

test('Debouncer: flushes on idle (mock timers)', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const flushes: { items: number[]; reason: FlushReason }[] = [];
    const d = new Debouncer<number>(CFG, (items, reason) => {
      flushes.push({ items, reason });
    });
    d.add(1);
    d.add(2);
    mock.timers.tick(1000); // idle elapses
    assert.equal(flushes.length, 1);
    assert.deepEqual(flushes[0]!.items, [1, 2]);
    assert.equal(flushes[0]!.reason, 'idle');
  } finally {
    mock.timers.reset();
  }
});

test('Debouncer: flushes immediately on cap (mock timers)', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const flushes: FlushReason[] = [];
    const d = new Debouncer<number>(CFG, (_items, reason) => {
      flushes.push(reason);
    });
    d.add(1);
    d.add(2);
    d.add(3); // hits msgCap -> immediate flush, no tick needed
    assert.deepEqual(flushes, ['cap']);
  } finally {
    mock.timers.reset();
  }
});

test('Debouncer: a throwing flush is caught, and the next burst still flushes (mock timers)', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const rejections: unknown[] = [];
  const onRejection = (r: unknown) => rejections.push(r);
  process.on('unhandledRejection', onRejection);
  try {
    const flushed: number[][] = [];
    let calls = 0;
    const d = new Debouncer<number>(CFG, async (items) => {
      calls++;
      if (calls === 1) throw new Error('EPERM: operation not permitted');
      flushed.push(items);
    });
    d.add(1);
    mock.timers.tick(1000); // first flush throws
    await new Promise((r) => setImmediate(r));
    d.add(2);
    mock.timers.tick(1000);
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 2);
    assert.deepEqual(flushed, [[2]]);
    assert.deepEqual(rejections, [], 'no unhandled rejection escapes the debouncer');
  } finally {
    process.off('unhandledRejection', onRejection);
    mock.timers.reset();
  }
});

test('Debouncer.idle waits for a running flush (shutdown closes the DB only after it)', async () => {
  let release!: () => void;
  let done = false;
  const d = new Debouncer<number>({ idleMs: 1, maxWaitMs: 1000, msgCap: 1 }, async () => {
    await new Promise<void>((r) => (release = r));
    done = true;
  });
  d.add(1); // msgCap 1: flushes at once
  const first = await Promise.race([d.idle().then(() => 'idle'), new Promise((r) => setTimeout(() => r('timeout'), 50))]);
  assert.equal(first, 'timeout', 'idle() does not resolve while the flush runs');
  release();
  await d.idle();
  assert.equal(done, true);
});
