# Foundry Bot — Project Brief (handoff)

> Snapshot generated at kickoff on 2026-06-30. The **brain** remains source of truth for status and
> people — see `<VAULT_PATH>/Futures Foundry/Projects/Foundry Bot.md`.
> The **PRD** is the authoritative spec. This doc is your starting point as the building agent;
> `docs/SPRINTS.md` tells you what to build first.

- **Studio:** Futures Foundry
- **Client:** Internal tooling (no external client)
- **Repo:** `~/Projects/foundry-bot` (internal disk — launchd)
- **Canonical note:** `<VAULT_PATH>/Futures Foundry/Projects/Foundry Bot.md`
- **Full PRD (authoritative spec):** `<VAULT_PATH>/Futures Foundry/Projects/Foundry Bot/PRD — Foundry Telegram Bot.md`
- **Source-scope rules:** `<VAULT_PATH>/Futures Foundry/Projects/Foundry Bot/Source Scope & Labeling Guidelines.md`

## Product in one line

**Foreman Brokk** — an always-on Telegram bot in the founders-only Futures Foundry group that reads new
messages and shared docs, records knowledge into the Obsidian vault, and **auto-posts** insights /
clarifying questions back to the channel (with guardrails). Also responds **on demand** when
@-mentioned. Persona: grizzled-but-friendly dwarven foundry foreman, lightly playful.

## Requirements (by capability — full detail in the PRD)

1. **Ingest** — persistent `getUpdates` long-poll loop; fetch all messages since the last checkpoint
   (`update_id` offset); capture sender, ts, text, replies/threading, links, attachment metadata;
   durable checkpoint so runs never double-process or skip (PRD §4.1, §8).
2. **Document handling** — detect shared PDF/DOCX/PPTX/images + Drive/Docs links; `getFile` download
   (20 MB cloud limit — log oversize); extract text + summarize (PRD §4.2).
3. **Knowledge capture → Obsidian** — classify each salient item (Decision / Action item / Doc-Link /
   Insight / Question); write to the vault under `Futures Foundry/`: Foreman's Log daily note, decision
   appends to project canonical notes, action items as `#task` notes in `Tasks/`, doc summaries under
   `…/Foundry Bot/Docs/` (PRD §4.3).
4. **Insight & clarifying questions (auto-post)** — after analysis, decide post / no-post; post Insight
   or Clarifying-question types directly to the channel, every post passing the §5 guardrails (PRD §4.4).
5. **On-demand @-mention** — reactive path: @-mention / reply-to-bot / slash command triggers an
   immediate scoped `claude -p` run, reply in-thread; commands `/digest`, `/mute`, `/capture` (PRD §4.5).
6. **Proactive pass — debounce-on-lull** — idle timer (~30–90s) batches a burst into one chunk;
   max-wait cap (~10 min / N msgs); cheap Haiku/heuristic pre-filter before escalating (PRD §4.6).
7. **Personality & GIFs** — tunable dial (off → dry → playful → freewheeling), GIFs via Giphy/Tenor
   search → Telegram `sendAnimation`; humor/GIFs share the per-day post caps (PRD §4.7).
8. **Catch-up digest** — daily (or `/digest`) summary of decisions / action items / docs / open
   questions; posted + mirrored to the Foreman's Log (PRD §4.8).
9. **Foreman's Log & review queue** — operator-facing daily note (`Foreman's Log/YYYY-MM-DD.md`):
   Activity record, a "For Nathan" review queue (docs to review, withheld/sub-threshold insights, open
   questions, maybe-actions), and the mirrored digest; `_Index` roll-up of unread items (PRD §4.9).

## In scope (v1)

- Single Futures Foundry group channel; unattended scheduled passes + on-demand @-mention response.
- Durable capture of decisions, action items, links, document summaries into the vault.
- Autonomous posting bounded by guardrails (rate caps, confidence threshold, no-post zones, source
  boundary, `/mute` kill switch, audit trail).
- Local-only runtime on Nathan's machine.

## Out of scope (v1)

- Not a real-time per-message chatbot (reacts in real time only to @-mentions/replies/commands).
- **No cloud / Railway / VPS / metered API-key billing** — local-only by decision.
- Not a task-manager UI — writes into the existing vault task system, does not replace `Tasks/Tasks.base`.
- No voice transcription; no image OCR beyond document text extraction (deferred).
- No multi-channel support (single FF group only).
- Self-hosted local Bot API server for >20 MB files — flagged as a limitation, not built in v1.

## Client responsibilities / blockers (Nathan's setup tasks — Phase 0)

- [ ] **@BotFather:** create the bot, obtain `TELEGRAM_BOT_TOKEN`; claim a handle (`@ForemanBrokkBot`
      → fallbacks `@GafferBrokkBot` / `@BrokkFoundryBot` / `@BrokkFFBot`).
- [ ] **Channel access:** add the bot to the FF group; **disable privacy mode** (`/setprivacy`) *or*
      make it admin; **remove + re-add** to apply; capture the exact group/chat id.
- [ ] **Claude Code CLI:** confirm installed + logged in (subscription) on the host; verify
      `claude -p "hello"` works headless.
- [ ] **Rate-limit budget:** decide how much of Nathan's Claude Code usage the bot may spend (sets the
      per-hour `claude -p` cap + the Haiku-vs-larger-model split) — PRD §10, open question.
- [ ] **Avatar:** generate via Gemini using the prompt in the PRD Identity box; set in BotFather.

## Kickoff decisions (snapshot)

- **Architecture / stack:** TypeScript / Node.js thin always-on **listener/bridge** (grammY for
  Telegram) + a local **Telegram MCP server** (`@modelcontextprotocol/sdk`) exposing `get_new_messages`
  / `download_file` / `send_message`; **`claude -p`** (Claude Code CLI) as the reasoning engine, working
  dir = the vault, Telegram MCP attached; **better-sqlite3** for state (checkpoint, dedup, post audit,
  doc cache, review items); **direct local filesystem** vault writes. Haiku for triage; escalate only
  when posting/summarizing. Auth swappable via `CLAUDE_AUTH_MODE`.
- **Hosting / infra:** **Local-only** on Nathan's machine — no cloud/Railway/API-key billing. Offline ⇒
  bot down (accepted). Keep-alive via `launchd` agent (or `pm2`); proactive pass is an in-process timer,
  not cron.
- **Sprint plan:** PRD phases mapped to sprints — see `docs/SPRINTS.md`. Sprint 1 = Phase 0 (setup/
  access) + Phase 1 (Telegram MCP server + listener skeleton + `claude -p` wiring).

See `docs/ARCHITECTURE.md` and `docs/DECISIONS.md` for the reasoning and the running decision log.

## Assets

No brand/design asset files exist yet — the work folder holds only the PRD and the source-scope
guidelines (both docs, kept in the brain). The bot **avatar** is to be generated via Gemini at
BotFather time using the prompt in the PRD Identity box. See `assets/ASSETS.md`.
