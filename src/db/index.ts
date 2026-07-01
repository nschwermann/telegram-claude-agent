// better-sqlite3 connection factory. WAL for concurrent reader (the skill CLI) +
// single writer (the listener); FK enforcement on; a busy_timeout so the two
// processes don't error out on transient locks.
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

export function openDb(dbPath: string): DB {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

export function userVersion(db: DB): number {
  return db.pragma('user_version', { simple: true }) as number;
}
