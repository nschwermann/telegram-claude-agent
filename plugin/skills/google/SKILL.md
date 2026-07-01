---
name: google
description: Read Nathan's Google Calendar, Gmail, and Drive (read-only) to answer FF-team questions and ingest shared docs. Use to check calendar invites/availability, find emails, or read a Drive doc/link. Internal bot tooling for Foundry Bot engine runs.
allowed-tools: Bash(node ~/Workspace/foundry-bot/dist/skill/google.js:*)
---

# google (Calendar / Gmail / Drive — read-only)

Reads Nathan's Google services **as Nathan** via a CLI. Each command prints ONE line of JSON
to stdout. **Read is broad; sharing is gated:** you may read freely to answer a question, but
when replying in the GROUP you may only surface the specific Futures Foundry fact asked for —
never leak Nathan's other calendar events, personal email, or unrelated docs. In Nathan's DM
you may surface anything.

CLI: `node ~/Workspace/foundry-bot/dist/skill/google.js <command>`
(also in `$FOUNDRY_GOOGLE`).

## Commands

### cal-agenda [--days 7]
Upcoming events on the primary calendar. Output: `{count, events:[{id,summary,start,end,attendees,myStatus}]}`.

### cal-find --q "text" [--days 60]
Find events matching a query (e.g. an invite from Alex). Output like cal-agenda.

### mail-search --q "gmail query" [--limit 10]
Search Gmail (standard query syntax, e.g. `from:alex newer_than:7d`). Output:
`{count, messages:[{id,threadId,from,subject,date,snippet}]}`.

### drive-resolve --url "<drive link>"  (or --id <fileId>)
Resolve a Drive link to `{ok,id,name,mimeType,size}`.

### drive-read --id <fileId>
Read a doc's text. Google Docs → text, Sheets → CSV, text/* → raw, and **PDF / DOCX/DOC/RTF/ODT**
are downloaded and extracted. Output: `{ok:true,name,mimeType,text}` or
`{ok:false,reason,...}` (e.g. `extract_failed` for unsupported types like .pptx or images).

## Guardrails
- Answer only what was asked; don't enumerate unrelated events/emails/files, especially in the group.
- When you read a doc worth Nathan's attention, note it (and in the DM you can tell him directly).
