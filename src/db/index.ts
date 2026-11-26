// better-sqlite3 connection factory. WAL for concurrent reader (the skill CLI) +
// single writer (the listener); FK enforcement on; a busy_timeout so the two
// processes don't error out on transient locks.
import Database from 'better-sqlite3';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

export function openDb(dbPath: string): DB {
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  // The cache holds every chat message and the owner's DM: owner-only, like .env.
  for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(f)) chmodSync(f, 0o600);
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

export function userVersion(db: DB): number {
  return db.pragma('user_version', { simple: true }) as number;
}
