// F10 — the source boundary (PRD §5A / Source Scope & Labeling Guidelines).
//
// The engine can READ the whole vault, but may only SHARE the team's material to the
// channel. This module is the deny-by-default resolver that decides, per note, whether it
// is an allowed source for a channel post, and strips confidential callouts.
//
// A note is shareable iff (names come from the profile; defaults in parentheses):
//   1. Native  — under VAULT_TEAM_DIR (`<TEAM_NAME>/`), OR frontmatter
//      `<VAULT_TEAM_KEY>: <VAULT_TEAM_VALUE>` (`team: <TEAM_NAME>`); OR
//   2. Adjacent — frontmatter `<VAULT_SHARE_FLAG>: true` (`team_share: true`).
// Everything else is read-allowed, share-denied.
//
// Confidential carve-out (applies even to in-scope notes): never reproduce content inside a
// `> [!warning] Confidential` / "do not share" callout.
import { relative } from 'node:path';
import { getProfile, type VaultLayout } from '../profile.js';

/** Flat frontmatter scalars (strings and booleans). */
export type NoteMeta = Record<string, unknown>;

export type ShareReason =
  | 'native:path'
  | 'native:frontmatter'
  | 'adjacent:share_flag'
  | 'denied:out-of-scope';

export interface ShareDecision {
  shareable: boolean;
  reason: ShareReason;
}

/** The part of the vault layout the share decision depends on. */
export type ShareScope = Pick<VaultLayout, 'teamDir' | 'teamKey' | 'teamValue' | 'shareFlag'>;

/** Minimal YAML frontmatter reader for the scalar keys the resolver needs (the team key and
 *  the share flag). Not a full YAML parser — intentionally narrow and dependency-free. */
export function parseFrontmatter(content: string): NoteMeta {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return {};
  const meta: NoteMeta = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!;
    let raw = kv[2]!.trim();
    // strip surrounding quotes
    if (
      (raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'"))
    ) {
      raw = raw.slice(1, -1);
    }
    if (raw === 'true' || raw === 'false') {
      meta[key] = raw === 'true';
    } else {
      meta[key] = raw;
    }
  }
  return meta;
}

/** Is a note an allowed source for a channel post? Path is relative-to-vault or absolute
 *  (with vaultRoot). Deny-by-default. */
export function resolveShare(
  vaultRoot: string,
  notePath: string,
  meta: NoteMeta,
  scope: ShareScope = getProfile().vault,
): ShareDecision {
  const rel = notePath.startsWith('/') ? relative(vaultRoot, notePath) : notePath;
  const normalized = rel.replace(/\\/g, '/');
  const teamDir = scope.teamDir.replace(/\/+$/, '');

  if (normalized === teamDir || normalized.startsWith(`${teamDir}/`)) {
    return { shareable: true, reason: 'native:path' };
  }
  if (meta[scope.teamKey] === scope.teamValue) {
    return { shareable: true, reason: 'native:frontmatter' };
  }
  if (meta[scope.shareFlag] === true) {
    return { shareable: true, reason: 'adjacent:share_flag' };
  }
  return { shareable: false, reason: 'denied:out-of-scope' };
}

// Matches a callout whose type/title marks it confidential or do-not-share.
const CONFIDENTIAL_HEADER = /^>\s*\[!(warning|confidential|danger|caution)\][^\n]*$/i;
const DO_NOT_SHARE_HINT = /(confidential|do not share|do-not-share|private)/i;

/** True if the note contains a confidential / do-not-share callout block. */
export function hasConfidentialCallout(content: string): boolean {
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    if (CONFIDENTIAL_HEADER.test(line) && DO_NOT_SHARE_HINT.test(line)) return true;
  }
  return false;
}

/** Remove confidential callout blocks (the header line + following contiguous `>` lines),
 *  so their content is never reproduced downstream. */
export function redactConfidential(content: string): string {
  const lines = content.split(/\r?\n/);
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (skipping) {
      // callout continues while the line is a blockquote (`>`), else the block ended.
      if (/^>/.test(line)) continue;
      skipping = false;
    }
    if (CONFIDENTIAL_HEADER.test(line) && DO_NOT_SHARE_HINT.test(line)) {
      out.push('> [redacted: confidential]');
      skipping = true;
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

export interface PreparedSource {
  shareable: boolean;
  reason: ShareReason;
  /** Content with confidential callouts redacted (only meaningful when shareable). */
  redacted: string;
  hadConfidential: boolean;
}

/** One-call gate for the posting path: resolve share eligibility AND redact confidential
 *  callouts. Pass only `shareable` notes' `redacted` content to the engine when composing
 *  a post. */
export function prepareForSharing(
  vaultRoot: string,
  notePath: string,
  content: string,
  scope: ShareScope = getProfile().vault,
): PreparedSource {
  const meta = parseFrontmatter(content);
  const decision = resolveShare(vaultRoot, notePath, meta, scope);
  const hadConfidential = hasConfidentialCallout(content);
  return {
    shareable: decision.shareable,
    reason: decision.reason,
    redacted: hadConfidential ? redactConfidential(content) : content,
    hadConfidential,
  };
}
