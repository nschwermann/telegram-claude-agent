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

/** Download a Telegram file, record it in `documents`, and extract its text. Never throws on
 *  the expected failure modes — returns a structured {ok:false, reason}. */
export async function ingestTelegramFile(
  api: Api,
  cfg: IngestConfig,
  repos: Repos,
  target: IngestTarget,
): Promise<IngestResult> {
  const { fileId } = target;

  let file;
  try {
    file = await api.getFile(fileId);
  } catch (err) {
    const detail = errMsg(err);
    // Telegram returns 400 "file is too big" for >20 MB via the cloud API.
    if (/too big/i.test(detail)) return { ok: false, reason: 'oversize', fileId, detail };
    return { ok: false, reason: 'not_found', fileId, detail };
  }

  const reported = file.file_size ?? 0;
  if (reported > TWENTY_MB) return { ok: false, reason: 'oversize', fileId, bytes: reported };
  if (!file.file_path) {
    return { ok: false, reason: 'error', fileId, detail: 'getFile returned no file_path' };
  }

  const name = target.fileName ?? basename(file.file_path);
  mkdirSync(cfg.downloadDir, { recursive: true, mode: 0o700 });
  const localPath = join(cfg.downloadDir, `${fileId}_${basename(file.file_path)}`);

  let buf: Buffer;
  let headerMime: string | null;
  try {
    const res = await fetch(fileDownloadUrl(cfg.botToken, file.file_path));
    if (!res.ok) {
      return { ok: false, reason: 'error', fileId, detail: `download HTTP ${res.status}` };
    }
    buf = Buffer.from(await res.arrayBuffer());
    headerMime = res.headers.get('content-type');
  } catch (err) {
    return { ok: false, reason: 'error', fileId, detail: errMsg(err) };
  }
  writeFileSync(localPath, buf);

  const mime = target.mime ?? headerMime;
  repos.documents.upsert({
    file_id: fileId,
    file_name: name,
    mime,
    sha: createHash('sha256').update(buf).digest('hex'),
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

  return {
    ok: true,
    fileId,
    name,
    mime,
    bytes: buf.length,
    localPath,
    sha: createHash('sha256').update(buf).digest('hex'),
    text: ex.text,
  };
}
