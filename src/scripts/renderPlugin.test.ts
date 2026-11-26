import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderPlugin } from './renderPlugin.js';

test('renderPlugin fills __REPO_DIR__ in a copy and leaves the source untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'foundry-plugin-'));
  try {
    const src = join(root, 'plugin');
    mkdirSync(join(src, 'skills/telegram'), { recursive: true });
    const skill =
      'allowed-tools: Bash(__REPO_DIR__/bin/foundry-tg:*)\n__REPO_DIR__/bin/foundry-tg get-new-messages\n';
    writeFileSync(join(src, 'skills/telegram/SKILL.md'), skill);
    writeFileSync(join(src, 'plugin.json'), '{"name":"x"}');

    const out = join(root, 'dist/plugin');
    const files = renderPlugin('/opt/brokk', src, out);

    assert.equal(files.length, 1);
    const rendered = readFileSync(join(out, 'skills/telegram/SKILL.md'), 'utf8');
    assert.ok(rendered.includes('Bash(/opt/brokk/bin/foundry-tg:*)'));
    assert.ok(!rendered.includes('__REPO_DIR__'));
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
