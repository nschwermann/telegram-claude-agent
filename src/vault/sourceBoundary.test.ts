import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  hasConfidentialCallout,
  parseFrontmatter,
  prepareForSharing,
  redactConfidential,
  resolveShare,
} from './sourceBoundary.js';

const VAULT = '/vault';

test('parseFrontmatter reads studio, ff_share (bool), and quoted values', () => {
  const meta = parseFrontmatter(
    ['---', 'studio: Futures Foundry', 'ff_share: true', 'ff_relation: "FF co-founder"', '---', '# Note'].join(
      '\n',
    ),
  );
  assert.equal(meta.studio, 'Futures Foundry');
  assert.equal(meta.ff_share, true);
  assert.equal(meta.ff_relation, 'FF co-founder');
});

test('parseFrontmatter returns empty for no frontmatter', () => {
  assert.deepEqual(parseFrontmatter('# just a heading'), {});
});

test('resolveShare: native by path (under Futures Foundry/)', () => {
  const d = resolveShare(VAULT, 'Futures Foundry/Projects/Foundry Bot/Docs/x.md', {});
  assert.equal(d.shareable, true);
  assert.equal(d.reason, 'native:path');
});

test('resolveShare: native by absolute path', () => {
  const d = resolveShare(VAULT, '/vault/Futures Foundry/x.md', {});
  assert.equal(d.shareable, true);
});

test('resolveShare: native by studio frontmatter', () => {
  // Project notes now live under `Futures Foundry/` (native by path). The studio arm still
  // covers an FF-owned note kept OUTSIDE that folder (e.g. a person strongly tied to FF).
  const d = resolveShare(VAULT, 'People/Chris Lee.md', { studio: 'Futures Foundry' });
  assert.equal(d.shareable, true);
  assert.equal(d.reason, 'native:studio');
});

test('resolveShare: adjacent by ff_share', () => {
  const d = resolveShare(VAULT, 'People/Alex Carter.md', { ff_share: true });
  assert.equal(d.shareable, true);
  assert.equal(d.reason, 'adjacent:ff_share');
});

test('resolveShare: deny out-of-scope (no flags)', () => {
  const d = resolveShare(VAULT, 'Anumatech/Acme Game.md', {});
  assert.equal(d.shareable, false);
  assert.equal(d.reason, 'denied:out-of-scope');
});

test('resolveShare: ff_share:false is not shareable', () => {
  const d = resolveShare(VAULT, 'People/Someone.md', { ff_share: false });
  assert.equal(d.shareable, false);
});

test('resolveShare: a folder merely containing the words is not native', () => {
  const d = resolveShare(VAULT, 'Archive/Futures Foundry backup notes.md', {});
  assert.equal(d.shareable, false);
});

test('hasConfidentialCallout detects warning/confidential callouts', () => {
  assert.equal(hasConfidentialCallout('> [!warning] Confidential\n> secret'), true);
  assert.equal(hasConfidentialCallout('> [!danger] Do not share\n> x'), true);
  assert.equal(hasConfidentialCallout('> [!note] Just a note\n> fine'), false);
  assert.equal(hasConfidentialCallout('plain text'), false);
});

test('redactConfidential strips the callout block but keeps surrounding content', () => {
  const input = [
    '# Deal',
    'Public summary line.',
    '> [!warning] Confidential',
    '> The investor is Riley Vance.',
    '> Do not repeat.',
    '',
    'More public content.',
  ].join('\n');
  const out = redactConfidential(input);
  assert.ok(!out.includes('Vance'), 'secret removed');
  assert.ok(out.includes('Public summary line.'), 'public kept');
  assert.ok(out.includes('More public content.'), 'trailing public kept');
  assert.ok(out.includes('[redacted: confidential]'), 'redaction marker present');
});

test('prepareForSharing: in-scope note with a confidential callout is shareable but redacted', () => {
  const content = [
    '---',
    'ff_share: true',
    '---',
    '# Northwind Bank',
    'API lead progressing.',
    '> [!warning] Confidential',
    '> Investor identity: REDACT ME',
  ].join('\n');
  const p = prepareForSharing(VAULT, 'People/Dana Reyes.md', content);
  assert.equal(p.shareable, true);
  assert.equal(p.hadConfidential, true);
  assert.ok(!p.redacted.includes('REDACT ME'));
  assert.ok(p.redacted.includes('API lead progressing.'));
});

test('prepareForSharing: out-of-scope note is not shareable', () => {
  const p = prepareForSharing(VAULT, 'Health/weigh-ins.md', '# Weight\n200lbs');
  assert.equal(p.shareable, false);
  assert.equal(p.reason, 'denied:out-of-scope');
});
