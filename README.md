# foundry-bot

Foundry Bot — Futures Foundry · internal tooling.

**Foreman Brokk**, an always-on Telegram bot for the founders-only Futures Foundry channel: captures
channel knowledge into the Obsidian vault and auto-posts insights/questions back, using the Claude Code
CLI (`claude -p`) as its reasoning engine.

Scaffolded by `/kickoff` on 2026-06-30. See `PROJECT_BRIEF.md` for the brief and `docs/` for PRD,
architecture, sprint plan, and decisions.

## Stack

TypeScript / Node.js thin listener (grammY) + a Telegram **skill** (a small `foundry-tg` CLI the
engine drives via Bash, loaded per-invocation with `--plugin-dir`) + `claude -p` (Claude Code CLI) as
the engine + better-sqlite3 state + direct local vault filesystem writes. Haiku for triage. Auth
swappable via `CLAUDE_AUTH_MODE`.

> The Telegram capability is a Claude Code skill, **not** an MCP server (see `docs/ARCHITECTURE.md`
> ADR-004). The only consumer is the `claude -p` engine, so a skill is simpler and shares code
> directly with the listener.

## Hosting

Local-only on Nathan's machine — no cloud/Railway/API-key billing. Offline ⇒ bot down (accepted).
Keep-alive via `launchd` (or `pm2`).

## Development

Requires Node ≥ 22 (see `.nvmrc`) and pnpm. Copy `.env.example` → `.env` and fill it in first.

```bash
pnpm install            # install deps
pnpm db:init            # create/migrate data/foundry.sqlite (no .env needed)
pnpm dev                # run the listener with tsx (long-poll loop)
pnpm typecheck          # tsc --noEmit
pnpm lint               # eslint
pnpm build              # compile to dist/
pnpm start              # run the compiled listener (node dist/index.js)

# Exercise the engine path (needs a filled .env + a prior `pnpm build`):
pnpm build && pnpm trigger:ping
```

**Smoke test the full path** (after Phase 0 creds are in `.env`): `pnpm dev`, then post `/ping`
in the Futures Foundry channel. The listener spawns `claude -p` (Haiku), which uses the `telegram`
skill to read the message cache and reply in-thread.

## Deploy (keep-alive via launchd)

```bash
pnpm build
./ops/install-launchd.sh   # writes ~/Library/LaunchAgents/com.futuresfoundry.foundrybot.plist and loads it
# logs: ~/Library/Logs/foundry-bot/{out,err}.log
# stop: launchctl unload ~/Library/LaunchAgents/com.futuresfoundry.foundrybot.plist
```

The repo lives at `~/Projects/foundry-bot` on the internal disk — launchd can't reliably start an agent
from an external volume that may not be mounted at login. Don't move it back to `~/Workspace`.

## Phase 0 setup (Telegram — do before the live smoke test)

1. In @BotFather: create the bot, copy `TELEGRAM_BOT_TOKEN`, claim a handle (`@ForemanBrokkBot` / fallback).
2. Add the bot to the Futures Foundry group; **disable privacy mode** (`/setprivacy`) or make it admin;
   remove + re-add to apply; capture the group **chat id** (a negative number) into `TELEGRAM_CHAT_ID`.
3. Confirm `claude -p "hello"` works headless on the subscription.
4. Set `CLAUDE_CALLS_PER_HOUR` and the Haiku/heavy model split to a budget you're comfortable with.
5. Optional (helps unattended launchd runs): `claude setup-token` for a long-lived headless token.

## Environment

Copy `.env.example` → `.env` and fill in. **Never commit secrets.** Expected keys (see PRD §7):
`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `CLAUDE_AUTH_MODE`, `ANTHROPIC_API_KEY` (only if `apikey`),
`GIPHY_API_KEY` / `TENOR_API_KEY`, `PERSONALITY_LEVEL`, debounce params, thresholds, caps, shadow/mute
flags.

## Project context

Status, people, and tasks live in Nathan's Obsidian brain — see `CLAUDE.md` for the pointer and the
brain ↔ repo separation contract. The **data-boundary rule** (the bot may only *share* Futures Foundry
material to the channel) is load-bearing — read the guardrails section in `CLAUDE.md` before building
the posting path.
