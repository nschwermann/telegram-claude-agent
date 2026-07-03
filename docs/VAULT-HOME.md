# Brokk's vault home + FF knowledge base — game plan

**Status:** design agreed 2026-07-01; **implement after the Google integration is tested.**

> **Update 2026-07-01 — Brain restructure (Phase 1) landed** (general vault work, external to this repo).
> The vault is now "the Brain" on a Karpathy **raw→wiki→schema** model. Concretely for this project:
> Brokk's **`Futures Foundry/CLAUDE.md` charter** and **Inbox** (`Futures Foundry/Projects/Foundry Bot/Inbox/`
> + `_processed/`, with an entry schema) now **exist**. The **Librarian is split into Scribe (ingest) +
> Bookkeeper (lint)** — see the vault's `_system/Agents.md`. Structure / agent-roster / conventions live in
> the vault (`CLAUDE.md`, `_system/`); this doc remains the repo-side plan for the code (the `vault`
> read-skill, Inbox staging, wiring). The hard code anchors below are unchanged. Machine credentials/infra
> now live in a global **`ops` skill** (`~/.claude/ops/`), not the vault.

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
- Integrate each inbox entry into the right note (append decisions to `Futures Foundry/Projects/<FF>.md`,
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

## Version history (git safety net) — DONE ✓ (2026-07-01)
Built and running as **general vault maintenance, external to this project** — it is
bot-agnostic by design (this repo, the future Librarian, and any other tool all sit on top of
it). It does **not** live in this repo and contains no reference to Brokk/the bot.

- **Location:** `~/.vault-history/` (scripts + `README.md`); git-dir `~/.vault-history/repo.git`
  lives **outside iCloud**, work-tree = the whole vault. Obsidian/iCloud never see a `.git`.
- **Scope:** whole vault, **local-only** — no remote is ever configured and a `pre-push` hook
  hard-fails. Excludes `.obsidian/`, macOS/iCloud noise, and nested repos (auto-detected).
- **Cadence:** a LaunchAgent (`com.local.vault-history`) snapshots every **15 min**; fully
  decoupled from any process. `commit.sh` self-heals a stale `index.lock` from a killed run.
- **Use:** `vault-history log | changed | diff | snapshot | restore <commit> <path>`.
  Revert = `vault-history restore <commit> "<path>"`.

The Librarian doesn't need its own git plumbing — the timer already snapshots every change; it
just curates and lets the next snapshot record it. See `~/.vault-history/README.md`.

## Home operating manual
**`Futures Foundry/CLAUDE.md`** — Brokk's charter (loaded when the engine's cwd/context is
FF): home folder, F10 scope, capture conventions, tone, "pointers not duplication."
✅ **Created 2026-07-01** as Phase 1 of the Brain restructure (alongside the vault root `CLAUDE.md`
schema + `_system/`).

## Team roster (folds in #3)
Add `telegram:` / `discord:` (+ existing `ff_share`) frontmatter to FF `memory/people/*.md`
notes — single source of truth. Brokk builds the who's-who from those via the vault skill; no
separate roster note to maintain.

## Phasing (after Google testing)
1. **Git history layer** — ✅ DONE (external, general; see section above). Safety net is live.
2. `vault` **read skill** (read + resolve + search, F10-gated) + tests; add to the engine
   allowlist. `Futures Foundry/CLAUDE.md` charter → Brokk answers "what do we know about X?".
3. **Brokk Inbox staging** — capture writes structured findings/recommendations to the Inbox
   (+ Foreman's Log); no organized-note writes.
4. **The Librarian** — scheduled curator (full access + git): integrate the Inbox, tidy
   wikilinks, spot gaps/opportunities → surface to Nathan, commit each run.
5. Roster: `telegram:`/`discord:` on FF people notes; Brokk resolves names ↔ handles.

## Open items / decisions
- **Git location:** ✅ RESOLVED — external git-dir + whole-vault work-tree, local-only, timer
  snapshots (see "Version history" above). Obsidian Git plugin was rejected (iCloud corrupts an
  in-vault `.git`); rsync mirror rejected (lag, no benefit over the external git-dir).
- **Librarian cadence:** nightly, hourly-if-inbox-nonempty, or on-demand.
- **Librarian model:** Opus (best curation) vs Sonnet (cheaper).
- Inbox entry schema (fields the Librarian needs to integrate reliably).
- Wikilink resolution when a name is ambiguous — default to the FF-scoped match; deny/ask if none.
- Whether `vault-search` also covers `Tasks/` (FF tasks) and the Foreman's Log.
- Naming: ✅ **resolved** — the Librarian is split into **Scribe** (ingest: raw/Inbox → wiki) +
  **Bookkeeper** (lint: fix links, flag stale/contradictions, surface cross-domain connections). Roster +
  scopes in the vault's `_system/Agents.md`.
