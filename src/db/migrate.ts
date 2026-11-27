// Apply any migrations newer than the DB's current user_version. Each runs in its own
// transaction, bumping user_version atomically so a crash mid-migration can't leave a
// half-applied schema.
import { childLogger } from '../logger.js';
import { userVersion, type DB } from './index.js';
import { migrations, type Migration } from './migrations.js';

const log = childLogger('db');

export function migrate(db: DB): number {
  // The listener and a skill CLI can both open an old schema at once. The version that decides
  // is read inside the write lock (BEGIN IMMEDIATE), so the second waits for the first and then
  // sees its bump instead of applying the same migration again.
  const apply = db.transaction((m: Migration): boolean => {
    if (userVersion(db) >= m.version) return false;
    db.exec(m.up);
    // user_version cannot be parameterized; m.version is a controlled integer.
    db.pragma(`user_version = ${m.version}`);
    return true;
  });

  // A cheap read outside any transaction picks the candidates, so an up-to-date DB takes no
  // write lock at all.
  const current = userVersion(db);
  const pending = migrations
    .filter((m) => m.version > current)
    .sort((a, b) => a.version - b.version);

  for (const m of pending) {
    if (apply.immediate(m)) log.info({ version: m.version, name: m.name }, 'applied migration');
  }

  return userVersion(db);
}
