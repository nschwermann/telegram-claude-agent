// `pnpm db:init` — create/migrate the SQLite state store. Intentionally avoids
// loadConfig() so it runs with no .env (only FOUNDRY_DB_PATH, which defaults).
import '../env.js';
import { getDbPath } from '../config.js';
import { openDb, userVersion } from '../db/index.js';
import { migrate } from '../db/migrate.js';

const dbPath = getDbPath();
const db = openDb(dbPath);
migrate(db);

const tables = db
  .prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  )
  .all() as { name: string }[];

// stdout (not the logger) — this is the script's user-facing report.
console.log(`DB initialized: ${dbPath}`);
console.log(`user_version: ${userVersion(db)}`);
console.log(`tables (${tables.length}): ${tables.map((t) => t.name).join(', ')}`);

db.close();
