# Foundry Bot — Sprint Plan

> Sprint backlog & implementation TODOs. This repo owns sprint-level planning; the brain owns
> cross-project priority and the high-level task board. As sprints/phases complete, post a terse
> pointer back to the canonical note (see `CLAUDE.md` write-back rule).
>
> Sprints map 1:1 to the brain PRD §9 build phases. **Sprint 1 = Phase 0 + Phase 1.**

## Sprint 1 — Foundation (PRD Phase 0 + Phase 1) ← start here

**Goal:** a running, always-on listener that can long-poll the channel, hold a durable checkpoint, and
hand a scoped prompt to `claude -p` via a working Telegram MCP server. No capture/posting logic yet.

Phase 0 — setup & access (mostly Nathan; see `PROJECT_BRIEF.md` blockers):
- [ ] Bot created via @BotFather; `TELEGRAM_BOT_TOKEN` obtained; handle claimed.
- [ ] Bot added to FF group; privacy mode disabled (or admin); re-added; `TELEGRAM_CHAT_ID` captured.
- [ ] `claude -p "hello"` verified working headless on the host (subscription).
- [ ] `.env` + config schema (chat id, `CLAUDE_AUTH_MODE`, thresholds, caps, shadow + mute flags);
      commit `.env.example` placeholders.

Phase 1 — Telegram MCP server + listener skeleton:
- [ ] Scaffold the TS/Node project (grammY, better-sqlite3, `@modelcontextprotocol/sdk`, tsconfig, lint).
- [ ] **Telegram MCP server:** `get_new_messages`, `download_file`, `send_message` (+ `send_animation`).
- [ ] Thin always-on listener: persistent `getUpdates` long-poll loop with persisted checkpoint + dedup.
- [ ] Wire the `claude -p` invocation path (scoped prompt, working dir = vault, Telegram MCP attached);
      swappable auth via `CLAUDE_AUTH_MODE`.
- [ ] Keep-alive via `launchd` (or `pm2`).

## Sprint 2 — Capture in shadow mode (PRD Phase 2 + 2.5 + 2.6)

**Goal:** the bot silently captures channel knowledge to the vault and responds to @-mentions, with the
source boundary enforced — but posts nothing proactively.

- [ ] Debounce-on-lull trigger (idle timer + max-wait cap) → process burst as one chunk.
- [ ] Haiku pre-filter gates escalation before any larger-model call.
- [ ] Engine classification (decision / action / doc / insight / question).
- [ ] Vault writers: Foreman's Log note, action-item `#task` notes, decision appends to project notes.
- [ ] Foreman's Log + "For Nathan" review queue + `_Index` roll-up.
- [ ] **(2.5) On-demand @-mention:** reactive path → immediate scoped run → reply in-thread; `/digest`,
      `/mute`, `/capture` commands (allowed in shadow mode — direct request).
- [ ] **(2.6) Source-boundary enforcement (must land before any posting):** allowed-source resolver
      (path / `studio` / `ff_share`); pass engine only in-scope notes when composing; confidential-
      callout redaction; record source notes in the post audit log.
- [ ] Run in shadow mode; verify capture quality on real traffic.

## Sprint 3 — Document analysis (PRD Phase 3)

- [ ] `getFile` download (graceful on 20 MB limit; log oversize).
- [ ] Engine extracts/summarizes PDF/DOCX/PPTX → Docs notes.
- [ ] External link handling (Drive/Notion/web) where accessible.

## Sprint 4 — Autonomous posting + personality (PRD Phase 4)

- [ ] Insight/question generation + confidence scoring + guardrail checks (§5 incl. source boundary);
      escalate from Haiku to a larger model only when posting.
- [ ] Personality layer: persona prompt + `PERSONALITY_LEVEL` dial; GIF tool (Giphy/Tenor →
      `sendAnimation`); humor/GIFs share the per-day caps.
- [ ] `send_message` posting with rate/per-day caps + back-off on recent human activity.
- [ ] Audit log of every post with reasoning + source notes.
- [ ] Flip shadow-mode off once calibrated.

## Sprint 5 — Digest & ops (PRD Phase 5)

- [ ] Daily catch-up digest (post + write to Foreman's Log).
- [ ] Monitoring/alerting on listener crash or Claude Code auth/limit errors.
- [ ] Per-hour `claude -p` call cap to protect Nathan's coding usage budget.

---

## Working notes

- [ ] **First task:** Sprint 1 / Phase 1 — scaffold the TS project + tsconfig before any feature code.
      Phase 0 access items are Nathan's; unblock them in parallel (see `PROJECT_BRIEF.md`).

_Add tasks under each sprint. Check them off here; surface only milestones/blockers to the brain._
