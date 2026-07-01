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

## Write model: two-tier (Brokk stages → Librarian curates)
Two agents, clean separation — capture is cheap/fast/low-risk; curation is deliberate/smart/
git-backed.

**1. Brokk (always-on bot, Haiku/Sonnet):** low-risk, append-only. Writes ONLY to:
- **Inbox** — `Futures Foundry/Projects/Foundry Bot/Inbox/` — dated, structured findings &
  recommendations (one entry per item: `type` decision/action/doc/insight/gap, source
  message(s), confidence, proposed target note, suggested `[[wikilinks]]`). He does NOT touch
  organized notes.
- **Foreman's Log** — his own activity log (home).

  Brokk never edits canonical/people notes directly, so he can't corrupt the organized vault.

**2. The Librarian (scheduled curator, smarter model, FULL vault access):** runs on a timer,
processes the Inbox and keeps the vault clean:
- Integrate each inbox entry into the right note (append decisions to `memory/projects/<FF>.md`,
  create/flag `memory/people/<Name>.md` with `ff_share`, spin up `Tasks/` notes per SOP, file
  docs under the project folder).
- Fix/dedupe/update `[[wikilinks]]`, keep structure tidy.
- **Spot gaps & opportunities** and surface them to Nathan (a "For Nathan" note + a DM via
  Brokk's telegram skill).
- Mark inbox entries processed (move to `Inbox/_processed/`).
- Commit to git before + after each run (see below).

The Librarian is trusted + git-backed, so it's not F10-jailed for *reads* (it organizes the
whole vault) — but it still only *shares* FF material outward. Cadence + model are decisions
below.

## Version history (git safety net)
An extra, revertible history layer on top of iCloud — so an agent mistake is undoable.
- **Recommended:** a git repo whose **git-dir lives OUTSIDE iCloud** (e.g.
  `~/vault-history.git`) with **work-tree = the vault**
  (`git --git-dir=~/vault-history.git --work-tree="<vault>" …`). Keeps `.git` off iCloud (no
  sync/corruption risk from multiple devices touching `.git`), while snapshotting the real
  vault files. Revert = check a file/commit back into the vault.
- Commit triggers: on a timer (catches Brokk's inbox + any manual edits) **and** before/after
  every Librarian run (so each curation is an atomic, revertible checkpoint).
- Alternatives: the Obsidian Git community plugin (simple, but puts `.git` in the iCloud
  vault); or a periodic `rsync`+commit mirror. All meet the goal; the external git-dir is the
  cleanest.

## Home operating manual
Add **`Futures Foundry/CLAUDE.md`** — Brokk's charter (loaded when the engine's cwd/context is
FF): home folder, F10 scope, capture conventions, tone, "pointers not duplication." (Today only
the vault root `CLAUDE.md` + `memory/` exist; there's no FF-folder one yet.)

## Team roster (folds in #3)
Add `telegram:` / `discord:` (+ existing `ff_share`) frontmatter to FF `memory/people/*.md`
notes — single source of truth. Brokk builds the who's-who from those via the vault skill; no
separate roster note to maintain.

## Phasing (after Google testing)
1. **Git history layer** — set it up FIRST, before any agent writes to the vault (safety net).
2. `vault` **read skill** (read + resolve + search, F10-gated) + tests; add to the engine
   allowlist. `Futures Foundry/CLAUDE.md` charter → Brokk answers "what do we know about X?".
3. **Brokk Inbox staging** — capture writes structured findings/recommendations to the Inbox
   (+ Foreman's Log); no organized-note writes.
4. **The Librarian** — scheduled curator (full access + git): integrate the Inbox, tidy
   wikilinks, spot gaps/opportunities → surface to Nathan, commit each run.
5. Roster: `telegram:`/`discord:` on FF people notes; Brokk resolves names ↔ handles.

## Open items / decisions
- **Git location:** external git-dir + vault work-tree (recommended) vs Obsidian Git plugin
  (in-vault `.git`) vs rsync mirror.
- **Librarian cadence:** nightly, hourly-if-inbox-nonempty, or on-demand.
- **Librarian model:** Opus (best curation) vs Sonnet (cheaper).
- Inbox entry schema (fields the Librarian needs to integrate reliably).
- Wikilink resolution when a name is ambiguous — default to the FF-scoped match; deny/ask if none.
- Whether `vault-search` also covers `Tasks/` (FF tasks) and the Foreman's Log.
- Naming: the Librarian could be a second dwarven persona (e.g. a Scribe/Loremaster) — TBD.
