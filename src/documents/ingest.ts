// The single place that turns a Telegram file_id into (local file, documents row, plain text).
// Used by the `read-file` skill command (engine-driven) and by the passive capture pipeline
// (which ingests every document dropped in the channel, with no engine involved).
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Repos } from '../db/repos/index.js';
import { fileDownloadUrl, type Api } from '../telegram/client.js';
import { extractText } from './extract.js';

/** Telegram's cloud API refuses getFile on anything larger. */
export const TWENTY_MB = 20 * 1024 * 1024;

/** Just what ingestion needs — satisfied by both AppConfig (listener) and SkillConfig (CLI),
 *  which spell the token differently. */
export interface IngestConfig {
  botToken: string;
  downloadDir: string;
}

export interface IngestTarget {
  fileId: string;
  fileName?: string | null;
  mime?: string | null;
}

export type IngestResult =
  | {
      ok: true;
      fileId: string;
      name: string;
      mime: string | null;
      bytes: number;
      localPath: string;
      sha: string;
      text: string;
    }
  /** Downloaded, but no text could be pulled out (unsupported type, corrupt file). The file
   *  is on disk — callers still record it so a human can open it. */
  | {
      ok: false;
      reason: 'extract_failed';
      fileId: string;
      name: string;
      mime: string | null;
      bytes: number;
      localPath: string;
      detail: string;
    }
  | { ok: false; reason: 'oversize'; fileId: string; bytes?: number; detail?: string }
  | { ok: false; reason: 'not_found'; fileId: string; detail: string }
  | { ok: false; reason: 'error'; fileId: string; detail: string };

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A Telegram file fetched to disk (not yet recorded or extracted). */
export type DownloadResult =
  | { ok: true; localPath: string; buf: Buffer; filePath: string; headerMime: string | null }
  | { ok: false; reason: 'oversize'; bytes?: number; detail?: string }
  | { ok: false; reason: 'not_found' | 'error'; detail: string };

/** Fetch a Telegram file (getFile, then the file URL) into `destDir` as
 *  `<file_id>_<telegram name>`. The cloud API caps getFile at 20 MB. Never throws on the
 *  expected failure modes. Shared by ingestion and the `download-file` skill command. */
export async function downloadTelegramFile(
  api: Api,
  botToken: string,
  fileId: string,
  destDir: string,
): Promise<DownloadResult> {
  let file;
  try {
    file = await api.getFile(fileId);
  } catch (err) {
    const detail = errMsg(err);
    // Telegram returns 400 "file is too big" for >20 MB via the cloud API.
    if (/too big/i.test(detail)) return { ok: false, reason: 'oversize', detail };
    return { ok: false, reason: 'not_found', detail };
  }

  const reported = file.file_size ?? 0;
  if (reported > TWENTY_MB) return { ok: false, reason: 'oversize', bytes: reported };
  if (!file.file_path) return { ok: false, reason: 'error', detail: 'getFile returned no file_path' };

  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const localPath = join(destDir, `${basename(fileId)}_${basename(file.file_path)}`);
  try {
    const res = await fetch(fileDownloadUrl(botToken, file.file_path));
    if (!res.ok) return { ok: false, reason: 'error', detail: `download HTTP ${res.status}` };
    const buf = Buffer.from(await res.arrayBuffer());
    writeFileSync(localPath, buf);
    return { ok: true, localPath, buf, filePath: file.file_path, headerMime: res.headers.get('content-type') };
  } catch (err) {
    return { ok: false, reason: 'error', detail: errMsg(err) };
  }
}

/** Download a Telegram file, record it in `documents`, and extract its text. Never throws on
 *  the expected failure modes — returns a structured {ok:false, reason}. */
export async function ingestTelegramFile(
  api: Api,
  cfg: IngestConfig,
  repos: Repos,
  target: IngestTarget,
): Promise<IngestResult> {
  const { fileId } = target;
  const dl = await downloadTelegramFile(api, cfg.botToken, fileId, cfg.downloadDir);
  if (!dl.ok) return { ...dl, fileId };
  const { localPath, buf } = dl;

  const name = target.fileName ?? basename(dl.filePath);
  const sha = createHash('sha256').update(buf).digest('hex');
  const mime = target.mime ?? dl.headerMime;
  repos.documents.upsert({
    file_id: fileId,
    file_name: name,
    mime,
    sha,
    local_path: localPath,
    summary_path: null, // upsert COALESCEs, so an existing pointer survives
    bytes: buf.length,
  });

  const ex = await extractText(localPath, mime, name);
  if (!ex.ok || !ex.text) {
    return {
      ok: false,
      reason: 'extract_failed',
      fileId,
      name,
      mime,
      bytes: buf.length,
      localPath,
      detail: ex.reason ?? 'no text extracted',
    };
  }

  return { ok: true, fileId, name, mime, bytes: buf.length, localPath, sha, text: ex.text };
}
