// Foundry Bot — listener entrypoint. Loads config, opens + migrates the DB, connects to
// Telegram, and runs the always-on long-poll loop until a shutdown signal drains it.
import { ConfigError, loadConfig, type AppConfig } from './config.js';
import { migrate } from './db/migrate.js';
import { openDb } from './db/index.js';
import { makeRepos } from './db/repos/index.js';
import { RateLimiter } from './engine/rateLimit.js';
import { runLoop } from './listener/loop.js';
import { createShutdownController } from './listener/shutdown.js';
import { makeReactiveTrigger } from './listener/trigger.js';
import { childLogger } from './logger.js';
import { makeApi } from './telegram/client.js';

const log = childLogger('main');

function loadConfigOrExit(): AppConfig {
  try {
    return loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      log.error(`\n${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const cfg = loadConfigOrExit();
  const controller = createShutdownController();

  const db = openDb(cfg.dbPath);
  migrate(db);
  const repos = makeRepos(db);
  const api = makeApi(cfg.telegramBotToken);

  let botId: number | undefined;
  let botUsername: string | undefined;
  try {
    const me = await api.getMe();
    botId = me.id;
    botUsername = me.username;
    log.info(
      { bot: me.username, id: me.id, shadowMode: cfg.shadowMode, mute: cfg.mute },
      'connected to Telegram',
    );
  } catch (err) {
    log.error(
      { err: err instanceof Error ? err.message : String(err) },
      'getMe failed — check TELEGRAM_BOT_TOKEN / network',
    );
    db.close();
    process.exit(1);
  }

  const rateLimiter = new RateLimiter(cfg.claudeCallsPerHour);
  const onUpdates = makeReactiveTrigger({ cfg, repos, rateLimiter, api, botId, botUsername });

  try {
    await runLoop({
      db,
      api,
      repos,
      allowedChatIds: cfg.allowedChatIds,
      pollTimeoutS: cfg.pollTimeoutS,
      signal: controller.signal,
      onUpdates,
    });
  } finally {
    db.close();
    log.info('database closed; shutdown complete');
  }
}

main().catch((err: unknown) => {
  log.error({ err: err instanceof Error ? err.stack : String(err) }, 'fatal error');
  process.exit(1);
});
