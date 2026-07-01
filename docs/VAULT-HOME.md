# Brokk's vault home + FF knowledge base — game plan

**Status:** design agreed 2026-07-01; **implement after the Google integration is tested.**

## The brain (as-is)
Nathan's Obsidian vault is two layers:
- **`memory/` = knowledge layer** (cross-studio): `people/`, `projects/` (canonical `[[Name]]`
  notes), `context/`, `glossary.md`. Mixes studios — FF people/projects sit beside personal,
  Anumatech, health, finances.
- **`Futures Foundry/` = FF *work* folder** (docs, research, deliverables). FF's *knowledge*
  (canonical + people notes) lives in `memory/`, outside this folder.
- **F10 predicate (already defined + coded in `src/vault/sourceBoundary.ts`):** a note is
  FF-scoped iff under `Futures Foundry/`, `studio: Futures Foundry`, or `ff_share: true`.

## Decisions (2026-07-01)
- **Boundary = logical F10 scope**, not a physical move. Keep the unified brain; Brokk's world
  = the FF-scoped set. `Futures Foundry/` is its **write-home**; FF-scoped `memory/` notes are
  readable via wikilink; everything else (Personal, Anumatech, health, finances, non-FF people) is
  **hard-denied**.
- **Enforcement = a `vault` skill** (same pattern as telegram/google) that reuses the F10
  resolver — code-enforced, not prompt-hoped. The engine gets no raw Read tool.

## The `vault` skill (read-only first)
A `foundry-vault` CLI, F10-gated on every call (reuse `prepareForSharing`/`resolveShare` +
confidential redaction):
- `vault-read --note "<vault-relative path>"` → `{ok, path, frontmatter, text}` or `{ok:false, reason:'denied'|'not_found'}`.
- `vault-resolve --link "Alex Carter"` → resolve an Obsidian `[[wikilink]]` to a file, then F10-gate it (so `[[Alex Carter]]`→ allowed FF contact; `[[Casey Quinn]]`→ denied).
- `vault-search --q "northwind" [--limit]` → search **within the in-scope set only**; returns note paths + snippets.
- All read-only. Confidential callouts are redacted even in in-scope notes.

Enforcement note: the CLI has filesystem access, so **the CLI is the trusted gate** (like
send-message pinning chat) — it checks F10 before returning content. The engine can only call
the CLI, never read files directly.

## Knowledge accretion (how the FF base grows from chat)
Writers already exist (`src/vault/writer.ts`, append-or-create / never-overwrite). Routing:
- **Foreman's Log** → `Futures Foundry/Projects/Foundry Bot/Foreman's Log/YYYY-MM-DD.md` (home).
- **Decisions / key facts** → appended to the relevant `memory/projects/<FF>.md` canonical note (FF-scoped write; append-only).
- **Docs / summaries** → `Futures Foundry/Projects/<Project>/Docs/`.
- **Action items** → `Tasks/` per the existing SOP (`#task`, `project:` = FF project).
- **New FF people** learned in chat → `memory/people/<Name>.md` with `ff_share: true` + `ff_relation:` (or flagged for Nathan if borderline — default deny).
Write scope = the same F10 set (Brokk may only create/append FF-scoped notes).

## Home operating manual
Add **`Futures Foundry/CLAUDE.md`** — Brokk's charter (loaded when the engine's cwd/context is
FF): home folder, F10 scope, capture conventions, tone, "pointers not duplication." (Today only
the vault root `CLAUDE.md` + `memory/` exist; there's no FF-folder one yet.)

## Team roster (folds in #3)
Add `telegram:` / `discord:` (+ existing `ff_share`) frontmatter to FF `memory/people/*.md`
notes — single source of truth. Brokk builds the who's-who from those via the vault skill; no
separate roster note to maintain.

## Phasing (after Google testing)
1. Build the `vault` skill (read + resolve + search, F10-gated) + tests; add to the engine
   allowlist for reactive/DM runs.
2. Add `Futures Foundry/CLAUDE.md` charter; load FF context so Brokk answers "what do we know
   about X?" from the knowledge base.
3. Turn on capture accretion (Sprint 2 pipeline) writing into the FF-scoped set, shadow first.
4. Roster: add handles to FF people notes; Brokk resolves names ↔ handles.

## Open items
- Wikilink resolution rules when a name is ambiguous (multiple matches) — default to the
  FF-scoped match; deny/ask if none in scope.
- Write-boundary UX: confirm Brokk appending to `memory/projects/<FF>.md` (outside the FF
  folder but FF-scoped) is acceptable, or keep all writes physically under `Futures Foundry/`.
- Whether `vault-search` should also cover `Tasks/` (FF tasks) and the Foreman's Log.
