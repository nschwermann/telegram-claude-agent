// Listener half of the herdr agent relay.
//
// 1. route(): pulls the owner's swipe-replies to agent messages out of the update batch BEFORE
//    the reactive trigger / capture see them — they're for the agent, not for Brokk — and
//    queues + attempts delivery into the agent's pane.
// 2. a worker that retries queued deliveries (agent was at a permission prompt, herdr blipped)
//    and tells the owner when one lands late, or can't land at all.
import type { Message, Update } from 'grammy/types';
import type { Repos } from '../db/repos/index.js';
import type { AgentDeliveryRow } from '../db/repos/agentRelay.js';
import type { Herdr } from '../herdr/client.js';
import { attemptDelivery, formatReplyForPane, type DeliveryOutcome } from '../herdr/relay.js';
import { childLogger } from '../logger.js';
import type { Api } from '../telegram/client.js';

const log = childLogger('agent-relay');

export interface AgentRelayDeps {
  repos: Repos;
  api: Api;
  herdr: Herdr;
  /** The owner's DM chat id == their Telegram user id. Undefined disables the relay. */
  dmChatId: number | undefined;
}

/** Is this message the owner, in their own DM? The ONLY source allowed to type into panes. */
export function isFromOwnerDm(m: Message, dmChatId: number | undefined): boolean {
  return (
    dmChatId !== undefined &&
    m.chat.type === 'private' &&
    m.chat.id === dmChatId &&
    m.from?.id === dmChatId &&
    m.from?.is_bot !== true
  );
}

async function react(api: Api, chatId: number, messageId: number, emoji: '👍' | '👀'): Promise<boolean> {
  try {
    await api.setMessageReaction(chatId, messageId, [{ type: 'emoji', emoji }]);
    return true;
  } catch (err) {
    log.debug({ err: err instanceof Error ? err.message : String(err) }, 'reaction failed');
    return false;
  }
}

async function say(api: Api, chatId: number, text: string, replyTo?: number | null): Promise<void> {
  try {
    await api.sendMessage(chatId, text, replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {});
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, 'relay notice send failed');
  }
}

/** Tell the owner how a delivery attempt went. `late` = a retry from the worker, not the first try. */
export async function acknowledge(
  deps: AgentRelayDeps,
  row: AgentDeliveryRow,
  outcome: DeliveryOutcome,
  late: boolean,
): Promise<void> {
  const chatId = row.chat_id ?? deps.dmChatId;
  if (chatId === undefined) return;
  const replyTo = row.tg_message_id;
  switch (outcome.status) {
    case 'delivered':
      if (late && row.blocked_notified) {
        await say(deps.api, chatId, `✅ Delivered to ${row.label}.`, replyTo);
      } else if (replyTo) {
        if (!(await react(deps.api, chatId, replyTo, '👍')) && late) {
          await say(deps.api, chatId, `✅ Delivered to ${row.label}.`, replyTo);
        }
      }
      return;
    case 'blocked':
      if (deps.repos.agentRelay.markBlockedNotified(row.id)) {
        await say(
          deps.api,
          chatId,
          `⏳ ${row.label} is sitting at a permission prompt, so it can't take input yet. I'll hand it over the moment it clears.`,
          replyTo,
        );
      }
      return;
    case 'retry':
      if (!late && replyTo) await react(deps.api, chatId, replyTo, '👀');
      return;
    case 'failed':
      await say(deps.api, chatId, `⚠️ Couldn't deliver to ${row.label}: ${outcome.error}.`, replyTo);
      return;
    case 'skipped':
      return;
  }
}

export function makeAgentReplyRouter(deps: AgentRelayDeps) {
  const relay = deps.repos.agentRelay;

  /** Returns the updates that were NOT agent replies (for the reactive trigger + capture). */
  return async function route(updates: Update[]): Promise<Update[]> {
    if (deps.dmChatId === undefined) return updates;
    const rest: Update[] = [];
    for (const u of updates) {
      const m = u.message;
      const replyTo = m?.reply_to_message;
      const target =
        m && replyTo && isFromOwnerDm(m, deps.dmChatId)
          ? relay.findByTelegram(m.chat.id, replyTo.message_id)
          : undefined;
      if (!m || !target) {
        rest.push(u);
        continue;
      }

      // Already queued (a restart re-drive of a reply the last process had taken): the
      // delivery worker owns it now.
      if (relay.hasDeliveryFor(m.chat.id, m.message_id)) continue;

      const answer = (m.text ?? m.caption ?? '').trim();
      if (!answer) {
        await say(deps.api, m.chat.id, 'Only text replies can be relayed to an agent.', m.message_id);
        continue;
      }
      if (!target.pane_id) {
        await say(
          deps.api,
          m.chat.id,
          `That one came from outside herdr (${target.label}), so there's no pane to send your reply to.`,
          m.message_id,
        );
        continue;
      }

      const id = relay.enqueueDelivery({
        source: 'reply',
        agent_message_id: target.id,
        pane_id: target.pane_id,
        agent_session: target.agent_session,
        label: target.label,
        text: formatReplyForPane(target, answer),
        chat_id: m.chat.id,
        tg_message_id: m.message_id,
      });
      relay.markAnswered(target.id);
      const row = relay.getDelivery(id)!;
      const outcome = await attemptDelivery(relay, deps.herdr, row);
      log.info({ deliveryId: id, pane: target.pane_id, outcome: outcome.status }, 'relayed owner reply to agent');
      await acknowledge(deps, relay.getDelivery(id) ?? row, outcome, false);
    }
    return rest;
  };
}

/** Retry queued deliveries every `intervalMs` until `signal` aborts. */
export function startDeliveryWorker(deps: AgentRelayDeps, signal: AbortSignal, intervalMs = 15_000): void {
  const relay = deps.repos.agentRelay;
  let running = false;
  const tick = async () => {
    if (running || signal.aborted) return;
    running = true;
    try {
      for (const row of relay.pendingDeliveries()) {
        const outcome = await attemptDelivery(relay, deps.herdr, row);
        if (outcome.status === 'skipped' || outcome.status === 'retry') continue;
        log.info({ deliveryId: row.id, pane: row.pane_id, outcome: outcome.status }, 'queued agent delivery attempt');
        await acknowledge(deps, relay.getDelivery(row.id) ?? row, outcome, true);
      }
    } catch (err) {
      log.error({ err: err instanceof Error ? err.message : String(err) }, 'delivery worker tick failed');
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
}
