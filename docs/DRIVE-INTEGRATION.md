# Google Drive reading — integration proposal (Sprint 3)

**Goal:** let Brokk read Drive docs Alex (and others) share in the channel — detect a Drive
link, fetch + summarize the doc, write a summary note to the vault, and (later, gated by
F10) reference it in a channel post. This is PRD §4.2 / the "use the existing Drive
connector" open question.

## Why he can't today
The engine runs headless with a tight allowlist (`Skill(telegram)` + its CLI) and **no**
file/web/Drive tools. Your interactive Claude Code has the claude.ai Drive connector, but a
headless `claude -p` does **not** inherit interactively-authenticated connectors. So Drive
access needs its own headless-capable path.

## Proposed shape (mirrors the telegram skill)
A **`gdrive` skill** = a small `foundry-gdrive` CLI the engine calls via Bash, added to the
allowlist only for capture/analysis runs:
- `resolve --url <drive-url>` → `{fileId, name, mimeType}`
- `read --id <fileId>` → extracted text (Docs→text/markdown, Sheets→CSV, PDF→text) or `{oversize|denied|error}`
- (later) `list --folder <id>` for folder sweeps

Flow: capture sees a Drive link → engine (escalated to **Sonnet 5** for summarization) calls
`gdrive read` → summarizes → our writer creates a Docs note at
`Futures Foundry/Projects/Foundry Bot/Docs/<title>.md` (source URL, date, 5–10 line summary).
Reading is broad (capture); **posting** a summary to the channel stays gated by F10.

## The decision that drives everything: auth for a headless bot
| Option | How | Pros | Cons |
|---|---|---|---|
| **A. Your OAuth token** | One-time OAuth as you; store the refresh token; bot reads Drive *as you* | Sees exactly what you can (Alex's shares work automatically); least setup | Token refresh handling; bot acts with your full Drive read scope |
| **B. `rclone`/`gdrive` CLI** | Configure rclone with your Google account; wrap it as the skill | rclone handles auth/refresh + exports; matches our CLI pattern | Extra dependency; still a one-time OAuth |
| **C. Service account** | GCP service account key; share the FF folder(s) to its email | Fully unattended; scoped to shared folders only | GCP setup; Alex/you must share folders to the SA email |

**Recommendation:** **A or B** — both read what you already can, so Alex's existing shares
"just work." C is cleanest for least-privilege but needs folders explicitly shared to a
service-account email. rclone (B) is the least code (it already does Drive export + token
refresh); we'd wrap `rclone cat`/`rclone lsjson` in the skill.

## Guardrails
- **Read broad, share gated:** reading Drive is capture (fine). A Drive-derived summary only
  reaches the channel through the F10 resolver + confidential redaction (already built).
- **Scope:** which Drive folders/shared drives are in-scope? Simplest: read anything you can
  access, but only auto-summarize docs shared *in the FF channel* (in-scope by context).
- **Limits:** cap file size; handle non-text/binary types; log skips.
- **Cost:** summarization uses Sonnet 5 (pricier) — stays under the shared per-hour cap.

## What I need from you to build it
1. **Auth approach:** A (your OAuth token), B (rclone), or C (service account)?
2. **Scope:** "anything I can access" vs. a specific folder/shared-drive allowlist.
3. **Confirm rollout:** Drive→vault summaries in shadow first; Drive→channel posts wait for
   Sprint 4 + F10. (Recommended.)
