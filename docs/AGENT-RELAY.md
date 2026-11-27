# herdr agent relay — agents text the owner, the owner texts agents

Claude Code agents run in **herdr** panes across the owner's projects. The relay lets them reach the owner
on their phone via Brokk's Telegram DM, and lets them answer or redirect them without going back to
the terminal.

```
agent (pane w1:pBA) ── brokk ask "…" ──► Telegram DM  ❓ Acme Game › acme-game [w1:pBA]
                                                     │ the owner swipe-replies
listener (route) ◄───────────────────────────────────┘
   └─ agent_deliveries ──► herdr agent prompt w1:pBA "[Telegram — the owner answered …]"  ──► agent wakes
The owner: "what's the invoices agent doing?" ──► Brokk engine (DM turn) ──► foundry-agents peek/tap/list/waiting
```

## Pieces

| Piece | Where | Who runs it |
|---|---|---|
| `brokk ask` / `brokk notify` | `src/agent/cli.ts`, wrapper `bin/brokk` → `~/.local/bin/brokk` | any agent in herdr |
| Agent-facing skill | `skills/brokk-text/SKILL.md`, rendered to `dist/skills/brokk-text` → `~/.claude/skills/brokk-text` | loaded by every Claude session |
| Reply routing + retry worker | `src/listener/agentReplies.ts` (wired in `src/index.ts`) | the listener |
| Delivery core | `src/herdr/relay.ts`, `src/herdr/client.ts` (shells out to `herdr`) | listener + both CLIs |
| Brokk's controls | `src/skill/agents.ts` + `plugin/skills/agents/SKILL.md` | engine, **DM turns from the owner only** |
| State | `agent_messages`, `agent_deliveries` (migration v5) | shared SQLite (WAL) |

## Rules (load-bearing)

- **Inbound is owner-only.** A message is relayed into a pane only if it's in the owner's private DM, and
  both the chat id and `from.id` equal `TELEGRAM_DM_CHAT_ID`. The agents skill is only on the
  allowlist for those turns (`enableAgents` in `trigger.ts`). `agents.js` also refuses unless the
  run's target chat is the DM.
- **Routing is by swipe-reply.** A reply to a ❓/📣 message goes to that agent and never reaches
  Brokk's engine. Everything else goes to Brokk as before, and Brokk uses `tap` when the owner names an
  agent. Tap text must be the owner's own words from a message that started the turn (several,
  when they queued behind a running turn), one tap per message, and never in a turn that has
  peeked, listed or read other outside content; the CLI enforces it (`src/herdr/ownerWords.ts`,
  `src/skill/agents.ts`).
- **No double-typing.** `claim()` moves a delivery to `sending` atomically. A claim older than
  2 min counts as abandoned.
- **Blocked panes queue.** An agent at a permission prompt can't take input. The delivery stays
  `pending`, the worker retries every 15 s, and the owner is told once and then gets ✅ when it lands.
  Deliveries are abandoned after 24 h.
- **No strangers.** If the pane now hosts a different Claude session (after `/clear` or a new
  `claude`), the delivery fails and the owner is told. It is never typed into the new session.
- **Pane text is one line.** herdr submits multi-line text as a bracketed paste. Claude Code
  then wraps it in `<pasted_content>`, which it treats as material, not the user speaking.
  `oneLine()` joins line breaks with ` ↵ ` (verified live 2026-11-25).
- **Not the `posts` table.** `posts` is the bot's own speech: `session.ts` counts a run's
  `posts` rows (by run id) to tell whether that engine turn spoke, and the audit trail is about
  what Brokk said. Agent texts live in `agent_messages`.
- **Node ABI.** Every CLI (`bin/brokk`, `bin/foundry-tg`, `bin/foundry-google`,
  `bin/foundry-agents`) runs through `bin/pinned-node.sh`, never `node` on PATH. claude -p's
  Bash tool uses a login shell, and on the original host `~/.zprofile` put another tool's
  bundled Node 22 first. better-sqlite3 is built for Node 24, so on 22 every engine send failed with `NODE_MODULE_VERSION`, and that
  binary also triggered macOS file-access prompts (found 2026-11-25).

## Config (`.env`)

`AGENT_TEXTS_PER_HOUR` (12), `AGENT_TEXTS_PER_PANE_PER_HOUR` (4), `AGENT_TEXTS_MUTE` (false).
The caps cover **unprompted** texts only. Each reply or tap from the owner resets that pane's
count to 0 (`countForPaneCap`). A text from a pane the owner messaged within the hour is
`in_conversation` and exempt from the global cap (migration v6). A failed delivery resets nothing.
`MUTE_SENDS=true` also mutes agent texts. `AGENT_TEXTS_MUTE=1` in a process's env mutes just that
caller.

## Deploy

`pnpm build` → restart the LaunchAgent (`launchctl kickstart -k gui/$(id -u)/<LAUNCHD_LABEL>`).
The wrapper and skill are symlinks (the skill into `dist/skills`, which the build re-renders),
so they need no separate redeploy.
