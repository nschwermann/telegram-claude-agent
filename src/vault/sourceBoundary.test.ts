import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFrontmatter, resolveShare, type ShareScope } from './sourceBoundary.js';

const VAULT = '/vault';
/** The generic defaults (TEAM_NAME=Team), passed explicitly so a local .env can't change them. */
const SCOPE: ShareScope = { teamDir: 'Team', teamKey: 'team', teamValue: 'Team', shareFlag: 'team_share' };

test('parseFrontmatter reads string, boolean, and quoted values', () => {
  const meta = parseFrontmatter(
    ['---', 'team: Team', 'team_share: true', 'relation: "co-founder"', '---', '# Note'].join('\n'),
  );
  assert.equal(meta.team, 'Team');
  assert.equal(meta.team_share, true);
  assert.equal(meta.relation, 'co-founder');
});

test('parseFrontmatter returns empty for no frontmatter', () => {
  assert.deepEqual(parseFrontmatter('# just a heading'), {});
});

test('resolveShare: native by path (under the team folder)', () => {
  const d = resolveShare(VAULT, 'Team/Projects/Foundry Bot/Docs/x.md', {}, SCOPE);
  assert.equal(d.shareable, true);
  assert.equal(d.reason, 'native:path');
});

test('resolveShare: native by absolute path', () => {
  const d = resolveShare(VAULT, '/vault/Team/x.md', {}, SCOPE);
  assert.equal(d.shareable, true);
});

test('resolveShare: native by team frontmatter', () => {
  // Project notes live under the team folder (native by path). The frontmatter arm covers a
  // team-owned note kept OUTSIDE that folder (e.g. a person strongly tied to the team).
  const d = resolveShare(VAULT, 'People/Chris Lee.md', { team: 'Team' }, SCOPE);
  assert.equal(d.shareable, true);
  assert.equal(d.reason, 'native:frontmatter');
});

test('resolveShare: adjacent by the share flag', () => {
  const d = resolveShare(VAULT, 'People/Alex Carter.md', { team_share: true }, SCOPE);
  assert.equal(d.shareable, true);
  assert.equal(d.reason, 'adjacent:share_flag');
});

test('resolveShare: the scheme is configurable (folder, key/value, flag)', () => {
  const scope: ShareScope = { teamDir: 'Acme Studio', teamKey: 'studio', teamValue: 'Acme Studio', shareFlag: 'acme_share' };
  assert.equal(resolveShare(VAULT, 'Acme Studio/x.md', {}, scope).reason, 'native:path');
  assert.equal(resolveShare(VAULT, 'People/x.md', { studio: 'Acme Studio' }, scope).reason, 'native:frontmatter');
  assert.equal(resolveShare(VAULT, 'People/x.md', { acme_share: true }, scope).reason, 'adjacent:share_flag');
  // The default names mean nothing under a different scheme.
  assert.equal(resolveShare(VAULT, 'Team/x.md', { team_share: true }, scope).shareable, false);
});

test('resolveShare: deny out-of-scope (no flags)', () => {
  const d = resolveShare(VAULT, 'Side Business/Acme Game.md', {}, SCOPE);
  assert.equal(d.shareable, false);
  assert.equal(d.reason, 'denied:out-of-scope');
});

test('resolveShare: a false share flag is not shareable', () => {
  const d = resolveShare(VAULT, 'People/Someone.md', { team_share: false }, SCOPE);
  assert.equal(d.shareable, false);
});

test('resolveShare: a folder merely containing the words is not native', () => {
  const d = resolveShare(VAULT, 'Archive/Team backup notes.md', {}, SCOPE);
  assert.equal(d.shareable, false);
});
