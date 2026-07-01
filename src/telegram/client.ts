// Thin Telegram Bot API client. We use grammY's raw `Api` (not `Bot`) on purpose: the
// listener owns its own getUpdates loop with a SQLite-backed offset, so we don't want
// grammY's built-in in-memory poller. The same Api is used by the skill CLI for the
// one-shot send/download calls.
import { Api } from 'grammy';

export function makeApi(token: string): Api {
  return new Api(token);
}

/** Build the cloud download URL for a file_path returned by getFile.
 *  (Telegram serves files up to 20 MB via this endpoint.) */
export function fileDownloadUrl(token: string, filePath: string): string {
  return `https://api.telegram.org/file/bot${token}/${filePath}`;
}

export type { Api };
