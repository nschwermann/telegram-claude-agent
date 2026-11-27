# Foundry Bot — Sprint Plan

> Sprint backlog & implementation TODOs. This repo owns sprint-level planning; the owner's vault owns
> cross-project priority and the high-level task board. As sprints/phases complete, note the
> milestone in the owner's vault too.
>
> Sprints map 1:1 to the source PRD §9 build phases. **Sprint 1 = Phase 0 + Phase 1.**

## Sprint 1 — Foundation (PRD Phase 0 + Phase 1) ✅ DONE (2026-06-30)

**Goal:** a running, always-on listener that can long-poll the channel, hold a durable checkpoint, and
hand a scoped prompt to `claude -p`. No capture/posting logic. **Shipped** (+ a bonus reactive chat
path, see below).

Phase 0 — setup & access:
- [x] Bot created via @BotFather; token obtained; avatar (`assets/avatar.png`) + About/Description (`assets/bot-copy.md`) set.
- [x] Bot added to team group; `TELEGRAM_CHAT_ID` captured (`<GROUP_CHAT_ID>`); group-adds disabled in BotFather. Privacy mode: still ON — disable/admin for full passive capture in Sprint 2.
- [x] `claude -p` verified working headless on subscription (via muted engine dry run).
- [x] `.env` + zod config schema; `.env.example` committed.

Phase 1 — listener skeleton + engine wiring:
- [x] TS/Node project scaffolded (grammY, better-sqlite3, zod, pino, tsconfig, eslint).
- [x] **Telegram capability = a Claude Code *skill*** (`foundry-tg` CLI + `plugin/`), NOT an MCP server (ADR-004): `get-new-messages`, `download-file`, `send-message`, `send-animation`.
- [x] Thin always-on listener: `getUpdates` long-poll with durable SQLite checkpoint + dedup.
- [x] `claude -p` wrapper (Haiku triage, swappable auth, per-hour cap, tight allowlist, cost guardrail).
- [x] Keep-alive via `launchd` (`ops/install-launchd.sh`).
- [x] **Bonus (early slice of 2.5):** reactive chat path — Brokk replies to greetings / @-mentions / replies, scoped to the team group. Live-tested.

## Sprint 2 — Capture in shadow mode (PRD Phase 2 + 2.5 + 2.6) ✅ capture live behind `CAPTURE_ENABLED`

**Goal:** the bot silently captures channel knowledge to the vault and responds to @-mentions, with the
source boundary enforced — but posts nothing proactively.

Built + unit-tested on branch `sprint-2-capture`, then wired into the listener behind
`CAPTURE_ENABLED` (off by default):
- [x] **(2.6) Source-boundary resolver** (`src/vault/sourceBoundary.ts`): native (team folder / team frontmatter) + adjacent (`<VAULT_SHARE_FLAG>`), deny-by-default. Since 2026-11-25 it gates every read in a group run (`src/vault/readGate.ts`). The callout redaction built alongside it was never wired and was removed.
- [x] Vault writers (`src/vault/writer.ts`): Foreman's Log daily note + sections, Inbox entries, append-or-create / never-overwrite.
- [x] Debounce-on-lull trigger (`src/listener/debounce.ts`): idle + max-wait + msg-cap. 8 tests.
- [x] Engine classification (`src/capture/classify.ts`): engine returns JSON only; defensive parse. Vault-write orchestration (`src/capture/writeCapture.ts`) + shadow-mode pipeline (`src/capture/pipeline.ts`). 7 tests.

Follow-ups:
- [x] **Wire** the debouncer + capture pipeline into the listener loop (feed group messages → debounce → classify → write), behind `CAPTURE_ENABLED`.
- [ ] Disable Telegram privacy mode (or make admin) so the bot sees all messages for passive capture.
- [ ] The owner reviews capture quality + vault-write locations on real traffic before flipping on.
- [ ] `_Index` roll-up of the review queue; decision appends routed to the right canonical note.
- [ ] Slash commands `/digest`, `/mute`, `/capture`.
- [x] Gate what group runs can read with the source-boundary resolver (`src/vault/readGate.ts`).
- [ ] Record the source notes behind each post in the `posts` audit log (`posts.source_notes` exists, unwritten).

## Sprint 3 — Document analysis + connected services (PRD Phase 3)

> Expanded scope: Brokk is also the owner's personal team assistant with Calendar/Drive/Gmail
> access + proactive DM. See `docs/ASSISTANT.md` for the vision, trust model, and auth
> decision (one Google OAuth covers Calendar+Gmail+Drive).

- [x] `getFile` download (graceful on 20 MB limit) → extract → one Inbox `doc` entry per file
      (`src/documents/ingest.ts`). Extraction is mechanical, ahead of the engine.
- [x] PDF / DOCX / PPTX / ZIP / text extraction (`src/documents/extract.ts`).
- [x] Google Drive read (links + shared docs): `drive-resolve` / `drive-read` in the `google` skill.
- [x] Google Calendar + Gmail read (`cal-agenda`, `cal-find`, `mail-search`). Mail is DM-only; group runs see event details only from `GROUP_CALENDAR_IDS`.
- [ ] Proactive DM nudges to the owner for things needing their eyes. (Partial: the persona tells the
      engine to DM them highlights of ingested docs; there is no separate nudge pass.)

## Sprint 3.5 — Vault home & team knowledge base (after Google testing)

> Design agreed 2026-07-01 — see `docs/VAULT-HOME.md`. Give Brokk a scoped "home" in the
> vault and let it read/build the team knowledge base, enforced by the F10 boundary.

- [ ] `vault` skill (read/resolve/search), F10-gated via `sourceBoundary.ts` — read-only first.
- [ ] `<VAULT_TEAM_DIR>/CLAUDE.md` charter; answer "what do we know about X?" from the base.
- [x] Capture stages findings as Inbox entries for the vault's curator agents, never into organized
      notes (`src/capture/writeCapture.ts`).
- [ ] Team roster via `telegram:`/`discord:` frontmatter on in-scope people notes.

## Sprint 4 — Autonomous posting + personality (PRD Phase 4)

- [x] Speaking up unprompted: triage returns a `respond` verdict, the heavy model composes or
      vetoes with `SKIP`; shadow mode, `MUTE` and a per-day cap gate it (`src/capture/respond.ts`).
- [ ] Insight/question generation + confidence scoring + guardrail checks (§5 incl. source boundary);
      escalate from Haiku to a larger model only when posting.
- [ ] Personality layer: persona prompt + a personality dial; GIF search (Giphy/Tenor →
      `sendAnimation`); humor/GIFs share the per-day caps.
- [ ] `send_message` posting with rate/per-day caps + back-off on recent human activity.
- [ ] Audit log of every post with reasoning + source notes.
- [ ] Flip shadow-mode off once calibrated.

## Off-plan — herdr agent relay ✅ (2026-11-25)

Claude Code agents in herdr panes text the owner through Brokk's DM (`brokk ask` / `brokk notify`),
and the owner's swipe-reply is typed back into that pane. From the DM, Brokk can list, peek at and tap
agents. Design + rules: `docs/AGENT-RELAY.md`.

## Sprint 5 — Digest & ops (PRD Phase 5)

- [ ] Daily catch-up digest (post + write to Foreman's Log).
- [ ] Monitoring/alerting on listener crash or Claude Code auth/limit errors.
- [x] Per-hour `claude -p` call cap to protect the owner's coding usage budget (built in Sprint 1:
      `src/engine/rateLimit.ts`, `CLAUDE_CALLS_PER_HOUR`).

---

## Working notes

- [x] **First task:** Sprint 1 / Phase 1 — scaffold the TS project + tsconfig before any feature code.
- [x] **DM chat env var name was inconsistent.** `.env` defines `TELEGRAM_DM_CHAT_ID`, but
      `loadSkillConfig()` read only `TELEGRAM_DM_CHAT` (which `runClaude`'s `buildEnv()` injects
      into the engine's child). The live path worked; the skill CLI run by hand against `.env`
      failed `--to dm`. Fixed: `loadSkillConfig()` falls back to `TELEGRAM_DM_CHAT_ID`.

_Add tasks under each sprint. Check them off here; surface only milestones/blockers to the owner's vault._
