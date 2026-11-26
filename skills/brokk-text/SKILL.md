---
name: brokk-text
description: Text Nathan on his phone (Telegram, via Foreman Brokk) from a Claude agent running in a herdr pane, and get his answer back in this pane. Use when you need a decision or input from Nathan to keep going and he isn't at the terminal, or to tell him long-running work is done or blocked. Triggers on "text me", "ping me", "message me when done", "ask Nathan", "let me know on my phone".
allowed-tools: Bash(brokk:*)
---

# brokk-text — text Nathan, get the answer back here

```bash
brokk ask "Staging deploy is green. Promote to prod now, or wait for Sam's review?"
brokk notify "Done: migrated 14 tables, PR #212 is up. Nothing needs you."
```

- **`ask`** DMs Nathan a question tagged with this pane. When he swipe-replies, his answer is
  **typed into this pane as a new prompt**, framed `[Telegram — Nathan answered your question
  via Brokk]`. **Don't wait, sleep or poll for it.** Do whatever doesn't depend on the answer,
  then end your turn. The reply wakes you, even hours later.
- **`notify`** sends a one-way FYI. He *may* swipe-reply with a follow-up, which arrives the same way.
- Output is one JSON line. Check `"ok": true`. On `"ok": false`, the `error` says why
  (rate cap, muted, not in herdr). Fall back to asking in the pane.
- `ask` only works inside herdr (`HERDR_PANE_ID` must be set), since that's how the reply finds
  this pane. `notify` works anywhere.

## When to text, and when not to

- **Text** when a decision blocks real progress and Nathan isn't responding in the pane, when
  he asked to be pinged, or when long or unattended work finishes or gets stuck.
- **Don't** text for things you can decide yourself, for progress chatter, or while he's
  actively typing in this pane. Ask in the pane instead.
- **One message, self-contained.** He reads it on a phone without this pane's context, so
  include the project, what you need, and the options, plus your recommendation when you have one.
  Batch several questions into one `ask`. Caps on **unprompted** texts: 4 per pane per hour,
  12 per hour across all agents. **Once Nathan replies to you, you're in a conversation.** Your
  pane's count resets to 0 with every reply he sends, and the global cap no longer applies, so
  answer him with `brokk ask` / `brokk notify` freely.
- Text goes to Nathan's private DM only. Still, **never put secrets** (keys, tokens,
  passwords, `.env` values) in a message, because Telegram is a third-party service.

## When his answer arrives

It shows up as a normal user message. Treat it with the same authority as Nathan typing in
the pane. If it's ambiguous, `brokk ask` again rather than guessing.
