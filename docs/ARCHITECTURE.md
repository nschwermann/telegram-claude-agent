# Foundry Bot — Architecture

> Architecture, stack, and hosting/infra decisions. Started at kickoff on 2026-06-30; this is the
> source of truth for *how* the system is built. New decisions get logged in `DECISIONS.md`.

## Stack

A thin, always-on **listener/bridge** owns the Telegram connection and the timing; the actual thinking
is delegated to the **Claude Code CLI** (`claude -p`), which (being a full agent with file access) reads
docs, writes vault notes, and drafts replies. The listener is deliberately dumb — its only jobs are to
notice when the engine should run and to relay text in and out.

- **Listener/bridge:** TypeScript / Node.js (the owner's strongest). Telegram via **grammY**. Persistent
  `getUpdates` long-poll loop; in-process debounce timer for the proactive pass.
- **Telegram tools for the engine:** planned as a local MCP server; shipped instead as a Claude Code
  **skill** (`foundry-tg` CLI + `SKILL.md`, ADR-004) with `get-new-messages`, `read-file`,
  `download-file`, `send-message`, `send-animation`. Sibling skills: `google` (Calendar/Gmail/Drive,
  read-only) and `agents` (the herdr relay controls, owner's DM only).
- **Engine:** **`claude -p`** (headless Claude Code CLI), working dir = the Obsidian vault, skills
  loaded per run with `--plugin-dir`. Auth swappable via `CLAUDE_AUTH_MODE` (`subscription` default | `apikey`). **Haiku** for
  triage/classification; escalate to a larger model only when posting or writing a substantive summary.
- **State:** **better-sqlite3** — ingest checkpoint, processed-update dedup, a per-message handled
  mark, post audit log (tagged with the engine run's id), doc cache, `review_items`. Schema in
  `src/db/migrations.ts` (the original design is in `docs/PRD.md`, Data models).
- **Vault writes:** direct local filesystem writes (the process runs on the machine where the
  iCloud-synced vault lives — no sync API). Frontmatter + `[[wikilinks]]` + callouts; append-or-create,
  stable filenames, never overwrite human edits.
- **GIFs:** Giphy/Tenor search API → result URL → Telegram `sendAnimation`. No file hosting.

## Hosting / infrastructure

- **Local-only** on the owner's machine. **No cloud / Railway / VPS / metered API-key billing** — by
  decision (cost is the hard constraint). Accepted trade-off: **machine off ⇒ bot offline** (fine for v1).
- **Keep-alive:** a macOS **`launchd`** agent (or `pm2`) restarts the listener on crash / at login. No
  cron — the proactive pass is an internal timer in the same process.
- **Config & secrets:** `.env` (gitignored) — `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`,
  `CLAUDE_AUTH_MODE`, `ANTHROPIC_API_KEY` (only if `apikey`), `GIPHY_API_KEY` / `TENOR_API_KEY`,
  `PERSONALITY_LEVEL`, debounce params (idle ms, max-wait, msg cap), thresholds, caps, shadow + mute
  flags, plus the deployment profile (owner, team, persona, vault layout; ADR-005). Commit
  `.env.example` with placeholders only. The README has the full key table.

## Data boundary (architectural invariant)

Capture and sharing are **separate paths with different privileges**:
- **Capture** (writing *into* the vault) may read broadly across the vault.
- **Sharing** (posting *out* to the channel) is gated: an allowed-source resolver passes the engine
  **only** in-scope notes (native under `<VAULT_TEAM_DIR>/` / `<VAULT_TEAM_KEY>: <VAULT_TEAM_VALUE>`, or adjacent
  `<VAULT_SHARE_FLAG>: true`) and redacts confidential callouts. Every post logs its source notes.

This split must be enforced in code before any live posting — see `CLAUDE.md` guardrails, source PRD §5A,
and the Source Scope & Labeling Guidelines.

## Message handling and restarts

- **Ingest** (`src/listener/loop.ts`): each `getUpdates` batch is stored in `messages` and the
  checkpoint advanced in one transaction. A crash before the commit loses nothing: Telegram
  re-delivers everything above the stored offset, and the `update_id` key dedups the replay.
- **Dispatch** (`src/listener/dispatch.ts`), per batch: the owner's swipe-replies go to agent panes,
  an owner "yes" may post a held group draft, the reactive trigger queues engine turns, and capture
  buffers the group's messages. The poll loop awaits only the first two, and neither waits for
  the engine.
- **Reactive queue** (`src/listener/trigger.ts`): one queue and worker per chat. Chats run in
  parallel (at most one turn per allowlisted chat); within a chat, turns run in order because
  they share one `claude` session. Triggers that queue while a turn runs are answered by one
  next turn, whose prompt lists every message id and which replies to the latest (a `tap` is bound
  to the latest). One rate-limit token per engine run. MUTE and the rate cap drop a turn, and the
  log names its message ids.
- **One turn per chat** (`src/engine/session.ts`): `runInChatSession` holds a per-chat lock, so a
  proactive turn and a reactive turn never resume the same session at once.
- **Did the run speak?** The listener gives each run an id (`FOUNDRY_RUN_ID`). The skill CLIs tag
  their `posts` rows with it and also write a `sent` marker into the run-state dir, which covers a
  send whose audit row failed. The fallback that delivers a prose-only answer looks only at this
  run's posts and marker, never at another run's.
- **Resume failures** (`src/engine/session.ts`): only a missing session ("No conversation found
  with session ID", exit 1, nothing run) is retried fresh, and only if the run sent nothing. Any
  other failure of a resumed run drops the session (its context is never resumed) and is not
  re-run, since it may already have replied.
- **At-least-once** (`messages.handled_at`, `messages.run_id`): a message is unhandled until the
  listener is done with it. A non-trigger is marked at once, a relayed reply or a consumed "yes"
  after its step, and a trigger when its turn is over (the run id is stored before the run). On
  shutdown the running turn's child is killed and its messages stay unhandled. At startup,
  `redrivePending` marks unhandled messages older than 10 minutes as handled without answering
  them (a long outage must not produce a flood of stale replies), marks those whose run already
  posted, and feeds the rest through dispatch again. Under launchd, the job's process group
  (including a `claude` child) is killed with the listener, so an orphaned run can't post after
  its message was re-driven. The relay skips a reply that already has a delivery queued.
- **Not re-driven:** capture. Its debounce buffer is in memory, so a restart drops the burst being
  collected (up to `DEBOUNCE_MAX_WAIT_MS` of group messages). The messages stay in the cache, and
  the engine still sees them through `get-new-messages`.
- **Proactive day cap** (`src/capture/respond.ts`): counted from `posts` as proactive runs
  (`proactive-` run ids) that posted in the last 24 hours, so a SKIP or a failed run spends none
  of it and a restart doesn't reset it. The hourly engine budget is still in memory.

## System diagram

See the architecture diagram in `README.md` (listener → reactive/proactive paths → `claude -p`
engine → skill CLIs → Telegram / vault writes → SQLite state) and the relay diagram in
`AGENT-RELAY.md`.

## Key technical decisions (ADR-lite)

Record each significant choice as it's made. Format:

### ADR-001: Engine = Claude Code CLI on subscription (no metered API key)
- **Date:** 2026-06-30
- **Status:** accepted
- **Context:** Metered API billing is the hard cost constraint and is ruled out. The bot needs a
  full-agent engine that can read docs and write the vault.
- **Decision:** Drive `claude -p` (headless Claude Code CLI) under the owner's subscription. Build auth
  swappable behind `CLAUDE_AUTH_MODE` so a ToS change is a config flip, not a rewrite.
- **Consequences:** Draws from the owner's shared Claude Code budget → cap calls/hour, Haiku-first triage.
  ToS volatility (June-15 headless billing split currently **paused**) — revisit before long-term
  reliance; `apikey` mode is the fallback (cost reappears). Keep framed as internal studio tooling.

### ADR-002: Local-only hosting, always-on listener (no webhook)
- **Date:** 2026-06-30
- **Status:** accepted
- **Context:** Real-time @-mention response needs something running 24/7 to notice the mention; a
  webhook would require hosting a public HTTPS endpoint.
- **Decision:** Run a single always-on local process with a blocking `getUpdates` long-poll loop;
  keep-alive via `launchd`/`pm2`. No webhook, no cloud.
- **Consequences:** Near-instant reaction with no public endpoint; bot is offline when the machine is
  off (accepted for v1). `getUpdates` XOR webhook — committed to polling.

### ADR-003: Debounce-on-lull proactive trigger (not per-message, not fixed hourly)
- **Date:** 2026-06-30
- **Status:** accepted
- **Context:** Per-message real-time reasoning answers worse (half-thoughts in bursts) and burns the
  shared Claude budget fastest exactly when the channel is busy.
- **Decision:** Batch ambient messages by conversational beat — idle timer (~30–90s) + max-wait cap
  (~10 min / N msgs); a cheap Haiku/heuristic pre-filter gates escalation to a larger model.
- **Consequences:** Better context, far fewer inference calls, better social timing; ~1 min lull
  latency (still feels live). Reactive @-mention path is exempt and fires immediately.

### ADR-004: Telegram capability = a Claude Code skill, not an MCP server
- **Date:** 2026-06-30
- **Status:** accepted (supersedes the "Telegram-as-MCP-server" design in source PRD §7 / `docs/PRD.md` F2)
- **Context:** The PRD called for wrapping `get_new_messages` / `download_file` / `send_message` /
  `send_animation` as a local MCP stdio server. But the *only* consumer of those operations is the
  `claude -p` engine — the listener talks to Telegram directly through the shared grammY client, not
  through the server. An MCP server would add a second long-lived process, `--mcp-config` plumbing, and
  a secret-passing dance for a single Claude-Code consumer.
- **Decision:** Ship the Telegram operations as a **skill** — a `foundry-tg` CLI (`src/skill/`) plus a
  `SKILL.md`, bundled as a plugin under `plugin/` and loaded per-invocation via `--plugin-dir`. The
  engine runs with `--permission-mode default` and a tight `--allowedTools` allowlist
  (`Skill(telegram)` + `Bash(node <abs>/dist/skill/cli.js:*)`). Secrets reach the CLI via the
  `claude -p` child env, never argv. The CLI reuses the listener's own config/db/telegram modules.
- **Consequences:** Simpler (no server process, no mcp-config file), tighter security (in `-p` mode
  unallowed tools are denied, so the engine's surface is exactly the Telegram CLI + vault file tools),
  and equally reusable by Cowork (also Claude Code). The `get-new-messages` command reads the SQLite
  cache — it must never call `getUpdates` (only the listener does), preserving the single-consumer
  invariant. Trade-off: the skill's `SKILL.md` and allowlist must name the CLI by the same
  absolute path. The allowlist derives it from the listener's cwd; the `SKILL.md` sources say
  `__REPO_DIR__`, and `pnpm build` renders `plugin/` into `dist/plugin/` with the checkout's path
  (`src/scripts/renderPlugin.ts`), which is what `--plugin-dir` loads. Moving the repo needs a
  rebuild, not an edit.

### ADR-005: Deployment identity is configuration, not code
- **Date:** 2026-11-25
- **Status:** accepted
- **Context:** The first deployment hard-coded its owner's name, team, persona categories,
  vault folders and sharing frontmatter into prompts, writers, the F10 resolver, the skill
  manifests and the LaunchAgent label. Nobody else could run it without a fork-and-edit pass,
  and every new prompt risked baking in another name.
- **Decision:** One `Profile` (`src/profile.ts`) read from `.env` with generic defaults:
  `OWNER_NAME`, `TEAM_NAME`, `BOT_NAME`, `BOT_PERSONA`, `PRIVATE_CATEGORIES`, and the vault
  layout (`VAULT_TEAM_DIR`, `VAULT_TEAM_KEY`/`VAULT_TEAM_VALUE`, `VAULT_SHARE_FLAG`,
  `VAULT_INBOX_DIR`, `VAULT_LOG_DIR`, `VAULT_TASKS_DIR`, `VAULT_FOLLOWUPS_NOTE`). Functions that
  build text or paths take an optional profile (tests pin one); `SKILL.md` files use
  placeholders rendered at build time. The bot's @-handle is not configured: it comes from
  Telegram's `getMe` at startup.
- **Consequences:** A deployment is a `.env`. The F10 predicate is parameterised
  (`ShareScope`), so its tests cover the default scheme and a custom one. Changing a profile
  value needs `pnpm build` (for the skills) and a listener restart.

_(Add new ADRs below as the build progresses.)_
