import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { fileDownloadUrl } from '../../telegram/client.js';
import { errMsg, type Ctx, type Flags } from '../context.js';

const TWENTY_MB = 20 * 1024 * 1024;

const schema = z.object({
  fileId: z.string().min(1, '--file-id is required'),
  dest: z.string().optional(),
});

/** Download a Telegram file via getFile (cloud API caps at 20 MB). Returns a structured
 *  {ok:false,reason} rather than throwing on the expected failure modes. */
export async function downloadFile(flags: Flags, ctx: Ctx) {
  const { fileId, dest } = schema.parse({ fileId: flags['file-id'], dest: flags.dest });

  let file;
  try {
    file = await ctx.api.getFile(fileId);
  } catch (err) {
    const msg = errMsg(err);
    // Telegram returns 400 "file is too big" for >20 MB via the cloud API.
    if (/too big/i.test(msg)) return { ok: false as const, reason: 'oversize' as const, detail: msg };
    return { ok: false as const, reason: 'not_found' as const, detail: msg };
  }

  const bytes = file.file_size ?? 0;
  if (bytes > TWENTY_MB) {
    return { ok: false as const, reason: 'oversize' as const, bytes };
  }
  if (!file.file_path) {
    return { ok: false as const, reason: 'error' as const, detail: 'getFile returned no file_path' };
  }

  // --dest is a subfolder of the download dir, never an arbitrary path: the engine must not be
  // talked into writing a file anywhere on this machine.
  const destDir = dest ? resolve(ctx.cfg.downloadDir, dest) : ctx.cfg.downloadDir;
  const rel = relative(ctx.cfg.downloadDir, destDir);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return { ok: false as const, reason: 'error' as const, detail: '--dest must be a subfolder of the download dir' };
  }
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const fileName = basename(file.file_path);
  const localPath = join(destDir, `${basename(fileId)}_${fileName}`);

  const res = await fetch(fileDownloadUrl(ctx.cfg.botToken, file.file_path));
  if (!res.ok) {
    return { ok: false as const, reason: 'error' as const, detail: `download HTTP ${res.status}` };
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(localPath, buf);

  const sha = createHash('sha256').update(buf).digest('hex');
  const mime = res.headers.get('content-type');

  ctx.repos.documents.upsert({
    file_id: fileId,
    file_name: fileName,
    mime,
    sha,
    local_path: localPath,
    summary_path: null,
    bytes: buf.length,
  });

  return {
    ok: true as const,
    local_path: localPath,
    bytes: buf.length,
    mime,
    file_name: fileName,
    sha,
  };
}
