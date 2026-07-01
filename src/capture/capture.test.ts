import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { classifyBurst, extractJson, parseCaptureResult } from './classify.js';
import { writeCaptureToVault } from './writeCapture.js';
import { foremanLogPath } from '../vault/writer.js';

function tmpVault(): string {
  return mkdtempSync(join(tmpdir(), 'foundry-cap-'));
}

test('extractJson: plain, fenced, and embedded-in-prose', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(extractJson('Here you go:\n{"a":3}\nthanks'), { a: 3 });
  assert.equal(extractJson('no json here'), null);
});

test('parseCaptureResult: valid result', () => {
  const r = parseCaptureResult(
    JSON.stringify({
      worthCapturing: true,
      summary: 'Alex shared the deck',
      actions: [{ title: 'Review deck', detail: 'by Friday' }],
    }),
  );
  assert.equal(r.worthCapturing, true);
  assert.equal(r.summary, 'Alex shared the deck');
  assert.equal(r.actions[0]?.title, 'Review deck');
  assert.deepEqual(r.decisions, []); // defaults fill in
});

test('parseCaptureResult: malformed -> empty, never throws', () => {
  const r = parseCaptureResult('the model rambled with no json');
  assert.equal(r.worthCapturing, false);
});

test('classifyBurst: uses injected runner and parses its JSON', async () => {
  const result = await classifyBurst(
    [{ from: 'alex', ts: 1782860000, text: 'we should ship shadow mode first' }],
    async () => ({
      ok: true,
      text: '{"worthCapturing":true,"summary":"ship shadow mode first","decisions":["ship shadow mode first"]}',
    }),
  );
  assert.equal(result.worthCapturing, true);
  assert.deepEqual(result.decisions, ['ship shadow mode first']);
});

test('classifyBurst: engine failure -> empty result', async () => {
  const result = await classifyBurst([{ from: 'x', ts: 1, text: 'hi' }], async () => ({
    ok: false,
    error: 'boom',
  }));
  assert.equal(result.worthCapturing, false);
});

test('writeCaptureToVault: nothing written when not worth capturing', () => {
  const root = tmpVault();
  try {
    const r = writeCaptureToVault(
      root,
      { worthCapturing: false, summary: '', decisions: [], actions: [], docs: [], insights: [], questions: [] },
      { dateStr: '2026-06-30', timeStr: '09:00' },
    );
    assert.equal(r.wroteAnything, false);
    assert.equal(r.notesWritten.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('writeCaptureToVault: writes log, task notes, and review items', () => {
  const root = tmpVault();
  try {
    const r = writeCaptureToVault(
      root,
      {
        worthCapturing: true,
        summary: 'Alex shared API deck; decided to demo Friday',
        decisions: ['Demo API to Northwind on Friday'],
        actions: [{ title: 'Prep API demo', detail: 'slides + sandbox' }],
        docs: [{ title: 'API deck', link: 'https://drive.google.com/x' }],
        insights: ['Northwind wants sandbox access first'],
        questions: ['Who owns the sandbox creds?'],
      },
      { dateStr: '2026-06-30', timeStr: '14:30' },
    );
    assert.equal(r.wroteAnything, true);

    const log = readFileSync(foremanLogPath(root, '2026-06-30'), 'utf8');
    assert.ok(log.includes('Alex shared API deck'), 'summary in Activity');
    assert.ok(log.includes('decision: Demo API'), 'decision logged');
    assert.ok(log.includes('doc: API deck'), 'doc logged');
    assert.ok(log.includes('draft insight: Northwind wants sandbox'), 'insight in review queue');
    assert.ok(log.includes('open question: Who owns'), 'question in review queue');
    // review-queue items must be under the review section, not Activity
    assert.ok(log.indexOf('## For Nathan') < log.indexOf('draft insight'));

    // task note created
    const taskNote = r.notesWritten.find((n) => n.kind === 'action');
    assert.ok(taskNote, 'task note recorded');
    const taskContent = readFileSync(taskNote!.path, 'utf8');
    assert.ok(taskContent.includes('# Prep API demo'));
    assert.ok(taskContent.includes('tags: [task]'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
