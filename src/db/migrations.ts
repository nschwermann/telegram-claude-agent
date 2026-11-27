// Forward-only migrations, keyed on PRAGMA user_version. To change the schema, add a
// new entry with the next version number — never edit a shipped migration.
export interface Migration {
  version: number;
  name: string;
  up: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial-schema',
    up: `
-- 1. checkpoint (single row, id = 1): the durable ingest cursor.
CREATE TABLE checkpoint (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  last_update_id  INTEGER NOT NULL DEFAULT 0,
  last_run_at     INTEGER,
  last_digest_at  INTEGER
);
INSERT INTO checkpoint (id, last_update_id) VALUES (1, 0);

-- 2. messages (durable cache / buffer; dedup by update_id PK).
CREATE TABLE messages (
  update_id   INTEGER PRIMARY KEY,
  message_id  INTEGER NOT NULL,
  chat_id     INTEGER NOT NULL,
  from_user   TEXT,
  from_id     INTEGER,
  ts          INTEGER NOT NULL,
  text        TEXT,
  reply_to    INTEGER,
  entities    TEXT,
  raw         TEXT,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_messages_chat_ts ON messages (chat_id, ts);

-- 3. documents.
CREATE TABLE documents (
  file_id      TEXT PRIMARY KEY,
  file_name    TEXT,
  mime         TEXT,
  sha          TEXT,
  local_path   TEXT,
  summary_path TEXT,
  bytes        INTEGER,
  ts           INTEGER NOT NULL DEFAULT (unixepoch())
);

-- 4. posts (audit log of everything sent to the channel).
CREATE TABLE posts (
  post_id      INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id       TEXT,
  type         TEXT NOT NULL CHECK (type IN ('insight','question','digest','gif','reply','ping')),
  text         TEXT,
  confidence   REAL,
  reasoning    TEXT,
  source_notes TEXT,
  ts           INTEGER NOT NULL DEFAULT (unixepoch())
);

-- 5. notes_written (vault writes; populated in Sprint 2).
CREATE TABLE notes_written (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  path              TEXT NOT NULL,
  kind              TEXT NOT NULL CHECK (kind IN ('decision','action','doc','log')),
  source_message_id INTEGER,
  ts                INTEGER NOT NULL DEFAULT (unixepoch())
);

-- 6. review_items (the "For the owner" queue; populated in Sprint 2).
CREATE TABLE review_items (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  kind              TEXT NOT NULL CHECK (kind IN ('doc-to-review','withheld-insight','open-question','maybe-action')),
  summary           TEXT,
  link              TEXT,
  reason_not_posted TEXT,
  status            TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','cleared')),
  ts                INTEGER NOT NULL DEFAULT (unixepoch())
);
`,
  },
  {
    version: 2,
    name: 'posts-chat-id',
    // Track which chat each outbound message went to — for audit and per-chat conversation
    // history (so Brokk's own replies are part of the context on the next turn).
    up: `ALTER TABLE posts ADD COLUMN chat_id INTEGER;`,
  },
  {
    version: 3,
    name: 'chat-sessions',
    // Per-chat claude -p session id, so reactive replies resume the conversation (native
    // context + compaction) instead of re-sending the transcript each turn.
    up: `CREATE TABLE chat_sessions (
  chat_id     INTEGER PRIMARY KEY,
  session_id  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);`,
  },
  {
    version: 4,
    name: 'notes-written-allow-inbox',
    // The capture pipeline writes Inbox staging notes with kind='inbox' (see writeCapture.ts),
    // but v1's CHECK omitted it — every Inbox write threw SQLITE_CONSTRAINT_CHECK and crashed
    // the process mid-burst. SQLite can't ALTER a CHECK, so rebuild the table with 'inbox' added.
    up: `CREATE TABLE notes_written_new (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  path              TEXT NOT NULL,
  kind              TEXT NOT NULL CHECK (kind IN ('decision','action','doc','log','inbox')),
  source_message_id INTEGER,
  ts                INTEGER NOT NULL DEFAULT (unixepoch())
);
INSERT INTO notes_written_new (id, path, kind, source_message_id, ts)
  SELECT id, path, kind, source_message_id, ts FROM notes_written;
DROP TABLE notes_written;
ALTER TABLE notes_written_new RENAME TO notes_written;`,
  },
  {
    version: 5,
    name: 'agent-relay',
    // herdr agent relay. agent_messages = what a Claude agent in a herdr pane texted the owner
    // (a question, or an FYI), keyed by the Telegram message that carried it so a swipe-reply
    // routes back. agent_deliveries = text queued to be typed INTO a pane (the owner's reply, or a
    // "tap" Brokk relays on their say-so) — a queue, because a pane at a permission prompt can't
    // take input yet. Deliberately NOT the posts table: session.ts counts posts rows to tell
    // whether an engine turn spoke, so an agent texting mid-turn would fake a send.
    up: `CREATE TABLE agent_messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  kind            TEXT NOT NULL CHECK (kind IN ('ask','notify')),
  pane_id         TEXT,
  agent_session   TEXT,
  label           TEXT NOT NULL,
  cwd             TEXT,
  text            TEXT NOT NULL,
  chat_id         INTEGER,
  tg_message_id   INTEGER,
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','muted')),
  created_at      INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE UNIQUE INDEX agent_messages_tg ON agent_messages (chat_id, tg_message_id);
CREATE INDEX agent_messages_status ON agent_messages (status, created_at);

CREATE TABLE agent_deliveries (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  source             TEXT NOT NULL CHECK (source IN ('reply','tap')),
  agent_message_id   INTEGER REFERENCES agent_messages(id),
  pane_id            TEXT NOT NULL,
  agent_session      TEXT,
  label              TEXT NOT NULL,
  text               TEXT NOT NULL,
  chat_id            INTEGER,
  tg_message_id      INTEGER,
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','delivered','failed')),
  attempts           INTEGER NOT NULL DEFAULT 0,
  claimed_at         INTEGER,
  last_error         TEXT,
  blocked_notified   INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL DEFAULT (unixepoch()),
  delivered_at       INTEGER
);
CREATE INDEX agent_deliveries_status ON agent_deliveries (status, created_at);`,
  },
  {
    version: 6,
    name: 'agent-relay-conversation',
    // A text an agent sends while the owner is chatting with it (they replied to / tapped that pane
    // within the hour) is conversation, not an unprompted interruption: it's exempt from the
    // global cap. The per-pane cap resets to 0 on each reply (computed, no column needed).
    up: `ALTER TABLE agent_messages ADD COLUMN in_conversation INTEGER NOT NULL DEFAULT 0;
CREATE INDEX agent_deliveries_pane ON agent_deliveries (pane_id, created_at);`,
  },
  {
    version: 7,
    name: 'session-taint-drafts-taps',
    // chat_sessions.taint: what outside content a chat's claude session has read (comma-joined
    // TaintSource values). The session is resumed with that content in context, so the next run
    // starts tainted; a fresh session starts clean (src/engine/session.ts).
    // group_drafts: a group post a tainted DM run asked for, held until the owner's next DM
    // message is an explicit "yes" (src/listener/groupDrafts.ts). Code posts the stored text.
    // tap_claims: one tap per triggering owner message (src/skill/agents.ts).
    up: `ALTER TABLE chat_sessions ADD COLUMN taint TEXT NOT NULL DEFAULT '';

CREATE TABLE group_drafts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  dm_chat_id  INTEGER NOT NULL,
  text        TEXT NOT NULL,
  parse_mode  TEXT,
  taint       TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','posting','posted','discarded','expired','failed')),
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  decided_at  INTEGER
);
CREATE INDEX group_drafts_pending ON group_drafts (dm_chat_id, status, id);

CREATE TABLE tap_claims (
  chat_id             INTEGER NOT NULL,
  trigger_message_id  INTEGER NOT NULL,
  pane_id             TEXT NOT NULL,
  created_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (chat_id, trigger_message_id)
);`,
  },
  {
    version: 8,
    name: 'message-handled-run-id',
    // messages.handled_at: when the listener finished with a message (agent relay, draft check,
    // reactive turn). NULL = not finished: at startup, a recent one is re-driven
    // (src/listener/dispatch.ts). Rows from before this migration count as handled.
    // messages.run_id: the engine run that answers it. A re-drive skips a message whose run
    // already posted (posts.run_id, which the skill CLIs now fill from FOUNDRY_RUN_ID).
    up: `ALTER TABLE messages ADD COLUMN handled_at INTEGER;
ALTER TABLE messages ADD COLUMN run_id TEXT;
UPDATE messages SET handled_at = unixepoch();
CREATE INDEX messages_unhandled ON messages (update_id) WHERE handled_at IS NULL;
CREATE INDEX posts_run ON posts (run_id) WHERE run_id IS NOT NULL;`,
  },
];
