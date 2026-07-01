import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { extractText } from '../../documents/extract.js';
import { fileDownloadUrl } from '../../telegram/client.js';
import { errMsg, type Ctx, type Flags } from '../context.js';

const TWENTY_MB = 20 * 1024 * 1024;

const schema = z.object({
  fileId: z.string().min(1, '--file-id is required'),
  name: z.string().optional(),
  mime: z.string().optional(),
});

/** Download a Telegram file and extract its text (docx/pdf/text). Pass --name / --mime from
 *  the message's document metadata (what get-new-messages reports) so extraction picks the
 *  right handler even if Telegram's file_path lacks the original extension. */
export async function readFile(flags: Flags, ctx: Ctx) {
  const { fileId, name, mime } = schema.parse({
    fileId: flags['file-id'],
    name: flags.name,
    mime: flags.mime,
  });

  let file;
  try {
    file = await ctx.api.getFile(fileId);
  } catch (err) {
    const msg = errMsg(err);
    if (/too big/i.test(msg)) return { ok: false as const, reason: 'oversize' as const, detail: msg };
    return { ok: false as const, reason: 'not_found' as const, detail: msg };
  }

  const bytes = file.file_size ?? 0;
  if (bytes > TWENTY_MB) return { ok: false as const, reason: 'oversize' as const, bytes };
  if (!file.file_path) return { ok: false as const, reason: 'error' as const, detail: 'no file_path' };

  const fileName = name ?? basename(file.file_path);
  mkdirSync(ctx.cfg.downloadDir, { recursive: true });
  const localPath = join(ctx.cfg.downloadDir, `${fileId}_${basename(file.file_path)}`);

  const res = await fetch(fileDownloadUrl(ctx.cfg.botToken, file.file_path));
  if (!res.ok) return { ok: false as const, reason: 'error' as const, detail: `download HTTP ${res.status}` };
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(localPath, buf);

  const resolvedMime = mime ?? res.headers.get('content-type');
  ctx.repos.documents.upsert({
    file_id: fileId,
    file_name: fileName,
    mime: resolvedMime,
    sha: createHash('sha256').update(buf).digest('hex'),
    local_path: localPath,
    summary_path: null,
    bytes: buf.length,
  });

  const ex = await extractText(localPath, resolvedMime, fileName);
  if (!ex.ok) {
    return { ok: false as const, reason: 'extract_failed' as const, name: fileName, mime: resolvedMime, detail: ex.reason };
  }
  return { ok: true as const, name: fileName, mime: resolvedMime, bytes: buf.length, text: ex.text };
}
