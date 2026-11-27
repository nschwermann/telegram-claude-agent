// Shadow-mode capture pipeline: burst -> ingest documents -> classify (engine) -> write to
// vault -> audit. NEVER posts to the channel.
//
// Two independent halves, in this order:
//   1. Document ingestion is MECHANICAL — every file dropped in the channel is downloaded,
//      its text extracted, and one Inbox `doc` entry written with the contents. No engine, no
//      rate limit, and no dependence on the classifier: a file always lands in the Inbox, even
//      if the surrounding chatter is judged not worth capturing. The curator processes it later.
//   2. Classification is the engine call (Haiku, rate-limited) that turns the burst's *text*
//      into decisions/actions/insights. It sees excerpts of the ingested documents so it can
//      ground what it extracts.
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import { ingestTelegramFile } from '../documents/ingest.js';
import { RateLimiter } from '../engine/rateLimit.js';
import type { BurstAttachment, BurstMessage, CaptureDoc } from '../engine/prompts.js';
import { childLogger } from '../logger.js';
import type { Api } from '../telegram/client.js';
import type { InboxAttachment } from '../vault/writer.js';
import { classifyBurst, makeCaptureRunner, type CaptureResult, type EngineRunner } from './classify.js';
import { maybeRespond } from './respond.js';
import { writeCaptureToVault, writeIngestedDocs, type IngestedDoc } from './writeCapture.js';

const log = childLogger('capture');

/** Download + extract one attachment. Returns null when the file can't be retrieved at all
 *  (oversize / gone); an extraction failure still yields a doc (text: null) so it gets filed. */
export type DocIngestor = (att: BurstAttachment) => Promise<IngestedDoc | null>;

/** Decide + (maybe) send a proactive response to a burst. Returns the outcome; never throws. */
export type Responder = (
  messages: BurstMessage[],
  result: CaptureResult,
  docs: CaptureDoc[],
  dateStr: string,
  timeStr: string,
) => Promise<unknown>;

export interface CaptureDeps {
  cfg: AppConfig;
  repos: Repos;
  rateLimiter: RateLimiter;
  /** Telegram API — used to build the default document ingestor. */
  api?: Api;
  /** Override the engine runner (tests). Defaults to Haiku via makeCaptureRunner. */
  runner?: EngineRunner;
  /** Override document ingestion (tests). Defaults to Telegram download + extract. */
  ingest?: DocIngestor;
  /** Override the proactive responder (tests). Defaults to maybeRespond. Pass `null` to
   *  disable speaking entirely. */
  respond?: Responder | null;
  /** Per-day cap on proactive posts (defaults to one built from cfg.postsPerDayCap). */
  proactiveLimiter?: RateLimiter;
  /** Injectable clock for deterministic dating (tests). Defaults to new Date(). */
  now?: () => Date;
  botUsername?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The burst's date and time on the bot host's local clock (the process TZ; set `TZ` in the
 *  LaunchAgent to pin it). Both halves come from the same clock: a UTC date with a local time
 *  filed every evening burst in America/Chicago under tomorrow's log. */
export function localDateTime(d: Date): { dateStr: string; timeStr: string } {
  const p = (n: number) => String(n).padStart(2, '0');
  return {
    dateStr: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
    timeStr: `${p(d.getHours())}:${p(d.getMinutes())}`,
  };
}

function defaultRespond(deps: CaptureDeps): Responder | null {
  if (deps.respond === null) return null;
  const proactiveLimiter =
    deps.proactiveLimiter ?? new RateLimiter(deps.cfg.postsPerDayCap, DAY_MS);
  return (messages, result, docs, dateStr, timeStr) =>
    maybeRespond(
      {
        cfg: deps.cfg,
        repos: deps.repos,
        rateLimiter: deps.rateLimiter,
        proactiveLimiter,
        api: deps.api,
        botUsername: deps.botUsername,
      },
      messages,
      result,
      docs,
      dateStr,
      timeStr,
    );
}

function makeDefaultIngestor(deps: CaptureDeps): DocIngestor | undefined {
  const { api, cfg, repos } = deps;
  if (!api) return undefined;
  return async (att) => {
    const r = await ingestTelegramFile(
      api,
      { botToken: cfg.telegramBotToken, downloadDir: cfg.downloadDir },
      repos,
      { fileId: att.fileId, fileName: att.fileName, mime: att.mime },
    );
    if (r.ok) {
      return {
        fileId: r.fileId,
        name: r.name,
        mime: r.mime,
        bytes: r.bytes,
        localPath: r.localPath,
        text: r.text,
      };
    }
    if (r.reason === 'extract_failed') {
      // Downloaded but unreadable — still file it; the entry points at the real file on disk.
      return {
        fileId: r.fileId,
        name: r.name,
        mime: r.mime,
        bytes: r.bytes,
        localPath: r.localPath,
        text: null,
        extractError: r.detail,
      };
    }
    log.warn({ fileId: att.fileId, name: att.fileName, reason: r.reason }, 'document download failed');
    return null;
  };
}

export function makeCaptureHandler(deps: CaptureDeps) {
  const runner = deps.runner ?? makeCaptureRunner(deps.cfg);
  const ingestDoc = deps.ingest ?? makeDefaultIngestor(deps);
  const clock = deps.now ?? (() => new Date());
  // Built ONCE per handler — the proactive limiter's whole job is to hold state across bursts.
  const respond = deps.respond === null ? null : (deps.respond ?? defaultRespond(deps));

  return async function onBurst(messages: BurstMessage[]): Promise<void> {
    if (messages.length === 0) return;

    const { dateStr, timeStr } = localDateTime(clock());
    const sources = messages.map((m) => ({ from: m.from, ts: m.ts, text: m.text }));

    // 1. Ingest every document in the burst — unconditional, no engine, no rate limit.
    const attachments = messages.flatMap((m) => m.attachments ?? []);
    const ingested: IngestedDoc[] = [];
    if (attachments.length > 0 && !ingestDoc) {
      log.warn({ count: attachments.length }, 'attachments present but no document ingestor configured');
    }
    for (const att of attachments) {
      if (!ingestDoc) break;
      try {
        const doc = await ingestDoc(att);
        if (doc) ingested.push(doc);
      } catch (err) {
        log.error(
          { fileId: att.fileId, err: err instanceof Error ? err.message : String(err) },
          'document ingestion threw; continuing',
        );
      }
    }

    let docRefs: InboxAttachment[] = [];
    if (ingested.length > 0) {
      const docNotes = writeIngestedDocs(deps.cfg.vaultPath, ingested, { dateStr, timeStr, sources });
      for (const n of docNotes) {
        deps.repos.notesWritten.insert({ path: n.path, kind: n.kind });
        deps.repos.documents.setSummaryPath(n.fileId, n.path);
      }
      // Every finding this burst produces links back to these notes, so a document is never
      // orphaned from the discussion it arrived with.
      docRefs = docNotes.map((n) => ({ name: n.name, noteBasename: n.noteBasename }));
      deps.repos.checkpoint.setLastRunAt(Date.now());
      log.info(
        { docs: ingested.length, unreadable: ingested.filter((x) => x.text === null).length },
        'documents ingested to Inbox',
      );
    }

    // 2. Classify the burst's text (the expensive part — this is what the rate limit guards).
    if (!deps.rateLimiter.tryAcquire()) {
      log.warn(
        { perHour: deps.cfg.claudeCallsPerHour, docsIngested: ingested.length },
        'rate-capped; skipping classification (any documents were still ingested)',
      );
      return;
    }

    const captureDocs: CaptureDoc[] = ingested
      .filter((x): x is IngestedDoc & { text: string } => x.text !== null)
      .map((x) => ({ name: x.name, text: x.text }));

    const result = await classifyBurst(messages, runner, captureDocs);

    // Speaking up is judged independently of whether the burst is worth FILING. A question put
    // to the team ("which slot works?") may warrant an answer while adding nothing to the vault.
    if (respond) {
      try {
        await respond(messages, result, captureDocs, dateStr, timeStr);
      } catch (err) {
        log.error(
          { err: err instanceof Error ? err.message : String(err) },
          'proactive response threw; capture continues',
        );
      }
    }

    if (!result.worthCapturing) {
      log.info({ count: messages.length, docsIngested: ingested.length }, 'burst not worth capturing');
      return;
    }

    const { notesWritten, wroteAnything } = writeCaptureToVault(deps.cfg.vaultPath, result, {
      dateStr,
      timeStr,
      sources,
      ingestedDocs: docRefs,
    });

    for (const n of notesWritten) {
      deps.repos.notesWritten.insert({ path: n.path, kind: n.kind });
    }
    deps.repos.checkpoint.setLastRunAt(Date.now());

    log.info(
      { notes: notesWritten.length, actions: result.actions.length, docs: ingested.length, wroteAnything },
      'capture written (shadow mode — nothing posted)',
    );
  };
}
