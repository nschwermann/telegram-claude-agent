import { createHash } from 'node:crypto';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { z } from 'zod';
import { downloadTelegramFile } from '../../documents/ingest.js';
import type { Ctx, Flags } from '../context.js';

const schema = z.object({
  fileId: z.string().min(1, '--file-id is required'),
  dest: z.string().optional(),
});

/** Download a Telegram file via getFile (cloud API caps at 20 MB), without extracting it.
 *  Returns a structured {ok:false,reason} rather than throwing on the expected failure modes. */
export async function downloadFile(flags: Flags, ctx: Ctx) {
  const { fileId, dest } = schema.parse({ fileId: flags['file-id'], dest: flags.dest });

  // --dest is a subfolder of the download dir, never an arbitrary path: the engine must not be
  // talked into writing a file anywhere on this machine.
  const destDir = dest ? resolve(ctx.cfg.downloadDir, dest) : ctx.cfg.downloadDir;
  const rel = relative(ctx.cfg.downloadDir, destDir);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return { ok: false as const, reason: 'error' as const, detail: '--dest must be a subfolder of the download dir' };
  }

  const dl = await downloadTelegramFile(ctx.api, ctx.cfg.botToken, fileId, destDir);
  if (!dl.ok) return dl;

  const fileName = basename(dl.filePath);
  const sha = createHash('sha256').update(dl.buf).digest('hex');
  ctx.repos.documents.upsert({
    file_id: fileId,
    file_name: fileName,
    mime: dl.headerMime,
    sha,
    local_path: dl.localPath,
    summary_path: null,
    bytes: dl.buf.length,
  });

  return {
    ok: true as const,
    local_path: dl.localPath,
    bytes: dl.buf.length,
    mime: dl.headerMime,
    file_name: fileName,
    sha,
  };
}
