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

-- 6. review_items (the "For Nathan" queue; populated in Sprint 2).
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
];
