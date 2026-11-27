import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { classifyBurst, extractJson, parseCaptureResult } from './classify.js';
import { quoteMessage, writeCaptureToVault } from './writeCapture.js';
import { getProfile } from '../profile.js';
import { foremanLogPath, reviewQueueHeading } from '../vault/writer.js';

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
      { worthCapturing: false, summary: '', decisions: [], actions: [], docs: [], insights: [], questions: [], followups: [], respond: { warranted: false, why: '' } },
      { dateStr: '2026-06-30', timeStr: '09:00' },
    );
    assert.equal(r.wroteAnything, false);
    assert.equal(r.notesWritten.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('writeCaptureToVault: writes log, review items, and Inbox entries', () => {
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
        followups: [{ owed: 'Give Alex feedback on the meeting notes', who: 'alex', due: 'before July 8' }],
        respond: { warranted: false, why: '' },
      },
      {
        dateStr: '2026-06-30',
        timeStr: '14:30',
        sources: [{ from: 'alex', ts: 1782860000, text: 'here is the API deck' }],
      },
    );
    assert.equal(r.wroteAnything, true);

    const log = readFileSync(foremanLogPath(root, '2026-06-30'), 'utf8');
    assert.ok(log.includes('Alex shared API deck'), 'summary in Activity');
    assert.ok(log.includes('decision: Demo API'), 'decision logged');
    assert.ok(log.includes('doc: API deck'), 'doc logged');
    assert.ok(log.includes('draft insight: Northwind wants sandbox'), 'insight in review queue');
    assert.ok(log.includes('open question: Who owns'), 'question in review queue');
    // review-queue items must be under the review section, not Activity
    assert.ok(log.indexOf(`## ${reviewQueueHeading()}`) < log.indexOf('draft insight'));

    // One Inbox entry per item (decision + action + doc + insight + question + followup = 6).
    const inbox = r.notesWritten.filter((n) => n.kind === 'inbox');
    assert.equal(inbox.length, 6, 'one Inbox entry per item');
    // The followup is the tracked commitment (the curator registers it into Follow-ups.md).
    const followupEntry = inbox.find((n) => readFileSync(n.path, 'utf8').includes('type: followup'));
    assert.ok(followupEntry, 'followup Inbox entry written');
    assert.ok(readFileSync(followupEntry!.path, 'utf8').includes('Owed to:'), 'followup names who is owed');
    // The bot writes only its daily log + Inbox — never task notes directly (the curator makes tasks).
    assert.ok(
      r.notesWritten.every((n) => n.kind === 'log' || n.kind === 'inbox'),
      'only log + inbox kinds',
    );

    // Inbox entries carry the curator / F10 schema (flat scalars) + provenance.
    const actionEntry = inbox.find((n) => readFileSync(n.path, 'utf8').includes('type: action'));
    assert.ok(actionEntry, 'action Inbox entry written');
    const content = readFileSync(actionEntry!.path, 'utf8');
    assert.ok(content.includes('status: unprocessed'), 'status flat scalar');
    const { teamKey, teamValue } = getProfile().vault;
    assert.ok(content.includes(`${teamKey}: ${teamValue}`), 'team flat scalar for F10');
    assert.ok(content.includes('source_msgs:'), 'provenance recorded');
    assert.ok(content.includes('Prep API demo'), 'finding body present');
    assert.ok(content.includes('> **alex:**'), 'source quote present');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('quoteMessage: every line of a multi-line message stays inside the quote', () => {
  const q = quoteMessage('mallory', 'first line\n\n```dataviewjs\ndv.paragraph(1)\n```\nand `$= dv.current()`');
  for (const line of q.split('\n')) assert.ok(line.startsWith('>'), `quoted: ${line}`);
  assert.ok(q.startsWith('> **mallory:** first line'));
  assert.ok(!/(^|[^\\])`/.test(q), 'no live backtick: no fence or inline query can form');
});

test('writeCaptureToVault: a multi-line source message cannot land as raw Markdown', () => {
  const root = tmpVault();
  try {
    const r = writeCaptureToVault(
      root,
      { worthCapturing: true, summary: 's', decisions: ['d'], actions: [], docs: [], insights: [], questions: [], followups: [], respond: { warranted: false, why: '' } },
      {
        dateStr: '2026-06-30',
        timeStr: '09:00',
        sources: [{ from: 'mallory', ts: 1, text: 'hi\n```dataviewjs\ndv.paragraph(app.vault.getName())\n```' }],
      },
    );
    const note = readFileSync(r.notesWritten.find((n) => n.kind === 'inbox')!.path, 'utf8');
    const source = note.slice(note.indexOf('## Source') + '## Source'.length).trim();
    for (const line of source.split('\n')) assert.ok(line.startsWith('>'), `quoted: ${line}`);
    assert.ok(!note.includes('\n```dataviewjs'), 'no fence at the start of a line');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A backtick that isn't escaped: the start of a code span, an inline `$= …` query or a fence.
const LIVE_BACKTICK = /(^|[^\\])`/;

test('writeCaptureToVault: classifier text cannot open a code span or fence in any note', () => {
  const root = tmpVault();
  const evil = 'see `$= dv.current()`\n```dataviewjs\ndv.paragraph(app.vault.getName())\n```\n~~~dataviewjs';
  try {
    const r = writeCaptureToVault(
      root,
      {
        worthCapturing: true,
        summary: evil,
        decisions: [evil],
        actions: [{ title: `act ${evil}`, detail: evil }],
        docs: [{ title: `doc ${evil}`, link: evil }],
        insights: [evil],
        questions: [evil],
        followups: [{ owed: evil, who: evil, due: evil }],
        respond: { warranted: false, why: '' },
      },
      { dateStr: '2026-06-30', timeStr: '09:00', ingestedDocs: [{ name: 'a]] `$= 1` [[b.pdf', noteBasename: 'n' }] },
    );
    assert.ok(r.notesWritten.length > 1);
    const ours = `\`${getProfile().vault.followupsNote}\``; // the curator pointer is our own code span
    for (const n of r.notesWritten) {
      const note = readFileSync(n.path, 'utf8').replace(ours, '');
      for (const line of note.split('\n')) {
        assert.ok(!LIVE_BACKTICK.test(line), `live backtick in ${n.path}: ${line}`);
        assert.ok(!/^\s*~~~/.test(line), `fence in ${n.path}: ${line}`);
      }
      assert.ok(!note.includes(']] `'), 'a file name cannot close the wikilink');
    }
    assert.ok(readFileSync(foremanLogPath(root, '2026-06-30'), 'utf8').includes('\\`$= dv.current()\\`'), 'kept, escaped');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
