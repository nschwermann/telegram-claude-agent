# The bot's vault home and the team knowledge base

**Status:** design agreed 2026-07-01. Inbox staging is built (`src/capture/writeCapture.ts`), and
so is the F10 read gate: a group run's Read / Grep / Glob reach only notes shared with the team
(`src/vault/readGate.ts`). The `vault` skill below (wikilink resolution, scoped search) is not
built yet.

The bot runs inside the owner's Obsidian vault (`VAULT_PATH`). That vault usually holds much
more than the team's material: other businesses, personal notes, health, finances. This doc is
how the bot gets a scoped "home" in it, reads and builds the team's knowledge base, and never
leaks the rest. Folder and frontmatter names below are the configurable ones from
`src/profile.ts`; defaults are in parentheses.

## Scope: logical, not physical

- The team's world is the **F10 scope**, not a separate vault. A note is in scope iff it is
  under `VAULT_TEAM_DIR` (`<TEAM_NAME>/`), or its frontmatter has
  `VAULT_TEAM_KEY: VAULT_TEAM_VALUE` (`team: <TEAM_NAME>`), or `VAULT_SHARE_FLAG: true`
  (`team_share: true`). The predicate is coded and tested in `src/vault/sourceBoundary.ts`.
- The team folder is the bot's **write home**. In-scope notes elsewhere (a person note tagged
  for the team, say) are readable via wikilink. Everything else is **hard-denied** for sharing.
- Enforcement belongs in code, not in the prompt. Today that is a PreToolUse hook on the
  engine's own Read / Grep / Glob in group runs, plus a Bash gate in every run (see
  ARCHITECTURE § Data boundary). A note is shared whole: nothing redacts part of it.

## The `vault` skill (planned, read-only first)

A `foundry-vault` CLI, F10-gated on every call (`resolveShare`):

- `vault-read --note "<vault-relative path>"` → `{ok, path, frontmatter, text}` or
  `{ok:false, reason:'denied'|'not_found'}`.
- `vault-resolve --link "Alex Carter"` → resolve an Obsidian `[[wikilink]]` to a file, then gate
  it, so a team contact resolves and an unrelated personal contact is denied.
- `vault-search --q "northwind" [--limit]` → search **within the in-scope set only**; returns
  note paths + snippets.

The CLI has filesystem access, so **the CLI is the trusted gate**: it checks F10 before returning
content. What it would add over today's read gate is resolution and search scoped to the shared
set across the whole vault, where today a group run's searches stay inside the team folder.

## Write model: two tiers (the bot stages, a curator integrates)

Capture is cheap, fast and low-risk; curation is deliberate and smarter. Keep them apart.

**1. The bot (always on, Haiku triage / Sonnet replies)** writes append-only, to two places:
- **Inbox** (`VAULT_INBOX_DIR`, default `<team>/Foundry Bot/Inbox/`): one dated note per
  finding, with `type` (decision / action / doc / insight / gap / followup), provenance
  (`source_msgs`), `status: unprocessed`, the team frontmatter, and wikilinks to any documents
  from the same burst.
- **Daily log** (`VAULT_LOG_DIR`, default `<team>/Foundry Bot/Foreman's Log/`): its own
  activity timeline and an owner-facing review queue.

It never edits organized notes, so it can't corrupt the curated vault.

**2. A curator agent (scheduled, smarter model, full vault access)** processes the Inbox:
- integrates each entry into the right note (decisions into project notes, people notes,
  task notes, docs under the project folder);
- registers follow-ups in `VAULT_FOLLOWUPS_NOTE` (default `Follow-ups.md`);
- fixes and dedupes wikilinks, spots gaps and surfaces them to the owner;
- marks entries processed (e.g. moves them to `Inbox/_processed/`).

The curator isn't part of this repo; any scheduled Claude Code agent with the vault as its
working directory can play the role. It reads everything, but still only *shares* team
material outward.

## Version history: put the vault in git (recommended)

Two-tier writes plus agents editing notes make an undo button essential. A pattern that works
with an iCloud-synced vault: a git dir **outside** the vault (`git --git-dir=<elsewhere>
--work-tree=<vault>`), a local-only repo with no remote, and a timer that snapshots every few
minutes. A `.git` inside an iCloud folder gets corrupted by sync, so keep it out. The bot needs
no git plumbing of its own; the snapshots record its writes.

## A charter note for the bot

Keep a `CLAUDE.md` in the team folder: the bot's operating manual when the engine's context is
the team (home folder, F10 scope, capture conventions, tone, "pointers, not duplication").

## Team roster (planned)

Add `telegram:` (and any other handle) frontmatter to in-scope people notes, so the bot can map
names to Telegram handles from one source of truth via the vault skill.

## Phasing

1. Version history for the vault (outside this repo).
2. F10 read gate for group runs (**done**: `src/vault/readGate.ts`). Next, the `vault` skill
   (resolve + scoped search) + tests; add it to the allowlist.
3. Inbox staging (**done**: capture writes Inbox entries + the daily log, never organized notes).
4. The curator agent: integrate the Inbox, tidy wikilinks, surface gaps.
5. Roster: handles on people notes; resolve names ↔ handles.

## Open questions

- Curator cadence: nightly, hourly when the Inbox is non-empty, or on demand.
- Curator model: Opus (best curation) or Sonnet (cheaper).
- Ambiguous wikilinks: prefer the in-scope match; deny or ask if there is none.
- Whether `vault-search` should also cover task notes and the daily log.
