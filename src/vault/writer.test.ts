import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { getProfile } from '../profile.js';
import {
  appendActivity,
  appendBlock,
  appendToSection,
  ensureFile,
  foremanLogPath,
  reviewQueueHeading,
  slugify,
  writeTaskNote,
} from './writer.js';

function tmpVault(): string {
  return mkdtempSync(join(tmpdir(), 'foundry-vault-'));
}

test('ensureFile creates once and never overwrites', () => {
  const root = tmpVault();
  try {
    const p = join(root, 'a', 'b.md');
    assert.equal(ensureFile(p, 'first'), true);
    assert.equal(ensureFile(p, 'second'), false);
    assert.equal(readFileSync(p, 'utf8'), 'first');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('appendActivity creates the Foreman Log with template and inserts under Activity', () => {
  const root = tmpVault();
  try {
    const p = appendActivity(root, '2026-06-30', '- 09:00 — logged a decision [[X]]');
    assert.equal(p, foremanLogPath(root, '2026-06-30'));
    const c = readFileSync(p, 'utf8');
    assert.ok(c.includes(`# ${basename(getProfile().vault.logDir)} — 2026-06-30`));
    assert.ok(c.includes('## Activity'));
    assert.ok(c.includes('- 09:00 — logged a decision [[X]]'));
    // entry must sit under Activity, before the review-queue section
    assert.ok(c.indexOf('logged a decision') < c.indexOf(`## ${reviewQueueHeading()}`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('appendToSection preserves existing human content (never overwrites)', () => {
  const root = tmpVault();
  try {
    const p = join(root, 'log.md');
    writeFileSync(
      p,
      ['# Log', '', '## Activity', '', '- existing human note', '', '## Digest', '', 'human digest'].join(
        '\n',
      ),
    );
    appendToSection(p, 'Activity', '- bot entry');
    const c = readFileSync(p, 'utf8');
    assert.ok(c.includes('- existing human note'), 'human content kept');
    assert.ok(c.includes('- bot entry'), 'bot entry added');
    assert.ok(c.includes('human digest'), 'other section untouched');
    assert.ok(c.indexOf('- existing human note') < c.indexOf('- bot entry'));
    assert.ok(c.indexOf('- bot entry') < c.indexOf('## Digest'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('appendToSection appends the section at EOF when heading is missing', () => {
  const root = tmpVault();
  try {
    const p = join(root, 'log.md');
    writeFileSync(p, '# Log\n\nsome body');
    appendToSection(p, 'Activity', '- entry');
    const c = readFileSync(p, 'utf8');
    assert.ok(c.includes('## Activity'));
    assert.ok(c.includes('- entry'));
    assert.ok(c.includes('some body'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('appendBlock only appends to EOF and preserves the file', () => {
  const root = tmpVault();
  try {
    const p = join(root, 'canonical.md');
    writeFileSync(p, '# Project\n\nHuman-authored content.');
    appendBlock(p, '> [!decision] Captured 2026-06-30\n> We chose X.');
    const c = readFileSync(p, 'utf8');
    assert.ok(c.startsWith('# Project'));
    assert.ok(c.includes('Human-authored content.'));
    assert.ok(c.includes('[!decision]'));
    assert.ok(c.indexOf('Human-authored content.') < c.indexOf('[!decision]'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('appendBlock creates the file with a header when missing', () => {
  const root = tmpVault();
  try {
    const p = join(root, 'new.md');
    appendBlock(p, 'body block', '# New Note');
    const c = readFileSync(p, 'utf8');
    assert.ok(c.includes('# New Note'));
    assert.ok(c.includes('body block'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('writeTaskNote creates a task note and does not overwrite an existing one', () => {
  const root = tmpVault();
  try {
    const first = writeTaskNote(root, 'Follow up with Alex on API deck', 'From channel.', {
      dateStr: '2026-06-30',
    });
    assert.equal(first.created, true);
    const c = readFileSync(first.path, 'utf8');
    assert.ok(c.includes('tags: [task]'));
    assert.ok(c.includes('# Follow up with Alex on API deck'));

    const second = writeTaskNote(root, 'Follow up with Alex on API deck', 'Different body.', {
      dateStr: '2026-07-01',
    });
    assert.equal(second.created, false);
    assert.equal(second.path, first.path);
    assert.ok(readFileSync(second.path, 'utf8').includes('From channel.'), 'original body kept');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('slugify produces safe filenames', () => {
  assert.equal(slugify('Follow up: Alex & the API deck!'), 'follow-up-alex-the-api-deck');
});
