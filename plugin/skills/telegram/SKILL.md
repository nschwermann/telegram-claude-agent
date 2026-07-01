---
name: telegram
description: Read recent Futures Foundry channel messages and send messages/animations to that channel, for the Foreman Brokk bot engine. Use when you need to fetch new Telegram messages from the cache, reply in the channel, download a shared file, or post a GIF. Internal bot tooling — only loaded for Foundry Bot engine runs.
allowed-tools: Bash(node ~/Workspace/foundry-bot/dist/skill/cli.js:*)
---

# telegram (Foreman Brokk)

This skill exposes the Futures Foundry Telegram channel to the engine through a small CLI,
`foundry-tg`. Each command prints **one line of JSON to stdout** (logs go to stderr). The
listener owns the live connection; this CLI reads from the shared SQLite cache and makes
one-shot send/download calls.

The CLI lives at an absolute path (this is single-machine local tooling):

```
node ~/Workspace/foundry-bot/dist/skill/cli.js <command> [--flags]
```

The same path is also available in the `$FOUNDRY_TG` environment variable.

## Commands

### get-new-messages
Read new messages from the cache. NEVER fetches from Telegram directly.
```
node ~/Workspace/foundry-bot/dist/skill/cli.js get-new-messages --since 0 --limit 100
```
- `--since <update_id>` (default 0): return messages with update_id greater than this.
- `--limit <n>` (default 100, max 100).
- Output: `{ "messages": [...], "count": N, "max_update_id": M }`. Pass `max_update_id` back as the next `--since`.
- Messages with a file carry an `attachments: [{file_id, file_name, mime}]` array — read those with `read-file`.

### read-file
Download a file shared in Telegram and extract its text (PDF, DOCX/DOC/RTF/ODT/HTML, and text files).
```
node ~/Workspace/foundry-bot/dist/skill/cli.js read-file --file-id <file_id> --name "Brief.docx" --mime "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
```
- `--file-id <id>` (required). Pass `--name` and `--mime` from the message's attachment metadata so the right extractor is used.
- Output on success: `{ "ok": true, "name": "...", "mime": "...", "bytes": N, "text": "<extracted text>" }`.
- On failure: `{ "ok": false, "reason": "oversize" | "not_found" | "extract_failed", ... }` (e.g. unsupported type like .pptx or images).

### send-message
Send a message. By default it goes to the CURRENT chat (where the request came from). To send
to a different allowlisted chat, pass `--to`.
```
node ~/Workspace/foundry-bot/dist/skill/cli.js send-message --text "⚒️ Aye, I've logged it." --reply-to 1234
node ~/Workspace/foundry-bot/dist/skill/cli.js send-message --to group --text "Good luck at the lunch, Alex!"
```
- `--text <string>` (required).
- `--to group|dm|<chatId>` (optional): destination. Default = current chat. Use `--to group` to post in the Futures Foundry group (e.g. when Nathan asks you from his DM to say something there).
- `--reply-to <message_id>` (optional): reply in-thread.
- `--html` or `--markdown` (optional): parse mode. Default plain text.
- Output: `{ "ok": true, "message_id": N, "ts": T, "chat_id": C }`, or `{ "ok": true, "muted": true, "chat_id": C }`. The `chat_id` tells you exactly where it went — only claim you posted somewhere if this confirms it.

### download-file
Download a file shared in the channel (Telegram cloud limit is 20 MB).
```
node ~/Workspace/foundry-bot/dist/skill/cli.js download-file --file-id <file_id>
```
- `--file-id <id>` (required).
- `--dest <dir>` (optional).
- Output on success: `{ "ok": true, "local_path": "...", "bytes": N, "mime": "...", "file_name": "...", "sha": "..." }`.
- Output on failure: `{ "ok": false, "reason": "oversize" | "not_found" | "error", ... }`.

### send-animation
Send a GIF/animation (by https URL or Telegram file_id) to the channel.
```
node ~/Workspace/foundry-bot/dist/skill/cli.js send-animation --animation "https://media.giphy.com/....gif" --caption "..."
```
- `--animation <url|file_id>` (required), `--caption <string>` (optional), `--reply-to <message_id>` (optional).
- Output: `{ "ok": true, "message_id": N }`.

## Guardrails

- You may only send to the configured Futures Foundry channel; the chat id is not a parameter.
- Keep replies concise and in Foreman Brokk's voice (a grizzled-but-friendly dwarven foundry foreman). A question ends with a single clear ask.
- Every send is recorded to the audit log automatically.
