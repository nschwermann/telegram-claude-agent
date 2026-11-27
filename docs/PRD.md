# Foundry Bot — Technical PRD

> Technical product requirements, derived from the **authoritative PRD**, which lives in the owner's
> private vault (not in this repo). The vault owns the canonical spec; this owns the *technical*
> breakdown for the repo. Section references (§) point into that PRD.
>
> Written at kickoff. Where the build diverged, the ADRs in `ARCHITECTURE.md` record why; the
> biggest is F2: the Telegram MCP server became a Claude Code skill (ADR-004). F10 is enforced
> differently from what is written here: group runs read the vault through a per-note gate
> (ARCHITECTURE § Data boundary); there is no callout redaction and no per-post source-note
> log. The data model below is the kickoff design; `src/db/migrations.ts` is the real one.

## Overview

**Foreman Brokk** is a local, always-on Telegram bot for the founders-only team group. A
thin TypeScript listener owns the Telegram connection and timing; the actual reasoning, document
reading, and vault writing are delegated to the **Claude Code CLI** (`claude -p`) running with working
dir = the Obsidian vault and a local **Telegram MCP server** attached. Two trigger paths:

- **Reactive** — @-mention / reply-to-bot / slash command → immediate scoped `claude -p` run → reply.
- **Proactive** — debounce-on-lull batches an ambient message burst → cheap pre-filter → `claude -p`
  for capture + (later) posting.

## Functional requirements

Concrete buildable units. Cross-references are to the source PRD sections.

### F1 — Telegram listener / bridge (§7)
- Persistent `getUpdates(offset, long timeout)` long-poll loop, single process, blocking on a long
  timeout for near-instant @-mention reaction (no webhook / public endpoint in v1).
- Routes each update: @-mention/reply/command → reactive; else → buffer + reset idle timer.
- Always-on; keep-alive via `launchd`/`pm2`. The proactive timer is in-process (no cron).

### F2 — Telegram MCP server (§7A) — superseded by ADR-004 (a skill CLI, not a server)
- Local MCP server wrapping Telegram ops as tools: `get_new_messages`, `download_file`, `send_message`
  (and `send_animation` for GIFs). Used by the `claude -p` engine; reusable by Cowork later.
- Does **not** replace the listener (pull-based; can't start a session).

### F3 — Engine invocation (§7, §7A)
- Shell out to `claude -p` with a scoped prompt, working dir = vault, Telegram MCP attached.
- Auth swappable via `CLAUDE_AUTH_MODE` (`subscription` default | `apikey`).
- Haiku for triage/classification; escalate to a larger model only when posting or writing a
  substantive summary. Per-hour call cap to protect the owner's coding budget.

### F4 — Debounce-on-lull proactive trigger (§4.6)
- Idle timer (default ~30–90s) batches a burst into one chunk; max-wait cap (~10 min / N messages)
  forces a pass during sustained chatter; cheap Haiku/heuristic pre-filter gates escalation.

### F5 — Knowledge capture → vault (§4.3)
- Classify salient items: Decision / Action item / Doc-Link / Insight / Question.
- Writers (via engine): Foreman's Log daily note; decision/fact appends to project canonical notes
  (`[[wikilinks]]`, no duplication); action items as `#task` notes in `Tasks/`; doc summaries under
  `…/Foundry Bot/Docs/`. Append-or-create, stable filenames, never overwrite human edits.

### F6 — Foreman's Log & review queue (§4.9)
- Daily `Foreman's Log/YYYY-MM-DD.md` with Activity / "For the owner" review queue / Digest sections,
  backed by the `review_items` table; `_Index.md` (or a Base) rolls up unread items across days.

### F7 — On-demand @-mention (§4.5)
- Reactive path → immediate scoped run → reply in-thread. Commands: `/digest`, `/mute`, `/capture`.
- Works even in privacy mode (mentions/replies always delivered).

### F8 — Document analysis (§4.2)
- `getFile` download (graceful on the 20 MB cloud limit; log oversize); extract + summarize
  PDF/DOCX/PPTX → Docs notes; external links (Drive/Notion/web) fetched where accessible, else recorded.

### F9 — Autonomous posting + guardrails (§5, §5A)
- Insight/question generation + confidence scoring; every post passes the guardrails:
  **source boundary (hard)**, rate/per-day caps, confidence threshold, no-post zones, back-off on
  recent human activity, `/mute` kill switch, full audit trail with source notes.
- Shadow mode (capture only, write proposed posts to vault, don't send) for initial calibration.

### F10 — Source-boundary enforcement (§5A) — must land before any posting
- Allowed-source resolver: postable iff path under `<VAULT_TEAM_DIR>/` **or** `<VAULT_TEAM_KEY>: <VAULT_TEAM_VALUE>`
  **or** `<VAULT_SHARE_FLAG>: true`. When composing a post, pass the engine **only** in-scope notes.
- Confidential-callout redaction: never reproduce content in `> [!warning] Confidential` blocks.
- Record source note(s) per post in the audit log.

### F11 — Personality & GIFs (§4.7)
- Persona prompt + tunable `PERSONALITY_LEVEL` dial; GIF tool via Giphy/Tenor search → `sendAnimation`;
  humor/GIFs bounded by the same per-day caps; never override the source boundary or no-post zones.

### F12 — Catch-up digest (§4.8)
- Daily (or `/digest`) summary → posted + mirrored to the Foreman's Log.

## Data models (§8)

State store (SQLite / better-sqlite3). Tables:

| Entity | Key fields |
|--------|-----------|
| `checkpoint` | `last_update_id`, `last_run_at`, `last_digest_at` |
| `messages` (cache) | `update_id`, `message_id`, `from`, `ts`, `text`, `reply_to`, `entities` |
| `documents` | `file_id`, `file_name`, `mime`, `sha`, `local_path`, `summary_path`, `bytes` |
| `posts` (audit) | `post_id`, `run_id`, `type` (insight/question/digest/gif), `text`, `confidence`, `reasoning`, `source_notes`, `ts` |
| `notes_written` | `path`, `kind` (decision/action/doc/log), `source_message_id`, `ts` |
| `review_items` | `id`, `kind` (doc-to-review/withheld-insight/open-question/maybe-action), `summary`, `link`, `reason_not_posted`, `status` (unread/cleared), `ts` |

Idempotency: persist `last_update_id`, advance only after a run fully succeeds (or checkpoint per-item);
dedup processed updates and posts so a retry never double-processes or double-posts.

## Interfaces / APIs

- **Telegram Bot API** (long-poll `getUpdates`, `getFile`, `sendMessage`, `sendAnimation`) — constraints
  in source PRD §6 (privacy mode, 100 updates/call, webhook XOR getUpdates, 20 MB file limit, ~20
  msgs/min group send cap).
- **Telegram MCP server** tool contracts: `get_new_messages`, `download_file`, `send_message`,
  `send_animation` — _exact schemas TBD by building agent._
- **`claude -p`** invocation contract (prompt shape, MCP attachment, model selection) — _TBD by building
  agent._
- **Giphy / Tenor search** — query → result URL → `sendAnimation`.

## Non-functional requirements

- **Data governance (hard):** the source-boundary rule (F10) is the top NFR — zero out-of-scope leaks to
  the channel; every post auditable to its source notes. See `CLAUDE.md` guardrails + the Source Scope
  & Labeling Guidelines in the owner's vault.
- **Cost:** stay on `claude -p` subscription auth; cap calls/hour; Haiku-first triage. No metered API
  billing unless `CLAUDE_AUTH_MODE=apikey` (ToS contingency).
- **Reliability:** crash-safe checkpoint/dedup; keep-alive restart; never lose or duplicate messages;
  never overwrite human vault edits.
- **Safety:** confidence threshold + no-post zones + back-off + `/mute`; shadow-mode rollout.

## Out of scope (v1)

- Real-time per-message chatbot behavior; cloud/Railway/VPS/metered API billing; task-manager UI; voice
  transcription; image OCR beyond doc text; multi-channel support; self-hosted local Bot API server for
  >20 MB files (flagged as a limitation).
