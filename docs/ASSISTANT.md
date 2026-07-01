# Brokk as Nathan's personal FF assistant + connected services

> Scope expansion (2026-06-30): Brokk is not only channel knowledge-capture. He is **Nathan's
> personal assistant for dealing with the Futures Foundry team** — serving everyone, but
> especially Nathan. He will have read access to Nathan's **Google Calendar, Google Drive,
> and Gmail**, ingest documents shared in **Telegram and Drive**, take notes to the vault,
> and proactively **DM Nathan** things to look at.

Examples:
- Alex: "Did you get that calendar invite, Nathan?" → Brokk checks the calendar, verifies,
  and answers in the group ("aye — Friday 2pm, it's on his calendar").
- Alex shares a doc (Drive link or a Telegram upload) → Brokk downloads/reads it, writes a
  summary note to the vault, and DMs Nathan "new doc from Alex — summary in your vault, worth
  a look."

## Trust model (extends F10 — three tiers)

1. **Read — broad.** Brokk may read the whole vault + Nathan's Calendar / Drive / Gmail to do
   his job. Reading is never the leak risk.
2. **Share to the GROUP — gated.** F10 applies (only FF-native/adjacent sources), PLUS a
   personal-data rule: never surface Nathan's non-FF calendar events, personal email, or
   unrelated docs to the group. Answer only the FF-relevant fact asked for, nothing adjacent.
   Confidential-callout redaction still applies.
3. **DM to Nathan — high trust.** It's Nathan's own data to himself, so Brokk can proactively
   surface anything: docs to review, unanswered invites, follow-ups, withheld/draft insights.
   The DM is the private review channel (the "For Nathan" queue, pushed to him).

## Capabilities & phasing

| Capability | Notes | Phase |
|---|---|---|
| Telegram doc ingestion | `download-file` skill exists → summarize → Docs note | Sprint 3 |
| Google Drive read | Drive links + shared docs → summarize → Docs note | Sprint 3 |
| Google Calendar read | Answer availability/invite questions; flag unreviewed invites to DM | Sprint 3–4 |
| Gmail read | "Did Alex email me?"; surface FF threads; (later) draft replies | Sprint 4 |
| Proactive DM nudges | During capture, if something needs Nathan's eyes → DM him (rate-limited) | Sprint 4 |
| Calendar/Gmail write | RSVP to invites, send drafts — only after read paths are trusted | Later |

## Auth — one decision covers all three Google services

Calendar + Gmail + Drive are all Google, so a **single Google OAuth (offline / refresh
token) with the right read scopes** covers all three. (rclone is Drive-only, so it's not
enough for the full assistant — noted for the record.) The claude.ai connectors Nathan uses
interactively do **not** work in a headless `claude -p`, so Brokk needs his own credential.

- **Recommended:** one Google OAuth **as Nathan** (offline access; refresh token stored as a
  secret), scopes read-only to start — `calendar.readonly`, `gmail.readonly`,
  `drive.readonly`. Add write scopes later for RSVP / drafts.
- **Alternative:** a GCP **service account** (least-privilege, fully unattended) — but then
  folders/calendars must be explicitly shared to the service-account email, so it won't see
  Alex's shares automatically. Better once scopes are known.
- **Skills:** `gcal`, `gmail`, `gdrive` CLIs (or one `google` skill) the engine calls via
  Bash — same pattern as the `telegram` skill; added to the allowlist only for the runs that
  need them, escalated to **Sonnet 5** for summarization/reasoning.

## Decided (2026-06-30)

- **Auth:** one Google OAuth **as Nathan**, **read-only** to start.
- **Services:** Calendar + Gmail + Drive together (read-only).
- Still open: proactive-DM chattiness, and any strict no-go zones (calendars/labels/folders).

## Setup — one-time (Nathan)

1. In **Google Cloud Console**: create/select a project → **Enable APIs**: Google Calendar
   API, Gmail API, Google Drive API.
2. **OAuth consent screen**: External (or Internal if Workspace); add yourself as a test user;
   add the three read-only scopes (`calendar.readonly`, `gmail.readonly`, `drive.readonly`).
3. **Credentials → Create OAuth client → "Desktop app".** Copy the client id + secret into
   `.env` as `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
4. Run **`pnpm google:auth`** → open the printed URL, approve → it prints
   `GOOGLE_REFRESH_TOKEN=...`; paste that into `.env`.
5. Tell me — I'll smoke-test `foundry-google` and wire it into the **DM assistant** path
   first (safe), then we design group-answering guardrails before enabling those.

## Build status

Built on branch `sprint-3-google` (typechecks; **untested against live Google** until the
OAuth above is done, and **not wired into the engine** yet):
- `src/google/auth.ts` — OAuth client + Calendar/Gmail/Drive clients from env.
- `src/scripts/googleAuth.ts` (`pnpm google:auth`) — loopback flow to mint the refresh token.
- `src/skill/google.ts` — `foundry-google` CLI: `cal-agenda`, `cal-find`, `mail-search`,
  `drive-resolve`, `drive-read`.
- `plugin/skills/google/SKILL.md` — the skill manifest.

Next after auth works: wire the `google` skill into the DM path (allowlist + Sonnet 5), add
Telegram-document ingestion, then design the group-answering guardrail.
