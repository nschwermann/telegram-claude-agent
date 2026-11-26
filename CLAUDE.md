# Foundry Bot — repo working memory

This is the **code repo** for Foundry Bot, internal tooling for the Futures Foundry founders. Read
`README.md` for the shape of the system, `docs/ARCHITECTURE.md` + `docs/DECISIONS.md` for why it is
built this way, and `docs/SPRINTS.md` for what is done and what is next.

The product is **Foreman Brokk**, an always-on Telegram bot for a founders-only group channel and the
owner's private DM. It captures channel knowledge into the owner's Obsidian vault, answers questions
and (behind shadow mode) speaks up unprompted, driving the **Claude Code CLI** (`claude -p`) as its
reasoning engine.

## The vault ("the brain"): source of truth for non-code context

The owner keeps an Obsidian vault that owns all commercial and cross-project context: status, people,
the full product spec, and the source-scope rules. Its path is `VAULT_PATH` in `.env`, and it is the
engine's working directory. The authoritative PRD and the *Source Scope & Labeling Guidelines* live
there, not in this repo; `docs/PRD.md` is the technical breakdown derived from them.

## Separation contract — what lives where

| Concern | **Brain (vault) owns** | **This repo owns** |
|---|---|---|
| Commercial | Status, blockers, cross-project priority, people | — |
| Status / decisions | High-level status, blockers, business decisions | Technical decision log → `docs/DECISIONS.md` |
| Planning | Tasks board, calendar/time-blocks, cross-project priority | Sprint backlog → `docs/SPRINTS.md` |
| Knowledge | People, relationships, canonical note, glossary, **the PRD** | Architecture, data models, API specs, runbook → `docs/` |
| Artifacts | Brand source-of-truth, research notes | Code, deploy configs, env *references* (never secret values), built assets |

## Write-back rule (this repo → brain)

_Owner's workflow: skip it if you are working without access to the vault._

When something happens here that the brain needs to know — a **material technical decision**, a
**completed sprint/phase**, or a **new blocker** — append a *terse pointer* to the canonical note's
Status section, and/or create a task in the vault's `Tasks/` folder (`#task`, `project: Foundry Bot`).
**Pointers, not duplication.** The detailed record stays here in `docs/`; the brain just needs the
headline + a link.

Keep `docs/DECISIONS.md` as the running technical decision log in this repo.

## Project-specific guardrails (load-bearing — read before building the posting path)

> [!danger] The bot reads the whole vault, but may only **share** Futures Foundry material to the channel.
> The `claude -p` engine runs with its working directory in the owner's **entire** Obsidian vault:
> other businesses, personal life, health, finances. **None of that may ever reach the channel.**
> This is the #1 hard requirement (PRD §5A + the vault's source-scope guidelines).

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
- **Auth is swappable:** the engine is `claude -p` on the owner's **subscription** (no metered API key) —
  the hard cost constraint. Build auth behind `CLAUDE_AUTH_MODE` (`subscription` | `apikey`) so a ToS
  change is a config flip, not a rewrite. Use **Haiku for triage**, escalate to a larger model only when
  actually posting or writing a substantive summary, and cap `claude -p` calls per hour.

## Conventions

- Stack & hosting decisions: see `docs/ARCHITECTURE.md`.
- Secrets via `.env` (gitignored); commit a `.env.example` with placeholder keys only.
- TypeScript, strict mode, ESM (`NodeNext`). Match the existing style: small modules, injected
  dependencies for testability, `node:test` tests next to the code.
- Vault writes follow vault conventions: YAML frontmatter, `[[wikilinks]]`, Obsidian callouts,
  append-or-create with stable filenames — **never overwrite human edits**.
