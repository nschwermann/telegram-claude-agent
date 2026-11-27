#!/usr/bin/env node
// `brokk ask|notify "<text>"` — lets a Claude agent running in a herdr pane text the owner via
// Brokk's Telegram DM. The owner's swipe-reply is typed back into the pane by the listener.
//
// Runs from ANY cwd (whatever project the agent is in). It needs only a few relay keys, not the
// listener's full config (config.ts), so it parses this repo's own .env itself, by path.
// Invoked through bin/brokk, which pins the Node the native sqlite module was built for.
//
// stdout = exactly one JSON line (the result). Logs go to stderr.
import { parse } from 'dotenv';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { AgentRelayRepo, type AgentMessageKind } from '../db/repos/agentRelay.js';
import { herdr, loadDirectory } from '../herdr/client.js';
import { agentLabel, formatForTelegram } from '../herdr/relay.js';
import { loadProfile, poss, type Profile } from '../profile.js';
import { makeApi } from '../telegram/client.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MAX_TEXT = 3500; // Telegram caps a message at 4096; leave room for the header/footer.

const USAGE = `usage:
  brokk ask "<question>"      text the owner a question; the reply arrives in this pane as a new prompt
  brokk notify "<update>"     text the owner an FYI (done / blocked / needs a look); no reply expected
  (text may also come on stdin:  echo "..." | brokk ask -)`;

interface RelayEnv {
  botToken: string;
  dmChatId: number;
  dbPath: string;
  perHour: number;
  perPanePerHour: number;
  muted: boolean;
  profile: Profile;
}

function boolish(v: string | undefined): boolean {
  return v !== undefined && ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
}

function loadRelayEnv(): RelayEnv {
  const envPath = resolve(REPO_ROOT, '.env');
  if (!existsSync(envPath)) throw new Error(`foundry-bot config not found at ${envPath}`);
  const env = parse(readFileSync(envPath));
  const strip = (v: string | undefined) => (v ?? '').replace(/\s+#.*$/, '').trim() || undefined;
  const botToken = strip(env.TELEGRAM_BOT_TOKEN);
  const dm = strip(env.TELEGRAM_DM_CHAT_ID);
  if (!botToken) throw new Error(`TELEGRAM_BOT_TOKEN missing from ${envPath}`);
  if (!dm || !Number.isFinite(Number(dm))) throw new Error(`TELEGRAM_DM_CHAT_ID missing from ${envPath}`);
  return {
    botToken,
    dmChatId: Number(dm),
    dbPath: resolve(REPO_ROOT, strip(env.FOUNDRY_DB_PATH) ?? './data/foundry.sqlite'),
    perHour: Number(strip(env.AGENT_TEXTS_PER_HOUR) ?? 12),
    perPanePerHour: Number(strip(env.AGENT_TEXTS_PER_PANE_PER_HOUR) ?? 4),
    // The process env can force a mute (tests, or silencing one noisy session); it can't unmute.
    muted:
      boolish(process.env.AGENT_TEXTS_MUTE) ||
      boolish(strip(env.AGENT_TEXTS_MUTE)) ||
      boolish(strip(env.MUTE_SENDS)),
    profile: loadProfile(Object.fromEntries(Object.entries(env).map(([k, v]) => [k, strip(v)]))),
  };
}

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function emit(v: unknown): void {
  process.stdout.write(`${JSON.stringify(v)}\n`);
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd !== 'ask' && cmd !== 'notify') {
    process.stderr.write(`${USAGE}\n`);
    emit({ ok: false, error: `unknown command: ${cmd ?? '(none)'}` });
    return 2;
  }
  const kind: AgentMessageKind = cmd;
  let text = rest.join(' ').trim();
  if (text === '-') text = readStdin().trim();
  if (!text) {
    process.stderr.write(`${USAGE}\n`);
    emit({ ok: false, error: 'no text given' });
    return 2;
  }
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}… [truncated]`;

  const paneId = process.env.HERDR_PANE_ID || null;
  if (kind === 'ask' && !paneId) {
    emit({
      ok: false,
      error: 'not running inside a herdr pane (HERDR_PANE_ID unset), so a reply could not be routed back. Use `brokk notify` for a one-way message.',
    });
    return 1;
  }

  const env = loadRelayEnv();

  // Identify the pane for the owner. herdr being down shouldn't stop a notify going out.
  let label = process.cwd().split('/').filter(Boolean).at(-1) ?? 'agent';
  let session: string | null = null;
  if (paneId) {
    try {
      const dir = await loadDirectory(herdr);
      const agent = dir.agents.find((a) => a.paneId === paneId) ?? null;
      if (agent) {
        label = agentLabel(agent, dir);
        session = agent.session;
      }
    } catch {
      /* fall back to the cwd label */
    }
  }

  const db = openDb(env.dbPath);
  try {
    migrate(db);
    const relay = new AgentRelayRepo(db);

    const hourAgo = Math.floor(Date.now() / 1000) - 3600;
    // The owner replied to / tapped this pane within the hour → this is a conversation they're
    // driving. It's exempt from the global cap, and the per-pane count restarts at their reply.
    const lastFromOwner = paneId ? relay.lastOwnerMessageAt(paneId) : null;
    const inConversation = lastFromOwner !== null && lastFromOwner >= hourAgo;
    if (!inConversation && relay.countUnpromptedSince(hourAgo) >= env.perHour) {
      emit({ ok: false, error: `rate cap: ${env.perHour} agent texts/hour across all agents reached. Ask in your pane instead, or batch it into one message later.` });
      return 1;
    }
    if (paneId && relay.countForPaneCap(paneId, hourAgo) >= env.perPanePerHour) {
      emit({
        ok: false,
        error: `rate cap: this pane sent ${env.perPanePerHour} texts in the last hour without a reply from ${env.profile.ownerName}. Batch your questions into one, or wait for a reply.`,
      });
      return 1;
    }

    const id = relay.insertMessage({
      kind,
      pane_id: paneId,
      agent_session: session,
      label,
      cwd: process.cwd(),
      text,
      in_conversation: inConversation,
    });
    if (env.muted) {
      relay.setMuted(id);
      emit({ ok: true, muted: true, id, note: 'Agent texting is muted (AGENT_TEXTS_MUTE); nothing was sent. Ask in your pane.' });
      return 0;
    }

    const api = makeApi(env.botToken);
    let sent: { message_id: number };
    try {
      sent = await api.sendMessage(env.dmChatId, formatForTelegram(kind, label, text), {
        link_preview_options: { is_disabled: true },
        // Explicit: an agent's text is meant to buzz the owner's phone (Telegram's default too).
        disable_notification: false,
      });
    } catch (err) {
      relay.setMuted(id); // not sent — keep it out of the rate cap and the open list
      throw err;
    }
    relay.setSent(id, env.dmChatId, sent.message_id);

    emit({
      ok: true,
      id,
      message_id: sent.message_id,
      label,
      note:
        kind === 'ask'
          ? `Sent. ${poss(env.profile.ownerName)} answer will arrive in this pane as a new prompt — you don't need to wait or poll. Carry on with anything that doesn't depend on it, or end your turn.`
          : 'Sent.',
    });
    return 0;
  } finally {
    db.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    emit({ ok: false, error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  });
