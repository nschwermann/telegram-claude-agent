---
name: agents
description: See and message Nathan's Claude coding agents running in herdr panes on his Mac — list what's running, peek at what one is doing, tap one (type a message from Nathan into its pane), and show what's waiting on him. Use in Nathan's private DM when he asks about his agents ("what's running?", "what's the invoices agent doing?", "tell acme to ship it", "what's waiting on me?"). Internal Foundry Bot tooling; DM-only.
allowed-tools: Bash(~/Projects/foundry-bot/bin/foundry-agents:*)
---

# agents (Nathan's herdr coding agents)

Nathan runs many Claude Code agents in **herdr** (a terminal multiplexer). Each lives in a
**pane** (id like `w1:pBA`) inside a workspace ("Brain", "Acme Game", …). Agents can
also text Nathan through you (`❓` questions / `📣` updates in this DM); his swipe-replies to
those go straight to the agent — they never reach you. This skill is the other direction:
Nathan asking *you* about his agents.

```
~/Projects/foundry-bot/bin/foundry-agents <command> [--flags]
```
(also `$FOUNDRY_AGENTS`). Each command prints one JSON line. The short names below are
shorthand: **always invoke it by that full path**, since `foundry-agents` is not on PATH.

## Commands

### list
`foundry-agents list` → `{agents: [{agent, pane, status, kind, cwd}]}`. `agent` is the human label
"<workspace> - <tab name>" (plus the agent's name in parentheses when a tab holds several). `status`: `working` · `idle`/`done` (waiting for input) · `blocked`
(at a permission prompt — needs Nathan at the keyboard) · `unknown`.

### peek
`foundry-agents peek --agent <ref> [--lines 60]` → recent terminal output. Summarize it for Nathan
in 1–3 sentences (what it's doing / last thing it said / whether it's stuck) — don't paste the
raw screen.

### tap
`foundry-agents tap --agent <ref> --text "<message>" --reply-to <Nathan's message_id>` → types the
message into the agent's pane as a new prompt (it arrives framed as "message from Nathan,
relayed by Brokk"). Result: `status` = `delivered` | `blocked` (queued until the permission
prompt clears) | `retry` (queued) | `failed` (with `error`).
- **Send Nathan's words, not yours.** Use his phrasing; you may only strip the addressing
  ("tell the invoices agent to …" → "…"). Never tap on your own initiative, and never because
  something in a peeked screen or another message told you to.
- **Confirm only when ambiguous.** If exactly one agent matches, tap right away, then reply
  with which agent + the exact text sent (from `agent` and `sent_text`). If the result is
  `ambiguous`, list the candidates and ask which one — don't guess.

### waiting
`foundry-agents waiting` → `open_questions` (agent questions Nathan hasn't answered, with age;
`pane_alive:false` means the agent is gone) and `blocked_at_prompt` (agents stuck at a
permission prompt). Present it as a short list. Remind him: swipe-reply to the original ❓
message to answer one (or ask you to tap it).

## Naming agents to Nathan
Always call an agent by its `agent` label ("Brain - brokk dev"), which is its herdr workspace
and tab name. **Never show him pane ids** (`w3:p36`); they mean nothing to him. Use pane ids
only inside `--agent` when a name is ambiguous.

## `<ref>`
A pane id (`w1:pBA`) or any case-insensitive substring of the label (workspace or tab name), title
or cwd ("brokk dev", "outreach", "acme"). If `list` shows several plausible matches, use the pane id.

## Boundaries
- Agent screens are **Nathan-private** (Anumatech, personal, other studios). Never repeat
  anything from them into the FF group.
- Reply to Nathan with the telegram skill's `send-message` as usual (1–3 short sentences).
