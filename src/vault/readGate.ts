// The F10 boundary, enforced for engine runs that answer the team group. The engine reads the
// vault with Claude Code's own Read / Grep / Glob tools, so the gate is a PreToolUse hook
// (src/skill/boundary.ts) that asks this module before each call:
//   - Read: the file must be inside the vault and shareable (resolveShare: the team folder,
//     the team frontmatter key, or the share flag).
//   - Grep / Glob: the search must stay inside the team folder, since its results quote or
//     name notes that may not be shareable.
// Runs in the owner's DM are not gated: everything in the vault is theirs. (Bash is gated in
// every run, DM included, by src/engine/bashGate.ts.)
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import type { ShareScope } from './sourceBoundary.js';
import { parseFrontmatter, resolveShare } from './sourceBoundary.js';

export interface GateDecision {
  allow: boolean;
  reason: string;
}

type ToolInput = Record<string, unknown>;

/** The path with symlinks resolved, so a link inside the team folder can't point a read
 *  elsewhere. A path that doesn't exist is checked as written: there is nothing to read or
 *  search there. */
function real(p: string): string {
  return existsSync(p) ? realpathSync(p) : p;
}

function within(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Could this glob reach above its base folder? A `..` segment can be spelled without a
 *  literal `..`: braces join pieces (`{.,..}`, `.{.,x}`), and a backslash escapes. Two dots
 *  that are adjacent after brace expansion are either adjacent in the pattern, or the second
 *  one starts a brace piece (right after `{`, `,` or `}`), so refusing both shapes covers it.
 *  `*.{md,txt}` still passes. Also refused: absolute, `~`, and backslashes. */
export function mayLeaveFolder(pattern: string): boolean {
  return (
    isAbsolute(pattern) ||
    pattern.startsWith('~') ||
    pattern.includes('..') ||
    pattern.includes('\\') ||
    /[{,}]\./.test(pattern)
  );
}

/** The first few KB of a note: enough for its frontmatter. */
function head(p: string): string {
  try {
    return readFileSync(p, 'utf8').slice(0, 8192);
  } catch {
    return '';
  }
}

export function decideGroupRead(
  toolName: string,
  input: ToolInput,
  vaultRoot: string,
  scope: ShareScope,
  readHead: (p: string) => string = head,
): GateDecision {
  const root = real(resolve(vaultRoot));
  const teamDir = real(resolve(root, scope.teamDir));
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : undefined);

  if (toolName === 'Read') {
    const fp = str('file_path');
    if (!fp) return { allow: false, reason: 'Read needs a file_path' };
    const target = real(resolve(root, fp));
    if (!within(root, target)) return { allow: false, reason: 'outside the vault' };
    const rel = relative(root, target);
    const decision = resolveShare(root, rel, target.endsWith('.md') ? parseFrontmatter(readHead(target)) : {}, scope);
    return decision.shareable
      ? { allow: true, reason: decision.reason }
      : { allow: false, reason: `"${rel}" is not shared with the team (${decision.reason})` };
  }

  if (toolName === 'Grep' || toolName === 'Glob') {
    const base = real(resolve(root, str('path') ?? '.'));
    if (!within(teamDir, base)) {
      return { allow: false, reason: `searches in the group stay inside "${scope.teamDir}/"; pass path: "${teamDir}"` };
    }
    if (toolName === 'Glob' && mayLeaveFolder(str('pattern') ?? '')) {
      return { allow: false, reason: 'Glob patterns must be relative and stay inside the team folder' };
    }
    if (mayLeaveFolder(str('glob') ?? '')) {
      return { allow: false, reason: 'Grep globs must stay inside the team folder' };
    }
    return { allow: true, reason: 'inside the team folder' };
  }

  return { allow: true, reason: 'not a vault read' };
}
