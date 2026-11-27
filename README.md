# foundry-bot — Foreman Brokk

An always-on Telegram agent that runs on one Mac, with the **Claude Code CLI (`claude -p`) as
its reasoning engine**. Brokk sits in a small team's private group and in the owner's DM. He
turns the group into a knowledge base in an Obsidian vault, answers questions with real
context, and acts as a remote control for the owner's coding agents.

Everything about a deployment (who the owner is, the team, the persona, what counts as
private, the vault layout) is configuration. Fork it, fill in `.env`, and run.

## What Brokk does

| Capability | How |
|---|---|
| **Reactive replies** | @-mentions, replies, his name and greetings in the group, and every DM message, run a `claude -p` turn that answers through the `telegram` skill. Each chat keeps a resumable session (24 h), so he remembers the conversation. |
| **Passive capture** | Messages are debounced into bursts. A Haiku triage classifies each burst (decision / action / doc / insight / question / follow-up / nothing), and deterministic, tested code writes the results into the vault Inbox and a daily log. It never overwrites human edits. |
| **Speaking up unprompted** | The same triage can decide a burst warrants a reply; the larger model composes it or vetoes with `SKIP`. Capped per day, with a `MUTE` kill switch and a shadow mode for calibration. |
| **Document ingestion** | Files dropped in the group (PDF, DOCX/DOC/RTF/ODT/HTML, PPTX, ZIP, text) are downloaded, extracted and filed into the vault Inbox with their full text. Drive links (including Google Docs and Sheets) are read on demand. |
| **Owner's assistant** | Read-only Google Calendar, Gmail and Drive, to answer "did that invite land?" or "did they email me?". |
| **Agent relay** | Claude Code agents running in [herdr](https://herdr.dev) panes text the owner (`brokk ask` / `brokk notify`). The owner's swipe-reply is typed back into that agent's pane. From the DM, Brokk can list, peek at and tap agents, and show what's waiting. See [`docs/AGENT-RELAY.md`](docs/AGENT-RELAY.md). |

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

Key design choices (full log in [`docs/DECISIONS.md`](docs/DECISIONS.md), ADRs in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)):

- **The engine is a skill-driving CLI process, not an SDK loop.** `claude -p` runs on a Claude
  subscription by default. Auth is swappable via `CLAUDE_AUTH_MODE`; Haiku handles triage and a
  larger model writes replies. Each run loads none of the host's Claude settings, CLAUDE.md files
  or skills (`--setting-sources ""`), gets only `Bash, Read, Glob, Grep, Skill`, and its
  `--allowedTools` lists only the skill CLIs that run may use. The prompt goes in on stdin, not
  argv.
- **The listener owns the Telegram offset** in SQLite. A batch's ingest and checkpoint advance
  happen in one transaction, so a crash between fetch and commit loses no message and a replayed
  update is stored once.
- **Replies are at-least-once, off the poll loop.** Engine turns run in a queue per chat, so
  polling, agent replies and draft confirmations never wait for the engine, and one chat's turns
  never overlap. Triggers that arrive while a turn runs are answered together in the next one. A
  message counts as handled only when its turn is over. At startup the listener re-drives
  unhandled messages under 10 minutes old, and skips any whose engine run already posted (posts
  carry the run's id). Capture's debounce buffer lives in memory, so a restart drops the burst
  it was collecting. See [ARCHITECTURE § Message handling](docs/ARCHITECTURE.md#message-handling-and-restarts).
- **Data boundary, enforced in code.** In the owner's DM the whole vault is open. A run that
  answers the team group gets a PreToolUse hook (`bin/foundry-boundary`) that lets Read reach only
  notes the deny-by-default resolver (`src/vault/sourceBoundary.ts`) calls shareable, and keeps
  Grep/Glob inside the team folder. In every run, DM included, the same hook lets Bash run only
  one skill CLI by its absolute path with plain arguments, so `cat`, `grep -r`, pipes and
  redirects never reach the vault (`src/engine/bashGate.ts`). Group runs can't search mail, can't
  see the DM's messages, and passive capture never reads the DM. A shareable note is shared
  whole: nothing redacts part of it. See [Security model](#security-model).
- **Identity is configuration** (ADR-005). `src/profile.ts` reads the owner, team, persona and
  vault layout from `.env`; `SKILL.md` files get the same values at build time.
- **Pinned Node.** better-sqlite3 is a native module, so every CLI runs through
  `bin/pinned-node.sh`, which uses the same Node as the LaunchAgent, never `node` from `PATH`.

## Layout

```
src/
  listener/   long-poll loop, dispatch + restart re-drive, per-chat reactive queue, debounce,
              agent-reply router + retry worker, held group drafts, retention
  engine/     claude -p wrapper, prompts/persona, per-chat sessions, run state (taint), Bash gate,
              rate limit, SKIP guard
  capture/    triage → vault writes, proactive responses
  documents/  download + text extraction
  vault/      never-overwrite writer, data-boundary resolver, group read gate
  herdr/      herdr CLI client + relay core (delivery, labels, matching)
  agent/      `brokk` CLI used by herdr agents
  skill/      engine-facing CLIs (telegram, google, agents)
  db/         schema migrations (forward-only) + repos
  profile.ts  the deployment's identity + vault layout, from .env
  env.ts      loads this checkout's .env (never the working directory's)
plugin/       Claude Code plugin sources (telegram, google, agents skills); `pnpm build` renders
              them into dist/plugin with this checkout's path and your profile filled in
skills/       user-level skill for agents (brokk-text), rendered into dist/skills the same way
bin/          launchers pinned to the listener's Node
ops/          LaunchAgent template + installer
docs/         PRD, architecture + ADRs, decisions, sprints, assistant scope, agent relay, vault home
```

## Setup

The steps below take you from a fresh clone to a running bot. It is built for **macOS** (a
LaunchAgent keeps it alive, and document extraction uses macOS's `textutil`).

### 1. Prerequisites

- **Node 24** (`.nvmrc`; with nvm: `nvm install && nvm use`) and **pnpm** (`corepack enable`).
- **Claude Code CLI**, installed and logged in on this Mac. Check that headless mode works:
  `claude -p "say hi"`. By default the bot uses your subscription login. Set
  `CLAUDE_AUTH_MODE=apikey` and `ANTHROPIC_API_KEY` to bill an API key instead.
- **poppler** for PDF text: `brew install poppler` (provides `pdftotext`). `textutil` and `unzip`
  ship with macOS.
- **An Obsidian vault** (any folder of Markdown files works) for the bot to write into.
- Optional: **[herdr](https://herdr.dev)**, for the agent relay.

```bash
git clone <your fork> foundry-bot && cd foundry-bot
pnpm install          # builds better-sqlite3 for the active Node (pnpm-workspace.yaml approves it)
cp .env.example .env
```

### 2. Create the Telegram bot

1. In [@BotFather](https://t.me/BotFather): `/newbot`, then put the token in `TELEGRAM_BOT_TOKEN`.
2. **Disable privacy mode** (`/setprivacy` → your bot → *Disable*) so the bot sees every group
   message, not just mentions. Passive capture needs this. Do it *before* adding the bot to the
   group, or remove and re-add it afterwards: the setting applies at join time.
3. Add the bot to your team's group. Then, optionally, `/setjoingroups` → *Disable*, so nobody
   can add it anywhere else. (It only reacts in the configured chats either way.)
4. Optional: set a profile picture and About text (see `assets/`).

### 3. Find the chat ids

Send any message in the group, and send the bot a DM from your own account. Then, **with the
listener not running** (only one process may poll Telegram):

```bash
pnpm chat-id
```

It lists the chats the bot can see. Put the group's id (negative) in `TELEGRAM_CHAT_ID` and your
DM's id (positive; it equals your Telegram user id) in `TELEGRAM_DM_CHAT_ID`.

### 4. Fill in `.env`

Set at least `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` and `VAULT_PATH`, and the identity keys
(`OWNER_NAME`, `TEAM_NAME`) so the prompts talk about you, not "the owner". Every key is in the
[configuration table](#configuration) below. `.env` is gitignored and read from the checkout's
root, whatever the working directory; secrets reach skill subprocesses through the environment,
never argv.

### 5. Point it at your vault

The engine runs with `VAULT_PATH` as its working directory. What the bot reads and writes:

| | Path (vault-relative; defaults shown for `TEAM_NAME=Team`) | Behaviour |
|---|---|---|
| Writes | `VAULT_INBOX_DIR` = `Team/Foundry Bot/Inbox/YYYY-MM-DD--<slug>.md` | One note per finding or ingested document. Create-only: same-day collisions get a `-2` suffix. Frontmatter: `type`, `area`, `<VAULT_TEAM_KEY>: <VAULT_TEAM_VALUE>`, `created`, `status: unprocessed`, `source_msgs`, `tags`. |
| Writes | `VAULT_LOG_DIR` = `Team/Foundry Bot/Foreman's Log/YYYY-MM-DD.md` | The bot's daily log: `## Activity`, `## For <OWNER_NAME> — review queue`, and an empty `## Digest` (reserved; no digest is written yet). Sections only ever gain lines. |
| Names | `VAULT_FOLLOWUPS_NOTE` = `Follow-ups.md` | Mentioned in follow-up entries for a curator to register them; never written by the bot. |
| Sharing scheme | `VAULT_TEAM_DIR` = `Team/`, `VAULT_TEAM_KEY: VAULT_TEAM_VALUE` = `team: Team`, `VAULT_SHARE_FLAG` = `team_share` | Which notes count as the team's (shareable with the group): see the F10 resolver and `docs/VAULT-HOME.md`. |

Folders are created on first write. Downloaded files go to `DOWNLOAD_DIR` (outside the vault by
default), and state lives in `FOUNDRY_DB_PATH`; both are kept forever unless you set
`MESSAGE_RETENTION_DAYS`. The Inbox is meant to be processed by a curator
(a person, or a scheduled Claude agent); the bot never edits organized notes. To preview what
capture would write, without touching your vault: `pnpm build && pnpm capture:dryrun` (one Haiku
call, written to a scratch folder).

### 6. Google (optional)

To give the bot read-only Calendar, Gmail and Drive: create a Google Cloud *Desktop app* OAuth
client with the Calendar, Gmail and Drive APIs enabled, put its id and secret in `.env`, then
run `pnpm google:auth` and paste the printed `GOOGLE_REFRESH_TOKEN`. Step by step:
[`docs/ASSISTANT.md`](docs/ASSISTANT.md#setup-one-time).

### 7. Build, test, run

```bash
pnpm db:init           # create/migrate the SQLite DB
pnpm build             # tsc, then render plugin/ + skills/ into dist/ with your path + profile
pnpm test              # node:test via tsx
pnpm trigger:ping      # optional: one engine turn end to end (posts a short reply in the group)
pnpm dev               # foreground run (tsx watch); Ctrl-C to stop
```

Re-run `pnpm build` after changing any identity key, since the skills are rendered from it.

### 8. Keep it running (LaunchAgent)

With Node 24 active (the installer records `command -v node`, and better-sqlite3 is built for
it):

```bash
pnpm build && ./ops/install-launchd.sh
launchctl kickstart -k gui/$(id -u)/local.foundry-bot   # restart after a rebuild (your LAUNCHD_LABEL)
tail -f ~/Library/Logs/foundry-bot/err.log              # your LOG_DIR
```

It's a LaunchAgent (it runs in your login session), so `claude -p` can reach your subscription
login in the keychain. Keep the repo and vault on the internal disk: launchd can't reliably
start a job from an external volume that may not be mounted at login.

### 9. Agent relay (optional, needs herdr and `TELEGRAM_DM_CHAT_ID`)

```bash
ln -s "$PWD/bin/brokk" ~/.local/bin/brokk                       # the CLI agents call
ln -s "$PWD/dist/skills/brokk-text" ~/.claude/skills/brokk-text  # teaches every Claude agent to use it
```

An agent in a herdr pane can now run `brokk ask "Ship it, or wait for review?"`. The question
lands in your DM, and your swipe-reply is typed back into that pane. In your DM, ask Brokk
"what's running?" or "tell the docs agent to rebase". Rules and limits:
[`docs/AGENT-RELAY.md`](docs/AGENT-RELAY.md).

## Configuration

Every key in [`.env.example`](.env.example). Required keys are marked **req**; everything else
has a default.

**Telegram**

| Key | | Default | Meaning |
|---|---|---|---|
| `TELEGRAM_BOT_TOKEN` | **req** | — | Bot token from @BotFather |
| `TELEGRAM_CHAT_ID` | **req** | — | The team group's chat id (negative). The only group the bot reacts in |
| `TELEGRAM_DM_CHAT_ID` | | unset | The owner's DM chat id (= user id). Enables the DM assistant, agent controls and the relay |

**Identity** (`src/profile.ts`; changes need `pnpm build` + a restart)

| Key | Default | Meaning |
|---|---|---|
| `OWNER_NAME` | `the owner` | How prompts and messages refer to the owner |
| `TEAM_NAME` | `Team` | The team whose group the bot serves; also seeds the vault defaults |
| `BOT_NAME` | `Brokk` | The bot's short name; saying it in the group triggers a reply |
| `BOT_PERSONA` | Foreman Brokk, a grizzled-but-friendly dwarven foundry foreman… | One line the system prompt opens with ("You are …") |
| `PRIVATE_CATEGORIES` | the owner's other businesses and projects, health/fitness, finances, personal life, and unrelated contacts | The owner's material that must never reach the group |

The bot's @-handle isn't configured: it comes from Telegram (`getMe`) at startup.

**Vault**

| Key | | Default | Meaning |
|---|---|---|---|
| `VAULT_PATH` | **req** | — | Absolute path to the vault; the engine's working directory |
| `VAULT_TEAM_DIR` | | `<TEAM_NAME>` | Team folder: notes under it are natively shareable |
| `VAULT_TEAM_KEY` / `VAULT_TEAM_VALUE` | | `team` / `<TEAM_NAME>` | Frontmatter that marks a note elsewhere as the team's own |
| `VAULT_SHARE_FLAG` | | `team_share` | Boolean frontmatter that opts any other note into sharing |
| `VAULT_INBOX_DIR` | | `<VAULT_TEAM_DIR>/Foundry Bot/Inbox` | Where capture stages findings |
| `VAULT_LOG_DIR` | | `<VAULT_TEAM_DIR>/Foundry Bot/Foreman's Log` | The bot's daily log (its basename is the note title) |
| `VAULT_FOLLOWUPS_NOTE` | | `Follow-ups.md` | Named in follow-up entries for the curator |

**Claude engine**

| Key | Default | Meaning |
|---|---|---|
| `CLAUDE_AUTH_MODE` | `subscription` | `subscription` (strips any API key from the child env) or `apikey` |
| `ANTHROPIC_API_KEY` | — | Required only with `apikey` |
| `CLAUDE_BIN` | `$HOME/.local/bin/claude` | Absolute path to `claude` (launchd has no PATH) |
| `CLAUDE_MODEL_TRIAGE` | `haiku` | Capture triage / classification |
| `CLAUDE_MODEL_HEAVY` | `sonnet` | Replies and proactive posts |
| `CLAUDE_TIMEOUT_MS` | `300000` | Per-run subprocess timeout |
| `CLAUDE_CALLS_PER_HOUR` | `20` | Engine budget across all paths |
| `CLAUDE_MAX_BUDGET_USD` | unset | `apikey` mode only → `--max-budget-usd` |

**Behaviour**

| Key | Default | Meaning |
|---|---|---|
| `CAPTURE_ENABLED` | `false` | Passive capture into the vault (needs privacy mode off) |
| `SHADOW_MODE` | `true` | Proactive replies are logged to the review queue, not sent |
| `MUTE` | `false` | Kill switch: no replies, reactive or proactive (capture keeps running) |
| `MUTE_SENDS` | `false` | Every send is composed and audited but not transmitted (agent texts too) |
| `POSTS_PER_DAY_CAP` | `8` | Cap on unprompted posts |
| `POLL_TIMEOUT_S` | `50` | `getUpdates` long-poll timeout |
| `DEBOUNCE_IDLE_MS` / `DEBOUNCE_MAX_WAIT_MS` / `DEBOUNCE_MSG_CAP` | `60000` / `600000` / `20` | Burst boundaries: quiet gap, max wait, max messages |

**Google, storage, logging**

| Key | Default | Meaning |
|---|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REFRESH_TOKEN` | unset | Read-only Google access (`pnpm google:auth` mints the token) |
| `GROUP_CALENDAR_IDS` | unset | Comma-separated calendar ids (`primary` = your primary calendar) whose event details a group run may see. Every other calendar gives the group busy blocks only |
| `FOUNDRY_DB_PATH` | `./data/foundry.sqlite` | SQLite state |
| `DOWNLOAD_DIR` | `./data/downloads` | Downloaded Telegram files (a Drive file is read in a temp dir and removed) |
| `MESSAGE_RETENTION_DAYS` | unset (keep forever) | At startup and daily: null `messages.raw` (the full Telegram update) for messages older than N days, and delete files in `DOWNLOAD_DIR` older than N days. Message text, ids and the vault are kept |
| `LOG_LEVEL` | `info` | pino level |
| `LOG_PRETTY` | `false` | Human-readable logs off a TTY |

**Agent relay and LaunchAgent**

| Key | Default | Meaning |
|---|---|---|
| `AGENT_TEXTS_PER_HOUR` | `12` | Cap on unprompted agent texts, all agents |
| `AGENT_TEXTS_PER_PANE_PER_HOUR` | `4` | Per pane; a reply from the owner resets it |
| `AGENT_TEXTS_MUTE` | `false` | Agents' texts are recorded, not sent |
| `HERDR_BIN_PATH` | `herdr` | Path to herdr if it isn't on the LaunchAgent's PATH |
| `LAUNCHD_LABEL` | `local.foundry-bot` | LaunchAgent label (the installer and `bin/` launchers both read it) |
| `LOG_DIR` | `~/Library/Logs/foundry-bot` | Where the LaunchAgent writes `out.log` / `err.log` |

## Security model

The bot runs `claude -p` on your machine with your credentials, and anyone in the team group can
talk to it. What stops a message, a shared file or an email from turning that into access:

| Risk | Control |
|---|---|
| A group member reads your private notes | Group runs: Read gated to shareable notes, searches confined to the team folder (`src/vault/readGate.ts`) |
| The engine reads or runs anything through the shell | Every run: Bash may only call that run's skill CLIs, one command by absolute path with plain arguments; no pipes, redirects, `$VAR`, `$(…)`, globs or chained commands (`src/engine/bashGate.ts`) |
| Group text or a shared file steers capture triage | The classifier runs with no tools, skills, plugin or MCP (`--tools ""`), so it can only return JSON |
| Group text plants a script in a team-shareable note | Quoted messages, file names and the model's text are escaped, so no code span, `dataviewjs` fence or `$=` query forms (Obsidian runs those) |
| A group member searches your mail | `mail-search` works only in a DM run |
| A group member reads your calendar | Group runs get event titles and attendees only from `GROUP_CALENDAR_IDS`; other calendars give merged busy blocks, and `cal-find` doesn't search them |
| A group member reads any Drive file you can open | Group runs open only a Drive file whose link or id was posted in the group |
| The DM leaks into the group or the vault Inbox | `get-new-messages` is scoped to the run's chat; capture reads the group only |
| Injected text (email, Drive doc, file, forward, group messages read from the DM, agent screen, list or questions) steers a DM run | The run is marked tainted, and so is its chat session, since the next turn resumes it with that text in context; a fresh session (24 h expiry) starts clean. A missing run state (e.g. after a timeout) counts as tainted |
| A tainted DM run posts to the group | `send-message --to group` stores the exact text and the CLI itself shows it to you; code posts that text only if your next DM message is an explicit "yes" within 15 minutes. Anything else discards it (`src/listener/groupDrafts.ts`) |
| A tainted run leaks data in a URL Telegram fetches | Its sends have link previews off, and `send-animation` takes only a file_id |
| A retried send posts twice | Sends retry only a refused connection or a 429, never once Telegram may have the message |
| The engine taps an agent with words you didn't say | `tap` takes words only from the DM messages that started the run (not a forward): a whole-word span, not negated earlier in its sentence, and a single word only when it is your whole message. One tap per message, and none in a turn that has read outside content (`src/herdr/ownerWords.ts`) |
| The host's Claude settings widen the engine | `--setting-sources ""` and a fixed `--tools` list |
| Another local user or a file in the vault sees or sets the engine's input | The prompt goes to `claude -p` on stdin, not argv (`ps` shows argv). The skill CLIs, which run in the vault, never read a `.env` there |
| A shared file writes or reads outside its temp dir | Drive names never become paths; zips with symlinks, `..` entries, >2000 entries or >200 MB unpacked are refused; nested zips aren't opened |
| A download lands anywhere | `download-file --dest` must be a subfolder of `DOWNLOAD_DIR` |
| Local data is readable by other users | DB, download and log directories are owner-only |

Residual risk:

- A DM run that has read outside content can still *answer you* with whatever that content
  says, and calendar invites (event titles) are not treated as outside content.
- A tap in a session that read outside content on an *earlier* turn is allowed (it is bound to
  your fresh message's words), but that content is still in context and could steer which agent
  the engine picks.
- A shareable note is shared whole: a "confidential" callout inside it is not redacted, and the
  prompt tells the model team-internal material is fine in the group. Keep what the team must not
  see out of shared notes.
- A DM run that hasn't read outside content may post to the group directly (you asked it to),
  and it reads the whole vault. The audit trail records what was sent, not which notes it drew on.

## Docs

[`PRD`](docs/PRD.md) · [`ARCHITECTURE`](docs/ARCHITECTURE.md) · [`DECISIONS`](docs/DECISIONS.md) ·
[`SPRINTS`](docs/SPRINTS.md) · [`ASSISTANT`](docs/ASSISTANT.md) · [`AGENT-RELAY`](docs/AGENT-RELAY.md) ·
[`VAULT-HOME`](docs/VAULT-HOME.md) · working memory for coding agents: [`CLAUDE.md`](CLAUDE.md)

## License

[MIT](LICENSE)
