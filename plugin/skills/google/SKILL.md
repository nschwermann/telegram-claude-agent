---
name: google
description: Read __OWNER_POSS__ Google Calendar, Gmail, and Drive (read-only) to answer __TEAM__ team questions and ingest shared docs. Use to check calendar invites/availability, find emails, or read a Drive doc/link. Internal bot tooling for foundry-bot engine runs.
allowed-tools: Bash(__REPO_DIR__/bin/foundry-google:*)
---

# google (Calendar / Gmail / Drive — read-only)

Reads __OWNER_POSS__ Google services **as __OWNER__** via a CLI. Each command prints ONE line of JSON
to stdout. In __OWNER_POSS__ DM the reads are broad and you may surface anything. In a run that answers
the GROUP the CLI itself narrows what you get (below), and you still surface only the specific
__TEAM__ fact asked for.

**In the group:**
- `mail-search` is refused.
- Calendar: event details come only from the calendars __OWNER__ configured for the group
  (`GROUP_CALENDAR_IDS`). Every other calendar shows up as merged `busy` blocks with no titles,
  and `cal-find` doesn't search it. Say "busy then", never guess what a block is.
- Drive: `drive-resolve` / `drive-read` open a file only if its link or id was posted in the
  group. Otherwise ask whoever has the doc to post the link.

CLI: `__REPO_DIR__/bin/foundry-google <command>`. Always call it by that absolute path, as one
plain command: `$FOUNDRY_GOOGLE`, pipes and redirects are blocked.

## Commands

### cal-agenda [--days 7]
Upcoming events across __OWNER_POSS__ calendars. Output:
`{count, calendars:[name], events:[{calendar,id,summary,start,end,organizer,attendees,myStatus}]}`.
In the group: `events` and `calendars` cover only the group's calendars, plus
`busy:[{start,end}]` for all the others (`busy_unavailable: true` if that lookup failed) and a `note`.

### cal-find --q "text" [--days 60]
Find events matching a query (e.g. an invite from Alex). Output like cal-agenda, without `busy`.
In the group it searches only the group's calendars.

### mail-search --q "gmail query" [--limit 10]
**__OWNER__'s DM only** (refused in the group). Search Gmail (standard query syntax, e.g. `from:alex newer_than:7d`). Output:
`{count, messages:[{id,threadId,from,subject,date,snippet}]}`.

### drive-resolve --url "<drive link>"  (or --id <fileId>)
Resolve a Drive link to `{ok,id,name,mimeType,size}`. In the group, only for a link posted there.

### drive-read --id <fileId>
Read a doc's text. Google Docs → text, Sheets → CSV, text/* → raw, and **PDF / PPTX / DOCX/DOC/RTF/ODT**
are downloaded and extracted. Output: `{ok:true,name,mimeType,text}` or
`{ok:false,reason,...}` (e.g. `extract_failed` for unsupported types such as images).
In the group, only for a file whose link or id was posted there (`{ok:false,error}` otherwise).

## Guardrails
- Answer only what was asked; don't enumerate unrelated events/emails/files, especially in the group.
- When you read a doc worth __OWNER_POSS__ attention, note it (and in the DM you can tell them directly).
