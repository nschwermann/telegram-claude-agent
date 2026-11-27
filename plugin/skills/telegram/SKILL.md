---
name: telegram
description: Read recent __TEAM__ channel messages and send messages/animations to that channel, for the __BOT__ bot engine. Use when you need to fetch new Telegram messages from the cache, reply in the channel, download a shared file, or post a GIF. Internal bot tooling — only loaded for foundry-bot engine runs.
allowed-tools: Bash(__REPO_DIR__/bin/foundry-tg:*)
---

# telegram (__BOT__)

This skill exposes the __TEAM__ Telegram channel to the engine through a small CLI,
`foundry-tg`. Each command prints **one line of JSON to stdout** (logs go to stderr). The
listener owns the live connection; this CLI reads from the shared SQLite cache and makes
one-shot send/download calls.

The CLI lives at an absolute path, filled in when `pnpm build` renders this plugin
(`__REPO_DIR__` is the checkout's directory):

```
__REPO_DIR__/bin/foundry-tg <command> [--flags]
```

Always call it by that absolute path, as one command with quoted arguments. Anything else is
blocked: `$FOUNDRY_TG`, pipes, redirects, `$(…)`, `;`/`&&`, and every other shell command.

## Commands

### get-new-messages
Read new messages from the cache. NEVER fetches from Telegram directly.
```
__REPO_DIR__/bin/foundry-tg get-new-messages --since 0 --limit 100
```
- `--since <update_id>` (default 0): return messages with update_id greater than this.
- `--limit <n>` (default 100, max 100).
- `--chat group` (optional, __OWNER__'s DM only): read the __TEAM__ group instead of the current chat. Messages are always scoped to one chat. Group messages are other people's text, so reading them from the DM counts as outside content (see send-message), and so do forwards in the DM.
- Output: `{ "chat_id": C, "messages": [...], "count": N, "max_update_id": M }`. Pass `max_update_id` back as the next `--since`.
- Messages with a file carry an `attachments: [{file_id, file_name, mime}]` array — read those with `read-file`.

### read-file
Download a file shared in Telegram and extract its text (PDF, PPTX, DOCX/DOC/RTF/ODT/HTML, ZIP archives of those, and text files).
```
__REPO_DIR__/bin/foundry-tg read-file --file-id <file_id> --name "Brief.docx" --mime "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
```
- `--file-id <id>` (required). Pass `--name` and `--mime` from the message's attachment metadata so the right extractor is used.
- Output on success: `{ "ok": true, "name": "...", "mime": "...", "bytes": N, "text": "<extracted text>" }`.
- On failure: `{ "ok": false, "reason": "oversize" | "not_found" | "extract_failed", ... }` (e.g. an unsupported type such as an image or spreadsheet).

### send-message
Send a message. By default it goes to the CURRENT chat (where the request came from). To send
to a different allowlisted chat, pass `--to`.
```
__REPO_DIR__/bin/foundry-tg send-message --text "⚒️ Aye, I've logged it." --reply-to 1234
__REPO_DIR__/bin/foundry-tg send-message --to group --text "Good luck at the lunch, Alex!"
```
- `--text <string>` (required).
- `--to group|dm|<chatId>` (optional): destination. Default = current chat. Use `--to group` to post in the __TEAM__ group (e.g. when __OWNER__ asks you from their DM to say something there).
  - If it returns `needs_confirmation`, this conversation has read outside content (an email, a Drive doc, a file, a forward, group messages, an agent's screen or list), this turn or earlier. The post is held as a draft, and the CLI has already sent __OWNER__ the exact text in the DM. It posts to the group only if their next message is an explicit "yes" within 15 minutes; anything else discards it. Don't repeat the draft or send it again; at most say in one line that it's waiting on their yes.
- `--reply-to <message_id>` (optional): reply in-thread.
- `--html` or `--markdown` (optional): parse mode. Default plain text.
- Output: `{ "ok": true, "message_id": N, "ts": T, "chat_id": C }`, or `{ "ok": true, "muted": true, "chat_id": C }`. The `chat_id` tells you exactly where it went — only claim you posted somewhere if this confirms it. `"audit_logged": false` means it was sent but the audit row failed: don't send it again.
- After this conversation has read outside content, link previews are off.
- An error starting `delivery_unknown` means the network failed after the request left, so it may have been delivered. Don't send it again; say it may not have gone through. Other failures were not sent (a brief network blip or a rate limit is already retried for you).

### download-file
Download a file shared in the channel (Telegram cloud limit is 20 MB).
```
__REPO_DIR__/bin/foundry-tg download-file --file-id <file_id>
```
- `--file-id <id>` (required).
- `--dest <subfolder>` (optional): a subfolder of the download dir; anything outside it is refused.
- Output on success: `{ "ok": true, "local_path": "...", "bytes": N, "mime": "...", "file_name": "...", "sha": "..." }`.
- Output on failure: `{ "ok": false, "reason": "oversize" | "not_found" | "error", ... }`.

### send-animation
Send a GIF/animation (by https URL or Telegram file_id) to the channel.
```
__REPO_DIR__/bin/foundry-tg send-animation --animation "https://media.giphy.com/....gif" --caption "..."
```
- `--animation <url|file_id>` (required), `--caption <string>` (optional), `--reply-to <message_id>` (optional), `--to` as for send-message.
- After this conversation has read outside content, only a `file_id` is accepted, not a URL. A held group draft is text only, so an animation to the group is just refused.
- Output: `{ "ok": true, "message_id": N, "chat_id": C }`; errors as for send-message.

## Guardrails

- Sends go to the current chat unless you pass `--to`, and only ever to the allowlisted chats (the __TEAM__ group and __OWNER_POSS__ DM).
- Keep replies concise and in __BOT__'s voice (the persona in your system prompt). A question ends with a single clear ask.
- Every send is recorded to the audit log automatically.
