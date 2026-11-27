import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Api } from '../telegram/client.js';
import { downloadTelegramFile, TWENTY_MB } from './ingest.js';

function fakeApi(file: { file_size?: number; file_path?: string } | Error): Api {
  return {
    getFile: () => (file instanceof Error ? Promise.reject(file) : Promise.resolve(file)),
  } as unknown as Api;
}

async function withFetch<T>(impl: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}

test('downloadTelegramFile writes <file_id>_<name> into the dest dir, owner-only', async () => {
  const dest = join(mkdtempSync(join(tmpdir(), 'foundry-dl-')), 'sub');
  const r = await withFetch(
    () => Promise.resolve(new Response('hello', { headers: { 'content-type': 'text/plain' } })),
    () => downloadTelegramFile(fakeApi({ file_size: 5, file_path: 'documents/file_7.txt' }), 't', 'ABC-1', dest),
  );
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.localPath, join(dest, 'ABC-1_file_7.txt'));
  assert.equal(readFileSync(r.localPath, 'utf8'), 'hello');
  assert.equal(r.headerMime, 'text/plain');
  assert.equal(statSync(dest).mode & 0o777, 0o700);
});

test('downloadTelegramFile reports the expected failures instead of throwing', async () => {
  const dest = mkdtempSync(join(tmpdir(), 'foundry-dl-'));
  const tooBig = await downloadTelegramFile(fakeApi(new Error('Bad Request: file is too big')), 't', 'X', dest);
  assert.deepEqual([tooBig.ok, !tooBig.ok && tooBig.reason], [false, 'oversize']);
  const reported = await downloadTelegramFile(fakeApi({ file_size: TWENTY_MB + 1, file_path: 'a' }), 't', 'X', dest);
  assert.deepEqual([reported.ok, !reported.ok && reported.reason], [false, 'oversize']);
  const missing = await downloadTelegramFile(fakeApi(new Error('Bad Request: invalid file_id')), 't', 'X', dest);
  assert.deepEqual([missing.ok, !missing.ok && missing.reason], [false, 'not_found']);
  const http = await withFetch(
    () => Promise.resolve(new Response('', { status: 502 })),
    () => downloadTelegramFile(fakeApi({ file_size: 1, file_path: 'a' }), 't', 'X', dest),
  );
  assert.deepEqual([http.ok, !http.ok && http.reason], [false, 'error']);
  const network = await withFetch(
    () => Promise.reject(new Error('socket hang up')),
    () => downloadTelegramFile(fakeApi({ file_size: 1, file_path: 'a' }), 't', 'X', dest),
  );
  assert.deepEqual([network.ok, !network.ok && network.reason], [false, 'error']);
});
