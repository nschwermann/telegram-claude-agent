import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadProfile } from '../profile.js';
import { placeholders, renderDir } from './renderPlugin.js';

test('renderDir fills path + profile placeholders in a copy and leaves the source untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'foundry-plugin-'));
  try {
    const src = join(root, 'plugin');
    mkdirSync(join(src, 'skills/telegram'), { recursive: true });
    const skill =
      'allowed-tools: Bash(__REPO_DIR__/bin/foundry-tg:*)\n' +
      'Read __OWNER_POSS__ calendar; post to the __TEAM__ group as __BOT__. Ask __OWNER__.\n';
    writeFileSync(join(src, 'skills/telegram/SKILL.md'), skill);
    writeFileSync(join(src, 'plugin.json'), '{"name":"x"}');

    const out = join(root, 'dist/plugin');
    const vars = placeholders(
      '/opt/brokk',
      loadProfile({ OWNER_NAME: 'Sam', TEAM_NAME: 'Acme', BOT_NAME: 'Gimli' }),
    );
    const files = renderDir(src, out, vars);

    assert.equal(files.length, 1);
    const rendered = readFileSync(join(out, 'skills/telegram/SKILL.md'), 'utf8');
    assert.ok(rendered.includes('Bash(/opt/brokk/bin/foundry-tg:*)'));
    assert.ok(rendered.includes("Read Sam's calendar; post to the Acme group as Gimli. Ask Sam."));
    assert.ok(!/__[A-Z_]+__/.test(rendered), 'no placeholder left');
    assert.equal(readFileSync(join(out, 'plugin.json'), 'utf8'), '{"name":"x"}');
    assert.equal(
      readFileSync(join(src, 'skills/telegram/SKILL.md'), 'utf8'),
      skill,
      'source untouched',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
