// Foundry Bot — listener entrypoint. Loads config, opens + migrates the DB, connects to
// Telegram, and runs the always-on long-poll loop until a shutdown signal drains it.
import './env.js'; // first: loads .env before any module reads the environment
import { makeCaptureHandler } from './capture/pipeline.js';
import { ConfigError, loadConfig, type AppConfig } from './config.js';
import { migrate } from './db/migrate.js';
import { openDb } from './db/index.js';
import { makeRepos } from './db/repos/index.js';
import type { BurstMessage } from './engine/prompts.js';
import { RateLimiter } from './engine/rateLimit.js';
import { herdr } from './herdr/client.js';
import { makeAgentReplyRouter, startDeliveryWorker } from './listener/agentReplies.js';
import { Debouncer } from './listener/debounce.js';
import { makeDispatcher, redrivePending } from './listener/dispatch.js';
import { makeDraftConfirmer } from './listener/groupDrafts.js';
import { runLoop } from './listener/loop.js';
import { installProcessGuards } from './listener/processGuards.js';
import { startRetention } from './listener/retention.js';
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
  // Log a stray rejection and keep listening; an uncaught exception still exits for launchd.
  installProcessGuards(log);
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

  // MESSAGE_RETENTION_DAYS (opt-in): prune old message payloads and downloads, now and daily.
  startRetention({ repos, downloadDir: cfg.downloadDir, days: cfg.messageRetentionDays }, controller.signal);

  // One shared per-hour cap across reactive + capture, to protect the Claude budget.
  const rateLimiter = new RateLimiter(cfg.claudeCallsPerHour);
  // Engine turns run off the poll loop, one queue per chat (listener/trigger.ts). Shutdown kills a
  // running turn and leaves its messages for the next start to re-drive.
  const reactive = makeReactiveTrigger({ cfg, repos, rateLimiter, api, botId, botUsername, signal: controller.signal });

  // herdr agent relay: the owner's swipe-replies to agent texts go to the agent's pane, not to
  // Brokk; queued deliveries (agent at a permission prompt) are retried in the background.
  const relayDeps = { repos, api, herdr, dmChatId: cfg.telegramDmChatId };
  const routeAgentReplies = makeAgentReplyRouter(relayDeps);
  // A group post a tainted DM run asked for is held as a draft; the owner's next DM message
  // either confirms it (code posts the stored text) or discards it.
  const confirmDrafts = makeDraftConfirmer({ cfg, repos, api });
  if (cfg.telegramDmChatId !== undefined) {
    startDeliveryWorker(relayDeps, controller.signal);
    log.info('herdr agent relay enabled (DM replies -> agent panes)');
  }

  // Passive capture (debounce -> classify -> write to vault) is opt-in via CAPTURE_ENABLED. It
  // may also speak up unprompted (capture/respond.ts), but only with SHADOW_MODE off; in shadow
  // it logs what it would have said to the vault's review queue instead.
  let debouncer: Debouncer<BurstMessage> | undefined;
  if (cfg.captureEnabled) {
    const captureHandler = makeCaptureHandler({ cfg, repos, rateLimiter, api, botUsername, signal: controller.signal });
    debouncer = new Debouncer(
      { idleMs: cfg.debounceIdleMs, maxWaitMs: cfg.debounceMaxWaitMs, msgCap: cfg.debounceMsgCap },
      (items) => captureHandler(items),
    );
    log.info(
      { shadowMode: cfg.shadowMode, proactivePostsPerDay: cfg.postsPerDayCap },
      cfg.shadowMode
        ? 'passive capture ENABLED (SHADOW — writes vault; proactive replies logged, not sent)'
        : 'passive capture ENABLED — the bot will SPEAK UP unprompted when triage warrants it',
    );
  }

  const dispatch = makeDispatcher({
    cfg,
    repos,
    botId,
    routeAgentReplies,
    confirmDrafts,
    reactive,
    capture: debouncer ? (item) => debouncer.add(item) : undefined,
  });

  // Messages the last process ingested but never finished with (it crashed or was stopped mid
  // turn): answer the recent ones before polling for new ones.
  await redrivePending({ repos, allowedChatIds: cfg.allowedChatIds, dispatch });

  try {
    await runLoop({
      db,
      api,
      repos,
      allowedChatIds: cfg.allowedChatIds,
      pollTimeoutS: cfg.pollTimeoutS,
      signal: controller.signal,
      onUpdates: (updates) => dispatch(updates),
    });
  } finally {
    // The shutdown signal kills any running engine turn, reactive or capture's (also when the
    // loop died of an error); wait for them to wind down (SIGKILL after 5 s) before the DB
    // closes under them. The burst still being collected is dropped.
    controller.abort();
    debouncer?.stop();
    await Promise.all([reactive.idle(), debouncer?.idle()]);
    db.close();
    log.info('database closed; shutdown complete');
  }
}

main().catch((err: unknown) => {
  log.error({ err: err instanceof Error ? err.stack : String(err) }, 'fatal error');
  process.exit(1);
});
