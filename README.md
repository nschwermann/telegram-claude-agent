# foundry-bot — Foreman Brokk

An always-on Telegram agent that runs on one Mac, with the **Claude Code CLI (`claude -p`) as
its reasoning engine**. Brokk sits in a small team's founders channel and in the owner's
private DM. He turns the channel into a knowledge base, answers questions with real context,
and acts as a remote control for the owner's coding agents.

## What Brokk does

| Capability | How |
|---|---|
| **Reactive replies** | @-mentions, replies and greetings in the group, and every DM message, run a `claude -p` turn that answers through the `telegram` skill. Each chat keeps a resumable session (24 h) so he remembers the conversation. |
| **Passive capture** | Messages are debounced into bursts. A Haiku triage classifies each burst (decision / action / doc / follow-up / nothing), and deterministic, tested code writes the results into an Obsidian vault Inbox. It never overwrites human edits. |
| **Speaking up unprompted** | The same triage can decide a burst warrants a reply. Capped per day, with a `MUTE` kill switch and a shadow mode for calibration. |
| **Document ingestion** | Files dropped in the channel (PDF, DOCX/DOC/RTF/ODT/HTML, PPTX, ZIP, text) and Drive links (plus Google Docs and Sheets) are downloaded, extracted and filed into the vault Inbox. |
| **Personal assistant (DM)** | Read-only Google Calendar, Gmail and Drive, to answer "did that invite land?" or "did they email me?". |
| **Agent relay** | Claude Code agents running in [herdr](https://herdr.dev) panes text the owner (`brokk ask` / `brokk notify`). His swipe-reply is typed back into that agent's pane. From the DM, Brokk can list, peek at and tap agents, and show what's waiting on him. See [`docs/AGENT-RELAY.md`](docs/AGENT-RELAY.md). |

## Architecture

```
Telegram ──long-poll──► listener (src/listener) ──► SQLite (WAL): messages, checkpoint, posts,
   ▲                       │   │                     sessions, agent_messages, agent_deliveries
   │                       │   └─ agent-reply router ──► herdr agent prompt <pane>
   │                       ▼
   │                claude -p  (cwd = vault, --allowedTools = only this run's skill CLIs)
   │                       │
   └── bin/foundry-tg ◄────┤  telegram skill: read cache, send, download/read files
       bin/foundry-google ◄┤  google skill: Calendar / Gmail / Drive (read-only)
       bin/foundry-agents ◄┘  agents skill: list / peek / tap / waiting  (owner's DM only)

herdr agent ──► bin/brokk ask|notify ──► Telegram DM
```

Key design choices (full log in [`docs/DECISIONS.md`](docs/DECISIONS.md)):

- **The engine is a skill-driving CLI process, not an SDK loop.** `claude -p` runs on a
  subscription. Auth is swappable via `CLAUDE_AUTH_MODE`, Haiku handles triage and a larger model
  writes replies. Tools are deny-by-default: each run's `--allowedTools` lists only the skill
  CLIs that run may use.
- **The listener owns the Telegram offset** in SQLite. A batch's ingest and checkpoint advance
  happen in one transaction, so a crash loses nothing and replays dedupe.
- **Data boundary.** The engine works inside the whole vault, but it may only *share* material
  scoped to the team. Today the persona prompt, the skills' guardrails and the per-run tool
  allowlist carry that rule (the agents skill exists only on the owner's DM turns). The deny-by-default resolver that will
  gate vault-sourced posts, `src/vault/sourceBoundary.ts`, is built and tested but not yet wired
  into a posting path (see `docs/VAULT-HOME.md`).
- **Pinned Node.** better-sqlite3 is a native module, so every CLI runs through
  `bin/pinned-node.sh`, which uses the same Node as the LaunchAgent, never `node` from `PATH`.

## Layout

```
src/
  listener/   long-poll loop, reactive trigger, debounce, agent-reply router + retry worker
  engine/     claude -p wrapper, prompts/persona, per-chat sessions, rate limit, SKIP guard
  capture/    triage → vault writes, proactive responses
  documents/  download + text extraction
  vault/      never-overwrite writer, data-boundary resolver
  herdr/      herdr CLI client + relay core (delivery, labels, matching)
  agent/      `brokk` CLI used by herdr agents
  skill/      engine-facing CLIs (telegram, google, agents)
  db/         schema migrations (forward-only) + repos
plugin/       Claude Code plugin sources (telegram, google, agents skills); `pnpm build` renders
              them into dist/plugin with this checkout's absolute path, and each engine run loads that
skills/       user-level skill for agents: brokk-text (symlinked into ~/.claude/skills)
bin/          launchers pinned to the listener's Node
ops/          launchd plist template + installer
docs/         PRD, architecture, decisions, sprints, assistant scope, agent relay
```

## Setup

Requires Node 24 (`.nvmrc`), pnpm, and the Claude Code CLI logged in. Copy `.env.example`
to `.env` and fill it in.

```bash
pnpm install
pnpm db:init           # create/migrate data/foundry.sqlite
pnpm google:auth       # optional: mint the read-only Google refresh token
pnpm build             # tsc, then render plugin/ -> dist/plugin (fills in __REPO_DIR__)
pnpm test              # node:test via tsx
```

Telegram: create the bot in @BotFather and disable privacy mode. Add it to the group, then
put the group's chat id in `TELEGRAM_CHAT_ID` and the owner's user id in
`TELEGRAM_DM_CHAT_ID` (`pnpm chat-id` helps you find both).

Agent relay (optional, needs herdr):

```bash
ln -s "$PWD/bin/brokk" ~/.local/bin/brokk
ln -s "$PWD/skills/brokk-text" ~/.claude/skills/brokk-text
```

## Run / deploy

```bash
pnpm dev                                 # foreground, tsx watch
pnpm build && ./ops/install-launchd.sh   # install the LaunchAgent (keep-alive)
launchctl kickstart -k gui/$(id -u)/com.futuresfoundry.foundrybot   # restart after a build
# logs: ~/Library/Logs/foundry-bot/{out,err}.log
```

The repo lives on the internal disk (`~/Projects`). launchd can't reliably start a job from
an external volume that may not be mounted at login.

## Configuration

See [`.env.example`](.env.example). The flags that matter most:

| Key | Effect |
|---|---|
| `SHADOW_MODE` | `true` = capture only; proactive replies are logged, not sent |
| `MUTE` / `MUTE_SENDS` | kill switch for proactive posts / for every send (audited, not transmitted) |
| `CAPTURE_ENABLED` | passive capture into the vault Inbox |
| `CLAUDE_CALLS_PER_HOUR`, `POSTS_PER_DAY_CAP` | engine budget and proactive cap |
| `AGENT_TEXTS_PER_HOUR`, `AGENT_TEXTS_PER_PANE_PER_HOUR`, `AGENT_TEXTS_MUTE` | caps on unprompted agent texts (a reply from the owner resets the pane's count) |

Secrets (`TELEGRAM_BOT_TOKEN`, `GOOGLE_*`, optional `ANTHROPIC_API_KEY`) live only in `.env`
(gitignored). They reach skill subprocesses through the environment, never argv.

## Docs

[`PRD`](docs/PRD.md) · [`ARCHITECTURE`](docs/ARCHITECTURE.md) · [`DECISIONS`](docs/DECISIONS.md) ·
[`SPRINTS`](docs/SPRINTS.md) · [`ASSISTANT`](docs/ASSISTANT.md) · [`AGENT-RELAY`](docs/AGENT-RELAY.md) ·
[`VAULT-HOME`](docs/VAULT-HOME.md) · repo working memory for coding agents: [`CLAUDE.md`](CLAUDE.md)
