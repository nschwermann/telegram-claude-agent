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

- **Allowed source for a group post** = a note that is **native** (under `VAULT_TEAM_DIR`, *or*
  frontmatter `VAULT_TEAM_KEY: VAULT_TEAM_VALUE`) **or** **adjacent** (frontmatter
  `VAULT_SHARE_FLAG: true`). Everything else is read-allowed, share-denied. Resolve the allowed
  set at post-composition time and pass *only* those notes to the engine when it composes a post
  (`src/vault/sourceBoundary.ts`). **Capture (writing into the vault) reads broadly; sharing
  (posting out) is gated.**
- **Never reproduce content inside a `> [!warning] Confidential` / "do not share" callout**, even
  inside an in-scope note.
- **Log the source note(s) behind every post** in the audit trail (the `posts` table) so leaks are
  caught in review.
- **Shadow mode first:** proactive posts are logged to the vault, not sent, until calibrated. It's
  a config flag (`SHADOW_MODE`), not a code change.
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
  skill subprocesses through the environment, never argv.
- TypeScript, strict mode, ESM (`NodeNext`). Match the existing style: small modules, injected
  dependencies for testability, `node:test` tests next to the code.
- Every CLI runs through `bin/` launchers on the pinned Node (`bin/pinned-node.sh`), never `node`
  from PATH: better-sqlite3 is a native module.
- Vault writes follow vault conventions: YAML frontmatter, `[[wikilinks]]`, Obsidian callouts,
  append-or-create with stable filenames — **never overwrite human edits**.
- Before committing: `pnpm typecheck && pnpm lint && pnpm test`.
