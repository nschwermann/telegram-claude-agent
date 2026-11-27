// send-message / send-animation: no URL fetches from tainted runs (S5), and retries only when
// the send provably did not post (B7).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Api, GrammyError, HttpError } from 'grammy';
import { markTainted, readRunSent } from '../engine/runState.js';
import { sendAnimation } from './commands/sendAnimation.js';
import { sendMessage } from './commands/sendMessage.js';
import { withRetry, type Ctx } from './context.js';

type Call = { method: string; args: unknown[] };

function fakeCtx(opts: { send?: () => Promise<unknown>; insert?: () => void } = {}) {
  const calls: Call[] = [];
  const posts: unknown[] = [];
  const send = opts.send ?? (async () => ({ message_id: 7, date: 1 }));
  const ctx = {
    cfg: { chatId: -100, dmChatId: 42, targetChatId: 42, allowedChats: [-100, 42], muteSends: false },
    api: {
      sendMessage: (...args: unknown[]) => (calls.push({ method: 'sendMessage', args }), send()),
      sendAnimation: (...args: unknown[]) => (calls.push({ method: 'sendAnimation', args }), send()),
    },
    repos: {
      posts: {
        insert: (p: unknown) => {
          opts.insert?.();
          posts.push(p);
          return 1;
        },
      },
    },
  } as unknown as Ctx;
  return { ctx, calls, posts };
}

/** Run `fn` inside an engine run whose state dir exists; optionally tainted. */
async function inRun<T>(tainted: boolean, fn: () => Promise<T>): Promise<T> {
  const prev = process.env.FOUNDRY_RUN_STATE;
  process.env.FOUNDRY_RUN_STATE = mkdtempSync(join(tmpdir(), 'send-run-'));
  if (tainted) markTainted('mail');
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.FOUNDRY_RUN_STATE;
    else process.env.FOUNDRY_RUN_STATE = prev;
  }
}

const tgError = (code: number, parameters: Record<string, unknown> = {}) =>
  new GrammyError('Call failed', { ok: false, error_code: code, description: 'x', parameters }, 'sendMessage', {});
const netError = (code: string) => new HttpError('Network request failed!', Object.assign(new Error(code), { code }));

// --- S5 ----------------------------------------------------------------------------------

test('a tainted run sends with link previews off; a clean run keeps them', async () => {
  const clean = fakeCtx();
  await inRun(false, () => sendMessage({ text: 'see https://x.example/a' }, clean.ctx));
  assert.equal((clean.calls[0]?.args[2] as Record<string, unknown>).link_preview_options, undefined);

  const dirty = fakeCtx();
  await inRun(true, () => sendMessage({ text: 'see https://x.example/?d=secret' }, dirty.ctx));
  assert.deepEqual((dirty.calls[0]?.args[2] as Record<string, unknown>).link_preview_options, { is_disabled: true });
});

test('a tainted run may send an animation by file_id only, never a URL', async () => {
  const dirty = fakeCtx();
  await assert.rejects(
    inRun(true, () => sendAnimation({ animation: 'https://x.example/g.gif?d=secret' }, dirty.ctx)),
    /only a Telegram file_id/,
  );
  assert.equal(dirty.calls.length, 0, 'nothing was sent');
  await inRun(true, () => sendAnimation({ animation: 'CgACAgQAAxkBAAIBY2Zx-abc_123' }, dirty.ctx));
  assert.equal(dirty.calls.length, 1);

  const clean = fakeCtx();
  await inRun(false, () => sendAnimation({ animation: 'https://x.example/g.gif' }, clean.ctx));
  assert.equal(clean.calls.length, 1, 'a clean run may still send a URL');
});

// --- B7 ----------------------------------------------------------------------------------

test('withRetry does not retry a 400 or an error after the request was sent', async () => {
  let n = 0;
  await assert.rejects(
    withRetry(async () => {
      n++;
      throw tgError(400);
    }, 3, 1),
    GrammyError,
  );
  assert.equal(n, 1);

  for (const code of ['ECONNRESET', 'ETIMEDOUT', undefined]) {
    n = 0;
    await assert.rejects(
      withRetry(async () => {
        n++;
        throw code ? netError(code) : new HttpError('Request timed out', new Error('timeout'));
      }, 3, 1),
      /delivery_unknown/,
    );
    assert.equal(n, 1, `${code ?? 'timeout'} is not retried`);
  }
});

test('withRetry retries a 429 with retry_after and a connect-time network error', async () => {
  let n = 0;
  const v = await withRetry(async () => {
    if (++n < 3) throw tgError(429, { retry_after: 0 });
    return 'sent';
  }, 3, 1);
  assert.equal(v, 'sent');
  assert.equal(n, 3);

  n = 0;
  await assert.rejects(
    withRetry(async () => {
      n++;
      throw tgError(429, { retry_after: 3600 });
    }, 3, 1),
    GrammyError,
  );
  assert.equal(n, 1, 'a long flood wait is not sat out');

  // A real grammY call to a closed local port: the connect is refused, so it is retried.
  const api = new Api('123:abc', { apiRoot: 'http://127.0.0.1:1' });
  n = 0;
  await assert.rejects(
    withRetry(() => (n++, api.sendMessage(1, 'x')), 2, 1),
    (err: unknown) => err instanceof HttpError,
  );
  assert.equal(n, 2);
});

test('an audit-row failure after a successful send still reports the send as ok', async () => {
  const { ctx, calls } = fakeCtx({
    insert: () => {
      throw new Error('SQLITE_BUSY: database is locked');
    },
  });
  const r = await inRun(false, () => sendMessage({ text: 'hi' }, ctx));
  assert.equal(calls.length, 1, 'sent exactly once');
  assert.deepEqual(r, { ok: true, message_id: 7, ts: 1, chat_id: 42, audit_logged: false });
});

// --- run id: the listener tells whether THIS run sent ------------------------------------

test('a send tags its posts row with the run id and marks the run state, even when the row fails', async () => {
  const ok = fakeCtx();
  (ok.ctx.cfg as { runId?: string }).runId = 'run-7';
  await inRun(false, async () => {
    await sendMessage({ text: 'hi' }, ok.ctx);
    assert.equal((ok.posts[0] as { run_id: string }).run_id, 'run-7');
    assert.equal(readRunSent(process.env.FOUNDRY_RUN_STATE!), true);
  });

  const lost = fakeCtx({
    insert: () => {
      throw new Error('SQLITE_BUSY: database is locked');
    },
  });
  await inRun(false, async () => {
    assert.equal(readRunSent(process.env.FOUNDRY_RUN_STATE!), false);
    await sendMessage({ text: 'hi' }, lost.ctx);
    assert.equal(readRunSent(process.env.FOUNDRY_RUN_STATE!), true, 'the marker outlives the lost row');
  });

  const failed = fakeCtx({ send: async () => Promise.reject(tgError(400)) });
  await inRun(false, async () => {
    await assert.rejects(sendMessage({ text: 'hi' }, failed.ctx));
    assert.equal(readRunSent(process.env.FOUNDRY_RUN_STATE!), false, 'no marker for a send that failed');
  });
});
