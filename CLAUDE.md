# Foundry Bot — repo working memory

This is the **code repo** for Foundry Bot (Futures Foundry · internal tooling). It was scaffolded by the
`/kickoff` skill. Read `PROJECT_BRIEF.md` first, then `docs/SPRINTS.md` for what to build next.

The product is **Foreman Brokk** — an always-on Telegram bot for the founders-only Futures Foundry group
channel. It captures channel knowledge into the Obsidian vault and auto-posts insights/questions back,
driving the **Claude Code CLI** (`claude -p`) as its reasoning engine. Full spec: the PRD (linked below).

## The brain (single source of truth for non-code context)

Nathan keeps an Obsidian vault ("the brain") that owns all commercial and cross-project context. It
lives at:

```
<VAULT_PATH>
```

For this project specifically:
- **Canonical note:** `<VAULT_PATH>/Futures Foundry/Projects/Foundry Bot.md`
- **Work doc / full PRD:** `<VAULT_PATH>/Futures Foundry/Projects/Foundry Bot/PRD — Foundry Telegram Bot.md`
- **Source-scope rules:** `<VAULT_PATH>/Futures Foundry/Projects/Foundry Bot/Source Scope & Labeling Guidelines.md`

Read those when you need the requirements, scope boundaries, or status. The PRD is the authoritative
spec — `docs/PRD.md` here is the technical breakdown derived from it, not a replacement.

## Separation contract — what lives where

| Concern | **Brain (vault) owns** | **This repo owns** |
|---|---|---|
| Commercial | Status, blockers, cross-project priority, people | — |
| Status / decisions | High-level status, blockers, business decisions | Technical decision log → `docs/DECISIONS.md` |
| Planning | Tasks board, calendar/time-blocks, cross-project priority | Sprint backlog → `docs/SPRINTS.md` |
| Knowledge | People, relationships, canonical note, glossary, **the PRD** | Architecture, data models, API specs, runbook → `docs/` |
| Artifacts | Brand source-of-truth, research notes | Code, deploy configs, env *references* (never secret values), built assets |

## Write-back rule (this repo → brain)

When something happens here that the brain needs to know — a **material technical decision**, a
**completed sprint/phase**, or a **new blocker** — append a *terse pointer* to the canonical note's
Status section, and/or create a task in the vault's `Tasks/` folder (`#task`, `project: Foundry Bot`).
**Pointers, not duplication.** The detailed record stays here in `docs/`; the brain just needs the
headline + a link.

Keep `docs/DECISIONS.md` as the running technical decision log in this repo.

## Project-specific guardrails (load-bearing — read before building the posting path)

> [!danger] The bot reads the whole vault, but may only **share** Futures Foundry material to the channel.
> The `claude -p` engine runs with file access to Nathan's **entire** Obsidian vault — Anumatech,
> personal, health, financial. **None of that may ever reach the channel.** This is the #1 hard
> requirement (PRD §5A + `Source Scope & Labeling Guidelines.md`).

- **Allowed source for a channel post** = a note that is **native** (under `Futures Foundry/` *or*
  frontmatter `studio: Futures Foundry`) **or** **adjacent** (frontmatter `ff_share: true`). Everything
  else is read-allowed, share-denied. Resolve the allowed set at post-composition time and pass *only*
  those notes to the engine when it composes a post. **Capture (writing into the vault) reads broadly;
  sharing (posting out) is gated.**
- **Never reproduce content inside a `> [!warning] Confidential` / "do not share" callout**, even inside
  an in-scope note.
- **Log the source note(s) behind every post** in the audit trail (the `posts` table) so leaks are
  caught in review.
- **Shadow mode first:** ship capture-only (write proposed posts to the vault, don't send) for the first
  1–2 weeks. It's a config flag, not a code change. Don't flip live posting on until calibrated.
- **Auth is swappable:** the engine is `claude -p` on Nathan's **subscription** (no metered API key) —
  the hard cost constraint. Build auth behind `CLAUDE_AUTH_MODE` (`subscription` | `apikey`) so a ToS
  change is a config flip, not a rewrite. Use **Haiku for triage**, escalate to a larger model only when
  actually posting or writing a substantive summary, and cap `claude -p` calls per hour.

## Conventions

- Stack & hosting decisions: see `docs/ARCHITECTURE.md`. This repo was scaffolded **meta-layer only** —
  scaffold the actual app per those decisions.
- Secrets via `.env` (gitignored); commit a `.env.example` with placeholder keys only.
- Nathan is strongest in TypeScript + Solidity; match the house style once code exists.
- Vault writes follow vault conventions: YAML frontmatter, `[[wikilinks]]`, Obsidian callouts,
  append-or-create with stable filenames — **never overwrite human edits**.
