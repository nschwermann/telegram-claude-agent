import { strict as assert } from 'node:assert';
import test from 'node:test';

import { isSkipDecision } from './skip.js';

test('bare and decorated SKIP tokens are recognised', () => {
  for (const text of ['SKIP', '  SKIP  ', 'skip', '**SKIP**', 'SKIP.', '`SKIP`', '- SKIP']) {
    assert.equal(isSkipDecision(text), true, `expected skip: ${JSON.stringify(text)}`);
  }
});

// Verbatim from the FB-6 report — messages that actually reached the channel. Every one is
// reasoning followed by a bare SKIP on the last line, which the old startsWith() check missed.
test('real leaked messages from FB-6 are recognised', () => {
  const leaked = [
    'Already answered this exact message (msg 187).\n\nSKIP',
    "Already replied to this (msg 183) and there's nothing new to add — samdev hasn't pointed to the actual post yet.\n\nSKIP",
    'Already answered this in message 170.\n\nSKIP',
  ];
  for (const text of leaked) {
    assert.equal(isSkipDecision(text), true, `expected skip: ${JSON.stringify(text)}`);
  }
});

test('SKIP followed by its own rationale on one line is recognised', () => {
  assert.equal(isSkipDecision('SKIP — nothing here warrants interrupting the channel'), true);
  assert.equal(isSkipDecision('SKIP: already covered above'), true);
});

test('a genuine reply is not mistaken for a skip', () => {
  assert.equal(isSkipDecision('Standup moved to 10:15 — your calendar has the conflict at 10.'), false);
  assert.equal(isSkipDecision("Let's skip the Thursday sync this week; nothing is blocked."), false);
  assert.equal(isSkipDecision(''), false);
  assert.equal(isSkipDecision(null), false);
});
