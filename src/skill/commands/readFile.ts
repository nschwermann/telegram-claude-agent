import { z } from 'zod';
import { ingestTelegramFile } from '../../documents/ingest.js';
import { markTainted } from '../../engine/runState.js';
import type { Ctx, Flags } from '../context.js';

const schema = z.object({
  fileId: z.string().min(1, '--file-id is required'),
  name: z.string().optional(),
  mime: z.string().optional(),
});

/** Download a Telegram file and extract its text (pdf/pptx/docx/zip/text). Pass --name / --mime
 *  from the message's document metadata (what get-new-messages reports) so extraction picks the
 *  right handler even if Telegram's file_path lacks the original extension. */
export async function readFile(flags: Flags, ctx: Ctx) {
  const { fileId, name, mime } = schema.parse({
    fileId: flags['file-id'],
    name: flags.name,
    mime: flags.mime,
  });

  markTainted('file');
  const r = await ingestTelegramFile(
    ctx.api,
    { botToken: ctx.cfg.botToken, downloadDir: ctx.cfg.downloadDir },
    ctx.repos,
    { fileId, fileName: name, mime },
  );
  if (r.ok) {
    return { ok: true as const, name: r.name, mime: r.mime, bytes: r.bytes, text: r.text };
  }
  if (r.reason === 'extract_failed') {
    return { ok: false as const, reason: r.reason, name: r.name, mime: r.mime, detail: r.detail };
  }
  return {
    ok: false as const,
    reason: r.reason,
    detail: 'detail' in r ? r.detail : undefined,
    bytes: 'bytes' in r ? r.bytes : undefined,
  };
}
