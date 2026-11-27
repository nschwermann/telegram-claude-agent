// Foundry Bot — listener entrypoint. Loads config, opens + migrates the DB, connects to
// Telegram, and runs the always-on long-poll loop until a shutdown signal drains it.
import type { Update } from 'grammy/types';
import { makeCaptureHandler } from './capture/pipeline.js';
import { ConfigError, loadConfig, type AppConfig } from './config.js';
import { migrate } from './db/migrate.js';
import { openDb } from './db/index.js';
import { makeRepos } from './db/repos/index.js';
import type { BurstAttachment, BurstMessage } from './engine/prompts.js';
import { RateLimiter } from './engine/rateLimit.js';
import { herdr } from './herdr/client.js';
import { makeAgentReplyRouter, startDeliveryWorker } from './listener/agentReplies.js';
import { Debouncer } from './listener/debounce.js';
import { makeDraftConfirmer } from './listener/groupDrafts.js';
import { runLoop } from './listener/loop.js';
import { installProcessGuards } from './listener/processGuards.js';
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

  // One shared per-hour cap across reactive + capture, to protect the Claude budget.
  const rateLimiter = new RateLimiter(cfg.claudeCallsPerHour);
  const reactive = makeReactiveTrigger({ cfg, repos, rateLimiter, api, botId, botUsername });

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

  // Passive capture (debounce -> classify -> write to vault) is opt-in via CAPTURE_ENABLED
  // and always shadow (never posts). Off by default so the merge doesn't touch the vault.
  let debouncer: Debouncer<BurstMessage> | undefined;
  if (cfg.captureEnabled) {
    const captureHandler = makeCaptureHandler({ cfg, repos, rateLimiter, api, botUsername });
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

  const onUpdates = async (all: Update[]): Promise<void> => {
    let updates: Update[];
    try {
      updates = await routeAgentReplies(all);
    } catch (err) {
      // Fail closed for the agent's reply (it isn't re-routed to Brokk as if meant for him) —
      // but never let the relay stall the rest of the batch.
      log.error({ err: err instanceof Error ? err.message : String(err) }, 'agent reply routing failed');
      updates = all.filter((u) => !(u.message?.reply_to_message && u.message.chat.id === cfg.telegramDmChatId));
    }
    if (updates.length === 0) return;
    try {
      updates = await confirmDrafts(updates);
    } catch (err) {
      // Never let a draft check stall the batch; the draft stays pending until it lapses.
      log.error({ err: err instanceof Error ? err.message : String(err) }, 'draft confirmation failed');
    }
    if (updates.length === 0) return;
    await reactive(updates);
    if (debouncer) {
      for (const u of updates) {
        const m = u.message;
        // Capture is for the team group only. The owner's DM (personal mail, agent screens,
        // anything they tell the bot privately) must never be staged into the team's Inbox.
        if (!m || m.chat.id !== cfg.telegramChatId) continue;
        if (m.from?.is_bot || m.from?.id === botId) continue;
        // Capture text, captioned media, and bare file/photo drops (a file dropped in the
        // channel should always land in the Inbox — even with no caption).
        const text =
          m.text ??
          m.caption ??
          (m.document ? `[shared a file: ${m.document.file_name ?? 'document'}]` : undefined) ??
          (m.photo ? '[shared a photo]' : undefined) ??
          null;
        if (!text) continue;
        // Documents ride along so the pipeline can download + extract them. Photos are left as
        // the text placeholder above — the extractor has nothing to say about a JPEG.
        const attachments: BurstAttachment[] = m.document
          ? [
              {
                fileId: m.document.file_id,
                fileName: m.document.file_name ?? null,
                mime: m.document.mime_type ?? null,
              },
            ]
          : [];
        debouncer.add({
          from: m.from?.username ?? m.from?.first_name ?? null,
          ts: m.date,
          text,
          attachments,
          // Carried so a proactive response can reply in the right chat, to the right message.
          chatId: m.chat.id,
          messageId: m.message_id,
        });
      }
    }
  };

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
    debouncer?.stop();
    db.close();
    log.info('database closed; shutdown complete');
  }
}

main().catch((err: unknown) => {
  log.error({ err: err instanceof Error ? err.stack : String(err) }, 'fatal error');
  process.exit(1);
});
