# foundry-bot — repo working memory for coding agents

The product is **Foreman Brokk**, an always-on Telegram agent for a small team's private group and
its owner's DM. It captures channel knowledge into the owner's Obsidian vault, answers questions,
speaks up unprompted (behind shadow mode), and relays the owner's herdr coding agents, with the
**Claude Code CLI** (`claude -p`) as its reasoning engine.

Read `README.md` for the shape of the system and setup, `docs/ARCHITECTURE.md` + `docs/DECISIONS.md`
for why it is built this way, and `docs/SPRINTS.md` for what is done and what is next.

## Nothing deployment-specific in code

Who the owner and team are, the persona, what counts as private, the vault folders and the
sharing frontmatter all come from `.env` through `src/profile.ts`. Don't hard-code a name, team,
folder or handle in a prompt, writer or skill. Take it from the profile; in a `SKILL.md`, use
the placeholders `pnpm build` renders (`__OWNER__`, `__TEAM__`, `__BOT__`, `__REPO_DIR__`, …;
see `src/scripts/renderPlugin.ts`). Functions that build text or paths take an optional
`profile` so tests can pin one.

## Guardrails (load-bearing — read before touching the posting path)

> [!danger] The bot reads the whole vault, but may only **share** the team's material to the group.
> The `claude -p` engine's working directory is the owner's **entire** Obsidian vault: other
> businesses, personal life, health, finances. **None of that may ever reach the group.** This is
> the #1 hard requirement (PRD F10).

- **What the group may see** = notes that are **native** (under `VAULT_TEAM_DIR`, *or*
  frontmatter `VAULT_TEAM_KEY: VAULT_TEAM_VALUE`) **or** **adjacent** (frontmatter
  `VAULT_SHARE_FLAG: true`), decided per note by the deny-by-default predicate in
  `src/vault/sourceBoundary.ts`. Everything else is readable in the owner's DM and denied in
  the group. **Capture (writing into the vault) reads the group broadly; group runs read the
  vault narrowly.**
- **It is enforced in code, not the prompt.** Every engine run gets a PreToolUse hook
  (`bin/foundry-boundary` → `src/skill/boundary.ts`). In a group run it asks
  `src/vault/readGate.ts` before each Read / Grep / Glob: Read only shareable notes, search only
  inside the team folder. In every run, DM included, Bash may run only that run's skill CLIs, one
  command with plain arguments (`src/engine/bashGate.ts`), so the shell can't go around the gate.
  Group runs also get no mail, only Drive files posted in the group, and event details only from
  `GROUP_CALENDAR_IDS` (`src/google/`). Change any of these only with a test that tries to get
  around it.
- **A shareable note is shared whole.** Nothing redacts part of a note (a "confidential"
  callout, say), and the persona prompt tells the model that team-internal and confidential
  material is fine in the group. Only `PRIVATE_CATEGORIES` material is off limits, and that is a
  prompt rule; the read gate is what keeps it out of reach. Material the team must not see
  doesn't belong in a shared note.
- **Outside content can't post to the group on its own say-so.** A DM run that reads mail, a
  Drive doc, a file, a forward, the group's messages or an agent's screen is tainted, and so is
  its chat session (`src/engine/runState.ts`). Its group post becomes a held draft that code
  posts only on the owner's explicit "yes" (`src/listener/groupDrafts.ts`). A clean DM run may
  post to the group directly: that is the owner asking.
- **The audit trail** (`posts`) records every message the bot sends: text, chat, and the engine
  run that sent it. It does not record which notes a post drew on (`posts.source_notes` is never
  written).
- **Shadow mode first:** proactive posts are logged to the vault's review queue, not sent, until
  calibrated. It's a config flag (`SHADOW_MODE`), not a code change.
- **Inbound control is owner-only.** Only the owner's DM (chat id and sender id both equal
  `TELEGRAM_DM_CHAT_ID`) may reach the agents skill or type into a herdr pane
  (`docs/AGENT-RELAY.md`).
- **Auth is swappable:** the engine runs on a Claude **subscription** by default (no metered API
  key), behind `CLAUDE_AUTH_MODE` (`subscription` | `apikey`), so a ToS change is a config flip,
  not a rewrite. **Haiku for triage**, a larger model only for replies and substantive
  summaries, and a per-hour call cap.

## Conventions

- Stack & hosting decisions: `docs/ARCHITECTURE.md`. Record new technical decisions in
  `docs/DECISIONS.md` (ADR-lite; a full ADR in ARCHITECTURE for big ones).
- Secrets live only in `.env` (gitignored); `.env.example` has placeholders only. Secrets reach
  skill subprocesses through the environment, and the prompt reaches `claude -p` on stdin: never
  argv. `.env` is read from the checkout's root by `src/env.ts`, never from the working directory
  (the skill CLIs run in the vault); entry points import it first.
- TypeScript, strict mode, ESM (`NodeNext`). Match the existing style: small modules, injected
  dependencies for testability, `node:test` tests next to the code.
- Every CLI runs through `bin/` launchers on the pinned Node (`bin/pinned-node.sh`), never `node`
  from PATH: better-sqlite3 is a native module.
- Vault writes follow vault conventions: YAML frontmatter, `[[wikilinks]]`, Obsidian callouts,
  append-or-create with stable filenames — **never overwrite human edits**.
- Before committing: `pnpm typecheck && pnpm lint && pnpm test`.
