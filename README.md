# foundry-bot

Foundry Bot — Futures Foundry · internal tooling.

**Foreman Brokk**, an always-on Telegram bot for the founders-only Futures Foundry channel: captures
channel knowledge into the Obsidian vault and auto-posts insights/questions back, using the Claude Code
CLI (`claude -p`) as its reasoning engine.

Scaffolded by `/kickoff` on 2026-06-30. See `PROJECT_BRIEF.md` for the brief and `docs/` for PRD,
architecture, sprint plan, and decisions.

## Stack

TypeScript / Node.js thin listener (grammY) + a local Telegram MCP server (`@modelcontextprotocol/sdk`)
+ `claude -p` (Claude Code CLI) as the engine + better-sqlite3 state + direct local vault filesystem
writes. Haiku for triage. Auth swappable via `CLAUDE_AUTH_MODE`.

## Hosting

Local-only on Nathan's machine — no cloud/Railway/API-key billing. Offline ⇒ bot down (accepted).
Keep-alive via `launchd` (or `pm2`).

## Development

_TBD by building agent — fill in once the app is scaffolded:_

```
# install
# run dev
# test
# build
# deploy (launchd / pm2 register)
```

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
