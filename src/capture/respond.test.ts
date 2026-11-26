// Brokk speaking unprompted in the founders channel is the highest-consequence thing this
// bot does. These tests pin the gates that stand between a triage verdict and a message:
// silence must be the default, and every gate must be able to stop him alone.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import { RateLimiter } from '../engine/rateLimit.js';
import type { BurstMessage } from '../engine/prompts.js';
import { foremanLogPath, reviewQueueHeading } from '../vault/writer.js';
import { parseCaptureResult } from './classify.js';
import { maybeRespond, type RespondDeps } from './respond.js';

function tmpVault(): string {
  return mkdtempSync(join(tmpdir(), 'foundry-respond-'));
}

function cfg(vaultPath: string, over: Partial<AppConfig> = {}): AppConfig {
  return {
    vaultPath,
    shadowMode: false,
    mute: false,
    claudeCallsPerHour: 20,
    postsPerDayCap: 8,
    claudeModelHeavy: 'sonnet',
    ...over,
  } as unknown as AppConfig;
}

const repos = {
  chatSessions: { get: () => undefined, set: () => {}, clear: () => {} },
  checkpoint: { setLastRunAt: () => {} },
} as unknown as Repos;

function deps(vaultPath: string, over: Partial<AppConfig> = {}): RespondDeps {
  return {
    cfg: cfg(vaultPath, over),
    repos,
    rateLimiter: new RateLimiter(20),
    proactiveLimiter: new RateLimiter(8),
  };
}

/** A burst with a real question put to the team — the Pat Morgan case. */
const BURST: BurstMessage[] = [
  {
    from: 'alex_founder',
    ts: 1783975000,
    text: 'Pat can meet Monday 11:15 or 2:00. Let me know ASAP which works.',
    chatId: -100123,
    messageId: 4242,
  },
];

const WARRANTED = parseCaptureResult(
  JSON.stringify({
    worthCapturing: true,
    respond: { warranted: true, why: 'Alex asked the team which Monday slot works.' },
  }),
);

test('triage defaults to SILENCE when the model omits or mangles the respond verdict', () => {
  // A missing verdict must never be read as "speak".
  assert.equal(parseCaptureResult('{"worthCapturing":true}').respond.warranted, false);
  assert.equal(parseCaptureResult('not json at all').respond.warranted, false);
  assert.equal(
    parseCaptureResult('{"worthCapturing":true,"respond":{"why":"no boolean here"}}').respond
      .warranted,
    false,
  );
});

test('a burst that does not clear the bar is never spoken to', async () => {
  const root = tmpVault();
  try {
    const quiet = parseCaptureResult(
      JSON.stringify({ worthCapturing: true, respond: { warranted: false, why: '' } }),
    );
    const out = await maybeRespond(deps(root), BURST, quiet, [], '2026-07-13', '15:46');
    assert.equal(out, 'not_warranted');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('SHADOW_MODE: the intent is logged for review and NO engine call is made', async () => {
  const root = tmpVault();
  try {
    const d = deps(root, { shadowMode: true });
    const out = await maybeRespond(d, BURST, WARRANTED, [], '2026-07-13', '15:46');
    assert.equal(out, 'shadow');

    // The owner can judge precision from the review queue before ever letting them speak.
    const log = readFileSync(foremanLogPath(root, '2026-07-13'), 'utf8');
    assert.ok(log.includes(reviewQueueHeading()), 'landed in the review queue');
    assert.ok(log.includes('would have spoken up'), 'records that he wanted to speak');
    assert.ok(log.includes('which Monday slot works'), 'records WHY, so the call can be judged');

    // The heavy model is never spent in shadow — the whole point of a free calibration period.
    assert.equal(d.rateLimiter.count, 0, 'no engine budget consumed');
    assert.equal(d.proactiveLimiter.count, 0, 'no post budget consumed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('MUTE silences him even with shadow off', async () => {
  const root = tmpVault();
  try {
    const d = deps(root, { mute: true });
    assert.equal(await maybeRespond(d, BURST, WARRANTED, [], '2026-07-13', '15:46'), 'muted');
    assert.equal(d.rateLimiter.count, 0);
    // The kill switch must not even leave a trace in the vault.
    assert.equal(existsSync(foremanLogPath(root, '2026-07-13')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the per-day post cap stops him before the engine is called', async () => {
  const root = tmpVault();
  try {
    const d: RespondDeps = { ...deps(root), proactiveLimiter: new RateLimiter(0) };
    assert.equal(await maybeRespond(d, BURST, WARRANTED, [], '2026-07-13', '15:46'), 'post_capped');
    assert.equal(d.rateLimiter.count, 0, 'the shared engine budget is not spent when post-capped');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the shared hourly engine cap stops him too', async () => {
  const root = tmpVault();
  try {
    const d: RespondDeps = { ...deps(root), rateLimiter: new RateLimiter(0) };
    assert.equal(await maybeRespond(d, BURST, WARRANTED, [], '2026-07-13', '15:46'), 'rate_capped');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a burst with no chat/message id cannot be replied to', async () => {
  const root = tmpVault();
  try {
    const orphan: BurstMessage[] = [{ from: 'alex', ts: 1, text: 'which slot works?' }];
    const out = await maybeRespond(deps(root), orphan, WARRANTED, [], '2026-07-13', '15:46');
    assert.equal(out, 'no_target');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
