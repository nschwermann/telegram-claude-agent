# The owner's assistant: connected services and the trust model

> Scope expansion (2026-06-30). Brokk is not only channel knowledge-capture. He is also the
> **owner's personal assistant for dealing with the team**: serving everyone in the group, but
> especially the owner. He reads the owner's **Google Calendar, Gmail and Drive** (read-only),
> ingests documents shared in **Telegram and Drive**, takes notes to the vault, and can **DM
> the owner** things worth a look.

"The owner" is `OWNER_NAME` and "the team" is `TEAM_NAME` (see `src/profile.ts`).

Examples:
- Alex, in the group: "Did you get that calendar invite?" → Brokk checks the owner's calendar
  and answers ("aye — Friday 2pm, it's on the calendar"). In the group, event details come only
  from the calendars in `GROUP_CALENDAR_IDS`; every other calendar shows as busy blocks.
- Alex shares a doc (Drive link or Telegram upload) → Brokk reads it, files it in the vault
  Inbox, and DMs the owner "new doc from Alex — it's in your vault, worth a look."

## Trust model (extends F10, three tiers)

1. **Read: broad, and INGEST is a core job.** Brokk reads the whole vault, the owner's
   Calendar/Drive/Gmail, and every shared file. **Ingesting team material, including large or
   "INTERNAL/CONFIDENTIAL" docs, is a primary task**, not something to shy from. He only ever
   talks to the team group and the owner's DM, both inside the team, so there is no external
   audience. His value: distill information-overload docs to the signal, add the important
   bits to the vault, and flag what matters to the owner.
2. **Boundary: cross-domain, not team-confidentiality.** The one hard rule: never surface the
   owner's **personal or non-team material** (`PRIVATE_CATEGORIES`: other businesses, health,
   finances, personal life, unrelated contacts) into the group. Team-internal or confidential
   material is fine among the team (they own it). In the group, the vault is read through a
   gate that admits only notes shared with the team, whole; nothing redacts part of a note, so
   a do-not-share fact doesn't belong in a shared one.
3. **The owner's DM: high trust.** Anything about the owner's own data. The DM is where Brokk
   surfaces highlights, docs to review, follow-ups, and gaps.

## Capabilities

| Capability | Where | Status |
|---|---|---|
| Telegram doc ingestion | `src/documents/` → one Inbox `doc` entry per file | built |
| Google Drive read | `drive-resolve` / `drive-read` (Docs → text, Sheets → CSV, PDF/Office extracted) | built |
| Google Calendar read | `cal-agenda` / `cal-find`: availability and invite questions | built |
| Gmail read | `mail-search`: "did they email me?" | built |
| Proactive DM nudges | the persona DMs highlights of ingested docs; no separate nudge pass yet | partial |
| Calendar/Gmail write | RSVP, send drafts: only after the read paths are trusted | not planned yet |

The `google` skill is on the allowlist for reactive turns (group and DM) and proactive
responses. In the group, code limits what it returns (no mail, Drive files only if posted in the
group, event details only from `GROUP_CALENDAR_IDS`), and its `SKILL.md` limits answers to the
specific team fact asked for. The agents skill is the only one restricted to the owner's DM.

## Auth: one OAuth covers all three services

Calendar, Gmail and Drive are all Google, so **one OAuth client with an offline refresh token**
and read-only scopes covers them. (rclone is Drive-only, so it isn't enough.) Claude.ai
connectors don't work in a headless `claude -p`, so the bot needs its own credential.

- **Chosen:** OAuth **as the owner**, read-only: `calendar.readonly`, `gmail.readonly`,
  `drive.readonly`. The bot sees what the owner sees, so files shared with the owner just work.
- **Alternative:** a GCP **service account**: least privilege and fully unattended, but every
  folder and calendar must be shared to its email explicitly.
- **Skill shape:** one `foundry-google` CLI the engine calls via Bash, the same pattern as the
  `telegram` skill, added to the allowlist only for the runs that opt in.

## Setup (one time)

1. **Google Cloud Console:** create or select a project and enable the Google Calendar, Gmail
   and Google Drive APIs.
2. **OAuth consent screen:** External (or Internal on Workspace); add yourself as a test user
   and add the three read-only scopes.
3. **Credentials → Create OAuth client → "Desktop app".** Put the client id and secret in
   `.env` as `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
4. Run **`pnpm google:auth`**, open the printed URL and approve. It prints
   `GOOGLE_REFRESH_TOKEN=...`; paste that into `.env`.
5. Smoke-test from the repo root: `bin/foundry-google cal-agenda --days 3`.

## Code

- `src/google/auth.ts`: OAuth client + Calendar/Gmail/Drive clients from env.
- `src/scripts/googleAuth.ts` (`pnpm google:auth`): loopback flow that mints the refresh token.
- `src/skill/google.ts`: the `foundry-google` CLI: `cal-agenda`, `cal-find`, `mail-search`,
  `drive-resolve`, `drive-read`.
- `src/google/calendar.ts`, `src/google/groupScope.ts`: what a group run gets. No mail; Drive
  only for a file whose link or id was posted in the group; event details only from
  `GROUP_CALENDAR_IDS`, free/busy from the rest.
- `plugin/skills/google/SKILL.md`: the skill manifest, with its group guardrails.
