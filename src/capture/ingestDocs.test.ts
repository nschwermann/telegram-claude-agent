// Documents dropped in the channel must ALWAYS land in the Inbox with their contents —
// independent of the classifier's verdict and of the engine rate limit. That invariant is the
// whole point of the mechanical ingest half of the pipeline; these tests pin it down.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import { RateLimiter } from '../engine/rateLimit.js';
import type { BurstMessage } from '../engine/prompts.js';
import { getProfile } from '../profile.js';
import { foremanLogPath, foundryBotInboxDir } from '../vault/writer.js';
import { localDateTime, makeCaptureHandler, type DocIngestor } from './pipeline.js';
import { INBOX_DOC_MAX_CHARS, localCopyRef, writeIngestedDocs, type IngestedDoc } from './writeCapture.js';

function tmpVault(): string {
  return mkdtempSync(join(tmpdir(), 'foundry-ingest-'));
}

/** Inbox contents; the directory only exists once something has been written to it. */
function inboxFiles(root: string): string[] {
  const dir = foundryBotInboxDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8'));
}

const OPTS = { dateStr: '2026-07-09', timeStr: '06:24' };

function doc(over: Partial<IngestedDoc> = {}): IngestedDoc {
  return {
    fileId: 'FID1',
    name: 'FF_Contoso_Capabilities_Brief_Rev2.docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    bytes: 4945,
    localPath: '/tmp/dl/FID1_file.docx',
    text: 'Contoso Capabilities Brief\nIndependent verification layer.',
    ...over,
  };
}

/** Fake repos capturing what the pipeline records. */
function fakeRepos() {
  const notes: { path: string; kind: string }[] = [];
  const summaries: { fileId: string; path: string }[] = [];
  const repos = {
    notesWritten: { insert: (n: { path: string; kind: string }) => notes.push(n) },
    documents: { setSummaryPath: (fileId: string, path: string) => summaries.push({ fileId, path }) },
    checkpoint: { setLastRunAt: () => {} },
  } as unknown as Repos;
  return { repos, notes, summaries };
}

function fakeCfg(vaultPath: string): AppConfig {
  return { vaultPath, claudeCallsPerHour: 10 } as unknown as AppConfig;
}

function burstWithDoc(): BurstMessage[] {
  return [
    {
      from: 'alex_founder',
      ts: 1783596163,
      text: '[shared a file: FF_Contoso_Capabilities_Brief_Rev2.docx]',
      attachments: [{ fileId: 'FID1', fileName: 'FF_Contoso_Capabilities_Brief_Rev2.docx', mime: 'application/msword' }],
    },
  ];
}

const ingestOk: DocIngestor = async () => doc();

test('writeIngestedDocs: files a doc entry carrying the extracted contents + provenance', () => {
  const root = tmpVault();
  try {
    const written = writeIngestedDocs(root, [doc()], {
      ...OPTS,
      sources: [{ from: 'alex', ts: 1783596163, text: 'here is the brief' }],
    });
    assert.equal(written.length, 1);
    assert.equal(written[0]!.kind, 'inbox');
    assert.equal(written[0]!.fileId, 'FID1');

    const body = readFileSync(written[0]!.path, 'utf8');
    assert.ok(body.includes('type: doc'), 'typed as doc');
    assert.ok(body.includes('status: unprocessed'), 'the curator will pick it up');
    const { teamKey, teamValue } = getProfile().vault;
    assert.ok(body.includes(`${teamKey}: ${teamValue}`), 'F10 scalar present');
    assert.ok(body.includes('Independent verification layer.'), 'document CONTENTS embedded');
    assert.ok(body.includes('`DOWNLOAD_DIR/FID1_file.docx`'), 'local copy named by DOWNLOAD_DIR + file name');
    assert.ok(!body.includes('/tmp/dl/'), 'no absolute host path in a team-shareable note');
    assert.ok(body.includes('4.8 KB'), 'human-readable size');
    assert.ok(body.includes('> **alex:**'), 'source quote for provenance');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('writeIngestedDocs: extraction failure still files an entry pointing at the file', () => {
  const root = tmpVault();
  try {
    const written = writeIngestedDocs(
      root,
      [doc({ text: null, extractError: 'unsupported type (image/png)' })],
      OPTS,
    );
    const body = readFileSync(written[0]!.path, 'utf8');
    assert.ok(body.includes('Text could not be extracted'), 'flags the failure');
    assert.ok(body.includes('unsupported type (image/png)'), 'names the reason');
    assert.ok(body.includes('DOWNLOAD_DIR/FID1_file.docx'), 'still points at the downloaded file');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('writeIngestedDocs: long text is truncated with a notice, and fences cannot break out', () => {
  const root = tmpVault();
  try {
    // Content contains a ``` run — the fence must be longer so it cannot escape the block.
    const text = '```\nnot a real fence\n```\n' + 'x'.repeat(INBOX_DOC_MAX_CHARS + 500);
    const written = writeIngestedDocs(root, [doc({ text })], OPTS);
    const body = readFileSync(written[0]!.path, 'utf8');
    assert.ok(body.includes('Truncated to'), 'truncation notice present');
    assert.ok(body.includes('````'), 'fence longer than the backtick run inside');
    assert.ok(!body.includes('x'.repeat(INBOX_DOC_MAX_CHARS + 1)), 'body actually truncated');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('writeIngestedDocs: a file name with backticks stays inside its code span', () => {
  const root = tmpVault();
  try {
    const written = writeIngestedDocs(root, [doc({ name: 'x` `$= dv.current()` `.pdf' })], OPTS);
    const body = readFileSync(written[0]!.path, 'utf8');
    // Both mentions (the intro line and **File:**) use a fence longer than the name's backtick runs.
    assert.equal(body.split('``x` `$= dv.current()` `.pdf``').length - 1, 2, body);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pipeline: a document is ingested even when the burst is not worth capturing', async () => {
  const root = tmpVault();
  try {
    const { repos, notes, summaries } = fakeRepos();
    const onBurst = makeCaptureHandler({
      cfg: fakeCfg(root),
      repos,
      rateLimiter: new RateLimiter(10),
      ingest: ingestOk,
      runner: async () => ({ ok: true, text: '{"worthCapturing":false}' }),
    });

    await onBurst(burstWithDoc());

    const files = inboxFiles(root);
    assert.equal(files.length, 1, 'exactly the doc entry was written');
    assert.ok(files[0]!.includes('Independent verification layer.'), 'contents ingested');
    assert.deepEqual(notes.map((n) => n.kind), ['inbox']);
    assert.deepEqual(summaries, [{ fileId: 'FID1', path: notes[0]!.path }], 'documents row points at the entry');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pipeline: a document is ingested even when the engine is rate-capped', async () => {
  const root = tmpVault();
  try {
    const { repos } = fakeRepos();
    let classified = false;
    const onBurst = makeCaptureHandler({
      cfg: fakeCfg(root),
      repos,
      rateLimiter: new RateLimiter(0), // no engine calls allowed
      ingest: ingestOk,
      runner: async () => {
        classified = true;
        return { ok: true, text: '{"worthCapturing":true}' };
      },
    });

    await onBurst(burstWithDoc());

    assert.equal(classified, false, 'classifier never ran (rate-capped)');
    assert.equal(inboxFiles(root).length, 1, 'document still ingested');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pipeline: an unretrievable attachment is skipped without killing the burst', async () => {
  const root = tmpVault();
  try {
    const { repos } = fakeRepos();
    const onBurst = makeCaptureHandler({
      cfg: fakeCfg(root),
      repos,
      rateLimiter: new RateLimiter(10),
      ingest: async () => null, // oversize / not_found
      runner: async () => ({ ok: true, text: '{"worthCapturing":false}' }),
    });

    await onBurst(burstWithDoc()); // must not throw
    assert.equal(inboxFiles(root).length, 0, 'nothing filed for an unretrievable file');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pipeline: a throwing ingestor does not crash the burst', async () => {
  const root = tmpVault();
  try {
    const { repos } = fakeRepos();
    const onBurst = makeCaptureHandler({
      cfg: fakeCfg(root),
      repos,
      rateLimiter: new RateLimiter(10),
      ingest: async () => {
        throw new Error('network exploded');
      },
      runner: async () => ({ ok: true, text: '{"worthCapturing":false}' }),
    });
    await onBurst(burstWithDoc()); // the crash-loop lesson: never let a burst kill the process
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The 2026-07-13 "the PDF wasn't picked up" report: the Pat Morgan profile WAS ingested, but the
// action entry from the same burst never mentioned it — so from the note you actually open, the
// attachment looked dropped. Every finding in a burst must link back to the file it arrived with.
test('pipeline: every entry from a burst links to the document that arrived with it', async () => {
  const root = tmpVault();
  try {
    const { repos } = fakeRepos();
    const onBurst = makeCaptureHandler({
      cfg: fakeCfg(root),
      repos,
      rateLimiter: new RateLimiter(10),
      ingest: ingestOk,
      runner: async () => ({
        ok: true,
        text: JSON.stringify({
          worthCapturing: true,
          summary: 'Alex shared the brief and asked for a slot',
          actions: [{ title: 'Confirm the meeting time slot', detail: 'Pick Monday AM or PM' }],
          insights: ['Contoso wants an independent verification layer'],
        }),
      }),
    });

    await onBurst(burstWithDoc());

    const dir = foundryBotInboxDir(root);
    const byName = Object.fromEntries(
      readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')] as const),
    );
    const docNote = Object.keys(byName).find((f) => byName[f]!.includes('type: doc'));
    assert.ok(docNote, 'the document itself was filed');
    const target = docNote!.replace(/\.md$/, '');

    const findings = Object.entries(byName).filter(([, b]) => /type: (action|insight)/.test(b));
    assert.equal(findings.length, 2, 'the action + the insight were filed');
    for (const [name, body] of findings) {
      assert.ok(body.includes('## Attachments'), `${name} has an Attachments section`);
      assert.ok(
        body.includes(`[[${target}|FF_Contoso_Capabilities_Brief_Rev2.docx]]`),
        `${name} wikilinks the doc note by its real basename`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pipeline: the classifier\'s filename stub does not duplicate the ingested doc entry', async () => {
  const root = tmpVault();
  try {
    const { repos } = fakeRepos();
    const onBurst = makeCaptureHandler({
      cfg: fakeCfg(root),
      repos,
      rateLimiter: new RateLimiter(10),
      ingest: ingestOk,
      runner: async () => ({
        ok: true,
        text: JSON.stringify({
          worthCapturing: true,
          summary: 'Alex shared the Rev2 brief',
          // The classifier names the same file, plus a genuinely separate link.
          docs: [
            { title: 'FF_Contoso_Capabilities_Brief_Rev2.docx', link: '' },
            { title: 'Partner interview', link: 'https://example.com/interview-video' },
          ],
        }),
      }),
    });

    await onBurst(burstWithDoc());

    const files = inboxFiles(root);
    const docEntries = files.filter((f) => f.includes('type: doc'));
    assert.equal(docEntries.length, 2, 'the ingested doc + the YouTube link — not a stub for the file');
    assert.equal(
      docEntries.filter((f) => f.includes('Independent verification layer.')).length,
      1,
      'exactly one entry carries the file contents',
    );
    assert.ok(
      docEntries.some((f) => f.includes('example.com/interview-video')),
      'a genuinely different doc/link is still captured',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('localCopyRef: a file inside the vault is a vault-relative link Obsidian can open', () => {
  const ref = localCopyRef('/vault', '/vault/Team/Downloads/FID 1_brief (v2).docx');
  assert.equal(ref, '[FID 1_brief (v2).docx](Team/Downloads/FID%201_brief%20%28v2%29.docx)');
});

test('localCopyRef: a file outside the vault never exposes the host path', () => {
  const ref = localCopyRef('/Users/someone/Vault', '/Users/someone/Projects/bot/data/downloads/FID1_x.pdf');
  assert.equal(ref, "`DOWNLOAD_DIR/FID1_x.pdf` (on the bot's host)");
  assert.ok(!ref.includes('/Users/'));
});

test('localDateTime: an evening burst is dated by the local day, not UTC', () => {
  const prev = process.env.TZ;
  process.env.TZ = 'America/Chicago';
  try {
    // 20:45 CDT on July 9 is 01:45 UTC on July 10.
    assert.deepEqual(localDateTime(new Date('2026-07-10T01:45:00Z')), { dateStr: '2026-07-09', timeStr: '20:45' });
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
});

test('pipeline: an evening burst is logged in that evening\'s daily log', async () => {
  const prev = process.env.TZ;
  process.env.TZ = 'America/Chicago';
  const root = tmpVault();
  try {
    const { repos } = fakeRepos();
    const onBurst = makeCaptureHandler({
      cfg: fakeCfg(root),
      repos,
      rateLimiter: new RateLimiter(10),
      respond: null,
      now: () => new Date('2026-07-10T01:45:00Z'), // 20:45 on July 9 in Chicago
      runner: async () => ({ ok: true, text: '{"worthCapturing":true,"summary":"late chat","decisions":["ship it"]}' }),
    });
    await onBurst([{ from: 'alex', ts: 1783647900, text: 'ship it' }]);
    assert.ok(existsSync(foremanLogPath(root, '2026-07-09')), "filed under July 9's log");
    assert.ok(!existsSync(foremanLogPath(root, '2026-07-10')), "not under tomorrow's log");
    assert.ok(readFileSync(foremanLogPath(root, '2026-07-09'), 'utf8').includes('- 20:45 — late chat'));
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
    rmSync(root, { recursive: true, force: true });
  }
});
