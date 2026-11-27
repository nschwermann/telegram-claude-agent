# Foundry Bot — Decision Log

> Running log of technical decisions made in this repo (ADR-lite). The owner's vault owns *business*
> decisions; this owns *technical* ones. When a decision materially affects scope, cost, or timeline,
> note it in the owner's vault too.

| Date | Decision | Rationale | Links |
|------|----------|-----------|-------|
| 2026-06-30 | Repo scaffolded (meta-layer) via `/kickoff` | Standard kickoff; stack/hosting captured in `ARCHITECTURE.md` | kickoff brief (in git history) |
| 2026-06-30 | Listener language = TypeScript + grammY | The owner's strongest; small surface; PRD's primary recommendation | `ARCHITECTURE.md` |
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
| 2026-06-30 | Sprint 2 capture built + tested but NOT wired live | Enabling writes real vault notes — awaits the owner's review of quality + locations | `docs/SPRINTS.md`, branch `sprint-2-capture` |
| 2026-11-25 | **herdr agent relay**: Claude agents in herdr panes text the owner via Brokk's DM (`brokk ask/notify`); their swipe-reply is typed back into the pane with `herdr agent prompt`; in their DM Brokk can list / peek / tap agents and show what's waiting | Wake-the-agent beats blocking (answers can take hours; Bash caps at 10 min). Inbound accepted only from the owner's DM + user id; tap only on their words; queue + retry for panes at a permission prompt; session-id check so an answer never lands on a reused pane. Separate tables, not `posts` — `session.ts` counts posts rows to detect a send | `docs/AGENT-RELAY.md`, `src/herdr/`, `src/listener/agentReplies.ts` |
| 2026-11-25 | Deployment identity (owner, team, persona, vault layout, sharing frontmatter, LaunchAgent label) comes from `.env`, not code | Anyone can run it with their own `.env`; prompts can't drift back to one team's names | ADR-005, `src/profile.ts` |

| 2026-11-25 | Security hardening after an audit: the F10 gate is enforced for group runs by a PreToolUse hook; the engine loads no host settings (`--setting-sources ""`, fixed `--tools`); mail is DM-only; `get-new-messages` and capture are chat-scoped; DM runs that read outside content can't post to the group unconfirmed; `tap` requires the owner's verbatim words; zips/Drive names can't escape their temp dir | The boundary was prompt-only, and outside content (emails, docs, agent screens) reaches turns that can act. Code-level gates hold even when the model is talked into something | README § Security model, `src/vault/readGate.ts`, `src/engine/runState.ts`, `src/herdr/ownerWords.ts` |
| 2026-11-26 | Bash is gated in every engine run (DM included): the PreToolUse hook allows only one call of the run's allowlisted `bin/foundry-*` launchers with plain arguments, checked by a strict tokenizer. Capture triage runs with `--tools ""`. Run state is removed only when the engine child exits, and a missing run state counts as tainted | Claude Code auto-allows read-only shell (`cat`, `grep -r`) inside the cwd, which is the whole vault, so the group read gate was bypassable; the DM needs no shell beyond the launchers either, and a tainted DM run shouldn't get one. Triage reads untrusted text and had the send CLI | README § Security model, `src/engine/bashGate.ts`, `src/engine/runState.ts` |
| 2026-11-26 | Taint is stored per chat session and seeds the next run; a tainted DM run's group post becomes a held draft that code posts on the owner's explicit "yes"; group reads and forwards from the DM, `agents list` and `waiting` taint; taps are bound to the triggering message (whole words, no stripped negation, one-word only as the whole message), single-use, and refused in a turn that read outside content | Taint lasted one run while the session it read into was resumed, so the next turn could post injected text unconfirmed; an engine-composed confirmation could show one text and post another; the tap check was an unanchored substring of 30 minutes of history | README § Security model, `src/engine/runState.ts`, `src/listener/groupDrafts.ts`, `src/herdr/ownerWords.ts` |

_Append rows as decisions are made. For larger decisions, write a full ADR in `ARCHITECTURE.md` and
link it here._
