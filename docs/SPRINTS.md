# Foundry Bot — Sprint Plan

> Sprint backlog & implementation TODOs. This repo owns sprint-level planning; the brain owns
> cross-project priority and the high-level task board. As sprints/phases complete, post a terse
> pointer back to the canonical note (see `CLAUDE.md` write-back rule).
>
> Sprints map 1:1 to the brain PRD §9 build phases. **Sprint 1 = Phase 0 + Phase 1.**

## Sprint 1 — Foundation (PRD Phase 0 + Phase 1) ✅ DONE (2026-06-30)

**Goal:** a running, always-on listener that can long-poll the channel, hold a durable checkpoint, and
hand a scoped prompt to `claude -p`. No capture/posting logic. **Shipped** (+ a bonus reactive chat
path, see below).

Phase 0 — setup & access:
- [x] Bot created via @BotFather (`@ForemanBrokkBot`); token obtained; avatar (`assets/avatar.png`) + About/Description (`assets/bot-copy.md`) set.
- [x] Bot added to FF group; `TELEGRAM_CHAT_ID` captured (`<GROUP_CHAT_ID>`, group "Futures Foundry LLC"); group-adds disabled in BotFather. Privacy mode: still ON — disable/admin for full passive capture in Sprint 2.
- [x] `claude -p` verified working headless on subscription (via muted engine dry run).
- [x] `.env` + zod config schema; `.env.example` committed.

Phase 1 — listener skeleton + engine wiring:
- [x] TS/Node project scaffolded (grammY, better-sqlite3, zod, pino, tsconfig, eslint).
- [x] **Telegram capability = a Claude Code *skill*** (`foundry-tg` CLI + `plugin/`), NOT an MCP server (ADR-004): `get-new-messages`, `download-file`, `send-message`, `send-animation`.
- [x] Thin always-on listener: `getUpdates` long-poll with durable SQLite checkpoint + dedup.
- [x] `claude -p` wrapper (Haiku triage, swappable auth, per-hour cap, tight allowlist, cost guardrail).
- [x] Keep-alive via `launchd` (`ops/install-launchd.sh`).
- [x] **Bonus (early slice of 2.5):** reactive chat path — Brokk replies to greetings / @-mentions / replies, scoped to the FF group. Live-tested.

## Sprint 2 — Capture in shadow mode (PRD Phase 2 + 2.5 + 2.6) ← IN PROGRESS

**Goal:** the bot silently captures channel knowledge to the vault and responds to @-mentions, with the
source boundary enforced — but posts nothing proactively.

Built + unit-tested on branch `sprint-2-capture` (NOT wired into the live listener yet — enabling it
writes real notes into the vault, so it awaits Nathan's review):
- [x] **(2.6) Source-boundary resolver** (`src/vault/sourceBoundary.ts`): native (path / `studio`) + adjacent (`ff_share`), deny-by-default, confidential-callout redaction. 13 tests. **Must gate any posting.**
- [x] Vault writers (`src/vault/writer.ts`): Foreman's Log daily note + sections, action-item `#task` notes, append-or-create / never-overwrite. 8 tests.
- [x] Debounce-on-lull trigger (`src/listener/debounce.ts`): idle + max-wait + msg-cap. 8 tests.
- [x] Engine classification (`src/capture/classify.ts`): engine returns JSON only; defensive parse. Vault-write orchestration (`src/capture/writeCapture.ts`) + shadow-mode pipeline (`src/capture/pipeline.ts`). 7 tests.

Still to do before capture goes live:
- [ ] **Wire** the debouncer + capture pipeline into the listener loop (feed group messages → debounce → classify → write), gated by `SHADOW_MODE`.
- [ ] Disable Telegram privacy mode (or make admin) so the bot sees all messages for passive capture.
- [ ] Nathan reviews capture quality + vault-write locations on real traffic before flipping on.
- [ ] `_Index` roll-up of the review queue; decision appends routed to the right canonical note.
- [ ] Slash commands `/digest`, `/mute`, `/capture`.
- [ ] Wire the source-boundary resolver into the (future) posting path + record source notes in the `posts` audit log.

## Sprint 3 — Document analysis + connected services (PRD Phase 3)

> Expanded scope: Brokk is also Nathan's personal FF assistant with Calendar/Drive/Gmail
> access + proactive DM. See `docs/ASSISTANT.md` for the vision, trust model, and auth
> decision (one Google OAuth covers Calendar+Gmail+Drive).

- [ ] `getFile` download (graceful on 20 MB limit; log oversize) → summarize → Docs note.
- [ ] Engine extracts/summarizes PDF/DOCX/PPTX → Docs notes.
- [ ] Google Drive read (links + shared docs) via a `gdrive` skill.
- [ ] Google Calendar read (answer invite/availability questions; flag to DM).
- [ ] Proactive DM nudges to Nathan for things needing his eyes.

## Sprint 3.5 — Vault home & FF knowledge base (after Google testing)

> Design agreed 2026-07-01 — see `docs/VAULT-HOME.md`. Give Brokk a scoped "home" in the
> vault and let it read/build the FF knowledge base, enforced by the F10 boundary.

- [ ] `vault` skill (read/resolve/search), F10-gated via `sourceBoundary.ts` — read-only first.
- [ ] `Futures Foundry/CLAUDE.md` charter; answer "what do we know about X?" from the base.
- [ ] Capture accretion writing into the FF-scoped set (shadow first).
- [ ] Team roster via `telegram:`/`discord:` frontmatter on FF `memory/people/*.md`.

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
- [ ] **DM chat env var name is inconsistent** (deferred 2026-07-16, not urgent). `.env` defines
      `TELEGRAM_DM_CHAT_ID`, but `loadSkillConfig()` (`src/config.ts`) reads `TELEGRAM_DM_CHAT`.
      Harmless in the live path — `runClaude`'s `buildEnv()` injects `TELEGRAM_DM_CHAT` into the
      child, so the engine's `send-message --to dm` works. It only bites when the skill CLI is run
      standalone against `.env` (`--to dm` → "no DM chat configured"). Pick one name and reconcile
      `.env`, `.env.example`, `loadSkillConfig`, and `buildEnv` together.

_Add tasks under each sprint. Check them off here; surface only milestones/blockers to the brain._
