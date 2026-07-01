// Apply any migrations newer than the DB's current user_version. Each runs in its own
// transaction, bumping user_version atomically so a crash mid-migration can't leave a
// half-applied schema.
import { childLogger } from '../logger.js';
import { userVersion, type DB } from './index.js';
import { migrations } from './migrations.js';

const log = childLogger('db');

export function migrate(db: DB): number {
  const current = userVersion(db);
  const pending = migrations
    .filter((m) => m.version > current)
    .sort((a, b) => a.version - b.version);

  for (const m of pending) {
    const apply = db.transaction(() => {
      db.exec(m.up);
      // user_version cannot be parameterized; m.version is a controlled integer.
      db.pragma(`user_version = ${m.version}`);
    });
    apply();
    log.info({ version: m.version, name: m.name }, 'applied migration');
  }

  return userVersion(db);
}
