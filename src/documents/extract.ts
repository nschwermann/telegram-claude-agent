// Extract plain text from a downloaded document, shelling out to system tools that are
// already on the machine (no heavy deps): `textutil` (macOS, Office/RTF/HTML), `pdftotext`
// (poppler, PDF), and `unzip` (pptx slide XML + zip archives). Text-ish files are read
// directly. Used by both the Telegram read-file command and the Drive drive-read command.
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Cap extracted text so a huge doc can't blow up the engine's context. */
const MAX_CHARS = 200_000;
const MAX_BUFFER = 32 * 1024 * 1024;

/** Zip limits, checked from the archive's own directory before anything is unpacked, so a
 *  zip bomb or a symlink trick never touches the disk. */
export const ZIP_MAX_ENTRIES = 2000;
export const ZIP_MAX_UNCOMPRESSED = 200 * 1024 * 1024;

export interface ExtractResult {
  ok: boolean;
  text?: string;
  reason?: string;
}

const TEXTUTIL_EXTS = new Set(['docx', 'doc', 'rtf', 'odt', 'html', 'htm', 'wordml']);
const TEXT_EXTS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'yaml', 'yml']);

/** Local name for a file whose name came from someone else (a Drive file's name, say). That
 *  name is attacker-controlled (anyone can share a file called `../../.zshrc`), so it never
 *  becomes part of a path: only a short, plain extension survives, for type detection. */
export function safeLocalName(driveName: string): string {
  const ext = extname(driveName).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? `drive-file${ext}` : 'drive-file';
}

function extOf(fileName: string): string {
  return (fileName.split('.').pop() ?? '').toLowerCase();
}

export async function extractText(
  localPath: string,
  mime: string | null,
  fileName: string,
  /** Zips are unpacked one level deep only: a zip inside a zip is skipped, not opened. */
  inArchive = false,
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
    if (ext === 'pptx' || m.includes('presentationml')) {
      return await extractPptx(localPath);
    }
    if (TEXTUTIL_EXTS.has(ext) || m.includes('word') || m.includes('opendocument.text') || m === 'application/rtf') {
      const { stdout } = await exec('textutil', ['-convert', 'txt', '-stdout', localPath], {
        maxBuffer: MAX_BUFFER,
      });
      return { ok: true, text: stdout.slice(0, MAX_CHARS) };
    }
    if (ext === 'zip' || m === 'application/zip' || m === 'application/x-zip-compressed') {
      if (inArchive) return { ok: false, reason: 'nested zip skipped' };
      return await extractZip(localPath);
    }
    if (m.startsWith('text/') || TEXT_EXTS.has(ext)) {
      const t = await readFile(localPath, 'utf8');
      return { ok: true, text: t.slice(0, MAX_CHARS) };
    }
    return {
      ok: false,
      reason: `unsupported type (${m || ext || 'unknown'}); supported: pdf, pptx, docx/doc/rtf/odt/html, zip, and text files`,
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** A .pptx is a zip of `ppt/slides/slideN.xml`. Pull the text runs (`<a:t>`) slide by slide,
 *  in numeric slide order (archive order is creation order, not slide order). */
async function extractPptx(localPath: string): Promise<ExtractResult> {
  const { stdout: listing } = await exec('unzip', ['-Z1', localPath, 'ppt/slides/slide*.xml'], {
    maxBuffer: MAX_BUFFER,
  });
  const slides = listing
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => /ppt\/slides\/slide\d+\.xml$/.test(s))
    .sort((a, b) => slideNum(a) - slideNum(b));
  if (slides.length === 0) return { ok: false, reason: 'pptx has no slides' };

  const parts: string[] = [];
  for (const member of slides) {
    const { stdout: xml } = await exec('unzip', ['-p', localPath, member], { maxBuffer: MAX_BUFFER });
    const runs = [...xml.matchAll(/<a:t>(.*?)<\/a:t>/gs)].map((mt) => decodeXml(mt[1] ?? ''));
    const text = runs.map((t) => t.trim()).filter(Boolean).join('\n');
    if (text) parts.push(`--- ${basename(member)} ---\n${text}`);
    if (parts.join('\n\n').length >= MAX_CHARS) break;
  }
  if (parts.length === 0) return { ok: false, reason: 'pptx contained no slide text' };
  return { ok: true, text: parts.join('\n\n').slice(0, MAX_CHARS) };
}

export interface ZipEntry {
  name: string;
  /** Uncompressed size in bytes. */
  size: number;
  symlink: boolean;
}

/** Parse zipinfo's default listing (`unzip -Z`), one line per entry:
 *  `<perms> <version> <os> <size> <attrs> <method> <date> <time> <name>`. */
export function parseZipListing(listing: string): ZipEntry[] {
  const entries: ZipEntry[] = [];
  for (const line of listing.split('\n')) {
    const mt = /^(\S{6,12})\s+\d+\.\d+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(line);
    if (!mt) continue;
    entries.push({ name: mt[3]!, size: Number(mt[2]), symlink: mt[1]!.startsWith('l') });
  }
  return entries;
}

/** Why an archive must not be unpacked, or null if it is safe to. */
export function zipRefusal(entries: ZipEntry[]): string | null {
  if (entries.length > ZIP_MAX_ENTRIES) return `zip has ${entries.length} entries (max ${ZIP_MAX_ENTRIES})`;
  const total = entries.reduce((n, e) => n + e.size, 0);
  if (total > ZIP_MAX_UNCOMPRESSED) {
    return `zip unpacks to ${Math.round(total / 1048576)} MB (max ${ZIP_MAX_UNCOMPRESSED / 1048576} MB)`;
  }
  for (const e of entries) {
    // A symlink entry could point the extractor at any file on this machine, or let a later
    // entry be written through it, outside the temp dir.
    if (e.symlink) return `zip contains a symlink (${e.name})`;
    if (isAbsolute(e.name) || e.name.split(/[\\/]/).includes('..')) {
      return `zip entry escapes the archive (${e.name})`;
    }
  }
  return null;
}

/** Unzip to a temp dir and extract text from each supported file inside, concatenated with
 *  a header per entry. The archive's directory is vetted first (size, entry count, symlinks,
 *  path traversal). Unsupported files are skipped. The temp dir is always cleaned up. */
async function extractZip(localPath: string): Promise<ExtractResult> {
  const { stdout: listing } = await exec('unzip', ['-Z', localPath], { maxBuffer: MAX_BUFFER });
  const entries = parseZipListing(listing);
  if (entries.length === 0) return { ok: false, reason: 'zip is empty or unreadable' };
  const refusal = zipRefusal(entries);
  if (refusal) return { ok: false, reason: refusal };

  const tmp = await mkdtemp(join(tmpdir(), 'ff-zip-'));
  try {
    await exec('unzip', ['-qq', '-o', localPath, '-d', tmp], { maxBuffer: MAX_BUFFER });
    const files = (await listFilesRecursive(tmp)).sort();
    const parts: string[] = [];
    let total = 0;
    for (const f of files) {
      if (total >= MAX_CHARS) break;
      const ex = await extractText(f, null, basename(f), true);
      if (ex.ok && ex.text) {
        const chunk = `===== ${relative(tmp, f)} =====\n${ex.text}`;
        parts.push(chunk);
        total += chunk.length + 2;
      }
    }
    if (parts.length === 0) return { ok: false, reason: 'zip contained no extractable text files' };
    return { ok: true, text: parts.join('\n\n').slice(0, MAX_CHARS) };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Regular files only: a symlink that got past the listing check is never followed. */
async function listFilesRecursive(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFilesRecursive(full)));
    else if (e.isFile()) out.push(full);
  }
  return out;
}

function slideNum(member: string): number {
  return Number(/slide(\d+)\.xml$/.exec(member)?.[1] ?? 0);
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}
