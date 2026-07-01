// Extract plain text from a downloaded document, shelling out to system tools that are
// already on the machine (no heavy deps): `textutil` (macOS, Office/RTF/HTML) and
// `pdftotext` (poppler, PDF). Text-ish files are read directly. Used by both the Telegram
// read-file command and the Drive drive-read command.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Cap extracted text so a huge doc can't blow up the engine's context. */
const MAX_CHARS = 200_000;
const MAX_BUFFER = 32 * 1024 * 1024;

export interface ExtractResult {
  ok: boolean;
  text?: string;
  reason?: string;
}

const TEXTUTIL_EXTS = new Set(['docx', 'doc', 'rtf', 'odt', 'html', 'htm', 'wordml']);
const TEXT_EXTS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'yaml', 'yml']);

function extOf(fileName: string): string {
  return (fileName.split('.').pop() ?? '').toLowerCase();
}

export async function extractText(
  localPath: string,
  mime: string | null,
  fileName: string,
): Promise<ExtractResult> {
  const ext = extOf(fileName);
  const m = (mime ?? '').toLowerCase();
  try {
    if (ext === 'pdf' || m === 'application/pdf') {
      const { stdout } = await exec('pdftotext', ['-q', '-nopgbrk', localPath, '-'], {
        maxBuffer: MAX_BUFFER,
      });
      return { ok: true, text: stdout.slice(0, MAX_CHARS) };
    }
    if (TEXTUTIL_EXTS.has(ext) || m.includes('word') || m.includes('opendocument.text') || m === 'application/rtf') {
      const { stdout } = await exec('textutil', ['-convert', 'txt', '-stdout', localPath], {
        maxBuffer: MAX_BUFFER,
      });
      return { ok: true, text: stdout.slice(0, MAX_CHARS) };
    }
    if (m.startsWith('text/') || TEXT_EXTS.has(ext)) {
      const t = await readFile(localPath, 'utf8');
      return { ok: true, text: t.slice(0, MAX_CHARS) };
    }
    return {
      ok: false,
      reason: `unsupported type (${m || ext || 'unknown'}); supported: pdf, docx/doc/rtf/odt/html, and text files`,
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
