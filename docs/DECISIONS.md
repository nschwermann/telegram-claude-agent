# Foundry Bot — Decision Log

> Running log of technical decisions made in this repo (ADR-lite). The brain owns *business*
> decisions; this owns *technical* ones. When a decision materially affects scope, cost, or timeline,
> post a terse pointer back to the canonical note per the write-back rule in `CLAUDE.md`.

| Date | Decision | Rationale | Links |
|------|----------|-----------|-------|
| 2026-06-30 | Repo scaffolded (meta-layer) via `/kickoff` | Standard kickoff; stack/hosting captured in `ARCHITECTURE.md` | `PROJECT_BRIEF.md` |
| 2026-06-30 | Listener language = TypeScript + grammY | Nathan's strongest; small surface; PRD's primary recommendation | `ARCHITECTURE.md` |
| 2026-06-30 | Engine = `claude -p` on subscription, swappable auth | Cost is the hard constraint; no metered API key | ADR-001 |
| 2026-06-30 | Local-only hosting, always-on long-poll listener (no webhook) | Real-time @-mention without a public endpoint or cloud | ADR-002 |
| 2026-06-30 | Debounce-on-lull proactive trigger | Better context + far fewer inference calls vs per-message | ADR-003 |
| 2026-06-30 | Sprints map 1:1 to PRD §9 phases; Sprint 1 = Phase 0 + Phase 1 | Follow the PRD's vetted phasing; infra-first | `SPRINTS.md` |
| 2026-06-30 | Telegram capability = a Claude Code **skill**, not an MCP server | Only consumer is the `claude -p` engine; skill is simpler, shares code, tighter perms | ADR-004 |
| 2026-06-30 | Listener owns the offset in SQLite (manual `getUpdates` loop, not grammY's poller) | Durable exactly-once checkpoint; grammY's poller keeps the offset in memory | `src/listener/loop.ts` |
| 2026-06-30 | Engine perms = `--permission-mode default` + tight `--allowedTools` (not bypass) | In `-p` unallowed tools are denied → surface = telegram skill only | ADR-004 |
| 2026-06-30 | Reactive replies scoped to `TELEGRAM_CHAT_ID` in the loop | A stranger who adds the bot elsewhere can't spawn `claude -p` on the host | `src/listener/loop.ts` |
| 2026-06-30 | Capture: engine is a pure JSON classifier; vault writes are deterministic via a tested writer | Keeps never-overwrite guarantees in our code, not the model; no broad file tools for the engine | `src/capture/`, `src/vault/writer.ts` |
| 2026-06-30 | F10 source-boundary resolver = deny-by-default + confidential-callout redaction | The #1 hard requirement; pure/tested, must gate any posting | `src/vault/sourceBoundary.ts` |
| 2026-06-30 | Sprint 2 capture built + tested but NOT wired live | Enabling writes real vault notes — awaits Nathan's review of quality + locations | `docs/SPRINTS.md`, branch `sprint-2-capture` |

_Append rows as decisions are made. For larger decisions, write a full ADR in `ARCHITECTURE.md` and
link it here._
