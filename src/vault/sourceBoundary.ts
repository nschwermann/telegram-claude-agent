// F10 — the source boundary (PRD §5A / Source Scope & Labeling Guidelines).
//
// The engine can READ the whole vault in the owner's DM, but a run answering the team group may
// only read the team's material. This module is the deny-by-default predicate that decides, per
// note, whether it is shared with the team. The group read gate (src/vault/readGate.ts, run as a
// PreToolUse hook by src/skill/boundary.ts) asks it before every Read.
//
// A note is shareable iff (names come from the profile; defaults in parentheses):
//   1. Native  — under VAULT_TEAM_DIR (`<TEAM_NAME>/`), OR frontmatter
//      `<VAULT_TEAM_KEY>: <VAULT_TEAM_VALUE>` (`team: <TEAM_NAME>`); OR
//   2. Adjacent — frontmatter `<VAULT_SHARE_FLAG>: true` (`team_share: true`).
// Everything else is read-allowed in the DM, denied in the group.
//
// The decision is per note: a shareable note is readable whole. Nothing redacts parts of it (a
// "confidential" callout, say), so material the team must not see doesn't belong in a shared note.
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
