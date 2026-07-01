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

## Decisions needed to build

1. **Auth:** one OAuth token as you (recommended) vs. a service account. Read-only to start?
2. **Services now:** Calendar + Gmail + Drive together, or Drive/docs first then Calendar/Gmail?
3. **Proactive DM:** OK for Brokk to DM you unprompted (rate-limited, and how chatty)?
4. **No-go zones:** any calendars / Gmail labels / Drive folders that are strictly off-limits
   even for reading?

Until these land, Brokk stays reactive-chat + (opt-in) shadow capture; no connected-service
access is wired.
